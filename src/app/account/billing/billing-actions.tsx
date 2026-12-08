"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { changePlan, openPortal } from "./actions";

/** Manage billing (Stripe's customer portal) and move between Pro and Premium. */
export function BillingActions({ plan, cancelled }: { plan: "pro" | "premium"; cancelled: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState<"" | "portal" | "change">("");
  const [note, setNote] = useState("");
  const other = plan === "pro" ? "premium" : "pro";

  async function portal() {
    setBusy("portal");
    setNote("");
    const r = await openPortal();
    if (r.ok) window.location.href = r.url;
    else {
      setNote(r.message);
      setBusy("");
    }
  }

  async function change() {
    const msg =
      other === "premium"
        ? "Move to Premium ($29.99 a month)? You'll pay the difference for the rest of this month now."
        : "Move to Pro ($19.99 a month)? The unused part of this month's Premium is credited to your next payment.";
    if (!window.confirm(msg)) return;
    setBusy("change");
    setNote("");
    const r = await changePlan(other);
    if (r.ok) {
      setNote("Done. Your plan updates here within a minute.");
      // replace, not refresh: drops ?welcome=1 so the old checkout "Welcome" note doesn't greet the new plan
      setTimeout(() => router.replace("/account/billing"), 4000);
    } else setNote(r.message);
    setBusy("");
  }

  return (
    <div>
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={portal}
          disabled={busy !== ""}
          className="inline-flex min-h-12 items-center rounded-full bg-ink px-6 font-medium text-paper transition-transform duration-150 hover:bg-ink/90 active:scale-[0.96] disabled:opacity-70"
        >
          {busy === "portal" ? "Opening…" : "Manage billing"}
        </button>
        {!cancelled && (
          <button
            type="button"
            onClick={change}
            disabled={busy !== ""}
            className="inline-flex min-h-12 items-center rounded-full border border-ink/25 px-6 font-medium transition-transform duration-150 hover:border-ink active:scale-[0.96] disabled:opacity-70"
          >
            {busy === "change" ? "Changing…" : other === "premium" ? "Move to Premium" : "Move to Pro"}
          </button>
        )}
      </div>
      <p className="mt-2 text-sm text-muted">
        {cancelled ? "Changed your mind? Manage billing lets you keep your plan before it ends." : "Manage billing: payment method, invoices and cancelling."}
      </p>
      {note && (
        <p role="status" className="mt-2 text-sm">
          {note}
        </p>
      )}
    </div>
  );
}

/** Right after checkout, before Stripe's confirmation has reached us: check again every few seconds. */
export function Activating() {
  const router = useRouter();
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (tries >= 20) return;
    const id = setTimeout(() => {
      router.refresh();
      setTries((n) => n + 1);
    }, 3000);
    return () => clearTimeout(id);
  }, [tries, router]);
  return (
    <p role="status" className="mt-6 rounded-2xl bg-signal/15 p-4 font-medium">
      {tries < 20
        ? "Thanks! Your payment went through. Switching on your plan…"
        : "Your payment went through, but your plan hasn't switched on yet. Refresh in a few minutes, or email admin@rolearch.com if it doesn't."}
    </p>
  );
}

/** The note after checkout. Takes ?welcome=1 off the address so it doesn't greet the member again on later visits. */
export function Welcome({ name }: { name: string }) {
  useEffect(() => {
    window.history.replaceState(null, "", "/account/billing");
  }, []);
  return (
    <p role="status" className="mt-6 rounded-2xl bg-signal/15 p-4 font-medium">
      Welcome to {name}. Your new limits are on now.
    </p>
  );
}
