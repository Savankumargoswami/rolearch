"use server";

import { revalidatePath } from "next/cache";
import { t } from "@/i18n";
import { setNewsletterAs } from "@/lib/account-core";
import { loadViewer } from "@/lib/profile";
import { createClient } from "@/lib/supabase/server";
import { unsubscribe } from "@/lib/newsletter";

export async function setNewsletter(subscribed: boolean, category: string): Promise<{ ok: boolean; message?: string }> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  const res = await setNewsletterAs(await createClient(), viewer.id, subscribed, category);
  if (res.ok) revalidatePath("/account");
  return res;
}

export async function unsubscribeToken(token: string): Promise<boolean> {
  return unsubscribe(token);
}
