"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { startCheckout } from "@/app/account/billing/actions";
import type { PaidPlan } from "@/lib/billing";

/** "Choose Pro" / "Choose Premium" / "Choose Auto Apply": sends a signed-in member to Stripe Checkout, or sends visitors to sign up first. */
export function PlanButton({ plan, featured, label }: { plan: PaidPlan; featured?: boolean; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  // Coming back from Stripe with the browser's Back button restores this page as it was left: show the button again.
  useEffect(() => {
    const reset = (e: PageTransitionEvent) => e.persisted && setBusy(false);
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);

  async function choose() {
    setBusy(true);
    setNote("");
    try {
      const r = await startCheckout(plan);
      if (!r.ok) {
        if (r.reason === "signin") return router.push(`/signup?next=${encodeURIComponent("/pricing")}`);
        if (r.reason === "subscribed") return router.push("/account/billing");
        setNote(r.message);
        return setBusy(false);
      }
      window.location.assign(r.url);
      return; // keep the button busy while the browser leaves for Stripe
    } catch {
      setNote("Checkout couldn't open. Please check your connection and try again.");
    }
    setBusy(false);
  }

  return (
    <>
      <button
        type="button"
        onClick={choose}
        disabled={busy}
        className={`flex min-h-12 w-full items-center justify-center rounded-full px-6 font-medium transition-transform duration-150 active:scale-[0.96] disabled:opacity-70 ${featured ? "bg-paper text-ink hover:bg-paper/90" : "bg-ink text-paper hover:bg-ink/90"}`}
      >
        {busy ? "Opening checkout…" : label}
      </button>
      {note && (
        <p role="status" className={`mt-2 text-center text-sm ${featured ? "text-[#dfe5ec]" : "text-muted"}`}>
          {note}
        </p>
      )}
    </>
  );
}
