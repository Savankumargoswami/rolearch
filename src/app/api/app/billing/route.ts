import type { NextRequest } from "next/server";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { membership, nextReset, usage } from "@/lib/billing";
import { limitOf, PLANS, usd, type Metered } from "@/lib/plans";

export const OPTIONS = preflight;

// The same rows and wording as rolearch.com/account/billing.
const ROWS: { key: Exclude<Metered, "prep">; label: string }[] = [
  { key: "ats", label: "ATS checks and job-fit reports" },
  { key: "tailor", label: "Tailored resumes" },
  { key: "letter", label: "Cover letters" },
  { key: "badge", label: "Skill badge tests" },
  { key: "agent", label: "Applications Auto Apply prepared" },
];

const day = (iso: string | Date) => new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

// GET /api/app/billing: the member's plan and this month's use, read-only. Buying, changing and cancelling a plan
// happen on rolearch.com (the app opens /pricing or /account/billing), not in the app.
export async function GET(request: NextRequest) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const m = await membership(me.id, me.db);
  const used = await usage(me.id, m, me.db);
  const plan = PLANS.find((p) => p.id === m.plan)!;

  let status = "";
  if (m.plan === "free") status = "Free forever. Upgrade any time for more of the AI tools.";
  else if (m.status === "past_due") status = "Your last payment didn't go through. Update your payment method to keep your plan.";
  else if (m.cancelAt) status = `Cancelled. Your plan stays on until ${day(m.cancelAt)}, then your account moves to Free.`;
  else if (m.periodEnd) status = `Renews on ${day(m.periodEnd)} for ${usd(plan.price)}.`;

  const rows = ROWS.filter((r) => r.key !== "agent" || m.plan === "agent").map((r) => {
    const limit = limitOf(m.plan, r.key);
    const value = limit === 0 ? "Not included" : Number.isFinite(limit) ? `${Math.min(used[r.key], limit)} of ${limit}` : `${used[r.key]} used · no limit`;
    return { label: r.label, value };
  });
  rows.push({ label: "Interview preparation", value: limitOf(m.plan, "prep") ? "Included" : "Premium" });

  return json({
    plan: { id: m.plan, name: plan.name, price: plan.price > 0 ? `${usd(plan.price)}/month` : null },
    status,
    pastDue: m.status === "past_due",
    resets: `Resets on ${day(nextReset(m))}.`,
    rows,
    // Where the button goes: Free members see the plans; paid members manage theirs.
    manage: m.plan === "free" ? { path: "/pricing", label: "See the plans on rolearch.com" } : { path: "/account/billing", label: "Manage on rolearch.com" },
    note: "Plans are bought and managed on rolearch.com. Payments are handled by Stripe, our payment partner. Questions about a charge? Email admin@rolearch.com.",
  });
}
