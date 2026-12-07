"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { startCheckout } from "@/app/account/billing/actions";

type PaddleJs = {
  Environment: { set: (env: string) => void };
  Initialize: (opts: { token: string; eventCallback?: (e: { name?: string }) => void }) => void;
  Checkout: {
    open: (opts: {
      items: { priceId: string; quantity: number }[];
      customer?: { email: string };
      customData?: Record<string, string>;
      settings?: { successUrl?: string; allowLogout?: boolean };
    }) => void;
  };
};
declare global {
  interface Window {
    Paddle?: PaddleJs;
  }
}

let ready: Promise<PaddleJs> | null = null;

/** Loads Paddle.js once, when someone first chooses a plan (not on every page view). */
function loadPaddle(token: string, env: string): Promise<PaddleJs> {
  ready ??= new Promise<PaddleJs>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://cdn.paddle.com/paddle/v2/paddle.js";
    s.async = true;
    s.onload = () => {
      const P = window.Paddle;
      if (!P) return reject(new Error("Paddle didn't load"));
      if (env === "sandbox") P.Environment.set("sandbox");
      P.Initialize({ token });
      resolve(P);
    };
    s.onerror = () => {
      ready = null;
      reject(new Error("Paddle didn't load"));
    };
    document.head.appendChild(s);
  });
  return ready;
}

/** "Choose Pro" / "Choose Premium": opens Paddle's checkout for a signed-in member, or sends visitors to sign up first. */
export function PlanButton({ plan, featured, label }: { plan: "pro" | "premium"; featured?: boolean; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  async function choose() {
    setBusy(true);
    setNote("");
    try {
      const r = await startCheckout(plan);
      if (!r.ok) {
        if (r.reason === "signin") return router.push(`/signup?next=${encodeURIComponent("/pricing")}`);
        if (r.reason === "subscribed") return router.push("/account/billing");
        return setNote(r.message);
      }
      const P = await loadPaddle(r.token, r.env);
      P.Checkout.open({
        items: [{ priceId: r.priceId, quantity: 1 }],
        customer: { email: r.email },
        customData: { user_id: r.userId },
        settings: { successUrl: `${window.location.origin}/account/billing?welcome=1`, allowLogout: false },
      });
    } catch {
      setNote("Checkout couldn't open. Please check your connection and try again.");
    } finally {
      setBusy(false);
    }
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
