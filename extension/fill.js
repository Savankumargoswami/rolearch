// Injected into the tab (and into an employer's form frame, once the member allows that site) only when the member
// clicks "Fill this application" in the popup. Fills the whole application form:
//   1. fixed rules: name, email, phone, location, links, work authorization, sponsorship, resume and cover letter files
//   2. every other question (written answers, years of experience, drop-downs, radio and check-box groups, the
//      equal-opportunity questions, custom drop-downs): asked of Rolearch, which answers as the member from their
//      resume, their saved answers and the job (background.js -> /api/extension/fill, action "answer")
//   3. keeps going: when the page shows new questions (Workday's next step, a question that appears after an answer),
//      it fills those too, and says what it did in a small box on the page.
//   4. if the member turned on "Press Next for me" (agent setup): when every required question on a page is answered,
//      it presses Next / Continue and fills the next page, stopping at the last page (the one with Submit).
//   5. if the member turned on "Tick 'I confirm this is true' boxes": ticks only boxes saying the answers are true.
//   6. for a job the agent prepared: when the member presses Submit and the employer shows "Thanks for applying" (or the
//      page moves on), it tells Rolearch, which marks the job applied in the tracker and sets a follow-up date.
//   7. "Approve & submit": on the last page, the box on the page offers a button. Only when the member clicks it, and
//      only if no required question is empty, no CAPTCHA or sign-in shows and the page shows no error, it presses the
//      employer's own Submit button once. Nothing is ever submitted without that click.
// It never signs in, never touches passwords or CAPTCHAs, and leaves signatures, terms and other consent boxes to the
// member. Filled fields are outlined in amber, ones left for the member in blue.

/* eslint-disable no-unused-vars */
function rolearchSleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function rolearchFill(data, opts) {
  opts = opts || {};
  const W = window;
  if (W.__rolearchBusy) return { busy: true, filled: [], answered: 0, left: [] };
  W.__rolearchBusy = true;
  W.__rolearchData = data;
  W.__rolearchStopped = false;
  W.__rolearchAsked = W.__rolearchAsked || new Set();
  if (!opts.auto) {
    W.__rolearchPages = 0;
    W.__rolearchClickedSig = "";
  }
  try {
    const r = await rolearchFillOnce(data, opts);
    W.__rolearchLastFill = Date.now();
    if (data.autoNext === true && !r.busy) setTimeout(() => rolearchAdvance(r), 900);
    else if (!r.busy && !r.noForm && !r.framed && !r.left.length && !r.aiError) setTimeout(() => rolearchOfferSubmit(r), 900);
    if (data.job && data.job.status === "ready" && !r.noForm && !r.framed) rolearchWatchSent(data.job.id);
    return r;
  } finally {
    W.__rolearchBusy = false;
    rolearchMarkSeen();
    if (opts.watch) rolearchWatch();
  }
}

function rolearchFields() {
  return [...document.querySelectorAll("input, textarea, select, [role=combobox], button[aria-haspopup=listbox]")];
}
function rolearchMarkSeen() {
  window.__rolearchSeen = window.__rolearchSeen || new WeakSet();
  for (const el of rolearchFields()) window.__rolearchSeen.add(el);
}

// New questions on the page (the next Workday step, a follow-up question): fill them as well.
function rolearchWatch() {
  const W = window;
  if (W.__rolearchWatching || !document.body) return;
  W.__rolearchWatching = true;
  W.__rolearchRuns = 0;
  let timer = 0;
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
  };
  new MutationObserver(() => {
    if (W.__rolearchBusy || W.__rolearchStopped) return;
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (W.__rolearchBusy || W.__rolearchStopped || W.__rolearchRuns >= 25) return;
      const fresh = rolearchFields().filter((el) => !W.__rolearchSeen.has(el) && visible(el) && el.type !== "hidden");
      if (!fresh.length) return;
      W.__rolearchRuns++;
      const r = await rolearchFill(W.__rolearchData, { watch: false, auto: true });
      if (r && !r.busy && (r.filled.length || r.answered)) rolearchPill(r, true);
    }, 1200);
  }).observe(document.body, { childList: true, subtree: true });
}

function rolearchPill(r, auto, note) {
  let box = document.getElementById("rolearch-pill");
  if (!box) {
    box = document.createElement("div");
    box.id = "rolearch-pill";
    box.setAttribute("role", "status");
    Object.assign(box.style, {
      position: "fixed",
      right: "16px",
      bottom: "16px",
      zIndex: "2147483647",
      background: "#0e1f2f",
      color: "#fff",
      font: "13px/1.45 system-ui, -apple-system, Segoe UI, sans-serif",
      padding: "12px 36px 12px 14px",
      borderRadius: "12px",
      boxShadow: "0 8px 28px rgba(0,0,0,.28)",
      maxWidth: "320px",
    });
    document.body.append(box);
  }
  const total = r.filled.length;
  const lines = r.only ? [note] : [`Rolearch ${auto ? "filled this step" : "filled this form"}: ${total} ${total === 1 ? "answer" : "answers"}.`];
  if (!r.only && r.left.length && !note) lines.push(`${r.left.length} left for you, marked in blue. Rolearch remembers your answers for next time.`);
  if (!r.only) lines.push(note || "Check everything, then press the button on the page yourself.");
  box.replaceChildren(...lines.map((t, i) => Object.assign(document.createElement("div"), { textContent: t, style: i ? "opacity:.85" : "font-weight:600" })));
  const stop = document.createElement("button");
  stop.type = "button";
  stop.textContent = "×";
  stop.setAttribute("aria-label", "Stop filling and close");
  Object.assign(stop.style, { position: "absolute", top: "4px", right: "6px", width: "28px", height: "28px", border: "0", background: "transparent", color: "#fff", fontSize: "18px", cursor: "pointer" });
  stop.addEventListener("click", () => {
    window.__rolearchStopped = true;
    box.remove();
  });
  box.append(stop);
}

// "Press Next for me": once every required question on this page is answered, press Next / Continue. The next page
// gets filled by the watcher (or below, when it has no new fields), which calls this again. Stops at the last page:
// a page with a Submit-type button and no Next. Never presses Submit.
var ROLEARCH_SUBMIT = /submit|send (my )?application|^apply( now)?$|finish|complete (my )?application|sign and|e-?sign|place order|create account|sign in|log ?in|register/i;
// Page numbers under a list of jobs or results: their "Next" isn't a form step.
var ROLEARCH_PAGER = "nav, [class*=paginat i], [aria-label*=pagination i], [role=navigation]";
var ROLEARCH_LAST = /submit|send (my )?application|^apply( now)?$|finish|complete (my )?application/i;
var ROLEARCH_NOT_NEXT = /\bwith\b|google|linkedin|apple|facebook|indeed|guest|upload|shopping/i;
var ROLEARCH_NEXT = /^(next|next step|next page|continue|continue to next step|go to next step|save (and|&) continue|save (and|&) next|proceed|review( (my |your )?application)?)\b/i;

function rolearchPageSig() {
  const vis = [...document.querySelectorAll("input, textarea, select")].filter((e) => e.getBoundingClientRect().width > 0 && e.type !== "hidden");
  const head = document.querySelector("h1, h2, [data-automation-id=pageHeader], legend");
  return [location.href, vis.length, (head?.textContent || "").trim().slice(0, 80), vis.slice(0, 12).map((e) => e.name || e.id || e.type).join(",")].join("|");
}

async function rolearchAdvance(r) {
  const W = window;
  if (W.__rolearchStopped || W.__rolearchBusy || !r || r.noForm || r.framed) return;
  const visible = (el) => {
    const b = el.getBoundingClientRect();
    return b.width > 0 && b.height > 0 && getComputedStyle(el).visibility !== "hidden" && !el.disabled && el.getAttribute("aria-disabled") !== "true";
  };
  const text = (el) => String(el.textContent || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
  const say = (note) => rolearchPill(r, true, note);

  if ([...document.querySelectorAll("input[type=password]")].some(visible)) return say("Sign in on the page yourself, then Rolearch carries on.");
  const buttons = [...document.querySelectorAll("button, input[type=submit], input[type=button], a[role=button], [role=button]")].filter(visible);
  const next = buttons.find((b) => b.getAttribute("data-automation-id") === "bottom-navigation-next-button" && !ROLEARCH_SUBMIT.test(text(b))) || buttons.find((b) => ROLEARCH_NEXT.test(text(b)) && !ROLEARCH_SUBMIT.test(text(b)) && !ROLEARCH_NOT_NEXT.test(text(b)) && !b.closest(ROLEARCH_PAGER));
  const then = next ? "then press Next: Rolearch carries on from there." : "check everything, then press Submit yourself.";
  if (r.aiError) return say(`Some answers couldn’t be filled. Check the page, ${then.replace(": Rolearch carries on from there", "")}`);
  if (r.left.length) return say(`${r.left.length} left for you, marked in blue (Rolearch remembers your answers for next time). Answer them, ${then}`);
  if (!next) {
    if (buttons.some((b) => ROLEARCH_LAST.test(text(b)))) return rolearchOfferSubmit(r);
    return;
  }
  if (rolearchCaptcha()) return say("Finish the check on the page yourself, then press Next: Rolearch carries on.");
  const sig = rolearchPageSig();
  if (sig === W.__rolearchClickedSig) return say("Next didn’t move on: the page may show something to fix. Fix it, then press Next.");
  W.__rolearchPages = (W.__rolearchPages || 0) + 1;
  if (W.__rolearchPages > 15) return say("Rolearch stopped pressing Next after 15 pages. Carry on yourself.");

  W.__rolearchClickedSig = sig;
  say(`Pressing “${text(next).slice(0, 30)}” for you…`);
  const clickedAt = Date.now();
  next.click();
  await rolearchSleep(3000);
  if (W.__rolearchStopped) return;
  // The watcher filled the new page (and called this again), or is filling it now.
  if (W.__rolearchBusy || (W.__rolearchLastFill || 0) > clickedAt) return;
  // A page with no new questions (a note, or nothing changed yet): look again.
  const again = await rolearchFill(W.__rolearchData, { watch: false, auto: true });
  if (again && !again.busy && (again.filled.length || again.answered)) rolearchPill(again, true);
}

// "Approve & submit". The employer's final button: Submit / Send application / Apply / Finish, never one that signs in,
// creates an account, signs a document or places an order, and only on a page with no Next button left.
var ROLEARCH_NOT_FINAL = /sign in|log ?in|create account|register|sign and|e-?sign|place order|save (as )?draft|cancel|back\b|upload|linkedin|indeed/i;
function rolearchVisible(el) {
  const b = el.getBoundingClientRect();
  return b.width > 0 && b.height > 0 && getComputedStyle(el).visibility !== "hidden";
}
function rolearchButtonText(el) {
  return String(el.textContent || el.value || el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
}
function rolearchFinalButton() {
  const buttons = [...document.querySelectorAll("button, input[type=submit], input[type=button], a[role=button], [role=button]")].filter((b) => rolearchVisible(b) && !b.closest("#rolearch-pill"));
  if (buttons.some((b) => ROLEARCH_NEXT.test(rolearchButtonText(b)) && !ROLEARCH_SUBMIT.test(rolearchButtonText(b)) && !b.closest(ROLEARCH_PAGER))) return null;
  // A bare "Apply" / "Apply now" counts only inside a form: on a job description page it just opens the application.
  const finals = buttons.filter((b) => ROLEARCH_LAST.test(rolearchButtonText(b)) && !ROLEARCH_NOT_FINAL.test(rolearchButtonText(b)) && !b.closest(ROLEARCH_PAGER) && (!/^apply( now)?$/i.test(rolearchButtonText(b)) || b.closest("form")));
  // Prefer the button that belongs to the application form (a page can also have an "Apply" link in its header).
  return finals.find((b) => b.closest("form")) || finals[finals.length - 1] || null;
}

// A robot check someone has to do: a tick box, puzzle or challenge on the screen. Not reCAPTCHA's corner badge or an
// "invisible" widget, which ask nothing. Same rule as ROBOT_JS in the server's employer_accounts.py.
function rolearchCaptcha() {
  return [...document.querySelectorAll("iframe[src*=recaptcha], iframe[src*=hcaptcha], iframe[src*=turnstile], iframe[title*=captcha i], .g-recaptcha, .h-captcha, .cf-turnstile")].some((c) => {
    if (c.closest(".grecaptcha-badge") || c.dataset.size === "invisible" || /size=invisible|frame=checkbox-invisible/.test(c.src || "")) return false;
    const r = c.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom + scrollY > 0 && getComputedStyle(c).visibility !== "hidden";
  });
}

var US_STATES = { AL: "alabama", AK: "alaska", AZ: "arizona", AR: "arkansas", CA: "california", CO: "colorado", CT: "connecticut", DE: "delaware", DC: "district of columbia", FL: "florida", GA: "georgia", HI: "hawaii", ID: "idaho", IL: "illinois", IN: "indiana", IA: "iowa", KS: "kansas", KY: "kentucky", LA: "louisiana", ME: "maine", MD: "maryland", MA: "massachusetts", MI: "michigan", MN: "minnesota", MS: "mississippi", MO: "missouri", MT: "montana", NE: "nebraska", NV: "nevada", NH: "new hampshire", NJ: "new jersey", NM: "new mexico", NY: "new york", NC: "north carolina", ND: "north dakota", OH: "ohio", OK: "oklahoma", OR: "oregon", PA: "pennsylvania", RI: "rhode island", SC: "south carolina", SD: "south dakota", TN: "tennessee", TX: "texas", UT: "utah", VT: "vermont", VA: "virginia", WA: "washington", WV: "west virginia", WI: "wisconsin", WY: "wyoming" };

// Whether a choice on a list means the same as what the member has: every word of one is in the other, and what they
// share says something ("Certified" or "University" alone doesn't). A near miss is left for the member: picking a
// certificate or school they don't have would put something untrue on their application.
function rolearchMeans(value, option) {
  // "Boston University, MA" or "… (BU)": the part before the comma is the name.
  const name = String(value || "").split(/[,(]/)[0].trim();
  if (name && name !== String(value).trim() && rolearchMeans(name, option)) return true;
  const words = (v) => new Set(String(v || "").toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9+#]+/).filter((w) => w && !/^(the|of|and|a|an|in|for|at|inc|llc)$/.test(w)));
  const plain = /^(certified|certification|certificate|certificates|university|college|institute|school|degree|associate|professional|practitioner|specialist|other|management|business|general)$/;
  const A = words(value);
  const B = words(option);
  if (!A.size || !B.size) return false;
  const [few, many] = A.size <= B.size ? [A, B] : [B, A];
  if (![...few].every((w) => many.has(w))) return false;
  const telling = [...few].filter((w) => !plain.test(w)).length;
  // All of the member's words are in the choice; or the choice is a shorter name for it, with at least two telling words.
  return few === A || A.size === B.size ? telling > 0 : telling > 1;
}

// A date the way the box wants it: "2024-06" for a month box, "2024-06-01" for a date box; "" if it isn't a date.
function rolearchDate(type, value) {
  const v = String(value || "").trim();
  const m = /^(\d{4})-(\d{1,2})(?:-(\d{1,2}))?$/.exec(v);
  const us = /^(\d{1,2})\/(?:(\d{1,2})\/)?(\d{4})$/.exec(v);
  const d = m ? [m[1], m[2], m[3]] : us ? [us[3], us[1], us[2]] : null;
  if (!d || Number(d[1]) < 1 || Number(d[1]) > 12) return "";
  const month = `${d[0]}-${d[1].padStart(2, "0")}`;
  return type === "month" ? month : d[2] ? `${month}-${d[2].padStart(2, "0")}` : "";
}

// The choice made in a searchable drop-down (react-select, Workday). Its text box stays empty after choosing: the choice is
// shown beside it, inside the drop-down's own frame ("control").
function rolearchChosen(el) {
  const shown = "[class*=single-value], [class*=singleValue], [class*=multi-value], [class*=multiValue], [data-automation-id=selectedItem]";
  const control = el.closest("[class*=select__control], [class*=Select__control], [class*=Select-control]");
  const box = control || el.closest("[class*=select], [class*=Select], [data-automation-id]") || el.parentElement;
  return Boolean(box && box.querySelector(shown));
}

// What still stops the application from going: an empty required question, a CAPTCHA, a sign-in box, an error.
function rolearchBlockers() {
  const out = [];
  if ([...document.querySelectorAll("input[type=password]")].some(rolearchVisible)) out.push("a sign-in box is showing");
  if (rolearchCaptcha()) out.push("there's a robot check (CAPTCHA) to finish yourself");
  const empty = [];
  for (const el of document.querySelectorAll("input, textarea, select")) {
    if (!rolearchVisible(el) || el.disabled) continue;
    const type = (el.type || "").toLowerCase();
    if (["hidden", "submit", "button", "image", "reset", "search", "password"].includes(type)) continue;
    if (!(el.required || el.getAttribute("aria-required") === "true")) continue;
    const blank = type === "radio" || type === "checkbox" ? !(el.name ? document.querySelector(`input[name="${CSS.escape(el.name)}"]:checked`) : el.checked) : type === "file" ? !(el.files && el.files.length) && !el.closest("[class*=file i], [class*=upload i]")?.querySelector("[class*=name i], a") : !String(el.value || "").trim();
    // A drop-down with a choice made isn't empty, and the unseen box behind an unanswered one isn't a second question.
    if (el.getAttribute("role") === "combobox" ? rolearchChosen(el) : el.getAttribute("aria-hidden") === "true" && el.tabIndex === -1) continue;
    if (blank) empty.push(el);
  }
  if (empty.length) {
    out.push(`${empty.length} required ${empty.length === 1 ? "question is" : "questions are"} still empty`);
    empty.forEach((el) => (el.style.outline = "2px solid #3b82f6"));
    empty[0].scrollIntoView({ block: "center", behavior: "smooth" });
  }
  const errors = [...document.querySelectorAll("[aria-invalid=true], [role=alert]")].filter((e) => rolearchVisible(e) && (e.getAttribute("aria-invalid") === "true" || (e.textContent || "").trim()));
  if (errors.length) out.push("the page shows something to fix");
  return out;
}

function rolearchOfferSubmit(r) {
  const W = window;
  if (W.__rolearchStopped || W.__rolearchSubmitting || !document.body) return;
  const final = rolearchFinalButton();
  if (!final) return;
  rolearchPill({ filled: [], left: [], only: true }, true, `Last page. Check every answer, then approve: Rolearch presses “${rolearchButtonText(final).slice(0, 30)}” for you, once.`);
  const box = document.getElementById("rolearch-pill");
  if (!box) return;
  const go = document.createElement("button");
  go.type = "button";
  go.textContent = "Approve & submit";
  Object.assign(go.style, { marginTop: "10px", padding: "8px 14px", border: "0", borderRadius: "999px", background: "#e0a35b", color: "#0e1f2f", font: "600 13px system-ui, -apple-system, Segoe UI, sans-serif", cursor: "pointer" });
  const or = Object.assign(document.createElement("div"), { textContent: "Or press the employer’s button yourself.", style: "opacity:.7;margin-top:6px;font-size:12px" });
  go.addEventListener("click", () => rolearchApproveSubmit(r));
  box.append(go, or);
}

async function rolearchApproveSubmit(r) {
  const W = window;
  if (W.__rolearchSubmitting) return;
  const say = (note) => rolearchPill({ filled: [], left: [], only: true }, true, note);
  const blockers = rolearchBlockers();
  if (blockers.length) {
    say(`Not sent: ${blockers.join(", ")}. Fix that on the page, then click Approve & submit again.`);
    const box = document.getElementById("rolearch-pill");
    const again = document.createElement("button");
    again.type = "button";
    again.textContent = "Approve & submit";
    Object.assign(again.style, { marginTop: "10px", padding: "8px 14px", border: "0", borderRadius: "999px", background: "#e0a35b", color: "#0e1f2f", font: "600 13px system-ui, -apple-system, Segoe UI, sans-serif", cursor: "pointer" });
    again.addEventListener("click", () => rolearchApproveSubmit(r));
    box && box.append(again);
    return;
  }
  const final = rolearchFinalButton();
  if (!final || final.disabled || final.getAttribute("aria-disabled") === "true") return say("The Submit button isn’t ready yet. Check the page, then press it yourself.");
  W.__rolearchSubmitting = true;
  say("Submitting…");
  final.click(); // the employer's own button, pressed once because the member approved it
  await rolearchSleep(6000);
  W.__rolearchSubmitting = false;
  if (!document.body) return;
  if (ROLEARCH_THANKS.test(document.body.innerText || "")) {
    if (!W.__rolearchSentDone) say("Sent. The employer confirmed your application.");
    return;
  }
  if (rolearchBlockers().length) return say("The employer’s page shows something to fix. Fix it, then press Submit on the page yourself.");
  say("Pressed Submit. Check the employer’s page for their confirmation.");
}

// The member sent the application: the employer's page says thanks, or it moved on right after they pressed Submit.
var ROLEARCH_THANKS = /thank(s| you) for (applying|your application|your interest in)|application (has been |was )?(submitted|received|sent|complete)|we('ve| have) received your application|successfully (submitted|applied)|you('ve| have) (successfully )?applied/i;
function rolearchWatchSent(pick) {
  const W = window;
  if (W.__rolearchSentWatch || !document.body) return;
  W.__rolearchSentWatch = true;
  const already = ROLEARCH_THANKS.test(document.body.innerText || "");
  let submitAt = 0;
  const tell = () => {
    if (W.__rolearchSentDone) return;
    W.__rolearchSentDone = true;
    try {
      chrome.runtime.sendMessage({ type: "rolearch-sent", pick }, (r) => {
        if (r && r.ok && document.body) rolearchPill({ filled: [], left: [], only: true }, true, "Marked as applied in your Rolearch tracker. Auto Apply reminds you to follow up in a week.");
      });
    } catch {
      /* the extension was reloaded */
    }
  };
  const isSubmit = (el) => {
    const b = el && el.closest && el.closest("button, input[type=submit], [role=button]");
    return b && ROLEARCH_LAST.test(String(b.textContent || b.value || b.getAttribute("aria-label") || "").trim());
  };
  document.addEventListener("click", (e) => isSubmit(e.target) && (submitAt = Date.now()), true);
  document.addEventListener("submit", () => (submitAt = Date.now()), true);
  let timer = 0;
  new MutationObserver(() => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!W.__rolearchSentDone && !already && submitAt && ROLEARCH_THANKS.test(document.body.innerText || "")) tell();
    }, 800);
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  // The page moved on within 20 seconds of Submit, with no error showing: the employer took it.
  addEventListener("pagehide", () => {
    if (submitAt && Date.now() - submitAt < 20000 && !document.querySelector("[aria-invalid=true], .error:not(:empty), [role=alert]:not(:empty)")) tell();
  });
}

async function rolearchFillOnce(data, opts) {
  const f = data.fields;
  const filled = [];
  const left = [];
  const touched = new Set();
  const sleep = rolearchSleep;
  const clean = (s) =>
    String(s || "")
      .replace(/\s+/g, " ")
      .replace(/[*✱]/g, "")
      .trim();

  // A form inside a frame from another site: the popup asks the member to allow that site, then fills inside it.
  const frames = [...document.querySelectorAll("iframe")].filter((x) =>
    /greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs|smartrecruiters|icims|jobvite|workable|bamboohr|recruitee|breezy|jazzhr|teamtailor|personio|rippling|paylocity|ultipro|ukg|taleo|successfactors|dayforce|adp\.com/i.test(x.src || ""),
  );

  // Only an application form gets filled: a page with a contact or resume field, a Workday step, a long-answer box, or a
  // Next or Submit-application button (or a later page Rolearch moved on to). A job list's filters or a search box are not.
  const shown = (el) => {
    const b = el.getBoundingClientRect();
    return (b.width > 0 && b.height > 0) || el.type === "file";
  };
  const applying =
    window.__rolearchPages > 0 ||
    [...document.querySelectorAll("input[type=email], input[type=tel], input[type=file], input[autocomplete*=name], input[autocomplete=email], textarea, [data-automation-id] input")].some(shown) ||
    [...document.querySelectorAll("button, input[type=submit], input[type=button], [role=button]")].some((b) => {
      const t = String(b.textContent || b.value || b.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
      // A bare "Apply" doesn't count: job lists have those next to every job.
      if (b.closest(ROLEARCH_PAGER)) return false; // a list's "Next page"
      return shown(b) && (ROLEARCH_NEXT.test(t) || (ROLEARCH_LAST.test(t) && !/^apply( now)?$/i.test(t)));
    });
  if (!applying) return { filled: [], answered: 0, left: [], aiError: "", framed: frames.length ? frames[0].src : "", noForm: !frames.length, workday: /myworkdayjobs|workday/i.test(location.hostname), top: window === window.top };

  function labelOf(el) {
    const bits = [];
    if (el.getAttribute("aria-label")) bits.push(el.getAttribute("aria-label"));
    const by = el.getAttribute("aria-labelledby");
    if (by) for (const id of by.split(/\s+/)) bits.push(document.getElementById(id)?.textContent || "");
    if (el.labels) for (const l of el.labels) bits.push(l.textContent);
    // Workday names its dropdowns "Select One Required": that's the button, not the question. Filler like that
    // doesn't count as a label, so the question text around the field is used instead.
    const FILLER = /\b(select one|select|choose one|choose|please select|required|optional|search|none selected)\b|[*:|]/gi;
    if (bits.join(" ").replace(FILLER, "").replace(/[^a-z]/gi, "").length < 4) {
      bits.length = 0;
      const q = questionOf(el);
      if (q) bits.push(q);
    }
    if (!bits.join("").trim()) {
      const box = el.closest("fieldset, [role=group], [role=radiogroup], .field, .application-question, .form-group, [data-automation-id^=formField], li, .question");
      const lead = box && box.querySelector("legend, label, .application-label, [data-automation-id=richText], h3, h4, p");
      if (lead && !lead.contains(el)) bits.push(lead.textContent);
    }
    bits.push(el.getAttribute("placeholder") || "", el.name || "", el.id || "", el.getAttribute("data-automation-id") || "", el.getAttribute("autocomplete") || "");
    return clean(bits.join(" | "));
  }
  // The question a group of choices answers: the nearest heading-like text above it that isn't the choice itself.
  function questionOf(el) {
    let n = el.parentElement;
    for (let i = 0; i < 6 && n && n !== document.body; i++, n = n.parentElement) {
      // The question's own title, not an option's label (Ashby labels each choice with a separate <label for>).
      const lead = [...n.querySelectorAll(".ashby-application-form-question-title, legend, .application-label, [data-automation-id=richText], label:not(:has(input)):not(:has(button))")].find((l) => {
        const target = l.htmlFor ? document.getElementById(l.htmlFor) : null;
        return !l.contains(el) && !(target && /^(radio|checkbox)$/i.test(target.type || "")) && clean(l.textContent).length > 3;
      });
      if (lead) return clean(lead.textContent);
    }
    return "";
  }
  // Just the human part of a label (not the field's code name), for lists and for Rolearch.
  const shortLabel = (el) => {
    const parts = labelOf(el)
      .split(" | ")
      .filter(Boolean);
    const human = parts.find((p) => / /.test(p) || !/[_\d]/.test(p));
    return (human || parts[0] || "").slice(0, 300);
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return (r.width > 0 || r.height > 0) && s.visibility !== "hidden" && s.display !== "none";
  };
  const ours = (el) => el.dataset.rolearchFilled === "1";
  function mark(el, kind) {
    if (kind === "filled") el.dataset.rolearchFilled = "1";
    const target = el.type === "file" || el.type === "radio" || el.type === "checkbox" ? el.closest("label, div") || el : el;
    target.style.outline = kind === "filled" ? "2px solid #e0a35b" : "2px solid #2c5585";
    target.style.outlineOffset = "2px";
  }
  // Frameworks (React, Vue, Angular) track values themselves: set it the way typing would, then announce it.
  function setValue(el, value) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    el.focus();
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new Event("blur", { bubbles: true }));
  }
  // A real-looking press: some drop-downs open on mousedown, others on click.
  function press(el) {
    for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) el.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, view: window }));
  }
  const key = (el, k) => el.dispatchEvent(new KeyboardEvent("keydown", { key: k, code: k, bubbles: true, cancelable: true }));
  const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();

  // Never: passwords, CAPTCHAs, signatures, government IDs, legal statements and consent. The member does these.
  const HARD =
    /password|captcha|signature|sign your name|e-?sign|\bssn\b|social security|national id|passport number|driver'?s licen[cs]e number|i certify|i acknowledge|i agree|i consent|i understand|i attest|terms (of|and)|privacy (policy|notice)|consent to/i;
  // Not by fixed rules (Rolearch answers these from the member's saved answers instead).
  const NOT_FIXED = /salary|compensation|pay expectation|desired pay|gender|sex\b|race\b|ethnic|hispanic|veteran|disabilit|pronoun|orientation|transgender|date of birth|birthday/i;
  const yesNo = (v) => (v === "yes" ? /^\s*yes\b/i : v === "no" ? /^\s*no\b/i : null);
  // Which fixed answer a question wants, from its label. Order matters: the more specific rules come first.
  // The nearest heading above a field, for boxes whose own label says little ("Upload a file").
  function sectionOf(el) {
    let n = el;
    for (let i = 0; i < 8 && n; i++) {
      n = n.parentElement;
      const h = n && n.querySelector("h1, h2, h3, h4, legend, [role=heading]");
      if (h) return clean(h.textContent).toLowerCase();
    }
    return "";
  }
  function answerFor(label, el) {
    const l = label.toLowerCase();
    if (HARD.test(l) || NOT_FIXED.test(l)) return null;
    if (/sponsor/.test(l)) return { kind: "choice", value: f.sponsorship, name: "Visa sponsorship" };
    if (/authori[sz]ed to work|legally (authori[sz]ed|eligible|able)|eligib\w* to work|right to work|work authori[sz]ation/.test(l)) return { kind: "choice", value: f.workAuth, name: "Work authorization" };
    if (el && el.type === "file") {
      if (/cover/.test(l)) return { kind: "file", file: data.coverLetterFile, name: "Cover letter file" };
      if (/resume|résumé|cv\b|curriculum/.test(l)) return { kind: "file", file: data.resume, name: "Resume" };
      // "Upload a file" under a "Resume/CV" heading (Workday): the heading says what the box is for.
      const head = sectionOf(el);
      if (/cover/.test(head)) return { kind: "file", file: data.coverLetterFile, name: "Cover letter file" };
      if (/resume|résumé|\bcv\b|curriculum/.test(head)) return { kind: "file", file: data.resume, name: "Resume" };
      return null;
    }
    if (/cover letter|coverletter/.test(l)) return { kind: "text", value: f.coverLetter, name: "Cover letter", long: true };
    if (/linkedin/.test(l)) return { kind: "text", value: f.linkedin, name: "LinkedIn" };
    if (/github/.test(l)) return null;
    if (/website|portfolio|personal (site|url)|other (link|url|website)|\burl\b/.test(l)) return { kind: "text", value: f.website, name: "Website" };
    if (/e-?mail/.test(l)) return { kind: "text", value: f.email, name: "Email" };
    if (/phone type|device type|country code|extension/.test(l)) return null;
    if (/phone|mobile|cell/.test(l)) return { kind: "text", value: f.phone, name: "Phone" };
    if (/preferred|middle|nick/.test(l)) return null;
    if (/first[\s_-]?name|given[\s_-]?name|firstname|legalname.*first/.test(l)) return { kind: "text", value: f.firstName, name: "First name" };
    if (/last[\s_-]?name|family[\s_-]?name|surname|lastname|legalname.*last/.test(l)) return { kind: "text", value: f.lastName, name: "Last name" };
    if (/full[\s_-]?name|^name\b|\byour name\b|_systemfield_name|\| name \||^name$/.test(l)) return { kind: "text", value: f.fullName, name: "Full name" };
    // "Start date" of a past job or school is not when the member can start this one.
    if (/start date/.test(l) && el && (/^(month|date)$/.test(el.type || "") || /experience|employment|education|work history/.test(sectionOf(el)))) return null;
    if (/start date|available to start|earliest (start|date)|availability|notice period/.test(l)) return { kind: "text", value: f.startDate, name: "Start date" };
    if (/address line ?2|addressline2|apartment|suite|\bapt\b/.test(l)) return null;
    if (/address line|addressline1|street|^address$|\| address \|/.test(l) && !/e-?mail|web|ip address/.test(l)) return f.street ? { kind: "text", value: f.street, name: "Street address" } : null;
    if (/postal|zip/.test(l)) return f.postalCode ? { kind: "text", value: f.postalCode, name: "ZIP code" } : null;
    if (/^city\b|\| city\b|addresssection_city/.test(l) && !/location/.test(l)) return { kind: "text", value: f.location.split(",")[0].trim(), name: "City" };
    if (/current location|^location|\blocation\b|city|where (are you|do you) (based|live)/.test(l)) return { kind: "text", value: f.location, name: "Location" };
    return null;
  }
  const SKIP_TYPES = ["hidden", "submit", "button", "image", "reset", "password", "search"];
  const isCombo = (el) => el.getAttribute("role") === "combobox" || (el.tagName === "BUTTON" && el.getAttribute("aria-haspopup") === "listbox");
  const placeholderOption = (o) => !o.value || /^(select|choose|please|--|—|none selected)/i.test(clean(o.textContent));
  const emptySelect = (el) => !el.value || placeholderOption(el.options[el.selectedIndex] || { value: "", textContent: "" });

  // ---- 1. Fixed rules: text boxes, text areas, drop-downs and files.
  // Some forms (Ashby) have an optional "Autofill from resume" box besides the real Resume box. A file put there makes the
  // site read it and rewrite the whole form while it is being filled, so it is left alone when there is a real one.
  const autofillBox = (el) => {
    for (let n = el, i = 0; n && n !== document.body && i < 7; n = n.parentElement, i++) {
      if (n.querySelectorAll("input:not([type=hidden]), textarea, select").length > 1) return false;
      if (/auto-?fill/i.test(n.textContent || "")) return true;
    }
    return false;
  };
  const fileBoxes = [...document.querySelectorAll("input[type=file]")];
  const skipFiles = new Set(fileBoxes.some((e) => !autofillBox(e) && /resume|résumé|\bcv\b/i.test(labelOf(e))) ? fileBoxes.filter(autofillBox) : []);
  const inEntry = (el) => /^(workexperience|education|certifications?|languages?)-\d/i.test(el.id || "");
  for (const el of document.querySelectorAll("input, textarea, select")) {
    if (!visible(el) && el.type !== "file") continue;
    if (inEntry(el)) continue; // a work or school entry: filled from that entry below, not from the member's own details
    if (el.disabled || el.readOnly || isCombo(el)) continue;
    const type = (el.type || "").toLowerCase();
    if (SKIP_TYPES.includes(type) || type === "radio" || type === "checkbox") continue;
    const label = labelOf(el);
    const a = answerFor(label, el);
    if (!a) continue;
    if (a.kind === "file") {
      if (skipFiles.has(el)) continue;
      if (!a.file || (el.files?.length && !ours(el))) continue;
      try {
        const bytes = Uint8Array.from(atob(a.file.base64), (c) => c.charCodeAt(0));
        const dt = new DataTransfer();
        dt.items.add(new File([bytes], a.file.name, { type: a.file.type }));
        el.files = dt.files;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        // Some upload areas (Workday) only take a file dropped on them: if the name doesn't show up, drop it there.
        const zone = el.closest("[data-automation-id*=drop i], [class*=drop i], [data-automation-id=attachments-FileUpload]") || el.parentElement;
        await sleep(1500);
        if (zone && !zone.textContent.includes(a.file.name.slice(0, 20))) {
          const again = new DataTransfer();
          again.items.add(new File([bytes], a.file.name, { type: a.file.type }));
          for (const t of ["dragenter", "dragover", "drop"]) zone.dispatchEvent(new DragEvent(t, { bubbles: true, cancelable: true, dataTransfer: again }));
          await sleep(1500);
        }
        filled.push(`${a.name} (${a.file.name})`);
        mark(el, "filled");
        touched.add(el);
      } catch {
        /* some sites only accept a file picked by hand */
      }
      continue;
    }
    // Never overwrite what the member typed.
    if (el.tagName === "SELECT" ? !emptySelect(el) && !ours(el) : el.value && el.value.trim() && !ours(el)) continue;
    if (a.kind === "choice") {
      const want = yesNo(a.value);
      if (!want || el.tagName !== "SELECT") continue;
      const opt = [...el.options].find((o) => want.test(o.textContent));
      if (!opt) continue;
      setValue(el, opt.value);
      filled.push(a.name);
      mark(el, "filled");
      touched.add(el);
      continue;
    }
    if (!a.value || el.tagName === "SELECT") continue;
    if (a.long && el.tagName !== "TEXTAREA") continue;
    setValue(el, a.value);
    filled.push(a.name);
    mark(el, "filled");
    touched.add(el);
  }

  // Yes/No questions shown as radio buttons or as buttons (Ashby, Workday).
  const asked = new Set();
  for (const el of document.querySelectorAll("input[type=radio], [role=radio], button")) {
    if (!visible(el)) continue;
    const text = clean(el.labels?.[0]?.textContent || el.getAttribute("aria-label") || el.textContent || el.value);
    if (!/^(yes|no)\b/i.test(text)) continue;
    const q = questionOf(el);
    const a = answerFor(q, null);
    if (!a || a.kind !== "choice" || asked.has(q)) continue;
    const want = yesNo(a.value);
    if (!want || !want.test(text)) continue;
    if (el.tagName === "BUTTON" && el.type === "submit") continue;
    asked.add(q);
    if (!(el.checked || el.getAttribute("aria-checked") === "true" || el.getAttribute("aria-pressed") === "true")) el.click();
    filled.push(a.name);
    mark(el, "filled");
    touched.add(el);
    // The other choices of the same question count as handled.
    const group = el.name ? document.querySelectorAll(`input[name="${CSS.escape(el.name)}"]`) : el.parentElement ? el.parentElement.children : [];
    for (const g of group) touched.add(g);
  }

  // ---- 1b. Work history, schools and certifications (Workday's "My Experience" and forms like it): sections with an
  // "Add" button get one entry per item on the resume, filled from it. Entries already there are counted, so nothing is
  // added twice, and never more than the resume has.
  if (data.history && (data.history.jobs.length || data.history.schools.length || data.history.certs.length)) {
    try {
      await fillHistory();
    } catch (e) {
      // Never let this part stop the rest of the form.
      console.error("Rolearch: work history", e);
      window.__rolearchHistoryError = String((e && e.stack) || e).slice(0, 300);
    }
  }

  async function fillHistory() {
    const W = window;
    W.__rolearchAdded = W.__rolearchAdded || {};
    const typeIn = (el, value) => {
      // Typing the way a person would: some boxes (Workday's dates) only take real input events.
      el.focus();
      if (el.select) el.select();
      if (document.execCommand) document.execCommand("insertText", false, value);
      // Then the same full set of signals as every other box (input, change, blur): Workday keeps its own copy of
      // each value and only takes it on those.
      setValue(el, value);
      el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    };
    const keyOf = (el) => `${el.getAttribute("name") || ""} ${el.id || ""} ${el.getAttribute("data-automation-id") || ""} ${el.closest("[data-automation-id^=formField]")?.getAttribute("data-automation-id") || ""}`.toLowerCase();
    const textOf = (el) => `${keyOf(el)} | ${clean(labelOf(el)).toLowerCase()}`;
    const fields = (root) => [...root.querySelectorAll("input, textarea, button[aria-haspopup=listbox], [role=combobox]")].filter((e) => visible(e) || e.type === "checkbox");
    const find = (els, re, not) => els.find((e) => re.test(textOf(e)) && !(not && not.test(textOf(e))) && !touched.has(e));
    const wrapOf = (el) => el.closest("[data-automation-id^=formField]");
    const isPrompt = (el) =>
      el.tagName === "INPUT" &&
      Boolean(
        el.getAttribute("role") === "combobox" ||
          el.getAttribute("aria-haspopup") ||
          el.getAttribute("aria-autocomplete") ||
          /searchbox|prompt|multiselect/i.test(el.getAttribute("data-automation-id") || "") ||
          el.closest("[data-automation-id*=multiselect i], [data-automation-id*=prompt i], [data-uxi-widget-type=selectinput], [data-uxi-widget-type=multiselect]") ||
          wrapOf(el)?.querySelector("[data-automation-id*=prompt i], [data-automation-id*=multiselect i], [data-uxi-widget-type=selectinput], [data-uxi-widget-type=multiselect]"),
      );
    // A search list counts only once an option is picked (shown as a pill), not while text just sits in the box.
    const picked = (el) => Boolean((wrapOf(el) || el.parentElement)?.querySelector("[data-automation-id=selectedItem], [data-automation-id*=selectedItem i]:not([data-automation-id*=list i])"));
    const ym = (v) => {
      const m = /^(\d{4})(?:-(\d{2}))?/.exec(v || "");
      return m ? { y: m[1], m: m[2] || "" } : null;
    };
    const near = (a, b) => same(a, b) || rolearchMeans(a, b);
    const options = () => [...document.querySelectorAll("[role=option], [data-automation-id=promptOption], [data-automation-id=promptLeafNode]")].filter(visible);
    // A search box with a list (Workday "prompts"): type, then take the matching result, else "Other", else nothing.
    async function promptPick(el, value) {
      typeIn(el, value.slice(0, 60));
      key(el, "Enter");
      await sleep(2000);
      const opts = options();
      const o = opts.find((x) => same(x.textContent, value)) || opts.find((x) => near(value, x.textContent)) || opts.find((x) => /^other$/i.test(clean(x.textContent)));
      if (!o) {
        key(el, "Escape");
        setValue(el, "");
        return false;
      }
      press(o);
      await sleep(400);
      return true;
    }
    async function listPick(el, test) {
      const opts = await openList(el);
      const o = opts.find((x) => test(clean(x.textContent)));
      if (!o) {
        await closeList(el);
        return false;
      }
      press(o);
      await sleep(300);
      return true;
    }
    const degreeTest = (d) => {
      const s = d.toLowerCase();
      const re = /ph\.?d|doctor/.test(s) ? /doctor|ph\.?d/i : /master|\bm\.?s\b|\bm\.?a\b|mba|m\.?eng|m\.?tech|msc/.test(s) ? /master/i : /bachelor|\bb\.?s\b|\bb\.?a\b|bsc|b\.?e\b|b\.?tech|b\.?eng/.test(s) ? /bachelor/i : /associate/.test(s) ? /associate/i : /high school|diploma|ged/.test(s) ? /high school|diploma|ged/i : /certificate|bootcamp/.test(s) ? /certificate|certification/i : null;
      return (t) => (re ? re.test(t) : near(d, t));
    };
    // Workday's month and year boxes only take keystrokes (each digit key), not a value set on them: press the digits,
    // and set the value only if the box still shows something else.
    async function typeDigits(el, digits) {
      el.focus();
      el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      for (const ch of String(digits)) {
        const code = ch.charCodeAt(0);
        const opts = { key: ch, code: `Digit${ch}`, keyCode: code, which: code, charCode: code, bubbles: true, cancelable: true };
        const down = el.dispatchEvent(new KeyboardEvent("keydown", opts));
        el.dispatchEvent(new KeyboardEvent("keypress", opts));
        if (down && document.execCommand) document.execCommand("insertText", false, ch); // not handled by the page: type it
        el.dispatchEvent(new KeyboardEvent("keyup", opts));
        await sleep(60);
      }
      if (String(el.value).replace(/^0+/, "") !== String(digits).replace(/^0+/, "")) setValue(el, digits);
      el.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
      await sleep(120);
    }
    async function setDate(els, which, v) {
      const d = ym(v);
      if (!d) return false;
      const parts = els.filter((e) => /datesection/.test(keyOf(e)));
      const wraps = [...new Set(parts.map((e) => wrapOf(e) || e.parentElement))];
      const re = which === "to" ? /end|expir|to\b|last|graduat/i : /start|issue|from|first|begin/i;
      const w = wraps.find((x) => re.test(x.getAttribute("data-automation-id") || "") || re.test(clean(labelOf(x.querySelector("input")) || ""))) || wraps[which === "to" ? 1 : 0];
      if (w) {
        const m = w.querySelector("[data-automation-id*=dateSectionMonth i]");
        const day = w.querySelector("[data-automation-id*=dateSectionDay i]");
        const y = w.querySelector("[data-automation-id*=dateSectionYear i]");
        const full = (e) => !e || String(e.value || "").trim();
        if (full(m) && full(day) && y && full(y)) return false; // already set
        if (m) await typeDigits(m, d.m || "01");
        if (day) await typeDigits(day, "01");
        if (y) await typeDigits(y, d.y);
        [m, day, y].forEach((e) => e && touched.add(e));
        return true;
      }
      const single = find(els, which === "to" ? /end ?date|to date|enddate|date to/ : /start ?date|from date|startdate|date from/);
      if (single && single.tagName === "INPUT" && !String(single.value || "").trim()) {
        typeIn(single, `${d.m || "01"}/${d.y}`);
        touched.add(single);
        return true;
      }
      return false;
    }
    const SECTIONS = [
      { key: "jobs", head: /^work experience|^experience|^employment( history)?|^work history/i, items: data.history.jobs, count: /jobtitle|job title/ },
      { key: "schools", head: /^education/i, items: data.history.schools, count: /school|university|institution/ },
      { key: "certs", head: /^certifications?|^licenses/i, items: data.history.certs, count: /certification(?!number)|certificate name/ },
    ];
    for (const sec of SECTIONS) {
      if (!sec.items.length) continue;
      const heading = [...document.querySelectorAll("h1, h2, h3, h4, legend, [role=heading]")].find((h) => visible(h) && sec.head.test(clean(h.textContent)));
      if (!heading) continue;
      let box = heading;
      for (let i = 0; i < 6 && box && !box.querySelector("button"); i++) box = box.parentElement;
      if (!box) continue;
      const addButton = () => [...box.querySelectorAll("button")].filter(visible).find((b) => /^add( another)?$/i.test(clean(b.textContent)));
      const sid = `${location.pathname}|${sec.key}`;
      const anchors = fields(box).filter((e) => sec.count.test(textOf(e)) && !/number|id\b/.test(textOf(e)));
      // The entry an anchor field (its job title, school…) belongs to: the largest block around it holding no other entry.
      const panelOf = (a) => {
        let n = a;
        while (n.parentElement && n.parentElement !== box && anchors.filter((x) => n.parentElement.contains(x)).length === 1) n = n.parentElement;
        return n;
      };
      for (let n = 0; n < sec.items.length; n++) {
        let els;
        if (n < anchors.length) {
          // Already there (added earlier, or by Workday itself): fill only what's still empty in it.
          els = fields(panelOf(anchors[n]));
        } else {
          if (n < (W.__rolearchAdded[sid] || 0)) break; // added before and gone: the member removed it
          const add = addButton();
          if (!add) break;
          const before = new Set(fields(box));
          add.scrollIntoView({ block: "center" });
          press(add);
          await sleep(1500);
          els = fields(box).filter((e) => !before.has(e));
          W.__rolearchAdded[sid] = n + 1;
          if (!els.length) break;
        }
        const it = sec.items[n];
        const put = async (re, value, not) => {
          const el = value && find(els, re, not);
          if (!el) return false;
          const has = isPrompt(el) ? picked(el) : el.tagName === "INPUT" || el.tagName === "TEXTAREA" ? String(el.value || "").trim() : !/^(select|choose|please|--|—|$)/i.test(clean(el.textContent));
          if (has) {
            touched.add(el); // already answered: never overwrite
            return false;
          }
          if (el.tagName === "BUTTON" || (el.getAttribute("role") === "combobox" && el.tagName !== "INPUT")) {
            if (!(await listPick(el, (t) => near(value, t)))) return false;
          } else if (isPrompt(el)) {
            if (!(await promptPick(el, value))) return false;
          } else typeIn(el, value);
          mark(el, "filled");
          touched.add(el);
          return true;
        };
        if (sec.key === "jobs") {
          await put(/jobtitle|job title|position|title/, it.title);
          await put(/company|employer|organi[sz]ation/, it.company);
          await put(/location|city/, it.location);
          const cur = els.find((e) => e.type === "checkbox" && /current|presently|still work/.test(textOf(e)));
          if (it.current && cur && !cur.checked) {
            press(cur);
            await sleep(400);
          }
          await setDate(els, "from", it.from);
          if (!it.current) await setDate(els, "to", it.to);
          await put(/roledescription|description|responsibilit|duties/, it.description);
          filled.push(`Work experience: ${it.title} at ${it.company}`.slice(0, 80));
        } else if (sec.key === "schools") {
          await put(/schoolname|school|university|institution|college/, it.school);
          const deg = find(els, /degree|qualification/, /field|major/);
          if (deg && it.degree) {
            const ok = deg.tagName === "BUTTON" || deg.getAttribute("role") === "combobox" ? await listPick(deg, degreeTest(it.degree)) : isPrompt(deg) ? await promptPick(deg, it.degree) : (typeIn(deg, it.degree), true);
            if (ok) {
              mark(deg, "filled");
              touched.add(deg);
            }
          }
          await put(/fieldofstudy|field of study|major|discipline/, it.field);
          await setDate(els, "from", it.from);
          await setDate(els, "to", it.to);
          filled.push(`Education: ${it.school}`.slice(0, 80));
        } else {
          await put(/certification|certificate|license|name/, it.name, /number|id\b|issuer|authority/);
          await put(/certificationnumber|number|credential id|license number/, it.id);
          await put(/issuer|issuing|authority|organi[sz]ation/, it.issuer);
          await setDate(els, "from", it.issued);
          if (it.expires) await setDate(els, "to", it.expires);
          filled.push(`Certification: ${it.name}`.slice(0, 80));
        }
      }
    }
    // Workday's "Type to Add Skills": the resume's main skills, if none are there yet.
    const skillBox = [...document.querySelectorAll("input")].find((e) => visible(e) && /skill/.test(textOf(e)) && isPrompt(e) && !touched.has(e));
    const sbox = skillBox && skillBox.closest("[data-automation-id^=formField], fieldset, section, div");
    if (skillBox && data.history.skills.length && !picked(skillBox) && !sbox?.querySelector("[class*=pill i], [class*=chip i]")) {
      let added = 0;
      for (const sk of data.history.skills.slice(0, 8)) if (await promptPick(skillBox, sk)) added++;
      if (added) {
        filled.push(`Skills (${added})`);
        mark(skillBox, "filled");
        touched.add(skillBox);
      }
    }
  }

  // A page that redraws itself after an upload can empty boxes filled above, or swap them for new ones: fill those again.
  for (const el of document.querySelectorAll("input, textarea")) {
    if (!visible(el) || inEntry(el) || el.disabled || el.readOnly || isCombo(el)) continue;
    const type = (el.type || "").toLowerCase();
    if (SKIP_TYPES.includes(type) || ["radio", "checkbox", "file"].includes(type) || String(el.value || "").trim()) continue;
    const a = answerFor(labelOf(el), el);
    if (!a || a.kind !== "text" || !a.value || (a.long && el.tagName !== "TEXTAREA")) continue;
    setValue(el, a.value);
    if (!filled.includes(a.name)) filled.push(a.name);
    mark(el, "filled");
    touched.add(el);
  }

  // ---- 2. Every other question: collected with its choices, answered by Rolearch, then filled in.
  const questions = [];
  const apply = new Map();
  let n = 0;
  const done = window.__rolearchAsked;
  const add = (label, kind, options, required, fn, els) => {
    label = clean(label).slice(0, 400);
    if (label.length < 2 || HARD.test(label)) return;
    const k = `${kind}:${label}`;
    if (done.has(k)) return; // asked before on this page: what's still empty is the member's
    const id = `q${++n}`;
    questions.push({ id, label, kind, options: options.map((o) => clean(o)).filter(Boolean).slice(0, 80), required });
    apply.set(id, { fn, els, key: k, label });
  };
  // The unseen box some drop-downs (react-select, Greenhouse) keep behind them to say "required": not a question.
  // Nor are trap boxes ("honeypot", Workday's "beecatcher"): people never see them, so they stay empty.
  const helper = (el) => (el.tagName === "INPUT" && el.getAttribute("aria-hidden") === "true" && el.tabIndex === -1) || /honey-?pot|beecatcher/i.test(`${el.name || ""} ${el.id} ${el.getAttribute("data-automation-id") || ""}`);
  const requiredOf = (el) => el.required || el.getAttribute("aria-required") === "true" || /\*|required/i.test(el.labels?.[0]?.textContent || "");

  // Text boxes, text areas, number and date boxes, and ordinary drop-downs.
  for (const el of document.querySelectorAll("input, textarea, select")) {
    if (touched.has(el) || !visible(el) || el.disabled || el.readOnly || isCombo(el) || helper(el)) continue;
    const type = (el.type || "text").toLowerCase();
    if (SKIP_TYPES.includes(type) || ["radio", "checkbox", "file", "email", "tel"].includes(type)) continue;
    if (el.tagName === "SELECT" ? !emptySelect(el) : String(el.value || "").trim()) continue;
    const label = shortLabel(el);
    if (el.tagName === "SELECT") {
      const options = [...el.options].filter((o) => !placeholderOption(o));
      if (!options.length) continue;
      add(
        label,
        el.multiple ? "multi" : "choice",
        options.map((o) => o.textContent),
        requiredOf(el),
        (a) => {
          const pickOne = (v) => options.find((o) => same(o.textContent, v));
          if (el.multiple) {
            for (const v of a.values) {
              const o = pickOne(v);
              if (o) o.selected = true;
            }
            el.dispatchEvent(new Event("change", { bubbles: true }));
            return a.values.length > 0;
          }
          const o = pickOne(a.value);
          if (!o) return false;
          setValue(el, o.value);
          return true;
        },
        [el],
      );
      continue;
    }
    const kind = el.tagName === "TEXTAREA" ? "long" : type === "number" ? "number" : type === "date" || type === "month" ? "date" : "text";
    add(
      label,
      kind,
      [],
      requiredOf(el),
      (a) => {
        if (!a.value) return false;
        if (type === "date" || type === "month") {
          const d = rolearchDate(type, a.value);
          if (d) setValue(el, d);
          return Boolean(d);
        }
        setValue(el, a.value);
        return true;
      },
      [el],
    );
  }

  // Writing boxes with their own toolbar (TinyMCE): the text lives in a small page of its own, and the form's real box is hidden.
  for (const frame of document.querySelectorAll("iframe[id$=_ifr]")) {
    const box = document.getElementById(frame.id.slice(0, -4));
    let body = null;
    try {
      body = frame.contentDocument && frame.contentDocument.body;
    } catch {
      /* another site's frame */
    }
    if (!box || !body || !visible(frame) || touched.has(box) || clean(body.textContent)) continue;
    const label = shortLabel(box);
    add(label, "long", [], requiredOf(box) || /\*/.test(box.labels?.[0]?.textContent || ""), (a) => {
      if (!a.value) return false;
      body.replaceChildren(...a.value.split(/\n+/).map((t) => Object.assign(frame.contentDocument.createElement("p"), { textContent: t })));
      body.dispatchEvent(new Event("input", { bubbles: true }));
      box.value = body.innerHTML;
      for (const t of ["input", "change"]) box.dispatchEvent(new Event(t, { bubbles: true }));
      return true;
    }, [box]);
  }

  // Radio groups (by name, or a role=radiogroup) with nothing picked yet.
  const groups = new Map();
  for (const el of document.querySelectorAll("input[type=radio], [role=radio]")) {
    if (touched.has(el) || !(visible(el) || visible(el.closest("label") || el))) continue;
    const g = el.name ? `n:${el.name}` : el.closest("[role=radiogroup]") || el.parentElement?.parentElement;
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(el);
  }
  const choiceText = (e) => clean(e.labels?.[0]?.textContent || e.getAttribute("aria-label") || e.closest("label")?.textContent || e.textContent || e.value);
  for (const els of groups.values()) {
    if (els.some((e) => e.checked || e.getAttribute("aria-checked") === "true")) continue;
    const q = els[0].closest("[role=radiogroup]")?.getAttribute("aria-label") || questionOf(els[0]);
    add(
      q,
      "choice",
      els.map(choiceText),
      els.some((e) => requiredOf(e)),
      (a) => {
        const e = els.find((x) => same(choiceText(x), a.value));
        if (!e) return false;
        e.click();
        return true;
      },
      els,
    );
  }

  // Groups of buttons that act as choices (Ashby's Yes / No) with none pressed.
  const buttonGroups = new Map();
  for (const b of document.querySelectorAll("button[aria-pressed], [role=button][aria-pressed]")) {
    // A toggle button (aria-pressed) is a choice even where the page didn't give it type="button" (Ashby's Yes / No).
    if (!visible(b) || touched.has(b) || b.getAttribute("type") === "submit") continue;
    const g = b.parentElement;
    if (!buttonGroups.has(g)) buttonGroups.set(g, []);
    buttonGroups.get(g).push(b);
  }
  for (const els of buttonGroups.values()) {
    if (els.length < 2 || els.some((e) => e.getAttribute("aria-pressed") === "true")) continue;
    add(
      questionOf(els[0]),
      "choice",
      els.map((e) => clean(e.textContent)),
      true,
      (a) => {
        const e = els.find((x) => same(x.textContent, a.value));
        if (!e) return false;
        e.click();
        return true;
      },
      els,
    );
  }

  // Check-box groups ("Which of these apply?"). A single check box is usually consent: that's the member's.
  const boxes = new Map();
  for (const el of document.querySelectorAll("input[type=checkbox]")) {
    if (!(visible(el) || visible(el.closest("label") || el))) continue;
    const g = el.closest("fieldset, [role=group]") || (el.name ? `n:${el.name}` : null);
    if (!g) continue;
    if (!boxes.has(g)) boxes.set(g, []);
    boxes.get(g).push(el);
  }
  for (const [g, els] of boxes) {
    if (els.length < 2 || els.some((e) => e.checked)) continue;
    const q = typeof g === "string" ? questionOf(els[0]) : clean(g.querySelector("legend, label:not(:has(input))")?.textContent || "") || questionOf(els[0]);
    add(
      q,
      "multi",
      els.map(choiceText),
      false,
      (a) => {
        let any = false;
        for (const e of els)
          if (a.values.some((v) => same(v, choiceText(e)))) {
            e.click();
            any = true;
          }
        return any;
      },
      els,
    );
  }

  // Custom drop-downs (Workday, Greenhouse's new forms, Ashby, react-select): open each one to read its choices.
  async function openList(el) {
    el.scrollIntoView({ block: "center" });
    el.focus();
    press(el);
    if (el.tagName === "INPUT") key(el, "ArrowDown");
    await sleep(400);
    const id = el.getAttribute("aria-controls") || el.getAttribute("aria-owns");
    const list = (id && document.getElementById(id)) || [...document.querySelectorAll("[role=listbox]")].filter(visible).pop();
    return [...(list || document).querySelectorAll("[role=option]")].filter(visible);
  }
  // The choices already showing after typing (pressing the box again would close them); null if none are.
  const shownOptions = (el) => {
    const id = el.getAttribute("aria-controls") || el.getAttribute("aria-owns");
    const list = el.getAttribute("aria-expanded") === "true" && id && document.getElementById(id);
    const opts = list ? [...list.querySelectorAll("[role=option]")].filter(visible) : [];
    return opts.length ? opts : null;
  };
  async function closeList(el) {
    key(el, "Escape");
    await sleep(150);
  }
  const comboEmpty = (el) => {
    if (el.tagName === "INPUT") {
      return !String(el.value || "").trim() && !rolearchChosen(el);
    }
    return /^(select|choose|please|--|—|$)/i.test(clean(el.textContent));
  };
  const comboLabel = (el) => {
    const box = el.closest("[data-automation-id^=formField], .field, fieldset, li, .form-group, .application-question") || el.parentElement;
    return { box, label: clean(shortLabel(el) || box?.querySelector("label, legend")?.textContent || "") };
  };
  for (const el of document.querySelectorAll("button[aria-haspopup=listbox], [role=combobox]")) {
    if (!visible(el) || touched.has(el) || el.disabled || el.getAttribute("aria-disabled") === "true") continue;
    if (el.tagName === "SELECT" || !comboEmpty(el)) continue;
    const { box, label } = comboLabel(el);
    if (label.length < 2 || HARD.test(label) || done.has(`choice:${label}`) || done.has(`text:${label}`)) continue;
    const options = (await openList(el)).map((o) => clean(o.textContent)).filter(Boolean);
    await closeList(el);
    const required = el.getAttribute("aria-required") === "true" || /\*|required/i.test(box?.querySelector("label, legend")?.textContent || "");
    const choose = async (text, typed) => {
      // "Austin, TX": place boxes often know only "Austin, Texas, United States", so look for the city too, and take a
      // result only in the right state.
      const place = typed.match(/^([^,]+),\s*([A-Z]{2})\b/);
      const state = place && US_STATES[place[2]];
      const inState = (t) => !state || t.includes(state) || new RegExp(`,\\s*${place[2].toLowerCase()}\\b`).test(t);
      // After typing, take a result only if it really means what was typed (rolearchMeans). Otherwise clear
      // the box and leave the question to the member: a wrong pick, or "No items", shows an error on the page.
      for (const look of typed ? (state ? [typed, place[1].trim()] : [typed]) : [""]) {
        if (el.tagName === "INPUT" && look) {
          setValue(el, look.slice(0, 40));
          await sleep(900);
        }
        const opts = ((look && shownOptions(el)) || (await openList(el))).filter((x) => !look || inState(clean(x.textContent).toLowerCase()));
        const has = (x) => clean(x.textContent).toLowerCase();
        const o =
          opts.find((x) => same(x.textContent, text)) ||
          (look ? opts.find((x) => has(x).startsWith(look.toLowerCase())) || opts.find((x) => rolearchMeans(look, has(x))) : null);
        if (o) {
          o.scrollIntoView({ block: "nearest" });
          press(o);
          await sleep(250);
          return true;
        }
        await closeList(el);
        if (look) setValue(el, "");
      }
      return false;
    };
    if (options.length) add(label, "choice", options, required, (a) => choose(a.value, ""), [el]);
    // Choices that only show after typing (places, schools): Rolearch gives the text, the best match is picked.
    else if (el.tagName === "INPUT") add(label, "text", [], required, (a) => (a.value ? choose(a.value, a.value) : false), [el]);
  }

  // ---- "Tick 'I confirm this is true' boxes" (only if the member turned it on): boxes saying the answers are true.
  if (data.certify === true) {
    const CERTIFY = /\b(certify|attest|affirm|declare|confirm|acknowledge)\b[\s\S]{0,200}\b(true|accurate|correct|complete|truthful)\b/i;
    const NOT_THESE = /terms|privacy|marketing|newsletter|text messages?|\bsms\b|contact me|email me|background check|drug (test|screen)|credit check|signature|sign\b|arbitration|data (processing|retention)|store my|future (jobs|opportunities)/i;
    for (const el of document.querySelectorAll("input[type=checkbox]")) {
      if (!visible(el) || el.checked || el.disabled || touched.has(el)) continue;
      const own = clean(el.labels?.[0]?.textContent || el.closest("label")?.textContent || el.getAttribute("aria-label") || "");
      if (!own || own.length > 600 || !CERTIFY.test(own) || NOT_THESE.test(own)) continue;
      el.click();
      if (!el.checked) continue;
      touched.add(el);
      mark(el, "filled");
      filled.push(`Confirmed: ${own.length > 50 ? `${own.slice(0, 47)}…` : own}`);
    }
  }

  // Required agreement boxes ("I consent to…"): on Rolearch's server the member can't tick them here, so they are asked
  // on /agent with the box's full text (kind "agree") and ticked only if the member ticked it there. Never by Rolearch.
  if (data.askAgree === true)
    for (const el of document.querySelectorAll("input[type=checkbox]")) {
      if (!(visible(el) || visible(el.closest("label") || el)) || touched.has(el) || el.checked || el.disabled || !requiredOf(el)) continue;
      const g = el.closest("fieldset, [role=group]") || (el.name ? `n:${el.name}` : null);
      if (g && (boxes.get(g) || []).length > 1) continue;
      const own = clean(el.labels?.[0]?.textContent || el.closest("label")?.textContent || el.getAttribute("aria-label") || questionOf(el)).slice(0, 1500);
      if (own.length < 2 || done.has(`agree:${own}`)) continue;
      const id = `q${++n}`;
      questions.push({ id, label: own, kind: "agree", options: [], required: true });
      const tick = (a) => {
        if (a.value !== "yes") return false;
        if (!el.checked) el.click();
        return el.checked;
      };
      apply.set(id, { fn: tick, els: [el], key: `agree:${own}`, label: own });
    }

  // Ask Rolearch, then fill in what came back.
  let answered = 0;
  let aiError = "";
  if (questions.length) {
    const r = await new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: "rolearch-answer", questions, url: location.href, title: document.title, pick: data.job ? data.job.id : opts.pick || "" }, (x) => resolve(x || { ok: false }));
      } catch {
        resolve({ ok: false });
      }
    });
    if (!r.ok) aiError = r.message || "Couldn’t answer the other questions.";
    const byId = new Map((r.answers || []).map((a) => [a.id, a]));
    for (const [id, x] of apply) {
      done.add(x.key);
      const a = byId.get(id);
      if (!a) continue;
      let ok = false;
      try {
        ok = await x.fn(a);
      } catch {
        ok = false;
      }
      if (!ok) continue;
      answered++;
      filled.push(x.label.length > 60 ? `${x.label.slice(0, 57)}…` : x.label);
      for (const e of x.els) {
        mark(e, "filled");
        touched.add(e);
      }
      await sleep(60);
    }
  }

  // ---- Remember what the member answers: questions left for them (blue) are watched, and the answer they give is
  // saved to their Rolearch account, so the same question on a later form gets filled. Never for personal numbers,
  // passwords, signatures or legal statements.
  const NEVER_LEARN = /password|social security|\bssn\b|signature|\bsign\b|date of birth|birth ?date|passport|driver'?s? licen[cs]e (number|no)|id number|tax id|bank|routing|account number|card number|i certify|i acknowledge|i agree|i attest|i understand/i;
  function learnLater(el, question) {
    const q = clean(question).slice(0, 300);
    if (!/[a-z]{3}/i.test(q) || NEVER_LEARN.test(q) || el.dataset.rolearchLearn) return;
    el.dataset.rolearchLearn = "1";
    let last = "";
    let timer = 0;
    const answerNow = () => {
      if (isCombo(el)) return comboEmpty(el) ? "" : clean(el.tagName === "INPUT" ? el.value : el.textContent);
      const type = (el.type || "").toLowerCase();
      if (type === "radio") {
        const on = document.querySelector(`input[name="${CSS.escape(el.name)}"]:checked`);
        return on ? clean(on.labels?.[0]?.textContent || on.closest("label")?.textContent || on.value) : "";
      }
      if (type === "checkbox") return el.checked ? "Yes" : "";
      if (el.tagName === "SELECT") return emptySelect(el) ? "" : clean(el.selectedOptions[0]?.textContent || "");
      return clean(el.value || "");
    };
    const send = () => {
      const a = answerNow().slice(0, 300);
      if (!a || a === last || NEVER_LEARN.test(a)) return;
      last = a;
      try {
        chrome.runtime.sendMessage({ type: "rolearch-learn", question: q, answer: a }, () => void chrome.runtime.lastError);
      } catch {
        /* extension reloaded: nothing to do */
      }
    };
    const soon = () => {
      clearTimeout(timer);
      timer = setTimeout(send, 900);
    };
    if (isCombo(el) && el.tagName !== "INPUT") new MutationObserver(soon).observe(el, { childList: true, subtree: true, characterData: true, attributes: true });
    const scope = (el.type || "").toLowerCase() === "radio" ? document.querySelectorAll(`input[name="${CSS.escape(el.name)}"]`) : [el];
    for (const x of scope) {
      x.addEventListener("change", soon);
      x.addEventListener("blur", soon);
    }
  }

  // ---- 3. Required questions still empty: the member answers these.
  for (const el of document.querySelectorAll("input, textarea, select")) {
    if (!visible(el) || touched.has(el) || el.disabled || isCombo(el) || helper(el)) continue;
    const type = (el.type || "").toLowerCase();
    if (["hidden", "submit", "button", "image", "reset", "search"].includes(type)) continue;
    if (!requiredOf(el)) continue;
    const empty = type === "radio" || type === "checkbox" ? !document.querySelector(`input[name="${CSS.escape(el.name)}"]:checked`) : el.tagName === "SELECT" ? emptySelect(el) : !String(el.value || "").trim();
    if (!empty) continue;
    const name = clean(type === "checkbox" ? el.labels?.[0]?.textContent || el.closest("label")?.textContent || questionOf(el) : type === "radio" ? questionOf(el) || shortLabel(el) : shortLabel(el)).slice(0, 80);
    if (/[a-z]/i.test(name) && !left.includes(name)) left.push(name);
    mark(el, "left");
    if (type !== "file" && type !== "password") learnLater(el, type === "radio" ? questionOf(el) || shortLabel(el) : type === "checkbox" ? name : questionOf(el) || shortLabel(el));
  }
  for (const b of document.querySelectorAll("button[aria-haspopup=listbox], [role=combobox]")) {
    if (!visible(b) || touched.has(b) || !comboEmpty(b)) continue;
    const { box, label } = comboLabel(b);
    const required = b.getAttribute("aria-required") === "true" || /\*/.test(box?.textContent || "");
    if (!required) continue;
    if (/[a-z]/i.test(label || "") && !left.includes(label.slice(0, 80))) left.push(label.slice(0, 80));
    mark(b, "left");
    learnLater(b, label || "");
  }

  const formHere = filled.length || left.length || document.querySelector("form input, form textarea, [data-automation-id] input, input[type=file], [role=combobox]");
  const result = {
    filled: [...new Set(filled)],
    answered,
    left: left.slice(0, 15),
    aiError,
    framed: !formHere && frames.length ? frames[0].src : "",
    noForm: !formHere && !frames.length,
    workday: /myworkdayjobs|workday/i.test(location.hostname),
    top: window === window.top,
  };
  if (!opts.auto && (result.filled.length || result.left.length)) rolearchPill(result, false);
  return result;
}
