import type { NextRequest } from "next/server";
import { getJob } from "@/data/db";
import { appUser, json, preflight, unauthorized } from "@/lib/app-api";

export const OPTIONS = preflight;

// GET /api/app/jobs/{id} — one open job with its description, for the app's job screen.
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await appUser(request))) return unauthorized();
  const job = await getJob((await params).id);
  if (!job) return json({ job: null });
  return json({ job, url: `https://www.rolearch.com/jobs/${encodeURIComponent(job.id)}` });
}
