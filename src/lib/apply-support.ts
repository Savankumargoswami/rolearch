import "server-only";
import { historyFrom, type SiteHistory, type SiteResult } from "@/lib/apply-site";
import { service } from "@/lib/extension-fill";

const KEEP = 5 * 60_000;
let kept: { at: number; results: SiteResult[] } | null = null;

/** How the last finished applications ended, by site. No member data leaves this file: only sites and endings. */
export async function siteResults(): Promise<SiteResult[]> {
  if (kept && Date.now() - kept.at < KEEP) return kept.results;
  const db = service();
  if (!db) return [];
  const since = new Date(Date.now() - 180 * 86_400_000).toISOString();
  const { data, error } = await db.from("cloud_applies").select("apply_url,form_url,status,problem,updated_at,agent_picks(apply_url)").in("status", ["sent", "needs_you", "unconfirmed", "failed"]).gte("updated_at", since).order("updated_at", { ascending: false }).limit(1000);
  if (error) {
    console.error("[apply-support] reading results failed:", error.message);
    return kept?.results ?? [];
  }
  type Row = { apply_url: string; form_url: string | null; status: string; problem: string | null; updated_at: string; agent_picks: { apply_url: string } | { apply_url: string }[] | null };
  const results = ((data ?? []) as unknown as Row[]).map((r) => ({
    urls: [r.apply_url, r.form_url ?? "", [r.agent_picks].flat()[0]?.apply_url ?? ""].filter(Boolean),
    status: r.status,
    problem: r.problem ?? "",
    at: r.updated_at,
  }));
  kept = { at: Date.now(), results };
  return results;
}

export const siteHistory = async (): Promise<SiteHistory> => historyFrom(await siteResults());
