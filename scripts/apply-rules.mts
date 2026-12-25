// Auto Apply's rules, checked without a browser, a database or AI: npm run test:apply-rules
// (which list choice means the member's answer, dates, equal-opportunity questions, and which sites can be sent to).
import fs from "node:fs";
import { historyFrom, siteOf, supportFor, type SiteResult } from "../src/lib/apply-site";
import { selfIdAnswer, selfIdKind } from "../src/lib/self-id";

const src = fs.readFileSync(new URL("../extension/fill.js", import.meta.url), "utf8").replace(/\r\n/g, "\n");
const grab = (n: string) => {
  const i = src.indexOf(`function ${n}(`);
  if (i < 0) throw new Error(`${n} is not in extension/fill.js`);
  return src.slice(i, src.indexOf("\n}\n", i) + 2);
};
const { means, date } = new Function(`${grab("rolearchMeans")}${grab("rolearchDate")}return { means: rolearchMeans, date: rolearchDate }`)() as { means: (a: string, b: string) => boolean; date: (t: string, v: string) => string };

let n = 0;
let bad = 0;
const is = (name: string, got: unknown, want: unknown) => {
  n++;
  if (JSON.stringify(got) === JSON.stringify(want)) return;
  bad++;
  console.error(`FAIL ${name}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
};

// The member's answer and a choice in the employer's list.
for (const [a, b, want] of [
  ["AWS Certified Cloud Practitioner", "5S Concept Certified - Management and Strategy Institute (MSI)", false],
  ["AWS Certified Cloud Practitioner", "AWS Certified Cloud Practitioner - Amazon", true],
  ["AWS Certified Solutions Architect Associate", "AWS Certified Solutions Architect Professional", false],
  ["Java", "JavaScript", false],
  ["Python", "Python", true],
  ["Pandas", "Pandas Library", true],
  ["SQL", "NoSQL", false],
  ["Long Island University (LIU), Brooklyn, NY", "Long Island University", true],
  ["Boston University", "Boston College", false],
  ["Boston University, MA", "Boston University", true],
  ["Data Analytics and Business Intelligence", "Business", false],
  ["University of Texas", "University", false],
  ["Asian", "Non-Hispanic White or Caucasian", false],
] as const) is(`means ${a} / ${b}`, Boolean(means(a, b)), want);

for (const [t, v, want] of [["month", "06/01/2024", "2024-06"], ["month", "6/2024", "2024-06"], ["date", "6/1/2024", "2024-06-01"], ["date", "2024-06", ""], ["month", "Present", ""]] as const) is(`date ${t} ${v}`, date(t, v), want);

// Equal-opportunity questions: never a guess.
const RACE = ["American Indian or Alaska Native", "Black/of African origin", "Hispanic, Latinx or Spanish origin", "Native Hawaiian or Other Pacific Islander", "Non-Hispanic White or Caucasian", "I don't wish to answer"];
is("race question", selfIdKind("Which categories describe you? Select all that apply to you:", RACE), "race");
is("race unknown: declines", selfIdAnswer(RACE, ["Non-Hispanic White or Caucasian"], false), ["I don't wish to answer"]);
is("race known: kept", selfIdAnswer(RACE, ["x"], true), ["x"]);
is("race unknown, no decline: empty", selfIdAnswer(RACE.slice(0, 5), ["Non-Hispanic White or Caucasian"], false), []);
for (const [q, want] of [
  ["How do you currently describe your gender identity?", "gender"],
  ["Do you identify as a military veteran or service member?", "veteran"],
  ["Have you been diagnosed with any disability or impairment?", "disability"],
  ["Do you consider yourself a member of the Lesbian, Gay community", "orientation"],
  ["Years of SQL experience", null],
  ["Manage languages used", null],
  ["Tell us about your experience tracing data", null],
] as const) is(`kind ${q}`, selfIdKind(q), want);

// Which sites Rolearch can send to.
const NOW = Date.parse("2027-01-31T00:00:00Z");
const ago = (d: number) => new Date(NOW - d * 86_400_000).toISOString();
const r = (url: string, status: string, problem = "", d = 1): SiteResult => ({ urls: [url], status, problem, at: ago(d) });
const gh = (who: string) => `https://job-boards.greenhouse.io/${who}/jobs/1`;
const ash = (who: string) => `https://jobs.ashbyhq.com/${who}/2f1c/application`;
is("greenhouse site", siteOf(gh("Acme")), { system: "Greenhouse", site: "greenhouse/acme" });
is("greenhouse embed", siteOf("https://boards.greenhouse.io/embed/job_app?for=acme&token=1")?.site, "greenhouse/acme");
is("own page with a greenhouse form", siteOf("https://www.acme.com/careers?gh_jid=1"), { system: "Greenhouse", site: "acme.com" });
is("workday site", siteOf("https://acme.wd5.myworkdayjobs.com/en-US/Ext/job/x"), { system: "Workday", site: "acme.wd5.myworkdayjobs.com" });
is("not a link", siteOf(""), null);
const h = historyFrom([
  r(gh("sender"), "sent"), r(gh("sender"), "needs_you", "captcha", 9), // it changed: sends now
  r(gh("turned"), "needs_you", "human_code"), r(gh("turned"), "sent", "", 9),
  r(gh("old"), "needs_you", "captcha", 40),
  r(gh("ours"), "needs_you", "stuck"), r(gh("closed"), "needs_you", "closed"),
  r(ash("one"), "needs_you", "captcha"), r(ash("two"), "needs_you", "captcha"),
  { urls: ["https://acme.wd5.myworkdayjobs.com/x", "https://jobs.acme.com/1"], status: "needs_you", problem: "blocked", at: ago(2) },
], NOW);
for (const [name, url, can, want] of [
  ["sent last time", gh("sender"), true, "auto"],
  ["asked for a person last time", gh("turned"), true, "you"],
  ["asked over 30 days ago", gh("old"), true, "new"],
  ["our own fault isn't the site's", gh("ours"), true, "new"],
  ["a closed job says nothing", gh("closed"), true, "new"],
  ["new employer, a system that sends", gh("another"), true, "new"],
  ["new employer, a system that asks", ash("three"), true, "often"],
  ["the careers page that led to a blocked form", "https://jobs.acme.com/2", true, "you"],
  ["a site the server can't work", "https://www.linkedin.com/jobs/1", false, "you"],
  ["posted on Rolearch", "https://www.rolearch.com/jobs/1", true, null],
] as const) is(name, supportFor(url, h, can), want);

console.log(bad ? `${bad} of ${n} failed` : `${n} rules pass`);
process.exit(bad ? 1 : 0);
