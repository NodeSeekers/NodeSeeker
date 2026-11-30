// Keep persisted key names to retain existing rules, cursors and history after an upgrade.
const NODESEEK_NOTIFICATION_KEYS = {
  keywords: "telegramKeywordRules",
  blockedKeywords: "telegramBlockedKeywords",
  boards: "telegramBoardSlugs",
  retryStates: "telegramRetryStates",
  mentionReplyCursors: "telegramMentionReplyCursors",
  activityCommentReceipts: "telegramActivityCommentReceipts",
  rssSeenIds: "telegramRssSeenIds",
  rssPendingPosts: "telegramRssPendingPosts",
  rssInitialized: "telegramRssInitialized",
  rssHistory: "telegramRssHistory",
};

const NODESEEK_RSS_URL = "https://rss.nodeseek.com/";

const NODESEEK_RSS_HISTORY_LIMIT = 100;

const NODESEEK_RSS_SEEN_LIMIT = 500;

const NODESEEK_ACTIVITY_CURSOR_LIMIT = 500;

const NODESEEK_ACTIVITY_COMMENT_RECEIPT_LIMIT = 1000;

const NODESEEK_ACTIVITY_PAGE_LIMIT = 20;

const NODESEEK_ACTIVITY_PAGE_SIZE = 10;

const NODESEEK_REQUEST_TIMEOUT_MS = 15 * 1000;

const NODESEEK_OFFSCREEN_PARSER_PATH = "src/background/nodeseek-notification-offscreen.html";

const NODESEEK_OFFSCREEN_PARSER_TARGET = "nsh:nodeseek-notification-offscreen";

const NODESEEK_ACTIVITY_ENDPOINTS = Object.freeze({
  at: "/api/notification/at-me/list",
  reply: "/api/notification/reply-to-me/list"
});

let nodeSeekOffscreenParserSetupPromise = null;

const NODESEEK_BOARD_NAMES = {
  daily: "日常",
  tech: "技术",
  info: "情报",
  review: "测评",
  trade: "交易",
  carpool: "拼车",
  promo: "推广",
  life: "生活",
  dev: "Dev",
  "photo-share": "贴图",
  expose: "曝光",
  inner: "内版",
  sandbox: "沙盒"
};

async function fetchNodeSeekWithTimeout(input, options = {}, timeoutMs = NODESEEK_REQUEST_TIMEOUT_MS) {
  const controller = new AbortController();
  const externalSignal = options?.signal;
  const abortFromExternalSignal = () => controller.abort(externalSignal.reason);
  if (externalSignal?.aborted) abortFromExternalSignal();
  else externalSignal?.addEventListener("abort", abortFromExternalSignal, { once: true });
  let timeoutId = setTimeout(() => {
    controller.abort("timeout");
    externalSignal?.removeEventListener("abort", abortFromExternalSignal);
  }, timeoutMs);
  const cleanup = () => {
    clearTimeout(timeoutId);
    timeoutId = 0;
    externalSignal?.removeEventListener("abort", abortFromExternalSignal);
  };
  const toTimeoutError = () => {
    const error = new Error(`网络请求超时（${Math.ceil(timeoutMs / 1000)} 秒）`);
    error.code = "REQUEST_TIMEOUT";
    return error;
  };
  try {
    const response = await fetch(input, { ...options, signal: controller.signal });
    for (const method of ["json", "text", "blob", "arrayBuffer", "formData"]) {
      if (typeof response?.[method] !== "function") continue;
      const readBody = response[method].bind(response);
      response[method] = async (...args) => {
        try {
          return await readBody(...args);
        } catch (error) {
          if (controller.signal.reason === "timeout") throw toTimeoutError();
          throw error;
        } finally {
          cleanup();
        }
      };
    }
    return response;
  } catch (error) {
    cleanup();
    if (controller.signal.reason === "timeout") throw toTimeoutError();
    throw error;
  }
}

function promiseWithTimeout(promise, timeoutMs, label = "操作") {
  let timeoutId;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timeoutId = setTimeout(() => reject(new Error(`${label}超时（${Math.ceil(timeoutMs / 1000)} 秒）`)), timeoutMs);
    })
  ]).finally(() => clearTimeout(timeoutId));
}

function getNodeSeekSystemNotificationCategory(content) {
  const text = String(content || "");
  if (text.includes("关注的用户")) return "follow";
  if (text.includes("投喂")) return "feed";
  if (text.includes("点赞")) return "like";
  return "";
}

async function isNodeSeekRetryDue(keyValue) {
  const key = String(keyValue || "").trim();
  if (!key) return true;
  const stored = await chrome.storage.local.get({ [NODESEEK_NOTIFICATION_KEYS.retryStates]: {} });
  const state = stored[NODESEEK_NOTIFICATION_KEYS.retryStates]?.[key];
  return (Number(state?.nextRetryAt) || 0) <= Date.now();
}

const nodeSeekStorageMutationTails = new Map();

function serializeNodeSeekStorageMutation(key, operation) {
  const previous = nodeSeekStorageMutationTails.get(key) || Promise.resolve();
  const task = previous.catch(() => {}).then(operation);
  nodeSeekStorageMutationTails.set(key, task);
  return task.finally(() => {
    if (nodeSeekStorageMutationTails.get(key) === task) nodeSeekStorageMutationTails.delete(key);
  });
}

function recordNodeSeekRetryFailure(keyValue, error) {
  return serializeNodeSeekStorageMutation("retries", () => recordNodeSeekRetryFailureUnlocked(keyValue, error));
}

async function recordNodeSeekRetryFailureUnlocked(keyValue, error) {
  const key = String(keyValue || "").trim();
  if (!key) return 0;
  const stored = await chrome.storage.local.get({ [NODESEEK_NOTIFICATION_KEYS.retryStates]: {} });
  const states = { ...(stored[NODESEEK_NOTIFICATION_KEYS.retryStates] || {}) };
  const previous = states[key] || {};
  const failureCount = (Number(previous.failureCount) || 0) + 1;
  const retryAfterSeconds = Number(error?.retryAfterSeconds) || 0;
  const delayMs = retryAfterSeconds > 0
    ? Math.max(1000, retryAfterSeconds * 1000)
    : Math.min(10_000 * (2 ** Math.min(failureCount - 1, 5)), 5 * 60 * 1000);
  states[key] = {
    failureCount,
    nextRetryAt: Date.now() + delayMs,
    lastError: String(error?.message || error || "请求失败").slice(0, 300)
  };
  await chrome.storage.local.set({ [NODESEEK_NOTIFICATION_KEYS.retryStates]: states });
  return delayMs;
}

function clearNodeSeekRetryState(keyValue) {
  return serializeNodeSeekStorageMutation("retries", () => clearNodeSeekRetryStateUnlocked(keyValue));
}

async function clearNodeSeekRetryStateUnlocked(keyValue) {
  const key = String(keyValue || "").trim();
  if (!key) return;
  const stored = await chrome.storage.local.get({ [NODESEEK_NOTIFICATION_KEYS.retryStates]: {} });
  const states = { ...(stored[NODESEEK_NOTIFICATION_KEYS.retryStates] || {}) };
  if (!Object.hasOwn(states, key)) return;
  delete states[key];
  await chrome.storage.local.set({ [NODESEEK_NOTIFICATION_KEYS.retryStates]: states });
}

async function runNodeSeekRetriableOperation(key, operation) {
  if (!await isNodeSeekRetryDue(key)) return false;
  try {
    await operation();
    await clearNodeSeekRetryState(key);
    return true;
  } catch (error) {
    await recordNodeSeekRetryFailure(key, error);
    throw error;
  }
}

async function checkForNewNodeSeekActivity(kind, deliver) {
  const endpoint = NODESEEK_ACTIVITY_ENDPOINTS[kind];
  if (!endpoint) throw new Error("未知的通知类型");

  const cursorState = await chrome.storage.local.get({ [NODESEEK_NOTIFICATION_KEYS.mentionReplyCursors]: {} });
  const storedCursors = cursorState[NODESEEK_NOTIFICATION_KEYS.mentionReplyCursors];
  const cursor = normalizeNodeSeekActivityCursor(storedCursors?.[kind]);
  const wasInitialized = cursor.initialized;
  const knownIds = new Set(cursor.ids);
  const queued = new Map(cursor.pendingEntries.map((entry) => [normalizeNodeSeekActivityId(entry.id), entry]));
  const discoveredIds = [];
  const candidates = [];
  const candidateIds = new Set();
  const pageSignatures = new Set();
  let reachedKnownEntry = false;

  for (let page = 1; page <= NODESEEK_ACTIVITY_PAGE_LIMIT; page += 1) {
    const response = await fetchNodeSeekWithTimeout(`https://www.nodeseek.com${endpoint}?page=${page}`, {
      credentials: "include",
      headers: { Accept: "application/json" }
    });
    if (!response.ok) throw new Error(`NodeSeek 接口返回 HTTP ${response.status}`);
    const result = await response.json();
    if (result?.success !== true || !Array.isArray(result.data)) {
      throw new Error("NodeSeek 通知接口响应格式异常");
    }
    const entries = result.data;
    if (entries.length === 0) break;

    const pageIds = entries.map((entry) => normalizeNodeSeekActivityId(entry?.id)).filter(Boolean);
    const signature = pageIds.join(",");
    if (!signature || pageSignatures.has(signature)) break;
    pageSignatures.add(signature);

    for (const entry of entries) {
      const id = normalizeNodeSeekActivityId(entry?.id);
      if (!id) continue;
      discoveredIds.push(id);
      queued.delete(id);
      if (knownIds.has(id)) {
        reachedKnownEntry = true;
      } else if (wasInitialized && !candidateIds.has(id)) {
        candidateIds.add(id);
        candidates.push(entry);
      }
    }

    if (reachedKnownEntry || entries.length < NODESEEK_ACTIVITY_PAGE_SIZE) break;
  }

  // First activation records existing notifications without sending historical alerts.
  if (!wasInitialized) {
    await saveNodeSeekActivityCursor(kind, discoveredIds, cursor);
    return;
  }

  // The notification ID, not NodeSeek's current read state, determines whether
  // this event is new. Users may open the mention/reply in NodeSeek before the
  // next poll; filtering by `viewed` would then consume the cursor without alerting.
  const newEntries = [...candidates.reverse(), ...queued.values()];
  newEntries.sort((left, right) => Number(left.id) - Number(right.id));
  if (candidates.length) await saveNodeSeekActivityCursor(kind, [], cursor, newEntries);
  let currentUserId = "";
  if (newEntries.length > 0) {
    currentUserId = String((await fetchLuckyCurrentUser("https://www.nodeseek.com/"))?.member_id || "").trim();
    if (!currentUserId) {
      throw new Error("无法确认当前 NodeSeek 账号，已跳过通知以避免误报");
    }
  }

  // Entries from the API are newest-first; send oldest-first when a poll finds several.
  const notificationEntries = newEntries.filter((entry) => {
    return normalizeNodeSeekActivityId(entry.commenter_id) !== currentUserId;
  });
  // Mention and reply endpoints can report the same comment; the first successful delivery owns it.
  const commentReceipts = notificationEntries.length > 0
    ? await getNodeSeekActivityCommentReceipts()
    : {};
  const pendingNotificationEntries = notificationEntries.filter((entry) => {
    const receiptKey = getNodeSeekActivityCommentReceiptKey(currentUserId, entry.comment_id);
    return !receiptKey || !commentReceipts[receiptKey];
  });
  const retryState = await chrome.storage.local.get({ [NODESEEK_NOTIFICATION_KEYS.retryStates]: {} });
  const dueEntries = pendingNotificationEntries.filter((entry) =>
    (Number(retryState[NODESEEK_NOTIFICATION_KEYS.retryStates]?.[`nodeseek-activity:${kind}:${entry.id}`]?.nextRetryAt) || 0) <= Date.now());
  const activityContents = await fetchNodeSeekActivityCommentContents(dueEntries, { allowMissing: true });
  const unprocessed = new Set();
  let lastDeliveredAt = 0;
  for (const entry of pendingNotificationEntries) {
    const id = normalizeNodeSeekActivityId(entry.id);
    const retryKey = `nodeseek-activity:${kind}:${id}`;
    const receiptKey = getNodeSeekActivityCommentReceiptKey(currentUserId, entry.comment_id);
    if (receiptKey && commentReceipts[receiptKey]) continue;
    try {
      const completed = await runNodeSeekRetriableOperation(retryKey, async () => {
        if (!normalizeNodeSeekActivityId(entry.commenter_id)) throw new Error("通知缺少作者 ID");
        const commentId = normalizeNodeSeekActivityId(entry.comment_id);
        const extracted = activityContents.get(commentId);
        if (commentId && normalizeNodeSeekActivityId(entry.post_id) && !extracted) {
          throw activityContents.errors?.get(commentId) || new Error("NodeSeek 通知楼层正文缺失，稍后重试");
        }
        await deliver(kind, formatNodeSeekActivityNotification(kind, {
          ...entry,
          quote: extracted?.quote || "",
          content: String(extracted?.reply || entry.content || "")
        }), entry);
      });
      if (!completed) {
        unprocessed.add(id);
        continue;
      }
      lastDeliveredAt = Date.now();
      if (receiptKey) {
        commentReceipts[receiptKey] = lastDeliveredAt;
        await saveNodeSeekActivityCommentReceipts(commentReceipts);
      }
    } catch (_error) {
      unprocessed.add(id);
    }
  }
  const processedIds = [...discoveredIds, ...newEntries.map((entry) => normalizeNodeSeekActivityId(entry.id))]
    .filter((id) => !unprocessed.has(id));
  await saveNodeSeekActivityCursor(kind, processedIds, cursor, newEntries.filter((entry) => unprocessed.has(normalizeNodeSeekActivityId(entry.id))));
  return { pendingCount: unprocessed.size, discoveredCount: candidates.length, lastDeliveredAt };
}

function normalizeNodeSeekActivityCursor(value) {
  const ids = Array.isArray(value?.ids)
    ? [...new Set(value.ids.map(normalizeNodeSeekActivityId).filter(Boolean))].slice(0, NODESEEK_ACTIVITY_CURSOR_LIMIT)
    : [];
  return { initialized: value?.initialized === true, ids, pendingEntries: Array.isArray(value?.pendingEntries)
    ? value.pendingEntries.filter((entry) => normalizeNodeSeekActivityId(entry?.id)) : [] };
}

function normalizeNodeSeekActivityId(value) {
  const id = String(value ?? "").trim();
  return /^\d+$/.test(id) ? id : "";
}

function getNodeSeekActivityCommentReceiptKey(userIdValue, commentIdValue) {
  const userId = normalizeNodeSeekActivityId(userIdValue);
  const commentId = normalizeNodeSeekActivityId(commentIdValue);
  return userId && commentId ? `${userId}:${commentId}` : "";
}

function normalizeNodeSeekActivityCommentReceipts(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value)
    .filter(([key, timestamp]) => /^\d+:\d+$/.test(key)
      && Number.isFinite(Number(timestamp)) && Number(timestamp) > 0)
    .sort((left, right) => Number(right[1]) - Number(left[1]))
    .slice(0, NODESEEK_ACTIVITY_COMMENT_RECEIPT_LIMIT));
}

async function getNodeSeekActivityCommentReceipts() {
  const stored = await chrome.storage.local.get({ [NODESEEK_NOTIFICATION_KEYS.activityCommentReceipts]: {} });
  return normalizeNodeSeekActivityCommentReceipts(stored[NODESEEK_NOTIFICATION_KEYS.activityCommentReceipts]);
}

async function saveNodeSeekActivityCommentReceipts(receiptsValue) {
  const stored = await chrome.storage.local.get({ [NODESEEK_NOTIFICATION_KEYS.activityCommentReceipts]: {} });
  const receipts = {
    ...normalizeNodeSeekActivityCommentReceipts(stored[NODESEEK_NOTIFICATION_KEYS.activityCommentReceipts]),
    ...normalizeNodeSeekActivityCommentReceipts(receiptsValue)
  };
  const retainedReceipts = normalizeNodeSeekActivityCommentReceipts(receipts);
  await chrome.storage.local.set({ [NODESEEK_NOTIFICATION_KEYS.activityCommentReceipts]: retainedReceipts });
  return retainedReceipts;
}

async function fetchNodeSeekActivityCommentContents(entries, { allowMissing = false } = {}) {
  const comments = entries
    .map((entry) => {
      const postId = normalizeNodeSeekActivityId(entry?.post_id);
      const commentId = normalizeNodeSeekActivityId(entry?.comment_id);
      if (!postId || !commentId) return null;
      const floor = Number(entry?.floor_id ?? entry?.floor_index);
      const pageNumber = Number.isInteger(floor) && floor > 0
        ? Math.ceil(floor / NODESEEK_ACTIVITY_PAGE_SIZE)
        : 1;
      return { postId, commentId, pageNumber };
    })
    .filter(Boolean);
  if (comments.length === 0) return new Map();

  const pageGroups = new Map();
  for (const comment of comments) {
    const key = `${comment.postId}:${comment.pageNumber}`;
    if (!pageGroups.has(key)) pageGroups.set(key, []);
    pageGroups.get(key).push(comment);
  }

  const contents = new Map();
  contents.errors = new Map();
  for (const pageComments of pageGroups.values()) {
    const { postId, pageNumber } = pageComments[0];
    let result;
    try {
      const html = await fetchNodeSeekPostPageHtml({ postId, pageNumber }, "通知帖子");
      result = await parseNodeSeekPostHtmlInOffscreen("parse-activity-comments", html, pageComments);
    } catch (error) {
      if (!allowMissing) throw error;
      for (const { commentId } of pageComments) contents.errors.set(commentId, error);
      continue;
    }
    for (const item of Array.isArray(result?.contents) ? result.contents : []) {
      const commentId = normalizeNodeSeekActivityId(item?.commentId);
      if (!commentId || (typeof item?.quote !== "string" && typeof item?.reply !== "string")) continue;
      contents.set(commentId, { quote: String(item.quote || ""), reply: String(item.reply || "") });
    }
  }

  const missingComment = comments.find((comment) => !contents.has(comment.commentId));
  if (missingComment && !allowMissing) throw new Error("NodeSeek 通知楼层正文缺失，稍后重试");
  return contents;
}

async function fetchNodeSeekPostPageHtml(reference, label) {
  const postId = normalizeNodeSeekActivityId(reference?.postId);
  const pageNumber = Number(reference?.pageNumber);
  if (!postId || !Number.isSafeInteger(pageNumber) || pageNumber < 1) {
    throw new Error("NodeSeek 帖子编号无效");
  }

  const url = `https://www.nodeseek.com/post-${postId}-${pageNumber}`;
  const response = await fetchNodeSeekWithTimeout(url, {
    credentials: "include",
    cache: "no-store",
    headers: { Accept: "text/html" }
  });
  if (!response.ok) throw new Error(`读取${label}失败（HTTP ${response.status}）`);
  const html = await response.text();
  if (!/<(?:!doctype\s+html|html)\b/i.test(html)) throw new Error(`读取${label}时未返回帖子页面`);
  return html;
}

async function parseNodeSeekPostHtmlInOffscreen(operation, html, comments = []) {
  await ensureNodeSeekOffscreenParser();
  const response = await promiseWithTimeout(chrome.runtime.sendMessage({
    target: NODESEEK_OFFSCREEN_PARSER_TARGET,
    operation,
    html,
    comments
  }), NODESEEK_REQUEST_TIMEOUT_MS, "解析帖子正文");
  if (!response?.ok) throw new Error(String(response?.error || "解析 NodeSeek 帖子正文失败"));
  return response.result;
}

async function ensureNodeSeekOffscreenParser() {
  if (!chrome.offscreen?.createDocument || typeof chrome.runtime.getContexts !== "function") {
    throw new Error("当前浏览器不支持后台解析帖子正文");
  }
  if (nodeSeekOffscreenParserSetupPromise) return nodeSeekOffscreenParserSetupPromise;

  nodeSeekOffscreenParserSetupPromise = (async () => {
    const documentUrl = chrome.runtime.getURL(NODESEEK_OFFSCREEN_PARSER_PATH);
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: [documentUrl]
    });
    if (contexts.length > 0) return;

    await chrome.offscreen.createDocument({
      url: NODESEEK_OFFSCREEN_PARSER_PATH,
      reasons: ["DOM_PARSER"],
      justification: "Parse NodeSeek post HTML to extract notification titles, quotes, and reply text."
    });
  })().catch((error) => {
    nodeSeekOffscreenParserSetupPromise = null;
    throw error;
  });
  return nodeSeekOffscreenParserSetupPromise;
}

async function saveNodeSeekActivityCursor(kind, discoveredIds, previousCursor, pendingEntries = []) {
  const latest = await chrome.storage.local.get({ [NODESEEK_NOTIFICATION_KEYS.mentionReplyCursors]: {} });
  const storedCursors = latest[NODESEEK_NOTIFICATION_KEYS.mentionReplyCursors];
  const prior = normalizeNodeSeekActivityCursor(previousCursor);
  const ids = [...new Set([
    ...discoveredIds,
    ...(prior.initialized ? prior.ids : [])
  ])].slice(0, NODESEEK_ACTIVITY_CURSOR_LIMIT);
  const cursors = { ...(storedCursors || {}), [kind]: { initialized: true, ids, ...(pendingEntries.length ? { pendingEntries } : {}) } };
  await chrome.storage.local.set({ [NODESEEK_NOTIFICATION_KEYS.mentionReplyCursors]: cursors });
}

function formatNodeSeekActivityNotification(kind, entry) {
  const isMention = kind === "at";
  const postUrl = buildNodeSeekNotificationPostUrl(entry);
  const author = String(entry.commenter_name || "NodeSeek 用户").trim().slice(0, 80);
  const title = normalizeNodeSeekMessageBody(entry.title || "NodeSeek 帖子").slice(0, 300);
  const quote = normalizeNodeSeekMessageBody(entry.quote || "").slice(0, 500);
  const content = normalizeNodeSeekMessageBody(entry.content || "").slice(0, 500);
  const lines = [
    isMention ? "NodeSeek 有人提及你" : "NodeSeek 有人回复你",
    `用户：${author}`,
    `主题：${title || "NodeSeek 帖子"}`
  ];
  if (postUrl) lines.push(postUrl);
  if (quote) lines.push(`引用: ${quote}`);
  if (content) lines.push(`回复: ${content}`);
  return lines.join("\n");
}

function buildNodeSeekNotificationPostUrl(entry) {
  const postId = String(entry?.post_id || "").replace(/\D/g, "");
  if (!postId) return "";

  const floor = entry?.floor_id ?? entry?.floor_index;
  const floorNumber = Number(floor);
  const pageNumber = Number.isInteger(floorNumber) && floorNumber > 0
    ? Math.ceil(floorNumber / NODESEEK_ACTIVITY_PAGE_SIZE)
    : 1;
  const url = new URL(`https://www.nodeseek.com/post-${postId}-${pageNumber}`);
  if (entry.comment_id != null) url.searchParams.set("nshComment", String(entry.comment_id));
  if (floor != null) url.searchParams.set("nshFloor", String(floor));
  return url.href;
}

async function checkNodeSeekRssPosts(config, deliver) {
  const response = await fetchNodeSeekWithTimeout(NODESEEK_RSS_URL, {
    credentials: "omit",
    headers: { Accept: "application/rss+xml, application/xml, text/xml" }
  });
  if (!response.ok) throw new Error(`NodeSeek RSS 返回 HTTP ${response.status}`);
  const posts = parseNodeSeekRss(await response.text());
  if (posts.length === 0 && !config[NODESEEK_NOTIFICATION_KEYS.rssPendingPosts]?.length) return;

  const seen = new Set(config[NODESEEK_NOTIFICATION_KEYS.rssSeenIds]);
  if (!config[NODESEEK_NOTIFICATION_KEYS.rssInitialized]) {
    await chrome.storage.local.set({
      [NODESEEK_NOTIFICATION_KEYS.rssSeenIds]: posts.map((post) => post.id).filter(Boolean).slice(0, NODESEEK_RSS_SEEN_LIMIT),
      [NODESEEK_NOTIFICATION_KEYS.rssInitialized]: true
    });
    return;
  }

  const queuedPosts = new Map((config[NODESEEK_NOTIFICATION_KEYS.rssPendingPosts] || []).map((post) => [post.id, post]));
  for (const post of posts.slice().reverse()) {
    if (post.id && !seen.has(post.id)) queuedPosts.set(post.id, post);
  }
  const newPosts = [...queuedPosts.values()];
  if (newPosts.length) await chrome.storage.local.set({ [NODESEEK_NOTIFICATION_KEYS.rssPendingPosts]: newPosts });
  const history = [...config[NODESEEK_NOTIFICATION_KEYS.rssHistory]];
  const addedIds = [];
  let currentUser;
  let currentUserLoaded = false;
  let pendingCount = 0;
  for (const post of newPosts) {
    const matched = matchNodeSeekRssPost(post, config);
    if (matched.length > 0) {
      if (!currentUserLoaded) {
        currentUser = typeof fetchLuckyCurrentUser === "function"
          ? await fetchLuckyCurrentUser("https://www.nodeseek.com/")
          : null;
        currentUserLoaded = true;
      }
      if (await isNodeSeekRssPostFromCurrentUser(post, currentUser)) {
        addedIds.push(post.id);
        continue;
      }

      const board = post.categories.length > 0 ? post.categories.join("、") : "未标注";
      try {
        const delivered = await runNodeSeekRetriableOperation(`nodeseek-rss:${post.id}`, () =>
          deliver(
            "rss",
            `NodeSeek 新帖\n板块：${board}\n${post.title}\n命中：${matched.join("、")}\n${post.link}`,
            post
          ));
        if (!delivered) {
          pendingCount += 1;
          continue;
        }
      } catch (_error) {
        pendingCount += 1;
        continue;
      }
      history.unshift({ id: post.id, title: post.title, link: post.link, notifiedAt: Date.now() });
    }
    addedIds.push(post.id);
  }

  if (newPosts.length) {
    for (const id of addedIds) queuedPosts.delete(id);
    await chrome.storage.local.set({
      [NODESEEK_NOTIFICATION_KEYS.rssSeenIds]: [...addedIds.reverse(), ...seen].slice(0, NODESEEK_RSS_SEEN_LIMIT),
      [NODESEEK_NOTIFICATION_KEYS.rssPendingPosts]: [...queuedPosts.values()],
      [NODESEEK_NOTIFICATION_KEYS.rssHistory]: history.slice(0, NODESEEK_RSS_HISTORY_LIMIT)
    });
  }
  return { pendingCount };
}

function parseNodeSeekRss(xml) {
  return [...String(xml || "").matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)]
    .map((match) => {
      const item = match[1];
      const title = readRssTag(item, "title");
      const link = readRssTag(item, "link");
      const guid = readRssTag(item, "guid");
      const categoryValues = [...item.matchAll(/<category\b[^>]*>([\s\S]*?)<\/category>/gi)]
        .map((category) => decodeXmlText(category[1]).trim())
        .filter(Boolean);
      const id = String(guid || link).match(/post-(\d+)/i)?.[1] || guid || link;
      const author = readNodeSeekRssAuthor(item);
      return { id, title, link, categories: categoryValues, ...author };
    })
    .filter((post) => post.id && post.title && isSafeNodeSeekPostUrl(post.link));
}

function readNodeSeekRssAuthor(item) {
  const authorBlock = item.match(/<author\b[^>]*>([\s\S]*?)<\/author>/i)?.[1] || "";
  const authorId = [
    readRssTag(item, "author_id"),
    readRssTag(item, "authorId"),
    readRssTag(item, "creator_id"),
    readRssTag(item, "creatorId")
  ].find(Boolean) || authorBlock.match(/\/space\/(\d+)/i)?.[1] || "";
  const authorName = [
    readRssTag(item, "dc:creator"),
    readRssTag(item, "creator"),
    readRssTag(authorBlock, "name"),
    authorBlock ? decodeXmlText(authorBlock) : ""
  ].find(Boolean) || "";
  return {
    ...(authorId ? { authorId: String(authorId).trim() } : {}),
    ...(authorName ? { authorName: String(authorName).trim() } : {})
  };
}

async function isNodeSeekRssPostFromCurrentUser(post, currentUser) {
  const currentUserId = String(currentUser?.member_id || "").trim();
  const currentUserName = normalizeNodeSeekRssAuthorName(currentUser?.member_name);
  if (!currentUserId && !currentUserName) return false;

  let authorId = String(post.authorId || "").trim();
  let authorName = normalizeNodeSeekRssAuthorName(post.authorName);
  if (!authorId) {
    const response = await fetchNodeSeekWithTimeout(post.link, {
      credentials: "include",
      cache: "no-store",
      headers: { Accept: "text/html" }
    });
    if (!response.ok) throw new Error(`读取 NodeSeek 帖子作者失败：HTTP ${response.status}`);
    const pageAuthor = parseNodeSeekRssPostAuthor(await response.text());
    authorId = pageAuthor.authorId;
    authorName ||= pageAuthor.authorName;
  }

  return Boolean(
    (currentUserId && authorId && authorId === currentUserId)
    || (currentUserName && authorName && authorName === currentUserName)
  );
}

function parseNodeSeekRssPostAuthor(html) {
  const links = [...String(html || "").matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)];
  const authorLink = links.find((match) => {
    const className = match[1].match(/\bclass=["']([^"']*)["']/i)?.[1] || "";
    const href = match[1].match(/\bhref=["']([^"']*)["']/i)?.[1] || "";
    return className.split(/\s+/).includes("author-name") && /\/space\/[^/?#]+/i.test(href);
  });
  const href = authorLink?.[1].match(/\bhref=["']([^"']*)["']/i)?.[1] || "";
  const authorId = href.match(/\/space\/([^/?#]+)/i)?.[1] || "";
  const authorName = authorLink?.[2] || "";
  return {
    authorId: decodeXmlText(authorId),
    authorName: normalizeNodeSeekRssAuthorName(decodeXmlText(authorName))
  };
}

function normalizeNodeSeekRssAuthorName(value) {
  return decodeXmlText(String(value || "")).trim().replace(/^@/, "").toLocaleLowerCase();
}

function readRssTag(item, name) {
  const value = item.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, "i"))?.[1] || "";
  return decodeXmlText(value).trim();
}

function decodeXmlText(value) {
  return String(value || "")
    .replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, "$1")
    .replace(/<[^>]*>/g, " ")
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([\da-f]+);/gi, (_match, code) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/\s+/g, " ");
}

function isSafeNodeSeekPostUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === "https://www.nodeseek.com" && /^\/post-\d+-\d+\/?$/.test(url.pathname);
  } catch (_error) {
    return false;
  }
}

function matchNodeSeekRssPost(post, config) {
  const rules = config[NODESEEK_NOTIFICATION_KEYS.keywords].filter((rule) => rule?.enabled !== false && Array.isArray(rule.terms));
  if (rules.length === 0) return [];
  const text = `${post.title} ${post.categories.join(" ")}`.toLocaleLowerCase();
  const blocked = config[NODESEEK_NOTIFICATION_KEYS.blockedKeywords]
    .some((keyword) => keyword && text.includes(keyword.toLocaleLowerCase()));
  if (blocked) return [];

  const boardSlugs = config[NODESEEK_NOTIFICATION_KEYS.boards];
  if (boardSlugs.length > 0) {
    const postBoards = post.categories.map(resolveNodeSeekBoardSlug).filter(Boolean);
    if (!boardSlugs.some((slug) => postBoards.includes(slug))) return [];
  }

  const matched = new Set();
  for (const rule of rules) {
    const termGroups = getNodeSeekKeywordRuleTermGroups(rule);
    const excludedTerms = Array.isArray(rule.excludeTerms)
      ? rule.excludeTerms.map((term) => String(term || "").trim()).filter(Boolean)
      : [];
    if (excludedTerms.some((term) => text.includes(term.toLocaleLowerCase()))) continue;
    const checks = termGroups.map((group) => group.filter((term) => text.includes(term.toLocaleLowerCase())));
    const hit = checks.length > 0 && checks.every((group) => group.length > 0);
    if (hit) checks.flat().forEach((term) => matched.add(term));
  }
  return [...matched];
}

function getNodeSeekKeywordRuleTermGroups(rule) {
  const savedGroups = Array.isArray(rule?.termGroups)
    ? rule.termGroups.map((group) => Array.isArray(group)
      ? [...new Set(group.map((term) => String(term || "").trim()).filter(Boolean))]
      : []).filter((group) => group.length > 0)
    : [];
  if (savedGroups.length > 0) return savedGroups;

  const terms = [...new Set((Array.isArray(rule?.terms) ? rule.terms : [])
    .map((term) => String(term || "").trim()).filter(Boolean))];
  if (rule?.mode === "all") return terms.map((term) => [term]);
  return terms.length > 0 ? [terms] : [];
}

function resolveNodeSeekBoardSlug(value) {
  const normalized = String(value || "").trim().toLocaleLowerCase();
  if (Object.hasOwn(NODESEEK_BOARD_NAMES, normalized)) return normalized;
  return Object.entries(NODESEEK_BOARD_NAMES)
    .find(([, name]) => name.toLocaleLowerCase() === normalized)?.[0] || "";
}

function getConversationPeerId(message, currentUserIdValue) {
  const currentUserId = String(currentUserIdValue || "").trim();
  const senderId = String(message?.sender_id || "").trim();
  const receiverId = String(message?.receiver_id || "").trim();
  if (!currentUserId || !senderId || !receiverId) return "";
  if (senderId === currentUserId) return receiverId;
  if (receiverId === currentUserId) return senderId;
  return "";
}

function getConversationMemberName(message, memberId) {
  if (String(message?.sender_id || "").trim() === memberId) {
    return String(message.sender_name || "").trim();
  }
  if (String(message?.receiver_id || "").trim() === memberId) {
    return String(message.receiver_name || "").trim();
  }
  return "";
}

function isNodeSeekMessageIdAfter(messageIdValue, cursorValue) {
  const messageId = Number(messageIdValue);
  const cursor = Number(cursorValue) || 0;
  return Number.isFinite(messageId) && messageId > cursor;
}

async function getNodeSeekOutgoingFingerprint(userIdValue, contentValue) {
  const userId = String(userIdValue || "").trim();
  const media = extractNodeSeekMessageMedia(contentValue);
  const content = JSON.stringify([
    media.text.replace(/\s+/g, " ").trim(),
    media.imageUrls
  ]);
  const bytes = new TextEncoder().encode(`${userId}\u0000${content}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function findNodeSeekOutgoingMessageByFingerprint(userIdValue, expectedFingerprint, baselineMessageIdValue) {
  const userId = String(userIdValue || "").trim();
  const baselineMessageId = Number(baselineMessageIdValue);
  if (!userId || !Number.isFinite(baselineMessageId)) return null;
  const currentUser = await fetchLuckyCurrentUser("https://www.nodeseek.com/");
  const currentUserId = String(currentUser?.member_id || "").trim();
  if (!currentUserId) throw new Error("无法确认当前 NodeSeek 账号，暂时无法核对发送结果");
  const conversation = await fetchNodeSeekConversationMessages(userId);
  for (const message of conversation.msgArray) {
    if (String(message?.sender_id || "") !== currentUserId
        || String(message?.receiver_id || "") !== userId
        || Number(message?.id) <= baselineMessageId) continue;
    const fingerprint = await getNodeSeekOutgoingFingerprint(userId, message?.content || "");
    if (fingerprint === expectedFingerprint) return message;
  }
  return null;
}

async function getNodeSeekSendBaselineMessageId(userIdValue) {
  const userId = String(userIdValue || "").trim();
  const conversation = await fetchNodeSeekConversationMessages(userId);
  return conversation.msgArray.reduce((latest, message) => {
    const id = Number(message?.id);
    return Number.isSafeInteger(id) && id > latest ? id : latest;
  }, 0).toString();
}

async function fetchNodeSeekConversationMessages(userIdValue) {
  const userId = String(userIdValue || "").trim();
  const response = await fetchNodeSeekWithTimeout(
    `https://www.nodeseek.com/api/notification/message/with/${encodeURIComponent(userId)}`,
    { credentials: "include", cache: "no-store", headers: { Accept: "application/json" } }
  );
  const conversation = await response.json();
  if (!response.ok || conversation?.success !== true || !Array.isArray(conversation.msgArray)) {
    throw new Error(conversation?.message || `读取 NodeSeek 私信失败（HTTP ${response.status}）`);
  }
  return conversation;
}

function normalizeNodeSeekMessageBody(value) {
  return String(value || "")
    .replace(/<br\s*\/?\s*>/gi, "\n")
    .replace(/<\/(p|div|li)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
    .replace(/\s*\n\s*/g, "\n").trim().slice(0, 3300);
}

function extractNodeSeekSystemPostReference(value) {
  const candidates = String(value || "").match(/https?:\/\/[^\s)<>"']+/gi) || [];
  for (const candidate of candidates) {
    try {
      const url = new URL(candidate.replace(/[.,!?;]+$/, ""));
      if (url.hostname !== "www.nodeseek.com" && url.hostname !== "nodeseek.com") continue;
      const match = url.pathname.match(/^\/post-(\d+)(?:-(\d+))?\/?$/);
      if (!match) continue;
      return { postId: match[1], pageNumber: Number(match[2] || 1) };
    } catch (_error) {
      // Ignore malformed and non-NodeSeek links.
    }
  }
  return null;
}

async function fetchNodeSeekSystemNotificationPostContent(value) {
  const reference = extractNodeSeekSystemPostReference(value);
  if (!reference) throw new Error("无法识别关注帖链接，稍后重试");
  const html = await fetchNodeSeekPostPageHtml(reference, "关注帖");
  const result = await parseNodeSeekPostHtmlInOffscreen("parse-system-post", html);
  const title = normalizeNodeSeekMessageBody(result?.title || "").slice(0, 300);
  const body = typeof result?.body === "string"
    ? normalizeNodeSeekMessageBody(result.body).slice(0, 2400)
    : null;
  if (!title || body === null) throw new Error("NodeSeek 关注帖标题或正文暂时无法读取，稍后重试");
  return { title, body };
}

function formatNodeSeekSystemPostNotificationBody(messageBody, post) {
  const original = String(messageBody || "")
    .replace(/^\s*\[主题\]\s*:\s*$/gm, "")
    .replace(/^\s*\[正文\]\s*:\s*$/gm, "")
    .trim();
  const lines = original ? [original, ""] : [];
  if (post.title) lines.push(`主题：${post.title}`);
  lines.push(`正文：${post.body || "（无文字正文）"}`);
  return normalizeNodeSeekMessageBody(lines.join("\n"));
}

function extractNodeSeekMessageMedia(value) {
  const imageUrls = [];
  const addImageUrl = (value) => {
    const url = String(value || "").replace(/&amp;/g, "&").trim();
    if (/^https?:\/\//i.test(url) && !imageUrls.includes(url)) imageUrls.push(url);
  };
  let text = String(value || "")
    .replace(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)(?:\s+[^)]*)?\)/gi, (_match, url) => {
      addImageUrl(url);
      return "";
    })
    .replace(/<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))[^>]*>/gi, (_match, doubleQuoted, singleQuoted, unquoted) => {
      addImageUrl(doubleQuoted || singleQuoted || unquoted);
      return "";
    });

  text = text.replace(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)(?:\s+[^)]*)?\)/gi, (match, _label, url) => {
    let isImage = false;
    try {
      const parsedUrl = new URL(url);
      isImage = /\.(?:avif|bmp|gif|jpe?g|png|webp)$/i.test(parsedUrl.pathname)
        || /(^|\.)nodeimage\.com$/i.test(parsedUrl.hostname);
    } catch (_error) {
      // Keep malformed or unsupported links as text.
    }
    if (!isImage) return match;
    addImageUrl(url);
    return "";
  });

  return { text: normalizeNodeSeekMessageBody(text), imageUrls };
}

async function sendNodeSeekPrivateMessage(receiverUid, content, markdown, verify) {
  const recipientId = Number(receiverUid);
  if (!Number.isSafeInteger(recipientId) || recipientId <= 0) throw new Error("NodeSeek 用户 ID 无效");
  await verify();
  let page;
  try {
    page = await openNodeSeekPage(true);
  } catch (error) {
    throw Object.assign(new Error(error?.message || "无法打开 NodeSeek 私信页面"), {
      code: "NODESEEK_DM_NOT_DISPATCHED"
    });
  }

  try {
    await verify();
    const [execution] = await promiseWithTimeout(chrome.scripting.executeScript({
      target: { tabId: page.tab.id, frameIds: [0] },
      world: "ISOLATED",
      func: postNodeSeekPrivateMessageInPage,
      args: [{ receiverUid: recipientId, content: String(content), markdown: Boolean(markdown) }]
    }), 20_000, "NodeSeek 私信页面请求");
    if (execution?.result?.ok !== true) {
      const error = new Error(execution?.result?.error || "NodeSeek 私信发送结果待核对");
      if (execution?.result?.notDispatched === true) error.code = "NODESEEK_DM_NOT_DISPATCHED";
      if (execution?.result?.rejected === true) error.code = "NODESEEK_DM_REJECTED";
      throw error;
    }
  } finally {
    await chrome.tabs.remove(page.createdTabId).catch(() => {});
  }
}

async function postNodeSeekPrivateMessageInPage(payload) {
  if (location.origin !== "https://www.nodeseek.com" || location.pathname !== "/notification") {
    return { ok: false, notDispatched: true, error: "NodeSeek 私信页面已切换" };
  }
  try {
    const response = await fetch("/api/notification/message/send", {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15_000)
    });
    const result = await response.json();
    if (!response.ok || result?.success !== true) {
      return {
        ok: false,
        rejected: response.status === 403 && result?.success === false,
        error: String(result?.message || `NodeSeek 私信发送失败（HTTP ${response.status}）`).slice(0, 300)
      };
    }
    return { ok: true };
  } catch (error) {
    return { ok: false, error: String(error?.message || "NodeSeek 私信发送结果待核对").slice(0, 300) };
  }
}

async function markNodeSeekRelayConversationRead(peer, account) {
  const conversation = await fetchNodeSeekConversationMessages(peer);
  const unread = conversation.msgArray.filter((message) => String(message.receiver_id) === account
    && (message.viewed === false || String(message.viewed) === "0"))
    .map((message) => message.id).filter((id) => id != null);
  if (!unread.length) return;
  const page = await openNodeSeekPage();
  try {
    const [execution] = await promiseWithTimeout(chrome.scripting.executeScript({
      target: { tabId: page.tab.id, frameIds: [0] },
      world: "ISOLATED",
      args: [unread],
      func: async (messages) => {
        if (location.origin !== "https://www.nodeseek.com") return false;
        const response = await fetch("/api/notification/message/markViewed", {
          method: "POST", credentials: "include", cache: "no-store",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: JSON.stringify({ messages }), signal: AbortSignal.timeout(15_000)
        });
        return response.ok && (await response.json())?.success === true;
      }
    }), 20_000, "NodeSeek 私信标记已读");
    if (!execution?.result) throw new Error("NodeSeek 私信标记已读失败");
  } finally {
    if (page.createdTabId) await chrome.tabs.remove(page.createdTabId).catch(() => {});
  }
}

async function openNodeSeekPage(forceFreshTab = false) {
  const matchingTabs = forceFreshTab
    ? []
    : await chrome.tabs.query({ url: "https://www.nodeseek.com/*" });
  let tab = matchingTabs.find((candidate) => !candidate.discarded && candidate.status === "complete")
    || matchingTabs.find((candidate) => !candidate.discarded)
    || null;
  let createdTabId = 0;
  if (!tab) {
    tab = await chrome.tabs.create({ url: "https://www.nodeseek.com/notification", active: false });
    createdTabId = Number(tab.id) || 0;
    try {
      await waitForNodeSeekTab(tab);
    } catch (error) {
      if (createdTabId) await chrome.tabs.remove(createdTabId).catch(() => {});
      throw error;
    }
  }
  return { tab, createdTabId };
}

function waitForNodeSeekTab(tab) {
  if (tab.status === "complete") return Promise.resolve();
  return new Promise((resolve, reject) => {
    let done = false;
    const timeout = setTimeout(() => finish(new Error("NodeSeek 页面加载超时")), 20_000);
    const listener = (tabId, changeInfo) => {
      if (tabId === tab.id && changeInfo.status === "complete") finish();
    };
    const onRemoved = (tabId) => {
      if (tabId === tab.id) finish(new Error("NodeSeek 页面已关闭"));
    };
    const finish = (error) => {
      if (done) return;
      done = true;
      clearTimeout(timeout);
      chrome.tabs.onUpdated.removeListener(listener);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      if (error) reject(error);
      else resolve();
    };
    chrome.tabs.onUpdated.addListener(listener);
    chrome.tabs.onRemoved.addListener(onRemoved);
    chrome.tabs.get(tab.id).then((current) => {
      if (current.status === "complete") finish();
    }, finish);
  });
}
