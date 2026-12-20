// Popup: shows hub state and edits the managed tabs. Talks only to background.js.
const BROWSER = navigator.userAgent.includes("Edg/") ? "edge" : "chrome";
const $ = (id) => document.getElementById(id);
let config = { enabled: true, tabs: [] };
let connected = false;
let dirty = false;
let current = null; // the active tab of this window

// SVG icons: constant path data only.
const ICONS = {
  speaker: "M11 5 6 9H2v6h4l5 4V5zM15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14",
  play: "M7 4v16l13-8z",
  trash: "M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6M10 11v6M14 11v6",
  minus: "M5 12h14",
  plus: "M12 5v14M5 12h14",
};

function icon(name) {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg");
  const path = document.createElementNS(NS, "path");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function iconButton(name, label, onclick, extra = "") {
  const b = el("button", "icon-btn " + extra);
  b.append(icon(name));
  b.setAttribute("aria-label", label);
  b.title = label;
  b.disabled = !connected;
  b.onclick = onclick;
  return b;
}

async function getState() {
  const state = await chrome.runtime.sendMessage({ type: "getState" }).catch(() => null);
  return state || { connected: false };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isHere = (entry) => entry.browser === BROWSER && entry.tabId !== null;

async function load() {
  let state = await getState();
  // Opening the popup may have just woken the worker: give it a moment to connect.
  if (!state.connected) {
    await sleep(700);
    state = await getState();
  }
  connected = state.connected;
  if (state.config) config = state.config;
  [current] = await chrome.tabs.query({ active: true, currentWindow: true });
  for (const entry of config.tabs.filter(isHere)) {
    const live = await chrome.tabs.get(entry.tabId).catch(() => null);
    if (live && live.title) entry.title = live.title;
  }
  $("enabled").checked = config.enabled !== false;
  $("status").className = "pill " + (connected ? "on" : "off");
  $("statusText").textContent = connected ? "Connected" : "Hub not running";
  $("help").hidden = connected;
  for (const id of ["enabled", "save"]) $(id).disabled = !connected;
  render();
  $("playing").textContent = connected ? await describe(state.playing) : "Unknown (hub offline)";
  $("playing").className = connected && state.playing ? "" : "muted";
}

async function describe(tab) {
  if (!tab) return "nothing";
  if (tab.browser !== BROWSER) return "a tab in " + tab.browser;
  const t = await chrome.tabs.get(tab.tabId).catch(() => null);
  return t ? t.title || t.url : "tab " + tab.tabId;
}

function setDirty(value) {
  dirty = value;
  $("save").textContent = dirty ? "Save changes" : "Save";
  $("save").classList.toggle("dirty", dirty);
}

function setMessage(text, kind = "") {
  $("message").textContent = text;
  $("message").className = "message " + kind;
}

// "youtube.com/watch?v=a": the query tells two tabs of one site apart.
const shortUrl = (url) => url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");

function setFallback(entry, n) {
  if (n) for (const other of config.tabs) if (other.fallback === n) other.fallback = 0;
  entry.fallback = n;
  setDirty(true);
  render({ entry, fallback: n });
}

function fallbackControl(entry, i) {
  const group = el("div", "segmented");
  group.setAttribute("role", "radiogroup");
  group.setAttribute("aria-label", "Fallback");
  group.title = "Fallback 1 plays while you are on a tab that is not managed; 2 plays if 1 is not open";
  [0, 1, 2].forEach((n) => {
    const label = el("label");
    const radio = el("input");
    Object.assign(radio, { type: "radio", name: "fallback" + i, checked: entry.fallback === n, disabled: !connected });
    radio.setAttribute("aria-label", n ? "Fallback " + n : "No fallback");
    radio.onchange = () => setFallback(entry, n);
    label.append(radio, el("span", "", n ? String(n) : "Off"));
    group.append(label);
  });
  return group;
}

function render(focus) {
  const list = $("tabs");
  list.replaceChildren();
  config.tabs.sort((a, b) => b.priority - a.priority); // highest first: order shows rank
  $("count").textContent = config.tabs.length;
  config.tabs.forEach((entry, i) => {
    const card = el("div", "card entry");
    const name = el("div", "entry-name");
    const title = el("span", "entry-title", entry.title || shortUrl(entry.url));
    title.title = entry.title || entry.url;
    name.append(title, el("span", "tag", entry.browser === "edge" ? "Edge" : "Chrome"));
    if (entry.tabId === null) name.append(el("span", "tag closed", "Not open"));
    if (i === 0 && config.tabs.length > 1) name.append(el("span", "badge", "Top"));
    const url = el("div", "entry-url", shortUrl(entry.url));
    url.title = entry.url;
    const text = el("div", "entry-text");
    text.append(name, url);
    const top = el("div", "entry-top");
    top.append(text, iconButton("trash", "Remove tab", () => { config.tabs.splice(i, 1); setDirty(true); render(); }, "danger"));

    const step = (delta, act) => () => {
      entry.priority = Math.min(10, Math.max(1, Math.round(Number(entry.priority) + delta) || 1));
      setDirty(true);
      render({ entry, act });
    };
    const minus = iconButton("minus", "Lower priority", step(-1, "minus"));
    const plus = iconButton("plus", "Raise priority", step(1, "plus"));
    minus.disabled ||= entry.priority <= 1;
    plus.disabled ||= entry.priority >= 10;
    const stepper = el("div", "stepper");
    stepper.append(el("span", "label", "Priority"), minus, el("span", "value", entry.priority), plus);

    const fallback = fallbackControl(entry, i);
    const bottom = el("div", "entry-bottom");
    bottom.append(stepper, fallback);
    card.append(top, bottom);
    list.append(card);
    if (focus && focus.entry === entry) {
      if (focus.act) (focus.act === "minus" ? minus : plus).focus();
      else fallback.querySelectorAll("input")[focus.fallback].focus();
    }
  });
  if (config.tabs.length === 0) {
    list.append(el("div", "card empty", "No managed tabs. Open a tab and click “Add this tab”."));
  }
  const managed = current && config.tabs.some((t) => t.browser === BROWSER && t.tabId === current.id);
  $("manage").textContent = managed ? "This tab is managed" : "+ Add this tab";
  $("manage").disabled = !connected || !!managed || config.tabs.length >= 50; // hub limit
}

// The hub changed the config (tab closed, fallback promoted...): show it,
// unless the user has unsaved edits.
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "configChanged" && !dirty && msg.config) {
    config = msg.config;
    render();
  }
});

async function save() {
  const reply = await chrome.runtime.sendMessage({ type: "saveConfig", config }).catch(() => null);
  render();
  if (reply && reply.ok) setDirty(false);
  setMessage(reply && reply.ok ? "Saved" : "Not saved: hub not connected.", reply && reply.ok ? "ok" : "error");
}

$("enabled").onchange = () => {
  config.enabled = $("enabled").checked;
  save();
};

$("save").onclick = save;

$("manage").onclick = () => {
  if (!current || !/^https?:/.test(current.url || "")) {
    setMessage("This tab has no website address.", "error");
    return;
  }
  config.tabs.push({ browser: BROWSER, tabId: current.id, url: current.url, title: current.title || "", priority: 1, fallback: 0 });
  save();
};

$("logo").append(icon("speaker"));
$("playIcon").append(icon("play"));
load();
