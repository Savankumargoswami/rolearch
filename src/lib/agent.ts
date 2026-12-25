// Auto Apply (db/069), shared by the website (/agent), the phone app (/api/app/agent) and the daily run
// (/api/cron/agent-run). Three steps:
//   1. setup   what the member wants (roles, places, work mode, minimum pay) and the usual application answers
//   2. run     rank open jobs against their profile and list new ones in three groups: strong, 50-50, unlikely
//   3. prepare for each job the member approved: a resume tailored to it (saved as a resume version) and a cover
//              letter; jobs posted on Rolearch are then submitted in their name (they agreed to that in setup), jobs on
//              other sites are marked ready for the member to apply there.
// Nothing is ever sent without the member's approval of that job.
import "server-only";
import { getJob, searchJobs } from "@/data/db";
import { t } from "@/i18n";
import type { JobLite } from "@/data/types";
import { readForm, STD_FIELDS, type ApplicationInput } from "@/lib/application-form";
import { applyAs } from "@/lib/apply-core";
import { agentPlanOpen, DEMO_MESSAGE, isDemo, limitsOn, membership, monthStart, nextReset } from "@/lib/billing";
import { limitOf } from "@/lib/plans";
import { locationFit, reason } from "@/lib/discover";
import { fitsFor, type ListFit } from "@/lib/fit-list";
import { extensionReady, isWorkday, serverReady, WAITING_NOTE, WORKING_NOTE } from "@/lib/cloud-hosts";
import { accountsAllowed } from "@/lib/apply-inbox";
import { accountFor } from "@/lib/profile";
import { checkProfileFor, coverLetterFor, optimizeFor, saveVersionFor, type Who } from "@/lib/resume-tools";
import { afterApplied } from "@/lib/agent-followups";
import { trackJobAs } from "@/lib/tracker-core";

type Db = Who["db"];

export const WORK_MODES = ["any", "remote", "hybrid", "onsite"] as const;
export type AgentSetup = {
  active: boolean;
  roles: string[];
  locations: string[];
  workMode: (typeof WORK_MODES)[number];
  minPay: number | null;
  workAuth: "yes" | "no" | "";
  sponsorship: "yes" | "no" | "";
  phone: string;
  location: string;
  linkedin: string;
  website: string;
  startDate: string;
  consent: boolean;
  answers: AgentAnswers;
};
/** The member's own answers for questions the resume can't settle (db/071). Empty equal-opportunity answers mean
 *  "decline to answer". */
export type AgentAnswers = {
  salary: string;
  relocate: "yes" | "no" | "";
  gender: string;
  race: string;
  veteran: string;
  disability: string;
  notes: string;
  /** Home address for forms that ask for it (Workday). Optional; only the extension uses it, in the member's browser. */
  street: string;
  postalCode: string;
  /** Extension: press Next between form pages, stopping at the last page (Submit only on the member's Approve & submit click). On unless turned off. */
  autoNext: boolean;
  /** Extension: tick "I certify this is true" boxes. Off unless the member turns it on. */
  certify: boolean;
  /** Email and phone reminder when an application is due a follow-up (step 5). On unless turned off. */
  reminders: boolean;
  /** Answers the member gave to questions the extension left for them, remembered for later forms (newest last).
   *  Only the extension adds to this (learnAnswer); saving the setup keeps it. */
  learned: { q: string; a: string }[];
  /** Autopilot (lib/autopilot.ts). Only saveAutopilot changes it; saving the setup keeps it. */
  autopilot: Autopilot;
};

/** Autopilot: the agent picks fitting jobs by itself, prepares them and fills the forms in the background, and asks
 *  the member every few hours to approve what's ready. Nothing goes to an employer on another site before that
 *  approval; jobs posted on Rolearch are sent only with "Submit for me" on, as when the member approves them by hand. */
export type Autopilot = {
  on: boolean;
  /** Which matches it takes: strong only, or strong and 50-50. */
  tiers: "strong" | "both";
  /** Most applications it starts a day; 0 spreads what's left of the plan over the rest of the month. */
  perDay: 0 | 5 | 10 | 20;
  /** Hours between "ready to approve" alerts. */
  every: 1 | 2 | 3 | 6;
  /** The member's time zone, for quiet hours (no alerts from 10 pm to 8 am). */
  tz: string;
  /** Also prepare jobs on other sites (Workday, Oracle, company sites...: tailored resume and cover letter) for the member
   *  to send with the browser extension, signed in there if the site asks. Rolearch's server never signs in, so it can't
   *  fill those. On by default. (Named "workday" because it started with Workday; kept so saved settings still work.) */
  workday: boolean;
  /** Send applications by itself, without waiting for approval, up to the day's number (perDay). With the member's
   *  consent to employer accounts (Apply Inbox, lib/apply-inbox.ts) this includes Workday sites. Off by default. */
  autoSend: boolean;
  /** When the last "ready to approve" alert went out (set by /api/cron/cloud-apply-notify only). */
  alertedAt: string;
};
export const PER_DAY = [0, 5, 10, 20] as const;
export const EVERY = [1, 2, 3, 6] as const;
export function cleanAutopilot(v: unknown): Autopilot {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const n = (x: unknown) => Number(x);
  let tz = clip(o.tz, 60);
  try {
    if (tz) new Intl.DateTimeFormat("en-US", { timeZone: tz });
  } catch {
    tz = "";
  }
  return {
    on: o.on === true,
    tiers: o.tiers === "strong" ? "strong" : "both",
    perDay: (PER_DAY as readonly number[]).includes(n(o.perDay)) ? (n(o.perDay) as Autopilot["perDay"]) : 0,
    every: (EVERY as readonly number[]).includes(n(o.every)) ? (n(o.every) as Autopilot["every"]) : 2,
    tz,
    workday: o.workday !== false,
    autoSend: o.autoSend === true,
    alertedAt: typeof o.alertedAt === "string" && !Number.isNaN(Date.parse(o.alertedAt)) ? o.alertedAt : "",
  };
}
export function cleanAnswers(v: unknown): AgentAnswers {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return {
    salary: clip(o.salary, 60),
    relocate: yesNo(o.relocate),
    gender: clip(o.gender, 60),
    race: clip(o.race, 60),
    veteran: clip(o.veteran, 60),
    disability: clip(o.disability, 60),
    notes: clip(o.notes, 800),
    street: clip(o.street, 120),
    postalCode: clip(o.postalCode, 20),
    autoNext: o.autoNext !== false,
    certify: o.certify === true,
    reminders: o.reminders !== false,
    learned: (Array.isArray(o.learned) ? o.learned : [])
      .map((x) => ({ q: clip((x as { q?: unknown })?.q, 300), a: clip((x as { a?: unknown })?.a, 300) }))
      .filter((x) => x.q && x.a)
      .slice(-LEARNED_MAX),
    autopilot: cleanAutopilot(o.autopilot),
  };
}

const LEARNED_MAX = 80;
const sameQuestion = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
/** Remembers the member's own answer to a form question (from the extension); an empty answer forgets it. */
export async function learnAnswer(db: Db, userId: string, question: string, answer: string) {
  const q = clip(question, 300);
  const a = clip(answer, 300);
  if (!/[a-z]{3}/i.test(q)) return { ok: false as const, message: "Which question?" };
  const had = await loadAgent(db, userId);
  if (!had) return { ok: false as const, message: "Set up Auto Apply on Rolearch first." };
  const key = sameQuestion(q);
  const learned = had.answers.learned.filter((x) => sameQuestion(x.q) !== key);
  if (a) learned.push({ q, a });
  const { error } = await db
    .from("agent_profiles")
    .update({ answers: { ...had.answers, learned: learned.slice(-LEARNED_MAX) }, updated_at: new Date().toISOString() })
    .eq("user_id", userId);
  return error ? { ok: false as const, message: "Couldn’t save that answer." } : { ok: true as const };
}
export type AgentProfile = AgentSetup & { lastRunAt: string | null; consentAt: string | null };

export type Tier = "strong" | "maybe" | "unlikely";
export type PickStatus = "new" | "approved" | "skipped" | "ready" | "submitted" | "needs_you" | "failed";
export type Pick = {
  id: string;
  jobId: string;
  title: string;
  company: string;
  place: string;
  tier: Tier;
  score: number;
  verdict: string;
  reason: string;
  onRolearch: boolean;
  applyUrl: string;
  status: PickStatus;
  resumeVersionId: string | null;
  coverLetter: string;
  beforeScore: number | null;
  afterScore: number | null;
  note: string;
  foundAt: string;
};

const clip = (s: unknown, n: number) => String(s ?? "").trim().slice(0, n);
const list = (v: unknown, max: number, len: number) =>
  [...new Set((Array.isArray(v) ? v : String(v ?? "").split(/[,;\n]/)).map((x) => clip(x, len)).filter(Boolean))].slice(0, max);
const yesNo = (v: unknown) => (v === "yes" || v === "no" ? v : "");
const URL_OK = /^(https?:\/\/)?[^\s/$.?#].[^\s]*$/i;

/** The member's setup, checked. Errors name the field so the screen can say what to fix. */
export function cleanSetup(raw: Partial<Record<keyof AgentSetup, unknown>>): { ok: true; setup: AgentSetup } | { ok: false; message: string } {
  const pay = raw.minPay === null || raw.minPay === "" || raw.minPay === undefined ? null : Math.round(Number(String(raw.minPay).replace(/[^\d.]/g, "")));
  const setup: AgentSetup = {
    active: Boolean(raw.active),
    roles: list(raw.roles, 3, 80),
    locations: list(raw.locations, 10, 80),
    workMode: (WORK_MODES as readonly string[]).includes(String(raw.workMode)) ? (raw.workMode as AgentSetup["workMode"]) : "any",
    minPay: pay !== null && Number.isFinite(pay) && pay > 0 ? Math.min(pay, 2_000_000) : null,
    workAuth: yesNo(raw.workAuth),
    sponsorship: yesNo(raw.sponsorship),
    phone: clip(raw.phone, 40),
    location: clip(raw.location, 120),
    linkedin: clip(raw.linkedin, 300),
    website: clip(raw.website, 300),
    startDate: clip(raw.startDate, 40),
    consent: Boolean(raw.consent),
    answers: cleanAnswers(raw.answers),
  };
  if (!setup.roles.length) return { ok: false, message: "Add at least one role you want, for example Data Analyst." };
  if (!setup.workAuth) return { ok: false, message: "Answer whether you’re authorized to work in the US." };
  if (!setup.sponsorship) return { ok: false, message: "Answer whether you need visa sponsorship." };
  if (setup.linkedin && !URL_OK.test(setup.linkedin)) return { ok: false, message: "Check your LinkedIn link." };
  if (setup.website && !URL_OK.test(setup.website)) return { ok: false, message: "Check your website link." };
  return { ok: true, setup };
}

type ProfileRow = {
  active: boolean;
  roles: string[];
  locations: string[];
  work_mode: string;
  min_pay: number | null;
  work_auth: string | null;
  sponsorship: string | null;
  phone: string;
  location: string;
  linkedin: string;
  website: string;
  start_date: string;
  consent_at: string | null;
  last_run_at: string | null;
  answers?: unknown;
};
const toProfile = (r: ProfileRow): AgentProfile => ({
  active: r.active,
  roles: r.roles ?? [],
  locations: r.locations ?? [],
  workMode: (WORK_MODES as readonly string[]).includes(r.work_mode) ? (r.work_mode as AgentSetup["workMode"]) : "any",
  minPay: r.min_pay,
  workAuth: yesNo(r.work_auth),
  sponsorship: yesNo(r.sponsorship),
  phone: r.phone,
  location: r.location,
  linkedin: r.linkedin,
  website: r.website,
  startDate: r.start_date,
  consent: Boolean(r.consent_at),
  answers: cleanAnswers(r.answers),
  consentAt: r.consent_at,
  lastRunAt: r.last_run_at,
});

export async function loadAgent(db: Db, userId: string): Promise<AgentProfile | null> {
  const { data } = await db.from("agent_profiles").select("*").eq("user_id", userId).maybeSingle();
  return data ? toProfile(data as ProfileRow) : null;
}

/** The agent is part of the paid plans (any plan while payments aren't open yet). */
export async function agentAllowed(userId: string, db: Db): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!limitsOn()) return { ok: true };
  const m = await membership(userId, db);
  // Once the Auto Apply plan can be bought, the agent is part of it only; before that, of Pro and Premium.
  if (agentPlanOpen) return m.plan === "agent" ? { ok: true } : { ok: false, message: "Auto Apply is part of the Auto Apply plan. See the plans at rolearch.com/pricing." };
  return m.plan === "free" ? { ok: false, message: "Auto Apply is part of Pro and Premium. See the plans at rolearch.com/pricing." } : { ok: true };
}

/** The Auto Apply plan's monthly number of applications the agent prepares (db/073 prepared_at). Fails open. */
async function agentMonthLeft(db: Db, userId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!limitsOn() || !agentPlanOpen) return { ok: true };
  const m = await membership(userId, db);
  const limit = limitOf(m.plan, "agent");
  if (!Number.isFinite(limit) || limit <= 0) return { ok: true };
  const { count, error } = await db.from("agent_picks").select("id", { count: "exact", head: true }).eq("user_id", userId).gte("prepared_at", monthStart(m).toISOString());
  if (error || count === null || count < limit) return { ok: true };
  const reset = nextReset(m).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
  return { ok: false, message: `You've used your ${limit} applications for this month. They reset on ${reset}.` };
}

/** This month's applications prepared against the plan's number (Infinity when the plan has no number). */
export async function agentMonth(db: Db, userId: string): Promise<{ limit: number; used: number; reset: Date }> {
  const m = await membership(userId, db);
  const limit = limitsOn() && agentPlanOpen ? limitOf(m.plan, "agent") : Infinity;
  const { count } = await db.from("agent_picks").select("id", { count: "exact", head: true }).eq("user_id", userId).gte("prepared_at", monthStart(m).toISOString());
  return { limit: limit > 0 ? limit : Infinity, used: count ?? 0, reset: nextReset(m) };
}

/** Turns autopilot on or off and sets how it works. Saving the rest of the setup never changes it. */
export async function saveAutopilot(db: Db, userId: string, raw: unknown) {
  const had = await loadAgent(db, userId);
  if (!had) return { ok: false as const, message: "Set up Auto Apply first." };
  // The member sets everything but when they were last told; that is kept.
  // Automatic sending is kept when a screen that doesn't show it (an older phone app) saves the rest.
  const sentAuto = Boolean(raw && typeof raw === "object" && "autoSend" in raw);
  const autopilot = { ...cleanAutopilot(raw), alertedAt: had.answers.autopilot.alertedAt, ...(sentAuto ? {} : { autoSend: had.answers.autopilot.autoSend }) };
  if (autopilot.on && !had.roles.length) return { ok: false as const, message: "Tell Auto Apply which jobs you want first." };
  const { error } = await db
    .from("agent_profiles")
    .update({ answers: { ...had.answers, autopilot }, ...(autopilot.on ? { active: true } : {}), updated_at: new Date().toISOString() })
    .eq("user_id", userId);
  return error ? { ok: false as const, message: "Couldn’t save that. Try again." } : { ok: true as const, autopilot };
}

/** Saves the setup. `answersSent` false (older app versions don't send answers) keeps the saved ones. */
export async function saveAgent(db: Db, userId: string, setup: AgentSetup, had: AgentProfile | null, answersSent = true) {
  const row = {
    user_id: userId,
    active: setup.active,
    roles: setup.roles,
    locations: setup.locations,
    work_mode: setup.workMode,
    min_pay: setup.minPay,
    work_auth: setup.workAuth || null,
    sponsorship: setup.sponsorship || null,
    phone: setup.phone,
    location: setup.location,
    linkedin: setup.linkedin,
    website: setup.website,
    start_date: setup.startDate,
    // The remembered form answers come from the extension, never from this form: keep them.
    answers: { ...(answersSent || !had ? setup.answers : had.answers), learned: had?.answers.learned ?? [], autopilot: had?.answers.autopilot ?? cleanAutopilot(null) },
    // Keep the first time they agreed; clear it if they take it back.
    consent_at: setup.consent ? (had?.consentAt ?? new Date().toISOString()) : null,
    updated_at: new Date().toISOString(),
  };
  let { error } = await db.from("agent_profiles").upsert(row, { onConflict: "user_id" });
  // Before db/071 runs there's no answers column: save the rest.
  if (error && /answers/.test(error.message ?? "")) {
    const { answers: _skip, ...rest } = row;
    void _skip;
    ({ error } = await db.from("agent_profiles").upsert(rest, { onConflict: "user_id" }));
  }
  return error ? { ok: false as const, message: "Couldn’t save Auto Apply. Try again." } : { ok: true as const };
}

type PickRow = {
  id: string;
  job_id: string;
  title: string;
  company: string;
  place: string;
  tier: Tier;
  score: number;
  verdict: string;
  reason: string;
  on_rolearch: boolean;
  apply_url: string;
  status: PickStatus;
  resume_version_id: string | null;
  cover_letter: string;
  before_score: number | null;
  after_score: number | null;
  note: string;
  found_at: string;
};
const toPick = (r: PickRow): Pick => ({
  id: r.id,
  jobId: r.job_id,
  title: r.title,
  company: r.company,
  place: r.place,
  tier: r.tier,
  score: r.score,
  verdict: r.verdict,
  reason: r.reason,
  onRolearch: r.on_rolearch,
  applyUrl: r.apply_url,
  status: r.status,
  resumeVersionId: r.resume_version_id,
  coverLetter: r.cover_letter,
  beforeScore: r.before_score,
  afterScore: r.after_score,
  note: r.note,
  foundAt: r.found_at,
});

/** The member's picks, newest first (the last 200). */
export async function loadPicks(db: Db, userId: string): Promise<Pick[]> {
  const { data } = await db.from("agent_picks").select("*").eq("user_id", userId).order("found_at", { ascending: false }).limit(200);
  return ((data ?? []) as PickRow[]).map(toPick);
}

const place = (j: JobLite) => (j.workplace === "remote" ? `Remote${j.country ? ` · ${j.country}` : ""}` : [j.city, j.country].filter(Boolean).join(", "));
/** Yearly top of the posted range, in dollars, or null when the job doesn't say (or isn't in dollars). */
function yearlyMax(j: JobLite): number | null {
  const s = j.salary;
  if (!s || (s.currency && s.currency !== "USD")) return null;
  const top = s.max || s.min;
  if (!top) return null;
  return s.period === "hour" ? top * 2080 : s.period === "month" ? top * 12 : top;
}
// "Unlikely" keeps near misses worth a look; clear mismatches (poor fit under 45) aren't listed at all.
const tierOf = (f: ListFit): Tier | null =>
  f.verdict === "strong" ? "strong" : f.verdict === "potential" ? "maybe" : f.verdict === "stretch" || (f.verdict === "poor" && f.score >= 45) ? "unlikely" : null;

/** Per run, at most this many new jobs in each group, so the list stays reviewable. */
const PER_TIER: Record<Tier, number> = { strong: 12, maybe: 10, unlikely: 5 };

/**
 * Step 2: search open jobs for each of the member's roles, keep the ones that fit their places, work mode and minimum
 * pay, rank them against their profile, and add the ones not seen before (nor already in their tracker) in three
 * groups. Returns how many were added to each.
 */
export async function runAgent(db: Db, userId: string, email: string): Promise<{ ok: true; added: Record<Tier, number> } | { ok: false; message: string }> {
  const agent = await loadAgent(db, userId);
  if (!agent || !agent.roles.length) return { ok: false, message: "Set up Auto Apply first." };
  const viewer = await accountFor(db, userId, email);
  if (viewer.profile.resume.experience.length + viewer.profile.resume.skills.length === 0) {
    return { ok: false, message: "Auto Apply needs your experience and skills to judge fit. Add your resume to your profile first." };
  }

  const seen = new Map<string, JobLite>();
  for (const role of agent.roles) {
    const q = { q: role, cat: "all", where: "anywhere", remote: agent.workMode === "remote", visa: agent.sponsorship === "yes", pay: false, level: "any", sort: "match" as const, country: "US" };
    const pages = await Promise.all([searchJobs(q, 1, 40), searchJobs(q, 2, 40)]).catch(() => [] as { jobs: JobLite[] }[]);
    for (const p of pages) for (const j of p.jobs) if (!seen.has(j.id)) seen.set(j.id, j);
  }
  const prefs = { targetRoles: agent.roles, experience: "", locations: agent.locations, workMode: agent.workMode };
  const wanted = [...seen.values()].filter((j) => {
    const lf = locationFit(j, prefs);
    if (lf !== null && lf < 50) return false; // the wrong city, or not remote when they want remote
    const top = yearlyMax(j);
    return !(agent.minPay && top !== null && top < agent.minPay);
  });

  const [{ data: had }, { data: tracked }] = await Promise.all([
    db.from("agent_picks").select("job_id").eq("user_id", userId),
    db.from("tracked_jobs").select("job_id").eq("user_id", userId),
  ]);
  const skip = new Set([...(had ?? []), ...(tracked ?? [])].map((r) => String((r as { job_id: string }).job_id)));
  const fresh = wanted.filter((j) => !skip.has(j.id));
  const fits = await fitsFor(fresh, viewer);

  const added: Record<Tier, number> = { strong: 0, maybe: 0, unlikely: 0 };
  const rows = fresh
    .map((job) => ({ job, fit: fits.get(job.id) }))
    .filter((x): x is { job: JobLite; fit: ListFit } => Boolean(x.fit))
    .sort((a, b) => b.fit.score - a.fit.score)
    .flatMap(({ job, fit }) => {
      const tier = tierOf(fit);
      if (!tier || added[tier] >= PER_TIER[tier]) return [];
      added[tier]++;
      const onRolearch = job.source === "Rolearch";
      return [
        {
          user_id: userId,
          job_id: job.id,
          title: clip(job.title, 200),
          company: clip(job.company, 200),
          place: clip(place(job), 200),
          tier,
          score: Math.max(0, Math.min(100, Math.round(fit.score))),
          verdict: fit.verdict,
          reason: clip(reason(fit), 400),
          on_rolearch: onRolearch,
          apply_url: onRolearch ? "" : `https://www.rolearch.com/jobs/${encodeURIComponent(job.id)}`,
        },
      ];
    });
  // Where each one is applied for, so the list can say whether Rolearch can send it.
  await Promise.all(
    rows.map(async (r) => {
      if (r.on_rolearch) return;
      const full = await getJob(r.job_id).catch(() => null);
      r.apply_url = clip(full?.applyUrl || full?.jobUrl || r.apply_url, 1000);
    }),
  );
  if (rows.length) {
    const { error } = await db.from("agent_picks").upsert(rows, { onConflict: "user_id,job_id", ignoreDuplicates: true });
    if (error) {
      console.error("[agent] saving picks failed:", error.message);
      return { ok: false, message: "Couldn’t save what Auto Apply found. Try again." };
    }
  }
  await db.from("agent_profiles").update({ last_run_at: new Date().toISOString() }).eq("user_id", userId);
  return { ok: true, added };
}

/** The member approves or skips picks (only their own, only ones still waiting or skipped). */
export async function decide(db: Db, userId: string, ids: string[], to: "approved" | "skipped" | "new") {
  const clean = ids.filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 100);
  if (!clean.length) return { ok: true as const };
  const { error } = await db
    .from("agent_picks")
    .update({ status: to, updated_at: new Date().toISOString() })
    .eq("user_id", userId)
    .in("id", clean)
    .in("status", ["new", "approved", "skipped"]);
  return error ? { ok: false as const, message: "Couldn’t save that. Try again." } : { ok: true as const };
}

export const LEASE_MS = 10 * 60_000;

/** "Prepare" pressed: from here on the background also works on every approved job, so closing the page loses nothing. */
export async function startPreparing(db: Db, userId: string) {
  await db.from("agent_picks").update({ note: WAITING_NOTE }).eq("user_id", userId).eq("status", "approved").neq("note", WORKING_NOTE);
}

async function setPick(db: Db, userId: string, id: string, patch: Partial<PickRow>) {
  await db.from("agent_picks").update({ ...patch, updated_at: new Date().toISOString() }).eq("user_id", userId).eq("id", id);
}

/**
 * Step 3 for one approved pick: tailor the resume (saved as a resume version), write the cover letter, then submit
 * through Rolearch when the job was posted here and every required question is answered; otherwise mark it ready
 * (another site) or needs_you (a question only the member can answer). Plan and hourly limits apply as for the tools.
 */
export async function preparePick(who: Who, pickId: string): Promise<{ ok: true; pick: Pick } | { ok: false; message: string; limit?: boolean }> {
  const { data } = await who.db.from("agent_picks").select("*").eq("user_id", who.id).eq("id", pickId).maybeSingle();
  if (!data) return { ok: false, message: "That job isn’t in Auto Apply’s list." };
  const pick = toPick(data as PickRow);
  if (pick.status !== "approved") return { ok: true, pick };
  if (!who.server) {
    // The open page and the background never prepare the same job: whoever marks it first does it.
    const { data: mine } = await who.db
      .from("agent_picks")
      .update({ note: WORKING_NOTE, updated_at: new Date().toISOString() })
      .eq("user_id", who.id)
      .eq("id", pickId)
      .eq("status", "approved")
      .or(`note.neq."${WORKING_NOTE}",updated_at.lt.${new Date(Date.now() - LEASE_MS).toISOString()}`)
      .select("id");
    if (!mine?.length) return reload(who.db, who.id, pickId);
  }
  // A limit: not being worked on any more, still approved, tried again later.
  const stop = async (message: string) => {
    await who.db.from("agent_picks").update({ note: clip(message, 600) }).eq("user_id", who.id).eq("id", pickId).eq("status", "approved");
    return { ok: false as const, message, limit: true };
  };
  const agent = await loadAgent(who.db, who.id);
  if (!agent) return { ok: false, message: "Set up Auto Apply first." };
  const left = await agentMonthLeft(who.db, who.id);
  if (!left.ok) return stop(left.message);

  // The resume, tailored to this job, and a cover letter. A limit (plan or hourly) leaves the job approved to try
  // again later. Anything else (often a posting too short to tailor against) isn't fatal: the agent carries on with
  // the member's profile resume and says why.
  const read = await checkProfileFor(who, pick.jobId, agent.phone);
  if (!read.ok && isLimit(read.message)) return stop(read.message);
  let problem = read.ok ? "" : read.message;
  let tailoredOk = false;
  let done: Partial<PickRow> = {};
  let coverLetter = "";
  if (read.ok) {
    const tailored = await optimizeFor(who, pick.jobId, read.resume, read.contact, [], null, "deep");
    if (!tailored.ok && isLimit(tailored.message)) return stop(tailored.message);
    const doc = tailored.ok ? tailored.resume : read.resume;
    if (tailored.ok) {
      const saved = await saveVersionFor(who, pick.jobId, { title: pick.title, company: pick.company }, doc, { accepted: tailored.changes.length, kept: 0 });
      done = { resume_version_id: saved.ok ? saved.id : null, before_score: tailored.before, after_score: tailored.report.score };
      tailoredOk = true;
    } else problem = tailored.message;
    const letter = await coverLetterFor(who, pick.jobId, doc, read.contact, "pdf");
    if (!letter.ok && isLimit(letter.message)) return stop(letter.message);
    if (letter.ok) coverLetter = clip(letter.text, 8000);
    else problem ||= letter.message;
  }
  done.cover_letter = coverLetter;
  // Counts toward the Auto Apply plan's month (a separate update, so it still works before db/073 adds the column).
  await who.db.from("agent_picks").update({ prepared_at: new Date().toISOString() }).eq("user_id", who.id).eq("id", pick.id);
  const caveat = !problem ? "" : problem === t("ats.errShort") ? " The posting is too short to tailor a resume against." : ` (${problem.replace(/\.$/, "")}.)`;

  if (!pick.onRolearch) {
    const full = await getJob(pick.jobId);
    const where = full?.applyUrl || full?.jobUrl || pick.applyUrl;
    const lead = !problem ? "Resume and cover letter ready." : tailoredOk ? "Tailored resume ready; no cover letter this time." : "Use your profile resume for this one.";
    const url = clip(where, 1000);
    const demo = await isDemo(who.id, who.db);
    const accounts = await accountsAllowed(who.db, who.id).catch(() => false);
    const where2 = demo ? ` ${DEMO_MESSAGE}` : serverReady(url, accounts) ? " Rolearch fills in the employer’s form next." : serverReady(url, true) ? " This employer’s site needs an account. Allow employer accounts on this page and Auto Apply can go on by itself, or send it yourself with the Rolearch extension." : isWorkday(url) ? " Open it on your computer, signed in to their Workday, and send it with the Rolearch extension." : extensionReady(url) ? " Open it on your computer and send it with the Rolearch extension (sign in there if the site asks)." : " Apply on the employer’s site.";
    await setPick(who.db, who.id, pick.id, { ...done, apply_url: clip(where, 1000), status: "ready", note: clip(lead + where2 + caveat, 600) });
    await trackJobAs(who.db, who.id, pick.jobId, "ready");
    return reload(who.db, who.id, pick.id);
  }

  // Posted on Rolearch: submit in the member's name, only with their consent and answers they gave.
  if (!agent.consentAt) {
    await setPick(who.db, who.id, pick.id, { ...done, status: "needs_you", note: "Turn on “Send applications to jobs posted on Rolearch for me” in Auto Apply’s details, or apply yourself." });
    return reload(who.db, who.id, pick.id);
  }
  if (await isDemo(who.id, who.db)) {
    await setPick(who.db, who.id, pick.id, { ...done, status: "needs_you", note: DEMO_MESSAGE });
    return reload(who.db, who.id, pick.id);
  }
  const { data: job } = await who.db.from("jobs").select("questions").eq("id", pick.jobId).maybeSingle();
  const form = readForm(job?.questions);
  const account = await accountFor(who.db, who.id, who.email);
  const name = (read.ok ? read.resume.full_name : account.profile.full_name).trim().split(/\s+/).filter(Boolean);
  const std: ApplicationInput["std"] = { workAuth: agent.workAuth, sponsorship: agent.sponsorship, startDate: agent.startDate, source: "Rolearch" };
  const input: ApplicationInput = {
    firstName: name[0] ?? "",
    lastName: name.slice(1).join(" "),
    phone: agent.phone,
    location: agent.location,
    linkedin: agent.linkedin,
    website: agent.website,
    coverLetter,
    std,
    custom: {},
    attest: true,
  };
  const value = (id: string) =>
    id === "phone" ? input.phone : id === "location" ? input.location : id === "linkedin" ? input.linkedin : id === "website" ? input.website : id === "coverLetter" ? input.coverLetter : (std[id as keyof typeof std] ?? "");
  const missing = [
    ...STD_FIELDS.filter((f) => form.modes[f.id] === "required" && !value(f.id)).map((f) => f.label),
    ...form.custom.filter((q) => q.required).map((q) => q.q),
  ];
  if (!input.firstName || !input.lastName) missing.unshift("Your full name");
  if (missing.length) {
    await setPick(who.db, who.id, pick.id, { ...done, status: "needs_you", note: clip(`The employer asks: ${missing.slice(0, 3).join("; ")}. Open the application to answer and send it.`, 600) });
    return reload(who.db, who.id, pick.id);
  }
  const sent = await applyAs(who.db, account, pick.jobId, input, who.server);
  await setPick(
    who.db,
    who.id,
    pick.id,
    sent.ok ? { ...done, status: "submitted", note: clip(coverLetter ? "Sent through Rolearch with your profile and this cover letter." : "Sent through Rolearch with your profile.", 600) } : { ...done, status: "failed", note: clip(sent.message, 600) },
  );
  if (sent.ok) await afterApplied(who.db, who.id, pick.jobId);
  return reload(who.db, who.id, pick.id);
}

/** Plan or hourly limits: the pick stays approved and is tried again later. */
const isLimit = (message: string) => message === t("ats.errLimit") || /used your|part of Pro|reset on|too many/i.test(message);

async function reload(db: Db, userId: string, id: string) {
  const { data } = await db.from("agent_picks").select("*").eq("user_id", userId).eq("id", id).single();
  return { ok: true as const, pick: toPick(data as PickRow) };
}

/** The member applied on the employer's site: the pick is done and the tracker says applied. */
export async function markApplied(db: Db, userId: string, id: string, how: "button" | "seen" | "cloud" | "auto" = "button") {
  const { data } = await db.from("agent_picks").select("job_id,status").eq("user_id", userId).eq("id", id).maybeSingle();
  if (!data) return { ok: false as const, message: "That job isn’t in Auto Apply’s list." };
  if (data.status === "submitted") return { ok: true as const }; // already marked (the extension and "I sent it" can both say so)
  await setPick(db, userId, id, { status: "submitted", note: how === "auto" ? "Sent automatically by Auto Apply. The employer confirmed it." : how === "cloud" ? "Sent by Rolearch after you approved it. The employer confirmed it." : how === "seen" ? "You applied on the employer’s site (the Rolearch extension saw their confirmation)." : "You applied on the employer’s site." });
  await afterApplied(db, userId, String(data.job_id));
  return { ok: true as const };
}
