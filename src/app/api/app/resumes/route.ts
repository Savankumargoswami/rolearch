import type { NextRequest } from "next/server";
import { t, type MessageKey } from "@/i18n";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";

export const OPTIONS = preflight;

// GET /api/app/resumes — the member's tailored resume versions (rolearch.com/account/resumes), with each one's outcome.
export async function GET(request: NextRequest) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const [{ data, error }, { data: tracked }] = await Promise.all([
    me.db.from("resume_versions").select("id,job_id,title,company,label,accepted,kept,created_at").eq("user_id", me.id).order("created_at", { ascending: false }).limit(100),
    me.db.from("tracked_jobs").select("*").eq("user_id", me.id),
  ]);
  if (error) return json({ versions: [], error: t("tracker.errNotReady") });
  const outcome = new Map<string, string>();
  for (const r of (tracked ?? []) as Record<string, unknown>[]) if (typeof r.resume_version === "string") outcome.set(r.resume_version, String(r.status));
  return json({
    lead: t("versions.lead"),
    original: { title: t("versions.original"), note: t("versions.originalNote") },
    empty: t("versions.empty"),
    versions: (data ?? []).map((v) => ({
      id: v.id as string,
      jobId: (v.job_id as string | null) ?? null,
      title: (v.label || v.title || t("versions.untitled")) as string,
      createdAt: v.created_at as string,
      counts: t("versions.counts", { accepted: v.accepted, kept: v.kept }),
      outcome: outcome.has(v.id) ? t(`tracker.s_${outcome.get(v.id)}` as MessageKey) : null,
    })),
  });
}
