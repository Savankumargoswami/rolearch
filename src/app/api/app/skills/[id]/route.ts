import type { NextRequest } from "next/server";
import { t } from "@/i18n";
import { testResources } from "@/data/learning";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { badgeCode, badgeTitle, linkedInAddUrl } from "@/lib/badge";
import { ATTEMPT_COLUMNS, PASS_MARK, RETRY_HOURS, callAssess, deadlinePassed, levelName, skillName, type Attempt } from "@/lib/skill-tests";
import { utm } from "@/lib/utm";

export const OPTIONS = preflight;

// GET /api/app/skills/{attemptId} — one of the member's own test results, with badge sharing or free courses to retake.
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const id = (await params).id;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ result: null });
  const read = () => me.db.from("skill_attempts").select(ATTEMPT_COLUMNS).eq("id", id).eq("user_id", me.id).maybeSingle();
  let { data } = await read();
  if (!data) return json({ result: null });
  let a = data as Attempt;
  if (a.status === "in_progress") {
    if (!deadlinePassed(a.deadline)) return json({ result: null, inProgress: true });
    await callAssess("/submit", { user_id: me.id, attempt_id: id }); // time ran out while away: grade what was saved
    ({ data } = await read());
    a = data as Attempt;
  }
  const score = Number(a.score ?? 0);
  const skill = skillName(a.skill);
  const lvl = levelName(a.level);
  const issued = a.submitted_at ?? a.started_at;
  const code = badgeCode(a.id);
  const page = `https://www.rolearch.com/badge/${code}`;
  const badge = { id: a.id, skill, level: lvl, score: 0, issued };
  const { featured, links } = a.passed ? { featured: null, links: [] } : testResources(a.skill);
  return json({
    result: {
      title: t("skills.resultTitle", { skill, level: lvl }),
      attemptLine: t("skills.attemptLine", { n: a.attempt_no, date: new Date(a.started_at).toLocaleDateString("en-US", { dateStyle: "medium" }) }),
      passed: Boolean(a.passed),
      score,
      scoreLine: t("skills.scoreLine", { score: score.toFixed(score % 1 ? 1 : 0) }),
      passMark: PASS_MARK,
      retryAt: !a.passed && a.submitted_at ? new Date(new Date(a.submitted_at).getTime() + RETRY_HOURS * 3600_000).toISOString() : null,
      share: a.passed
        ? {
            title: badgeTitle(badge),
            addUrl: linkedInAddUrl(badge, utm(page, "linkedin", "certification", "skill-badge")),
            postUrl: `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(utm(page, "linkedin", "social", "skill-badge"))}`,
            pageUrl: page,
          }
        : null,
      learn: a.passed ? null : { featured, links },
      privateNote: t("skills.privateNote"),
    },
  });
}
