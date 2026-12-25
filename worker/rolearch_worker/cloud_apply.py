"""Cloud apply worker (job agent step 6, db/075, src/lib/cloud-apply.ts).

Runs on Rolearch's own server in a real browser (Playwright Chromium). Two jobs, one application at a time:

  fill   a member asked Rolearch to fill a prepared application. Open the employer's form, put in the member's details,
         resume, cover letter and answers (the same extension/fill.js the browser extension uses, with the same
         Rolearch answers), keep every answer it gave and a picture of the filled form, and STOP. Nothing is sent.
         The website then emails the member, who checks it, can change any answer, and approves it.
  send   the member approved it. Open the form again in a fresh browser, put the same answers in (no new AI answers;
         a question that wasn't there before stops it), check nothing is left empty and no robot check or error shows,
         press the employer's own Submit button once, and record what the employer's page said. Never pressed twice:
         if anything goes wrong after the press it is marked "unconfirmed", never retried.

  auto   the member turned on automatic sending: a filled application is approved by itself (up to their daily
         limit, which the website keeps), and Workday applications are done in one run: make or sign in to the member's
         account on that employer's site with their Apply Inbox address (employer_accounts.py, only with their consent),
         fill every page, and press Submit once.

Rolearch never tries to get past a robot check (CAPTCHA) or a site that blocks automated browsers: those make the
application "needs_you" and the member sends it themselves. Other sign-ins stay with the member too.

Run:  python -m rolearch_worker.cloud_apply            (keeps going; DATABASE_URL and SITE_URL from the environment)
      python -m rolearch_worker.cloud_apply --once     (one application, then stop: for tests)

Several run at once (CLOUD_WORKERS): this command starts that many worker processes, each with its own browser, and
starts one again if it dies. Each application gets its own private browser session. How tasks are handed out, traced,
retried and kept from being sent twice: engine.py. Sites without their own code here: guided.py.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import re
import subprocess
import sys
import time
import traceback
from pathlib import Path
from urllib.parse import urlparse

import httpx
import psycopg

from rolearch_worker import employer_accounts as wd
from rolearch_worker import engine, guided
from rolearch_worker.engine import connect, event, finish, try_again

SITE = os.environ.get("SITE_URL", "https://www.rolearch.com").rstrip("/")
IDLE_SECONDS = int(os.environ.get("CLOUD_IDLE_SECONDS", "15"))
# Forms Rolearch can fill without an account (src/lib/cloud-hosts.ts). CLOUD_EXTRA_HOSTS adds hosts for local tests.
HOSTS = re.compile(r"(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com|hireology\.com|apploi\.com)$", re.I)
EXTRA = {h.strip().lower() for h in os.environ.get("CLOUD_EXTRA_HOSTS", "").split(",") if h.strip()}
WORKERS = max(1, min(int(os.environ.get("CLOUD_WORKERS", "3")), 12))

_here = Path(__file__).resolve()
FILL_JS_PATH = Path(os.environ.get("FILL_JS", "")) if os.environ.get("FILL_JS") else next(
    (p for p in (_here.parent / "fill.js", _here.parents[2] / "extension" / "fill.js") if p.exists()), _here.parent / "fill.js"
)


def log(*parts: object) -> None:
    print(time.strftime("%Y-%m-%d %H:%M:%S"), engine.WORKER, *parts, flush=True)


def allowed_host(url: str) -> bool:
    try:
        u = urlparse(url)
    except ValueError:
        return False
    host = (u.hostname or "").lower()
    if host in EXTRA:
        return u.scheme in ("http", "https")
    return u.scheme == "https" and bool(HOSTS.search(host))


def form_page(url: str) -> str:
    """The page with the form: Lever's and Ashby's job pages have it one step on."""
    u = urlparse(url)
    host = (u.hostname or "").lower()
    path = u.path.rstrip("/")
    if host.endswith("lever.co") and not path.endswith("/apply") and path.count("/") >= 2:
        return f"{u.scheme}://{u.netloc}{path}/apply"
    if host.endswith("ashbyhq.com") and not path.endswith("/application") and path.count("/") >= 2:
        return f"{u.scheme}://{u.netloc}{path}/application"
    return url


def norm(label: str) -> str:
    return re.sub(r"[^a-z0-9]+", " ", (label or "").lower()).strip()


# ---------------------------------------------------------------- website

class Api:
    def __init__(self, app_id: str, key: str) -> None:
        self.client = httpx.Client(base_url=SITE, timeout=90, headers={"Authorization": f"Bearer {app_id}.{key}", "User-Agent": "RolearchCloudApply/1.0"})

    def call(self, action: str, **body: object) -> dict:
        r = self.client.post("/api/cloud-apply/worker", json={"action": action, **body})
        try:
            data = r.json()
        except ValueError:
            data = {"ok": False, "message": f"HTTP {r.status_code}"}
        if r.status_code >= 400 and data.get("ok") is not False:
            data = {"ok": False, "message": f"HTTP {r.status_code}"}
        return data

    def shot(self, page, form_only: bool = True) -> None:
        """A picture of the form (just the form, when the page has one around its Submit button), kept for the member."""
        target = None
        if form_only:
            try:
                target = page.evaluate_handle(
                    "() => { const C = window.__rolearchCloud; const f = C && C.final(); const form = f && f.closest('form');"
                    " return form && form.getBoundingClientRect().height > 300 ? form : null; }"
                ).as_element()
            except Exception:
                target = None
        for quality in (55, 35):
            jpeg = target.screenshot(type="jpeg", quality=quality) if target else page.screenshot(full_page=True, type="jpeg", quality=quality)
            if len(jpeg) <= 2_800_000:
                self.call("shot", jpeg=base64.b64encode(jpeg).decode())
                return

    def close(self) -> None:
        self.client.close()


# ---------------------------------------------------------------- browser

def wrapper(fill_js: str) -> str:
    """fill.js inside its own scope, with a stand-in for the extension's messaging that talks to this worker."""
    return (
        "(() => { if (window.__rolearchCloud) return;\n"
        "const chrome = { runtime: { lastError: undefined, id: 'cloud', sendMessage(msg, cb) {\n"
        "  const done = (x) => { try { cb && cb(x); } catch (e) {} };\n"
        "  if (!msg || msg.type !== 'rolearch-answer' || typeof window.__rolearchBridge !== 'function') return done({ ok: false });\n"
        "  window.__rolearchBridge({ questions: msg.questions || [], url: location.href, title: document.title }).then(done, () => done({ ok: false }));\n"
        "} } };\n"
        + fill_js
        + "\nwindow.__rolearchCloud = { fill: rolearchFill, final: rolearchFinalButton, blockers: rolearchBlockers, text: rolearchButtonText,"
        " date: rolearchDate, thanks: ROLEARCH_THANKS, visible: rolearchVisible };\n})();"
    )


class Bridge:
    """Answers for the form's questions: while filling, from Rolearch (and remembered); while sending, only the
    remembered answers the member approved."""

    def __init__(self, api: Api, replay: list[dict] | None, prior: list[dict] | None = None, pages: int = 1) -> None:
        self.api = api
        self.mode = "send" if replay is not None else "fill"
        # Keyed by question and kind (a form can ask "Country" as a text box and as a list), else by question alone.
        self.replay = {(norm(a.get("label", "")), a.get("kind", "")): a for a in (replay or [])}
        self.by_label = {norm(a.get("label", "")): a for a in (replay or [])}
        self.asked: list[dict] = []  # every question seen, in order, with the answer given
        self.unknown: list[str] = []  # sending: questions that weren't there when it was filled
        self.calls = 0
        self.max_calls = 12 * pages
        self.ai_error = ""
        # Filling again after the member answered what was missing: their own answers win.
        self.prior = {norm(a.get("label", "")): a for a in (prior or []) if a.get("by") == "you"}

    def __call__(self, _source, msg: dict) -> dict:
        self.calls += 1
        if self.calls > self.max_calls:
            return {"ok": False, "message": "Too many questions."}
        qs = [q for q in (msg.get("questions") or []) if isinstance(q, dict)][:40]
        if self.mode == "send":
            out = []
            for q in qs:
                a = self.replay.get((norm(q.get("label", "")), q.get("kind", ""))) or self.by_label.get(norm(q.get("label", "")))
                if a is None:
                    if q.get("required"):
                        self.unknown.append(str(q.get("label", ""))[:120])
                    continue
                if a.get("kind") == "multi":
                    if a.get("values"):
                        out.append({"id": q["id"], "value": "", "values": a["values"]})
                elif str(a.get("value", "")).strip():
                    out.append({"id": q["id"], "value": a["value"], "values": []})
            return {"ok": True, "answers": out}
        # Agreement boxes are never sent to be answered: only the member can agree to something.
        ask = [q for q in qs if q.get("kind") != "agree"]
        r = self.api.call("answer", url=msg.get("url", ""), title=msg.get("title", ""), questions=ask) if ask else {"ok": True, "answers": []}
        if not r.get("ok"):
            self.ai_error = str(r.get("message") or "Couldn't answer the questions.")
            r = {"ok": False, "answers": [], "message": self.ai_error}
        got = {a.get("id"): a for a in r.get("answers") or []}
        for q in qs:
            a = got.get(q.get("id")) or {}
            mine = self.prior.get(norm(q.get("label", "")))
            if q.get("kind") == "agree" and not mine:
                a = {}
                got.pop(q.get("id"), None)
            if mine:
                a = {"id": q.get("id"), "value": mine.get("value", ""), "values": mine.get("values") or []}
                got[q.get("id")] = a
            value = str(a.get("value", "") or "")
            values = [str(v) for v in a.get("values") or []]
            entry = {
                "label": str(q.get("label", ""))[: 1500 if q.get("kind") == "agree" else 400],
                "kind": str(q.get("kind", "text")),
                "options": [str(o)[:160] for o in (q.get("options") or [])][:80],
                "required": bool(q.get("required")),
                "value": value,
                "values": values,
                "by": ("you" if mine else "ai") if (value.strip() or values) else "",
            }
            # Asked again (a second look at the page): keep one entry per question and kind.
            same = next((i for i, x in enumerate(self.asked) if norm(x["label"]) == norm(entry["label"]) and x["kind"] == entry["kind"]), None)
            if same is None:
                self.asked.append(entry)
            elif entry["by"] or not self.asked[same]["by"]:
                self.asked[same] = entry
        if r.get("ok"):
            r["answers"] = list(got.values())
        return r


def read_only(request) -> bool:
    """A request that only reads: GET/HEAD/OPTIONS, or a POST carrying GraphQL queries (never a mutation)."""
    if request.method in ("GET", "HEAD", "OPTIONS"):
        return True
    if request.method != "POST" or "graphql" not in request.url.lower():
        return False
    try:
        body = json.loads(request.post_data or "")
    except (ValueError, TypeError):
        return False
    ops = body if isinstance(body, list) else [body]
    for op in ops:
        q = str(op.get("query", "")).lstrip() if isinstance(op, dict) else ""
        # "query Name(...) {" or a bare "{ ... }" selection; anything else (mutation, subscription, persisted ops) is blocked.
        if not (re.match(r"query\b", q) or q.startswith("{")) or re.search(r"\bmutation\b", q):
            return False
    return bool(ops)


def open_form(page, url: str) -> str | None:
    """Open the application form; returns the problem, if any."""
    page.goto(form_page(url), wait_until="domcontentloaded", timeout=45_000)
    try:
        page.wait_for_load_state("networkidle", timeout=15_000)
    except Exception:
        pass
    if not allowed_host(page.url):
        # An employer's own page with a Greenhouse (or Lever/Ashby) form inside: open the form itself.
        src = page.evaluate(
            "() => [...document.querySelectorAll('iframe')].map(f => f.src).find(s => /greenhouse\\.io|lever\\.co|ashbyhq\\.com/i.test(s || '')) || ''"
        )
        if not src or not allowed_host(src):
            return "This employer’s form isn’t one Rolearch can fill on its server yet. Use the browser extension."
        page.goto(src, wait_until="domcontentloaded", timeout=45_000)
        try:
            page.wait_for_load_state("networkidle", timeout=15_000)
        except Exception:
            pass
    try:  # forms drawn by the page's own script (Ashby) show up a moment later
        page.wait_for_selector("input, textarea, select", timeout=12_000)
    except Exception:
        pass
    if page.locator("input[type=password]:visible").count():
        return "This employer asks you to sign in, which only you can do. Use the browser extension."
    return None


def run_fill(page, data: dict, auto: bool = False) -> dict:
    return page.evaluate("async ([d, auto]) => await window.__rolearchCloud.fill(d, { watch: false, auto })", [data, auto])


class Writes:
    """The page's own uploads and saves still on their way (Ashby saves every answer as it is typed). Submit is pressed
    only once they have finished, so the employer gets the resume and every answer."""

    def __init__(self, page) -> None:
        self.page = page
        self.open: set = set()
        page.on("request", lambda r: self.open.add(r) if r.method not in ("GET", "HEAD", "OPTIONS") else None)
        page.on("requestfinished", lambda r: self.open.discard(r))
        page.on("requestfailed", lambda r: self.open.discard(r))

    def settle(self, seconds: int = 30) -> None:
        quiet = 0
        for _ in range(seconds * 2):
            self.page.wait_for_timeout(500)
            quiet = 0 if self.open else quiet + 1
            if quiet >= 3:
                return


def visible_captcha(page) -> bool:
    return wd._robot_check(page)


def page_state(page) -> dict:
    return page.evaluate(
        "() => { const C = window.__rolearchCloud; const f = C.final(); const b = C.blockers();"
        " document.getElementById('rolearch-pill')?.remove();"
        " return { final: f ? C.text(f).slice(0, 40) : '', blockers: b, url: location.href }; }"
    )


def private_session(browser):
    """A browser session of its own for one application: no cookies, files or sign-ins shared with any other. It can only
    open pages on the open web, never this server's own network."""
    ctx = browser.new_context(viewport={"width": 1280, "height": 900}, locale="en-US")
    ctx.route(lambda url: not engine.public_url(url), lambda route: route.abort())
    return ctx


def consented(db, row: dict) -> bool:
    box = wd.inbox_for(db, str(row["user_id"]))
    return bool(box and box["accounts_consent_at"] and box["use_for_applications"])


def answers_of(row: dict) -> list[dict]:
    a = row.get("answers")
    return a if isinstance(a, list) else json.loads(a or "[]")


def unanswered(bridge: Bridge) -> int:
    return sum(1 for a in bridge.asked if a["required"] and not (a["value"].strip() or a["values"]))


def needs_answers(db, row: dict, n: int, **cols: object) -> None:
    """Paused for the member's answers; it is filled again from the start once they give them."""
    finish(db, row, "filled", "questions", partial=True, filled_at=True, note=f"{n} {'question needs' if n == 1 else 'questions need'} your answer. Answer {'it' if n == 1 else 'them'} and Rolearch fills in the rest.", **cols)


def press_submit(db, row: dict, api: Api, page, button, **cols: object) -> None:
    """Press the employer's Submit button, once, and record what the employer's page said. The press is written down
    first (engine.may_press), so whatever happens next it can't be pressed again for this job."""
    thanked = bool(guided.THANKS.search(guided.body_text(page)))
    if not engine.may_press(db, row):
        return finish(db, row, "needs_you", "duplicate", note="Not sent: Rolearch already sent an application for this job. Watch your Apply Inbox and email for the employer’s reply.", **cols)
    db.execute("update cloud_applies set status = 'submitting', updated_at = now() where id = %s", (row["id"],))
    outcome = "unconfirmed"
    try:
        try:
            button.click(timeout=10_000)
        except Exception:  # noqa: BLE001
            log("submit press", row["id"], "didn't return cleanly")  # it may still have gone through: look, don't press again
        outcome = guided.watch_result(page, thanked)
        page = page.context.pages[-1]
        if outcome == "unconfirmed" and page.evaluate("() => window.__rolearchCloud ? window.__rolearchCloud.blockers().length : 0"):
            outcome = "error"
    except Exception:  # noqa: BLE001
        pass
    try:
        api.shot(page, form_only=False)  # the employer's reply
    except Exception:  # noqa: BLE001
        pass
    if outcome == "sent":
        api.call("sent")
        return finish(db, row, "sent", sent_at=True, note="Sent. The employer confirmed your application.", **cols)
    if outcome == "human":
        return finish(db, row, "needs_you", "human_code", note="Everything was filled in, but the employer emailed a code to check that you’re a person, so it isn’t sent. Finish it in your own browser. If it asks for a code there, the code is in your Apply Inbox.", **cols)
    if outcome == "captcha":
        return finish(db, row, "needs_you", "captcha", note="After Submit, the employer asked for a robot check (CAPTCHA), so it wasn’t sent. Open it with the browser extension to send it yourself.", **cols)
    if outcome == "error":
        shown = wd._error(page)[:150]
        return finish(db, row, "needs_you", "rejected", note=f"Rolearch pressed Submit, but the employer’s page then showed a problem{f' ({shown})' if shown else ''}, so it probably wasn’t sent. Open the application to check it and send it yourself.", **cols)
    return finish(db, row, "unconfirmed", "unconfirmed", note="Rolearch pressed Submit but the employer’s page didn’t confirm it. Watch your Apply Inbox and email for their confirmation before applying again.", **cols)


def do_guided(browser, db, row: dict, key: str, fill_js: str) -> None:
    """An employer's site Rolearch has no code of its own for (guided.py). Filling: go through every page and stop at
    Submit (or, with automatic sending on, press it). Sending: go through again with the approved answers and press it."""
    api = Api(str(row["id"]), key)
    ctx = private_session(browser)
    sending = row["status"] == "submitting"
    keep: dict = {}
    try:
        bridge = Bridge(api, answers_of(row) if sending else None, answers_of(row), pages=14)
        ctx.expose_binding("__rolearchBridge", bridge)
        ctx.add_init_script(wrapper(fill_js))
        page = ctx.new_page()
        page.set_default_timeout(30_000)
        page.goto(row["apply_url"], wait_until="domcontentloaded", timeout=45_000)
        wd._settle(page)
        got = api.call("fill", url=page.url)
        if not got.get("ok"):
            raise RuntimeError(str(got.get("message", ""))[:200])
        data = got["data"]
        data["autoNext"] = False
        data["askAgree"] = True
        try:
            page, button = guided.drive(page, api, bridge, data, row, db, run_fill, keep)
        except wd.NeedsYou as e:
            code = getattr(e, "code", "sign_in")
            page = ctx.pages[-1]
            if code == "workday":
                # The company's careers site led to its Workday site: do_workday takes it from there. The task now points at
                # that job, so the one-send record matches the same job found through its Workday link.
                db.execute("update cloud_applies set apply_url = %s, form_url = '', guided = false where id = %s", (str(e), row["id"]))
                event(db, row, "workday")
                db.execute("update cloud_applies set status = %s, attempts = 0, run_key_hash = null, updated_at = now() where id = %s and worker = %s", ("approved" if sending else "queued", row["id"], engine.WORKER))
                return None
            if sending:
                keep = {}  # the approved answers stay as they are
            if code == "questions":
                api.shot(page, form_only=False)
                return needs_answers(db, row, unanswered(bridge), **keep)
            if code == "sent_early":
                engine.may_press(db, row)
                db.execute("update cloud_applies set status = 'submitting' where id = %s", (row["id"],))
                api.shot(page, form_only=False)
                api.call("sent")
                return finish(db, row, "sent", "sent_early", sent_at=True, note="This employer’s form sent your application from its last “Next” button, without a separate Submit step. The employer confirmed it.", **keep)
            if code not in ("captcha", "blocked"):
                api.shot(page, form_only=False)
            return finish(db, row, "needs_you", code, note=str(e)[:600], **keep)
        keep["form_url"] = page.url[:1000]
        if sending:
            return press_submit(db, row, api, page, button)
        api.shot(page, form_only=False)
        if row["auto"]:
            return press_submit(db, row, api, page, button, filled_at=True, partial=False, **keep)
        finish(db, row, "filled", filled_at=True, partial=False, note="", **keep)
    finally:
        ctx.close()
        api.close()


def do_fill(browser, db, row: dict, key: str, fill_js: str) -> None:
    api = Api(str(row["id"]), key)
    ctx = private_session(browser)
    # While filling, nothing leaves for the employer: the browser may only read (GET, or a GraphQL query such as the
    # one Ashby loads its form with), so no upload, form post, mutation or draft-save reaches them before approval.
    ctx.route("**/*", lambda route: route.fallback() if read_only(route.request) else route.abort())
    try:
        bridge = Bridge(api, None, answers_of(row))

        def hand_over(code: str, note: str) -> None:
            """Not a form this simple path can do: the AI-guided one takes it, if the member allows accounts and drafts."""
            if consented(db, row):
                db.execute("update cloud_applies set guided = true where id = %s", (row["id"],))
                event(db, row, "guided", code)
                db.execute("update cloud_applies set status = 'queued', attempts = 0, run_key_hash = null, updated_at = now() where id = %s and worker = %s", (row["id"], engine.WORKER))
            else:
                finish(db, row, "needs_you", code, note=note)

        ctx.expose_binding("__rolearchBridge", bridge)
        ctx.add_init_script(wrapper(fill_js))
        page = ctx.new_page()
        page.set_default_timeout(30_000)
        problem = open_form(page, row["apply_url"])
        if problem:
            return hand_over("sign_in", problem)
        got = api.call("fill", url=page.url)
        if not got.get("ok"):
            raise RuntimeError(str(got.get("message", ""))[:200])
        data = got["data"]
        data["autoNext"] = False
        data["askAgree"] = True
        r = run_fill(page, data)
        if r.get("framed") and allowed_host(r["framed"]):
            page.goto(r["framed"], wait_until="domcontentloaded", timeout=45_000)
            r = run_fill(page, data)
        if r.get("noForm") or r.get("framed"):
            return hand_over("no_form", "Rolearch couldn’t find the application form on that page. Use the browser extension.")
        time.sleep(2)
        r2 = run_fill(page, data, auto=True)  # questions that appear after an answer
        if bridge.ai_error and not bridge.asked:
            raise RuntimeError(f"answers: {bridge.ai_error}"[:200])
        time.sleep(1)
        state = page_state(page)
        if visible_captcha(page):
            return finish(db, row, "needs_you", "captcha", note="This form has a robot check (CAPTCHA), so only you can send it. Open it with the browser extension: it fills everything for you.")
        if not state["final"]:
            return hand_over("pages", "This form has more than one page. Turn on “Let Auto Apply make employer accounts for me” under Your Apply Inbox so Rolearch can work through it, or use the browser extension.")
        asked = {norm(a["label"]) for a in bridge.asked}
        left = list(dict.fromkeys([*(r.get("left") or []), *(r2.get("left") or [])]))
        cant = [x for x in left if norm(x) not in asked and not any(norm(x) in k or k in norm(x) for k in asked if k)]
        # "From your details": what was filled from the member's details, not the questions Rolearch answered (fill.js
        # lists both, shortening long labels with "…").
        answered_labels = [norm(a["label"]) for a in bridge.asked]
        filled = [x for x in dict.fromkeys([*(r.get("filled") or []), *(r2.get("filled") or [])]) if not any(k.startswith(norm(x.rstrip("…"))) for k in answered_labels)][:40]
        api.shot(page)
        if cant:
            note = f"Rolearch couldn’t fill: {'; '.join(cant[:4])}. Open the application with the browser extension to finish it."
            return finish(db, row, "needs_you", "fields", note=note[:600], answers=bridge.asked, filled=filled, form_url=page.url[:1000])
        need = unanswered(bridge)
        note = f"{need} {'question needs' if need == 1 else 'questions need'} your answer before it can be sent." if need else ""
        if row.get("auto") and not need:
            # Automatic sending is on: approved by itself; the send run (approved ones go first) sends it next.
            return finish(db, row, "approved", filled_at=True, approved_at=True, note="", answers=bridge.asked, filled=filled, form_url=page.url[:1000])
        finish(db, row, "filled", "questions" if need else "", human=bool(need), filled_at=True, note=note, answers=bridge.asked, filled=filled, form_url=page.url[:1000])
    finally:
        ctx.close()
        api.close()


def do_send(browser, db, row: dict, key: str, fill_js: str) -> None:
    api = Api(str(row["id"]), key)
    ctx = private_session(browser)
    try:
        bridge = Bridge(api, answers_of(row))
        ctx.expose_binding("__rolearchBridge", bridge)
        ctx.add_init_script(wrapper(fill_js))
        page = ctx.new_page()
        page.set_default_timeout(30_000)
        writes = Writes(page)
        problem = open_form(page, row["form_url"] or row["apply_url"])
        if problem:
            return finish(db, row, "needs_you", "sign_in", note=problem)
        got = api.call("fill", url=page.url)
        if not got.get("ok"):
            raise RuntimeError(str(got.get("message", ""))[:200])
        data = got["data"]
        data["autoNext"] = False
        data["askAgree"] = True
        run_fill(page, data)
        # The resume is really uploaded now, and some forms redraw themselves after that: let the page settle and look
        # again, up to three times. Only what the last look still finds empty or new stops the send.
        for _ in range(3):
            writes.settle()
            bridge.unknown.clear()
            r = run_fill(page, data, auto=True)
            writes.settle()
            state = page_state(page)
            if not (bridge.unknown or r.get("left") or state["blockers"]):
                break
        if bridge.unknown:
            return finish(db, row, "needs_you", "changed", note=f"The form changed since Rolearch filled it (new question: {bridge.unknown[0][:100]}). Open it with the browser extension to send it.")
        if visible_captcha(page):
            return finish(db, row, "needs_you", "captcha", note="The employer’s page asked for a robot check (CAPTCHA), which only you can do. Open it with the browser extension to send it.")
        left = r.get("left") or []
        if state["blockers"] or not state["final"] or left:
            why = "; ".join(state["blockers"]) or ("the Submit button wasn’t there" if not state["final"] else f"{len(left)} questions were left empty")
            return finish(db, row, "needs_you", "fields", note=f"Not sent: {why}. Open it with the browser extension to send it."[:600])

        # Approved by the member: press the employer's own Submit button, once.
        button = page.evaluate_handle("() => window.__rolearchCloud.final()").as_element()
        if not button:
            return finish(db, row, "needs_you", "no_form", note="Not sent: the Submit button wasn’t there. Open it with the browser extension to send it.")
        press_submit(db, row, api, page, button)
    finally:
        ctx.close()
        api.close()


HEADER_JS = "() => { const h = document.querySelector('[data-automation-id=pageHeader], [data-automation-id=progressBarActiveStep], h2, h1'); return h ? h.innerText.trim() : ''; }"
NEXT_BUTTON = "[data-automation-id=bottom-navigation-next-button]"


def do_workday(browser, db, row: dict, key: str, fill_js: str) -> None:
    """An application on an employer's Workday site: sign in (or make the member's account there, with their consent)
    and fill every page. Filling stops at Submit for the member's approval, or presses it when automatic sending is on.
    Sending goes through the pages again with the approved answers and presses it."""
    api = Api(str(row["id"]), key)
    ctx = private_session(browser)
    sending = row["status"] == "submitting"
    keep = {}  # what to record with the outcome

    def stop(code: str, note: str) -> None:
        finish(db, row, "needs_you", code, note=note[:600], **keep)

    def signed(name: str, detail: str = "") -> None:
        log(name, detail)
        event(db, row, {"signed in": "sign_in", "account made": "account_made", "verified": "verify_ok"}.get(name, name))

    try:
        bridge = Bridge(api, answers_of(row) if sending else None, answers_of(row), pages=14)
        ctx.expose_binding("__rolearchBridge", bridge)
        ctx.add_init_script(wrapper(fill_js))
        page = ctx.new_page()
        page.set_default_timeout(30_000)
        try:
            wd.start_application(page, row["apply_url"])
            if wd.on_sign_in(page):
                account_id = wd.get_signed_in(page, db, str(row["user_id"]), row["apply_url"], signed)
                db.execute("update cloud_applies set account_id = %s where id = %s", (account_id, row["id"]))
                wd._wait_for(page, f"{NEXT_BUTTON}, {wd.APPLY}, {wd.MANUALLY}")
                if not page.locator(NEXT_BUTTON).count():
                    wd.start_application(page, row["apply_url"])  # signed in, but back on the job page
                    if wd.on_sign_in(page):
                        raise wd.NeedsYou("The employer's site asked to sign in again. Sign in there yourself (see Your employer accounts).")
        except wd.NeedsYou as e:
            why = str(e)
            return stop(getattr(e, "code", "") or "blocked" if getattr(e, "code", "") or "blocks automated" in why else "captcha" if "robot check" in why else "sign_in", why)
        got = api.call("fill", url=page.url)
        if not got.get("ok"):
            raise RuntimeError(str(got.get("message", ""))[:200])
        data = got["data"]
        data["autoNext"] = False
        data["askAgree"] = True
        filled: list[str] = []
        last = ""
        same = 0
        for _step in range(14):
            wd._wait_for(page, NEXT_BUTTON)
            wd._settle(page, 8_000)
            if wd._robot_check(page):
                return stop("captcha", "The employer's page asked for a robot check (CAPTCHA), which only you can do. Open it with the browser extension to finish it.")
            r = run_fill(page, data)
            time.sleep(1.5)
            r2 = run_fill(page, data, auto=True)
            filled += [x for x in [*(r.get("filled") or []), *(r2.get("filled") or [])] if x not in filled]
            if bridge.unknown:
                return stop("changed", f"The form changed since Rolearch filled it (new question: {bridge.unknown[0][:100]}). Open it with the browser extension to send it.")
            if not sending:
                keep.update(answers=bridge.asked, filled=filled[:40], form_url=page.url[:1000])
            asked = {norm(a["label"]) for a in bridge.asked}
            left = list(dict.fromkeys([*(r.get("left") or []), *(r2.get("left") or [])]))
            cant = [x for x in left if norm(x) not in asked and not any(norm(x) in k or k in norm(x) for k in asked if k)]
            if cant:
                api.shot(page, form_only=False)
                return stop("fields", f"Rolearch couldn’t fill: {'; '.join(cant[:4])}. Open the application to finish it (your account there is under Your employer accounts).")
            if unanswered(bridge):
                api.shot(page, form_only=False)
                return needs_answers(db, row, unanswered(bridge), **keep)
            nxt = page.locator(NEXT_BUTTON)
            label = nxt.first.inner_text(timeout=3_000).strip() if nxt.count() else ""
            if not label:
                api.shot(page, form_only=False)
                return stop("no_form", "Rolearch couldn’t find the next step on the employer's page. Open the application to finish it.")
            if re.search(r"submit", label, re.I):
                event(db, row, "last_page")
                button = wd._vis(page, NEXT_BUTTON)
                if sending:
                    return press_submit(db, row, api, page, button)
                api.shot(page, form_only=False)
                if row["auto"]:
                    return press_submit(db, row, api, page, button, filled_at=True, partial=False, **keep)
                return finish(db, row, "filled", filled_at=True, partial=False, note="", **keep)
            header = wd.read(page, HEADER_JS)
            wd._press(page, NEXT_BUTTON)
            wd._settle(page, 8_000)
            err = wd._error(page)
            last = wd.read(page, HEADER_JS)
            event(db, row, "page", last[:80])
            if last == header:
                same += 1
                if same >= 2 or err:
                    api.shot(page, form_only=False)
                    return stop("stuck", f"The employer's page didn't move on{f' ({err[:150]})' if err else ''}. Open the application to finish it.")
            else:
                same = 0
        return stop("stuck", f"The application had more pages than expected (last one: {last[:60]}). Open it to finish it.")
    finally:
        ctx.close()
        api.close()


def work_on(browser, db, row: dict, key: str, fill_js: str) -> None:
    if wd.is_workday(row["apply_url"]):
        do = do_workday
    elif row["guided"] or not (allowed_host(row["apply_url"]) or "gh_jid=" in row["apply_url"]):
        if not row["guided"]:
            db.execute("update cloud_applies set guided = true where id = %s", (row["id"],))
        do = do_guided
    else:
        do = do_send if row["status"] == "submitting" else do_fill
    if do is not do_fill and do is not do_send and not consented(db, row):
        return finish(db, row, "needs_you", "sign_in", note="This employer’s site needs an account or saves a draft as it goes. Turn on “Let Auto Apply make employer accounts for me” under Your Apply Inbox, or use the browser extension.")
    do(browser, db, row, key, fill_js)


def run_worker(args) -> int:
    from playwright.sync_api import sync_playwright

    fill_js = FILL_JS_PATH.read_text(encoding="utf-8")
    log("up; site", SITE)
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=not args.headed)
        beaten = 0.0
        try:
            while True:
                did = False
                try:
                    with connect() as db:
                        if time.time() - beaten > 60:
                            engine.beat(db)
                            engine.recover(db)
                            beaten = time.time()
                        got = engine.claim(db)
                        if got:
                            row, key = got
                            did = True
                            engine.beat(db, row["id"])
                            event(db, row, "started", row["status"])
                            log("start", row["status"], row["id"])
                            try:
                                work_on(browser, db, row, key, fill_js)
                            except Exception as e:  # noqa: BLE001
                                # Only this application is affected. Sent or not is the ledger's word, not a guess.
                                log("error", row["id"], type(e).__name__, str(e)[:200])
                                traceback.print_exc()
                                if db.execute("select 1 from application_submits where apply_id = %s", (row["id"],)).fetchone():
                                    finish(db, row, "unconfirmed", "broke", note=engine.UNCONFIRMED)
                                else:
                                    try_again(db, row, type(e).__name__, "Rolearch couldn’t finish this one after 3 tries. Nothing was sent. Use the browser extension.")
                            done = db.execute("select status from cloud_applies where id = %s", (row["id"],)).fetchone()
                            log("done", row["id"], done["status"] if done else "?")
                            engine.beat(db, done=True)
                            if not browser.is_connected():
                                browser = p.chromium.launch(headless=not args.headed)
                except psycopg.Error as e:
                    log("database", type(e).__name__, str(e)[:200])
                if args.once:
                    if not did:
                        log("nothing to do")
                    return 0
                if not did:
                    time.sleep(IDLE_SECONDS)
        finally:
            browser.close()


def supervise(n: int, extra: list[str]) -> int:
    """n worker processes. One that dies gives its task back (or marks it unconfirmed, if Submit was pressed) and is
    started again; the others carry on."""
    host = os.environ.get("HOSTNAME", "local")[:12]
    names = [f"{host}-{i + 1}" for i in range(n)]

    def start(name: str) -> subprocess.Popen:
        return subprocess.Popen([sys.executable, "-m", "rolearch_worker.cloud_apply", "--worker", *extra], env={**os.environ, "WORKER_NAME": name})

    running = {name: start(name) for name in names}
    log("supervisor up;", n, "workers")
    try:
        while True:
            time.sleep(5)
            for name, proc in running.items():
                if proc.poll() is None:
                    continue
                log("worker", name, "stopped with", proc.returncode, "- starting it again")
                try:
                    with connect() as db:
                        engine.recover(db, name)
                except psycopg.Error as e:
                    log("database", type(e).__name__)
                running[name] = start(name)
    finally:
        for proc in running.values():
            proc.terminate()


def main() -> int:
    ap = argparse.ArgumentParser(prog="rolearch_worker.cloud_apply")
    ap.add_argument("--once", action="store_true", help="one application, then stop")
    ap.add_argument("--headed", action="store_true", help="show the browser (local tests)")
    ap.add_argument("--worker", action="store_true", help="one worker (the supervisor starts these)")
    args = ap.parse_args()
    if args.once or args.worker:
        return run_worker(args)
    return supervise(WORKERS, ["--headed"] if args.headed else [])


if __name__ == "__main__":
    sys.exit(main())
