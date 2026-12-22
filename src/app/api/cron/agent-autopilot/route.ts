import { NextResponse, type NextRequest } from "next/server";
import { autopilotTick } from "@/lib/autopilot";
import { service } from "@/lib/extension-fill";

// One pass of Auto Apply in the background. The DigitalOcean server runs it every 15 minutes (scripts/background-jobs.ts),
// so Vercel has no cron for it; this route stays for running it by hand with "Authorization: Bearer $CRON_SECRET". It runs
// Auto Apply's autopilot (lib/autopilot.ts): new searches, picking matches, tailoring and filling them in the background.
// Nothing is sent to an employer on another site here: members approve what's filled (cloud-apply-notify tells them).

export const maxDuration = 300;

export async function GET(request: NextRequest) {
  const cron = process.env.CRON_SECRET;
  if (!cron || request.headers.get("authorization") !== `Bearer ${cron}`) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const db = service();
  if (!db) return NextResponse.json({ error: "not configured" }, { status: 500 });
  try {
    return NextResponse.json({ ok: true, ...(await autopilotTick(db, 285_000)) });
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
