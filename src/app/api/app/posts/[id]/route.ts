import type { NextRequest } from "next/server";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { tellAuthor } from "@/lib/post-publish";

export const OPTIONS = preflight;

const UUID = /^[0-9a-f-]{36}$/i;

// DELETE /api/app/posts/{id} — removes the member's own post and its images.
export async function DELETE(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const id = (await params).id;
  if (!UUID.test(id)) return json({ ok: false }, 400);
  const { data } = await auth.db.from("posts").select("images").eq("id", id).eq("author_id", auth.id).maybeSingle();
  if (!data) return json({ ok: false }, 404);
  const { error } = await auth.db.from("posts").delete().eq("id", id).eq("author_id", auth.id);
  if (error) return json({ ok: false }, 500);
  const images = (data.images as string[] | null) ?? [];
  if (images.length) await auth.db.storage.from("post-images").remove(images);
  return json({ ok: true });
}

// POST /api/app/posts/{id} {interested: boolean} — "I'm interested" on a hiring post; the author gets an email.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const id = (await params).id;
  const input = (await request.json().catch(() => null)) as { interested?: boolean } | null;
  if (!UUID.test(id) || typeof input?.interested !== "boolean") return json({ ok: false }, 400);
  if (!input.interested) {
    await auth.db.from("post_interest").delete().eq("post_id", id).eq("user_id", auth.id);
    return json({ ok: true });
  }
  const { error } = await auth.db.from("post_interest").insert({ post_id: id, user_id: auth.id });
  if (error && error.code !== "23505") return json({ ok: false }, 403);
  if (!error) await tellAuthor(auth.db, id, auth.id);
  return json({ ok: true });
}
