const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const WebSocket = require('ws');
const { start, applyMessage, loadConfig, applyToConfig, validMessage, validConfig } = require('../server');

const UDEMY = 'https://www.udemy.com/course/x';
const YT_A = 'https://www.youtube.com/watch?v=a';
const YT_B = 'https://www.youtube.com/watch?v=b';
const YT_C = 'https://www.youtube.com/watch?v=c';
const CLAUDE = 'https://claude.ai/chat';

const entry = (browser, tabId, url, priority, fallback) => ({ browser, tabId, url, title: 't', priority, fallback });
const CONFIG = {
  enabled: true,
  tabs: [entry('chrome', 1, UDEMY, 3, 0), entry('edge', 10, YT_A, 2, 1), entry('edge', 11, YT_B, 1, 2)],
};

// Connect a client; resolves with the socket (messages in ws.msgs, never-cleared copy in ws.all)
// or rejects with the HTTP status.
function connect(port, origin = 'chrome-extension://x') {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { origin });
    ws.msgs = [];
    ws.all = [];
    ws.on('message', (d) => { const m = JSON.parse(d); ws.msgs.push(m); ws.all.push(m); });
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const has = (ws, type, tabId) => ws.msgs.some((m) => m.type === type && m.tabId === tabId);
const send = (ws, msg) => ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
const lastConfig = (ws) => [...ws.msgs].reverse().find((m) => m.type === 'config');

// Start a hub on a random port with `config` in a temp file.
async function startHub(t, config) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  const configPath = path.join(dir, 'config.json');
  if (config) fs.writeFileSync(configPath, JSON.stringify(config));
  const hub = await start({ port: 0, configPath });
  hub.configPath = configPath;
  hub.readFile = () => JSON.parse(fs.readFileSync(configPath, 'utf8'));
  t.after(async () => { await hub.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return hub;
}

test('focus rules: a late "lost focus" from chrome does not clear edge focus', () => {
  const s = { browsers: { chrome: { tabs: [] }, edge: { tabs: [] } }, focusedBrowser: null, focused: null, winner: null };
  applyMessage(s, 'chrome', { type: 'focus', tabId: 1, url: UDEMY }, 1);
  applyMessage(s, 'edge', { type: 'focus', tabId: 10, url: YT_A }, 2);
  applyMessage(s, 'chrome', { type: 'focus', tabId: null }, 3);
  assert.deepStrictEqual(s.focused, { browser: 'edge', tabId: 10 });
  assert.strictEqual(s.focusedBrowser, 'edge');
  applyMessage(s, 'edge', { type: 'focus', tabId: null }, 4);
  assert.strictEqual(s.focused, null);
});

test('brave is a known browser; unknown names are refused', () => {
  assert.ok(validMessage({ type: 'hello', browser: 'brave', tabs: [] }));
  assert.ok(!validMessage({ type: 'hello', browser: 'opera', tabs: [] }));
  assert.ok(validConfig({ enabled: true, tabs: [entry('brave', 5, YT_A, 2, 1)] }));
  assert.ok(!validConfig({ enabled: true, tabs: [entry('opera', 5, YT_A, 2, 1)] }));
});

test('old config with "rules" → empty tabs + warning', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({ enabled: true, rules: [{ pattern: 'youtube.com', priority: 1, fallback: true }] }));
  const warn = t.mock.method(console, 'warn', () => {});
  assert.deepStrictEqual(loadConfig(file), { enabled: true, tabs: [] });
  assert.strictEqual(warn.mock.callCount(), 1);
  assert.match(warn.mock.calls[0].arguments[0], /rules/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('missing config file → defaults', () => {
  assert.deepStrictEqual(loadConfig(path.join(os.tmpdir(), 'no-such-dir-xyz', 'config.json')), { enabled: true, tabs: [] });
});

test('hub integration', async (t) => {
  const hub = await startHub(t, CONFIG);
  const chrome = await connect(hub.port);
  const edge = await connect(hub.port);
  t.after(() => { chrome.close(); edge.close(); });

  await t.test('config and playing are sent on connect', async () => {
    await waitFor(() => chrome.msgs.some((m) => m.type === 'config') && chrome.msgs.some((m) => m.type === 'playing'));
    assert.deepStrictEqual(chrome.msgs.find((m) => m.type === 'config').config, CONFIG);
  });

  await t.test('hello + focus: right client gets the right play/pause', async () => {
    send(chrome, { type: 'hello', browser: 'chrome', tabs: [{ id: 1, url: UDEMY }, { id: 3, url: CLAUDE }] });
    send(edge, { type: 'hello', browser: 'edge', tabs: [{ id: 10, url: YT_A }, { id: 11, url: YT_B }, { id: 12, url: YT_C }] });
    await waitFor(() => hub.state.browsers.chrome && hub.state.browsers.edge);
    chrome.msgs = []; edge.msgs = [];
    send(chrome, { type: 'focus', tabId: 1, url: UDEMY });
    await waitFor(() => has(chrome, 'play', 1) && has(edge, 'pause', 10) && has(edge, 'pause', 11));
    assert.ok(!chrome.msgs.some((m) => m.tabId === 10), 'chrome never gets edge tab ids');
    assert.ok(!edge.msgs.some((m) => m.tabId === 1), 'edge never gets chrome tab ids');
    assert.deepStrictEqual(hub.getConfig(), CONFIG, 'hello with matching ids changes nothing');
  });

  await t.test('two YouTube tabs in one browser: focusing each makes only it play', async () => {
    for (const [id, other] of [[10, 11], [11, 10]]) {
      edge.msgs = [];
      send(edge, { type: 'focus', tabId: id, url: id === 10 ? YT_A : YT_B });
      await waitFor(() => has(edge, 'play', id) && has(edge, 'pause', other));
      assert.ok(!has(edge, 'play', other));
    }
  });

  await t.test('on claude.ai fallback 1 plays; closing it promotes fallback 2, which plays at once', async () => {
    edge.msgs = []; chrome.msgs = [];
    send(chrome, { type: 'focus', tabId: 3, url: CLAUDE });
    await waitFor(() => has(edge, 'play', 10) && has(edge, 'pause', 11) && has(chrome, 'pause', 1));

    edge.msgs = []; chrome.msgs = [];
    send(edge, { type: 'closed', tabId: 10 });
    await waitFor(() => has(edge, 'play', 11) && lastConfig(chrome));
    const tabs = lastConfig(chrome).config.tabs;
    assert.strictEqual(tabs.length, 2);
    assert.ok(!tabs.some((e) => e.url === YT_A), 'closed entry removed');
    assert.strictEqual(tabs.find((e) => e.url === YT_B).fallback, 1);
    assert.deepStrictEqual(hub.readFile().tabs, tabs, 'written to file');
    assert.deepStrictEqual(hub.state.winner, { browser: 'edge', tabId: 11 });
  });

  await t.test('updated on a managed tab changes its saved url', async () => {
    chrome.msgs = [];
    send(edge, { type: 'updated', tabId: 11, url: YT_B + '&t=1' });
    await waitFor(() => lastConfig(chrome));
    assert.strictEqual(hub.getConfig().tabs.find((e) => e.tabId === 11).url, YT_B + '&t=1');
    assert.strictEqual(hub.readFile().tabs.find((e) => e.tabId === 11).url, YT_B + '&t=1');
  });

  await t.test('updated on an unmanaged tab does not touch the config', async () => {
    chrome.msgs = [];
    send(edge, { type: 'updated', tabId: 12, url: YT_C + '&t=2' });
    await waitFor(() => hub.state.browsers.edge.tabs.some((x) => x.url === YT_C + '&t=2'));
    await sleep(50);
    assert.ok(!lastConfig(chrome));
  });

  await t.test('a YouTube tab that was not added is never paused or played', () => {
    assert.ok(!edge.all.some((m) => (m.type === 'play' || m.type === 'pause') && m.tabId === 12));
    assert.ok(!chrome.all.some((m) => (m.type === 'play' || m.type === 'pause') && m.tabId === 3));
  });

  await t.test('origin http://evil.com is rejected with 403', async () => {
    await assert.rejects(connect(hub.port, 'http://evil.com'), (code) => code === 403);
  });

  await t.test('malformed messages do not crash the hub', async () => {
    for (const bad of ['not json{', '"str"', 'null', '{"type":"nope"}', '{"type":"focus","tabId":"x"}',
      '{"type":"hello","browser":"firefox","tabs":[]}', '{"type":"closed"}']) send(chrome, bad);
    send(chrome, { type: 'updated', tabId: 3, url: CLAUDE + '/2' });
    await waitFor(() => hub.state.browsers.chrome.tabs.some((x) => x.url === CLAUDE + '/2'));
  });

  await t.test('setConfig valid: broadcast to both and written; bound entry keeps hub url; title cut', async () => {
    chrome.msgs = []; edge.msgs = [];
    const next = {
      enabled: false,
      tabs: [
        { ...entry('edge', 11, 'https://stale.example', 5, 0), title: 'x'.repeat(300), extra: 'dropped' },
        entry('chrome', null, UDEMY, 10, 2),
      ],
    };
    send(chrome, { type: 'setConfig', config: next });
    await waitFor(() => [chrome, edge].every((ws) => lastConfig(ws)));
    const got = lastConfig(edge).config;
    assert.strictEqual(got.enabled, false);
    assert.strictEqual(got.tabs[0].url, YT_B + '&t=1', 'bound entry keeps the hub url');
    assert.strictEqual(got.tabs[0].title.length, 200);
    assert.ok(!('extra' in got.tabs[0]));
    assert.deepStrictEqual(got.tabs[1], next.tabs[1]);
    assert.deepStrictEqual(hub.readFile(), got);
  });

  await t.test('setConfig invalid is ignored', async () => {
    const saved = hub.readFile();
    chrome.msgs = []; edge.msgs = [];
    const bad = [
      { enabled: 'yes', tabs: [] },
      { enabled: true, rules: [] },
      { enabled: true, tabs: [entry('chrome', 1, UDEMY, 1, 1), entry('edge', 2, YT_A, 1, 1)] }, // 2x fallback 1
      { enabled: true, tabs: [entry('chrome', 1, UDEMY, 1, 3)] }, // fallback 3
      { enabled: true, tabs: [entry('chrome', 1, UDEMY, 11, 0)] }, // priority 11
      { enabled: true, tabs: [entry('chrome', 1, UDEMY, 0, 0)] }, // priority 0
      { enabled: true, tabs: [entry('firefox', 1, UDEMY, 1, 0)] }, // bad browser
      { enabled: true, tabs: [entry('chrome', 1, UDEMY, 1, 0), entry('chrome', 1, YT_A, 2, 0)] }, // same tab twice
      { enabled: true, tabs: [entry('chrome', 'x', UDEMY, 1, 0)] }, // bad tabId
      { enabled: true, tabs: [{ ...entry('chrome', 1, UDEMY, 1, 0), title: 5 }] }, // bad title
      { enabled: true, tabs: Array.from({ length: 51 }, (_, i) => entry('chrome', i, UDEMY, 1, 0)) }, // > 50
    ];
    for (const config of bad) send(chrome, { type: 'setConfig', config });
    await sleep(100);
    assert.ok(![chrome, edge].some((ws) => lastConfig(ws)));
    assert.deepStrictEqual(hub.readFile(), saved);
  });
});

test('restart / reconnect with new tab ids: rebound by exact url, no match → tabId null, entry kept', async (t) => {
  const hub = await startHub(t, CONFIG);
  const edge = await connect(hub.port);
  const chrome = await connect(hub.port);
  t.after(() => { edge.close(); chrome.close(); });

  // YT_A open twice: one tab goes to the entry, the other stays unbound. YT_B is not open.
  send(edge, { type: 'hello', browser: 'edge', tabs: [{ id: 50, url: YT_C }, { id: 51, url: YT_A }, { id: 52, url: YT_A }] });
  await waitFor(() => hub.getConfig().tabs.find((e) => e.url === YT_A).tabId === 51);
  const tabs = hub.getConfig().tabs;
  assert.strictEqual(tabs.length, 3);
  assert.strictEqual(tabs.find((e) => e.url === YT_B).tabId, null);
  assert.strictEqual(tabs.find((e) => e.url === UDEMY).tabId, 1, 'other browser untouched');
  await waitFor(() => lastConfig(chrome) && lastConfig(chrome).config.tabs.some((e) => e.tabId === 51));
  assert.deepStrictEqual(hub.readFile(), hub.getConfig());

  // Same id but a different url: rebound to the tab that has the saved url.
  send(chrome, { type: 'hello', browser: 'chrome', tabs: [{ id: 1, url: CLAUDE }, { id: 7, url: UDEMY }] });
  await waitFor(() => hub.getConfig().tabs.find((e) => e.url === UDEMY).tabId === 7);

  // Later the tab with YT_B opens again in a new session → bound again.
  send(edge, { type: 'hello', browser: 'edge', tabs: [{ id: 51, url: YT_A }, { id: 60, url: YT_B }] });
  await waitFor(() => hub.getConfig().tabs.find((e) => e.url === YT_B).tabId === 60);
  assert.strictEqual(hub.getConfig().tabs.find((e) => e.url === YT_A).tabId, 51, 'same id + same url kept');
});

test('two sockets as "chrome": the stale one cannot crash the hub', async (t) => {
  const hub = await startHub(t, null);
  const a = await connect(hub.port);
  send(a, { type: 'hello', browser: 'chrome', tabs: [{ id: 1, url: UDEMY }] });
  const b = await connect(hub.port);
  send(b, { type: 'hello', browser: 'chrome', tabs: [{ id: 2, url: YT_A }] });
  await waitFor(() => hub.state.browsers.chrome && hub.state.browsers.chrome.tabs[0].id === 2);
  b.close();
  await waitFor(() => !hub.state.browsers.chrome);
  send(a, { type: 'focus', tabId: 1, url: UDEMY }); // stale socket: ignored
  send(a, { type: 'updated', tabId: 1, url: UDEMY });
  const c = await connect(hub.port); // hub still alive
  send(c, { type: 'hello', browser: 'chrome', tabs: [] });
  await waitFor(() => hub.state.browsers.chrome);
  a.close(); c.close();
});

test('closed with keep (window closed): entry kept as not open, fallbacks unchanged', () => {
  const config = { enabled: true, tabs: [
    { browser: 'edge', tabId: 7, url: 'https://www.youtube.com/watch?v=a', title: 'a', priority: 1, fallback: 1 },
    { browser: 'edge', tabId: 8, url: 'https://www.youtube.com/watch?v=b', title: 'b', priority: 1, fallback: 2 }] };
  applyToConfig(config, 'edge', { type: 'closed', tabId: 7, keep: true });
  assert.strictEqual(config.tabs.length, 2);
  assert.strictEqual(config.tabs[0].tabId, null);
  assert.deepStrictEqual(config.tabs.map((e) => e.fallback), [1, 2]);
});

test('restored tab (new id, same url) is bound back on updated/focus', () => {
  const url = 'https://www.youtube.com/watch?v=a';
  const config = { enabled: true, tabs: [{ browser: 'edge', tabId: null, url, title: 'a', priority: 1, fallback: 1 }] };
  applyToConfig(config, 'chrome', { type: 'updated', tabId: 50, url }); // other browser: no
  assert.strictEqual(config.tabs[0].tabId, null);
  applyToConfig(config, 'edge', { type: 'updated', tabId: 50, url });
  assert.strictEqual(config.tabs[0].tabId, 50);
});

test('setConfig from a stale popup drops tabs that were closed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  const hub = await start({ port: 0, configPath: path.join(dir, 'config.json') });
  try {
    const a = await connect(hub.port);
    send(a, { type: 'hello', browser: 'edge', tabs: [{ id: 2, url: 'https://x.com/' }] });
    const entry = (tabId) => ({ browser: 'edge', tabId, url: 'https://x.com/', title: 't', priority: 1, fallback: 0 });
    send(a, { type: 'setConfig', config: { enabled: true, tabs: [entry(1), entry(2)] } }); // tab 1 is gone
    await waitFor(() => hub.getConfig().tabs.length === 1);
    assert.strictEqual(hub.getConfig().tabs[0].tabId, 2);
    a.close();
  } finally {
    await hub.close();
  }
});

// --- Ctrl+Shift+T: a reopened tab gets its settings back ---
const entryOf = (browser, tabId, url, priority, fallback) => ({ browser, tabId, url, title: 't', priority, fallback });

test('reopened tab (new id, same url) gets its priority and fallback back', () => {
  const closed = [];
  const config = { enabled: true, tabs: [entryOf('edge', 7, 'https://y.com/a', 3, 0)] };
  applyToConfig(config, 'edge', { type: 'closed', tabId: 7 }, closed);
  assert.strictEqual(config.tabs.length, 0);
  applyToConfig(config, 'edge', { type: 'updated', tabId: 70, url: 'https://y.com/a' }, closed, true);
  assert.deepStrictEqual(config.tabs, [entryOf('edge', 70, 'https://y.com/a', 3, 0)]);
  assert.strictEqual(closed.length, 0);
});

test('closing and reopening fallback 1 puts the fallbacks back as they were', () => {
  const closed = [];
  const config = { enabled: true, tabs: [entryOf('edge', 1, 'https://y.com/a', 1, 1), entryOf('edge', 2, 'https://y.com/b', 1, 2)] };
  applyToConfig(config, 'edge', { type: 'closed', tabId: 1 }, closed);
  assert.strictEqual(config.tabs[0].fallback, 1); // b promoted
  applyToConfig(config, 'edge', { type: 'focus', tabId: 11, url: 'https://y.com/a' }, closed, true);
  const fb = Object.fromEntries(config.tabs.map((e) => [e.url, e.fallback]));
  assert.deepStrictEqual(fb, { 'https://y.com/a': 1, 'https://y.com/b': 2 });
});

test('reopen: other url or other browser is not restored; list capped at 5', () => {
  const closed = [];
  const config = { enabled: true, tabs: [] };
  for (let i = 0; i < 7; i++) {
    config.tabs.push(entryOf('edge', i, `https://y.com/${i}`, 1, 0));
    applyToConfig(config, 'edge', { type: 'closed', tabId: i }, closed);
  }
  assert.strictEqual(closed.length, 5);
  applyToConfig(config, 'edge', { type: 'updated', tabId: 99, url: 'https://other.com/' }, closed, true);
  applyToConfig(config, 'chrome', { type: 'updated', tabId: 98, url: 'https://y.com/6' }, closed, true);
  applyToConfig(config, 'edge', { type: 'updated', tabId: 97, url: 'https://y.com/0' }, closed, true); // dropped (oldest)
  assert.strictEqual(config.tabs.length, 0);
});

test('reopen: a tab that was already open with that url is not restored', () => {
  const closed = [];
  const config = { enabled: true, tabs: [entryOf('edge', 1, 'https://y.com/a', 1, 1)] };
  applyToConfig(config, 'edge', { type: 'closed', tabId: 1 }, closed);
  applyToConfig(config, 'edge', { type: 'focus', tabId: 2, url: 'https://y.com/a' }, closed, false);
  assert.strictEqual(config.tabs.length, 0);
  assert.strictEqual(closed.length, 1);
});

test('reopen: a fallback the user changed meanwhile is not taken back', () => {
  const closed = [];
  const config = { enabled: true, tabs: [entryOf('edge', 1, 'https://y.com/a', 1, 1), entryOf('edge', 2, 'https://y.com/b', 1, 2)] };
  applyToConfig(config, 'edge', { type: 'closed', tabId: 1 }, closed); // b -> 1
  config.tabs.push(entryOf('edge', 3, 'https://y.com/c', 1, 2)); // user sets c as fallback 2
  applyToConfig(config, 'edge', { type: 'updated', tabId: 9, url: 'https://y.com/a' }, closed, true);
  const fb = Object.fromEntries(config.tabs.map((e) => [e.url, e.fallback]));
  assert.deepStrictEqual(fb, { 'https://y.com/b': 1, 'https://y.com/c': 2, 'https://y.com/a': 0 });
  assert.ok(!('promoted' in config.tabs[2]), 'no internal field leaks into the config');
});

test('Ctrl+Shift+T over the socket: closed tab reopened with a new id gets its settings back', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-'));
  const hub = await start({ port: 0, configPath: path.join(dir, 'config.json') });
  const A = 'https://www.youtube.com/watch?v=a';
  try {
    const ws = await connect(hub.port);
    send(ws, { type: 'hello', browser: 'edge', tabs: [{ id: 1, url: A }, { id: 2, url: A }] });
    send(ws, { type: 'setConfig', config: { enabled: true, tabs: [
      { browser: 'edge', tabId: 1, url: A, title: 'a', priority: 4, fallback: 1 }] } });
    await waitFor(() => hub.getConfig().tabs.length === 1);
    send(ws, { type: 'closed', tabId: 1 });
    await waitFor(() => hub.getConfig().tabs.length === 0);
    send(ws, { type: 'focus', tabId: 2, url: A }); // already-open tab with the same url: not restored
    send(ws, { type: 'updated', tabId: 7, url: A }); // brand-new tab (Ctrl+Shift+T): restored
    await waitFor(() => hub.getConfig().tabs.length === 1);
    const e = hub.getConfig().tabs[0];
    assert.deepStrictEqual([e.tabId, e.priority, e.fallback], [7, 4, 1]);
    ws.close();
  } finally {
    await hub.close();
  }
});

test('reconnect: same tab id on the same site stays bound and takes the new url', () => {
  const config = { enabled: true, tabs: [entryOf('edge', 5, 'https://y.com/watch?v=a&index=3', 1, 1)] };
  applyToConfig(config, 'edge', { type: 'hello', tabs: [{ id: 5, url: 'https://y.com/watch?v=b&index=5' }] });
  assert.strictEqual(config.tabs[0].tabId, 5);
  assert.strictEqual(config.tabs[0].url, 'https://y.com/watch?v=b&index=5');
  applyToConfig(config, 'edge', { type: 'hello', tabs: [{ id: 5, url: 'https://other.com/' }] });
  assert.strictEqual(config.tabs[0].tabId, null); // same id, other site: not the same thing any more
});
