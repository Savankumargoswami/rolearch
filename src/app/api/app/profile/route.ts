import type { NextRequest } from "next/server";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { accountFor } from "@/lib/profile";
import { ProfileSaveSchema } from "@/lib/profile-schema";

export const OPTIONS = preflight;

// GET /api/app/profile — the member's own editable profile (name, headline, location, status, links, resume).
export async function GET(request: NextRequest) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const viewer = await accountFor(auth.db, auth.id, auth.email);
  return json({ profile: viewer.profile, avatarUrl: viewer.avatarUrl });
}

// PUT /api/app/profile — saves it with the same checks as the website's profile editor.
export async function PUT(request: NextRequest) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const parsed = ProfileSaveSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ ok: false, message: "Some fields are too long or missing." }, 400);
  const p = parsed.data;
  const { error } = await auth.db
    .from("profiles")
    .update({ full_name: p.full_name, headline: p.headline, location: p.location, status: p.status, links: p.links, resume: p.resume, updated_at: new Date().toISOString() })
    .eq("id", auth.id);
  return error ? json({ ok: false, message: "Couldn't save. Try again." }, 500) : json({ ok: true });
}
