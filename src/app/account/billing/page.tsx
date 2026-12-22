import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { membership, nextReset, PAID_PLANS, planOpen, usage } from "@/lib/billing";
import { limitOf, PLANS, usd, type Metered } from "@/lib/plans";
import { requireMember } from "@/lib/require-member";
import { BillingActions, Activating, Changed, Welcome } from "./billing-actions";

export const metadata: Metadata = {
  title: "Plan and billing",
  robots: { index: false },
};

const ROWS: { key: Exclude<Metered, "prep">; label: string }[] = [
  { key: "ats", label: "ATS checks and job-fit reports" },
  { key: "tailor", label: "Tailored resumes" },
  { key: "letter", label: "Cover letters" },
  { key: "badge", label: "Skill badge tests" },
  { key: "agent", label: "Applications Auto Apply prepared" },
];

const day = (iso: string | Date) =>
  new Date(iso).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

export default function BillingPage({ searchParams }: { searchParams: Promise<{ welcome?: string; changed?: string }> }) {
  return (
    <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 sm:py-14">
      <h1 className="font-display text-3xl font-semibold tracking-[-0.025em] sm:text-4xl">Plan and billing</h1>
      <Suspense fallback={<div className="mt-6 h-64 animate-pulse rounded-3xl bg-ink-soft" aria-hidden="true" />}>
        <Billing searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

async function Billing({ searchParams }: { searchParams: Promise<{ welcome?: string; changed?: string }> }) {
  const viewer = await requireMember("/account/billing");
  const [{ welcome, changed }, m] = await Promise.all([searchParams, membership(viewer.id)]);
  const used = await usage(viewer.id, m);
  const plan = PLANS.find((p) => p.id === m.plan)!;

  let status = "";
  if (m.plan === "free") status = "Free forever. Upgrade any time for more of the AI tools.";
  else if (m.status === "past_due") status = "Your last payment didn't go through. Update your payment method to keep your plan.";
  else if (m.cancelAt) status = `Cancelled. Your plan stays on until ${day(m.cancelAt)}, then your account moves to Free.`;
  else if (m.periodEnd) status = `Renews on ${day(m.periodEnd)} for ${usd(plan.price)}.`;

  return (
    <>
      {welcome && m.plan === "free" && <Activating />}
      {welcome && m.plan !== "free" && <Welcome name={plan.name} />}
      {changed && !welcome && (changed === m.plan ? <Welcome name={plan.name} /> : <Changed />)}

      <section aria-labelledby="plan-h" className="mt-6 rounded-3xl border border-line bg-surface p-6 sm:p-7">
        <p className="text-xs font-semibold tracking-[0.14em] text-muted uppercase">Your plan</p>
        <h2 id="plan-h" className="mt-1 font-display text-2xl font-semibold">
          {plan.name}
          {plan.price > 0 && <span className="ml-2 font-sans text-base font-normal text-muted tabular-nums">{usd(plan.price)}/month</span>}
        </h2>
        <p className="mt-1 text-muted text-pretty">{status}</p>
        <div className="mt-5">
          {m.plan === "free" ? (
            <Link
              href="/pricing"
              className="inline-flex min-h-12 items-center rounded-full bg-ink px-6 font-medium text-paper transition-transform duration-150 hover:bg-ink/90 active:scale-[0.96]"
            >
              See the plans
            </Link>
          ) : (
            <BillingActions plan={m.plan} cancelled={Boolean(m.cancelAt)} open={PAID_PLANS.filter(planOpen)} />
          )}
        </div>
      </section>

      <section aria-labelledby="use-h" className="mt-6 rounded-3xl border border-line bg-surface p-6 sm:p-7">
        <h2 id="use-h" className="font-display text-xl font-semibold">
          This month
        </h2>
        <p className="mt-1 text-sm text-muted">Resets on {day(nextReset(m))}.</p>
        <dl className="mt-4 divide-y divide-line">
          {ROWS.filter((r) => r.key !== "agent" || m.plan === "agent").map((r) => {
            const limit = limitOf(m.plan, r.key);
            const value =
              limit === 0 ? "Not included" : Number.isFinite(limit) ? `${Math.min(used[r.key], limit)} of ${limit}` : `${used[r.key]} used · no limit`;
            return (
              <div key={r.key} className="flex items-baseline justify-between gap-4 py-3">
                <dt>{r.label}</dt>
                <dd className="text-right text-muted tabular-nums">{value}</dd>
              </div>
            );
          })}
          <div className="flex items-baseline justify-between gap-4 py-3">
            <dt>Interview preparation</dt>
            <dd className="text-right text-muted">{limitOf(m.plan, "prep") ? "Included" : "Premium"}</dd>
          </div>
        </dl>
      </section>

      <p className="mt-6 text-sm text-muted">
        Payments are handled by Stripe, our payment partner. Questions about a charge? Read the{" "}
        <Link href="/refunds" className="underline underline-offset-4 hover:text-ink">
          refund policy
        </Link>{" "}
        or email admin@rolearch.com.
      </p>
    </>
  );
}
