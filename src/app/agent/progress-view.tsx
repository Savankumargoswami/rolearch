"use client";

import { ArrowUpRight, Check, ChevronDown, Clock, Globe, Hand, Loader2, RotateCcw, Send, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import type { Pick } from "@/lib/agent";
import { supportFor, type SiteHistory } from "@/lib/apply-site";
import type { CloudApply } from "@/lib/cloud-apply";
import { extensionReady, serverReady, WAITING_NOTE, WORKING_NOTE } from "@/lib/cloud-hosts";
import { approveCloudAction, queueCloudAction } from "./actions";
import { CloudItem, missingOf } from "./cloud-view";

// "Applications" on /agent: every job Auto Apply has taken on, once each, in groups by what happens next. A row says
// where the application stands, what is missing and the one thing to press; everything else is under "Details". The
// page asks again every few seconds while something is moving.

type Group = "working" | "you" | "finish" | "start" | "line" | "check" | "sent" | "closed";
type Row = {
  p: Pick;
  c?: CloudApply;
  group: Group;
  status: string;
  why: string;
  missing: string[];
  /** How far it got, for the ones being worked on: 0 resume, 1 form, 2 sending. */
  stage: number;
  doing: string;
  since: string;
  /** Another try by Rolearch is safe: nothing was sent. */
  retry: boolean;
};

const GROUPS: { id: Group; title: string; short: string; lead: string; tone: string }[] = [
  { id: "working", title: "Applying now", short: "applying now", lead: "", tone: "text-ink" },
  { id: "you", title: "Needs your answer", short: "need your answer", lead: "Nothing is sent until you do this.", tone: "text-[#2c5585]" },
  { id: "finish", title: "Not sent: finish in your browser", short: "to finish yourself", lead: "Rolearch’s server couldn’t send these. Open one, and the browser extension fills in the form; you do the last step.", tone: "text-[#b42318]" },
  { id: "start", title: "Ready, not started", short: "not started", lead: "The resume and cover letter are written.", tone: "text-signal-ink" },
  { id: "line", title: "Next in line", short: "in line", lead: "These start by themselves. You can close this page.", tone: "text-muted" },
  { id: "check", title: "Submit pressed, not confirmed", short: "not confirmed", lead: "The employer’s page didn’t say it arrived. Watch your Apply Inbox before applying again.", tone: "text-signal-ink" },
  { id: "sent", title: "Applied", short: "applied", lead: "", tone: "text-[#1f7a4d]" },
  { id: "closed", title: "Nothing to do", short: "closed", lead: "", tone: "text-muted" },
];
const ICON = { working: Loader2, you: Hand, finish: Globe, start: Send, line: Clock, check: TriangleAlert, sent: Check, closed: Check };

// Why the server stopped, short enough to read down a list. Rolearch's full note is under Details.
const WHY: Record<string, string> = {
  captcha: "The employer asked for a robot check (CAPTCHA).",
  human_code: "Everything was filled in. The employer then emailed a code to check you’re a person.",
  blocked: "This employer blocks automated browsers.",
  sign_in: "The employer’s site needs you to sign in.",
  verify: "The employer’s verification email didn’t arrive in time.",
  no_form: "Rolearch couldn’t find the application form.",
  stuck: "The employer’s page wouldn’t go to the next step.",
  fields: "Some boxes couldn’t be filled in.",
  changed: "The employer’s form changed after it was filled in.",
  rejected: "Submit was pressed, but the employer’s page didn’t accept it.",
  unsupported: "This employer takes applications in a way Rolearch can’t use.",
  broke: "Something went wrong after 3 tries.",
};
/** Handed back, but there is nothing for the member to do. */
const NOTHING_TO_DO: Record<string, string> = { closed: "Job closed", duplicate: "Already sent", already: "Already applied" };
// Stopped before Submit was pressed, so another try is safe. The rest need the member in their own browser.
const STOPPED_EARLY = ["changed", "fields", "no_form", "stuck", "verify"];
const canRetry = (c: CloudApply) => c.status === "failed" || c.status === "cancelled" || (c.status === "needs_you" && STOPPED_EARLY.includes(c.problem));

// What Rolearch's browser did, in the member's words. Events not listed here are for the logs only.
const STEP: Record<string, string> = {
  account_made: "Made your account on the employer’s site",
  sign_in: "Signed in to the employer’s site",
  workday: "Followed the job to the employer’s Workday site",
  verify_ok: "Confirmed your email from your Apply Inbox",
  last_page: "Reached the last page",
  filled: "Filled the application",
  approved: "Filled the application",
  retry: "Something broke, so it tried again later",
  pressed: "Pressed the employer’s Submit button",
  duplicate_stopped: "Stopped: already sent before",
  sent: "The employer confirmed it",
  unconfirmed: "The employer’s page didn’t confirm it",
  needs_you: "Stopped and handed it to you",
  failed: "Stopped: it didn’t work",
};
const DOING: Record<string, string> = { ...STEP, look: "Reading the employer’s page", verify_wait: "Waiting for the employer’s verification email", page: "Filling in the next page" };

/** The questions still open: the ones waiting for an answer, or the boxes the server named when it stopped. */
function missing(c: CloudApply) {
  const open = missingOf(c.answers).map((a) => a.label);
  if (c.status === "filled") return open;
  const named = /couldn’t fill: (.+?)\. Open/.exec(c.note)?.[1].split("; ") ?? [];
  return [...new Set([...named, ...open])];
}

function rowFor(p: Pick, c: CloudApply | undefined, preparing: string, history: SiteHistory): Row | null {
  const b = { p, c, why: "", missing: [], stage: 0, doing: "", since: "", retry: false };
  if (p.status === "submitted") return { ...b, group: "sent", status: "Applied", why: p.note };
  if (p.id === preparing || (p.status === "approved" && p.note === WORKING_NOTE)) return { ...b, group: "working", status: "Applying now", doing: "Writing your resume and cover letter" };
  if (p.status === "approved") return p.note === WAITING_NOTE ? { ...b, group: "line", status: "In line" } : null; // still under New jobs
  if (c && c.status !== "cancelled") {
    const from = c.steps.map((s) => s.event).lastIndexOf("started");
    const since = c.steps[from]?.at ?? c.updatedAt;
    const last = [...c.steps.slice(from + 1)].reverse().find((s) => DOING[s.event]);
    switch (c.status) {
      case "queued":
        return { ...b, group: "line", status: "In line", why: c.note };
      case "approved":
        return { ...b, group: "line", status: "Filled in, sending next" };
      case "filling":
        return { ...b, group: "working", status: "Applying now", stage: 1, doing: last ? DOING[last.event] : "Opening the employer’s form", since };
      case "submitting":
        return { ...b, group: "working", status: "Applying now", stage: 2, doing: last ? DOING[last.event] : "Putting your approved answers in", since };
      case "filled": {
        const open = missing(c);
        return { ...b, group: "you", status: open.length || c.partial ? (open.length === 1 ? "1 question for you" : `${open.length || "Some"} questions for you`) : "Check and approve", missing: open };
      }
      case "sent":
        return { ...b, group: "sent", status: "Applied", why: "The employer confirmed it." };
      case "unconfirmed":
        return { ...b, group: "check", status: "Not confirmed" };
      case "failed":
        return { ...b, group: "finish", status: "Not sent", why: WHY.broke, retry: true };
      case "needs_you":
        if (NOTHING_TO_DO[c.problem]) return { ...b, group: "closed", status: NOTHING_TO_DO[c.problem], why: c.problem === "closed" ? "The employer isn’t taking applications any more." : c.note };
        return { ...b, group: "finish", status: "Not sent", why: WHY[c.problem] ?? c.note, missing: c.problem === "fields" ? missing(c) : [], retry: canRetry(c) };
    }
  }
  if (p.status === "needs_you") return { ...b, group: "you", status: "Needs your answer", why: p.note };
  if (p.status === "failed") return { ...b, group: "finish", status: "Not sent", why: p.note };
  if (p.status !== "ready") return null;
  // Not started: this employer's site asked for a person last time, so it isn't started by itself. They can still try.
  if (serverReady(p.applyUrl, true) && supportFor(p.applyUrl, history, true) === "you") return { ...b, group: "finish", status: "Not started", why: "This employer’s site asked for a person last time.", retry: true };
  return serverReady(p.applyUrl, true) ? { ...b, group: "start", status: "Not started" } : { ...b, group: "finish", status: "Not sent", why: extensionReady(p.applyUrl) ? "Rolearch’s server can’t apply on this site." : "This employer only takes applications on its own site." };
}

const minutes = (iso: string, now: number) => {
  const m = Math.floor((now - new Date(iso).getTime()) / 60_000);
  return !iso || !now || m < 0 || m > 180 ? "" : m < 1 ? "just started" : `${m} min so far`;
};

const solid = "inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-full bg-ink px-5 text-sm font-semibold whitespace-nowrap text-paper transition-transform hover:bg-ink-hover active:scale-[0.96] disabled:opacity-50";
const quiet = "inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-signal-ink underline underline-offset-2 disabled:opacity-50";

export type ApplicationsProps = {
  picks: Pick[];
  cloud: CloudApply[];
  history: SiteHistory;
  accounts: boolean;
  preparing: string;
  pilotOn: boolean;
  onProgress: () => Promise<boolean>;
  onRefresh: () => Promise<void>;
  onApplied: (id: string) => Promise<void>;
};

export const applicationRows = (picks: Pick[], cloud: CloudApply[], preparing: string, history: SiteHistory) => {
  const byPick = new Map(cloud.map((c) => [c.pickId, c]));
  return picks.map((p) => rowFor(p, byPick.get(p.id), preparing, history)).filter((r) => r !== null);
};

export function Applications({ picks, cloud, history, accounts, preparing, pilotOn, onProgress, onRefresh, onApplied }: ApplicationsProps) {
  const [only, setOnly] = useState<Group | "all">("all");
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [now, setNow] = useState(0);
  const [lost, setLost] = useState(false);
  const rows = applicationRows(picks, cloud, preparing, history);
  const moving = rows.some((r) => r.group === "working" || r.group === "line");

  // Look again every 8 seconds while something is moving, each minute while automatic applying is on, and when the
  // member comes back to this tab. Never while the tab is hidden.
  useEffect(() => {
    let stop = false;
    const look = async () => {
      if (document.hidden) return;
      const ok = await onProgress();
      if (stop) return;
      setNow(Date.now());
      setLost(!ok);
    };
    const t = moving || pilotOn ? setInterval(look, moving ? 8_000 : 60_000) : 0;
    document.addEventListener("visibilitychange", look);
    return () => {
      stop = true;
      if (t) clearInterval(t);
      document.removeEventListener("visibilitychange", look);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onProgress only calls state setters; restarting the timer each render would keep it from firing
  }, [moving, pilotOn]);

  const run = async (key: string, does: () => Promise<{ ok: true; text: string } | { ok: false; message: string }>) => {
    setBusy(key);
    setMsg(null);
    const r = await does();
    setMsg(r.ok ? { ok: true, text: r.text } : { ok: false, text: r.message });
    await onRefresh();
    setBusy("");
  };
  const apply = (key: string, ids: string[]) =>
    run(key, async () => {
      const r = await queueCloudAction(ids);
      return r.ok ? { ok: true, text: r.queued ? `Started ${r.queued} ${r.queued === 1 ? "application" : "applications"}. Follow ${r.queued === 1 ? "it" : "them"} here; you can close this page.` : "Those are already under way." } : r;
    });
  const approve = (key: string, ids: string[]) =>
    run(key, async () => {
      const r = await approveCloudAction(ids);
      return r.ok ? { ok: true, text: `${r.approved ? `Sending ${r.approved} ${r.approved === 1 ? "application" : "applications"} now.` : ""}${r.waiting ? ` ${r.waiting} still ${r.waiting === 1 ? "needs" : "need"} your answers first.` : ""}`.trim() } : r;
    });

  const count = (g: Group) => rows.filter((r) => r.group === g).length;
  const working = rows.filter((r) => r.group === "working");
  const there = GROUPS.filter((g) => count(g.id));
  // The filter's last job moved on: back to everything.
  const shown = only !== "all" && !count(only) ? "all" : only;

  if (!rows.length)
    return (
      <div className="rounded-2xl border border-line bg-surface p-6">
        <p className="font-semibold">No applications yet.</p>
        <p className="mt-1 text-sm text-muted">Choose jobs under New jobs, and each one shows up here with how it’s going.</p>
      </div>
    );

  const clean = rows.filter((r) => r.c?.status === "filled" && !r.c.partial && !r.missing.length).map((r) => r.c!.id);
  const startable = rows.filter((r) => r.group === "start" && serverReady(r.p.applyUrl, accounts)).map((r) => r.p.id);

  return (
    <section aria-label="Applications" className="flex flex-col gap-6">
      <div>
        <p aria-live="polite" className="font-semibold text-pretty">
          {working.length ? `Applying now: ${working.map((r) => `${r.p.title} at ${r.p.company}`).join("; ")}.` : moving ? "The next application starts by itself in a moment." : "Nothing is being applied to right now."}
          {lost ? " Couldn’t get the latest just now; trying again." : ""}
        </p>
        <div role="group" aria-label="Show" className="mt-3 flex flex-wrap gap-2">
          {[{ id: "all" as const, short: "all", n: rows.length, tone: "" }, ...there.map((g) => ({ id: g.id, short: g.short, n: count(g.id), tone: g.tone })), ...(count("sent") ? [] : [{ id: "sent" as const, short: "applied", n: 0, tone: "text-muted" }])].map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={shown === f.id}
              disabled={!f.n}
              onClick={() => setOnly(f.id)}
              className={`inline-flex min-h-10 items-center gap-1.5 rounded-full border px-3.5 text-sm ${shown === f.id ? "border-ink bg-ink text-paper" : "border-line hover:border-ink disabled:hover:border-line"}`}
            >
              <strong className={`tabular-nums ${shown === f.id ? "" : f.tone}`}>{f.n}</strong> {f.short}
            </button>
          ))}
        </div>
      </div>

      {msg ? (
        <p role="status" className={`rounded-xl px-4 py-3 text-sm ${msg.ok ? "bg-[#1f7a4d]/10 text-[#1f7a4d]" : "bg-[#b42318]/10 text-[#b42318]"}`}>
          {msg.text}
        </p>
      ) : null}

      {there
        .filter((g) => shown === "all" || shown === g.id)
        .map((g) => {
          const list = rows.filter((r) => r.group === g.id);
          return (
            <div key={g.id}>
              <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
                <div>
                  <h2 className="font-display text-xl font-semibold">
                    {g.title} <span className="text-base font-normal text-muted tabular-nums">{list.length}</span>
                  </h2>
                  {g.lead ? <p className="max-w-[65ch] text-sm text-muted text-pretty">{g.lead}</p> : null}
                </div>
                {g.id === "you" && clean.length > 1 ? (
                  <button type="button" onClick={() => approve("all", clean)} disabled={busy !== ""} className={solid}>
                    {busy === "all" ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Send aria-hidden="true" className="size-4" />}
                    Approve and send {clean.length}
                  </button>
                ) : null}
                {g.id === "start" && startable.length > 1 ? (
                  <button type="button" onClick={() => apply("all", startable)} disabled={busy !== ""} className={solid}>
                    {busy === "all" ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Send aria-hidden="true" className="size-4" />}
                    Apply to all {startable.length}
                  </button>
                ) : null}
              </div>
              <ul className="mt-3 divide-y divide-line rounded-2xl border border-line bg-surface">
                {list.map((r) => (
                  <Application key={r.p.id} r={r} now={now} accounts={accounts} open={open === r.p.id} busy={busy} onOpen={() => setOpen(open === r.p.id ? null : r.p.id)} onApply={() => apply(r.p.id, [r.p.id])} onApprove={() => approve(r.p.id, [r.c!.id])} onApplied={() => onApplied(r.p.id)} onRefresh={onRefresh} />
                ))}
              </ul>
            </div>
          );
        })}
    </section>
  );
}

const STAGES = ["Resume and letter", "Employer’s form", "Send"];

function Application({ r, now, accounts, open, busy, onOpen, onApply, onApprove, onApplied, onRefresh }: { r: Row; now: number; accounts: boolean; open: boolean; busy: string; onOpen: () => void; onApply: () => void; onApprove: () => void; onApplied: () => void; onRefresh: () => Promise<void> }) {
  const { p, c, group } = r;
  const Icon = ICON[group];
  const tone = GROUPS.find((g) => g.id === group)!.tone;
  const time = minutes(r.since, now);
  const answering = c?.status === "filled";
  const mine = busy === p.id;
  const spin = mine ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : null;
  const panel = `app-${p.id}`;
  return (
    <li className={group === "working" ? "bg-signal/10 first:rounded-t-2xl last:rounded-b-2xl" : ""}>
      <div className="flex flex-col gap-1.5 p-4 sm:flex-row sm:items-start sm:gap-4">
        <div className="flex min-w-0 flex-1 gap-3">
          <Icon aria-hidden="true" className={`mt-0.5 size-5 shrink-0 ${tone} ${group === "working" ? "animate-spin motion-reduce:animate-none" : ""}`} />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-pretty">
              {p.title} <span className="font-normal text-muted">· {p.company}</span>
            </p>
            <p className="mt-0.5 max-w-[70ch] text-sm text-pretty text-muted">
              <span className={`font-semibold ${tone}`}>{group === "working" ? r.doing : r.status}</span>
              {time ? ` · ${time}` : ""}
              {r.why ? ` · ${r.why}` : ""}
            </p>
            {group === "working" ? (
              <ol aria-label="How far it is" className="mt-3 grid max-w-md grid-cols-3 gap-2 text-xs">
                {STAGES.map((s, i) => (
                  <li key={s} aria-current={i === r.stage ? "step" : undefined} className={i <= r.stage ? "font-semibold" : "text-muted"}>
                    <span aria-hidden="true" className={`mb-1 block h-1 rounded-full ${i < r.stage ? "bg-[#1f7a4d]" : i === r.stage ? "bg-signal" : "bg-ink/10"}`} />
                    {s}
                  </li>
                ))}
              </ol>
            ) : null}
            {r.missing.length && !(open && answering) ? (
              <div className="mt-2 text-sm">
                <p className="font-semibold">Missing:</p>
                <ul className="mt-0.5 list-disc ps-5 marker:text-muted">
                  {r.missing.slice(0, open ? 20 : 4).map((m) => (
                    <li key={m} className="max-w-[65ch] text-pretty">{m.length > 110 ? `${m.slice(0, 108).trimEnd()}…` : m}</li>
                  ))}
                </ul>
                {!open && r.missing.length > 4 ? <p className="text-muted">and {r.missing.length - 4} more</p> : null}
              </div>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 ps-8 sm:justify-end sm:ps-0">
          {answering && !open ? (
            <button type="button" onClick={onOpen} aria-expanded={open} aria-controls={panel} className={solid}>
              {r.missing.length ? "Answer" : "Check and send"}
            </button>
          ) : null}
          {group === "you" && !c ? (
            <Link href={`/jobs/${encodeURIComponent(p.jobId)}/apply`} className={solid}>
              Answer and send
            </Link>
          ) : null}
          {group === "start" ? (
            serverReady(p.applyUrl, accounts) ? (
              <button type="button" onClick={onApply} disabled={busy !== ""} className={solid}>
                {spin}
                Apply for me
              </button>
            ) : (
              <a href="#need-accounts" className={quiet}>
                Needs an account
              </a>
            )
          ) : null}
          {r.retry ? (
            <button type="button" onClick={onApply} disabled={busy !== ""} className={quiet}>
              {spin ?? <RotateCcw aria-hidden="true" className="size-4" />}
              {c ? "Try again" : "Try anyway"}
            </button>
          ) : null}
          {group === "finish" && p.applyUrl ? (
            <a href={p.applyUrl} target="_blank" rel="noopener noreferrer" className={solid}>
              Open and finish <ArrowUpRight aria-hidden="true" className="size-4" />
            </a>
          ) : null}
          <button type="button" onClick={onOpen} aria-expanded={open} aria-controls={panel} className="inline-flex min-h-11 items-center gap-1 text-sm text-muted hover:text-ink">
            {open ? "Close" : "Details"}
            <ChevronDown aria-hidden="true" className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
        </div>
      </div>
      {open ? (
        <div id={panel} className="border-t border-line p-4 text-sm sm:ps-12">
          {answering ? <CloudItem key={c.id} item={c} url={p.applyUrl} busy={busy !== ""} onApprove={onApprove} onChange={onRefresh} /> : null}
          <Details r={r} onApplied={onApplied} />
        </div>
      ) : null}
    </li>
  );
}

/** Everything else about one application: Rolearch's full note, the picture, what it did, and the documents it wrote. */
function Details({ r: { p, c, group, why }, onApplied }: { r: Row; onApplied: () => void }) {
  const steps = (c?.steps ?? []).filter((s) => STEP[s.event]);
  const picture = c && c.status !== "filled" ? c.shots[c.shots.length - 1] : "";
  return (
    <div className="flex flex-col gap-4">
      {c?.note && c.note !== why && c.status !== "filled" ? <p className="max-w-[70ch] text-pretty">{c.note}</p> : null}
      {c?.problem === "human_code" ? (
        <a href="#inbox" className={quiet}>
          See the code in your Apply Inbox
        </a>
      ) : null}
      {steps.length ? (
        <div>
          <p className="font-semibold">What Rolearch did</p>
          <ol className="mt-1 flex flex-col gap-1">
            {steps.map((s, i) => (
              <li key={i} className="flex gap-3">
                <time dateTime={s.at} suppressHydrationWarning className="w-32 shrink-0 text-muted tabular-nums">
                  {new Date(s.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                </time>
                <span>{STEP[s.event]}</span>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-5">
        <Link href={`/jobs/${encodeURIComponent(p.jobId)}`} className={quiet}>
          The job
        </Link>
        {picture ? (
          <a href={picture} target="_blank" rel="noopener noreferrer" className={quiet}>
            Picture of the employer’s page
          </a>
        ) : null}
        {p.resumeVersionId ? (
          <Link href="/account/resumes" className={quiet}>
            Tailored resume{p.afterScore !== null ? ` (match ${p.beforeScore} → ${p.afterScore})` : ""}
          </Link>
        ) : null}
        {p.status === "ready" && group !== "working" && group !== "line" ? (
          <button type="button" onClick={onApplied} className={quiet}>
            I already applied
          </button>
        ) : null}
      </div>
      {p.coverLetter ? (
        <details>
          <summary className="min-h-10 cursor-pointer font-semibold">Cover letter</summary>
          <p className="mt-1 max-w-[70ch] whitespace-pre-line text-muted">{p.coverLetter}</p>
          <button type="button" onClick={() => navigator.clipboard.writeText(p.coverLetter)} className={quiet}>
            Copy
          </button>
        </details>
      ) : null}
    </div>
  );
}
