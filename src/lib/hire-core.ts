// The employer side's writes and JobFit reads, shared by the website (/hire server actions, signed in by cookie) and
// the phone app (/api/app/hire routes, signed in by token). Each takes the company's own database client: the RPCs and
// row-level security check that the job or application belongs to the signed-in company.
// Cache refreshes stay with the callers: server actions use updateTag, route handlers revalidateTag.
import { getJob, getJobText } from "@/data/db";
import { t } from "@/i18n";
import { MAX_CUSTOM, readForm, writeForm } from "@/lib/application-form";
import { checkFeed } from "@/lib/feed-check";
import { fitReport, type Verdict } from "@/lib/fit";
import { loadBadges } from "@/lib/fit-data";
import { STAGES, type ApplicationRow } from "@/lib/hiring";
import { jobRequirements } from "@/lib/job-requirements";
import { reviewJob, type JobDraft } from "@/lib/job-review";
import type { AccountProfile } from "@/lib/profile";
import type { ProfileData } from "@/lib/profile-schema";
import { withDefaults } from "@/lib/profile-schema";
import { SKILLS } from "@/lib/skill-tests";
import type { createClient } from "@/lib/supabase/server";

type Db = Awaited<ReturnType<typeof createClient>>;
export type HireResult = { ok: true; id?: string } | { ok: false; rejected?: boolean; message: string };
export type FeedResult = { ok: true; count: number } | { ok: false; message: string };

export const WORKPLACES = ["remote", "hybrid", "onsite"] as const;
export const EMPLOYMENT = ["full_time", "part_time", "contract", "temporary", "internship"] as const;
export const PERIODS = ["year", "month", "hour"] as const;

/** A job to post, as the website's form or the app sends it. */
export type JobInput = {
  title: string;
  location: string;
  workplace: string;
  employment: string;
  description: string;
  skills: string;
  salaryMin: unknown;
  salaryMax: unknown;
  currency: string;
  period: string;
  visa: boolean;
  /** The application form as stored with the job: writeForm() output, standard fields then custom questions (application-form.ts). */
  questions: unknown;
};

function gate(viewer: AccountProfile, needVerified = false): string | null {
  if (viewer.accountType !== "company") return t("hire.errNotCompany");
  if (needVerified && !viewer.companyDomainMatches) return t("hire.errUnverified");
  return null;
}

function num(v: unknown): number | null {
  const n = Number(String(v ?? "").replace(/[, ]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Reviews a job with Claude and, if it's a genuine job, publishes it straight to search. */
export async function postJobAs(db: Db, viewer: AccountProfile, input: JobInput): Promise<HireResult> {
  const blocked = gate(viewer, true);
  if (blocked) return { ok: false, message: blocked };

  const title = String(input.title ?? "").trim();
  const location = String(input.location ?? "").trim();
  const workplace = String(input.workplace || "onsite") as (typeof WORKPLACES)[number];
  const employment = String(input.employment || "full_time") as (typeof EMPLOYMENT)[number];
  const description = String(input.description ?? "").trim();
  const skills = String(input.skills ?? "").trim();
  const min = num(input.salaryMin);
  const max = num(input.salaryMax) ?? min;
  const currency = String(input.currency ?? "").trim().toUpperCase();
  const period = String(input.period || "year") as (typeof PERIODS)[number];
  const visa = input.visa === true;

  if (title.length < 3 || title.length > 160) return { ok: false, message: t("hire.errTitle") };
  if (!WORKPLACES.includes(workplace) || !EMPLOYMENT.includes(employment) || !PERIODS.includes(period)) return { ok: false, message: t("hire.errForm") };
  if (workplace !== "remote" && location.length < 2) return { ok: false, message: t("hire.errLocation") };
  if (description.length < 200) return { ok: false, message: t("hire.errDescriptionShort") };
  if (description.length > 20000) return { ok: false, message: t("hire.errDescriptionLong") };
  if (min && (!/^[A-Z]{3}$/.test(currency) || (max ?? 0) < min)) return { ok: false, message: t("hire.errSalary") };

  // The application form: standard fields set to required/optional/off, plus the company's own questions.
  let questions: ReturnType<typeof writeForm>;
  try {
    const f = readForm(input.questions ?? null);
    const custom = f.custom.slice(0, MAX_CUSTOM).map((q) => ({
      ...q,
      q: q.q.trim().slice(0, 200),
      ...(q.kind === "choice" ? { options: [...new Set((q.options ?? []).map((o) => o.trim().slice(0, 100)).filter(Boolean))] } : {}),
    }));
    if (custom.some((q) => q.kind === "choice" && (q.options?.length ?? 0) < 2)) return { ok: false, message: "Give each multiple-choice question at least two options." };
    questions = writeForm({ modes: f.modes, custom });
  } catch {
    return { ok: false, message: t("hire.errForm") };
  }

  const draft: JobDraft = {
    title,
    location: workplace === "remote" && !location ? "Remote" : location,
    workplace,
    employment,
    description,
    skills,
    salary: min ? `${min}-${max} ${currency} per ${period}` : "",
  };
  const review = await reviewJob(draft);
  if ("error" in review) return { ok: false, message: review.error === "unavailable" ? t("hire.errReviewOff") : t("hire.errReview") };
  if (!review.allowed) return { ok: false, rejected: true, message: review.reason };

  const f = review.facts;
  const listed = skills.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  const { data, error } = await db.rpc("post_job", {
    p_secret: process.env.POST_REVIEW_SECRET,
    p_title: title,
    p_city: workplace === "remote" && !f.city ? "Remote" : f.city,
    p_country: f.country,
    p_country_code: f.countryCode,
    p_region: f.region,
    p_workplace: workplace,
    p_employment: employment,
    p_level: f.level,
    p_years: f.years,
    p_skills: [...new Set([...listed, ...f.skills])].slice(0, 15),
    p_category: f.category,
    p_summary: f.summary,
    p_description: description,
    p_salary_min: min,
    p_salary_max: min ? max : null,
    p_currency: min ? currency : null,
    p_period: min ? period : null,
    p_visa: visa,
    p_questions: questions,
  });
  if (error) {
    console.error("[hire] post failed:", error.message);
    return { ok: false, message: t("hire.errSave") };
  }
  return { ok: true, id: data as string };
}

export async function setJobStatusAs(db: Db, viewer: AccountProfile, jobId: string, status: "open" | "closed"): Promise<HireResult> {
  const blocked = gate(viewer);
  if (blocked) return { ok: false, message: blocked };
  if (status !== "open" && status !== "closed") return { ok: false, message: t("hire.errForm") };
  const { error } = await db.rpc("set_job_status", { p_job: jobId, p_status: status });
  return error ? { ok: false, message: t("hire.errSave") } : { ok: true };
}

export async function moveApplicantAs(db: Db, viewer: AccountProfile, appId: string, stage: string, message = ""): Promise<HireResult> {
  const blocked = gate(viewer);
  if (blocked) return { ok: false, message: blocked };
  if (!(STAGES as readonly string[]).includes(stage)) return { ok: false, message: t("hire.errForm") };
  const { error } = await db.rpc("set_application_stage", { p_app: appId, p_stage: stage, p_message: String(message ?? "").trim().slice(0, 4000) });
  if (error) return { ok: false, message: error.message.includes("withdrew") ? t("hire.errWithdrawn") : t("hire.errSave") };
  return { ok: true };
}

export async function addApplicantEventAs(db: Db, viewer: AccountProfile, appId: string, kind: "note" | "message", body: string): Promise<HireResult> {
  const blocked = gate(viewer);
  if (blocked) return { ok: false, message: blocked };
  if (kind !== "note" && kind !== "message") return { ok: false, message: t("hire.errForm") };
  if (!String(body ?? "").trim()) return { ok: false, message: t("hire.errEmpty") };
  const { error } = await db.rpc("add_application_event", { p_app: appId, p_kind: kind, p_body: body.trim().slice(0, 4000) });
  return error ? { ok: false, message: t("hire.errSave") } : { ok: true };
}

/** Checks a job feed (public https, a readable job format) and connects it; the next refresh brings its jobs in. */
export async function connectFeedAs(db: Db, viewer: AccountProfile, rawUrl: string): Promise<FeedResult> {
  const blocked = gate(viewer, true);
  if (blocked) return { ok: false, message: blocked };
  const url = String(rawUrl ?? "").trim().slice(0, 2000);
  const check = await checkFeed(url);
  if (!check.ok) return { ok: false, message: t(`hire.feedErr_${check.reason}`) };
  const { error } = await db.rpc("add_employer_feed", { p_url: url, p_count: check.count });
  if (error) return { ok: false, message: error.message.includes("limit") ? t("hire.feedErr_limit") : t("hire.errSave") };
  return { ok: true, count: check.count };
}

/** Disconnects a feed and closes the jobs that came from it. */
export async function removeFeedAs(db: Db, viewer: AccountProfile, id: string): Promise<HireResult> {
  const blocked = gate(viewer);
  if (blocked) return { ok: false, message: blocked };
  const { error } = await db.rpc("remove_employer_feed", { p_id: id });
  return error ? { ok: false, message: t("hire.errSave") } : { ok: true };
}

// ---------- JobFit for the employer ----------

async function jobFor(jobId: string) {
  const full = await getJob(jobId);
  if (!full) return null;
  const text = await getJobText(jobId);
  const req = await jobRequirements(full, text);
  return {
    target: {
      title: full.title,
      description: text || full.summary,
      required: (req?.required.length ? req.required : full.skills).slice(0, 14),
      preferred: (req?.preferred ?? []).slice(0, 8),
      certifications: (req?.certifications ?? []).slice(0, 6),
      years: req?.years || full.years,
      education: req?.education ?? ("none" as const),
    },
    source: (req?.required.length ? "stored" : "tags") as "stored" | "tags",
  };
}

const candidate = (a: ApplicationRow) =>
  withDefaults({ headline: a.snapshot.headline, location: a.snapshot.location, resume: (a.snapshot.resume as ProfileData["resume"]) ?? undefined });

/**
 * RoleArch JobFit for every applicant to one job, from their application snapshot, the job's own requirements and their
 * proctored skill badges, so the pipeline ranks people on evidence rather than on the score saved at apply time.
 */
export async function pipelineFits(db: Db, jobId: string, apps: ApplicationRow[]): Promise<Map<string, { score: number; verdict: Verdict }>> {
  const fits = new Map<string, { score: number; verdict: Verdict }>();
  if (!apps.length) return fits;
  const job = await jobFor(jobId);
  if (!job) return fits;
  const { data: badgeRows } = await db.from("skill_badges").select("user_id,skill,level").in("user_id", [...new Set(apps.map((a) => a.applicantId))]);
  for (const a of apps) {
    const f = fitReport(job.target, candidate(a), { badges: (badgeRows ?? []).filter((b) => b.user_id === a.applicantId), tests: SKILLS, source: job.source });
    fits.set(a.id, { score: f.score, verdict: f.verdict });
  }
  return fits;
}

/** The same evidence-backed report the candidate sees (no candidate-private corrections). */
export async function applicantFit(db: Db, app: ApplicationRow) {
  const [job, badges] = await Promise.all([jobFor(app.jobId), loadBadges(db, app.applicantId)]);
  return job ? fitReport(job.target, candidate(app), { badges, tests: SKILLS, source: job.source }) : null;
}
