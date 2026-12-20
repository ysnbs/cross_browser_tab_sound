// Pure decision logic (see docs/protocol.md). No I/O, no clock.

// Every open managed tab: config entries bound to a tab that is open in a connected browser.
// Returns [{browser, tabId, url, lastFocused, priority, fallback}].
function managedTabs(state, config) {
  const list = [];
  for (const e of config.tabs) {
    const b = state.browsers[e.browser];
    const t = e.tabId !== null && b && b.tabs.find((x) => x.id === e.tabId);
    if (!t) continue;
    list.push({ browser: e.browser, tabId: t.id, url: t.url, lastFocused: t.lastFocused || 0,
      priority: e.priority, fallback: e.fallback });
  }
  return list;
}

const ref = (t) => ({ browser: t.browser, tabId: t.tabId });
const same = (a, b) => !!a && !!b && a.browser === b.browser && a.tabId === b.tabId;

// First item of list after sorting with cmp, or null.
function best(list, cmp) {
  return list.length ? [...list].sort(cmp)[0] : null;
}

function decide(state, config) {
  const managed = managedTabs(state, config);

  // 1. Disabled: everything plays, nothing is paused.
  if (config.enabled === false) return { winner: null, play: managed.map(ref), pause: [] };

  // 2. Focused tab is managed: it wins.
  let winner = managed.find((t) => same(t, state.focused)) || null;

  // 3. Focused tab is unmanaged: fallback 1 if open, else fallback 2.
  if (!winner && state.focused) {
    winner = managed.find((t) => t.fallback === 1) || managed.find((t) => t.fallback === 2) || null;
  }

  // 4. Keep the previous winner if still open, else highest priority (then most recent).
  if (!winner) winner = managed.find((t) => same(t, state.winner)) || null;
  if (!winner) winner = best(managed, (a, b) => b.priority - a.priority || b.lastFocused - a.lastFocused);

  // 5. Winner plays, every other managed tab pauses.
  return {
    winner: winner && ref(winner),
    play: winner ? [ref(winner)] : [],
    pause: managed.filter((t) => !same(t, winner)).map(ref),
  };
}

module.exports = { decide, managedTabs };
