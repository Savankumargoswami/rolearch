import type { NextRequest } from "next/server";
import { deleteVersionAs, downloadVersionAs } from "@/lib/account-core";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { accountFor } from "@/lib/profile";

export const OPTIONS = preflight;

// GET /api/app/resumes/{id}?format=pdf|docx&phone= — one version as a file (base64, for the phone to save or share).
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const q = request.nextUrl.searchParams;
  const format = q.get("format") === "docx" ? "docx" : "pdf";
  const r = await downloadVersionAs(me.db, await accountFor(me.db, me.id, me.email), (await params).id, format, q.get("phone") ?? "");
  return json(r, r.ok ? 200 : 404);
}

// DELETE /api/app/resumes/{id}
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const r = await deleteVersionAs(me.db, me.id, (await params).id);
  return json(r, r.ok ? 200 : 400);
}
