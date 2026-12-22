import { NextResponse, type NextRequest } from "next/server";
import { addShot, cloudRunFor, cloudSent } from "@/lib/cloud-apply";
import { loadAgent } from "@/lib/agent";
import { lookAt } from "@/lib/apply-look";
import { answerQuestions, cleanQuestions } from "@/lib/extension-answers";
import { fillDataFor } from "@/lib/extension-fill";
import { allow } from "@/lib/rate-limit";

// POST /api/cloud-apply/worker, called only by Rolearch's cloud-apply worker (worker/rolearch_worker/cloud_apply.py)
// with "Authorization: Bearer <application id>.<run key>" (lib/cloud-apply.ts cloudRunFor). The key works for one
// application, only while the worker is filling or sending it.
//   { action: "fill", url }            -> what to put in the form (the same data the browser extension gets)
//   { action: "answer", url, title, questions } -> answers for the form's other questions (only while filling)
//   { action: "look", url, title, jpeg, elements, history, left, text } -> what this page is and the next step (lib/apply-look.ts)
//   { action: "shot", jpeg }           -> keep a picture of the filled form (base64 JPEG)
//   { action: "sent" }                 -> the employer confirmed it: mark the job applied (only while sending)

export const maxDuration = 60;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: NextRequest) {
  const run = await cloudRunFor(request.headers.get("authorization"));
  if (!run) return json({ ok: false, message: "unauthorized" }, 401);
  const body = (await request.json().catch(() => null)) as { action?: unknown; url?: unknown; title?: unknown; questions?: unknown; jpeg?: unknown; elements?: unknown; history?: unknown; left?: unknown; text?: unknown } | null;
  const action = body?.action;
  if (action !== "shot" && action !== "sent" && !(await allow(run.userId, "cloud", run.db))) return json({ ok: false, message: "Too many forms in an hour." }, 429);
  const url = typeof body?.url === "string" ? body.url.slice(0, 2000) : "";
  if (action === "fill") return json(await fillDataFor(run.db, run.userId, run.email, url, run.pickId));
  if (action === "answer") {
    if (run.status !== "filling") return json({ ok: false, message: "Answers are only given while filling." }, 409);
    return json(await answerQuestions(run.db, run.userId, run.email, { questions: cleanQuestions(body?.questions), pageUrl: url, pageTitle: typeof body?.title === "string" ? body.title : "", pickId: run.pickId }));
  }
  if (action === "look") {
    const agent = await loadAgent(run.db, run.userId);
    const str = (v: unknown) => (typeof v === "string" ? v : "");
    const details = { location: agent?.location ?? "", street: agent?.answers.street ?? "", postalCode: agent?.answers.postalCode ?? "", phone: agent?.phone ?? "", linkedin: agent?.linkedin ?? "", authorizedToWorkInUS: agent?.workAuth ?? "", needsSponsorship: agent?.sponsorship ?? "", earliestStart: agent?.startDate ?? "", salaryExpectation: agent?.answers.salary ?? "" };
    return json(await lookAt({ url, title: str(body?.title), jpeg: str(body?.jpeg), elements: body?.elements, history: body?.history, left: body?.left, text: str(body?.text) }, details));
  }
  if (action === "shot") return json(await addShot(run, typeof body?.jpeg === "string" ? body.jpeg : ""));
  if (action === "sent") {
    if (run.status !== "submitting") return json({ ok: false, message: "Only after sending." }, 409);
    return json(await cloudSent(run));
  }
  return json({ ok: false, message: "Unknown action." }, 400);
}
