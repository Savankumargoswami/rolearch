// Workday (and look-alike) account step for the Rolearch extension, run in the MEMBER'S OWN BROWSER before fill.js.
// Many Workday sites ask you to make a candidate account before you can apply. With the member's consent (set in Your
// Apply Inbox on rolearch.com), this makes that account with their private Rolearch address and a password Rolearch
// keeps for them, reads the verification code or link straight from their Apply Inbox, and signs in — so the member
// never handles a code and never types a password.
//
// This runs in the member's real Chrome, so there is NOTHING here that fakes a browser, hides automation, or gets past
// a robot check. If the site shows a robot check (CAPTCHA), this stops and the member finishes that step themselves.
// All network calls go through background.js to Rolearch (the only place the member's key and inbox live).

/* eslint-disable no-unused-vars */
async function rolearchAccountCall(type, extra) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(Object.assign({ type, url: location.href }, extra || {}), (r) => resolve(r || { ok: false }));
    } catch {
      resolve({ ok: false });
    }
  });
}

function rolearchWdVisible(el) {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  if (r.width < 1 || r.height < 1) return false;
  const s = getComputedStyle(el);
  return s.visibility !== "hidden" && s.display !== "none";
}
function rolearchWdOne(sel) {
  return [...document.querySelectorAll(sel)].find(rolearchWdVisible) || null;
}
function rolearchWdText(max) {
  return (document.body ? document.body.innerText : "").slice(0, max || 4000);
}
async function rolearchWdSettle(ms) {
  // Wait for the page to go quiet after a click: Workday redraws its forms a step later.
  const end = Date.now() + (ms || 9000);
  let last = "";
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 700));
    const now = document.readyState + "|" + document.querySelectorAll("input,select,button").length;
    if (now === last) break;
    last = now;
  }
}

// Workday draws its pages with its own script after they load: wait until one of these shows, or an error page does.
const ROLEARCH_WD_APPLY = "[data-automation-id=adventureButton]";
const ROLEARCH_WD_STARTED = "input[type=password], [data-automation-id=bottom-navigation-next-button], [data-automation-id=signInLink], [data-automation-id=createAccountLink]";
const ROLEARCH_WD_CREATE_FORM = "input[data-automation-id=verifyPassword]";
async function rolearchWdWaitFor(done, seconds) {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    if (typeof done === "string" ? rolearchWdOne(done) : done()) return true;
    if (rolearchWdOne("[data-automation-id=errorContainer]") || rolearchWdBlocked()) return false;
    await new Promise((r) => setTimeout(r, 400));
  }
  return false;
}
function rolearchWdClosed() {
  const box = rolearchWdOne("[data-automation-id=errorContainer]");
  return Boolean(box) && /page you are looking for doesn.t exist|no longer (available|accepting|open|posted)|(job|position)( posting)? (has been|is) (closed|filled|removed)/i.test(box.innerText);
}

function rolearchWdRobotCheck() {
  const c = document.querySelector(
    "iframe[src*=recaptcha i][title*=challenge i], iframe[src*=hcaptcha i], iframe[src*=turnstile i], iframe[src*=arkose i], iframe[src*=funcaptcha i], .h-captcha, .cf-turnstile, .g-recaptcha, #px-captcha",
  );
  return rolearchWdVisible(c);
}
function rolearchWdBlocked() {
  return /access denied|security check|support id:|unusual (traffic|activity)|verify you are human|request (was )?blocked/i.test(rolearchWdText(4000));
}
function rolearchWdError() {
  return [...document.querySelectorAll("[data-automation-id=errorMessage], [data-automation-id=inputAlert], [role=alert]")]
    .filter(rolearchWdVisible)
    .map((e) => e.innerText.trim())
    .filter(Boolean)
    .join("; ")
    .slice(0, 200);
}
function rolearchWdOnSignIn() {
  return Boolean(rolearchWdOne("input[type=password]"));
}
function rolearchWdNeedsVerify() {
  return rolearchWdVerifyWords(rolearchWdText(3000));
}
function rolearchWdVerifyWords(text) {
  // "Verify New Password" is a box on the Create Account form, not a request to check the email.
  const words = text.replace(/(verify|confirm)( your| new)* password/gi, "");
  return /verif|confirm (your )?(e-?mail|account)|activate your account|check your (e-?mail|inbox)|we (sent|emailed)/i.test(words);
}

function rolearchWdClick(sel) {
  const el = rolearchWdOne(sel);
  if (!el) return false;
  el.click();
  return true;
}
function rolearchWdFill(sel, value) {
  const el = rolearchWdOne(sel);
  if (!el) return false;
  const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
  set.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  el.dispatchEvent(new Event("blur", { bubbles: true }));
  return true;
}

// From a Workday job page to the start of the application: Apply, then Apply Manually.
async function rolearchWdStartApply() {
  const manual = () => [...document.querySelectorAll("a, button")].some((b) => rolearchWdVisible(b) && /apply manually/i.test(b.textContent || ""));
  const started = () => rolearchWdOne(ROLEARCH_WD_STARTED) || manual();
  await rolearchWdWaitFor(() => rolearchWdOne(ROLEARCH_WD_APPLY) || started(), 20);
  if (rolearchWdClick(ROLEARCH_WD_APPLY)) {
    await rolearchWdWaitFor(started, 20);
    await rolearchWdSettle(5000);
  }
  for (const sel of ["[data-automation-id=applyManually]", "a, button"]) {
    const el = [...document.querySelectorAll(sel)].find((b) => rolearchWdVisible(b) && /apply manually/i.test(b.textContent || ""));
    if (el) {
      el.click();
      await rolearchWdWaitFor(ROLEARCH_WD_STARTED, 20);
      await rolearchWdSettle(5000);
      break;
    }
  }
}

async function rolearchWdSignIn(login, password) {
  // The site may open on Create Account (it has password boxes too): go to its Sign In form first.
  if (rolearchWdOne("[data-automation-id=signInLink]") && (!rolearchWdOne("input[type=password]") || rolearchWdOne(ROLEARCH_WD_CREATE_FORM))) {
    rolearchWdClick("[data-automation-id=signInLink]");
    await rolearchWdWaitFor("[data-automation-id=signInSubmitButton]", 10);
    await rolearchWdSettle(4000);
  }
  rolearchWdFill("input[data-automation-id=email], input[type=email]", login);
  rolearchWdFill("input[data-automation-id=password], input[type=password]", password);
  // The form's own button first: the page's header has a "Sign In" button as well.
  rolearchWdPress("signInSubmitButton") || rolearchWdClickText("form button", /sign in/i) || rolearchWdClickText("button", /sign in/i);
  await rolearchWdWaitFor(() => !rolearchWdOnSignIn() || rolearchWdError() || rolearchWdRobotCheck(), 20);
  await rolearchWdSettle(5000);
}

/** Presses a Workday form button. The real ones lie under a see-through layer that takes the click for them. */
function rolearchWdPress(id) {
  const button = rolearchWdOne(`[data-automation-id=${id}]`);
  if (!button) return false;
  const layer = [...(button.parentElement?.querySelectorAll("[data-automation-id=click_filter]") || [])].find(rolearchWdVisible);
  (layer || button).click();
  return true;
}

function rolearchWdClickText(sel, re) {
  const el = [...document.querySelectorAll(sel)].find((b) => rolearchWdVisible(b) && re.test(b.textContent || ""));
  if (!el) return false;
  el.click();
  return true;
}

async function rolearchWdCreate(login, password) {
  if (rolearchWdClick("[data-automation-id=createAccountLink]")) await rolearchWdSettle(6000);
  if (rolearchWdRobotCheck()) return { robot: true };
  rolearchWdFill("input[data-automation-id=email], input[type=email]", login);
  rolearchWdFill("input[data-automation-id=password]", password);
  rolearchWdFill("input[data-automation-id=verifyPassword]", password);
  const box = rolearchWdOne("input[data-automation-id=createAccountCheckbox]");
  if (box && !box.checked) box.click();
  rolearchWdPress("createAccountSubmitButton") || rolearchWdClickText("button", /create account/i);
  await rolearchWdWaitFor(() => !rolearchWdOne(ROLEARCH_WD_CREATE_FORM) || rolearchWdError() || rolearchWdRobotCheck(), 20);
  await rolearchWdSettle(5000);
  if (rolearchWdRobotCheck()) return { robot: true };
  const err = rolearchWdError();
  if (err && /already|exists|in use/i.test(err)) return { exists: true };
  if (err && !rolearchWdVerifyWords(err)) return { error: err }; // "verify your email" is the next step, not an error
  return { ok: true };
}

// Poll the member's Apply Inbox for the verification code or link the site just sent, and use it.
async function rolearchWdVerify(since) {
  const deadline = Date.now() + 150000; // up to ~2.5 minutes for the email to arrive
  while (Date.now() < deadline) {
    const r = await rolearchAccountCall("rolearch-code", { since });
    if (r && r.ok && (r.code || r.link)) {
      if (r.code) {
        if (rolearchWdFill("input[data-automation-id*=code i], input[autocomplete=one-time-code], input[name*=code i]", r.code)) {
          rolearchWdClick("[data-automation-id=verifyButton]") || rolearchWdClickText("button", /verify|submit|continue/i) || document.activeElement?.closest("form") || rolearchWdPressEnter();
          await rolearchWdSettle();
          return { ok: true };
        }
      }
      if (r.link) {
        // Open the email's link in a background tab (background.js) so the site marks the account verified, then come back.
        const back = location.href;
        await rolearchAccountCall("rolearch-open", { open: r.link });
        await rolearchWdSettle(6000);
        if (location.href !== back && !rolearchWdOnSignIn()) return { ok: true };
        return { ok: true, viaLink: true };
      }
    }
    await new Promise((res) => setTimeout(res, 5000));
  }
  return { ok: false };
}
function rolearchWdPressEnter() {
  const el = rolearchWdOne("input[data-automation-id*=code i], input[autocomplete=one-time-code], input[name*=code i]");
  if (el) el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  return Boolean(el);
}

// The whole account step. Returns what happened so the popup can tell the member and fill.js can carry on.
async function rolearchWorkdayAccount(data) {
  const W = window;
  if (W.__rolearchWdBusy) return { status: "busy" };
  W.__rolearchWdBusy = true;
  try {
    if (!data || !data.accounts) return { status: "off" };
    if (!/myworkdayjobs\.com|myworkdaysite\.com|workday\.com/i.test(location.hostname) && !data.accountTest) return { status: "not-workday" };
    await rolearchWdStartApply();
    if (rolearchWdBlocked()) return { status: "needs_you", note: "This employer’s site blocked the page. Open it yourself and sign in." };
    if (rolearchWdClosed()) return { status: "needs_you", note: "The employer has taken this job down, so there’s nothing to apply to." };
    if (rolearchWdRobotCheck()) return { status: "robot", note: "This site shows a robot check. Do that step yourself, then click Fill again." };
    // Already signed in or straight into the form: nothing to do, let fill.js run.
    if (!rolearchWdOnSignIn() && !rolearchWdOne("[data-automation-id=createAccountLink]") && !rolearchWdOne("[data-automation-id=signInLink]")) return { status: "ready" };

    const creds = await rolearchAccountCall("rolearch-account", {});
    if (!creds || !creds.ok) return { status: "needs_you", note: (creds && creds.message) || "Couldn’t set up the account. Sign in on the site yourself." };
    const since = new Date().toISOString();

    if (creds.existed && rolearchWdOne("input[type=password]")) {
      await rolearchWdSignIn(creds.login, creds.password);
      if (!rolearchWdOnSignIn()) {
        await rolearchAccountCall("rolearch-status", { status: "active" });
        return { status: "signed-in" };
      }
      // Existing account didn't sign in (password changed on the site, say): leave it to the member.
      await rolearchAccountCall("rolearch-status", { status: "needs_you", note: "Sign-in with the saved password didn’t work." });
      return { status: "needs_you", note: "Your saved account here didn’t sign in. Sign in yourself (use “Forgot password”; the email arrives in your Apply Inbox)." };
    }

    const made = await rolearchWdCreate(creds.login, creds.password);
    if (made.robot) {
      await rolearchAccountCall("rolearch-status", { status: "needs_you", note: "Robot check on sign-up." });
      return { status: "robot", note: "This site shows a robot check to make an account. Do that step yourself, then click Fill again." };
    }
    if (made.exists) {
      if (rolearchWdOne("input[type=password]")) await rolearchWdSignIn(creds.login, creds.password);
      if (rolearchWdOnSignIn()) {
        await rolearchAccountCall("rolearch-status", { status: "needs_you", note: "Account exists; sign-in failed." });
        return { status: "needs_you", note: "There’s already an account here with your Apply Inbox address, but the password didn’t work. Use “Forgot password” on the site; the email comes to your Apply Inbox." };
      }
      await rolearchAccountCall("rolearch-status", { status: "active" });
      return { status: "signed-in" };
    }
    if (made.error) {
      await rolearchAccountCall("rolearch-status", { status: "failed", note: made.error });
      return { status: "needs_you", note: "The site didn’t accept the new account (" + made.error + "). Sign in yourself." };
    }

    // Verify if the site asks (a code to type, or a link to click), then sign in if it drops back to sign-in.
    if (rolearchWdNeedsVerify() || rolearchWdOne("input[data-automation-id*=code i], input[autocomplete=one-time-code]")) {
      await rolearchAccountCall("rolearch-status", { status: "verifying" });
      const v = await rolearchWdVerify(since);
      if (!v.ok) {
        await rolearchAccountCall("rolearch-status", { status: "needs_you", note: "Verification email didn’t arrive in time." });
        return { status: "needs_you", note: "The site’s verification email didn’t arrive in time. Try again later, or finish it yourself." };
      }
    }
    // The account is made and verified, so the credentials are good; record it before the final sign-in, which on some
    // sites navigates to the application form (and would end this run). If a sign-in box still shows, sign in.
    await rolearchAccountCall("rolearch-status", { status: "active" });
    if (rolearchWdOnSignIn()) await rolearchWdSignIn(creds.login, creds.password);
    if (rolearchWdOnSignIn()) {
      await rolearchAccountCall("rolearch-status", { status: "needs_you", note: "Couldn’t sign in after verifying." });
      return { status: "needs_you", note: "Rolearch made and verified your account but couldn’t sign in. Sign in yourself (your password is under Your employer accounts)." };
    }
    return { status: "created" };
  } catch (e) {
    return { status: "needs_you", note: "Account step error: " + String((e && e.message) || e).slice(0, 120) };
  } finally {
    W.__rolearchWdBusy = false;
  }
}
