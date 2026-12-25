import { ArrowLeft, ArrowUpRight, Check, CircleDashed, GraduationCap, Minus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { after, connection } from "next/server";
import { cache, Suspense, ViewTransition } from "react";
import { ApplyButton } from "@/components/apply-button";
import { CompanyLogo } from "@/components/company-logo";
import { JobDescription } from "@/components/job-description";
import { AtsPanel } from "@/components/ats-panel";
import { HiringTeam } from "@/components/hiring-team";
import { breadcrumbs, JsonLd } from "@/components/json-ld";
import { JobRow } from "@/components/job-row";
import { MatchRing } from "@/components/match-ring";
import { CountedLink, ExternalApply, TrackButton } from "@/components/track-button";
import { getJob, getJobText, jobIsGone, similarJobs } from "@/data/db";
import { freeResources, hasResources } from "@/data/learning";
import { FreeLearningCard } from "@/components/free-learning";
import type { Job } from "@/data/types";
import { t, type MessageKey } from "@/i18n";
import { place, postedAgo, salaryRange } from "@/lib/format";
import { fitReport, type FitReport } from "@/lib/fit";
import { loadBadges, loadCorrections } from "@/lib/fit-data";
import { jobRequirements, type JobRequirements } from "@/lib/job-requirements";
import type { Match, ReqStatus, Requirement } from "@/lib/match";
import { loadViewer } from "@/lib/profile";
import { matchProfile } from "@/lib/role-match";
import { roadmapForTitle } from "@/lib/roadmaps";
import { fitTitle, notARealJob } from "@/lib/seo-title";
import { SKILLS } from "@/lib/skill-tests";
import { createClient } from "@/lib/supabase/server";

// The ATS check's actions run here: reading a resume and tailoring it take 20-40 seconds each.
export const maxDuration = 120;

// Rendered on each visit and never stored. There are about 2M job pages and most are opened once (by a crawler), so
// keeping a copy of each cost more than anything else on the Vercel bill (ISR writes) and was almost never read back.
// The lookups behind the page are index-only, and waiting for them first is what lets a closed job answer a real 404.
export const instant = false;

export async function generateMetadata({ params }: PageProps<"/jobs/[id]">): Promise<Metadata> {
  await connection();
  const { id } = await params;
  const job = await getJob(id);
  if (!job) {
    // Gone jobs answer 404 from the page itself (below); if the database couldn't be asked, the page stays, unindexed.
    return { robots: { index: false } };
  }
  const where = place(job);
  // Until a refresh stores the description, the page is a title and a line: too thin to index. db/028 keeps the same
  // jobs out of the sitemap; both pick the job up once its description arrives.
  const thin = (await getJobText(job.id)).trim().length < 300;
  // Job pages are public so search engines can list them; match, ATS check and tracking need an account.
  const description = [job.summary, `${job.company} · ${where}.`, job.salary ? `${salaryRange(job.salary)}.` : ""].filter(Boolean).join(" ");
  return {
    title: fitTitle(job.title, ` at ${job.company}`),
    // A short summary leaves results with a fragment: say what the page offers too (Google shows about 155 characters).
    description: description.length >= 110 ? description : `${description} See the skills this ${job.title} job asks for and check your resume against it, free.`,
    alternates: { canonical: `/jobs/${job.id}` },
    ...((thin || notARealJob(job.title)) && { robots: { index: false, follow: true } }),
  };
}

/** "Roadmap for this role", when the job's title maps to one of the career roadmaps. */
async function RoadmapLink({ title }: { title: string }) {
  const rm = await roadmapForTitle(title);
  if (!rm) return null;
  return (
    <Link href={`/roadmaps/${rm.slug}`} className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface p-5 transition-colors hover:border-ink">
      <span>
        <span className="block font-semibold">Career roadmap: {rm.role}</span>
        <span className="block text-sm text-muted">What to learn, how to practice and free resources, from beginner to expert.</span>
      </span>
      <span aria-hidden="true">→</span>
    </Link>
  );
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The plain-text description as simple HTML: paragraphs, and bullet lines as lists. */
function descriptionHtml(text: string) {
  return text
    .split(/\n\s*\n/)
    .map((block) => {
      const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
      if (lines.length > 1 && lines.every((l) => /^[-•*·]\s/.test(l))) {
        return `<ul>${lines.map((l) => `<li>${escapeHtml(l.replace(/^[-•*·]\s+/, ""))}</li>`).join("")}</ul>`;
      }
      return lines.length ? `<p>${lines.map(escapeHtml).join("<br>")}</p>` : "";
    })
    .join("");
}

const POSTED_TYPES: Record<string, string> = { full_time: "FULL_TIME", part_time: "PART_TIME", contract: "CONTRACTOR", temporary: "TEMPORARY", internship: "INTERN" };
const TYPE_WORDS: [string, RegExp][] = [
  ["INTERN", /\bintern(ship)?s?\b|\bco-?op\b/i],
  ["PART_TIME", /\bpart[- ]?time\b|\bP\/T\b|\bteilzeit\b|\btemps partiel\b/i],
  ["FULL_TIME", /\bfull[- ]?time\b|\bF\/T\b|\b40 hours\b|\bvollzeit\b|\btemps plein\b/i],
  ["PER_DIEM", /\bper[- ]diem\b|\bPRN\b/],
  ["TEMPORARY", /\b(temporary|seasonal) (role|position|job|assignment|employee|worker)s?\b/i],
  ["CONTRACTOR", /\bcontract(-to-hire)? (role|position|job|assignment)\b|\b(1099|W-?2) contract\b/i],
];

/** The job's employment type for search engines: what the employer chose on Rolearch, else what the title or the
 *  description's opening says. Left out when the job doesn't say, rather than guessed. */
/** 30 days after the job data was last refreshed (posted date plus its age when we loaded it). */
function validThrough(job: Job): string | undefined {
  const posted = job.postedAt ? Date.parse(job.postedAt) : NaN;
  if (Number.isNaN(posted)) return undefined;
  const checked = posted + Math.max(0, job.postedDaysAgo) * 86_400_000;
  return new Date(checked + 30 * 86_400_000).toISOString();
}

function employmentTypes(job: Job, text: string): string[] {
  if (job.source === "Rolearch") return [POSTED_TYPES[job.employment ?? ""] ?? "FULL_TIME"];
  // The title first, then the whole description: "Full time" is often in a closing "Schedule:" or "Job type:" line.
  // An internship says so in its title; a description's "our interns" or "internship program" is about other jobs.
  for (const [words, types] of [[job.title, TYPE_WORDS], [text, TYPE_WORDS.filter(([type]) => type !== "INTERN")]] as const) {
    const found = types.filter(([, re]) => re.test(words)).map(([type]) => type);
    if (found.length) return found;
  }
  return [];
}

/** The US state of the job's city (GeoNames), for the listing's address. Cities in several states are told apart by
 *  the job's coordinates; without them only a name used in one state counts. */
async function usState(job: Job): Promise<string | undefined> {
  if (job.countryCode !== "US" || !job.city || job.city === "Remote") return undefined;
  const states = (await import("@/data/us-city-states.json")).default as unknown as Record<string, [string, number, number][]>;
  const places = states[job.city.toLowerCase()];
  if (!places?.length) return undefined;
  if (job.lat != null && job.lon != null) {
    const [best] = places
      .map(([st, lat, lon]) => ({ st, d: Math.hypot(lat - job.lat!, (lon - job.lon!) * Math.cos((lat * Math.PI) / 180)) }))
      .sort((a, b) => a.d - b.d);
    if (best.d < 0.7) return best.st; // within about 75 km
  }
  return new Set(places.map(([st]) => st)).size === 1 ? places[0][0] : undefined;
}

/** A US job whose "city" is only its state's code ("NC"). */
const stateAsCity = (job: Job) => (job.countryCode === "US" && /^[A-Z]{2}$/.test(job.city) ? job.city : undefined);

/** The job's city when it names one: not "Remote", the country, a placeholder like "_", or a bare state code. */
const realCity = (job: Job) =>
  Boolean(job.city) && job.city !== "Remote" && job.city !== job.country && /\p{L}{2}/u.test(job.city) && !stateAsCity(job);

/** schema.org JobPosting, so search engines (Google for Jobs) can list the job. Matches what the page shows.
 *  validThrough is a rolling window: 30 days past our last check of the employer's site (jobs are re-checked daily,
 *  and a closed job's page stops existing, 404, so Google drops it). Fields the employer didn't publish (salary,
 *  street address, postal code) are left out rather than guessed, as Google's guidelines require. */
function jobPostingLd(job: Job, text: string, state: string | undefined) {
  const types = employmentTypes(job, text);
  const remote = job.workplace === "remote";
  const country = job.countryCode || undefined;
  const fallback = `<p>${escapeHtml(job.summary)}</p>${job.duties.length ? `<ul>${job.duties.map((d) => `<li>${escapeHtml(d)}</li>`).join("")}</ul>` : ""}`;
  return {
    "@context": "https://schema.org",
    "@type": "JobPosting",
    title: job.title,
    description: text.trim().length >= 120 ? descriptionHtml(text) : fallback,
    identifier: { "@type": "PropertyValue", name: job.company, value: job.id },
    datePosted: (job.postedAt ?? "").slice(0, 10) || undefined,
    ...(validThrough(job) && { validThrough: validThrough(job) }),
    // No directApply: applying needs a Rolearch account first.
    // Unknown type: schema.org's OTHER, rather than guessing full time.
    employmentType: types.length === 0 ? "OTHER" : types.length === 1 ? types[0] : types,
    hiringOrganization: {
      "@type": "Organization",
      name: job.company,
      ...(job.companyDomain && { sameAs: `https://${job.companyDomain}`, logo: `https://www.rolearch.com/logo/${job.companyDomain}` }),
    },
    ...(remote
      ? { jobLocationType: "TELECOMMUTE", ...(country && { applicantLocationRequirements: { "@type": "Country", name: country } }) }
      : {
          jobLocation: {
            "@type": "Place",
            // Without a known city, `city` holds the country name; the locality is left out then, and when the
            // employer gave only a placeholder ("_") or a state code ("NC") as the city.
            address: {
              "@type": "PostalAddress",
              ...(realCity(job) && { addressLocality: job.city }),
              ...((state ?? stateAsCity(job)) && { addressRegion: state ?? stateAsCity(job) }),
              addressCountry: country ?? job.country,
            },
          },
        }),
    ...(job.salary && {
      baseSalary: {
        "@type": "MonetaryAmount",
        currency: job.salary.currency,
        value: { "@type": "QuantitativeValue", minValue: job.salary.min, maxValue: job.salary.max, unitText: job.salary.period.toUpperCase() },
      },
    }),
  };
}

const reqIcon: Record<ReqStatus, { Icon: typeof Check; cls: string; label: string }> = {
  verified: { Icon: Check, cls: "bg-ink text-paper", label: t("job.reqVerified") },
  listed: { Icon: CircleDashed, cls: "bg-ink-soft text-ink", label: t("job.reqListed") },
  missing: { Icon: Minus, cls: "border border-line text-muted", label: t("job.reqMissing") },
};

type ViewerMatch = { signedIn: boolean; hasProfile: boolean; match: Match | null; req: JobRequirements | null; fit: FitReport | null };

/**
 * The viewer's match with this job, from their saved profile and the job's requirements (read from its
 * description once, then stored). Cached per request: the match card, ATS panel and list all share it.
 */
const viewerMatch = cache(async (id: string): Promise<ViewerMatch> => {
  const job = await getJob(id);
  const viewer = await loadViewer();
  if (!job || !viewer) return { signedIn: Boolean(viewer), hasProfile: false, match: null, req: null, fit: null };
  const description = await getJobText(job.id);
  const req = await jobRequirements(job, description);
  const p = viewer.profile;
  const hasProfile = p.resume.experience.length + p.resume.skills.length > 0;
  if (!hasProfile) return { signedIn: true, hasProfile, match: null, req, fit: null };
  const db = await createClient();
  const [badges, corrections] = await Promise.all([loadBadges(db, viewer.id), loadCorrections(db, viewer.id)]);
  // The job-fit verdict (no screening read here, so a job page never triggers an extra AI call).
  const fit = fitReport(
    {
      title: job.title,
      description,
      required: (req?.required.length ? req.required : job.skills).slice(0, 14),
      preferred: (req?.preferred ?? []).slice(0, 8),
      certifications: (req?.certifications ?? []).slice(0, 6),
      years: req?.years || job.years,
      education: req?.education ?? "none",
    },
    p,
    { badges, corrections, tests: SKILLS, source: req?.required.length ? "stored" : "tags" },
  );
  return { signedIn: true, hasProfile, match: matchProfile({ title: job.title, skills: job.skills, years: job.years, description }, p, req), req, fit };
});

export default async function JobPage({ params }: PageProps<"/jobs/[id]">) {
  // A closed or unknown job answers a real 404 so search engines drop it; this runs before the page starts
  // streaming (a notFound() inside the stream still answers 200). A failed lookup never counts as gone.
  await connection();
  if (await jobIsGone((await params).id).catch(() => false)) notFound();
  return (
    <Suspense fallback={<div className="mx-auto h-[70vh] max-w-6xl animate-pulse px-4 pt-10 sm:px-6" aria-hidden="true" />}>
      <JobBody params={params} />
    </Suspense>
  );
}

async function JobBody({ params }: { params: PageProps<"/jobs/[id]">["params"] }) {
  const { id } = await params;
  const job = await getJob(id);
  if (!job) notFound();
  if (job.source === "Rolearch") {
    // Count the view for the company's analytics once the page has been sent.
    const db = await createClient();
    after(async () => {
      await db.rpc("record_job_view", { p_job: job.id });
    });
  }
  // Similar jobs stream in after the job itself: ranking them can take seconds, and search engines only need the job.
  const [text, state] = await Promise.all([getJobText(job.id), usState(job)]);
  const where = place(job);

  return (
    <ViewTransition
      enter={{ "nav-forward": "nav-forward", "nav-back": "nav-back", default: "none" }}
      exit={{ "nav-forward": "nav-forward", "nav-back": "nav-back", default: "none" }}
      default="none"
    >
      <article className="mx-auto max-w-6xl px-4 pb-24 pt-6 sm:px-6 sm:pt-10">
        {/* Search engines require a description, so jobs without one get no listing data; nor do talent-community sign-ups. */}
        {(text.trim() || job.summary.trim()) && !notARealJob(job.title) && (
          <script
            type="application/ld+json"
            // Structured data for search engines' job listings; "<" is escaped so the text can't close the tag.
            dangerouslySetInnerHTML={{ __html: JSON.stringify(jobPostingLd(job, text, state)).replace(/</g, "\\u003c") }}
          />
        )}
        {/* /jobs asks visitors to sign in; the public list of jobs is by role. */}
        <JsonLd data={breadcrumbs([["Jobs by role", "/roles"], [job.title, `/jobs/${job.id}`]])} />
        <Link
          href="/jobs"
          transitionTypes={["nav-back"]}
          className="inline-flex min-h-11 items-center gap-2 rounded-full pe-3 text-muted transition-colors duration-200 hover:text-ink"
        >
          <ArrowLeft aria-hidden="true" className="size-4 rtl:rotate-180" />
          {t("job.back")}
        </Link>

        <div className="mt-4 grid gap-10 lg:grid-cols-[minmax(0,1fr)_25rem] lg:gap-12">
          <div className="min-w-0">
            <p className="flex items-center gap-3 text-muted">
              <CompanyLogo domain={job.companyDomain} name={job.company} size={44} />
              {job.company}
            </p>
            <ViewTransition name={`job-title-${job.id}`} share="morph" default="none">
              <h1 className="mt-1 font-display text-4xl font-semibold leading-[1.05] tracking-[-0.03em] text-balance sm:text-5xl">{job.title}</h1>
            </ViewTransition>
            <ul className="mt-5 flex flex-wrap gap-x-5 gap-y-2 text-[0.98rem]">
              <li>
                {where} · {t(`workplace.${job.workplace}` as const)}
              </li>
              <li className="tabular-nums">{job.salary ? salaryRange(job.salary) : <span className="text-muted">{t("job.salaryHidden")}</span>}</li>
              <li className="text-muted">{t("jobs.posted", { when: postedAgo(job.postedDaysAgo) })}</li>
              {job.visa && <li className="text-signal-ink">{t("job.visa")}</li>}
            </ul>
            <p className="mt-2 text-sm text-muted">
              {job.source === "Rolearch" ? t("job.postedOnRolearch") : t("job.source", { c: job.company, s: job.source })}
            </p>
            {/* Blueprint 4.5: only call a job open when a trustworthy source says so; otherwise say it's unknown. */}
            <p className="mt-1 text-sm text-muted">
              {job.source === "Rolearch" ? t("job.statusRolearch") : job.verified ? t("job.statusChecked") : t("job.statusUnknown")}
            </p>

            <section aria-labelledby="about" className="mt-10">
              <h2 id="about" className="border-b border-ink pb-3 font-display text-2xl font-semibold tracking-[-0.02em]">
                {t("job.about")}
              </h2>
              <Suspense fallback={job.summary ? <p className="mt-4 max-w-[65ch] text-lg text-pretty">{job.summary}</p> : null}>
                <FullDescription job={job} />
              </Suspense>
              {job.duties.length > 0 && (
                <>
                  <h3 className="mt-6 font-semibold">{t("job.youllDo")}</h3>
                  <ul className="mt-2 max-w-[65ch] list-disc space-y-1.5 ps-5 marker:text-muted">
                    {job.duties.map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ul>
                </>
              )}
              <Suspense fallback={null}>
                <EmployerLink job={job} />
              </Suspense>
            </section>

            <Suspense fallback={<Requirements job={job} match={null} req={null} />}>
              <PersonalRequirements job={job} />
            </Suspense>
          </div>

          <aside className="flex min-w-0 flex-col gap-5">
            <div className="rounded-2xl border border-line bg-surface p-6">
              <Suspense fallback={<MatchSummary signedIn={false} hasProfile={false} match={null} fit={null} />}>
                <PersonalMatch job={job} />
              </Suspense>
              <div className="mt-6 flex flex-col gap-3">
                <Suspense fallback={<div className="h-28 animate-pulse rounded-2xl bg-ink-soft" aria-hidden="true" />}>
                  <ApplyArea job={job} />
                </Suspense>
              </div>
            </div>
            <Suspense fallback={null}>
              <RoadmapLink title={job.title} />
            </Suspense>
            <HiringTeam title={job.title} company={job.company} />
            <Suspense fallback={<AtsPanel target={job.id} next={`/jobs/${job.id}#ats-h`} jobTitle={job.title} company={job.company} signedIn={false} hasProfile={false} />}>
              <PersonalAts job={job} />
            </Suspense>
          </aside>
        </div>

        <Suspense fallback={null}>
          <SimilarJobs job={job} />
        </Suspense>
      </article>
    </ViewTransition>
  );
}

async function SimilarJobs({ job }: { job: Job }) {
  // The page isn't finished until this arrives, and a crawler waiting on it crawls fewer pages: the lookup is
  // index-only (milliseconds), and past one second the page ends without the list anyway.
  const similar = await Promise.race([similarJobs(job).catch((): never[] => []), new Promise<never[]>((done) => setTimeout(() => done([]), 1000))]);
  if (!similar.length) return null;
  return (
    <section aria-labelledby="similar" className="mt-16">
      <h2 id="similar" className="border-b border-ink pb-3 font-display text-2xl font-semibold tracking-[-0.02em]">
        {t("job.similar")}
      </h2>
      <ul className="-mx-3 divide-y divide-line sm:-mx-4">
        {similar.map((j) => (
          <li key={j.id}>
            <JobRow job={j} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Apply and save controls: Rolearch jobs apply with the profile; other jobs go to the company and can be tracked. */
async function ApplyArea({ job }: { job: Job }) {
  const viewer = await loadViewer();
  if (!viewer) return <VisitorApply job={job} />;
  const db = await createClient();
  const [{ data: tracked }, { data: app }] = viewer
    ? await Promise.all([
        db.from("tracked_jobs").select("status").eq("user_id", viewer.id).eq("job_id", job.id).maybeSingle(),
        job.source === "Rolearch" ? db.from("applications").select("id").eq("job_id", job.id).eq("applicant_id", viewer.id).maybeSingle() : Promise.resolve({ data: null }),
      ])
    : [{ data: null }, { data: null }];
  const status = (tracked?.status as string | undefined) ?? null;
  return (
    <>
      {job.source === "Rolearch" ? (
        app ? (
          <Link href="/tracker" className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full border border-ink px-5 font-medium hover:bg-ink-soft">
            <Check aria-hidden="true" className="size-4" />
            {t("apply.appliedCta")}
          </Link>
        ) : viewer?.accountType === "company" ? null : (
          <Link
            href={`/jobs/${job.id}/apply`}
            className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-ink px-5 font-medium text-paper transition-colors duration-200 hover:bg-ink-hover"
          >
            {t("apply.cta")}
          </Link>
        )
      ) : job.applyUrl ? (
        <ExternalApply id={job.id} url={job.applyUrl} company={job.company} applied={status !== null && !["saved", "analyzing", "ready"].includes(status)} />
      ) : (
        <ApplyButton company={job.company} />
      )}
      {!app && <TrackButton id={job.id} status={status} />}
    </>
  );
}

/** Visitors can read the job and apply on the employer's site; saving and tracking need a free account. */
function VisitorApply({ job }: { job: Job }) {
  // After sign-up, Rolearch jobs go straight to the apply form; other jobs back to this page and its apply link.
  const next = encodeURIComponent(job.source === "Rolearch" ? `/jobs/${job.id}/apply` : `/jobs/${job.id}`);
  return (
    <>
      <Link
        href={`/signup?next=${next}`}
        className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-ink px-5 font-medium text-paper transition-colors duration-200 hover:bg-ink-hover"
      >
        {t("job.signUpToApply")}
      </Link>
      <p className="text-sm text-muted text-pretty">{t("job.visitorSave")}</p>
    </>
  );
}

/** The employer's own job page, for members (visitors apply after signing up). */
async function EmployerLink({ job }: { job: Job }) {
  if (!job.jobUrl || job.source === "Rolearch" || !(await loadViewer())) return null;
  return (
    <CountedLink
      id={job.id}
      href={job.jobUrl}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-5 inline-flex min-h-11 items-center gap-1.5 font-medium underline decoration-line underline-offset-4 hover:decoration-ink"
    >
      {t("job.applyOnSite", { c: job.company })}
      <ArrowUpRight aria-hidden="true" className="size-4 rtl:-scale-x-100" />
    </CountedLink>
  );
}

async function PersonalMatch({ job }: { job: Job }) {
  return <MatchSummary {...await viewerMatch(job.id)} />;
}

async function PersonalAts({ job }: { job: Job }) {
  const { signedIn, hasProfile } = await viewerMatch(job.id);
  return <AtsPanel target={job.id} next={`/jobs/${job.id}#ats-h`} jobTitle={job.title} company={job.company} signedIn={signedIn} hasProfile={hasProfile} />;
}

async function PersonalRequirements({ job }: { job: Job }) {
  const { match, req } = await viewerMatch(job.id);
  return <Requirements job={job} match={match} req={req} />;
}

async function FullDescription({ job }: { job: Job }) {
  const text = await getJobText(job.id);
  if (text.trim().length < 120) return job.summary ? <p className="mt-4 max-w-[65ch] text-lg text-pretty">{job.summary}</p> : null;
  return (
    <div className="mt-4">
      <JobDescription text={text} moreLabel={t("job.showFull")} />
    </div>
  );
}

function MatchSummary({ signedIn, hasProfile, match, fit }: { signedIn: boolean; hasProfile: boolean; match: Match | null; fit: FitReport | null }) {
  if (!match || !fit) {
    return (
      <>
        <h2 className="text-sm text-muted">{t("match.title")}</h2>
        <p className="mt-2 text-[0.95rem]">{signedIn && !hasProfile ? t("match.buildProfile") : t("match.signIn")}</p>
        <Link
          href={signedIn ? "/account/profile" : "/signin"}
          className="mt-3 inline-flex min-h-10 items-center gap-1.5 font-medium underline decoration-line underline-offset-4 hover:decoration-ink"
        >
          {signedIn ? t("profile.build") : t("nav.signIn")}
          <ArrowUpRight aria-hidden="true" className="size-4" />
        </Link>
      </>
    );
  }
  return (
    <>
      <h2 className="text-sm text-muted">{t("match.title")}</h2>
      <div className="mt-3 flex items-center gap-4">
        <MatchRing score={fit.score} verdict={fit.verdict === "strong" ? "strong" : fit.verdict === "potential" ? "partial" : "weak"} size={88} />
        <div>
          <p className="font-display text-xl font-semibold">{t(`fit.verdict_${fit.verdict}`)}</p>
          <p className="text-sm text-muted">{t(`fit.short_${fit.verdict}`)}</p>
        </div>
      </div>
      <ul className="mt-4 flex flex-col gap-2">
        {fit.dimensions.map((d) => (
          <li key={d.id} className="text-sm">
            <span className="flex justify-between gap-2">
              <span>{t(`fit.dim_${d.id}`)}</span>
              <span className="tabular-nums text-muted">{d.score}</span>
            </span>
            <span className="mt-1 block h-1.5 overflow-hidden rounded-full bg-ink-soft">
              <span className={`block h-full rounded-full ${d.score >= 75 ? "bg-[#1f7a4d]" : d.score >= 50 ? "bg-signal" : "bg-[#b4532a]"}`} style={{ width: `${Math.max(4, d.score)}%` }} />
            </span>
          </li>
        ))}
      </ul>
      {fit.blockers.length > 0 && (
        <div className="mt-4 rounded-xl bg-[#b4532a]/10 p-3 text-sm">
          <p className="font-semibold text-[#b4532a]">{t("match.blockersTitle")}</p>
          <ul className="mt-1 list-disc space-y-0.5 ps-4">
            {fit.blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </div>
      )}
      {fit.confirm.length > 0 && (
        <div className="mt-3 rounded-xl bg-ink-soft/70 p-3 text-sm">
          <p className="font-semibold">{t("match.checkTitle")}</p>
          <ul className="mt-1 list-disc space-y-0.5 ps-4">
            {fit.confirm.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      <a href="#ats-h" className="mt-3 inline-flex min-h-10 items-center gap-1 text-sm font-medium underline decoration-line underline-offset-4 hover:decoration-ink">
        {t("fit.fullReport")}
        <ArrowUpRight aria-hidden="true" className="size-4" />
      </a>
      <p className="mt-4 text-sm font-medium">{t("match.missingTitle")}</p>
      {match.missing.length ? (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {match.missing.map((s) => (
            <li key={s}>
              <a href="#learn" className="inline-flex items-center rounded-full border border-dashed border-[#b4532a]/60 px-2.5 py-1 text-sm hover:border-ink">
                {s}
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1 text-sm text-muted">{t("match.allCovered")}</p>
      )}
    </>
  );
}

const GROUPS = ["required", "certification", "experience", "education", "preferred"] as const;

function Requirements({ job, match, req }: { job: Job; match: Match | null; req: JobRequirements | null }) {
  // Without a match (visitor without a profile) still list what the job asks for, just without statuses.
  const reqs: Requirement[] =
    match?.reqs ??
    (req
      ? [
          ...req.required.map((name) => ({ name, status: "missing" as ReqStatus, group: "required" as const })),
          ...req.certifications.map((name) => ({ name, status: "missing" as ReqStatus, group: "certification" as const })),
          ...(req.years ? [{ name: String(req.years), status: "missing" as ReqStatus, isYears: true, group: "experience" as const }] : []),
          ...(req.education !== "none" ? [{ name: req.education, status: "missing" as ReqStatus, group: "education" as const }] : []),
          ...req.preferred.map((name) => ({ name, status: "missing" as ReqStatus, group: "preferred" as const })),
        ]
      : job.skills.map((name) => ({ name, status: "missing" as ReqStatus, group: "required" as const })));
  const label = (r: Requirement) =>
    r.isYears ? t("job.reqYears", { n: r.name }) : r.group === "education" ? t(`job.edu_${r.name}` as MessageKey) : r.name;
  const groups = GROUPS.map((g) => ({ g, items: reqs.filter((r) => (r.group ?? "required") === g) })).filter((x) => x.items.length > 0);
  if (!groups.length) return null;

  return (
    <>
      <section aria-labelledby="reqs" className="mt-10">
        <h2 id="reqs" className="border-b border-ink pb-3 font-display text-2xl font-semibold tracking-[-0.02em]">
          {t("job.requirements")}
        </h2>
        {req && <p className="mt-2 text-sm text-muted">{t("job.reqFromDescription")}</p>}
        {groups.map(({ g, items }) => (
          <div key={g} className="mt-5">
            <h3 className="text-sm font-semibold tracking-wide text-signal-ink uppercase">{t(`job.reqGroup_${g}` as MessageKey)}</h3>
            <ul className="mt-1 divide-y divide-line">
              {items.map((r) => {
                const { Icon, cls, label: base } = reqIcon[r.status];
                // Say where the evidence is: a degree isn't "work history", and project work isn't just a listed skill.
                const statusLabel =
                  r.group === "education" && r.status === "verified" ? t("job.reqEducation") : r.inProject ? t("job.reqProject") : base;
                return (
                  <li key={`${g}-${r.name}`} className="flex items-center gap-4 py-3">
                    {match ? (
                      <span className={`grid size-7 shrink-0 place-items-center rounded-full ${cls}`}>
                        <Icon aria-hidden="true" className="size-4" strokeWidth={2.25} />
                      </span>
                    ) : (
                      <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full bg-ink-soft">
                        <span className="size-1.5 rounded-full bg-ink" />
                      </span>
                    )}
                    <span className="min-w-0 flex-1 font-medium">{label(r)}</span>
                    {match && <span className="text-end text-sm text-muted">{statusLabel}</span>}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </section>
      {match && match.missing.some(hasResources) && <Learn skills={match.missing.filter(hasResources).slice(0, 8)} />}
    </>
  );
}

function Learn({ skills }: { skills: string[] }) {
  return (
    <section id="learn" aria-labelledby="learn-h" className="mt-10 scroll-mt-24 rounded-3xl border border-line bg-surface p-5 sm:p-7">
      <h2 id="learn-h" className="flex items-center gap-2 font-display text-2xl font-semibold tracking-[-0.02em]">
        <GraduationCap aria-hidden="true" className="size-6 text-signal-ink" />
        {t("match.learnTitle")}
      </h2>
      <p className="mt-1 text-muted">{t("match.learnLead")}</p>
      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        {skills.map((skill) => {
          const { featured, links } = freeResources(skill);
          return <FreeLearningCard key={skill} title={skill} featured={featured} links={links} />;
        })}
      </div>
    </section>
  );
}
