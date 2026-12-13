import type { NextRequest } from "next/server";
import { getJob } from "@/data/db";
import { t } from "@/i18n";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { readForm, SOURCES, STD_FIELDS, type ApplicationInput } from "@/lib/application-form";
import { applyAs } from "@/lib/apply-core";
import { accountFor } from "@/lib/profile";

export const OPTIONS = preflight;

type Params = { params: Promise<{ id: string }> };

/**
 * GET /api/app/apply/{id} — how this member can apply to a job, for the app's job screen and apply form.
 * state: "here" (posted on Rolearch: apply in the app), "external" (apply on the company's site), "applied",
 * "closed", "company" (company accounts can't apply) or "not_ready" (the profile is too empty to send).
 * `tracked` is the job's tracker status, if it's in the tracker.
 */
export async function GET(request: NextRequest, { params }: Params) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const id = (await params).id;
  const [job, acct, { data: row }, { data: tr }] = await Promise.all([
    getJob(id),
    accountFor(me.db, me.id, me.email),
    me.db.from("jobs").select("id,title,company,status,posted_by,questions").eq("id", id).maybeSingle(),
    me.db.from("tracked_jobs").select("status").eq("user_id", me.id).eq("job_id", id).maybeSingle(),
  ]);
  const tracked = (tr?.status as string | undefined) ?? null;
  const base = { tracked, title: job?.title ?? row?.title ?? "", company: job?.company ?? row?.company ?? "", externalUrl: job?.jobUrl ?? "" };
  if (!row?.posted_by) return json({ ...base, state: job ? "external" : "closed" });
  const { data: existing } = await me.db.from("applications").select("id").eq("job_id", id).eq("applicant_id", me.id).maybeSingle();
  const p = acct.profile;
  const ready = Boolean(p.full_name.trim()) && p.resume.experience.length + p.resume.skills.length + p.resume.education.length > 0;
  const state = acct.accountType === "company" ? "company" : existing ? "applied" : row.status !== "open" ? "closed" : ready ? "here" : "not_ready";
  if (state !== "here") return json({ ...base, state, message: state === "not_ready" ? t("apply.errProfile") : state === "company" ? t("apply.errCompany") : "" });
  // Prefilled from the profile, as on the website; the applicant can change anything before sending.
  const [first, ...rest] = p.full_name.trim().split(/\s+/);
  const form = readForm(row.questions);
  return json({
    ...base,
    state,
    form: { modes: form.modes, custom: form.custom },
    fields: STD_FIELDS.map(({ id: fid, label, step, input }) => ({ id: fid, label, step, input })),
    sources: SOURCES,
    prefill: {
      firstName: first ?? "",
      lastName: rest.join(" "),
      phone: "",
      location: p.location,
      linkedin: p.links.find((l) => /linkedin\.com/i.test(l.url))?.url ?? "",
      website: p.links.find((l) => l.url && !/linkedin\.com/i.test(l.url))?.url ?? "",
    },
    sender: { name: p.full_name || me.email, headline: p.headline, location: p.location, avatarUrl: acct.avatarUrl },
    resume: {
      roles: p.resume.experience.map((e) => [e.title, e.company].filter(Boolean).join(", ")),
      schools: p.resume.education.map((e) => [e.degree, e.school].filter(Boolean).join(", ")),
      skills: p.resume.skills,
    },
  });
}

// POST /api/app/apply/{id} — send the application (the same checks and scoring as the website).
export async function POST(request: NextRequest, { params }: Params) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const input = (await request.json().catch(() => null)) as ApplicationInput | null;
  if (!input || typeof input !== "object") return json({ ok: false, message: t("apply.errSave") }, 400);
  const acct = await accountFor(me.db, me.id, me.email);
  const r = await applyAs(me.db, acct, (await params).id, { ...input, std: input.std ?? {}, custom: input.custom ?? {}, attest: input.attest === true });
  return json(r, r.ok ? 200 : 400);
}
