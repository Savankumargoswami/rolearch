// Rolearch's plans: one place for what each plan costs and includes, read by /pricing (and, once payments are on,
// by the checks that enforce the monthly limits). Prices are in US dollars, billed monthly.

export type PlanId = "free" | "pro" | "premium";

/** A feature's allowance on one plan: true (included), false (not included), "unlimited" (no monthly limit), or a monthly limit. */
export type Allowance = boolean | number | "unlimited";

export type Plan = {
  id: PlanId;
  name: string;
  price: number; // per month, USD; 0 for Free
  blurb: string;
  highlights: string[];
};

export const PLANS: Plan[] = [
  {
    id: "free",
    name: "Free",
    price: 0,
    blurb: "Search every job and see how you fit, at no cost.",
    highlights: ["Search about 2 million jobs from employers' own sites", "5 ATS checks and job-fit reports a month", "1 tailored resume a month", "Application tracker and job alerts"],
  },
  {
    id: "pro",
    name: "Pro",
    price: 19.99,
    blurb: "For an active job search: check and tailor for every application.",
    highlights: ["Unlimited ATS checks and job-fit reports", "150 tailored resumes a month", "150 cover letters a month", "3 skill badge tests a month"],
  },
  {
    id: "premium",
    name: "Premium",
    price: 29.99,
    blurb: "For a serious career move: prepare, prove your skills and apply at volume.",
    highlights: ["Everything in Pro, with no monthly limits", "Unlimited tailored resumes", "Unlimited cover letters", "Interview preparation for any job", "Unlimited skill badge tests"],
  },
];

/** The comparison table: each row's allowance on Free, Pro and Premium. Numbers are per month. */
export const FEATURE_ROWS: { label: string; note?: string; free: Allowance; pro: Allowance; premium: Allowance }[] = [
  { label: "Job search, job pages and job alerts", free: true, pro: true, premium: true },
  { label: "Career roadmaps and career-change paths", free: true, pro: true, premium: true },
  { label: "Application tracker", free: true, pro: true, premium: true },
  { label: "Chrome and Edge extension", free: true, pro: true, premium: true },
  { label: "ATS checks and job-fit reports", free: 5, pro: "unlimited", premium: "unlimited" },
  { label: "Tailored resumes", note: "Rewrites only from what your resume shows; never invents skills", free: 1, pro: 150, premium: "unlimited" },
  { label: "Cover letters", free: false, pro: 150, premium: "unlimited" },
  { label: "Skill badge tests", note: "Proctored tests with a badge employers can verify", free: 1, pro: 3, premium: "unlimited" },
  { label: "Interview preparation", free: false, pro: false, premium: true },
];

export const usd = (n: number) => (n === 0 ? "$0" : `$${n.toFixed(2)}`);
