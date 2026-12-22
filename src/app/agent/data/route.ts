import { NextResponse } from "next/server";
import { loadAgent, loadPicks } from "@/lib/agent";
import { agentSummary } from "@/lib/agent-followups";
import { loadInbox } from "@/lib/apply-inbox";
import { pilotStatus } from "@/lib/autopilot";
import { loadCloud } from "@/lib/cloud-apply";
import { accountFor } from "@/lib/profile";
import { websiteWho } from "@/lib/resume-tools";

// GET /agent/data: the signed-in member's agent, picks, application summary, cloud applications and Apply Inbox, for the /agent page to refresh after a run.
export async function GET() {
  const who = await websiteWho();
  if (!who) return NextResponse.json({ error: "signed_out" }, { status: 401 });
  const [agent, picks, summary, cloud] = await Promise.all([loadAgent(who.db, who.id), loadPicks(who.db, who.id), agentSummary(who.db, who.id), loadCloud(who.db, who.id)]);
  const pilot = agent ? await pilotStatus(who.db, who.id, agent.answers.autopilot.perDay).catch(() => null) : null;
  const inbox = agent ? await accountFor(who.db, who.id, who.email).then((a) => loadInbox(who.db, who.id, a.profile.full_name)).catch(() => null) : null;
  return NextResponse.json({ agent, picks, summary, cloud, pilot, inbox }, { headers: { "Cache-Control": "no-store" } });
}
