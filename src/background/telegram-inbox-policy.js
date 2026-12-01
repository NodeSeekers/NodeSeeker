let relayTelegramInboxWork;

function relayInboxCommand(event, username) {
  const parts = String(event.text || "").trim().split(/\s+/);
  const command = parts[0].toLowerCase();
  if (command === "/start" || (username && command === `/start@${username.toLowerCase()}`)) return "start";
  const label = parts.join("").replace(/^⚙️?/, "");
  if (label === "打开设置") return "open";
  if (label === "收起键盘") return "hide";
  return "";
}

async function activateRelayTelegramInbox(connection, status) {
  if (!status.telegram_inbox || status.telegram_inbox_active || !status.webhook_enabled || status.pending) return status;
  return connection.request("telegram.inbox.activate");
}

function runRelayTelegramInbox(connection) {
  if (isGoRelayBackupRestoring() || relayTelegramInboxWork || !goRelayStatus?.telegram_inbox_active || connection !== goRelayConnection) return;
  relayTelegramInboxWork = processRelayTelegramInbox(connection)
    .catch((error) => { goRelayError = error.message; })
    .finally(() => { relayTelegramInboxWork = null; });
}

async function processRelayTelegramInbox(connection) {
  const events = [];
  let after = 0;
  for (let page = 0; page < 10; page += 1) {
    const batch = await connection.request("telegram.inbox.list", { after, preserve_thread_order: true });
    events.push(...batch);
    if (batch.length < 30) break;
    const next = batch.at(-1)?.sequence;
    if (!Number.isSafeInteger(next) || next <= after) break;
    after = next;
  }
  const remaining = new Map(events.map((event) => [event.id, event]));
  const blocked = new Set();
  for (const event of events) {
    if (connection !== goRelayConnection) return;
    if (!remaining.delete(event.id)) continue;
    let status = goRelayStatus;
    const command = relayInboxCommand(event, status.username);
    const admin = Number(status.admin_id);
    const group = [event];
    if (!command && !event.callback && event.album) {
      for (const sibling of remaining.values()) {
        if (sibling.thread === event.thread && sibling.album === event.album) {
          group.push(sibling);
          remaining.delete(sibling.id);
        }
      }
      group.sort((a, b) => a.id - b.id);
    }
    const ids = group.map((item) => item.id);
    const skip = (reason) => connection.request("telegram.inbox.ack", {
      ids, ...(status.telegram_delivery_feedback && { outcome: "skipped", reason })
    });
    if (!command && !event.callback && !status.enabled) continue;
    if (blocked.has(event.thread) && !command && !event.callback) continue;
    const privateMessage = !command && !event.callback && event.thread && !String(event.text || "").startsWith("/");
    if (privateMessage && event.album && Date.now() - 1000 * Math.max(...group.map((item) => item.received)) < 3200) {
      blocked.add(event.thread);
      continue;
    }
    if (privateMessage && status.notifications?.personal !== false && !status.account) {
      const account = await refreshGoRelayNodeAccount(connection).catch((error) => {
        if (connection === goRelayConnection) goRelayError = relayNodeSeekFailureReason(error, "读取 NodeSeek 账号失败");
        return "";
      });
      if (!account) continue;
      const updated = goRelayStatus;
      if (connection !== goRelayConnection || !updated?.enabled || updated.bot_id !== status.bot_id || updated.admin_id !== status.admin_id) return;
      if (updated.account !== account) continue;
      status = updated;
    }
    try {
      if (status.telegram_device_claims && !await connection.request("telegram.inbox.claim", { ids })) {
        blocked.add(event.thread);
        continue;
      }
      if (command || event.callback) {
        await handleRelayTelegramManagement(connection, status, admin, event, command);
        await connection.request("telegram.inbox.ack", { ids });
        continue;
      }
      if (!event.thread || String(event.text || "").startsWith("/")) {
        await skip("未匹配到私聊话题或是未知命令");
        continue;
      }
      if (status.notifications?.personal === false) {
        await skip("个人推送目标已关闭");
        continue;
      }
      const route = await connection.request("telegram.route.reverse", event.thread);
      if (!route || !/^\d+$/.test(route.peer) || route.account !== status.account) {
        await skip("话题没有对应的 NodeSeek 私聊");
        continue;
      }
      await deliverRelayTelegramInboxMessage(connection, status, admin, route, group);
    } catch (error) {
      blocked.add(event.thread);
      const delay = Math.min(3600, Math.max(10, Number(error.retryAfterSeconds) || 0));
      await connection.request("telegram.inbox.defer", {
        ids, delay, ...(status.telegram_delivery_feedback && { reason: relayNodeSeekFailureReason(error, "转发暂不可用") })
      }).catch(() => {});
      goRelayError = String(error.message || "Telegram 消息待处理");
    }
  }
}

async function prepareRelayTelegramInboxImage(connection, event) {
  const key = "relayTelegramInboxImages";
  const cache = (await chrome.storage.local.get({ [key]: {} }))[key];
  if (cache[event.id]) return cache[event.id].url;
  const options = await getOptions();
  if (options.imageUploadEnabled === false) throw new Error("请在 NodeSeeker 的「图床配置」开启上传");
  const image = await relayTelegramOperation(connection, [goRelayStatus.admin_id, "prepare-image", event.id], "prepareImage", { update_id: event.id });
  let url = image?.url;
  if (!url) {
    if (!Number.isSafeInteger(image?.size) || image.size <= 0 || image.size > GO_RELAY_IMAGE_SIZE_LIMIT || !/^image\/[a-z0-9.+-]+$/i.test(image.mime || "")) {
      throw new Error("Go 暂存图片信息不完整");
    }
    const bytes = new Uint8Array(image.size);
    for (let offset = 0; offset < bytes.length; offset += GO_RELAY_IMAGE_CHUNK_SIZE) {
      const chunk = atob(await connection.request("telegram.media.chunk", { operation: image.operation, offset }));
      if (chunk.length !== Math.min(GO_RELAY_IMAGE_CHUNK_SIZE, bytes.length - offset)) throw new Error("Go 暂存图片数据不完整");
      for (let index = 0; index < chunk.length; index += 1) bytes[offset + index] = chunk.charCodeAt(index);
    }
    const file = new File([bytes], image.name || "nodeseeker-image", { type: image.mime });
    url = await uploadImageViaNodeImagePage(file, options.uploadFieldName || DEFAULT_OPTIONS.uploadFieldName);
  }
  if (typeof url !== "string" || !url.startsWith("https://")) throw new Error("图床没有返回图片链接");
  const existing = (await chrome.storage.local.get({ [key]: {} }))[key];
  existing[event.id] = { url, at: Date.now() };
  await chrome.storage.local.set({ [key]: Object.fromEntries(Object.entries(existing).sort(([, a], [, b]) => b.at - a.at).slice(0, 500)) });
  return url;
}

async function deliverRelayTelegramInboxMessage(connection, status, admin, route, events) {
  const ids = events.map((event) => event.id);
  const original = { chat_id: admin, message_thread_id: route.thread, disable_notification: true };
  const images = [];
  try {
    for (const event of events) {
      if (event.image) images.push({ url: await prepareRelayTelegramInboxImage(connection, event) });
    }
  } catch (error) {
    const title = String(error.message || "图片暂时未能上传").slice(0, 220);
    await relayTelegramOperation(connection, [admin, "image-notice", ids[0]], "sendMessage", {
      ...original, text: error.telegramErrorCode === 413 ? title : `图片待重试。${title}`
    }).catch(() => {});
    if (error.telegramErrorCode === 413) {
      await connection.request("telegram.inbox.ack", {
        ids, outcome: "failed", ...(status.telegram_delivery_feedback && { reason: relayNodeSeekFailureReason(error, "图片无法上传") })
      });
      return;
    }
    throw error;
  }
  const text = [...new Set(events.map((event) => String(event.text || event.caption || "").trim()).filter(Boolean))].join("\n\n");
  if (!images.length && !text) {
    await relayTelegramOperation(connection, [admin, "unsupported", ids[0]], "sendMessage", {
      ...original, text: "目前支持文字和图片私信。这条消息类型暂不支持。"
    });
    await connection.request("telegram.inbox.ack", {
      ids, ...(status.telegram_delivery_feedback && { outcome: "skipped", reason: "消息类型暂不支持" })
    });
    return;
  }
  const job = `inbox:${admin}:${route.thread}:${ids.join(":")}`;
  const frame = { id: job, payload: { account: status.account, peer: route.peer, text, images } };
  const run = goRelaySendWork.then(() => executeGoRelaySend(connection, frame, {
    started: status.telegram_delivery_feedback ? () => connection.request("telegram.inbox.progress", { ids }) : undefined,
    confirm: (outcome, reason) => connection.request("telegram.inbox.ack", {
      ids, outcome, ...(status.telegram_delivery_feedback && reason && { reason })
    }),
    retry: () => connection.request("telegram.inbox.defer", {
      ids, delay: 10, ...(status.telegram_delivery_feedback && { outcome: "verifying", reason: "正在核对 NodeSeek 发送结果" })
    })
  }));
  goRelaySendWork = run.catch(() => {});
  await run;
}

function relayManagementButton(text, suffix) {
  return { text, callback_data: `relay:${suffix}` };
}

function relayManagementHome(silent) {
  return { text: "NodeSeek 设置", reply_markup: { inline_keyboard: [[
    relayManagementButton(silent ? "关闭静音" : "开启静音", silent ? "silent:off" : "silent:on"),
    relayManagementButton("对话管理", "list:0")
  ]] } };
}

async function relayManagementCommands(connection, admin) {
  const scope = { type: "chat", chat_id: admin };
  try {
    let existing = await relayTelegramOperation(connection, [admin, "commands", "scoped"], "getMyCommands", { scope, language_code: "zh" });
    if (!existing?.length) existing = await relayTelegramOperation(connection, [admin, "commands", "default"], "getMyCommands", { language_code: "zh" });
    const commands = [...(existing || []).filter((command) => command.command !== "start").slice(0, 99), { command: "start", description: "打开 NodeSeek 设置" }];
    await relayTelegramOperation(connection, [admin, "commands", "save"], "setMyCommands", { scope, language_code: "zh", commands });
  } catch (_error) {
    // Existing commands remain usable while Telegram is temporarily unavailable.
  }
}

async function handleRelayTelegramManagement(connection, status, admin, event, command) {
  const chat = { chat_id: admin, disable_notification: true };
  const execute = (part, method, params) => relayTelegramOperation(connection, [admin, "menu", event.id, part], method, params);
  if (event.callback) {
    const route = await connection.request("telegram.route.get", { peer: "@settings", account: "" });
    if (route.thread !== event.thread) return;
    if (status.telegram_menu_refresh) {
      const menu = await readRelaySettingsMenu(connection, admin, route.thread);
      if (menu.message && menu.message !== event.message) {
        await execute("old-menu", "answerCallbackQuery", { callback_query_id: event.callback, text: "菜单已刷新，请使用最新一条" });
        return;
      }
    }
    await relayManagementCallback(connection, status, admin, route, event, execute);
    return;
  }
  if (command === "start") await connection.request("telegram.contact.started", admin);
  if (command === "start" || command === "hide") {
    await execute("clear", "sendMessage", { ...chat, text: "已收起旧键盘", reply_markup: { remove_keyboard: true } });
  }
  if (command === "hide") return;
  const open = (replace) => ensureRelayTelegramTopic(connection, { chat_id: admin }, "@settings", "", "", { replace });
  let route = await open(0);
  if (command === "start") {
    await execute("keyboard", "sendMessage", { ...chat, text: "NodeSeeker 已连接", reply_markup: {
      resize_keyboard: true, keyboard: [[{ text: "打开设置" }, { text: "收起键盘" }]]
    } });
  }
  await relayManagementCommands(connection, admin);
  const show = () => execute(`home:${route.thread}`, "sendMessage", { ...chat, message_thread_id: route.thread, ...relayManagementHome(status.silent) });
  let sent;
  try {
    sent = await show();
  } catch (error) {
    if (!isRelayTelegramTopicMissing(error)) throw error;
    route = await open(route.thread);
    sent = await show();
  }
  if (status.telegram_menu_refresh && sent?.message_id > 0) {
    const menu = await readRelaySettingsMenu(connection, admin, route.thread);
    if (menu.message && menu.message !== sent.message_id) {
      await execute("remove-old-buttons", "editMessageReplyMarkup", {
        chat_id: admin, message_id: menu.message, reply_markup: { inline_keyboard: [] }
      }).catch((error) => {
        if (!relayTelegramErrorMatches(error, "not modified", "message to edit not found", "message id invalid", "message can’t be edited", "message can't be edited")) throw error;
      });
    }
    await chrome.storage.local.set({ relayTelegramSettingsMenus: { ...menu.entries, [menu.scope]: sent.message_id } });
  }
}

async function readRelaySettingsMenu(connection, admin, thread) {
  const scope = [connection.endpoint, admin, thread].join("|");
  const state = await chrome.storage.local.get({ relayTelegramSettingsMenus: {}, telegramSettingsTopics: [] });
  const entries = state.relayTelegramSettingsMenus || {};
  const legacy = (Array.isArray(state.telegramSettingsTopics) ? state.telegramSettingsTopics : [])
    .find((item) => Number(item.chatId) === admin && Number(item.topicId) === thread);
  return { scope, entries, message: Number(entries[scope] || legacy?.menuMessageId || 0) };
}

function relayDialogTitle(topic) {
  return `${topic.icon || "💬"} ${Array.from(String(topic.name || "未命名对话")).slice(0, 42).join("")}`;
}

function renderRelayDialogs(topics, selected, page, notice) {
  const pages = Math.max(1, Math.ceil(topics.length / 8));
  page = Math.min(page, pages - 1);
  const rows = topics.slice(page * 8, page * 8 + 8).map((topic) => [
    relayManagementButton(`${selected.includes(topic.topicId) ? "✅" : "⬜️"} ${relayDialogTitle(topic)}`, `toggle:${page}:${topic.topicId}`)
  ]);
  if (topics.length) {
    rows.push([relayManagementButton(`删除已选（${selected.length}）`, `prepare:${page}`), relayManagementButton("全选", `all:${page}`)]);
    rows.push([relayManagementButton("清空选择", `clear:${page}`), relayManagementButton("返回", "home")]);
  } else rows.push([relayManagementButton("返回", "home")]);
  const pagination = [];
  if (page > 0) pagination.push(relayManagementButton("上一页", `list:${page - 1}`));
  if (page + 1 < pages) pagination.push(relayManagementButton("下一页", `list:${page + 1}`));
  if (pagination.length) rows.push(pagination);
  return { text: [notice, `对话管理（${topics.length}）\n已选 ${selected.length} 个，删除前会再次确认。`].filter(Boolean).join("\n"), reply_markup: { inline_keyboard: rows } };
}

async function relayManagementCallback(connection, status, admin, route, event, execute) {
  let suffix = String(event.data || "");
  if (suffix.startsWith("nsh:")) {
    const local = suffix.slice(4);
    if (local === "mute") suffix = status.silent ? "relay:silent:off" : "relay:silent:on";
    else if (local === "home") suffix = "relay:home";
    else suffix = `relay:list:${Number(local.split(":").at(-1)) || 0}`;
  }
  if (!suffix.startsWith("relay:")) return;
  const action = suffix.slice(6);
  const answer = (text) => execute("answer", "answerCallbackQuery", { callback_query_id: event.callback, ...(text && { text }) }).catch(() => {});
  let content = relayManagementHome(status.silent);
  if (action === "silent:on" || action === "silent:off") {
    const silent = action === "silent:on";
    const supportsPatch = Number.isSafeInteger(status.notification_revision);
    const method = supportsPatch ? "notifications.patch" : "notifications.save";
    const payload = supportsPatch
      ? { revision: status.notification_revision, changes: { silent } }
      : { ...status.notifications, silent };
    await applyGoRelayStatus(connection, await connection.request(method, payload));
    await chrome.storage.local.set({ telegramSilentPushEnabled: silent });
    content = relayManagementHome(silent);
  } else if (action !== "home") {
    const result = await relayManagementDialogs(connection, admin, route, event, action);
    if (!result) {
      await answer();
      return;
    }
    if (result.deletedSettings) {
      await answer(result.notice + " 发送 /start 可重新打开设置。");
      return;
    }
    content = result;
  }
  await answer();
  await execute("edit", "editMessageText", { chat_id: admin, message_id: event.message, ...content }).catch((error) => {
    if (!relayTelegramErrorMatches(error, "not modified")) throw error;
  });
}

async function relayManagementDialogs(connection, admin, route, event, action) {
  const [kind, rawPage, argument] = action.split(":");
  const page = Number(rawPage);
  if (!Number.isSafeInteger(page) || page < 0 || !["list", "toggle", "all", "clear", "prepare", "remove"].includes(kind)) return null;
  let topics = await connection.request("topics.list");
  const key = "relayTelegramDialogSelections";
  const scope = `${admin}:${event.thread}:${event.message}`;
  const stored = (await chrome.storage.local.get({ [key]: {} }))[key];
  const previous = stored[scope] || {};
  const present = new Set(topics.map((topic) => topic.topicId));
  let selected = (previous.selected || []).filter((id) => present.has(id));
  let confirmation;
  let notice = "";
  if (kind === "toggle") {
    const id = Number(argument);
    if (!present.has(id)) return null;
    selected = selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id];
  } else if (kind === "all") selected = [...present];
  else if (kind === "clear") selected = [];
  else if (kind === "prepare") {
    if (selected.length) confirmation = { id: String(event.id), topics: selected };
    else notice = "请先勾选要删除的对话。";
  } else if (kind === "remove") {
    if (!previous.confirmation || previous.confirmation.id !== argument) return null;
    const failed = [];
    let deletedSettings = false;
    let deleted = 0;
    for (const thread of previous.confirmation.topics) {
      if (!present.has(thread)) continue;
      try {
        const result = await connection.request("topics.delete", [thread]);
        if (!result.deleted) throw new Error("Telegram 未确认删除话题");
        deleted += 1;
        deletedSettings ||= thread === route.thread;
      } catch (_error) {
        failed.push(thread);
      }
    }
    notice = `已删除 ${deleted} 个对话，${failed.length} 个未删除。`;
    if (deletedSettings) return { notice, deletedSettings };
    selected = failed;
    topics = await connection.request("topics.list");
  }
  stored[scope] = { selected, confirmation, at: Date.now() };
  await chrome.storage.local.set({ [key]: Object.fromEntries(Object.entries(stored).sort(([, a], [, b]) => b.at - a.at).slice(0, 100)) });
  if (!confirmation) return renderRelayDialogs(topics, selected, page, notice);
  const preview = topics.filter((topic) => selected.includes(topic.topicId)).slice(0, 5).map(relayDialogTitle);
  return { text: [`确认删除选中的 ${selected.length} 个对话及其中的消息？`, ...preview, ...(selected.length > 5 ? [`另有 ${selected.length - 5} 个对话`] : [])].join("\n"),
    reply_markup: { inline_keyboard: [[relayManagementButton(`确认删除（${selected.length}）`, `remove:${page}:${confirmation.id}`), relayManagementButton("取消", `list:${page}`)]] } };
}
