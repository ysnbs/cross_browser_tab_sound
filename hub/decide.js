// Pure decision logic (see docs/protocol.md). No I/O, no clock.

// Rules whose pattern appears in the url.
function matchRules(url, config) {
  return config.rules.filter((r) => String(url).includes(r.pattern));
}

// Highest priority among matching rules, or null if the tab is unmanaged.
function priority(url, config) {
  const hits = matchRules(url, config);
  return hits.length ? Math.max(...hits.map((r) => r.priority)) : null;
}

// Every open managed tab as {browser, tabId, url, lastFocused, priority}.
function managedTabs(state, config) {
  const list = [];
  for (const [browser, { tabs }] of Object.entries(state.browsers)) {
    for (const t of tabs) {
      const p = priority(t.url, config);
      if (p === null) continue;
      list.push({ browser, tabId: t.id, url: t.url, lastFocused: t.lastFocused || 0, priority: p });
    }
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

  // 3. Focused tab is unmanaged: most recently focused fallback tab.
  if (!winner && state.focused) {
    const fallbacks = managed.filter((t) => matchRules(t.url, config).some((r) => r.fallback));
    winner = best(fallbacks, (a, b) => b.lastFocused - a.lastFocused);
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

module.exports = { decide, matchRules, priority };
