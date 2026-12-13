"use server";

import { revalidatePath } from "next/cache";
import { t } from "@/i18n";
import { deleteVersionAs, downloadVersionAs, type VersionFile } from "@/lib/account-core";
import { loadViewer } from "@/lib/profile";
import { createClient } from "@/lib/supabase/server";

type Result = { ok: true } | { ok: false; message: string };

export async function deleteVersion(id: string): Promise<Result> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  const res = await deleteVersionAs(await createClient(), viewer.id, id);
  if (!res.ok) return { ok: false, message: res.message ?? t("versions.errDelete") };
  revalidatePath("/account/resumes");
  return { ok: true };
}

/** One saved version as a Word or PDF file. */
export async function downloadVersion(id: string, format: "pdf" | "docx", phone: string): Promise<VersionFile> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  return downloadVersionAs(await createClient(), viewer, id, format, phone);
}
