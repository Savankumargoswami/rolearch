import { NextResponse, type NextRequest } from "next/server";
import { notifyTick } from "@/lib/cloud-notify";
import { service } from "@/lib/extension-fill";

// Auto Apply alerts (lib/cloud-notify.ts). The DigitalOcean server runs this every 15 minutes (scripts/background-jobs.ts),
// so Vercel has no cron for it; this route stays for running it by hand with "Authorization: Bearer $CRON_SECRET".
export const maxDuration = 60;

export async function GET(request: NextRequest) {
  const cron = process.env.CRON_SECRET;
  if (!cron || request.headers.get("authorization") !== `Bearer ${cron}`) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const db = service();
  if (!db) return NextResponse.json({ error: "not configured" }, { status: 500 });
  try {
    return NextResponse.json(await notifyTick(db));
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 502 });
  }
}
