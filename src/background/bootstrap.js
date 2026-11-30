backupRecoveryAtStartup = recoverInterruptedFullBackup();
backupRecoveryAtStartup.then(() => {
  clearLegacyTelegramAlarms().catch((error) => console.warn("清理旧 Telegram 定时器失败", error));
  if (typeof startGoRelay === "function") runBackgroundOperation(startGoRelay).catch(() => {});
  runBackgroundOperation(discardLegacyStorage).catch(() => {});
  scheduleLuckyNotificationAlarmSync();
  scheduleProfileRetentionPrune();
  runBackgroundOperation(scheduleAutoAttendanceAlarm).catch(() => {});
}).catch((error) => console.error("Backup recovery failed:", error?.message || "unknown error"));

async function clearLegacyTelegramAlarms() {
  const alarms = await chrome.alarms.getAll();
  await Promise.all(alarms
    .filter(({ name }) => name.startsWith("nshTelegram:"))
    .map(({ name }) => chrome.alarms.clear(name)));
}

chrome.runtime.onInstalled.addListener((details) => {
  runBackgroundOperation(importPreloadedConfiguration)
    .catch((error) => {
      console.warn("Bundled configuration import failed:", error?.message || "unknown error");
    })
    .finally(() => {
      runBackgroundOperation(discardLegacyStorage).catch(() => {});
      scheduleLuckyNotificationAlarmSync();
      scheduleProfileRetentionPrune();
      runBackgroundOperation(scheduleAutoAttendanceAlarm).catch(() => {});
    });
});
chrome.runtime.onStartup.addListener(() => {
  runBackgroundOperation(discardLegacyStorage).catch(() => {});
  scheduleLuckyNotificationAlarmSync();
  scheduleProfileRetentionPrune();
  runBackgroundOperation(scheduleAutoAttendanceAlarm).catch(() => {});
});

chrome.action.onClicked.addListener(() => {
  chrome.runtime.openOptionsPage();
});

chrome.storage.onChanged.addListener((changes, areaName) => {
  if (areaName !== "local") {
    return;
  }
  if (fullBackupRestoreInProgress) {
    return;
  }

  if (changes.luckyNotificationsEnabled) {
    scheduleLuckyNotificationAlarmSync();
  }

  if (changes.profileRetentionDays) {
    scheduleProfileRetentionPrune(true);
  }

  if (changes.autoAttendanceEnabled || changes.autoAttendanceMode) {
    runBackgroundOperation(scheduleAutoAttendanceAlarm).catch(() => {});
  }

  if ((changes.apiKey || changes.imageUploadEnabled) && typeof syncGoRelayImageSettings === "function") {
    const clearKey = Boolean(changes.apiKey?.oldValue) && !String(changes.apiKey?.newValue || "").trim();
    runBackgroundOperation(() => syncGoRelayImageSettings(undefined, { clearKey })).catch(() => {});
  }

});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (typeof GO_RELAY_ALARM !== "undefined" && alarm.name === GO_RELAY_ALARM) {
    runBackgroundOperation(ensureGoRelayConnection).catch(() => {});
  }
  if (alarm.name === LUCKY_ALARM_NAME) {
    runBackgroundOperation(handleLuckyAlarm).catch(() => {});
  }
  if (alarm.name === AUTO_ATTENDANCE_ALARM_NAME) {
    runBackgroundOperation(runAutoAttendance).catch(() => {});
  }
});

chrome.notifications.onClicked.addListener((notificationId) => {
  if (notificationId.startsWith(LUCKY_NOTIFICATION_PREFIX)) {
    openLuckyNotification(notificationId);
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return false;
  }

  if (message.type.startsWith("relay:") && typeof handleGoRelayMessage === "function") {
    return handleGoRelayMessage(message, _sender, sendResponse);
  }

  (["data:restoreFullBackup", "data:restoreConfig"].includes(message.type)
    ? handleMessage(message)
    : runBackgroundOperation(() => handleMessage(message)))
    .then((result) => sendResponse({ ok: true, result }))
    .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));

  return true;
});
