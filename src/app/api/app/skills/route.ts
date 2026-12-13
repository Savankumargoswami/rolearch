import type { NextRequest } from "next/server";
import { t } from "@/i18n";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { LEVELS, SKILLS, levelName, retryLabel, skillName } from "@/lib/skill-tests";

export const OPTIONS = preflight;

type Row = { id: string; skill: string; level: string; status: string; score: number | null; passed: boolean | null; submitted_at: string | null; started_at: string };

// GET /api/app/skills — the skill tests, where the member stands on each level, and their badges (rolearch.com/skills).
export async function GET(request: NextRequest) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const { data } = await me.db.from("skill_attempts").select("id,skill,level,status,score,passed,submitted_at,started_at").eq("user_id", me.id).order("started_at", { ascending: false });
  const attempts = (data ?? []) as Row[];
  const skills = SKILLS.map((s) => ({
    id: s.id,
    name: s.name,
    levels: LEVELS.map((l) => {
      const mine = attempts.filter((a) => a.skill === s.id && a.level === l.id);
      const pass = mine.find((a) => a.passed);
      const last = mine[0];
      const base = { id: l.id, name: l.name, retryLabel: null as string | null };
      if (pass) return { ...base, state: "passed", score: Number(pass.score), attemptId: pass.id };
      if (last?.status === "in_progress") return { ...base, state: "in_progress", score: null, attemptId: last.id };
      const wait = last ? retryLabel(last.submitted_at) : null;
      if (last && wait) return { ...base, state: "cooling", score: Number(last.score ?? 0), attemptId: last.id, retryLabel: wait };
      if (last) return { ...base, state: "retake", score: Number(last.score ?? 0), attemptId: last.id };
      return { ...base, state: "new", score: null, attemptId: null };
    }),
  }));
  return json({
    how: [t("skills.how1"), t("skills.how2"), t("skills.how3"), t("skills.how4")],
    lead: t("skills.lead"),
    skills,
    badges: attempts.filter((a) => a.passed).map((a) => ({ attemptId: a.id, label: `${skillName(a.skill)} · ${levelName(a.level)}` })),
  });
}
