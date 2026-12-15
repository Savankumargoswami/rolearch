import type { NextRequest } from "next/server";
import { getJob } from "@/data/db";
import { appUser, json, preflight, unauthorized } from "@/lib/app-api";

export const OPTIONS = preflight;

// GET /api/app/jobs/{id} — one open job with its description, for the app's job screen.
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  if (!(await appUser(request))) return unauthorized();
  const job = await getJob((await params).id);
  if (!job) return json({ job: null });
  // The job page on the same site that answered (rolearch.com in the store app; the staging copy when testing), so the
  // link always opens a job that exists there.
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "www.rolearch.com";
  const proto = request.headers.get("x-forwarded-proto") ?? (host.startsWith("localhost") || /^\d/.test(host) ? "http" : "https");
  return json({ job, url: `${proto}://${host}/jobs/${encodeURIComponent(job.id)}` });
}
