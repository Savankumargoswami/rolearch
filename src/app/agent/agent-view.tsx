"use client";

import { ArrowUpRight, Check, Copy, Loader2, Mail, Search, Send, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { AgentProfile, Pick, Tier } from "@/lib/agent";
import type { AgentSummary, DueFollowUp } from "@/lib/agent-followups";
import type { Inbox } from "@/lib/apply-inbox";
import type { CloudApply } from "@/lib/cloud-apply";
import { CHROME_EXTENSION_URL } from "@/components/add-to-chrome";
import { SUPPORT_ORDER, supportFor, type SiteHistory, type Support } from "@/lib/apply-site";
import { serverReady } from "@/lib/cloud-hosts";
import type { PilotStatus } from "@/lib/autopilot";
import { InboxPanel } from "./inbox-view";
import { PilotPanel } from "./pilot-view";
import { applicationRows, Applications } from "./progress-view";
import { appliedThere, connectExtension, decidePicks, disconnectExtensionAction, followUpAction, prepareOne, runNow, saveInboxAction, saveSetup, startPreparingAction } from "./actions";

const TIERS: { id: Tier; label: string; lead: string; tone: string }[] = [
  { id: "strong", label: "Strong match", lead: "Your experience shows most of what these ask for.", tone: "text-[#1f7a4d]" },
  { id: "maybe", label: "50-50", lead: "Worth a shot: some requirements aren’t shown yet.", tone: "text-[#2c5585]" },
  { id: "unlikely", label: "Long shot", lead: "We don’t think these will call back, but you decide.", tone: "text-[#b4532a]" },
];
type Tab = "applications" | "jobs" | "inbox" | "settings";
// Links from emails and phone alerts (lib/cloud-notify.ts) and from other parts of this page.
const TAB_OF: Record<string, Tab> = { "#applications": "applications", "#cloud": "applications", "#results": "applications", "#progress": "applications", "#need-accounts": "applications", "#jobs": "jobs", "#inbox": "inbox", "#settings": "settings", "#autopilot": "settings" };
const input = "h-11 w-full rounded-xl border border-line bg-paper/40 px-3 text-[0.95rem]";
const primary = "inline-flex min-h-11 shrink-0 whitespace-nowrap items-center justify-center gap-2 rounded-full bg-ink px-5 font-medium text-paper hover:bg-ink-hover disabled:opacity-50";
const outline = "inline-flex min-h-11 shrink-0 whitespace-nowrap items-center justify-center gap-2 rounded-full border border-ink/25 px-5 font-medium hover:border-ink disabled:opacity-50";

type Props = {
  initialAgent: AgentProfile | null;
  initialPicks: Pick[];
  initialSummary: AgentSummary;
  initialCloud: CloudApply[];
  initialHistory: SiteHistory;
  initialPilot: PilotStatus | null;
  initialInbox: Inbox | null;
  blocked: string | null;
  profileReady: boolean;
  extensionOn: boolean;
  defaults: { location: string; linkedin: string };
};

export function AgentView({ initialAgent, initialPicks, initialSummary, initialCloud, initialHistory, initialPilot, initialInbox, blocked, profileReady, extensionOn, defaults }: Props) {
  const [agent, setAgent] = useState(initialAgent);
  const [picks, setPicks] = useState(initialPicks);
  const [summary, setSummary] = useState(initialSummary);
  const [cloud, setCloud] = useState(initialCloud);
  const [siteHistory, setHistory] = useState(initialHistory);
  const [pilot, setPilot] = useState(initialPilot);
  const [inbox, setInbox] = useState(initialInbox);
  const [editing, setEditing] = useState(!initialAgent);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [progress, setProgress] = useState<{ done: number; total: number; id: string } | null>(null);
  const [tab, setTab] = useState<Tab>(() => (applicationRows(initialPicks, initialCloud, "", initialHistory).length ? "applications" : "jobs"));
  useEffect(() => {
    const go = () => {
      const t = TAB_OF[location.hash];
      if (t) setTab(t);
    };
    go();
    addEventListener("hashchange", go);
    return () => removeEventListener("hashchange", go);
  }, []);

  const refresh = async () => {
    const r = await fetch("/agent/data", { cache: "no-store" }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
    if (r) {
      setAgent(r.agent);
      setPicks(r.picks);
      if (r.summary) setSummary(r.summary);
      if (r.cloud) setCloud(r.cloud);
      if (r.history) setHistory(r.history);
      if (r.pilot !== undefined) setPilot(r.pilot);
      if (r.inbox) setInbox(r.inbox);
    }
  };
  // Only the jobs and how far each one is, for the live progress list.
  const look = async () => {
    const r = await fetch("/agent/data?only=progress", { cache: "no-store" }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
    if (!r) return false;
    setPicks(r.picks);
    setCloud(r.cloud);
    if (r.history) setHistory(r.history);
    return true;
  };
  const show = (t: Tab) => {
    setTab(t);
    history.replaceState(null, "", `#${t}`);
  };
  const flip = (id: string) =>
    setChosen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  const find = async () => {
    setBusy("run");
    setMsg(null);
    const r = await runNow();
    if (r.ok) {
      const n = Object.values(r.added).reduce((a, b) => a + b, 0);
      setMsg({ ok: true, text: n ? `Found ${n} new ${n === 1 ? "job" : "jobs"}: ${r.added.strong ?? 0} strong, ${r.added.maybe ?? 0} 50-50, ${r.added.unlikely ?? 0} long shots.` : "Nothing new since the last look. Auto Apply checks again every day." });
      await refresh();
    } else setMsg({ ok: false, text: r.message });
    setBusy("");
  };

  const move = async (to: "approved" | "skipped" | "new", ids = [...chosen]) => {
    if (!ids.length) return;
    setBusy(to);
    const r = await decidePicks(ids, to);
    if (!r.ok) setMsg({ ok: false, text: r.message });
    setPicks((ps) => ps.map((p) => (ids.includes(p.id) && ["new", "approved", "skipped"].includes(p.status) ? { ...p, status: to } : p)));
    setChosen(new Set());
    setBusy("");
  };

  const approved = picks.filter((p) => p.status === "approved");
  // Jobs Rolearch can send come first in each group.
  const support = (p: Pick) => (p.onRolearch ? "auto" : supportFor(p.applyUrl, siteHistory, serverReady(p.applyUrl, true)));
  const sendOrder = (p: Pick) => SUPPORT_ORDER[support(p) ?? "new"];
  const waiting = picks.filter((p) => p.status === "new" || p.status === "approved");
  const go = async () => {
    setBusy("prepare");
    setMsg(null);
    const queue = [...approved];
    setProgress({ done: 0, total: queue.length, id: queue[0]?.id ?? "" });
    const started = await startPreparingAction();
    if (!started.ok) {
      setMsg({ ok: false, text: started.message });
      setProgress(null);
      return setBusy("");
    }
    show("applications"); // where each one shows how it's going
    for (let i = 0; i < queue.length; i++) {
      const r = await prepareOne(queue[i].id);
      if (r.ok) setPicks((ps) => ps.map((p) => (p.id === r.pick.id ? r.pick : p)));
      else if (r.limit) {
        setMsg({ ok: false, text: `${r.message} The rest stay approved, and Auto Apply tries them again by itself.` });
        break;
      } else setMsg({ ok: false, text: r.message });
      setProgress({ done: i + 1, total: queue.length, id: queue[i + 1]?.id ?? "" });
    }
    setProgress(null);
    await refresh(); // the forms now being filled
    setBusy("");
  };

  if (blocked)
    return (
      <div className="mt-8 rounded-2xl border border-line bg-surface p-6">
        <p className="font-medium">{blocked}</p>
        <Link href="/pricing" className={`${primary} mt-4`}>
          See the plans
        </Link>
      </div>
    );

  return (
    <div className="mt-8 flex flex-col gap-8">
      {!profileReady ? (
        <div className="rounded-2xl border border-signal/60 bg-signal/10 p-5">
          <p className="font-semibold">First, give Auto Apply your resume.</p>
          <p className="mt-1 text-sm text-muted">It judges fit from your real experience and skills. Upload your resume on your profile and it fills everything in.</p>
          <Link href="/account/profile" className={`${primary} mt-3`}>
            Add my resume
          </Link>
        </div>
      ) : null}

      {!agent ? (
        <Setup
          agent={null}
          defaults={defaults}
          onSaved={async () => {
            setEditing(false);
            await refresh();
            show("jobs");
            await find(); // the first look happens straight away
          }}
        />
      ) : (
        <>
          <Tabs
            tab={tab}
            onTab={show}
            tabs={[
              { id: "applications", label: "Applications", n: applicationRows(picks, cloud, progress?.id ?? "", siteHistory).length },
              { id: "jobs", label: "New jobs", n: waiting.length },
              { id: "inbox", label: "Apply Inbox", n: inbox?.mail.filter((m) => !m.readAt && m.kind !== "code" && m.kind !== "verify").length ?? 0 },
              { id: "settings", label: "Settings", n: 0 },
            ]}
          />
          {msg ? (
            <p role="status" className={`rounded-xl px-4 py-3 text-sm ${msg.ok ? "bg-[#1f7a4d]/10 text-[#1f7a4d]" : "bg-[#b42318]/10 text-[#b42318]"}`}>
              {msg.text}
            </p>
          ) : null}
          <div role="tabpanel" id="agent-panel" aria-labelledby={`tab-${tab}`} className="flex flex-col gap-8">
            {tab === "applications" ? (
              <>
                {inbox && !inbox.accounts ? <NeedAccounts picks={picks} onAllowed={refresh} /> : null}
                <Applications
                  picks={picks}
                  cloud={cloud}
                  history={siteHistory}
                  accounts={Boolean(inbox?.accounts)}
                  preparing={progress?.id ?? ""}
                  pilotOn={agent.answers.autopilot.on}
                  onProgress={look}
                  onRefresh={refresh}
                  onApplied={async (id) => {
                    const r = await appliedThere(id);
                    if (!r.ok) return setMsg({ ok: false, text: r.message });
                    setPicks((ps) => ps.map((p) => (p.id === id ? { ...p, status: "submitted", note: "You applied on the employer’s site." } : p)));
                    await refresh();
                  }}
                />
                {summary.total ? <Sent summary={summary} onChange={refresh} /> : null}
              </>
            ) : null}

            {tab === "jobs" ? (
              <>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div>
                    <p className="font-semibold text-pretty">
                      {agent.roles.join(", ")}
                      {agent.workMode && agent.workMode !== "any" ? ` · ${agent.workMode}` : ""}
                      {agent.locations.length ? ` · ${agent.locations.join(", ")}` : " · anywhere in the US"}
                    </p>
                    <p className="text-sm text-muted">
                      {agent.active ? "Checks for new jobs every day." : "Daily checks are off."}
                      {/* The server and the browser can be in different time zones: the browser's wins. */}
                      {agent.lastRunAt ? <span suppressHydrationWarning>{` Last looked ${new Date(agent.lastRunAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}.`}</span> : null}
                    </p>
                  </div>
                  <button type="button" onClick={find} disabled={busy !== "" || !profileReady} className={outline}>
                    {busy === "run" ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Search aria-hidden="true" className="size-4" />}
                    Find jobs now
                  </button>
                </div>
                {approved.length ? (
                  <section className="flex flex-col gap-3 rounded-2xl border border-ink bg-surface p-5 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <p className="font-semibold">
                        {approved.length} approved {approved.length === 1 ? "job" : "jobs"}
                      </p>
                      <p className="text-sm text-muted">
                        {progress ? `Working on ${progress.done + 1} of ${progress.total}… about 30 seconds each. You can close this page: Auto Apply finishes them on Rolearch’s server.` : "Auto Apply tailors your resume and writes a cover letter for each, sends the ones posted on Rolearch, and fills in the employer’s form where it can."}
                      </p>
                    </div>
                    <button type="button" onClick={go} disabled={busy !== ""} className={`${primary} bg-signal text-ink hover:bg-[#ebb877]`}>
                      {busy === "prepare" ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Send aria-hidden="true" className="size-4" />}
                      Start applying
                    </button>
                  </section>
                ) : null}
                {TIERS.map((tier) => {
                  const items = picks.filter((p) => p.tier === tier.id && (p.status === "new" || p.status === "approved")).sort((x, y) => sendOrder(x) - sendOrder(y) || y.score - x.score);
                  if (!items.length) return null;
                  return (
                    <section key={tier.id} aria-labelledby={`tier-${tier.id}`}>
                      <h2 id={`tier-${tier.id}`} className={`font-display text-2xl font-semibold ${tier.tone}`}>
                        {tier.label} <span className="text-base font-normal text-muted">({items.length})</span>
                      </h2>
                      <p className="text-sm text-muted">{tier.lead}</p>
                      <ul className="mt-3 divide-y divide-line rounded-2xl border border-line">
                        {items.map((p) => (
                          <li key={p.id} className="flex items-start gap-3 p-4">
                            {p.status === "new" ? (
                              <input type="checkbox" checked={chosen.has(p.id)} onChange={() => flip(p.id)} aria-label={`Choose ${p.title} at ${p.company}`} className="mt-1 size-5 accent-[#0e1f2f]" />
                            ) : (
                              <Check aria-label="Approved" className="mt-1 size-5 text-[#1f7a4d]" />
                            )}
                            <div className="min-w-0 flex-1">
                              <Link href={`/jobs/${encodeURIComponent(p.jobId)}`} className="font-semibold hover:underline">
                                {p.title}
                              </Link>
                              <p className="text-sm text-muted">
                                {p.company} · {p.place}
                                <SupportTag support={support(p)} />
                              </p>
                              {p.reason ? <p className="mt-1 text-sm">{p.reason}</p> : null}
                            </div>
                            <span className={`font-display text-xl font-semibold tabular-nums ${tier.tone}`}>{p.score}</span>
                            {p.status === "approved" ? (
                              <button type="button" onClick={() => move("new", [p.id])} className="text-sm text-muted underline" disabled={busy !== ""}>
                                Undo
                              </button>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </section>
                  );
                })}
                {chosen.size ? (
                  <div className="sticky bottom-4 z-10 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-paper p-4 shadow-lg">
                    <p className="font-medium">{chosen.size} chosen</p>
                    <div className="flex gap-2">
                      <button type="button" onClick={() => move("skipped")} disabled={busy !== ""} className={outline}>
                        <X aria-hidden="true" className="size-4" />
                        Skip
                      </button>
                      <button type="button" onClick={() => move("approved")} disabled={busy !== ""} className={primary}>
                        <Check aria-hidden="true" className="size-4" />
                        Approve
                      </button>
                    </div>
                  </div>
                ) : null}
                {!waiting.length ? <p className="text-muted">No new jobs waiting for you. Press “Find jobs now”, or Auto Apply looks again tomorrow.</p> : null}
              </>
            ) : null}

            {tab === "inbox" ? inbox ? <InboxPanel inbox={inbox} onRefresh={refresh} /> : <p className="text-muted">Your Apply Inbox couldn’t load just now. Refresh the page to try again.</p> : null}

            {tab === "settings" ? (
              editing ? (
                <Setup
                  agent={agent}
                  defaults={defaults}
                  onSaved={async () => {
                    setEditing(false);
                    await refresh();
                  }}
                />
              ) : (
                <>
                  {profileReady ? <PilotPanel pilot={agent.answers.autopilot} status={pilot} accounts={Boolean(inbox?.accounts)} onSaved={refresh} /> : null}
                  <section className="flex flex-col gap-3 rounded-2xl border border-line bg-surface p-5 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <h2 className="font-semibold">Your details and answers</h2>
                      <p className="text-sm text-muted text-pretty">The jobs you want, your contact details, and answers employers often ask for: pay, relocating, and the equal-opportunity questions.</p>
                    </div>
                    <button type="button" onClick={() => setEditing(true)} className={outline}>
                      Edit
                    </button>
                  </section>
                  <ExtensionBox initiallyOn={extensionOn} />
                </>
              )
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}

const SUPPORT: Record<Support, { text: string; tone: string }> = {
  auto: { text: "Can send automatically", tone: "bg-[#1f7a4d]/12 text-[#1f7a4d]" },
  new: { text: "Will try to send", tone: "bg-ink/8 text-ink" },
  often: { text: "May need you to finish", tone: "bg-signal/20 text-signal-ink" },
  you: { text: "You finish this one", tone: "bg-signal/20 text-signal-ink" },
};
const SupportTag = ({ support }: { support: Support | null }) => (support ? <span className={`ms-2 inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${SUPPORT[support].tone}`}>{SUPPORT[support].text}</span> : null);

function Tabs({ tab, tabs, onTab }: { tab: Tab; tabs: { id: Tab; label: string; n: number }[]; onTab: (t: Tab) => void }) {
  const move = (e: React.KeyboardEvent, i: number) => {
    const to = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? tabs.length - 1 : null;
    if (to === null) return;
    e.preventDefault();
    const t = tabs[(to + tabs.length) % tabs.length].id;
    onTab(t);
    document.getElementById(`tab-${t}`)?.focus();
  };
  return (
    <div role="tablist" aria-label="Auto Apply" className="grid grid-cols-2 gap-1 rounded-2xl bg-ink-soft p-1 sm:grid-cols-4">
      {tabs.map((t, i) => (
        <button
          key={t.id}
          id={`tab-${t.id}`}
          type="button"
          role="tab"
          aria-selected={tab === t.id}
          aria-controls="agent-panel"
          tabIndex={tab === t.id ? 0 : -1}
          onClick={() => onTab(t.id)}
          onKeyDown={(e) => move(e, i)}
          className={`min-h-11 rounded-xl px-3 text-sm font-semibold ${tab === t.id ? "bg-paper text-ink shadow-sm" : "text-muted hover:text-ink"}`}
        >
          {t.label}
          {t.n ? <span className="ms-1.5 font-normal tabular-nums">{t.n}</span> : null}
        </button>
      ))}
    </div>
  );
}

const day = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/** Step 5: what the agent's applications have done, and the follow-ups due now (db/072). */
function Sent({ summary, onChange }: { summary: AgentSummary; onChange: () => Promise<void> }) {
  const stats = [
    { n: summary.week, label: "sent this week" },
    { n: summary.replies, label: summary.replies === 1 ? "reply" : "replies" },
    { n: summary.interviews, label: summary.interviews === 1 ? "interview" : "interviews" },
    { n: summary.waiting, label: "waiting to hear" },
  ];
  return (
    <section aria-labelledby="apps-h" className="rounded-2xl border border-line bg-surface p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="apps-h" className="font-display text-xl font-semibold">
          After applying
        </h2>
        <Link href="/tracker" className="text-sm font-medium text-signal-ink hover:underline">
          All {summary.total} in your tracker
        </Link>
      </div>
      <dl className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {stats.map((x) => (
          <div key={x.label} className="rounded-xl bg-paper/60 px-4 py-3">
            <dt className="text-sm text-muted">{x.label}</dt>
            <dd className="font-display text-2xl font-semibold tabular-nums">{x.n}</dd>
          </div>
        ))}
      </dl>
      {summary.due.length ? (
        <div className="mt-5">
          <h3 className="font-semibold">
            Follow up now <span className="font-normal text-muted">({summary.due.length})</span>
          </h3>
          <p className="text-sm text-muted">No reply after a week. A short, polite note often gets your application looked at.</p>
          <ul className="mt-3 flex flex-col gap-3">
            {summary.due.map((d) => (
              <FollowUpItem key={d.jobId} item={d} onChange={onChange} />
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

function FollowUpItem({ item, onChange }: { item: DueFollowUp; onChange: () => Promise<void> }) {
  const [draft, setDraft] = useState(item.draft);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [copied, setCopied] = useState(false);
  const act = async (what: "draft" | "done" | "snooze") => {
    setBusy(what);
    setErr("");
    const r = await followUpAction(item.jobId, what);
    if (!r.ok) setErr(r.message);
    else if (what === "draft") setDraft(r.draft ?? "");
    else await onChange();
    setBusy("");
  };
  const subject = /^Subject: (.*)$/m.exec(draft)?.[1] ?? `Following up: ${item.title} application`;
  const body = draft.replace(/^Subject: .*\n+/, "");
  return (
    <li className="rounded-xl border border-line p-4">
      <p className="font-semibold">
        {item.title} <span className="font-normal text-muted">· {item.company}</span>
      </p>
      <p className="text-sm text-muted">Applied {day(item.appliedOn)}. No reply yet.</p>
      {draft ? (
        <div className="mt-3 rounded-lg bg-paper/60 p-3 text-sm whitespace-pre-wrap">{draft}</div>
      ) : null}
      {err ? (
        <p role="alert" className="mt-2 text-sm text-[#b42318]">
          {err}
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {draft ? (
          <>
            <button
              type="button"
              className={outline}
              onClick={async () => {
                await navigator.clipboard.writeText(draft).catch(() => undefined);
                setCopied(true);
              }}
            >
              <Copy aria-hidden="true" className="size-4" />
              {copied ? "Copied" : "Copy the note"}
            </button>
            {item.contactEmail ? (
              <a href={`mailto:${item.contactEmail}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`} className={outline}>
                <Mail aria-hidden="true" className="size-4" />
                Email {item.contactName || item.contactEmail}
              </a>
            ) : null}
          </>
        ) : (
          <button type="button" className={outline} onClick={() => act("draft")} disabled={busy !== ""}>
            {busy === "draft" ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : null}
            Write the note for me
          </button>
        )}
        <button type="button" className={primary} onClick={() => act("done")} disabled={busy !== ""}>
          {busy === "done" ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Check aria-hidden="true" className="size-4" />}I followed up
        </button>
        <button type="button" className="min-h-11 px-3 text-sm text-muted underline" onClick={() => act("snooze")} disabled={busy !== ""}>
          Remind me in 3 days
        </button>
      </div>
    </li>
  );
}

/** Prepared jobs stop at employers' sign-in pages until the member lets Auto Apply make accounts there: ask, plainly. */
function NeedAccounts({ picks, onAllowed }: { picks: Pick[]; onAllowed: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const n = picks.filter((p) => p.status === "ready" && !serverReady(p.applyUrl, false) && serverReady(p.applyUrl, true)).length;
  if (!n) return null;
  const allow = async () => {
    setBusy(true);
    setError("");
    const r = await saveInboxAction({ useForApplications: true, accounts: true });
    if (r.ok) await onAllowed();
    else setError(r.message);
    setBusy(false);
  };
  return (
    <section id="need-accounts" aria-labelledby="need-h" className="scroll-mt-24 rounded-2xl border border-signal/60 bg-signal/10 p-5">
      <h2 id="need-h" className="font-semibold text-balance">
        {n === 1 ? "1 application is" : `${n} applications are`} not sent: the employer’s site needs an account
      </h2>
      <p className="mt-1 max-w-[70ch] text-sm text-muted text-pretty">
        If you allow it, Auto Apply makes an account on each employer’s site with your Apply Inbox address and a strong password, accepts the site’s account terms for you, reads the codes sent to that address, and fills in the application. You can see every account and password on this page and
        turn this off at any time. If a site asks for a robot check or turns Rolearch away, that application comes back to you.
      </p>
      <button type="button" onClick={allow} disabled={busy} className={`${primary} mt-3`}>
        {busy ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Check aria-hidden="true" className="size-4" />}
        Allow employer accounts
      </button>
      {error ? (
        <p role="alert" className="mt-2 text-sm font-medium text-[#b42318]">
          {error}
        </p>
      ) : null}
    </section>
  );
}

function Setup({ agent, defaults, onSaved }: { agent: AgentProfile | null; defaults: { location: string; linkedin: string }; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submit = async (form: FormData) => {
    setBusy(true);
    setError("");
    const r = await saveSetup({
      active: form.get("active") === "on",
      roles: String(form.get("roles") ?? ""),
      locations: String(form.get("locations") ?? ""),
      workMode: form.get("workMode"),
      minPay: form.get("minPay"),
      workAuth: form.get("workAuth"),
      sponsorship: form.get("sponsorship"),
      phone: form.get("phone"),
      location: form.get("location"),
      linkedin: form.get("linkedin"),
      website: form.get("website"),
      startDate: form.get("startDate"),
      consent: form.get("consent") === "on",
      answers: {
        salary: form.get("salary"),
        relocate: form.get("relocate"),
        gender: form.get("gender"),
        race: form.get("race"),
        veteran: form.get("veteran"),
        disability: form.get("disability"),
        notes: form.get("notes"),
        street: form.get("street"),
        postalCode: form.get("postalCode"),
        autoNext: form.get("autoNext") === "on",
        certify: form.get("certify") === "on",
        reminders: form.get("reminders") === "on",
      },
    });
    setBusy(false);
    if (r.ok) onSaved();
    else setError(r.message);
  };
  const yn = (name: string, q: string, value: string) => (
    <fieldset className="flex flex-col gap-1 text-sm">
      <legend className="font-medium">{q}</legend>
      <div className="mt-1 flex gap-4">
        {["yes", "no"].map((v) => (
          <label key={v} className="flex min-h-11 items-center gap-2">
            <input type="radio" name={name} value={v} defaultChecked={value === v} required className="size-4 accent-[#0e1f2f]" />
            {v === "yes" ? "Yes" : "No"}
          </label>
        ))}
      </div>
    </fieldset>
  );
  const choice = (name: string, q: string, value: string, options: string[]) => (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium">{q}</span>
      <select name={name} defaultValue={value} className={input}>
        <option value="">I don’t wish to answer</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <form action={submit} className="flex flex-col gap-6 rounded-2xl border border-line bg-surface p-5 sm:p-6">
      <div>
        <h2 className="font-display text-2xl font-semibold">Tell Auto Apply what you want</h2>
        <p className="text-sm text-muted">It only looks for jobs that fit these, and uses your answers when it applies for you.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm sm:col-span-2">
          <span className="font-medium">Roles you want (up to 3, separated by commas)</span>
          <input name="roles" required defaultValue={agent?.roles.join(", ")} placeholder="Data Analyst, Business Analyst" className={input} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Cities or states (leave empty for anywhere in the US)</span>
          <input name="locations" defaultValue={agent?.locations.join(", ")} placeholder="Chicago, Detroit" className={input} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Work setup</span>
          <select name="workMode" defaultValue={agent?.workMode ?? "any"} className={input}>
            <option value="any">Any: on-site, hybrid or remote</option>
            <option value="remote">Remote only</option>
            <option value="hybrid">Hybrid</option>
            <option value="onsite">On-site</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Minimum pay per year, in dollars (optional)</span>
          <input name="minPay" inputMode="numeric" defaultValue={agent?.minPay ?? ""} placeholder="70000" className={input} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium">Earliest start date (optional)</span>
          <input name="startDate" defaultValue={agent?.startDate} placeholder="Two weeks’ notice" className={input} />
        </label>
        {yn("workAuth", "Are you legally authorized to work in the US?", agent?.workAuth ?? "")}
        {yn("sponsorship", "Will you now or in the future need visa sponsorship?", agent?.sponsorship ?? "")}
      </div>
      <div>
        <h3 className="font-semibold">For your applications</h3>
        <div className="mt-2 grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Phone</span>
            <input name="phone" type="tel" autoComplete="tel" defaultValue={agent?.phone} className={input} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Where you live (city, state)</span>
            <input name="location" defaultValue={agent?.location || defaults.location} className={input} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Street address (optional)</span>
            <input name="street" autoComplete="address-line1" defaultValue={agent?.answers.street} className={input} />
            <span className="text-muted">Only for application forms that ask for it.</span>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">ZIP or postal code (optional)</span>
            <input name="postalCode" autoComplete="postal-code" defaultValue={agent?.answers.postalCode} className={input} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">LinkedIn (optional)</span>
            <input name="linkedin" type="url" defaultValue={agent?.linkedin || defaults.linkedin} className={input} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Website or portfolio (optional)</span>
            <input name="website" type="url" defaultValue={agent?.website} className={input} />
          </label>
        </div>
      </div>
      <details className="group rounded-xl border border-line p-4" open={Boolean(agent?.answers.salary || agent?.answers.notes)}>
        <summary className="cursor-pointer font-semibold">More answers for application forms (optional)</summary>
        <p className="mt-1 text-sm text-muted">The extension uses these on employers’ forms. Questions you leave empty here stay for you to answer; equal-opportunity questions left empty are answered “I don’t wish to answer”.</p>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Expected pay</span>
            <input name="salary" defaultValue={agent?.answers.salary} placeholder="$85,000 a year" className={input} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium">Willing to relocate?</span>
            <select name="relocate" defaultValue={agent?.answers.relocate ?? ""} className={input}>
              <option value="">Ask me each time</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </label>
          {choice("gender", "Gender", agent?.answers.gender ?? "", ["Woman", "Man", "Non-binary"])}
          {choice("race", "Race or ethnicity", agent?.answers.race ?? "", ["Hispanic or Latino", "White", "Black or African American", "Asian", "American Indian or Alaska Native", "Native Hawaiian or Other Pacific Islander", "Two or more races"])}
          {choice("veteran", "Veteran status", agent?.answers.veteran ?? "", ["I am not a protected veteran", "I am a protected veteran"])}
          {choice("disability", "Disability", agent?.answers.disability ?? "", ["No, I don’t have a disability", "Yes, I have a disability"])}
          <label className="flex flex-col gap-1 text-sm sm:col-span-2">
            <span className="font-medium">Anything else Auto Apply may use in written answers</span>
            <textarea name="notes" rows={3} maxLength={800} defaultValue={agent?.answers.notes} placeholder="Open to contract roles. Fluent in Spanish. Can travel 25% of the time." className="w-full rounded-xl border border-line bg-paper/40 px-3 py-2 text-[0.95rem]" />
          </label>
        </div>
      </details>
      <div className="flex flex-col gap-3">
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" name="active" defaultChecked={agent ? agent.active : true} className="mt-0.5 size-5 accent-[#0e1f2f]" />
          <span>
            <span className="font-medium">Look for new jobs every day</span>
            <span className="block text-muted">You’ll get the new ones to review. Nothing is sent without your approval.</span>
          </span>
        </label>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" name="autoNext" defaultChecked={agent ? agent.answers.autoNext : true} className="mt-0.5 size-5 accent-[#0e1f2f]" />
          <span>
            <span className="font-medium">Press Next for me on other job sites</span>
            <span className="block text-muted">The Rolearch extension fills each page and moves on, stopping at the last page. You check everything, then click Approve &amp; submit.</span>
          </span>
        </label>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" name="reminders" defaultChecked={agent ? agent.answers.reminders : true} className="mt-0.5 size-5 accent-[#0e1f2f]" />
          <span>
            <span className="font-medium">Remind me to follow up</span>
            <span className="block text-muted">A week after an application goes out with no reply, you get an email and a phone alert with a short follow-up note written for you. You send it yourself.</span>
          </span>
        </label>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" name="certify" defaultChecked={agent?.answers.certify ?? false} className="mt-0.5 size-5 accent-[#0e1f2f]" />
          <span>
            <span className="font-medium">Tick “I confirm this is true” boxes for me</span>
            <span className="block text-muted">Only boxes saying your answers are true and complete. You still check them before you submit, because they are your statement. Signatures, terms and other consent stay with you.</span>
          </span>
        </label>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" name="consent" defaultChecked={agent?.consent ?? false} className="mt-0.5 size-5 accent-[#0e1f2f]" />
          <span>
            <span className="font-medium">Send applications to jobs posted on Rolearch for me</span>
            <span className="block text-muted">
              For jobs posted on Rolearch that I approve, send my application in my name with my profile, these answers and the cover letter it writes. I confirm these answers are accurate. Jobs on other sites are sent only after I approve each filled application.
            </span>
          </span>
        </label>
      </div>
      {error ? (
        <p role="alert" className="text-sm font-medium text-[#b42318]">
          {error}
        </p>
      ) : null}
      <button type="submit" disabled={busy} className={`${primary} self-start`}>
        {busy ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : null}
        Save and start
      </button>
    </form>
  );
}

/** Connects the Rolearch browser extension, which fills employer application forms with what the agent prepared. */
function ExtensionBox({ initiallyOn }: { initiallyOn: boolean }) {
  const [on, setOn] = useState(initiallyOn);
  const [here, setHere] = useState(false);
  const [state, setState] = useState<"" | "busy" | "missing" | "done" | "error">("");
  // The extension's helper on this page says hello, and confirms when it has stored the key.
  useEffect(() => {
    const listen = (e: MessageEvent) => {
      if (e.source !== window || e.origin !== location.origin || !e.data) return;
      if (e.data.type === "rolearch-extension-here") setHere(true);
      if (e.data.type === "rolearch-extension-connected") {
        setOn(true);
        setState("done");
      }
    };
    window.addEventListener("message", listen);
    window.postMessage({ type: "rolearch-extension-ping" }, location.origin);
    return () => window.removeEventListener("message", listen);
  }, []);
  const connect = async () => {
    setState("busy");
    const r = await connectExtension();
    if (!r.ok) return setState("error");
    window.postMessage({ type: "rolearch-extension-key", key: r.key, base: location.origin }, location.origin);
    setTimeout(() => setState((s) => (s === "busy" ? "missing" : s)), 2500);
  };
  const disconnect = async () => {
    await disconnectExtensionAction();
    window.postMessage({ type: "rolearch-extension-forget" }, location.origin);
    setOn(false);
    setState("");
  };
  return (
    <section aria-labelledby="ext-h" className="rounded-2xl border border-line bg-surface p-5">
      <h2 id="ext-h" className="font-semibold">
        Fill applications on other sites
      </h2>
      <p className="mt-1 max-w-[70ch] text-sm text-muted">
        With the Rolearch extension for Chrome or Edge, open a job’s application form (Greenhouse, Lever, Ashby, Workday and most careers pages) and click <strong>Fill this application</strong>. It puts in your details, your answers, the tailored resume and the cover letter. On the last page you check everything and click <strong>Approve &amp; submit</strong>, or press Submit yourself. On Workday, sign in or create the account yourself, then click Fill on each page.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        {on ? (
          <>
            <span className="text-sm font-semibold text-[#1f7a4d]">{state === "done" ? "Connected. Open a job’s form and click the Rolearch button." : "The extension is connected."}</span>
            <button type="button" onClick={connect} className={outline} disabled={state === "busy"}>
              Connect this browser
            </button>
            <button type="button" onClick={disconnect} className="text-sm text-muted underline">
              Disconnect
            </button>
          </>
        ) : (
          <button type="button" onClick={connect} disabled={state === "busy"} className={primary}>
            {state === "busy" ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : null}
            Connect the extension
          </button>
        )}
        {!here || state === "missing" ? (
          <a href={CHROME_EXTENSION_URL} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sm font-semibold text-signal-ink underline">
            {state === "missing" ? "We couldn’t find the extension in this browser. Add it, then press Connect again" : "Get the extension"} <ArrowUpRight aria-hidden="true" className="size-3.5" />
          </a>
        ) : null}
        {state === "error" ? <span className="text-sm text-[#b42318]">Couldn’t connect. Try again.</span> : null}
      </div>
    </section>
  );
}
