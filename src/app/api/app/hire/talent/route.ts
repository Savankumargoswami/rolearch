import type { NextRequest } from "next/server";
import { t } from "@/i18n";
import { json, preflight, unauthorized } from "@/lib/app-api";
import { appCompany, notCompany, text } from "@/lib/app-hire";

export const OPTIONS = preflight;

type Row = { id: string; full_name: string; headline: string; location: string; avatar_url: string; target_roles: string[]; work_mode: string; skills: string[]; badges: number };

// GET /api/app/hire/talent?q=: members open to work, for verified companies (rolearch.com/hire/talent).
export async function GET(request: NextRequest) {
  const c = await appCompany(request);
  if (c === "signed_out") return unauthorized();
  if (c === "not_company") return notCompany();
  const q = String(request.nextUrl.searchParams.get("q") ?? "").trim().slice(0, 80);
  const base = { text: text(["talent.eyebrow", "talent.title", "talent.lead", "talent.searchLabel", "talent.searchPh", "talent.search", "talent.privacy"]) };
  if (!c.viewer.companyDomainMatches)
    return json({ ...base, people: [], unverified: { title: t("hire.unverifiedTitle"), body: t("hire.unverifiedBody", { site: c.viewer.website || "your website" }) } });
  const { data, error } = await c.db.rpc("talent_search", { p_query: q, p_limit: 60 });
  const rows = (data ?? []) as Row[];
  return json({
    ...base,
    unverified: null,
    message: error ? t("tracker.errNotReady") : rows.length === 0 ? (q ? t("talent.none", { q }) : t("talent.empty")) : null,
    people: rows.map((r) => ({
      id: r.id,
      name: r.full_name || t("social.member"),
      headline: r.headline ?? "",
      location: r.location ?? "",
      avatar: r.avatar_url ?? "",
      mode: r.work_mode && r.work_mode !== "any" ? t(`prefs.mode_${r.work_mode}` as "prefs.mode_any") : "",
      badges: r.badges > 0 ? t("talent.badges", { n: r.badges }) : "",
      targets: r.target_roles?.length ? t("talent.targets", { roles: r.target_roles.join(", ") }) : "",
      skills: (r.skills ?? []).slice(0, 10).join(" · "),
    })),
  });
}
