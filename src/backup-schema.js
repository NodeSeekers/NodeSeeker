const BACKUP_CONFIG_SCHEMA = "nodeseek-helper-config";
const BACKUP_CONFIG_VERSION = 2;
const BACKUP_FULL_SCHEMA = "nodeseek-helper-full-backup";
const BACKUP_FULL_VERSION = 1;
const BACKUP_DATABASE_STORE_NAMES = Object.freeze([
  "profiles",
  "profileSnapshots",
  "profileTextBlobs",
  "luckyNotifications",
  "visitHistory",
  "meta"
]);

// These values represent unfinished external actions or temporary UI sessions.
// Restoring them could replay messages, reads, or one-time Telegram commands.
const BACKUP_OMITTED_LOCAL_KEYS = Object.freeze([
  "telegramTopicDiagnostics",
  "telegramPendingTopicUpdates",
  "telegramPendingTopicImageMarkdowns",
  "telegramPendingTopicReadUserIds",
  "telegramPendingPersonalStartUpdates",
  "telegramPendingDirectTopics",
  "telegramPendingPersonalChatId",
  "telegramPendingPersonalTargetName",
  "telegramPendingPersonalStartUpdateId",
  "telegramPersonalStartWatchUntil",
  "telegramPersonalStartWatchSince",
  "telegramPersonalStartRepliedUpdateId",
  "telegramDirectTopicScanUntil",
  "telegramRetryStates",
  "telegramUpdatesRetryState",
  "telegramActivityStatus:at",
  "telegramActivityStatus:reply",
  "telegramMonitorLastCheck",
  "telegramMonitorLastError",
  "telegramRssLastCheck",
  "telegramRssLastError",
  "telegramChatId",
  "telegramMentionReplyNotificationsEnabled",
  "nshBackupRestoreInProgress",
  "nshPostSwitcherSequence",
  "nshPublishShortcutDebug"
]);

const BACKUP_LOCAL_KEYS_PRESERVED_ON_RESTORE = Object.freeze([
  "nshPreloadedConfigImported",
  "goRelay",
  "goRelayCursor",
  "goRelaySystemPeers",
  "goRelayTargetBaseline",
  "goRelayReceipts",
  "goRelayEchoes",
  "goRelayLegacyMigration",
  "goRelayLegacyTransportMigration",
  "relayTelegramOperationRetry",
  "relayTelegramTopicList",
  "relayTelegramTopicRead",
  "relayTelegramSettingsMenus",
  "relayTelegramDialogSelections",
  "relayTelegramInboxImages",
  "relayTelegramCommentDestinations"
]);

function retainTelegramPersonalTargets(value) {
  if (!Array.isArray(value)) return [];
  // Legacy channel destinations are retired on this branch.
  return value.filter((item) => item && item.type !== "direct" && /^[1-9]\d*$/.test(String(item.chatId || "").trim()));
}
