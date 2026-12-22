// Runs on rolearch.com/ats and rolearch.com/agent only.
// /ats: hands the posting the member picked in the popup to the free check on that page, then forgets it.
// /agent: when the member presses "Connect the extension", the page hands over a key for their account, which the
// extension keeps to fill application forms (popup.js). The page and this script talk with postMessage, same window
// and origin only.
const BASE = location.hostname === "rolearch.com" ? "https://www.rolearch.com" : location.origin;

if (location.pathname.startsWith("/agent")) {
  const hello = () => window.postMessage({ type: "rolearch-extension-here" }, location.origin);
  window.addEventListener("message", async (e) => {
    if (e.source !== window || e.origin !== location.origin || !e.data) return;
    if (e.data.type === "rolearch-extension-ping") hello();
    if (e.data.type === "rolearch-extension-key" && /^rx_[A-Za-z0-9_-]{40,60}$/.test(String(e.data.key))) {
      await chrome.storage.local.set({ connection: { key: String(e.data.key), base: BASE, at: Date.now() } });
      window.postMessage({ type: "rolearch-extension-connected" }, location.origin);
    }
    if (e.data.type === "rolearch-extension-forget") await chrome.storage.local.remove("connection");
  });
  hello();
} else {
  (async () => {
    const { pendingJob } = await chrome.storage.local.get("pendingJob");
    if (!pendingJob || Date.now() - pendingJob.at > 10 * 60 * 1000) return;
    const job = { title: pendingJob.title, company: pendingJob.company, url: pendingJob.url, description: pendingJob.description };
    const send = () => window.postMessage({ type: "rolearch-extension-job", job }, location.origin);
    const forget = () => chrome.storage.local.remove("pendingJob");
    // The page says "ready" once its form is listening; if it already was, the first send lands.
    window.addEventListener("message", (e) => {
      if (e.source === window && e.data && e.data.type === "rolearch-extension-ready") {
        send();
        forget();
      }
    });
    send();
    setTimeout(forget, 30000);
  })();
}
