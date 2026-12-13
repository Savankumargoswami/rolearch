// Follow notifications and direct messages (db/066), read with the signed-in member's own session (row-level
// security applies). Two members can message only while they follow each other; send_message() enforces it.
import "server-only";
import webpush from "web-push";
import { ago } from "./social";
import { dataKey } from "./supabase/data-key";
import { createClient, supabaseUrl } from "./supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** On everywhere except production, where it waits for MESSAGING=on (so staging and local dev always have it). */
export const messagingOn = process.env.MESSAGING === "on" || process.env.VERCEL_ENV !== "production";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type Person = { id: string; name: string; headline: string; avatarUrl: string };
type ProfileRow = { id: string; full_name: string | null; company_name: string | null; account_type: string | null; headline: string | null; avatar_url: string | null };
const PERSON_COLUMNS = "id, full_name, company_name, account_type, headline, avatar_url";
const toPerson = (r: ProfileRow): Person => ({
  id: r.id,
  name: (r.account_type === "company" ? r.company_name || r.full_name : r.full_name || r.company_name) || "Rolearch member",
  headline: r.headline ?? "",
  avatarUrl: r.avatar_url ?? "",
});

async function people(supabase: Supabase, ids: string[]): Promise<Map<string, Person>> {
  if (!ids.length) return new Map();
  const { data } = await supabase.from("profiles").select(PERSON_COLUMNS).in("id", [...new Set(ids)]);
  return new Map(((data ?? []) as ProfileRow[]).map((r) => [r.id, toPerson(r)]));
}

export async function loadPerson(supabase: Supabase, id: string): Promise<Person | null> {
  if (!UUID.test(id)) return null;
  return (await people(supabase, [id])).get(id) ?? null;
}

export type InboxCounts = { messages: number; notifications: number };
export async function inboxCounts(supabase: Supabase): Promise<InboxCounts> {
  const { data } = await supabase.rpc("inbox_counts");
  const row = (Array.isArray(data) ? data[0] : data) as InboxCounts | null;
  return { messages: row?.messages ?? 0, notifications: row?.notifications ?? 0 };
}

export type ConversationItem = { with: Person; preview: string; mine: boolean; unread: boolean; ago: string; at: string };

export async function listConversations(supabase: Supabase, me: string): Promise<ConversationItem[]> {
  const { data, error } = await supabase
    .from("conversations")
    .select("user_a, user_b, last_message_at, last_sender, last_preview, a_read_at, b_read_at")
    .order("last_message_at", { ascending: false })
    .limit(100);
  if (error) {
    console.error("[messages] inbox failed:", error.message);
    return [];
  }
  type Row = { user_a: string; user_b: string; last_message_at: string; last_sender: string | null; last_preview: string; a_read_at: string | null; b_read_at: string | null };
  const rows = (data as Row[]).filter((r) => r.last_sender);
  const others = rows.map((r) => (r.user_a === me ? r.user_b : r.user_a));
  const who = await people(supabase, others);
  const now = Date.now();
  return rows.flatMap((r, i) => {
    const person = who.get(others[i]);
    if (!person) return [];
    const readAt = r.user_a === me ? r.a_read_at : r.b_read_at;
    return [{ with: person, preview: r.last_preview, mine: r.last_sender === me, unread: r.last_sender !== me && (!readAt || readAt < r.last_message_at), ago: ago(r.last_message_at, now), at: r.last_message_at }];
  });
}

export type Message = { id: string; mine: boolean; body: string; at: string };

/** The newest messages with one member, oldest first. */
export async function loadThread(supabase: Supabase, me: string, other: string, limit = 100): Promise<Message[]> {
  const [a, b] = me < other ? [me, other] : [other, me];
  const { data: conv } = await supabase.from("conversations").select("id").eq("user_a", a).eq("user_b", b).maybeSingle();
  if (!conv) return [];
  const { data, error } = await supabase.from("messages").select("id, sender_id, body, created_at").eq("conversation_id", conv.id).order("created_at", { ascending: false }).limit(limit);
  if (error) {
    console.error("[messages] thread failed:", error.message);
    return [];
  }
  return (data as { id: string; sender_id: string; body: string; created_at: string }[]).reverse().map((m) => ({ id: m.id, mine: m.sender_id === me, body: m.body, at: m.created_at }));
}

export async function canMessage(supabase: Supabase, other: string): Promise<boolean> {
  const { data } = await supabase.rpc("can_message", { p_with: other });
  return data === true;
}

/** Whether the viewer blocked this member (row-level security shows only the viewer's own blocks). */
export async function hasBlocked(supabase: Supabase, other: string): Promise<boolean> {
  const { data } = await supabase.from("blocks").select("blocked_id").eq("blocked_id", other).maybeSingle();
  return Boolean(data);
}

export type NotificationItem = { id: string; kind: "follow" | "mutual"; actor: Person; unread: boolean; ago: string; youFollow: boolean };

export async function listNotifications(supabase: Supabase, me: string): Promise<NotificationItem[]> {
  const { data, error } = await supabase.from("notifications").select("id, kind, actor_id, created_at, read_at").order("created_at", { ascending: false }).limit(60);
  if (error) {
    console.error("[notifications] list failed:", error.message);
    return [];
  }
  type Row = { id: string; kind: "follow" | "mutual"; actor_id: string; created_at: string; read_at: string | null };
  const rows = data as Row[];
  const actors = rows.map((r) => r.actor_id);
  const [who, { data: mine }] = await Promise.all([
    people(supabase, actors),
    actors.length ? supabase.from("follows").select("following_id").eq("follower_id", me).in("following_id", [...new Set(actors)]) : Promise.resolve({ data: [] }),
  ]);
  const following = new Set(((mine ?? []) as { following_id: string }[]).map((f) => f.following_id));
  const now = Date.now();
  return rows.flatMap((r) => {
    const actor = who.get(r.actor_id);
    return actor ? [{ id: r.id, kind: r.kind, actor, unread: !r.read_at, ago: ago(r.created_at, now), youFollow: following.has(r.actor_id) }] : [];
  });
}

export async function blockedMembers(supabase: Supabase): Promise<Person[]> {
  const { data } = await supabase.from("blocks").select("blocked_id").order("created_at", { ascending: false }).limit(200);
  const ids = ((data ?? []) as { blocked_id: string }[]).map((b) => b.blocked_id);
  const who = await people(supabase, ids);
  return ids.flatMap((id) => who.get(id) ?? []);
}

export type NotifyPrefs = { emailMessages: boolean; pushSocial: boolean };
export async function loadNotifyPrefs(supabase: Supabase): Promise<NotifyPrefs> {
  const { data } = await supabase.from("notify_prefs").select("email_messages, push_social").maybeSingle();
  return { emailMessages: data?.email_messages ?? true, pushSocial: data?.push_social ?? true };
}

/** Sends a short notification to a member's devices (never the message text). Failures are logged, not thrown. */
export async function pushTo(userId: string, payload: { title: string; body: string; url: string; tag: string }) {
  await Promise.all([webPush(userId, payload), appPush(userId, payload)]);
}

type Payload = { title: string; body: string; url: string; tag: string };

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: dataKey, "Content-Type": "application/json" },
    body: JSON.stringify(args),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`${name} ${res.status}`);
  return (res.status === 204 ? null : await res.json()) as T;
}

/** Browsers and installed web apps (web push, db/066). */
async function webPush(userId: string, payload: Payload) {
  const secret = process.env.POST_REVIEW_SECRET;
  const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
  const privateKey = process.env.VAPID_PRIVATE_KEY;
  if (!secret || !publicKey || !privateKey || !supabaseUrl || !dataKey) return;
  try {
    const devices = await rpc<{ endpoint: string; p256dh: string; auth: string }[]>("social_push_targets", { p_secret: secret, p_user: userId });
    if (!devices.length) return;
    webpush.setVapidDetails("mailto:noreply@rolearch.com", publicKey, privateKey);
    const body = JSON.stringify(payload);
    await Promise.all(
      devices.map((d) =>
        webpush.sendNotification({ endpoint: d.endpoint, keys: { p256dh: d.p256dh, auth: d.auth } }, body, { TTL: 86_400, urgency: "normal" }).catch(() => undefined),
      ),
    );
  } catch (e) {
    console.error("[push] social push failed:", e instanceof Error ? e.message : e);
  }
}

/**
 * The Rolearch phone app (db/067), through Expo's push service (which hands it to Apple or Google). Like web push,
 * only the alert's title goes out, never message text. EXPO_ACCESS_TOKEN is optional (only if push security is on).
 */
async function appPush(userId: string, payload: Payload) {
  const secret = process.env.POST_REVIEW_SECRET;
  if (!secret || !supabaseUrl || !dataKey) return;
  try {
    const rows = await rpc<{ token: string }[]>("app_push_targets", { p_secret: secret, p_user: userId });
    await expoPush(rows.map((r) => ({ to: r.token, title: payload.title, body: payload.body, url: payload.url, tag: payload.tag, channel: "social" })));
  } catch (e) {
    console.error("[push] app push failed:", e instanceof Error ? e.message : e);
  }
}

export type ExpoMessage = { to: string; title: string; body: string; url: string; tag: string; channel: "social" | "jobs" };

/** Sends alerts to phones through Expo (100 per request), then forgets tokens of phones that removed the app. */
export async function expoPush(messages: ExpoMessage[]): Promise<{ sent: number; gone: number }> {
  const secret = process.env.POST_REVIEW_SECRET;
  let sent = 0;
  const gone: string[] = [];
  for (let i = 0; i < messages.length; i += 100) {
    const batch = messages.slice(i, i + 100);
    const res = await fetch("https://exp.host/--/api/v2/push/send", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(process.env.EXPO_ACCESS_TOKEN ? { Authorization: `Bearer ${process.env.EXPO_ACCESS_TOKEN}` } : {}),
      },
      body: JSON.stringify(batch.map((m) => ({ to: m.to, title: m.title, body: m.body, data: { url: m.url }, sound: "default", channelId: m.channel, collapseId: m.tag }))),
    });
    if (!res.ok) throw new Error(`expo ${res.status}`);
    const { data } = (await res.json()) as { data?: { status: string; details?: { error?: string } }[] };
    batch.forEach((m, j) => {
      if (data?.[j]?.status === "ok") sent++;
      else if (data?.[j]?.details?.error === "DeviceNotRegistered") gone.push(m.to);
    });
  }
  if (gone.length && secret) await rpc("drop_push_tokens", { p_secret: secret, p_tokens: gone });
  return { sent, gone: gone.length };
}
