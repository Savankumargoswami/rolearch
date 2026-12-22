import { createClient as createServiceClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { agentAllowed, loadAgent } from "@/lib/agent";
import { aboutFor, draftFollowUp, dueFollowUps, markReminded, type DueRow } from "@/lib/agent-followups";
import { SITE, sendMail } from "@/lib/blog";
import { once } from "@/lib/job-runs";
import { pushTo } from "@/lib/messaging";
import type { Who } from "@/lib/resume-tools";
import { supabaseUrl } from "@/lib/supabase/server";

// Vercel Cron calls this once a day (vercel.json) with "Authorization: Bearer $CRON_SECRET". Auto Apply step 5: for each
// application the agent sent (or the member sent with the extension) that is still at "applied" on its follow-up date
// (a week after it went out, db/072), it drafts a short follow-up note and sends the member one email and one phone
// alert listing them. Nothing is sent to employers: the member copies the note and sends it. Members turn it off with
// "Remind me to follow up" in their agent setup. Each follow-up date is reminded about once.

export const maxDuration = 300;

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
type Item = { title: string; company: string; draft: string };

function mail(to: string, first: string, items: Item[]) {
  const n = items.length;
  const rows = items
    .map(
      (i) => `<li style="margin:0 0 16px"><strong>${esc(i.title)}</strong> <span style="color:#666">· ${esc(i.company)}</span>${
        i.draft ? `<div style="margin-top:6px;padding:10px 12px;background:#f6f3ee;border-radius:8px;white-space:pre-wrap;font-size:14px;line-height:1.5">${esc(i.draft)}</div>` : ""
      }</li>`,
    )
    .join("");
  const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111;max-width:560px">
<p style="font-size:17px">Hi${first ? ` ${esc(first)}` : ""}, ${n === 1 ? "one application has" : `${n} applications have`} had no reply for a week. A short follow-up often gets an application looked at.</p>
<p style="color:#444">Auto Apply wrote ${n === 1 ? "a note" : "notes"} you can send. Check ${n === 1 ? "it" : "them"}, then send from your own email or the employer's site.</p>
<ul style="padding-left:18px">${rows}</ul>
<p><a href="${SITE}/agent" style="display:inline-block;background:#0e1f2f;color:#fff;padding:10px 16px;border-radius:999px;text-decoration:none;font-weight:600">Open Auto Apply</a></p>
<p style="color:#888;font-size:12px">You get this because "Remind me to follow up" is on in Auto Apply. Turn it off in <a href="${SITE}/agent" style="color:#888">Auto Apply setup</a>.</p></div>`;
  return { to, subject: n === 1 ? `Time to follow up: ${items[0].title} at ${items[0].company}` : `Time to follow up on ${n} applications`, html };
}

async function run() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl || !key) return NextResponse.json({ error: "not configured" }, { status: 500 });
  const db = createServiceClient(supabaseUrl, key, { auth: { persistSession: false } }) as unknown as Who["db"];
  const due = await dueFollowUps(db, 500);
  const byUser = new Map<string, DueRow[]>();
  for (const r of due) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r]);
  const started = Date.now();
  let members = 0;
  let drafted = 0;
  const mails: { to: string; subject: string; html: string }[] = [];
  for (const [userId, rows] of byUser) {
    if (Date.now() - started > 220_000) break; // the rest tomorrow
    const agent = await loadAgent(db, userId);
    // Off, or no longer on a plan with the agent: mark them reminded so they don't pile up, send nothing.
    const quiet = !agent || !agent.answers.reminders || !(await agentAllowed(userId, db)).ok;
    const items: Item[] = [];
    for (const r of rows.slice(0, 10)) {
      if (!quiet) {
        const about = await aboutFor(db, userId, r.job_id);
        if (about) {
          const draft = items.length < 5 ? await draftFollowUp(db, userId, r.job_id, about) : "";
          if (draft) drafted++;
          items.push({ title: about.title, company: about.company, draft });
        }
      }
      await markReminded(db, r);
    }
    if (quiet || !items.length) continue;
    members++;
    const { data: u } = await db.auth.admin.getUserById(userId);
    const first = String((u?.user?.user_metadata as { full_name?: string } | undefined)?.full_name ?? "").split(/\s+/)[0] ?? "";
    if (u?.user?.email) mails.push(mail(u.user.email, first, items));
    await pushTo(userId, {
      title: items.length === 1 ? `Follow up on ${items[0].title}` : `${items.length} applications to follow up`,
      body: "No reply after a week. Auto Apply wrote a short note you can send.",
      url: "/agent",
      tag: "agent-followup",
    });
  }
  const sent = mails.length ? await sendMail(mails) : { sent: 0, errors: [] as string[] };
  return NextResponse.json({ ok: true, due: due.length, members, drafted, emailed: sent.sent, errors: sent.errors.slice(0, 3) });
}

// At most once per day: Vercel Schedules can deliver a run twice (lib/job-runs.ts).
export function GET(request: NextRequest) {
  return once("agent-followups", "day", request, async () => {
    try {
      return await run();
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 502 });
    }
  });
}
