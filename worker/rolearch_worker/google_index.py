"""Tells Google about new and closed job pages through the Indexing API, which Google offers for job postings.

Google allows 200 notices a day by default. Each run sends:
  - URL_DELETED for jobs we announced that have closed since (their page now answers 404), up to a quarter of the budget;
  - URL_UPDATED for the newest open jobs not announced yet, jobs that show pay first, picked by the same rules as the
    sitemaps (a real description, not a talent-pool sign-up).
What was sent is kept in public.google_index_notices (db/063), so no job is announced twice.

Needs GOOGLE_INDEXING_KEY: the service account's JSON key, as one string. That account must be an owner of the
rolearch.com property in Search Console. The key is never printed.
"""

from __future__ import annotations

import base64
import json
import os
import time

import httpx

SITE = "https://www.rolearch.com"
TOKEN_URL = "https://oauth2.googleapis.com/token"
PUBLISH_URL = "https://indexing.googleapis.com/v3/urlNotifications:publish"
SCOPE = "https://www.googleapis.com/auth/indexing"

# Same rules as refresh_sitemap_pages (db/056): a description of roughly 300 characters or more, and a real job.
_ELIGIBLE = """
  j.status = 'open'
  and coalesce(pg_column_size(j.description), 0) >= 200
  and j.title !~* '(talent (community|pool|network)|general application|open application|expression of interest|future opportunit|join our team)'
  and not exists (select 1 from public.google_index_notices n where n.job_id = j.id)
  -- Some employers date a job ahead (2027): newest-first would send those every day before anything else.
  and j.posted_at <= now() + interval '1 day'
"""


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def signed_assertion(key: dict, now: int | None = None) -> str:
    """The service account's signed JWT (RS256), exchanged for an access token."""
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import padding

    now = int(now if now is not None else time.time())
    header = {"alg": "RS256", "typ": "JWT", "kid": key.get("private_key_id", "")}
    claims = {"iss": key["client_email"], "scope": SCOPE, "aud": TOKEN_URL, "iat": now, "exp": now + 3600}
    body = f"{_b64(json.dumps(header).encode())}.{_b64(json.dumps(claims).encode())}"
    private = serialization.load_pem_private_key(key["private_key"].encode(), password=None)
    signature = private.sign(body.encode(), padding.PKCS1v15(), hashes.SHA256())
    return f"{body}.{_b64(signature)}"


def access_token(key: dict, http: httpx.Client) -> str:
    r = http.post(TOKEN_URL, data={"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer", "assertion": signed_assertion(key)})
    if r.status_code != 200:
        # Google's error names the problem (wrong key, disabled account); it never contains the key.
        raise SystemExit(f"Google sign-in failed: HTTP {r.status_code} {r.text[:300]}")
    return r.json()["access_token"]


def pick(cur, budget: int) -> tuple[list[str], list[str]]:
    """(jobs to announce as closed, jobs to announce as new), within the day's budget."""
    cur.execute(
        """select n.job_id from public.google_index_notices n
           where n.kind = 'updated'
             and not exists (select 1 from public.jobs j where j.id = n.job_id and j.status = 'open')
           order by n.sent_at limit %s""",
        (budget // 4,),
    )
    closed = [r[0] for r in cur.fetchall()]
    left = budget - len(closed)
    # Jobs with pay first (Google shows the salary in its job listings), newest first; then the newest of the rest.
    cur.execute(
        f"""select j.id from public.jobs j where {_ELIGIBLE} and j.salary_min is not null
            and j.posted_at > now() - interval '14 days'
            order by j.posted_at desc nulls last limit %s""",
        (left // 2,),
    )
    new = [r[0] for r in cur.fetchall()]
    cur.execute(
        f"""select j.id from public.jobs j where {_ELIGIBLE}
            and j.posted_at > now() - interval '14 days'
            order by j.posted_at desc nulls last limit %s""",
        (left,),
    )
    seen = set(new)
    new += [i for (i,) in cur.fetchall() if i not in seen]
    return closed, new[:left]


def run(dsn: str, budget: int = 200, dry_run: bool = False) -> int:
    import psycopg

    with psycopg.connect(dsn, autocommit=True) as conn, conn.cursor() as cur:
        cur.execute("set statement_timeout = '120s'")
        closed, new = pick(cur, budget)
        print(f"to send: {len(new)} new jobs, {len(closed)} closed jobs")
        if dry_run:
            for i in new[:10]:
                print(f"  new: {SITE}/jobs/{i}")
            for i in closed[:5]:
                print(f"  closed: {SITE}/jobs/{i}")
            return 0
        raw = os.environ.get("GOOGLE_INDEXING_KEY", "").strip()
        if not raw:
            print("GOOGLE_INDEXING_KEY isn't set: nothing sent")
            return 0
        key = json.loads(raw)
        sent = {"updated": 0, "deleted": 0}
        with httpx.Client(timeout=30) as http:
            headers = {"Authorization": f"Bearer {access_token(key, http)}"}
            for kind, ids in (("deleted", closed), ("updated", new)):
                for job_id in ids:
                    r = http.post(PUBLISH_URL, headers=headers, json={"url": f"{SITE}/jobs/{job_id}", "type": f"URL_{kind.upper()}"})
                    if r.status_code == 429:
                        print("Google's daily limit reached: the rest go tomorrow")
                        break
                    if r.status_code == 403:
                        # Usually: the service account isn't an owner of the property in Search Console.
                        raise SystemExit(f"Google refused the notice: HTTP 403 {r.text[:300]}")
                    if r.status_code != 200:
                        print(f"  {job_id}: HTTP {r.status_code} {r.text[:200]}")
                        continue
                    cur.execute(
                        """insert into public.google_index_notices (job_id, kind, sent_at) values (%s, %s, now())
                           on conflict (job_id) do update set kind = excluded.kind, sent_at = excluded.sent_at""",
                        (job_id, kind),
                    )
                    sent[kind] += 1
                else:
                    continue
                break
        print(f"sent to Google: {sent['updated']} new, {sent['deleted']} closed")
    return 0
