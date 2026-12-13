"use server";

import { t } from "@/i18n";
import { deleteAccountAs, exportDataAs, setOutcomeSharingAs, setProfileHiddenAs } from "@/lib/account-core";
import { loadViewer } from "@/lib/profile";
import { createClient } from "@/lib/supabase/server";

/** Everything Rolearch keeps about the member, as one JSON file (Settings & Privacy: export). */
export async function exportMyData(): Promise<{ ok: true; filename: string; json: string } | { ok: false; message: string }> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  return { ok: true, ...(await exportDataAs(await createClient(), viewer)) };
}

/** Deletes the member's uploaded files, then their account and everything tied to it (db/034 delete_my_account). */
export async function deleteMyAccount(confirmEmail: string): Promise<{ ok: boolean; message?: string }> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  const db = await createClient();
  const res = await deleteAccountAs(db, viewer, confirmEmail);
  if (res.ok) await db.auth.signOut();
  return res;
}

/** Opt in or out of adding my application outcomes to Rolearch's anonymised totals (db/041). */
export async function setOutcomeSharing(share: boolean): Promise<{ ok: boolean; message?: string }> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  return setOutcomeSharingAs(await createClient(), viewer.id, share);
}

/** Hide or show my profile to other members (db/047 set_profile_hidden). */
export async function setProfileHidden(hidden: boolean): Promise<{ ok: boolean; message?: string }> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  return setProfileHiddenAs(await createClient(), hidden);
}
