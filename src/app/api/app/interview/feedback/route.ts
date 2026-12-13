import type { NextRequest } from "next/server";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { prepFeedbackAs } from "@/lib/interview-core";
import { accountFor } from "@/lib/profile";

export const OPTIONS = preflight;

// POST /api/app/interview/feedback {jobId, question, answer} — feedback on one practice answer.
export async function POST(request: NextRequest) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const b = (await request.json().catch(() => null)) as { jobId?: string; question?: string; answer?: string } | null;
  const r = await prepFeedbackAs(await accountFor(me.db, me.id, me.email), String(b?.jobId ?? ""), String(b?.question ?? ""), String(b?.answer ?? ""), me.db);
  return json(r, r.ok ? 200 : 400);
}
