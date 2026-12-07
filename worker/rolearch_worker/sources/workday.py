"""Workday career sites ({tenant}.{wdN}.myworkdayjobs.com/{site}): the public JSON the sites themselves use.

Token format: "tenant|wdN|site", e.g. "target|wd5|targetcareers". The list endpoint gives title,
location and posting age 20 at a time; the full description needs one request per job. To keep runs
short, a run fetches at most DETAILS_PER_RUN descriptions per company: jobs we already have a
description for are only marked as still open, new jobs beyond the budget are added without a
description, and later runs fill those in. Apply goes to the job's page on the company's own site.
"""

from __future__ import annotations

import asyncio
import os
import re
import time
from datetime import datetime, timedelta, timezone

import httpx

from ..http import Fetcher
from ..models import Company, OutOfTime, RawJob
from ..text import html_to_text

PAGE = 20
CAP = 2000  # Workday's search returns at most this many results; bigger boards are read filter by filter
MAX_JOBS = 40000
PAGE_TRIES = 3
DETAILS_PER_RUN = int(os.environ.get("WORKDAY_DETAILS_PER_RUN", "300"))
# Workday rate-limits by client across all its customers' sites, so cap requests to Workday as a whole.
# 3 per shard (6 shards run at once): at 6, from mid-November 2026 a third of the boards answered "429 Too Many
# Requests" on most runs, were read only partly, and their unseen jobs were closed as unconfirmed.
_WORKDAY = asyncio.Semaphore(int(os.environ.get("WORKDAY_CONCURRENCY", "3")))
# When Workday says "too many requests", every Workday request in this shard waits, not just the one refused:
# Retry-After if it gives one, else 15 s, doubling while refusals continue (at most 5 minutes).
_COOL = {"until": 0.0, "wait": 15.0}
COOL_MAX = 300.0
TRIES_429 = 5
# Set by the run (time.monotonic() value): after it, boards being read stop paging and keep what they have (a partial
# read, so the jobs not seen stay open), and no more descriptions are fetched. Workday's cool-downs once made a shard
# run past GitHub's 5-hour limit, so it was killed with nothing saved and the boards after it were never read.
STOP_AT: float | None = None


def _out_of_time() -> bool:
    return STOP_AT is not None and time.monotonic() > STOP_AT


async def _call(make):
    """Runs one Workday request (`make()` returns the awaitable) under the Workday-wide limit and cool-down."""
    for attempt in range(TRIES_429):
        delay = _COOL["until"] - time.monotonic()
        if delay > 0:
            await asyncio.sleep(delay)
        async with _WORKDAY:
            try:
                out = await make()
            except httpx.HTTPStatusError as e:
                if e.response.status_code != 429 or attempt == TRIES_429 - 1:
                    raise
                ra = e.response.headers.get("retry-after", "")
                wait = min(float(ra), COOL_MAX) if ra.isdigit() else _COOL["wait"]
                _COOL["wait"] = min(_COOL["wait"] * 2, COOL_MAX)
                _COOL["until"] = max(_COOL["until"], time.monotonic() + wait)
                continue
        _COOL["wait"] = 15.0
        return out


def parse_token(token: str) -> tuple[str, str, str]:
    tenant, wd, site = token.split("|")
    return tenant, wd, site


def posted_from(text: str, now: datetime) -> datetime:
    t = (text or "").lower()
    if "today" in t:
        return now
    if "yesterday" in t:
        return now - timedelta(days=1)
    m = re.search(r"(\d+)\+?\s*day", t)
    return now - timedelta(days=int(m.group(1))) if m else now


def _location(loc: str) -> str:
    return "" if re.match(r"^\d+ locations?$", loc.strip(), re.I) else loc


async def fetch(http: Fetcher, company: Company) -> list[RawJob]:
    tenant, wd, site = parse_token(company.token)
    base = f"https://{tenant}.{wd}.myworkdayjobs.com"
    api = f"{base}/wday/cxs/{tenant}/{site}"
    now = datetime.now(timezone.utc)

    found: dict[str, dict] = {}
    company.partial = False

    async def page(facets: dict, offset: int) -> dict:
        """One page of results. Big boards (TJX) now and then answer with an error page partway through:
        retry it, and if it keeps failing, give up on the page rather than on the whole board."""
        for attempt in range(PAGE_TRIES):
            try:
                return await _call(lambda: http.post_json(f"{api}/jobs", {"appliedFacets": facets, "limit": PAGE, "offset": offset, "searchText": ""}, attempts=1))
            except Exception:
                if attempt == PAGE_TRIES - 1:
                    raise
                await asyncio.sleep(2 * (attempt + 1))

    async def search(facets: dict) -> tuple[int, list[dict]]:
        """Pages through one search; returns its total and its filters (facets)."""
        offset, total, facet_list = 0, None, []
        while offset < CAP and len(found) < MAX_JOBS:
            if _out_of_time():
                if not found:
                    raise OutOfTime()
                company.partial = True
                break
            try:
                data = await page(facets, offset)
            except Exception:
                if not found:
                    raise  # nothing read at all: report the board as failing
                company.partial = True  # keep what we have; the jobs we didn't see stay open
                break
            posts = data.get("jobPostings") or []
            if total is None:
                total, facet_list = int(data.get("total") or 0), data.get("facets") or []
            for p in posts:
                if p.get("externalPath") and p.get("title"):
                    found.setdefault(p["externalPath"], p)
            offset += PAGE
            if not posts or offset >= (total or 0):
                break
        return total or 0, facet_list

    def options(facet_list: list[dict], used: dict) -> list[tuple[str, list[dict]]]:
        """Filters that split the board into pieces, flattest-to-search first."""
        out = []
        # Grouped filters (locationMainGroup > locations) are searched by the inner group's own parameter;
        # sending an inner id under the outer name is a 400.
        flat = []
        for f in facet_list:
            values = f.get("values") or []
            if values and "values" in values[0]:
                flat += [(g.get("facetParameter"), g.get("values") or []) for g in values]
            else:
                flat.append((f.get("facetParameter"), values))
        for param, values in flat:
            if not param or param in used:
                continue
            values = [v for v in values if v.get("id") and v.get("count")]
            if len(values) > 1:
                out.append((param, values))
        # prefer filters whose biggest piece is under the cap, then the fewest pieces
        return sorted(out, key=lambda pv: (max(v["count"] for v in pv[1]) >= CAP, len(pv[1])))

    async def split(facets: dict, facet_list: list[dict], depth: int) -> None:
        """A search hit Workday's cap: search each value of a filter instead (one more level if a piece is still capped)."""
        choices = options(facet_list, facets)
        if not choices:
            return
        param, values = choices[0]

        async def piece(v: dict) -> None:
            if len(found) >= MAX_JOBS:
                return
            sub = {**facets, param: [v["id"]]}
            total, sub_facets = await search(sub)
            if total >= CAP and depth < 2:
                await split(sub, sub_facets, depth + 1)

        # Side by side (the Workday-wide limit still applies): TJX splits into 3,000+ locations, which one at a
        # time took longer than a run allows.
        await asyncio.gather(*(piece(v) for v in values))

    total, facet_list = await search({})
    if total >= CAP:
        await split({}, facet_list, 1)
        if len(found) < 0.95 * total:
            company.partial = True  # the filters couldn't reach every job: the ones we didn't see stay open
    listed = list(found.values())

    from ..normalize import job_id  # imported here to avoid a cycle (normalize imports models, not sources)

    described = company.described or set()
    budget = DETAILS_PER_RUN

    async def one(p: dict) -> RawJob:
        nonlocal budget
        path = p["externalPath"]
        req = (p.get("bulletFields") or [path.rsplit("_", 1)[-1]])[0]
        raw = RawJob(
            external_id=str(req or path),
            title=p["title"].strip(),
            job_url=f"{base}/en-US/{site}{path}",
            apply_url=f"{base}/en-US/{site}{path}",
            location_text=_location(p.get("locationsText", "")),
            posted_at=posted_from(p.get("postedOn", ""), now),
        )
        if job_id(company, raw) in described:
            raw.touch_only = True
            return raw
        if budget <= 0 or _out_of_time():
            return raw
        budget -= 1
        try:
            d = (await _call(lambda: http.json(f"{api}{path}", attempts=1))).get("jobPostingInfo") or {}
        except Exception:
            return raw
        raw.description = html_to_text(d.get("jobDescription"))[:20000]
        raw.location_text = d.get("location") or raw.location_text
        raw.extra_locations = list(d.get("additionalLocations") or [])[:5]
        country = (d.get("country") or {}).get("descriptor") or ""
        if country and country not in raw.location_text:
            raw.location_text = f"{raw.location_text}, {country}" if raw.location_text else country
        if d.get("startDate"):
            try:
                raw.posted_at = datetime.fromisoformat(d["startDate"]).replace(tzinfo=timezone.utc)
            except ValueError:
                pass
        if d.get("externalUrl"):
            raw.job_url = raw.apply_url = d["externalUrl"]
        remote = (d.get("remoteType") or "").lower()
        raw.workplace_hint = "remote" if "remote" in remote else "hybrid" if "hybrid" in remote else None
        return raw

    return list(await asyncio.gather(*(one(p) for p in listed)))
