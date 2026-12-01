const GO_RELAY_ALARM = "goRelayReconnect";
const GO_RELAY_PROTOCOL = "nodeseeker-relay.v1";
const GO_RELAY_ACCOUNT_RETRY_MS = 10_000;
let goRelayConnection;
let goRelayConnectWork;
let goRelayStatus = null;
let goRelayError = "";
let goRelaySyncWork;
let goRelayNextSyncAt = 0;
let goRelayNextPrivateAt = 0;
let goRelayReviewWork;
let goRelayNextRssAt = 0;
let goRelaySendWork = Promise.resolve();
let goRelayUploadWork = Promise.resolve();
let goRelayEchoWork = Promise.resolve();
let goRelayStatusWork = Promise.resolve();
let goRelayTargetBaselinePending = false;
let goRelayPrivateBaselineEpoch = 0;
const GO_RELAY_ECHO_TTL = 2 * 60 * 60 * 1000;
const GO_RELAY_IMAGE_CHUNK_SIZE = 42 * 1024;
const GO_RELAY_IMAGE_SIZE_LIMIT = 20 * 1024 * 1024;
const goRelayRunningJobs = new Set();

function normalizeGoRelayEndpoint(value) {
  let endpoint;
  try {
    endpoint = new URL(String(value || "").trim());
  } catch (_error) {
    throw new Error("请输入有效的 WSS 地址");
  }
  if (endpoint.protocol !== "wss:" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error("请填写不含账号、参数或片段的 WSS 地址");
  }
  if (!/^\/relay\/[A-Za-z0-9_-]{43}$/.test(endpoint.pathname)) {
    throw new Error("请输入 Go 服务生成的完整 WSS 地址");
  }
  return endpoint.href;
}

class GoRelayConnection {
  constructor(endpoint, firstType, credentials, onClosed = () => {}) {
    this.endpoint = normalizeGoRelayEndpoint(endpoint);
    this.socket = new WebSocket(this.endpoint, GO_RELAY_PROTOCOL);
    this.authenticated = false;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.socket.close();
        reject(new Error("连接 Go 服务超时"));
      }, 8_000);
      const firstID = crypto.randomUUID();
      this.socket.onopen = () => {
        this.socket.send(JSON.stringify({ v: 1, type: firstType, id: firstID, payload: credentials }));
      };
      this.socket.onmessage = (event) => {
        let reply;
        try {
          reply = JSON.parse(event.data);
        } catch (_error) {
          this.socket.close(1002);
          return;
        }
        if (reply?.v !== 1) {
          this.socket.close(1002);
          return;
        }
        if (reply.id === firstID && !this.authenticated) {
          clearTimeout(timeout);
          if (reply.type === (firstType === "auth" ? "authenticated" : "paired")) {
            this.authenticated = true;
            resolve(reply.payload);
          } else {
            reject(new Error(firstType === "auth" ? "设备认证失败，请检查配对状态" : "无法配对，请检查服务地址和配对码"));
            this.socket.close();
          }
          return;
        }
        const pending = this.pending.get(reply.id);
        if (pending && ["status", "ack", "pong", "released", "bot.checked", "result", "error"].includes(reply.type)) {
          this.pending.delete(reply.id);
          clearTimeout(pending.timer);
          if (reply.type === "error") {
            pending.reject(Object.assign(new Error(goRelayErrorMessage(reply.payload)), { relayRequestRejected: true }));
          } else {
            pending.resolve(reply.payload);
          }
        } else if (this.authenticated && this === goRelayConnection) {
          onGoRelayFrame(this, reply);
        }
      };
      this.socket.onclose = () => {
        clearTimeout(timeout);
        this.authenticated = false;
        clearInterval(this.heartbeat);
        const error = new Error("Go 服务连接已断开");
        reject(error);
        for (const pending of this.pending.values()) {
          clearTimeout(pending.timer);
          pending.reject(error);
        }
        this.pending.clear();
        onClosed();
      };
    });
  }

  async request(type, payload = null, id = crypto.randomUUID()) {
    await this.ready;
    if (this.socket.readyState !== WebSocket.OPEN || this.pending.has(id)) {
      throw new Error("Go 服务连接不可用");
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("Go 服务回应超时"));
      }, 19_000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.socket.send(JSON.stringify({ v: 1, type, id, payload }));
      } catch (_error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error("Go 服务连接不可用"));
      }
    });
  }

  close() {
    this.socket.close();
  }
}

function goRelayErrorMessage(reason) {
  const messages = {
    "the relay is paired to a different NodeSeek account": "当前 NodeSeek 账号与 Go 已绑定账号不同",
    "could not read the Telegram channel": "Go 无法识别频道，请检查分享链接及机器人权限",
    "could not read Telegram topics": "Go 无法读取 Telegram 对话",
    "invalid notification settings": "通知设置内容过长或格式不正确",
    "this NodeSeek activity is disabled": "该通知已关闭",
    "pause the relay before importing legacy topics": "请先暂停中继，再导入旧话题",
    "invalid legacy Telegram settings": "旧版 Telegram 配置不完整",
    "legacy topics conflict with an existing mapping or NodeSeek account": "旧话题与 Go 中的现有话题或 NodeSeek 账号冲突",
    "Telegram could not send the test notification": "Telegram 未能发送测试通知，请先在机器人里点击 Start",
    "invalid Bot Token": "Bot Token 格式不正确",
    "Telegram could not validate the Bot Token": "Telegram 未能验证 Bot Token",
    "invalid Telegram administrator ID": "请填写正确的 Telegram 管理员数字 ID",
    "could not save Telegram settings": "Go 无法保存 Telegram 设置",
    "this data directory is bound to the configured bot and administrator": "Go 已绑定当前 Bot 和管理员，支持更新同一个 Bot 的 Token",
    "set the relay public HTTPS URL first": "请先为 Go 服务设置 Telegram 可访问的 HTTPS 地址",
    "configure Telegram first": "请先保存 Telegram 设置",
    "Telegram delivery review changed": "这条投递的状态已更新，请刷新后再处理",
    "could not query Telegram delivery review": "无法读取待核对的投递",
    "invalid or unbound Telegram delivery review": "请先连接当前 NodeSeek 账号",
    "resume Telegram before resolving a delivery": "请先开启私信监控",
    "this bot already has a Webhook at another address": "这个 Bot 已绑定其他 Webhook",
    "pending or unconfirmed NodeSeek deliveries prevent unpairing": "请先处理待发或待核对的 NodeSeek 私信",
    "Telegram did not register the Webhook": "Telegram 没有接受 Webhook 注册，请检查公网 HTTPS 地址和证书"
  };
  return typeof reason === "string" && Object.hasOwn(messages, reason) ? messages[reason] : "Go 服务未能完成操作";
}

async function getGoRelaySettings() {
  return (await chrome.storage.local.get({ goRelay: null })).goRelay || {};
}

function closeGoRelayConnection() {
  const existing = goRelayConnection;
  goRelayConnection = null;
  goRelayStatus = null;
  goRelayTargetBaselinePending = false;
  existing?.close();
}

async function ensureGoRelayConnection() {
  if (goRelayConnectWork) return goRelayConnectWork;
  goRelayConnectWork = connectGoRelay().finally(() => { goRelayConnectWork = null; });
  return goRelayConnectWork;
}

async function connectGoRelay() {
  const settings = await getGoRelaySettings();
  if (!settings.endpoint || !settings.token) return null;
  if (goRelayConnection?.authenticated) return goRelayConnection;

  const connection = new GoRelayConnection(settings.endpoint, "auth", { token: settings.token }, () => {
    if (goRelayConnection !== connection) return;
    goRelayConnection = null;
    goRelayStatus = null;
    goRelayTargetBaselinePending = false;
    goRelayError = "Go 服务连接已断开";
  });
  goRelayConnection = connection;
  try {
    await connection.ready;
    goRelayError = "";
    connection.heartbeat = setInterval(() => {
      connection.request("ping").catch(() => connection.close());
    }, 20_000);
    await applyGoRelayStatus(connection, await connection.request("status.get"));
    if (!goRelayStatus) return null;
    await syncGoRelayTopicDeletions(connection)?.catch((error) => { goRelayError = error.message; });
    if (!isGoRelayBackupRestoring()) syncGoRelayImageSettings(connection).catch(() => {});
    if (goRelayStatus.telegram_inbox_active) runRelayTelegramInbox(connection);
    if (goRelayStatus.enabled) runGoRelaySync(connection);
    return connection;
  } catch (error) {
    goRelayError = error.message;
    connection.close();
    throw error;
  }
}

async function syncGoRelayImageSettings(connection = goRelayConnection, { clearKey = false } = {}) {
  if (!connection?.authenticated) return;
  const options = await getOptions();
  const key = String(options.apiKey || "").trim();
  if (!key && !clearKey && !goRelayStatus?.image_key_optional) return;
  await connection.request("image.settings", {
    ...(key || clearKey ? { key } : {}), enabled: options.imageUploadEnabled !== false
  });
}

function uploadImageThroughGoRelay(file) {
  const work = goRelayUploadWork.then(async () => {
    if (file.size <= 0 || file.size > GO_RELAY_IMAGE_SIZE_LIMIT) throw new Error("Go 中继图片大小上限为 20 MB");
    const connection = await ensureGoRelayConnection();
    if (!connection?.authenticated) throw new Error("Go 中继未连接");
    await syncGoRelayImageSettings(connection);
    const id = crypto.randomUUID();
    await connection.request("image.begin", { name: file.name, mime: file.type, size: file.size }, id);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const batchSize = 8 * GO_RELAY_IMAGE_CHUNK_SIZE;
    for (let start = 0; start < bytes.length; start += batchSize) {
      const chunks = [];
      for (let offset = start; offset < Math.min(start + batchSize, bytes.length); offset += GO_RELAY_IMAGE_CHUNK_SIZE) {
        chunks.push(connection.request("image.chunk", {
          upload: id, offset, data: bytesToImageBase64(bytes.subarray(offset, offset + GO_RELAY_IMAGE_CHUNK_SIZE))
        }));
      }
      await Promise.all(chunks);
    }
    const url = await connection.request("image.finish", id);
    if (typeof url !== "string" || !url.startsWith("https://")) throw new Error("Go 中继未返回图片地址");
    return url;
  });
  goRelayUploadWork = work.catch(() => {});
  return work;
}

async function startGoRelay() {
  const { telegramTargets } = await chrome.storage.local.get({ telegramTargets: [] });
  const personalTargets = retainTelegramPersonalTargets(telegramTargets);
  if (Array.isArray(telegramTargets) && personalTargets.length !== telegramTargets.length) {
    await chrome.storage.local.set({ telegramTargets: personalTargets });
  }
  await chrome.storage.local.remove(["telegramPendingDirectTopics", "telegramDirectTopicScanUntil"]);
  const settings = await getGoRelaySettings();
  if (!settings.token) return;
  await chrome.alarms.create(GO_RELAY_ALARM, { periodInMinutes: 1 });
  await ensureGoRelayConnection();
}

function isGoRelayBackupRestoring() {
  return typeof fullBackupRestoreInProgress !== "undefined" && fullBackupRestoreInProgress;
}

function goRelayBackupWork() {
  return [goRelaySyncWork, goRelaySendWork, relayTelegramInboxWork, goRelayConnection?.topicDeletionWork];
}

async function restoreGoRelayNotificationPolicy(configuration, backup) {
  try {
    if (!(await getGoRelaySettings()).token) return "";
    const token = String(configuration.telegramBotToken || "");
    const bot = String(backup?.botId || token.match(/^(\d+):/)?.[1] || "");
    const administrator = String(backup?.adminId || configuration.telegramAdminUserId || "");
    if (!bot || !administrator) return "备份缺少可核对的 Telegram Bot 信息，Go 未应用通知设置";
    const connection = await ensureGoRelayConnection();
    const status = await connection?.request("status.get");
    if (!status?.configured) return "Go 暂未连接，通知设置未同步";
    if (String(status.bot_id) !== bot || String(status.admin_id) !== administrator) {
      return "备份的 Telegram Bot 或管理员与当前 Go 不匹配，通知设置未同步";
    }
    const settings = configuration;
    const targets = retainTelegramPersonalTargets(settings.telegramTargets);
    const changes = { ...(backup?.notifications || {
      private: settings.telegramMessageNotificationsEnabled, rss: settings.telegramPostNotificationsEnabled,
      mention: settings.telegramMentionNotificationsEnabled, reply: settings.telegramReplyNotificationsEnabled,
      follow: settings.telegramSystemFollowNotificationsEnabled, feed: settings.telegramSystemFeedNotificationsEnabled,
      like: settings.telegramSystemLikeNotificationsEnabled, rules: settings.telegramKeywordRules,
      blocked: settings.telegramBlockedKeywords, boards: settings.telegramBoardSlugs,
      interval: settings.telegramMonitorIntervalSeconds, rss_interval: settings.telegramRssMonitorIntervalSeconds,
      offline: settings.telegramOfflineMessageSyncEnabled, silent: settings.telegramSilentPushEnabled,
      personal: targets.some((target) => String(target.chatId) === administrator && target.enabled !== false)
    }) };
    if (Object.hasOwn(changes, "direct") || status.notifications?.direct?.length) changes.direct = [];
    if (!Number.isSafeInteger(status.notification_revision)) return "Go 中继版本不支持恢复通知设置";
    const updated = await connection.request("notifications.patch", { revision: status.notification_revision, changes });
    await applyGoRelayStatus(connection, updated);
    return "";
  } catch (error) {
    return relayNodeSeekFailureReason(error, "Go 通知设置未同步");
  }
}

async function goRelayView(refresh = true) {
  const settings = await getGoRelaySettings();
  if (refresh && settings.token) {
    try {
      const connection = await ensureGoRelayConnection();
      if (connection) {
        await applyGoRelayStatus(connection, await connection.request("status.get"));
        await syncGoRelayTopicDeletions(connection);
      }
    } catch (error) {
      goRelayError = error.message;
    }
  }
  const legacy = await chrome.storage.local.get({ telegramBotToken: "", goRelayLegacyMigration: "", goRelayLegacyTransportMigration: "" });
  return {
    endpoint: settings.endpoint || "",
    paired: Boolean(settings.token),
    active: goRelayStatus?.enabled ?? (settings.enabled === true),
    connected: goRelayConnection?.authenticated === true,
    status: goRelayStatus,
    legacyAvailable: Boolean(legacy.telegramBotToken),
    legacyUpgradeAvailable: goRelayStatus?.topic_state === true &&
      (goRelayStatus.telegram_inbox ? legacy.goRelayLegacyTransportMigration : legacy.goRelayLegacyMigration) !== settings.endpoint,
    error: goRelayError
  };
}

async function changeGoRelay(message) {
  if (isGoRelayBackupRestoring() && message.type !== "relay:status") throw new Error("正在恢复备份，请稍后重试");
  const settings = await getGoRelaySettings();
  switch (message.type) {
    case "relay:status":
      return goRelayView();
    case "relay:pair": {
      if (settings.token) throw new Error("请先解除当前设备配对");
      const endpoint = normalizeGoRelayEndpoint(message.payload?.endpoint);
      const code = String(message.payload?.code || "").trim();
      if (!code) throw new Error("请输入 Go 服务的配对码");
      const pair = new GoRelayConnection(endpoint, "pair", { code });
      try {
        const result = await pair.ready;
        if (!/^[A-Za-z0-9_-]{43}$/.test(result?.token || "")) throw new Error("Go 返回的设备凭据无效");
        await chrome.storage.local.set({ goRelay: { endpoint, token: result.token, enabled: false } });
      } finally {
        pair.close();
      }
      await startGoRelay();
      return goRelayView(false);
    }
    case "relay:unpair":
      if (!goRelayStatus?.telegram_device_claims && (goRelayStatus?.enabled ?? settings.enabled)) {
        throw new Error("请先暂停 Go 中继");
      }
      const connection = await ensureGoRelayConnection();
      if (!connection?.authenticated) throw new Error("请先连接 Go 服务，再解除配对");
      await connection.request("device.release");
      await chrome.storage.local.remove(["goRelay", "relayTelegramTopicList"]);
      goRelayError = "";
      closeGoRelayConnection();
      await chrome.alarms.clear(GO_RELAY_ALARM);
      return goRelayView(false);
  }

  const connection = await ensureGoRelayConnection();
  if (!connection?.authenticated) throw new Error("请先连接 Go 服务");
  switch (message.type) {
    case "relay:deliveryReviews":
      return connection.request("telegram.delivery.list");
    case "relay:resolveDelivery": {
      const { action, peer, message_id, revision } = message.payload || {};
      if (!["confirm", "retry", "continue"].includes(action)) throw new Error("无效的投递操作");
      await connection.request("telegram.delivery.resolve", { action, peer, message_id, revision });
      await applyGoRelayStatus(connection, await connection.request("status.get"));
      runGoRelayReviewContinuations(connection);
      break;
    }
    case "relay:checkBot":
      return connection.request("bot.check", { token: String(message.payload?.token || "").trim() });
    case "relay:test": {
      if (!goRelayStatus?.telegram_inbox_active || !goRelayStatus.telegram_transport) {
        await connection.request("bot.test", {});
        return null;
      }
      await relayTelegramOperation(connection, ["test-notification", crypto.randomUUID()], "sendMessage", {
        chat_id: Number(goRelayStatus.admin_id), text: "NodeSeeker 测试通知",
        disable_notification: goRelayStatus.silent || await goRelayShouldSilence()
      });
      return null;
    }
    case "relay:presetsGet":
      return connection.request("presets.get", message.payload);
    case "relay:presetsSave":
      return connection.request("presets.save", message.payload);
    case "relay:topics": {
      await syncGoRelayTopicDeletions(connection);
      const topics = await connection.request("topics.list");
      if (connection !== goRelayConnection) throw new Error("Go 服务连接已断开");
      await chrome.storage.local.set({ relayTelegramTopicList: { endpoint: settings.endpoint, topics } });
      return topics;
    }
    case "relay:deleteTopics":
      return connection.request("topics.delete", message.payload);
    case "relay:openBot": {
      let status = await connection.request("status.get");
      if (!status?.configured) throw new Error("请先保存 Telegram 设置");
      if (!status.webhook_enabled) status = await connection.request("webhook.enable", { plugin_inbox: true });
      if (status.telegram_inbox) status = await activateRelayTelegramInbox(connection, status);
      goRelayStatus = status;
      if (status.telegram_inbox_active) runRelayTelegramInbox(connection);
      return { username: status.username };
    }
    case "relay:saveBot":
      goRelayStatus = await connection.request("bot.save", {
        token: String(message.payload?.token || "").trim(),
        admin_id: String(message.payload?.adminId || "").trim()
      });
      break;
    case "relay:notificationPatch":
    case "relay:notifications": {
      const method = message.type === "relay:notificationPatch" ? "notifications.patch" : "notifications.save";
      await applyGoRelayStatus(connection, await connection.request(method, message.payload));
      goRelayNextSyncAt = goRelayNextPrivateAt = goRelayNextRssAt = 0;
      if (goRelayStatus.enabled) runGoRelaySync(connection, true);
      break;
    }
    case "relay:import":
      if (goRelayStatus?.enabled) throw new Error("请先暂停中继，再导入旧话题");
      await importGoRelayLegacy(connection);
      break;
    case "relay:pause":
      goRelayStatus = await connection.request("relay.pause");
      await chrome.storage.local.set({ goRelay: { ...settings, enabled: false, manuallyPaused: true } });
      break;
    case "relay:enable": {
      let view = await connection.request("status.get");
      if (!view?.configured || !view?.topics) throw new Error("请先配置支持私聊话题的 Bot");
      if (!view.webhook_enabled) view = await connection.request("webhook.enable", { plugin_inbox: true });
      if (view.telegram_inbox) await activateRelayTelegramInbox(connection, view);
      if (settings.manuallyPaused && !await shouldReplayGoRelayOfflineMessages(view)) {
        await goRelaySyncWork;
        await resetGoRelayNotificationBaseline();
      }
      goRelayStatus = await connection.request("relay.resume");
      await chrome.storage.local.set({ goRelay: { ...settings, enabled: true, manuallyPaused: false } });
      runGoRelaySync(connection, true);
      break;
    }
    default:
      throw new Error("不支持的操作");
  }
  return goRelayView(false);
}

async function importGoRelayLegacy(connection) {
  await syncGoRelayTopicDeletions(connection);
  const legacy = await chrome.storage.local.get({
    telegramBotToken: "", telegramAdminUserId: "",
    telegramManagedTopics: [], telegramSettingsTopics: [], telegramMessageCursors: null,
    telegramPendingTopicUpdates: [], telegramPendingTopicImageMarkdowns: {}, telegramProcessedTopicUpdateIds: [],
    telegramPendingPersonalStartUpdates: [],
    telegramOutgoingMessageEchoes: [], telegramOutgoingMessageReadStatuses: {}, telegramPendingTopicReadUserIds: [],
    telegramMentionNotificationsEnabled: false, telegramReplyNotificationsEnabled: false,
    telegramPostNotificationsEnabled: false, telegramKeywordRules: [],
    telegramBlockedKeywords: [], telegramBoardSlugs: [], telegramMessageNotificationsEnabled: true,
    telegramSystemFollowNotificationsEnabled: false, telegramSystemFeedNotificationsEnabled: true,
    telegramSystemLikeNotificationsEnabled: true, telegramTargets: [],
    telegramMonitorIntervalSeconds: 30, telegramRssMonitorIntervalSeconds: 60, telegramOfflineMessageSyncEnabled: true, telegramSilentPushEnabled: false
  });
  const account = await relayNodeSeekAccount().catch(() => "");
  if (!/^[1-9][0-9]*$/.test(account)) throw new Error("请在当前浏览器登录旧设置使用的 NodeSeek 账号");
  const adminId = String(legacy.telegramAdminUserId || "").trim();
  if (!adminId) throw new Error("旧版设置缺少管理员 UID");
  const namedTopics = { settings: "@settings", rss: "@rss", mention: "@mention", reply: "@reply", system: "@system" };
  const topics = [...legacy.telegramManagedTopics, ...legacy.telegramSettingsTopics].flatMap((item) => {
    const chat = String(item?.chatId || "");
    const peer = item?.kind === "dm" ? String(item.nsUserId || "") : namedTopics[item?.kind];
    const thread = Number(item?.topicId);
    return chat === adminId && peer && Number.isSafeInteger(thread) && thread > 0 ? [{ chat, peer, thread }] : [];
  });
  const status = await connection.request("legacy.import", {
    token: String(legacy.telegramBotToken || "").trim(), admin_id: adminId, account, topics,
    notifications: {
      private: legacy.telegramMessageNotificationsEnabled !== false,
      follow: legacy.telegramSystemFollowNotificationsEnabled === true,
      feed: legacy.telegramSystemFeedNotificationsEnabled !== false,
      like: legacy.telegramSystemLikeNotificationsEnabled !== false,
      mention: legacy.telegramMentionNotificationsEnabled === true,
      reply: legacy.telegramReplyNotificationsEnabled === true,
      rss: legacy.telegramPostNotificationsEnabled === true,
      rules: legacy.telegramKeywordRules, blocked: legacy.telegramBlockedKeywords, boards: legacy.telegramBoardSlugs,
      interval: legacy.telegramMonitorIntervalSeconds, rss_interval: legacy.telegramRssMonitorIntervalSeconds,
      offline: legacy.telegramOfflineMessageSyncEnabled,
      silent: legacy.telegramSilentPushEnabled,
      personal: retainTelegramPersonalTargets(legacy.telegramTargets)
        .some((item) => String(item.chatId) === adminId && item.enabled !== false)
    }
  });
  if (!status.legacy_imported) throw new Error("Go 未确认旧话题导入");
  if (status.topic_state) {
    const known = new Set((await connection.request("topics.list")).map((topic) => topic.topicId));
    await importGoRelayLegacyState(connection, account, adminId, topics.filter((topic) => known.has(topic.thread)), legacy, status);
  }
  const cursors = legacy.telegramMessageCursors;
  const stored = await chrome.storage.local.get({ goRelayCursor: null });
  const endpoint = (await getGoRelaySettings()).endpoint;
  const scope = endpoint + "|" + account;
  if (cursors && !Array.isArray(cursors) && stored.goRelayCursor?.scope !== scope) {
    const peers = {};
    for (const [conversation, cursor] of Object.entries(cursors)) {
      const parts = conversation.split(":");
      const peer = parts.length === 2 && parts.includes(account) && (parts.find((id) => id !== account) || account);
      if (peer && /^[1-9][0-9]*$/.test(peer) && /^[1-9][0-9]*$/.test(String(cursor))) peers[peer] = String(cursor);
    }
    await chrome.storage.local.set({ goRelayCursor: { scope, peers } });
  }
  await chrome.storage.session?.set({ goRelayBrowserSession: scope });
  goRelayStatus = status;
}

async function importGoRelayLegacyState(connection, account, adminId, topics, legacy, status) {
  const byThread = new Map(topics.map((topic) => [topic.thread, topic]));
  const retained = new Map([...legacy.telegramManagedTopics, ...legacy.telegramSettingsTopics]
    .filter((topic) => String(topic.chatId) === adminId).map((topic) => [Number(topic.topicId), topic]));
  const readStates = Object.values(legacy.telegramOutgoingMessageReadStatuses || {});
  const fields = topics.map((topic) => {
    const old = retained.get(topic.thread);
    const read = readStates.find((item) => Number(item.topicId) === topic.thread && String(item.chatId) === adminId);
    return {
      thread: topic.thread, peer: topic.peer, name: String(old?.name || ""),
      icon: String(read?.topicIconBeforeMarker || old?.iconCustomEmojiId || ""),
      read_id: /^[1-9][0-9]*$/.test(String(read?.messageId)) ? String(read.messageId) : "",
      unread: read?.readState === "unread", marker_active: read?.markerApplied === true
    };
  });
  for (let offset = 0; offset < fields.length; offset += 50) {
    await connection.request("legacy.appearance", { account, topics: fields.slice(offset, offset + 50) });
  }
  for (const queued of legacy.telegramPendingTopicUpdates || []) {
    if (!queued.updates?.length) continue;
    const thread = Number(queued.topic?.topicId);
    const topic = byThread.get(thread);
    if (!topic || topic.peer !== String(queued.topic?.nsUserId || "") || String(queued.topic?.chatId) !== adminId) {
      throw new Error("旧版待发队列的话题映射不完整");
    }
    const echo = (legacy.telegramOutgoingMessageEchoes || []).find((item) => item.id === queued.echoId);
    const updates = queued.updates.map(({ update_id, message }) => ({ update_id, message: {
      from: message?.from && { id: message.from.id, is_bot: message.from.is_bot },
      chat: message?.chat && { id: message.chat.id, type: message.chat.type },
      message_thread_id: message?.message_thread_id, media_group_id: message?.media_group_id,
      message_id: message?.message_id, text: message?.text, caption: message?.caption,
      photo: message?.photo, document: message?.document
    } }));
    const uploaded = Object.fromEntries(updates.flatMap(({ update_id }) => {
      const markdown = legacy.telegramPendingTopicImageMarkdowns?.[String(update_id)];
      return typeof markdown === "string" && markdown ? [[String(update_id), markdown]] : [];
    }));
    await connection.request("legacy.pending", {
      account, thread, updates, uploaded,
      attempted: queued.sendAttempted === true || Boolean(queued.echoId && queued.sendAttempted !== false),
      failure: String(queued.sendFailure || ""),
      verification: { baseline: String(queued.baselineMessageId ?? ""), fingerprint: String(echo?.fingerprint || "") }
    });
  }
  const processed = (legacy.telegramProcessedTopicUpdateIds || []).map(Number)
    .filter((id) => Number.isSafeInteger(id) && id > 0).slice(-500);
  if (processed.length) await connection.request("legacy.processed", { account, updates: processed });
  const settings = await getGoRelaySettings();
  const scope = settings.endpoint + "|" + account;
  const now = Date.now();
  for (const echo of legacy.telegramOutgoingMessageEchoes || []) {
    const peer = String(echo.userId || "");
    if (echo.status !== "sent" || String(echo.originChatId) !== adminId
        || byThread.get(Number(echo.originTopicId))?.peer !== peer
        || !/^[a-f0-9]{64}$/.test(echo.fingerprint || "")
        || !Number.isFinite(Number(echo.createdAt)) || now - Number(echo.createdAt) >= GO_RELAY_ECHO_TTL
        || !echo.id) continue;
    await updateGoRelayEcho(scope, `legacy-echo:${echo.id}`, (current) => current || ({
      peer, baseline: String(echo.baselineMessageId ?? ""), fingerprint: echo.fingerprint,
      manual: true, updatedAt: Number(echo.createdAt)
    }));
  }
  for (const item of fields) {
    if (!item.read_id) continue;
    const id = `legacy-read:${item.thread}:${item.read_id}`;
    await updateGoRelayEcho(scope, id, (current, now) => current || ({
      peer: item.peer, messageId: item.read_id, manual: true, readState: "", updatedAt: now,
      markIncoming: (legacy.telegramPendingTopicReadUserIds || []).map(String).includes(item.peer)
    }));
  }
  for (const peer of new Set((legacy.telegramPendingTopicReadUserIds || []).map(String))) {
    if (!/^[1-9][0-9]*$/.test(peer)) continue;
    await updateGoRelayEcho(scope, `legacy-mark:${peer}`, (current, now) => current || ({ peer, updatedAt: now, markIncoming: true }));
  }
  if (status.telegram_inbox) {
    const starts = (legacy.telegramPendingPersonalStartUpdates || []).map((item) => item.update).filter(Boolean);
    for (let offset = 0; offset < starts.length; offset += 30) {
      await connection.request("legacy.transport", { account, starts: starts.slice(offset, offset + 30) });
    }
    const markerKey = "relayTelegramTopicRead";
    const marks = (await chrome.storage.local.get({ [markerKey]: {} }))[markerKey];
    for (const field of fields) {
      if (field.marker_active && field.read_id) {
        marks[`${adminId}:${account}:${field.thread}`] = { id: field.read_id, state: "unread", at: Date.now() };
      }
    }
    await chrome.storage.local.set({ [markerKey]: marks, goRelayLegacyTransportMigration: settings.endpoint });
  }
  await chrome.storage.local.set({ goRelayLegacyMigration: settings.endpoint });
}

function handleGoRelayMessage(message, sender, sendResponse) {
  if (!message?.type?.startsWith?.("relay:")) return false;
  const optionsURL = chrome.runtime.getURL("options/options.html");
  if (sender.url !== optionsURL && !sender.url?.startsWith(optionsURL + "#")) {
    sendResponse({ ok: false, error: "请从扩展设置页操作" });
    return false;
  }
  changeGoRelay(message)
    .then((result) => sendResponse({ ok: true, result }))
    .catch((error) => sendResponse({ ok: false, error: error.message }));
  return true;
}

function onGoRelayFrame(connection, frame) {
  if (isGoRelayBackupRestoring()) return;
  if (frame.type === "topics.changed") {
    syncGoRelayTopicDeletions(connection)?.catch((error) => { goRelayError = error.message; });
  }
  if (frame.type === "notifications.changed" && connection === goRelayConnection) {
    connection.request("status.get").then((status) => applyGoRelayStatus(connection, status))
      .catch((error) => { goRelayError = error.message; });
  }
  if (frame.type === "telegram.inbox.changed") runRelayTelegramInbox(connection);
  if (frame.type === "node.poll") {
    if (Date.now() >= goRelayNextSyncAt) runGoRelaySync(connection);
    runGoRelayReviewContinuations(connection);
  }
  const preset = typeof frame.id === "string" && frame.id.startsWith("preset-ns:");
  if (frame.type === "node.send" && (preset || /^tg:[0-9]+:[0-9]+(?::[0-9]+:album:[0-9]+)?$/.test(frame.id || ""))
      && !goRelayRunningJobs.has(frame.id)) {
    goRelayRunningJobs.add(frame.id);
    goRelaySendWork = goRelaySendWork.then(() => executeGoRelaySend(connection, frame))
      .catch(async () => {
        goRelayError = "NodeSeek 私信发送或回执暂不可用";
        if (goRelayConnection === connection && goRelayStatus?.topic_state && frame.payload?.account) {
          await connection.request("node.retry", { account: frame.payload.account }, frame.id).catch(() => {});
        }
      })
      .finally(() => { goRelayRunningJobs.delete(frame.id); });
  }
}

function applyGoRelayStatus(connection, status) {
  return queueGoRelayStatusWork(() => storeGoRelayStatus(connection, status));
}

function queueGoRelayStatusWork(action) {
  const work = goRelayStatusWork.then(action);
  goRelayStatusWork = work.catch(() => {});
  return work;
}

async function storeGoRelayStatus(connection, status) {
  if (connection !== goRelayConnection || !status) return;
  const previous = goRelayStatus;
  if (status.notification_revision < previous?.notification_revision) return;
  if (!isGoRelayBackupRestoring() && status.configured && status.notifications?.direct?.length) {
    status = Number.isSafeInteger(status.notification_revision)
      ? await connection.request("notifications.patch", { revision: status.notification_revision, changes: { direct: [] } })
      : await connection.request("notifications.save", { ...status.notifications, direct: [] });
    if (connection !== goRelayConnection) return;
  }
  if (status.configured && status.bot_id && status.notifications
      && (!previous || previous.bot_id !== status.bot_id
        || hasGoRelayNotificationTarget(previous.notifications) !== hasGoRelayNotificationTarget(status.notifications))) {
    const scope = [connection.endpoint, status.bot_id, status.admin_id].join("|");
    const active = hasGoRelayNotificationTarget(status.notifications);
    const { goRelayTargetBaseline } = await chrome.storage.local.get({ goRelayTargetBaseline: null });
    const saved = goRelayTargetBaseline?.scope === scope ? goRelayTargetBaseline : null;
    const pending = active && !isGoRelayBackupRestoring() && Boolean(saved && (!saved.active || saved.pending));
    const baseline = { scope, active, pending };
    if (connection !== goRelayConnection) return;
    goRelayTargetBaselinePending = pending;
    if (saved?.active !== active || saved?.pending !== pending) await chrome.storage.local.set({ goRelayTargetBaseline: baseline });
    if (connection !== goRelayConnection) return;
  }
  goRelayStatus = status;
  if (!previous) return;
  const policyChanged = JSON.stringify(previous.notifications) !== JSON.stringify(status.notifications);
  if (!policyChanged && previous.silent === status.silent && previous.notification_revision === status.notification_revision) return;
  if (policyChanged && !isGoRelayBackupRestoring()) await rebaselineGoRelayNotifications(previous.notifications || {}, status.notifications || {});
  if (connection === goRelayConnection) {
    chrome.runtime.sendMessage({ type: "go-relay-notifications-changed" }).catch(() => {});
  }
}

function syncGoRelayTopicDeletions(connection) {
  if (isGoRelayBackupRestoring() || connection !== goRelayConnection || !goRelayStatus?.topic_deletion_sync || !goRelayStatus.configured) return;
  if (!connection.topicDeletionWork) {
    connection.topicDeletionWork = consumeGoRelayTopicDeletions(connection, String(goRelayStatus.admin_id))
      .finally(() => { connection.topicDeletionWork = null; });
  }
  return connection.topicDeletionWork;
}

async function consumeGoRelayTopicDeletions(connection, adminId) {
  while (connection === goRelayConnection) {
    const threads = await connection.request("topics.deletions");
    if (!threads.length || connection !== goRelayConnection) return;
    const deleted = new Set(threads.map(Number));
    const legacy = { telegramManagedTopics: [], telegramSettingsTopics: [] };
    const defaults = {
      ...legacy, relayTelegramTopicList: null, relayTelegramTopicRead: {},
      relayTelegramDialogSelections: {}, relayTelegramSettingsMenus: {}
    };
    const current = await chrome.storage.local.get(defaults);
    const updates = {};
    for (const key of Object.keys(legacy)) {
      const items = Array.isArray(current[key]) ? current[key] : [];
      const retained = items.filter((item) => String(item?.chatId) !== adminId || !deleted.has(Number(item?.topicId)));
      if (retained.length !== items.length) updates[key] = retained;
    }
    const cached = current.relayTelegramTopicList;
    if (Array.isArray(cached?.topics) && cached.endpoint === connection.endpoint) {
      const topics = cached.topics.filter((item) => String(item?.chatId) !== adminId || !deleted.has(Number(item?.topicId)));
      if (topics.length !== cached.topics.length) updates.relayTelegramTopicList = { ...cached, topics };
    }
    const marks = Object.entries(current.relayTelegramTopicRead || {});
    const retainedMarks = marks.filter(([key]) => {
      const [chat, , thread] = key.split(":");
      return chat !== adminId || !deleted.has(Number(thread));
    });
    if (retainedMarks.length !== marks.length) updates.relayTelegramTopicRead = Object.fromEntries(retainedMarks);
    const dialogs = Object.entries(current.relayTelegramDialogSelections || {});
    const retainedDialogs = dialogs.filter(([key]) => {
      const [chat, thread] = key.split(":");
      return chat !== adminId || !deleted.has(Number(thread));
    });
    if (retainedDialogs.length !== dialogs.length) updates.relayTelegramDialogSelections = Object.fromEntries(retainedDialogs);
    const menus = Object.entries(current.relayTelegramSettingsMenus || {});
    const retainedMenus = menus.filter(([key]) => {
      const [endpoint, chat, thread] = key.split("|");
      return endpoint !== connection.endpoint || chat !== adminId || !deleted.has(Number(thread));
    });
    if (retainedMenus.length !== menus.length) updates.relayTelegramSettingsMenus = Object.fromEntries(retainedMenus);
    if (Object.keys(updates).length) await chrome.storage.local.set(updates);
    if (connection !== goRelayConnection) return;
    await connection.request("topics.deletions.ack", threads);
    chrome.runtime.sendMessage({ type: "go-relay-topics-changed" }).catch(() => {});
  }
}

async function rebaselineGoRelayNotifications(previous, current) {
  const hasSystemNotifications = (policy) => policy.follow || policy.feed || policy.like;
  if (previous.private === false
      && (current.private !== false || (!hasSystemNotifications(previous) && hasSystemNotifications(current)))) {
    goRelayPrivateBaselineEpoch += 1;
    await chrome.storage.local.remove("goRelayCursor");
  }
  if (!previous.rss && current.rss) {
    await chrome.storage.local.remove([NODESEEK_NOTIFICATION_KEYS.rssSeenIds,
      NODESEEK_NOTIFICATION_KEYS.rssPendingPosts, NODESEEK_NOTIFICATION_KEYS.rssInitialized]);
  }
  const activityKinds = [["mention", "at"], ["reply", "reply"]].filter(([key]) => !previous[key] && current[key]);
  if (activityKinds.length) {
    const key = NODESEEK_NOTIFICATION_KEYS.mentionReplyCursors;
    const stored = await chrome.storage.local.get({ [key]: {} });
    const cursors = { ...stored[key] };
    for (const [, kind] of activityKinds) delete cursors[kind];
    await chrome.storage.local.set({ [key]: cursors });
  }

}

function hasGoRelayNotificationTarget(settings = {}) {
  return settings.personal !== false;
}

function runGoRelaySync(connection, force = false) {
  const settings = goRelayStatus?.notifications || {};
  if (isGoRelayBackupRestoring() || goRelaySyncWork || !goRelayStatus?.enabled || !hasGoRelayNotificationTarget(settings)) return;
  const now = Date.now();
  const node = force || now >= goRelayNextPrivateAt;
  const rss = settings.rss && (force || now >= goRelayNextRssAt);
  if (node) goRelayNextPrivateAt = now + 1000 * (settings.interval || 30);
  if (rss) goRelayNextRssAt = now + 1000 * (settings.rss_interval || 60);
  goRelayNextSyncAt = settings.rss ? Math.min(goRelayNextPrivateAt, goRelayNextRssAt) : goRelayNextPrivateAt;
  if (!node && !rss) return;
  goRelaySyncWork = syncGoRelayMessages(connection, { node, rss })
    .catch((error) => { goRelayError = String(error?.message || "NodeSeek 私信暂不可读取"); })
    .finally(() => { goRelaySyncWork = null; });
}

async function relayNodeSeekAccount() {
  const user = await fetchLuckyCurrentUser("https://www.nodeseek.com/");
  return String(user?.member_id || "");
}

function refreshGoRelayNodeAccount(connection) {
  if (connection !== goRelayConnection || isGoRelayBackupRestoring() || !goRelayStatus?.enabled) {
    return Promise.resolve("");
  }
  if (connection.accountRefresh) return connection.accountRefresh;
  const now = Date.now();
  if (!goRelayStatus.account && now < (connection.nextAccountCheckAt ?? 0)) return Promise.resolve("");

  connection.nextAccountCheckAt = now + GO_RELAY_ACCOUNT_RETRY_MS;
  connection.accountRefresh = announceGoRelayNodeAccount(connection).finally(() => {
    connection.accountRefresh = null;
  });
  return connection.accountRefresh;
}

async function announceGoRelayNodeAccount(connection) {
  let error = "";
  const account = await relayNodeSeekAccount().catch((failure) => {
    error = relayNodeSeekFailureReason(failure, "读取 NodeSeek 账号失败");
    return "";
  });
  const { endpoint } = await getGoRelaySettings();
  if (connection !== goRelayConnection || endpoint !== connection.endpoint || isGoRelayBackupRestoring() || !goRelayStatus?.enabled) return "";
  const previous = goRelayStatus.account;
  const status = await connection.request("node.status", {
    account, images: true, ...(goRelayStatus.conversation_presets && { presets: true })
  });
  if (connection !== goRelayConnection || isGoRelayBackupRestoring() || !goRelayStatus?.enabled) return "";
  await applyGoRelayStatus(connection, status);
  if (connection !== goRelayConnection || !goRelayStatus?.enabled || (goRelayStatus.account || "") !== account) return "";
  if (!account) goRelayError = error || "请在当前浏览器登录 NodeSeek";
  else if (!previous) goRelayError = "";
  return account;
}

async function syncGoRelayMessages(connection, due = { node: true, rss: true }) {
  const settings = await getGoRelaySettings();
  if (!(goRelayStatus?.enabled ?? settings.enabled) || connection !== goRelayConnection || settings.endpoint !== connection.endpoint) return;
  const account = await refreshGoRelayNodeAccount(connection);
  if (connection !== goRelayConnection || !goRelayStatus?.enabled) return;
  if (goRelayStatus.telegram_inbox) {
    goRelayStatus = await activateRelayTelegramInbox(connection, goRelayStatus);
    if (goRelayStatus.telegram_inbox_active) runRelayTelegramInbox(connection);
  }
  runGoRelayReviewContinuations(connection);
  if (account) await initializeGoRelayBrowserSession(settings, account);
  if (!hasGoRelayNotificationTarget(goRelayStatus.notifications)) return;
  await applyGoRelayTargetBaseline(connection);
  if (connection !== goRelayConnection || !goRelayStatus?.enabled || !hasGoRelayNotificationTarget(goRelayStatus.notifications)) return;
  const results = await Promise.allSettled([
    ...(account && due.node ? [syncGoRelayPrivateMessages(connection, settings, account)] : []),
    syncGoRelayActivity(connection, account, goRelayStatus?.notifications, due)
  ]);
  const failed = results.find((result) => result.status === "rejected");
  if (failed) throw failed.reason;
  if (account && goRelayStatus?.account === account) goRelayError = "";
}

async function initializeGoRelayBrowserSession(settings, account) {
  const session = chrome.storage.session;
  if (!session) return;
  const scope = settings.endpoint + "|" + account;
  const seen = await session.get({ goRelayBrowserSession: "" });
  if (seen.goRelayBrowserSession === scope) return;
  if (!await shouldReplayGoRelayOfflineMessages(goRelayStatus)) await resetGoRelayNotificationBaseline();
  await session.set({ goRelayBrowserSession: scope });
}

async function shouldReplayGoRelayOfflineMessages(status) {
  const sharedDefault = status?.notifications?.offline !== false;
  if (!status?.telegram_device_claims) return sharedDefault;
  const { telegramOfflineMessageSyncEnabled } = await chrome.storage.local.get({
    telegramOfflineMessageSyncEnabled: sharedDefault
  });
  return telegramOfflineMessageSyncEnabled === true;
}

function applyGoRelayTargetBaseline(connection) {
  return queueGoRelayStatusWork(async () => {
    if (!goRelayTargetBaselinePending || connection !== goRelayConnection) return;
    const { goRelayTargetBaseline: baseline } = await chrome.storage.local.get({ goRelayTargetBaseline: null });
    if (!baseline?.pending || connection !== goRelayConnection) return;
    await resetGoRelayNotificationBaseline();
    await chrome.storage.local.set({ goRelayTargetBaseline: { ...baseline, pending: false } });
    goRelayTargetBaselinePending = false;
  });
}

function resetGoRelayNotificationBaseline() {
  return chrome.storage.local.remove([
    "goRelayCursor", NODESEEK_NOTIFICATION_KEYS.mentionReplyCursors, NODESEEK_NOTIFICATION_KEYS.rssSeenIds,
    NODESEEK_NOTIFICATION_KEYS.rssPendingPosts, NODESEEK_NOTIFICATION_KEYS.rssInitialized
  ]);
}

async function goRelayShouldSilence() {
  try {
    const window = await chrome.windows.getLastFocused({ windowTypes: ["normal"] });
    if (!window?.focused) return false;
    const [tab] = await chrome.tabs.query({ active: true, windowId: window.id });
    const address = new URL(tab?.url || "");
    return address.protocol === "https:" && (address.hostname === "nodeseek.com" || address.hostname.endsWith(".nodeseek.com"));
  } catch (_error) {
    return false;
  }
}

function keepGoRelayEcho(entry, now) {
  return entry.markIncoming === true || (entry.messageId && (entry.readState !== "read" || entry.markerState !== "read"))
    || now - entry.updatedAt < GO_RELAY_ECHO_TTL;
}

function updateGoRelayEcho(scope, id, change) {
  const work = goRelayEchoWork.then(async () => {
    const { goRelayEchoes } = await chrome.storage.local.get({ goRelayEchoes: {} });
    const now = Date.now();
    const echoes = Object.fromEntries(Object.entries(goRelayEchoes[scope] || {}).filter(([, item]) => keepGoRelayEcho(item, now)));
    const next = change(echoes[id], now);
    if (next) echoes[id] = next;
    else delete echoes[id];
    await chrome.storage.local.set({ goRelayEchoes: { ...goRelayEchoes, [scope]: echoes } });
  });
  goRelayEchoWork = work.catch(() => {});
  return work;
}

async function getGoRelayEchoes(scope) {
  const { goRelayEchoes } = await chrome.storage.local.get({ goRelayEchoes: {} });
  const now = Date.now();
  return Object.entries(goRelayEchoes[scope] || {})
    .filter(([, item]) => keepGoRelayEcho(item, now))
    .sort(([, a], [, b]) => a.updatedAt - b.updatedAt);
}

function goRelayViewed(message) {
  if (message?.viewed === true || String(message?.viewed) === "1") return "read";
  if (message?.viewed === false || String(message?.viewed) === "0") return "unread";
  return "";
}

async function reconcileGoRelayEchoes(scope, account, peer, messages, echoes) {
  const records = echoes.filter(([, item]) => item.peer === peer);
  const known = new Set(records.map(([, item]) => item.messageId).filter(Boolean));
  const byMessage = new Map();
  for (const message of messages) {
    if (String(message?.sender_id) !== account || String(message?.receiver_id) !== peer) continue;
    const messageId = String(message.id);
    let match = records.find(([, entry]) => entry.messageId === messageId);
    if (!match && !known.has(messageId)) {
      const eligible = records.filter(([, entry]) => !entry.messageId && isNodeSeekMessageIdAfter(messageId, entry.baseline));
      if (eligible.length) {
        const fingerprint = await getNodeSeekOutgoingFingerprint(peer, message.content || "");
        match = eligible.find(([, entry]) => entry.fingerprint === fingerprint);
      }
    }
    if (!match) continue;
    const [job, echo] = match;
    known.add(messageId);
    byMessage.set(messageId, true);
    const readState = goRelayViewed(message);
    if (echo.messageId === messageId && (!readState || echo.readState === readState || echo.readState === "read")) continue;
    echo.messageId = messageId;
    echo.readState = readState || echo.readState;
    await updateGoRelayEcho(scope, job, (current, now) => current && ({
      ...current, messageId, readState: echo.readState, updatedAt: now
    }));
  }
  return byMessage;
}

function syncGoRelayReadMarkers(connection, scope, account) {
  if (connection.readMarkerWork) return connection.readMarkerWork;
  const work = applyGoRelayReadMarkers(connection, scope, account)
    .finally(() => { connection.readMarkerWork = null; });
  connection.readMarkerWork = work;
  return work;
}

async function applyGoRelayReadMarkers(connection, scope, account) {
  const echoes = await getGoRelayEchoes(scope);
  const blocked = new Set();
  echoes.sort(([, a], [, b]) => Number(b.messageId || 0) - Number(a.messageId || 0));
  for (const [job, echo] of echoes) {
    if (connection !== goRelayConnection || !goRelayStatus?.topic_state) return;
    if (!echo.messageId || !echo.readState || echo.markerState === echo.readState || blocked.has(echo.peer)) continue;
    const status = goRelayStatus;
    const observation = { account, peer: echo.peer, id: echo.messageId, state: echo.readState };
    try {
      if (status.telegram_inbox_active && status.telegram_transport) {
        if (status.telegram_read_feedback) await connection.request("telegram.read_state", observation);
        const thread = await syncRelayTelegramReadMarker(connection, status, observation);
        if (!thread) {
          blocked.add(echo.peer);
          continue;
        }
        if (status.telegram_read_feedback) await connection.request("telegram.read_state", { ...observation, thread });
      } else {
        await connection.request("node.read_state", { ...observation, job, ...(echo.manual && { manual: true }) });
      }
      await updateGoRelayEcho(scope, job, (current) => current?.messageId === echo.messageId
        ? { ...current, markerState: echo.readState } : current);
    } catch (_error) {
      // The observation stays pending while private-message delivery keeps advancing.
      blocked.add(echo.peer);
    }
  }
}

async function syncGoRelayPrivateMessages(connection, settings, account) {
  const epoch = goRelayPrivateBaselineEpoch;
  const response = await fetchNodeSeekWithTimeout("https://www.nodeseek.com/api/notification/message/list", {
    credentials: "include", cache: "no-store", headers: { Accept: "application/json" }
  });
  if (!response.ok) throw new Error("读取 NodeSeek 私信失败");
  const summary = await response.json();
  if (!summary?.success || !Array.isArray(summary.msgArray)) throw new Error("NodeSeek 私信接口未就绪");
  const scope = settings.endpoint + "|" + account;
  const stored = (await chrome.storage.local.get({ goRelayCursor: null })).goRelayCursor;
  const previous = stored?.scope === scope ? stored.peers : null;
  const observed = connection.presetWelcomePoll;
  const checkInterval = Number(goRelayStatus?.notifications?.interval) || 30;
  const watchingForNewContacts = goRelayStatus?.conversation_presets && observed?.scope === scope
    && Date.now() - observed.at <= Math.max(60_000, checkInterval * 2500);
  connection.presetWelcomePoll = { scope, at: Date.now() };
  const cursors = structuredClone(previous || {});
  const hasTopicState = goRelayStatus?.topic_state === true;
  const echoes = hasTopicState ? await getGoRelayEchoes(scope) : [];
  const silent = hasTopicState && await goRelayShouldSilence();
  const conversations = summary.msgArray.filter((entry) => {
    const peer = getConversationPeerId(entry, account);
    return /^[1-9][0-9]*$/.test(peer) && /^\d+$/.test(String(entry.max_id));
  });
  const systemState = await chrome.storage.local.get({ goRelaySystemPeers: {}, telegramSystemNotificationUserId: "" });
  const labelled = conversations.find((entry) => getConversationMemberName(entry, getConversationPeerId(entry, account)) === "系统通知");
  let systemPeer = labelled ? getConversationPeerId(labelled, account)
    : systemState.goRelaySystemPeers[account] || String(systemState.telegramSystemNotificationUserId || "");
  const rememberSystemPeer = async (peer) => {
    if (systemState.goRelaySystemPeers[account] === peer) return;
    systemState.goRelaySystemPeers[account] = peer;
    await chrome.storage.local.set({ goRelaySystemPeers: systemState.goRelaySystemPeers });
  };
  if (labelled) await rememberSystemPeer(systemPeer);
  const results = [];
  for (const entry of conversations) {
    if (connection !== goRelayConnection || epoch !== goRelayPrivateBaselineEpoch) return;
    const peer = getConversationPeerId(entry, account);
    const latest = String(entry.max_id);
    const name = getConversationMemberName(entry, peer);
    const pending = echoes.some(([, echo]) => echo.peer === peer && (echo.markIncoming || echo.readState !== "read"));
    if (!previous) cursors[peer] = latest;
    const changed = Boolean(previous) && isNodeSeekMessageIdAfter(latest, cursors[peer]);
    if (!pending && !changed) continue;
    try {
      const conversation = await fetchNodeSeekConversationMessages(peer);
      const messages = conversation.msgArray.slice().sort((a, b) => Number(a.id) - Number(b.id));
      const isSystem = peer === systemPeer || name === "系统通知"
        || messages.some((item) => getConversationMemberName(item, peer) === "系统通知");
      if (isSystem && peer !== systemPeer) {
        systemPeer = peer;
        await rememberSystemPeer(peer);
      }
      const reflected = pending || changed && echoes.some(([, echo]) => echo.peer === peer)
        ? await reconcileGoRelayEchoes(scope, account, peer, messages, echoes) : new Map();
      if (changed) {
        if (!messages.some((item) => String(item?.id) === latest)) throw new Error("NodeSeek 私信列表尚未同步");
        if (watchingForNewContacts && !isSystem && peer !== account && !Object.hasOwn(previous, peer)
            && goRelayStatus?.notifications?.private !== false && goRelayStatus?.notifications?.personal !== false
            && messages.length && messages.every((message) =>
              String(message.sender_id) === peer && String(message.receiver_id) === account)) {
          await connection.request("node.preset.welcome", { account, peer });
        }
        for (const item of messages) {
          const id = String(item.id);
          if (!isNodeSeekMessageIdAfter(id, cursors[peer]) || Number(id) > Number(latest)) continue;
          if (reflected.has(id)) {
            cursors[peer] = id;
            continue;
          }
          const incoming = String(item.sender_id) === peer && String(item.receiver_id) === account;
          const outgoing = hasTopicState && !incoming && String(item.sender_id) === account && String(item.receiver_id) === peer;
          if (!incoming && !outgoing) continue;
          if (epoch !== goRelayPrivateBaselineEpoch || goRelayTargetBaselinePending
              || !(goRelayStatus?.enabled ?? settings.enabled) || !hasGoRelayNotificationTarget(goRelayStatus?.notifications)) return;
          await relayGoPrivateMessage(connection, account, peer, name, item, outgoing, silent, isSystem);
          cursors[peer] = id;
          if (outgoing && !isSystem && goRelayStatus?.notifications?.private !== false
              && goRelayStatus?.notifications?.personal !== false && goRelayViewed(item)) {
            await updateGoRelayEcho(scope, `manual:${id}`, (current, now) => current || ({
              peer, messageId: id, manual: true, readState: "", updatedAt: now
            }));
          }
        }
        cursors[peer] = latest;
      }
      const reads = echoes.filter(([, echo]) => echo.peer === peer && echo.markIncoming);
      if (reads.length) {
        await markNodeSeekRelayConversationRead(peer, account);
        for (const [job] of reads) await updateGoRelayEcho(scope, job, (current) => current && ({ ...current, markIncoming: false }));
      }
    } catch (error) {
      results.push(error);
    }
  }
  const after = await getGoRelaySettings();
  if (epoch === goRelayPrivateBaselineEpoch && (goRelayStatus?.enabled ?? after.enabled)
      && after.endpoint === settings.endpoint && connection === goRelayConnection) {
    await chrome.storage.local.set({ goRelayCursor: { scope, peers: cursors } });
  }
  if (hasTopicState) syncGoRelayReadMarkers(connection, scope, account).catch(() => {});
  if (results.length) throw results[0];
}

async function relayGoPrivateMessage(connection, account, peer, name, item, outgoing, silent, isSystem = name === "系统通知") {
  if (connection !== goRelayConnection) throw new Error("Go 服务连接不可用");
  const status = goRelayStatus;
  const policy = status?.notifications || {};
  const category = isSystem && !outgoing ? getNodeSeekSystemNotificationCategory(item.content) : "";
  const enabled = category ? (policy[category] ?? (category !== "follow")) : policy.private !== false;
  if (!enabled) return;
  const media = extractNodeSeekMessageMedia(item.content);
  const post = category === "follow" ? await fetchNodeSeekSystemNotificationPostContent(item.content) : null;
  const text = post ? formatNodeSeekSystemPostNotificationBody(media.text, post) : media.text;
  const images = status?.image_relay ? media.imageUrls : [];
  const content = status?.image_relay ? text : [text, ...media.imageUrls].filter(Boolean).join("\n\n");
  if (!content && !images.length) return;
  const id = String(item.id);
  if (status?.telegram_inbox_active && status.telegram_transport) {
    const source = { account, peer, message_id: id };
    if (status.telegram_delivery_review && status.delivery_reviews > 0
        && await connection.request("telegram.delivery.reviewed", source)) return;
    const notification = {
      event: isSystem ? `system:${id}` : `dm:${peer}:${id}`,
      legacyEvent: `ns-dm:${[account, peer].sort().join(":")}:${id}`,
      account, peer: isSystem ? "@system" : peer, name: isSystem ? "系统" : name, text: content, images, outgoing, silent
    };
    try {
      await sendRelayTelegramNotification(connection, status, notification);
    } catch (error) {
      if (!status.telegram_delivery_review || !isUnconfirmedTelegramSend(error)) throw error;
      await connection.request("telegram.delivery.review", {
        ...source, operation_id: error.telegramOperationId,
        notification: {
          ...notification, text: content.slice(0, 4000),
          silent: Boolean(status.silent || silent)
        }
      });
    }
    return;
  }
  if (isSystem) {
    const activity = [text, ...media.imageUrls].filter(Boolean).join("\n\n");
    if (activity && (category || status?.telegram_system_fallback)) {
      await connection.request("node.activity", { id, account, kind: "system", category, text: activity, ...(silent && { silent }) });
    }
    return;
  }
  await connection.request("node.received", {
    id, account, peer, name: name.slice(0, 96), text: content,
    ...(images.length && { images }), ...(outgoing && { outgoing }), ...(silent && { silent })
  });
}

function runGoRelayReviewContinuations(connection) {
  if (isGoRelayBackupRestoring() || goRelayReviewWork || connection !== goRelayConnection ||
      !goRelayStatus?.telegram_review_actions || !goRelayStatus?.account ||
      !(goRelayStatus.pending_delivery_reviews > 0) || !goRelayStatus.enabled ||
      !hasGoRelayNotificationTarget(goRelayStatus.notifications)) return;
  goRelayReviewWork = continueGoRelayReviews(connection, goRelayStatus.account)
    .catch((error) => { if (connection === goRelayConnection) goRelayError = error.message; })
    .finally(() => { goRelayReviewWork = null; });
}

async function continueGoRelayReviews(connection, account) {
  const available = () => connection === goRelayConnection && goRelayStatus?.account === account &&
    goRelayStatus.enabled && hasGoRelayNotificationTarget(goRelayStatus.notifications);
  for (let i = 0; i < 5 && available(); i += 1) {
    const review = await connection.request("telegram.delivery.next");
    if (!review || !available()) return;
    const { peer, message_id, revision, thread, notification } = review;
    const decision = { peer, message_id, revision, action: "complete" };
    try {
      await sendRelayTelegramNotification(connection, goRelayStatus, notification, { thread });
    } catch (error) {
      if (isUnconfirmedTelegramSend(error)) {
        decision.action = "repark";
        decision.operation_id = error.telegramOperationId;
      } else {
        if (!error.relayRequestRejected && (!error.telegramDeliveryState ||
            ["queued", "sending"].includes(error.telegramDeliveryState) || error.retryAfterSeconds > 0)) throw error;
        decision.action = "block";
      }
    }
    if (!available()) return;
    await connection.request("telegram.delivery.resolve", decision);
  }
}

async function syncGoRelayActivity(connection, account, settings = {}, due = { node: true, rss: true }) {
  const silent = goRelayStatus?.topic_state === true && await goRelayShouldSilence();
  const deliver = (kind, text, entry) => {
    if (connection !== goRelayConnection || !goRelayStatus?.enabled) throw new Error("Go 服务连接不可用");
    if (goRelayTargetBaselinePending || !hasGoRelayNotificationTarget(goRelayStatus.notifications)) throw new Error("Telegram 推送目标未就绪");
    const comment = kind === "rss" ? "" : normalizeNodeSeekActivityId(entry.comment_id);
    if (goRelayStatus?.telegram_inbox_active && goRelayStatus.telegram_transport) {
      const [peer, name] = { at: ["@mention", "提及"], reply: ["@reply", "回复"], rss: ["@rss", "监控"] }[kind];
      return sendRelayTelegramNotification(connection, goRelayStatus, {
        event: `${kind}:${entry.id}`, account, peer, name, text, comment, silent,
        legacyEvent: comment ? `activity-comment:${account}:${comment}` : (kind === "rss" ? `rss:${entry.id}` : `activity:${kind}:${entry.id}`)
      });
    }
    return connection.request("node.activity", {
      id: String(entry.id), account, kind, text, comment,
      ...(silent && { silent })
    });
  };
  const failures = [];
  for (const [kind, enabled] of [["at", settings.mention], ["reply", settings.reply]]) {
    if (!enabled || !due.node || !account) continue;
    try {
      await checkForNewNodeSeekActivity(kind, deliver);
    } catch (error) {
      failures.push(error);
    }
  }
  if (due.rss && settings.rss && settings.rules?.length && (account || goRelayStatus?.topic_state)) {
    const rss = await chrome.storage.local.get({
      [NODESEEK_NOTIFICATION_KEYS.rssSeenIds]: [], [NODESEEK_NOTIFICATION_KEYS.rssPendingPosts]: [],
      [NODESEEK_NOTIFICATION_KEYS.rssInitialized]: false, [NODESEEK_NOTIFICATION_KEYS.rssHistory]: []
    });
    try {
      await checkNodeSeekRssPosts({
        ...rss, [NODESEEK_NOTIFICATION_KEYS.keywords]: settings.rules,
        [NODESEEK_NOTIFICATION_KEYS.blockedKeywords]: settings.blocked || [], [NODESEEK_NOTIFICATION_KEYS.boards]: settings.boards || []
      }, deliver);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw failures[0];
}

async function getGoRelayImageLink(connection, job, image, options) {
  if (image.url) return image.url;
  if (typeof image.id !== "string" || !Number.isSafeInteger(image.size) || image.size <= 0 || image.size > GO_RELAY_IMAGE_SIZE_LIMIT
      || !/^image\/[a-z0-9.+-]+$/i.test(image.mime || "")) {
    throw new Error("Go 中继图片信息不完整");
  }
  const request = { job, image: image.id };
  try {
    if (options.imageUploadEnabled === false) throw new Error("Telegram 图片转发需要启用图床上传");
    const bytes = new Uint8Array(image.size);
    for (let offset = 0; offset < bytes.length; offset += GO_RELAY_IMAGE_CHUNK_SIZE) {
      const chunk = atob(await connection.request("node.image.chunk", { ...request, offset }));
      if (chunk.length !== Math.min(GO_RELAY_IMAGE_CHUNK_SIZE, bytes.length - offset)) {
        throw new Error("Go 中继图片数据不完整");
      }
      for (let index = 0; index < chunk.length; index += 1) bytes[offset + index] = chunk.charCodeAt(index);
    }
    const file = new File([bytes], image.name || "nodeseeker-image", { type: image.mime });
    const url = await uploadImageViaNodeImagePage(file, options.uploadFieldName || DEFAULT_OPTIONS.uploadFieldName);
    await connection.request("node.image.saved", { ...request, url });
    return url;
  } catch (error) {
    await connection.request("node.image.retry", request).catch(() => {});
    throw error;
  }
}

async function formatGoRelayPrivateMessage(connection, id, caption, images) {
  if (!images.length) return caption;
  const options = await getOptions();
  const alt = String(options.markdownAltText || "image").replace(/[\[\]\r\n]/g, "");
  const lines = [];
  for (const image of images) {
    const link = await getGoRelayImageLink(connection, id, image, options);
    lines.push(`![${alt}](${link})`);
  }
  return [...lines, caption.trim()].filter(Boolean).join("\n\n");
}

function relayNodeSeekFailureReason(error, fallback) {
  const reason = String(error?.message || fallback || "").replace(/https?:\/\/\S+/gi, "[地址]");
  return reason.replace(/\b\d+:[A-Za-z0-9_-]{15,}\b/g, "[凭据]").slice(0, 300);
}

async function executeGoRelaySend(connection, frame, delivery = null) {
  const preset = typeof frame.id === "string" && frame.id.startsWith("preset-ns:");
  const settings = await getGoRelaySettings();
  if (!(goRelayStatus?.enabled ?? settings.enabled) || connection !== goRelayConnection) return;
  const { account, peer, text: caption, images = [], verification } = frame.payload || {};
  const verifyOnly = verification && /^(?:0|[1-9][0-9]*)$/.test(verification.baseline || "")
    && /^[a-f0-9]{64}$/.test(verification.fingerprint || "");
  if (!/^[1-9][0-9]*$/.test(account || "") || !/^[1-9][0-9]*$/.test(peer || "")
      || !Array.isArray(images) || images.length > 10 || typeof caption !== "string"
      || (verification && !verifyOnly) || (!verifyOnly && ((!caption.trim() && !images.length) || caption.length > (images.length ? 10258 : 4096)))) {
    if (delivery) await delivery.confirm("failed", "NodeSeek 私信内容不符合发送要求");
    return;
  }
  const verify = async () => {
    const current = await getGoRelaySettings();
    if (!(goRelayStatus?.enabled ?? current.enabled) || current.endpoint !== settings.endpoint || goRelayConnection !== connection
        || await relayNodeSeekAccount() !== account) {
      throw Object.assign(new Error("需要验证当前 NodeSeek 账号"), { code: "NODESEEK_DM_NOT_DISPATCHED" });
    }
  };
  await verify();
  const stored = (await chrome.storage.local.get({ goRelayReceipts: {} })).goRelayReceipts;
  const echoScope = settings.endpoint + "|" + account;
  const scope = echoScope + "|" + frame.id;
  const trackEcho = goRelayStatus?.topic_state === true;
  let receipt = stored[scope];
  const remember = async (state, baseline = receipt?.baseline, fingerprint = receipt?.fingerprint, reason) => {
    receipt = { state, baseline, fingerprint, savedAt: Date.now(), ...(reason && { reason }) };
    stored[scope] = receipt;
    await chrome.storage.local.set({ goRelayReceipts: stored });
  };

  if (!receipt && verifyOnly) {
    await remember("attempting", verification.baseline, verification.fingerprint);
  }
  if (!receipt) {
    const text = await formatGoRelayPrivateMessage(connection, frame.id, caption, images);
    const baseline = await getNodeSeekSendBaselineMessageId(peer);
    const fingerprint = images.length || trackEcho || preset ? await getNodeSeekOutgoingFingerprint(peer, text) : undefined;
    if (preset && !await connection.request("node.preset.begin", { account, baseline, fingerprint }, frame.id)) return;
    await delivery?.started?.();
    await remember("attempting", baseline, fingerprint);
    if (trackEcho) await updateGoRelayEcho(echoScope, frame.id, (_entry, now) => ({ peer, baseline, fingerprint, updatedAt: now }));
    try {
      await sendNodeSeekPrivateMessage(peer, text, images.length > 0, verify);
      await remember("sent");
    } catch (error) {
      if (error?.code === "NODESEEK_DM_NOT_DISPATCHED") {
        delete stored[scope];
        await chrome.storage.local.set({ goRelayReceipts: stored });
        if (trackEcho) await updateGoRelayEcho(echoScope, frame.id, () => null);
        if (preset) await connection.request("node.preset.release", { account }, frame.id).catch(() => {});
        throw error;
      }
      if (error?.code === "NODESEEK_DM_REJECTED") {
        await remember("failed", receipt.baseline, receipt.fingerprint, relayNodeSeekFailureReason(error, "NodeSeek 拒绝发送"));
      }
    }
  }

  if (receipt.state === "attempting") {
    const expected = receipt.fingerprint || await getNodeSeekOutgoingFingerprint(peer, caption);
    const matched = await findNodeSeekOutgoingMessageByFingerprint(peer, expected, receipt.baseline);
    if (!matched && trackEcho && !verifyOnly && Date.now() - receipt.savedAt < 120_000) {
      if (delivery) await delivery.retry();
      else await connection.request("node.retry", { account }, frame.id);
      return;
    }
    await remember(matched ? "sent" : "unknown", receipt.baseline, receipt.fingerprint, matched ? "" : "发送结果尚未核对成功");
  }
  if (trackEcho && receipt.state === "sent") {
    await updateGoRelayEcho(echoScope, frame.id, (entry, now) => ({
      ...(entry || { peer, baseline: receipt.baseline, fingerprint: receipt.fingerprint }),
      markIncoming: !(preset && frame.id.includes(":welcome:")), updatedAt: now
    }));
  } else if (trackEcho && receipt.state === "failed") {
    await updateGoRelayEcho(echoScope, frame.id, () => null);
  }
  if (delivery) await delivery.confirm(receipt.state, receipt.reason);
  else await connection.request("node.receipt", { account, state: receipt.state }, frame.id);
  delete stored[scope];
  await chrome.storage.local.set({ goRelayReceipts: stored });
  goRelayError = "";
}
