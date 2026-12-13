// Popup: shows hub state and edits the rules. Talks only to background.js.
const BROWSER = navigator.userAgent.includes("Edg/") ? "edge" : "chrome";
const $ = (id) => document.getElementById(id);
let config = { enabled: true, rules: [] };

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
  if (state.config) config = state.config;
  $("enabled").checked = config.enabled !== false;
  render();

  if (!state.connected) {
    $("status").textContent = "Not connected (is the hub running? see hub\\hub-errors.log)";
    $("status").className = "off";
    for (const id of ["enabled", "manage", "save"]) $(id).disabled = true;
    return;
  }
  $("status").textContent = "Connected. Playing: " + (await describe(state.playing));
}

async function describe(tab) {
  if (!tab) return "nothing";
  if (tab.browser !== BROWSER) return "a tab in " + tab.browser;
  const t = await chrome.tabs.get(tab.tabId).catch(() => null);
  return t ? t.title || t.url : "tab " + tab.tabId;
}

function render() {
  const list = $("rules");
  list.replaceChildren();
  config.rules.forEach((rule, i) => {
    const row = document.createElement("div");
    row.className = "rule";

    const pattern = document.createElement("input");
    pattern.className = "pattern";
    pattern.value = rule.pattern;
    pattern.placeholder = "e.g. youtube.com/watch";
    pattern.oninput = () => { rule.pattern = pattern.value.trim(); };

    const priority = document.createElement("input");
    priority.className = "priority";
    priority.type = "number";
    priority.min = 1;
    priority.max = 10;
    priority.value = rule.priority;
    priority.title = "Priority (1-10)";
    priority.oninput = () => {
      rule.priority = Math.min(10, Math.max(1, Math.round(Number(priority.value)) || 1));
    };

    const fallbackLabel = document.createElement("label");
    const fallback = document.createElement("input");
    fallback.type = "checkbox";
    fallback.checked = rule.fallback;
    fallback.onchange = () => { rule.fallback = fallback.checked; };
    fallbackLabel.append(fallback, " fallback");

    const del = document.createElement("button");
    del.textContent = "Delete";
    del.onclick = () => { config.rules.splice(i, 1); render(); };

    row.append(pattern, priority, fallbackLabel, del);
    list.append(row);
  });
  if (config.rules.length === 0) list.textContent = "No rules yet.";
}

async function save() {
  config.rules = config.rules.filter((r) => r.pattern !== ""); // "" would match every URL
  const reply = await chrome.runtime.sendMessage({ type: "saveConfig", config }).catch(() => null);
  render();
  $("message").textContent = reply && reply.ok ? "Saved." : "Not saved: hub not connected.";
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
    $("message").textContent = "This tab has no website address.";
    return;
  }
  config.rules.push({ pattern: host, priority: 1, fallback: false });
  save();
};

load();
