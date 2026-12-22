import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage, Mail, Points, type LegalSection } from "@/components/legal-page";

export const metadata: Metadata = {
  title: "Delete your Rolearch account",
  description: "How to delete your Rolearch account and its data, from the app, from rolearch.com or by email, and what is deleted.",
  alternates: { canonical: "/delete-account" },
};

const sections: LegalSection[] = [
  {
    id: "app",
    title: "In the Rolearch app",
    body: (
      <ol className="list-decimal space-y-1 pl-5">
        <li>Open the Rolearch app and sign in.</li>
        <li>On the Home tab, tap <strong>Settings and privacy</strong>.</li>
        <li>Scroll to <strong>Delete your account</strong> and tap <strong>Delete my account</strong>.</li>
        <li>Type your account email to confirm, then tap <strong>Permanently delete everything</strong>.</li>
      </ol>
    ),
  },
  {
    id: "web",
    title: "On rolearch.com",
    body: (
      <ol className="list-decimal space-y-1 pl-5">
        <li>
          Sign in, then go to{" "}
          <Link className="font-medium underline" href="/account/privacy">
            Account &rarr; Privacy
          </Link>
          .
        </li>
        <li>Under <strong>Delete your account</strong>, choose <strong>Delete my account</strong>.</li>
        <li>Type your account email to confirm, then choose <strong>Permanently delete everything</strong>.</li>
      </ol>
    ),
  },
  {
    id: "email",
    title: "By email",
    body: (
      <p>
        If you can&rsquo;t sign in, email <Mail /> from the address on your account and ask us to delete it. We&rsquo;ll confirm it&rsquo;s your account and
        delete it within 30 days.
      </p>
    ),
  },
  {
    id: "deleted",
    title: "What is deleted",
    body: (
      <Points
        items={[
          "Your account, sign-in and profile (name, photo, headline, work history, education, skills).",
          "Uploaded resumes, tailored resumes, cover letters and job analyses.",
          "Your posts, follows, messages and notifications.",
          "Your job tracker, saved jobs, skill test results and badges.",
          "Auto Apply settings, saved answers and drafts, and phone alert settings.",
          "Applications you sent to jobs posted on Rolearch.",
        ]}
      />
    ),
  },
  {
    id: "kept",
    title: "What may be kept, and for how long",
    body: (
      <Points
        items={[
          "Payment records for a paid plan: kept by our payment provider, Stripe, for as long as tax and accounting law requires.",
          "Hosting and security logs: kept for the limited period our providers keep them, then deleted.",
          "Anonymised totals (for example how many people applied for a role) that can't identify you.",
        ]}
      />
    ),
  },
  {
    id: "some",
    title: "Deleting some data without deleting your account",
    body: (
      <p>
        You can delete posts, remove your photo, replace your resume, remove jobs from your tracker and withdraw applications at any time, in the app or on
        rolearch.com. To ask us to delete anything else, email <Mail />. More detail is in the{" "}
        <Link className="font-medium underline" href="/privacy">
          Privacy Policy
        </Link>
        .
      </p>
    ),
  },
];

/** Public page (no sign-in) explaining how to delete a Rolearch account: required by Google Play for apps with accounts. */
export default function DeleteAccountPage() {
  return (
    <LegalPage
      title="Delete your Rolearch account"
      updated="December 17, 2026"
      summary={[
        "You can delete your Rolearch account yourself, in the Rolearch app or on rolearch.com, at any time.",
        "If you can't sign in, email us and we'll delete it within 30 days.",
        "Deleting your account permanently removes your profile, resumes, posts, messages, tracker and applications. It can't be undone.",
      ]}
      sections={sections}
      other={{ href: "/privacy", label: "Read the Privacy Policy" }}
    />
  );
}
