import type { NextRequest } from "next/server";
import { t } from "@/i18n";
import { json, preflight, unauthorized } from "@/lib/app-api";
import { appCompany, notCompany, text } from "@/lib/app-hire";
import { count, postedAgo } from "@/lib/format";
import { applicationsFor, companyJobs, daysSince, events, overview, STRONG, viewsFor, WAITING_DAYS } from "@/lib/hiring";

export const OPTIONS = preflight;

const STAGE_LABEL = { new: "Applied", screening: "Screened", interview: "Interviewed", offer: "Offer made", hired: "Hired" } as const;

// GET /api/app/hire?range=30|90: the hiring dashboard (rolearch.com/hire): KPIs, waiting applicants, funnel,
// applicants per week, the company's jobs and its job feeds.
export async function GET(request: NextRequest) {
  const c = await appCompany(request);
  if (c === "signed_out") return unauthorized();
  if (c === "not_company") return notCompany();
  const range = request.nextUrl.searchParams.get("range") === "90" ? 90 : 30;
  const jobs = await companyJobs(c.db, c.id);
  const ids = jobs.map((j) => j.id);
  const [apps, views, { data: feedRows }] = await Promise.all([
    applicationsFor(c.db, c.id, ids),
    viewsFor(c.db, ids),
    c.db.from("employer_feeds").select("id, url, status, job_count, last_error, last_checked_at").order("created_at"),
  ]);
  const history = await events(c.db, apps.map((a) => a.id));
  const o = overview(apps, history, views, range);
  const open = jobs.filter((j) => j.status === "open").length;
  const pct = (n: number) => (o.applicants ? `${Math.round((n / o.applicants) * 100)}% of applicants` : "no applicants yet");
  const top = Math.max(1, o.funnel[0]?.n ?? 0);
  const v = c.viewer;
  return json({
    company: { name: v.companyName, website: v.website, verified: v.companyDomainMatches },
    unverified: v.companyDomainMatches ? null : { title: t("hire.unverifiedTitle"), body: t("hire.unverifiedBody", { site: v.website || "your website" }) },
    range,
    waiting: o.waiting.length
      ? `${o.waiting.length} ${o.waiting.length === 1 ? "applicant has" : "applicants have"} waited ${WAITING_DAYS}+ days with no reply. Reply before day 21 so your jobs don't get a “Slow to respond” label.`
      : null,
    kpis: [
      { label: "Open jobs", value: count(open), note: jobs.length - open ? `${jobs.length - open} closed` : "all live" },
      { label: "Applicants", value: count(o.applicants), note: `last ${range} days` },
      { label: "Avg. verified match", value: o.avgMatch === null ? "–" : `${o.avgMatch}%`, note: `${o.strong} strong matches (${STRONG}%+)` },
      { label: "Median first reply", value: o.medianFirstReply === null ? "–" : `${o.medianFirstReply} d`, note: "Rolearch flags 21+ days" },
      { label: "Interviews", value: count(o.interviews), note: pct(o.interviews) },
      { label: "Offers accepted", value: o.offers ? `${o.hired} of ${o.offers}` : "–", note: o.offers ? `${Math.round((o.hired / o.offers) * 100)}% acceptance` : "no offers yet" },
    ],
    funnel: o.funnel.map((f, i) => ({ label: STAGE_LABEL[f.stage], n: f.n, pct: Math.round((f.n / top) * 100), showPct: i > 0 })),
    weekly: o.weekly,
    jobs: jobs.map((j) => {
      const p = o.perJob.get(j.id) ?? { views: 0, applicants: 0, strong: 0, avgMatch: null, waiting: 0 };
      return {
        id: j.id,
        title: j.title,
        open: j.status === "open",
        status: j.status === "open" ? t("hire.open") : t("hire.closed"),
        place: [j.city, j.country].filter(Boolean).join(", "),
        days: daysSince(j.postedAt),
        views: p.views,
        applicants: p.applicants,
        strong: p.strong,
        avgMatch: p.avgMatch === null ? t("hire.none") : `${p.avgMatch}%`,
        waiting: p.waiting,
      };
    }),
    feeds: (feedRows ?? []).map((f) => ({
      id: f.id as string,
      url: f.url as string,
      status: f.status as "pending" | "ok" | "error",
      line:
        f.status === "ok"
          ? t("hire.feedOk", { n: f.job_count ?? 0, ago: f.last_checked_at ? postedAgo(daysSince(f.last_checked_at)) : "" })
          : f.status === "error"
            ? t("hire.feedError", { e: f.last_error ?? "" })
            : t("hire.feedPending", { n: f.job_count ?? 0 }),
    })),
    text: text(["hire.dashboardTitle", "hire.jobsTitle", "hire.noJobs", "hire.post", "hire.feedTitle", "hire.feedLead", "hire.feedWhereTitle", "hire.feedWhere", "hire.feedUrl", "hire.feedConnect", "hire.feedChecking", "hire.feedRemove", "hire.feedRemoveConfirm", "hire.errUnverified", "talent.title"]),
  });
}
