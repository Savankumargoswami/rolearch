import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage, Mail, Points, type LegalSection } from "@/components/legal-page";

export const metadata: Metadata = {
  title: "Refund Policy",
  description: "Rolearch's refund and cancellation policy for Pro and Premium: a full refund within 7 days of a first payment, and cancel anytime.",
  alternates: { canonical: "/refunds" },
};

const link = "font-medium underline decoration-line underline-offset-4 hover:decoration-ink";

const sections: LegalSection[] = [
  {
    id: "first-payment",
    title: "Refunds on a first payment",
    body: (
      <>
        <p>
          If you subscribe to Pro or Premium for the first time and it isn&rsquo;t right for you, ask within <strong>7 days</strong> of that first payment and
          we&rsquo;ll refund it in full. You don&rsquo;t need to give a reason.
        </p>
        <p>This applies once per person, to the first payment for a paid plan.</p>
      </>
    ),
  },
  {
    id: "renewals",
    title: "Monthly renewals",
    body: (
      <>
        <p>
          Plans renew each month until you cancel. Renewal payments aren&rsquo;t refunded, but you can cancel at any time so you aren&rsquo;t charged again.
          Your plan stays active until the end of the month you&rsquo;ve paid for.
        </p>
        <p>
          If you were charged after you had already cancelled, charged twice, or couldn&rsquo;t use Rolearch because of a problem on our side, write to us and
          we&rsquo;ll put it right, including a refund where it&rsquo;s due.
        </p>
      </>
    ),
  },
  {
    id: "cancel",
    title: "How to cancel",
    body: (
      <>
        <Points
          items={[
            "Cancel from the billing page in your account, or email us and we'll cancel for you.",
            "After your paid month ends, your account moves to the Free plan. You keep your profile, tracker, saved resumes and badges.",
            "You can subscribe again at any time.",
          ]}
        />
      </>
    ),
  },
  {
    id: "plan-changes",
    title: "Changing plans",
    body: (
      <p>
        Moving from Pro to Premium takes effect straight away, and you pay only the difference for the rest of the month. Moving from Premium to Pro takes
        effect at your next renewal.
      </p>
    ),
  },
  {
    id: "how",
    title: "How to ask for a refund",
    body: (
      <>
        <p>
          Email <Mail /> from the email address on your Rolearch account, and say which payment you&rsquo;d like refunded. We reply within 2 business days.
        </p>
        <p>
          Payments are processed by our payment partner, which appears on your card statement. Refunds go back to the card or account you paid with, and
          usually show there within 5 to 10 business days, depending on your bank.
        </p>
      </>
    ),
  },
  {
    id: "rights",
    title: "Your legal rights",
    body: (
      <p>
        This policy doesn&rsquo;t limit any rights you have under the consumer law where you live. Plans are also covered by our{" "}
        <Link href="/terms" className={link}>
          Terms of Service
        </Link>
        , and prices are on the{" "}
        <Link href="/pricing" className={link}>
          pricing page
        </Link>
        .
      </p>
    ),
  },
];

export default function RefundsPage() {
  return (
    <LegalPage
      title="Refund Policy"
      updated="December 6, 2026"
      summary={[
        "A first payment for Pro or Premium can be refunded in full within 7 days.",
        "Cancel anytime: you won't be charged again, and your plan lasts to the end of the paid month.",
        "Renewals aren't refunded, except for billing mistakes or problems on our side.",
        "Email admin@rolearch.com from your account's email address to ask.",
      ]}
      sections={sections}
      other={{ href: "/pricing", label: "See plans and prices" }}
    />
  );
}
