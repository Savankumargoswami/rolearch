"use server";

import { revalidatePath } from "next/cache";
import { t } from "@/i18n";
import type { ApplicationInput } from "@/lib/application-form";
import { applyAs, type ApplyResult } from "@/lib/apply-core";
import { loadViewer } from "@/lib/profile";
import { createClient } from "@/lib/supabase/server";

export type { ApplyResult };

/** Applies with the member's Rolearch profile and the job's application form (see applyAs). */
export async function applyToJob(jobId: string, input: ApplicationInput): Promise<ApplyResult> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  const r = await applyAs(await createClient(), viewer, jobId, input);
  if (r.ok) {
    revalidatePath("/tracker");
    revalidatePath(`/jobs/${jobId}`);
  }
  return r;
}

export async function withdrawApplication(appId: string): Promise<ApplyResult> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  const db = await createClient();
  const { error } = await db.rpc("withdraw_application", { p_app: appId });
  if (error) return { ok: false, message: t("apply.errSave") };
  revalidatePath("/tracker");
  return { ok: true };
}
