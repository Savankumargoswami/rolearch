import { ArrowRight, Bot, Check, Minus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { breadcrumbs, JsonLd } from "@/components/json-ld";
import { PlanButton } from "@/components/plan-button";
import { planOpen, type PaidPlan } from "@/lib/billing";
import { FEATURE_ROWS, PLANS, usd, type Allowance, type Plan } from "@/lib/plans";

export const metadata: Metadata = {
  title: "Pricing",
  description:
    "Rolearch is free to search jobs and check your fit. Pro ($19.99 a month) and Premium ($29.99 a month) add unlimited ATS checks, tailored resumes, cover letters and interview preparation. Auto Apply ($49.99 a month) finds jobs, prepares your applications and fills the forms.",
  alternates: { canonical: "/pricing" },
};

const FAQ = [
  {
    q: "Is Rolearch free?",
    a: "Yes. Job search, job pages, job alerts, career roadmaps, the application tracker and the Chrome extension are free, with 5 ATS checks and job-fit reports and 1 tailored resume a month. Pro and Premium add more of the AI features.",
  },
  {
    q: "What does the Auto Apply plan do?",
    a: "Everything in Premium, plus Auto Apply. Each day it ranks new jobs against your real experience as strong match, 50-50 or long shot. For each one you approve it tailors your resume and writes a cover letter (up to 150 a month) and fills in the employer’s form. It sends the application where the employer’s site allows that, after you approve it or automatically if you turn that on. Some employers ask for a person, for example with a CAPTCHA: those come back to you, and the browser extension fills in the form while you do the last step. A week later it reminds you to follow up, with a note written for you.",
  },
  {
    q: "Can I cancel anytime?",
    a: "Yes. Cancel from your account whenever you like; your plan stays active until the end of the month you've paid for, then your account moves to Free. You keep your profile, tracker and saved resumes.",
  },
  {
    q: "Do you offer refunds?",
    a: "If a first payment for Pro or Premium wasn't right for you, ask within 7 days for a full refund. After that, cancel anytime and you won't be charged again. The refund policy has the details.",
  },
  {
    q: "What happens when I reach a monthly limit?",
    a: "That feature pauses until your next month starts, and everything else keeps working. You can move to a higher plan at any time.",
  },
  {
    q: "Does Rolearch ever charge to apply for a job?",
    a: "No. Applying to jobs is always free, and employers on Rolearch never charge applicants. Plans only cover Rolearch's own tools.",
  },
  {
    q: "Is there tax on top of the price?",
    a: "Prices are in US dollars. Depending on where you live, sales tax or VAT may be added at checkout, and you'll see the total before you pay.",
  },
];

/** Plans and prices. Paid plans open Stripe Checkout once payments are set up (src/lib/billing.ts); until then they say "Available soon". */
export default function PricingPage() {
  return (
    <div className="mx-auto max-w-6xl px-4 py-10 sm:px-6 sm:py-14">
      <JsonLd data={breadcrumbs([["Pricing", "/pricing"]])} />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify({
            "@context": "https://schema.org",
            "@type": "FAQPage",
            mainEntity: FAQ.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })),
          }).replace(/</g, "\\u003c"),
        }}
      />

      <p className="text-xs font-semibold tracking-[0.14em] text-muted uppercase">Pricing</p>
      <h1 className="mt-1 max-w-[20ch] font-display text-4xl font-semibold tracking-[-0.03em] text-balance sm:text-5xl">
        Free to search. Pay only for more help applying.
      </h1>
      <p className="mt-3 max-w-[62ch] text-lg text-muted text-pretty">
        Searching every job stays free, with fit checks and a tailored resume each month to try. Pro and Premium add more of the AI tools for each
        application: tailored resumes, cover letters and interview preparation. Auto Apply does the applying work for you.
      </p>

      <ul className="mt-10 grid gap-5 lg:grid-cols-3">
        {PLANS.filter((p) => p.id !== "agent").map((p) => (
          <li key={p.id}>
            <PlanCard plan={p} />
          </li>
        ))}
      </ul>
      <AgentCard plan={PLANS.find((p) => p.id === "agent")!} />
      <p className="mt-4 text-sm text-muted">
        Prices in US dollars, billed monthly. Sales tax or VAT may be added at checkout. Cancel anytime. Unlimited is for one person&rsquo;s own job
        search, under our{" "}
        <Link href="/terms#plans" className="underline underline-offset-4 hover:text-ink">
          fair use terms
        </Link>
        .{" "}
        <Link href="/refunds" className="underline underline-offset-4 hover:text-ink">
          Refund policy
        </Link>
      </p>

      <section aria-labelledby="compare-h" className="mt-16">
        <h2 id="compare-h" className="font-display text-3xl font-semibold tracking-[-0.02em]">
          Compare plans
        </h2>
        <p className="mt-1 text-muted">Limits are per month and reset on the day your month starts.</p>
        <div className="mt-6 overflow-x-auto rounded-3xl border border-line bg-surface">
          <table className="w-full min-w-[44rem] border-collapse text-left">
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className="p-4 font-semibold sm:px-6">
                  <span className="sr-only">Feature</span>
                </th>
                {PLANS.map((p) => (
                  <th key={p.id} scope="col" className="w-[15%] p-4 text-center font-display text-lg font-semibold">
                    {p.name}
                    <span className="block font-sans text-sm font-normal text-muted tabular-nums">{p.price ? `${usd(p.price)}/mo` : "Free"}</span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {FEATURE_ROWS.map((r) => (
                <tr key={r.label} className="border-b border-line last:border-b-0">
                  <th scope="row" className="p-4 font-normal sm:px-6">
                    {r.label}
                    {r.note && <span className="block text-sm text-muted">{r.note}</span>}
                  </th>
                  <Cell v={r.free} />
                  <Cell v={r.pro} />
                  <Cell v={r.premium} />
                  <Cell v={r.agent} />
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="faq-h" className="mt-16">
        <h2 id="faq-h" className="font-display text-3xl font-semibold tracking-[-0.02em]">
          Questions about plans
        </h2>
        <dl className="mt-6 grid gap-x-10 gap-y-6 md:grid-cols-2">
          {FAQ.map((f) => (
            <div key={f.q}>
              <dt className="font-semibold text-balance">{f.q}</dt>
              <dd className="mt-1.5 text-muted text-pretty">{f.a}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="mt-14 rounded-3xl bg-ink p-6 text-paper sm:flex sm:items-center sm:justify-between sm:gap-6 sm:p-8">
        <div>
          <h2 className="font-display text-2xl font-semibold">Start free, upgrade when you need it</h2>
          <p className="mt-1 text-[#dfe5ec]">No card needed for a free account.</p>
        </div>
        <Link
          href="/signup"
          className="mt-4 inline-flex min-h-12 shrink-0 items-center gap-2 rounded-full bg-paper px-6 font-medium text-ink transition-transform duration-150 hover:bg-paper/90 active:scale-[0.96] sm:mt-0"
        >
          Create your free account
          <ArrowRight aria-hidden="true" className="size-4" />
        </Link>
      </div>
    </div>
  );
}

function PlanCard({ plan }: { plan: Plan }) {
  const featured = plan.id === "pro";
  return (
    <article
      className={`flex h-full flex-col rounded-3xl p-6 sm:p-7 ${featured ? "bg-ink text-paper shadow-[0_1px_2px_rgba(0,0,0,0.08),0_12px_32px_-12px_rgba(0,0,0,0.35)]" : "border border-line bg-surface"}`}
    >
      <h2 className="font-display text-2xl font-semibold">{plan.name}</h2>
      <p className={`mt-1 text-pretty ${featured ? "text-[#dfe5ec]" : "text-muted"}`}>{plan.blurb}</p>
      <p className="mt-5 flex items-baseline gap-1">
        <span className="font-display text-5xl font-semibold tracking-[-0.03em] tabular-nums">{usd(plan.price)}</span>
        <span className={featured ? "text-[#dfe5ec]" : "text-muted"}>{plan.price ? "/month" : "forever"}</span>
      </p>
      <ul className="mt-5 flex flex-col gap-2">
        {plan.highlights.map((h) => (
          <li key={h} className="flex gap-2.5">
            <Check aria-hidden="true" className={`mt-1 size-4 shrink-0 ${featured ? "text-signal" : "text-signal-ink"}`} />
            <span>{h}</span>
          </li>
        ))}
      </ul>
      <div className="mt-auto pt-7">
        {plan.price === 0 ? (
          <Link
            href="/signup"
            className="flex min-h-12 items-center justify-center gap-2 rounded-full border border-ink/25 px-6 font-medium transition-transform duration-150 hover:border-ink active:scale-[0.96]"
          >
            Start free
          </Link>
        ) : planOpen(plan.id as PaidPlan) ? (
          <>
            <PlanButton plan={plan.id as PaidPlan} featured={featured} label={`Choose ${plan.name}`} />
            <p className={`mt-2 text-center text-sm ${featured ? "text-[#dfe5ec]" : "text-muted"}`}>Cancel anytime. Secure checkout by Stripe.</p>
          </>
        ) : (
          <>
            <span
              aria-disabled="true"
              className={`flex min-h-12 cursor-default items-center justify-center rounded-full px-6 font-medium ${featured ? "bg-paper/15 text-paper" : "bg-ink-soft text-ink"}`}
            >
              Available soon
            </span>
            <p className={`mt-2 text-center text-sm ${featured ? "text-[#dfe5ec]" : "text-muted"}`}>Paid plans open in the coming weeks.</p>
          </>
        )}
      </div>
    </article>
  );
}

/** The Auto Apply plan, under the other three: the Auto Apply is a different kind of help, so it gets its own row. */
function AgentCard({ plan }: { plan: Plan }) {
  return (
    <section aria-labelledby="agent-plan-h" className="mt-5 grid gap-6 rounded-3xl border-2 border-signal bg-surface p-6 sm:p-7 lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)] lg:gap-10">
      <div className="flex flex-col">
        <p className="inline-flex items-center gap-2 text-xs font-semibold tracking-[0.14em] text-signal-ink uppercase">
          <Bot aria-hidden="true" className="size-4" />
          New
        </p>
        <h2 id="agent-plan-h" className="mt-1 font-display text-2xl font-semibold">
          {plan.name}
        </h2>
        <p className="mt-1 text-muted text-pretty">{plan.blurb}</p>
        <p className="mt-5 flex items-baseline gap-1">
          <span className="font-display text-5xl font-semibold tracking-[-0.03em] tabular-nums">{usd(plan.price)}</span>
          <span className="text-muted">/month</span>
        </p>
        <div className="mt-auto pt-6">
          {planOpen("agent") ? (
            <>
              <PlanButton plan="agent" label="Choose Auto Apply" />
              <p className="mt-2 text-center text-sm text-muted">Cancel anytime. Secure checkout by Stripe.</p>
            </>
          ) : (
            <>
              <span aria-disabled="true" className="flex min-h-12 cursor-default items-center justify-center rounded-full bg-ink-soft px-6 font-medium text-ink">
                Available soon
              </span>
              <p className="mt-2 text-center text-sm text-muted">Opens in the coming weeks.</p>
            </>
          )}
        </div>
      </div>
      <ul className="grid content-start gap-x-6 gap-y-2.5 sm:grid-cols-2">
        {plan.highlights.map((h) => (
          <li key={h} className="flex gap-2.5">
            <Check aria-hidden="true" className="mt-1 size-4 shrink-0 text-signal-ink" />
            <span>{h}</span>
          </li>
        ))}
        <li className="text-sm text-muted sm:col-span-2">
          You approve every job, and on other sites nothing is sent until you click Approve &amp; submit. It never invents experience.{" "}
          <Link href="/agent" className="font-medium text-ink underline underline-offset-4">
            How Auto Apply works
          </Link>
        </li>
      </ul>
    </section>
  );
}

function Cell({ v }: { v: Allowance }) {
  return (
    <td className="p-4 text-center tabular-nums">
      {v === true ? (
        <>
          <Check aria-hidden="true" className="mx-auto size-5 text-signal-ink" />
          <span className="sr-only">Included</span>
        </>
      ) : v === false ? (
        <>
          <Minus aria-hidden="true" className="mx-auto size-5 text-muted" />
          <span className="sr-only">Not included</span>
        </>
      ) : v === "unlimited" ? (
        "Unlimited"
      ) : (
        v
      )}
    </td>
  );
}
