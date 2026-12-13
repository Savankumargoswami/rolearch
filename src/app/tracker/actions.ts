"use server";

import { createHash } from "node:crypto";
import { revalidatePath } from "next/cache";
import { t } from "@/i18n";
import { loadViewer } from "@/lib/profile";
import { createClient } from "@/lib/supabase/server";
import { track } from "@/lib/events";
import { type LogEntry, type TrackerStatus } from "@/lib/tracker";
import { addLogEntryAs, trackJobAs, untrackJobAs, updateManagerAs, updateTrackedAs, type ManagerPatch, type TrackResult } from "@/lib/tracker-core";

export type { ManagerPatch, TrackResult };

/** Refreshes the tracker page after a successful change. */
function done(r: TrackResult): TrackResult {
  if (r.ok) revalidatePath("/tracker");
  return r;
}

/** Adds a job to the member's tracker (or moves it to `status` if it's already there). */
export async function trackJob(jobId: string, status: TrackerStatus = "saved"): Promise<TrackResult> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  return done(await trackJobAs(await createClient(), viewer.id, jobId, status));
}

/** Saves a job from another site (the browser extension or the free check) to the member's tracker. */
export async function trackExternal(job: { title: string; company?: string; url: string }): Promise<TrackResult> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("atsFree.saveSignIn") };
  const title = String(job?.title ?? "").trim().slice(0, 200);
  const company = String(job?.company ?? "").trim().slice(0, 120);
  let url = "";
  try {
    const u = new URL(String(job?.url ?? ""));
    if (u.protocol === "https:" || u.protocol === "http:") url = u.toString().slice(0, 1000);
  } catch {}
  if (!title || !url) return { ok: false, message: t("tracker.errSave") };
  const jobId = `ext-${createHash("sha256").update(url).digest("hex").slice(0, 24)}`;
  const db = await createClient();
  const { data: cur } = await db.from("tracked_jobs").select("job_id").eq("user_id", viewer.id).eq("job_id", jobId).maybeSingle();
  if (cur) return { ok: true }; // already there: keep its status and history
  const { error } = await db.from("tracked_jobs").insert({ user_id: viewer.id, job_id: jobId, status: "saved", title, company, url, updated_at: new Date().toISOString() });
  if (error) return { ok: false, message: t("tracker.errSave") };
  await track(viewer.id, "application_saved", { status: "saved", job_family: "external" });
  revalidatePath("/tracker");
  return { ok: true };
}

export async function untrackJob(jobId: string): Promise<TrackResult> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  return done(await untrackJobAs(await createClient(), viewer.id, jobId));
}

export async function updateTracked(jobId: string, patch: { status?: TrackerStatus; notes?: string }): Promise<TrackResult> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  return done(await updateTrackedAs(await createClient(), viewer.id, jobId, patch));
}

/** AI application manager details: deadline, interview, follow-up date, recruiter contact and rejection reason. */
export async function updateManager(jobId: string, patch: ManagerPatch): Promise<TrackResult> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  return done(await updateManagerAs(await createClient(), viewer.id, jobId, patch));
}

/** Adds a recruiter conversation or event to an application's log. */
export async function addLogEntry(jobId: string, entry: { kind: string; text: string }): Promise<TrackResult> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  return done(await addLogEntryAs(await createClient(), viewer.id, jobId, entry));
}

type CheckedJob = string | { title: string; description: string; company?: string; url?: string };

/**
 * "Track this application" after a job-fit check: a Rolearch job is tracked by its id; a pasted job description by
 * the same key its fit analysis was saved under (see jobFor in ats/actions.ts), so the verdict and the outcome link up.
 */
export async function trackFromCheck(target: CheckedJob, status: "applied" | "saved"): Promise<TrackResult> {
  if (status !== "applied" && status !== "saved") return { ok: false, message: t("tracker.errSave") };
  if (typeof target === "string") return trackJob(target, status);
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  const title = String(target?.title ?? "").trim().slice(0, 200);
  const description = String(target?.description ?? "").trim().slice(0, 50000);
  if (!title || description.length < 200) return { ok: false, message: t("tracker.errSave") };
  const key = `pasted-${createHash("sha256").update(`${title}\n${description}`).digest("hex").slice(0, 32)}`;
  const raw = String(target.url ?? "").trim();
  const url = /^https?:\/\/[^\s]{3,500}$/.test(raw) ? raw : "";
  const db = await createClient();
  const now = new Date().toISOString();
  const { data: cur } = await db.from("tracked_jobs").select("status,log").eq("user_id", viewer.id).eq("job_id", key).maybeSingle();
  const prev = cur as { status: string; log: LogEntry[] } | null;
  const log = prev && prev.status !== status && Array.isArray(prev.log) ? [...prev.log.slice(-199), { at: now, kind: "status" as const, text: `${prev.status}→${status}` }] : undefined;
  const { error } = await db.from("tracked_jobs").upsert(
    {
      user_id: viewer.id,
      job_id: key,
      ...(log ? { log } : {}),
      status,
      title,
      company: String(target.company ?? "").trim().slice(0, 120),
      url,
      updated_at: now,
      ...(status === "applied" ? { applied_at: now } : {}),
    },
    { onConflict: "user_id,job_id" },
  );
  if (error) return { ok: false, message: t("tracker.errSave") };
  await track(viewer.id, "application_saved", { status, job_family: "pasted" });
  revalidatePath("/tracker");
  return { ok: true };
}
