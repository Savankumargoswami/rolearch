import type { NextRequest } from "next/server";
import { revalidatePath, revalidateTag } from "next/cache";
import { t } from "@/i18n";
import { json, preflight, unauthorized } from "@/lib/app-api";
import { appCompany, notCompany } from "@/lib/app-hire";
import { connectFeedAs, removeFeedAs } from "@/lib/hire-core";

export const OPTIONS = preflight;

// POST /api/app/hire/feeds {url}: check and connect a job feed (the same check as rolearch.com/hire).
export async function POST(request: NextRequest) {
  const c = await appCompany(request);
  if (c === "signed_out") return unauthorized();
  if (c === "not_company") return notCompany();
  const b = (await request.json().catch(() => null)) as { url?: unknown } | null;
  const res = await connectFeedAs(c.db, c.viewer, String(b?.url ?? ""));
  if (res.ok) revalidatePath("/hire");
  return json(res.ok ? { ok: true, message: t("hire.feedConnected", { n: res.count }) } : res, res.ok ? 200 : 400);
}

// DELETE /api/app/hire/feeds?id=: disconnect a feed and close the jobs that came from it.
export async function DELETE(request: NextRequest) {
  const c = await appCompany(request);
  if (c === "signed_out") return unauthorized();
  if (c === "not_company") return notCompany();
  const res = await removeFeedAs(c.db, c.viewer, String(request.nextUrl.searchParams.get("id") ?? ""));
  if (res.ok) {
    revalidateTag("jobs", "max");
    revalidateTag("job-page", "max");
    revalidatePath("/hire");
  }
  return json(res, res.ok ? 200 : 400);
}
