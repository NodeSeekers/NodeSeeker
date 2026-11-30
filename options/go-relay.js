const goRelayDetails = document.querySelector("#goRelayConnection");
const goRelayEndpoint = document.querySelector("#goRelayEndpoint");
const goRelayPairCode = document.querySelector("#goRelayPairCode");
let goRelayViewState = { active: false };
let goRelayPairError = "";
let changingGoRelayConnection = false;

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
  document.querySelector("#goRelayUnpair").hidden = !view.paired || view.active;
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
document.addEventListener("visibilitychange", refreshGoRelayPage);
setInterval(refreshGoRelayPage, 10_000);

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "go-relay-notifications-changed") refreshGoRelayPage();
  if (message?.type === "go-relay-topics-changed" && !document.querySelector("#telegram-panel").hidden) {
    refreshTelegramManagedTopics();
  }
});
