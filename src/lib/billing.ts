// Paid plans through Stripe: which plan a member is on, the monthly limits, and the Stripe settings.
// Subscriptions are written only by the Stripe webhook (db/064, db/065); the site reads the member's own row.
import "server-only";
import { limitOf, type Metered, type PlanId } from "./plans";
import { createClient } from "./supabase/server";

// ---------- Stripe settings ----------
// The secret key says which Stripe mode it belongs to ("sk_test_..." sandbox, "sk_live_..." live).
const KEY = process.env.STRIPE_SECRET_KEY ?? "";
export const stripeMode: "test" | "live" = KEY.startsWith("sk_live_") || KEY.startsWith("rk_live_") ? "live" : "test";

/** Price ids (not secret) for each plan, per Stripe mode. */
// agent: empty until the Auto Apply plan's price is made in Stripe; until then the plan shows "Available soon" and the job
// agent stays part of Pro and Premium (lib/agent.ts agentAllowed).
const PRICES: Record<typeof stripeMode, Record<PaidPlan, string>> = {
  test: { pro: "price_1UkFrhIy5T5KVh8baaMNHvhZ", premium: "price_1UkFszIy5T5KVh8bb9nUDt6Y", agent: "" },
  live: { pro: "price_1UkdftRAgrr1LAS8mXbL61QZ", premium: "price_1UkdgmRAgrr1LAS8szRuODQM", agent: "" },
};
export const priceIds = PRICES[stripeMode];

export type PaidPlan = "pro" | "premium" | "agent";
export const PAID_PLANS: PaidPlan[] = ["pro", "premium", "agent"];

export function planForPrice(priceId: string): PaidPlan | null {
  if (!priceId) return null;
  return PAID_PLANS.find((p) => priceIds[p] === priceId) ?? null;
}

/**
 * Checkout is open when Stripe is set up, and the live site only takes real payments: a test key on the
 * production deployment leaves the plans "available soon", so test keys can never charge (or fail to charge) real people.
 */
export const paymentsOpen = Boolean(KEY && priceIds.pro && priceIds.premium && (process.env.VERCEL_ENV !== "production" || stripeMode === "live"));

/** A plan that can be bought now (the Auto Apply plan once its Stripe price is set). */
export const planOpen = (p: PaidPlan) => paymentsOpen && Boolean(priceIds[p]);
export const agentPlanOpen = planOpen("agent");

/** Stripe Managed Payments (Stripe is the seller of record and handles sales tax and VAT). STRIPE_MANAGED_PAYMENTS=off turns it off. */
export const managedPayments = process.env.STRIPE_MANAGED_PAYMENTS !== "off";

// ---------- the member's plan ----------
export type Membership = {
  plan: PlanId;
  /** Stripe's subscription status, or null on Free. */
  status: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  cancelAt: string | null;
  subscriptionId: string | null;
  customerId: string | null;
};

const FREE: Membership = { plan: "free", status: null, periodStart: null, periodEnd: null, cancelAt: null, subscriptionId: null, customerId: null };
// past_due: Stripe is still retrying the payment, so the plan stays on meanwhile; anything else (canceled, unpaid,
// incomplete, paused) means Free.
const ACTIVE = new Set(["active", "trialing", "past_due"]);

/** Db: the phone app passes its own signed-in client (it has no cookies); the website uses the cookie session. */
type Db = Awaited<ReturnType<typeof createClient>>;

export async function membership(userId: string, client?: Db): Promise<Membership> {
  try {
    const db = client ?? (await createClient());
    const { data } = await db
      .from("subscriptions")
      .select("plan, status, period_start, period_end, cancel_at, subscription_id, customer_id")
      .eq("user_id", userId)
      .maybeSingle();
    if (!data) return FREE;
    const row = data as { plan: PlanId; status: string; period_start: string | null; period_end: string | null; cancel_at: string | null; subscription_id: string; customer_id: string };
    return {
      plan: ACTIVE.has(row.status) ? row.plan : "free",
      status: row.status,
      periodStart: row.period_start,
      periodEnd: row.period_end,
      cancelAt: row.cancel_at,
      subscriptionId: row.subscription_id,
      customerId: row.customer_id,
    };
  } catch {
    return FREE; // table not there yet (before db/064): everyone is on Free
  }
}

/** The app stores' review accounts: made-up people. Auto Apply prepares for them but never contacts an employer. */
const DEMO_SUBSCRIPTIONS = new Set(["manual_apple_review", "manual_google_review"]);
export const DEMO_MESSAGE = "This is a demo account, so nothing is sent to a real employer.";
export async function isDemo(userId: string, client?: Db): Promise<boolean> {
  return DEMO_SUBSCRIPTIONS.has((await membership(userId, client)).subscriptionId ?? "");
}

/** Where this month's count starts: the paid plan's billing month, or the calendar month (UTC) on Free. */
export function monthStart(m: Membership, now = new Date()): Date {
  if (m.plan !== "free" && m.periodStart) return new Date(m.periodStart);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/** When the limits reset next. */
export function nextReset(m: Membership, now = new Date()): Date {
  if (m.plan !== "free" && m.periodEnd) return new Date(m.periodEnd);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/** Plan limits apply once members can buy a plan: until then nobody is limited by a plan they couldn't move up from. */
export const limitsOn = () => paymentsOpen;

export type Gate = { ok: true } | { ok: false; message: string };

const NAMES: Record<Metered, string> = {
  ats: "ATS checks",
  tailor: "tailored resumes",
  letter: "cover letters",
  badge: "skill badge tests",
  prep: "Interview preparation",
  agent: "applications prepared by Auto Apply",
};

function resetText(m: Membership): string {
  return nextReset(m).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
}

function blocked(m: Membership, key: Metered, limit: number): Gate {
  if (limit === 0) {
    if (key === "agent") return { ok: false, message: "The Auto Apply is part of the Auto Apply plan. See the plans at rolearch.com/pricing." };
    const plan = key === "prep" ? "Premium" : "Pro or Premium";
    return { ok: false, message: `${NAMES[key]} ${key === "prep" ? "is" : "are"} part of ${plan}. See the plans at rolearch.com/pricing.` };
  }
  const more = m.plan === "premium" || m.plan === "agent" ? "" : " For more, see the plans at rolearch.com/pricing.";
  return { ok: false, message: `You've used your ${limit} ${NAMES[key]} for this month. They reset on ${resetText(m)}.${more}` };
}

/** Counts one use of a monthly-limited feature if the member's plan allows it. Fails open if the database can't say. */
export async function countPlanUse(userId: string, key: "ats" | "tailor" | "letter", client?: Db, server = false): Promise<Gate> {
  if (!limitsOn()) return { ok: true };
  const m = await membership(userId, client);
  const limit = limitOf(m.plan, key);
  if (limit === 0) return blocked(m, key, 0);
  try {
    // client: the member's own database client when the call comes from the phone app (no website cookies).
    const db = client ?? (await createClient());
    // server: Auto Apply working in the background with the service key. use_plan only counts for a signed-in member
    // (it refuses everyone else, which reads as "limit reached"), so the same count is kept here.
    if (server) {
      const { count, error } = await db.from("plan_usage").select("at", { count: "exact", head: true }).eq("user_id", userId).eq("kind", key).gte("at", monthStart(m).toISOString());
      if (!error && Number.isFinite(limit) && (count ?? 0) >= limit) return blocked(m, key, limit);
      await db.from("plan_usage").insert({ user_id: userId, kind: key });
      return { ok: true };
    }
    const { data, error } = await db.rpc("use_plan", { p_kind: key, p_limit: Number.isFinite(limit) ? limit : null, p_since: monthStart(m).toISOString() });
    if (error) return { ok: true };
    return data === false ? blocked(m, key, limit) : { ok: true };
  } catch {
    return { ok: true };
  }
}

/** Interview preparation: included or not, no monthly count. */
export async function canPrep(userId: string, client?: Db): Promise<Gate> {
  if (!limitsOn()) return { ok: true };
  const m = await membership(userId, client);
  return limitOf(m.plan, "prep") > 0 ? { ok: true } : blocked(m, "prep", 0);
}

/** A new skill test counts toward the month; carrying on with one already open doesn't. */
export async function canStartBadge(userId: string, skill: string, level: string): Promise<Gate> {
  if (!limitsOn()) return { ok: true };
  const m = await membership(userId);
  const limit = limitOf(m.plan, "badge");
  if (!Number.isFinite(limit)) return { ok: true };
  try {
    const db = await createClient();
    const { data, error } = await db.rpc("skill_starts", { p_since: monthStart(m).toISOString(), p_skill: skill, p_level: level });
    if (error || !data) return { ok: true };
    const { started, open } = data as { started: number; open: boolean };
    return open || started < limit ? { ok: true } : blocked(m, "badge", limit);
  } catch {
    return { ok: true };
  }
}

/** This month's use of each counted feature, for the billing page. */
export async function usage(userId: string, m: Membership, client?: Db): Promise<Record<"ats" | "tailor" | "letter" | "badge" | "agent", number>> {
  const out = { ats: 0, tailor: 0, letter: 0, badge: 0, agent: 0 };
  try {
    const db = client ?? (await createClient());
    const since = monthStart(m).toISOString();
    const [rows, badges] = await Promise.all([
      db.from("plan_usage").select("kind").eq("user_id", userId).gte("at", since).limit(5000),
      db.rpc("skill_starts", { p_since: since, p_skill: "", p_level: "" }),
    ]);
    for (const r of (rows.data ?? []) as { kind: keyof typeof out }[]) if (r.kind in out) out[r.kind]++;
    out.badge = Number((badges.data as { started?: number } | null)?.started ?? 0);
    if (m.plan === "agent") {
      const { count } = await db.from("agent_picks").select("id", { count: "exact", head: true }).eq("user_id", userId).gte("prepared_at", since);
      out.agent = count ?? 0;
    }
  } catch {
    // before db/064: show zeros
  }
  return out;
}
