# Cross-browser tab sound

Plays sound from **one tab at a time across Chrome and Edge**, chosen by rules you set:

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

## Rules

Edit them from the extension popup (saved in `hub/config.json`, shared by both browsers):

| pattern | priority | fallback |
|---|---|---|
| `udemy.com/course` | 2 | no |
| `youtube.com/watch` | 1 | yes |

- A tab is managed if its address contains the pattern.
- A higher priority wins when nothing is focused and the playing tab was closed.
- *Manage this tab* adds the current site as a rule.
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
