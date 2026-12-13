// Loads background.js in a vm with a fake `chrome` and `WebSocket`.
// Run: node --test extension/test
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const CODE = fs.readFileSync(path.join(__dirname, "..", "background.js"), "utf8");
const tick = () => new Promise((r) => setImmediate(r));
const event = () => {
  const fns = [];
  return { addListener: (f) => fns.push(f), fire: (...a) => fns.map((f) => f(...a)) };
};

function load({ reply = { count: 0 } } = {}) {
  const tabs = [
    { id: 1, url: "https://youtube.com/watch?v=x", active: true, windowId: 10, mutedInfo: { muted: false } },
    { id: 2, url: "https://udemy.com/course/y", active: false, windowId: 10, mutedInfo: { muted: false } },
  ];
  const sockets = [];
  const updates = [];
  class WebSocket {
    constructor(url) { this.url = url; this.sent = []; sockets.push(this); }
    send(s) { this.sent.push(JSON.parse(s)); }
  }
  const chrome = {
    runtime: { id: "me", onMessage: event() },
    tabs: {
      onActivated: event(), onUpdated: event(), onRemoved: event(),
      query: async () => tabs,
      get: async (id) => tabs.find((t) => t.id === id) || Promise.reject(new Error("no tab")),
      sendMessage: async () => reply,
      update: async (id, props) => { updates.push({ id, ...props }); },
    },
    windows: {
      WINDOW_ID_NONE: -1, onFocusChanged: event(),
      getLastFocused: async () => ({ id: 10, focused: true }),
      get: async (id) => ({ id, focused: true, tabs: tabs.filter((t) => t.windowId === id) }),
    },
  };
  const ctx = { chrome, WebSocket, navigator: { userAgent: "Chrome/120" },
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
  chrome.tabs.onUpdated.fire(2, { url: "https://a.com/" });
  chrome.tabs.onRemoved.fire(2);
  assert.deepStrictEqual(ws.sent, [{ type: "updated", tabId: 2, url: "https://a.com/" }, { type: "closed", tabId: 2 }]);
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
  chrome.runtime.onMessage.fire({ type: "getState" }, {}, (s) => { state = s; });
  assert.deepStrictEqual(JSON.parse(JSON.stringify(state)),
    { connected: true, config, playing: { browser: "edge", tabId: 5 } });

  ws.sent.length = 0;
  chrome.runtime.onMessage.fire({ type: "saveConfig", config }, {}, () => {});
  assert.deepStrictEqual(ws.sent, [{ type: "setConfig", config }]);

  ws.onclose();
  chrome.runtime.onMessage.fire({ type: "getState" }, {}, (s) => { state = s; });
  assert.strictEqual(state.connected, false);
});
