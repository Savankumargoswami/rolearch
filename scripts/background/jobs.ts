// Auto Apply's background jobs, run on the DigitalOcean server every 15 minutes (worker/deploy/run-background.sh), so they
// cost nothing on Vercel. The same code as /api/cron/agent-autopilot and /api/cron/cloud-apply-notify, bundled into one
// file by scripts/background/build.sh. One pass, then exit: picking, tailoring and filling (up to ~11 minutes), then alerts.
import { autopilotTick } from "@/lib/autopilot";
import { notifyTick } from "@/lib/cloud-notify";
import { service } from "@/lib/extension-fill";

async function main() {
  const db = service();
  if (!db) throw new Error("NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY missing");
  const t0 = Date.now();
  const pilot = await autopilotTick(db, 11 * 60_000).catch((e: Error) => ({ error: e.message }));
  const alerts = await notifyTick(db).catch((e: Error) => ({ error: e.message }));
  console.log(new Date().toISOString(), JSON.stringify({ seconds: Math.round((Date.now() - t0) / 1000), pilot, alerts }));
}

main().then(
  () => process.exit(0),
  (e) => {
    console.error(new Date().toISOString(), "background jobs failed:", (e as Error).message);
    process.exit(1);
  },
);
