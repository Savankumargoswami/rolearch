import type { NextRequest } from "next/server";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { addComment, comments } from "@/lib/post-engagement";

export const OPTIONS = preflight;

// GET /api/app/posts/{id}/comments — the post's comments, oldest first.
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  return json({ comments: await comments(auth.db, (await params).id) });
}

// POST /api/app/posts/{id}/comments {body} — reviewed first, like on the website; returns the new comment.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const input = (await request.json().catch(() => null)) as { body?: unknown } | null;
  if (typeof input?.body !== "string") return json({ ok: false, message: "Write a comment first." }, 400);
  const result = await addComment(auth.db, auth.id, (await params).id, input.body);
  return json(result, result.ok ? 200 : 422);
}
