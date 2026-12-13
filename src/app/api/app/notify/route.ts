import type { NextRequest } from "next/server";
import { after } from "next/server";
import { t } from "@/i18n";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { messagingOn, pushTo, UUID } from "@/lib/messaging";

export const OPTIONS = preflight;

// The app sends messages and follows straight to Supabase (row-level security checks them), then calls this so the
// other member gets the same phone/web alert the website sends. Each alert is only sent if what it announces really
// just happened (a follow or message from this member in the last 2 minutes), so it can't be used to spam alerts.
const FRESH_MS = 2 * 60_000;

export async function POST(request: NextRequest) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const input = (await request.json().catch(() => null)) as { kind?: string; to?: string } | null;
  const to = String(input?.to ?? "");
  if (!messagingOn || !UUID.test(to) || to === auth.id) return json({ ok: false }, 400);
  const { db, id } = auth;
  const since = new Date(Date.now() - FRESH_MS).toISOString();
  const { data: me } = await db.from("profiles").select("full_name").eq("id", id).maybeSingle();
  const name = me?.full_name || t("social.member");

  if (input?.kind === "message") {
    const [a, b] = [id, to].sort();
    const { data: convo } = await db.from("conversations").select("id").eq("user_a", a).eq("user_b", b).maybeSingle();
    const { data: last } = convo
      ? await db.from("messages").select("id").eq("conversation_id", convo.id).eq("sender_id", id).gte("created_at", since).limit(1).maybeSingle()
      : { data: null };
    if (!last) return json({ ok: false }, 409);
    after(() => pushTo(to, { title: t("inbox.pushTitle", { name }), body: t("inbox.pushBody"), url: `/messages/${id}`, tag: `dm-${id}` }));
    return json({ ok: true });
  }

  if (input?.kind === "follow") {
    const [{ data: follow }, { data: back }] = await Promise.all([
      db.from("follows").select("created_at").eq("follower_id", id).eq("following_id", to).gte("created_at", since).maybeSingle(),
      db.from("follows").select("follower_id").eq("follower_id", to).eq("following_id", id).maybeSingle(),
    ]);
    if (!follow) return json({ ok: false }, 409);
    after(() =>
      back
        ? pushTo(to, { title: t("notify.pushMutual", { name }), body: t("notify.pushMutualBody"), url: `/messages/${id}`, tag: `follow-${id}` })
        : pushTo(to, { title: t("notify.pushFollow", { name }), body: t("notify.pushFollowBody"), url: "/notifications", tag: `follow-${id}` }),
    );
    return json({ ok: true });
  }
  return json({ ok: false }, 400);
}
