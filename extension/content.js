// Pauses / resumes media in this frame when the background worker asks.
// Only resumes what we paused ourselves, never what the user paused by hand.
// Wrapped in a block so it can be injected again after an extension reload.
{
  const pausedByUs = new Set();

  // If media starts playing for any other reason (user, media keys), it is no
  // longer "ours" to resume later. Media events don't bubble: use capture.
  document.addEventListener("play", (e) => pausedByUs.delete(e.target), true);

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
      const toResume = [...pausedByUs];
      pausedByUs.clear();
      for (const el of toResume) {
        if (!el.isConnected) continue;
        el.play().catch((e) => {
          console.warn("Tab Sound Priority: could not resume media:", e.name);
          pausedByUs.add(el); // try again on the next play
        });
      }
    }

    // The message goes to every frame but only the first answer reaches the
    // background, so frames without media stay silent. If no frame answers,
    // the background falls back to muting the tab.
    if (media.length > 0) sendResponse({ count: media.length });
  });
}
