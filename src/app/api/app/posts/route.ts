import type { NextRequest } from "next/server";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import { matchesProfile } from "@/lib/hiring-match";
import { publishPost } from "@/lib/post-publish";
import { postReviewEnabled } from "@/lib/post-review";
import { accountFor } from "@/lib/profile";
import { listPosts } from "@/lib/social";

export const OPTIONS = preflight;

// GET /api/app/posts?tab=everyone|following|hiring — the feed, like /feed on the website (40 newest).
export async function GET(request: NextRequest) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const tab = request.nextUrl.searchParams.get("tab");
  const following = tab === "following";
  const hiring = tab === "hiring";
  const [loaded, viewer] = await Promise.all([
    listPosts(auth.db, following ? { followedBy: auth.id } : hiring ? { kind: "hiring" } : {}, 40),
    accountFor(auth.db, auth.id, auth.email),
  ]);
  const marked = loaded.map((p) => (p.kind === "hiring" && p.author.id !== auth.id ? { ...p, matches: matchesProfile(p.hiring, viewer.profile) } : p));
  const posts = hiring ? [...marked].sort((a, b) => Number(b.matches ?? false) - Number(a.matches ?? false)) : marked;
  return json({ posts, canPost: postReviewEnabled });
}

// POST /api/app/posts (multipart: body, link, images) — reviewed like a website post; only posts that fit go up.
export async function POST(request: NextRequest) {
  const auth = await appAuth(request);
  if (!auth) return unauthorized();
  const form = await request.formData().catch(() => null);
  if (!form) return json({ ok: false, message: "Couldn't read the post." }, 400);
  const result = await publishPost(auth.db, { id: auth.id }, form);
  return json(result, result.ok ? 200 : 422);
}
