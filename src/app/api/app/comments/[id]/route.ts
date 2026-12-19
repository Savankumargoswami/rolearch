import type { NextRequest } from "next/server";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { deleteComment, reportComment } from "@/lib/post-engagement";

export const OPTIONS = preflight;

// DELETE /api/app/comments/{id} — your own comment, or any comment on your post.
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const ok = await deleteComment(auth.db, (await params).id);
  return json({ ok }, ok ? 200 : 403);
}

// POST /api/app/comments/{id} {report: true} — reports someone else's comment to the Rolearch team.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const input = (await request.json().catch(() => null)) as { report?: unknown } | null;
  if (input?.report !== true) return json({ ok: false }, 400);
  const ok = await reportComment(auth.db, (await params).id);
  return json({ ok }, ok ? 200 : 403);
}
