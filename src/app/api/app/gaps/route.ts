import type { NextRequest } from "next/server";
import { t, type MessageKey } from "@/i18n";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { coreTitle } from "@/lib/ats";
import { careerGaps, type SkillGap } from "@/lib/career-gaps";
import { summarize } from "@/lib/fit-list";
import { loadPreferences } from "@/lib/preferences";
import { accountFor } from "@/lib/profile";
import { roadmapForTitle } from "@/lib/roadmaps";
import { careerNetwork } from "@/lib/skill-graph";
import { transitionPath } from "@/lib/transitions";

export const OPTIONS = preflight;

const STAGES = ["explore", "learn", "experience", "land"] as const;
const level = (n: number) => (n >= 80 ? "advanced" : n >= 45 ? "intermediate" : n > 0 ? "beginner" : "none");

// GET /api/app/gaps?role= — the career gap-to-action roadmap, as on rolearch.com/gaps, with its text written out.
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
  if (!role) return json({ role: "", jobs: 0 });

  const [g, roadmap] = await Promise.all([careerGaps(role, viewer), roadmapForTitle(role)]);
  if (g.jobs === 0) return json({ role, jobs: 0, none: t("discover.none", { role }) });
  const stageAt = STAGES.indexOf(g.stage as (typeof STAGES)[number]);
  const proven = (s: SkillGap) => s.tier === "verified" || s.tier === "proven";
  const path = transitionPath(current?.title ?? p.headline, role);
  const routes = path ? await careerNetwork(path.from, path.to, [...p.resume.skills, ...g.skills.filter(proven).map((s) => s.name)]) : [];
  const where = (s: SkillGap) => (s.where === "skills" ? t("fit.yourSkills") : (s.where ?? ""));
  return json({
    role,
    jobs: g.jobs,
    lead: `${t("gaps.roadmapLead", { role })} ${t("gaps.pathLead", { n: g.jobs })}`,
    roadmap,
    move: path
      ? {
          routes: routes.map((r) => ({ ...r, label: r.steps.join(" → ") })),
          evidence: g.skills
            .filter((s) => (proven(s) || s.tier === "transferable") && (s.quote || s.via))
            .slice(0, 6)
            .map((s) => ({
              name: s.name,
              line: s.tier === "transferable" ? t("fit.ev_transferable", { via: s.via ?? "", where: where(s) }) : t("fit.ev_proven", { where: where(s) }),
              quote: s.quote ?? "",
            })),
        }
      : null,
    stages: STAGES.map((id, i) => ({
      id,
      label: t(`gaps.stage_${id}` as MessageKey),
      state: i < stageAt ? "done" : i === stageAt ? "now" : i === stageAt + 1 ? "next" : "later",
      stateLabel: i < stageAt ? t("gaps.done") : i === stageAt ? t("gaps.now") : i === stageAt + 1 ? t("gaps.next") : t("gaps.later"),
    })),
    advice: t(`gaps.advice_${g.stage}` as MessageKey),
    toBuild: g.skills
      .filter((s) => !proven(s))
      .map((s) => ({
        name: s.name,
        demand: s.demand,
        demandLabel: t("gaps.inJobs", { n: s.demand }),
        progress: s.progress,
        levelLabel: t(`gaps.level_${level(s.progress)}` as MessageKey),
        now:
          s.tier === "listed" ? t("gaps.now_listed", { where: where(s) }) : s.tier === "transferable" ? t("gaps.now_transferable", { via: s.via ?? "" }) : s.tier === "missing" ? t("gaps.now_missing") : "",
        project: t("gaps.projectIdea", { skill: s.name }),
        test: s.test ?? null,
        testLabel: s.test ? t("gaps.evidenceTest", { name: s.test.name }) : t("gaps.evidenceProfile"),
      })),
    have: g.skills.filter(proven).map((s) => ({ name: s.name, demandLabel: t("gaps.inJobs", { n: s.demand }) })),
    best: g.best.map(({ job, fit }) => ({ job, fit: summarize(fit) })),
  });
}
