# Job refresh on the DigitalOcean server

Since 20 Dec 2026 the job refresh runs on the DigitalOcean server (138.197.135.72, 4 vCPU / 8 GB, also hosts
assess.rolearch.com) instead of GitHub Actions, which hit its 5-hour limit and Workday's 429s.

- Schedule: `/etc/cron.d/rolearch-worker`, 00:15 / 08:15 / 16:15 UTC. A run that is still going makes the next one skip (flock).
- Each run: `refresh.sh` in a Docker container capped at 5 GB / 3 CPUs: 24 shards, 6 at a time, then `finalize`.
- Logs: `/opt/worker/logs/refresh-*.log` (14 days).
- Secrets: `/opt/worker/.env` (DATABASE_URL, USAJOBS_*, ADZUNA_*; optional CRON_SECRET). Never print it.
- Deploy a change (after committing it): `sh worker/deploy/deploy.sh` from the repo root.
- Run now by hand: `ssh root@138.197.135.72 /opt/worker/run-refresh.sh &`
- The GitHub workflow keeps `workflow_dispatch` as a manual fallback; don't run both at once.
