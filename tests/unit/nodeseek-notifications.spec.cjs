const { test, expect } = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const source = fs.readFileSync(path.resolve(__dirname, "../../src/background/nodeseek-notifications.js"), "utf8");

function createSandbox(fetch = global.fetch) {
  const sandbox = vm.createContext({
    crypto: webcrypto,
    TextEncoder,
    URL,
    Set,
    Object,
    String,
    Number,
    encodeURIComponent,
    setTimeout,
    clearTimeout,
    AbortController,
    fetch
  });
  vm.runInContext(source, sandbox);
  return sandbox;
}

test("first reply check establishes baseline without sending existing unread replies", async () => {
  const entry = { id: 321, viewed: 0, commenter_id: 123, post_id: 456, title: "existing reply" };
  const stored = { telegramMentionReplyCursors: {} };
  const requestedUrls = [];
  let sentCount = 0;
  const sandbox = createSandbox(async (url) => {
    requestedUrls.push(url);
    return { ok: true, json: async () => ({ success: true, data: [entry] }) };
  });
  sandbox.chrome = { storage: { local: {
    get: async (defaults) => ({ ...defaults, ...stored }),
    set: async (values) => Object.assign(stored, values)
  } } };
  sandbox.deliver = async () => { sentCount += 1; };

  await vm.runInContext('checkForNewNodeSeekActivity("reply", deliver)', sandbox);

  expect(requestedUrls).toEqual(["https://www.nodeseek.com/api/notification/reply-to-me/list?page=1"]);
  expect(sentCount).toBe(0);
  expect(stored.telegramMentionReplyCursors.reply).toEqual({ initialized: true, ids: ["321"] });
});

test("RSS parser extracts NodeSeek post IDs, links, titles, and board names", () => {
  const sandbox = createSandbox();
  const xml = `<rss><channel><item><title><![CDATA[v.ps with gen2]]></title>
    <link>https://www.nodeseek.com/post-12345-1</link>
    <guid>https://www.nodeseek.com/post-12345-1</guid><category>日常</category></item></channel></rss>`;
  const posts = vm.runInContext(`parseNodeSeekRss(${JSON.stringify(xml)})`, sandbox);

  expect(posts).toEqual([{
    id: "12345",
    title: "v.ps with gen2",
    link: "https://www.nodeseek.com/post-12345-1",
    categories: ["日常"]
  }]);
});

test("RSS filters support AND terms, blocked words, and board scopes", () => {
  const sandbox = createSandbox();
  const post = { title: "v.ps gen2 家人", categories: ["日常"] };
  const config = {
    telegramKeywordRules: [
      { terms: ["v.ps", "gen2"], mode: "all" },
      { terms: ["家人"], mode: "any" }
    ],
    telegramBlockedKeywords: [],
    telegramBoardSlugs: ["daily"]
  };
  const matches = vm.runInContext(`matchNodeSeekRssPost(${JSON.stringify(post)}, ${JSON.stringify(config)})`, sandbox);
  expect(matches).toEqual(["v.ps", "gen2", "家人"]);

  const blocked = { ...config, telegramBlockedKeywords: ["家人"] };
  expect(vm.runInContext(`matchNodeSeekRssPost(${JSON.stringify(post)}, ${JSON.stringify(blocked)})`, sandbox)).toEqual([]);
  const otherBoard = { ...config, telegramBoardSlugs: ["trade"] };
  expect(vm.runInContext(`matchNodeSeekRssPost(${JSON.stringify(post)}, ${JSON.stringify(otherBoard)})`, sandbox)).toEqual([]);
});

test("RSS keyword rules support any/all matches and rule-specific excluded terms", () => {
  const sandbox = createSandbox();
  const post = { title: "v.ps gen2 家人 促销", categories: ["日常"] };
  const config = {
    telegramKeywordRules: [
      { terms: ["v.ps", "gen2"], mode: "all", excludeTerms: ["已出"] },
      { terms: ["家人", "求购"], mode: "any", excludeTerms: ["促销"] },
      { terms: ["促销"], mode: "any", excludeTerms: ["v.ps"] },
      { terms: ["缺失", "gen2"], mode: "all" }
    ],
    telegramBlockedKeywords: [],
    telegramBoardSlugs: []
  };

  expect(vm.runInContext(`matchNodeSeekRssPost(${JSON.stringify(post)}, ${JSON.stringify(config)})`, sandbox))
    .toEqual(["v.ps", "gen2"]);
});

test("RSS alias groups are all required and exclusion terms keep substring matching", () => {
  const sandbox = createSandbox();
  const post = { title: "Hytron 一折", categories: [] };
  const baseRule = {
    terms: ["海创", "Hytron", "一折", "1折"],
    termGroups: [["海创", "Hytron"], ["一折", "1折"]],
    mode: "all",
    excludeTerms: []
  };
  const config = { telegramKeywordRules: [baseRule], telegramBlockedKeywords: [], telegramBoardSlugs: [] };
  expect(vm.runInContext(`matchNodeSeekRssPost(${JSON.stringify(post)}, ${JSON.stringify(config)})`, sandbox))
    .toEqual(["Hytron", "一折"]);

  const excluded = { ...config, telegramKeywordRules: [{ ...baseRule, excludeTerms: ["yt"] }] };
  expect(vm.runInContext(`matchNodeSeekRssPost(${JSON.stringify(post)}, ${JSON.stringify(excluded)})`, sandbox)).toEqual([]);
  expect(vm.runInContext(`matchNodeSeekRssPost(${JSON.stringify({ ...post, title: "Hytron" })}, ${JSON.stringify(config)})`, sandbox))
    .toEqual([]);
});

test("RSS does not send new posts when no keyword rule matches", async () => {
  const sentMessages = [];
  const stored = [];
  const xml = `<rss><channel><item><title><![CDATA[完全无关的帖子]]></title>
    <link>https://www.nodeseek.com/post-12345-1</link>
    <guid>https://www.nodeseek.com/post-12345-1</guid><category>日常</category></item></channel></rss>`;
  const sandbox = createSandbox(async (url) => {
    expect(url).toBe("https://rss.nodeseek.com/");
    return { ok: true, text: async () => xml };
  });
  sandbox.deliver = async (kind, text, post) => { sentMessages.push({ kind, text, id: post.id }); };
  sandbox.chrome = { storage: { local: { set: async (value) => stored.push(value) } } };
  const config = {
    telegramRssSeenIds: [],
    telegramRssInitialized: true,
    telegramRssHistory: [],
    telegramKeywordRules: [{ terms: ["台湾"], mode: "any", enabled: true }],
    telegramBlockedKeywords: [],
    telegramBoardSlugs: ["daily"]
  };

  await vm.runInContext(`checkNodeSeekRssPosts(${JSON.stringify(config)}, deliver)`, sandbox);

  expect(sentMessages).toEqual([]);
  expect(stored.at(-1).telegramRssSeenIds).toEqual(["12345"]);
});

test("RSS notifications include the post board", async () => {
  const sentMessages = [];
  const stored = {};
  const xml = `<rss><channel><item><title><![CDATA[关键字云服务器]]></title>
    <link>https://www.nodeseek.com/post-54321-1</link>
    <guid>https://www.nodeseek.com/post-54321-1</guid><category>日常</category></item></channel></rss>`;
  const sandbox = createSandbox(async (url) => {
    expect(url).toBe("https://rss.nodeseek.com/");
    return { ok: true, text: async () => xml };
  });
  sandbox.deliver = async (kind, text, post) => { sentMessages.push({ kind, text, id: post.id }); };
  sandbox.chrome = { storage: { local: {
    get: async (defaults) => ({ ...defaults, ...stored }),
    set: async (values) => Object.assign(stored, values)
  } } };
  const config = {
    telegramRssSeenIds: [],
    telegramRssInitialized: true,
    telegramRssHistory: [],
    telegramKeywordRules: [{ terms: ["关键字"], mode: "any", enabled: true }],
    telegramBlockedKeywords: [],
    telegramBoardSlugs: ["daily"]
  };

  await vm.runInContext(`checkNodeSeekRssPosts(${JSON.stringify(config)}, deliver)`, sandbox);

  expect(sentMessages).toHaveLength(1);
  expect(sentMessages[0].text).toContain("板块：日常");
  expect(sentMessages[0]).toMatchObject({ kind: "rss", id: "54321" });
});

test("each NodeSeek DM uses a fresh inactive notification tab and closes it even on an uncertain result", async () => {
  const sandbox = createSandbox();
  const events = [];
  const listeners = new Set();
  const tabEvent = {
    addListener: (listener) => listeners.add(listener),
    removeListener: (listener) => listeners.delete(listener)
  };
  let nextTabId = 10;
  sandbox.chrome = {
    storage: { local: { get: async (defaults) => defaults } },
    tabs: {
      query: async () => { throw new Error("Existing tabs must not be queried"); },
      create: async (options) => {
        events.push(["create", options]);
        return { id: nextTabId++, status: "loading" };
      },
      get: async (id) => ({ id, status: "complete" }),
      remove: async (id) => { events.push(["close", id]); },
      onUpdated: tabEvent,
      onRemoved: tabEvent
    },
    scripting: {
      executeScript: async ({ target, args }) => {
        events.push(["send", target.tabId, args[0]]);
        return target.tabId === 10 ? [{ result: { ok: true } }] : [];
      }
    }
  };

  await sandbox.sendNodeSeekPrivateMessage("222", "first", false, async () => {});
  await expect(Promise.resolve(sandbox.sendNodeSeekPrivateMessage("222", "second", true, async () => {})))
    .rejects.toThrow("NodeSeek 私信发送结果待核对");
  expect(events).toEqual([
    ["create", { url: "https://www.nodeseek.com/notification", active: false }],
    ["send", 10, { receiverUid: 222, content: "first", markdown: false }],
    ["close", 10],
    ["create", { url: "https://www.nodeseek.com/notification", active: false }],
    ["send", 11, { receiverUid: 222, content: "second", markdown: true }],
    ["close", 11]
  ]);
  expect(listeners.size).toBe(0);
});

test("a stalled HTTP request is aborted and reported as a retryable timeout", async () => {
  const sandbox = createSandbox((_url, options = {}) => new Promise((_resolve, reject) => {
    options.signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  }));

  const result = await vm.runInContext(
    'fetchNodeSeekWithTimeout("https://example.invalid/slow", {}, 5).then(() => null).catch((error) => ({ code: error.code, message: error.message }))',
    sandbox
  );

  expect(result).toEqual({ code: "REQUEST_TIMEOUT", message: "网络请求超时（1 秒）" });

  const bodySandbox = createSandbox(async (_url, options = {}) => ({
    json: () => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => reject(new Error("body aborted")), { once: true });
    })
  }));
  const bodyResult = await vm.runInContext(
    '(async () => { try { const response = await fetchNodeSeekWithTimeout("https://example.invalid/body", {}, 5); await response.json(); return null; } catch (error) { return { code: error.code, message: error.message }; } })()',
    bodySandbox
  );

  expect(bodyResult).toEqual({ code: "REQUEST_TIMEOUT", message: "网络请求超时（1 秒）" });
});

test("activity notification places the post link before mention or reply content", () => {
  const sandbox = createSandbox();
  const text = vm.runInContext(`formatNodeSeekActivityNotification("reply", ${JSON.stringify({
    id: 12,
    post_id: 1054082,
    floor_id: 9,
    commenter_name: "Alice",
    title: "主题标题",
    content: "回复正文"
  })})`, sandbox);

  expect(text.indexOf("https://www.nodeseek.com/post-1054082-1")).toBeGreaterThan(-1);
  expect(text.indexOf("回复: 回复正文")).toBeGreaterThan(text.indexOf("https://www.nodeseek.com/post-1054082-1"));
});

test("new mention and reply notifications are delivered even when already read and split quoted text", async () => {
  for (const kind of ["at", "reply"]) {
    const stored = {
      telegramMentionReplyCursors: { [kind]: { initialized: true, ids: ["11"] } }
    };
    const entry = {
      id: 12,
      comment_id: 301,
      post_id: 456,
      floor_id: 11,
      commenter_id: 99,
      commenter_name: "Alice",
      title: "主题标题",
      content: "API 中的未拆分内容",
      viewed: 1
    };
    const sent = [];
    const requests = [];
    const sandbox = createSandbox(async (url, options) => {
      requests.push({ url, options });
      if (String(url).includes("/api/notification/")) {
        return { ok: true, json: async () => ({ success: true, data: [entry] }) };
      }
      return { ok: true, status: 200, text: async () => "<!doctype html><html></html>" };
    });
    sandbox.chrome = { storage: { local: {
      get: async (defaults) => ({ ...defaults, ...stored }),
      set: async (values) => Object.assign(stored, values)
    } } };
    sandbox.chrome.offscreen = { createDocument: async () => {} };
    sandbox.chrome.runtime = {
      getURL: (path) => path,
      getContexts: async () => [],
      sendMessage: async (message) => ({ ok: true, result: {
        contents: message.comments.map((comment) => ({
          commentId: comment.commentId,
          quote: "引用的原文",
          reply: "新回复正文"
        }))
      } })
    };
    sandbox.fetchLuckyCurrentUser = async () => ({ member_id: "777" });
    sandbox.deliver = async (sentKind, text) => {
      sent.push({ kind: sentKind, text });
    };

    await vm.runInContext(`checkForNewNodeSeekActivity(${JSON.stringify(kind)}, deliver)`, sandbox);

    expect(requests.some(({ url, options }) => url === "https://www.nodeseek.com/post-456-2"
      && options.credentials === "include")).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].kind).toBe(kind);
    expect(sent[0].text).toContain("引用: 引用的原文");
    expect(sent[0].text).toContain("回复: 新回复正文");
    expect(sent[0].text).not.toContain("API 中的未拆分内容");
  }
});

test("the first delivered category wins when mention and reply notifications share a comment", async () => {
  for (const kinds of [["at", "reply"], ["reply", "at"]]) {
    const entries = {
      at: { id: 12, comment_id: 301, post_id: 456, floor_id: 11, commenter_id: 99, commenter_name: "Alice", title: "主题", content: "正文" },
      reply: { id: 13, comment_id: 301, post_id: 456, floor_id: 11, commenter_id: 99, commenter_name: "Alice", title: "主题", content: "正文" }
    };
    const stored = {
      telegramMentionReplyCursors: {
        at: { initialized: true, ids: [] },
        reply: { initialized: true, ids: [] }
      }
    };
    const sentKinds = [];
    const sandbox = createSandbox(async (url) => {
      const kind = String(url).includes("/at-me/list") ? "at" : "reply";
      return { ok: true, json: async () => ({ success: true, data: [entries[kind]] }) };
    });
    sandbox.chrome = { storage: { local: {
      get: async (defaults) => ({ ...defaults, ...stored }),
      set: async (values) => Object.assign(stored, values)
    } } };
    sandbox.fetchLuckyCurrentUser = async () => ({ member_id: "777" });
    sandbox.fetchNodeSeekActivityCommentContents = async (comments) => new Map(
      comments.map((entry) => [String(entry.comment_id), { quote: "", reply: "正文" }])
    );
    sandbox.deliver = async (kind) => { sentKinds.push(kind); };

    for (const kind of kinds) {
      await vm.runInContext(`checkForNewNodeSeekActivity(${JSON.stringify(kind)}, deliver)`, sandbox);
    }

    expect(sentKinds).toEqual([kinds[0]]);
    expect(stored.telegramMentionReplyCursors[kinds[1]].ids).toEqual([String(kinds[1] === "at" ? 12 : 13)]);
  }
});

test("a failed first category does not claim the comment or block its counterpart", async () => {
  const entries = {
    at: { id: 12, comment_id: 301, post_id: 456, floor_id: 11, commenter_id: 99, commenter_name: "Alice", title: "主题", content: "正文" },
    reply: { id: 13, comment_id: 301, post_id: 456, floor_id: 11, commenter_id: 99, commenter_name: "Alice", title: "主题", content: "正文" }
  };
  const stored = {
    telegramMentionReplyCursors: {
      at: { initialized: true, ids: [] },
      reply: { initialized: true, ids: [] }
    }
  };
  let failMention = true;
  const sentKinds = [];
  const sandbox = createSandbox(async (url) => {
    const kind = String(url).includes("/at-me/list") ? "at" : "reply";
    return { ok: true, json: async () => ({ success: true, data: [entries[kind]] }) };
  });
  sandbox.chrome = { storage: { local: {
    get: async (defaults) => ({ ...defaults, ...stored }),
    set: async (values) => Object.assign(stored, values)
  } } };
  sandbox.fetchLuckyCurrentUser = async () => ({ member_id: "777" });
  sandbox.fetchNodeSeekActivityCommentContents = async (comments) => new Map(
    comments.map((entry) => [String(entry.comment_id), { quote: "", reply: "正文" }])
  );
  sandbox.deliver = async (kind) => {
    if (kind === "at" && failMention) {
      failMention = false;
      throw new Error("Telegram 暂时失败");
    }
    sentKinds.push(kind);
  };

  expect(await vm.runInContext('checkForNewNodeSeekActivity("at", deliver)', sandbox)).toMatchObject({ pendingCount: 1 });
  expect(stored.telegramActivityCommentReceipts).toBeUndefined();

  await vm.runInContext('checkForNewNodeSeekActivity("reply", deliver)', sandbox);
  await vm.runInContext('checkForNewNodeSeekActivity("at", deliver)', sandbox);

  expect(sentKinds).toEqual(["reply"]);
  expect(stored.telegramMentionReplyCursors.at.ids).toEqual(["12"]);
  expect(stored.telegramMentionReplyCursors.reply.ids).toEqual(["13"]);
});

test("activity extraction failure does not send incomplete alerts or advance the cursor", async () => {
  const entry = {
    id: 12, comment_id: 301, post_id: 456, floor_id: 11,
    commenter_id: 99, commenter_name: "Alice", title: "主题标题", viewed: 0
  };
  const stored = { telegramMentionReplyCursors: { at: { initialized: true, ids: ["11"] } } };
  const sent = [];
  const sandbox = createSandbox(async (url) => String(url).includes("/api/notification/")
    ? { ok: true, json: async () => ({ success: true, data: [entry] }) }
    : { ok: true, status: 200, text: async () => "<!doctype html><html></html>" });
  sandbox.chrome = { storage: { local: {
    get: async (defaults) => ({ ...defaults, ...stored }),
    set: async (values) => Object.assign(stored, values)
  } } };
  sandbox.chrome.offscreen = { createDocument: async () => {} };
  sandbox.chrome.runtime = {
    getURL: (path) => path,
    getContexts: async () => [],
    sendMessage: async () => ({ ok: false, error: "帖子页暂时无法读取" })
  };
  sandbox.fetchLuckyCurrentUser = async () => ({ member_id: "777" });
  sandbox.deliver = async (...args) => { sent.push(args); };

  expect(await vm.runInContext('checkForNewNodeSeekActivity("at", deliver)', sandbox)).toMatchObject({ pendingCount: 1 });

  expect(sent).toHaveLength(0);
  expect(stored.telegramMentionReplyCursors.at.ids).toEqual(["11"]);
});

test("NodeSeek receipt checks retain the fingerprint of a message sent before its formatting changed", async () => {
  const sandbox = createSandbox();
  const image = "![image](https://cdn.nodeimage.com/test.jpg)";
  const previous = `说明\n\n:::: tabs\n::: tab-item 图一\n${image}\n:::\n::::`;
  const current = `${image}\n\n说明`;
  sandbox.fetchLuckyCurrentUser = async () => ({ member_id: "111" });
  const matching = { sender_id: 111, receiver_id: 222, id: 101, content: previous };
  sandbox.fetchNodeSeekConversationMessages = async () => ({ msgArray: [matching] });

  const sentFingerprint = await sandbox.getNodeSeekOutgoingFingerprint("222", previous);
  const editedFingerprint = await sandbox.getNodeSeekOutgoingFingerprint("222", current);
  expect(editedFingerprint).not.toBe(sentFingerprint);
  expect(await sandbox.findNodeSeekOutgoingMessageByFingerprint("222", sentFingerprint, "100")).toEqual(matching);
});

test("a missing comment body delays only that notification and survives its removal from the list", async () => {
  const older = { id: 12, comment_id: 301, post_id: 456, floor_id: 2, commenter_id: 99 };
  const newer = { id: 13, comment_id: 302, post_id: 456, floor_id: 3, commenter_id: 99 };
  let feed = [newer, older];
  let olderAvailable = false;
  const stored = { telegramMentionReplyCursors: { at: { initialized: true, ids: ["11"] } } };
  const delivered = [];
  const sandbox = createSandbox(async () => ({ ok: true, json: async () => ({ success: true, data: feed }) }));
  sandbox.chrome = { storage: { local: {
    get: async (defaults) => ({ ...defaults, ...stored }),
    set: async (values) => Object.assign(stored, values)
  } } };
  sandbox.fetchLuckyCurrentUser = async () => ({ member_id: "777" });
  sandbox.fetchNodeSeekActivityCommentContents = async (entries) => new Map(entries
    .filter((entry) => entry.id !== 12 || olderAvailable)
    .map((entry) => [String(entry.comment_id), { reply: "正文" }]));
  sandbox.deliver = async (_kind, text) => delivered.push(text);
  const check = () => vm.runInContext('checkForNewNodeSeekActivity("at", deliver)', sandbox);
  expect(await check()).toMatchObject({ pendingCount: 1 });
  expect(delivered).toHaveLength(1);
  expect(delivered[0]).toContain("nshComment=302");
  expect(stored.telegramMentionReplyCursors.at.pendingEntries.map((entry) => entry.id)).toEqual([12]);

  feed = [newer];
  olderAvailable = true;
  stored.telegramRetryStates["nodeseek-activity:at:12"].nextRetryAt = 0;
  expect(await check()).toMatchObject({ pendingCount: 0 });
  expect(delivered).toHaveLength(2);
  expect(delivered[1]).toContain("nshComment=301");
  expect(stored.telegramMentionReplyCursors.at.pendingEntries).toBeUndefined();
});
