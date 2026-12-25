"""Auto Apply's whole journey against practice employers on this computer: three workers, the real website code, real AI,
and the STAGING database. Checks that each employer ends the way it should. Run before every release of the worker,
extension/fill.js or the answer code:

    1. npm run dev -- --port 3100      with the staging settings (.env.staging)
    2. set PRACTICE_USER to the id of the staging test member (their data below is replaced)
    3. python tests/practice/run.py            (from worker/; all of them, about 10 minutes)
       python tests/practice/run.py oracle human   (just these)

It uses AI, so it costs a little each time. It refuses any database but staging, and cleans up after itself."""

import json
import os
import re
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import psycopg
from psycopg.rows import dict_row

HERE = Path(__file__).resolve().parent
WORKER = HERE.parents[1]
STAGING = "pnlowkqgazthepfoxckt"
# Not the same job as the one "careers" leads to: that would rightly be stopped as already sent.
WD = "http://127.0.0.1:8767/en-US/External/job/Remote/Reporting-Analyst_R105?second=1"
PORTS = {"account": 8771, "plain": 8772, "captcha": 8773, "closed": 8774, "ask": 8775, "silent": 8776, "careers": 8777, "oracle": 8778, "sflink": 8779, "inline": 8780, "human": 8781}
# How each must end: (status, problem).
WANT = {
    "account": ("sent", ""), "plain": ("sent", ""), "ask": ("sent", ""), "careers": ("sent", ""), "oracle": ("sent", ""), "sflink": ("sent", ""), "inline": ("sent", ""), "workday": ("sent", ""),
    "captcha": ("needs_you", "captcha"), "human": ("needs_you", "human_code"), "closed": ("needs_you", "closed"), "silent": ("unconfirmed", "unconfirmed"),
}
MOVING = ("queued", "filling", "filled", "approved", "submitting")


def settings() -> dict[str, str]:
    env = dict(os.environ)
    file = WORKER.parent / ".env.staging"
    if file.exists():
        for line in file.read_text(encoding="utf-8").splitlines():
            m = re.match(r"\s*(DATABASE_URL|ACCOUNT_KEY)\s*=\s*(.*)$", line)
            if m:
                env[m[1]] = m[2].strip().strip("\"'")
    if STAGING not in env.get("DATABASE_URL", ""):
        sys.exit("DATABASE_URL isn't the staging database. Nothing was done.")
    if not re.fullmatch(r"[0-9a-f-]{36}", env.get("PRACTICE_USER", "")):
        sys.exit("Set PRACTICE_USER to the staging test member's id.")
    env.update(PYTHONIOENCODING="utf-8", PYTHONPATH=str(WORKER), WORKDAY_TEST_HOSTS="127.0.0.1", CLOUD_EXTRA_HOSTS="localhost", SITE_URL=env.get("PRACTICE_SITE", "http://localhost:3100"), VERIFY_WAIT_SECONDS="40", CLOUD_IDLE_SECONDS="2")
    return env


def main() -> int:
    env = settings()
    cases = sys.argv[1:] or list(WANT)
    if unknown := [c for c in cases if c not in WANT]:
        sys.exit(f"No such practice employer: {', '.join(unknown)}. There are: {', '.join(WANT)}")
    user = env["PRACTICE_USER"]
    db = psycopg.connect(env["DATABASE_URL"], autocommit=True, row_factory=dict_row, prepare_threshold=None)
    q = lambda sql, *a: db.execute(sql, a)  # noqa: E731
    mine = "c.user_id = %s and c.pick_id in (select id from agent_picks where job_id like 'practice-%%')"

    def clean() -> None:
        q(f"delete from cloud_applies c where {mine}", user)
        q("delete from application_submits where user_id = %s", user)
        q("delete from tracked_jobs where user_id = %s and job_id like 'practice-%%'", user)
        q("delete from agent_picks where user_id = %s and job_id like 'practice-%%'", user)
        q("delete from employer_accounts where user_id = %s", user)
        q("delete from apply_mail where user_id = %s", user)

    def rows() -> list[dict]:
        return q(f"select c.id, replace(p.job_id, 'practice-', '') as job, c.status, c.problem, c.partial, c.answers, c.note from cloud_applies c join agent_picks p on p.id = c.pick_id where {mine} order by 2", user).fetchall()

    clean()
    had_inbox = q("select 1 from apply_inboxes where user_id = %s", user).fetchone()
    q("insert into apply_inboxes (user_id, local, accounts_consent_at) values (%s, 'practice.t3stq7', now()) on conflict (user_id) do update set accounts_consent_at = now(), use_for_applications = true", user)
    running: list[subprocess.Popen] = []
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        env["PRACTICE_DIR"] = tmp

        def start(name: str, *args: str, **extra: str) -> None:
            log = open(Path(tmp) / f"{name}.log", "w", encoding="utf-8")  # noqa: SIM115
            running.append(subprocess.Popen([sys.executable, *args], cwd=WORKER, env={**env, **extra}, stdout=log, stderr=log))

        try:
            start("employers", str(HERE / "employers.py"))
            start("workday", str(HERE / "workday.py"))
            start("mail", "-m", "rolearch_worker.mail_receiver", "--port", "2525")
            time.sleep(2)
            for name in cases:
                url = WD if name == "workday" else f"http://localhost:{PORTS[name]}/jobs/reporting-analyst"
                pick = q("insert into agent_picks (user_id, job_id, title, company, place, tier, score, verdict, reason, apply_url, status, cover_letter, note) values (%s, %s, 'Reporting Analyst', 'Northwind', 'Remote', 'strong', 84, 'strong', 'Practice.', %s, 'ready', 'Dear team, I would like to apply.', 'Ready.') returning id", user, f"practice-{name}", url).fetchone()
                q("insert into cloud_applies (user_id, pick_id, status, auto, guided, apply_url) values (%s, %s, 'queued', false, %s, %s)", user, pick["id"], name != "workday", url)
            for i in (1, 2, 3):
                start(f"worker{i}", "-m", "rolearch_worker.cloud_apply", "--worker", WORKER_NAME=f"practice{i}")
            end = time.time() + 240 + 60 * len(cases)
            while time.time() < end and any(r["status"] in MOVING for r in rows()):
                time.sleep(4)
                for r in rows():  # the member: answers what is missing, agrees, approves
                    if r["status"] != "filled":
                        continue
                    if not r["partial"]:
                        q("update cloud_applies set status = 'approved', approved_at = now(), attempts = 0 where id = %s and status = 'filled'", r["id"])
                        continue
                    for a in r["answers"]:
                        if a["kind"] == "agree":
                            a["value"], a["by"] = "yes", "you"
                        elif a["required"] and not a["value"] and not a["values"]:
                            a["value"], a["by"] = "03/2021" if "date" in a["label"].lower() else "NW-4471", "you"
                    q("update cloud_applies set answers = %s, status = 'queued', attempts = 0 where id = %s and status = 'filled'", json.dumps(r["answers"]), r["id"])
            bad = 0
            for r in rows():
                ok = (r["status"], r["problem"] or "") == WANT[r["job"]]
                bad += not ok
                print("ok  " if ok else "FAIL", r["job"], "->", r["status"], r["problem"] or "", "" if ok else f"(wanted {' '.join(WANT[r['job']])}) {r['note'][:200]}")
            if bad:
                for f in sorted(Path(tmp).glob("worker*.log")):
                    print(f"--- {f.name}\n" + f.read_text(encoding="utf-8", errors="replace")[-1500:])
            print(f"{bad} failed" if bad else f"all {len(cases)} practice employers ended as they should")
            return 1 if bad else 0
        finally:
            for p in running:
                p.terminate()
            for p in running:
                p.wait(timeout=20)
            clean()
            q("delete from apply_workers where name like 'practice%%'")
            if not had_inbox:
                q("delete from apply_inboxes where user_id = %s", user)


if __name__ == "__main__":
    sys.exit(main())
