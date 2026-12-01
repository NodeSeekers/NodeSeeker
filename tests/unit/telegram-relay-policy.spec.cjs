const { expect, test } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function policySandbox() {
  const files = ["go-relay.js", "telegram-relay-policy.js", "telegram-inbox-policy.js"];
  const state = {};
  const context = vm.createContext({
    URL, crypto, TextEncoder, Uint8Array, structuredClone, setTimeout,
    chrome: { runtime: { sendMessage: async () => {} }, storage: { local: {
      get: async (defaults) => Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, structuredClone(state[key] ?? value)])),
      set: async (next) => Object.assign(state, structuredClone(next)),
      remove: async (keys) => { for (const key of [keys].flat()) delete state[key]; }
    } } }
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../../src/backup-schema.js"), "utf8"), context);
  for (const file of files) vm.runInContext(fs.readFileSync(path.join(__dirname, `../../src/background/${file}`), "utf8"), context);
  vm.runInContext("globalThis.connect = (connection, status) => { goRelayConnection = connection; goRelayStatus = status; };", context);
  return context;
}

const status = { enabled: true, admin_id: "91", account: "47", notifications: { personal: true } };

for (const first of ["failed", "unknown"]) {
  test(`comment fallback handles an ${first} Telegram result without duplicate delivery`, async () => {
    const context = policySandbox();
    const attempts = [];
    const bridge = {
      async request(type, payload) {
        if (type === "telegram.route.get") return payload.peer === "@mention"
          ? { thread: 81, name: "提及", icon: "5379748062124056162" }
          : { thread: 82, name: "回复", icon: "5417915203100613993" };
        if (type === "telegram.submit") {
          attempts.push(payload.params.message_thread_id);
          return payload.params.message_thread_id === 81 ? { state: first, code: first === "failed" ? 400 : undefined }
            : { state: "sent", value: { message_id: 101 } };
        }
        throw new Error(`Unexpected frame ${type}`);
      }
    };
    const event = { account: "47", comment: "5", text: "sample" };
    await assert.rejects(() => context.sendRelayTelegramNotification(bridge, status, { ...event, event: "at:10", peer: "@mention" }));
    const reply = () => context.sendRelayTelegramNotification(bridge, status, { ...event, event: "reply:11", peer: "@reply" });
    if (first === "failed") {
      await reply();
      await reply();
      expect(attempts).toEqual([81, 82]);
    } else {
      await assert.rejects(reply);
      expect(attempts).toEqual([81]);
    }
  });
}

test("the plugin renders /start while keeping paused private replies in the inbox", async () => {
  const context = policySandbox();
  const actions = [];
  const connection = { request: async (type, payload) => {
    if (type === "telegram.inbox.list") return [{ id: 100, thread: 86, text: "private reply" }, { id: 101, text: "/start" }];
    if (type === "telegram.route.get") return { thread: 90 };
    actions.push({ type, payload });
  } };
  context.relayTelegramOperation = async (_connection, _intent, method, params) => {
    actions.push({ method, params });
    return method === "getMyCommands" ? [{ command: "start" }] : {};
  };
  context.connect(connection, { ...status, enabled: false });
  await context.processRelayTelegramInbox(connection);
  expect(actions.filter((entry) => entry.method === "sendMessage").map(({ params }) => params)).toEqual([
    { chat_id: 91, disable_notification: true, text: "已收起旧键盘", reply_markup: { remove_keyboard: true } },
    { chat_id: 91, disable_notification: true, text: "NodeSeeker 已连接", reply_markup: { resize_keyboard: true, keyboard: [[{ text: "打开设置" }, { text: "收起键盘" }]] } },
    expect.objectContaining({ text: "NodeSeek 设置", message_thread_id: 90 })
  ]);
  expect(actions.filter((entry) => entry.type === "telegram.inbox.ack")).toEqual([{ type: "telegram.inbox.ack", payload: { ids: [101] } }]);
});

test("pending Telegram replies recover the NodeSeek account while notification sync is still busy", async () => {
  const context = policySandbox();
  let now = 100_000;
  context.Date = class extends Date { static now() { return now; } };
  let account = "";
  const lookups = [];
  context.relayNodeSeekAccount = async () => {
    lookups.push(now);
    if (!account) throw new Error("temporary NodeSeek request failure");
    return account;
  };
  const relayStatus = {
    ...status, account, telegram_inbox: true, telegram_inbox_active: true, telegram_device_claims: true,
    notifications: { personal: true, interval: 30, rss: true }
  };
  const pending = [];
  const claimed = [];
  const acknowledgements = [];
  const connection = { endpoint: "wss://relay.example.test", async request(type, payload) {
    if (type === "node.status") return { ...relayStatus, account: payload.account };
    if (type === "telegram.inbox.list") return pending;
    if (type === "telegram.inbox.claim") { claimed.push(...payload.ids); return true; }
    if (type === "telegram.route.reverse") return { account, peer: "31", thread: payload };
    if (type === "telegram.inbox.ack") { acknowledgements.push(payload.outcome); return; }
    throw new Error(`Unexpected frame ${type}`);
  } };
  await context.chrome.storage.local.set({ goRelay: { endpoint: connection.endpoint } });
  context.connect(connection, relayStatus);
  let startActivity;
  const activityStarted = new Promise((resolve) => { startActivity = resolve; });
  let finishActivity;
  const activity = new Promise((resolve) => { finishActivity = resolve; });
  context.syncGoRelayActivity = () => { startActivity(); return activity; };
  context.prepareRelayTelegramInboxImage = async () => "https://cdn.nodeimage.com/i/sample.png";
  context.executeGoRelaySend = async (_connection, frame, delivery) => {
    expect(frame.payload.account).toBe("47");
    await delivery.confirm("sent");
  };
  try {
    context.runGoRelaySync(connection);
    await activityStarted;
    await vm.runInContext("relayTelegramInboxWork", context);
    pending.push({ id: 100, thread: 86, image: true }, { id: 101, thread: 86, text: "reply" });
    now += 10_000;
    await context.processRelayTelegramInbox(connection);
    expect(claimed).toEqual([]);
    expect(lookups).toEqual([100_000, 110_000]);

    account = "47";
    now += 5_000;
    await context.processRelayTelegramInbox(connection);
    expect(claimed).toEqual([]);
    expect(lookups).toEqual([100_000, 110_000]);

    now += 5_000;
    await context.processRelayTelegramInbox(connection);
    expect(lookups).toEqual([100_000, 110_000, 120_000]);
    expect(claimed).toEqual([100, 101]);
    expect(acknowledgements).toEqual(["sent", "sent"]);
  } finally {
    finishActivity();
    await vm.runInContext("goRelaySyncWork", context);
  }
});

test("the plugin groups an inbox album and acknowledges only after NodeSeek delivery", async () => {
  const context = policySandbox();
  const actions = [];
  const events = [{ id: 101, thread: 86, image: true, album: "123", received: 1 },
    { id: 100, thread: 86, image: true, album: "123", caption: "caption", received: 1 }];
  const connection = { request: async (type, payload) => {
    if (type === "telegram.inbox.list") return events;
    if (type === "telegram.route.reverse") return { account: "47", peer: "31", thread: payload };
    if (type === "telegram.inbox.ack") actions.push({ ids: payload.ids, outcome: payload.outcome });
  } };
  context.prepareRelayTelegramInboxImage = async (_connection, event) => `https://cdn.nodeimage.com/i/${event.id}.png`;
  context.executeGoRelaySend = async (_connection, frame, delivery) => {
    actions.push(frame.payload);
    await delivery.confirm("sent");
  };
  context.connect(connection, status);
  await context.processRelayTelegramInbox(connection);
  expect(actions).toEqual([
    { account: "47", peer: "31", text: "caption", images: [{ url: "https://cdn.nodeimage.com/i/100.png" }, { url: "https://cdn.nodeimage.com/i/101.png" }] },
    { ids: [100, 101], outcome: "sent" }
  ]);
});

test("a NodeSeek request that never dispatches asks Go to retry its topic later", async () => {
  const context = policySandbox();
  const calls = [];
  const connection = { request: async (type, payload, id) => calls.push({ type, payload, id }) };
  context.executeGoRelaySend = async () => { throw new Error("could not open NodeSeek page"); };
  context.connect(connection, { ...status, topic_state: true });
  vm.runInContext("globalThis.dispatch = (connection, frame) => { onGoRelayFrame(connection, frame); return goRelaySendWork; };", context);
  await context.dispatch(connection, { type: "node.send", id: "tg:27:42", payload: { account: "47", peer: "31", text: "sample" } });
  expect(calls).toEqual([{ type: "node.retry", payload: { account: "47" }, id: "tg:27:42" }]);
});

test("topic deletion is acknowledged only after scoped plugin records are cleared", async () => {
  const context = policySandbox();
  const endpoint = "wss://relay.example.test";
  const deleted = { chatId: "91", topicId: 81 };
  const otherChat = { chatId: "92", topicId: 81 };
  const otherThread = { chatId: "91", topicId: 82 };
  await context.chrome.storage.local.set({
    telegramManagedTopics: [deleted, otherChat, otherThread],
    telegramSettingsTopics: [deleted],
    relayTelegramTopicList: { endpoint, topics: [deleted, otherThread] }
  });
  let pending = [81];
  const bridge = {
    endpoint,
    async request(type, payload) {
      if (type === "topics.deletions") return pending;
      expect(type).toBe("topics.deletions.ack");
      expect(payload).toEqual([81]);
      const stored = await context.chrome.storage.local.get({
        telegramManagedTopics: [], telegramSettingsTopics: [], relayTelegramTopicList: null
      });
      expect(stored.telegramManagedTopics).toEqual([otherChat, otherThread]);
      expect(stored.telegramSettingsTopics).toEqual([]);
      expect(stored.relayTelegramTopicList.topics).toEqual([otherThread]);
      pending = [];
    }
  };
  context.connect(bridge, { configured: true, admin_id: "91", topic_deletion_sync: true });
  await context.syncGoRelayTopicDeletions(bridge);
  expect(pending).toEqual([]);
});


for (const { offline, manuallyPaused, reset } of [
  { offline: true, manuallyPaused: true, reset: false },
  { offline: false, manuallyPaused: true, reset: true },
  { offline: false, manuallyPaused: false, reset: false },
]) {
  test("resuming applies the offline policy without resetting an imported checkpoint " + offline + "/" + manuallyPaused, async () => {
    const context = policySandbox();
    const calls = [];
    await context.chrome.storage.local.set({ goRelay: { manuallyPaused, endpoint: "wss://test.invalid" } });
    const connection = {
      authenticated: true,
      async request(type) {
        calls.push(type);
        return { configured: true, topics: true, webhook_enabled: true, notifications: { offline } };
      }
    };
    context.connect(connection, {});
    context.ensureGoRelayConnection = async () => connection;
    context.resetGoRelayNotificationBaseline = async () => calls.push("reset");
    context.runGoRelaySync = () => {};
    await context.changeGoRelay({ type: "relay:enable" });
    expect(calls).toEqual(["status.get", ...(reset ? ["reset"] : []), "relay.resume"]);
  });
}

test("a lost NodeSeek acknowledgement is reported after reconnect without resending", async () => {
  const context = policySandbox();
  const calls = [];
  let failAck = true;
  const connection = {
    async request(type, payload) {
      if (type === "telegram.inbox.list") return [{ id: 101, thread: 86, text: "test" }];
      if (type === "telegram.route.reverse") return { account: "47", peer: "31", thread: 86 };
      calls.push({ type, payload });
      if (type === "telegram.inbox.ack" && failAck) {
        failAck = false;
        throw new Error("connection lost");
      }
    }
  };
  context.relayNodeSeekAccount = async () => "47";
  context.getNodeSeekSendBaselineMessageId = async () => "100";
  context.getNodeSeekOutgoingFingerprint = async () => "sample-fingerprint";
  context.sendNodeSeekPrivateMessage = async () => calls.push({ type: "NodeSeek POST" });
  context.connect(connection, { ...status, topic_state: true, telegram_delivery_feedback: true });
  await context.processRelayTelegramInbox(connection);
  await context.processRelayTelegramInbox(connection);
  expect(calls.map((item) => item.type)).toEqual([
    "telegram.inbox.progress", "NodeSeek POST", "telegram.inbox.ack", "telegram.inbox.defer", "telegram.inbox.ack"
  ]);
  expect(calls.at(-1).payload).toEqual({ ids: [101], outcome: "sent" });
});

test("a message without a NodeSeek conversation is reported as skipped", async () => {
  const context = policySandbox();
  const calls = [];
  const connection = {
    async request(type, payload) {
      if (type === "telegram.inbox.list") return [{ id: 101, thread: 86, text: "test" }];
      if (type === "telegram.route.reverse") return {};
      calls.push({ type, payload });
    }
  };
  context.connect(connection, { ...status, telegram_delivery_feedback: true });
  await context.processRelayTelegramInbox(connection);
  expect(calls).toEqual([{
    type: "telegram.inbox.ack",
    payload: { ids: [101], outcome: "skipped", reason: "话题没有对应的 NodeSeek 私聊" }
  }]);
});

test("a new management menu disables imported and previously sent menu buttons", async () => {
  const context = policySandbox();
  const removed = [];
  let nextMessage = 200;
  await context.chrome.storage.local.set({
    telegramSettingsTopics: [{ chatId: "91", topicId: "86", menuMessageId: 100 }],
  });
  const connection = { endpoint: "wss://test.invalid", request: async () => {} };
  context.ensureRelayTelegramTopic = async () => ({ thread: 86 });
  context.relayManagementCommands = async () => {};
  context.relayTelegramOperation = async (_connection, _key, method, params) => {
    if (method === "editMessageReplyMarkup") removed.push(params.message_id);
    if (method === "sendMessage" && params.reply_markup?.inline_keyboard) return { message_id: nextMessage++ };
    return {};
  };
  const view = { ...status, telegram_menu_refresh: true };
  await context.handleRelayTelegramManagement(connection, view, 91, { id: 1000 }, "start");
  await context.handleRelayTelegramManagement(connection, view, 91, { id: 1001 }, "start");
  expect(removed).toEqual([100, 200]);
});

test("restoring saved notifications sends a versioned patch only for the paired bot", async () => {
  const context = policySandbox();
  const calls = [];
  await context.chrome.storage.local.set({ goRelay: { token: "paired" } });
  const view = { ...status, configured: true, bot_id: "27", notification_revision: 5 };
  const connection = {
    async request(type, payload) {
      if (type === "status.get") return view;
      calls.push({ type, payload });
      return { ...view, notification_revision: 6, notifications: payload.changes };
    }
  };
  context.ensureGoRelayConnection = async () => connection;
  expect(await context.restoreGoRelayNotificationPolicy({}, { botId: "28", adminId: "91" })).toContain("不匹配");
  expect(await context.restoreGoRelayNotificationPolicy({}, {
    botId: "27", adminId: "91", notifications: { offline: false }
  })).toBe("");
  expect(calls).toEqual([{ type: "notifications.patch", payload: { revision: 5, changes: { offline: false } } }]);
});


test("a new private conversation sends its copyable username before the message", async () => {
  const context = policySandbox();
  const sent = [];
  context.ensureRelayTelegramTopic = async () => ({ thread: 81, name: "sample", intro: true });
  context.relayTelegramOperation = async (_connection, _scope, method, params) => {
    expect(method).toBe("sendMessage");
    sent.push({ text: params.text, entities: params.entities });
  };
  await context.sendRelayTelegramNotification({ request: async () => {} }, status, {
    account: "47", peer: "31", event: "dm:31:101", name: "sample", text: "hello"
  });
  expect(sent).toEqual([
    { text: "sample 开启了和你的私聊", entities: [{ type: "code", offset: 0, length: 6 }] },
    { text: "hello", entities: undefined }
  ]);
});


test("a definite Telegram 503 backs off and retries without replaying unknown sends", async () => {
  const context = policySandbox();
  vm.runInContext("globalThis.now = 100000; Date.now = () => globalThis.now;", context);
  const calls = [];
  const connection = { async request(_type, payload) {
    calls.push(payload.id);
    if (payload.params.text === "unknown") return { state: "unknown" };
    return payload.id.endsWith(":0") ? { state: "failed", code: 503, retry_after: 2 } : { state: "sent", value: true };
  } };
  const send = (text) => context.relayTelegramOperation(connection, [text], "sendMessage", { chat_id: 91, text });
  await assert.rejects(() => send("temporarily unavailable"));
  await assert.rejects(() => send("temporarily unavailable"));
  expect(calls).toHaveLength(1);
  context.now += 5100;
  await send("temporarily unavailable");
  expect(calls.map((id) => id.at(-1))).toEqual(["0", "1"]);
  await assert.rejects(() => send("unknown"));
  context.now += 10000;
  await assert.rejects(() => send("unknown"));
  expect(calls[2]).toBe(calls[3]);
});

test("existing topics refresh their titles and only replace a missing contact icon", async () => {
  const context = policySandbox();
  let stored = { thread: 81, name: "旧名字", icon: "5312241539987020022" };
  const edited = [];
  const connection = { async request(type, value) {
    if (type === "telegram.route.get") return stored;
    if (type === "telegram.route.save") {
      stored = value;
      return;
    }
    expect(type).toBe("telegram.submit");
    expect(value.method).toBe("editForumTopic");
    edited.push(value.params);
    return { state: "sent", value: true };
  } };
  const refresh = () => context.ensureRelayTelegramTopic(connection, { chat_id: 91 }, "31", "47", "新名字", { event: "dm:31:121" });
  await refresh();
  expect(edited).toEqual([{ chat_id: 91, message_thread_id: 81, name: "新名字" }]);
  stored.icon = "";
  await refresh();
  expect(edited[1]).toEqual({ chat_id: 91, message_thread_id: 81, icon_custom_emoji_id: expect.stringMatching(/^\d+$/) });
  expect((await refresh()).icon).toBe(edited[1].icon_custom_emoji_id);
  expect(edited).toHaveLength(2);
});

test("notification text keeps the original message limit and link-preview setting", async () => {
  const context = policySandbox();
  const requests = [];
  const connection = { async request(type, value) {
    expect(type).toBe("telegram.submit");
    requests.push(value.params);
    return { state: "sent" };
  } };
  context.connect(connection, { ...status, telegram_link_preview: true });
  await context.sendRelayTelegramParts(connection, ["notification"], { chat_id: 91 }, "a".repeat(4200), [], false);
  expect(requests).toEqual([{ chat_id: 91, disable_notification: false, text: "a".repeat(4000), link_preview_options: { is_disabled: true } }]);
});

test("reenabling the first recipient resets the baseline after reconnect without changing the offline switch", async () => {
  const context = policySandbox();
  vm.runInContext(`globalThis.NODESEEK_NOTIFICATION_KEYS = {
    mentionReplyCursors: "activity", rssSeenIds: "rssSeen", rssPendingPosts: "rssPending", rssInitialized: "rssReady"
  };`, context);
  const connection = { endpoint: "wss://relay.example.test" };
  const snapshot = { ...status, configured: true, bot_id: "27", notifications: { personal: false, direct: [], offline: true } };
  context.connect(connection, null);
  await context.chrome.storage.local.set({ goRelayCursor: { peers: { "31": "100" } }, activity: { at: "before" }, rssReady: true });
  await context.applyGoRelayStatus(connection, snapshot);
  context.connect(connection, null);
  await context.applyGoRelayStatus(connection, { ...snapshot, notifications: { ...snapshot.notifications, personal: true } });
  await context.applyGoRelayTargetBaseline(connection);
  expect(await context.chrome.storage.local.get({ goRelayCursor: null, activity: null, rssReady: null }))
    .toEqual({ goRelayCursor: null, activity: null, rssReady: null });
  await context.chrome.storage.local.set({ goRelayCursor: { peers: { "31": "101" } } });
  await context.applyGoRelayTargetBaseline(connection);
  expect((await context.chrome.storage.local.get({ goRelayCursor: null })).goRelayCursor.peers["31"]).toBe("101");
});

test("completed legacy replies retain their fingerprint for deduplication after import", async () => {
  const context = policySandbox();
  const endpoint = "wss://relay.example.test";
  const scope = endpoint + "|47";
  const fingerprint = "a".repeat(64);
  await context.chrome.storage.local.set({ goRelay: { endpoint } });
  const message = { sender_id: 47, receiver_id: 31, id: 101, content: "already sent", viewed: false };
  context.getNodeSeekOutgoingFingerprint = async () => fingerprint;
  context.isNodeSeekMessageIdAfter = (id, baseline) => Number(id) > Number(baseline);
  const echo = { userId: "31", originChatId: "91", originTopicId: "81", fingerprint, baselineMessageId: "100", createdAt: Date.now() };
  const legacy = { telegramManagedTopics: [{ chatId: "91", topicId: "81" }], telegramSettingsTopics: [],
    telegramOutgoingMessageEchoes: [
      { ...echo, id: "old-reply", status: "sent" },
      { ...echo, id: "other-chat", originChatId: "92", status: "sent" },
      { ...echo, id: "failed-reply", status: "rejected" }
    ] };
  const connection = { request: async () => {} };
  await context.importGoRelayLegacyState(connection, "47", "91", [{ thread: 81, peer: "31" }], legacy, {});
  const migrated = await context.getGoRelayEchoes(scope);
  expect(migrated.map(([id]) => id)).toEqual(["legacy-echo:old-reply"]);
  expect((await context.reconcileGoRelayEchoes(scope, "47", "31", [message], migrated)).has("101")).toBe(true);
});

test("private messages advance while read markers fail and Go records observation before application", async () => {
  const context = policySandbox();
  const endpoint = "wss://relay.example.test";
  const scope = endpoint + "|47";
  const settings = { endpoint, enabled: true };
  const calls = [];
  const connection = { request: async (type, payload) => {
    expect(type).toBe("telegram.read_state");
    calls.push(payload);
  } };
  context.connect(connection, { ...status, topic_state: true, telegram_inbox_active: true, telegram_transport: true, telegram_read_feedback: true });
  await context.chrome.storage.local.set({ goRelay: settings, goRelayCursor: { scope, peers: { "31": "100" } },
    goRelayEchoes: { [scope]: { reply: { peer: "31", messageId: "101", readState: "unread", updatedAt: Date.now() } } }
  });
  context.getConversationPeerId = () => "31";
  context.getConversationMemberName = () => "contact";
  context.isNodeSeekMessageIdAfter = (id, cursor) => Number(id) > Number(cursor);
  context.goRelayShouldSilence = async () => false;
  context.fetchNodeSeekWithTimeout = async () => ({ ok: true, json: async () => ({ success: true, msgArray: [{ max_id: 102 }] }) });
  context.fetchNodeSeekConversationMessages = async () => ({ msgArray: [
    { id: 101, sender_id: 47, receiver_id: 31, viewed: true },
    { id: 102, sender_id: 31, receiver_id: 47 }
  ] });
  const sent = [];
  let marker = "error";
  context.relayGoPrivateMessage = async (_client, _account, _peer, _name, item) => { sent.push(item.id); };
  context.syncRelayTelegramReadMarker = async () => {
    if (marker === "error") throw new Error("Telegram rate limit");
    return marker === "missing" ? 0 : 81;
  };
  const sync = async () => {
    await context.syncGoRelayPrivateMessages(connection, settings, "47");
    await connection.readMarkerWork;
  };
  await sync();
  expect(sent).toEqual([102]);
  expect((await context.chrome.storage.local.get({ goRelayCursor: null })).goRelayCursor.peers["31"]).toBe("102");
  marker = "missing";
  await sync();
  const observation = { account: "47", peer: "31", id: "101", state: "read" };
  expect(calls).toEqual([observation, observation]);
  marker = "ready";
  await sync();
  await sync();
  expect(calls).toEqual([observation, observation, observation, { ...observation, thread: 81 }]);
  expect(sent).toEqual([102]);
});


test("a queued long notification recovers from its old confirmed length rejection", async () => {
  const context = policySandbox();
  vm.runInContext("globalThis.now = 100000; Date.now = () => globalThis.now;", context);
  const submitted = [];
  const connection = { async request(type, value) {
    if (type === "telegram.result") return { state: "failed", code: 400, description: "Bad Request: message is too long" };
    expect(type).toBe("telegram.submit");
    submitted.push(value);
    if (value.id.endsWith(":0")) throw Object.assign(new Error("old parameters"), { relayRequestRejected: true });
    return { state: "sent" };
  } };
  const send = () => context.sendRelayTelegramParts(connection, ["pending"], { chat_id: 91 }, "a".repeat(4200), [], false);
  await assert.rejects(send);
  context.now += 5100;
  await send();
  expect(submitted.map((value) => [value.id.at(-1), value.params.text.length])).toEqual([["0", 4000], ["1", 4000]]);
});


test("connecting clears saved channel Direct destinations without changing personal settings", async () => {
  const context = policySandbox();
  const calls = [];
  const remote = {
    ...status, configured: true, bot_id: "27", notification_revision: 4,
    notifications: { personal: true, private: true, direct: [{ chatId: "-100200", topicId: "4" }] }
  };
  const connection = { endpoint: "wss://relay.example.test", async request(type, value) {
    calls.push({ type, value });
    return { ...remote, notification_revision: 5, notifications: { personal: true, private: true } };
  } };
  context.connect(connection, null);
  await context.applyGoRelayStatus(connection, remote);
  await context.applyGoRelayStatus(connection, remote);
  expect(calls).toEqual([{ type: "notifications.patch", value: { revision: 4, changes: { direct: [] } } }]);
});

test("stale channel settings cannot produce a Direct send", async () => {
  const context = policySandbox();
  const calls = [];
  const connection = { async request(type, value) {
    calls.push({ type, value });
    if (type === "telegram.route.get") return { thread: 81, name: "监控", icon: "5309965701241379366" };
    return { state: "sent", value: { message_id: 340 } };
  } };
  const oldSettings = { personal: true, direct: [{ chatId: "-100200", topicId: "4" }] };
  const alert = { account: "47", peer: "@rss", event: "rss:150", name: "监控", text: "样例" };
  await context.sendRelayTelegramNotification(connection, { ...status, notifications: { ...oldSettings, personal: false } }, alert);
  expect(calls).toHaveLength(0);
  await context.sendRelayTelegramNotification(connection, { ...status, notifications: oldSettings }, alert);
  expect(calls.filter((call) => call.type === "telegram.submit").map((call) => call.value.params)).toEqual([
    { chat_id: 91, message_thread_id: 81, disable_notification: false, text: "样例" }
  ]);
});

test("restoring a backup cannot reactivate channel Direct", async () => {
  const context = policySandbox();
  const calls = [];
  const remote = { ...status, configured: true, bot_id: "27", notification_revision: 4 };
  const connection = { endpoint: "wss://relay.example.test", async request(type, value) {
    if (type === "status.get") return remote;
    calls.push({ type, value });
    return { ...remote, notification_revision: 5, notifications: { private: false } };
  } };
  await context.chrome.storage.local.set({ goRelay: { endpoint: connection.endpoint, token: "device" } });
  context.ensureGoRelayConnection = async () => connection;
  context.connect(connection, null);
  const checked = await context.restoreGoRelayNotificationPolicy({}, {
    botId: "27", adminId: "91", notifications: { private: false, direct: [{ chatId: "-100200", topicId: "4" }] }
  });
  expect(checked).toBe("");
  expect(calls).toEqual([{ type: "notifications.patch", value: { revision: 4, changes: { private: false, direct: [] } } }]);
});


for (const hasGeneration of [false, true]) {
  test("deleted topics create a fresh thread and reuse the same request after reconnect " + hasGeneration, async () => {
    const context = policySandbox();
    const operations = new Map();
    let stored = {};
    let retired = 0;
    let created = 0;
    let loseAck = false;
    const connection = { async request(type, params) {
      if (type === "telegram.route.get") return stored;
      if (type === "telegram.route.save") {
        if (retired && params.thread === retired) {
          throw Object.assign(new Error("Telegram topic was deleted"), { relayRequestRejected: true });
        }
        if (loseAck) {
          loseAck = false;
          throw new Error("connection lost while saving the mapping");
        }
        stored = params;
        return;
      }
      expect(type).toBe("telegram.submit");
      if (!operations.has(params.id)) {
        operations.set(params.id, { state: "sent", value: { message_thread_id: 81 + created++ } });
      }
      return operations.get(params.id);
    } };
    const ensure = () => context.ensureRelayTelegramTopic(connection, { chat_id: 91 }, "@settings", "", "");
    expect((await ensure()).thread).toBe(81);
    retired = 81;
    stored = hasGeneration ? { generation: retired } : {};
    loseAck = true;
    await assert.rejects(ensure, /connection lost/);
    expect((await ensure()).thread).toBe(82);
    expect(created).toBe(2);
  });
}

test("the system account ID survives missing labels and uncategorized alerts follow the private switch", async () => {
  const context = policySandbox();
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../../src/background/nodeseek-notifications.js"), "utf8"), context);
  const connection = {};
  const settings = { endpoint: "wss://relay.example.test", enabled: true };
  const scope = settings.endpoint + "|47";
  const view = { ...status, topic_state: true, telegram_inbox_active: true, telegram_transport: true,
    notifications: { private: true, feed: false, like: true, follow: false } };
  context.connect(connection, view);
  await context.chrome.storage.local.set({ goRelay: settings, goRelayCursor: { scope, peers: { "31": "100" } } });
  context.goRelayShouldSilence = async () => false;
  let label = "系统通知";
  let messages = [{ id: 101, sender_id: 31, receiver_id: 47, content: "给你点赞" }];
  context.fetchNodeSeekWithTimeout = async () => ({ ok: true, json: async () => ({ success: true, msgArray: [
    { sender_id: 31, receiver_id: 47, sender_name: label, max_id: messages.at(-1).id }
  ] }) });
  context.fetchNodeSeekConversationMessages = async () => ({ msgArray: messages });
  const sent = [];
  context.sendRelayTelegramNotification = async (_connection, _status, notice) => sent.push([notice.peer, notice.text]);
  await context.syncGoRelayPrivateMessages(connection, settings, "47");
  label = "";
  messages = [
    { id: 102, sender_id: 31, receiver_id: 47, content: "给你投喂" },
    { id: 103, sender_id: 31, receiver_id: 47, content: "一条站务提醒" }
  ];
  context.connect(connection, view);
  await context.syncGoRelayPrivateMessages(connection, settings, "47");
  expect(sent).toEqual([["@system", "给你点赞"], ["@system", "一条站务提醒"]]);
});

test("activating system notifications from a disabled message monitor starts a fresh baseline", async () => {
  const context = policySandbox();
  await context.chrome.storage.local.set({ goRelayCursor: { peers: { "31": "100" } } });
  const disabled = { private: false, follow: false, feed: false, like: false };
  await context.rebaselineGoRelayNotifications(disabled, { ...disabled, feed: true });
  expect((await context.chrome.storage.local.get({ goRelayCursor: null })).goRelayCursor).toBeNull();
});

test("an ambiguous private send is parked durably before later messages in the same thread advance", async () => {
  const context = policySandbox();
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../../src/background/nodeseek-notifications.js"), "utf8"), context);
  const settings = { endpoint: "wss://relay.example.test", enabled: true };
  const scope = settings.endpoint + "|47";
  const view = { ...status, topic_state: true, telegram_inbox_active: true, telegram_transport: true,
    telegram_delivery_review: true };
  const calls = [];
  let failReview = true;
  const connection = { async request(type, data) {
    calls.push({ type, data });
    if (type === "telegram.delivery.reviewed") return data.message_id === "101";
    expect(type).toBe("telegram.delivery.review");
    if (failReview) throw new Error("could not store the review");
  } };
  context.connect(connection, view);
  await context.chrome.storage.local.set({ goRelay: settings, goRelayCursor: { scope, peers: { "31": "100" } } });
  context.goRelayShouldSilence = async () => false;
  context.fetchNodeSeekWithTimeout = async () => ({ ok: true, json: async () => ({ success: true, msgArray: [
    { sender_id: 31, receiver_id: 47, sender_name: "Contact", max_id: 102 }
  ] }) });
  context.fetchNodeSeekConversationMessages = async () => ({ msgArray: [101, 102].map((id) => ({
    id, sender_id: 31, receiver_id: 47, content: "message " + id
  })) });
  const sent = [];
  context.sendRelayTelegramNotification = async (_connection, _status, notice) => {
    sent.push(notice.event);
    if (notice.event.endsWith(":101")) throw Object.assign(new Error("unknown receipt"), {
      telegramDeliveryState: "unknown", telegramOperationId: "send-101", telegramMethod: "sendMessage"
    });
  };
  const sync = () => context.syncGoRelayPrivateMessages(connection, settings, "47");
  await assert.rejects(sync, /could not store/);
  expect((await context.chrome.storage.local.get({ goRelayCursor: null })).goRelayCursor.peers["31"]).toBe("100");
  expect(sent).toEqual(["dm:31:101"]);
  failReview = false;
  await sync();
  expect(sent).toEqual(["dm:31:101", "dm:31:101", "dm:31:102"]);
  expect(calls[1].data).toMatchObject({ message_id: "101", operation_id: "send-101", notification: { text: "message 101" } });
  expect((await context.chrome.storage.local.get({ goRelayCursor: null })).goRelayCursor.peers["31"]).toBe("102");
  await context.chrome.storage.local.set({ goRelayCursor: { scope, peers: { "31": "100" } } });
  context.connect(connection, { ...view, delivery_reviews: 1 });
  sent.length = 0;
  await sync();
  expect(sent).toEqual(["dm:31:102"]);
});

for (const nextState of ["sent", "unknown"]) {
  test("manual delivery review resumes the original topic when the next image is " + nextState, async () => {
    const context = policySandbox();
    const photo1 = "https://img.example.test/first.png";
    const photo2 = "https://img.example.test/second.png";
    const review = {
      peer: "31", message_id: "105", revision: 2, thread: 86,
      notification: {
        account: "47", event: "dm:31:105", peer: "31", name: "Sender",
        text: "", images: [photo1, photo2]
      }
    };
    const original = await context.relayTelegramOperationKey(["47", "dm:31:105", 91, 0, 86, "photo", 0]) + ":0";
    const nextId = await context.relayTelegramOperationKey(["47", "dm:31:105", 91, 0, 86, "photo", 1]) + ":0";
    const actualSends = [];
    const decisions = [];
    const connection = { request: async (type, payload) => {
      if (type === "telegram.delivery.next") return decisions.length ? null : review;
      if (type === "telegram.delivery.resolve") return decisions.push(payload);
      if (type === "telegram.submit") {
        expect(payload.params.message_thread_id).toBe(86);
        if (payload.id === original) return { state: "sent" };
        expect(payload.id).toBe(nextId);
        actualSends.push(payload.params.photo);
        return { state: nextState };
      }
      throw new Error("Review used a different delivery path: " + type);
    } };
    context.connect(connection, status);
    await context.continueGoRelayReviews(connection, "47");
    expect(actualSends).toEqual([photo2]);
    expect(decisions).toEqual([{
      peer: "31", message_id: "105", revision: 2,
      ...(nextState === "sent" ? { action: "complete" } : { action: "repark", operation_id: nextId })
    }]);
  });
}

test("one Telegram reply is dispatched by only one of two connected browsers", async () => {
  const clients = [policySandbox(), policySandbox()];
  const event = { id: 101, thread: 86, text: "reply", sequence: 1 };
  let owner;
  const sent = [];
  await Promise.all(clients.map(async (context, index) => {
    const connection = { request: async (type) => {
      if (type === "telegram.inbox.list") return [event];
      if (type === "telegram.inbox.claim") {
        if (owner == null) owner = index;
        return owner === index;
      }
      if (type === "telegram.route.reverse") return { account: "47", peer: "31", thread: 86 };
      throw new Error("Unexpected request: " + type);
    } };
    context.deliverRelayTelegramInboxMessage = async () => sent.push(index);
    context.connect(connection, { ...status, telegram_device_claims: true });
    await context.processRelayTelegramInbox(connection);
  }));
  expect(sent).toEqual([owner]);
});

test("only the sending browser suppresses its reply and offline settings stay independent", async () => {
  const a = policySandbox();
  const b = policySandbox();
  const scope = "fixed-endpoint|47";
  const fingerprint = "sample-fingerprint";
  const messages = [{ id: "105", sender_id: "47", receiver_id: "31", content: "reply" }];
  a.getNodeSeekOutgoingFingerprint = b.getNodeSeekOutgoingFingerprint = async () => fingerprint;
  a.isNodeSeekMessageIdAfter = b.isNodeSeekMessageIdAfter = (id, baseline) => Number(id) > Number(baseline);
  await a.updateGoRelayEcho(scope, "reply-job", () => ({
    peer: "31", baseline: "104", fingerprint, updatedAt: Date.now()
  }));
  const reflectedA = await a.reconcileGoRelayEchoes(scope, "47", "31", messages, await a.getGoRelayEchoes(scope));
  const reflectedB = await b.reconcileGoRelayEchoes(scope, "47", "31", messages, await b.getGoRelayEchoes(scope));
  expect(reflectedA.has("105")).toBe(true);
  expect(reflectedB.has("105")).toBe(false);

  await a.chrome.storage.local.set({ telegramOfflineMessageSyncEnabled: false });
  await b.chrome.storage.local.set({ telegramOfflineMessageSyncEnabled: true });
  const shared = { ...status, telegram_device_claims: true };
  expect(await a.shouldReplayGoRelayOfflineMessages(shared)).toBe(false);
  expect(await b.shouldReplayGoRelayOfflineMessages(shared)).toBe(true);
});


test("NodeSeek welcomes a newly observed incoming conversation once and skips old or self-initiated conversations", async () => {
  const context = policySandbox();
  vm.runInContext(fs.readFileSync(path.join(__dirname, "../../src/background/nodeseek-notifications.js"), "utf8"), context);
  const settings = { endpoint: "wss://relay.example.test", enabled: true };
  const view = { ...status, conversation_presets: true, notifications: { private: true, personal: true } };
  const attempts = [];
  const newConnection = () => ({ async request(type, payload) {
    expect(type).toBe("node.preset.welcome");
    attempts.push(payload.peer);
  } });
  let connection = newConnection();
  const messages = {
    "31": [{ id: 100, sender_id: 31, receiver_id: 47 }]
  };
  context.connect(connection, view);
  context.getGoRelaySettings = async () => settings;
  context.fetchNodeSeekWithTimeout = async () => ({ ok: true, json: async () => ({
    success: true,
    msgArray: Object.entries(messages).map(([peer, rows]) => ({
      sender_id: peer, receiver_id: 47, sender_name: "sample", max_id: rows.at(-1).id
    }))
  }) });
  context.fetchNodeSeekConversationMessages = async (peer) => ({ msgArray: messages[peer] });
  context.relayGoPrivateMessage = async () => {};
  const poll = () => context.syncGoRelayPrivateMessages(connection, settings, "47");

  await poll();
  messages["31"].push({ id: 101, sender_id: 31, receiver_id: 47 });
  messages["32"] = [{ id: 102, sender_id: 32, receiver_id: 47 }, { id: 103, sender_id: 32, receiver_id: 47 }];
  messages["33"] = [{ id: 104, sender_id: 47, receiver_id: 33 }, { id: 105, sender_id: 33, receiver_id: 47 }];
  await poll();
  await poll();
  expect(attempts).toEqual(["32"]);

  connection = newConnection();
  context.connect(connection, view);
  messages["34"] = [{ id: 106, sender_id: 34, receiver_id: 47 }];
  await poll();
  await poll();
  expect(attempts).toEqual(["32"]);
});

test("a preset cannot dispatch a NodeSeek POST when another browser owns its send claim", async () => {
  const context = policySandbox();
  const requests = [];
  const settings = { endpoint: "wss://relay.example.test", enabled: true };
  const connection = { async request(method) { requests.push(method); return false; } };
  context.connect(connection, { ...status, topic_state: true, conversation_presets: true });
  context.getGoRelaySettings = async () => settings;
  context.relayNodeSeekAccount = async () => "47";
  context.getNodeSeekSendBaselineMessageId = async () => "100";
  context.getNodeSeekOutgoingFingerprint = async () => "a".repeat(64);
  context.sendNodeSeekPrivateMessage = async () => { throw new Error("unexpected NodeSeek POST"); };

  await context.executeGoRelaySend(connection, {
    id: "preset-ns:27:91:welcome:47:31:0",
    payload: { account: "47", peer: "31", text: "welcome" }
  });
  expect(requests).toEqual(["node.preset.begin"]);
});
