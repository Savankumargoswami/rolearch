import type { NextRequest } from "next/server";
import { t } from "@/i18n";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import type { TrackerStatus } from "@/lib/tracker";
import { addLogEntryAs, untrackJobAs, updateManagerAs, updateTrackedAs, type ManagerPatch, type TrackResult } from "@/lib/tracker-core";

export const OPTIONS = preflight;

type Params = { params: Promise<{ jobId: string }> };

// PATCH /api/app/tracker/{jobId} — any of: {status}, {notes}, {manager: {...}}, {log: {kind, text}}.
export async function PATCH(request: NextRequest, { params }: Params) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const jobId = decodeURIComponent((await params).jobId).slice(0, 200);
  const body = (await request.json().catch(() => null)) as { status?: string; notes?: string; manager?: ManagerPatch; log?: { kind: string; text: string } } | null;
  if (!body) return json({ ok: false, message: t("tracker.errSave") }, 400);
  let r: TrackResult = { ok: true };
  if (body.status !== undefined || body.notes !== undefined) {
    r = await updateTrackedAs(me.db, me.id, jobId, {
      ...(body.status !== undefined ? { status: String(body.status) as TrackerStatus } : {}),
      ...(body.notes !== undefined ? { notes: String(body.notes) } : {}),
    });
  }
  if (r.ok && body.manager && typeof body.manager === "object") r = await updateManagerAs(me.db, me.id, jobId, body.manager);
  if (r.ok && body.log) r = await addLogEntryAs(me.db, me.id, jobId, body.log);
  return json(r, r.ok ? 200 : 400);
}

// DELETE /api/app/tracker/{jobId} — take a job off the tracker.
export async function DELETE(request: NextRequest, { params }: Params) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const r = await untrackJobAs(me.db, me.id, decodeURIComponent((await params).jobId).slice(0, 200));
  return json(r, r.ok ? 200 : 400);
}
