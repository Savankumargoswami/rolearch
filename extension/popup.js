/* global rolearchExtractJob, rolearchFill, rolearchWorkdayAccount */
const ROLEARCH = "https://www.rolearch.com";
const MIN = 200; // the free check needs at least this many characters of description

const app = document.getElementById("app");

function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) k === "class" ? (e.className = v) : e.setAttribute(k, v);
  for (const k of kids) if (k != null) e.append(k);
  return e;
}

/** "Fill this application": the member's details, answers, resume and cover letter into the form on this tab. */
function fillSection(tab, connection) {
  const box = el("section", { class: "fill", "aria-labelledby": "fill-h" });
  const show = (...nodes) => box.replaceChildren(el("h2", { id: "fill-h" }, "Applying here?"), ...nodes);
  if (!connection) {
    const go = el("button", { type: "button", class: "ghost" }, "Connect to fill applications");
    go.addEventListener("click", async () => {
      await chrome.tabs.create({ url: `${ROLEARCH}/agent?utm_source=extension&utm_medium=extension&utm_campaign=connect` });
      window.close();
    });
    show(el("p", { class: "note" }, "Connect your Rolearch account once, and the extension fills job applications with your resume, cover letter and answers."), go);
    return box;
  }

  let pickId = "";
  const ask = async (body) => {
    try {
      const r = await fetch(`${connection.base}/api/extension/fill`, {
        method: "POST",
        headers: { Authorization: `Bearer ${connection.key}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return (await r.json()) || { ok: false };
    } catch {
      return { ok: false, message: "Couldn’t reach Rolearch. Check your connection and try again." };
    }
  };

  const start = () => {
    const button = el("button", { type: "button", class: "signal" }, "Fill this application");
    button.addEventListener("click", () => run(button));
    show(el("p", { class: "note" }, "Fills the whole form: your details, resume, cover letter and answers to the other questions. On the last page you check everything, then click Approve & submit in the Rolearch box (or press Submit yourself)."), button);
  };

  // Runs fill.js in the page and in any frame Rolearch may use; the frame with the form gives the result.
  async function fillTab(data) {
    const target = { tabId: tab.id, allFrames: true };
    try {
      await chrome.scripting.executeScript({ target, files: ["fill.js"] });
    } catch {
      return null;
    }
    const results = await chrome.scripting.executeScript({ target, func: (d, p) => Promise.resolve().then(() => rolearchFill(d, { watch: true, pick: p })).catch((e) => ({ crashed: String((e && e.stack) || e).slice(0, 400) })), args: [data, pickId] }).catch((e) => [{ result: { crashed: String(e).slice(0, 400) } }]);
    const crashes = results.map((x) => x && x.result && x.result.crashed).filter(Boolean);
    if (crashes.length) console.error("Rolearch fill:", crashes);
    const all = results.map((x) => x && x.result).filter((x) => x && !x.crashed);
    if (!all.length && crashes.length) return { crashed: crashes[0] };
    const score = (r) => (r.noForm ? -1 : r.filled.length + r.left.length);
    return all.sort((a, b) => score(b) - score(a))[0] || null;
  }

  // Runs the Workday account step (wd-account.js) in the top frame: make or sign in to the member's account there,
  // reading the verification code from their Apply Inbox. Returns its result, or null if the module couldn't run.
  async function accountStep(data) {
    const target = { tabId: tab.id };
    try {
      await chrome.scripting.executeScript({ target, files: ["wd-account.js"] });
    } catch {
      return null;
    }
    const res = await chrome.scripting
      .executeScript({ target, func: (d) => Promise.resolve().then(() => rolearchWorkdayAccount(d)).catch((e) => ({ status: "error", note: String((e && e.message) || e).slice(0, 200) })), args: [data] })
      .catch(() => null);
    return res && res[0] ? res[0].result : null;
  }

  async function run(button) {
    button.disabled = true;
    button.textContent = "Filling… (up to 30 seconds)";
    const r = await ask({ action: "fill", url: tab.url, pick: pickId });
    if (!r.ok) {
      show(el("p", { class: "note err" }, r.message || "That didn’t work. Try again."));
      if (r.message && /connect the extension/i.test(r.message)) await chrome.storage.local.remove("connection");
      return;
    }
    const data = r.data;
    // On a Workday-style site, with employer accounts turned on, sign in (or make the account) first, in this browser.
    if (data.accounts && /myworkdayjobs\.com|myworkdaysite\.com|workday\.com/i.test(tab.url || "")) {
      button.textContent = "Signing you in… (up to 2 minutes)";
      const acc = await accountStep(data);
      if (acc && (acc.status === "robot" || acc.status === "needs_you")) {
        show(el("p", { class: "note" }, acc.note || "This one needs you to sign in. Do that, then click Fill again."), button);
        button.disabled = false;
        button.textContent = "Fill this application";
        return;
      }
    }
    button.textContent = "Filling… (up to 30 seconds)";
    const result = await fillTab(data);
    if (result && result.crashed) {
      show(el("p", { class: "note err" }, "Something went wrong filling this page."), el("p", { class: "note", style: "font-size:11px;word-break:break-all" }, result.crashed));
      return;
    }
    if (!result) {
      show(el("p", { class: "note err" }, "This page can’t be filled by an extension. Open the job’s application form and try again."));
      return;
    }
    if (result.framed && !result.filled.length) {
      // The form is shown from the employer's application site: with the member's OK, fill it right there.
      const origin = new URL(result.framed).origin;
      const allow = el("button", { type: "button", class: "signal" }, `Allow on ${new URL(result.framed).hostname}`);
      allow.addEventListener("click", async () => {
        const ok = await chrome.permissions.request({ origins: [`${origin}/*`] }).catch(() => false);
        if (ok) run(allow);
        else show(el("p", { class: "note" }, "Not allowed. You can open the form on its own page and click Fill there."), open);
      });
      const open = el("button", { type: "button", class: "ghost" }, "Open the form on its own page");
      open.addEventListener("click", () => chrome.tabs.create({ url: result.framed }));
      show(el("p", { class: "note" }, "The form on this page comes from the employer’s application site. Allow Rolearch to fill forms there, or open it on its own page."), allow, open);
      return;
    }
    if (result.noForm || (!result.filled.length && !result.left.length)) {
      show(el("p", { class: "note" }, result.workday ? "No form on this page yet. On Workday, press Apply and sign in or create your account yourself, then click Fill: it keeps filling each new page." : "No application form on this page. Press the employer’s Apply button first, then click Fill."));
      return;
    }

    const nodes = [];
    if (data.job) nodes.push(el("p", { class: "note" }, `For ${data.job.title} at ${data.job.company}`));
    else if (data.ready.length) {
      // The page didn't match a job the agent prepared: the member can pick it, to get its resume and cover letter.
      const sel = el("select", { "aria-label": "Which of your Auto Apply jobs is this?" }, el("option", { value: "" }, "Which of your Auto Apply jobs is this?"), ...data.ready.map((j) => el("option", { value: j.id }, `${j.title} · ${j.company}`)));
      sel.addEventListener("change", () => {
        pickId = sel.value;
      });
      const again = el("button", { type: "button", class: "ghost" }, "Use that job’s resume and letter");
      again.addEventListener("click", () => pickId && run(again));
      nodes.push(el("p", { class: "note" }, "Used your profile resume. If this is one of your Auto Apply jobs, pick it to use the tailored resume and cover letter:"), sel, again);
    }
    nodes.push(el("p", { class: "note ok" }, `Filled ${result.filled.length} ${result.filled.length === 1 ? "field" : "fields"}`), el("ul", { class: "list" }, ...result.filled.map((x) => el("li", {}, x))));
    if (data.resume) nodes.push(el("p", { class: "note" }, data.tailored ? "Resume: the one Auto Apply tailored for this job." : "Resume: from your Rolearch profile."));
    if (result.aiError) nodes.push(el("p", { class: "note err" }, result.aiError));
    if (result.left.length) nodes.push(el("p", { class: "note" }, "Answer these yourself (marked in blue). Rolearch remembers what you answer, for the next form:"), el("ul", { class: "list" }, ...result.left.map((x) => el("li", {}, x))));
    const closing = data.autoNext
      ? result.left.length
        ? "Answer the blue ones and press Next: Rolearch then fills and moves through the next pages, stopping at the last page. You check everything, then click Approve & submit."
        : "Rolearch presses Next and fills each page, stopping at the last page. You check everything, then click Approve & submit. Close the box on the page to stop it."
      : result.workday
        ? "Check every field, then press Next: it fills each new page as it comes. At the end, check everything and click Approve & submit."
        : "Check every field (filled ones are marked in amber), then click Approve & submit in the Rolearch box (or press Submit on the page). New questions that appear get filled too.";
    nodes.push(el("p", { class: "note" }, closing));
    if (data.job && data.job.status === "ready") {
      const sent = el("button", { type: "button", class: "ghost" }, "I sent it");
      sent.addEventListener("click", async () => {
        sent.disabled = true;
        const s = await ask({ action: "sent", pick: data.job.id });
        sent.replaceWith(el("p", { class: s.ok ? "note ok" : "note err" }, s.ok ? "Marked as applied in your tracker." : s.message || "Couldn’t update your tracker."));
      });
      nodes.push(sent);
    }
    show(...nodes);
  }

  start();
  return box;
}

/** The free job-fit check for the posting on this tab (the extension's original job). */
async function fitSection(tab, quiet) {
  const box = el("section", {});
  let job;
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: rolearchExtractJob });
    job = res && res.result;
  } catch {
    job = null;
  }
  if (!job) {
    if (quiet) return null;
    box.append(el("h1", {}, "Open a job posting first"), el("p", { class: "note" }, "Go to a job posting on any job site or company careers page, then click the Rolearch button again."));
    return box;
  }
  const enough = job.description.length >= MIN && job.title;
  if (!enough && quiet) return null; // on an application form, the fill section is what matters
  const chars = job.description.length.toLocaleString("en");
  const button = el("button", { type: "button" }, el("span", { class: "dot", "aria-hidden": "true" }), "Check my fit on Rolearch");
  button.disabled = !enough;
  button.addEventListener("click", async () => {
    button.disabled = true;
    await chrome.storage.local.set({ pendingJob: { ...job, at: Date.now() } });
    await chrome.tabs.create({ url: `${ROLEARCH}/ats?utm_source=extension&utm_medium=extension&utm_campaign=jobfit` });
    window.close();
  });
  box.append(
    el("h1", {}, job.title || "No job title found"),
    job.company ? el("p", { class: "company" }, job.company) : "",
    el("span", { class: enough ? "chip" : "chip warn" }, enough ? `Job description found · ${chars} characters` : "Couldn't find the full description"),
    enough
      ? el("p", { class: "note" }, "Rolearch compares this job with your resume: your match, the skills you're missing, and what to fix. You can save it to your tracker there too.")
      : el("p", { class: "note" }, "Select the job description on the page with your mouse, then click the Rolearch button again."),
    button,
  );
  return box;
}

async function main() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const { connection } = await chrome.storage.local.get("connection");
  const onWeb = /^https?:/.test(tab.url || "");
  const parts = onWeb ? [fillSection(tab, connection), await fitSection(tab, Boolean(connection))] : [await fitSection(tab, false)];
  app.replaceChildren(...parts.filter(Boolean));
}

main();
