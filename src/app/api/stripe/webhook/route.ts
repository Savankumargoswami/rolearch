import { NextResponse, type NextRequest } from "next/server";
import { planForPrice } from "@/lib/billing";
import { stripe, verifyStripe } from "@/lib/stripe";
import { supabaseUrl } from "@/lib/supabase/server";

// Stripe sends subscription events here (Developers > Webhooks). Each is checked against the endpoint's signing secret.
// Stripe doesn't promise events arrive in order, so the subscription is read fresh from Stripe and that current state is
// saved through apply_subscription (db/065), which applies an event id once. Anything but a 2xx makes Stripe retry, so
// only a real failure returns 500; events this site doesn't use get a 200.

const EVENTS = new Set([
  "checkout.session.completed",
  "customer.subscription.created",
  "customer.subscription.updated",
  "customer.subscription.deleted",
  "customer.subscription.paused",
  "customer.subscription.resumed",
]);

type Subscription = {
  id: string;
  status: string;
  customer: string | { id: string };
  items?: { data?: { price?: { id?: string }; current_period_start?: number; current_period_end?: number }[] };
  cancel_at?: number | null;
  cancel_at_period_end?: boolean;
  canceled_at?: number | null;
  ended_at?: number | null;
  metadata?: Record<string, string> | null;
};

type Event = {
  id?: string;
  type?: string;
  data?: { object?: { id?: string; object?: string; subscription?: string | { id: string } | null; client_reference_id?: string | null } };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const iso = (unix?: number | null) => (unix ? new Date(unix * 1000).toISOString() : null);

export async function POST(request: NextRequest) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret || !serviceKey || !process.env.STRIPE_SECRET_KEY) return NextResponse.json({ error: "not configured" }, { status: 503 });
  const body = await request.text();
  if (!verifyStripe(request.headers.get("stripe-signature") ?? "", body, secret)) return NextResponse.json({ error: "bad signature" }, { status: 401 });

  let event: Event;
  try {
    event = JSON.parse(body);
  } catch {
    return NextResponse.json({ error: "bad body" }, { status: 400 });
  }
  const obj = event.data?.object;
  if (!event.id || !event.type || !EVENTS.has(event.type) || !obj) return NextResponse.json({ ok: true, ignored: true });

  // checkout.session.completed carries the subscription id and our member id; the subscription events carry the subscription.
  const ref = obj.object === "checkout.session" ? obj.subscription : obj.id;
  const subId = typeof ref === "string" ? ref : ref?.id;
  if (!subId) return NextResponse.json({ ok: true, ignored: "no subscription" });

  const s = await stripe<Subscription>(`/subscriptions/${encodeURIComponent(subId)}`);
  if (!s) return NextResponse.json({ error: "couldn't read the subscription" }, { status: 500 });

  const item = s.items?.data?.[0];
  const priceId = item?.price?.id ?? "";
  const plan = planForPrice(priceId);
  if (!plan) {
    console.error("[stripe webhook] unknown price", priceId, "on", s.id);
    return NextResponse.json({ ok: true, ignored: "unknown price" });
  }
  const fromCheckout = obj.object === "checkout.session" ? obj.client_reference_id : null;
  const candidate = s.metadata?.user_id || fromCheckout || "";
  const userId = UUID.test(candidate) ? candidate : null;
  const periodEnd = iso(item?.current_period_end);
  const cancelAt = s.status === "canceled" ? iso(s.ended_at ?? s.canceled_at) : s.cancel_at ? iso(s.cancel_at) : s.cancel_at_period_end ? periodEnd : null;

  const res = await fetch(`${supabaseUrl}/rest/v1/rpc/apply_subscription`, {
    method: "POST",
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      p_event_id: event.id,
      // the state was just read from Stripe, so it is at least as new as anything saved before
      p_occurred: new Date().toISOString(),
      p_user: userId,
      p_subscription: s.id,
      p_customer: typeof s.customer === "string" ? s.customer : s.customer.id,
      p_price: priceId,
      p_plan: plan,
      p_status: s.status,
      p_period_start: iso(item?.current_period_start),
      p_period_end: periodEnd,
      p_cancel_at: cancelAt,
    }),
    cache: "no-store",
  });
  if (!res.ok) {
    console.error("[stripe webhook] save failed", res.status, (await res.text()).slice(0, 300));
    return NextResponse.json({ error: "save failed" }, { status: 500 });
  }
  const outcome = await res.json();
  if (outcome === "no member") console.error("[stripe webhook] no member for", s.id, "user", userId);
  return NextResponse.json({ ok: true, outcome });
}
