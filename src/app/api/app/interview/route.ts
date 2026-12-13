import type { NextRequest } from "next/server";
import { getJob } from "@/data/db";
import { t, type MessageKey } from "@/i18n";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { prepQuestionsAs } from "@/lib/interview-core";
import { accountFor } from "@/lib/profile";

export const OPTIONS = preflight;

const ORDER = ["interviewing", "screen", "offer", "applied", "ready", "saved"];

// GET /api/app/interview — the member's tracked jobs to practise for (interviews first), as on rolearch.com/interview.
export async function GET(request: NextRequest) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const { data } = await me.db.from("tracked_jobs").select("job_id,title,company,status").eq("user_id", me.id).in("status", ORDER).order("updated_at", { ascending: false }).limit(30);
  const jobs = (data ?? [])
    .filter((j) => !String(j.job_id).startsWith("ext-") && !String(j.job_id).startsWith("pasted-"))
    .sort((a, b) => ORDER.indexOf(a.status) - ORDER.indexOf(b.status))
    .map((j) => ({ jobId: j.job_id as string, title: j.title as string, company: j.company as string, statusLabel: t(`tracker.s_${j.status}` as MessageKey) }));
  return json({ jobs });
}

// POST /api/app/interview {jobId} — practice questions for one job, from its description and the member's profile.
export async function POST(request: NextRequest) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const body = (await request.json().catch(() => null)) as { jobId?: string } | null;
  const jobId = String(body?.jobId ?? "").slice(0, 100);
  const job = jobId ? await getJob(jobId) : null;
  if (!job) return json({ ok: false, message: t("interview.errJob") }, 400);
  const r = await prepQuestionsAs(await accountFor(me.db, me.id, me.email), jobId, me.db);
  if (!r.ok) return json(r, 400);
  return json({ ...r, job: { title: job.title, company: job.company }, kinds: Object.fromEntries(["behavioral", "technical", "role", "gap"].map((k) => [k, t(`interview.kind_${k}` as MessageKey)])) });
}
