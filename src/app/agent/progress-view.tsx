"use client";

import { ArrowUpRight, Check, Clock, Hand, Loader2, RotateCcw, TriangleAlert } from "lucide-react";
import { useEffect, useState } from "react";
import type { Pick } from "@/lib/agent";
import type { CloudApply } from "@/lib/cloud-apply";
import { extensionReady, serverReady, WAITING_NOTE, WORKING_NOTE } from "@/lib/cloud-hosts";
import { queueCloudAction } from "./actions";

// Live progress on /agent: every job Auto Apply has taken on, in one list. What it is doing now, what is next in line,
// and how each one ended (sent, waiting for the member, or stopped and why). The page asks again every few seconds
// while something is moving.

type Kind = "working" | "line" | "you" | "stopped" | "check" | "sent" | "closed" | "unsent";
type Item = { id: string; title: string; company: string; kind: Kind; label: string; detail: string; since: string; steps: CloudApply["steps"]; url: string; link: { href: string; text: string } | null; retry: boolean };

// Rolearch stopped these before pressing Submit, so nothing was sent and another try is safe. The other "needs_you"
// ones need the member (sign-in, robot check): the extension.
const STOPPED_EARLY = ["changed", "fields", "no_form"];
export const canRetry = (c: CloudApply) => c.status === "failed" || c.status === "cancelled" || (c.status === "needs_you" && STOPPED_EARLY.includes(c.problem));

/** Handed back, but there is nothing for the member to do. */
const NOTHING_TO_DO: Record<string, string> = { closed: "Job closed", duplicate: "Already sent", already: "Already applied" };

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

const base = (p: Pick, c?: CloudApply) => ({ id: p.id, title: p.title, company: p.company, since: "", steps: c?.steps ?? [], url: p.applyUrl, link: null, retry: false });

function itemFor(p: Pick, c: CloudApply | undefined, accounts: boolean, preparing: string): Item | null {
  const b = base(p, c);
  if (p.id === preparing || (p.status === "approved" && p.note === WORKING_NOTE)) return { ...b, kind: "working", label: "Writing your resume and cover letter", detail: "" };
  if (p.status === "approved") return { ...b, kind: "line", label: p.note === WAITING_NOTE ? "In line" : "Approved, not started", detail: p.note === WAITING_NOTE ? "" : p.note || "Press “Prepare them” to start." };
  if (c && c.status !== "cancelled") {
    const since = [...c.steps].reverse().find((s) => s.event === "started")?.at ?? c.updatedAt;
    const doing = [...c.steps.slice(c.steps.map((s) => s.event).lastIndexOf("started") + 1)].reverse().find((s) => STEP[s.event]);
    switch (c.status) {
      case "queued":
        return { ...b, kind: "line", label: "In line for the employer’s form", detail: c.note };
      case "filling":
        return { ...b, kind: "working", label: "Filling in the employer’s form", detail: doing ? `${STEP[doing.event]}.` : "", since };
      case "approved":
        return { ...b, kind: "line", label: "Filled. In line to be sent", detail: "" };
      case "submitting":
        return { ...b, kind: "working", label: "Sending the application", detail: doing ? `${STEP[doing.event]}.` : "", since };
      case "filled":
        return { ...b, kind: "you", label: c.problem === "questions" || c.partial ? "Waiting for your answer" : "Filled. Waiting for you to approve", detail: c.note || "Not sent yet.", link: { href: "#cloud", text: c.problem === "questions" || c.partial ? "Answer it" : "Check and approve" } };
      case "sent":
        return { ...b, kind: "sent", label: "Applied", detail: c.note };
      case "unconfirmed":
        return { ...b, kind: "check", label: "Submit pressed, not confirmed", detail: c.note };
      case "failed":
        return { ...b, kind: "stopped", label: "Not sent: something went wrong", detail: c.note, retry: true };
      case "needs_you":
        if (NOTHING_TO_DO[c.problem]) return { ...b, kind: "closed", label: NOTHING_TO_DO[c.problem], detail: c.note };
        return { ...b, kind: "stopped", label: c.problem === "rejected" ? "The employer’s site didn’t accept it" : "Stopped: not sent", detail: c.note, retry: canRetry(c) };
    }
  }
  if (p.status === "submitted") return { ...b, kind: "sent", label: "Applied", detail: p.note };
  if (p.status === "needs_you") return { ...b, kind: "you", label: "Waiting for you", detail: p.note, link: { href: `/jobs/${encodeURIComponent(p.jobId)}/apply`, text: "Answer and send" } };
  if (p.status === "failed") return { ...b, kind: "stopped", label: "Not sent: something went wrong", detail: p.note };
  if (p.status !== "ready") return null;
  // Prepared, but Rolearch's server hasn't taken it on.
  if (serverReady(p.applyUrl, accounts)) return { ...b, kind: "unsent", label: "Not sent: ready for Rolearch to fill", detail: "", link: { href: "#cloud", text: "Choose it below" } };
  if (!accounts && serverReady(p.applyUrl, true)) return { ...b, kind: "unsent", label: "Not sent: this site needs an account", detail: "Rolearch hasn’t tried this one. It needs your OK to make accounts on employers’ sites.", link: { href: "#need-accounts", text: "Allow it" } };
  return { ...b, kind: "unsent", label: extensionReady(p.applyUrl) ? "Not sent: use the browser extension" : "Not sent: apply on their site", detail: "Rolearch’s server can’t apply on this site." };
}

const ORDER: Kind[] = ["working", "you", "stopped", "check", "line", "sent", "unsent", "closed"];
const TONE: Record<Kind, string> = { working: "text-ink", line: "text-muted", you: "text-[#2c5585]", stopped: "text-[#b42318]", check: "text-signal-ink", sent: "text-[#1f7a4d]", closed: "text-muted", unsent: "text-muted" };
const ICON = { working: Loader2, line: Clock, you: Hand, stopped: TriangleAlert, check: TriangleAlert, sent: Check, closed: Check, unsent: Clock };
const SHOWN = 8;

const ago = (iso: string, now: number) => {
  const m = Math.floor((now - new Date(iso).getTime()) / 60_000);
  return !iso || !now || m < 0 || m > 180 ? "" : m < 1 ? "just started" : `${m} min so far`;
};

export function ProgressPanel({ picks, cloud, accounts, preparing, pilotOn, onProgress, onRefresh }: { picks: Pick[]; cloud: CloudApply[]; accounts: boolean; preparing: string; pilotOn: boolean; onProgress: () => Promise<boolean>; onRefresh: () => Promise<void> }) {
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [now, setNow] = useState(0);
  const [lost, setLost] = useState(false);
  const byPick = new Map(cloud.map((c) => [c.pickId, c]));
  const items = picks
    .map((p) => itemFor(p, byPick.get(p.id), accounts, preparing))
    .filter((x) => x !== null)
    .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  const count = (...k: Kind[]) => items.filter((x) => k.includes(x.kind)).length;
  const moving = items.some((x) => x.kind === "working") || cloud.some((c) => ["queued", "approved"].includes(c.status)) || picks.some((p) => p.status === "approved" && p.note === WAITING_NOTE);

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

  if (!items.length) return null;

  const retry = async (id: string) => {
    setBusy(id);
    setErr("");
    const r = await queueCloudAction([id]);
    if (!r.ok) setErr(r.message);
    await onRefresh();
    setBusy("");
  };
  const current = items.filter((x) => x.kind === "working");
  const tally: [number, string, Kind][] = [
    [count("sent"), "applied", "sent"],
    [count("working"), "working on now", "working"],
    [count("line"), "in line", "line"],
    [count("you", "check"), "need you", "you"],
    [count("stopped"), "stopped", "stopped"],
    [count("unsent"), "not sent yet", "unsent"],
  ];

  return (
    <section id="progress" aria-labelledby="progress-h" className="scroll-mt-24 rounded-2xl border border-line bg-surface p-5">
      <h2 id="progress-h" className="font-display text-2xl font-semibold">
        Live progress
      </h2>
      <p aria-live="polite" className="mt-1 text-sm text-muted">
        {current.length ? `Now: ${current.map((x) => `${x.title} at ${x.company}`).join("; ")}.` : moving ? "Waiting for a free browser. The next one starts by itself." : "Nothing is running right now."}
        {moving ? " You can close this page." : ""}
        {lost ? " Couldn’t get the latest just now; trying again." : ""}
      </p>
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-sm">
        {tally
          .filter(([n, , k]) => n || k === "sent")
          .map(([n, text, k]) => (
            <li key={text}>
              <strong className={`tabular-nums ${TONE[k]}`}>{n}</strong> {text}
            </li>
          ))}
      </ul>
      {err ? (
        <p role="alert" className="mt-3 rounded-xl bg-[#b42318]/10 px-4 py-3 text-sm text-[#b42318]">
          {err}
        </p>
      ) : null}
      <ul className="mt-4 divide-y divide-line rounded-xl border border-line">
        {(all ? items : items.slice(0, SHOWN)).map((x) => {
          const Icon = ICON[x.kind];
          const time = ago(x.since, now);
          return (
            <li key={x.id} className={`flex gap-3 px-4 py-3 ${x.kind === "working" ? "bg-signal/10" : ""}`}>
              <Icon aria-hidden="true" className={`mt-0.5 size-5 shrink-0 ${TONE[x.kind]} ${x.kind === "working" ? "animate-spin motion-reduce:animate-none" : ""}`} />
              <div className="min-w-0 flex-1 text-sm">
                <p className="text-base font-medium">
                  {x.title} <span className="font-normal text-muted">· {x.company}</span>
                </p>
                <p className={`font-semibold ${TONE[x.kind]}`}>
                  {x.label}
                  {time ? <span className="font-normal text-muted"> · {time}</span> : null}
                </p>
                {x.detail ? <p className="mt-0.5 max-w-[75ch] text-muted">{x.detail}</p> : null}
                <Steps steps={x.steps} />
                <div className="flex flex-wrap items-center gap-x-4">
                  {x.link ? (
                    <a href={x.link.href} className="inline-flex min-h-10 items-center font-semibold text-signal-ink underline">
                      {x.link.text}
                    </a>
                  ) : null}
                  {x.retry ? (
                    <button type="button" onClick={() => retry(x.id)} disabled={busy !== ""} className="inline-flex min-h-10 items-center gap-1.5 font-semibold text-signal-ink underline disabled:opacity-50">
                      {busy === x.id ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <RotateCcw aria-hidden="true" className="size-4" />}
                      Try again
                    </button>
                  ) : null}
                  {x.url && (x.kind === "stopped" || x.kind === "check" || (x.kind === "unsent" && !x.link)) ? (
                    <a href={x.url} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-10 items-center gap-1 underline">
                      Open the application <ArrowUpRight aria-hidden="true" className="size-3.5" />
                    </a>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {items.length > SHOWN ? (
        <button type="button" onClick={() => setAll(!all)} aria-expanded={all} className="mt-2 min-h-10 text-sm font-semibold text-signal-ink underline">
          {all ? "Show fewer" : `Show all ${items.length}`}
        </button>
      ) : null}
    </section>
  );
}

export function Steps({ steps }: { steps: CloudApply["steps"] }) {
  const shown = steps.filter((s) => STEP[s.event]);
  if (!shown.length) return null;
  return (
    <details className="mt-1">
      <summary className="cursor-pointer text-muted">What happened</summary>
      <ol className="mt-2 flex flex-col gap-1">
        {shown.map((s, i) => (
          <li key={i} className="flex gap-3">
            <time dateTime={s.at} suppressHydrationWarning className="w-32 shrink-0 text-muted tabular-nums">
              {new Date(s.at).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
            </time>
            <span>{STEP[s.event]}</span>
          </li>
        ))}
      </ol>
    </details>
  );
}
