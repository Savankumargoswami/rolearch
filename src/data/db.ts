// Jobs from Supabase, read through its REST API with the public (publishable) key.
// Row-level security lets that key read open jobs only. Results are cached and
// refreshed hourly in the background; if Supabase isn't configured or reachable,
// the saved feed file (or the sample jobs) is used instead.
import "server-only";
import { cacheLife, cacheTag } from "next/cache";
import feed from "./feed.json";
import { sampleJobs } from "./sample-jobs";
import type { Job, JobLite, Level, Region, Workplace } from "./types";
import { dataKey } from "@/lib/supabase/data-key";

const URL = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/rest\/v1\/?$/, "").replace(/\/$/, "");
const KEY = dataKey;
const PAGE = 1000; // PostgREST's default max rows per request
const DAY = 86_400_000;

type Row = {
  id: string;
  title: string;
  company: string;
  city: string;
  country: string;
  country_code: string | null;
  region: Region;
  workplace: Workplace;
  visa: boolean;
  salary_min: number | null;
  salary_max: number | null;
  salary_currency: string | null;
  salary_period: "year" | "month" | "hour" | null;
  level: Level;
  years: number;
  skills: string[];
  summary: string;
  source: string;
  job_url: string;
  apply_url: string;
  lat: number | null;
  lon: number | null;
  posted_at: string | null;
  last_seen_at: string;
  category: string;
  verified: boolean;
  company_domain: string | null;
  employment_type: string | null;
  /** Only on single-job lookups (openJobRecord), for the job's similar jobs. */
  role_slug?: string | null;
};

const COLUMNS =
  "id,title,company,city,country,country_code,region,workplace,visa,salary_min,salary_max,salary_currency,salary_period," +
  "level,years,skills,summary,source,job_url,apply_url,lat,lon,posted_at,last_seen_at,category,verified,company_domain,employment_type";
// The home page's fresh jobs and the job pages built ahead come from the newest jobs; search runs in the database.
// Each row is ~1 KB, and on Vercel this cache rarely outlives a request, so keep it to one small page.
const FEED_LIMIT = 300;

export type JobFeed = { jobs: Job[]; total: number; updatedAt: string | null; companies: number; countries: number; source: "supabase" | "file" | "sample" };

function toJob(r: Row, now: number): Job {
  const posted = r.posted_at ? Date.parse(r.posted_at) : now;
  return {
    id: r.id,
    title: r.title,
    company: r.company,
    city: r.city,
    country: r.country,
    countryCode: r.country_code,
    region: r.region,
    workplace: r.workplace,
    visa: r.visa,
    salary:
      r.salary_min != null && r.salary_max != null && r.salary_currency
        ? { min: Number(r.salary_min), max: Number(r.salary_max), currency: r.salary_currency, period: r.salary_period ?? "year" }
        : null,
    level: r.level,
    years: r.years,
    skills: r.skills ?? [],
    nice: [],
    postedAt: r.posted_at ?? undefined,
    postedDaysAgo: Math.max(0, Math.floor((now - posted) / DAY)),
    source: r.source,
    summary: r.summary,
    duties: [],
    jobUrl: r.job_url,
    applyUrl: r.apply_url,
    lat: r.lat,
    lon: r.lon,
    category: r.category,
    verified: r.verified,
    companyDomain: r.company_domain,
    employment: r.employment_type ?? undefined,
    ...(r.role_slug && { roleSlug: r.role_slug }),
  };
}

async function fromSupabase(): Promise<JobFeed | null> {
  if (!URL || !KEY) return null;
  const rows: Row[] = [];
  for (let from = 0; from < FEED_LIMIT; from += PAGE) {
    const res = await fetch(
      `${URL}/rest/v1/jobs?select=${COLUMNS}&status=eq.open&order=posted_at.desc.nullslast,id`,
      // getJobFeed's "use cache" already caches the result; a second fetch-level cache only risks a stale or broken copy.
      { headers: { apikey: KEY, "Range-Unit": "items", Range: `${from}-${Math.min(from + PAGE, FEED_LIMIT) - 1}` }, cache: "no-store" },
    );
    if (!res.ok) throw new Error(`Supabase jobs request failed: ${res.status} ${await res.text()}`);
    const page = (await res.json()) as Row[];
    rows.push(...page);
    if (page.length < Math.min(PAGE, FEED_LIMIT - from)) break;
  }
  if (rows.length === 0) return null;
  const now = Date.now();
  const jobs = rows.map((r) => toJob(r, now));
  const stats = await rpc<{ jobs: number; companies: number; countries: number; updated_at: string }[]>("job_stats", {});
  return {
    jobs,
    total: Number(stats?.[0]?.jobs ?? jobs.length),
    updatedAt: stats?.[0]?.updated_at ?? rows[0].last_seen_at,
    companies: Number(stats?.[0]?.companies ?? new Set(jobs.map((j) => j.company)).size),
    countries: Number(stats?.[0]?.countries ?? new Set(jobs.map((j) => j.countryCode).filter(Boolean)).size),
    source: "supabase",
  };
}

function fromFile(): JobFeed {
  const live = feed.jobs as unknown as Job[];
  if (live.length > 0) {
    return { jobs: live, total: live.length, updatedAt: feed.generatedAt, companies: feed.companies, countries: feed.countries, source: "file" };
  }
  return {
    jobs: sampleJobs,
    total: sampleJobs.length,
    updatedAt: null,
    companies: new Set(sampleJobs.map((j) => j.company)).size,
    countries: new Set(sampleJobs.map((j) => j.country)).size,
    source: "sample",
  };
}

/** The newest open jobs (all fields), plus site-wide totals. Cached for an hour; refreshed in the background after that. */
export async function getJobFeed(): Promise<JobFeed> {
  "use cache: remote";
  cacheLife("hours");
  cacheTag("jobs");
  try {
    return (await fromSupabase()) ?? fromFile();
  } catch (e) {
    console.error("[jobs] falling back to the saved feed:", e);
    return fromFile();
  }
}

/** One job by id, straight from the database (any open job, not just the newest). */
/**
 * An open job's row and description in one request: its page needs both, and three separate lookups (is it open, the
 * job, the description) made an uncached job page wait on the database three times in a row. Null when the database
 * answered that the job isn't open. Throws when the database couldn't be asked, so a failure is never cached.
 */
async function openJobRecord(id: string): Promise<(Row & { description: string | null }) | null> {
  "use cache";
  cacheLife("days");
  cacheTag("job-page", `job:${id}`);
  if (!URL || !KEY) throw new Error("no database");
  const res = await fetch(`${URL}/rest/v1/jobs?select=${COLUMNS},role_slug,description&id=eq.${encodeURIComponent(id)}&status=eq.open`, { headers: { apikey: KEY }, cache: "no-store" });
  if (!res.ok) throw new Error(`job lookup failed: ${res.status}`);
  const [row] = (await res.json()) as (Row & { description: string | null })[];
  return row ?? null;
}

export async function getJob(id: string): Promise<Job | undefined> {
  "use cache";
  cacheLife("days");
  cacheTag("job-page", `job:${id}`);
  if (!/^[\w.-]{1,160}$/.test(id)) return undefined;
  if (URL && KEY) {
    try {
      // The database answered: no row means the job closed. Crawlers ask for closed jobs constantly, so this
      // must not fall through to loading the whole feed.
      const row = await openJobRecord(id);
      return row ? toJob(row, Date.now()) : undefined;
    } catch (e) {
      console.error("[jobs] job lookup failed:", e);
    }
  }
  return (await getJobFeed()).jobs.find((j) => j.id === id);
}

/**
 * A few other open jobs for the same role (else the same category), for a job page's "Similar jobs". Index-only
 * lookups that answer in milliseconds: the full-text search used before took seconds on an uncached page, and Google
 * waited for it on every job page it crawled.
 */
export async function similarJobs(job: Job): Promise<JobLite[]> {
  "use cache";
  cacheLife("days");
  cacheTag("job-page");
  if (!URL || !KEY) return [];
  const by = job.roleSlug
    ? `role_slug=eq.${encodeURIComponent(job.roleSlug)}`
    : job.category
      ? `category=eq.${encodeURIComponent(job.category)}&order=posted_at.desc.nullslast`
      : null;
  if (!by) return [];
  try {
    const res = await fetch(`${URL}/rest/v1/jobs?select=${COLUMNS}&status=eq.open&${by}&id=neq.${encodeURIComponent(job.id)}&limit=4`, {
      headers: { apikey: KEY },
      cache: "no-store",
    });
    if (!res.ok) return [];
    const now = Date.now();
    return ((await res.json()) as Row[]).map((r) => toJob(r, now)).slice(0, 3);
  } catch {
    return [];
  }
}

/**
 * True only when the database answered that this job isn't open (closed, or never existed), so its page can return a
 * real 404. Throws when the database couldn't be asked: a failed lookup must never tell Google a live job is gone.
 */
export async function jobIsGone(id: string): Promise<boolean> {
  if (!/^[\w.-]{1,160}$/.test(id)) return true;
  return (await openJobRecord(id)) === null;
}

export type JobStats = { total: number; updatedAt: string | null; companies: number; countries: number };

/** Site-wide totals only (~100 bytes), for pages that don't show any feed jobs. */
export async function jobStats(): Promise<JobStats> {
  "use cache: remote";
  cacheLife("hours");
  cacheTag("jobs");
  const rows = await rpc<{ jobs: number; companies: number; countries: number; updated_at: string }[]>("job_stats", {});
  const s = rows?.[0];
  if (s) return { total: Number(s.jobs), updatedAt: s.updated_at, companies: Number(s.companies), countries: Number(s.countries) };
  const { total, updatedAt, companies, countries } = await getJobFeed();
  return { total, updatedAt, companies, countries };
}

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T | null> {
  if (!URL || !KEY) return null;
  try {
    const res = await fetch(`${URL}/rest/v1/rpc/${name}`, {
      method: "POST",
      headers: { apikey: KEY, "Content-Type": "application/json" },
      body: JSON.stringify(args),
      cache: "no-store",
    });
    if (!res.ok) {
      console.error(`[jobs] ${name} failed: ${res.status} ${await res.text()}`);
      return null;
    }
    return (await res.json()) as T;
  } catch (e) {
    console.error(`[jobs] ${name} failed:`, e);
    return null;
  }
}

export type JobQuery = {
  q: string;
  cat: string;
  where: string;
  remote: boolean;
  visa: boolean;
  pay: boolean;
  level: string;
  sort: "match" | "newest";
  /** Location: "auto" (nearby first, or nearby only when browsing), "only", or "off". */
  near?: "auto" | "only" | "off";
  /** Search exactly what was typed, without typo correction. */
  exact?: boolean;
  /** Country code named in the search ("IN"), from "remote jobs in india". */
  country?: string;
  /** Match jobs with any of the words (ranked by how many), when none has them all. */
  any?: boolean;
};

export type Near = { lat: number; lon: number; only: boolean } | null;

type SearchRow = Pick<Row, "id" | "title" | "company" | "city" | "country" | "region" | "workplace" | "visa" | "salary_min" | "salary_max" | "salary_currency" | "salary_period" | "level" | "years" | "skills" | "posted_at" | "category" | "verified" | "source" | "company_domain"> & { total: number };

/** Searches every open job in the database. Cached briefly per query so popular searches are instant. */
/** strict: throw when the database search fails (so a cached page never keeps the fallback list) instead of
 * searching the saved feed. */
export async function searchJobs(f: JobQuery, page = 1, perPage = 40, near: Near = null, strict = false): Promise<{ jobs: JobLite[]; total: number }> {
  "use cache";
  cacheLife("minutes");
  cacheTag("jobs");
  const rows = await rpc<SearchRow[]>("search_jobs", {
    q: f.q.slice(0, 100),
    cat: f.cat === "all" ? "" : f.cat,
    region_in: f.where === "anywhere" ? "" : f.where,
    remote_only: f.remote,
    visa_only: f.visa,
    pay_only: f.pay,
    lvl: f.level === "any" ? "" : f.level,
    sort: f.sort === "newest" ? "newest" : "relevance",
    lim: perPage,
    off: (Math.max(1, page) - 1) * perPage,
    near_lat: near?.lat ?? null,
    near_lon: near?.lon ?? null,
    near_only: near?.only ?? false,
    country_in: f.country ?? "",
    match_any: f.any ?? false,
  });
  if (!rows) {
    if (strict) throw new Error("search_jobs failed");
    // No database: search the saved feed instead.
    const { filterJobs, emptyFilters } = await import("@/lib/search");
    const all = filterJobs((await getJobFeed()).jobs, { ...emptyFilters, q: f.q });
    return { jobs: all.slice((page - 1) * perPage, page * perPage), total: all.length };
  }
  return { total: Number(rows[0]?.total ?? 0), jobs: searchRowsToJobs(rows) };
}

/** search_jobs rows as the site's job list items. */
function searchRowsToJobs(rows: Omit<SearchRow, "total">[]): JobLite[] {
  const now = Date.now();
  return rows.map((r) => {
    const posted = r.posted_at ? Date.parse(r.posted_at) : now;
    return {
      id: r.id,
      title: r.title,
      company: r.company,
      city: r.city,
      country: r.country,
      region: r.region,
      workplace: r.workplace,
      visa: r.visa,
      salary:
        r.salary_min != null && r.salary_max != null && r.salary_currency
          ? { min: Number(r.salary_min), max: Number(r.salary_max), currency: r.salary_currency, period: r.salary_period ?? "year" }
          : null,
      level: r.level,
      years: r.years,
      skills: r.skills ?? [],
      postedDaysAgo: Math.max(0, Math.floor((now - posted) / DAY)),
      category: r.category,
      verified: r.verified,
      companyDomain: r.company_domain,
      source: r.source,
    };
  });
}

export type RoleListing = { total: number; jobs: JobLite[]; paid: JobLite[] };

/**
 * A role page's saved jobs (db/054: refreshed a few pages at a time by a database schedule, so a visit never waits
 * on a live search), kept for an hour. Throws when there's no saved copy yet or the lookup failed, so a miss is
 * never kept.
 */
export async function roleListing(roleSlug: string, placeSlug: string): Promise<RoleListing> {
  "use cache: remote";
  cacheLife("hours");
  cacheTag("jobs");
  if (!URL || !KEY) throw new Error("no database");
  const res = await fetch(
    `${URL}/rest/v1/role_listings?select=total,jobs,paid&role_slug=eq.${encodeURIComponent(roleSlug)}&place_slug=eq.${encodeURIComponent(placeSlug)}&refreshed_at=not.is.null`,
    { headers: { apikey: KEY }, cache: "no-store" },
  );
  if (!res.ok) throw new Error(`role_listings failed: ${res.status}`);
  const [row] = (await res.json()) as { total: number; jobs: SearchRow[] | null; paid: SearchRow[] | null }[];
  if (!row) throw new Error("no saved listing yet");
  return { total: Number(row.total ?? 0), jobs: searchRowsToJobs(row.jobs ?? []), paid: searchRowsToJobs(row.paid ?? []) };
}

/** How many open jobs each category has, for the browse chips. */
export async function jobCategories(): Promise<{ category: string; n: number }[]> {
  "use cache: remote";
  cacheLife("hours");
  cacheTag("jobs");
  const rows = await rpc<{ category: string; n: number }[]>("job_categories", {});
  return (rows ?? []).map((r) => ({ category: r.category, n: Number(r.n) }));
}

/**
 * The job's full description as plain text, for matching and the ATS check (pages show the summary
 * and link to the employer's own posting). Falls back to the summary when there's no full text.
 */
export async function getJobText(id: string): Promise<string> {
  "use cache";
  cacheLife("days");
  cacheTag("job-page", `job:${id}`);
  if (!/^[\w.-]{1,160}$/.test(id)) return "";
  // An open job's description comes with the job itself (one request, shared with its page).
  const open = URL && KEY ? await openJobRecord(id).catch(() => undefined) : undefined;
  if (open?.description) return open.description;
  const job = open ? toJob(open, Date.now()) : await getJob(id);
  const fallback = job ? [job.summary, ...job.duties].filter(Boolean).join("\n") : "";
  if (!URL || !KEY || open) return fallback;
  // Closed jobs (an employer's past posting, an application to it) still show their description.
  try {
    const res = await fetch(`${URL}/rest/v1/jobs?select=description&id=eq.${encodeURIComponent(id)}`, { headers: { apikey: KEY }, cache: "no-store" });
    if (!res.ok) return fallback;
    const [row] = (await res.json()) as { description: string }[];
    return row?.description || fallback;
  } catch {
    return fallback;
  }
}

export type MapPin = { city: string; country: string; lat: number; lon: number; n: number };

/** One pin per metro area with how many open jobs it has, for the home page map. */
export async function jobMap(): Promise<MapPin[]> {
  "use cache: remote";
  cacheLife("hours");
  cacheTag("jobs");
  const rows = await rpc<MapPin[]>("job_map", { max_pins: 80 });
  return (rows ?? []).map((r) => ({ ...r, n: Number(r.n) }));
}

/** The query with likely typos fixed ("data enginnering" -> "data engineering"), or null when it looks right. */
export async function correctQuery(q: string): Promise<string | null> {
  "use cache";
  cacheLife("hours");
  if (!q.trim()) return null;
  return rpc<string | null>("correct_query", { q: q.slice(0, 100) });
}

/** Website domains for company names Rolearch already reads ("deloitte" -> "deloitte.com"), for profile logos. */
export async function companyDomains(names: string[]): Promise<Record<string, string>> {
  "use cache";
  cacheLife("days");
  const list = [...new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean))].slice(0, 40);
  if (!list.length) return {};
  const rows = await rpc<{ name: string; domain: string }[]>("company_domains", { names: list });
  return Object.fromEntries((rows ?? []).map((r) => [r.name, r.domain]));
}

/** Job ids per public sitemap file (Google reads at most 50,000 URLs per file). */
export const SITEMAP_PAGE = 20000;

// While the site runs, a failed lookup throws: the refresh errors and the last good sitemaps keep being served,
// where "0 jobs" would be cached and turn every file after the first into a 404 for search engines.
// During a build there is no last good version, and a database hiccup must never fail the deployment: fall back
// to a generous page count (files past the end are simply empty) and let the hourly refresh fill them in.
const BUILDING = process.env.NEXT_PHASE === "phase-production-build";
const FALLBACK_PAGES = 60;
// Jobs are re-imported every 8 hours, and each file is over a megabyte to store: no need to store it again hourly.
const SITEMAP_LIFE = { stale: 300, revalidate: 8 * 3600, expire: 3 * 86400 };

/** How many sitemap files the open jobs fill (db/021_sitemap_pages.sql keeps them prebuilt). */
export async function jobSitemapPages(): Promise<number> {
  "use cache: remote";
  const n = await rpc<number>("job_sitemap_count", {});
  if (n == null) {
    if (!BUILDING) throw new Error("job_sitemap_count failed");
    cacheLife("hours");
    return FALLBACK_PAGES;
  }
  cacheLife(SITEMAP_LIFE);
  return Math.max(1, Math.ceil(n / SITEMAP_PAGE));
}

/** One sitemap file's open jobs: [id, posted date]. */
export async function jobSitemap(page: number): Promise<[string, string | null][]> {
  "use cache: remote";
  const rows = await rpc<[string, string | null][]>("job_sitemap", { p_page: page, p_size: SITEMAP_PAGE });
  if (rows == null) {
    if (!BUILDING) throw new Error(`job_sitemap page ${page} failed`);
    cacheLife("hours");
    return [];
  }
  cacheLife(SITEMAP_LIFE);
  return rows;
}
