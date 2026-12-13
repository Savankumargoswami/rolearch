import type { NextRequest } from "next/server";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";

export const OPTIONS = preflight;

const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
const PHOTO_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as const;

// POST /api/app/profile/photo (multipart: photo) — new profile photo, like the website's photo upload.
// DELETE removes it. Older photos are deleted from storage either way.
export async function POST(request: NextRequest) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const file = (await request.formData().catch(() => null))?.get("photo");
  if (!(file instanceof File) || file.size === 0) return json({ ok: false, message: "Choose a photo first." }, 400);
  if (file.size > PHOTO_MAX_BYTES) return json({ ok: false, message: "That photo is over 2 MB." }, 400);
  const ext = PHOTO_TYPES[file.type as keyof typeof PHOTO_TYPES];
  if (!ext) return json({ ok: false, message: "Use a JPG, PNG or WebP photo." }, 400);
  const { db, id } = auth;
  const path = `${id}/photo-${Date.now()}.${ext}`;
  const { error } = await db.storage.from("avatars").upload(path, Buffer.from(await file.arrayBuffer()), { contentType: file.type, cacheControl: "31536000" });
  if (error) return json({ ok: false, message: "Couldn't upload the photo." }, 500);
  const url = db.storage.from("avatars").getPublicUrl(path).data.publicUrl;
  const { error: saveError } = await db.from("profiles").update({ avatar_url: url, updated_at: new Date().toISOString() }).eq("id", id);
  if (saveError) return json({ ok: false, message: "Couldn't save the photo." }, 500);
  await removeOld(db, id, path);
  return json({ ok: true, url });
}

export async function DELETE(request: NextRequest) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const { error } = await auth.db.from("profiles").update({ avatar_url: "", updated_at: new Date().toISOString() }).eq("id", auth.id);
  if (error) return json({ ok: false, message: "Couldn't remove the photo." }, 500);
  await removeOld(auth.db, auth.id);
  return json({ ok: true, url: "" });
}

async function removeOld(db: NonNullable<Awaited<ReturnType<typeof appAuth>>>["db"], id: string, keep?: string) {
  const { data } = await db.storage.from("avatars").list(id);
  const old = (data ?? []).map((f) => `${id}/${f.name}`).filter((p) => p !== keep);
  if (old.length) await db.storage.from("avatars").remove(old);
}
