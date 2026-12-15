import type { NextRequest } from "next/server";
import { getJob, getJobText } from "@/data/db";
import { freeResources, hasResources } from "@/data/learning";
import { t, type MessageKey } from "@/i18n";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { jobRequirements } from "@/lib/job-requirements";
import type { ReqStatus, Requirement } from "@/lib/match";
import { accountFor } from "@/lib/profile";
import { matchProfile } from "@/lib/role-match";

export const OPTIONS = preflight;

const GROUPS = ["required", "certification", "experience", "education", "preferred"] as const;
const STATUS: Record<ReqStatus, MessageKey> = { verified: "job.reqVerified", listed: "job.reqListed", missing: "job.reqMissing" };

// GET /api/app/jobs/{id}/report — the parts of the website's job page beyond the fit score: where the listing comes
// from and whether it's still open, every requirement grouped (must have, certifications, experience, education, nice
// to have) with what the member's profile shows for each, the skills to add, and free ways to learn them.
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const job = await getJob((await params).id);
  if (!job) return json({ report: null });
  const status = {
    source: job.source === "Rolearch" ? t("job.postedOnRolearch") : t("job.source", { c: job.company, s: job.source }),
    text: job.source === "Rolearch" ? t("job.statusRolearch") : job.verified ? t("job.statusChecked") : t("job.statusUnknown"),
    checked: job.source === "Rolearch" || Boolean(job.verified),
  };
  const description = await getJobText(job.id);
  const req = await jobRequirements(job, description);
  const viewer = await accountFor(auth.db, auth.id, auth.email);
  const p = viewer.profile;
  const hasProfile = p.resume.experience.length + p.resume.skills.length > 0;
  const match = hasProfile ? matchProfile({ title: job.title, skills: job.skills, years: job.years, description }, p, req) : null;
  // Without a profile, still list what the job asks for, just without statuses (as the website does).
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
  const label = (r: Requirement) => (r.isYears ? t("job.reqYears", { n: r.name }) : r.group === "education" ? t(`job.edu_${r.name}` as MessageKey) : r.name);
  const groups = GROUPS.map((g) => ({
    title: t(`job.reqGroup_${g}` as MessageKey),
    items: reqs
      .filter((r) => (r.group ?? "required") === g)
      .map((r) => ({
        label: label(r),
        status: match ? r.status : null,
        note: match ? (r.group === "education" && r.status === "verified" ? t("job.reqEducation") : r.inProject ? t("job.reqProject") : t(STATUS[r.status])) : "",
      })),
  })).filter((g) => g.items.length > 0);
  const missing = match?.missing ?? [];
  const learn = missing
    .filter(hasResources)
    .slice(0, 8)
    .map((skill) => {
      const { featured, links } = freeResources(skill);
      return { skill, featured: featured ? { name: featured.course.name, by: featured.course.by, url: featured.course.url } : null, links: links.slice(0, 3) };
    });
  return json({
    report: {
      status,
      hasProfile,
      fromDescription: Boolean(req),
      groups,
      missing,
      learn,
      text: { missingTitle: t("match.missingTitle"), allCovered: t("match.allCovered"), learnTitle: t("match.learnTitle"), learnLead: t("match.learnLead"), requirements: t("job.requirements"), fromDescriptionNote: t("job.reqFromDescription") },
    },
  });
}
