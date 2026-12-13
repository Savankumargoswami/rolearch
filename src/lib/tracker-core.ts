// The job tracker's writes, shared by the website (server actions, signed in by cookie) and the phone app (its
// /api/app routes, signed in by token). Each takes the member's own database client and id: tracked_jobs rows are
// the member's own under row-level security, so a client can only ever touch its own rows.
import { getJob } from "@/data/db";
import { t } from "@/i18n";
import { track } from "@/lib/events";
import type { createClient } from "@/lib/supabase/server";
import { LOG_KINDS, REJECTION_REASONS, TRACKER_STATUSES, type LogEntry, type TrackerStatus } from "@/lib/tracker";

type Db = Awaited<ReturnType<typeof createClient>>;
export type TrackResult = { ok: true } | { ok: false; message: string };

/** Adds a job to the member's tracker (or moves it to `status` if it's already there). */
export async function trackJobAs(db: Db, userId: string, jobId: string, status: TrackerStatus = "saved"): Promise<TrackResult> {
  if (!TRACKER_STATUSES.includes(status)) return { ok: false, message: t("tracker.errSave") };
  const job = await getJob(jobId);
  if (!job) return { ok: false, message: t("tracker.errSave") };
  const now = new Date().toISOString();
  // Moving an existing job (e.g. "I applied") is recorded in its history, as on the tracker page.
  const { data: cur } = await db.from("tracked_jobs").select("*").eq("user_id", userId).eq("job_id", jobId).maybeSingle();
  const row = cur as Record<string, unknown> | null;
  const log =
    row && row.status !== status && Array.isArray(row.log)
      ? [...(row.log as LogEntry[]).slice(-199), { at: now, kind: "status" as const, text: `${String(row.status)}→${status}` }]
      : undefined;
  const { error } = await db.from("tracked_jobs").upsert(
    {
      user_id: userId,
      job_id: jobId,
      ...(log ? { log } : {}),
      status,
      title: job.title,
      company: job.company,
      url: job.source === "Rolearch" ? `/jobs/${jobId}` : job.jobUrl,
      updated_at: now,
      ...(status === "applied" ? { applied_at: now } : {}),
    },
    { onConflict: "user_id,job_id" },
  );
  if (error) return { ok: false, message: t("tracker.errSave") };
  await track(userId, "application_saved", { status, job_family: job.category ?? "" });
  return { ok: true };
}

export async function untrackJobAs(db: Db, userId: string, jobId: string): Promise<TrackResult> {
  const { error } = await db.from("tracked_jobs").delete().eq("user_id", userId).eq("job_id", jobId);
  if (error) return { ok: false, message: t("tracker.errSave") };
  return { ok: true };
}

export async function updateTrackedAs(db: Db, userId: string, jobId: string, patch: { status?: TrackerStatus; notes?: string }): Promise<TrackResult> {
  if (patch.status && !TRACKER_STATUSES.includes(patch.status)) return { ok: false, message: t("tracker.errSave") };
  const now = new Date().toISOString();
  // A status change is recorded in the job's history (blueprint 7.6: timestamped, reversible).
  let log: LogEntry[] | undefined;
  if (patch.status) {
    const { data: cur } = await db.from("tracked_jobs").select("*").eq("user_id", userId).eq("job_id", jobId).maybeSingle();
    const row = cur as Record<string, unknown> | null;
    if (row && row.status !== patch.status && Array.isArray(row.log)) {
      log = [...(row.log as LogEntry[]).slice(-199), { at: now, kind: "status", text: `${String(row.status)}→${patch.status}` }];
    }
  }
  const { error } = await db
    .from("tracked_jobs")
    .update({
      ...(log ? { log } : {}),
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.status === "applied" ? { applied_at: now } : {}),
      ...(patch.notes !== undefined ? { notes: patch.notes.slice(0, 4000) } : {}),
      updated_at: now,
    })
    .eq("user_id", userId)
    .eq("job_id", jobId);
  if (error) return { ok: false, message: t("tracker.errSave") };
  if (patch.status) await track(userId, "application_outcome_updated", { outcome: patch.status });
  return { ok: true };
}

const isoDate = (v: string | null | undefined) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
const isoTime = (v: string | null | undefined) => (v && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);

export type ManagerPatch = {
  deadline?: string | null;
  interviewAt?: string | null;
  followUpOn?: string | null;
  contactName?: string;
  contactEmail?: string;
  rejectionReason?: string;
};

/** AI application manager details: deadline, interview, follow-up date, recruiter contact and rejection reason. */
export async function updateManagerAs(db: Db, userId: string, jobId: string, patch: ManagerPatch): Promise<TrackResult> {
  const reason = patch.rejectionReason ?? undefined;
  if (reason !== undefined && reason !== "" && !(REJECTION_REASONS as readonly string[]).includes(reason)) return { ok: false, message: t("tracker.errSave") };
  const { error } = await db
    .from("tracked_jobs")
    .update({
      ...("deadline" in patch ? { deadline: isoDate(patch.deadline) } : {}),
      ...("interviewAt" in patch ? { interview_at: isoTime(patch.interviewAt) } : {}),
      ...("followUpOn" in patch ? { follow_up_on: isoDate(patch.followUpOn) } : {}),
      ...(patch.contactName !== undefined ? { contact_name: String(patch.contactName).trim().slice(0, 120) } : {}),
      ...(patch.contactEmail !== undefined ? { contact_email: String(patch.contactEmail).trim().slice(0, 200) } : {}),
      ...(reason !== undefined ? { rejection_reason: reason } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq("user_id", userId)
    .eq("job_id", jobId);
  if (error) return { ok: false, message: error.code === "42703" ? t("tracker.errNotReady") : t("tracker.errSave") };
  return { ok: true };
}

/** Adds a recruiter conversation or event to an application's log. */
export async function addLogEntryAs(db: Db, userId: string, jobId: string, entry: { kind: string; text: string }): Promise<TrackResult> {
  const text = String(entry?.text ?? "").trim().slice(0, 1000);
  if (!text || !(LOG_KINDS as readonly string[]).includes(entry.kind)) return { ok: false, message: t("tracker.errSave") };
  const { data, error: readError } = await db.from("tracked_jobs").select("log").eq("user_id", userId).eq("job_id", jobId).maybeSingle();
  if (readError) return { ok: false, message: readError.code === "42703" ? t("tracker.errNotReady") : t("tracker.errSave") };
  const log = [...(((data?.log as LogEntry[] | undefined) ?? []).slice(-199)), { at: new Date().toISOString(), kind: entry.kind as LogEntry["kind"], text }];
  const { error } = await db.from("tracked_jobs").update({ log, updated_at: new Date().toISOString() }).eq("user_id", userId).eq("job_id", jobId);
  if (error) return { ok: false, message: t("tracker.errSave") };
  return { ok: true };
}
