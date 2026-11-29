const PRELOADED_CONFIG_STORAGE_KEYS = Object.freeze([
  "imageUploadEnabled",
  "uploadFieldName",
  "apiKey",
  "markdownAltText",
  "userStatsEnabled",
  "profileTrend7DaysEnabled",
  "profileTrend30DaysEnabled",
  "profileHoverSignatureEnabled",
  "profileHoverTrendEnabled",
  "userCacheHours",
  "profileRetentionDays",
  "blockFilterEnabled",
  "blockFilterQuickKeywordEnabled",
  "blockFilterQuickUserEnabled",
  "blockedKeywords",
  "blockedUsers",
  "followRules",
  "readingNavigationEnabled",
  "attendanceReminderEnabled",
  "autoAttendanceEnabled",
  "autoAttendanceMode",
  "quickJumpEnabled",
  "imagePreviewEnabled",
  "messageEntryEnabled",
  "editorToolsEnabled",
  "postSwitcherEnabled",
  "autoPageEnabled",
  "autoPageAppendEnabled",
  "autoPageFastEnabled",
  "autoPageDelayMs",
  "postPagePreviousShortcut",
  "postPageNextShortcut",
  "postSwitcherPreviousShortcut",
  "postSwitcherNextShortcut",
  "quickReplyShortcut",
  "replySubmitShortcut",
  "quickPhraseShortcut",
  "quickPhrasesEnabled",
  "quickPhrases",
  "luckyNotificationsEnabled",
  "luckyAutoAddEnabled",
  "profileLabelKeys",
  "profileLabelSize",
  "levelColors",
  "telegramMessageNotificationsEnabled",
  "telegramPostNotificationsEnabled",
  "telegramMentionNotificationsEnabled",
  "telegramReplyNotificationsEnabled",
  "telegramSystemFollowNotificationsEnabled",
  "telegramSystemFeedNotificationsEnabled",
  "telegramSystemLikeNotificationsEnabled",
  "telegramMonitorIntervalSeconds",
  "telegramOfflineMessageSyncEnabled",
  "telegramSilentPushEnabled",
  "telegramRssMonitorIntervalSeconds",
  "telegramBotToken",
  "telegramAdminUserId",
  "telegramTargets",
  "telegramKeywordRules",
  "telegramBlockedKeywords",
  "telegramBoardSlugs",
  "telegramMonitorPaused",
  "telegramMessageCursors",
  "telegramMentionReplyCursors",
  "telegramRssInitialized",
  "telegramRssSeenIds"
]);
const PRELOADED_CONFIG_SCHEMA = "nodeseek-helper-preloaded-config";
const PRELOADED_CONFIG_MARKER_KEY = "nshPreloadedConfigImported";

async function importPreloadedConfiguration() {
  const saved = await chrome.storage.local.get([
    ...PRELOADED_CONFIG_STORAGE_KEYS,
    PRELOADED_CONFIG_MARKER_KEY
  ]);
  if (saved[PRELOADED_CONFIG_MARKER_KEY]) {
    return false;
  }

  let response;
  try {
    response = await fetch(chrome.runtime.getURL("nsh-preloaded-config.json"));
  } catch (_error) {
    return false;
  }
  if (!response.ok) return false;

  let payload;
  try {
    payload = await response.json();
  } catch (_error) {
    return false;
  }
  if (payload?.schema !== PRELOADED_CONFIG_SCHEMA
      || payload?.version !== 1
      || !payload.options
      || typeof payload.options !== "object"
      || Array.isArray(payload.options)) {
    return false;
  }

  const options = Object.fromEntries(PRELOADED_CONFIG_STORAGE_KEYS
    .filter((key) => !Object.prototype.hasOwnProperty.call(saved, key)
      && Object.prototype.hasOwnProperty.call(payload.options, key))
    .map((key) => [key, payload.options[key]]));
  if (Object.keys(options).length === 0) return false;

  if (!Object.hasOwn(saved, "followRules")) {
    const rules = options.followRules;
    options.followRules = {
      keywordGroups: Array.isArray(rules?.keywordGroups) ? rules.keywordGroups : [],
      signatureGroups: Array.isArray(rules?.signatureGroups) ? rules.signatureGroups : [],
      userGroups: Array.isArray(rules?.userGroups) ? rules.userGroups : []
    };
  }

  await chrome.storage.local.set({ ...options, [PRELOADED_CONFIG_MARKER_KEY]: true });
  return true;
}
