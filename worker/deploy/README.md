# Job refresh on the DigitalOcean server

Since 20 Dec 2026 most of the job refresh runs on the DigitalOcean server (138.197.135.72, 4 vCPU / 8 GB, also hosts
assess.rolearch.com) instead of GitHub Actions, which hit its 5-hour limit and Workday's 429s.

- Schedule: `/etc/cron.d/rolearch-worker`, 00:15 / 08:15 / 16:15 UTC. A run that is still going makes the next one skip (flock).
- Each run: `refresh.sh` in a Docker container capped at 5 GB / 3 CPUs: every board except Workday, 8 shards, 4 at a time.
- Workday boards (Workday throttles cloud servers) and `finalize` still run on GitHub Actions (.github/workflows/jobs.yml).
- Logs: `/opt/worker/logs/refresh-*.log` (14 days).
- Secrets: `/opt/worker/.env` (DATABASE_URL, USAJOBS_*, ADZUNA_*; optional CRON_SECRET). Never print it.
- Deploy a change (after committing it): `sh worker/deploy/deploy.sh` from the repo root (also rebuilds the cloud apply worker).
- Run now by hand: `ssh root@138.197.135.72 /opt/worker/run-refresh.sh &`
- Don't point both at the same boards: the server skips Workday, GitHub reads only Workday.

# Auto Apply browser workers (since Dec 2026)

`rolearch_worker/cloud_apply.py` in the `rolearch-cloud` container (`Dockerfile.cloud`, Chromium via Playwright): several
browsers at once, each filling or sending one application at a time in a private session (db/075, 076, 077).

- **Queue:** the `cloud_applies` table (engine.py), no Redis. One worker per task; sends before fills; one send at a time
  per member; at most 2 browsers on one site (CLOUD_HOST_CAP); members take turns.
- **Browsers:** `CLOUD_WORKERS` (3), about 700 MB each; container capped at 2.5 GB / 2 CPUs. For more, raise both in
  run-cloud.sh, or run the same container on a second server with the same `.env`: they share the queue safely.
- **Which code does a site:** Greenhouse, Lever, Ashby, Hireology, Apploi: `do_fill`/`do_send` (read-only until approved).
  Workday: `do_workday`. Everything else: `guided.py`, where Claude looks at each page and names the next step. The last
  two need the member's consent to employer accounts, because those sites save drafts.
- **Sending:** after the member's "Approve & send", or by itself with automatic sending on. `application_submits` is
  written before Submit is pressed, so the same job can't be sent twice, even after a crash. A crash after the press is
  "unconfirmed" (the employer's email can still confirm it); before it, the task is tried again (3 times, then "failed").
- **Never:** robot checks or sites that turn automated browsers away. Those go to the member ("needs you").
- **Trace:** `cloud_apply_events`; the numbers are at /agent/numbers for accounts in OWNER_EMAILS (set on Vercel).
- **Needs** DATABASE_URL and ACCOUNT_KEY (the same 32-byte base64 key as on Vercel) in `/opt/worker/.env`.
- Start the first time: `CLOUD=start sh worker/deploy/deploy.sh` (after the website and db/075-077 are live).
- Logs: `docker logs --tail 100 rolearch-cloud`. Stop: `docker rm -f rolearch-cloud`.

# Apply Inbox mail receiver (since Dec 2026)

`rolearch_worker/mail_receiver.py` in the `rolearch-mail` container (the job worker image): receives mail for members'
private addresses on `apply.rolearch.com` and keeps it in the database (db/076, src/lib/apply-inbox.ts). Nothing goes
through an outside email service. It accepts mail only for addresses that exist, finds one-time codes and "confirm your
email" links for the cloud apply worker, and marks applications confirmed when the employer's "we received your
application" email arrives. Messages are kept 120 days.

- Host port 25 -> container port 2525, unprivileged user, 256 MB. STARTTLS with a self-signed certificate made at start
  (senders encrypt opportunistically), or MAIL_CERT/MAIL_KEY if given.
- DNS (once): `A inbound.rolearch.com -> 138.197.135.72` and `MX apply.rolearch.com -> inbound.rolearch.com` (priority 10).
- Firewall (once): allow TCP 25 in (`ufw allow 25/tcp` if ufw is on, and the DigitalOcean cloud firewall if one is attached).
- Start it the first time: `MAIL=start sh worker/deploy/deploy.sh`. Logs: `docker logs --tail 100 rolearch-mail`.
- Test: send an email to a member's address; it shows under Your Apply Inbox on rolearch.com/agent.
