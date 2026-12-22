// Account settings, privacy, newsletter, job preferences and saved resume versions, shared by the website's server
// actions and the phone app's routes (/api/app/settings, /api/app/account, /api/app/resumes). Each takes a client that
// acts as the member (cookie session on the site, token on the phone), so row-level security applies as before.
import "server-only";
import { t } from "@/i18n";
import { AtsDocSchema, fit } from "@/lib/ats-doc";
import { isCategory } from "@/lib/categories";
import { service } from "@/lib/extension-fill";
import { UUID } from "@/lib/messaging";
import { cleanPreferences, type Preferences } from "@/lib/preferences";
import type { AccountProfile } from "@/lib/profile";
import { resumeDocx } from "@/lib/resume-docx";
import { resumePdf } from "@/lib/resume-pdf";
import type { createClient } from "@/lib/supabase/server";

type Db = Awaited<ReturnType<typeof createClient>>;
type Viewer = Pick<AccountProfile, "id" | "email" | "accountType" | "profile">;
export type Done = { ok: boolean; message?: string };

/** Everything Rolearch keeps about the member, as one JSON file. */
export async function exportDataAs(db: Db, viewer: Viewer): Promise<{ filename: string; json: string }> {
  const own = async (table: string, cols = "*") => {
    const { data } = await db.from(table).select(cols).eq("user_id", viewer.id).limit(5000);
    return data ?? [];
  };
  const [tracked, versions, analyses, corrections, votes, badges, attempts, applications] = await Promise.all([
    own("tracked_jobs"),
    own("resume_versions"),
    own("job_analyses"),
    own("fit_corrections"),
    own("fit_feedback"),
    own("skill_badges"),
    own("skill_attempts", "id,skill,level,attempt_no,status,started_at,submitted_at,score,passed"),
    db.from("applications").select("id,job_id,stage,created_at,updated_at,answers,note").eq("applicant_id", viewer.id).then((r) => r.data ?? []),
  ]);
  const data = {
    exportedAt: new Date().toISOString(),
    account: { email: viewer.email, accountType: viewer.accountType },
    profile: viewer.profile,
    trackedJobs: tracked,
    resumeVersions: versions,
    jobFitAnalyses: analyses,
    jobFitCorrections: corrections,
    matchFeedback: votes,
    skillBadges: badges,
    skillTestAttempts: attempts,
    applications,
  };
  return { filename: `rolearch-data-${new Date().toISOString().slice(0, 10)}.json`, json: JSON.stringify(data, null, 2) };
}

/** Deletes the member's uploaded files, then their account and everything tied to it (db/034), once the email matches. */
export async function deleteAccountAs(db: Db, viewer: Viewer, confirmEmail: string): Promise<Done> {
  if (String(confirmEmail ?? "").trim().toLowerCase() !== viewer.email.toLowerCase()) return { ok: false, message: t("privacy.errConfirm") };
  for (const bucket of ["resumes", "avatars"]) {
    const { data } = await db.storage.from(bucket).list(viewer.id, { limit: 1000 });
    const paths = (data ?? []).map((f) => `${viewer.id}/${f.name}`);
    if (paths.length) await db.storage.from(bucket).remove(paths);
  }
  // Pictures of forms Rolearch filled for them (cloud apply, db/075): a private bucket only the server can reach.
  const svc = service();
  if (svc) {
    const { data: rows } = await svc.from("cloud_applies").select("shots").eq("user_id", viewer.id);
    const shots = ((rows ?? []) as { shots: string[] | null }[]).flatMap((r) => r.shots ?? []);
    if (shots.length) await svc.storage.from("cloud-apply").remove(shots);
  }
  const { error } = await db.rpc("delete_my_account");
  if (error) return { ok: false, message: error.code === "PGRST202" ? t("tracker.errNotReady") : t("privacy.errDelete") };
  return { ok: true };
}

/** Opt in or out of adding my application outcomes to the anonymised totals (db/041). */
export async function setOutcomeSharingAs(db: Db, userId: string, share: boolean): Promise<Done> {
  const { error } = await db.from("outcome_consent").upsert({ user_id: userId, share: Boolean(share), updated_at: new Date().toISOString() });
  if (error) {
    console.error("[outcomes] consent save failed:", error.message);
    return { ok: false, message: t("outcomeShare.errSave") };
  }
  return { ok: true };
}

/** Hide or show my profile to other members (db/047). */
export async function setProfileHiddenAs(db: Db, hidden: boolean): Promise<Done> {
  const { error } = await db.rpc("set_profile_hidden", { p_hidden: Boolean(hidden) });
  if (error) {
    console.error("[privacy] visibility save failed:", error.message);
    return { ok: false, message: t("visibility.errSave") };
  }
  return { ok: true };
}

/** The weekly email: on or off, and which field. */
export async function setNewsletterAs(db: Db, userId: string, subscribed: boolean, category: string): Promise<Done> {
  const row = { subscribed: Boolean(subscribed), category: isCategory(category) ? category : "all", updated_at: new Date().toISOString() };
  // Members may update only these columns (db/024), and an upsert also rewrites user_id: update, or insert the first time.
  const { data: have } = await db.from("newsletter").select("user_id").eq("user_id", userId).maybeSingle();
  const { error } = have ? await db.from("newsletter").update(row).eq("user_id", userId) : await db.from("newsletter").insert({ user_id: userId, ...row });
  if (error) {
    console.error("[newsletter] save failed:", error.message);
    return { ok: false, message: t("newsletter.errSave") };
  }
  return { ok: true };
}

/** Job preferences: target roles (the first one drives Discover, skill gaps and job alerts), experience, places, work mode. */
export async function savePreferencesAs(db: Db, userId: string, input: Preferences): Promise<Done> {
  const p = cleanPreferences(input);
  const { error } = await db
    .from("profiles")
    .update({ preferences: { target_roles: p.targetRoles, experience: p.experience, locations: p.locations, work_mode: p.workMode } })
    .eq("id", userId);
  if (error) return { ok: false, message: error.code === "42703" ? t("tracker.errNotReady") : t("profile.errSave") };
  return { ok: true };
}

/** Open to work: lets verified employers find the member in talent search. Job seekers only. */
export async function setOpenToWorkAs(db: Db, viewer: Viewer, on: boolean): Promise<Done> {
  if (viewer.accountType !== "seeker") return { ok: false, message: t("profile.errSave") };
  const { error } = await db
    .from("profiles")
    .update({ open_to_work: Boolean(on), open_to_work_at: on ? new Date().toISOString() : null })
    .eq("id", viewer.id);
  if (error) return { ok: false, message: error.code === "42703" ? t("tracker.errNotReady") : t("profile.errSave") };
  return { ok: true };
}

/** Message emails, and follower/message notifications on devices (db/066). */
export async function setNotifyPrefAs(db: Db, userId: string, key: "email_messages" | "push_social", on: boolean): Promise<Done> {
  if (key !== "email_messages" && key !== "push_social") return { ok: false };
  // Update first; the row exists only once the member changed a setting (or got a message email).
  const upd = await db.from("notify_prefs").update({ [key]: Boolean(on) }, { count: "exact" }).eq("user_id", userId);
  const { error } = upd.error || upd.count ? upd : await db.from("notify_prefs").insert({ user_id: userId, [key]: Boolean(on) });
  if (error) console.error("[notify] pref failed:", error.message);
  return { ok: !error };
}

export async function unblockAs(db: Db, userId: string, id: string): Promise<Done> {
  if (!UUID.test(id)) return { ok: false };
  const { error } = await db.from("blocks").delete().eq("blocker_id", userId).eq("blocked_id", id);
  return { ok: !error };
}

export async function deleteVersionAs(db: Db, userId: string, id: string): Promise<Done> {
  const { error } = await db.from("resume_versions").delete().eq("id", String(id).slice(0, 40)).eq("user_id", userId);
  if (error) return { ok: false, message: t("versions.errDelete") };
  return { ok: true };
}

const slug = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_|_$/g, "").slice(0, 40);

export type VersionFile = { ok: true; filename: string; base64: string; type: string } | { ok: false; message: string };

/** One saved resume version as a Word or PDF file. */
export async function downloadVersionAs(db: Db, viewer: Viewer, id: string, format: "pdf" | "docx", phone: string): Promise<VersionFile> {
  const { data } = await db.from("resume_versions").select("doc,company").eq("id", String(id).slice(0, 40)).eq("user_id", viewer.id).maybeSingle();
  if (!data) return { ok: false, message: t("versions.errMissing") };
  let doc;
  try {
    doc = fit(AtsDocSchema, data.doc);
  } catch {
    return { ok: false, message: t("versions.errMissing") };
  }
  const contact = { email: viewer.email, phone: String(phone ?? "").slice(0, 40) };
  const buf = format === "pdf" ? await resumePdf(doc, contact) : await resumeDocx(doc, contact);
  const name = `${slug(doc.full_name || "Resume")}${data.company ? `_${slug(data.company)}` : ""}_Resume.${format}`;
  return {
    ok: true,
    filename: name,
    base64: buf.toString("base64"),
    type: format === "pdf" ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  };
}
