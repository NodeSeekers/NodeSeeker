const goRelayDetails = document.querySelector("#goRelayConnection");
const goRelayEndpoint = document.querySelector("#goRelayEndpoint");
const goRelayPairCode = document.querySelector("#goRelayPairCode");
let goRelayViewState = { active: false };
let goRelayPairError = "";
let changingGoRelayConnection = false;
let changingGoRelayReview = false;
let renderedGoRelayReviews = "";

function showGoRelayConnectionState(state, label) {
  const indicator = document.querySelector("#goRelayConnectionState");
  indicator.dataset.state = state;
  indicator.textContent = label;
}

async function requestGoRelay(action, payload) {
  const response = await chrome.runtime.sendMessage({ type: "relay:" + action, payload });
  if (!response?.ok) throw new Error(response?.error || "Go 中继暂不可用");
  return response.result;
}

function saveGoRelayNotificationChanges(changes, revision, legacyPolicy) {
  if (!Number.isSafeInteger(goRelayViewState.status?.notification_revision)) return requestGoRelay("notifications", legacyPolicy);
  if (!Object.keys(changes).length) return null;
  return requestGoRelay("notificationPatch", { revision, changes });
}

async function renderGoRelay(view, restore = false) {
  const wasConfigured = goRelayViewState.status?.configured;
  const wasConnected = goRelayViewState.connected;
  const wasPaired = goRelayViewState.paired;
  goRelayViewState = { ...view, status: view.status || (view.paired ? goRelayViewState.status : null) };
  const state = goRelayViewState.status;
  if (view.paired) goRelayEndpoint.value = view.endpoint;
  goRelayEndpoint.disabled = view.paired;
  if (view.connected) {
    goRelayPairError = "";
    showGoRelayConnectionState("connected", "已连接");
  } else if (view.paired || view.error || goRelayPairError) {
    showGoRelayConnectionState("error", view.paired ? "未连接" : "连接失败");
  } else {
    showGoRelayConnectionState("pending", "未配对");
  }
  document.querySelector("#goRelayPairFields").hidden = view.paired;
  document.querySelector("#goRelayPair").hidden = view.paired;
  document.querySelector("#goRelayUnpair").hidden = !view.paired || (view.active && !state?.telegram_device_claims);
  document.querySelector("#goRelayImport").hidden =
    !view.connected || !view.legacyAvailable || (state?.legacy_imported && !view.legacyUpgradeAvailable) || view.active;
  const error = document.querySelector("#goRelayError");
  error.textContent = view.error || goRelayPairError;
  error.hidden = !error.textContent;
  const settingsChanged = state?.configured && Number.isSafeInteger(state.notification_revision) &&
    state.notification_revision !== telegramRenderedRevision && !telegramPolicySavesPending && !telegramConfigSaveTimer;
  if (view.connected && (restore || (!wasConfigured && state?.configured) || settingsChanged)) {
    await restoreTelegramConfig(state, { keepToken: true });
    await refreshTelegramManagedTopics();
  } else if (view.connected !== wasConnected || view.paired !== wasPaired) {
    await refreshTelegramManagedTopics();
  }
  if (view.connected && state?.configured) {
    renderTelegramMonitorStatus({ telegramMonitorPaused: !view.active });
    renderTelegramSilentPush({ telegramSilentPushEnabled: state.silent });
  }
  globalThis.refreshTelegramPresets?.(goRelayViewState);
  await refreshGoRelayReviews();
}

async function refreshGoRelayReviews() {
  const { connected, status } = goRelayViewState;
  const count = document.querySelector("#goRelayReviewCount");
  const section = document.querySelector("#goRelayReviews");
  const visible = connected && status?.telegram_review_actions && status.pending_delivery_reviews > 0;
  count.hidden = section.hidden = !visible;
  if (!visible) return;
  count.textContent = "· 待核对 " + status.pending_delivery_reviews + " 条";
  if (!goRelayDetails.open || changingGoRelayReview) return;
  const hint = document.querySelector("#goRelayReviewHint");
  const list = document.querySelector("#goRelayReviewList");
  const enabled = status.enabled && status.notifications?.personal !== false;
  hint.hidden = Boolean(enabled && status.account);
  hint.textContent = enabled ? "登录 NodeSeek 后可处理。" : "开启私信监控和推送目标后可处理。";
  if (!hint.hidden) {
    list.replaceChildren();
    renderedGoRelayReviews = "";
    return;
  }
  const rows = await requestGoRelay("deliveryReviews");
  if (changingGoRelayReview || !goRelayDetails.open) return;
  const key = JSON.stringify(rows);
  if (key === renderedGoRelayReviews) return;
  renderedGoRelayReviews = key;
  list.replaceChildren(...rows.map(buildGoRelayReviewRow));
}

function buildGoRelayReviewRow(review) {
  const row = document.createElement("li");
  row.className = "telegram-target-item";
  const text = document.createElement("span");
  const state = { working: "处理中", failed: "重发失败", blocked: "后续内容未发完" }[review.state];
  text.textContent = [
    review.name || "NodeSeek 消息",
    review.preview,
    state
  ].filter(Boolean).join(" · ");
  if (/^https?:\/\//i.test(review.photo || "")) {
    const link = document.createElement("a");
    link.href = review.photo;
    link.textContent = "查看图片";
    link.target = "_blank";
    link.rel = "noreferrer";
    text.append(" · ", link);
  }
  row.append(text);
  if (review.state === "working") return row;
  const buttons = document.createElement("div");
  buttons.className = "telegram-target-action-buttons";
  const actions = review.state === "blocked" ? [["continue", "继续发送"]]
    : [["confirm", "确认已送达"], ["retry", "重发"]];
  for (const [action, label] of actions) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label;
    button.addEventListener("click", () => openConfirmDialog({
      title: label,
      message: action === "retry" ? "请先在 Telegram 确认该条内容未收到，重发可能产生重复消息。"
        : action === "confirm" ? "确认这条内容已在 Telegram 收到。若还有未发送的内容，将继续处理。"
        : "继续处理这条通知剩下的内容。",
      confirmText: label
    }, () => resolveGoRelayReview(review, action)));
    buttons.append(button);
  }
  row.append(buttons);
  return row;
}

async function resolveGoRelayReview({ peer, message_id, revision }, action) {
  if (changingGoRelayReview) return;
  changingGoRelayReview = true;
  const buttons = [...document.querySelectorAll("#goRelayReviewList button")];
  buttons.forEach((button) => { button.disabled = true; });
  try {
    await renderGoRelay(await requestGoRelay("resolveDelivery", { peer, message_id, revision, action }));
  } catch (error) {
    showToast(formatToastError(error, "投递处理失败"), "error");
  } finally {
    changingGoRelayReview = false;
    buttons.forEach((button) => { button.disabled = false; });
    await refreshGoRelayPage();
  }
}

async function relayConnectionAction(action, payload) {
  if (changingGoRelayConnection) return;
  changingGoRelayConnection = true;
  if (action === "pair") {
    goRelayPairError = "";
    showGoRelayConnectionState("pending", "连接中");
    document.querySelector("#goRelayError").hidden = true;
  }
  const buttons = [...goRelayDetails.querySelectorAll("button")];
  buttons.forEach((button) => { button.disabled = true; });
  try {
    await renderGoRelay(await requestGoRelay(action, payload), true);
    if (action === "pair") goRelayPairCode.value = "";
    goRelayDetails.open = false;
  } catch (error) {
    if (action === "pair") {
      goRelayPairError = error.message;
      showGoRelayConnectionState("error", "连接失败");
    }
    const status = document.querySelector("#goRelayError");
    status.textContent = error.message;
    status.hidden = false;
  } finally {
    changingGoRelayConnection = false;
    buttons.forEach((button) => { button.disabled = false; });
  }
}

let refreshingGoRelay = false;
async function refreshGoRelayPage() {
  if (refreshingGoRelay || changingGoRelayConnection || document.hidden || document.querySelector("#telegram-panel").hidden) return;
  refreshingGoRelay = true;
  try {
    const view = await requestGoRelay("status");
    if (changingGoRelayConnection) return;
    await renderGoRelay(view);
    if (view.connected && view.status?.admin_started) {
      const pending = await chrome.storage.local.get({ telegramPendingPersonalTargetName: "" });
      if (pending.telegramPendingPersonalTargetName) {
        await ensureTelegramPersonalTarget(view.status.admin_id, pending.telegramPendingPersonalTargetName, true);
        await saveTelegramConfig({ silent: true });
      }
    }
  } catch (error) {
    const status = document.querySelector("#goRelayError");
    status.textContent = error.message;
    status.hidden = false;
  } finally {
    refreshingGoRelay = false;
  }
}

document.querySelector("#goRelayPair").addEventListener("click", () => relayConnectionAction("pair", {
  endpoint: goRelayEndpoint.value,
  code: goRelayPairCode.value
}));
document.querySelector("#goRelayUnpair").addEventListener("click", () => relayConnectionAction("unpair"));
document.querySelector("#goRelayImport").addEventListener("click", () => relayConnectionAction("import"));
document.querySelector('[data-panel-target="telegram-panel"]').addEventListener("click", refreshGoRelayPage);
goRelayDetails.addEventListener("toggle", () => { if (goRelayDetails.open) refreshGoRelayPage(); });
document.addEventListener("visibilitychange", refreshGoRelayPage);
setInterval(refreshGoRelayPage, 10_000);

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "go-relay-notifications-changed") refreshGoRelayPage();
  if (message?.type === "go-relay-topics-changed" && !document.querySelector("#telegram-panel").hidden) {
    refreshTelegramManagedTopics();
  }
});
