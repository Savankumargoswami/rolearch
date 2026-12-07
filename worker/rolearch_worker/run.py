"""Pull every company's board, normalize, store, close jobs that disappeared."""

from __future__ import annotations

import asyncio
import contextlib
import random
import time
import json
import logging
import re
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from .http import Fetcher
from .models import Company, OutOfTime
from .normalize import normalize
from .sources import workday
from .sources import AGGREGATORS, PROBE_ORDER, SOURCES
from .store import DROP_GUARD, Store

log = logging.getLogger(__name__)

LINK_CHECKS = 6  # sampled at random: the first postings are often tests or just-closed roles
AGGREGATOR_EVERY_HOURS = 20
# Boards a shard had no time for. They aren't recorded, so the board keeps its old last_run_at: the next run reads it
# first (oldest first), and close_stale doesn't count it as tried.
LEFT_FOR_NEXT_RUN = "skipped: shard ran out of time; read first next run"
STOPPED = "stopped: shard ran out of time mid-read; read first next run"
STOP_GRACE = 300  # seconds after stop_minutes before boards still running are stopped


def left_over(r: Result) -> bool:
    return r.error in (LEFT_FOR_NEXT_RUN, STOPPED)


async def link_dead(http: Fetcher, url: str) -> bool:
    """True only for a definite 404/410. Timeouts and bot-blocking (403) don't count as dead."""
    try:
        r = await http.get(url, attempts=1)
    except Exception:
        return False
    return r.status_code in (404, 410)


@dataclass
class Result:
    company: Company
    total: int = 0
    launch: int = 0
    added: int = 0
    closed: int = 0
    error: str = ""


async def pull_one(http: Fetcher, store: Store, company: Company) -> Result:
    res = Result(company)
    if company.ats in AGGREGATORS:
        hours = store.hours_since_ok(company)
        if hours is not None and hours < AGGREGATOR_EVERY_HOURS:
            res.error = f"skipped: last fetched {hours:.0f}h ago (runs once every {AGGREGATOR_EVERY_HOURS}h to stay inside the API quota)"
            return res
    source = SOURCES.get(company.ats)
    if company.ats in ("workday", "oracle", "eightfold", "icims", "phenom", "sitemap", "smartrecruiters", "taleo", "avature", "rippling", "bamboohr", "jazzhr", "jobvite", "successfactors", "edjoin"):
        company.described = store.described_ids(company)
    if company.ats in ("sitemap", "successfactors", "bestbuy", "google", "edjoin", "hireologyall"):
        company.known_urls = store.known_urls(company)
    if company.ats in ("edjoin", "hireologyall") and hasattr(store, "known_employers"):
        company.known_employers = store.known_employers(company)
    if not source:
        res.error = f"unknown ats '{company.ats}'"
        store.record_error(company, res.error)
        return res
    try:
        raws = await source(http, company)
    except OutOfTime:
        res.error = LEFT_FOR_NEXT_RUN
        return res
    except Exception as e:  # one broken board never stops the run
        res.error = f"{type(e).__name__}: {e}"[:300]
        store.record_error(company, res.error)
        return res

    now = datetime.now(timezone.utc)
    jobs, keys = [], set()
    for raw in raws:
        job = normalize(company, raw, now)
        if job and job.get("touchOnly"):
            # Already stored (and deduplicated when it was). A touch carries no location, so its key would match every
            # other stored job with the same title: Walmart's sitemap closed thousands of open "Stocker" jobs that way.
            jobs.append(job)
            continue
        if job and job["dedupeKey"] not in keys:  # same title + place posted twice -> keep one
            keys.add(job["dedupeKey"])
            jobs.append(job)

    previous = store.previous_count(company)
    if not jobs and previous >= DROP_GUARD:
        res.error = f"board returned 0 jobs but had {previous}; kept them open (check the feed)"
        store.record_error(company, res.error)
        return res

    # A board can keep serving postings whose pages are gone (abandoned ATS account).
    # Spot-check a few new jobs' apply links; if every one is dead, don't import the board.
    unseen = store.new_ids(company, [j["id"] for j in jobs])
    fresh = [j for j in jobs if j["id"] in unseen]
    new = random.sample(fresh, min(LINK_CHECKS, len(fresh)))
    if new and all(await asyncio.gather(*(link_dead(http, j["applyUrl"]) for j in new))):
        res.error = f"apply links are dead ({len(new)} checked); board looks abandoned, not imported"
        store.record_error(company, res.error)
        return res

    res.total, res.launch = len(jobs), sum(j["launchField"] for j in jobs)
    try:
        res.added, _, res.closed = store.save(company, jobs)
    except Exception as e:  # a storage error for one company never stops the run
        res.error = f"save failed: {type(e).__name__}: {e}"[:300]
        res.total = res.launch = 0
        try:
            store.record_error(company, res.error)
        except Exception:  # the database is struggling; the error is still in the run log
            pass
    return res


async def pull_all(
    companies: list[Company],
    store: Store,
    concurrency: int = 8,
    start_minutes: float | None = None,
    stop_minutes: float | None = None,
    workday_boards: int | None = None,
) -> list[Result]:
    """Reads the boards in the order given, `concurrency` at a time.

    start_minutes: no board starts after this. stop_minutes: Workday boards being read keep what they have so far,
    and 5 minutes later anything still running is stopped, so the shard ends well inside GitHub's time limit instead
    of being killed. workday_boards: most Workday boards read at once; Workday answers "too many requests" and waits
    out cool-downs, so without a cap its boards fill every slot and the shard's other boards wait for hours.
    """
    sem = asyncio.Semaphore(concurrency)
    wd = asyncio.Semaphore(workday_boards) if workday_boards else None
    t_start = time.monotonic()
    workday.STOP_AT = t_start + stop_minutes * 60 if stop_minutes is not None else None
    async with Fetcher() as http:

        async def task(c: Company) -> Result:
            gate = wd if wd is not None and c.ats == "workday" else contextlib.nullcontext()
            async with gate, sem:
                if start_minutes is not None and time.monotonic() - t_start > start_minutes * 60:
                    return Result(c, error=LEFT_FOR_NEXT_RUN)
                t0 = time.monotonic()
                try:
                    r = await pull_one(http, store, c)
                except Exception as e:  # a database error (e.g. a timeout) on one company never stops the shard
                    r = Result(c, error=f"store failed: {type(e).__name__}: {e}"[:300])
                    try:
                        if hasattr(store, "recover"):
                            store.recover()  # an aborted transaction or dropped connection would fail every later company
                        store.record_error(c, r.error)
                    except Exception:
                        pass
                status = f"ERROR {r.error}" if r.error else f"{r.total} jobs ({r.launch} data/ML), +{r.added} new, {r.closed} closed"
                log.info("%-28s %-15s %s [%ds]", c.name[:28], c.ats, status, time.monotonic() - t0)
                return r

        tasks = [asyncio.ensure_future(task(c)) for c in companies]
        timeout = None if stop_minutes is None else max(0.0, t_start + stop_minutes * 60 + STOP_GRACE - time.monotonic())
        await asyncio.wait(tasks, timeout=timeout)
        late = [t for t in tasks if not t.done()]
        for t in late:
            t.cancel()  # saves are synchronous, so a board is stopped while reading, never halfway through saving
        if late:
            await asyncio.gather(*late, return_exceptions=True)
            log.info("%d board(s) stopped or not started: shard time is up", len(late))
        return [t.result() if not t.cancelled() else Result(c, error=STOPPED) for t, c in zip(tasks, companies)]


async def probe(http: Fetcher, name: str, country: str, slugs: list[str], careers_url: str) -> Company | None:
    """Find which ATS hosts this company's board: first (ats, slug) that returns at least one job."""
    for slug in slugs:
        for ats in PROBE_ORDER:
            c = Company(name, country, ats, slug, careers_url)
            try:
                if await SOURCES[ats](http, c):
                    return c
            except Exception:
                continue
    if careers_url:
        c = Company(name, country, "jsonld", slug_of(name), careers_url)
        try:
            if await SOURCES["jsonld"](http, c):
                return c
        except Exception:
            pass
    return None


def slug_of(name: str) -> str:
    return "".join(ch for ch in name.lower() if ch.isalnum())


async def discover(candidates, concurrency: int = 6) -> tuple[list[Company], list[str]]:
    sem = asyncio.Semaphore(concurrency)
    found, missing = [], []
    async with Fetcher() as http:

        async def task(row):
            name, country, slugs, url = row
            async with sem:
                c = await probe(http, name, country, slugs or [slug_of(name)], url)
            if c:
                found.append(c)
                log.info("found   %-28s %s:%s", name, c.ats, c.token)
            else:
                missing.append(name)
                log.info("missing %-28s tried %s", name, ", ".join(slugs or [slug_of(name)]))

        await asyncio.gather(*(task(r) for r in candidates))
    return found, missing


FULL = [
    "id", "title", "company", "city", "country", "countryCode", "region", "workplace", "visa", "salary", "level",
    "years", "skills", "nice", "postedAt", "postedDaysAgo", "source", "summary", "duties", "jobUrl", "applyUrl", "lat", "lon",
]


def export_feed(store: Store, path: Path, limit: int) -> int:
    """Write the site's fallback feed (<path>, used when Supabase isn't configured) and <path>-suggest (search suggestions)."""
    jobs = store.open_jobs(launch_only=True, limit=limit)
    meta = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "companies": len({j["company"] for j in jobs}),
        "countries": len({j["countryCode"] for j in jobs if j.get("countryCode")}),
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    full = {**meta, "jobs": [{k: j.get(k) for k in FULL} for j in jobs]}
    path.write_text(json.dumps(full, ensure_ascii=False, separators=(",", ":")), "utf-8")
    path.with_name(f"{path.stem}-suggest{path.suffix}").write_text(
        json.dumps({"terms": suggestion_terms(jobs)}, ensure_ascii=False, separators=(",", ":")), "utf-8"
    )
    return len(jobs)


_seniority = re.compile(r"^(senior|sr\.?|staff|principal|lead|junior|jr\.?|associate|head of|director,?)\s+", re.I)


def suggestion_terms(jobs: list[dict], titles: int = 120) -> list[str]:
    """Small list for search-as-you-type: common role titles, skills and companies (not every posting)."""
    counts: Counter[str] = Counter()
    for j in jobs:
        core = re.split(r"\s*[,(|–—-]\s+|\s+\(", j["title"])[0].strip()
        while _seniority.match(core):
            core = _seniority.sub("", core, count=1).strip()
        core = re.sub(r"\s+(I{1,3}|IV|\d)$", "", core)  # "Data Scientist II" -> "Data Scientist"
        if 2 < len(core) <= 40 and " " in core:  # single words ("Manager") are too vague to suggest
            counts[core.title() if core.islower() else core] += 1
    top = [t for t, n in counts.most_common(titles) if n >= 2]
    skills = sorted({s for j in jobs for s in j.get("skills") or []})
    companies = sorted({j["company"] for j in jobs})
    return list(dict.fromkeys([*top, *skills, *companies]))
