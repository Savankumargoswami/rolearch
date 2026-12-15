import type { NextRequest } from "next/server";
import { getJob, getJobText } from "@/data/db";
import { t, type MessageKey } from "@/i18n";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { scoreAts, type AtsCheck, type AtsPartId, type AtsReport } from "@/lib/ats";
import { fromProfile } from "@/lib/ats-doc";
import { jobAtsKeywords } from "@/lib/ats-keywords-cached";
import { countPlanUse } from "@/lib/billing";
import { jobRequirements } from "@/lib/job-requirements";
import { liveDescription } from "@/lib/live-description";
import { accountFor } from "@/lib/profile";

export const OPTIONS = preflight;

// Shorter than this, a saved posting is only a summary: too little to scan honestly (as on the website).
const MIN_SAVED = 600;
const PARTS: AtsPartId[] = ["hard", "searchability", "soft", "recruiter", "formatting"];
const band = (s: number) => (s >= 75 ? "strong" : s >= 50 ? "good" : "low");

function checkText(c: AtsCheck, title: string, report: AtsReport) {
  const [a, b] = c.detail.split("/");
  const vars = { title, have: report.resumeYears, need: report.requiredYears, a, b: b ?? "", d: c.detail, level: c.id === "degree" && /^[0-4]$/.test(c.detail) ? t(`ats.degree_${c.detail}` as MessageKey) : "" };
  return t(`ats.check_${c.id}_${c.ok ? "ok" : "fail"}` as MessageKey, vars);
}

// POST /api/app/ats/{jobId} — the website's resume check for one job (the "full report and fixes"): the member's
// saved profile scored the way keyword scanners read a resume, with each part, the skills matched and missing, and
// every check with what to fix. Counts as one ATS check on the member's plan, as on rolearch.com.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const job = await getJob((await params).id);
  if (!job) return json({ ok: false, message: t("ats.errJob") });
  const account = await accountFor(auth.db, auth.id, auth.email);
  const resume = fromProfile(account.profile);
  if (resume.resume.experience.length + resume.resume.skills.length === 0) return json({ ok: false, message: t("ats.errEmptyProfile") });
  let description = await getJobText(job.id);
  if (description.trim().length < MIN_SAVED && job.jobUrl) description = (await liveDescription(job.id, job.jobUrl)) || description;
  if (description.trim().length < MIN_SAVED) return json({ ok: false, message: t("ats.errShort") });
  const gate = await countPlanUse(auth.id, "ats", auth.db);
  if (!gate.ok) return json(gate);
  try {
    const [req, keywords] = await Promise.all([jobRequirements(job, description), jobAtsKeywords(job.id, job.title, description)]);
    const skills = [...new Set([...job.skills, ...(req?.required ?? []), ...(req?.certifications ?? [])])];
    const system = job.source && !/careers page|employer feed|adzuna|usajobs/i.test(job.source) ? job.source : "";
    const report = scoreAts({ title: job.title, description, keywords, skills, preferred: req?.preferred ?? [], years: req?.years || job.years, system }, resume, { email: account.email, phone: "" });
    const kw = (kind: "hard" | "soft") => {
      const list = report.keywords.filter((k) => k.kind === kind);
      return { matched: list.filter((k) => k.inResume > 0).map((k) => ({ name: k.name, inResume: k.inResume, inJob: k.inJob })), missing: list.filter((k) => k.inResume === 0).map((k) => k.name) };
    };
    return json({
      ok: true,
      score: report.score,
      band: t(`ats.band_${band(report.score)}` as MessageKey),
      target: t("ats.target"),
      system: report.system ? t("ats.systemDetected", { s: report.system }) : "",
      parts: PARTS.map((id) => report.parts.find((p) => p.id === id))
        .filter((p) => p !== undefined)
        .map((p) => ({
          id: p.id,
          label: t(`ats.part_${p.id}` as MessageKey),
          points: p.points,
          max: p.max,
          issues: p.issues ? t("ats.issues", { n: p.issues }) : t("ats.noIssues"),
          checks: report.checks
            .filter((c) => c.part === p.id)
            .sort((a, b) => Number(a.ok) - Number(b.ok))
            .map((c) => ({ ok: c.ok, text: checkText(c, job.title, report) })),
        })),
      hard: kw("hard"),
      soft: kw("soft"),
      missingLead: t("ats.missingLead"),
    });
  } catch (e) {
    console.error("[app] ats failed:", e instanceof Error ? e.message : e);
    return json({ ok: false, message: t("ats.errUnexpected") });
  }
}
