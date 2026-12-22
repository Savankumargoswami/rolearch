"""The Auto Apply task engine (db/077): which worker takes which application, what is written down about it, when it is
tried again, and the guard that makes sending twice impossible.

The queue is the cloud_applies table itself. Several workers run at once, each with its own browser; a task goes to
exactly one of them. Rules when handing out tasks:
  - approved applications (to send) go before new ones (to fill);
  - a member's applications are sent one at a time, and never two at once on the same site (they share an account there);
  - at most HOST_CAP browsers on one site at a time, so no employer's site is flooded;
  - members take turns: one with nothing running goes before one with several.
"""

from __future__ import annotations

import hashlib
import ipaddress
import json
import os
import re
import secrets
from urllib.parse import parse_qsl, urlencode, urlparse

import psycopg
from psycopg.rows import dict_row

WORKER = os.environ.get("WORKER_NAME", "worker-1")
HOST_CAP = int(os.environ.get("CLOUD_HOST_CAP", "2"))
STALE_MINUTES = 25
TRIES = 3
BACKOFF_MINUTES = (1, 5)
_CLAIM_LOCK = 770077

UNCONFIRMED = "Rolearch may have sent this but couldn’t see the employer’s reply. Watch your Apply Inbox and email for their confirmation before applying again."


def connect() -> psycopg.Connection:
    return psycopg.connect(os.environ["DATABASE_URL"], autocommit=True, row_factory=dict_row, prepare_threshold=None)


# ---------------------------------------------------------------- trace

def event(db, row: dict, name: str, detail: str = "") -> None:
    """One line of the task's trace. Never pass answers, passwords or codes."""
    db.execute(
        "insert into cloud_apply_events (apply_id, user_id, event, detail, worker) values (%s, %s, %s, %s, %s)",
        (row["id"], row["user_id"], name[:40], detail[:300], WORKER),
    )
    db.execute("update cloud_applies set step = %s where id = %s", (name[:40], row["id"]))


def beat(db, apply_id: object = None, done: bool = False) -> None:
    db.execute(
        """insert into apply_workers (name, apply_id, done) values (%s, %s, 0)
           on conflict (name) do update set seen_at = now(), apply_id = excluded.apply_id, done = apply_workers.done + %s""",
        (WORKER, apply_id, 1 if done else 0),
    )


# ---------------------------------------------------------------- queue

def claim(db) -> tuple[dict, str] | None:
    key = secrets.token_urlsafe(40)
    h = hashlib.sha256(key.encode()).hexdigest()
    with db.transaction():
        # One worker picks at a time, so the "nothing else running there" checks can't be raced.
        db.execute("select pg_advisory_xact_lock(%s)", (_CLAIM_LOCK,))
        for want, to in (("approved", "submitting"), ("queued", "filling")):
            row = db.execute(
                """with running as (select user_id, host, status from cloud_applies where status in ('filling', 'submitting'))
                   update cloud_applies set status = %(to)s, claimed_at = now(), attempts = attempts + 1, run_key_hash = %(h)s, worker = %(w)s, updated_at = now()
                   where id = (
                     select c.id from cloud_applies c
                     where c.status = %(want)s and c.run_after <= now()
                       and not exists (select 1 from running r where r.user_id = c.user_id and (r.host = c.host or (%(to)s = 'submitting' and r.status = 'submitting')))
                       and (select count(*) from running r where r.host = c.host) < %(cap)s
                     order by (select count(*) from running r where r.user_id = c.user_id), coalesce(c.approved_at, c.queued_at)
                     limit 1 for update skip locked)
                   returning id, user_id, pick_id, status, apply_url, form_url, answers, attempts, auto, guided""",
                {"to": to, "want": want, "h": h, "w": WORKER, "cap": HOST_CAP},
            ).fetchone()
            if row:
                return row, key
    return None


def finish(db, row: dict, status: str, problem: str = "", **cols: object) -> None:
    """The task's outcome. Only while this worker still has it: a worker that was given up on can't overwrite another's."""
    sets = ["status = %s", "problem = %s", "run_key_hash = null", "updated_at = now()"]
    vals: list[object] = [status, problem]
    if (status == "needs_you" and problem not in ("closed", "duplicate", "already")) or cols.get("partial"):
        sets.append("human = true")
    if status in ("filled", "approved"):
        sets.append("attempts = 0")
    for k, v in cols.items():
        if k in ("filled_at", "sent_at", "approved_at"):
            sets.append(f"{k} = now()")
            continue
        sets.append(f"{k} = %s")
        vals.append(json.dumps(v) if k in ("answers", "filled") else v)
    vals += [row["id"], WORKER]
    done = db.execute(f"update cloud_applies set {', '.join(sets)} where id = %s and worker = %s and status in ('filling', 'submitting') returning id", vals).fetchone()
    if done:
        event(db, row, status, problem)


def try_again(db, row: dict, why: str, give_up: str) -> None:
    """A passing problem (the site timed out, the browser crashed) before anything was sent: try later, up to 3 times."""
    if row["attempts"] >= TRIES:
        return finish(db, row, "failed", problem="broke", note=give_up)
    back = "approved" if row["status"] == "submitting" else "queued"
    wait = BACKOFF_MINUTES[min(row["attempts"] - 1, len(BACKOFF_MINUTES) - 1)]
    event(db, row, "retry", f"{why} (in {wait} min)")
    db.execute(
        "update cloud_applies set status = %s, run_key_hash = null, run_after = now() + make_interval(mins => %s), updated_at = now() where id = %s and worker = %s",
        (back, wait, row["id"], WORKER),
    )


def recover(db, worker: str | None = None) -> None:
    """Tasks whose worker stopped mid-way: all of `worker`'s (it just died), or any held too long. If Submit was pressed
    (the ledger knows) it is never tried again; otherwise nothing was sent, so it goes back in the queue."""
    who = "c.worker = %(w)s" if worker else "c.claimed_at < now() - make_interval(mins => %(m)s)"
    db.execute(
        f"""update cloud_applies c set run_key_hash = null, updated_at = now(), run_after = now() + interval '1 minute',
              status = case when s.apply_id is not null then 'unconfirmed' when c.attempts >= %(t)s then 'failed'
                            when c.status = 'submitting' then 'approved' else 'queued' end,
              problem = case when s.apply_id is not null or c.attempts >= %(t)s then 'broke' else '' end,
              note = case when s.apply_id is not null then %(u)s when c.attempts >= %(t)s then 'Rolearch couldn’t finish this one. Nothing was sent. Apply with the browser extension.' else c.note end
            from cloud_applies x left join application_submits s on s.apply_id = x.id
            where x.id = c.id and c.status in ('filling', 'submitting') and {who}""",
        {"w": worker, "m": STALE_MINUTES, "t": TRIES, "u": UNCONFIRMED},
    )


# ---------------------------------------------------------------- never twice

_NOISE = re.compile(r"^(utm_|gh_src$|src$|source$|ref$|referrer$|lever-|trk|gclid|fbclid|iis|iisn|mode$)", re.I)


def job_key(url: str) -> str:
    """The same job, however its link is written: host, path without the form step, and the parameters that name a job."""
    u = urlparse(url)
    host = (u.netloc or "").lower().removeprefix("www.")
    path = re.sub(r"^/[a-z]{2}-[A-Z]{2}(?=/)", "", u.path)
    path = re.sub(r"/(apply|application)(/(applymanually|autofillwithresume|uselastapplication))?$", "", path.rstrip("/"), flags=re.I).lower()
    q = urlencode(sorted((k.lower(), v) for k, v in parse_qsl(u.query) if not _NOISE.match(k)))
    return f"{host}{path}{'?' + q if q else ''}"[:600]


def may_press(db, row: dict) -> bool:
    """Call right before pressing Submit. False: this member's application for this job was already sent, so don't."""
    got = db.execute(
        "insert into application_submits (user_id, job_key, apply_id) values (%s, %s, %s) on conflict do nothing returning job_key",
        (row["user_id"], job_key(row["apply_url"]), row["id"]),
    ).fetchone()
    event(db, row, "pressed" if got else "duplicate_stopped")
    return bool(got)


# ---------------------------------------------------------------- where a browser may go

_LOCAL_OK = {h.strip().lower() for h in f"{os.environ.get('CLOUD_EXTRA_HOSTS', '')},{os.environ.get('WORKDAY_TEST_HOSTS', '')}".split(",") if h.strip()}


def public_url(url: str) -> bool:
    """An address on the open web: never this server's own network, whatever a job link or an email says."""
    try:
        u = urlparse(url)
    except ValueError:
        return False
    if u.scheme in ("data", "blob", "about"):
        return True
    host = (u.hostname or "").lower()
    if host in _LOCAL_OK:
        return True
    if u.scheme not in ("http", "https", "ws", "wss") or "." not in host or host.endswith((".local", ".internal", ".localhost")):
        return False
    try:
        return ipaddress.ip_address(host).is_global
    except ValueError:
        return True
