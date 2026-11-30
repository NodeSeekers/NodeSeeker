const { test, expect } = require("@playwright/test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "../..");
const source = fs.readFileSync(path.join(root, "src/background/bootstrap.js"), "utf8");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));

test("relay builds clear old alarms and do not expose direct Telegram actions", async () => {
  const alarms = [];
  const starts = [];
  let onMessage;
  const hook = { addListener() {} };
  const sandbox = vm.createContext({
    chrome: {
      runtime: { onInstalled: hook, onStartup: hook, onMessage: { addListener: fn => { onMessage = fn; } } },
      action: { onClicked: hook }, notifications: { onClicked: hook },
      alarms: {
        onAlarm: hook,
        getAll: async () => ["nshTelegram:monitor", "nshTelegram:updates-watchdog", "goRelayReconnect", "nshLucky:next"]
          .map(name => ({ name })),
        clear: async name => { alarms.push(name); }
      },
      storage: { onChanged: hook }
    },
    backupRecoveryAtStartup: null,
    recoverInterruptedFullBackup: async () => {},
    runBackgroundOperation: async fn => fn(),
    startGoRelay: async () => starts.push("relay"),
    discardLegacyStorage: async () => {},
    scheduleLuckyNotificationAlarmSync() {},
    scheduleProfileRetentionPrune() {},
    scheduleAutoAttendanceAlarm: async () => {},
    handleMessage: async message => message.type,
    console
  });
  vm.runInContext(source, sandbox);
  await sandbox.backupRecoveryAtStartup;
  await new Promise(setImmediate);
  expect(alarms.sort()).toEqual(["nshTelegram:monitor", "nshTelegram:updates-watchdog"]);
  expect(starts).toEqual(["relay"]);
  const response = await new Promise(resolve => onMessage({ type: "telegram:test" }, {}, resolve));
  expect(response.result).toBe("telegram:test");
  expect(manifest.host_permissions).not.toContain("https://api.telegram.org/*");
});

test("the shipped extension has no direct Telegram transport", () => {
  for (const folder of ["src", "options"]) {
    const entries = fs.readdirSync(path.join(root, folder), { recursive: true, withFileTypes: true });
    for (const item of entries) {
      if (!item.isFile() || !item.name.endsWith(".js")) continue;
      const code = fs.readFileSync(path.join(item.parentPath, item.name), "utf8");
      expect(code, item.name).not.toMatch(/api\.telegram\.org|\bgetUpdates\b|ensureTelegramUpdatesLongPoll/);
    }
  }
  const worker = fs.readFileSync(path.join(root, "src/background.js"), "utf8");
  expect(worker).not.toContain("telegram-notifications.js");
  expect(worker).toContain("background/nodeseek-notifications.js");
});
