// Paid plans through Paddle: which plan a member is on, the monthly limits, and calls to Paddle's API.
// Subscriptions are written only by the Paddle webhook (db/064); the site reads the member's own row.
import "server-only";
import { limitOf, type Metered, type PlanId } from "./plans";
import { createClient } from "./supabase/server";

// ---------- Paddle settings ----------
// The client-side token says which Paddle environment it belongs to ("test_..." sandbox, "live_..." live).
const TOKEN = process.env.NEXT_PUBLIC_PADDLE_CLIENT_TOKEN ?? "";
export const paddleEnv: "sandbox" | "production" = TOKEN.startsWith("live_") ? "production" : "sandbox";

/** Price ids (not secret) for each plan, per Paddle environment. */
const PRICES: Record<typeof paddleEnv, Record<"pro" | "premium", string>> = {
  sandbox: { pro: "pri_01m991vrv7bjpg1553wvmx08x4", premium: "pri_01m991y76ev56txw6sdcztynhw" },
  production: { pro: "", premium: "" },
};
export const priceIds = PRICES[paddleEnv];

export function planForPrice(priceId: string): "pro" | "premium" | null {
  return priceId && priceId === priceIds.pro ? "pro" : priceId && priceId === priceIds.premium ? "premium" : null;
}

/**
 * Checkout is open when Paddle is set up, and the live site only takes real payments: a sandbox token on the
 * production deployment leaves the plans "available soon", so test keys can never charge (or fail to charge) real people.
 */
export const paymentsOpen = Boolean(
  TOKEN && priceIds.pro && priceIds.premium && process.env.PADDLE_API_KEY && (process.env.VERCEL_ENV !== "production" || paddleEnv === "production"),
);

/** Client-side settings for Paddle.js, or null while checkout is closed. */
export function checkoutSettings(): { token: string; env: typeof paddleEnv; prices: Record<"pro" | "premium", string> } | null {
  return paymentsOpen ? { token: TOKEN, env: paddleEnv, prices: { ...priceIds } } : null;
}

const API = () => (paddleEnv === "production" ? "https://api.paddle.com" : "https://sandbox-api.paddle.com");

/** One call to Paddle's API with the server key. */
export async function paddle<T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T | null> {
  const key = process.env.PADDLE_API_KEY;
  if (!key) return null;
  try {
    const res = await fetch(`${API()}${path}`, {
      method: init.method ?? "GET",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      console.error("[paddle]", init.method ?? "GET", path, res.status, (await res.text()).slice(0, 300));
      return null;
    }
    return ((await res.json()) as { data: T }).data;
  } catch (e) {
    console.error("[paddle]", path, e instanceof Error ? e.message : e);
    return null;
  }
}

// ---------- the member's plan ----------
export type Membership = {
  plan: PlanId;
  /** Paddle's status, or null on Free. */
  status: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  cancelAt: string | null;
  subscriptionId: string | null;
  customerId: string | null;
};

const FREE: Membership = { plan: "free", status: null, periodStart: null, periodEnd: null, cancelAt: null, subscriptionId: null, customerId: null };
// past_due: Paddle is still retrying the payment, so the plan stays on meanwhile; paused and canceled mean Free.
const ACTIVE = new Set(["active", "trialing", "past_due"]);

export async function membership(userId: string): Promise<Membership> {
  try {
    const db = await createClient();
    const { data } = await db
      .from("subscriptions")
      .select("plan, status, period_start, period_end, cancel_at, paddle_subscription_id, paddle_customer_id")
      .eq("user_id", userId)
      .maybeSingle();
    if (!data) return FREE;
    const row = data as { plan: PlanId; status: string; period_start: string | null; period_end: string | null; cancel_at: string | null; paddle_subscription_id: string; paddle_customer_id: string };
    return {
      plan: ACTIVE.has(row.status) ? row.plan : "free",
      status: row.status,
      periodStart: row.period_start,
      periodEnd: row.period_end,
      cancelAt: row.cancel_at,
      subscriptionId: row.paddle_subscription_id,
      customerId: row.paddle_customer_id,
    };
  } catch {
    return FREE; // table not there yet (before db/064): everyone is on Free
  }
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
};

function resetText(m: Membership): string {
  return nextReset(m).toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });
}

function blocked(m: Membership, key: Metered, limit: number): Gate {
  if (limit === 0) {
    const plan = key === "prep" ? "Premium" : "Pro or Premium";
    return { ok: false, message: `${NAMES[key]} ${key === "prep" ? "is" : "are"} part of ${plan}. See the plans at rolearch.com/pricing.` };
  }
  const more = m.plan === "premium" ? "" : " For more, see the plans at rolearch.com/pricing.";
  return { ok: false, message: `You've used your ${limit} ${NAMES[key]} for this month. They reset on ${resetText(m)}.${more}` };
}

/** Counts one use of a monthly-limited feature if the member's plan allows it. Fails open if the database can't say. */
export async function countPlanUse(userId: string, key: "ats" | "tailor" | "letter"): Promise<Gate> {
  if (!limitsOn()) return { ok: true };
  const m = await membership(userId);
  const limit = limitOf(m.plan, key);
  if (limit === 0) return blocked(m, key, 0);
  try {
    const db = await createClient();
    const { data, error } = await db.rpc("use_plan", { p_kind: key, p_limit: Number.isFinite(limit) ? limit : null, p_since: monthStart(m).toISOString() });
    if (error) return { ok: true };
    return data === false ? blocked(m, key, limit) : { ok: true };
  } catch {
    return { ok: true };
  }
}

/** Interview preparation: included or not, no monthly count. */
export async function canPrep(userId: string): Promise<Gate> {
  if (!limitsOn()) return { ok: true };
  const m = await membership(userId);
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
export async function usage(userId: string, m: Membership): Promise<Record<"ats" | "tailor" | "letter" | "badge", number>> {
  const out = { ats: 0, tailor: 0, letter: 0, badge: 0 };
  try {
    const db = await createClient();
    const since = monthStart(m).toISOString();
    const [rows, badges] = await Promise.all([
      db.from("plan_usage").select("kind").eq("user_id", userId).gte("at", since).limit(5000),
      db.rpc("skill_starts", { p_since: since, p_skill: "", p_level: "" }),
    ]);
    for (const r of (rows.data ?? []) as { kind: keyof typeof out }[]) if (r.kind in out) out[r.kind]++;
    out.badge = Number((badges.data as { started?: number } | null)?.started ?? 0);
  } catch {
    // before db/064: show zeros
  }
  return out;
}
