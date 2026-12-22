import { NextResponse, type NextRequest } from "next/server";
import { answerQuestions, cleanQuestions } from "@/lib/extension-answers";
import { learnAnswer } from "@/lib/agent";
import { fillDataFor, sentFromExtension, whoForKey } from "@/lib/extension-fill";
import { allow } from "@/lib/rate-limit";

// POST /api/extension/fill, called by the Rolearch browser extension with "Authorization: Bearer <extension key>"
// (made on /agent, db/070).
//   { action: "fill", url, pick? }  -> what to put in the application form on that page (lib/extension-fill.ts)
//   { action: "answer", url, title, pick?, questions }
//                                   -> answers for the other questions on the form (lib/extension-answers.ts)
//   { action: "sent", pick }        -> the member pressed "I sent it": the agent job is marked applied
//   { action: "learn", question, answer } -> remember the member's own answer to a form question, for later forms
// The page address is sent in the body, not the URL, so it stays out of request logs.

export const maxDuration = 60;
const no = (message: string, status: number) => NextResponse.json({ ok: false, message }, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: NextRequest) {
  const who = await whoForKey(request.headers.get("authorization"));
  if (!who) return no("Connect the extension to your Rolearch account again on rolearch.com/agent.", 401);
  const body = (await request.json().catch(() => null)) as { action?: unknown; url?: unknown; pick?: unknown; title?: unknown; questions?: unknown; question?: unknown; answer?: unknown } | null;
  if (body?.action === "learn") {
    if (!(await allow(who.userId, "learn", who.db))) return no("Too many answers at once. Try again a little later.", 429);
    return NextResponse.json(await learnAnswer(who.db, who.userId, String(body.question ?? ""), String(body.answer ?? "")), { headers: { "Cache-Control": "no-store" } });
  }
  if (body?.action !== "sent" && !(await allow(who.userId, "fill", who.db))) return no("That’s a lot of forms in an hour. Try again a little later.", 429);
  const pick = typeof body?.pick === "string" ? body.pick.slice(0, 64) : "";
  if (body?.action === "sent") {
    if (!pick) return no("Which job was it?", 400);
    return NextResponse.json(await sentFromExtension(who.db, who.userId, pick, (body as { seen?: unknown }).seen === true));
  }
  const url = typeof body?.url === "string" ? body.url.slice(0, 2000) : "";
  if (body?.action === "answer") {
    const r = await answerQuestions(who.db, who.userId, who.email, { questions: cleanQuestions(body.questions), pageUrl: url, pageTitle: typeof body.title === "string" ? body.title : "", pickId: pick });
    return NextResponse.json(r, { headers: { "Cache-Control": "no-store" } });
  }
  const r = await fillDataFor(who.db, who.userId, who.email, url, pick);
  return NextResponse.json(r, { headers: { "Cache-Control": "no-store" } });
}
