# Protocol: extension <-> hub

Hub: Node + `ws`, `ws://127.0.0.1:47800`. All messages are flat JSON text frames with a `type` field. No versions, acks or sequence numbers. A tab is identified by `(browser, tabId)`, because tab ids are only unique inside one browser.

## Extension -> hub

| type | fields | when |
|---|---|---|
| `hello` | `browser`: "chrome", "edge" or "brave", `tabs`: [{id, url}] | right after the socket opens (and on every reconnect) |
| `focus` | `tabId`, `url` | a tab became the active tab of the focused window |
| `focus` | `tabId: null` | this browser lost focus (`windows.onFocusChanged` gave `WINDOW_ID_NONE`) |
| `updated` | `tabId`, `url` | a tab's URL changed |
| `closed` | `tabId`, `keep` | a tab was closed; `keep: true` when the browser is shutting down (its last window closed) |
| `setConfig` | `config` | the popup added, changed or removed a managed tab, or flipped on/off |
| `ping` | — | every 20s, keeps the MV3 worker alive; the hub ignores it |

- Browser name: "edge" if the user agent has `Edg/`; else "brave" if `navigator.brave` exists or a `userAgentData` brand is "Brave" (Brave's user agent is the same as Chrome's); else "chrome".
- The hub remembers the browser per socket, so only `hello` carries `browser`.
- `hello` replaces that browser's whole tab list.

## Hub -> extension

| type | fields | meaning |
|---|---|---|
| `play` | `tabId` | resume media in that tab |
| `pause` | `tabId` | pause media in that tab |
| `config` | `config` | the current config. Sent on connect, after each `setConfig` and after every hub-side config change (rebind, url, close), to all browsers. |
| `playing` | `tab`: {browser, tabId} or null | the current winner. Sent on connect and whenever it changes, to all browsers. |

The extension only reacts to `play` and `pause` for tabs that exist in its own browser.

## Popup <-> background

The popup never opens a socket. It talks to the background worker with `chrome.runtime.sendMessage`:

- `{type:"getState"}` returns `{connected, config, playing}`.
- `{type:"saveConfig", config}`: the background forwards it to the hub as `setConfig` and answers `{ok: connected}`.
- The background only answers messages from the popup (`sender.id` is ours and there is no `sender.tab`).
- "Enabled" on/off is `saveConfig` with `config.enabled` flipped.
- "Add this tab" appends `{browser, tabId, url, title, priority: 1, fallback: 0}` for the current tab to `config.tabs` and calls `saveConfig`. No other message type is needed.
- Every edit in the popup (priority, fallback, remove) is sent right away with `saveConfig`; there is no Save button.
- When the hub is down, `connected` is false and `saveConfig` is dropped. The popup shows "not connected".

## Config (`hub/config.json`)

```json
{ "enabled": true,
  "tabs": [
    { "browser": "chrome", "tabId": 812, "url": "https://www.udemy.com/course/x/learn/lecture/12", "title": "Udemy – Lecture 12", "priority": 3, "fallback": 0 },
    { "browser": "edge",   "tabId": 77,  "url": "https://www.youtube.com/watch?v=a", "title": "lofi mix", "priority": 2, "fallback": 1 },
    { "browser": "edge",   "tabId": 91,  "url": "https://www.youtube.com/watch?v=b", "title": "podcast",  "priority": 1, "fallback": 2 } ] }
```

- Each entry is one specific tab, added by hand. A tab that was not added is never touched. Two tabs on the same site are two entries with their own priority and fallback.
- `tabId` is the live tab id, or `null` when that tab is not open right now.
- A tab is **managed** if an entry is bound to it (`browser` + `tabId`) and it is open in a connected browser.
- `priority` 1–10, higher number = higher priority. `fallback`: 0 = none, 1 = first, 2 = second.
- Default (and the file in the repo): `{ "enabled": true, "tabs": [] }`. A missing or invalid file uses the default. An old file with `rules` is not valid any more: the hub starts with the default and logs a warning.
- `setConfig` is validated: `enabled` boolean, `tabs` array of at most 50 entries, `browser` "chrome", "edge" or "brave", `tabId` integer or null, `url` and `title` strings, `priority` integer 1–10, `fallback` 0/1/2, at most one entry with fallback 1 and one with fallback 2, no two entries with the same `browser` + `tabId`. Invalid → ignored. Valid → only known fields kept, `title` cut to 200 chars, a bound entry keeps the url the hub already has for it (a stale popup can't overwrite it), then written to file and broadcast as `config`.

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

Config changes made by the hub, also before `decide` runs:
- `hello` (browser connects or restarts): for each entry of that browser, keep its `tabId` if that tab is open on the same site (host), taking the tab's current url (a playlist may have moved on); else bind it to an open tab, not bound by another entry, with exactly the same url; else `tabId = null` (the entry is kept).
- `updated` on a managed tab: the entry's `url` follows it (the latest url is what is remembered).
- `closed` on a managed tab: the entry is removed. If it was fallback 1, the fallback 2 entry becomes fallback 1. `decide` then runs, so if the focused tab is unmanaged the new fallback 1 plays at once. With `keep: true` (browser shutting down) the entry is kept with `tabId: null` instead, so it is rebound on restore; fallbacks are not renumbered.
- Recently closed (Ctrl+Shift+T): a normal `closed` also puts the entry (with its priority and fallback) in an in-memory list of the last 5 closed entries. When a **new** tab of the same browser (one the hub had no web page for yet) reports `updated`/`focus` with exactly that url, the entry comes back with the new tab id and its old priority. Its old fallback number comes back only if that slot is free, or is still held by the tab promoted when it closed (that tab goes back to 2); otherwise it comes back as 0. The extension sends `updated` from `tabs.onCreated` too, so lazily restored background tabs are matched. `setConfig` drops remembered entries whose url is now in the config. The list is lost when the hub restarts.
- Any such change → config written to file and broadcast as `config`.

## Decision rule (pure function, `hub/decide.js`)

`decide(state, config) -> { winner, play: [{browser, tabId}], pause: [{browser, tabId}] }` — no I/O, no clock.

1. `config.enabled === false`: `play` = every managed tab, `pause` = [], `winner = null`.
2. `focused` is a managed tab: it is the winner.
3. `focused` is an unmanaged tab: winner = the open entry with `fallback` 1, else the open entry with `fallback` 2. None open → step 4.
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
