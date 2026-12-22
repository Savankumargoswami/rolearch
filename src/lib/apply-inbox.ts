import "server-only";
import { createCipheriv, createDecipheriv, randomBytes, randomInt } from "node:crypto";
import { service } from "@/lib/extension-fill";
import type { Who } from "@/lib/resume-tools";

// Apply Inbox (db/076). Every Auto Apply member gets a private address on apply.rolearch.com that goes on their
// applications, resumes and cover letters instead of their personal email. Mail to it is received on Rolearch's own
// server (worker/rolearch_worker/mail_receiver.py) and shown on /agent. With the member's consent, Auto Apply makes the
// employer accounts some sites ask for (Workday) with this address and a password it generates; the worker reads the
// site's verification email itself, so the member never handles codes. Passwords are kept encrypted (AES-256-GCM,
// ACCOUNT_KEY); the member can see each one here. Linking a personal Gmail or Outlook isn't needed for any of it.

type Db = Who["db"];
export const MAIL_DOMAIN = "apply.rolearch.com";
const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789"; // no 0/o, 1/l: easy to read out

export type InboxMail = {
  id: string;
  from: string;
  fromName: string;
  subject: string;
  body: string;
  kind: "code" | "verify" | "confirm" | "reply" | "other";
  pickId: string | null;
  receivedAt: string;
  readAt: string | null;
};
export type EmployerAccount = { id: string; site: string; login: string; status: "creating" | "verifying" | "active" | "needs_you" | "failed"; note: string; createdAt: string; lastUsedAt: string | null };
export type Inbox = {
  address: string;
  useForApplications: boolean;
  accounts: boolean;
  notify: boolean;
  mail: InboxMail[];
  employerAccounts: EmployerAccount[];
  confirmed: number;
};

function localPart(fullName: string): string {
  const first = (fullName.normalize("NFKD").replace(/[^\x00-\x7f]/g, "").toLowerCase().match(/[a-z0-9]+/)?.[0] ?? "me").slice(0, 14);
  let tail = "";
  for (let i = 0; i < 6; i++) tail += ALPHABET[randomInt(ALPHABET.length)];
  return `${first}.${tail}`;
}

/** The member's Apply Inbox, made the first time it's needed. */
export async function ensureInbox(userId: string, fullName: string): Promise<{ local: string } | null> {
  const svc = service();
  if (!svc) return null;
  const { data } = await svc.from("apply_inboxes").select("local").eq("user_id", userId).maybeSingle();
  if (data) return data as { local: string };
  for (let i = 0; i < 4; i++) {
    const local = localPart(fullName);
    const { error } = await svc.from("apply_inboxes").insert({ user_id: userId, local });
    if (!error) return { local };
    const { data: again } = await svc.from("apply_inboxes").select("local").eq("user_id", userId).maybeSingle();
    if (again) return again as { local: string }; // made by another request meanwhile
  }
  return null;
}

/** The address to put on applications: the Apply Inbox when the member uses it there, else null (their account email). */
export async function applicationEmail(db: Db, userId: string): Promise<string | null> {
  const { data } = await db.from("apply_inboxes").select("local,use_for_applications").eq("user_id", userId).maybeSingle();
  const r = data as { local: string; use_for_applications: boolean } | null;
  return r?.use_for_applications ? `${r.local}@${MAIL_DOMAIN}` : null;
}

/** Whether the member let Auto Apply make employer accounts for them. */
export async function accountsAllowed(db: Db, userId: string): Promise<boolean> {
  const { data } = await db.from("apply_inboxes").select("accounts_consent_at,use_for_applications").eq("user_id", userId).maybeSingle();
  const r = data as { accounts_consent_at: string | null; use_for_applications: boolean } | null;
  return Boolean(r?.accounts_consent_at && r.use_for_applications);
}

export async function loadInbox(db: Db, userId: string, fullName: string): Promise<Inbox | null> {
  const made = await ensureInbox(userId, fullName);
  if (!made) return null;
  const [{ data: box }, { data: mail }, { data: accts }, { count }] = await Promise.all([
    db.from("apply_inboxes").select("local,use_for_applications,accounts_consent_at,notify").eq("user_id", userId).maybeSingle(),
    db.from("apply_mail").select("id,mail_from,from_name,subject,body,kind,pick_id,received_at,read_at").eq("user_id", userId).order("received_at", { ascending: false }).limit(60),
    db.from("employer_accounts").select("id,site,login,status,note,created_at,last_used_at").eq("user_id", userId).order("created_at", { ascending: false }).limit(200),
    db.from("agent_picks").select("id", { count: "exact", head: true }).eq("user_id", userId).not("confirmed_at", "is", null),
  ]);
  const b = box as { local: string; use_for_applications: boolean; accounts_consent_at: string | null; notify: boolean } | null;
  return {
    address: `${b?.local ?? made.local}@${MAIL_DOMAIN}`,
    useForApplications: b?.use_for_applications ?? true,
    accounts: Boolean(b?.accounts_consent_at),
    notify: b?.notify ?? true,
    mail: ((mail ?? []) as Record<string, string | null>[]).map((m) => ({
      id: String(m.id),
      from: m.mail_from ?? "",
      fromName: m.from_name ?? "",
      subject: m.subject ?? "",
      body: m.body ?? "",
      kind: (m.kind ?? "other") as InboxMail["kind"],
      pickId: m.pick_id,
      receivedAt: String(m.received_at),
      readAt: m.read_at,
    })),
    employerAccounts: ((accts ?? []) as Record<string, string | null>[]).map((a) => ({
      id: String(a.id),
      site: a.site ?? "",
      login: a.login ?? "",
      status: (a.status ?? "creating") as EmployerAccount["status"],
      note: a.note ?? "",
      createdAt: String(a.created_at),
      lastUsedAt: a.last_used_at,
    })),
    confirmed: count ?? 0,
  };
}

export async function saveInboxSettings(userId: string, s: { useForApplications?: boolean; accounts?: boolean; notify?: boolean }): Promise<{ ok: true } | { ok: false; message: string }> {
  const svc = service();
  if (!svc) return { ok: false, message: "Couldn’t save that. Try again." };
  const { data } = await svc.from("apply_inboxes").select("accounts_consent_at").eq("user_id", userId).maybeSingle();
  if (!data) return { ok: false, message: "Open Auto Apply again to set up your Apply Inbox." };
  const had = (data as { accounts_consent_at: string | null }).accounts_consent_at;
  const patch: Record<string, unknown> = {};
  if (typeof s.useForApplications === "boolean") patch.use_for_applications = s.useForApplications;
  if (typeof s.notify === "boolean") patch.notify = s.notify;
  if (typeof s.accounts === "boolean") patch.accounts_consent_at = s.accounts ? (had ?? new Date().toISOString()) : null;
  if (s.accounts && s.useForApplications === false) return { ok: false, message: "Employer accounts use your Apply Inbox address, so it has to be on your applications." };
  const { error } = await svc.from("apply_inboxes").update(patch).eq("user_id", userId);
  return error ? { ok: false, message: "Couldn’t save that. Try again." } : { ok: true };
}

// ---- Employer accounts the extension makes in the member's own browser (db/076). The extension runs on Workday in the
// member's real Chrome, so there is no robot check to get past; this only mints and keeps the credentials and serves
// the inbox code. The worker (employer_accounts.py) uses the same AES-256-GCM layout: 12-byte nonce + ciphertext + tag.

const SYMBOLS = "!@#$%*-_+";
/** A strong password Workday accepts (upper, lower, digit, symbol). */
export function newAccountPassword(): string {
  const all = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789" + SYMBOLS;
  for (;;) {
    let p = "";
    for (let i = 0; i < 18; i++) p += all[randomInt(all.length)];
    if (/[a-z]/.test(p) && /[A-Z]/.test(p) && /[0-9]/.test(p) && [...SYMBOLS].some((s) => p.includes(s))) return p;
  }
}
function accountKey(): Buffer | null {
  const key = Buffer.from(process.env.ACCOUNT_KEY ?? "", "base64");
  return key.length === 32 ? key : null;
}
function seal(password: string, userId: string, site: string, key: Buffer): Buffer {
  const nonce = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, nonce);
  c.setAAD(Buffer.from(`${userId}:${site}`));
  return Buffer.concat([nonce, c.update(password, "utf8"), c.final(), c.getAuthTag()]);
}
function unseal(blob: Buffer, userId: string, site: string, key: Buffer): string | null {
  if (blob.length < 12 + 16 + 1) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", key, blob.subarray(0, 12));
    d.setAAD(Buffer.from(`${userId}:${site}`));
    d.setAuthTag(blob.subarray(blob.length - 16));
    return Buffer.concat([d.update(blob.subarray(12, blob.length - 16)), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}
const hexBlob = (secret: string) => Buffer.from(String(secret).replace(/^\\x/, ""), "hex");

/** The employer's site an account belongs to, from a job URL: host plus the career-site path segment. Mirrors the
 *  worker's site_key, so a browser account and a server account for the same site are one row. */
export function siteKey(applyUrl: string): string {
  try {
    const u = new URL(applyUrl);
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts[0] && /^[a-z]{2}-[A-Z]{2}$/.test(parts[0])) parts.shift();
    const site = parts[0] && !["job", "jobs", "details"].includes(parts[0].toLowerCase()) ? parts[0] : "";
    const host = u.hostname.toLowerCase();
    return (u.port ? `${host}:${u.port}/${site}` : `${host}/${site}`).slice(0, 300);
  } catch {
    return "";
  }
}

/** The login and password for the member's account on this site, for the extension to create or sign in with. Makes and
 *  stores a new one (encrypted) the first time. Only when the member has consented to employer accounts. */
export async function accountForSite(db: Db, userId: string, applyUrl: string): Promise<{ ok: true; login: string; password: string; existed: boolean; site: string } | { ok: false; message: string }> {
  const svc = service();
  const key = accountKey();
  if (!svc || !key) return { ok: false, message: "Rolearch can’t keep account passwords safely right now. Sign in on the site yourself." };
  const { data: box } = await svc.from("apply_inboxes").select("local,accounts_consent_at,use_for_applications").eq("user_id", userId).maybeSingle();
  const b = box as { local: string; accounts_consent_at: string | null; use_for_applications: boolean } | null;
  if (!b?.accounts_consent_at || !b.use_for_applications) return { ok: false, message: "Turn on “Let Auto Apply make employer accounts for me” in Your Apply Inbox first." };
  const site = siteKey(applyUrl);
  if (!site) return { ok: false, message: "This isn’t a page Rolearch can make an account for." };
  const login = `${b.local}@${MAIL_DOMAIN}`;
  const { data: had } = await svc.from("employer_accounts").select("id,login,secret").eq("user_id", userId).eq("site", site).maybeSingle();
  const row = had as { id: string; login: string; secret: string | null } | null;
  if (row?.secret) {
    const password = unseal(hexBlob(row.secret), userId, site, key);
    if (password) return { ok: true, login: row.login, password, existed: true, site };
  }
  const password = newAccountPassword();
  const { error } = await svc.from("employer_accounts").upsert({ user_id: userId, site, login, secret: `\\x${seal(password, userId, site, key).toString("hex")}`, status: "creating", note: "" }, { onConflict: "user_id,site" });
  if (error) return { ok: false, message: "Couldn’t set up the account. Try again." };
  return { ok: true, login, password, existed: false, site };
}

/** Mark the extension's progress on an employer account. */
export async function setAccountStatus(userId: string, site: string, status: EmployerAccount["status"], note = ""): Promise<{ ok: true } | { ok: false; message: string }> {
  const svc = service();
  if (!svc) return { ok: false, message: "Try again." };
  await svc.from("employer_accounts").update({ status, note: note.slice(0, 400), last_used_at: new Date().toISOString() }).eq("user_id", userId).eq("site", site);
  return { ok: true };
}

/** A verification code or email-check link from the member's inbox, for the site they're signing up on. The newest
 *  unused one since `since`; marks it used so it isn't reused. */
export async function inboxCodeFor(userId: string, hostHint: string, since: string): Promise<{ ok: true; code: string; link: string } | { ok: false; message: string }> {
  const svc = service();
  if (!svc) return { ok: false, message: "Try again." };
  const parts = hostHint.toLowerCase().split(".").filter(Boolean);
  const hint = parts.length >= 2 ? parts[parts.length - 2] : hostHint.toLowerCase();
  const sinceIso = new Date((Number.isNaN(Date.parse(since)) ? Date.now() - 10 * 60_000 : Date.parse(since)) - 30_000).toISOString();
  const { data } = await svc
    .from("apply_mail")
    .select("id,codes,links,host,subject")
    .eq("user_id", userId)
    .in("kind", ["code", "verify"])
    .is("used_at", null)
    .gte("received_at", sinceIso)
    .order("received_at", { ascending: false })
    .limit(10);
  const rows = (data ?? []) as { id: string; codes: string[]; links: string[]; host: string; subject: string }[];
  const match = rows.find((r) => r.host?.toLowerCase().includes("workday") || (hint.length >= 3 && (r.host?.toLowerCase().includes(hint) || r.subject?.toLowerCase().includes(hint)))) ?? rows[0];
  if (!match) return { ok: false, message: "" };
  await svc.from("apply_mail").update({ used_at: new Date().toISOString() }).eq("id", match.id);
  return { ok: true, code: match.codes?.[0] ?? "", link: match.links?.[0] ?? "" };
}

export async function markMailRead(userId: string, id: string) {
  const svc = service();
  if (!svc) return { ok: false as const, message: "Try again." };
  await svc.from("apply_mail").update({ read_at: new Date().toISOString() }).eq("user_id", userId).eq("id", id).is("read_at", null);
  return { ok: true as const };
}

/** The password Auto Apply made for one of the member's employer accounts (decrypted only for them, on request). */
export async function revealPassword(userId: string, id: string): Promise<{ ok: true; password: string } | { ok: false; message: string }> {
  const svc = service();
  const key = accountKey();
  if (!svc || !key) return { ok: false, message: "Passwords can’t be shown right now. Try again later." };
  const { data } = await svc.from("employer_accounts").select("site,secret").eq("user_id", userId).eq("id", id).maybeSingle();
  const row = data as { site: string; secret: string | null } | null;
  if (!row?.secret) return { ok: false, message: "That account has no password saved." };
  const password = unseal(hexBlob(row.secret), userId, row.site, key);
  return password ? { ok: true, password } : { ok: false, message: "That password couldn’t be read." };
}
