import type { NextRequest } from "next/server";
import { subscribe } from "@/app/blog/actions";
import { json, preflight } from "@/lib/app-api";
import { INDUSTRIES, getPost, listPosts } from "@/lib/blog";
import { roadmapEntry, roadmapList } from "@/lib/roadmaps";
import { linksFrom, measuredRoles, roleName, roleProfile } from "@/lib/skill-graph";
import { monthName, reportMonths, skillsReport } from "@/lib/skills-report";
import { GUIDES, guide } from "@/lib/transition-guides";
import { roleData } from "@/app/roles/role-page";
import { howMany, todayDigest, TOPICS } from "@/lib/daily-post";
import { METROS, ROLES, SPECIAL } from "@/lib/seo-pages";

export const OPTIONS = preflight;

const slugOk = (s: string | null) => (s && /^[a-z0-9-]{1,120}$/.test(s) ? s : null);

// GET /api/app/content?kind=… — the website's public reading for the phone app, as JSON (the same data as the pages):
//   blog [&industry=]           posts, newest first, and the topics          (rolearch.com/blog)
//   post &slug=                 one post: body (Markdown), key points, FAQ, sources
//   guides | guide &slug=       career-change guides                          (rolearch.com/guides)
//   careers                     every measured role                           (rolearch.com/careers)
//   career &slug=               a role's most-asked skills and where they carry over
//   switch &slug= &target=      moving from one role to another: overlap, what carries, what to learn
//   report [&month=]            the monthly Skills Report                     (rolearch.com/reports/skills)
//   today [&topic=]             the daily lists: jobs posted in the last 24 hours, by topic (rolearch.com/today/[topic])
//   roles | role &role= [&place=]  jobs by role, and by role in a city, remote or with visa sponsorship (rolearch.com/roles/…)
// No sign-in needed: these pages are public on the website.
export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams;
  const kind = q.get("kind");
  try {
    switch (kind) {
      case "blog": {
        const ind = q.get("industry") ?? "";
        const posts = await listPosts(INDUSTRIES.some((i) => i.key === ind) ? ind : undefined, 60);
        return json({ industries: INDUSTRIES.map((i) => ({ key: i.key, name: i.name })), posts });
      }
      case "post": {
        const slug = slugOk(q.get("slug"));
        const post = slug ? await getPost(slug) : null;
        return post ? json({ post, industry: INDUSTRIES.find((i) => i.key === post.industry)?.name ?? "" }) : json({ error: "not_found" }, 404);
      }
      case "guides":
        return json({ guides: GUIDES.map((g) => ({ slug: g.slug, from: g.from, to: g.to, bridge: g.bridge })) });
      case "guide": {
        const g = guide(slugOk(q.get("slug")) ?? "");
        return g ? json({ guide: g }) : json({ error: "not_found" }, 404);
      }
      case "careers": {
        const [roles, list] = await Promise.all([measuredRoles(), roadmapList()]);
        const names = new Map(list.map((r) => [r.slug, r.role]));
        const out = roles
          .filter((r) => names.has(r.slug))
          .map((r) => ({ slug: r.slug, name: names.get(r.slug)!, jobs: r.jobs }))
          .sort((a, b) => a.name.localeCompare(b.name));
        return json({ roles: out });
      }
      case "career": {
        const slug = slugOk(q.get("slug"));
        if (!slug) return json({ error: "not_found" }, 404);
        const [entry, profile, links] = await Promise.all([roadmapEntry(slug), roleProfile(slug), linksFrom(slug)]);
        if (!entry || !profile) return json({ error: "not_found" }, 404);
        const next = await Promise.all(links.slice(0, 8).map(async (l) => ({ slug: l.to_slug, name: await roleName(l.to_slug), score: l.score, shared: l.shared.slice(0, 6) })));
        return json({ role: entry.role, jobs: profile.jobs, skills: profile.skills.slice(0, 15).map((s) => ({ skill: s.skill, share: s.share, distinctive: s.lift >= 3 })), next });
      }
      case "switch": {
        const slug = slugOk(q.get("slug"));
        const target = slugOk(q.get("target"));
        if (!slug || !target) return json({ error: "not_found" }, 404);
        const [from, to, a, b, links] = await Promise.all([roadmapEntry(slug), roadmapEntry(target), roleProfile(slug), roleProfile(target), linksFrom(slug)]);
        const link = links.find((l) => l.to_slug === target);
        if (!from || !to || !a || !b || !link) return json({ error: "not_found" }, 404);
        const inA = new Map(a.skills.map((s) => [s.skill, s.share]));
        const inB = new Map(b.skills.map((s) => [s.skill, s.share]));
        const carry = link.shared.map((skill) => ({ skill, a: inA.get(skill) ?? 0, b: inB.get(skill) ?? 0 }));
        const learn = b.skills
          .filter((s) => s.share >= 0.08 && (inA.get(s.skill) ?? 0) < s.share / 2 && !link.shared.includes(s.skill))
          .slice(0, 8)
          .map((s) => ({ skill: s.skill, a: inA.get(s.skill) ?? 0, b: s.share }));
        return json({ from: from.role, to: to.role, toSlug: target, score: link.score, jobs: a.jobs + b.jobs, carry, learn });
      }
      case "report": {
        const months = await reportMonths();
        const want = q.get("month");
        const month = want && months.includes(want) ? want : months[0];
        const report = month ? await skillsReport(month) : null;
        return json({ months: months.map((m) => ({ month: m, name: monthName(m) })), report, name: month ? monthName(month) : "" });
      }
      case "today": {
        const topics = TOPICS.map((x) => ({ key: x.key, title: x.title }));
        const topic = TOPICS.find((x) => x.key === q.get("topic")) ?? TOPICS[0];
        const d = await todayDigest(topic.key).catch(() => null);
        const cities = (d?.cities ?? []).filter((c) => !/^(united states|usa|us)$/i.test(c));
        return json({ topics, topic: { key: topic.key, title: topic.title }, line: d && d.total > 0 ? howMany(topic, d) : "", total: d?.total ?? 0, jobs: d?.jobs.slice(0, 12) ?? [], skills: d?.skills.slice(0, 10) ?? [], cities: cities.slice(0, 10), query: topic.query });
      }
      case "roles":
        return json({ roles: ROLES.map((r) => ({ slug: r.slug, name: r.name })), places: [...SPECIAL, ...METROS].map((p) => ({ slug: p.slug, name: p.kind === "metro" ? `${p.name}, ${p.state}` : p.name, kind: p.kind })) });
      case "role": {
        const d = await roleData(slugOk(q.get("role")) ?? "", slugOk(q.get("place")) ?? "");
        return d ? json(d) : json({ error: "not_found" }, 404);
      }
      default:
        return json({ error: "unknown_kind" }, 400);
    }
  } catch (e) {
    console.error("[app content] failed:", e instanceof Error ? e.message : e);
    return json({ error: "failed" }, 500);
  }
}

// POST /api/app/content {email, industry} — the blog's email updates (double opt-in: a confirmation email first).
export async function POST(request: NextRequest) {
  const body = (await request.json().catch(() => ({}))) as { email?: string; industry?: string };
  const form = new FormData();
  form.set("email", String(body.email ?? "").slice(0, 254));
  form.set("industry", String(body.industry ?? "all").slice(0, 40));
  return json(await subscribe(form));
}
