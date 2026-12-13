# Protocol: extension <-> hub

Hub: Node + `ws`, `ws://127.0.0.1:47800`. All messages are flat JSON text frames with a `type` field. No versions, acks or sequence numbers. A tab is identified by `(browser, tabId)`, because tab ids are only unique inside one browser.

## Extension -> hub

| type | fields | when |
|---|---|---|
| `hello` | `browser`: "chrome" or "edge", `tabs`: [{id, url}] | right after the socket opens (and on every reconnect) |
| `focus` | `tabId`, `url` | a tab became the active tab of the focused window |
| `focus` | `tabId: null` | this browser lost focus (`windows.onFocusChanged` gave `WINDOW_ID_NONE`) |
| `updated` | `tabId`, `url` | a tab's URL changed |
| `closed` | `tabId` | a tab was closed |
| `setConfig` | `config` | the popup saved rules or flipped on/off |
| `ping` | — | every 20s, keeps the MV3 worker alive; the hub ignores it |

- Browser name: `navigator.userAgent.includes("Edg/") ? "edge" : "chrome"`.
- The hub remembers the browser per socket, so only `hello` carries `browser`.
- `hello` replaces that browser's whole tab list.

## Hub -> extension

| type | fields | meaning |
|---|---|---|
| `play` | `tabId` | resume media in that tab |
| `pause` | `tabId` | pause media in that tab |
| `config` | `config` | the current config. Sent on connect and after each `setConfig`, to all browsers. |
| `playing` | `tab`: {browser, tabId} or null | the current winner. Sent on connect and whenever it changes, to all browsers. |

The extension only reacts to `play` and `pause` for tabs that exist in its own browser.

## Popup <-> background

The popup never opens a socket. It talks to the background worker with `chrome.runtime.sendMessage`:

- `{type:"getState"}` returns `{connected, config, playing}`.
- `{type:"saveConfig", config}`: the background forwards it to the hub as `setConfig` and answers `{ok: connected}`.
- The background only answers messages from the popup (`sender.id` is ours and there is no `sender.tab`).
- "Enabled" on/off is `saveConfig` with `config.enabled` flipped.
- "Manage this tab" adds a rule for the current tab's site and calls `saveConfig`.
- When the hub is down, `connected` is false and `saveConfig` is dropped. The popup shows "not connected".

## Config (`hub/config.json`)

```json
{ "enabled": true,
  "rules": [
    { "pattern": "udemy.com/course",  "priority": 2, "fallback": false },
    { "pattern": "youtube.com/watch", "priority": 1, "fallback": true } ] }
```

- A tab matches a rule if `url.includes(pattern)`.
- A tab is **managed** if it matches at least one rule. Its priority is the highest priority among its matching rules. Higher number = higher priority.
- The hub validates `setConfig` (`enabled` boolean, `rules` array of `{pattern: string, priority: number, fallback: boolean}`). Invalid → ignored. Valid → written to file and broadcast as `config`.

## Hub state

```js
state = {
  browsers: { chrome: {tabs: [{id, url, lastFocused}]}, edge: {...} },  // only connected browsers
  focusedBrowser: "chrome" | "edge" | null,
  focused: {browser, tabId} | null,   // the focused tab
  winner:  {browser, tabId} | null    // the tab that currently plays
}
```

Focus rules, applied before `decide` runs:
- `focus` with a `tabId`: that browser becomes `focusedBrowser`, `focused` is set, the tab's `lastFocused = Date.now()`.
- `focus` with `tabId: null` from browser X: only matters if `focusedBrowser === X` → `focused = null`, `focusedBrowser = null`. Otherwise ignored (stops Chrome's "lost focus" from cancelling Edge's focus).
- `updated`: change the tab's url. `closed`: remove the tab; if it was `focused`, set `focused = null`.
- A socket closing removes that browser's tabs. If it was `focusedBrowser`, clear `focused` and `focusedBrowser`. `decide` is **not** run on close, so the winner is kept across a quick reconnect (worker restart).
- Messages from a socket that was replaced by a newer `hello` for the same browser are ignored.

## Decision rule (pure function, `hub/decide.js`)

`decide(state, config) -> { winner, play: [{browser, tabId}], pause: [{browser, tabId}] }` — no I/O, no clock.

1. `config.enabled === false`: `play` = every managed tab, `pause` = [], `winner = null`.
2. `focused` is a managed tab: it is the winner.
3. `focused` is an unmanaged tab: winner = open managed tab matching a `fallback: true` rule with the highest `lastFocused`. None open → step 4.
4. `focused` is null, or step 3 found nothing: keep `state.winner` if still open. Else pick the open managed tab with the highest priority, ties by highest `lastFocused`. No managed tabs → `winner = null`.
5. `play = [winner]` (empty if none). `pause` = every other managed tab, in both browsers.

Only managed tabs are ever in `play` or `pause`. After `decide`, the hub stores `winner`, sends `play`/`pause` to each browser's socket (full lists every time; commands are idempotent), and sends `playing` if the winner changed.

## Don't resume what the user paused by hand

Lives only in `content.js`:
- On `pause`: pause each playing `video, audio` element and add it to a `pausedByUs` set.
- On `play`: call `play()` only on elements in `pausedByUs`, then remove them from the set.
- Any `play` event on an element (user, media keys) removes it from `pausedByUs`.
- Tabs with no media element: background.js mutes on `pause` and unmutes on `play` with `chrome.tabs.update(tabId, {muted})` (only tabs it muted itself). It also unmutes its tabs when the URL changes or the hub disconnects.

## Security

- Hub listens on `127.0.0.1` only, `maxPayload` 64 KiB, and saves only known config fields.
- Known limit: any installed extension may connect (the extension id is not pinned).
- `verifyClient` accepts only `Origin` starting with `chrome-extension://` or `extension://`; others get 403.
- Malformed messages (bad JSON, unknown `type`, wrong field type, bad `hello.browser`) are ignored without crashing or answering.
- Nothing from a message is ever executed; data is used as strings/numbers only.
- The extension ignores unknown hub messages. Only the background worker holds the socket; content.js only receives `pause`/`play` from the background.
