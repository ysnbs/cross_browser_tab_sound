const test = require('node:test');
const assert = require('node:assert');
const { decide, priority } = require('../decide');

const config = {
  enabled: true,
  rules: [
    { pattern: 'udemy.com/course', priority: 2, fallback: false },
    { pattern: 'youtube.com/watch', priority: 1, fallback: true },
  ],
};

// chrome: udemy(1), youtube(2), claude(3) / edge: youtube(10)
function makeState(extra = {}) {
  return {
    browsers: {
      chrome: { tabs: [
        { id: 1, url: 'https://www.udemy.com/course/x', lastFocused: 100 },
        { id: 2, url: 'https://www.youtube.com/watch?v=a', lastFocused: 200 },
        { id: 3, url: 'https://claude.ai/chat', lastFocused: 300 },
      ] },
      edge: { tabs: [{ id: 10, url: 'https://www.youtube.com/watch?v=b', lastFocused: 50 }] },
    },
    focusedBrowser: null, focused: null, winner: null, ...extra,
  };
}

const sort = (list) => [...list].sort((a, b) => (a.browser + a.tabId).localeCompare(b.browser + b.tabId));

test('priority uses the highest matching rule, null when unmanaged', () => {
  assert.strictEqual(priority('https://www.udemy.com/course/x', config), 2);
  assert.strictEqual(priority('https://claude.ai', config), null);
});

test('focused managed tab plays, other managed tabs in both browsers pause', () => {
  const r = decide(makeState({ focused: { browser: 'chrome', tabId: 1 } }), config);
  assert.deepStrictEqual(r.winner, { browser: 'chrome', tabId: 1 });
  assert.deepStrictEqual(r.play, [{ browser: 'chrome', tabId: 1 }]);
  assert.deepStrictEqual(sort(r.pause), [{ browser: 'chrome', tabId: 2 }, { browser: 'edge', tabId: 10 }]);
});

test('focused unmanaged tab: most recent fallback (youtube) plays, udemy pauses', () => {
  const r = decide(makeState({ focused: { browser: 'chrome', tabId: 3 } }), config);
  assert.deepStrictEqual(r.winner, { browser: 'chrome', tabId: 2 });
  assert.deepStrictEqual(sort(r.pause), [{ browser: 'chrome', tabId: 1 }, { browser: 'edge', tabId: 10 }]);
});

test('no focus: previous winner is kept', () => {
  const r = decide(makeState({ winner: { browser: 'edge', tabId: 10 } }), config);
  assert.deepStrictEqual(r.winner, { browser: 'edge', tabId: 10 });
});

test('winner closed: highest-priority remaining managed tab plays', () => {
  const s = makeState({ winner: { browser: 'chrome', tabId: 99 } }); // 99 is not open
  const r = decide(s, config);
  assert.deepStrictEqual(r.winner, { browser: 'chrome', tabId: 1 }); // udemy, priority 2
});

test('priority ties are broken by most recent focus', () => {
  const s = makeState();
  s.browsers.chrome.tabs = s.browsers.chrome.tabs.filter((t) => t.id !== 1); // only youtube tabs left
  const r = decide(s, config);
  assert.deepStrictEqual(r.winner, { browser: 'chrome', tabId: 2 }); // lastFocused 200 > 50
});

test('enabled=false: every managed tab plays, nothing paused', () => {
  const r = decide(makeState({ focused: { browser: 'chrome', tabId: 1 } }), { ...config, enabled: false });
  assert.strictEqual(r.winner, null);
  assert.strictEqual(r.play.length, 3);
  assert.deepStrictEqual(r.pause, []);
});

test('unmanaged tabs never appear in play or pause', () => {
  for (const focused of [null, { browser: 'chrome', tabId: 1 }, { browser: 'chrome', tabId: 3 }]) {
    for (const enabled of [true, false]) {
      const r = decide(makeState({ focused }), { ...config, enabled });
      assert.ok(![...r.play, ...r.pause].some((t) => t.tabId === 3));
    }
  }
});

test('no managed tabs: no winner', () => {
  const s = { browsers: { chrome: { tabs: [{ id: 3, url: 'https://claude.ai' }] } }, focused: null, winner: null };
  assert.deepStrictEqual(decide(s, config), { winner: null, play: [], pause: [] });
});
