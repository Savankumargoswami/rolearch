"use server";

import { revalidatePath } from "next/cache";
import { t } from "@/i18n";
import { savePreferencesAs, setOpenToWorkAs } from "@/lib/account-core";
import type { Preferences } from "@/lib/preferences";
import { loadViewer } from "@/lib/profile";
import { createClient } from "@/lib/supabase/server";

/** Saves the member's job preferences (target roles, experience range, locations, work arrangement). */
export async function savePreferences(input: Preferences): Promise<{ ok: boolean; message?: string }> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  const res = await savePreferencesAs(await createClient(), viewer.id, input);
  if (res.ok) {
    revalidatePath("/discover");
    revalidatePath("/gaps");
  }
  return res;
}

/** Open to work: lets verified employers find the member in talent search (off unless they switch it on). */
export async function setOpenToWork(on: boolean): Promise<{ ok: boolean; message?: string }> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  return setOpenToWorkAs(await createClient(), viewer, on);
}
