import type { NextRequest } from "next/server";
import { agentAllowed, cleanSetup, decide, loadAgent, loadPicks, markApplied, preparePick, runAgent, saveAgent, saveAutopilot } from "@/lib/agent";
import { agentSummary, followUp } from "@/lib/agent-followups";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { pilotStatus } from "@/lib/autopilot";
import { approveCloud, cancelCloud, loadCloud, queueCloud, saveCloudAnswers } from "@/lib/cloud-apply";
import { accountFor } from "@/lib/profile";

export const OPTIONS = preflight;
// Preparing one job tailors a resume and writes a cover letter: up to a minute or so.
export const maxDuration = 150;

// GET  /api/app/agent  -> the member's agent setup, its picks, and whether their profile is ready
// POST /api/app/agent  {action}:
//   save {setup}            the screening answers and "submit for me" consent
//   run                     look for new jobs now (also runs daily)
//   decide {ids, to}        approve, skip, or put back
//   prepare {id}            tailor + cover letter for one approved job, and submit it if it's posted on Rolearch
//   applied {id}            the member applied on the employer's site
//   followup {job, do}      a due follow-up: do = "draft" (write the note), "done" (I followed up), "snooze" (3 days)
//   autopilot {autopilot}   autopilot on/off and settings (lib/autopilot.ts)
//   cloud-queue {ids}       fill these prepared applications on Rolearch's server (db/075)
//   cloud-answers {id, edits}  change answers on a filled application
//   cloud-approve {ids}     send these filled applications (only now, only these)
//   cloud-cancel {id}       don't send this one
export async function GET(request: NextRequest) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const [agent, picks, viewer, allowed, summary, cloud] = await Promise.all([
    loadAgent(me.db, me.id),
    loadPicks(me.db, me.id),
    accountFor(me.db, me.id, me.email),
    agentAllowed(me.id, me.db),
    agentSummary(me.db, me.id),
    loadCloud(me.db, me.id).catch(() => []),
  ]);
  const pilot = agent ? await pilotStatus(me.db, me.id, agent.answers.autopilot.perDay).catch(() => null) : null;
  const p = viewer.profile;
  return json({
    agent,
    picks,
    summary,
    cloud,
    pilot,
    allowed: allowed.ok ? null : allowed.message,
    profileReady: p.resume.experience.length + p.resume.skills.length > 0,
    defaults: { name: p.full_name, location: p.location, linkedin: p.links.find((l) => /linkedin/i.test(l.url))?.url ?? "" },
  });
}

export async function POST(request: NextRequest) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const body = (await request.json().catch(() => ({}))) as { action?: string; setup?: Record<string, unknown>; ids?: string[]; to?: string; id?: string; job?: string; do?: string; autopilot?: Record<string, unknown>; edits?: unknown };
  const allowed = await agentAllowed(me.id, me.db);
  const free = ["save", "cloud-cancel", "cloud-answers"].includes(String(body.action)) || (body.action === "autopilot" && body.autopilot?.on !== true);
  if (!allowed.ok && !free) return json(allowed);
  const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
  try {
    switch (body.action) {
      case "save": {
        const c = cleanSetup(body.setup ?? {});
        if (!c.ok) return json(c);
        return json(await saveAgent(me.db, me.id, c.setup, await loadAgent(me.db, me.id), body.setup?.answers !== undefined));
      }
      case "run":
        return json(await runAgent(me.db, me.id, me.email));
      case "decide": {
        const to = body.to === "approved" || body.to === "skipped" ? body.to : "new";
        return json(await decide(me.db, me.id, Array.isArray(body.ids) ? body.ids.map(String) : [], to));
      }
      case "prepare":
        return json(await preparePick(me, String(body.id ?? "")));
      case "applied":
        return json(await markApplied(me.db, me.id, String(body.id ?? "")));
      case "followup":
        return json(await followUp(me.db, me.id, String(body.job ?? ""), body.do));
      case "autopilot":
        return json(await saveAutopilot(me.db, me.id, body.autopilot ?? {}));
      case "cloud-queue":
        return json(await queueCloud(me.db, me.id, ids));
      case "cloud-answers":
        return json(await saveCloudAnswers(me.db, me.id, String(body.id ?? ""), Array.isArray(body.edits) ? (body.edits as { index: number; value: string; values?: string[] }[]) : []));
      case "cloud-approve":
        return json(await approveCloud(me.id, ids));
      case "cloud-cancel":
        return json(await cancelCloud(me.id, String(body.id ?? "")));
      default:
        return json({ ok: false, message: "Unknown action." }, 400);
    }
  } catch (e) {
    console.error("[app agent] failed:", e instanceof Error ? (e.stack ?? e.message) : e);
    return json({ ok: false, message: "Something went wrong. Try again." });
  }
}
