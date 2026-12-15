import type { NextRequest } from "next/server";
import { t } from "@/i18n";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import type { AtsFile } from "@/lib/ats";
import { fromProfile, type AtsDoc } from "@/lib/ats-doc";
import { accountFor } from "@/lib/profile";
import { coverLetterDocx } from "@/lib/resume-docx";
import { coverLetterPdf } from "@/lib/resume-pdf";
import type { Change } from "@/lib/resume-optimizer";
import type { Contact } from "@/lib/resume-reader";
import { checkProfileFor, checkUploadFor, coverLetterFor, downloadResumeFor, fitted, optimizeFor, rewriteEditFor, saveVersionFor, type AtsTarget, type Who } from "@/lib/resume-tools";
import { applyChoices, replaceText } from "@/lib/tailor-evidence";

export const OPTIONS = preflight;
// Reading and tailoring a resume are AI calls that can take a minute (as on rolearch.com/ats).
export const maxDuration = 120;

// Uploads arrive as base64 in JSON; requests are capped at about 4.5 MB, so the file itself at 3 MB.
const MAX_UPLOAD = 3 * 1024 * 1024;
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

type Body = {
  action?: string;
  file?: { name?: string; type?: string; base64?: string };
  resume?: AtsDoc;
  contact?: Contact;
  original?: AtsFile | null;
  mode?: "deep" | "onepage";
  changes?: Change[];
  kept?: number[];
  /** The member's own wording for an edit (typed, or picked from "Try another wording"). */
  edits?: { i: number; text: string }[];
  change?: Change;
  format?: "pdf" | "docx";
  company?: string;
  title?: string;
  paragraphs?: string[];
  /** For /resume-tools/pasted: a job from anywhere, pasted in (as rolearch.com/ats). */
  job?: { title?: string; company?: string; description?: string; url?: string };
};

const contactOf = (c: Contact | undefined): Contact => ({ email: String(c?.email ?? "").slice(0, 200), phone: String(c?.phone ?? "").slice(0, 40) });
const formatOf = (f: unknown) => (f === "docx" ? "docx" : "pdf");
const changesOf = (c: unknown): Change[] => (Array.isArray(c) ? c.slice(0, 40).map((x) => ({ section: String(x?.section ?? ""), before: String(x?.before ?? ""), after: String(x?.after ?? ""), why: String(x?.why ?? ""), requirement: x?.requirement ? String(x.requirement) : undefined })) : []);
/** The tailored resume as the member settled it: edits they turned down put back, and their own wording in place. */
function chosen(body: Body): AtsDoc | null {
  let doc = fitted(body.resume);
  if (!doc) return null;
  const changes = changesOf(body.changes);
  const kept = new Set((Array.isArray(body.kept) ? body.kept : []).map(Number).filter(Number.isInteger));
  if (kept.size) doc = applyChoices(doc, changes, kept);
  for (const e of Array.isArray(body.edits) ? body.edits.slice(0, 40) : []) {
    const c = changes[Number(e?.i)];
    const text = String(e?.text ?? "").trim().slice(0, 600);
    if (c && text && !kept.has(Number(e.i)) && text !== c.after) doc = replaceText(doc, c.after, text);
  }
  return doc;
}

// POST /api/app/resume-tools/{jobId}, or /resume-tools/pasted with `job` (title, company, description, link) for a job
// that isn't on Rolearch. — the website's resume tools for one job, for the phone app:
//   read     the member's profile, or an uploaded PDF / Word resume (not stored), as a resume, with its score
//   tailor   rewrite it for this job, only with what the member's work shows, and say what changed and why
//   rewrite  another wording for one suggested edit
//   file     the final resume (edits turned down put back) as a PDF or Word file
//   save     keep it as a resume version linked to this job
//   letter   a cover letter for this job from the resume's facts (text, and the file)
//   letterFile  the member's edited cover letter as a PDF or Word file
// Plan limits and per-hour limits are the same as on rolearch.com.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const who: Who = auth;
  const id = (await params).id.slice(0, 100);
  let body: Body;
  try {
    body = (await request.json()) as Body;
  } catch {
    return json({ ok: false, message: t("profile.errInvalid") });
  }
  const pasted = id === "pasted";
  const jobId: AtsTarget = pasted
    ? { title: String(body.job?.title ?? ""), company: String(body.job?.company ?? ""), description: String(body.job?.description ?? ""), url: String(body.job?.url ?? "") }
    : id;
  try {
    switch (body.action) {
      case "read": {
        let r;
        if (body.file?.base64) {
          const bytes = Buffer.from(String(body.file.base64), "base64");
          if (bytes.length > MAX_UPLOAD) return json({ ok: false, message: "That file is over 3 MB. Try a smaller PDF or Word file." });
          r = await checkUploadFor(who, jobId, { name: String(body.file.name ?? "resume").slice(0, 200), type: String(body.file.type ?? ""), bytes });
        } else r = await checkProfileFor(who, jobId, "");
        if (!r.ok) return json(r);
        return json({ ok: true, resume: r.resume, contact: r.contact, file: r.file, score: r.report.score, missing: r.report.keywords.filter((k) => k.inResume === 0).map((k) => k.name).slice(0, 20) });
      }
      case "tailor": {
        const r = await optimizeFor(who, jobId, body.resume as AtsDoc, contactOf(body.contact), [], body.original ?? null, body.mode === "onepage" ? "onepage" : "deep");
        if (!r.ok) return json(r);
        return json({ ok: true, before: r.before, after: r.report.score, goal: r.goal, resume: r.resume, changes: r.changes, blocking: r.blocking });
      }
      case "rewrite":
        return json(await rewriteEditFor(who, jobId, (body.change ?? {}) as Change, []));
      case "file": {
        const doc = chosen(body);
        if (!doc) return json({ ok: false, message: t("profile.errInvalid") });
        return json(await downloadResumeFor(doc, contactOf(body.contact), String(body.company ?? ""), formatOf(body.format)));
      }
      case "save": {
        const doc = chosen(body);
        if (!doc) return json({ ok: false, message: t("profile.errInvalid") });
        const kept = Array.isArray(body.kept) ? body.kept.length : 0;
        const accepted = Math.max(0, changesOf(body.changes).length - kept);
        return json(await saveVersionFor(who, jobId, { title: String(body.title ?? ""), company: String(body.company ?? "") }, doc, { accepted, kept }));
      }
      case "letter": {
        // No resume sent (the apply form's "Write it for me"): the member's profile.
        if (!body.resume) {
          const account = await accountFor(who.db, who.id, who.email);
          const profile = fromProfile(account.profile);
          if (profile.resume.experience.length + profile.resume.skills.length === 0) return json({ ok: false, message: t("ats.errEmptyProfile") });
          return json(await coverLetterFor(who, jobId, profile, { email: account.email, phone: "" }, formatOf(body.format)));
        }
        const doc = chosen(body);
        if (!doc) return json({ ok: false, message: t("profile.errInvalid") });
        return json(await coverLetterFor(who, jobId, doc, contactOf(body.contact), formatOf(body.format)));
      }
      case "letterFile": {
        const doc = fitted(body.resume);
        const paragraphs = (Array.isArray(body.paragraphs) ? body.paragraphs : []).map((p) => String(p).trim().slice(0, 3000)).filter(Boolean).slice(0, 12);
        if (!doc || !paragraphs.length) return json({ ok: false, message: t("profile.errInvalid") });
        const format = formatOf(body.format);
        const buf = format === "pdf" ? await coverLetterPdf(doc, contactOf(body.contact), paragraphs) : await coverLetterDocx(doc, contactOf(body.contact), paragraphs);
        const slug = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, "_").replace(/^_|_$/g, "").slice(0, 40);
        const company = String(body.company ?? "");
        return json({ ok: true, filename: `${slug(doc.full_name || "Cover")}${company ? `_${slug(company)}` : ""}_Cover_Letter.${format}`, base64: buf.toString("base64"), type: format === "pdf" ? "application/pdf" : DOCX });
      }
      default:
        return json({ ok: false, message: "Unknown action." }, 400);
    }
  } catch (e) {
    console.error("[app resume-tools] failed:", e instanceof Error ? (e.stack ?? e.message) : e);
    return json({ ok: false, message: t("ats.errUnexpected") });
  }
}
