"""Rolearch job-feed worker.

  python -m rolearch_worker discover          # find each candidate company's ATS board -> companies.csv
  python -m rolearch_worker run               # pull all boards, store, close vanished jobs, write the site feed
  python -m rolearch_worker run --only stripe # one company (name or token contains "stripe")
"""

from __future__ import annotations

import argparse
import hashlib
import asyncio
import logging
import os
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from . import companies as company_file, shards
from .run import discover, export_feed, left_over, pull_all
from .store import JsonStore, open_store

HERE = Path(__file__).resolve().parent.parent
DEFAULTS = {
    "candidates": HERE / "companies" / "candidates.csv",
    "companies": HERE / "companies" / "companies.csv",
    "state": HERE / "state" / "jobs.json",
    "feed": HERE.parent / "src" / "data" / "feed.json",
}


def _revalidate_site() -> None:
    """Tells the website the jobs changed (POST /api/revalidate-jobs), so pages refresh now instead of within the hour.
    Needs SITE_URL and CRON_SECRET in the environment; skipped quietly when they aren't set, and never fails the run."""
    site, secret = os.environ.get("SITE_URL", "").rstrip("/"), os.environ.get("CRON_SECRET", "")
    if not site or not secret:
        return
    try:
        import httpx

        r = httpx.post(f"{site}/api/revalidate-jobs", headers={"Authorization": f"Bearer {secret}"}, timeout=20)
        print(f"site caches refreshed ({r.status_code})" if r.is_success else f"site cache refresh failed: HTTP {r.status_code}")
    except Exception as e:  # the jobs are saved either way; pages then refresh within the hour
        print(f"site cache refresh failed: {e}")


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(prog="rolearch_worker")
    sub = p.add_subparsers(dest="cmd", required=True)

    d = sub.add_parser("discover", help="find which ATS each candidate company uses")
    d.add_argument("--candidates", type=Path, default=DEFAULTS["candidates"])
    d.add_argument("--out", type=Path, default=DEFAULTS["companies"])

    h = sub.add_parser("harvest", help="add employers that are hiring (from Adzuna) to candidates.csv, for discover")
    h.add_argument("--candidates", type=Path, default=DEFAULTS["candidates"])
    h.add_argument("--companies", type=Path, default=DEFAULTS["companies"])
    h.add_argument("--countries", default="us,gb,ca,in,au")
    h.add_argument("--calls", type=int, default=12, help="Adzuna calls per country (free plan: a few thousand a month)")
    h.add_argument("--limit", type=int, default=300, help="most new candidates to add")

    r = sub.add_parser("run", help="pull jobs from every company in companies.csv")
    r.add_argument("--companies", type=Path, default=DEFAULTS["companies"])
    r.add_argument("--state", type=Path, default=DEFAULTS["state"], help="JSON state file (when DATABASE_URL is unset)")
    r.add_argument("--feed", type=Path, default=DEFAULTS["feed"], help="site feed file; '-' to skip")
    r.add_argument("--feed-limit", type=int, default=1500)
    r.add_argument("--only", help="run companies whose name or token contains this text")
    r.add_argument("--concurrency", type=int, default=8)
    r.add_argument("--shard", help='run one slice of the list, "i/n" (e.g. "0/8"); slices are stable as the list grows')
    r.add_argument("--start-minutes", type=float, help="start no board after this many minutes (the rest go first next run)")
    r.add_argument("--stop-minutes", type=float, help="wrap up boards still being read after this many minutes")
    r.add_argument("--workday-boards", type=int, help="most Workday boards read at once (default: no separate limit)")
    r.add_argument("--ats", help='only these job systems, comma-separated (e.g. "workday")')
    r.add_argument("--skip-ats", help='every job system except these, comma-separated (e.g. "workday")')

    f = sub.add_parser("finalize", help="after sharded runs: close jobs of companies no longer listed, refresh site totals")
    f.add_argument("--companies", type=Path, default=DEFAULTS["companies"])
    f.add_argument("--state", type=Path, default=DEFAULTS["state"])
    f.add_argument("--grace-hours", type=float, default=12, help="keep companies refreshed this recently even if unlisted")
    f.add_argument("--stale-days", type=float, default=3, help="close open jobs no successful run has seen in this many days")

    g = sub.add_parser("google-index", help="tell Google about new and closed job pages (Indexing API, db/063)")
    g.add_argument("--budget", type=int, default=200, help="notices to send (Google allows 200 a day by default)")
    g.add_argument("--dry-run", action="store_true", help="show what would be sent, send nothing")

    for s in (d, h, r, f, g):
        s.add_argument("-v", "--verbose", action="store_true")
    args = p.parse_args(argv)
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO, format="%(message)s")
    logging.getLogger("httpx").setLevel(logging.WARNING)

    # On GitHub Actions the jobs must go to Postgres. Without DATABASE_URL the run would quietly keep everything
    # in a JSON file that's thrown away when the job ends (that's how three refreshes once stored nothing).
    if os.environ.get("GITHUB_ACTIONS") == "true" and args.cmd in ("run", "finalize") and not os.environ.get("DATABASE_URL", "").strip():
        print("DATABASE_URL is empty: set the repository secret DATABASE_URL (Settings > Secrets and variables > Actions).", file=sys.stderr)
        return 2

    if args.cmd == "google-index":
        from .google_index import run as google_index

        dsn = os.environ.get("DATABASE_URL", "").strip()
        if not dsn:
            print("DATABASE_URL is empty", file=sys.stderr)
            return 2
        return google_index(dsn, args.budget, args.dry_run)

    if args.cmd == "harvest":
        from .harvest import add_candidates, adzuna_employers

        found = asyncio.run(adzuna_employers([c.strip() for c in args.countries.split(",") if c.strip()], args.calls))
        existing = {c.name.lower() for c in company_file.load(args.companies)}
        n = add_candidates(args.candidates, found, existing, args.limit)
        print(f"{len(found)} employers seen on Adzuna · {n} new candidates added to {args.candidates.name}. Next: python -m rolearch_worker discover")
        return 0

    if args.cmd == "discover":
        candidates = company_file.load_candidates(args.candidates)
        existing = {c.name.lower(): c for c in company_file.load(args.out)} if args.out.exists() else {}
        todo = [c for c in candidates if c[0].lower() not in existing]
        found, missing = asyncio.run(discover(todo))
        company_file.save(args.out, [*existing.values(), *found])
        print(f"\n{len(found)} new boards found, {len(missing)} not found, {len(existing) + len(found)} companies in {args.out.name}")
        if missing:
            print("Not found (add the right slug or a careers_url):", ", ".join(sorted(missing)))
        return 0

    if args.cmd == "finalize":
        store = open_store(args.state)
        try:
            listed = {c.key for c in company_file.load(args.companies)}
            since = datetime.now(timezone.utc) - timedelta(hours=args.grace_hours)
            failed, retired, stale = [], 0, 0
            # Closing jobs is cleanup: if it fails, the site totals still refresh (they froze when it didn't, Nov 2026).
            try:
                retired = store.retire_companies(listed, since)
            except Exception as e:
                getattr(store, "recover", lambda: None)()
                print(f"jobs of removed companies not closed: {e}", file=sys.stderr)
                failed.append("removed companies")
            try:
                stale = store.close_stale(args.stale_days) if hasattr(store, "close_stale") else 0
            except Exception as e:
                getattr(store, "recover", lambda: None)()
                print(f"stale jobs not closed: {e}", file=sys.stderr)
                failed.append("stale jobs")
            if hasattr(store, "refresh_summary"):
                # Totals every run; sitemap pages and search vocabulary once a day: the 00:15 UTC run finishes in the morning.
                failed += store.refresh_summary(daily=datetime.now(timezone.utc).hour < 12)
        finally:
            store.close()
        refreshed = "site totals refreshed" if not failed else f"failed: {', '.join(failed)}"
        print(f"{len(listed)} companies listed · {retired} jobs closed from companies no longer listed · {stale} unconfirmed for {args.stale_days:g} days closed · {refreshed}")
        _revalidate_site()
        return 1 if {"totals", "removed companies", "stale jobs"} & set(failed) else 0  # so a failure is seen

    companies = company_file.load(args.companies)
    if getattr(args, "shard", None):
        i, n = (int(x) for x in args.shard.split("/"))
        # Balanced slices: giants are spread by recent job count, the rest by a stable hash (see shards.py).
        companies = shards.pick(companies, i, n)
    if args.only:
        needle = args.only.lower()
        companies = [c for c in companies if needle in c.name.lower() or needle in c.token.lower()]
    if not companies:
        print("No companies to run.", file=sys.stderr)
        return 1

    store = open_store(args.state)
    # Feeds companies connected on Rolearch ride along with the default list (each in its shard).
    if not args.only and args.companies == DEFAULTS["companies"] and hasattr(store, "employer_feeds"):
        feeds = store.employer_feeds()
        if getattr(args, "shard", None):
            i, n = (int(x) for x in args.shard.split("/"))
            feeds = [c for c in feeds if int(hashlib.sha1(c.key.encode()).hexdigest(), 16) % n == i]
        companies = companies + feeds
    # Split by job system (Dec 2026): Workday throttles cloud servers by address, so its boards are read from
    # GitHub's spread-out runners (--ats workday) and everything else from the DigitalOcean server (--skip-ats workday).
    if args.ats:
        keep = {a.strip().lower() for a in args.ats.split(",")}
        companies = [c for c in companies if c.ats.lower() in keep]
    if args.skip_ats:
        drop = {a.strip().lower() for a in args.skip_ats.split(",")}
        companies = [c for c in companies if c.ats.lower() not in drop]
    if not companies:
        print("No companies to run.", file=sys.stderr)
        return 1
    # Oldest read first: when a shard runs out of time, the boards it didn't reach lead the next run, so no board
    # goes unread for days (from 30 Nov 2026, shards cut off by the time limit left 3,000+ boards unread for a week).
    if hasattr(store, "last_run_times"):
        try:
            last = store.last_run_times()
            never = datetime.min.replace(tzinfo=timezone.utc)
            companies.sort(key=lambda c: last.get(c.key) or never)
        except Exception as e:
            getattr(store, "recover", lambda: None)()
            print(f"boards not sorted by last read: {e}", file=sys.stderr)
    started = time.monotonic()
    run_start = datetime.now(timezone.utc)
    try:
        results = asyncio.run(pull_all(companies, store, args.concurrency, args.start_minutes, args.stop_minutes, args.workday_boards))
        if hasattr(store, "record_feed"):
            for r in results:
                if r.company.ats == "feed" and not left_over(r):
                    store.record_feed(r.company, r.total, r.error)
        # Only the full, default list is authoritative; a subset run must not close other companies' jobs.
        full_run = not args.only and not args.ats and not args.skip_ats and not getattr(args, "shard", None) and args.companies == DEFAULTS["companies"]
        # Companies whose jobs another run stored after this one began (e.g. a list updated mid-run) stay open.
        retired = store.retire_companies({c.key for c in companies}, run_start) if full_run else 0
        # A shard leaves the site totals to the finalize job: 24 shards each recomputing totals, sitemap pages and the
        # search vocabulary over every open job tied up the database for hours (runs took 13h on 18 Nov 2026).
        if hasattr(store, "refresh_summary") and not getattr(args, "shard", None):
            store.refresh_summary()
        feed_count = None
        if str(args.feed) != "-" and isinstance(store, JsonStore):
            feed_count = export_feed(store, args.feed, args.feed_limit)
    finally:
        store.close()

    later = [r for r in results if left_over(r)]
    results = [r for r in results if not left_over(r)]
    ok = [r for r in results if not r.error]
    errors = [r for r in results if r.error]
    print(
        f"\n{len(ok)}/{len(results)} boards ok in {time.monotonic() - started:.0f}s · "
        + (f"{len(later)} left for the next run (out of time) · " if later else "")
        + f"{sum(r.total for r in ok)} jobs ({sum(r.launch for r in ok)} data/ML) · "
        f"+{sum(r.added for r in ok)} new · {sum(r.closed for r in ok)} closed"
        + (f" · {feed_count} written to {args.feed}" if feed_count is not None else "")
        + (f" · {retired} jobs closed from companies removed from the list" if retired else "")
        + (" · stored in Postgres" if os.environ.get("DATABASE_URL") else "")
    )
    for r in errors:
        print(f"  ! {r.company.name} ({r.company.ats}:{r.company.token}): {r.error}")
    if results and len(errors) == len(results):
        return 2
    # A board that can't be read is routine; failing to *save* is a database problem. Flag the run (non-zero exit, so
    # the scheduled job shows red) when saves fail for 3+ boards or 5%+ of them, not for a single slow company.
    store_failed = sum(1 for r in errors if r.error.startswith("store failed"))
    if store_failed and (store_failed >= 3 or store_failed / len(results) >= 0.05):
        print(f"  !! {store_failed} board(s) failed to save to the database", file=sys.stderr)
        return 3
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
