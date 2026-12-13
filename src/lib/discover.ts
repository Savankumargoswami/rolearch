// Discover: a role's jobs ranked by the member's real fit, shared by the website (/discover) and the app.
import type { JobLite } from "@/data/types";
import { t } from "@/i18n";
import type { ListFit } from "@/lib/fit-list";
import type { Preferences } from "@/lib/preferences";

export type QueueItem = { job: JobLite; fit: ListFit; locationFit: number | null; reason: string };

/** The queue: the best matches worth reviewing one at a time (strong, potential and stretch, best first). */
export function queueOf(ranked: { job: JobLite; fit: ListFit }[], prefs: Preferences): QueueItem[] {
  const worth = ranked.filter((x) => x.fit.verdict === "strong" || x.fit.verdict === "potential" || x.fit.verdict === "stretch");
  return (worth.length ? worth : ranked).slice(0, 20).map(({ job, fit }) => ({ job, fit, locationFit: locationFit(job, prefs), reason: reason(fit) }));
}

/** How well the job's place and work mode match the member's saved preferences (0-100), or null without any. */
export function locationFit(job: JobLite, prefs: Preferences): number | null {
  const places = prefs.locations.map((l) => l.toLowerCase()).filter(Boolean);
  const pts: number[] = [];
  if (prefs.workMode !== "any") {
    pts.push(job.workplace === prefs.workMode ? 1 : prefs.workMode === "remote" ? 0 : job.workplace === "remote" ? 0.8 : 0.5);
  }
  if (places.length) {
    const where = `${job.city} ${job.country}`.toLowerCase();
    const near = places.some((l) => where.includes(l) || l.includes(job.city.toLowerCase()) || l.includes(job.country.toLowerCase()));
    pts.push(near ? 1 : job.workplace === "remote" ? 0.7 : 0.2);
  }
  return pts.length ? Math.round((pts.reduce((a, b) => a + b, 0) / pts.length) * 100) : null;
}

/** One line explaining the verdict: what's proven, what carries over, and the main gap. */
export function reason(f: ListFit): string {
  return [
    t("fit.listTitle", { strong: f.strong, total: f.total }),
    f.transfer ? t("fit.listTransfer", { what: f.transfer }) : "",
    f.missing ? t("fit.listMissing", { what: f.missing }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
