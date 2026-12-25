import { NextResponse } from "next/server";
import { loadAgent, loadPicks } from "@/lib/agent";
import { agentSummary } from "@/lib/agent-followups";
import { loadInbox } from "@/lib/apply-inbox";
import { siteHistory } from "@/lib/apply-support";
import { pilotStatus } from "@/lib/autopilot";
import { loadCloud } from "@/lib/cloud-apply";
import { accountFor } from "@/lib/profile";
import { websiteWho } from "@/lib/resume-tools";

// GET /agent/data: the signed-in member's agent, picks, application summary, cloud applications and Apply Inbox, for the /agent page to refresh after a run.
// ?only=progress: just the jobs and their applications, for the live progress list, which asks every few seconds.
export async function GET(req: Request) {
  const who = await websiteWho();
  if (!who) return NextResponse.json({ error: "signed_out" }, { status: 401 });
  if (new URL(req.url).searchParams.get("only") === "progress") {
    const [picks, cloud, history] = await Promise.all([loadPicks(who.db, who.id), loadCloud(who.db, who.id), siteHistory()]);
    return NextResponse.json({ picks, cloud, history }, { headers: { "Cache-Control": "no-store" } });
  }
  const [agent, picks, summary, cloud, history] = await Promise.all([loadAgent(who.db, who.id), loadPicks(who.db, who.id), agentSummary(who.db, who.id), loadCloud(who.db, who.id), siteHistory()]);
  const pilot = agent ? await pilotStatus(who.db, who.id, agent.answers.autopilot.perDay).catch(() => null) : null;
  const inbox = agent ? await accountFor(who.db, who.id, who.email).then((a) => loadInbox(who.db, who.id, a.profile.full_name)).catch(() => null) : null;
  return NextResponse.json({ agent, picks, summary, cloud, pilot, inbox, history }, { headers: { "Cache-Control": "no-store" } });
}
