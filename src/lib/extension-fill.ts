import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { createClient as createServiceClient } from "@supabase/supabase-js";
import { loadAgent, loadPicks, markApplied, type Pick } from "@/lib/agent";
import { accountsAllowed, applicationEmail } from "@/lib/apply-inbox";
import { fromProfile, type AtsDoc } from "@/lib/ats-doc";
import { accountFor } from "@/lib/profile";
import { coverLetterPdf, resumePdf } from "@/lib/resume-pdf";
import { fitted, type Who } from "@/lib/resume-tools";
import { supabaseUrl } from "@/lib/supabase/server";

// "Fill this application" in the Rolearch browser extension (step 4 of Auto Apply). A member connects the
// extension on /agent, which makes a key (db/070, only its hash is kept). On an employer's application form the
// extension sends that key and the page's address; this returns what to put in the form: the member's contact details,
// their agent answers, and the resume and cover letter the agent prepared for that job (or their profile resume). The
// extension fills the form in their own browser; the member checks it and submits it (the employer's button, or Approve & submit in the extension).

type Db = Who["db"];
const hash = (key: string) => createHash("sha256").update(key).digest("hex");
const MAX_KEYS = 5;

export function service(): Db | null {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return supabaseUrl && key ? (createServiceClient(supabaseUrl, key, { auth: { persistSession: false } }) as unknown as Db) : null;
}

/** A new key for this member's extension (shown once). Keeps their newest few; older ones stop working. */
export async function newExtensionKey(db: Db, userId: string): Promise<{ ok: true; key: string } | { ok: false; message: string }> {
  const key = `rx_${randomBytes(32).toString("base64url")}`;
  const { error } = await db.from("extension_keys").insert({ user_id: userId, key_hash: hash(key) });
  if (error) return { ok: false, message: "Couldn’t connect the extension. Try again." };
  const { data } = await db.from("extension_keys").select("id").eq("user_id", userId).order("created_at", { ascending: false });
  const old = (data ?? []).slice(MAX_KEYS).map((r) => String((r as { id: string }).id));
  if (old.length) await db.from("extension_keys").delete().in("id", old);
  return { ok: true, key };
}

export async function extensionConnected(db: Db, userId: string) {
  const { count } = await db.from("extension_keys").select("id", { count: "exact", head: true }).eq("user_id", userId);
  return (count ?? 0) > 0;
}

export async function disconnectExtension(db: Db, userId: string) {
  await db.from("extension_keys").delete().eq("user_id", userId);
  return { ok: true as const };
}

/** The member a key belongs to, with a service client (the extension isn't signed in to the site). */
export async function whoForKey(authorization: string | null): Promise<{ db: Db; userId: string; email: string } | null> {
  const key = (authorization ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!/^rx_[A-Za-z0-9_-]{40,60}$/.test(key)) return null;
  const db = service();
  if (!db) return null;
  const { data } = await db.from("extension_keys").select("id,user_id").eq("key_hash", hash(key)).maybeSingle();
  if (!data) return null;
  const row = data as { id: string; user_id: string };
  const { data: u } = await db.auth.admin.getUserById(row.user_id);
  if (!u?.user) return null;
  await db.from("extension_keys").update({ last_used_at: new Date().toISOString() }).eq("id", row.id);
  return { db, userId: row.user_id, email: u.user.email ?? "" };
}

/** Same page, ignoring the protocol, "www.", a trailing slash, the query and Workday's later steps (…/apply/…). */
function place(u: string) {
  try {
    const x = new URL(u);
    const path = x.pathname.toLowerCase().replace(/\/+$/, "");
    return { host: x.hostname.toLowerCase().replace(/^www\./, ""), path, gh: x.searchParams.get("gh_jid") ?? "" };
  } catch {
    return null;
  }
}
export function sameJob(page: string, applyUrl: string) {
  const a = place(page);
  const b = place(applyUrl);
  if (!a || !b || !b.path) return false;
  if (a.gh && a.gh === b.gh) return true;
  if (a.host !== b.host) return false;
  return a.path === b.path || a.path.startsWith(`${b.path}/`) || b.path.startsWith(`${a.path}/`);
}

const splitName = (full: string) => {
  const parts = full.trim().split(/\s+/).filter(Boolean);
  return { first: parts[0] ?? "", last: parts.length > 1 ? parts[parts.length - 1] : "" };
};
const slug = (s: string) =>
  s
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 60) || "Resume";

export type FillFile = { name: string; type: string; base64: string };
export type FillData = {
  job: { id: string; title: string; company: string; status: Pick["status"] } | null;
  ready: { id: string; title: string; company: string }[];
  fields: {
    fullName: string;
    firstName: string;
    lastName: string;
    email: string;
    phone: string;
    location: string;
    street: string;
    postalCode: string;
    linkedin: string;
    website: string;
    workAuth: "yes" | "no" | "";
    sponsorship: "yes" | "no" | "";
    startDate: string;
    coverLetter: string;
  };
  resume: FillFile | null;
  /** Work history, schools and certifications from the resume being sent, for forms that ask for each entry (Workday's "My Experience"). */
  history: {
    jobs: { title: string; company: string; location: string; from: string; to: string; current: boolean; description: string }[];
    schools: { school: string; degree: string; field: string; from: string; to: string }[];
    certs: { name: string; issuer: string; issued: string; expires: string; id: string }[];
    skills: string[];
  };
  coverLetterFile: FillFile | null;
  tailored: boolean;
  /** The member's extension settings (agent setup): press Next up to the review page; tick certify boxes. */
  autoNext: boolean;
  certify: boolean;
  /** The member let Auto Apply make employer accounts for them (Apply Inbox consent). The extension may then make or
   *  sign in to their account on a Workday-style site in their own browser (wd-account.js). */
  accounts: boolean;
};

/** What to put in the application form on `pageUrl` (or for the agent job `pickId` the member chose). */
export async function fillDataFor(db: Db, userId: string, email: string, pageUrl: string, pickId: string): Promise<{ ok: true; data: FillData } | { ok: false; message: string }> {
  const [agent, picks, account, inbox, accounts] = await Promise.all([loadAgent(db, userId), loadPicks(db, userId), accountFor(db, userId, email), applicationEmail(db, userId).catch(() => null), accountsAllowed(db, userId).catch(() => false)]);
  const prepared = picks.filter((p) => p.status === "ready" || p.status === "submitted");
  const pick = (pickId && prepared.find((p) => p.id === pickId)) || prepared.find((p) => p.applyUrl && sameJob(pageUrl, p.applyUrl)) || null;

  // The resume: the one the agent tailored for this job, else the member's profile resume.
  let doc: AtsDoc | null = null;
  let tailored = false;
  if (pick?.resumeVersionId) {
    const { data } = await db.from("resume_versions").select("doc").eq("user_id", userId).eq("id", pick.resumeVersionId).maybeSingle();
    doc = fitted((data as { doc?: unknown } | null)?.doc);
    tailored = Boolean(doc);
  }
  const profileDoc = fromProfile(account.profile);
  if (!doc && profileDoc.resume.experience.length + profileDoc.resume.skills.length > 0) doc = fitted(profileDoc);
  const fullName = account.profile.full_name || doc?.full_name || "";
  // The Apply Inbox address when the member uses it on applications (lib/apply-inbox.ts), else their account email.
  const contact = { email: inbox || account.email || email, phone: agent?.phone ?? "" };
  const company = pick?.company ?? "";
  const base = `${slug(fullName)}${company ? `_${slug(company)}` : ""}`;
  const resume = doc ? { name: `${base}_Resume.pdf`, type: "application/pdf", base64: Buffer.from(await resumePdf(doc, contact)).toString("base64") } : null;
  const letter = pick?.coverLetter ?? "";
  const paragraphs = letter
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean);
  const coverLetterFile = doc && paragraphs.length ? { name: `${base}_Cover_Letter.pdf`, type: "application/pdf", base64: Buffer.from(await coverLetterPdf(doc, contact, paragraphs)).toString("base64") } : null;
  const links = account.profile.links ?? [];
  const linkOf = (re: RegExp) => links.find((l) => re.test(String(l.url)))?.url ?? "";
  const { first, last } = splitName(fullName);

  return {
    ok: true,
    data: {
      job: pick ? { id: pick.id, title: pick.title, company: pick.company, status: pick.status } : null,
      ready: prepared.filter((p) => p.status === "ready").map((p) => ({ id: p.id, title: p.title, company: p.company })),
      fields: {
        fullName,
        firstName: first,
        lastName: last,
        email: contact.email,
        phone: contact.phone,
        location: agent?.location || account.profile.location || "",
        street: agent?.answers.street ?? "",
        postalCode: agent?.answers.postalCode ?? "",
        linkedin: agent?.linkedin || linkOf(/linkedin\.com/i),
        website: agent?.website || account.website || linkOf(/^https?:\/\/(?!.*linkedin\.com)/i),
        workAuth: agent?.workAuth ?? "",
        sponsorship: agent?.sponsorship ?? "",
        startDate: agent?.startDate ?? "",
        coverLetter: letter,
      },
      resume,
      history: historyOf(doc),
      coverLetterFile,
      tailored,
      autoNext: agent ? agent.answers.autoNext : true,
      certify: agent ? agent.answers.certify : false,
      accounts,
    },
  };
}

/** The member pressed "I sent it" in the extension, or it saw the employer's confirmation ("seen"): the agent job is
 *  marked applied, moved in their tracker and given a follow-up date. */
export async function sentFromExtension(db: Db, userId: string, pickId: string, seen = false) {
  return markApplied(db, userId, pickId, seen ? "seen" : "button");
}

/** The resume's entries as plain lists (dates stay YYYY-MM for jobs and YYYY for schools, as the resume has them). */
function historyOf(doc: AtsDoc | null): FillData["history"] {
  const r = doc?.resume;
  return {
    jobs: (r?.experience ?? []).slice(0, 6).map((e) => ({
      title: e.title,
      company: e.company,
      location: e.location,
      from: e.start,
      to: e.current ? "" : e.end,
      current: Boolean(e.current),
      description: e.bullets.map((b) => `• ${b}`).join("\n").slice(0, 2000),
    })),
    schools: (r?.education ?? []).slice(0, 4).map((e) => ({ school: e.school, degree: e.degree, field: e.field, from: e.start, to: e.end })),
    certs: (r?.certifications ?? []).slice(0, 6).map((c) => ({ name: c.name, issuer: c.issuer, issued: c.issued, expires: c.expires, id: c.credentialId })),
    skills: (r?.skills ?? []).slice(0, 15),
  };
}
