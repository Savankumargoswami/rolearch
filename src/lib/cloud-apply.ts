import "server-only";
import { createHash } from "node:crypto";
import { learnAnswer, loadPicks, markApplied } from "@/lib/agent";
import { accountsAllowed } from "@/lib/apply-inbox";
import { DEMO_MESSAGE, isDemo } from "@/lib/billing";
import { cloudReady, serverReady } from "@/lib/cloud-hosts";
import { service } from "@/lib/extension-fill";
import type { Who } from "@/lib/resume-tools";

// Cloud apply (Auto Apply step 6, db/075). For jobs the agent prepared, Rolearch's server fills the employer's
// application form in a real browser (worker/rolearch_worker/cloud_apply.py), keeps the answers it gave and a picture
// of the filled form, and stops. The member gets an email (/api/cron/cloud-apply-notify), checks each application on
// /agent, can change any answer, and approves it. Only then does the server open the form again, put the same answers
// in and press the employer's Submit button once. Nothing is ever sent without that approval.
//
// Employers' forms that need no account are always done (Greenhouse, Lever, Ashby, Hireology, Apploi: lib/cloud-hosts.ts).
// With the member's consent to employer accounts (lib/apply-inbox.ts), Workday and other employers' sites are done too:
// the worker makes or signs in to the member's account there with their Apply Inbox address and goes through the pages
// (these sites keep what is typed as a draft). `auto` (automatic sending on) sends without the approval step, within the
// member's daily limit. Robot checks, and sites that turn automated browsers away, go to the member and the extension.
// Many browsers work at once, one application each (db/077); a problem with one never stops the others.
export { cloudReady };

type Db = Who["db"];
const clip = (s: unknown, n: number) => String(s ?? "").trim().slice(0, n);
const now = () => new Date().toISOString();

/** Applications a member can start in a day, and how many can wait at once. */
export const CLOUD_DAY = 40;

export type CloudStatus = "queued" | "filling" | "filled" | "approved" | "submitting" | "sent" | "unconfirmed" | "needs_you" | "failed" | "cancelled";
export type CloudAnswer = { label: string; kind: string; options: string[]; required: boolean; value: string; values: string[]; by: "ai" | "you" | "" };
export type CloudApply = {
  id: string;
  pickId: string;
  title: string;
  company: string;
  status: CloudStatus;
  answers: CloudAnswer[];
  filled: string[];
  shots: string[];
  note: string;
  /** Why it stopped (db/077), e.g. "captcha", "closed". */
  problem: string;
  /** Paused part way for the member's answers: Rolearch fills the rest once they give them. */
  partial: boolean;
  steps: { at: string; event: string }[];
  queuedAt: string;
  filledAt: string | null;
  sentAt: string | null;
  updatedAt: string;
};

type Row = {
  id: string;
  pick_id: string;
  status: CloudStatus;
  answers: unknown;
  filled: unknown;
  shots: string[] | null;
  note: string;
  problem: string;
  partial: boolean;
  queued_at: string;
  filled_at: string | null;
  sent_at: string | null;
  updated_at: string;
};

function cleanAnswerList(v: unknown): CloudAnswer[] {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 60).map((x) => {
    const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const by = o.by === "ai" || o.by === "you" ? o.by : "";
    return {
      label: clip(o.label, o.kind === "agree" ? 1500 : 400),
      kind: clip(o.kind, 20) || "text",
      options: Array.isArray(o.options) ? o.options.slice(0, 80).map((s) => clip(s, 160)) : [],
      required: Boolean(o.required),
      value: clip(o.value, 4000),
      values: Array.isArray(o.values) ? o.values.slice(0, 40).map((s) => clip(s, 160)) : [],
      by,
    };
  });
}
const answered = (a: CloudAnswer) => (a.kind === "multi" ? a.values.length > 0 : a.value.trim() !== "");
/** Required questions still empty: the member answers them before approving. */
export const missing = (answers: CloudAnswer[]) => answers.filter((a) => a.required && !answered(a));

/** The member's cloud applications, newest first, with short-lived links to the pictures of their filled forms. */
export async function loadCloud(db: Db, userId: string): Promise<CloudApply[]> {
  const [{ data }, picks] = await Promise.all([
    db.from("cloud_applies").select("id,pick_id,status,answers,filled,shots,note,problem,partial,queued_at,filled_at,sent_at,updated_at").eq("user_id", userId).order("updated_at", { ascending: false }).limit(100),
    loadPicks(db, userId),
  ]);
  const rows = (data ?? []) as Row[];
  const byPick = new Map(picks.map((p) => [p.id, p]));
  const { data: trace } = rows.length ? await db.from("cloud_apply_events").select("apply_id,at,event").in("apply_id", rows.map((r) => r.id)).order("id", { ascending: false }).limit(900) : { data: [] };
  const steps = new Map<string, { at: string; event: string }[]>();
  for (const e of ((trace ?? []) as { apply_id: string; at: string; event: string }[]).reverse()) steps.set(e.apply_id, [...(steps.get(e.apply_id) ?? []), { at: e.at, event: e.event }]);
  const svc = service();
  const paths = rows.flatMap((r) => r.shots ?? []);
  const signed = new Map<string, string>();
  if (svc && paths.length) {
    const { data: urls } = await svc.storage.from("cloud-apply").createSignedUrls(paths, 3600);
    for (const u of urls ?? []) if (u.path && u.signedUrl) signed.set(u.path, u.signedUrl);
  }
  return rows.map((r) => {
    const p = byPick.get(r.pick_id);
    return {
      id: r.id,
      pickId: r.pick_id,
      title: p?.title ?? "",
      company: p?.company ?? "",
      status: r.status,
      answers: cleanAnswerList(r.answers),
      filled: Array.isArray(r.filled) ? r.filled.slice(0, 40).map((s) => clip(s, 120)) : [],
      shots: (r.shots ?? []).map((s) => signed.get(s) ?? "").filter(Boolean),
      note: r.note,
      problem: r.problem ?? "",
      partial: Boolean(r.partial),
      steps: steps.get(r.id) ?? [],
      queuedAt: r.queued_at,
      filledAt: r.filled_at,
      sentAt: r.sent_at,
      updatedAt: r.updated_at,
    };
  });
}

/** "Fill these for me": queue prepared jobs whose employer form the server can fill. Already-running ones are left be;
 *  ones that failed, were cancelled or need the member start again. */
export async function queueCloud(db: Db, userId: string, pickIds: string[], opts: { auto?: boolean } = {}): Promise<{ ok: true; queued: number; skipped: number } | { ok: false; message: string }> {
  const svc = service();
  if (!svc) return { ok: false, message: "Filling in the cloud isn’t available right now." };
  const ids = [...new Set(pickIds.map(String))].slice(0, CLOUD_DAY);
  if (!ids.length) return { ok: false, message: "Choose the applications to fill." };
  if (await isDemo(userId, svc)) return { ok: false, message: DEMO_MESSAGE };
  const accounts = await accountsAllowed(db, userId);
  const picks = (await loadPicks(db, userId)).filter((p) => ids.includes(p.id) && p.status === "ready" && serverReady(p.applyUrl, accounts));
  if (!picks.length) return { ok: false, message: "Those applications can’t be filled in the cloud. Use the browser extension for them." };

  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { count } = await svc.from("cloud_applies").select("id", { count: "exact", head: true }).eq("user_id", userId).gte("queued_at", since);
  const room = CLOUD_DAY - (count ?? 0);
  if (room <= 0) return { ok: false, message: `That’s ${CLOUD_DAY} applications today. Fill more tomorrow.` };

  const { data: had } = await svc.from("cloud_applies").select("pick_id,status").eq("user_id", userId).in("pick_id", picks.map((p) => p.id));
  const state = new Map(((had ?? []) as { pick_id: string; status: CloudStatus }[]).map((r) => [r.pick_id, r.status]));
  const again: CloudStatus[] = ["failed", "needs_you", "cancelled"];
  const todo = picks.filter((p) => !state.has(p.id) || again.includes(state.get(p.id)!)).slice(0, room);
  if (!todo.length) return { ok: true, queued: 0, skipped: picks.length };
  const rows = todo.map((p) => ({
    user_id: userId,
    pick_id: p.id,
    status: "queued",
    auto: Boolean(opts.auto),
    apply_url: clip(p.applyUrl, 1000),
    form_url: "",
    answers: [],
    filled: [],
    shots: [],
    note: "",
    attempts: 0,
    run_key_hash: null,
    run_after: now(),
    guided: false,
    partial: false,
    problem: "",
    step: "",
    queued_at: now(),
    claimed_at: null,
    filled_at: null,
    approved_at: null,
    sent_at: null,
    notified_at: null,
    updated_at: now(),
  }));
  const { error } = await svc.from("cloud_applies").upsert(rows, { onConflict: "pick_id" });
  if (error) return { ok: false, message: "Couldn’t start filling. Try again." };
  return { ok: true, queued: todo.length, skipped: picks.length - todo.length };
}

/** The member changed or gave answers on a filled application. Their answers are also remembered for later forms. */
export async function saveCloudAnswers(db: Db, userId: string, id: string, edits: { index: number; value: string; values?: string[] }[]): Promise<{ ok: true; answers: CloudAnswer[]; goesOn: boolean } | { ok: false; message: string }> {
  const svc = service();
  if (!svc) return { ok: false, message: "Couldn’t save that. Try again." };
  const { data } = await svc.from("cloud_applies").select("answers,status,partial").eq("user_id", userId).eq("id", id).maybeSingle();
  const row = data as { answers: unknown; status: CloudStatus; partial: boolean } | null;
  if (!row) return { ok: false, message: "That application isn’t there any more." };
  if (row.status !== "filled") return { ok: false, message: "That application can’t be changed now." };
  const answers = cleanAnswerList(row.answers);
  const learn: { q: string; a: string }[] = [];
  for (const e of edits.slice(0, 60)) {
    const a = answers[Number(e.index)];
    if (!a) continue;
    if (a.kind === "multi") {
      const values = (e.values ?? []).map((v) => clip(v, 160)).filter((v) => a.options.includes(v));
      a.values = values;
    } else if (a.kind === "choice" && a.options.length) {
      const v = clip(e.value, 160);
      if (v && !a.options.includes(v)) return { ok: false, message: `Pick one of the choices for “${a.label.slice(0, 60)}”.` };
      a.value = v;
    } else if (a.kind === "agree") a.value = e.value === "yes" ? "yes" : "";
    else a.value = clip(e.value, a.kind === "long" ? 4000 : 400);
    a.by = answered(a) ? "you" : "";
    // An agreement is for this one application: never remembered for others.
    if (answered(a) && a.kind !== "long" && a.kind !== "agree") learn.push({ q: a.label, a: a.kind === "multi" ? a.values.join(", ") : a.value });
  }
  // Paused part way: with everything answered, the server goes on with it.
  const goesOn = row.partial && !missing(answers).length;
  const { error } = await svc.from("cloud_applies").update({ answers, updated_at: now(), ...(goesOn ? { status: "queued", queued_at: now(), run_after: now(), attempts: 0, note: "" } : {}) }).eq("user_id", userId).eq("id", id).eq("status", "filled");
  if (error) return { ok: false, message: "Couldn’t save that. Try again." };
  for (const x of learn.slice(0, 10)) await learnAnswer(db, userId, x.q, x.a).catch(() => null);
  return { ok: true, answers, goesOn };
}

/** "Approve & send": the server sends these applications next. Ones with required questions still empty are left. */
export async function approveCloud(userId: string, ids: string[]): Promise<{ ok: true; approved: number; waiting: number } | { ok: false; message: string }> {
  const svc = service();
  if (!svc) return { ok: false, message: "Couldn’t approve that. Try again." };
  const { data } = await svc.from("cloud_applies").select("id,answers").eq("user_id", userId).eq("status", "filled").eq("partial", false).in("id", ids.map(String).slice(0, 100));
  const rows = (data ?? []) as { id: string; answers: unknown }[];
  const ok = rows.filter((r) => !missing(cleanAnswerList(r.answers)).length).map((r) => r.id);
  if (ok.length) {
    const { error } = await svc.from("cloud_applies").update({ status: "approved", approved_at: now(), run_after: now(), attempts: 0, note: "", updated_at: now() }).eq("user_id", userId).eq("status", "filled").in("id", ok);
    if (error) return { ok: false, message: "Couldn’t approve that. Try again." };
  }
  return { ok: true, approved: ok.length, waiting: rows.length - ok.length };
}

/** Take an application back before it is sent. */
export async function cancelCloud(userId: string, id: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const svc = service();
  if (!svc) return { ok: false, message: "Couldn’t do that. Try again." };
  const { data, error } = await svc
    .from("cloud_applies")
    .update({ status: "cancelled", updated_at: now() })
    .eq("user_id", userId)
    .eq("id", id)
    .in("status", ["queued", "filled", "approved"])
    .select("id");
  if (error) return { ok: false, message: "Couldn’t do that. Try again." };
  return data?.length ? { ok: true } : { ok: false, message: "It’s already being sent, so it can’t be taken back." };
}

// ---- The worker's side: /api/cloud-apply/worker, with "Authorization: Bearer <application id>.<run key>". The worker
// makes a new run key each time it starts on an application and keeps only its hash in the row, so a key works for
// that one application, only while the worker is filling or sending it.

export type CloudRun = { db: Db; userId: string; email: string; id: string; pickId: string; status: "filling" | "submitting"; shots: string[]; auto: boolean };
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

export async function cloudRunFor(authorization: string | null): Promise<CloudRun | null> {
  const m = /^Bearer\s+([0-9a-f-]{36})\.([A-Za-z0-9_-]{32,80})$/i.exec((authorization ?? "").trim());
  if (!m) return null;
  const db = service();
  if (!db) return null;
  const { data } = await db.from("cloud_applies").select("id,user_id,pick_id,status,run_key_hash,shots,claimed_at,auto").eq("id", m[1]).maybeSingle();
  const row = data as { id: string; user_id: string; pick_id: string; status: string; run_key_hash: string | null; shots: string[] | null; claimed_at: string | null; auto: boolean | null } | null;
  if (!row || !row.run_key_hash || row.run_key_hash !== hash(m[2])) return null;
  if (row.status !== "filling" && row.status !== "submitting") return null;
  if (!row.claimed_at || Date.now() - Date.parse(row.claimed_at) > 30 * 60_000) return null;
  const { data: u } = await db.auth.admin.getUserById(row.user_id);
  if (!u?.user) return null;
  return { db, userId: row.user_id, email: u.user.email ?? "", id: row.id, pickId: row.pick_id, status: row.status, shots: row.shots ?? [], auto: Boolean(row.auto) };
}

/** A picture of the form (JPEG, base64) from the worker, kept in the private bucket. */
export async function addShot(run: CloudRun, base64: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length < 100 || bytes.length > 3_000_000 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return { ok: false, message: "Not a JPEG picture." };
  if (run.shots.length >= 6) return { ok: false, message: "Enough pictures." };
  const path = `${run.userId}/${run.id}/${Date.now()}.jpg`;
  const { error } = await run.db.storage.from("cloud-apply").upload(path, bytes, { contentType: "image/jpeg", upsert: false });
  if (error) return { ok: false, message: "Couldn’t keep the picture." };
  await run.db.from("cloud_applies").update({ shots: [...run.shots, path] }).eq("id", run.id);
  run.shots.push(path);
  return { ok: true };
}

/** The employer's page confirmed it: the agent job is marked applied and confirmed, moved in the tracker and given a
 *  follow-up date. (The employer's email confirming it, in the Apply Inbox, adds "email" to how it was confirmed.) */
export async function cloudSent(run: CloudRun) {
  const r = await markApplied(run.db, run.userId, run.pickId, run.auto ? "auto" : "cloud");
  const { data } = await run.db.from("agent_picks").select("confirmed_by,confirmed_at").eq("id", run.pickId).maybeSingle();
  const had = data as { confirmed_by?: string; confirmed_at?: string | null } | null;
  const by = had?.confirmed_by === "email" || had?.confirmed_by === "page+email" ? "page+email" : "page";
  await run.db.from("agent_picks").update({ confirmed_at: had?.confirmed_at ?? new Date().toISOString(), confirmed_by: by }).eq("id", run.pickId);
  return r;
}
