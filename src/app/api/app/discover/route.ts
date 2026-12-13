import type { NextRequest } from "next/server";
import { searchJobs } from "@/data/db";
import type { JobLite } from "@/data/types";
import { t } from "@/i18n";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { coreTitle } from "@/lib/ats";
import { queueOf, reason } from "@/lib/discover";
import type { Verdict } from "@/lib/fit";
import { fitsFor, type ListFit } from "@/lib/fit-list";
import { loadPreferences } from "@/lib/preferences";
import { accountFor } from "@/lib/profile";

export const OPTIONS = preflight;

const ORDER: Verdict[] = ["strong", "potential", "stretch", "poor", "insufficient"];

// GET /api/app/discover?role= — a role's jobs ranked by the member's real fit, as on rolearch.com/discover.
export async function GET(request: NextRequest) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const viewer = await accountFor(me.db, me.id, me.email);
  const p = viewer.profile;
  const current = p.resume.experience.find((e) => e.current) ?? p.resume.experience[0];
  const prefs = await loadPreferences(me.db);
  const asked = (request.nextUrl.searchParams.get("role") ?? "").trim().slice(0, 80);
  const role = asked || prefs.targetRoles[0] || coreTitle(current?.title ?? "") || coreTitle(p.headline);
  if (p.resume.experience.length + p.resume.skills.length === 0) return json({ role, needProfile: true, message: t("discover.needProfile") });
  if (!role) return json({ role: "", queue: [], groups: [], found: 0 });

  const q = { q: role, cat: "all" as const, where: "anywhere" as const, remote: false, visa: false, pay: false, level: "any" as const, sort: "match" as const };
  const [a, b] = await Promise.all([searchJobs(q, 1, 40), searchJobs(q, 2, 40)]);
  const jobs: JobLite[] = [...a.jobs, ...b.jobs.filter((j) => !a.jobs.some((x) => x.id === j.id))];
  const fits = await fitsFor(jobs, viewer);
  const ranked = jobs
    .map((job) => ({ job, fit: fits.get(job.id) }))
    .filter((x): x is { job: JobLite; fit: ListFit } => Boolean(x.fit))
    .sort((x, y) => y.fit.score - x.fit.score);
  return json({
    role,
    found: ranked.length,
    none: ranked.length ? "" : t("discover.none", { role }),
    queue: queueOf(ranked, prefs),
    groups: ORDER.map((v) => ({
      verdict: v,
      label: t(`fit.verdict_${v}`),
      short: t(`fit.short_${v}`),
      items: ranked
        .filter((x) => x.fit.verdict === v)
        .slice(0, v === "poor" ? 8 : 30)
        .map(({ job, fit }) => ({ job, fit, reason: reason(fit) })),
    })).filter((g) => g.items.length),
  });
}
