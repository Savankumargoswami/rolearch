"use server";

import { t } from "@/i18n";
import type { AnswerFeedback, PrepQuestion } from "@/lib/interview-prep";
import { prepFeedbackAs, prepQuestionsAs } from "@/lib/interview-core";
import { loadViewer } from "@/lib/profile";

type Fail = { ok: false; message: string };

/** Interview questions for one job, from its description and the member's own profile. */
export async function prepQuestions(jobId: string): Promise<{ ok: true; questions: PrepQuestion[] } | Fail> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  return prepQuestionsAs(viewer, jobId);
}

/** Feedback on one practice answer: what worked, what's missing, and the knowledge gaps it revealed. */
export async function prepFeedback(jobId: string, question: string, answer: string): Promise<{ ok: true; feedback: AnswerFeedback } | Fail> {
  const viewer = await loadViewer();
  if (!viewer) return { ok: false, message: t("profile.errSignedOut") };
  return prepFeedbackAs(viewer, jobId, question, answer);
}
