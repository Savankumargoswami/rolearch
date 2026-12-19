import { NextResponse, type NextRequest } from "next/server";
import { dataKey } from "@/lib/supabase/data-key";
import { supabaseUrl } from "@/lib/supabase/server";

// Vercel calls this every 30 minutes (vercel.json) with "Authorization: Bearer $CRON_SECRET". New reports of posts,
// members and messages (db/066, db/068) go to the Rolearch team in one email, so each is seen within the day (App
// Store rule 1.2). A report is marked sent only after the email went out.

const SITE = "https://www.rolearch.com";
type Row = {
  id: string;
  kind: "post" | "member" | "message" | "comment";
  created_at: string;
  reason: string;
  body_copy: string;
  post_id: string | null;
  reporter_id: string;
  reporter_name: string;
  reported_id: string | null;
  reported_name: string;
};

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
const WHAT = { post: "Post", member: "Member", message: "Message", comment: "Comment" } as const;

function item(r: Row) {
  const reported = r.reported_id ? `<a href="${SITE}/u/${r.reported_id}">${esc(r.reported_name || "member")}</a>` : "deleted account";
  const by = `<a href="${SITE}/u/${r.reporter_id}">${esc(r.reporter_name || "member")}</a>`;
  const text = r.body_copy ? `<blockquote style="margin:8px 0;padding:8px 12px;border-left:3px solid #e0a35b;background:#f4f5f1;white-space:pre-wrap">${esc(r.body_copy.slice(0, 600))}</blockquote>` : "";
  const reason = r.reason ? `<p style="margin:4px 0;color:#555">Reason: ${esc(r.reason)}</p>` : "";
  const where = r.post_id ? ` · <a href="${SITE}/posts/${r.post_id}">view post</a>` : "";
  return `<li style="margin:0 0 18px"><strong>${WHAT[r.kind]}</strong> by ${reported}, reported by ${by} · ${new Date(r.created_at).toUTCString()}${where}${reason}${text}</li>`;
}

export async function GET(request: NextRequest) {
  const cron = process.env.CRON_SECRET;
  if (!cron || request.headers.get("authorization") !== `Bearer ${cron}`) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const p_secret = process.env.POST_REVIEW_SECRET;
  const key = process.env.RESEND_API_KEY;
  if (!supabaseUrl || !dataKey || !p_secret) return NextResponse.json({ error: "not configured" }, { status: 500 });
  try {
    const rows = await rpc<Row[]>("report_alerts", { p_secret });
    if (!rows.length) return NextResponse.json({ ok: true, sent: 0 });
    if (!key) return NextResponse.json({ ok: true, due: rows.length, sent: 0, note: "no RESEND_API_KEY" });
    const to = (process.env.REPORTS_TO ?? process.env.FEEDBACK_DIGEST_TO ?? "admin@rolearch.com").split(",").map((s) => s.trim()).filter(Boolean);
    const html = `<div style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;color:#111;max-width:640px">
<p style="font-size:17px"><strong>${rows.length} new ${rows.length === 1 ? "report" : "reports"}</strong> on Rolearch. Please review within 24 hours: remove the content or block the member if it breaks the rules.</p>
<ul style="padding-left:18px">${rows.map(item).join("")}</ul>
<p style="color:#888;font-size:12px">Sent every 30 minutes while there are new reports.</p></div>`;
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: "Rolearch <noreply@rolearch.com>", to, subject: `Rolearch: ${rows.length} new ${rows.length === 1 ? "report" : "reports"} to review`, html }),
    });
    if (!res.ok) return NextResponse.json({ error: `email ${res.status} ${(await res.text()).slice(0, 200)}` }, { status: 502 });
    await rpc("report_alerts_sent", { p_secret, p_ids: rows.map((r) => r.id) });
    return NextResponse.json({ ok: true, sent: rows.length });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
