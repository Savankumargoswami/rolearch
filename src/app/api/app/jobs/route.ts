import type { NextRequest } from "next/server";
import { searchJobs, type JobQuery } from "@/data/db";
import { appUser, json, preflight, unauthorized } from "@/lib/app-api";

export const OPTIONS = preflight;

// GET /api/app/jobs?q=data+analyst&remote=1&sort=newest&page=2 — the app's job search (40 per page).
export async function GET(request: NextRequest) {
  if (!(await appUser(request))) return unauthorized();
  const sp = request.nextUrl.searchParams;
  const level = sp.get("level") ?? "";
  const filters: JobQuery = {
    q: (sp.get("q") ?? "").slice(0, 100),
    cat: "all",
    where: "anywhere",
    remote: sp.get("remote") === "1",
    visa: sp.get("visa") === "1",
    pay: sp.get("pay") === "1",
    level: ["entry", "mid", "senior", "lead"].includes(level) ? level : "any",
    sort: sp.get("sort") === "newest" ? "newest" : "match",
    near: "off",
  };
  const page = Math.min(50, Math.max(1, Number.parseInt(sp.get("page") ?? "1", 10) || 1));
  try {
    const { jobs, total } = await searchJobs(filters, page, 40);
    return json({ jobs, total, page });
  } catch (e) {
    console.error("[app] job search failed:", e instanceof Error ? e.message : e);
    return json({ jobs: [], total: 0, page, error: "unavailable" });
  }
}
