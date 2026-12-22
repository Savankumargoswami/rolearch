import "server-only";
import { extensionWaiting } from "@/lib/autopilot";
import { markApplied } from "@/lib/agent";
import { SITE, sendMail } from "@/lib/blog";
import { service } from "@/lib/extension-fill";
import { pushTo } from "@/lib/messaging";

// Auto Apply alerts, run every 15 minutes by the DigitalOcean server (scripts/background-jobs.ts; also
// /api/cron/cloud-apply-notify by hand). Cloud apply (db/075):
// when the server has filled a member's applications, they get one email and one phone alert saying they are ready
// to check and approve. It waits until the batch is done (nothing of theirs still waiting or filling), or an hour after
// the first one was filled, so a batch of 30 is one message, not 30. Each filled application is told about once.
// Members with autopilot on (lib/autopilot.ts) instead get one message every few hours (their setting) while anything
// new is waiting: applications filled for approval, and applications on other sites (Workday, Oracle...) prepared for them to send with the
// extension. Never between 10 pm and 8 am their time.
// Apply Inbox (db/076): when an employer writes to a member's private address (an interview, a question, a decision),
// they get an email to their account email and a phone alert saying who wrote, never what was written (the message
// stays on Rolearch). Not for codes, email checks or receipts, and not between 10 pm and 8 am their time.
// It also takes back applications left unapproved for 14 days (the job may be gone; nothing was sent) and deletes
// pictures of forms 30 days after their application is finished.

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
type Db = NonNullable<ReturnType<typeof service>>;
type Row = { id: string; user_id: string; pick_id: string; filled_at: string | null; answers: unknown };
type Pilot = { on?: boolean; every?: number; tz?: string; alertedAt?: string };

const items = (titles: string[]) =>
  `<ul style="padding-left:18px;line-height:1.6">${titles
    .slice(0, 8)
    .map((t) => `<li>${esc(t)}</li>`)
    .join("")}${titles.length > 8 ? `<li style="color:#666">and ${titles.length - 8} more</li>` : ""}</ul>`;
const button = (href: string, label: string) =>
  `<p><a href="${href}" style="display:inline-block;background:#0e1f2f;color:#fff;padding:10px 16px;border-radius:999px;text-decoration:none;font-weight:600">${label}</a></p>`;

/** One message: applications filled and waiting for approval (n new of `total`), and ones to send with the extension. */
function mail(to: string, first: string, filled: { titles: string[]; total: number; needAnswers: number }, workday: string[], pilot: boolean) {
  const n = filled.titles.length;
  const parts: string[] = [`<p style="font-size:17px">Hi${first ? ` ${esc(first)}` : ""},</p>`];
  if (n) {
    parts.push(
      `<p>Rolearch filled ${n === 1 ? "an application" : `${n} applications`} for you. ${n === 1 ? "It is" : "They are"} waiting for your approval: nothing has been sent.</p>`,
      items(filled.titles),
      filled.total > n ? `<p style="color:#444">With the earlier ones, ${filled.total} applications are waiting for you.</p>` : "",
      filled.needAnswers
        ? `<p style="color:#444">${filled.needAnswers === 1 ? "One needs" : `${filled.needAnswers} need`} an answer only you can give before ${filled.needAnswers === 1 ? "it" : "they"} can go.</p>`
        : "",
      `<p style="color:#444">Check them, change anything you like, then approve them all with one click. Rolearch sends only the ones you approve. Ones you don’t approve within 14 days are dropped, unsent.</p>`,
      button(`${SITE}/agent#cloud`, "Check and approve"),
    );
  }
  if (workday.length) {
    parts.push(
      `<p${n ? ' style="margin-top:24px"' : ""}>${workday.length === 1 ? "One more application is" : `${workday.length} more applications are`} ready for you to send. Your tailored resume and cover letter are done; these employers’ sites need you there (to sign in, or for a robot check), so they go from your own browser.</p>`,
      items(workday),
      `<p style="color:#444">On your computer, open each one from Auto Apply, sign in if the site asks, and click the Rolearch extension: it fills every page, and you approve on the last one. About a minute each.</p>`,
      button(`${SITE}/agent#results`, "Open them in Auto Apply"),
    );
  }
  parts.push(
    `<p style="color:#888;font-size:12px">You get this because ${pilot ? "you let Auto Apply pick and fill jobs for you. You can change how often, or turn it off, in Auto Apply." : "you asked Rolearch to fill these applications."}</p>`,
  );
  const subject = n && workday.length ? `${n + workday.length} applications ready for you` : n ? (n === 1 ? `Your application is filled: ${filled.titles[0]}` : `${n} applications are filled and waiting for your approval`) : `${workday.length} ${workday.length === 1 ? "application is" : "applications are"} ready to send with the extension`;
  return { to, subject, html: `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111;max-width:560px">${parts.join("\n")}</div>` };
}

const STALE_DAYS = 14;
/** Filled applications nobody approved in 14 days are taken back (never sent). */
async function dropStale(db: Db) {
  const before = new Date(Date.now() - STALE_DAYS * 24 * 3600_000).toISOString();
  const { data } = await db
    .from("cloud_applies")
    .update({ status: "cancelled", note: "Not approved within 14 days, so it wasn’t sent.", updated_at: new Date().toISOString() })
    .eq("status", "filled")
    .lt("filled_at", before)
    .select("id");
  return data?.length ?? 0;
}

/** The hour (0-23) in the member's time zone, or US Eastern when it isn't known. */
function hourIn(tz: string) {
  try {
    return Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: tz || "America/New_York" }).format(new Date()));
  } catch {
    return 12;
  }
}

/** Pictures of forms are kept 30 days after an application is finished (sent, taken back, or left to the member). */
async function clearOldPictures(db: Db) {
  const before = new Date(Date.now() - 30 * 24 * 3600_000).toISOString();
  const { data } = await db
    .from("cloud_applies")
    .select("id,shots")
    .in("status", ["sent", "unconfirmed", "needs_you", "failed", "cancelled"])
    .lt("updated_at", before)
    .neq("shots", "{}")
    .limit(200);
  const rows = (data ?? []) as { id: string; shots: string[] }[];
  const paths = rows.flatMap((r) => r.shots ?? []);
  if (!paths.length) return 0;
  const { error } = await db.storage.from("cloud-apply").remove(paths);
  if (error) return 0;
  await db.from("cloud_applies").update({ shots: [] }).in("id", rows.map((r) => r.id));
  return paths.length;
}

const missing = (answers: unknown) => Array.isArray(answers) && (answers as { required?: boolean; value?: string; values?: string[] }[]).some((a) => a.required && !String(a.value ?? "").trim() && !(a.values ?? []).length);

/** Marks these filled applications as told about; returns the ones this run claimed (a second run gets none). */
async function claim(db: Db, ids: string[]) {
  if (!ids.length) return [];
  const { data } = await db.from("cloud_applies").update({ notified_at: new Date().toISOString() }).in("id", ids).is("notified_at", null).select("id,pick_id,answers");
  return (data ?? []) as { id: string; pick_id: string; answers: unknown }[];
}

async function titlesOf(db: Db, pickIds: string[]) {
  if (!pickIds.length) return [];
  const { data } = await db.from("agent_picks").select("title,company").in("id", pickIds);
  return ((data ?? []) as { title: string; company: string }[]).map((p) => `${p.title} · ${p.company}`);
}

async function who(db: Db, userId: string) {
  const { data: u } = await db.auth.admin.getUserById(userId);
  return { email: u?.user?.email ?? "", first: String((u?.user?.user_metadata as { full_name?: string } | undefined)?.full_name ?? "").split(/\s+/)[0] ?? "" };
}

/** Employers' messages in members' Apply Inboxes not told about yet (last 3 days): one alert per member per pass. */
async function employerMail(db: Db, mails: { to: string; subject: string; html: string }[]) {
  const since = new Date(Date.now() - 3 * 24 * 3600_000).toISOString();
  const { data } = await db.from("apply_mail").select("id,user_id,from_name,mail_from").eq("kind", "reply").is("notified_at", null).gte("received_at", since).limit(500);
  const byUser = new Map<string, { id: string; from_name: string; mail_from: string }[]>();
  for (const r of (data ?? []) as { id: string; user_id: string; from_name: string; mail_from: string }[]) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r]);
  let told = 0;
  for (const [userId, rows] of byUser) {
    const [{ data: box }, { data: prof }] = await Promise.all([
      db.from("apply_inboxes").select("notify").eq("user_id", userId).maybeSingle(),
      db.from("agent_profiles").select("answers").eq("user_id", userId).maybeSingle(),
    ]);
    const tz = String(((prof?.answers ?? {}) as { autopilot?: Pilot }).autopilot?.tz ?? "");
    const h = hourIn(tz);
    if (h >= 22 || h < 8) continue; // quiet hours: the next pass after 8 am tells them
    const { data: mine } = await db.from("apply_mail").update({ notified_at: new Date().toISOString() }).in("id", rows.map((r) => r.id)).is("notified_at", null).select("id");
    if (!mine?.length || (box as { notify?: boolean } | null)?.notify === false) continue;
    const names = [...new Set(rows.map((r) => r.from_name || r.mail_from.split("@")[1] || "An employer"))];
    const who1 = names.length === 1 ? names[0] : `${names.length} employers`;
    const to = await who(db, userId);
    told++;
    if (to.email)
      mails.push({
        to: to.email,
        subject: `New message in your Apply Inbox from ${who1}`.slice(0, 140),
        html: `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111;max-width:560px"><p style="font-size:17px">Hi${to.first ? ` ${esc(to.first)}` : ""},</p><p>${esc(names.slice(0, 3).join(", "))}${names.length > 3 ? " and others" : ""} wrote to your Apply Inbox about your ${rows.length === 1 ? "application" : "applications"}. Read ${rows.length === 1 ? "it" : "them"} on Rolearch.</p>${button(`${SITE}/agent#inbox`, "Open your Apply Inbox")}<p style="color:#888;font-size:12px">You can turn these emails off in Your Apply Inbox.</p></div>`,
      });
    await pushTo(userId, { title: `New message from ${who1}`.slice(0, 80), body: "An employer wrote to your Apply Inbox.", url: "/agent#inbox", tag: "apply-inbox" });
  }
  return told;
}

/** Submit was pressed but the employer's page didn't say so; their email has since (db/076): it was sent after all. */
async function confirmedByEmail(db: Db) {
  const { data } = await db.from("cloud_applies").select("id,user_id,pick_id,auto,agent_picks!inner(confirmed_at)").eq("status", "unconfirmed").not("agent_picks.confirmed_at", "is", null).limit(200);
  for (const r of (data ?? []) as unknown as { id: string; user_id: string; pick_id: string; auto: boolean }[]) {
    const { data: mine } = await db.from("cloud_applies").update({ status: "sent", problem: "", sent_at: new Date().toISOString(), note: "Sent. The employer confirmed it by email.", updated_at: new Date().toISOString() }).eq("id", r.id).eq("status", "unconfirmed").select("id");
    if (mine?.length) await markApplied(db, r.user_id, r.pick_id, r.auto ? "auto" : "cloud").catch(() => null);
  }
}

/** One pass: alerts due now, unapproved applications taken back after 14 days, old pictures deleted. */
export async function notifyTick(db: Db) {
  const mails: { to: string; subject: string; html: string }[] = [];
  let members = 0;
  await confirmedByEmail(db);

  // Members with autopilot on: every few hours, whatever is new since the last message.
  const { data: pilots } = await db.from("agent_profiles").select("user_id,answers").filter("answers->autopilot->>on", "eq", "true").limit(2000);
  const piloted = new Set<string>();
  for (const r of (pilots ?? []) as { user_id: string; answers: { autopilot?: Pilot } }[]) {
    const userId = r.user_id;
    piloted.add(userId);
    const pilot = r.answers?.autopilot ?? {};
    const h = hourIn(String(pilot.tz ?? ""));
    if (h >= 22 || h < 8) continue; // quiet hours
    let lastAt = Date.parse(String(pilot.alertedAt ?? "")) || 0;
    if (!lastAt) {
      const { data: last } = await db.from("cloud_applies").select("notified_at").eq("user_id", userId).not("notified_at", "is", null).order("notified_at", { ascending: false }).limit(1);
      lastAt = Date.parse(String((last?.[0] as { notified_at?: string } | undefined)?.notified_at ?? "")) || 0;
    }
    const every = [1, 2, 3, 6].includes(Number(pilot.every)) ? Number(pilot.every) : 2;
    if (Date.now() - lastAt < every * 3600_000 - 5 * 60_000) continue; // not yet time for the next one
    const { data: fresh } = await db.from("cloud_applies").select("id").eq("user_id", userId).eq("status", "filled").is("notified_at", null).limit(500);
    const workday = await extensionWaiting(db, userId, new Date(lastAt || Date.now() - 24 * 3600_000).toISOString());
    if (!fresh?.length && !workday.length) {
      // Nothing new, but some still wait for their review: one reminder a day.
      if (Date.now() - lastAt < 24 * 3600_000) continue;
      const { data: old } = await db.from("cloud_applies").update({ notified_at: null }).eq("user_id", userId).eq("status", "filled").select("id");
      if (!old?.length) continue;
      fresh?.push(...(old as { id: string }[]));
    }
    // Note the time first, so a second run at the same moment doesn't tell them twice.
    const { data: now } = await db.from("agent_profiles").select("answers").eq("user_id", userId).single();
    const answers = (now?.answers ?? {}) as { autopilot?: Pilot };
    await db
      .from("agent_profiles")
      .update({ answers: { ...answers, autopilot: { ...(answers.autopilot ?? {}), alertedAt: new Date().toISOString() } } })
      .eq("user_id", userId);
    const mine = await claim(db, ((fresh ?? []) as { id: string }[]).map((x) => x.id));
    if (!mine.length && !workday.length) continue;
    const { count: waiting } = await db.from("cloud_applies").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("status", "filled");
    const titles = await titlesOf(db, mine.map((m) => m.pick_id));
    const to = await who(db, userId);
    members++;
    if (to.email) mails.push(mail(to.email, to.first, { titles, total: Math.max(waiting ?? 0, mine.length), needAnswers: mine.filter((m) => missing(m.answers)).length }, workday.map((w) => `${w.title} · ${w.company}`), true));
    const total = Math.max(waiting ?? 0, mine.length);
    await pushTo(userId, {
      title: total ? (total === 1 ? "1 application ready to approve" : `${total} applications ready to approve`) : `${workday.length} ${workday.length === 1 ? "application" : "applications"} ready to send with the extension`,
      body: [total ? "Check them and approve; nothing is sent until you do." : "", workday.length ? `${workday.length} more ${workday.length === 1 ? "is" : "are"} ready for you to send with the extension.` : ""].filter(Boolean).join(" "),
      url: total ? "/agent#cloud" : "/agent#results",
      tag: "cloud-apply",
    });
  }

  // Everyone else who asked Rolearch to fill applications: once the batch is done.
  const { data } = await db.from("cloud_applies").select("id,user_id,pick_id,filled_at,answers").eq("status", "filled").is("notified_at", null).limit(2000);
  const byUser = new Map<string, Row[]>();
  for (const r of (data ?? []) as Row[]) if (!piloted.has(r.user_id)) byUser.set(r.user_id, [...(byUser.get(r.user_id) ?? []), r]);
  for (const [userId, rows] of byUser) {
    const oldest = Math.min(...rows.map((r) => Date.parse(r.filled_at ?? "") || Date.now()));
    const { count: busy } = await db.from("cloud_applies").select("id", { count: "exact", head: true }).eq("user_id", userId).in("status", ["queued", "filling"]);
    if ((busy ?? 0) > 0 && Date.now() - oldest < 3600_000) continue; // the rest of the batch is still being filled
    const mine = await claim(db, rows.map((r) => r.id));
    if (!mine.length) continue;
    const { count: waiting } = await db.from("cloud_applies").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("status", "filled");
    const titles = await titlesOf(db, mine.map((m) => m.pick_id));
    const to = await who(db, userId);
    members++;
    const total = Math.max(waiting ?? 0, mine.length);
    if (to.email) mails.push(mail(to.email, to.first, { titles, total, needAnswers: mine.filter((m) => missing(m.answers)).length }, [], false));
    await pushTo(userId, {
      title: total === 1 ? "1 application ready to approve" : `${total} applications ready to approve`,
      body: "Check them and approve. Nothing is sent until you do.",
      url: "/agent#cloud",
      tag: "cloud-apply",
    });
  }

  members += await employerMail(db, mails);
  const sent = mails.length ? await sendMail(mails) : { sent: 0, errors: [] as string[] };
  const dropped = await dropStale(db);
  const cleared = await clearOldPictures(db);
  return { ok: true as const, members, emailed: sent.sent, dropped, cleared, errors: sent.errors.slice(0, 3) };
}
