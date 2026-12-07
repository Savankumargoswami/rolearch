"use server";

import { revalidatePath } from "next/cache";
import { checkoutSettings, membership, paddle } from "@/lib/billing";
import { loadViewer } from "@/lib/profile";

export type CheckoutStart =
  | { ok: true; token: string; env: "sandbox" | "production"; priceId: string; email: string; userId: string }
  | { ok: false; reason: "signin" | "closed" | "company" | "subscribed" | "error"; message: string };

/** What the browser needs to open Paddle's checkout for a plan. Members already on a paid plan change it instead. */
export async function startCheckout(plan: "pro" | "premium"): Promise<CheckoutStart> {
  const settings = checkoutSettings();
  if (!settings) return { ok: false, reason: "closed", message: "Paid plans open in the coming weeks." };
  if (plan !== "pro" && plan !== "premium") return { ok: false, reason: "error", message: "Choose Pro or Premium." };
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, reason: "signin", message: "Create a free account first, then choose your plan." };
  if (viewer.accountType === "company") return { ok: false, reason: "company", message: "Plans are for job seekers' accounts. Company accounts post jobs for free." };
  const m = await membership(viewer.id);
  if (m.plan !== "free") return { ok: false, reason: "subscribed", message: "You already have a plan. Change it on your billing page." };
  return { ok: true, token: settings.token, env: settings.env, priceId: settings.prices[plan], email: viewer.email, userId: viewer.id };
}

/** A one-time link to Paddle's customer portal: payment method, invoices and cancelling. */
export async function openPortal(): Promise<{ ok: true; url: string } | { ok: false; message: string }> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: "Please sign in again." };
  const m = await membership(viewer.id);
  if (!m.customerId) return { ok: false, message: "There's no paid plan on this account." };
  const session = await paddle<{ urls?: { general?: { overview?: string } } }>(`/customers/${encodeURIComponent(m.customerId)}/portal-sessions`, {
    method: "POST",
    body: m.subscriptionId ? { subscription_ids: [m.subscriptionId] } : {},
  });
  const url = session?.urls?.general?.overview;
  return url ? { ok: true, url } : { ok: false, message: "Billing couldn't be opened just now. Please try again in a minute." };
}

/** Moves a paid plan between Pro and Premium. Paddle charges or credits the difference for the rest of the month. */
export async function changePlan(plan: "pro" | "premium"): Promise<{ ok: true } | { ok: false; message: string }> {
  const settings = checkoutSettings();
  const viewer = await loadViewer();
  if (!viewer || !settings) return { ok: false, message: "Please sign in again." };
  const m = await membership(viewer.id);
  if (!m.subscriptionId || m.plan === "free") return { ok: false, message: "There's no paid plan to change." };
  if (m.plan === plan) return { ok: true };
  const out = await paddle(`/subscriptions/${encodeURIComponent(m.subscriptionId)}`, {
    method: "PATCH",
    body: { items: [{ price_id: settings.prices[plan], quantity: 1 }], proration_billing_mode: "prorated_immediately" },
  });
  if (!out) return { ok: false, message: "Your plan couldn't be changed just now. Please try again in a minute." };
  revalidatePath("/account/billing");
  return { ok: true };
}
