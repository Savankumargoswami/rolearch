import type { NextRequest } from "next/server";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { setLike } from "@/lib/post-engagement";
import { tellAuthor } from "@/lib/post-publish";
import { getPost, listComments } from "@/lib/social";

export const OPTIONS = preflight;

const UUID = /^[0-9a-f-]{36}$/i;

// GET /api/app/posts/{id} — one post and its comments (the app's post screen, and shared links).
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const post = await getPost(auth.db, (await params).id);
  if (!post) return json({ ok: false }, 404);
  return json({ ok: true, post, comments: await listComments(auth.db, post.id) });
}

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

// POST /api/app/posts/{id} {liked: boolean} — like or unlike; returns the new count.
// POST /api/app/posts/{id} {interested: boolean} — "I'm interested" on a hiring post; the author gets an email.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const id = (await params).id;
  const input = (await request.json().catch(() => null)) as { interested?: boolean; liked?: boolean } | null;
  if (UUID.test(id) && typeof input?.liked === "boolean") {
    const likes = await setLike(auth.db, auth.id, id, input.liked);
    return likes === null ? json({ ok: false }, 403) : json({ ok: true, likes });
  }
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
