import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ASKS_PERSON, historyFrom, siteOf } from "@/lib/apply-site";
import { siteResults } from "@/lib/apply-support";
import { service } from "@/lib/extension-fill";
import { requireMember } from "@/lib/require-member";
import { createClient } from "@/lib/supabase/server";

// Auto Apply's numbers (db/077 apply_metrics), for the people running Rolearch: only accounts whose email is in
// OWNER_EMAILS (comma separated, set on the server) see it; anyone else gets "not found". Counts only, no member data.
export const metadata: Metadata = { title: "Auto Apply numbers", robots: { index: false } };

type Rate = { n: number; d: number };
type Numbers = Record<"discovery" | "compatible" | "filled" | "confirmed" | "verified" | "human" | "duplicate" | "false_success" | "page_only" | "interview" | "offer", Rate> & {
  duplicates_stopped: number;
  looks: number;
  by_site: { site: string; tasks: number; filled: number; sent: number; human: number }[];
  problems: { problem: string; n: number }[];
  queue: Record<string, number>;
  workers: { name: string; up: boolean; busy: boolean; done: number }[];
};

const GROUPS: { title: string; rows: { key: keyof Numbers & string; label: string; what: string }[] }[] = [
  {
    title: "Did it work?",
    rows: [
      { key: "discovery", label: "Application discovery", what: "Jobs found that were a strong or 50-50 match" },
      { key: "compatible", label: "ATS compatibility", what: "Applications on a site it could work" },
      { key: "filled", label: "Form completion", what: "Filled to the last page with nothing missing" },
      { key: "confirmed", label: "Submission success", what: "After pressing Submit, the employer confirmed it" },
      { key: "verified", label: "Email codes and links", what: "Email checks it finished by itself" },
    ],
  },
  {
    title: "What went wrong? (lower is better)",
    rows: [
      { key: "human", label: "Human intervention", what: "Applications that needed a person" },
      { key: "duplicate", label: "Duplicate submissions", what: "Submit pressed twice for the same job" },
      { key: "false_success", label: "False success", what: "Marked sent with no confirmation at all" },
      { key: "page_only", label: "Sent, but no email", what: "The page confirmed it, no email two days later" },
    ],
  },
  {
    title: "Did it help the candidate?",
    rows: [
      { key: "interview", label: "Recruitment success", what: "Sent applications that led to a screen or interview" },
      { key: "offer", label: "Hiring success", what: "Sent applications that led to an offer" },
    ],
  },
];
const PROBLEM: Record<string, string> = {
  captcha: "Robot check", human_code: "Emailed code to confirm a person", blocked: "Site turned the server away", sign_in: "Sign-in or account", questions: "Question only the member can answer", fields: "Field it couldn’t fill", stuck: "Page didn’t move on", no_form: "No form found",
  unsupported: "Site it doesn’t apply on", closed: "Job closed", duplicate: "Already sent", changed: "Form changed", verify: "Verification email didn’t arrive", rejected: "Employer’s page showed an error", unconfirmed: "Not confirmed", broke: "Broke 3 times", already: "Already applied there", sent_early: "Site sent it from “Next”",
};

export default function NumbersPage({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  return (
    <div className="mx-auto max-w-5xl px-4 py-10 sm:px-6 sm:py-14">
      <h1 className="font-display text-3xl font-semibold tracking-[-0.025em] sm:text-4xl">Auto Apply numbers</h1>
      <Suspense fallback={<div className="mt-8 h-96 animate-pulse rounded-3xl bg-ink-soft" aria-hidden="true" />}>
        <Numbers searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

const pct = (r: Rate) => (r.d ? `${Math.round((r.n / r.d) * 1000) / 10}%` : "–");

async function Numbers({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  await requireMember("/agent/numbers");
  const { data: me } = await (await createClient()).auth.getUser();
  const owners = (process.env.OWNER_EMAILS ?? "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
  if (!me.user?.email || !me.user.email_confirmed_at || !owners.includes(me.user.email.toLowerCase())) notFound();
  const days = [7, 30, 90].includes(Number((await searchParams).days)) ? Number((await searchParams).days) : 30;
  const db = service();
  const { data } = db ? await db.rpc("apply_metrics", { p_days: days }) : { data: null };
  if (!data) return <p className="mt-6 text-muted">The numbers aren’t available. Run db/077_apply_engine.sql first.</p>;
  const m = data as Numbers;
  const queue = Object.entries(m.queue);
  const results = await siteResults();
  const since = new Date(new Date().getTime() - days * 86_400_000).toISOString();
  const sites = new Map<string, { system: string; tries: number; sent: number; person: number }>();
  for (const r of results.filter((x) => x.at >= since)) {
    const s = siteOf(r.urls[0] ?? "");
    if (!s) continue;
    const row = sites.get(s.site) ?? { system: s.system || "Own site", tries: 0, sent: 0, person: 0 };
    sites.set(s.site, { ...row, tries: row.tries + 1, sent: row.sent + Number(r.status === "sent"), person: row.person + Number(r.status === "needs_you" && ASKS_PERSON.includes(r.problem)) });
  }
  const verdict = historyFrom(results).sites;

  return (
    <>
      <nav aria-label="Period" className="mt-4 flex gap-2 text-sm">
        {[7, 30, 90].map((d) => (
          <a key={d} href={`?days=${d}`} aria-current={d === days ? "page" : undefined} className={`inline-flex min-h-10 items-center rounded-full border px-4 font-medium ${d === days ? "border-ink bg-ink text-paper" : "border-ink/25 hover:border-ink"}`}>
            {d} days
          </a>
        ))}
      </nav>
      {GROUPS.map((g) => (
        <section key={g.title} className="mt-8">
          <h2 className="font-semibold">{g.title}</h2>
          <dl className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {g.rows.map((r) => {
              const v = m[r.key] as Rate;
              return (
                <div key={r.key} className="rounded-2xl border border-line bg-surface p-4">
                  <dt className="text-sm font-medium">{r.label}</dt>
                  <dd className="mt-1">
                    <span className="text-2xl font-semibold tabular-nums">{pct(v)}</span> <span className="text-sm text-muted tabular-nums">{v.n} of {v.d}</span>
                    <span className="mt-1 block text-sm text-muted">{r.what}</span>
                  </dd>
                </div>
              );
            })}
          </dl>
        </section>
      ))}
      <p className="mt-3 text-sm text-muted">Interviews and offers count only what members mark in their tracker. {m.duplicates_stopped} {m.duplicates_stopped === 1 ? "duplicate was" : "duplicates were"} stopped before sending.</p>

      <section className="mt-8 overflow-x-auto">
        <h2 className="font-semibold">By site</h2>
        <table className="mt-3 w-full min-w-[32rem] text-sm tabular-nums">
          <thead className="text-left text-muted">
            <tr>{["Site", "Finished", "Filled", "Confirmed", "Needed a person"].map((h) => <th key={h} scope="col" className="border-b border-line py-2 pe-4 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {m.by_site.map((s) => (
              <tr key={s.site} className="border-b border-line">
                <th scope="row" className="py-2 pe-4 text-left font-medium">{s.site}</th>
                <td className="py-2 pe-4">{s.tasks}</td>
                <td className="py-2 pe-4">{s.filled}</td>
                <td className="py-2 pe-4">{s.sent}</td>
                <td className="py-2 pe-4">{s.human}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section className="mt-8 overflow-x-auto">
        <h2 className="font-semibold">By employer</h2>
        <p className="mt-1 max-w-[65ch] text-sm text-muted">Automatic applying starts with sites it has sent on, and leaves out ones that asked for a person in the last 30 days.</p>
        <table className="mt-3 w-full min-w-[36rem] text-sm tabular-nums">
          <thead className="text-left text-muted">
            <tr>{["Employer’s site", "System", "Finished", "Confirmed", "Asked for a person", "Now"].map((h) => <th key={h} scope="col" className="border-b border-line py-2 pe-4 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {[...sites].sort((a, b) => b[1].tries - a[1].tries).slice(0, 60).map(([site, s]) => (
              <tr key={site} className="border-b border-line">
                <th scope="row" className="py-2 pe-4 text-left font-medium">{site}</th>
                <td className="py-2 pe-4">{s.system}</td>
                <td className="py-2 pe-4">{s.tries}</td>
                <td className="py-2 pe-4">{s.sent}</td>
                <td className="py-2 pe-4">{s.person}</td>
                <td className="py-2 pe-4">{verdict[site] === "auto" ? "Sends" : verdict[site] === "you" ? "Left to members" : "Still trying"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {sites.size ? null : <p className="py-2 text-sm text-muted">Nothing yet.</p>}
      </section>

      <div className="mt-8 grid gap-8 sm:grid-cols-2">
        <section>
          <h2 className="font-semibold">Why it stopped</h2>
          <ul className="mt-3 divide-y divide-line text-sm">
            {m.problems.map((p) => <li key={p.problem} className="flex justify-between gap-4 py-2"><span>{PROBLEM[p.problem] ?? p.problem}</span><span className="tabular-nums">{p.n}</span></li>)}
            {m.problems.length ? null : <li className="py-2 text-muted">Nothing yet.</li>}
          </ul>
        </section>
        <section>
          <h2 className="font-semibold">Right now</h2>
          <ul className="mt-3 divide-y divide-line text-sm">
            {m.workers.map((w) => <li key={w.name} className="flex justify-between gap-4 py-2"><span>Browser {w.name}</span><span>{w.up ? (w.busy ? "Working" : "Waiting for work") : "Not responding"} · {w.done} done</span></li>)}
            {m.workers.length ? null : <li className="py-2 text-muted">No browsers running.</li>}
            {queue.map(([s, n]) => <li key={s} className="flex justify-between gap-4 py-2"><span>{({ queued: "Waiting to be filled", filling: "Being filled", filled: "Waiting for the member", approved: "Waiting to be sent", submitting: "Being sent" } as Record<string, string>)[s] ?? s}</span><span className="tabular-nums">{n}</span></li>)}
            <li className="flex justify-between gap-4 py-2"><span>Pages the AI looked at</span><span className="tabular-nums">{m.looks}</span></li>
          </ul>
        </section>
      </div>
    </>
  );
}
