import { createClient as createServiceClient } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { agentAllowed, runAgent, type Tier } from "@/lib/agent";
import { once } from "@/lib/job-runs";
import { expoPush } from "@/lib/messaging";
import type { Who } from "@/lib/resume-tools";
import { supabaseUrl } from "@/lib/supabase/server";

// Vercel Cron calls this once a day (vercel.json) with "Authorization: Bearer $CRON_SECRET". For each member whose job
// agent is on (db/069), it ranks new jobs against their profile and lists them for review (lib/agent.ts runAgent),
// then tells their phone how many it found. It never applies: members approve each job first.

export const maxDuration = 300;

async function run() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const p_secret = process.env.POST_REVIEW_SECRET;
  if (!supabaseUrl || !key) return NextResponse.json({ error: "not configured" }, { status: 500 });
  const db = createServiceClient(supabaseUrl, key, { auth: { persistSession: false } }) as unknown as Who["db"];
  const { data } = await db.from("agent_profiles").select("user_id").eq("active", true).limit(2000);
  const users = (data ?? []).map((r) => String((r as { user_id: string }).user_id));
  const started = Date.now();
  let ran = 0;
  let found = 0;
  const pushes: { to: string; title: string; body: string; url: string; tag: string; channel: "jobs" }[] = [];
  for (const id of users) {
    if (Date.now() - started > 240_000) break; // the rest run tomorrow
    if (!(await agentAllowed(id, db)).ok) continue;
    const r = await runAgent(db, id, "").catch((e) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) }));
    ran++;
    if (!r.ok) continue;
    const n = (Object.values(r.added) as number[]).reduce((a, b) => a + b, 0);
    found += n;
    if (!n || !p_secret) continue;
    // Autopilot members aren't asked to review: autopilot picks for them and tells them when there's something to approve.
    const { data: prof } = await db.from("agent_profiles").select("answers").eq("user_id", id).maybeSingle();
    if ((prof?.answers as { autopilot?: { on?: boolean } } | null)?.autopilot?.on === true) continue;
    const strong = r.added["strong" as Tier];
    const { data: tokens } = await db.rpc("app_push_targets", { p_secret, p_user: id });
    for (const t of (tokens ?? []) as { token: string }[]) {
      pushes.push({
        to: t.token,
        title: `Auto Apply found ${n} new ${n === 1 ? "job" : "jobs"}`,
        body: strong ? `${strong} strong ${strong === 1 ? "match" : "matches"}. Approve the ones you want and it does the rest.` : "Review them and approve the ones you want.",
        url: "/agent",
        tag: "agent",
        channel: "jobs",
      });
    }
  }
  const sent = pushes.length ? await expoPush(pushes).catch(() => ({ sent: 0, gone: 0 })) : { sent: 0, gone: 0 };
  return NextResponse.json({ ok: true, agents: users.length, ran, found, pushed: sent.sent });
}

// At most once per day: Vercel Schedules can deliver a run twice (lib/job-runs.ts).
export function GET(request: NextRequest) {
  return once("agent-run", "day", request, async () => {
    try {
      return await run();
    } catch (e) {
      return NextResponse.json({ error: (e as Error).message }, { status: 502 });
    }
  });
}
