"use server";

import { revalidatePath, updateTag } from "next/cache";
import { t } from "@/i18n";
import { addApplicantEventAs, connectFeedAs, moveApplicantAs, postJobAs, removeFeedAs, setJobStatusAs, type FeedResult, type HireResult } from "@/lib/hire-core";
import { loadViewer } from "@/lib/profile";
import { createClient } from "@/lib/supabase/server";

// The logic lives in src/lib/hire-core.ts, shared with the phone app's /api/app/hire routes.
export type { FeedResult, HireResult };

async function company() {
  const viewer = await loadViewer();
  if (!viewer) return { error: t("profile.errSignedOut") } as const;
  return { viewer, db: await createClient() } as const;
}

/** Reviews a job with Claude and, if it's a genuine job, publishes it straight to search. */
export async function postJob(form: FormData): Promise<HireResult> {
  const c = await company();
  if ("error" in c) return { ok: false, message: c.error! };
  let questions: unknown = null;
  try {
    questions = JSON.parse(String(form.get("questions") ?? "[]"));
  } catch {
    return { ok: false, message: t("hire.errForm") };
  }
  const res = await postJobAs(c.db, c.viewer, {
    title: String(form.get("title") ?? ""),
    location: String(form.get("location") ?? ""),
    workplace: String(form.get("workplace") ?? "onsite"),
    employment: String(form.get("employment") ?? "full_time"),
    description: String(form.get("description") ?? ""),
    skills: String(form.get("skills") ?? ""),
    salaryMin: form.get("salaryMin"),
    salaryMax: form.get("salaryMax"),
    currency: String(form.get("currency") ?? ""),
    period: String(form.get("period") ?? "year"),
    visa: form.get("visa") === "on",
    questions,
  });
  if (res.ok) {
    updateTag("jobs");
    revalidatePath("/hire");
  }
  return res;
}

export async function setJobStatus(jobId: string, status: "open" | "closed"): Promise<HireResult> {
  const c = await company();
  if ("error" in c) return { ok: false, message: c.error! };
  const res = await setJobStatusAs(c.db, c.viewer, jobId, status);
  if (res.ok) {
    updateTag("jobs");
    updateTag(`job:${jobId}`);
    revalidatePath("/hire");
    revalidatePath(`/hire/jobs/${jobId}`);
  }
  return res;
}

export async function moveApplicant(appId: string, stage: string, message = ""): Promise<HireResult> {
  const c = await company();
  if ("error" in c) return { ok: false, message: c.error! };
  const res = await moveApplicantAs(c.db, c.viewer, appId, stage, message);
  if (res.ok) revalidatePath("/hire", "layout");
  return res;
}

/** Checks a job feed (public https, a readable job format) and connects it; the next refresh brings its jobs in. */
export async function connectFeed(_: FeedResult | null, form: FormData): Promise<FeedResult> {
  const c = await company();
  if ("error" in c) return { ok: false, message: c.error! };
  const res = await connectFeedAs(c.db, c.viewer, String(form.get("url") ?? ""));
  if (res.ok) revalidatePath("/hire");
  return res;
}

/** Disconnects a feed and closes the jobs that came from it. */
export async function removeFeed(id: string): Promise<HireResult> {
  const c = await company();
  if ("error" in c) return { ok: false, message: c.error! };
  const res = await removeFeedAs(c.db, c.viewer, id);
  if (res.ok) {
    updateTag("jobs");
    updateTag("job-page");
    revalidatePath("/hire");
  }
  return res;
}

export async function addApplicantEvent(appId: string, kind: "note" | "message", body: string): Promise<HireResult> {
  const c = await company();
  if ("error" in c) return { ok: false, message: c.error! };
  const res = await addApplicantEventAs(c.db, c.viewer, appId, kind, body);
  if (res.ok) revalidatePath(`/hire/applications/${appId}`);
  return res;
}
