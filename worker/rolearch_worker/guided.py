"""AI-guided applications (db/077): employer sites Rolearch has no code of its own for.

On each page the worker lists what can be clicked or filled, takes a picture, and asks Rolearch's website (Claude with
vision, src/lib/apply-look.ts) what kind of page it is and which step comes next. The form itself is filled by the same
fill.js as everywhere else, so answers come from the member's details and stay checkable. What the AI may not do is
fixed here, not left to it:
  - Submit is only ever pressed by `press_submit`, once per job (engine.may_press), never as a "next step";
  - it never sees a password or a code: it only says which box they go in;
  - no "apply with LinkedIn / Indeed / Google"; no sites on NEVER; nothing inside this server's own network;
  - a robot check, a block page or a closed job stops the task and hands it to the member. Rolearch doesn't get past those.
"""

from __future__ import annotations

import base64
import re
import time
from urllib.parse import urlparse

from rolearch_worker import employer_accounts as wd
from rolearch_worker import engine

MAX_LOOKS = 25
MAX_SECONDS = 14 * 60
THANKS = re.compile(
    r"thank(s| you)( very much| so much)? for (applying|your application|submitting)|application (has been |was |is )?(successfully )?(submitted|received|complete)|successfully (submitted|applied)|congratulations.{0,80}(application|submitted|applied)|we(’|'| ha)?ve received your application",
    re.I,
)
FINAL = re.compile(r"^(submit|send|complete|finish)\b.{0,24}$|submit (my |your |this |the )?application|send (my |your )?application|apply now and submit", re.I)
# After Submit, some forms (Greenhouse) email a code "to confirm you're a human". That is a robot check like any other:
# only the member may answer it, so the application goes back to them.
HUMAN_CODE = re.compile(r"(verification|security) code (was|has been) sent.{0,200}(human|robot|submit your application)|code to confirm (that )?you.{1,6}re (a )?human", re.I | re.S)
OTHER_LOGIN = re.compile(r"linked ?in|indeed|google|facebook|apple\b|microsoft|seek\b|xing|glassdoor", re.I)
NEVER = re.compile(r"(^|\.)(linkedin\.com|indeed\.com|glassdoor\.com|ziprecruiter\.com|smartrecruiters\.com|accounts\.google\.com|facebook\.com)$", re.I)

ELEMENTS_JS = r"""() => {
  document.getElementById('rolearch-pill')?.remove();
  const out = [];
  const seen = new Set();
  const t = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  let n = 0;
  document.querySelectorAll('[data-rl]').forEach((e) => e.removeAttribute('data-rl'));
  for (const el of document.querySelectorAll('button, input, select, textarea, a[href], [role=button], [role=link], [role=combobox], [role=checkbox], [role=radio], [role=menuitem], [role=tab]')) {
    if (seen.has(el) || (el.type || '') === 'hidden') continue;
    if (/honey-?pot|beecatcher/i.test(`${el.name || ''} ${el.id} ${el.className} ${el.getAttribute('aria-label') || ''} ${el.getAttribute('data-automation-id') || ''}`)) continue; // a trap box: people never see it, so it stays empty
    seen.add(el);
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    // A drawn tick box has the real one unseen behind it: what counts is that its own line of text shows.
    const tick = el.type === 'checkbox' || el.type === 'radio';
    const line = tick && (r.width < 2 || r.height < 2 || s.visibility === 'hidden' || s.display === 'none' || s.opacity === '0') ? (el.labels && el.labels[0]) || el.closest('label') || el.parentElement : null;
    const lr = line && line.getBoundingClientRect();
    if (line && !(lr.width > 20 && lr.height > 8 && lr.right > 0 && t(line.innerText).length > 3 && t(line.innerText).length < 600)) continue;
    if (!line && el.type !== 'file' && (r.width < 2 || r.height < 2 || s.visibility === 'hidden' || s.display === 'none')) continue;
    const tag = el.tagName.toLowerCase();
    const input = tag === 'input' || tag === 'select' || tag === 'textarea';
    const near = input ? t((el.labels && [...el.labels].map((l) => l.textContent).join(' ')) || el.getAttribute('aria-label') || document.getElementById((el.getAttribute('aria-labelledby') || '').split(' ')[0])?.textContent || el.placeholder || (line && line.innerText) || el.name || el.id) : t(el.getAttribute('aria-label') || el.innerText || el.value || el.title || el.querySelector('img')?.alt);
    if (!near && !input) continue;
    const button = tag === 'button' || el.type === 'submit' || el.type === 'button';
    const e = { ref: ++n, kind: tag === 'a' ? 'link' : button ? 'button' : input ? (tag === 'input' ? `input:${el.type || 'text'}` : tag) : (el.getAttribute('role') || tag), label: (button && input ? t(el.value) || near : near).slice(0, 120) };
    if (input && !button) {
      e.required = !!(el.required || el.getAttribute('aria-required') === 'true');
      e.filled = el.type === 'checkbox' || el.type === 'radio' ? el.checked : el.type === 'file' ? !!(el.files && el.files.length) : !!String(el.value || '').trim();
      if (tag === 'select') e.options = [...el.options].slice(0, 30).map((o) => t(o.textContent).slice(0, 60));
    }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') e.disabled = true;
    el.setAttribute('data-rl', String(n));
    out.push(e);
    if (n >= 160) break;
  }
  return out;
}"""

FRAME_JS = r"""() => {
  const mine = [...document.querySelectorAll('input:not([type=hidden]), select, textarea')].filter((e) => e.getBoundingClientRect().width > 0).length;
  const f = [...document.querySelectorAll('iframe[src]')].map((x) => ({ src: x.src, r: x.getBoundingClientRect() }))
    .filter((x) => /^https?:/.test(x.src) && x.r.width > 400 && x.r.height > 300 && !/recaptcha|hcaptcha|turnstile|youtube|vimeo|google\.com\/maps|doubleclick/i.test(x.src))
    .sort((a, b) => b.r.height * b.r.width - a.r.height * a.r.width)[0];
  return f && mine < 3 ? f.src : '';
}"""


class Stop(wd.NeedsYou):
    """The task can't go on by itself; `code` says why (cloud_applies.problem)."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


def body_text(page, n: int = 20_000) -> str:
    try:
        return page.evaluate("(n) => document.body ? document.body.innerText.slice(0, n) : ''", n)
    except Exception:  # noqa: BLE001
        return ""


def picture(page) -> str:
    size = wd.read(page, "() => ({ h: Math.min(2400, Math.max(document.documentElement.scrollHeight, innerHeight)) })")
    jpeg = page.screenshot(type="jpeg", quality=45, full_page=True, clip={"x": 0, "y": 0, "width": 1280, "height": size["h"]})
    return base64.b64encode(jpeg).decode()


def by_ref(page, ref: object):
    if not re.fullmatch(r"\d{1,3}", str(ref or "")):
        return None
    loc = page.locator(f'[data-rl="{ref}"]')
    return loc.first if loc.count() else None


COOKIES_JS = r"""() => {
  const shown = (e) => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e); return r.width > 2 && r.height > 2 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const covers = (e) => { const s = getComputedStyle(e); return (s.position === 'fixed' || s.position === 'absolute') && shown(e); };
  // The notice: a layer over the page that talks about cookies and holds no form of its own.
  const notices = [...document.querySelectorAll('div, section, aside, dialog')].filter((e) => covers(e) && /\bcookies?\b/i.test(e.innerText || '') && (e.innerText || '').length < 3000 && !e.querySelector('input[type=email], input[type=password], input[type=file], textarea'));
  if (!notices.length) return '';
  for (const n of notices) {
    const no = [...n.querySelectorAll('button, a, [role=button]')].find((b) => shown(b) && /^(decline|reject|refuse|deny)( all| cookies| all cookies| optional cookies| non-?essential cookies)?$|^(only |use )?(strictly )?(necessary|essential)( cookies)?( only)?$|^continue without/i.test((b.innerText || '').trim()));
    if (no) { no.click(); return 'declined'; }
  }
  // No way to say no: put the notice out of the way without answering it, so nothing is agreed to.
  for (const n of notices) n.style.setProperty('display', 'none', 'important');
  for (const e of document.querySelectorAll('body > div, body > * > div')) {
    const r = e.getBoundingClientRect();
    if (covers(e) && r.width >= innerWidth * 0.95 && r.height >= innerHeight * 0.95 && !(e.innerText || '').trim() && !e.querySelector('input, iframe')) e.style.setProperty('display', 'none', 'important');
  }
  return 'hidden';
}"""

ORACLE = re.compile(r"\.oraclecloud\.com/hcmUI/", re.I)
# What an Oracle page shows once it has really drawn: Apply, a box to fill, or that the job is gone.
ORACLE_JS = r"""() => [...document.querySelectorAll('button, a')].some((b) => /^\s*(apply( now)?|next|submit)\s*$/i.test(b.innerText || '') && b.getBoundingClientRect().width > 2)
  || [...document.querySelectorAll('input[type=email], input[type=file], textarea')].some((e) => e.getBoundingClientRect().width > 2)
  || /no longer (available|accepting|posted)|job (isn.t|is not) available/i.test(document.body ? document.body.innerText : '')"""

LOOKS_JS = "() => `${document.querySelectorAll('button, input, select, textarea, a[href]').length}|${(document.body ? document.body.innerText : '').length}`"


def ready(page) -> None:
    """Wait for the page to finish drawing itself, so the AI is never asked about half a page. Many employer sites
    (Oracle's take about 20 seconds) go on drawing long after they've loaded."""
    if ORACLE.search(page.url):
        for _ in range(45):
            if wd.read(page, ORACLE_JS):
                break
            time.sleep(1)
    last, calm = "", 0
    for _ in range(15):
        now = wd.read(page, LOOKS_JS)
        calm = calm + 1 if now == last else 0
        last = now
        if calm >= 2:
            break
        time.sleep(1)
    if wd.read(page, COOKIES_JS):
        time.sleep(1)


def click(page, loc):
    """Press it; returns the page to go on with (a new tab, if it opened one)."""
    ctx = page.context
    before, url, look = len(ctx.pages), page.url, wd.read(page, LOOKS_JS)
    loc.scroll_into_view_if_needed(timeout=5_000)
    try:
        loc.click(timeout=8_000)
    except Exception:  # noqa: BLE001
        loc.evaluate("(e) => e.click()")  # something lies over it: press the button itself, not what covers it
    # The next page or tab can take a while to come: pressing again too early only opens it twice.
    for _ in range(24):
        time.sleep(0.5)
        if len(ctx.pages) > before or page.is_closed() or page.url != url:
            break
        if _ >= 5 and wd.read(page, LOOKS_JS) != look:
            break
    if len(ctx.pages) > before or page.is_closed():
        page = ctx.pages[-1]
        page.set_default_timeout(30_000)
        page.wait_for_load_state("domcontentloaded")
    wd._settle(page, 10_000)
    return page


def guard_page(page) -> None:
    host = (urlparse(page.url).hostname or "").lower()
    if NEVER.search(host):
        raise Stop("unsupported", "This employer takes applications through a site Rolearch doesn’t apply on. Open the job to apply there yourself.")
    if wd._robot_check(page):
        raise Stop("captcha", "The employer’s page asked for a robot check (CAPTCHA), which only you can do. Open it with the browser extension: it fills everything for you.")
    if len(body_text(page, 1500)) < 1200 and wd._blocked(page):
        raise Stop("blocked", "This employer’s site doesn’t allow automated browsers, so only you can apply there. Open it with the browser extension: it fills everything for you.")


class Account:
    """The member's account on this site: one per site, made only with their consent (see employer_accounts.py)."""

    def __init__(self, db, row: dict, trace) -> None:
        self.db, self.row, self.trace = db, row, trace
        self.user = str(row["user_id"])
        self.id = ""
        self.login = self.password = ""
        self.made = False
        self.since = time.time()
        self.tries = 0
        self.agreed: set[str] = set()

    def open(self, url: str) -> None:
        if self.id:
            return
        inbox = wd.inbox_for(self.db, self.user)
        if not inbox or not inbox["accounts_consent_at"]:
            raise Stop("sign_in", "This employer’s site needs an account. Turn on “Let Auto Apply make employer accounts for me” under Your Apply Inbox, or apply with the browser extension.")
        site = (urlparse(url).netloc or "").lower() + "/"
        got = wd.account_for(self.db, self.user, site)
        if got and got["status"] in ("needs_you", "failed"):
            raise Stop("sign_in", "Your account on this employer’s site needs you (see Your employer accounts). Sign in there yourself.")
        if got and got["secret"] and got["status"] == "active":
            self.id, self.login, self.password = str(got["id"]), got["login"], wd.unseal(got["secret"], self.user, site)
            return
        if got and got["secret"]:  # a run that broke off half way: the same password; it may or may not exist yet
            self.id, self.login, self.password = str(got["id"]), got["login"], wd.unseal(got["secret"], self.user, site)
            self.made = got["status"] == "creating"
            return
        self.login, self.password, self.made = f"{inbox['local']}@{wd.MAIL_DOMAIN}", wd.new_password(), True
        self.id = wd.save_account(self.db, self.user, site, self.login, self.password, "creating")
        self.db.execute("update cloud_applies set account_id = %s where id = %s", (self.id, self.row["id"]))

    def state(self, status: str, note: str = "") -> None:
        if self.id:
            wd.set_account(self.db, self.id, status, note)


TERMS_LINK = re.compile(r"^\s*(please )?(read|review|view)( and|,| &) (accept|agree).{0,80}(privacy|terms|statement|agreement|policy)", re.I)
TICKED_JS = "(e) => e.matches('input[type=checkbox], input[type=radio]') ? e.checked : e.getAttribute('aria-checked') === 'true'"
ACCEPT_JS = r"""() => {
  const b = [...document.querySelectorAll('button, a, [role=button], input[type=button], input[type=submit]')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 2 && r.height > 2; })
    .find((e) => /^(i )?(accept|agree)( (and|&) (continue|close))?$/i.test((e.innerText || e.value || '').trim()));
  if (b) b.click();
  return !!b;
}"""


def agree(page, box, done: set[str]) -> None:
    """The site's own account terms, which the member allowed Rolearch to accept when they turned on employer accounts.
    A tick box (often a drawn one, with the real box unseen behind it), or a link that opens the terms with Accept."""
    if box.evaluate("(e) => e.matches('input[type=checkbox], input[type=radio], [role=checkbox]')"):
        for press in (lambda: box.click(timeout=4_000), lambda: box.evaluate("(e) => e.click()"), lambda: box.evaluate("(e) => (e.labels && e.labels[0] || e.closest('label') || e).click()")):
            if box.evaluate(TICKED_JS):
                break
            try:
                press()
            except Exception:  # noqa: BLE001
                continue
            time.sleep(0.8)
            if not box.evaluate(TICKED_JS):
                wd.read(page, ACCEPT_JS)  # ticking it opened the terms
                time.sleep(0.8)
        return
    name = box.evaluate("(e) => (e.innerText || e.value || '').trim().slice(0, 80)")
    if name in done:
        return
    done.add(name)
    box.click(timeout=5_000)
    for _ in range(8):
        time.sleep(0.7)
        if wd.read(page, ACCEPT_JS):
            time.sleep(1)
            return


def inline_password(page, acct: Account) -> bool:
    """An application form that also makes the account ("Create an account" at the end of it): the member's password for
    this site goes in both boxes. True if there were any."""
    boxes = page.locator("input[type=password]:visible")
    n = boxes.count()
    if not n or n > 2:
        return False
    acct.open(page.url)
    for i in range(n):
        boxes.nth(i).fill(acct.password)
    return True


def account_step(page, acct: Account, plan: dict):
    acct.open(page.url)
    a = plan["account"]
    new_form = bool(a.get("confirm")) or plan["state"] == "create_account"
    if acct.made and acct.tries and re.search(r"already (has|have|exist|regist|in use)|exists", f"{wd._error(page)} {body_text(page, 1500)}", re.I):
        acct.made, acct.tries = False, 0  # it was made before: sign in instead
    # On the wrong one of the two forms (sign in / create account): go to the other first.
    if a.get("other") and a.get("password") and new_form != acct.made and acct.tries == 0:
        other = by_ref(page, a["other"])
        if other:
            acct.tries += 1
            return click(page, other)
    if acct.tries >= 4:
        acct.state("needs_you", "Signing in didn’t work.")
        raise Stop("sign_in", "Rolearch couldn’t sign in on this employer’s site. Sign in there yourself (see Your employer accounts for the password).")
    acct.tries += 1
    acct.since = time.time()
    for name, value in (("email", acct.login), ("password", acct.password), ("confirm", acct.password)):
        box = by_ref(page, a.get(name))
        if box:
            box.fill(value)
    for ref in (a.get("agree") or [])[:4]:
        box = by_ref(page, ref)
        if box:
            agree(page, box, acct.agreed)
    terms = page.locator("a:visible, button:visible, [role=button]:visible").filter(has_text=TERMS_LINK)
    if new_form and terms.count():  # terms that open in a layer with Accept, instead of a tick box
        agree(page, terms.first, acct.agreed)
    go = by_ref(page, a.get("go"))
    if not go:
        raise Stop("sign_in", "Rolearch couldn’t find how to sign in on this employer’s site. Open it with the browser extension.")
    page = click(page, go)
    acct.trace("account_made" if new_form and acct.made else "sign_in")
    return page


def verify_step(page, acct: Account, plan: dict, db):
    acct.trace("verify_wait")
    acct.state("verifying")
    mail = wd.wait_for_mail(db, acct.user, acct.since, urlparse(page.url).hostname or "", any_site=True)
    if not mail:
        acct.state("needs_you", "The site’s verification email didn’t arrive.")
        raise Stop("verify", "The employer’s verification email didn’t reach your Apply Inbox in time. Try again later, or finish it with the browser extension.")
    box = by_ref(page, plan["code"].get("field"))
    if mail["codes"] and box:
        box.click()
        page.keyboard.type(mail["codes"][0], delay=60)  # one box, or a row of one-digit boxes that move on by themselves
        go = by_ref(page, plan["code"].get("go"))
        if go and go.is_visible() and go.is_enabled():
            page = click(page, go)
        else:
            wd._settle(page)
    elif mail["links"] and engine.public_url(mail["links"][0]):
        back = page.url
        tab = page.context.new_page()
        try:
            tab.goto(mail["links"][0], wait_until="domcontentloaded", timeout=45_000)
            wd._settle(tab)
            guard_page(tab)
        finally:
            tab.close()
        page.goto(back, wait_until="domcontentloaded", timeout=45_000)
        wd._settle(page)
    else:
        raise Stop("verify", "The employer’s verification email had nothing Rolearch could use. Open it in your Apply Inbox and finish with the browser extension.")
    acct.trace("verify_ok")
    acct.tries = 0
    acct.made = False  # it exists now: sign in from here on
    return page


def set_extra(page, bridge, sets: list[dict]) -> None:
    """Fields fill.js couldn't work, set the way the AI read them. While sending, only values the member approved."""
    from rolearch_worker.cloud_apply import norm

    for s in sets[:12]:
        box = by_ref(page, s.get("ref"))
        label, value = str(s.get("label", ""))[:400], str(s.get("value", ""))[:400]
        if not box or not label or not value:
            continue
        if bridge.mode == "send":
            had = bridge.by_label.get(norm(label))
            if not had:
                continue
            value = str(had.get("value", ""))
        tag = box.evaluate("e => e.tagName.toLowerCase() + ':' + (e.type || '')")
        try:
            if tag.startswith("select"):
                box.select_option(label=value, timeout=4_000)
            elif tag in ("input:checkbox", "input:radio"):
                box.check(timeout=4_000, force=True)
            elif tag in ("input:date", "input:month"):
                box.evaluate("(e, v) => { const d = window.__rolearchCloud.date(e.type, v); if (!d) throw new Error('not a date'); }", value)
                box.fill(box.evaluate("(e, v) => window.__rolearchCloud.date(e.type, v)", value), timeout=4_000)
            elif tag.startswith(("input", "textarea")) and "password" not in tag and "file" not in tag:
                box.fill(value, timeout=4_000)
            else:
                continue
        except Exception:  # noqa: BLE001
            continue
        if bridge.mode == "fill" and not any(norm(x["label"]) == norm(label) for x in bridge.asked):
            bridge.asked.append({"label": label, "kind": "text", "options": [], "required": True, "value": value, "values": [], "by": "ai"})


def drive(page, api, bridge, data: dict, row: dict, db, run_fill, keep: dict):
    """From the job page to the last page of the application. Returns (page, the Submit button). Raises Stop."""
    from rolearch_worker.cloud_apply import norm

    def trace(name: str, detail: str = "") -> None:
        engine.event(db, row, name, detail)

    acct = Account(db, row, trace)
    start, last, same, history = time.time(), "", 0, []
    left: list[str] = []
    for look in range(MAX_LOOKS):
        if time.time() - start > MAX_SECONDS:
            raise Stop("stuck", "This application took too long to fill. Open it with the browser extension to finish it.")
        ready(page)
        guard_page(page)
        if job := wd.job_page(page.url):
            raise Stop("workday", job)  # not a problem: do_guided hands it to the Workday code
        frame = wd.read(page, FRAME_JS)
        if frame and engine.public_url(frame):  # the employer's page is only a shell around the real form
            page.goto(frame, wait_until="domcontentloaded", timeout=45_000)
            wd._settle(page)
            guard_page(page)
        items = wd.read(page, ELEMENTS_JS)
        plan = api.call("look", url=page.url[:1000], title=page.title()[:200], jpeg=picture(page), elements=items, history=history[-8:], left=left[:12], text=body_text(page, 3000))
        db.execute("update cloud_applies set looks = looks + 1 where id = %s", (row["id"],))
        if not plan.get("ok"):
            raise RuntimeError(f"look: {plan.get('message', '')}"[:200])
        plan = plan["plan"]
        state, action = plan["state"], plan["action"]
        trace("look", f"{state}: {action}")
        history.append(f"{state}: {action} {plan.get('why', '')}"[:160])

        sig = f"{page.url}|{state}|{action}|{plan.get('ref')}|{len(items)}|{body_text(page, 400)}"
        same = same + 1 if sig == last else 0
        last = sig
        if same >= 2:
            shown = wd._error(page)
            raise Stop("stuck", f"The employer’s page didn’t move on{f' ({shown[:120]})' if shown else ''}. Open it with the browser extension to finish it.")

        if state == "captcha":
            raise Stop("captcha", "The employer’s page asked for a robot check (CAPTCHA), which only you can do. Open it with the browser extension: it fills everything for you.")
        if state == "blocked":
            raise Stop("blocked", "This employer’s site doesn’t allow automated browsers, so only you can apply there. Open it with the browser extension: it fills everything for you.")
        if state == "closed":
            raise Stop("closed", "This job is closed: the employer isn’t taking applications for it any more.")
        if state == "confirmation":
            if any(h.startswith("form") for h in history):
                raise Stop("sent_early", "")  # a "Next" that turned out to send it
            raise Stop("already", "The employer’s site says you already applied for this job, so nothing was sent.")
        if action == "account":
            page = account_step(page, acct, plan)
            continue
        if action == "code":
            page = verify_step(page, acct, plan, db)
            continue
        if action == "wait":
            time.sleep(4)
            continue
        if action == "stop":
            raise Stop("unsupported", f"Rolearch couldn’t work this application{f': {plan.get('why', '')[:140]}' if plan.get('why') else ''}. Open it with the browser extension.")

        button = by_ref(page, plan.get("ref"))
        label = next((x["label"] for x in items if str(x["ref"]) == str(plan.get("ref"))), "")
        if button and OTHER_LOGIN.search(label) and state != "form":
            raise Stop("sign_in", "This employer only offers applying through another site’s account, which Rolearch doesn’t use. Open the job to apply there yourself.")

        if state in ("form", "review"):
            if acct.id:
                acct.state("active")  # the site let us in
            if state == "form":
                own_password = inline_password(page, acct)
                r = run_fill(page, data)
                time.sleep(1.5)
                r2 = run_fill(page, data, auto=True)
                set_extra(page, bridge, plan.get("sets") or [])
                keep["filled"] = list(dict.fromkeys([*keep.get("filled", []), *(r.get("filled") or []), *(r2.get("filled") or [])]))[:40]
                keep["answers"] = bridge.asked
                if bridge.unknown:
                    raise Stop("changed", f"The form changed since Rolearch filled it (new question: {bridge.unknown[0][:100]}). Open it with the browser extension to send it.")
                if bridge.ai_error:
                    raise RuntimeError(f"answers: {bridge.ai_error}"[:200])
                if any(a["required"] and not (a["value"].strip() or a["values"]) for a in bridge.asked):
                    raise Stop("questions", "")
                # A required box fill.js named but couldn't fill: shown to the AI on the next look, once.
                asked = [norm(a["label"]) for a in bridge.asked]
                skip = "password" if own_password else "\0"
                cant = [x for x in dict.fromkeys([*(r.get("left") or []), *(r2.get("left") or [])]) if skip not in norm(x) and not any(norm(x) in k or k in norm(x) for k in asked if k)]
                empty = [b for b in page.evaluate("() => window.__rolearchCloud ? window.__rolearchCloud.blockers() : []") if "empty" in b or ("sign-in" in b and not own_password)]
                page.evaluate("() => document.getElementById('rolearch-pill')?.remove()")
                if empty:
                    if left:
                        raise Stop("fields", f"Rolearch couldn’t fill: {'; '.join((cant or left)[:4])}. Open it with the browser extension to finish it.")
                    left = cant or ["a required field"]
                    continue
                left = []
            if not button:
                button = page.evaluate_handle("() => window.__rolearchCloud && window.__rolearchCloud.final()").as_element()
                if not button:
                    raise Stop("no_form", "Rolearch couldn’t find the next step on the employer’s page. Open it with the browser extension to finish it.")
                label = (button.inner_text() or button.get_attribute("value") or "").strip()
            if plan.get("final") or FINAL.search(label):
                trace("last_page")
                return page, button
        if not button:
            raise Stop("no_form", "Rolearch couldn’t find the application on the employer’s page. Open it with the browser extension.")
        page = click(page, button)
    raise Stop("stuck", "This application had more steps than expected. Open it with the browser extension to finish it.")


def watch_result(page, thanked_before: bool) -> str:
    """After Submit: what the employer's page says. Only its own words count as sent, and only words that weren't
    already there before the press."""
    for _ in range(25):
        time.sleep(1)
        try:
            page = page.context.pages[-1]
            if not thanked_before and THANKS.search(body_text(page)):
                return "sent"
            if HUMAN_CODE.search(body_text(page)):
                return "human"
            if wd._robot_check(page):
                return "captcha"
        except Exception:  # noqa: BLE001
            continue  # the page is moving on
    return "error" if wd._error(page) else "unconfirmed"
