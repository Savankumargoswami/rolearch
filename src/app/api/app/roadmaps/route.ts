import type { NextRequest } from "next/server";
import { appUser, json, preflight, unauthorized } from "@/lib/app-api";
import { roadmapList } from "@/lib/roadmaps";

export const OPTIONS = preflight;

// GET /api/app/roadmaps — every role with a roadmap.
export async function GET(request: NextRequest) {
  if (!(await appUser(request))) return unauthorized();
  const roles = await roadmapList();
  return json({ roles: roles.map(({ slug, role, depth }) => ({ slug, role, depth })) });
}
