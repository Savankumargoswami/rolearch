// /llms.txt: a plain-text summary of Rolearch for AI assistants and answer engines (llmstxt.org), so they describe
// the product accurately. Generated from the same feature list as the public Features page.
import { CANDIDATE_FEATURES, EMPLOYER_FEATURES, FAQ, NOT_OFFERED } from "@/lib/features";
import { GUIDES } from "@/lib/transition-guides";

const base = "https://www.rolearch.com";

export function GET() {
  const section = (title: string, list: typeof CANDIDATE_FEATURES) =>
    [`## ${title}`, "", ...list.flatMap((f) => [`### ${f.name}`, f.summary, ...f.points.map((p) => `- ${p}`), `Link: ${base}${f.href}`, ""])].join("\n");
  const body = [
    "# Rolearch",
    "",
    "> Rolearch (www.rolearch.com) is a career intelligence and job application platform: understand your fit before you apply. It gives job seekers a reasoned job-fit report with evidence instead of a single keyword score, evidence-based resume tailoring and cover letters, proctored skill tests with verified badges in 37 skills, jobs ranked by fit, career roadmaps, an AI application manager and interview preparation. Employers post jobs and review applicants ranked by evidence-based fit, with their skill-test results.",
    "",
    `Rolearch is built first for experienced professionals changing careers, for example engineers moving into analytics, operations or business roles. Job search, job pages and fit checks are free for job seekers; Pro ($19.99/month) and Premium ($29.99/month) add more AI tools: ${base}/pricing`,
    "",
    section("For job seekers", CANDIDATE_FEATURES),
    section("For employers", EMPLOYER_FEATURES),
    "## Questions about Rolearch",
    "",
    ...FAQ.flatMap((f) => [`### ${f.q}`, f.a, ""]),
    "## Not offered",
    ...NOT_OFFERED.map((x) => `- ${x}`),
    "",
    "## Key pages",
    `- Features: ${base}/features`,
    `- About: ${base}/about`,
    `- Free job-fit and ATS check: ${base}/ats`,
    `- Chrome and Edge extension (Rolearch: Job Fit Check, free): check your fit on any job posting on LinkedIn, Indeed, Glassdoor, Greenhouse, Lever, Workday, Ashby or a company careers page: ${base}/extension`,
    `- Skill tests: ${base}/skills`,
    `- Career-change guides: ${base}/guides`,
    `- Blog (skills each industry is hiring for, every other day): ${base}/blog`,
    `- Career paths (the skills each role's live job postings ask for, and the roles they carry over to, measured nightly): ${base}/careers`,
    `- Skills Report (monthly: most-asked skills, AI skill demand by industry, rising and falling skills): ${base}/reports/skills`,
    ...GUIDES.map((g) => `  - ${g.from} to ${g.to}: ${base}/guides/${g.slug}`),
    `- Career roadmaps: ${base}/roadmaps`,
    `- Jobs by role and city: ${base}/roles`,
    `- For employers: ${base}/employers`,
    "",
  ].join("\n");
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "public, max-age=86400" } });
}
