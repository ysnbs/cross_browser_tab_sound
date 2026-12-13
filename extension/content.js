// Pauses / resumes media in this frame when the background worker asks.
// Only resumes what we paused ourselves, never what the user paused by hand.
const pausedByUs = new Set();

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type !== "pause" && msg.type !== "play") return;
  const media = document.querySelectorAll("video, audio");

  if (msg.type === "pause") {
    for (const el of media) {
      if (!el.paused && !el.ended) {
        el.pause();
        pausedByUs.add(el);
      }
    }
  } else {
    for (const el of pausedByUs) {
      if (el.isConnected) el.play().catch(() => {}); // autoplay may be blocked
    }
    pausedByUs.clear();
  }

  // The message goes to every frame but only the first answer reaches the
  // background, so frames without media stay silent. If no frame answers,
  // the background falls back to muting the tab.
  if (media.length > 0) sendResponse({ count: media.length });
});
