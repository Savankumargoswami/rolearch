import type { NextRequest } from "next/server";
import { getJob, getJobText } from "@/data/db";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { jobFit } from "@/lib/fit-list";
import { accountFor } from "@/lib/profile";

export const OPTIONS = preflight;

// GET /api/app/fit/{jobId} — the member's fit report for one job (the same report as the job page on the website).
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const job = await getJob((await params).id);
  if (!job) return json({ fit: null, reason: "closed" });
  const viewer = await accountFor(auth.db, auth.id, auth.email);
  const r = viewer.profile.resume;
  if (r.experience.length + r.skills.length === 0) return json({ fit: null, reason: "no_profile" });
  try {
    const description = await getJobText(job.id);
    return json({ fit: await jobFit(auth.db, auth.id, viewer.profile, job, description) });
  } catch (e) {
    console.error("[app] fit failed:", e instanceof Error ? e.message : e);
    return json({ fit: null, reason: "unavailable" });
  }
}
