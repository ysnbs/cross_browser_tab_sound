

https://github.com/user-attachments/assets/ca0dea2a-a64c-42c1-9272-c9b7bea8a7c6


# Cross-browser tab sound

Plays sound from **one tab at a time across Chrome, Edge and Brave**, by rules you set.

Example: you follow a Udemy course in Chrome and listen to music on YouTube in Edge. You switch to claude.ai to look something up, and today you pause Udemy and start YouTube by hand. With this project it happens by itself:

- You focus a **managed** tab (the Udemy course) → it plays, and every other managed tab, in every browser, pauses.
- You focus a tab that is **not managed** (claude.ai) → your **fallback** tab (YouTube) plays, and the others pause.
- A video you paused yourself is never resumed for you.

## Architecture

Two parts: one browser extension (the same folder works in Chrome, Edge and Brave) and a small hub that runs on your computer. Browsers can't talk to each other directly, so each browser's extension connects to the hub, which makes every decision.

```mermaid
flowchart LR
  subgraph Chrome
    CP[popup] --> CB[background.js]
    CB <--> CC[content.js<br/>in each tab]
  end
  subgraph Edge
    EP[popup] --> EB[background.js]
    EB <--> EC[content.js<br/>in each tab]
  end
  B[Brave, optional<br/>same as Chrome] <-- WebSocket --> H
  CB <-- WebSocket --> H[hub<br/>server.js + decide.js]
  EB <-- WebSocket --> H
  H <--> F[(hub/config.json)]
```

1. **`extension/background.js`** keeps one WebSocket to the hub (`ws://127.0.0.1:47800`). It reports tab events: which tab has focus, page address changes, tabs closed. It carries out the hub's `play` / `pause` commands.
2. **`extension/content.js`** runs in every page. It pauses the page's `<video>`/`<audio>` and resumes only what it paused itself. A page with no media is muted instead.
3. **`extension/popup.*`** is the window you open from the extension icon. You add tabs and set priority and fallback there, and each change is saved right away.
4. **`hub/server.js`** receives the events from every connected browser, keeps track of their tabs, and saves your settings in `hub/config.json`.
5. **`hub/decide.js`** is a pure function. From the current state it picks the one tab that plays (the *winner*):
   1. The focused tab is managed → it wins.
   2. The focused tab is not managed → Fallback 1 wins, or Fallback 2 if Fallback 1 is not open.
   3. Otherwise the current winner keeps playing. If it was closed, the managed tab with the highest priority wins.

   The winner gets `play`, and every other managed tab gets `pause`.

The full message list is in [docs/protocol.md](docs/protocol.md).

```
extension/   Chrome/Edge/Brave extension (Manifest V3)
  background.js  content.js  popup.html/css/js  manifest.json  test/
hub/         local Node.js server
  server.js  decide.js  start-hidden.vbs  test/
docs/        protocol.md (messages and rules)
```

## Install

Needs [Node.js](https://nodejs.org) 18 or later.

1. **Start the hub**
   ```
   cd hub
   npm install
   npm start
   ```
   Leave it running. To start it at login with no window, press `Win+R`, type `shell:startup`, and put a shortcut to `hub\start-hidden.vbs` in that folder. Errors go to `hub\hub-errors.log`.
2. **Chrome**: open `chrome://extensions`, turn on *Developer mode*, click *Load unpacked*, and pick the `extension` folder.
3. **Edge**: open `edge://extensions`, turn on *Developer mode*, click *Load unpacked*, and pick the same `extension` folder.
4. **Brave** (optional): open `brave://extensions`, turn on *Developer mode*, click *Load unpacked*, and pick the same `extension` folder.

Click the extension icon. It should say **Connected**.

## How to use

Nothing is managed until you add it. Open the tab, click the extension icon, then:

- **+ Add this tab** adds the tab you are on. Each tab is its own item, so two YouTube tabs can have different settings.
- **Priority** (1–10, `−` / `+`): when you are not on a managed tab and the playing tab is closed, the highest priority plays next.
- **Fallback** `Off | 1 | 2`: Fallback 1 plays while you are on a tab that isn't managed. If Fallback 1 isn't open, Fallback 2 plays. When you close Fallback 1, Fallback 2 becomes Fallback 1 and starts playing.
- **Trash icon** removes the tab from the list.
- **Switch at the top** turns everything off. Every tab then plays normally.

Your list is saved in `hub/config.json`. All browsers share it, and it is not committed to git.

For the example above: add the Udemy tab (Chrome), and add the YouTube tab (Edge) with **Fallback 1**.

### Closing and reopening tabs

- **Browser closed and reopened**: managed tabs show as *Not open*. When a tab opens again with exactly the same address, it gets its settings back.
- **Tab closed, then Ctrl+Shift+T**: the reopened tab gets its priority and fallback back. The hub remembers the last 5 closed managed tabs until it restarts.

## Good to know

- If the hub isn't running, the browsers behave normally.
- Tabs you didn't add are never paused or played.
- Supported browsers: Chrome, Edge and Brave, with one profile open in each at a time. Other Chromium browsers (Opera, Vivaldi…) are seen as Chrome, so don't run one at the same time as Chrome. Firefox and Safari are not supported.
- Any extension installed in your browsers can connect to the hub. Only install extensions you trust.
- To watch what the hub decides, start it with a debug log: `TAB_SOUND_DEBUG=1 node server.js` (in PowerShell: `$env:TAB_SOUND_DEBUG=1; node server.js`).

## Tests

```
cd hub && npm test
node --test "extension/test/*.test.js"
```
