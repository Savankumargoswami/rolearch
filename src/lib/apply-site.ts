// Which jobs Rolearch's server can send by itself, judged by what happened before on the same employer's application
// site (every member's applications together; only the site and how it ended are used). Pure rules, shared by the page
// and the server, tested by scripts/apply-rules.mts. The history itself is read in lib/apply-support.ts.

/** auto: sent and confirmed there. new: not tried there. often: this hiring system usually asks for a person.
 *  you: this employer's site asked for a person, or turned Rolearch's server away. */
export type Support = "auto" | "new" | "often" | "you";
export const SUPPORT_ORDER: Record<Support, number> = { auto: 0, new: 1, often: 2, you: 3 };

/** One finished application: `urls` are where it started and where the form was. */
export type SiteResult = { urls: string[]; status: string; problem: string; at: string };

const SYSTEMS: [RegExp, string][] = [
  [/(^|\.)greenhouse\.io$/, "Greenhouse"],
  [/(^|\.)lever\.co$/, "Lever"],
  [/(^|\.)ashbyhq\.com$/, "Ashby"],
  [/(^|\.)(myworkdayjobs|myworkdaysite|workday)\.com$/, "Workday"],
  [/(^|\.)(oraclecloud\.com|taleo\.net)$/, "Oracle"],
  [/(^|\.)icims\.com$/, "iCIMS"],
  [/(^|\.)hireology\.com$/, "Hireology"],
  [/(^|\.)apploi\.com$/, "Apploi"],
];
/** Systems where the first part of the path is the employer: job-boards.greenhouse.io/<employer>/jobs/1. */
const BY_PATH = ["Greenhouse", "Lever", "Ashby"];

/** The hiring system ("" when it isn't one we know) and one employer's site on it. */
export function siteOf(url: string): { system: string; site: string } | null {
  try {
    const u = new URL(url);
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    if (!host || host === "rolearch.com") return null;
    const system = SYSTEMS.find(([re]) => re.test(host))?.[1] ?? (u.searchParams.has("gh_jid") ? "Greenhouse" : "");
    const first = (u.searchParams.get("for") || u.pathname.split("/").filter(Boolean)[0] || "").toLowerCase();
    return { system, site: BY_PATH.includes(system) && /(greenhouse\.io|lever\.co|ashbyhq\.com)$/.test(host) ? `${system.toLowerCase()}/${first}` : host };
  } catch {
    return null;
  }
}

/** The employer's site wants a person there: a robot check, a "confirm you're a human" code, or our server refused. */
export const ASKS_PERSON = ["captcha", "human_code", "blocked"];
const DAY = 86_400_000;
/** A site that asked for a person is tried again after this long: they change their settings. */
const FORGET_DAYS = 30;
/** This many asks on one hiring system, and nothing sent there, before all of it is marked "often". */
const OFTEN = 2;

export type SiteHistory = { sites: Record<string, "auto" | "you">; often: string[] };

export function historyFrom(results: SiteResult[], now = Date.now()): SiteHistory {
  const sites: SiteHistory["sites"] = {};
  const asks = new Map<string, number>();
  const sent = new Set<string>();
  // Newest first: the last thing that happened on a site is what counts.
  for (const r of [...results].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))) {
    const wall = r.status === "needs_you" && ASKS_PERSON.includes(r.problem);
    if (r.status !== "sent" && !wall) continue;
    if (wall && now - Date.parse(r.at) > FORGET_DAYS * DAY) continue;
    const at = r.urls.map(siteOf).filter((s) => s !== null);
    for (const s of new Set(at.map((x) => x.site))) sites[s] ??= wall ? "you" : "auto";
    for (const s of new Set(at.map((x) => x.system).filter(Boolean))) {
      if (wall) asks.set(s, (asks.get(s) ?? 0) + 1);
      else sent.add(s);
    }
  }
  return { sites, often: [...asks].filter(([s, n]) => n >= OFTEN && !sent.has(s)).map(([s]) => s) };
}

/** `can`: Rolearch's server knows how to work this kind of site at all (lib/cloud-hosts.ts serverReady). */
export function supportFor(url: string, h: SiteHistory, can: boolean): Support | null {
  const s = siteOf(url);
  if (!s) return null;
  if (!can) return "you";
  return h.sites[s.site] ?? (h.often.includes(s.system) ? "often" : "new");
}
