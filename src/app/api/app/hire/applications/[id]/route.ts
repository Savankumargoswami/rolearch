import type { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { t, type MessageKey } from "@/i18n";
import { json, preflight, unauthorized } from "@/lib/app-api";
import { appCompany, notCompany, stageLabel, text, whenText } from "@/lib/app-hire";
import { STD_FIELDS } from "@/lib/application-form";
import { addApplicantEventAs, applicantFit, moveApplicantAs } from "@/lib/hire-core";
import { application, companyJob, events, STAGES, type EventRow } from "@/lib/hiring";
import type { ProfileData } from "@/lib/profile-schema";
import { withDefaults } from "@/lib/profile-schema";
import { levelName, skillName } from "@/lib/skill-tests";

export const OPTIONS = preflight;
type Ctx = { params: Promise<{ id: string }> };

function eventLabel(e: EventRow): string {
  if (e.kind === "applied") return t("hire.evApplied");
  if (e.kind === "withdrawn") return t("hire.evWithdrawn");
  if (e.kind === "note") return t("hire.evNote");
  if (e.kind === "message") return t("hire.evMessage");
  return t("hire.evStage", { from: e.fromStage ? stageLabel(e.fromStage) : "", to: e.toStage ? stageLabel(e.toStage) : "" });
}

// GET /api/app/hire/applications/{id}: one applicant (rolearch.com/hire/applications/{id}): contact details, key
// answers, their JobFit for this job, screening answers, skill tests, cover letter, résumé as sent, stage and history.
export async function GET(request: NextRequest, { params }: Ctx) {
  const c = await appCompany(request);
  if (c === "signed_out") return unauthorized();
  if (c === "not_company") return notCompany();
  const app = await application(c.db, (await params).id);
  const job = app ? await companyJob(c.db, c.id, app.jobId) : null;
  if (!app || !job) return json({ error: "not_found" }, 404);
  // Recruiter view: the first time the company opens the application (db/036; ignored before it runs).
  await c.db.rpc("mark_application_viewed", { p_id: app.id }).then(
    () => undefined,
    () => undefined,
  );
  const [history, fit, { data: tests }] = await Promise.all([
    events(c.db, [app.id]).then((m) => m.get(app.id) ?? []),
    applicantFit(c.db, app),
    c.db.from("skill_attempts").select("id,skill,level,attempt_no,score,passed,submitted_at,proctor").eq("user_id", app.applicantId).eq("status", "graded").order("submitted_at", { ascending: false }).limit(30),
  ]);
  const s = app.snapshot;
  const keyLabels = new Map(STD_FIELDS.filter((f) => f.id === "workAuth" || f.id === "sponsorship").map((f) => [f.label, f.id === "workAuth" ? "Authorized to work" : "Needs sponsorship"]));
  const yesNo = (a: string) => (a === "yes" ? t("apply.yes") : a === "no" ? t("apply.no") : a || t("hire.none"));
  return json({
    id: app.id,
    job: { id: job.id, title: job.title },
    person: {
      id: app.applicantId,
      name: s.name || "Applicant",
      headline: s.headline,
      location: s.location,
      avatar: s.avatar,
      email: s.email,
      phone: s.phone ?? "",
      links: s.links.map((l) => ({ label: l.label || l.url.replace(/^https?:\/\//, ""), url: l.url })),
    },
    keyAnswers: app.answers
      .filter((a) => keyLabels.has(a.q))
      .map((a) => ({ label: keyLabels.get(a.q)!, value: a.a === "yes" ? "Yes" : a.a === "no" ? "No" : a.a || "—", good: a.q.startsWith("Are you legally") ? a.a === "yes" : a.a === "no" })),
    fit,
    fitNote: t("hire.fitNote"),
    answers: app.answers.filter((a) => !keyLabels.has(a.q)).map((a) => ({ q: a.q, a: yesNo(a.a) })),
    tests: (tests ?? []).map((a) => {
      const flags = Object.entries((a.proctor ?? {}) as Record<string, number>)
        .filter(([k]) => k !== "snapshot")
        .reduce((n, [, v]) => n + v, 0);
      return {
        id: a.id as string,
        passed: Boolean(a.passed),
        title: `${skillName(a.skill)} · ${levelName(a.level)} · ${Math.round(Number(a.score))}%`,
        line:
          t("skills.attemptLine", { n: a.attempt_no, date: new Date(a.submitted_at).toLocaleDateString("en-US", { dateStyle: "medium" }) }) +
          (flags ? ` · ${flags} proctoring flag${flags === 1 ? "" : "s"}` : ""),
        path: `/skills/result/${a.id}`,
      };
    }),
    coverLetter: s.coverLetter || app.note ? { title: s.coverLetter ? "Cover letter" : t("hire.noteFromApplicant"), body: s.coverLetter || app.note } : null,
    attested: s.attestedAt ? `The applicant confirmed the information is accurate and complete on ${whenText(s.attestedAt)}.` : null,
    resume: withDefaults({ resume: (s.resume as ProfileData["resume"]) ?? undefined }).resume,
    stage: app.stage,
    stageLabel: stageLabel(app.stage),
    stages: STAGES.map((x) => ({ id: x, label: stageLabel(x) })),
    history: [...history].reverse().map((e) => ({ id: e.id, label: eventLabel(e), body: e.body, when: whenText(e.createdAt) })),
    text: {
      ...text([
        "hire.answersTitle", "hire.resumeTitle", "hire.historyTitle", "hire.moveTo", "hire.stageMessage", "hire.messagePlaceholder", "hire.notePlaceholder",
        "hire.writeNote", "hire.writeMessage", "hire.save", "hire.send", "hire.errWithdrawn", "hire.candidateBack", "skills.applicantTitle", "skills.applicantNone", "skills.viewAnswers",
      ]),
      verdictLabel: t(`fit.verdict_${fit?.verdict ?? "insufficient"}` as MessageKey),
    },
  });
}

// PATCH /api/app/hire/applications/{id} {stage, message?}: move the applicant; the message shows in their tracker.
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const c = await appCompany(request);
  if (c === "signed_out") return unauthorized();
  if (c === "not_company") return notCompany();
  const id = (await params).id;
  const b = (await request.json().catch(() => null)) as { stage?: unknown; message?: unknown } | null;
  const res = await moveApplicantAs(c.db, c.viewer, id, String(b?.stage ?? ""), String(b?.message ?? ""));
  if (res.ok) revalidatePath("/hire", "layout");
  return json(res, res.ok ? 200 : 400);
}

// POST /api/app/hire/applications/{id} {kind: "note" | "message", body}: a private note, or a message the applicant sees.
export async function POST(request: NextRequest, { params }: Ctx) {
  const c = await appCompany(request);
  if (c === "signed_out") return unauthorized();
  if (c === "not_company") return notCompany();
  const id = (await params).id;
  const b = (await request.json().catch(() => null)) as { kind?: unknown; body?: unknown } | null;
  const res = await addApplicantEventAs(c.db, c.viewer, id, b?.kind === "message" ? "message" : b?.kind === "note" ? "note" : ("" as "note"), String(b?.body ?? ""));
  if (res.ok) revalidatePath(`/hire/applications/${id}`);
  return json(res, res.ok ? 200 : 400);
}
