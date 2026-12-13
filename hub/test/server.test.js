const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const { start, applyMessage } = require('../server');

const UDEMY = 'https://www.udemy.com/course/x';
const YT = 'https://www.youtube.com/watch?v=a';

// Connect a client; resolves with the socket (messages collected in ws.msgs) or rejects with the HTTP status.
function connect(port, origin = 'chrome-extension://x') {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin });
    ws.msgs = [];
    ws.on('message', (d) => ws.msgs.push(JSON.parse(d)));
    ws.once('open', () => resolve(ws));
    ws.once('unexpected-response', (req, res) => reject(res.statusCode));
    ws.once('error', reject);
  });
}

async function waitFor(fn, ms = 2000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const has = (ws, type, tabId) => ws.msgs.some((m) => m.type === type && m.tabId === tabId);
const send = (ws, msg) => ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));

test('focus rules: a late "lost focus" from chrome does not clear edge focus', () => {
  const s = { browsers: { chrome: { tabs: [] }, edge: { tabs: [] } }, focusedBrowser: null, focused: null, winner: null };
  applyMessage(s, 'chrome', { type: 'focus', tabId: 1, url: UDEMY }, 1);
  applyMessage(s, 'edge', { type: 'focus', tabId: 10, url: YT }, 2);
  applyMessage(s, 'chrome', { type: 'focus', tabId: null }, 3);
  assert.deepStrictEqual(s.focused, { browser: 'edge', tabId: 10 });
  assert.strictEqual(s.focusedBrowser, 'edge');
  applyMessage(s, 'edge', { type: 'focus', tabId: null }, 4);
  assert.strictEqual(s.focused, null);
});

test('hub integration', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  const configPath = path.join(dir, 'config.json');
  fs.writeFileSync(configPath, fs.readFileSync(path.join(__dirname, '..', 'config.json')));
  const hub = await start({ port: 0, configPath });
  const chrome = await connect(hub.port);
  const edge = await connect(hub.port);
  t.after(async () => { chrome.close(); edge.close(); await hub.close(); fs.rmSync(dir, { recursive: true, force: true }); });

  await t.test('config and playing are sent on connect', async () => {
    await waitFor(() => chrome.msgs.some((m) => m.type === 'config') && chrome.msgs.some((m) => m.type === 'playing'));
  });

  await t.test('hello + focus: right client gets the right play/pause', async () => {
    send(chrome, { type: 'hello', browser: 'chrome', tabs: [{ id: 1, url: UDEMY }, { id: 3, url: 'https://claude.ai' }] });
    send(edge, { type: 'hello', browser: 'edge', tabs: [{ id: 10, url: YT }] });
    await waitFor(() => hub.state.browsers.chrome && hub.state.browsers.edge);
    chrome.msgs = []; edge.msgs = [];
    send(edge, { type: 'focus', tabId: 10, url: YT });
    await waitFor(() => has(edge, 'play', 10) && has(chrome, 'pause', 1));
    assert.ok(!chrome.msgs.some((m) => m.tabId === 10), 'chrome never gets edge tab ids');
    assert.ok(!edge.msgs.some((m) => m.tabId === 1), 'edge never gets chrome tab ids');
    assert.ok(!chrome.msgs.some((m) => m.tabId === 3), 'unmanaged tab never commanded');
    await waitFor(() => chrome.msgs.some((m) => m.type === 'playing' && m.tab && m.tab.tabId === 10));
  });

  await t.test('chrome focus then late chrome lost-focus keeps edge focus; all lost focus keeps winner', async () => {
    send(chrome, { type: 'focus', tabId: 1, url: UDEMY });
    send(edge, { type: 'focus', tabId: 10, url: YT });
    send(chrome, { type: 'focus', tabId: null });
    // Messages on one socket are handled in order: once this marker lands, chrome's null focus was handled.
    send(chrome, { type: 'updated', tabId: 3, url: 'https://claude.ai/marker' });
    await waitFor(() => hub.state.browsers.chrome.tabs.some((t) => t.url.endsWith('/marker')));
    await waitFor(() => hub.state.focused && hub.state.focused.browser === 'edge');
    assert.deepStrictEqual(hub.state.focused, { browser: 'edge', tabId: 10 });
    send(edge, { type: 'focus', tabId: null });
    await waitFor(() => hub.state.focused === null);
    assert.deepStrictEqual(hub.state.winner, { browser: 'edge', tabId: 10 });
  });

  await t.test('winner closed: highest-priority remaining tab plays', async () => {
    chrome.msgs = [];
    send(edge, { type: 'closed', tabId: 10 });
    await waitFor(() => has(chrome, 'play', 1));
    assert.deepStrictEqual(hub.state.winner, { browser: 'chrome', tabId: 1 });
  });

  await t.test('origin http://evil.com is rejected with 403', async () => {
    await assert.rejects(connect(hub.port, 'http://evil.com'), (code) => code === 403);
  });

  await t.test('malformed messages do not crash the hub', async () => {
    for (const bad of ['not json{', '"str"', 'null', '{"type":"nope"}', '{"type":"focus","tabId":"x"}',
      '{"type":"hello","browser":"firefox","tabs":[]}', '{"type":"closed"}']) send(chrome, bad);
    send(chrome, { type: 'updated', tabId: 1, url: UDEMY + '/2' });
    await waitFor(() => hub.state.browsers.chrome.tabs.some((t) => t.url === UDEMY + '/2'));
  });

  await t.test('setConfig valid: broadcast to both and written; invalid ignored', async () => {
    chrome.msgs = []; edge.msgs = [];
    const next = { enabled: false, rules: [{ pattern: 'udemy.com', priority: 5, fallback: false }] };
    send(chrome, { type: 'setConfig', config: next });
    await waitFor(() => [chrome, edge].every((ws) => ws.msgs.some((m) => m.type === 'config')));
    assert.deepStrictEqual(edge.msgs.find((m) => m.type === 'config').config, next);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(configPath, 'utf8')), next);

    chrome.msgs = []; edge.msgs = [];
    send(chrome, { type: 'setConfig', config: { enabled: 'yes', rules: [] } });
    send(chrome, { type: 'setConfig', config: { enabled: true, rules: [{ pattern: 1, priority: 1, fallback: true }] } });
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(![chrome, edge].some((ws) => ws.msgs.some((m) => m.type === 'config')));
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(configPath, 'utf8')), next);
  });
});

test('two sockets as "chrome": the stale one cannot crash the hub', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  const hub = await start({ port: 0, configPath: path.join(dir, 'config.json') });
  try {
    const a = await connect(hub.port);
    send(a, { type: 'hello', browser: 'chrome', tabs: [{ id: 1, url: UDEMY }] });
    const b = await connect(hub.port);
    send(b, { type: 'hello', browser: 'chrome', tabs: [{ id: 2, url: YT }] });
    await waitFor(() => hub.state.browsers.chrome && hub.state.browsers.chrome.tabs[0].id === 2);
    b.close();
    await waitFor(() => !hub.state.browsers.chrome);
    send(a, { type: 'focus', tabId: 1, url: UDEMY }); // stale socket: ignored
    send(a, { type: 'updated', tabId: 1, url: UDEMY });
    const c = await connect(hub.port); // hub still alive
    send(c, { type: 'hello', browser: 'chrome', tabs: [] });
    await waitFor(() => hub.state.browsers.chrome);
    a.close(); c.close();
  } finally {
    await hub.close();
  }
});
