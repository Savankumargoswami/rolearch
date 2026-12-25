import { Bot } from "lucide-react";
import type { Metadata } from "next";
import { Suspense } from "react";
import { agentAllowed, loadAgent, loadPicks } from "@/lib/agent";
import { agentSummary } from "@/lib/agent-followups";
import { loadInbox } from "@/lib/apply-inbox";
import { pilotStatus } from "@/lib/autopilot";
import { siteHistory } from "@/lib/apply-support";
import { loadCloud } from "@/lib/cloud-apply";
import { extensionConnected } from "@/lib/extension-fill";
import { requireMember } from "@/lib/require-member";
import { createClient } from "@/lib/supabase/server";
import { AgentView } from "./agent-view";

export const metadata: Metadata = { title: "Auto Apply", robots: { index: false } };

export default function AgentPage() {
  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
      <p className="flex items-center gap-1.5 text-xs font-semibold tracking-[0.14em] text-muted uppercase">
        <Bot aria-hidden="true" className="size-4" />
        Auto Apply
      </p>
      <h1 className="mt-1 font-display text-3xl font-semibold tracking-[-0.025em] text-balance sm:text-4xl">
        Auto Apply finds the jobs. <em className="font-normal text-signal-ink">You say yes.</em>
      </h1>
      <p className="mt-2 max-w-[64ch] text-muted">
        It writes your resume and cover letter for each job, fills in the employer’s form, and sends it where the employer allows that. The rest come back to you, ready to finish.
      </p>
      <Suspense fallback={<div className="mt-8 h-96 animate-pulse rounded-3xl bg-ink-soft" aria-hidden="true" />}>
        <Agent />
      </Suspense>
    </div>
  );
}

async function Agent() {
  const viewer = await requireMember("/agent");
  const db = await createClient();
  const [agent, picks, allowed, connected, summary, cloud, history] = await Promise.all([loadAgent(db, viewer.id), loadPicks(db, viewer.id), agentAllowed(viewer.id, db), extensionConnected(db, viewer.id), agentSummary(db, viewer.id), loadCloud(db, viewer.id).catch(() => []), siteHistory()]);
  const [pilot, inbox] = agent ? await Promise.all([pilotStatus(db, viewer.id, agent.answers.autopilot.perDay).catch(() => null), loadInbox(db, viewer.id, viewer.profile.full_name).catch(() => null)]) : [null, null];
  const p = viewer.profile;
  return (
    <AgentView
      initialAgent={agent}
      initialPicks={picks}
      initialSummary={summary}
      initialCloud={cloud}
      initialHistory={history}
      initialPilot={pilot}
      initialInbox={inbox}
      blocked={allowed.ok ? null : allowed.message}
      extensionOn={connected}
      profileReady={p.resume.experience.length + p.resume.skills.length > 0}
      defaults={{ location: p.location, linkedin: p.links.find((l) => /linkedin/i.test(l.url))?.url ?? "" }}
    />
  );
}
