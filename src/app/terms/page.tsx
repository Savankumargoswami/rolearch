import type { Metadata } from "next";
import Link from "next/link";
import { LegalPage, Mail, NOREPLY_EMAIL, Points, type LegalSection } from "@/components/legal-page";

export const metadata: Metadata = {
  title: "Terms of Service",
  description: "The rules for using Rolearch: accounts, jobs, posting, AI features and your content.",
  alternates: { canonical: "/terms" },
};

const link = "font-medium underline decoration-line underline-offset-4 hover:decoration-ink";

const sections: LegalSection[] = [
  {
    id: "agreement",
    title: "Agreeing to these terms",
    body: (
      <p>
        These terms apply when you use rolearch.com (&ldquo;Rolearch&rdquo;). By creating an account or using the site, you agree to them and to our{" "}
        <Link href="/privacy" className={link}>
          Privacy Policy
        </Link>
        . If you use Rolearch for a company, you confirm you&rsquo;re allowed to accept these terms for it.
      </p>
    ),
  },
  {
    id: "accounts",
    title: "Your account",
    body: (
      <Points
        items={[
          "You must be at least 16 years old.",
          "Give accurate information, keep your password safe, and tell us if you think someone else has used your account.",
          "One person per personal account. Company accounts must use an email at the company's own domain.",
          "You're responsible for what happens under your account.",
        ]}
      />
    ),
  },
  {
    id: "jobs",
    title: "Jobs on Rolearch",
    body: (
      <>
        <p>
          Most jobs on Rolearch come from employers&rsquo; own public careers pages. We check them regularly and link straight to the employer&rsquo;s posting,
          but we don&rsquo;t employ anyone, and we can&rsquo;t guarantee that a listing is complete, current or still open. Applications for those jobs happen
          on the employer&rsquo;s website, under their terms.
        </p>
        <p>
          Jobs marked &ldquo;Posted on Rolearch&rdquo; are posted by verified company accounts, and you apply to them with your Rolearch profile. The hiring
          decision is always the employer&rsquo;s; Rolearch isn&rsquo;t a party to it and doesn&rsquo;t guarantee any outcome.
        </p>
        <p>Rolearch never charges job seekers to apply for a job.</p>
        <p>Company names and logos belong to their owners. We show them only to identify the employer behind a job; it doesn&rsquo;t mean the company endorses Rolearch.</p>
      </>
    ),
  },
  {
    id: "posting",
    title: "Posting rules",
    body: (
      <>
        <p>Posts on Rolearch are for sharing work and knowledge. You can post:</p>
        <Points items={["a project you built or worked on", "an output of your work, like a chart, result, benchmark or code", "a genuinely useful resource, with a line on why"]} />
        <p>Posts aren&rsquo;t for:</p>
        <Points
          items={[
            "personal feelings, life updates, motivation or announcements of jobs, promotions, certificates or awards",
            "self-promotion, job seeking, ads or engagement bait",
            "anything illegal, hateful, harassing, sexual, violent, misleading or that infringes someone else's rights",
            "other people's personal information or confidential company information",
          ]}
        />
        <p>
          Every post is reviewed automatically before it&rsquo;s published, and we may remove content or limit accounts that break these rules. If you think
          something was removed by mistake, email <Mail />.
        </p>
      </>
    ),
  },
  {
    id: "hiring",
    title: "Posting jobs and hiring (company accounts)",
    body: (
      <>
        <p>Company accounts that post jobs on Rolearch agree that each job:</p>
        <Points
          items={[
            "is a real, open position at the company that posts it, with an honest description and pay if shown;",
            "never charges applicants anything, and never asks for bank details, payment or ID before an offer;",
            "doesn't discriminate on age, sex, race, religion, nationality, marital status, pregnancy, disability or any other protected ground, and follows the employment law where the job is;",
            "is closed once it's filled or no longer open.",
          ]}
        />
        <p>
          Every job is reviewed automatically before it&rsquo;s published, and we may refuse or remove jobs and suspend accounts that break these rules. Applicant
          information you receive through Rolearch may only be used to consider that person for that job and must be handled under data protection law; don&rsquo;t
          export it for other purposes, share it, or contact applicants about anything else. Messages you send applicants through Rolearch must be genuine and
          professional.
        </p>
      </>
    ),
  },
  {
    id: "content",
    title: "Your content",
    body: (
      <p>
        You own what you post and upload. You give Rolearch a non-exclusive, worldwide, royalty-free licence to host, store, display and process it so we can
        run the service (for example, showing your profile to members and reading your resume). This licence ends when you delete the content, except for
        copies kept for a limited time in backups. Only upload content you have the right to share.
      </p>
    ),
  },
  {
    id: "ai",
    title: "Match scores, ATS checks and AI suggestions",
    body: (
      <>
        <p>
          Match percentages, missing skills, ATS scores and suggested resume edits are estimates to help you prepare. They&rsquo;re not a promise that an
          employer&rsquo;s system will score you the same way or that you&rsquo;ll get an interview. Rolearch is not affiliated with Workday, Jobscan or any
          employer&rsquo;s hiring system.
        </p>
        <p>
          You&rsquo;re responsible for what you submit to employers. Only claim skills and experience you really have; suggestions never replace your own
          judgement.
        </p>
        <p>
          <strong>Auto Apply and browser extension.</strong> If you turn on &ldquo;Send applications to jobs posted on Rolearch for me&rdquo;, you authorise Rolearch to send applications in your
          name, with your profile, the answers you gave Auto Apply and the cover letter it writes, to jobs posted on Rolearch that you approve, and you confirm those
          answers are accurate. On other sites, the extension fills the form in your browser and may press Next if you turned that on, but you review it and
          submit it yourself, either with the employer&rsquo;s button or by clicking &ldquo;Approve &amp; submit&rdquo;, which presses that button once for you; if you turned on &ldquo;Tick &lsquo;I confirm this is true&rsquo; boxes&rdquo;, you are still the one making that statement
          when you submit. AI-written answers, cover letters and follow-up notes can be wrong: check them before you send. Using the extension on an
          employer&rsquo;s site is also subject to that site&rsquo;s own terms.
        </p>
        <p>
          <strong>Filling applications on Rolearch&rsquo;s server.</strong> If you ask Rolearch to fill applications for you, it opens each employer&rsquo;s
          form on its own server, fills it with your details, your resume and cover letter and the answers it writes, and stops before sending. An
          application is sent only after you check it and click &ldquo;Approve &amp; send&rdquo;, unless you turned on &ldquo;Send them for me automatically&rdquo;; that click, or that setting, authorises Rolearch to press the
          employer&rsquo;s Submit button once, in your name, with the answers shown to you, and you confirm they are accurate. If you turn on
          &ldquo;Let Auto Apply make employer accounts for me&rdquo;, you also authorise Rolearch to create and sign in to accounts in your name on employers&rsquo; sites, accept those sites&rsquo; account terms for you, read the
          codes and links they send to your Apply Inbox, and save your application there as a draft before you approve it. Rolearch never completes robot checks: those applications are left for you to send. If you let Auto Apply pick and fill jobs for you,
          Rolearch also chooses which of your matches to prepare and fill, up to the number you set and your plan&rsquo;s limit; you can turn that off at any time.
        </p>
        <p>
          <strong>Please know before you use automation.</strong> Rolearch is not the employer&rsquo;s agent and is not affiliated with the employer or the company that runs its application site. Some employers&rsquo; sites restrict or forbid automated tools in their own terms. An
          employer may notice that a tool was used, ask for a robot check, limit or close an account, or turn an application away. Automation can also make mistakes. You choose whether to use it, and you are responsible for the applications sent in your name. Rolearch can&rsquo;t promise that an
          employer receives, reads or accepts an application.
        </p>
      </>
    ),
  },
  {
    id: "use",
    title: "Acceptable use",
    body: (
      <Points
        items={[
          "Don't scrape, copy or bulk-download profiles, posts or jobs, or use bots to access the site.",
          "Don't impersonate anyone or create fake accounts or companies.",
          "Don't send spam, or contact members for anything other than genuine professional reasons.",
          "Don't try to break, overload or get around the site's security or posting review.",
          "Don't use the service to break the law.",
        ]}
      />
    ),
  },
  {
    id: "emails",
    title: "Emails we send",
    body: (
      <>
        <p>
          By creating an account you agree to receive account emails that the service needs, such as the link to confirm your email address. They come only from{" "}
          <strong>{NOREPLY_EMAIL}</strong>, a send-only address: replies aren&rsquo;t read, so write to <Mail /> for help.
        </p>
        <p>
          Rolearch will never ask you by email for your password, payment details or ID, and our links only go to rolearch.com. Treat any message that does
          as fraudulent and forward it to <Mail />. Email delivery can be delayed or filtered as spam by your provider; we aren&rsquo;t responsible for messages
          your provider blocks.
        </p>
      </>
    ),
  },
  {
    id: "links",
    title: "Other websites",
    body: <p>Rolearch links to employers&rsquo; sites, courses and other resources we don&rsquo;t control. Their own terms and privacy policies apply there.</p>,
  },
  {
    id: "plans",
    title: "Paid plans",
    body: (
      <>
        <p>
          Rolearch has a Free plan and paid plans (Pro and Premium) that add more of the AI features. What each plan includes, its monthly limits and its
          price are on the{" "}
          <Link href="/pricing" className={link}>
            pricing page
          </Link>
          .
        </p>
        <Points
          items={[
            "Paid plans are billed monthly in advance and renew automatically until you cancel. Sales tax or VAT may be added depending on where you live.",
            "Payments are processed by our payment partner, which may act as the seller of record and appear on your card statement.",
            "You can cancel at any time; your plan stays active until the end of the month you've paid for, then your account moves to Free.",
            "Monthly limits reset at the start of each billing month and don't carry over.",
            "Fair use: \"unlimited\" means unlimited for one person's own job search. A plan is for one person and can't be shared or resold. If an account's use looks automated, shared, or far beyond a personal job search (for example, more than about 500 tailored resumes or cover letters in a month), we may slow or limit that use; we'll tell you first, and you can cancel and ask for a refund of that month if this happens.",
            "If we change a plan's price, we'll tell you at least 30 days before it applies to you, and you can cancel before then.",
          ]}
        />
        <p>
          Refunds follow our{" "}
          <Link href="/refunds" className={link}>
            Refund Policy
          </Link>
          . Applying to jobs is always free, whatever your plan.
        </p>
      </>
    ),
  },
  {
    id: "ending",
    title: "Ending your account",
    body: (
      <p>
        You can stop using Rolearch at any time and ask us to delete your account by emailing <Mail />. We may suspend or close accounts that break these terms
        or put other members at risk, and we&rsquo;ll tell you why unless the law or safety prevents it.
      </p>
    ),
  },
  {
    id: "liability",
    title: "Disclaimers and liability",
    body: (
      <>
        <p>
          Rolearch is provided &ldquo;as is&rdquo; and &ldquo;as available&rdquo;. To the extent the law allows, we don&rsquo;t give warranties about the
          service, job listings, member content or AI results, and we aren&rsquo;t liable for indirect or consequential losses, lost opportunities or lost
          profits.
        </p>
        <p>Nothing in these terms limits rights you have under consumer law that can&rsquo;t be limited by contract.</p>
      </>
    ),
  },
  {
    id: "changes",
    title: "Changes and contact",
    body: (
      <p>
        We may update these terms as Rolearch grows. We&rsquo;ll post changes here and update the date at the top, and tell signed-in members about
        significant changes before they take effect. Questions: <Mail />.
      </p>
    ),
  },
];

export default function TermsPage() {
  return (
    <LegalPage
      title="Terms of Service"
      updated="December 16, 2026"
      summary={[
        "Be 16 or older, give accurate details, and keep your account secure.",
        "Jobs link to employers' own pages; we check them but can't guarantee them.",
        "Posts are for projects, outputs and resources only, and are reviewed first.",
        "You own your content; you let us host and show it to run the service.",
        "Match and ATS scores are estimates; only claim skills you really have.",
        "Companies post only real jobs: no fees, no discrimination, and applicant data used only for that hiring.",
        "Paid plans renew monthly until you cancel; a first payment can be refunded within 7 days.",
        "Account emails come only from noreply@rolearch.com; we never ask for passwords or payment by email.",
        "No scraping, spam, fake accounts or abuse.",
      ]}
      sections={sections}
      other={{ href: "/privacy", label: "Read the Privacy Policy" }}
    />
  );
}
