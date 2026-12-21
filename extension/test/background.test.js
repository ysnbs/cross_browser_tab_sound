// Loads background.js in a vm with a fake `chrome` and `WebSocket`.
// Run: node --test "extension/test/*.test.js"
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CODE = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
const POPUP = { id: "me" }; // popup sender: our id, no tab
const tick = () => new Promise((r) => setImmediate(r));
const event = () => {
  const fns = [];
  return { addListener: (f) => fns.push(f), fire: (...a) => fns.map((f) => f(...a)) };
};

let windowsLeft = [{ id: 10 }];
function load({ reply = { count: 0 }, navigator = { userAgent: "Chrome/120" } } = {}) {
  const tabs = [
    { id: 1, url: "https://youtube.com/watch?v=x", active: true, windowId: 10, mutedInfo: { muted: false } },
    { id: 2, url: "https://udemy.com/course/y", active: false, windowId: 10, mutedInfo: { muted: false } },
  ];
  const sockets = [];
  const updates = [];
  class WebSocket {
    static OPEN = 1; static CONNECTING = 0;
    constructor(url) { this.url = url; this.sent = []; sockets.push(this); }
    send(s) { this.sent.push(JSON.parse(s)); }
  }
  const chrome = {
    runtime: { id: "me", onMessage: event(), onInstalled: event(), sendMessage: async () => {} },
    alarms: { create: () => {}, onAlarm: event() },
    scripting: { executeScript: async () => {} },
    tabs: {
      onActivated: event(), onUpdated: event(), onRemoved: event(), onCreated: event(),
      query: async () => tabs,
      get: async (id) => tabs.find((t) => t.id === id) || Promise.reject(new Error("no tab")),
      sendMessage: async () => reply,
      update: async (id, props) => { updates.push({ id, ...props }); },
    },
    windows: {
      WINDOW_ID_NONE: -1, onFocusChanged: event(),
      getLastFocused: async () => ({ id: 10, focused: true }),
      getAll: async () => windowsLeft,
      get: async (id) => ({ id, focused: true, tabs: tabs.filter((t) => t.windowId === id) }),
    },
  };
  const ctx = { chrome, WebSocket, navigator,
    setTimeout: () => {}, setInterval: () => {}, console, JSON, Number };
  vm.runInNewContext(CODE, ctx);
  return { chrome, sockets, updates, ws: sockets[0] };
}

async function opened(opts) {
  const h = load(opts);
  h.ws.onopen();
  await tick(); await tick();
  return h;
}

test("hello with tabs, then focus of the active tab", async () => {
  const { ws } = await opened();
  assert.strictEqual(ws.url, "ws://127.0.0.1:47800");
  assert.deepStrictEqual(ws.sent[0], { type: "hello", browser: "chrome", tabs: [
    { id: 1, url: "https://youtube.com/watch?v=x" }, { id: 2, url: "https://udemy.com/course/y" }] });
  assert.deepStrictEqual(ws.sent[1], { type: "focus", tabId: 1, url: "https://youtube.com/watch?v=x" });
});

test("tab activated sends focus", async () => {
  const { chrome, ws } = await opened();
  ws.sent.length = 0;
  chrome.tabs.onActivated.fire({ tabId: 1, windowId: 10 });
  await tick();
  assert.deepStrictEqual(ws.sent, [{ type: "focus", tabId: 1, url: "https://youtube.com/watch?v=x" }]);
});

test("window focus NONE sends focus tabId null", async () => {
  const { chrome, ws } = await opened();
  ws.sent.length = 0;
  chrome.windows.onFocusChanged.fire(-1);
  assert.deepStrictEqual(ws.sent, [{ type: "focus", tabId: null }]);
});

test("updated and closed", async () => {
  const { chrome, ws } = await opened();
  ws.sent.length = 0;
  chrome.tabs.onUpdated.fire(2, { status: "loading" });
  chrome.tabs.onUpdated.fire(2, { url: "https://a.com/" }, { id: 2, mutedInfo: { muted: false } });
  chrome.tabs.onRemoved.fire(2, { isWindowClosing: false, windowId: 10 });
  await tick();
  windowsLeft = [{ id: 10 }, { id: 11 }];
  chrome.tabs.onRemoved.fire(3, { isWindowClosing: true, windowId: 11 }); // a window closes, others stay
  await tick();
  windowsLeft = [{ id: 10 }]; // browser shutting down: the closing window is still listed
  chrome.tabs.onRemoved.fire(1, { isWindowClosing: true, windowId: 10 });
  await tick(); await tick();
  windowsLeft = [{ id: 10 }];
  assert.deepStrictEqual(ws.sent, [{ type: "updated", tabId: 2, url: "https://a.com/" },
    { type: "closed", tabId: 2, keep: false }, { type: "closed", tabId: 3, keep: false },
    { type: "closed", tabId: 1, keep: true }]);
});

test("pause with no media mutes the tab", async () => {
  const { ws, updates } = await opened({ reply: { count: 0 } });
  ws.onmessage({ data: JSON.stringify({ type: "pause", tabId: 2 }) });
  await tick(); await tick();
  assert.deepStrictEqual(updates, [{ id: 2, muted: true }]);
});

test("pause with media does not mute; unknown tab is ignored", async () => {
  const { ws, updates } = await opened({ reply: { count: 3 } });
  ws.onmessage({ data: JSON.stringify({ type: "pause", tabId: 2 }) });
  ws.onmessage({ data: JSON.stringify({ type: "pause", tabId: 99 }) });
  ws.onmessage({ data: "not json" });
  await tick(); await tick();
  assert.deepStrictEqual(updates, []);
});

test("getState returns connected, config, playing; saveConfig forwards", async () => {
  const { chrome, ws } = await opened();
  const config = { enabled: true, rules: [] };
  ws.onmessage({ data: JSON.stringify({ type: "config", config }) });
  ws.onmessage({ data: JSON.stringify({ type: "playing", tab: { browser: "edge", tabId: 5 } }) });
  let state;
  chrome.runtime.onMessage.fire({ type: "getState" }, POPUP, (s) => { state = s; });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(state)),
    { connected: true, config, playing: { browser: "edge", tabId: 5 } });

  ws.sent.length = 0;
  chrome.runtime.onMessage.fire({ type: "saveConfig", config }, POPUP, () => {});
  assert.deepStrictEqual(ws.sent, [{ type: "setConfig", config }]);

  ws.onclose();
  chrome.runtime.onMessage.fire({ type: "getState" }, POPUP, (s) => { state = s; });
  assert.strictEqual(state.connected, false);
});

test("messages from a page (sender.tab) are ignored", async () => {
  const { chrome, ws } = await opened();
  const before = ws.sent.length;
  let answered = false;
  chrome.runtime.onMessage.fire({ type: "saveConfig", config: {} }, { id: "me", tab: { id: 1 } }, () => { answered = true; });
  assert.strictEqual(ws.sent.length, before);
  assert.strictEqual(answered, false);
});

test("url change unmutes a tab we muted", async () => {
  const { chrome, updates } = await opened();
  const tab = { id: 2, mutedInfo: { muted: true, reason: "extension", extensionId: "me" } };
  chrome.tabs.onUpdated.fire(2, { url: "https://youtube.com/" }, tab);
  assert.deepStrictEqual(updates.at(-1), { id: 2, muted: false });
});

test("hello names the browser: edge, brave (by API or brand), else chrome", async () => {
  const name = async (navigator) => {
    const h = await opened({ navigator });
    return h.ws.sent[0].browser;
  };
  assert.strictEqual(await name({ userAgent: "Chrome/120 Edg/120" }), "edge");
  assert.strictEqual(await name({ userAgent: "Chrome/120", brave: {} }), "brave");
  assert.strictEqual(await name({ userAgent: "Chrome/120", userAgentData: { brands: [{ brand: "Brave" }] } }), "brave");
  assert.strictEqual(await name({ userAgent: "Chrome/120", userAgentData: { brands: [{ brand: "Google Chrome" }] } }), "chrome");
});
