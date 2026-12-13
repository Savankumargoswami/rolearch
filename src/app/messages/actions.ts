"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { t } from "@/i18n";
import { setNotifyPrefAs, unblockAs } from "@/lib/account-core";
import { loadThread, type Message, messagingOn, pushTo, UUID } from "@/lib/messaging";
import { createClient } from "@/lib/supabase/server";

async function me() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, user };
}

export type SendResult = { ok: true; messages: Message[] } | { ok: false; message: string };

const errText = (raw: string) =>
  raw.includes("not_mutual") ? t("inbox.errNotMutual") : raw.includes("blocked") ? t("inbox.errBlocked") : raw.includes("slow_down") ? t("inbox.errSlowDown") : raw.includes("bad_body") ? t("inbox.errBody") : t("inbox.errSend");

/** Sends a message to a member you follow who follows you back; returns the updated thread. */
export async function sendMessage(to: string, body: string): Promise<SendResult> {
  if (!messagingOn || !UUID.test(to)) return { ok: false, message: t("inbox.errSend") };
  const text = String(body ?? "").trim();
  if (!text || text.length > 2000) return { ok: false, message: t("inbox.errBody") };
  const { supabase, user } = await me();
  if (!user) return { ok: false, message: t("profile.errSignedOut") };
  const { error } = await supabase.rpc("send_message", { p_to: to, p_body: text });
  if (error) {
    if (!/not_mutual|blocked|slow_down|bad_body/.test(error.message)) console.error("[messages] send failed:", error.message);
    return { ok: false, message: errText(error.message) };
  }
  const { data: sender } = await supabase.from("profiles").select("full_name").eq("id", user.id).maybeSingle();
  const name = sender?.full_name || t("social.member");
  after(() => pushTo(to, { title: t("inbox.pushTitle", { name }), body: t("inbox.pushBody"), url: `/messages/${user.id}`, tag: `dm-${user.id}` }));
  revalidatePath("/messages");
  return { ok: true, messages: await loadThread(supabase, user.id, to) };
}

/** The open conversation asks for new messages every few seconds while the tab is visible; also marks them read. */
export async function pollThread(other: string, lastId: string | null): Promise<Message[] | null> {
  if (!messagingOn || !UUID.test(other)) return null;
  const { supabase, user } = await me();
  if (!user) return null;
  const messages = await loadThread(supabase, user.id, other);
  if (messages.at(-1)?.id === lastId) return null;
  await supabase.rpc("mark_conversation_read", { p_with: other });
  return messages;
}

export async function deleteMessage(id: string): Promise<{ ok: boolean }> {
  if (!UUID.test(id)) return { ok: false };
  const { supabase, user } = await me();
  if (!user) return { ok: false };
  const { error, count } = await supabase.from("messages").delete({ count: "exact" }).eq("id", id).eq("sender_id", user.id);
  return { ok: !error && count === 1 };
}

export async function reportMessage(id: string, reason: string): Promise<{ ok: boolean }> {
  if (!UUID.test(id)) return { ok: false };
  const { supabase, user } = await me();
  if (!user) return { ok: false };
  const { error } = await supabase.rpc("report_message", { p_message: id, p_reason: String(reason ?? "").slice(0, 500) });
  if (error) console.error("[messages] report failed:", error.message);
  return { ok: !error };
}

export async function blockMember(id: string): Promise<{ ok: boolean }> {
  if (!UUID.test(id)) return { ok: false };
  const { supabase, user } = await me();
  if (!user || user.id === id) return { ok: false };
  const { error } = await supabase.rpc("block_member", { p_id: id });
  if (error) console.error("[messages] block failed:", error.message);
  revalidatePath("/messages");
  return { ok: !error };
}

export async function unblockMember(id: string): Promise<{ ok: boolean }> {
  const { supabase, user } = await me();
  if (!user) return { ok: false };
  const res = await unblockAs(supabase, user.id, id);
  revalidatePath("/account/privacy");
  return res;
}

export async function setNotifyPref(key: "email_messages" | "push_social", on: boolean): Promise<{ ok: boolean }> {
  const { supabase, user } = await me();
  if (!user) return { ok: false };
  return setNotifyPrefAs(supabase, user.id, key, on);
}
