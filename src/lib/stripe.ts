// Calls to Stripe's API with the secret key, and the webhook signature check. Plain fetch, no SDK.
import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/** Pinned so a change to the account's default API version can't change the shapes read below. */
const VERSION = "2025-03-31.basil";

type Params = Record<string, string | number | boolean | null | undefined>;

/** One call to Stripe's API. Bodies are form-encoded with Stripe's bracket keys, e.g. { "line_items[0][price]": "price_..." }. */
export async function stripe<T>(path: string, init: { method?: "GET" | "POST" | "DELETE"; params?: Params } = {}): Promise<T | null> {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  const method = init.method ?? "GET";
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(init.params ?? {})) if (v !== undefined && v !== null) form.append(k, String(v));
  const qs = method === "GET" && form.size ? `?${form}` : "";
  try {
    const res = await fetch(`https://api.stripe.com/v1${path}${qs}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, "Stripe-Version": VERSION, ...(method === "GET" ? {} : { "Content-Type": "application/x-www-form-urlencoded" }) },
      body: method === "GET" ? undefined : form,
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      console.error("[stripe]", method, path, res.status, (await res.text()).slice(0, 300));
      return null;
    }
    return (await res.json()) as T;
  } catch (e) {
    console.error("[stripe]", path, e instanceof Error ? e.message : e);
    return null;
  }
}

/**
 * Checks a Stripe-Signature header ("t=<unix>,v1=<hex>[,v1=...]"): HMAC-SHA256 of "<t>.<raw body>" with the
 * endpoint's signing secret, and the timestamp within five minutes so an old request can't be replayed.
 */
export function verifyStripe(header: string, body: string, secret: string, now = Date.now()): boolean {
  let t = "";
  const sigs: string[] = [];
  for (const part of header.split(",")) {
    const [k, v] = part.split("=", 2);
    if (k === "t") t = v ?? "";
    else if (k === "v1" && v) sigs.push(v);
  }
  const ts = Number(t);
  if (!t || !Number.isFinite(ts) || !sigs.length || Math.abs(now / 1000 - ts) > 300) return false;
  const want = Buffer.from(createHmac("sha256", secret).update(`${t}.${body}`).digest("hex"));
  return sigs.some((s) => {
    const got = Buffer.from(s);
    return got.length === want.length && timingSafeEqual(got, want);
  });
}
