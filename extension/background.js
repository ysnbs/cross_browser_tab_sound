// Holds the only WebSocket to the hub (docs/protocol.md) and reports tab events.
const HUB_URL = "ws://127.0.0.1:47800";
// Brave reports the same user agent as Chrome, so it is found by its own API or brand.
const BROWSER = navigator.userAgent.includes("Edg/") ? "edge"
  : navigator.brave || navigator.userAgentData?.brands?.some((b) => b.brand === "Brave") ? "brave"
  : "chrome";

let ws = null;
let connected = false;
let config = null;   // last `config` from the hub
let playing = null;  // last `playing.tab` from the hub

function send(msg) {
  if (connected) ws.send(JSON.stringify(msg));
}

function connect() {
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) return;
  ws = new WebSocket(HUB_URL);
  ws.onopen = async () => {
    connected = true;
    const tabs = (await chrome.tabs.query({})).map((t) => ({ id: t.id, url: t.url || "" }));
    send({ type: "hello", browser: BROWSER, tabs });
    const win = await chrome.windows.getLastFocused().catch(() => null);
    if (win && win.focused) focusActiveTab(win.id);
  };
  ws.onmessage = (event) => onHubMessage(event.data);
  ws.onclose = () => {
    if (connected) unmuteOurTabs(); // hub gone: don't leave tabs silent
    connected = false;
    setTimeout(connect, 3000);
  };
  // onerror is always followed by onclose, which reconnects.
}

// Chrome 116+ keeps the worker alive while WebSocket messages flow.
// The hub may stay quiet for minutes, so we send a tiny message every 20s.
setInterval(() => send({ type: "ping" }), 20000);

// While the hub is down the worker can be stopped, killing the setTimeout
// retry. An alarm wakes it up again to retry.
chrome.alarms.create("reconnect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(connect);

connect(); // top level: a restarted worker reconnects right away

// Tabs open before install/reload have no content script: inject it.
chrome.runtime.onInstalled.addListener(async () => {
  for (const tab of await chrome.tabs.query({})) {
    chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: ["content.js"] })
      .catch(() => {}); // chrome:// pages etc. can't be scripted
  }
});

function mutedByUs(tab) {
  const info = tab.mutedInfo;
  return !!(info && info.muted && info.reason === "extension" && info.extensionId === chrome.runtime.id);
}

function setMuted(tabId, muted) {
  chrome.tabs.update(tabId, { muted }).catch(() => {});
}

function unmuteOurTabs() {
  chrome.tabs.query({}).then((tabs) => {
    for (const t of tabs) if (mutedByUs(t)) setMuted(t.id, false);
  });
}

// Sends `focus` for the active tab of a window, if that window has focus.
async function focusActiveTab(windowId) {
  const win = await chrome.windows.get(windowId, { populate: true }).catch(() => null);
  if (!win || !win.focused) return;
  const tab = win.tabs.find((t) => t.active);
  if (tab) send({ type: "focus", tabId: tab.id, url: tab.url || "" });
}

chrome.tabs.onActivated.addListener((info) => focusActiveTab(info.windowId));

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) send({ type: "focus", tabId: null });
  else focusActiveTab(windowId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!changeInfo.url) return;
  // New page: drop our mute. If the tab is still managed and not playing,
  // the hub's next pause mutes it again.
  if (mutedByUs(tab)) setMuted(tabId, false);
  send({ type: "updated", tabId, url: changeInfo.url });
});

// A tab closed because the browser is shutting down (last window closing) is
// kept as "Not open", so it can be managed again when it is restored.
// Restored tabs (Ctrl+Shift+T, reopened window) may load lazily in the
// background: report their address as soon as they exist.
chrome.tabs.onCreated.addListener((tab) => {
  const url = tab.url || tab.pendingUrl;
  if (url) send({ type: "updated", tabId: tab.id, url });
});

chrome.tabs.onRemoved.addListener(async (tabId, info) => {
  // The closing window is still listed while its tabs close: count only the others.
  const others = (await chrome.windows.getAll().catch(() => [])).filter((w) => w.id !== info.windowId);
  const shuttingDown = !!info.isWindowClosing && others.length === 0;
  send({ type: "closed", tabId, keep: shuttingDown });
});

function onHubMessage(data) {
  let msg;
  try {
    msg = JSON.parse(data);
  } catch {
    return;
  }
  if (!msg || typeof msg !== "object") return;
  if (msg.type === "config") {
    config = msg.config;
    // Let an open popup refresh (no listener when it is closed: ignore the error).
    chrome.runtime.sendMessage({ type: "configChanged", config }).catch(() => {});
  }
  else if (msg.type === "playing") playing = msg.tab;
  else if ((msg.type === "play" || msg.type === "pause") && Number.isInteger(msg.tabId)) {
    setMedia(msg.tabId, msg.type);
  }
  // anything else is ignored
}

// Asks content.js (all frames) to pause/play. If no frame has a media
// element, or the page cannot be scripted, mute/unmute the whole tab instead.
async function setMedia(tabId, type) {
  if (!(await chrome.tabs.get(tabId).catch(() => null))) return; // not a tab of this browser

  // A failed send means no content script answered.
  const reply = await chrome.tabs.sendMessage(tabId, { type }).catch(() => null);
  const count = (reply && reply.count) || 0;

  // Read the tab again now, so the mute decision uses fresh state.
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return;
  if (type === "pause" && count === 0 && !tab.mutedInfo?.muted) setMuted(tabId, true);
  else if (type === "play" && mutedByUs(tab)) setMuted(tabId, false);
}

// Popup <-> background
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return; // popup only, never a page
  if (msg.type === "getState") sendResponse({ connected, config, playing });
  else if (msg.type === "saveConfig") {
    send({ type: "setConfig", config: msg.config });
    sendResponse({ ok: connected });
  }
});
