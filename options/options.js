document.addEventListener("DOMContentLoaded", initOptions);
let telegramTargets = [];
let telegramValidatedToken = "";
let telegramTokenValidationState = "empty";
let telegramTokenValidationTimer = 0;
let telegramTokenValidationRequestId = 0;
let telegramKeywordRules = [];
let telegramKeywordEditingRuleId = "";
let draggedTelegramKeywordRuleId = "";
let selectedTelegramHistoryKeys = new Set();
let selectedTelegramManagedTopicIds = new Set();
form.addEventListener("submit", saveOptions);
form.addEventListener("input", handleOptionsFormInput);
form.addEventListener("change", handleOptionsFormInput);
resetButton.addEventListener("click", confirmResetOptions);
clearProfileCacheButton.addEventListener("click", openClearProfileDialog);
exportConfigButton.addEventListener("click", exportConfig);
exportFullBackupButton.addEventListener("click", exportFullBackup);
restoreBackupButton.addEventListener("click", openBackupRestorePicker);
restoreBackupFileInput.addEventListener("change", restoreBackupFromFile);
toggleApiKeyButton.addEventListener("click", toggleApiKeyVisibility);
menuButtons.forEach((button) => {
  button.addEventListener("click", () => showPanel(button.dataset.panelTarget));
});
cancelDeleteButton.addEventListener("click", closeDeleteDialog);
confirmDeleteButton.addEventListener("click", confirmPendingDelete);
cancelDeleteVisitHistoryButton.addEventListener("click", closeVisitHistoryDeleteDialog);
confirmDeleteVisitHistoryButton.addEventListener("click", confirmPendingVisitHistoryDelete);
cancelClearProfileButton.addEventListener("click", closeClearProfileDialog);
confirmClearProfileButton.addEventListener("click", confirmClearProfileCache);
cancelConfirmDialogButton.addEventListener("click", closeConfirmDialog);
confirmDialogActionButton.addEventListener("click", confirmPendingDialogAction);
form.luckyNotificationsEnabled.addEventListener("change", saveLuckyNotificationsEnabled);
form.luckyAutoAddEnabled.addEventListener("change", saveLuckyAutoAddEnabled);
form.readingNavigationEnabled.addEventListener("change", syncReadingNavigationControls);
form.autoPageEnabled.addEventListener("change", syncAutoPageModeControls);
form.autoPageAppendEnabled.addEventListener("change", syncAutoPageModeControls);
form.autoPageFastEnabled.addEventListener("change", syncAutoPageModeControls);
form.quickPhrasesEnabled.addEventListener("change", syncQuickPhraseControls);
addQuickPhraseButton.addEventListener("click", openQuickPhraseEditor);
cancelQuickPhraseButton.addEventListener("click", closeQuickPhraseEditor);
confirmQuickPhraseButton.addEventListener("click", confirmQuickPhrase);
readingShortcutInputs.forEach((input) => {
  input.addEventListener("keydown", handleShortcutInputKeyDown);
  input.addEventListener("paste", handleShortcutInputPaste);
});
luckyStatusFilter.addEventListener("change", () => {
  luckyPage = 0;
  renderLuckyNotifications();
});
luckyTitleSearch.addEventListener("input", () => {
  luckyPage = 0;
  renderLuckyNotifications();
});
luckyDrawFrom.addEventListener("change", () => {
  luckyPage = 0;
  renderLuckyNotifications();
});
luckyDrawTo.addEventListener("change", () => {
  luckyPage = 0;
  renderLuckyNotifications();
});
visitHistoryTitleSearch.addEventListener("input", () => {
  visitHistoryPage = 0;
  renderVisitHistory();
});
visitHistoryAuthorSearch.addEventListener("input", () => {
  visitHistoryPage = 0;
  renderVisitHistory();
});
visitHistoryPostedFrom.addEventListener("change", () => {
  visitHistoryPage = 0;
  renderVisitHistory();
});
visitHistoryPostedTo.addEventListener("change", () => {
  visitHistoryPage = 0;
  renderVisitHistory();
});
deleteDialog.addEventListener("click", (event) => {
  if (event.target === deleteDialog) {
    closeDeleteDialog();
  }
});
deleteVisitHistoryDialog.addEventListener("click", (event) => {
  if (event.target === deleteVisitHistoryDialog) {
    closeVisitHistoryDeleteDialog();
  }
});
clearProfileDialog.addEventListener("click", (event) => {
  if (event.target === clearProfileDialog) {
    closeClearProfileDialog();
  }
});
confirmDialog.addEventListener("click", (event) => {
  if (event.target === confirmDialog) {
    closeConfirmDialog();
  }
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") {
    return;
  }

  if (!deleteDialog.hidden) {
    closeDeleteDialog();
  }

  if (!deleteVisitHistoryDialog.hidden) {
    closeVisitHistoryDeleteDialog();
  }

  if (!clearProfileDialog.hidden) {
    closeClearProfileDialog();
  }

  if (!confirmDialog.hidden) {
    closeConfirmDialog();
  }
});
setApiKeyVisibility(false);

function initOptions() {
  document.querySelector("#telegram-panel").appendChild(document.querySelector("#telegramConfigGroup"));
  initializeOptionsSync();
  renderProfileLabelFields();
  restoreOptions();
  renderLuckyNotifications();
  renderVisitHistory();
  renderAbout();
  restoreTelegramConfig();
  showPanel("label-panel");
}

let telegramSavedPolicy;
let telegramRenderedRevision;

async function restoreTelegramConfig(relay, { keepToken = false } = {}) {
  const config = await chrome.storage.local.get({
    telegramMessageNotificationsEnabled: true,
    telegramPostNotificationsEnabled: true,
    telegramMentionNotificationsEnabled: null,
    telegramReplyNotificationsEnabled: null,
    telegramSystemFollowNotificationsEnabled: false,
    telegramSystemFeedNotificationsEnabled: true,
    telegramSystemLikeNotificationsEnabled: true,
    telegramMentionReplyNotificationsEnabled: null,
    telegramMonitorIntervalSeconds: 30,
    telegramOfflineMessageSyncEnabled: true,
    telegramSilentPushEnabled: false,
    telegramBotToken: "",
    telegramAdminUserId: "",
    telegramChatId: "",
    telegramTargets: [],
    telegramKeywordRules: [],
    telegramBlockedKeywords: [],
    telegramBoardSlugs: [],
    telegramMonitorPaused: false,
    telegramMonitorLastCheck: 0,
    telegramMonitorLastError: "",
    telegramPersonalStartWatchUntil: 0,
    telegramPendingPersonalChatId: "",
    telegramRssHistory: [],
    telegramManagedTopics: [],
    telegramSettingsTopics: [],
    telegramNotificationDefaultsMigrationV1: false
  });
  const mentionNotificationsEnabled = typeof config.telegramMentionNotificationsEnabled === "boolean"
    ? config.telegramMentionNotificationsEnabled
    : config.telegramMentionReplyNotificationsEnabled === true;
  const replyNotificationsEnabled = typeof config.telegramReplyNotificationsEnabled === "boolean"
    ? config.telegramReplyNotificationsEnabled
    : config.telegramMentionReplyNotificationsEnabled === true;
  if (typeof config.telegramMentionNotificationsEnabled !== "boolean"
      || typeof config.telegramReplyNotificationsEnabled !== "boolean"
      || config.telegramMentionReplyNotificationsEnabled !== null) {
    await chrome.storage.local.set({
      telegramMentionNotificationsEnabled: mentionNotificationsEnabled,
      telegramReplyNotificationsEnabled: replyNotificationsEnabled
    });
    await chrome.storage.local.remove("telegramMentionReplyNotificationsEnabled");
  }
  if (relay?.configured) {
    config.telegramAdminUserId = relay.admin_id;
    config.telegramMonitorPaused = !relay.enabled;
    config.telegramSilentPushEnabled = relay.silent;
    const policy = relay.notifications;
    if (policy?.interval > 0) {
      config.telegramMessageNotificationsEnabled = policy.private !== false;
      config.telegramPostNotificationsEnabled = policy.rss;
      config.telegramSystemFollowNotificationsEnabled = policy.follow;
      config.telegramSystemFeedNotificationsEnabled = policy.feed;
      config.telegramSystemLikeNotificationsEnabled = policy.like;
      config.telegramMonitorIntervalSeconds = policy.interval || 30;
      if (!relay.telegram_device_claims) config.telegramOfflineMessageSyncEnabled = policy.offline !== false;
      config.telegramKeywordRules = policy.rules || [];
      config.telegramBlockedKeywords = policy.blocked || [];
      config.telegramBoardSlugs = policy.boards || [];
    }
  }
  const tokenField = document.querySelector("#telegramBotToken");
  if (!keepToken || !tokenField.value || tokenField.value === config.telegramBotToken) {
    tokenField.value = relay?.configured ? "" : config.telegramBotToken;
  }
  tokenField.placeholder = relay?.configured ? "已保存到 Go，留空保留" : "";
  document.querySelector("#telegramAdminUserId").value = config.telegramAdminUserId;
  telegramTargets = normalizeTelegramTargets(config.telegramTargets);
  if (telegramTargets.length === 0 && /^[1-9]\d*$/.test(String(config.telegramChatId || "").trim())) {
    telegramTargets = [{
      id: crypto.randomUUID(),
      name: "个人聊天",
      type: "personal",
      chatId: String(config.telegramChatId).trim(),
      enabled: true
    }];
    await chrome.storage.local.set({ telegramTargets });
    await chrome.storage.local.remove("telegramChatId");
  }
  const hasEnabledTarget = telegramTargets.some((target) => target.enabled !== false && target.chatId);
  if (!relay?.configured && !config.telegramNotificationDefaultsMigrationV1 && hasEnabledTarget) {
    if (config.telegramMessageNotificationsEnabled === false
        && config.telegramPostNotificationsEnabled === false
        && !mentionNotificationsEnabled
        && !replyNotificationsEnabled) {
      config.telegramMessageNotificationsEnabled = true;
      config.telegramPostNotificationsEnabled = true;
      await chrome.storage.local.set({
        telegramMessageNotificationsEnabled: true,
        telegramPostNotificationsEnabled: true
      });
    }
    await chrome.storage.local.set({ telegramNotificationDefaultsMigrationV1: true });
  }
  document.querySelector("#telegramMessageNotificationsEnabled").checked = config.telegramMessageNotificationsEnabled;
  document.querySelector("#telegramPostNotificationsEnabled").checked = config.telegramPostNotificationsEnabled;
  const remotePolicy = relay?.notifications;
  const hasRemotePolicy = remotePolicy?.interval > 0;
  document.querySelector("#telegramMentionNotificationsEnabled").checked =
    hasRemotePolicy ? remotePolicy.mention : mentionNotificationsEnabled;
  document.querySelector("#telegramReplyNotificationsEnabled").checked =
    hasRemotePolicy ? remotePolicy.reply : replyNotificationsEnabled;
  document.querySelector("#telegramSystemFollowNotificationsEnabled").checked = config.telegramSystemFollowNotificationsEnabled;
  document.querySelector("#telegramSystemFeedNotificationsEnabled").checked = config.telegramSystemFeedNotificationsEnabled;
  document.querySelector("#telegramSystemLikeNotificationsEnabled").checked = config.telegramSystemLikeNotificationsEnabled;
  const monitorIntervalSeconds = Number(config.telegramMonitorIntervalSeconds);
  document.querySelector("#telegramMonitorIntervalSeconds").value =
    [10, 30, 60, 300, 900].includes(monitorIntervalSeconds) ? String(monitorIntervalSeconds) : "30";
  telegramKeywordRules = normalizeTelegramKeywordRules(config.telegramKeywordRules);
  renderTelegramKeywordRules();
  document.querySelector("#telegramBlockedKeywords").value = config.telegramBlockedKeywords.join(" ");
  const boardInputs = Array.from(document.querySelectorAll("[data-telegram-board]"));
  const selectedBoards = config.telegramBoardSlugs.length
    ? new Set(config.telegramBoardSlugs)
    : new Set(boardInputs.map((input) => input.value));
  boardInputs.forEach((input) => {
    input.checked = selectedBoards.has(input.value);
  });
  renderTelegramTargets();
  renderTelegramMonitorStatus(config);
  renderTelegramOfflineMessageSync(config);
  renderTelegramSilentPush(config);
  renderTelegramHistory(config.telegramRssHistory);
  if (!relay?.configured && !goRelayViewState.paired) renderTelegramManagedTopics(getTelegramManagedTopicEntries(config));
  const savedToken = tokenField.value.trim();
  if (relay?.configured && (!savedToken || savedToken === telegramValidatedToken)) {
    telegramTokenValidationState = "valid";
    setTelegramTokenStatus(`Token 有效：@${relay.username}`, "valid");
  } else if (savedToken && savedToken === config.telegramBotToken) {
    telegramValidatedToken = savedToken;
    telegramTokenValidationState = "valid";
    setTelegramTokenStatus("已保留原有配置，连接 Go 中继后可导入", "valid");
  } else if (!savedToken) {
    telegramTokenValidationState = "empty";
    setTelegramTokenStatus("");
  }
  syncTelegramSetupVisibility();
  telegramSavedPolicy = structuredClone(collectTelegramNotificationSettings({ silent: config.telegramSilentPushEnabled }));
  telegramRenderedRevision = relay?.notification_revision;
}

document.querySelector("#openTelegramBot").addEventListener("click", openTelegramBot);
document.querySelector("#telegramAdminUserId").addEventListener("change", () => saveTelegramAdminUserId());
document.querySelector("#telegramBotToken").addEventListener("input", handleTelegramBotTokenInput);
document.querySelector("#telegramMessageNotificationsEnabled").addEventListener("change", scheduleTelegramConfigSave);
document.querySelector("#telegramPostNotificationsEnabled").addEventListener("change", scheduleTelegramConfigSave);
document.querySelector("#telegramMentionNotificationsEnabled").addEventListener("change", scheduleTelegramConfigSave);
document.querySelector("#telegramReplyNotificationsEnabled").addEventListener("change", scheduleTelegramConfigSave);
document.querySelector("#telegramSystemFollowNotificationsEnabled").addEventListener("change", scheduleTelegramConfigSave);
document.querySelector("#telegramSystemFeedNotificationsEnabled").addEventListener("change", scheduleTelegramConfigSave);
document.querySelector("#telegramSystemLikeNotificationsEnabled").addEventListener("change", scheduleTelegramConfigSave);
document.querySelector("#telegramMonitorIntervalSeconds").addEventListener("change", saveTelegramMonitorInterval);
document.querySelector("#toggleTelegramOfflineMessageSync").addEventListener("click", toggleTelegramOfflineMessageSync);
document.querySelector("#toggleTelegramSilentPush").addEventListener("click", toggleTelegramSilentPush);
document.querySelector("#telegramBlockedKeywords").addEventListener("input", scheduleTelegramConfigSave);
document.querySelectorAll("[data-telegram-board]").forEach((input) => {
  input.addEventListener("change", scheduleTelegramConfigSave);
});
chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") return;
  if (changes.telegramTargets) {
    telegramTargets = normalizeTelegramTargets(changes.telegramTargets.newValue);
    renderTelegramTargets();
  }
  if (changes.telegramRssHistory) {
    renderTelegramHistory(changes.telegramRssHistory.newValue);
  }
  if (changes.telegramSilentPushEnabled) {
    renderTelegramSilentPush({ telegramSilentPushEnabled: changes.telegramSilentPushEnabled.newValue });
  }
  if (changes.telegramManagedTopics || changes.telegramSettingsTopics) {
    refreshTelegramManagedTopics();
  }
});
document.querySelector("#telegramTargetList").addEventListener("click", handleTelegramTargetListClick);
document.querySelector("#telegramTargetList").addEventListener("change", handleTelegramTargetEnabledChange);
document.querySelector("#telegramRssHistory").addEventListener("change", handleTelegramHistorySelectionChange);
document.querySelector("#telegramHistoryReset").addEventListener("click", resetTelegramHistory);
document.querySelector("#telegramHistorySelectAll").addEventListener("click", selectAllTelegramHistory);
document.querySelector("#telegramHistoryDeleteSelected").addEventListener("click", deleteSelectedTelegramHistory);
document.querySelector("#telegramHistoryDone").addEventListener("click", clearTelegramHistorySelection);
document.querySelector("#telegramManagedTopics").addEventListener("change", handleTelegramManagedTopicSelectionChange);
document.querySelector("#telegramTopicSelectAll").addEventListener("click", selectAllTelegramManagedTopics);
document.querySelector("#telegramTopicDeleteSelected").addEventListener("click", deleteSelectedTelegramManagedTopics);
document.querySelector("#telegramTopicDone").addEventListener("click", clearTelegramManagedTopicSelection);
document.querySelector("#resetTelegramConfig").addEventListener("click", resetTelegramConfig);
document.querySelector("#toggleTelegramPause").addEventListener("click", toggleTelegramPause);
document.querySelector("#addTelegramKeyword").addEventListener("click", addTelegramKeywordRule);
[
  document.querySelector("#telegramKeywordInput"),
  document.querySelector("#telegramKeywordExcludeInput")
].forEach((input) => input.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    addTelegramKeywordRule();
  }
}));
document.querySelector("#telegramKeywordRuleList").addEventListener("change", handleTelegramKeywordRuleChange);
document.querySelector("#telegramKeywordRuleList").addEventListener("click", handleTelegramKeywordRuleClick);
let telegramConfigSaveTimer = 0;

function handleTelegramBotTokenInput() {
  window.clearTimeout(telegramTokenValidationTimer);
  telegramTokenValidationRequestId += 1;
  telegramValidatedToken = "";
  const token = document.querySelector("#telegramBotToken").value.trim();
  if (!token) {
    telegramTokenValidationState = "empty";
    setTelegramTokenStatus("");
    syncTelegramSetupVisibility();
    if (goRelayViewState.status?.configured) {
      telegramTokenValidationState = "valid";
      setTelegramTokenStatus(`Token 有效：@${goRelayViewState.status.username}`, "valid");
    }
    return;
  }

  telegramTokenValidationState = "checking";
  setTelegramTokenStatus("输入完成后自动验证…", "checking");
  syncTelegramSetupVisibility();
  telegramTokenValidationTimer = window.setTimeout(() => {
    telegramTokenValidationTimer = 0;
    verifyTelegramToken(token, { persist: true });
  }, 650);
}

async function verifyTelegramToken(tokenValue, { persist = false } = {}) {
  const token = String(tokenValue || "").trim();
  if (!token) {
    telegramValidatedToken = "";
    telegramTokenValidationState = "empty";
    setTelegramTokenStatus("");
    syncTelegramSetupVisibility();
    return false;
  }

  const requestId = ++telegramTokenValidationRequestId;
  telegramTokenValidationState = "checking";
  setTelegramTokenStatus("正在验证 Bot Token…", "checking");
  syncTelegramSetupVisibility();

  try {
    const info = await requestGoRelay("checkBot", { token });
    if (requestId !== telegramTokenValidationRequestId
        || document.querySelector("#telegramBotToken").value.trim() !== token) {
      return false;
    }
    if (!info?.username) throw new Error("Telegram 未返回机器人用户名");

    telegramValidatedToken = token;
    telegramTokenValidationState = "valid";
    setTelegramTokenStatus(`Token 有效：@${info.username}`, "valid");
    syncTelegramSetupVisibility();

    if (persist) {
      const saved = await saveTelegramConfig({ silent: true });
      if (!saved && requestId === telegramTokenValidationRequestId) {
        telegramValidatedToken = "";
        telegramTokenValidationState = "error";
        setTelegramTokenStatus("Token 已验证，但配置保存失败，请重试。", "error");
        syncTelegramSetupVisibility();
        return false;
      }
    }
    return true;
  } catch (error) {
    if (requestId !== telegramTokenValidationRequestId) return false;

    telegramValidatedToken = "";
    telegramTokenValidationState = error.invalidToken ? "invalid" : "error";
    setTelegramTokenStatus(
      error.invalidToken
        ? "Token 无效，请检查后重新输入。"
        : `暂时无法验证 Token：${error.message || "请检查网络后重试"}`,
      telegramTokenValidationState
    );
    syncTelegramSetupVisibility();

    if (error.invalidToken) {
      const saved = await chrome.storage.local.get({ telegramBotToken: "" });
      if (requestId === telegramTokenValidationRequestId
          && String(saved.telegramBotToken || "").trim() === token) {
        await chrome.storage.local.set({ telegramBotToken: "" });
      }
    }
    return false;
  }
}

function scheduleTelegramConfigSave({ silent = false } = {}) {
  window.clearTimeout(telegramConfigSaveTimer);
  telegramConfigSaveTimer = window.setTimeout(() => {
    telegramConfigSaveTimer = 0;
    saveTelegramConfig({ silent });
  }, 450);
}

function collectTelegramNotificationSettings(overrides = {}) {
  const checked = (id) => document.getElementById(id).checked;
  const adminId = document.querySelector("#telegramAdminUserId").value.trim();
  return {
    private: checked("telegramMessageNotificationsEnabled"), rss: checked("telegramPostNotificationsEnabled"),
    mention: checked("telegramMentionNotificationsEnabled"), reply: checked("telegramReplyNotificationsEnabled"),
    follow: checked("telegramSystemFollowNotificationsEnabled"), feed: checked("telegramSystemFeedNotificationsEnabled"),
    like: checked("telegramSystemLikeNotificationsEnabled"),
    rules: telegramKeywordRules, blocked: parseTelegramTextList(document.querySelector("#telegramBlockedKeywords").value),
    boards: getSelectedTelegramBoards(), interval: Number(document.querySelector("#telegramMonitorIntervalSeconds").value),
    offline: document.querySelector("#toggleTelegramOfflineMessageSync").getAttribute("aria-checked") === "true",
    personal: telegramTargets.some((target) => target.chatId === adminId && target.enabled),
    ...overrides
  };
}

async function saveGoRelayBotWhenReady() {
  const token = document.querySelector("#telegramBotToken").value.trim();
  const adminId = document.querySelector("#telegramAdminUserId").value.trim();
  const status = goRelayViewState.status;
  if (!goRelayViewState.connected || !adminId || (!token && !status?.configured)) return;
  if (token && (telegramTokenValidationState !== "valid" || token !== telegramValidatedToken)) {
    throw new Error("请先验证 Bot Token");
  }
  if (!token && status.admin_id === adminId) return;
  const view = await requestGoRelay("saveBot", { token, adminId });
  if (token && document.querySelector("#telegramBotToken").value.trim() === token) {
    document.querySelector("#telegramBotToken").value = "";
    document.querySelector("#telegramBotToken").placeholder = "已保存到 Go，留空保留";
  }
  goRelayViewState = view;
  syncTelegramSetupVisibility();
}

let telegramPolicySave = Promise.resolve();
let telegramPolicySavesPending = 0;
let telegramPolicyGeneration = 0;
async function saveTelegramConfig({ silent = false, overrides = {} } = {}) {
  window.clearTimeout(telegramConfigSaveTimer);
  telegramConfigSaveTimer = 0;
  const policy = collectTelegramNotificationSettings(overrides);
  const targets = structuredClone(telegramTargets);
  const storage = {
    telegramMessageNotificationsEnabled: policy.private, telegramPostNotificationsEnabled: policy.rss,
    telegramMentionNotificationsEnabled: policy.mention, telegramReplyNotificationsEnabled: policy.reply,
    telegramSystemFollowNotificationsEnabled: policy.follow, telegramSystemFeedNotificationsEnabled: policy.feed,
    telegramSystemLikeNotificationsEnabled: policy.like, telegramTargets: targets,
    telegramKeywordRules: structuredClone(policy.rules), telegramBlockedKeywords: policy.blocked,
    telegramBoardSlugs: policy.boards, telegramMonitorIntervalSeconds: policy.interval,
    telegramOfflineMessageSyncEnabled: policy.offline
  };
  if (typeof policy.silent === "boolean") storage.telegramSilentPushEnabled = policy.silent;

  const generation = telegramPolicyGeneration;
  const persist = async () => {
    if (generation !== telegramPolicyGeneration) throw new Error("Telegram 设置已刷新，请重试");
    const botWasConfigured = goRelayViewState.status?.configured;
    await saveGoRelayBotWhenReady();
    if (goRelayViewState.paired) {
      if (!goRelayViewState.connected) throw new Error("Go 中继未连接");
      if (goRelayViewState.status?.configured) {
        const status = goRelayViewState.status;
        const policyInitialized = botWasConfigured && status.notification_revision !== 0 && status.notifications?.interval > 0;
        const previous = policyInitialized ? telegramSavedPolicy : undefined;
        const sharedPolicy = { ...policy };
        if (status.telegram_device_claims) delete sharedPolicy.offline;
        const changes = Object.fromEntries(Object.entries(sharedPolicy).filter(([key, value]) =>
          !previous || JSON.stringify(previous[key]) !== JSON.stringify(value)));
        const view = await saveGoRelayNotificationChanges(
          changes, policyInitialized ? telegramRenderedRevision : status.notification_revision, sharedPolicy
        );
        telegramRenderedRevision = view?.status?.notification_revision ?? telegramRenderedRevision;
        telegramSavedPolicy = { ...previous, ...policy };
        if (view) await renderGoRelay(view);
      }
    }
    await chrome.storage.local.set(storage);
  };
  telegramPolicySavesPending += 1;
  const operation = telegramPolicySave.then(persist).catch(async (error) => {
    if (error.message === "notification settings changed") {
      telegramPolicyGeneration += 1;
      await renderGoRelay(await requestGoRelay("status"), true);
      throw new Error("Telegram 设置已在别处修改，已刷新，请重试");
    }
    throw error;
  }).finally(() => { telegramPolicySavesPending -= 1; });
  telegramPolicySave = operation.catch(() => {});
  try {
    await operation;
    if (!silent) showToast("保存成功");
    return true;
  } catch (error) {
    showToast(formatToastError(error, "保存 Telegram 配置失败"), "error");
    return false;
  }
}

async function saveTelegramMonitorInterval() {
  const select = document.querySelector("#telegramMonitorIntervalSeconds");
  const intervalSeconds = Number(select.value);
  if (![10, 30, 60, 300, 900].includes(intervalSeconds)) {
    showToast("请选择有效的检查间隔", "error");
    return;
  }
  if (await saveTelegramConfig({ silent: true })) {
    showToast(`检查间隔已设为${intervalSeconds < 60 ? `${intervalSeconds} 秒` : `${intervalSeconds / 60} 分钟`}`);
  }
}

async function sendTelegramTest(event) {
  const button = event.currentTarget;
  const targetId = button.dataset.telegramTargetTest;
  if (!targetId || !await saveTelegramConfig({ silent: true })) return;
  button.disabled = true;
  try {
    const target = telegramTargets.find((item) => item.id === targetId);
    if (!target) return;
    if (target.chatId !== String(goRelayViewState.status?.admin_id || "")) throw new Error("请使用当前管理员的个人聊天");
    await requestGoRelay("test");
    showToast("测试通知已发送");
  } catch (error) {
    showToast(formatToastError(error, "发送测试通知失败"), "error");
  } finally {
    button.disabled = false;
  }
}

async function saveTelegramAdminUserId({ required = false } = {}) {
  const input = document.querySelector("#telegramAdminUserId");
  const userId = input.value.trim();
  if (required && !userId) {
    showToast("请先填写管理员 TG ID", "error");
    return false;
  }
  if (userId && !/^[1-9]\d*$/.test(userId)) {
    showToast("管理员 TG ID 必须是数字用户 ID", "error");
    return false;
  }
  try {
    if (userId && goRelayViewState.connected && document.querySelector("#telegramBotToken").value.trim()) {
      await saveGoRelayBotWhenReady();
    }
    await chrome.storage.local.set({ telegramAdminUserId: userId });
    return true;
  } catch (error) {
    showToast(formatToastError(error, "保存管理员 TG ID 失败"), "error");
    return false;
  }
}

async function openTelegramBot() {
  if (!await saveTelegramAdminUserId({ required: true })) return;
  if (!await saveTelegramConfig({ silent: true })) return;
  try {
    await chrome.storage.local.set({
      telegramPendingPersonalTargetName: document.querySelector("#telegramTargetName").value.trim() || "个人聊天"
    });
    const target = await requestGoRelay("openBot");
    if (!/^[A-Za-z0-9_]+$/.test(target?.username || "")) throw new Error("无法识别机器人用户名");
    await chrome.tabs.create({ url: "https://t.me/" + target.username });
    showToast("已打开机器人，点击 Telegram 中的 Start 即可添加目标");
  } catch (error) {
    showToast(formatToastError(error, "打开 Telegram 机器人失败"), "error");
  }
}

async function handleTelegramTargetListClick(event) {
  const testButton = event.target.closest("[data-telegram-target-test]");
  if (testButton) {
    await sendTelegramTest({ currentTarget: testButton });
    return;
  }
  const button = event.target.closest("[data-remove-telegram-target]");
  if (!button) return;
  telegramTargets = telegramTargets.filter((target) => target.id !== button.dataset.removeTelegramTarget);
  renderTelegramTargets();
  const saved = await saveTelegramConfig({ silent: true });
  if (saved) showToast("推送目标已删除并保存成功");
}

async function handleTelegramTargetEnabledChange(event) {
  const input = event.target.closest("[data-telegram-target-enabled]");
  if (!input) return;
  const target = telegramTargets.find((item) => item.id === input.dataset.telegramTargetEnabled);
  if (!target) return;
  target.enabled = input.checked;
  await saveTelegramConfig();
  renderTelegramTargets();
}

function renderTelegramTargets() {
  const list = document.querySelector("#telegramTargetList");
  list.replaceChildren();
  if (telegramTargets.length === 0) {
    const empty = document.createElement("li");
    empty.className = "config-description telegram-target-empty";
    empty.textContent = "还没有添加接收目标。";
    list.appendChild(empty);
    syncTelegramSetupVisibility();
    return;
  }
  telegramTargets.forEach((target) => {
    const item = document.createElement("li");
    item.className = "telegram-target-item";
    item.classList.toggle("is-disabled", target.enabled === false);
    const label = document.createElement("span");
    label.textContent = `${target.name} · 个人聊天`;
    const controls = document.createElement("div");
    controls.className = "telegram-target-controls";
    const toggleLabel = document.createElement("label");
    toggleLabel.className = "telegram-target-toggle";
    const toggleStatus = document.createElement("span");
    toggleStatus.textContent = target.enabled === false ? "已关闭" : "已开启";
    const toggleSwitch = document.createElement("span");
    toggleSwitch.className = "switch switch-small";
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.className = "switch-input";
    toggle.checked = target.enabled !== false;
    toggle.dataset.telegramTargetEnabled = target.id;
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-label", `启用${target.name}通知`);
    const track = document.createElement("span");
    track.className = "switch-track";
    track.setAttribute("aria-hidden", "true");
    toggleSwitch.append(toggle, track);
    toggleLabel.append(toggleStatus, toggleSwitch);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "移除";
    remove.dataset.removeTelegramTarget = target.id;
    const test = document.createElement("button");
    test.type = "button";
    test.textContent = "测试";
    test.dataset.telegramTargetTest = target.id;
    controls.append(test, toggleLabel, remove);
    item.append(label, controls);
    list.appendChild(item);
  });
  syncTelegramSetupVisibility();
}

function syncTelegramSetupVisibility() {
  const token = document.querySelector("#telegramBotToken").value.trim();
  const hasValidToken = goRelayViewState.status?.configured
    || (telegramTokenValidationState === "valid" && Boolean(token) && token === telegramValidatedToken);
  document.querySelector("#telegramProtectedSettings").hidden = !hasValidToken;
  document.querySelector("#telegramTargetDependentSettings").hidden = !hasValidToken
    || !telegramTargets.some((target) => String(target?.chatId || "").trim());
}

function setTelegramTokenStatus(message, state = "") {
  const status = document.querySelector("#telegramTokenStatus");
  status.textContent = message;
  status.dataset.state = state;
  status.hidden = !message;
}

async function ensureTelegramPersonalTarget(value, targetName = "个人聊天", notify = false) {
  const chatId = String(value || "").trim();
  if (!chatId) return;
  const stored = await chrome.storage.local.get({ telegramAdminUserId: "", telegramTargets: [] });
  if (chatId !== String(stored.telegramAdminUserId).trim()) return;
  telegramTargets = normalizeTelegramTargets(stored.telegramTargets);
  let added = false;
  if (!telegramTargets.some((target) => target.chatId === chatId)) {
    telegramTargets.push({
      id: crypto.randomUUID(),
      name: String(targetName || "个人聊天").trim().slice(0, 40) || "个人聊天",
      type: "personal",
      chatId,
      enabled: true
    });
    added = true;
  }
  await chrome.storage.local.set({ telegramTargets });
  await chrome.storage.local.remove(["telegramPendingPersonalChatId", "telegramPendingPersonalTargetName"]);
  renderTelegramTargets();
  if (notify) showToast(added ? "已收到 /start，接收目标已添加" : "这个聊天已在推送目标中");
}

function parseTelegramKeywordRules(value) {
  const termGroups = parseTelegramKeywordExpression(value);
  if (termGroups.length === 0) return [];
  return [{ terms: flattenTelegramKeywordTermGroups(termGroups), termGroups, mode: "all", enabled: true }];
}

function parseTelegramKeywordExpression(value) {
  const text = String(value || "").replace(/\s*[\/／]\s*/g, "/").trim();
  if (!text) return [];
  const termGroups = [];
  let current = "";
  let inParentheses = false;
  let invalid = false;
  const addGroup = () => {
    const expression = current.trim();
    current = "";
    if (!expression) return;
    const terms = expression.split(/[\/／]/).map((term) => term.trim());
    if (terms.some((term) => !term)) {
      invalid = true;
      return;
    }
    const seen = new Set();
    const uniqueTerms = terms.filter((term) => {
      const key = term.toLocaleLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    if (uniqueTerms.length > 0) termGroups.push(uniqueTerms);
  };

  for (const char of text) {
    if (char === "(") {
      if (inParentheses || current.trim()) return [];
      inParentheses = true;
      continue;
    }
    if (char === ")") {
      if (!inParentheses) return [];
      inParentheses = false;
      addGroup();
      if (invalid) return [];
      continue;
    }
    if (/[,，\s]/.test(char)) {
      if (inParentheses) return [];
      addGroup();
      if (invalid) return [];
      continue;
    }
    current += char;
  }
  if (inParentheses) return [];
  addGroup();
  return invalid ? [] : termGroups;
}

function normalizeTelegramKeywordTermGroups(value, fallbackTerms = [], fallbackMode = "all") {
  const savedGroups = Array.isArray(value)
    ? value.map((group) => Array.isArray(group)
      ? [...new Set(group.map((term) => String(term || "").trim()).filter(Boolean))]
      : []).filter((group) => group.length > 0)
    : [];
  if (savedGroups.length > 0) return savedGroups;
  const terms = [...new Set((Array.isArray(fallbackTerms) ? fallbackTerms : [])
    .map((term) => String(term || "").trim()).filter(Boolean))];
  return fallbackMode === "any" ? (terms.length > 0 ? [terms] : []) : terms.map((term) => [term]);
}

function flattenTelegramKeywordTermGroups(termGroups) {
  return [...new Set(termGroups.flat())];
}

function getTelegramKeywordRuleTermGroups(rule) {
  return normalizeTelegramKeywordTermGroups(rule?.termGroups, rule?.terms, rule?.mode);
}

function formatTelegramKeywordExpression(rule) {
  return getTelegramKeywordRuleTermGroups(rule).map((group) => (
    group.length > 1 ? `(${group.join("/")})` : group[0]
  )).join(", ");
}

function normalizeTelegramKeywordRules(value) {
  if (!Array.isArray(value)) return [];
  return value.map((rule) => {
    const termGroups = normalizeTelegramKeywordTermGroups(rule?.termGroups, rule?.terms, rule?.mode);
    const terms = flattenTelegramKeywordTermGroups(termGroups);
    if (terms.length === 0) return null;
    return {
      id: String(rule.id || crypto.randomUUID()),
      terms,
      termGroups,
      mode: "all",
      excludeTerms: parseTelegramTextList(rule.excludeTerms),
      enabled: rule.enabled !== false
    };
  }).filter(Boolean);
}

function addTelegramKeywordRule() {
  const input = document.querySelector("#telegramKeywordInput");
  const excludeTerms = parseTelegramTextList(document.querySelector("#telegramKeywordExcludeInput").value);
  const additions = parseTelegramKeywordRules(input.value).map((rule) => ({
    ...rule,
    excludeTerms
  }));
  if (additions.length === 0) {
    if (input.value.trim()) {
      showToast("关键词格式不正确：括号内只能使用 / 分隔符（表示“或”），不同条件用逗号或空格分开。例如 (NoBrand/NB/NNB), 无限", "error");
    }
    return;
  }
  const editingRule = telegramKeywordRules.find((rule) => rule.id === telegramKeywordEditingRuleId);
  if (editingRule && additions.length !== 1) {
    showToast("编辑时一次只能修改一条规则", "error");
    return;
  }
  const hasConflictingTerms = additions.some((rule) => {
    const excluded = new Set(rule.excludeTerms.map((term) => term.toLocaleLowerCase()));
    return rule.terms.some((term) => excluded.has(term.toLocaleLowerCase()));
  });
  if (hasConflictingTerms) {
    showToast("同一关键词不能同时作为命中词和排除词", "error");
    return;
  }
  if (editingRule) {
    const duplicate = telegramKeywordRules.some((rule) => {
      return rule.id !== editingRule.id
        && getTelegramKeywordRuleIdentity(rule) === getTelegramKeywordRuleIdentity(additions[0]);
    });
    if (duplicate) {
      showToast("相同规则已存在", "error");
      return;
    }
    Object.assign(editingRule, {
      terms: additions[0].terms,
      termGroups: additions[0].termGroups,
      mode: "all",
      excludeTerms: additions[0].excludeTerms
    });
  } else {
    const existing = new Set(telegramKeywordRules.map(getTelegramKeywordRuleIdentity));
    additions.forEach((rule) => {
      const key = getTelegramKeywordRuleIdentity(rule);
      if (!existing.has(key)) {
        telegramKeywordRules.push({ ...rule, id: crypto.randomUUID(), enabled: true });
        existing.add(key);
      }
    });
  }
  setTelegramKeywordEditingRule(null);
  renderTelegramKeywordRules();
  persistTelegramKeywordRules();
}

function setTelegramKeywordEditingRule(rule) {
  telegramKeywordEditingRuleId = rule?.id || "";
  document.querySelector("#telegramKeywordInput").value = rule ? formatTelegramKeywordExpression(rule) : "";
  document.querySelector("#telegramKeywordExcludeInput").value = rule?.excludeTerms.join(", ") || "";
  const button = document.querySelector("#addTelegramKeyword");
  button.textContent = rule ? "修改" : "添加";
  button.title = rule ? "保存对这条规则的修改" : "添加关键词规则";
}

function getTelegramKeywordRuleIdentity(rule) {
  return JSON.stringify({
    termGroups: getTelegramKeywordRuleTermGroups(rule).map((group) => group.map((term) => term.toLocaleLowerCase())),
    excludeTerms: rule.excludeTerms.map((term) => term.toLocaleLowerCase())
  });
}

function renderTelegramKeywordRules() {
  const list = document.querySelector("#telegramKeywordRuleList");
  list.replaceChildren();
  telegramKeywordRules.forEach((rule) => {
    const item = document.createElement("li");
    item.className = `telegram-keyword-rule is-editable${rule.enabled ? " is-enabled" : " is-disabled"}${rule.excludeTerms.length ? " has-exclusions" : ""}${rule.id === telegramKeywordEditingRuleId ? " is-editing" : ""}`;
    item.dataset.telegramRuleId = rule.id;
    item.draggable = true;
    item.title = "点击卡片编辑规则；拖动卡片调整顺序";
    item.addEventListener("dragstart", (event) => {
      if (event.target.closest("button, input, label")) {
        event.preventDefault();
        return;
      }
      draggedTelegramKeywordRuleId = rule.id;
      item.classList.add("is-dragging");
      if (event.dataTransfer) {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", rule.id);
      }
    });
    item.addEventListener("dragend", () => {
      draggedTelegramKeywordRuleId = "";
      item.classList.remove("is-dragging", "is-drop-before", "is-drop-after");
    });
    item.addEventListener("dragover", (event) => {
      const draggedId = event.dataTransfer?.getData("text/plain") || draggedTelegramKeywordRuleId;
      if (!draggedId || draggedId === rule.id) return;
      event.preventDefault();
      const before = event.clientY < item.getBoundingClientRect().top + item.offsetHeight / 2;
      item.classList.toggle("is-drop-before", before);
      item.classList.toggle("is-drop-after", !before);
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
    });
    item.addEventListener("dragleave", () => {
      item.classList.remove("is-drop-before", "is-drop-after");
    });
    item.addEventListener("drop", (event) => {
      const draggedId = event.dataTransfer?.getData("text/plain") || draggedTelegramKeywordRuleId;
      if (!draggedId || draggedId === rule.id) return;
      event.preventDefault();
      const sourceIndex = telegramKeywordRules.findIndex((entry) => entry.id === draggedId);
      const targetIndex = telegramKeywordRules.findIndex((entry) => entry.id === rule.id);
      if (sourceIndex < 0 || targetIndex < 0) return;
      const before = event.clientY < item.getBoundingClientRect().top + item.offsetHeight / 2;
      let insertIndex = targetIndex + (before ? 0 : 1);
      if (sourceIndex < insertIndex) insertIndex -= 1;
      if (sourceIndex === insertIndex) return;
      const [movedRule] = telegramKeywordRules.splice(sourceIndex, 1);
      telegramKeywordRules.splice(insertIndex, 0, movedRule);
      renderTelegramKeywordRules();
      persistTelegramKeywordRules();
    });
    const enabledLabel = document.createElement("label");
    enabledLabel.className = "telegram-keyword-toggle";
    const enabled = document.createElement("input");
    enabled.type = "checkbox";
    enabled.checked = rule.enabled;
    enabled.dataset.telegramRuleToggle = "1";
    enabled.setAttribute("aria-label", `启用规则 ${rule.terms.join("、")}`);
    enabledLabel.append(enabled, document.createTextNode(rule.enabled ? "监控中" : "已暂停"));
    const tags = document.createElement("div");
    tags.className = "telegram-keyword-tags";
    getTelegramKeywordRuleTermGroups(rule).forEach((group, groupIndex) => {
      if (groupIndex > 0) {
        const joiner = document.createElement("span");
        joiner.className = "telegram-keyword-joiner";
        joiner.textContent = "且";
        tags.appendChild(joiner);
      }
      if (group.length > 1) tags.appendChild(document.createTextNode("("));
      group.forEach((term, termIndex) => {
        if (termIndex > 0) {
          const joiner = document.createElement("span");
          joiner.className = "telegram-keyword-joiner";
          joiner.textContent = "或";
          tags.appendChild(joiner);
        }
        const tag = document.createElement("span");
        tag.className = "telegram-keyword-tag";
        tag.textContent = term;
        tags.appendChild(tag);
      });
      if (group.length > 1) tags.appendChild(document.createTextNode(")"));
    });
    if (rule.excludeTerms.length > 0) {
      const excludes = document.createElement("div");
      excludes.className = "telegram-keyword-excludes";
      const label = document.createElement("span");
      label.textContent = "排除：";
      excludes.appendChild(label);
      rule.excludeTerms.forEach((term, index) => {
        if (index > 0) {
          const joiner = document.createElement("span");
          joiner.className = "telegram-keyword-joiner";
          joiner.textContent = "或";
          excludes.appendChild(joiner);
        }
        const tag = document.createElement("span");
        tag.className = "telegram-keyword-exclude-tag";
        tag.textContent = term;
        excludes.appendChild(tag);
      });
      item.appendChild(excludes);
    }
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "telegram-keyword-remove";
    remove.dataset.removeTelegramRule = rule.id;
    remove.textContent = "×";
    remove.title = `删除规则 ${rule.terms.join("、")}`;
    remove.setAttribute("aria-label", remove.title);
    item.append(enabledLabel, tags, remove);
    list.appendChild(item);
  });
  if (telegramKeywordRules.length === 0) {
    const empty = document.createElement("li");
    empty.className = "config-description telegram-keyword-empty";
    empty.textContent = "暂无规则。添加规则后，可单独启用或暂停。";
    list.appendChild(empty);
  }
}

function handleTelegramKeywordRuleChange(event) {
  const input = event.target.closest("[data-telegram-rule-toggle]");
  const item = input?.closest("[data-telegram-rule-id]");
  const rule = telegramKeywordRules.find((entry) => entry.id === item?.dataset.telegramRuleId);
  if (!rule) return;
  rule.enabled = input.checked;
  renderTelegramKeywordRules();
  persistTelegramKeywordRules();
}

function handleTelegramKeywordRuleClick(event) {
  const button = event.target.closest("[data-remove-telegram-rule]");
  if (button) {
    const removedRuleId = button.dataset.removeTelegramRule;
    telegramKeywordRules = telegramKeywordRules.filter((rule) => rule.id !== removedRuleId);
    if (telegramKeywordEditingRuleId === removedRuleId) setTelegramKeywordEditingRule(null);
    renderTelegramKeywordRules();
    persistTelegramKeywordRules();
    return;
  }
  if (event.target.closest("button, input, label")) return;
  const item = event.target.closest("[data-telegram-rule-id]");
  const rule = telegramKeywordRules.find((entry) => entry.id === item?.dataset.telegramRuleId);
  if (!rule) return;
  if (telegramKeywordEditingRuleId === rule.id) {
    setTelegramKeywordEditingRule(null);
    renderTelegramKeywordRules();
    return;
  }
  setTelegramKeywordEditingRule(rule);
  renderTelegramKeywordRules();
  document.querySelector("#telegramKeywordInput").focus();
}

async function persistTelegramKeywordRules() {
  await saveTelegramConfig();
}

function getSelectedTelegramBoards() {
  return Array.from(document.querySelectorAll("[data-telegram-board]:checked"))
    .map((input) => input.value);
}

function parseTelegramTextList(value) {
  return [...new Set(String(value || "").split(/[,，\s]+|和/g).map((term) => term.trim()).filter(Boolean))];
}

function normalizeTelegramTargets(value) {
  return retainTelegramPersonalTargets(value)
    .map((target) => ({
      id: String(target.id || crypto.randomUUID()),
      name: String(target.name || "Telegram 目标").slice(0, 40),
      type: "personal",
      chatId: String(target.chatId).trim(),
      enabled: target.enabled !== false
    }));
}

async function toggleTelegramPause() {
  try {
    if (!goRelayViewState.active && !await saveTelegramConfig({ silent: true })) return;
    const action = goRelayViewState.active ? "pause" : "enable";
    const view = await requestGoRelay(action);
    await renderGoRelay(view);
    await chrome.storage.local.set({ telegramMonitorPaused: !view.active });
    showToast("保存成功");
  } catch (error) {
    showToast(formatToastError(error, "切换监控状态失败"), "error");
  }
}

async function toggleTelegramOfflineMessageSync() {
  const enabled = document.querySelector("#toggleTelegramOfflineMessageSync").getAttribute("aria-checked") !== "true";
  if (await saveTelegramConfig({ silent: true, overrides: { offline: enabled } })) {
    renderTelegramOfflineMessageSync({ telegramOfflineMessageSyncEnabled: enabled });
    showToast("保存成功");
  }
}

function renderTelegramOfflineMessageSync(config) {
  const enabled = config.telegramOfflineMessageSyncEnabled !== false;
  const button = document.querySelector("#toggleTelegramOfflineMessageSync");
  button.classList.toggle("is-monitoring", enabled);
  button.classList.toggle("is-paused", !enabled);
  button.setAttribute("aria-checked", String(enabled));
  button.setAttribute("aria-label", `离线消息：${enabled ? "已开启" : "已关闭"}`);
  button.title = enabled
    ? "浏览器重新启动或恢复监控后补发这段时间的 NodeSeek 消息和通知"
    : "浏览器重新启动或恢复监控后跳过这段时间的 NodeSeek 消息和通知";
}

async function toggleTelegramSilentPush() {
  const enabled = document.querySelector("#toggleTelegramSilentPush").getAttribute("aria-checked") !== "true";
  if (await saveTelegramConfig({ silent: true, overrides: { silent: enabled } })) {
    renderTelegramSilentPush({ telegramSilentPushEnabled: enabled });
    showToast("保存成功");
  }
}

function renderTelegramSilentPush(config) {
  const enabled = config.telegramSilentPushEnabled === true;
  const button = document.querySelector("#toggleTelegramSilentPush");
  button.classList.toggle("is-monitoring", enabled);
  button.setAttribute("aria-checked", String(enabled));
  button.setAttribute("aria-label", `静音通知：${enabled ? "已开启" : "已关闭"}`);
  button.title = enabled
    ? "已开启强制静音，所有推送都不播放提示音"
    : "关闭强制静音；前台显示 NodeSeek 时仍按原逻辑静音";
}

function renderTelegramMonitorStatus(config) {
  const paused = Boolean(config.telegramMonitorPaused);
  const card = document.querySelector("#telegramMonitorStatusCard");
  const button = document.querySelector("#toggleTelegramPause");
  card.classList.toggle("is-monitoring", !paused);
  card.classList.toggle("is-paused", paused);
  button.classList.toggle("is-monitoring", !paused);
  button.classList.toggle("is-paused", paused);
  button.setAttribute("aria-checked", String(!paused));
  button.setAttribute("aria-label", `监控状态：${paused ? "已关闭" : "已开启"}`);
  button.title = paused ? "点击开启监控" : "点击关闭监控";
}

function renderTelegramHistory(history) {
  const list = document.querySelector("#telegramRssHistory");
  const actions = document.querySelector(".telegram-history-actions");
  list.replaceChildren();
  const entries = Array.isArray(history) ? history.slice(0, 20) : [];
  actions.hidden = entries.length === 0;
  if (entries.length === 0) {
    selectedTelegramHistoryKeys.clear();
    const empty = document.createElement("li");
    empty.className = "config-description";
    empty.textContent = "暂无推送记录";
    list.appendChild(empty);
    updateTelegramHistoryActions();
    return;
  }
  entries.forEach((entry, index) => {
    const item = document.createElement("li");
    item.className = "telegram-history-item";
    const key = getTelegramHistoryKey(entry, index);
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = selectedTelegramHistoryKeys.has(key);
    checkbox.dataset.telegramHistoryKey = key;
    checkbox.setAttribute("aria-label", `选择${entry.title || "推送记录"}`);
    const checkWrap = document.createElement("label");
    checkWrap.className = "telegram-history-check";
    checkWrap.append(checkbox);
    const link = document.createElement("a");
    try {
      const url = new URL(entry.link);
      if (url.origin !== "https://www.nodeseek.com") throw new Error("invalid host");
      link.href = url.href;
      link.target = "_blank";
      link.rel = "noreferrer";
    } catch (_error) {
      link.removeAttribute("href");
    }
    link.textContent = `${entry.title || "NodeSeek 帖子"} · ${entry.notifiedAt ? new Date(entry.notifiedAt).toLocaleString() : ""}`;
    item.append(checkWrap, link);
    list.appendChild(item);
  });
  updateTelegramHistoryActions();
}

function getTelegramHistoryKey(entry) {
  return `${String(entry?.link || "")}|${String(entry?.notifiedAt || "")}|${String(entry?.title || "")}`;
}

function updateTelegramHistoryActions() {
  document.querySelector("#telegramHistoryDeleteSelected").disabled = selectedTelegramHistoryKeys.size === 0;
}

function handleTelegramHistorySelectionChange(event) {
  const checkbox = event.target.closest("[data-telegram-history-key]");
  if (!checkbox) return;
  if (checkbox.checked) selectedTelegramHistoryKeys.add(checkbox.dataset.telegramHistoryKey);
  else selectedTelegramHistoryKeys.delete(checkbox.dataset.telegramHistoryKey);
  updateTelegramHistoryActions();
}

async function selectAllTelegramHistory() {
  const stored = await chrome.storage.local.get({ telegramRssHistory: [] });
  selectedTelegramHistoryKeys = new Set((Array.isArray(stored.telegramRssHistory) ? stored.telegramRssHistory : [])
    .slice(0, 20).map((entry) => getTelegramHistoryKey(entry)));
  renderTelegramHistory(stored.telegramRssHistory);
}

function clearTelegramHistorySelection() {
  selectedTelegramHistoryKeys.clear();
  chrome.storage.local.get({ telegramRssHistory: [] }).then((stored) => renderTelegramHistory(stored.telegramRssHistory));
}

async function deleteSelectedTelegramHistory() {
  if (selectedTelegramHistoryKeys.size === 0) return;
  const stored = await chrome.storage.local.get({ telegramRssHistory: [] });
  const entries = Array.isArray(stored.telegramRssHistory) ? stored.telegramRssHistory : [];
  const retained = entries.filter((entry) => !selectedTelegramHistoryKeys.has(getTelegramHistoryKey(entry)));
  selectedTelegramHistoryKeys.clear();
  await chrome.storage.local.set({ telegramRssHistory: retained });
  renderTelegramHistory(retained);
}

async function resetTelegramHistory() {
  selectedTelegramHistoryKeys.clear();
  await chrome.storage.local.set({ telegramRssHistory: [] });
  renderTelegramHistory([]);
}

function renderTelegramManagedTopics(value) {
  const list = document.querySelector("#telegramManagedTopics");
  const actions = document.querySelector("#telegramManagedTopicActions");
  const topics = Array.isArray(value) ? value.filter((topic) => topic?.id && topic?.chatId && topic?.topicId) : [];
  const topicIds = new Set(topics.map((topic) => String(topic.id)));
  selectedTelegramManagedTopicIds = new Set([...selectedTelegramManagedTopicIds].filter((id) => topicIds.has(id)));
  list.replaceChildren();
  actions.hidden = topics.length === 0;
  if (topics.length === 0) {
    const empty = document.createElement("li");
    empty.className = "config-description";
    empty.textContent = "暂无由插件创建的对话。";
    list.appendChild(empty);
    updateTelegramManagedTopicActions();
    return;
  }

  [...topics].sort((a, b) => Number(b.createdAt || 0) - Number(a.createdAt || 0)).forEach((topic) => {
    const item = document.createElement("li");
    item.className = "telegram-managed-topic-item";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = selectedTelegramManagedTopicIds.has(String(topic.id));
    checkbox.dataset.telegramManagedTopicId = String(topic.id);
    checkbox.setAttribute("aria-label", `选择 Topic ${topic.name || "对话"}`);
    const name = document.createElement("span");
    name.className = "telegram-managed-topic-name";
    name.textContent = String(topic.name || "Telegram 对话");
    item.append(checkbox, name);
    list.appendChild(item);
  });
  updateTelegramManagedTopicActions();
}

function getTelegramManagedTopicEntries(storage) {
  return [
    ...(Array.isArray(storage?.telegramManagedTopics) ? storage.telegramManagedTopics : []),
    ...(Array.isArray(storage?.telegramSettingsTopics) ? storage.telegramSettingsTopics : [])
  ];
}

async function readTelegramManagedTopics() {
  const view = goRelayViewState;
  if (view.connected && view.status?.configured) return requestGoRelay("topics");
  return readStoredTelegramManagedTopics(view);
}

async function readStoredTelegramManagedTopics(view) {
  const stored = await chrome.storage.local.get({
    telegramManagedTopics: [], telegramSettingsTopics: [], relayTelegramTopicList: null
  });
  if (!view.paired) return getTelegramManagedTopicEntries(stored);
  return stored.relayTelegramTopicList?.endpoint === view.endpoint ? stored.relayTelegramTopicList.topics : [];
}

async function refreshTelegramManagedTopics() {
  try {
    renderTelegramManagedTopics(await readTelegramManagedTopics());
  } catch (_error) {
    renderTelegramManagedTopics(await readStoredTelegramManagedTopics(goRelayViewState));
  }
}

function updateTelegramManagedTopicActions() {
  document.querySelector("#telegramTopicDeleteSelected").disabled = selectedTelegramManagedTopicIds.size === 0;
}

function handleTelegramManagedTopicSelectionChange(event) {
  const checkbox = event.target.closest("[data-telegram-managed-topic-id]");
  if (!checkbox) return;
  if (checkbox.checked) selectedTelegramManagedTopicIds.add(checkbox.dataset.telegramManagedTopicId);
  else selectedTelegramManagedTopicIds.delete(checkbox.dataset.telegramManagedTopicId);
  updateTelegramManagedTopicActions();
}

async function selectAllTelegramManagedTopics() {
  const topics = await readTelegramManagedTopics();
  selectedTelegramManagedTopicIds = new Set(topics.map((topic) => String(topic.id)));
  renderTelegramManagedTopics(topics);
}

async function clearTelegramManagedTopicSelection() {
  selectedTelegramManagedTopicIds.clear();
  await refreshTelegramManagedTopics();
}

async function deleteSelectedTelegramManagedTopics() {
  const topicIds = [...selectedTelegramManagedTopicIds];
  if (topicIds.length === 0) return;
  const confirmed = window.confirm(`确定删除选中的 ${topicIds.length} 个 Telegram Topic？Topic 中的消息也会一并删除。`);
  if (!confirmed) return;
  try {
    if (topicIds.some((id) => !/^[1-9]\d*$/.test(id))) throw new Error("请先导入旧话题，再通过 Go 删除");
    const result = await requestGoRelay("deleteTopics", topicIds.map(Number));
    selectedTelegramManagedTopicIds = new Set((result.failed || []).map((item) => String(item.id)));
    renderTelegramManagedTopics(await readTelegramManagedTopics());
    showToast(result.failed?.length ? `已删除 ${result.deleted} 个，${result.failed.length} 个失败` : `已删除 ${result.deleted} 个 Topic`, result.failed?.length ? "error" : undefined);
  } catch (error) {
    showToast(formatToastError(error, "删除 Telegram Topic 失败"), "error");
  }
}

async function resetTelegramConfig() {
  const telegramKeys = [
    "telegramMessageNotificationsEnabled", "telegramPostNotificationsEnabled",
    "telegramMentionNotificationsEnabled", "telegramReplyNotificationsEnabled", "telegramMentionReplyNotificationsEnabled",
    "telegramSystemFollowNotificationsEnabled", "telegramSystemFeedNotificationsEnabled", "telegramSystemLikeNotificationsEnabled",
    "telegramMonitorIntervalSeconds", "telegramRssMonitorIntervalSeconds",
    "telegramOfflineMessageSyncEnabled",
    "telegramSilentPushEnabled",
    "telegramBotToken", "telegramAdminUserId", "telegramTargets",
    "telegramChatId", "telegramKeywordRules", "telegramBlockedKeywords", "telegramBoardSlugs",
    "telegramMessageCursors", "telegramSystemNotificationUserId", "telegramRssSeenIds", "telegramRssPendingPosts", "telegramActivityStatus:at", "telegramActivityStatus:reply", "telegramRssInitialized", "telegramRssHistory",
    "telegramManagedTopics", "telegramSettingsTopics", "telegramProcessedTopicUpdateIds", "telegramPendingTopicImageMarkdowns",
    "telegramPendingTopicReadUserIds",
    "telegramMentionReplyCursors",
    "telegramMonitorPaused", "telegramMonitorLastCheck", "telegramMonitorLastError",
    "telegramPendingDirectTopics", "telegramDirectTopicScanUntil",
    "telegramPendingPersonalChatId", "telegramPendingPersonalTargetName",
    "telegramPersonalStartWatchUntil", "telegramPersonalStartWatchSince", "telegramPersonalStartOffset",
    "telegramPersonalStartRepliedUpdateId", "telegramPendingPersonalStartUpdateId"
  ];
  try {
    if (goRelayViewState.status?.configured) {
      if (goRelayViewState.active) await renderGoRelay(await requestGoRelay("pause"));
      const defaults = {
        private: true, rss: true, mention: false, reply: false, follow: false, feed: true, like: true,
        rules: [], blocked: [], boards: [], interval: 30, offline: true, silent: false, personal: false
      };
      await renderGoRelay(await saveGoRelayNotificationChanges(defaults, telegramRenderedRevision, defaults));
    }
    await chrome.storage.local.remove(telegramKeys);
    selectedTelegramHistoryKeys.clear();
    selectedTelegramManagedTopicIds.clear();
    document.querySelector("#telegramBotToken").value = "";
    document.querySelector("#telegramAdminUserId").value = goRelayViewState.status?.admin_id || "";
    document.querySelector("#telegramTargetName").value = "NodeSeeker 通知";
    document.querySelector("#telegramMessageNotificationsEnabled").checked = true;
    document.querySelector("#telegramPostNotificationsEnabled").checked = true;
    document.querySelector("#telegramMentionNotificationsEnabled").checked = false;
    document.querySelector("#telegramReplyNotificationsEnabled").checked = false;
    document.querySelector("#telegramSystemFollowNotificationsEnabled").checked = false;
    document.querySelector("#telegramSystemFeedNotificationsEnabled").checked = true;
    document.querySelector("#telegramSystemLikeNotificationsEnabled").checked = true;
    document.querySelector("#telegramMonitorIntervalSeconds").value = "30";
    renderTelegramOfflineMessageSync({ telegramOfflineMessageSyncEnabled: true });
    renderTelegramSilentPush({ telegramSilentPushEnabled: false });
    document.querySelector("#telegramBlockedKeywords").value = "";
    document.querySelectorAll("[data-telegram-board]").forEach((input) => { input.checked = true; });
    telegramTargets = [];
    telegramKeywordRules = [];
    setTelegramKeywordEditingRule(null);
    renderTelegramKeywordRules();
    renderTelegramTargets();
    renderTelegramHistory([]);
    renderTelegramManagedTopics([]);
    syncTelegramSetupVisibility();
    renderTelegramMonitorStatus({ telegramMonitorPaused: Boolean(goRelayViewState.status?.configured) });
    showToast("Telegram 配置已恢复默认");
  } catch (error) {
    showToast(formatToastError(error, "恢复 Telegram 默认配置失败"), "error");
  }
}

function handleShortcutInputKeyDown(event) {
  if (event.key === "Tab") {
    return;
  }

  event.preventDefault();
  event.stopPropagation();

  if (event.key === "Backspace" || event.key === "Delete") {
    const changed = event.currentTarget.value !== "";
    event.currentTarget.value = "";
    if (changed) {
      showPendingSaveToast();
    }
    return;
  }

  const shortcut = normalizeShortcutFromEvent(event);
  if (!shortcut) {
    return;
  }

  const value = formatShortcutForDisplay(shortcut);
  const changed = event.currentTarget.value !== value;
  event.currentTarget.value = value;
  if (changed) {
    showPendingSaveToast();
  }
}

function handleShortcutInputPaste(event) {
  event.preventDefault();
}
