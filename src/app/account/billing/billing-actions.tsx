"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { PaidPlan } from "@/lib/billing";
import { changePlan, openPortal } from "./actions";

const LABEL: Record<PaidPlan, string> = { pro: "Pro", premium: "Premium", agent: "Auto Apply" };

/** Manage billing (Stripe's customer portal) and move to another paid plan (the ones that can be bought now). */
export function BillingActions({ plan, cancelled, open }: { plan: PaidPlan; cancelled: boolean; open: PaidPlan[] }) {
  const [busy, setBusy] = useState<"" | "portal" | PaidPlan>("");
  const [note, setNote] = useState("");
  const others = open.filter((p) => p !== plan);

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

  async function change(other: PaidPlan) {
    setBusy(other);
    setNote("");
    const r = await changePlan(other);
    if (r.ok) window.location.assign(r.url); // Stripe's page shows the price difference and confirms the change
    else {
      setNote(r.message);
      setBusy("");
    }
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
        {!cancelled &&
          others.map((other) => (
            <button
              key={other}
              type="button"
              onClick={() => change(other)}
              disabled={busy !== ""}
              className="inline-flex min-h-12 items-center rounded-full border border-ink/25 px-6 font-medium transition-transform duration-150 hover:border-ink active:scale-[0.96] disabled:opacity-70"
            >
              {busy === other ? "Opening…" : `Move to ${LABEL[other]}`}
            </button>
          ))}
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

/** The note after checkout or a plan change. Takes ?welcome / ?changed off the address so it doesn't show again on later visits. */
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

/** Back from Stripe's plan-change page: the new plan shows once Stripe's confirmation reaches us, so check a few times. */
export function Changed() {
  const router = useRouter();
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (tries >= 10) return;
    const id = setTimeout(() => {
      router.refresh();
      setTries((n) => n + 1);
    }, 3000);
    return () => clearTimeout(id);
  }, [tries, router]);
  return (
    <p role="status" className="mt-6 rounded-2xl bg-signal/15 p-4 font-medium">
      {tries < 10 ? "Updating your plan…" : "If your new plan isn't showing yet, refresh in a minute."}
    </p>
  );
}
