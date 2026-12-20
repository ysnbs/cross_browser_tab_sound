const test = require('node:test');
const assert = require('node:assert');
const { decide } = require('../decide');

const UDEMY = 'https://www.udemy.com/course/x';
const YT_A = 'https://www.youtube.com/watch?v=a';
const YT_B = 'https://www.youtube.com/watch?v=b';
const YT_C = 'https://www.youtube.com/watch?v=c';

const entry = (browser, tabId, url, priority, fallback) => ({ browser, tabId, url, title: url, priority, fallback });

// Managed: chrome udemy(1, p3), edge yt A(10, p2, fb1), edge yt B(11, p1, fb2).
// Not managed: chrome claude(3), edge yt C(12).
const config = {
  enabled: true,
  tabs: [entry('chrome', 1, UDEMY, 3, 0), entry('edge', 10, YT_A, 2, 1), entry('edge', 11, YT_B, 1, 2)],
};

function makeState(extra = {}) {
  return {
    browsers: {
      chrome: { tabs: [
        { id: 1, url: UDEMY, lastFocused: 100 },
        { id: 3, url: 'https://claude.ai/chat', lastFocused: 300 },
      ] },
      edge: { tabs: [
        { id: 10, url: YT_A, lastFocused: 50 },
        { id: 11, url: YT_B, lastFocused: 60 },
        { id: 12, url: YT_C, lastFocused: 400 },
      ] },
    },
    focusedBrowser: null, focused: null, winner: null, ...extra,
  };
}

const sort = (list) => [...list].sort((a, b) => (a.browser + a.tabId).localeCompare(b.browser + b.tabId));
const tab = (browser, tabId) => ({ browser, tabId });

test('focused managed tab plays, other managed tabs in both browsers pause', () => {
  const r = decide(makeState({ focused: tab('chrome', 1) }), config);
  assert.deepStrictEqual(r.winner, tab('chrome', 1));
  assert.deepStrictEqual(r.play, [tab('chrome', 1)]);
  assert.deepStrictEqual(sort(r.pause), [tab('edge', 10), tab('edge', 11)]);
});

test('two YouTube tabs in one browser: focusing each makes only it play', () => {
  for (const id of [10, 11]) {
    const r = decide(makeState({ focused: tab('edge', id) }), config);
    assert.deepStrictEqual(r.play, [tab('edge', id)]);
    assert.ok(r.pause.some((t) => t.tabId === (id === 10 ? 11 : 10)));
  }
});

test('focused unmanaged tab: fallback 1 plays', () => {
  const r = decide(makeState({ focused: tab('chrome', 3) }), config);
  assert.deepStrictEqual(r.winner, tab('edge', 10));
});

test('focused unmanaged tab: fallback 2 plays when fallback 1 is not open', () => {
  const c = { ...config, tabs: config.tabs.map((e) => (e.fallback === 1 ? { ...e, tabId: null } : e)) };
  const r = decide(makeState({ focused: tab('chrome', 3) }), c);
  assert.deepStrictEqual(r.winner, tab('edge', 11));
});

test('no focus: previous winner is kept', () => {
  const r = decide(makeState({ winner: tab('edge', 11) }), config);
  assert.deepStrictEqual(r.winner, tab('edge', 11));
});

test('winner closed: highest-priority remaining managed tab plays', () => {
  const r = decide(makeState({ winner: tab('chrome', 99) }), config);
  assert.deepStrictEqual(r.winner, tab('chrome', 1)); // udemy, priority 3
});

test('priority ties are broken by most recent focus', () => {
  const c = { ...config, tabs: config.tabs.map((e) => ({ ...e, priority: 1 })) };
  const r = decide(makeState(), c);
  assert.deepStrictEqual(r.winner, tab('chrome', 1)); // lastFocused 100 is the highest of 100/50/60
});

test('enabled=false: every managed tab plays, nothing paused', () => {
  const r = decide(makeState({ focused: tab('chrome', 1) }), { ...config, enabled: false });
  assert.strictEqual(r.winner, null);
  assert.strictEqual(r.play.length, 3);
  assert.deepStrictEqual(r.pause, []);
});

test('a tab that was not added (YouTube C, claude) is never in play or pause', () => {
  for (const focused of [null, tab('chrome', 1), tab('chrome', 3), tab('edge', 12)]) {
    for (const enabled of [true, false]) {
      const r = decide(makeState({ focused }), { ...config, enabled });
      assert.ok(![...r.play, ...r.pause].some((t) => t.tabId === 3 || t.tabId === 12));
    }
  }
});

test('entries with tabId null or in a disconnected browser are ignored', () => {
  const c = { enabled: true, tabs: [entry('chrome', null, UDEMY, 3, 0), entry('edge', 10, YT_A, 1, 1)] };
  const s = makeState();
  delete s.browsers.edge;
  assert.deepStrictEqual(decide(s, c), { winner: null, play: [], pause: [] });
});
