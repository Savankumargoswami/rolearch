import { NextResponse, type NextRequest } from "next/server";
import { messagingOn } from "@/lib/messaging";
import { dataKey } from "@/lib/supabase/data-key";
import { supabaseUrl } from "@/lib/supabase/server";

// Vercel calls this every 30 minutes (vercel.json) with "Authorization: Bearer $CRON_SECRET". Members with messages
// unread for 30+ minutes get one short email ("Maya sent you a message"), at most once every 6 hours, and never the
// message text. Members turn it off in Settings and privacy (db/066 notify_prefs).

const SITE = "https://www.rolearch.com";
type Row = { user_id: string; email: string; first_name: string; senders: string[]; conversations: number };

async function rpc<T>(name: string, body: object): Promise<T> {
  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { apikey: dataKey, "Content-Type": "application/json" },
    body: JSON.stringify(body),
    cache: "no-store",
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${name} failed: ${res.status} ${text.slice(0, 200)}`);
  return (text ? JSON.parse(text) : null) as T;
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

function who(senders: string[]) {
  const names = [...new Set(senders)];
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names[0]}, ${names[1]} and ${names.length - 2} more`;
}

function mail(r: Row) {
  const from = who(r.senders);
  const subject = r.senders.length === 1 ? `${from} sent you a message on Rolearch` : `New messages from ${from}`;
  const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111;max-width:560px">
<p style="font-size:17px">Hi${r.first_name ? ` ${esc(r.first_name)}` : ""}, <strong>${esc(from)}</strong> ${r.senders.length === 1 ? "sent you a message" : "sent you messages"} on Rolearch.</p>
<p><a href="${SITE}/messages" style="display:inline-block;background:#0e1f2f;color:#fff;padding:10px 16px;border-radius:999px;text-decoration:none;font-weight:600">Read ${r.senders.length === 1 ? "it" : "them"}</a></p>
<p style="color:#888;font-size:12px">You get this because you have unread messages on Rolearch. Turn these emails off in <a href="${SITE}/account/privacy" style="color:#888">Settings and privacy</a>.</p></div>`;
  return { from: "Rolearch <noreply@rolearch.com>", to: [r.email], subject, html };
}

export async function GET(request: NextRequest) {
  const cron = process.env.CRON_SECRET;
  if (!cron || request.headers.get("authorization") !== `Bearer ${cron}`) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!messagingOn) return NextResponse.json({ ok: true, skipped: "messaging off" });
  const p_secret = process.env.POST_REVIEW_SECRET;
  const key = process.env.RESEND_API_KEY;
  if (!supabaseUrl || !dataKey || !p_secret) return NextResponse.json({ error: "not configured" }, { status: 500 });
  try {
    const rows = await rpc<Row[]>("message_digest", { p_secret });
    if (!rows.length) return NextResponse.json({ ok: true, sent: 0 });
    if (!key) return NextResponse.json({ ok: true, due: rows.length, sent: 0, note: "no RESEND_API_KEY" });
    const sent: string[] = [];
    const errors: string[] = [];
    for (let i = 0; i < rows.length; i += 100) {
      const batch = rows.slice(i, i + 100);
      const res = await fetch("https://api.resend.com/emails/batch", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(batch.map(mail)),
      });
      if (res.ok) sent.push(...batch.map((r) => r.user_id));
      else errors.push(`${res.status} ${(await res.text()).slice(0, 200)}`);
    }
    if (sent.length) await rpc("message_digest_sent", { p_secret, p_users: sent });
    return NextResponse.json({ ok: !errors.length, sent: sent.length, errors });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
