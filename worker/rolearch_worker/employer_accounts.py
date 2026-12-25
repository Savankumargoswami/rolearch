"""Employer accounts made for members by Auto Apply (db/076), and the Workday steps that need one.

With the member's consent, the cloud apply worker makes the account an employer's Workday site asks for, using the
member's Apply Inbox address (apply.rolearch.com) and a password it generates, opens the site's verification email
itself (the inbox is Rolearch's own, see mail_receiver.py) and signs in. Passwords are kept encrypted with AES-256-GCM
(ACCOUNT_KEY, only on the worker and the website's server); members can see theirs on /agent.

Rolearch never tries to get past a robot check (CAPTCHA) or a site that blocks automated browsers: those make the
application "needs_you" and the member finishes it.
"""

from __future__ import annotations

import base64
import os
import re
import secrets
import string
import time
from urllib.parse import parse_qs, urlparse

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

WORKDAY = re.compile(r"(^|\.)myworkdayjobs\.com$|(^|\.)myworkdaysite\.com$", re.I)
MAIL_DOMAIN = os.environ.get("MAIL_DOMAIN", "apply.rolearch.com").lower()
# Local tests: hosts that act like Workday (a stand-in site), comma separated.
EXTRA_WORKDAY = {h.strip().lower() for h in os.environ.get("WORKDAY_TEST_HOSTS", "").split(",") if h.strip()}
VERIFY_WAIT = int(os.environ.get("VERIFY_WAIT_SECONDS", "180"))


class NeedsYou(Exception):
    """Something only the member can do (a robot check, a site that blocks, an account problem). `before`: stopped
    before anything was sent to the site (no account was made)."""

    def __init__(self, message: str, before: bool = False, code: str = "") -> None:
        super().__init__(message)
        self.before = before
        if code:
            self.code = code  # why, for cloud_applies.problem


def is_workday(url: str) -> bool:
    try:
        host = (urlparse(url).hostname or "").lower()
    except ValueError:
        return False
    return bool(WORKDAY.search(host)) or host in EXTRA_WORKDAY


def job_page(url: str) -> str:
    """The Workday job page behind an address on a Workday site (its apply or sign-in page), or "" if it isn't a job's."""
    if not is_workday(url):
        return ""
    u = urlparse(url)
    path = u.path
    if path.rstrip("/").endswith("/login"):  # .../login?redirect=/en-US/Site/job/.../apply
        path = urlparse(parse_qs(u.query).get("redirect", [""])[0]).path
    m = re.match(r"(/.*?/job/.+?)(/apply(/.*)?|/login)?/?$", path)
    return f"{u.scheme}://{u.netloc}{m.group(1)}" if m else ""


def site_key(url: str) -> str:
    """The employer's Workday site an account belongs to: host plus career site, e.g. "acme.wd5.myworkdayjobs.com/External"."""
    u = urlparse(url)
    parts = [p for p in u.path.split("/") if p]
    if parts and re.fullmatch(r"[a-z]{2}-[A-Z]{2}", parts[0]):
        parts = parts[1:]
    site = parts[0] if parts and parts[0].lower() not in ("job", "jobs", "details") else ""
    if u.port:
        return f"{(u.hostname or '').lower()}:{u.port}/{site}"[:300]
    return f"{(u.hostname or '').lower()}/{site}"[:300]


# ---------------------------------------------------------------- passwords

def new_password() -> str:
    """18 characters with upper, lower, digit and a symbol Workday accepts."""
    symbols = "!@#$%*-_+"
    alphabet = string.ascii_letters + string.digits + symbols
    while True:
        p = "".join(secrets.choice(alphabet) for _ in range(18))
        if any(c.islower() for c in p) and any(c.isupper() for c in p) and any(c.isdigit() for c in p) and any(c in symbols for c in p):
            return p


def _key() -> bytes:
    raw = os.environ.get("ACCOUNT_KEY", "")
    try:
        key = base64.b64decode(raw)
    except ValueError:
        key = b""
    if len(key) != 32:
        raise NeedsYou("Rolearch can't keep passwords safely right now, so it didn't make an account. Use the browser extension.")
    return key


def seal(password: str, user_id: str, site: str) -> bytes:
    nonce = secrets.token_bytes(12)
    return nonce + AESGCM(_key()).encrypt(nonce, password.encode(), f"{user_id}:{site}".encode())


def unseal(blob: bytes, user_id: str, site: str) -> str:
    blob = bytes(blob)
    return AESGCM(_key()).decrypt(blob[:12], blob[12:], f"{user_id}:{site}".encode()).decode()


# ---------------------------------------------------------------- database

def inbox_for(db, user_id: str) -> dict | None:
    return db.execute("select local, accounts_consent_at, use_for_applications from apply_inboxes where user_id = %s", (user_id,)).fetchone()


def account_for(db, user_id: str, site: str) -> dict | None:
    return db.execute("select id, login, secret, status from employer_accounts where user_id = %s and site = %s", (user_id, site)).fetchone()


def save_account(db, user_id: str, site: str, login: str, password: str, status: str) -> str:
    row = db.execute(
        """insert into employer_accounts (user_id, site, login, secret, status) values (%s, %s, %s, %s, %s)
           on conflict (user_id, site) do update set login = excluded.login, secret = excluded.secret, status = excluded.status, note = ''
           returning id""",
        (user_id, site, login, seal(password, user_id, site), status),
    ).fetchone()
    return str(row["id"])


def set_account(db, account_id: str, status: str, note: str = "") -> None:
    db.execute("update employer_accounts set status = %s, note = %s, last_used_at = now() where id = %s", (status, note[:400], account_id))


def wait_for_mail(db, user_id: str, since: float, host_hint: str, any_site: bool = False) -> dict | None:
    """The site's verification email (a link or a code) that came after `since`, waiting up to VERIFY_WAIT seconds. One
    that names the site comes first; `any_site` also takes one that doesn't (company sites mail from other domains), but
    only while no other application of this member's could be waiting for a code."""
    end = time.time() + VERIFY_WAIT
    hint = host_hint.split(".")[-2] if host_hint.count(".") >= 1 else host_hint
    while time.time() < end:
        row = db.execute(
            """select id, codes, links, kind from apply_mail
               where user_id = %s and kind in ('verify', 'code') and used_at is null and received_at > to_timestamp(%s)
                 and ((%s and (host ilike '%%workday%%' or subject ilike '%%workday%%')) or host ilike %s or subject ilike %s
                      or (%s and (select count(*) from employer_accounts where user_id = %s and status in ('creating', 'verifying')) <= 1))
               order by (host ilike %s or subject ilike %s) desc, received_at desc limit 1""",
            (user_id, since - (5 if any_site else 30), not any_site, f"%{hint}%", f"%{hint}%", any_site, user_id, f"%{hint}%", f"%{hint}%"),
        ).fetchone()
        if row:
            db.execute("update apply_mail set used_at = now() where id = %s", (row["id"],))
            return row
        time.sleep(4)
    return None


# ---------------------------------------------------------------- Workday pages

def _vis(page, sel: str):
    """The first matching element that is shown (Workday keeps hidden copies of its forms in the page)."""
    return page.locator(sel).filter(visible=True).first


def _shown(page, sel: str) -> bool:
    try:
        return page.locator(sel).filter(visible=True).count() > 0
    except Exception:  # noqa: BLE001
        return False


def _press(page, sel: str) -> None:
    """Workday covers some buttons with a click catcher: press the button, else what covers it."""
    loc = _vis(page, sel)
    try:
        loc.click(timeout=8_000)
    except Exception:  # noqa: BLE001
        loc.click(timeout=8_000, force=True)


def _settle(page, ms: int = 12_000) -> None:
    try:
        page.wait_for_load_state("networkidle", timeout=ms)
    except Exception:  # noqa: BLE001
        pass
    time.sleep(1)


def read(page, js: str, arg: object = None):
    """page.evaluate that waits out a page that is just moving on to the next one."""
    for go in range(4):
        try:
            return page.evaluate(js, arg)
        except Exception as e:  # noqa: BLE001
            if go == 3 or not re.search(r"context was destroyed|navigat|Cannot find context", str(e), re.I):
                raise
            _settle(page, 8_000)


# A robot check someone has to do: a tick box, puzzle or challenge on the screen. Not reCAPTCHA's corner badge or an
# "invisible" widget, which ask nothing (their puzzle, if one comes up, does count). Same rule as rolearchCaptcha in fill.js.
ROBOT_JS = r"""() => [...document.querySelectorAll('iframe[src*=recaptcha], iframe[src*=hcaptcha], iframe[src*=turnstile], iframe[src*=arkose], iframe[src*=funcaptcha], iframe[title*=captcha i], .h-captcha, .cf-turnstile, .g-recaptcha, #px-captcha')].some((c) => {
  if (c.closest('.grecaptcha-badge') || c.dataset.size === 'invisible' || /size=invisible|frame=checkbox-invisible/.test(c.src || '')) return false;
  const r = c.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.right > 0 && r.bottom + scrollY > 0 && getComputedStyle(c).visibility !== 'hidden';
})"""


def _robot_check(page) -> bool:
    return bool(read(page, ROBOT_JS))


def _blocked(page) -> bool:
    body = read(page, "() => (document.body ? document.body.innerText : '').slice(0, 4000)")
    return bool(re.search(r"access denied|security check|support id:|unusual (traffic|activity)|are you a (human|robot)|verify you are human|request (was )?blocked|forbidden", body, re.I))


def _error(page) -> str:
    return read(page,
        "() => [...document.querySelectorAll('[data-automation-id=errorMessage], [data-automation-id=inputAlert], [role=alert]')]"
        ".filter(e => e.getClientRects().length).map(e => e.innerText.trim()).filter(Boolean).join('; ').slice(0, 200)"
    )


APPLY = "[data-automation-id=adventureButton]"
MANUALLY = "[data-automation-id=applyManually], a:has-text('Apply Manually'), button:has-text('Apply Manually')"
STARTED = "input[type=password], [data-automation-id=bottom-navigation-next-button], [data-automation-id=signInLink], [data-automation-id=createAccountLink]"
GONE = re.compile(r"page you are looking for doesn.t exist|no longer (available|accepting|open|posted)|job (posting )?(has been|is) (closed|filled|removed)|position (has been|is) (closed|filled)", re.I)


def _wait_for(page, sel: str, seconds: int = 25) -> bool:
    """Workday draws its pages with its own script, after the page itself has loaded: wait until one of these shows, or
    the site says the job is gone or turns this browser away."""
    for _ in range(seconds * 2):
        if _shown(page, sel):
            return True
        if _shown(page, "[data-automation-id=errorContainer]") or _blocked(page):
            return False
        time.sleep(0.5)
    return False


def _decline_cookies(page) -> None:
    """The cookie notice covers the page's buttons: answer it with Decline."""
    if _shown(page, "[data-automation-id=legalNoticeDeclineButton]"):
        try:
            _vis(page, "[data-automation-id=legalNoticeDeclineButton]").click(timeout=5_000)
        except Exception:  # noqa: BLE001
            pass


def start_application(page, url: str) -> None:
    """From the job page to the start of the application: Apply, then Apply Manually."""
    page.goto(url, wait_until="domcontentloaded", timeout=45_000)
    _wait_for(page, f"{APPLY}, {MANUALLY}, {STARTED}")
    if _blocked(page):
        raise NeedsYou("This employer's site blocks automated browsers, so only you can apply there. Use the browser extension.", code="blocked")
    if _shown(page, "[data-automation-id=errorContainer]"):
        shown = read(page, "() => [...document.querySelectorAll('[data-automation-id=errorContainer]')].map(e => e.innerText).join(' ')")
        if GONE.search(shown):
            raise NeedsYou("The employer has taken this job down, so there’s nothing to apply to.", code="closed")
    _settle(page, 5_000)
    _decline_cookies(page)
    if _shown(page, APPLY):
        _press(page, APPLY)
        _wait_for(page, f"{MANUALLY}, {STARTED}")
    if _shown(page, MANUALLY):
        _press(page, MANUALLY)
        _wait_for(page, STARTED)
        _settle(page, 5_000)
    if _blocked(page):
        raise NeedsYou("This employer's site blocks automated browsers, so only you can apply there. Use the browser extension.", code="blocked")


def on_sign_in(page) -> bool:
    return _shown(page, "input[type=password]")


VERIFY = re.compile(r"verif|confirm|activate|check your (e-?mail|inbox)", re.I)


def _wait_answer(page, creating: bool = False, seconds: int = 20) -> None:
    """After Sign In or Create Account: wait for the site's answer (the application, a message, a robot check)."""
    for _ in range(seconds * 2):
        if _shown(page, "[data-automation-id=bottom-navigation-next-button]") or _error(page) or _robot_check(page):
            return
        if creating and VERIFY.search(read(page, "() => (document.body ? document.body.innerText : '').slice(0, 3000)")) and not _shown(page, "input[data-automation-id=verifyPassword]"):
            return
        time.sleep(0.5)


def sign_in(page, login: str, password: str) -> None:
    # The site may open on Create Account (it has password boxes too): go to its Sign In form first.
    if _shown(page, "[data-automation-id=signInLink]") and (not _shown(page, "input[type=password]") or _shown(page, "input[data-automation-id=verifyPassword]")):
        _press(page, "[data-automation-id=signInLink]")
        _wait_for(page, "[data-automation-id=signInSubmitButton]", 10)
        _settle(page, 3_000)
    _vis(page, "input[data-automation-id=email], input[type=email]").fill(login)
    _vis(page, "input[data-automation-id=password], input[type=password]").fill(password)
    # By its own name first: the page's header has a "Sign In" button as well.
    own = "[data-automation-id=signInSubmitButton]"
    _press(page, own if _shown(page, own) else "form button:has-text('Sign In')" if _shown(page, "form button:has-text('Sign In')") else "button:has-text('Sign In')")
    _wait_answer(page)
    _settle(page, 5_000)
    if _robot_check(page):
        raise NeedsYou("This employer's site asked for a robot check at sign-in, so only you can finish this one. Your account is ready: see Your employer accounts.")


def create_account(page, login: str, password: str) -> None:
    if _shown(page, "[data-automation-id=createAccountLink]"):
        _press(page, "[data-automation-id=createAccountLink]")
        _wait_for(page, "[data-automation-id=createAccountSubmitButton]", 10)
        _settle(page, 3_000)
    if _robot_check(page):
        raise NeedsYou("This employer's site asks for a robot check to make an account, which only you can do. Use the browser extension.", before=True)
    _vis(page, "input[data-automation-id=email], input[type=email]").fill(login)
    _vis(page, "input[data-automation-id=password]").fill(password)
    if _shown(page, "input[data-automation-id=verifyPassword]"):
        _vis(page, "input[data-automation-id=verifyPassword]").fill(password)
    box = page.locator("input[data-automation-id=createAccountCheckbox]")
    if box.count() and not box.first.is_checked():
        try:
            box.first.check(timeout=5_000)
        except Exception:  # noqa: BLE001
            box.first.check(timeout=5_000, force=True)
    own = "[data-automation-id=createAccountSubmitButton]"
    _press(page, own if _shown(page, own) else "button:has-text('Create Account')")
    _wait_answer(page, creating=True)
    _settle(page, 5_000)
    if _robot_check(page):
        raise NeedsYou("This employer's site asked for a robot check to make the account, which only you can do. Use the browser extension.")
    err = _error(page)
    if err and re.search(r"already|exists|in use", err, re.I):
        raise NeedsYou("An account with your Apply Inbox address is already on this employer's site, but Rolearch doesn't have its password. Sign in there yourself (use “Forgot password”; the email arrives in your Apply Inbox).")
    if err and not VERIFY.search(re.sub(r"confirm(ation)? (your )?password|verify (new |your )?password", "", err, flags=re.I)):
        raise NeedsYou(f"The employer's site didn't accept the new account ({err[:120]}). Use the browser extension.")


def use_code(page, code: str) -> bool:
    if not _shown(page, "input[data-automation-id*=code i], input[autocomplete=one-time-code], input[name*=code i]"):
        return False
    _vis(page, "input[data-automation-id*=code i], input[autocomplete=one-time-code], input[name*=code i]").fill(code)
    for sel in ("[data-automation-id=verifyButton]", "button:has-text('Verify')", "button:has-text('Submit')", "button:has-text('Continue')"):
        if _shown(page, sel):
            _press(page, sel)
            _settle(page)
            return True
    page.keyboard.press("Enter")
    _settle(page)
    return True


def get_signed_in(page, db, user_id: str, url: str, log) -> str:
    """On a Workday sign-in page: sign in with the member's account for this site, or make one (with their consent),
    verify it from the Apply Inbox and sign in. Returns the account id."""
    inbox = inbox_for(db, user_id)
    if not inbox or not inbox["accounts_consent_at"]:
        raise NeedsYou("This employer's site needs an account. Turn on “Let Auto Apply make employer accounts for me” under Your Apply Inbox, or apply with the browser extension.")
    site = site_key(page.url or url)
    login = f"{inbox['local']}@{MAIL_DOMAIN}"
    acct = account_for(db, user_id, site)
    if acct and acct["status"] == "active" and acct["secret"]:
        sign_in(page, acct["login"], unseal(acct["secret"], user_id, site))
        if on_sign_in(page):
            err = _error(page)
            set_account(db, str(acct["id"]), "needs_you", "Sign-in didn't work. Sign in yourself (use “Forgot password” if needed).")
            raise NeedsYou(f"Signing in to your account on this employer's site didn't work{f' ({err[:100]})' if err else ''}. Sign in there yourself.")
        set_account(db, str(acct["id"]), "active")
        log("signed in", site)
        return str(acct["id"])
    if acct and acct["status"] in ("needs_you", "failed"):
        raise NeedsYou("Your account on this employer's site needs you (see Your employer accounts). Sign in there yourself.")

    # A run that broke off half way may already have made it: sign in with the password kept then, before making one.
    if acct and acct["secret"]:
        password = unseal(acct["secret"], user_id, site)
        sign_in(page, login, password)
        if not on_sign_in(page):
            set_account(db, str(acct["id"]), "active")
            log("signed in", site)
            return str(acct["id"])
        page.reload(wait_until="domcontentloaded")
        _wait_for(page, STARTED)
        _settle(page, 5_000)
    else:
        password = new_password()
    started = time.time()
    account_id = save_account(db, user_id, site, login, password, "creating")
    try:
        create_account(page, login, password)
    except NeedsYou as e:
        if e.before:  # nothing was made on the site: keep no account for it
            db.execute("delete from employer_accounts where id = %s", (account_id,))
        else:
            set_account(db, account_id, "needs_you", str(e))
        raise
    log("account made", site)
    # Signed straight in, or asked to confirm the email first.
    if not on_sign_in(page) and not re.search(r"verif|confirm|activate|check your (e-?mail|inbox)", read(page, "() => document.body.innerText.slice(0, 3000)"), re.I):
        set_account(db, account_id, "active")
        return account_id
    set_account(db, account_id, "verifying")
    mail = wait_for_mail(db, user_id, started, urlparse(page.url).hostname or "")
    if not mail:
        set_account(db, account_id, "needs_you", "The site's verification email didn't arrive.")
        raise NeedsYou("The employer's site didn't send its verification email to your Apply Inbox in time. Rolearch will try again later, or you can finish it with the browser extension.")
    if mail["links"]:
        back = page.url
        v = page.context.new_page()
        try:
            v.goto(mail["links"][0], wait_until="domcontentloaded", timeout=45_000)
            _settle(v)
            if _robot_check(v):
                raise NeedsYou("The employer's verification page asked for a robot check, which only you can do.")
        finally:
            v.close()
        page.goto(back, wait_until="domcontentloaded", timeout=45_000)
        _wait_for(page, STARTED)  # drawn a moment after it loads: an empty page isn't "signed in"
        _settle(page, 5_000)
    elif mail["codes"]:
        use_code(page, mail["codes"][0])
    log("verified", site)
    if on_sign_in(page):
        sign_in(page, login, password)
    if on_sign_in(page):
        set_account(db, account_id, "needs_you", "Sign-in after verifying didn't work.")
        raise NeedsYou("Rolearch made and verified your account on this employer's site but couldn't sign in. Sign in there yourself (see Your employer accounts for the password).")
    set_account(db, account_id, "active")
    return account_id
