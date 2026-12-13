import type { NextRequest } from "next/server";
import { appAuth, json, preflight, unauthorized } from "@/lib/app-api";
import type { Roadmap } from "@/lib/roadmaps";

export const OPTIONS = preflight;

// GET /api/app/roadmaps/{slug} — one full roadmap, read with the member's own session (members only, as on the site).
export async function GET(request: NextRequest, { params }: { params: Promise<{ slug: string }> }) {
  const me = await appAuth(request);
  if (!me) return unauthorized();
  const slug = (await params).slug;
  if (!/^[a-z0-9-]{1,120}$/.test(slug)) return json({ roadmap: null });
  const { data } = await me.db.from("roadmaps").select("data").eq("slug", slug).maybeSingle();
  return json({ roadmap: (data?.data as Roadmap | undefined) ?? null });
}
