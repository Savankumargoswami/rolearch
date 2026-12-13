import type { NextRequest } from "next/server";
import { t, type MessageKey } from "@/i18n";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { events, myApplications } from "@/lib/hiring";
import { outcomes } from "@/lib/outcomes";
import { fromRow, funnel, jobPage, LOG_KINDS, nextStep, REJECTION_REASONS, TRACKER_STATUSES, type TrackedJob, type TrackerStatus } from "@/lib/tracker";
import { trackJobAs } from "@/lib/tracker-core";

export const OPTIONS = preflight;

const DAY = 86_400_000;

/** Where a next step points, for the app: one of its own screens when it has one, otherwise the website. */
function target(href: string | undefined, j: TrackedJob): { screen: "job" | "site"; id?: string; url?: string } | null {
  if (!href) return null;
  if (href.startsWith("/jobs/") && !j.jobId.startsWith("pasted-") && !j.jobId.startsWith("ext-")) return { screen: "job", id: j.jobId };
  return { screen: "site", url: href.startsWith("http") ? href : `https://www.rolearch.com${href}` };
}

// GET /api/app/tracker — the job tracker and dashboard in one: what's due, interviews, the funnel and every tracked job.
export async function GET(request: NextRequest) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const { db, id } = me;
  const [{ data }, apps] = await Promise.all([
    db.from("tracked_jobs").select("*").eq("user_id", id).order("updated_at", { ascending: false }),
    myApplications(db, id),
  ]);
  const rows = (data ?? []) as Record<string, unknown>[];
  const tracked = rows.map((r) => fromRow(r));
  const now = Date.now();
  const appByJob = new Map(apps.map((a) => [a.jobId, a]));
  const history = await events(db, apps.map((a) => a.id));
  const { data: viewRows } = await db.rpc("my_application_views").then(
    (r) => r,
    () => ({ data: null }),
  );
  const viewed = new Set(((viewRows ?? []) as { job_id: string }[]).map((r) => r.job_id));

  const items = tracked.map((j) => {
    const step = nextStep(j, now);
    const app = appByJob.get(j.jobId);
    return {
      ...j,
      // A Rolearch job opens in the app; anything else (another site, a pasted description) opens its own link.
      link: j.jobId.startsWith("ext-") || j.jobId.startsWith("pasted-") ? (j.url ? { screen: "site", url: j.url } : null) : { screen: "job", id: j.jobId },
      next: step ? { text: t(`tracker.next_${step.id}` as MessageKey, step.values), urgent: step.urgent, target: target(step.href, j) } : null,
      application: app ? { id: app.id, stage: app.stage, stageLabel: t(`hire.st_${app.stage}` as MessageKey) } : null,
      messages: app ? (history.get(app.id) ?? []).filter((e) => e.kind === "message" || (e.kind === "stage" && e.body)).map((e) => ({ body: e.body, at: e.createdAt })) : [],
    };
  });

  // Dashboard: next actions (overdue first) and upcoming interviews, as on /dashboard.
  const due = items
    .filter((j) => j.next && j.status !== "archived" && j.status !== "withdrawn")
    .map((j) => {
      const at = j.followUpOn ? Date.parse(j.followUpOn) : j.status === "saved" || j.status === "ready" ? (j.deadline ? Date.parse(j.deadline) : null) : null;
      return { jobId: j.jobId, title: j.title, company: j.company, text: j.next!.text, target: j.next!.target, at: at === null ? null : new Date(at).toISOString(), urgent: j.next!.urgent || (at !== null && at < now), overdue: at !== null && at < now - DAY };
    })
    .sort((a, b) => Number(b.urgent) - Number(a.urgent) || (a.at ? Date.parse(a.at) : Infinity) - (b.at ? Date.parse(b.at) : Infinity));
  const interviews = tracked
    .filter((j) => j.interviewAt && Date.parse(j.interviewAt) >= now - 2 * 3600_000)
    .sort((a, b) => Date.parse(a.interviewAt!) - Date.parse(b.interviewAt!))
    .slice(0, 5)
    .map((j) => ({ jobId: j.jobId, title: j.title, company: j.company, at: j.interviewAt }));
  const monthStart = new Date(now);
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);

  const cutoff = now - 30 * DAY;
  const shape = (f: ReturnType<typeof funnel>) => ({
    ...f,
    reasons: f.reasons.map((r) => ({ ...r, label: t(`tracker.reason_${r.reason}` as MessageKey) })),
    advice: f.reasons.length ? t(`tracker.reasonsAdvice_${f.reasons[0].reason}` as MessageKey) : "",
  });
  const versionOf = new Map<string, string>();
  for (const r of rows) if (typeof r.resume_version === "string") versionOf.set(String(r.job_id), r.resume_version);
  const all = funnel(tracked, viewed);
  const o = all.applied >= 3 ? await outcomes(tracked, new Map(), versionOf) : null;

  return json({
    items,
    dashboard: {
      due: due.slice(0, 8),
      dueCount: due.filter((d) => d.urgent).length,
      overdue: due.filter((d) => d.overdue).length,
      interviews,
      appliedThisMonth: tracked.filter((j) => j.appliedAt && Date.parse(j.appliedAt) >= monthStart.getTime()).length,
      tracked: tracked.length,
    },
    funnel: {
      recent: shape(funnel(tracked.filter((j) => Date.parse(j.appliedAt ?? j.updatedAt) >= cutoff), viewed)),
      all: shape(all),
    },
    outcomes: o ? { sent: o.sent, responses: o.responses, interviews: o.interviews, offers: o.offers, stops: o.stops, winningSkills: o.winningSkills } : null,
    labels: {
      status: Object.fromEntries(TRACKER_STATUSES.map((s) => [s, t(`tracker.s_${s}` as MessageKey)])),
      reason: Object.fromEntries(REJECTION_REASONS.map((r) => [r, t(`tracker.reason_${r}` as MessageKey)])),
      log: Object.fromEntries([...LOG_KINDS, "status"].map((k) => [k, t(`tracker.log_${k}` as MessageKey)])),
    },
    jobPages: Object.fromEntries(tracked.map((j) => [j.jobId, jobPage(j)])),
  });
}

// POST /api/app/tracker {jobId, status} — save a Rolearch job to the tracker, or move it ("I applied").
export async function POST(request: NextRequest) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const body = (await request.json().catch(() => null)) as { jobId?: unknown; status?: unknown } | null;
  const jobId = String(body?.jobId ?? "").slice(0, 200);
  const status = String(body?.status ?? "saved") as TrackerStatus;
  if (!jobId) return json({ ok: false, message: t("tracker.errSave") }, 400);
  const r = await trackJobAs(me.db, me.id, jobId, status);
  return json(r, r.ok ? 200 : 400);
}
