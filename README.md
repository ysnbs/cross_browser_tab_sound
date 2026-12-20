# Cross-browser tab sound

Plays sound from **one tab at a time across Chrome and Edge**, chosen by the tabs you add:

- You focus a **managed** tab (e.g. a Udemy course) → it plays, every other managed tab (in both browsers) pauses.
- You focus a tab that is **not managed** (e.g. claude.ai) → your **fallback** tab (e.g. YouTube) plays, the others pause.
- If you paused a video yourself, it is never resumed for you.

It has two parts: one extension (the same folder for Chrome and Edge) and a small local hub that both browsers talk to.

## Install

Needs [Node.js](https://nodejs.org) 18+.

1. **Hub**
   ```
   cd hub
   npm install
   npm start
   ```
   Leave it running. To start it automatically at login with no window: press `Win+R`, type `shell:startup`, and put a shortcut to `hub\start-hidden.vbs` in that folder. Errors go to `hub\hub-errors.log`.

2. **Chrome**: open `chrome://extensions`, turn on *Developer mode*, click *Load unpacked*, and pick the `extension` folder.
3. **Edge**: open `edge://extensions`, turn on *Developer mode*, click *Load unpacked*, and pick the same `extension` folder.

Click the extension icon: it should say **Connected**.

## Managed tabs

Nothing is managed until you add it. Edit the list from the extension popup. Every change is saved right away (in `hub/config.json`, shared by both browsers):

- **+ Add this tab** adds the tab you are on. Each tab is its own item, so two YouTube tabs can have different settings.
- **Priority** (1–10): a higher priority wins when you are not on a managed tab and the playing tab was closed.
- **Fallback** `Off | 1 | 2`: Fallback 1 plays while you are on a tab that is not managed (e.g. claude.ai); if it is not open, Fallback 2 plays. When you close Fallback 1, Fallback 2 becomes Fallback 1 and starts playing.
- After a browser restart, a tab that opens again with exactly the same address is managed again with the same settings. Until then it shows *Not open*.
- Closed a managed tab by mistake? Reopen it with **Ctrl+Shift+T** and it gets its priority and fallback back.
- Tabs you did not add are never paused or played.
- Turning *Enabled* off lets every tab play normally.

## Good to know

- Pages with no `<video>`/`<audio>` are muted instead of paused, and unmuted when they win again.
- If the hub is not running, the browsers behave normally.
- Any extension installed in your browsers can connect to the hub. Only install extensions you trust.

## Tests

```
cd hub && npm test
node --test "extension/test/*.test.js"
```

How the parts talk to each other: [docs/protocol.md](docs/protocol.md).
