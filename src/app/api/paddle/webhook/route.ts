import { NextResponse, type NextRequest } from "next/server";
import { planForPrice } from "@/lib/billing";
import { verifyPaddle } from "@/lib/paddle-signature";
import { supabaseUrl } from "@/lib/supabase/server";

// Paddle sends subscription events here (Developer tools > Notifications). Each is checked against the
// destination's secret key, then saved through apply_paddle_subscription (db/064), which applies an event once and
// ignores events older than the one already saved. Anything but a 2xx makes Paddle retry, so only a real failure
// to save returns 500; events this site doesn't use get a 200.

const EVENTS = new Set(["subscription.created", "subscription.updated", "subscription.activated", "subscription.canceled", "subscription.paused", "subscription.resumed", "subscription.past_due", "subscription.trialing"]);

type Subscription = {
  id: string;
  status: string;
  customer_id: string;
  items?: { price?: { id?: string } }[];
  current_billing_period?: { starts_at?: string; ends_at?: string } | null;
  scheduled_change?: { action?: string; effective_at?: string } | null;
  canceled_at?: string | null;
  custom_data?: { user_id?: string } | null;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(request: NextRequest) {
  const secret = process.env.PADDLE_WEBHOOK_SECRET;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret || !serviceKey) return NextResponse.json({ error: "not configured" }, { status: 503 });
  const body = await request.text();
  if (!verifyPaddle(request.headers.get("paddle-signature") ?? "", body, secret)) return NextResponse.json({ error: "bad signature" }, { status: 401 });

  let event: { event_id?: string; event_type?: string; occurred_at?: string; data?: Subscription };
  try {
    event = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: "bad body" }, { status: 400 });
  }
  if (!event.event_type || !EVENTS.has(event.event_type) || !event.data?.id || !event.event_id) return NextResponse.json({ ok: true, ignored: true });

  const s = event.data;
  const priceId = s.items?.[0]?.price?.id ?? "";
  const plan = planForPrice(priceId);
  if (!plan) {
    console.error("[paddle webhook] unknown price", priceId, "on", s.id);
    return NextResponse.json({ ok: true, ignored: "unknown price" });
  }
  const userId = s.custom_data?.user_id && UUID.test(s.custom_data.user_id) ? s.custom_data.user_id : null;
  const cancelAt = s.scheduled_change?.action === "cancel" ? (s.scheduled_change.effective_at ?? null) : s.status === "canceled" ? (s.canceled_at ?? null) : null;

  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/apply_paddle_subscription`, {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      p_event_id: event.event_id,
      p_occurred: event.occurred_at ?? new Date().toISOString(),
      p_user: userId,
      p_subscription: s.id,
      p_customer: s.customer_id,
      p_price: priceId,
      p_plan: plan,
      p_status: s.status,
      p_period_start: s.current_billing_period?.starts_at ?? null,
      p_period_end: s.current_billing_period?.ends_at ?? null,
      p_cancel_at: cancelAt,
    }),
    cache: "no-store",
  });
  if (!res.ok) {
    console.error("[paddle webhook] save failed", res.status, (await res.text()).slice(0, 300));
    return NextResponse.json({ error: "save failed" }, { status: 500 });
  }
  const outcome = await res.json();
  if (outcome === "no member") console.error("[paddle webhook] no member for", s.id, "user", userId);
  return NextResponse.json({ ok: true, outcome });
}
