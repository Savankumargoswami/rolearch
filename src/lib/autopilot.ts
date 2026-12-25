// Auto Apply in the background ("Pick and fill jobs for me"; called autopilot in the code): everything up to the member's approval happens in the background, with nothing open.
// A Vercel cron (/api/cron/agent-autopilot, every 15 minutes) calls autopilotTick:
//   1. look   members with autopilot on get a fresh job search when the last one is 20+ hours old (lib/agent.ts runAgent)
//   2. pick   it approves the best new matches it can finish by itself (jobs posted on Rolearch with "Submit for me" on,
//             or employer forms the cloud worker can fill) and, unless the member turned it off, jobs on other sites
//             (Workday, Oracle, company sites...) that they send with the browser extension; up to the day's number
//             (their setting, or the plan's month spread over the days left)
//   3. make   every approved job of theirs gets its tailored resume and cover letter (lib/agent.ts preparePick)
//   4. fill   prepared jobs go to the cloud apply queue (lib/cloud-apply.ts); the server fills the form and stops
// Then /api/cron/cloud-apply-notify tells them every few hours what's waiting, and only their "Approve & send" sends;
// unless they turned on automatic sending (autopilot.autoSend): then filled applications are sent by themselves, and
// within the same daily number. With their consent to employer accounts (lib/apply-inbox.ts) the server also does
// Workday and other employers' sites; what it can't finish there comes back to them.
import "server-only";
import { getJob } from "@/data/db";
import { agentAllowed, agentMonth, LEASE_MS, loadAgent, preparePick, runAgent, type AgentProfile, type Pick, type Tier } from "@/lib/agent";
import { accountsAllowed } from "@/lib/apply-inbox";
import { SUPPORT_ORDER, supportFor, type SiteHistory } from "@/lib/apply-site";
import { siteHistory } from "@/lib/apply-support";
import { queueCloud } from "@/lib/cloud-apply";
import { cloudReady, extensionReady, serverReady, WAITING_NOTE, WORKING_NOTE } from "@/lib/cloud-hosts";
import type { Who } from "@/lib/resume-tools";

type Db = Who["db"];
const HOUR = 3600_000;
/** Matches older than this aren't picked: the job may be gone. */
const FRESH_DAYS = 10;
/** How many jobs are prepared at once (each is a few AI calls, about a minute). */
const LANES = 4;

/** `pilot`: Auto Apply picks for them. Otherwise only the jobs they approved and pressed Prepare on are worked on. */
type Member = { id: string; email: string; agent: AgentProfile; accounts: boolean; pilot: boolean; history: SiteHistory };
export type TickReport = { members: number; searched: number; picked: number; prepared: number; queued: number; errors: string[] };

/** How many new applications autopilot may start today for this member. */
export async function dayRoom(db: Db, userId: string, perDay: number): Promise<{ room: number; target: number; monthLeft: number }> {
  const month = await agentMonth(db, userId);
  const monthLeft = Number.isFinite(month.limit) ? Math.max(0, month.limit - month.used) : Infinity;
  const daysLeft = Math.max(1, Math.ceil((month.reset.getTime() - Date.now()) / (24 * HOUR)));
  const spread = Number.isFinite(monthLeft) ? Math.ceil(monthLeft / daysLeft) : 10;
  const target = Math.min(perDay > 0 ? perDay : spread, 20);
  const since = new Date(Date.now() - 24 * HOUR).toISOString();
  const [{ count: made }, { count: waiting }] = await Promise.all([
    db.from("agent_picks").select("id", { count: "exact", head: true }).eq("user_id", userId).gte("prepared_at", since),
    db.from("agent_picks").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("status", "approved"),
  ]);
  const room = Math.max(0, Math.min(target - (made ?? 0) - (waiting ?? 0), Number.isFinite(monthLeft) ? monthLeft - (waiting ?? 0) : Infinity));
  return { room, target, monthLeft: Number.isFinite(monthLeft) ? monthLeft : -1 };
}

/** Where the member would apply ("" for a job posted on Rolearch), when autopilot can take it on: null otherwise. It
 *  takes jobs it can finish by itself and, if the member wants (on by default), jobs on other sites they finish with the
 *  extension. Chat-style applications that confirm by text message aren't taken: neither can fill those. */
async function finishable(p: { job_id: string; on_rolearch: boolean }, m: Member): Promise<string | null> {
  const agent = m.agent;
  if (p.on_rolearch) return agent.consentAt ? "" : null;
  const job = await getJob(p.job_id).catch(() => null);
  const url = job?.applyUrl || job?.jobUrl || "";
  return url && (serverSends(url, m) || (agent.answers.autopilot.workday && (extensionReady(url) || cloudReady(url)))) ? url : null;
}
/** Sent from the server (no extension needed) for this member: not on sites that asked for a person last time. */
const serverSends = (url: string, m: Member) => supportFor(url, m.history, serverReady(url, m.accounts)) !== "you" && serverReady(url, m.accounts);

/** Step 2 for one member: approve the best fresh matches it can finish, up to today's room. */
async function pickFor(db: Db, m: Member): Promise<number> {
  const ap = m.agent.answers.autopilot;
  const { room } = await dayRoom(db, m.id, ap.perDay);
  if (room <= 0) return 0;
  const tiers: Tier[] = ap.tiers === "strong" ? ["strong"] : ["strong", "maybe"];
  const { data } = await db
    .from("agent_picks")
    .select("id,job_id,on_rolearch,tier,score")
    .eq("user_id", m.id)
    .eq("status", "new")
    .in("tier", tiers)
    .gte("found_at", new Date(Date.now() - FRESH_DAYS * 24 * HOUR).toISOString())
    .order("score", { ascending: false })
    .limit(60);
  // The ones Rolearch can send by itself come first; then the better match, on a site it has sent on before.
  const found = await Promise.all(((data ?? []) as { id: string; job_id: string; on_rolearch: boolean; tier: Tier; score: number }[]).map(async (p) => ({ ...p, url: await finishable(p, m) })));
  const order = (p: { url: string | null; tier: Tier; score: number }) => {
    const s = p.url ? SUPPORT_ORDER[supportFor(p.url, m.history, serverSends(p.url, m)) ?? "new"] : 0;
    return (s === SUPPORT_ORDER.you ? 10_000 : 0) + (p.tier === "strong" ? 0 : 5_000) + s * 1_000 - p.score;
  };
  let picked = 0;
  for (const { url, ...p } of found.sort((a, b) => order(a) - order(b))) {
    if (picked >= room) break;
    if (url === null) continue; // left in the list for the member
    const { data: ok } = await db
      .from("agent_picks")
      // Dated back past the lease, so this same pass can prepare it (a job the member approves by hand waits the
      // lease out first, in case their open page is preparing it).
      .update({
        status: "approved",
        ...(url ? { apply_url: url.slice(0, 1000) } : {}),
        note: url && !serverSends(url, m) ? "Picked by Auto Apply. You send this one with the extension." : "Picked by Auto Apply.",
        updated_at: new Date(Date.now() - LEASE_MS - 1000).toISOString(),
      })
      .eq("user_id", m.id)
      .eq("id", p.id)
      .eq("status", "new")
      .select("id");
    if (ok?.length) picked++;
  }
  return picked;
}

/** Claims one approved job for preparing, so two runs never prepare the same one. */
async function lease(db: Db, userId: string, id: string): Promise<boolean> {
  const { data } = await db
    .from("agent_picks")
    .update({ updated_at: new Date().toISOString(), note: WORKING_NOTE })
    .eq("user_id", userId)
    .eq("id", id)
    .eq("status", "approved")
    .lt("updated_at", new Date(Date.now() - LEASE_MS).toISOString())
    .select("id");
  return Boolean(data?.length);
}

/** One job from the member's open page: prepared, then on to the server that fills the form, with no more clicks. */
export async function prepareNow(who: Who, id: string): Promise<Awaited<ReturnType<typeof preparePick>>> {
  const r = await preparePick(who, id);
  if (!r.ok || r.pick.status !== "ready") return r;
  const [agent, accounts] = await Promise.all([loadAgent(who.db, who.id), accountsAllowed(who.db, who.id).catch(() => false)]);
  const can = serverReady(r.pick.applyUrl, accounts);
  if (can && supportFor(r.pick.applyUrl, await siteHistory(), can) !== "you") {
    const ap = agent?.answers.autopilot;
    const q = await queueCloud(who.db, who.id, [r.pick.id], { auto: Boolean(ap?.on && ap.autoSend) }).catch(() => null);
    if (q && !q.ok) return { ok: true, pick: { ...r.pick, note: q.message } satisfies Pick };
  }
  return r;
}

/** Prepared jobs on forms the cloud worker can fill, not yet sent to it, go into its queue. `only`: just these. */
async function queueReady(db: Db, m: Member, only?: Set<string>): Promise<number> {
  const userId = m.id;
  const { data: ready } = await db.from("agent_picks").select("id,apply_url").eq("user_id", userId).eq("status", "ready").limit(100);
  const can = ((ready ?? []) as { id: string; apply_url: string }[]).filter((p) => serverSends(p.apply_url, m) && (!only || only.has(p.id)));
  if (!can.length) return 0;
  const { data: had } = await db.from("cloud_applies").select("pick_id").eq("user_id", userId).in("pick_id", can.map((p) => p.id));
  const known = new Set(((had ?? []) as { pick_id: string }[]).map((r) => r.pick_id));
  const todo = can.filter((p) => !known.has(p.id)).map((p) => p.id);
  if (!todo.length) return 0;
  const r = await queueCloud(db, userId, todo, { auto: m.pilot && m.agent.answers.autopilot.autoSend });
  return r.ok ? r.queued : 0;
}

/** One background pass over every member with autopilot on, or with jobs they asked to have prepared. `budgetMs` keeps it inside the function's time. */
export async function autopilotTick(db: Db, budgetMs: number): Promise<TickReport> {
  const start = Date.now();
  const left = () => budgetMs - (Date.now() - start);
  const report: TickReport = { members: 0, searched: 0, picked: 0, prepared: 0, queued: 0, errors: [] };
  const { data: rows } = await db.from("agent_profiles").select("user_id").eq("active", true).filter("answers->autopilot->>on", "eq", "true").limit(2000);
  const { data: asked } = await db.from("agent_picks").select("user_id").eq("status", "approved").in("note", [WAITING_NOTE, WORKING_NOTE]).limit(5000);
  const ids = new Set([...((rows ?? []) as { user_id: string }[]), ...((asked ?? []) as { user_id: string }[])].map((r) => String(r.user_id)));
  const members: Member[] = [];
  const history = await siteHistory();
  for (const id of ids) {
    if (left() < 60_000) break;
    if (!(await agentAllowed(id, db)).ok) continue;
    const agent = await loadAgent(db, id);
    if (!agent) continue;
    const pilot = agent.active && agent.answers.autopilot.on && agent.roles.length > 0;
    const { data: u } = await db.auth.admin.getUserById(id);
    // Sites that need an account or save drafts: only with the member's consent to employer accounts.
    const accounts = await accountsAllowed(db, id).catch(() => false);
    const m: Member = { id, email: u?.user?.email ?? "", agent, accounts, pilot, history };
    members.push(m);
    if (!pilot) continue; // nothing is searched or picked for them
    try {
      if (!agent.lastRunAt || Date.now() - Date.parse(agent.lastRunAt) > 20 * HOUR) {
        const r = await runAgent(db, id, m.email);
        if (r.ok) report.searched++;
      }
      report.picked += await pickFor(db, m);
    } catch (e) {
      report.errors.push(e instanceof Error ? e.message : String(e));
    }
  }
  report.members = members.length;

  // Every approved job of these members (theirs or autopilot's), oldest first, taking turns between members.
  const queues = await Promise.all(
    members.map(async (m) => {
      let q = db.from("agent_picks").select("id").eq("user_id", m.id).eq("status", "approved");
      if (!m.pilot) q = q.in("note", [WAITING_NOTE, WORKING_NOTE]);
      const { data } = await q.order("updated_at", { ascending: true }).limit(20);
      return ((data ?? []) as { id: string }[]).map((p) => ({ m, id: p.id }));
    }),
  );
  const work: { m: Member; id: string }[] = [];
  for (let i = 0; queues.some((q) => q[i]); i++) for (const q of queues) if (q[i]) work.push(q[i]);

  const limited = new Set<string>(); // members who hit a plan or hourly limit this pass
  const made = new Set<string>();
  const lane = async () => {
    while (work.length && left() > 75_000) {
      const { m, id } = work.shift()!;
      if (limited.has(m.id) || !(await lease(db, m.id, id))) continue;
      try {
        const r = await preparePick({ id: m.id, email: m.email, db, server: true }, id);
        if (!r.ok) {
          report.errors.push(r.message); // never silent: a job that can't be prepared shows in the server's log
          if (r.limit) limited.add(m.id);
          continue;
        }
        report.prepared++;
        made.add(id);
      } catch (e) {
        report.errors.push(e instanceof Error ? e.message : String(e));
      }
    }
  };
  await Promise.all(Array.from({ length: LANES }, lane));

  for (const m of members) {
    if (left() < 5_000) break;
    report.queued += await queueReady(db, m, m.pilot ? undefined : made).catch(() => 0);
  }
  report.errors = report.errors.slice(0, 5);
  return report;
}

export type PilotStatus = { target: number; startedToday: number; monthLeft: number; working: number; extensionReady: number };
/** For the member's page: today's number, how many it started in the last day, what's left this month (-1 = no
 *  limit), and how many are being prepared or filled right now. */
export async function pilotStatus(db: Db, userId: string, perDay: number): Promise<PilotStatus> {
  const since = new Date(Date.now() - 24 * HOUR).toISOString();
  const [{ target, monthLeft }, { count: made }, { count: approved }, { count: filling }, toSend] = await Promise.all([
    dayRoom(db, userId, perDay),
    db.from("agent_picks").select("id", { count: "exact", head: true }).eq("user_id", userId).gte("prepared_at", since),
    db.from("agent_picks").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("status", "approved"),
    db.from("cloud_applies").select("id", { count: "exact", head: true }).eq("user_id", userId).in("status", ["queued", "filling"]),
    extensionWaiting(db, userId).then((r) => r.length),
  ]);
  return { target, startedToday: (made ?? 0) + (approved ?? 0), monthLeft, working: (approved ?? 0) + (filling ?? 0), extensionReady: toSend };
}

/** Prepared jobs the member sends with the extension (Workday, Oracle, company sites...) and hasn't sent yet, newest
 *  first, optionally only those prepared since a time. */
export async function extensionWaiting(db: Db, userId: string, since?: string): Promise<{ id: string; title: string; company: string; applyUrl: string }[]> {
  let q = db.from("agent_picks").select("id,title,company,apply_url").eq("user_id", userId).eq("status", "ready").eq("on_rolearch", false);
  if (since) q = q.gt("prepared_at", since);
  const { data } = await q.order("prepared_at", { ascending: false }).limit(100);
  const rows = ((data ?? []) as { id: string; title: string; company: string; apply_url: string }[]).filter((p) => extensionReady(p.apply_url));
  // Not the ones Rolearch's server is doing (Workday with automatic sending): only those it handed back to the member.
  const { data: cloud } = rows.length ? await db.from("cloud_applies").select("pick_id,status").eq("user_id", userId).in("pick_id", rows.map((p) => p.id)) : { data: [] };
  const busy = new Set(((cloud ?? []) as { pick_id: string; status: string }[]).filter((c) => !["needs_you", "failed", "cancelled"].includes(c.status)).map((c) => c.pick_id));
  return rows
    .filter((p) => !busy.has(p.id))
    .map((p) => ({ id: p.id, title: p.title, company: p.company, applyUrl: p.apply_url }));
}
