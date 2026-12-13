import type { NextRequest } from "next/server";
import { json, preflight, unauthorized } from "@/lib/app-api";
import { appCompany, notCompany, stageLabel, text } from "@/lib/app-hire";
import { applicationsFor, companyJobs, daysSince, STAGES, STRONG, WAITING_DAYS } from "@/lib/hiring";

export const OPTIONS = preflight;

// GET /api/app/hire/candidates?job=&stage=&strong=1&waiting=1: every applicant across the company's jobs
// (rolearch.com/hire/candidates), ranked by verified match, with the same filters as the website.
export async function GET(request: NextRequest) {
  const c = await appCompany(request);
  if (c === "signed_out") return unauthorized();
  if (c === "not_company") return notCompany();
  const sp = request.nextUrl.searchParams;
  const want = { job: sp.get("job") ?? "", stage: sp.get("stage") ?? "", strong: sp.get("strong") === "1", waiting: sp.get("waiting") === "1" };
  const jobs = await companyJobs(c.db, c.id);
  const titles = new Map(jobs.map((j) => [j.id, j.title]));
  const apps = await applicationsFor(c.db, c.id, jobs.map((j) => j.id));
  const isWaiting = (a: (typeof apps)[number]) => a.stage === "new" && daysSince(a.createdAt) >= WAITING_DAYS;
  const shown = apps
    .filter((a) => (!want.job || a.jobId === want.job) && (!want.strong || (a.matchScore ?? 0) >= STRONG) && (!want.waiting || isWaiting(a)) && (!want.stage || a.stage === want.stage))
    .sort((a, b) => (b.matchScore ?? -1) - (a.matchScore ?? -1));
  return json({
    jobs: jobs.map((j) => ({ id: j.id, title: j.title })),
    stages: [{ id: "", label: "All stages" }, ...STAGES.map((s) => ({ id: s, label: s === "rejected" ? "Not moving forward" : stageLabel(s) }))],
    moveStages: STAGES.map((s) => ({ id: s, label: stageLabel(s) })),
    strongLabel: `Strong matches only (${STRONG}%+)`,
    waitingLabel: `Waiting ${WAITING_DAYS}+ days`,
    lead: "Ranked by verified match. Move anyone to a new stage; they see the update in their tracker.",
    count: `${shown.length} ${shown.length === 1 ? "candidate" : "candidates"}`,
    empty: "No one here yet.",
    candidates: shown.map((a) => {
      const days = daysSince(a.createdAt);
      const waiting = isWaiting(a);
      return {
        id: a.id,
        name: a.snapshot.name || "Applicant",
        headline: a.snapshot.headline,
        avatar: a.snapshot.avatar,
        job: `For: ${titles.get(a.jobId) ?? "a job"}`,
        match: a.matchScore !== null ? `${a.matchScore}% match` : null,
        strong: (a.matchScore ?? 0) >= STRONG,
        details: [a.atsScore !== null ? `Resume ATS ${a.atsScore}%` : "", (a.match.missing?.length ?? 0) > 0 ? `Missing: ${a.match.missing!.slice(0, 3).join(", ")}` : ""].filter(Boolean).join(" · "),
        waiting,
        when: waiting ? `Waiting ${days} days for a reply` : `Applied ${days === 0 ? "today" : days === 1 ? "1 day ago" : `${days} days ago`}`,
        stage: a.stage,
      };
    }),
    text: text(["hire.moveTo"]),
  });
}
