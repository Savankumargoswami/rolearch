import { ArrowRight, ScanSearch } from "lucide-react";
import type { Metadata } from "next";
import { cacheLife, cacheTag } from "next/cache";
import Link from "next/link";
import { JobRow } from "@/components/job-row";
import { roleListing, searchJobs, type JobQuery } from "@/data/db";
import type { JobLite } from "@/data/types";
import { formatJobCount } from "@/lib/job-query";
import { findPlace, findRole, heading, METROS, ROLES, SPECIAL, stats, type Place, type Role } from "@/lib/seo-pages";

const PER_PAGE = 30;
// Search matches descriptions too; the page lists jobs whose title names the role, from a wider first pull.
const PULL = 100;

/** The newest US jobs for a role (and place), kept for an hour. A failed search throws, so it isn't kept. */
async function cachedListing(roleSlug: string, placeSlug: string) {
  "use cache: remote"; // shared across server instances: each instance used to rebuild it (slow pages, extra egress)
  cacheLife("hours");
  cacheTag("jobs");
  const r = findRole(roleSlug)!;
  const p = placeSlug ? findPlace(placeSlug) : undefined;
  const f: JobQuery = { q: r.q, cat: "all", where: "anywhere", remote: p?.kind === "remote", visa: p?.kind === "visa", pay: false, level: "any", sort: "match", country: "US" };
  const near = p?.kind === "metro" ? { lat: p.lat, lon: p.lon, only: true } : null;
  const { jobs, total } = await searchJobs(f, 1, PULL, near, true);
  const words = r.q.toLowerCase().split(/\s+/).filter(Boolean);
  // Role words are plain letters ("data engineer", "hvac"), so they're safe inside a pattern.
  const titled = jobs.filter((j) => words.every((w) => new RegExp(`\\b${w}`, "i").test(j.title)));
  return { total, jobs: (titled.length >= 5 ? titled : jobs).slice(0, PER_PAGE) };
}

/** Recent listings for the role that publish pay (for the pay insight), kept for an hour. */
async function cachedPaid(roleSlug: string, placeSlug: string): Promise<JobLite[]> {
  "use cache: remote";
  cacheLife("hours");
  cacheTag("jobs");
  const r = findRole(roleSlug)!;
  const p = placeSlug ? findPlace(placeSlug) : undefined;
  const f: JobQuery = { q: r.q, cat: "all", where: "anywhere", remote: p?.kind === "remote", visa: p?.kind === "visa", pay: true, level: "any", sort: "match", country: "US" };
  const near = p?.kind === "metro" ? { lat: p.lat, lon: p.lon, only: true } : null;
  const { jobs } = await searchJobs(f, 1, PULL, near, true);
  const words = r.q.toLowerCase().split(/\s+/).filter(Boolean);
  const titled = jobs.filter((j) => words.every((w) => new RegExp(`\\b${w}`, "i").test(j.title)));
  return titled.length >= 5 ? titled : jobs;
}

/** null when the search failed this time (it's tried again on the next visit). */
type Found = { jobs: JobLite[]; total: number; paid?: JobLite[] };

/** The saved copy (db/054) when there is one, else a live search. null when both failed this time. */
async function listing(roleSlug: string, placeSlug: string): Promise<Found | null> {
  try {
    const saved = await roleListing(roleSlug, placeSlug);
    return { total: saved.total, jobs: saved.jobs, paid: saved.paid };
  } catch {
    // no saved copy yet (a new role or place): search live
  }
  try {
    return await cachedListing(roleSlug, placeSlug);
  } catch {
    return null;
  }
}

/** The same listing and figures as the page, as data (the phone app's /api/app/content?kind=role). null if unknown. */
export async function roleData(roleSlug: string, placeSlug = "") {
  const r = findRole(roleSlug);
  const p = placeSlug ? findPlace(placeSlug) : undefined;
  if (!r || (placeSlug && !p)) return null;
  const found = await listing(r.slug, p?.slug ?? "");
  if (!found) return { heading: heading(r, p), role: r, place: p ?? null, total: 0, jobs: [] as JobLite[], stats: null, failed: true };
  const paid = found.paid ?? (await cachedPaid(r.slug, p?.slug ?? "").catch(() => [] as JobLite[]));
  const s = { ...stats(found.jobs), payInsight: stats(paid).payInsight ?? stats(found.jobs).payInsight };
  return { heading: heading(r, p), role: r, place: p ?? null, total: found.total, jobs: found.jobs.slice(0, PER_PAGE), stats: s, failed: false };
}

const where = (p?: Place) => (!p ? "across the US" : p.kind === "metro" ? `in and around ${p.name}, ${p.state}` : p.kind === "remote" ? "you can do remotely" : "where the employer sponsors visas");

const path = (r: Role, p?: Place) => `/roles/${r.slug}${p ? `/${p.slug}` : ""}`;

/** The same search on the full jobs page, with every filter. */
function searchLink(r: Role, p?: Place) {
  const sp = new URLSearchParams({ q: r.q, sort: "newest" });
  if (p?.kind === "remote") sp.set("remote", "1");
  if (p?.kind === "visa") sp.set("visa", "1");
  if (p?.kind === "metro") sp.set("q", `${r.q} ${p.name}`);
  return `/jobs?${sp}`;
}

export async function roleMetadata(roleSlug: string, placeSlug = ""): Promise<Metadata> {
  const r = findRole(roleSlug);
  const p = placeSlug ? findPlace(placeSlug) : undefined;
  if (!r || (placeSlug && !p)) return { robots: { index: false } };
  const found = await listing(r.slug, p?.slug ?? "");
  const total = found?.total ?? 0;
  const title = heading(r, p);
  return {
    title,
    description: `${formatJobCount(total)} open ${r.name} jobs ${where(p)}, straight from employers' own career sites. No staffing agencies, no reposts. Check your resume against any of them for free.`,
    alternates: { canonical: path(r, p) },
    // Thin pages help nobody: only pages with real listings are offered to search engines. A failed load says
    // nothing about the page, so it never hides it (it did, and Google was told to drop most role pages).
    robots: found && total < 3 ? { index: false } : undefined,
  };
}

export async function RolePage({ roleSlug, placeSlug = "" }: { roleSlug: string; placeSlug?: string }) {
  const r = findRole(roleSlug);
  const p = placeSlug ? findPlace(placeSlug) : undefined;
  if (!r || (placeSlug && !p)) return null;
  const found = await listing(r.slug, p?.slug ?? "");
  if (!found) {
    return (
      <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
        <h1 className="font-display text-4xl font-semibold tracking-[-0.03em] text-balance sm:text-5xl">{heading(r, p)}</h1>
        <p className="mt-3 text-lg text-muted">We couldn&apos;t load these jobs just now. Please try again in a minute.</p>
      </div>
    );
  }
  const { jobs, total } = found;
  // Pay insight from the wider set of listings that publish pay; the rest from the newest listings shown.
  const paid = found.paid ?? (await cachedPaid(roleSlug, placeSlug).catch(() => [] as JobLite[]));
  const s = { ...stats(jobs), payInsight: stats(paid).payInsight ?? stats(jobs).payInsight };
  const near = p?.kind === "metro" ? METROS.filter((m) => m.kind === "metro" && m.state === p.state && m.slug !== p.slug) : [];
  const otherPlaces = [...near, ...METROS.filter((m) => !near.includes(m) && m.slug !== p?.slug)].slice(0, 12);

  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
      <nav aria-label="Breadcrumb" className="text-sm text-muted">
        <Link href="/roles" className="hover:text-ink">Jobs by role</Link>
        {" / "}
        {p ? <Link href={path(r)} className="hover:text-ink">{r.name}</Link> : <span>{r.name}</span>}
        {p && <> / <span>{p.kind === "metro" ? `${p.name}, ${p.state}` : p.name}</span></>}
      </nav>
      <h1 className="mt-3 font-display text-4xl font-semibold tracking-[-0.03em] text-balance sm:text-5xl">{heading(r, p)}</h1>
      <p className="mt-3 max-w-[65ch] text-lg text-muted">
        {total > 0
          ? `${formatJobCount(total)} open ${r.name} jobs ${where(p)}, straight from employers' own career sites. No staffing agencies, no reposts. Updated every few hours.`
          : `No open ${r.name} jobs ${where(p)} right now. New jobs arrive every few hours; see nearby places and related roles below.`}
      </p>

      <Link
        href="/ats"
        className="mt-6 flex items-center justify-between gap-4 rounded-2xl bg-ink p-4 text-paper transition-colors hover:bg-ink-hover sm:p-5"
      >
        <span className="flex items-start gap-3">
          <ScanSearch aria-hidden="true" className="mt-0.5 size-5 shrink-0 text-signal" />
          <span>
            <span className="block font-display font-semibold">Will your resume get past the filter?</span>
            <span className="block text-sm text-[#c9d2de]">Free ATS check for any of these jobs: match score, missing keywords and the screening questions that knock people out.</span>
          </span>
        </span>
        <ArrowRight aria-hidden="true" className="size-5 shrink-0" />
      </Link>

      {(s.pay || s.employers.length > 0) && total > 0 && (
        <dl className="mt-6 grid gap-3 sm:grid-cols-3">
          {s.pay && (
            <div className="rounded-2xl border border-line p-4">
              <dt className="text-sm text-muted">Typical posted pay</dt>
              <dd className="mt-1 font-display text-2xl font-semibold">{s.pay}</dd>
              <dd className="text-xs text-muted">Median of the newest listings that show pay</dd>
            </div>
          )}
          {s.employers.length > 0 && (
            <div className="rounded-2xl border border-line p-4 sm:col-span-2">
              <dt className="text-sm text-muted">Hiring most right now</dt>
              <dd className="mt-1 text-[0.95rem]">{s.employers.map((e) => e.name).join(" · ")}</dd>
              {s.cities.length > 1 && p?.kind !== "metro" && <dd className="mt-2 text-sm text-muted">Top places: {s.cities.join(", ")}</dd>}
            </div>
          )}
        </dl>
      )}

      {s.payInsight && total > 0 && (
        <section aria-labelledby="pay-h" className="mt-6 rounded-2xl border border-line p-4">
          <h2 id="pay-h" className="font-display text-lg font-semibold">
            {r.name} pay {where(p)}
          </h2>
          <p className="mt-1 text-[0.95rem]">
            Most posted ranges sit between <strong>{s.payInsight.low}</strong> and <strong>{s.payInsight.high}</strong> {s.payInsight.unit === "year" ? "a year" : "an hour"}.
          </p>
          {s.payInsight.byLevel.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-2 text-sm">
              {s.payInsight.byLevel.map((b) => (
                <li key={b.level} className="rounded-full bg-ink-soft px-3 py-1">
                  <span className="capitalize">{b.level === "lead" ? "Lead" : b.level}</span>: {b.median} <span className="text-muted">({b.n})</span>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-muted">
            From {s.payInsight.n} of the newest listings that publish pay (the middle half of their midpoints). Employer-posted ranges, not reported salaries.
          </p>
        </section>
      )}

      {jobs.length > 0 && (
        <section aria-labelledby="newest" className="mt-8">
          <h2 id="newest" className="font-display text-2xl font-semibold tracking-[-0.02em]">Open {r.name} jobs</h2>
          <div className="mt-3 divide-y divide-line">
            {jobs.map((j) => (
              <JobRow key={j.id} job={j} />
            ))}
          </div>
          {total > jobs.length && (
            <Link href={searchLink(r, p)} className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-full border border-ink px-5 font-medium hover:bg-ink hover:text-paper">
              See all {formatJobCount(total)} jobs
              <ArrowRight aria-hidden="true" className="size-4" />
            </Link>
          )}
        </section>
      )}

      <section aria-labelledby="more" className="mt-12 grid gap-8 sm:grid-cols-2">
        <div>
          <h2 id="more" className="font-semibold">{r.name} jobs elsewhere</h2>
          <ul className="mt-2 flex flex-wrap gap-2 text-sm">
            {[...SPECIAL.filter((x) => x.slug !== p?.slug), ...otherPlaces].map((x) => (
              <li key={x.slug}>
                <Link href={path(r, x)} className="inline-flex min-h-9 items-center rounded-full border border-line px-3 hover:border-ink">
                  {x.kind === "metro" ? `${x.name}, ${x.state}` : x.kind === "remote" ? "Remote" : "Visa sponsorship"}
                </Link>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <h2 className="font-semibold">Other roles {p ? (p.kind === "metro" ? `in ${p.name}` : p.kind === "remote" ? "you can do remotely" : "with visa sponsorship") : "across the US"}</h2>
          <ul className="mt-2 flex flex-wrap gap-2 text-sm">
            {ROLES.filter((x) => x.slug !== r.slug)
              .slice(0, 24)
              .map((x) => (
                <li key={x.slug}>
                  <Link href={path(x, p)} className="inline-flex min-h-9 items-center rounded-full border border-line px-3 hover:border-ink">
                    {x.name}
                  </Link>
                </li>
              ))}
          </ul>
        </div>
      </section>
    </div>
  );
}
