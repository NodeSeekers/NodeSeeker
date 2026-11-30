const RELAY_TELEGRAM_TOPIC_STYLES = {
  "@system": { name: "系统", icon: "5309984423003823246", color: 16766590 },
  "@rss": { name: "监控", icon: "5309965701241379366", color: 9367192 },
  "@mention": { name: "提及", icon: "5379748062124056162", color: 16478047 },
  "@reply": { name: "回复", icon: "5417915203100613993", color: 13338331 },
  "@settings": { name: "Settings", icon: "5350554349074391003", color: 7322096 }
};
const RELAY_TELEGRAM_PRIVATE_ICONS = [
  "5312241539987020022",
  "5309958691854754293",
  "5350452584119279096",
  "5309929258443874898",
  "5377690785674175481",
  "5309950797704865693",
  "5350554349074391003",
  "5312322066328853156",
  "5312486108309757006",
  "5310029292527164639",
  "5310228579009699834",
  "5377498341074542641",
  "5312315739842026755",
  "5420331611830886484",
  "5350481781306958339",
  "5357107601584693888",
  "5375159220280762629",
  "5384327463629233871",
  "5350513667144163474",
  "5310157398516703416",
  "5357120306097956843",
  "5310303848311562896",
  "5350424168615649565",
  "5413625003218313783",
  "5350497316203668441",
  "5350422527938141909",
  "5418196338774907917",
  "5350648297189023928",
  "5309832892262654231",
  "5350751634102166060",
  "5377624166436445368",
  "5386395194029515402",
  "5350387571199319521",
  "5357419403325481346",
  "5368585403467048206",
  "5377580546748588392",
  "5377317729109811382",
  "5357298525765902091",
  "5357370526597653193",
  "5357188789351490453",
  "5348227245599105972",
  "5386435923204382258",
  "5377675010259297233",
  "5386609083400856174",
  "5368808634392257474",
  "5350548830041415279",
  "5377494501373780436",
  "5310094636159607472",
  "5310139157790596888",
  "5377468357907849200",
  "5418115271267197333",
  "5372819184658949787",
  "5350344462612570293",
  "5384574037701696503",
  "5310039132297242441",
  "5350658016700013471",
  "5357504778685392027",
  "5350367161514732241",
  "5350520238444126134",
  "5310132165583840589",
  "5350392020785437399",
  "5350406176997646350",
  "5350403544182694064",
  "5350444672789519765",
  "5312424913615723286",
  "5312054580060625569",
  "5309744892677727325",
  "5238156910363950406",
  "5235579393115438657",
  "5238027455754680851",
  "5238234236955148254",
  "5237889595894414384",
  "5237999392438371490",
  "5235912661102773458"
];

async function relayTelegramOperationKey(intent) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(intent)));
  return "plugin:" + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function relayTelegramDeliveryError(result) {
  return Object.assign(new Error(result.description || (result.state === "failed" ? "Telegram 拒绝了请求" : "Telegram 投递结果待核对")), {
    telegramDeliveryState: result.state, telegramErrorCode: result.code, retryAfterSeconds: result.retry_after
  });
}

function relayTelegramErrorMatches(error, ...parts) {
  const text = String(error.message || "").toLowerCase().replace(/[_-]/g, " ");
  return error.telegramDeliveryState === "failed" && error.telegramErrorCode === 400 && parts.some((part) => text.includes(part));
}

async function relayTelegramOperation(connection, intent, method, params) {
  const base = await relayTelegramOperationKey(intent);
  const key = "relayTelegramOperationRetry";
  const { [key]: retries } = await chrome.storage.local.get({ [key]: {} });
  const previous = retries[base];
  if (previous?.next > Date.now()) {
    throw relayTelegramDeliveryError({ state: "failed", code: 429, retry_after: Math.ceil((previous.next - Date.now()) / 1000) });
  }
  const attempt = previous?.attempt || 0;
  const id = `${base}:${attempt}`;
  let outcome;
  try {
    outcome = await connection.request("telegram.submit", { id, method, params });
  } catch (error) {
    if (!error.relayRequestRejected) throw error;
    // A reconnect can observe changed presentation settings for a request already accepted by Go.
    try {
      outcome = await connection.request("telegram.result", id);
    } catch (lookupError) {
      if (!lookupError.relayRequestRejected) throw lookupError;
      throw relayTelegramDeliveryError({ state: "failed", description: error.message });
    }
  }
  for (let polls = 0; ["queued", "sending"].includes(outcome.state) && polls < 24; polls += 1) {
    await new Promise((resolve) => setTimeout(resolve, 450));
    outcome = await connection.request("telegram.result", id);
  }
  if (outcome.state === "sent") return outcome.value;
  const serverError = outcome.code >= 500 && outcome.code < 600;
  const correctedText = method === "sendMessage" && attempt === 0 && params.text?.length === 4000
    && relayTelegramErrorMatches(relayTelegramDeliveryError(outcome), "too long");
  const safeToRepeat = ["editForumTopic", "getForumTopicIconStickers"].includes(method);
  if ((outcome.state === "failed" && (outcome.code === 429 || serverError || correctedText || (method === "prepareImage" && outcome.retry_after > 0)))
      || (outcome.state === "unknown" && safeToRepeat)) {
    const backoff = outcome.code === 429 ? 3 : Math.min(300, 5 * 2 ** Math.min(attempt, 6));
    const next = Date.now() + 1000 * Math.max(backoff, outcome.retry_after || 0);
    const newest = (await chrome.storage.local.get({ [key]: {} }))[key];
    const retained = Object.fromEntries(Object.entries({ ...newest, [base]: { attempt: attempt + 1, next } })
      .sort(([, a], [, b]) => b.next - a.next).slice(0, 2000));
    await chrome.storage.local.set({ [key]: retained });
  }
  throw Object.assign(relayTelegramDeliveryError(outcome), { telegramOperationId: id, telegramMethod: method });
}

async function relayTelegramTopicStyle(peer, account, name) {
  if (RELAY_TELEGRAM_TOPIC_STYLES[peer]) return RELAY_TELEGRAM_TOPIC_STYLES[peer];
  const hash = await relayTelegramOperationKey([account, peer]);
  const icon = RELAY_TELEGRAM_PRIVATE_ICONS[Number.parseInt(hash.slice(-8), 16) % RELAY_TELEGRAM_PRIVATE_ICONS.length];
  return { name: Array.from(String(name || "").trim().replace(/\s+/g, " ") || "NodeSeek 用户").slice(0, 128).join(""), icon, color: 7322096 };
}

let relayTelegramDiagnosticWork = Promise.resolve();

function recordRelayTelegramDiagnostic(event, details) {
  const key = "telegramTopicDiagnostics";
  const work = relayTelegramDiagnosticWork.then(async () => {
    const data = (await chrome.storage.local.get({ [key]: [] }))[key];
    const entries = Array.isArray(data) ? data : [];
    await chrome.storage.local.set({ [key]: [...entries, { event, at: Date.now(), ...details }].slice(-200) });
  });
  relayTelegramDiagnosticWork = work.catch(() => {});
  return relayTelegramDiagnosticWork;
}

async function refreshRelayTelegramTopicStyle(connection, target, route, name, event) {
  const fixedStyle = RELAY_TELEGRAM_TOPIC_STYLES[route.peer];
  if (!fixedStyle && route.icon && (!name || route.name === name)) return route;
  const style = await relayTelegramTopicStyle(route.peer, route.account, name);
  const changes = {
    ...((fixedStyle || name) && route.name !== style.name && { name: style.name }),
    ...((!route.icon || (fixedStyle && route.icon !== style.icon)) && { icon_custom_emoji_id: style.icon })
  };
  if (!Object.keys(changes).length) return route;
  const patched = { ...route, name: changes.name ?? route.name, icon: changes.icon_custom_emoji_id ?? route.icon };
  try {
    await relayTelegramOperation(connection, [target.chat_id, route.thread, "appearance", event, changes], "editForumTopic", {
      chat_id: target.chat_id, message_thread_id: route.thread, ...changes
    }).catch((error) => {
      if (!relayTelegramErrorMatches(error, "not modified")) throw error;
    });
    await connection.request("telegram.route.save", patched);
    return patched;
  } catch (_error) {
    return route;
  }
}

async function ensureRelayTelegramTopic(connection, target, peer, account, name, { replace = 0, event } = {}) {
  const route = { peer, account: peer.startsWith("@") ? "" : account };
  const current = await connection.request("telegram.route.get", route);
  if (current.thread && current.thread !== replace) {
    const existing = { ...current, ...route };
    return event ? refreshRelayTelegramTopicStyle(connection, target, existing, name, event) : existing;
  }
  const previous = current.thread || 0;
  const generation = current.generation || 0;
  try {
    return await createRelayTelegramTopic(connection, target, route, name, previous, generation, generation);
  } catch (error) {
    if (!error.retiredTopic || previous || generation) throw error;
    // Older stores have a deletion receipt but no recorded route generation.
    return createRelayTelegramTopic(connection, target, route, name, 0, 0, error.retiredTopic);
  }
}

async function createRelayTelegramTopic(connection, target, route, name, previous, generation, retired) {
  const peer = route.peer;
  const { name: title, icon, color } = await relayTelegramTopicStyle(peer, route.account, name);
  const scope = [target.chat_id, route.account, peer, previous, "create-topic"];
  if (retired) scope.push("after-delete", retired);
  const params = { chat_id: target.chat_id, name: title, icon_color: color, icon_custom_emoji_id: icon };
  let topic;
  const replaced = previous || retired;
  const diagnostic = { kind: peer.startsWith("@") ? peer.slice(1) : "dm", ...(replaced && { replacedTopicId: replaced }) };
  await recordRelayTelegramDiagnostic("create_requested", diagnostic);
  try {
    topic = await relayTelegramOperation(connection, scope, "createForumTopic", params);
  } catch (error) {
    await recordRelayTelegramDiagnostic("create_failed", { ...diagnostic, telegramErrorCode: error.telegramErrorCode, state: error.telegramDeliveryState });
    if (!relayTelegramErrorMatches(error, "icon", "emoji")) throw error;
    const { icon_custom_emoji_id, ...fallback } = params;
    topic = await relayTelegramOperation(connection, [...scope, "color"], "createForumTopic", fallback);
  }
  if (!Number.isSafeInteger(topic?.message_thread_id) || topic.message_thread_id <= 0) throw new Error("Telegram 没有返回话题 ID");
  const created = { ...route, thread: topic.message_thread_id, previous, generation, name: title, icon: topic.icon_custom_emoji_id || "", intro: !peer.startsWith("@") && Boolean(name) };
  await recordRelayTelegramDiagnostic("create_received", { ...diagnostic, topicId: created.thread });
  try {
    await connection.request("telegram.route.save", created);
  } catch (error) {
    await recordRelayTelegramDiagnostic("mapping_save_failed", { ...diagnostic, topicId: created.thread });
    if (error.relayRequestRejected && error.message === "Telegram topic was deleted") error.retiredTopic = created.thread;
    throw error;
  }
  await recordRelayTelegramDiagnostic("mapping_saved", { ...diagnostic, topicId: created.thread });
  return created;
}

async function sendRelayTelegramParts(connection, intent, target, text, images, silent, alreadySent = () => false) {
  const params = { ...target, disable_notification: Boolean(silent) };
  const sendText = (part, text) => relayTelegramOperation(connection, [...intent, part], "sendMessage", {
    ...params, text: text.slice(0, 4000),
    ...(goRelayStatus?.telegram_link_preview && { link_preview_options: { is_disabled: true } })
  });
  const useCaption = text && text.length <= 1024;
  for (const [i, photo] of images.entries()) {
    if (alreadySent(`image:${i}`)) continue;
    const caption = i === 0 && useCaption ? text : "";
    try {
      await relayTelegramOperation(connection, [...intent, "photo", i], "sendPhoto", { ...params, photo, caption });
    } catch (error) {
      if (error.telegramDeliveryState !== "failed" || error.telegramErrorCode !== 400 || isRelayTelegramTopicMissing(error)) throw error;
      await sendText(`fallback:${i}`, [caption, `图片链接：${photo}`].filter(Boolean).join("\n"));
    }
  }
  if (text && (!images.length || !useCaption) && !alreadySent(images.length ? "caption" : "message")) await sendText("text", text);
}

function isRelayTelegramTopicMissing(error) {
  return relayTelegramErrorMatches(error, "thread not found", "topic not found");
}

async function syncRelayTelegramTopicIntro(connection, target, route, silent) {
  if (!route.intro) return;
  try {
    await relayTelegramOperation(connection, [target.chat_id, route.thread, "intro"], "sendMessage", {
      ...target, message_thread_id: route.thread, text: `${route.name} 开启了和你的私聊`,
      entities: [{ type: "code", offset: 0, length: route.name.length }], disable_notification: Boolean(silent)
    });
    await connection.request("telegram.route.intro", route);
  } catch (_error) {
    // The introduction has its own receipt and can be resumed on later messages.
  }
}

function isUnconfirmedTelegramSend(error) {
  return error.telegramDeliveryState === "unknown" && Boolean(error.telegramOperationId)
    && ["sendMessage", "sendPhoto"].includes(error.telegramMethod);
}

async function sendRelayTelegramNotification(connection, status, notification, { thread } = {}) {
  const chatId = Number(status.admin_id);
  if (status.notifications?.personal === false || !Number.isSafeInteger(chatId) || chatId <= 0) return;
  const target = { chat_id: chatId };
  const silent = status.silent || notification.silent;
  const attachments = notification.images || [];
  const legacy = notification.legacyEvent ? (await chrome.storage.local.get({ telegramDeliveryReceipts: {} })).telegramDeliveryReceipts : {};
  // Keep the existing personal delivery key so in-flight notifications can resume.
  const intent = [notification.account, notification.event, chatId, 0];
  const alreadySent = (thread) => (part) => {
    if (!notification.legacyEvent) return false;
    const destination = notification.legacyEvent.startsWith("activity-comment:") ? `${chatId}:personal` : `${chatId}:${thread}:personal`;
    return Boolean(legacy[`${notification.legacyEvent}:${destination}:${part}`]);
  };
  const text = notification.outgoing && notification.text ? "我：" + notification.text : notification.text;
  const sendParts = (thread) => sendRelayTelegramParts(connection, [...intent, thread],
    { ...target, message_thread_id: thread }, text, attachments, silent, alreadySent(thread));
  if (thread) return sendParts(thread);

  return withRelayTelegramCommentReceipt(status, target, notification, async () => {
    const open = (replace) => ensureRelayTelegramTopic(connection, target, notification.peer, notification.account, notification.name, { replace, event: notification.event });
    const send = async (route) => {
      await syncRelayTelegramTopicIntro(connection, target, route, silent);
      return sendParts(route.thread);
    };
    let route = await open(0);
    try {
      await send(route);
    } catch (error) {
      if (!isRelayTelegramTopicMissing(error)) throw error;
      const prior = route.thread;
      await recordRelayTelegramDiagnostic("send_thread_rejected", { topicId: prior, telegramErrorCode: error.telegramErrorCode });
      route = await open(prior);
      try {
        await send(route);
        await recordRelayTelegramDiagnostic("recovery_send_succeeded", { topicId: route.thread, replacedTopicId: prior });
      } catch (retryError) {
        await recordRelayTelegramDiagnostic("recovery_send_failed", { topicId: route.thread, replacedTopicId: prior });
        throw retryError;
      }
    }
  });
}

async function withRelayTelegramCommentReceipt(status, target, notification, send) {
  if (!notification.comment) return send();
  const storageKey = "relayTelegramCommentDestinations";
  const key = `${status.admin_id}:${notification.account}:${notification.comment}:${target.chat_id}:0`;
  const initial = (await chrome.storage.local.get({ [storageKey]: {} }))[storageKey][key];
  if (initial?.state === "sent") return;
  if (initial && initial.event !== notification.event) throw relayTelegramDeliveryError({ state: "unknown" });
  const save = async (state) => {
    const current = (await chrome.storage.local.get({ [storageKey]: {} }))[storageKey];
    if (state) current[key] = { event: notification.event, state, at: Date.now() };
    else delete current[key];
    const retained = Object.fromEntries(Object.entries(current).sort(([, a], [, b]) => b.at - a.at).slice(0, 3000));
    await chrome.storage.local.set({ [storageKey]: retained });
  };
  await save("pending");
  try {
    await send();
    await save("sent");
  } catch (error) {
    if (error.telegramDeliveryState === "failed") await save(null);
    throw error;
  }
}

async function syncRelayTelegramReadMarker(connection, status, { account, peer, id, state }) {
  let route = await connection.request("telegram.route.get", { account, peer });
  if (!route.thread) return 0;
  if (!route.icon) {
    route = await refreshRelayTelegramTopicStyle(connection, { chat_id: Number(status.admin_id) }, { ...route, account, peer }, "", `read:${id}`);
    if (!route.icon) return 0;
  }
  const markKey = "relayTelegramTopicRead";
  const key = `${status.admin_id}:${account}:${route.thread}`;
  const marks = (await chrome.storage.local.get({ [markKey]: {} }))[markKey];
  const previous = marks[key];
  if (previous && (Number(previous.id) > Number(id) || (previous.id === id && (previous.state === state || previous.state === "read")))) return route.thread;
  let icon = route.icon;
  if (state === "unread") {
    const stickerKey = "relayTelegramEyesIcon";
    icon = (await chrome.storage.local.get({ [stickerKey]: "" }))[stickerKey];
    if (!icon) {
      const list = await relayTelegramOperation(connection, ["read-marker-icons", status.admin_id, Math.floor(Date.now() / 3600000)], "getForumTopicIconStickers", {});
      icon = list?.find((item) => String(item.emoji || "").replace(/\uFE0F/g, "") === "👀")?.custom_emoji_id;
      if (!icon) return 0;
      await chrome.storage.local.set({ [stickerKey]: icon });
    }
  }
  if (previous?.state !== state) {
    await relayTelegramOperation(connection, [status.admin_id, "read-marker", route.thread, id, state], "editForumTopic", {
      chat_id: Number(status.admin_id), message_thread_id: route.thread, icon_custom_emoji_id: icon
    }).catch((error) => {
      if (!relayTelegramErrorMatches(error, "not modified")) throw error;
    });
  }
  const current = (await chrome.storage.local.get({ [markKey]: {} }))[markKey];
  current[key] = { id, state, at: Date.now() };
  await chrome.storage.local.set({ [markKey]: Object.fromEntries(Object.entries(current).sort(([, a], [, b]) => b.at - a.at).slice(0, 2000)) });
  return route.thread;
}
