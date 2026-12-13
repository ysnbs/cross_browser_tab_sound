// Tab sound hub: WebSocket server that decides which tab plays (see docs/protocol.md).
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { decide } = require('./decide');

const BROWSERS = ['chrome', 'edge'];
const DEFAULT_CONFIG = {
  enabled: true,
  rules: [
    { pattern: 'udemy.com/course', priority: 2, fallback: false },
    { pattern: 'youtube.com/watch', priority: 1, fallback: true },
  ],
};

const isTabId = (v) => Number.isInteger(v);
const isStr = (v) => typeof v === 'string';

function validConfig(c) {
  return !!c && typeof c.enabled === 'boolean' && Array.isArray(c.rules) &&
    c.rules.every((r) => r && isStr(r.pattern) && Number.isFinite(r.priority) &&
      typeof r.fallback === 'boolean');
}

// Returns true if the message has the right shape for its type.
function validMessage(m) {
  if (!m || typeof m !== 'object') return false;
  switch (m.type) {
    case 'hello': return BROWSERS.includes(m.browser) && Array.isArray(m.tabs) &&
      m.tabs.every((t) => t && isTabId(t.id) && isStr(t.url));
    case 'focus': return m.tabId === null || (isTabId(m.tabId) && isStr(m.url));
    case 'updated': return isTabId(m.tabId) && isStr(m.url);
    case 'closed': return isTabId(m.tabId);
    case 'setConfig': return validConfig(m.config);
    default: return false;
  }
}

function loadConfig(file) {
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (validConfig(c)) return c;
    console.warn('config.json has a wrong shape, using defaults');
  } catch (e) {
    if (e.code !== 'ENOENT') console.warn(`config.json unreadable (${e.message}), using defaults`);
  }
  return DEFAULT_CONFIG;
}

// Find a tab in a browser, adding it if unknown.
function getTab(state, browser, id, url) {
  const tabs = state.browsers[browser].tabs;
  let tab = tabs.find((t) => t.id === id);
  if (!tab) tabs.push((tab = { id, url: url || '', lastFocused: 0 }));
  return tab;
}

// Apply a tab message from `browser` to the state (focus rules from the spec).
function applyMessage(state, browser, m, now = Date.now()) {
  if (m.type === 'hello') {
    state.browsers[browser] = { tabs: m.tabs.map((t) => ({ id: t.id, url: t.url, lastFocused: 0 })) };
  } else if (m.type === 'focus' && m.tabId === null) {
    if (state.focusedBrowser === browser) clearFocus(state);
  } else if (m.type === 'focus') {
    const tab = getTab(state, browser, m.tabId, m.url);
    tab.url = m.url;
    tab.lastFocused = now;
    state.focusedBrowser = browser;
    state.focused = { browser, tabId: m.tabId };
  } else if (m.type === 'updated') {
    getTab(state, browser, m.tabId).url = m.url;
  } else if (m.type === 'closed') {
    const b = state.browsers[browser];
    b.tabs = b.tabs.filter((t) => t.id !== m.tabId);
    const f = state.focused;
    if (f && f.browser === browser && f.tabId === m.tabId) state.focused = null;
  }
}

function clearFocus(state) {
  state.focused = null;
  state.focusedBrowser = null;
}

// Remove a disconnected browser from the state.
function dropBrowser(state, browser) {
  delete state.browsers[browser];
  if (state.focusedBrowser === browser) clearFocus(state);
}

// Start the hub. Resolves with { wss, port, state, close() } once listening.
function start({ port = 47800, configPath = path.join(__dirname, 'config.json') } = {}) {
  let config = loadConfig(configPath);
  const state = { browsers: {}, focusedBrowser: null, focused: null, winner: null };
  const sockets = {}; // browser name -> ws

  const wss = new WebSocketServer({
    host: '127.0.0.1',
    port,
    maxPayload: 64 * 1024, // messages are tiny; refuse huge ones
    verifyClient: (info, cb) => {
      const origin = info.origin || '';
      const ok = origin.startsWith('chrome-extension://') || origin.startsWith('extension://');
      cb(ok, 403);
    },
  });

  const send = (ws, msg) => { if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg)); };
  const broadcast = (msg) => wss.clients.forEach((ws) => send(ws, msg));

  // Send `play` or `pause` for tab t to its browser's socket, if connected.
  function sendCommand(type, t) {
    const ws = sockets[t.browser];
    if (ws) send(ws, { type, tabId: t.tabId });
  }

  // Run decide, store the winner, send play/pause to each browser, and playing if changed.
  function update() {
    const result = decide(state, config);
    const changed = JSON.stringify(result.winner) !== JSON.stringify(state.winner);
    state.winner = result.winner;
    for (const t of result.play) sendCommand('play', t);
    for (const t of result.pause) sendCommand('pause', t);
    if (changed) broadcast({ type: 'playing', tab: state.winner });
  }

  wss.on('connection', (ws) => {
    let browser = null; // set by hello
    send(ws, { type: 'config', config });
    send(ws, { type: 'playing', tab: state.winner });

    ws.on('message', (data) => {
      let m;
      try { m = JSON.parse(String(data)); } catch { return; }
      if (!validMessage(m)) return;

      if (m.type === 'setConfig') {
        // Keep only known fields, so nothing extra ends up in the file.
        config = {
          enabled: m.config.enabled,
          rules: m.config.rules.map(({ pattern, priority, fallback }) => ({ pattern, priority, fallback })),
        };
        try {
          fs.writeFileSync(configPath, JSON.stringify(config, null, 2));
        } catch (e) {
          console.error('config write failed:', e.message);
        }
        broadcast({ type: 'config', config });
        return update();
      }
      if (m.type === 'hello') {
        browser = m.browser;
        sockets[browser] = ws;
      }
      // Ignore tab messages before hello, and from a socket replaced by a newer one.
      if (!browser || sockets[browser] !== ws) return;
      try {
        applyMessage(state, browser, m);
        update();
      } catch (e) {
        console.error('hub error:', e.message);
      }
    });

    ws.on('close', () => {
      if (!browser || sockets[browser] !== ws) return; // replaced by a newer socket
      delete sockets[browser];
      dropBrowser(state, browser);
      // No update() here: keep the winner, so a quick reconnect (worker
      // restart) doesn't move playback to the other browser.
    });
    ws.on('error', () => {});
  });

  return new Promise((resolve, reject) => {
    wss.once('error', reject);
    wss.once('listening', () => {
      wss.on('error', (e) => console.error('hub error:', e.message));
      const close = () => new Promise((done) => {
        wss.clients.forEach((ws) => ws.terminate());
        wss.close(done);
      });
      resolve({ wss, state, port: wss.address().port, close });
    });
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 47800;
  start({ port, configPath: process.env.CONFIG || undefined })
    .then((hub) => console.log(`tab-sound-hub listening on ws://127.0.0.1:${hub.port}`))
    .catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { start, applyMessage, validMessage, validConfig };
