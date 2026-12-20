// Popup: shows hub state and edits the rules. Talks only to background.js.
const BROWSER = navigator.userAgent.includes("Edg/") ? "edge" : "chrome";
const $ = (id) => document.getElementById(id);
let config = { enabled: true, rules: [] };
let connected = false;
let dirty = false;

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

async function load() {
  let state = await getState();
  // Opening the popup may have just woken the worker: give it a moment to connect.
  if (!state.connected) {
    await sleep(700);
    state = await getState();
  }
  connected = state.connected;
  if (state.config) config = state.config;
  $("enabled").checked = config.enabled !== false;
  $("status").className = "pill " + (connected ? "on" : "off");
  $("statusText").textContent = connected ? "Connected" : "Hub not running";
  $("help").hidden = connected;
  for (const id of ["enabled", "manage", "save"]) $(id).disabled = !connected;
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

function render(focus) {
  const list = $("rules");
  list.replaceChildren();
  config.rules.sort((a, b) => b.priority - a.priority); // highest first: order shows rank
  $("count").textContent = config.rules.length;
  config.rules.forEach((rule, i) => {
    const card = el("div", "card rule");
    const pattern = el("input", "pattern");
    Object.assign(pattern, { value: rule.pattern, placeholder: "e.g. youtube.com/watch", disabled: !connected });
    pattern.setAttribute("aria-label", "URL pattern");
    pattern.oninput = () => { rule.pattern = pattern.value.trim(); setDirty(true); };
    const top = el("div", "rule-top");
    top.append(pattern);
    if (i === 0 && config.rules.length > 1) top.append(el("span", "badge", "Top"));
    top.append(iconButton("trash", "Delete rule", () => { config.rules.splice(i, 1); setDirty(true); render(); }, "danger"));

    const step = (delta, act) => () => {
      rule.priority = Math.min(10, Math.max(1, Math.round(Number(rule.priority) + delta) || 1));
      setDirty(true);
      render({ rule, act });
    };
    const minus = iconButton("minus", "Lower priority", step(-1, "minus"));
    const plus = iconButton("plus", "Raise priority", step(1, "plus"));
    minus.disabled ||= rule.priority <= 1;
    plus.disabled ||= rule.priority >= 10;
    const stepper = el("div", "stepper");
    stepper.append(el("span", "label", "Priority"), minus, el("span", "value", rule.priority), plus);

    const fallbackLabel = el("label", "fallback");
    fallbackLabel.title = "Fallback: keeps playing while you are on a tab with no rule";
    const fallback = el("input", "switch small");
    Object.assign(fallback, { type: "checkbox", checked: rule.fallback, disabled: !connected });
    fallback.onchange = () => { rule.fallback = fallback.checked; setDirty(true); };
    fallbackLabel.append(fallback, "Fallback");

    const bottom = el("div", "rule-bottom");
    bottom.append(stepper, fallbackLabel);
    card.append(top, bottom);
    list.append(card);
    if (focus && focus.rule === rule) (focus.act === "minus" ? minus : plus).focus();
  });
  if (config.rules.length === 0) {
    list.append(el("div", "card empty", "No rules yet. Open a site and click “Add this tab”."));
  }
}

async function save() {
  config.rules = config.rules.filter((r) => r.pattern !== ""); // "" would match every URL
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

$("manage").onclick = async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  let host = "";
  try {
    host = new URL(tab.url).hostname;
  } catch {}
  if (!host) {
    setMessage("This tab has no website address.", "error");
    return;
  }
  config.rules.push({ pattern: host, priority: 1, fallback: false });
  save();
};

$("logo").append(icon("speaker"));
$("playIcon").append(icon("play"));
load();
