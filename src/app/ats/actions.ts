"use server";

import { t } from "@/i18n";
import type { AtsFile } from "@/lib/ats";
import type { AtsDoc } from "@/lib/ats-doc";
import type { Change, TailorMode } from "@/lib/resume-optimizer";
import type { Contact } from "@/lib/resume-reader";
import { reviewResume, strengthenLine, type Review } from "@/lib/resume-coach";
import { signShare } from "@/lib/share-card";
import { allow } from "@/lib/rate-limit";
import { unsupported } from "@/lib/tailor-evidence";
import {
  checkProfileFor,
  checkUploadFor,
  coverLetterFor,
  downloadResumeFor,
  fitted,
  jobFor,
  optimizeFor,
  rewriteEditFor,
  saveVersionFor,
  websiteWho,
  type AtsTarget,
  type Checked,
  type FileResult,
  type OptimizedResult,
} from "@/lib/resume-tools";

export type { AtsTarget, Checked, OptimizedResult } from "@/lib/resume-tools";

async function signedIn() {
  return websiteWho();
}
const signedOut = () => ({ ok: false as const, message: t("profile.errSignedOut") });

/** A link to a public score card, for members to share after a check. */
export async function shareLink(before: number | null, after: number, title: string): Promise<string | null> {
  if (!(await signedIn())) return null;
  const n = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
  return `/s/${signShare({ before: before === null ? null : n(before), after: n(after), title: String(title).trim() })}`;
}

/** Any unexpected failure (a timeout upstream, an API error) comes back as a message instead of breaking the page. */
function guarded<A extends unknown[], R>(name: string, fn: (...args: A) => Promise<R>) {
  return async (...args: A): Promise<R | { ok: false; message: string }> => {
    try {
      return await fn(...args);
    } catch (e) {
      console.error(`[ats] ${name} failed:`, e instanceof Error ? e.stack ?? e.message : e);
      return { ok: false, message: t("ats.errUnexpected") };
    }
  };
}

export async function checkProfile(target: AtsTarget, phone: string): Promise<Checked> {
  const who = await websiteWho();
  if (!who) return signedOut();
  return (await guarded("checkProfile", checkProfileFor)(who, target, phone)) as Checked;
}
export async function checkUpload(target: AtsTarget, form: FormData): Promise<Checked> {
  const who = await websiteWho();
  if (!who) return signedOut();
  const file = form.get("resume");
  const upload = file instanceof File && file.size > 0 ? { name: file.name, type: file.type, bytes: Buffer.from(await file.arrayBuffer()) } : null;
  return (await guarded("checkUpload", checkUploadFor)(who, target, upload)) as Checked;
}
export async function optimizeForJob(target: AtsTarget, resume: AtsDoc, contact: Contact, confirmed: string[], original: AtsFile | null, mode: TailorMode = "deep"): Promise<OptimizedResult> {
  const who = await websiteWho();
  if (!who) return signedOut();
  return (await guarded("optimizeForJob", optimizeFor)(who, target, resume, contact, confirmed, original, mode)) as OptimizedResult;
}
export async function downloadResume(resume: AtsDoc, contact: Contact, company: string, format: "docx" | "pdf"): Promise<FileResult> {
  if (!(await websiteWho())) return signedOut();
  return (await guarded("downloadResume", downloadResumeFor)(resume, contact, company, format)) as FileResult;
}
export async function coverLetter(target: AtsTarget, resume: AtsDoc, contact: Contact, format: "docx" | "pdf"): Promise<FileResult & { text?: string }> {
  const who = await websiteWho();
  if (!who) return signedOut();
  return (await guarded("coverLetter", coverLetterFor)(who, target, resume, contact, format)) as FileResult & { text?: string };
}

/** "Rewrite": a different wording for one suggested edit, under the same evidence rules. */
export async function rewriteEdit(target: AtsTarget, change: Change, confirmed: string[]): Promise<{ ok: true; after: string } | { ok: false; message: string }> {
  const who = await websiteWho();
  if (!who) return signedOut();
  return rewriteEditFor(who, target, change, confirmed);
}

/** Resume version manager: keeps a tailored resume as its own version (the profile stays the original). */
export async function saveVersion(
  target: AtsTarget,
  meta: { title: string; company: string },
  resume: AtsDoc,
  counts: { accepted: number; kept: number },
): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const who = await websiteWho();
  if (!who) return signedOut();
  return saveVersionFor(who, target, meta, resume, counts);
}

/** AI Recruiter Review: every bullet scored for this job, hidden matches, and questions for weak bullets. */
export async function reviewForJob(target: AtsTarget, resume: AtsDoc): Promise<{ ok: true; review: Review } | { ok: false; message: string }> {
  try {
    const user = await signedIn();
    if (!user) return { ok: false, message: t("profile.errSignedOut") };
    if (!(await allow(user.id, "review"))) return { ok: false, message: t("ats.errLimit") };
    const parsed = fitted(resume);
    if (!parsed) return { ok: false, message: t("profile.errInvalid") };
    const found = await jobFor(target);
    if ("error" in found) return { ok: false, message: found.error };
    const review = await reviewResume({ resume: parsed, job: { title: found.job.title, company: found.job.company, description: found.description } });
    if (!review) return { ok: false, message: t("ats.errReview") };
    return { ok: true, review };
  } catch (e) {
    console.error("[ats] reviewForJob failed:", e instanceof Error ? e.stack ?? e.message : e);
    return { ok: false, message: t("ats.errUnexpected") };
  }
}

/** A weak bullet made stronger with the candidate's own answer (no facts beyond the bullet and the answer). */
export async function strengthenBullet(
  target: AtsTarget,
  input: { original: string; question: string; answer: string; requirement: string },
): Promise<{ ok: true; after: string } | { ok: false; message: string }> {
  try {
    const user = await signedIn();
    if (!user) return { ok: false, message: t("profile.errSignedOut") };
    if (!(await allow(user.id, "rewrite"))) return { ok: false, message: t("ats.errLimit") };
    const original = String(input.original ?? "").slice(0, 600);
    const answer = String(input.answer ?? "").slice(0, 600);
    if (!original.trim()) return { ok: false, message: t("ats.errRewrite") };
    const found = await jobFor(target);
    if ("error" in found) return { ok: false, message: found.error };
    const line = await strengthenLine({
      original,
      question: String(input.question ?? "").slice(0, 300),
      answer,
      requirement: String(input.requirement ?? "").slice(0, 200),
      job: { title: found.job.title, description: found.description },
    });
    if (!line) return { ok: false, message: t("ats.errRewrite") };
    // No job skill the bullet and the answer don't show.
    const keywords = (found.job.keywords?.hard ?? found.job.skills).slice(0, 40);
    const bad = unsupported({ section: "", before: original, after: line, why: "" }, `${original}\n${answer}`, keywords, []);
    if (bad.length) return { ok: false, message: t("ats.errRewriteEvidence", { what: bad.slice(0, 3).join(", ") }) };
    return { ok: true, after: line };
  } catch (e) {
    console.error("[ats] strengthenBullet failed:", e instanceof Error ? e.stack ?? e.message : e);
    return { ok: false, message: t("ats.errUnexpected") };
  }
}
