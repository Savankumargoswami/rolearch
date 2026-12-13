import type { NextRequest } from "next/server";
import { revalidatePath, revalidateTag } from "next/cache";
import { t, type MessageKey } from "@/i18n";
import { json, preflight, unauthorized } from "@/lib/app-api";
import { appCompany, notCompany, stageLabel, text } from "@/lib/app-hire";
import { count, postedAgo } from "@/lib/format";
import { pipelineFits, setJobStatusAs } from "@/lib/hire-core";
import { FUNNEL, STAGES, applicationsFor, companyJob, daysSince, events, jobStats, viewsFor } from "@/lib/hiring";

export const OPTIONS = preflight;
type Ctx = { params: Promise<{ id: string }> };

// GET /api/app/hire/jobs/{id}: one job's performance and its pipeline (rolearch.com/hire/jobs/{id}), each applicant
// with their RoleArch JobFit, ranked best first within each stage.
export async function GET(request: NextRequest, { params }: Ctx) {
  const c = await appCompany(request);
  if (c === "signed_out") return unauthorized();
  if (c === "not_company") return notCompany();
  const { id } = await params;
  const job = await companyJob(c.db, c.id, id);
  if (!job) return json({ error: "not_found" }, 404);
  const [apps, views] = await Promise.all([applicationsFor(c.db, c.id, [id]), viewsFor(c.db, [id])]);
  const history = await events(c.db, apps.map((a) => a.id));
  const stats = jobStats(apps, views, history);
  const fits = await pipelineFits(c.db, id, apps);
  const score = (a: (typeof apps)[number]) => fits.get(a.id)?.score ?? a.matchScore ?? -1;
  const verdicts = [
    { id: "strong", label: t("verdict.strong"), n: stats.byVerdict.strong },
    { id: "partial", label: t("verdict.partial"), n: stats.byVerdict.partial },
    { id: "weak", label: t("verdict.weak"), n: stats.byVerdict.weak },
  ];
  return json({
    job: {
      id: job.id,
      title: job.title,
      open: job.status === "open",
      status: job.status === "open" ? t("hire.open") : t("hire.closed"),
      line: [[job.city, job.country].filter(Boolean).join(", "), t("hire.posted", { ago: postedAgo(daysSince(job.postedAt)) })].filter(Boolean).join(" · "),
    },
    tiles: [
      { label: t("hire.statViews"), value: count(stats.views) },
      { label: t("hire.statApplicants"), value: count(stats.applicants) },
      { label: t("hire.statRate"), value: stats.applyRate == null ? t("hire.none") : `${stats.applyRate}%` },
      { label: t("hire.statFirst"), value: stats.medianDaysToFirstAction == null ? t("hire.none") : t("hire.days", { n: stats.medianDaysToFirstAction }) },
      { label: t("hire.statHire"), value: stats.medianDaysToHire == null ? t("hire.none") : t("hire.days", { n: stats.medianDaysToHire }) },
    ],
    daily: stats.daily,
    funnel: FUNNEL.map((s) => ({ label: stageLabel(s), n: stats.reached[s] })),
    verdicts,
    stages: STAGES.map((s) => ({ id: s, label: stageLabel(s) })),
    columns: [...STAGES, "withdrawn" as const]
      .map((s) => ({
        stage: s,
        label: stageLabel(s),
        items: apps
          .filter((a) => a.stage === s)
          .sort((a, b) => score(b) - score(a))
          .map((a) => {
            const f = fits.get(a.id);
            return {
              id: a.id,
              name: a.snapshot.name || "Applicant",
              headline: a.snapshot.headline,
              avatar: a.snapshot.avatar,
              stage: a.stage,
              fit: f ? `${t(`fit.verdict_${f.verdict}` as MessageKey)}${f.verdict !== "insufficient" ? ` · ${f.score}` : ""}` : a.matchScore != null ? t("hire.match", { n: a.matchScore }) : null,
              ats: a.atsScore != null ? t("hire.ats", { n: a.atsScore }) : null,
              applied: t("hire.applied", { ago: postedAgo(daysSince(a.createdAt)) }),
            };
          }),
      }))
      .filter((col) => col.stage !== "withdrawn" || col.items.length > 0),
    publicPath: job.status === "open" ? `/jobs/${job.id}` : null,
    text: text([
      "hire.analyticsTitle", "hire.last14", "hire.legendViews", "hire.legendApplicants", "hire.funnelTitle", "hire.funnelHint", "hire.matchTitle",
      "hire.pipelineTitle", "hire.pipelineEmpty", "hire.viewPublic", "hire.closeJob", "hire.reopenJob", "hire.closeConfirm", "hire.moveTo",
    ]),
  });
}

// PATCH /api/app/hire/jobs/{id} {status: "open" | "closed"}: close or reopen the job.
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const c = await appCompany(request);
  if (c === "signed_out") return unauthorized();
  if (c === "not_company") return notCompany();
  const { id } = await params;
  const b = (await request.json().catch(() => null)) as { status?: unknown } | null;
  const res = await setJobStatusAs(c.db, c.viewer, id, b?.status === "open" ? "open" : b?.status === "closed" ? "closed" : ("" as "open"));
  if (res.ok) {
    revalidateTag("jobs", "max");
    revalidateTag(`job:${id}`, "max");
    revalidatePath("/hire");
    revalidatePath(`/hire/jobs/${id}`);
  }
  return json(res, res.ok ? 200 : 400);
}
