// Answers the questions fill.js finds on an application form, and tells Rolearch when the member sent an application
// the agent prepared (fill.js saw the employer's confirmation). fill.js runs inside the employer's page, so it asks
// here, and this calls Rolearch with the member's extension key (made on rolearch.com/agent, kept in storage).
// Only this extension's own scripts can send these messages.
// Account messages (wd-account.js): make/sign in to a Workday account in the member's own browser, read the Apply Inbox
// code, record how it went. "rolearch-open" opens an email's verification link in a background tab and closes it.
const FILL_MSGS = { "rolearch-answer": 1, "rolearch-sent": 1, "rolearch-learn": 1 };
const ACCOUNT_MSGS = { "rolearch-account": "account", "rolearch-code": "code", "rolearch-status": "status" };

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || sender.id !== chrome.runtime.id) return false;
  if (!FILL_MSGS[msg.type] && !ACCOUNT_MSGS[msg.type] && msg.type !== "rolearch-open") return false;
  (async () => {
    if (msg.type === "rolearch-open") {
      // Open the verification link so the site marks the account verified, give it a moment, then close it.
      try {
        const tab = await chrome.tabs.create({ url: String(msg.open || ""), active: false });
        await new Promise((r) => setTimeout(r, 6000));
        if (tab && tab.id != null) await chrome.tabs.remove(tab.id).catch(() => {});
        reply({ ok: true });
      } catch {
        reply({ ok: false });
      }
      return;
    }
    const { connection } = await chrome.storage.local.get("connection");
    if (!connection) return reply({ ok: false, message: "Connect the extension on rolearch.com/agent first." });
    const endpoint = ACCOUNT_MSGS[msg.type] ? "account" : "fill";
    const body = ACCOUNT_MSGS[msg.type]
      ? { action: ACCOUNT_MSGS[msg.type], url: String(msg.url || ""), since: String(msg.since || ""), status: String(msg.status || ""), note: String(msg.note || "") }
      : msg.type === "rolearch-sent"
        ? { action: "sent", pick: String(msg.pick || ""), seen: true }
        : msg.type === "rolearch-learn"
          ? { action: "learn", question: String(msg.question || ""), answer: String(msg.answer || "") }
          : { action: "answer", url: String(msg.url || ""), title: String(msg.title || ""), pick: String(msg.pick || ""), questions: msg.questions || [] };
    try {
      const r = await fetch(`${connection.base}/api/extension/${endpoint}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${connection.key}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      reply((await r.json()) || { ok: false });
    } catch {
      reply({ ok: false, message: "Couldn’t reach Rolearch." });
    }
  })();
  return true; // the reply comes later
});
