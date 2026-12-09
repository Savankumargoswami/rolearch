"use server";

import { headers } from "next/headers";
import { managedPayments, membership, paymentsOpen, priceIds } from "@/lib/billing";
import { loadViewer } from "@/lib/profile";
import { stripe } from "@/lib/stripe";

export type CheckoutStart = { ok: true; url: string } | { ok: false; reason: "signin" | "closed" | "company" | "subscribed" | "error"; message: string };

/** This site's address, for Stripe's return links: the server action's own Origin (Next checks it matches the host). */
async function origin(): Promise<string> {
  const h = await headers();
  const o = h.get("origin");
  if (o && /^https?:\/\/[^/]+$/.test(o)) return o;
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "www.rolearch.com";
  return `${host.startsWith("localhost") ? "http" : "https"}://${host}`;
}

/** Opens a Stripe Checkout page for a plan and returns its address. Members already on a paid plan change it instead. */
export async function startCheckout(plan: "pro" | "premium"): Promise<CheckoutStart> {
  if (!paymentsOpen) return { ok: false, reason: "closed", message: "Paid plans open in the coming weeks." };
  if (plan !== "pro" && plan !== "premium") return { ok: false, reason: "error", message: "Choose Pro or Premium." };
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, reason: "signin", message: "Create a free account first, then choose your plan." };
  if (viewer.accountType === "company") return { ok: false, reason: "company", message: "Plans are for job seekers' accounts. Company accounts post jobs for free." };
  const m = await membership(viewer.id);
  if (m.plan !== "free") return { ok: false, reason: "subscribed", message: "You already have a plan. Change it on your billing page." };
  const site = await origin();
  const session = await stripe<{ url?: string }>("/checkout/sessions", {
    method: "POST",
    params: {
      mode: "subscription",
      "line_items[0][price]": priceIds[plan],
      "line_items[0][quantity]": 1,
      "managed_payments[enabled]": managedPayments,
      // a member coming back after cancelling keeps their Stripe customer (and its invoices); otherwise Checkout makes one
      ...(m.customerId ? { customer: m.customerId } : { customer_email: viewer.email }),
      client_reference_id: viewer.id,
      "subscription_data[metadata][user_id]": viewer.id,
      allow_promotion_codes: true,
      // a 100%-off code brings the total to $0: then Checkout doesn't ask for a card
      payment_method_collection: "if_required",
      success_url: `${site}/account/billing?welcome=1`,
      cancel_url: `${site}/pricing`,
    },
  });
  return session?.url ? { ok: true, url: session.url } : { ok: false, reason: "error", message: "Checkout couldn't open just now. Please try again in a minute." };
}

/** A one-time link to Stripe's customer portal: payment method, invoices and cancelling. */
export async function openPortal(): Promise<{ ok: true; url: string } | { ok: false; message: string }> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: "Please sign in again." };
  const m = await membership(viewer.id);
  if (!m.customerId) return { ok: false, message: "There's no paid plan on this account." };
  const session = await stripe<{ url?: string }>("/billing_portal/sessions", {
    method: "POST",
    params: { customer: m.customerId, return_url: `${await origin()}/account/billing` },
  });
  return session?.url ? { ok: true, url: session.url } : { ok: false, message: "Billing couldn't be opened just now. Please try again in a minute." };
}

/**
 * Moves a paid plan between Pro and Premium on Stripe's own confirmation page (the customer portal), which shows the
 * prorated amount and takes the payment. (Changing it straight through the API leaves the change pending under Managed
 * Payments, because the difference has to be paid through Link first.)
 */
export async function changePlan(plan: "pro" | "premium"): Promise<{ ok: true; url: string } | { ok: false; message: string }> {
  const viewer = await loadViewer();
  if (!viewer || !paymentsOpen || (plan !== "pro" && plan !== "premium")) return { ok: false, message: "Please sign in again." };
  const m = await membership(viewer.id);
  if (!m.subscriptionId || !m.customerId || m.plan === "free") return { ok: false, message: "There's no paid plan to change." };
  if (m.plan === plan) return { ok: false, message: `You're already on ${plan === "pro" ? "Pro" : "Premium"}.` };
  const failed = { ok: false as const, message: "Your plan couldn't be changed just now. Please try again in a minute." };
  const sub = await stripe<{ items?: { data?: { id: string }[] } }>(`/subscriptions/${encodeURIComponent(m.subscriptionId)}`);
  const itemId = sub?.items?.data?.[0]?.id;
  if (!itemId) return failed;
  const back = `${await origin()}/account/billing`;
  const session = await stripe<{ url?: string }>("/billing_portal/sessions", {
    method: "POST",
    params: {
      customer: m.customerId,
      return_url: back,
      "flow_data[type]": "subscription_update_confirm",
      "flow_data[subscription_update_confirm][subscription]": m.subscriptionId,
      "flow_data[subscription_update_confirm][items][0][id]": itemId,
      "flow_data[subscription_update_confirm][items][0][price]": priceIds[plan],
      "flow_data[subscription_update_confirm][items][0][quantity]": 1,
      "flow_data[after_completion][type]": "redirect",
      "flow_data[after_completion][redirect][return_url]": `${back}?changed=${plan}`,
    },
  });
  return session?.url ? { ok: true, url: session.url } : failed;
}
