const { test, expect } = require("@playwright/test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const code = fs.readFileSync(path.join(__dirname, "../../src/background/go-relay.js"), "utf8");

test("relay reconciles a dispatched reply after disconnect without sending it again", async () => {
  const state = {
    goRelay: { endpoint: "wss://relay.example.test/relay/" + "a".repeat(43), token: "device", enabled: true }
  };
  let sent = 0;
  let confirmations = 0;
  const sandbox = vm.createContext({
    URL, structuredClone,
    chrome: { storage: { local: {
      get: async (defaults) => Object.fromEntries(Object.entries(defaults)
        .map(([key, value]) => [key, structuredClone(state[key] ?? value)])),
      set: async (changes) => Object.assign(state, structuredClone(changes))
    } } },
    fetchLuckyCurrentUser: async () => ({ member_id: 47 }),
    getNodeSeekSendBaselineMessageId: async () => "100",
    getNodeSeekOutgoingFingerprint: async () => "fingerprint",
    findNodeSeekOutgoingMessageByFingerprint: async (peer, fingerprint, baseline) => {
      confirmations += 1;
      expect([peer, fingerprint, baseline]).toEqual(["31", "fingerprint", "100"]);
      return { id: 101 };
    },
    sendNodeSeekPrivateMessage: async () => {
      sent += 1;
      // The POST reached NodeSeek. Its result was lost before the worker could confirm it.
      throw new Error("connection dropped");
    }
  });
  vm.runInContext(code + "\nglobalThis.run = (peer, frame) => { goRelayConnection = peer; return executeGoRelaySend(peer, frame); };", sandbox);
  const job = { id: "tg:27:123", payload: { account: "47", peer: "31", text: "test reply" } };
  const failedConnection = {
    request: async () => { throw new Error("disconnected before receipt was stored"); }
  };
  await assert.rejects(async () => sandbox.run(failedConnection, job), /disconnected/);
  const receipts = Object.values(state.goRelayReceipts);
  expect(receipts).toHaveLength(1);
  expect(receipts[0].state).toBe("sent");
  const resumed = {
    request: async (type, body, id) => {
      expect(type).toBe("node.receipt");
      expect(body.state).toBe("sent");
      expect(id).toBe(job.id);
    }
  };
  await sandbox.run(resumed, job);
  expect(sent).toBe(1);
  expect(confirmations).toBe(1);
  expect(state.goRelayReceipts).toEqual({});
});


test("relay connection requires the complete generated instance path", () => {
  const context = vm.createContext({ URL });
  vm.runInContext(code + "\nglobalThis.normalize = normalizeGoRelayEndpoint;", context);
  const path = "/relay/" + "a".repeat(43);
  const remote = "wss://relay.example.test";
  expect(context.normalize(remote + path)).toBe(remote + path);
  assert.throws(() => context.normalize(remote));
  assert.throws(() => context.normalize(remote + "/ws"));
  assert.throws(() => context.normalize(remote + path + "?token=anything"));
  assert.throws(() => context.normalize("ws://relay.example.test" + path));
  assert.throws(() => context.normalize("ws://127.0.0.1:9089" + path));
});

test("NodeSeek private-message baseline skips history and advances after the Go acknowledgment", async () => {
  const settings = {
    endpoint: "wss://relay.example.test/relay/" + "a".repeat(43), token: "device", enabled: true
  };
  const state = { goRelay: settings };
  const requests = [];
  let latest = 100;
  let rejectAck = false;
  let conversationsRead = 0;
  const connection = {
    request: async (type, payload) => {
      requests.push({ type, payload });
      if (rejectAck) throw new Error("Go acknowledgment lost");
    }
  };
  const sandbox = vm.createContext({
    URL, structuredClone,
    chrome: { storage: { local: {
      get: async (defaults) => Object.fromEntries(Object.entries(defaults)
        .map(([key, value]) => [key, structuredClone(state[key] ?? value)])),
      set: async (changes) => Object.assign(state, structuredClone(changes))
    } } }
  });
  const nodeSeek = fs.readFileSync(path.join(__dirname, "../../src/background/nodeseek-notifications.js"), "utf8");
  vm.runInContext(nodeSeek + "\n" + code
    + "\nglobalThis.run = (client, settings) => { goRelayConnection = client; return syncGoRelayPrivateMessages(client, settings, '47'); };", sandbox);
  sandbox.fetchNodeSeekWithTimeout = async () => ({
    ok: true, json: async () => ({ success: true, msgArray: [
      { sender_id: 31, receiver_id: 47, sender_name: "Test Peer", max_id: latest }
    ] })
  });
  sandbox.fetchNodeSeekConversationMessages = async () => {
    conversationsRead += 1;
    return { msgArray: [
      { id: 100, sender_id: 31, receiver_id: 47, content: "existing" },
      { id: 101, sender_id: 47, receiver_id: 31, content: "sent by me" },
      { id: 102, sender_id: 31, receiver_id: 47, content: "incoming" }
    ] };
  };

  await sandbox.run(connection, settings);
  expect(requests).toEqual([]);
  expect(conversationsRead).toBe(0);
  expect(state.goRelayCursor.peers["31"]).toBe("100");

  latest = 102;
  rejectAck = true;
  await assert.rejects(async () => sandbox.run(connection, settings), /Go acknowledgment lost/);
  expect(state.goRelayCursor.peers["31"]).toBe("100");
  rejectAck = false;
  await sandbox.run(connection, settings);
  expect(requests).toEqual([
    { type: "node.received", payload: { id: "102", account: "47", peer: "31", name: "Test Peer", text: "incoming" } },
    { type: "node.received", payload: { id: "102", account: "47", peer: "31", name: "Test Peer", text: "incoming" } }
  ]);
  expect(state.goRelayCursor.peers["31"]).toBe("102");
  await sandbox.run(connection, settings);
  expect(requests).toHaveLength(2);
});

test("editor image upload uses Go over WSS and invokes the browser only when Go fails", async () => {
  const browserFile = new File(["image-bytes"], "test.png", { type: "image/png" });
  const directURL = "https://cdn.nodeimage.com/i/go.png";
  const fallbackURL = "https://cdn.nodeimage.com/i/browser.png";
  const frames = [];
  const browserUploads = [];
  let rejectDirect = false;
  const connection = {
    authenticated: true,
    request: async (type, data, id) => {
      frames.push({ type, data, id });
      if (type === "image.finish") {
        if (rejectDirect) throw new Error("Go upload failed");
        return directURL;
      }
    }
  };
  const sandbox = vm.createContext({
    URL, Uint8Array, Blob, File, btoa, crypto,
    DEFAULT_OPTIONS: { uploadFieldName: "image", markdownAltText: "image" },
    getOptions: async () => ({ imageUploadEnabled: true, apiKey: "local-example-key" })
  });
  const uploadSource = fs.readFileSync(path.join(__dirname, "../../src/background/image-upload.js"), "utf8");
  vm.runInContext(code + "\n" + uploadSource, sandbox);
  sandbox.ensureGoRelayConnection = async () => connection;
  sandbox.uploadImageViaNodeImagePage = async (file, field) => {
    browserUploads.push({ text: await file.text(), field });
    return fallbackURL;
  };

  const first = await sandbox.uploadImage({ blob: browserFile, name: browserFile.name });
  expect(first.imageUrl).toBe(directURL);
  expect(browserUploads).toHaveLength(0);
  expect(frames.map((item) => item.type)).toEqual(["image.settings", "image.begin", "image.chunk", "image.finish"]);
  expect(Buffer.from(frames[2].data.data, "base64").toString()).toBe("image-bytes");

  rejectDirect = true;
  const second = await sandbox.uploadImage({ blob: browserFile, name: browserFile.name });
  expect(second.imageUrl).toBe(fallbackURL);
  expect(browserUploads).toEqual([{ text: "image-bytes", field: "image" }]);
});

test("Telegram album uses finished Go links and requests bytes only for browser fallback", async () => {
  const frames = [];
  const fallbackURL = "https://cdn.nodeimage.com/i/browser.png";
  const directURL = "https://cdn.nodeimage.com/i/go.png";
  const connection = {
    request: async (type, data) => {
      frames.push({ type, data });
      if (type === "node.image.chunk") return "YWJj";
    }
  };
  const sandbox = vm.createContext({
    URL, Uint8Array, File, atob,
    DEFAULT_OPTIONS: { uploadFieldName: "image" },
    getOptions: async () => ({ imageUploadEnabled: true }),
    uploadImageViaNodeImagePage: async (file, field) => {
      expect(file.type).toBe("image/png");
      expect(await file.text()).toBe("abc");
      expect(field).toBe("image");
      return fallbackURL;
    }
  });
  vm.runInContext(code, sandbox);
  const message = await sandbox.formatGoRelayPrivateMessage(connection, "album", "Caption", [
    { id: "go", url: directURL }, { id: "browser", size: 3, mime: "image/png" }
  ]);
  expect(message).toBe(`![image](${directURL})\n\n![image](${fallbackURL})\n\nCaption`);
  expect(frames).toEqual([
    { type: "node.image.chunk", data: { job: "album", image: "browser", offset: 0 } },
    { type: "node.image.saved", data: { job: "album", image: "browser", url: fallbackURL } }
  ]);
});

test("a Go-originated reply updates the same topic without echoing and a manual reply is mirrored", async () => {
  const settings = { endpoint: "wss://relay.example.test/relay/" + "a".repeat(43), token: "device", enabled: true };
  const scope = settings.endpoint + "|47";
  const requests = [];
  const state = {
    goRelay: settings, goRelayCursor: { scope, peers: { "31": "100" } },
    goRelayEchoes: { [scope]: { "tg:27:50": { peer: "31", baseline: "100", fingerprint: "echo", updatedAt: Date.now() } } }
  };
  let viewed = 0;
  const sandbox = vm.createContext({
    URL, structuredClone,
    chrome: {
      windows: { getLastFocused: async () => ({ focused: true, id: 1 }) },
      tabs: { query: async () => [{ url: "https://www.nodeseek.com/notification" }] },
      storage: { local: {
        get: async (defaults) => Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, structuredClone(state[key] ?? value)])),
        set: async (change) => Object.assign(state, structuredClone(change))
      } }
    }
  });
  const nodeSeek = fs.readFileSync(path.join(__dirname, "../../src/background/nodeseek-notifications.js"), "utf8");
  vm.runInContext(nodeSeek + "\n" + code
    + "\nglobalThis.run = (client, settings) => { goRelayConnection = client; goRelayStatus = { enabled: true, topic_state: true }; return syncGoRelayPrivateMessages(client, settings, '47'); };", sandbox);
  sandbox.fetchNodeSeekWithTimeout = async () => ({ ok: true, json: async () => ({ success: true, msgArray: [{ sender_id: 47, receiver_id: 31, receiver_name: "Contact", max_id: 102 }] }) });
  sandbox.fetchNodeSeekConversationMessages = async () => ({ msgArray: [
    { id: 102, sender_id: 47, receiver_id: 31, content: "manual reply" },
    { id: 101, sender_id: 47, receiver_id: 31, content: "relayed reply", viewed }
  ] });
  sandbox.getNodeSeekOutgoingFingerprint = async (_peer, text) => text === "relayed reply" ? "echo" : "different";
  const connection = { request: async (type, payload) => requests.push({ type, payload }) };
  await sandbox.run(connection, settings);
  expect(state.goRelayCursor.peers[31]).toBe("102");
  await connection.readMarkerWork;
  expect(requests).toEqual([
    { type: "node.received", payload: { account: "47", peer: "31", name: "Contact", id: "102", text: "manual reply", outgoing: true, silent: true } },
    { type: "node.read_state", payload: { account: "47", peer: "31", job: "tg:27:50", id: "101", state: "unread" } }
  ]);
  viewed = 1;
  requests.length = 0;
  await sandbox.run(connection, settings);
  await connection.readMarkerWork;
  expect(requests).toEqual([
    { type: "node.read_state", payload: { account: "47", peer: "31", job: "tg:27:50", id: "101", state: "read" } }
  ]);
});

test("an attempted legacy reply only checks the receipt", async () => {
  const settings = { endpoint: "wss://relay.example.test/relay/" + "a".repeat(43), token: "device", enabled: true };
  const state = { goRelay: settings };
  const requests = [];
  const fingerprint = "a".repeat(64);
  const sandbox = vm.createContext({
    URL, structuredClone,
    chrome: { storage: { local: {
      get: async (defaults) => Object.fromEntries(Object.entries(defaults).map(([key, value]) => [key, structuredClone(state[key] ?? value)])),
      set: async (change) => Object.assign(state, structuredClone(change))
    } } }
  });
  vm.runInContext(code + "\nglobalThis.run = (client, frame) => { goRelayConnection = client; return executeGoRelaySend(client, frame); };", sandbox);
  sandbox.relayNodeSeekAccount = async () => "47";
  sandbox.sendNodeSeekPrivateMessage = async () => assert.fail("an attempted legacy reply was sent again");
  sandbox.findNodeSeekOutgoingMessageByFingerprint = async (peer, actual, baseline) => {
    expect([peer, actual, baseline]).toEqual(["31", fingerprint, "100"]);
    return { id: 101 };
  };
  await sandbox.run({ request: async (type, data, id) => requests.push({ type, data, id }) }, {
    id: "tg:27:50", payload: { account: "47", peer: "31", text: "legacy", verification: { fingerprint, baseline: "100" } }
  });
  expect(requests).toEqual([{ type: "node.receipt", data: { account: "47", state: "sent" }, id: "tg:27:50" }]);
});

test("the WSS event handler dispatches album job identifiers", async () => {
  const jobs = [];
  const sandbox = vm.createContext({});
  vm.runInContext(code + "\nglobalThis.run = (job) => { onGoRelayFrame({}, job); return goRelaySendWork; };", sandbox);
  sandbox.executeGoRelaySend = async (_connection, job) => jobs.push(job.id);
  await sandbox.run({ type: "node.send", id: "tg:27:91:31:album:12345" });
  await sandbox.run({ type: "node.send", id: "tg:27:777" });
  expect(jobs).toEqual(["tg:27:91:31:album:12345", "tg:27:777"]);
});
