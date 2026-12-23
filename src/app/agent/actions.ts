"use server";

import { agentAllowed, cleanSetup, decide, loadAgent, markApplied, runAgent, saveAgent, saveAutopilot, startPreparing, type AgentSetup, type Autopilot, type Pick } from "@/lib/agent";
import { followUp } from "@/lib/agent-followups";
import { prepareNow } from "@/lib/autopilot";
import { approveCloud, cancelCloud, queueCloud, saveCloudAnswers, type CloudAnswer } from "@/lib/cloud-apply";
import { markMailRead, revealPassword, saveInboxSettings } from "@/lib/apply-inbox";
import { disconnectExtension, newExtensionKey } from "@/lib/extension-fill";
import { allow } from "@/lib/rate-limit";
import { websiteWho } from "@/lib/resume-tools";

type Result = { ok: true } | { ok: false; message: string };
const signedOut = { ok: false as const, message: "Sign in again to use Auto Apply." };

export async function saveSetup(raw: Partial<Record<keyof AgentSetup, unknown>>): Promise<Result> {
  const who = await websiteWho();
  if (!who) return signedOut;
  const c = cleanSetup(raw);
  if (!c.ok) return c;
  return saveAgent(who.db, who.id, c.setup, await loadAgent(who.db, who.id), raw.answers !== undefined);
}

/** Autopilot on or off, and how it works (lib/autopilot.ts). */
export async function saveAutopilotAction(raw: Partial<Autopilot>): Promise<{ ok: true; autopilot: Autopilot } | { ok: false; message: string }> {
  const who = await websiteWho();
  if (!who) return signedOut;
  if (raw?.on) {
    const allowed = await agentAllowed(who.id, who.db);
    if (!allowed.ok) return allowed;
  }
  return saveAutopilot(who.db, who.id, raw);
}

export async function runNow(): Promise<{ ok: true; added: Record<string, number> } | { ok: false; message: string }> {
  const who = await websiteWho();
  if (!who) return signedOut;
  const allowed = await agentAllowed(who.id, who.db);
  if (!allowed.ok) return allowed;
  return runAgent(who.db, who.id, who.email);
}

export async function decidePicks(ids: string[], to: "approved" | "skipped" | "new"): Promise<Result> {
  const who = await websiteWho();
  if (!who) return signedOut;
  return decide(who.db, who.id, ids.map(String), to === "approved" || to === "skipped" ? to : "new");
}

/** "Prepare" pressed: the background carries on with every approved job if the page is closed. */
export async function startPreparingAction(): Promise<Result> {
  const who = await websiteWho();
  if (!who) return signedOut;
  const allowed = await agentAllowed(who.id, who.db);
  if (!allowed.ok) return allowed;
  await startPreparing(who.db, who.id);
  return { ok: true };
}

export async function prepareOne(id: string): Promise<{ ok: true; pick: Pick } | { ok: false; message: string; limit?: boolean }> {
  const who = await websiteWho();
  if (!who) return signedOut;
  const allowed = await agentAllowed(who.id, who.db);
  if (!allowed.ok) return allowed;
  return prepareNow(who, String(id));
}

export async function appliedThere(id: string): Promise<Result> {
  const who = await websiteWho();
  if (!who) return signedOut;
  return markApplied(who.db, who.id, String(id));
}

/** A due follow-up: write the note, "I followed up", or remind again in 3 days. */
export async function followUpAction(job: string, action: "draft" | "done" | "snooze"): Promise<{ ok: true; draft?: string } | { ok: false; message: string }> {
  const who = await websiteWho();
  if (!who) return signedOut;
  return followUp(who.db, who.id, String(job), action);
}

/** A key for the browser extension (shown once, handed to the extension on this page). */
export async function connectExtension(): Promise<{ ok: true; key: string } | { ok: false; message: string }> {
  const who = await websiteWho();
  if (!who) return signedOut;
  return newExtensionKey(who.db, who.id);
}

export async function disconnectExtensionAction(): Promise<Result> {
  const who = await websiteWho();
  if (!who) return signedOut;
  return disconnectExtension(who.db, who.id);
}

// ---- Cloud apply (db/075): Rolearch's server fills the forms, the member checks and approves each one.

/** "Fill these for me": the server fills these prepared applications and stops before sending. */
export async function queueCloudAction(ids: string[]): Promise<{ ok: true; queued: number; skipped: number } | { ok: false; message: string }> {
  const who = await websiteWho();
  if (!who) return signedOut;
  const allowed = await agentAllowed(who.id, who.db);
  if (!allowed.ok) return allowed;
  return queueCloud(who.db, who.id, ids.map(String));
}

/** The member changed or gave answers on a filled application. */
export async function saveCloudAnswersAction(id: string, edits: { index: number; value: string; values?: string[] }[]): Promise<{ ok: true; answers: CloudAnswer[]; goesOn: boolean } | { ok: false; message: string }> {
  const who = await websiteWho();
  if (!who) return signedOut;
  return saveCloudAnswers(who.db, who.id, String(id), Array.isArray(edits) ? edits : []);
}

/** "Approve & send": only these, only now. */
export async function approveCloudAction(ids: string[]): Promise<{ ok: true; approved: number; waiting: number } | { ok: false; message: string }> {
  const who = await websiteWho();
  if (!who) return signedOut;
  const allowed = await agentAllowed(who.id, who.db);
  if (!allowed.ok) return allowed;
  return approveCloud(who.id, ids.map(String));
}

export async function cancelCloudAction(id: string): Promise<Result> {
  const who = await websiteWho();
  if (!who) return signedOut;
  return cancelCloud(who.id, String(id));
}

// ---- Apply Inbox (db/076): the member's private address, employer accounts made for them, and their mail.

export async function saveInboxAction(s: { useForApplications?: boolean; accounts?: boolean; notify?: boolean }): Promise<Result> {
  const who = await websiteWho();
  if (!who) return signedOut;
  return saveInboxSettings(who.id, { useForApplications: s?.useForApplications, accounts: s?.accounts, notify: s?.notify });
}

export async function readMailAction(id: string): Promise<Result> {
  const who = await websiteWho();
  if (!who) return signedOut;
  return markMailRead(who.id, String(id));
}

/** Show the password Auto Apply made for one of the member's employer accounts. */
export async function revealPasswordAction(id: string): Promise<{ ok: true; password: string } | { ok: false; message: string }> {
  const who = await websiteWho();
  if (!who) return signedOut;
  if (!(await allow(who.id, "reveal", who.db))) return { ok: false, message: "That’s a lot of passwords in an hour. Try again later." };
  return revealPassword(who.id, String(id));
}
