import type { NextRequest } from "next/server";
import { revalidatePath, revalidateTag } from "next/cache";
import { t, type MessageKey } from "@/i18n";
import { json, preflight, unauthorized } from "@/lib/app-api";
import { appCompany, notCompany, text } from "@/lib/app-hire";
import { MAX_CUSTOM, MAX_OPTIONS, readForm, STD_FIELDS } from "@/lib/application-form";
import { EMPLOYMENT, postJobAs, type JobInput } from "@/lib/hire-core";
import { jobReviewEnabled } from "@/lib/job-review";

export const OPTIONS = preflight;

// GET /api/app/hire/jobs: what the post-a-job form needs (rolearch.com/hire/new): choices, the application form's
// standard fields and their defaults, and the website's wording.
export async function GET(request: NextRequest) {
  const c = await appCompany(request);
  if (c === "signed_out") return unauthorized();
  if (c === "not_company") return notCompany();
  const v = c.viewer;
  return json({
    company: v.companyName,
    enabled: jobReviewEnabled,
    unverified: v.companyDomainMatches ? null : { title: t("hire.unverifiedTitle"), body: t("hire.unverifiedBody", { site: v.website || "your website" }) },
    workplaces: [
      { id: "onsite", label: t("hire.wOnsite") },
      { id: "hybrid", label: t("hire.wHybrid") },
      { id: "remote", label: t("hire.wRemote") },
    ],
    employment: EMPLOYMENT.map((e) => ({ id: e, label: t(`hire.e${e[0].toUpperCase()}${e.slice(1)}` as MessageKey) })),
    periods: [
      { id: "year", label: t("hire.pYear") },
      { id: "month", label: t("hire.pMonth") },
      { id: "hour", label: t("hire.pHour") },
    ],
    steps: [
      { id: "info", label: "My information" },
      { id: "experience", label: "My experience" },
      { id: "questions", label: "Application questions" },
    ],
    fields: STD_FIELDS.map((f) => ({ id: f.id, label: f.label, step: f.step })),
    defaults: readForm(null),
    maxCustom: MAX_CUSTOM,
    maxOptions: MAX_OPTIONS,
    text: text([
      "hire.postTitle", "hire.postLead", "hire.fTitle", "hire.fTitleHint", "hire.fWorkplace", "hire.fLocation", "hire.fLocationHint", "hire.fEmployment",
      "hire.fDescription", "hire.fDescriptionHint", "hire.fSkills", "hire.fSkillsHint", "hire.fPay", "hire.fPayHint", "hire.fMin", "hire.fMax",
      "hire.fCurrency", "hire.fPeriod", "hire.fVisa", "hire.reviewNote", "hire.submit", "hire.submitting", "hire.rejectedTitle", "hire.errReviewOff",
    ]),
  });
}

// POST /api/app/hire/jobs: Claude reviews the job and, if it's a genuine job, it's published straight to search.
export async function POST(request: NextRequest) {
  const c = await appCompany(request);
  if (c === "signed_out") return unauthorized();
  if (c === "not_company") return notCompany();
  const b = (await request.json().catch(() => null)) as Partial<JobInput> | null;
  if (!b) return json({ ok: false, message: t("hire.errForm") }, 400);
  const res = await postJobAs(c.db, c.viewer, {
    title: String(b.title ?? ""),
    location: String(b.location ?? ""),
    workplace: String(b.workplace ?? "onsite"),
    employment: String(b.employment ?? "full_time"),
    description: String(b.description ?? ""),
    skills: String(b.skills ?? ""),
    salaryMin: b.salaryMin,
    salaryMax: b.salaryMax,
    currency: String(b.currency ?? ""),
    period: String(b.period ?? "year"),
    visa: b.visa === true,
    questions: b.questions ?? null,
  });
  if (res.ok) {
    revalidateTag("jobs", "max");
    revalidatePath("/hire");
  }
  return json(res.ok ? { ...res, message: t("hire.published") } : res, res.ok ? 200 : 400);
}
