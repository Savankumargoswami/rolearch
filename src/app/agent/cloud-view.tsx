"use client";

import { ArrowUpRight, Check, Cloud, Loader2, Send, Undo2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { Pick } from "@/lib/agent";
import type { CloudAnswer, CloudApply } from "@/lib/cloud-apply";
import { serverReady } from "@/lib/cloud-hosts";
import { approveCloudAction, cancelCloudAction, queueCloudAction, saveCloudAnswersAction } from "./actions";

// Cloud apply on /agent (db/075): choose prepared applications for Rolearch's server to fill, then check each filled
// one (a picture of the form and every answer, which the member can change) and approve it. Only approved ones are sent.

const primary = "inline-flex min-h-11 shrink-0 whitespace-nowrap items-center justify-center gap-2 rounded-full bg-ink px-5 font-medium text-paper hover:bg-ink-hover disabled:opacity-50";
const outline = "inline-flex min-h-11 shrink-0 whitespace-nowrap items-center justify-center gap-2 rounded-full border border-ink/25 px-5 font-medium hover:border-ink disabled:opacity-50";
const field = "w-full rounded-xl border border-line bg-paper/40 px-3 py-2 text-[0.95rem]";
const ACTIVE: CloudApply["status"][] = ["queued", "filling", "approved", "submitting"];
const AGAIN: CloudApply["status"][] = ["failed", "cancelled"]; // "needs_you" ones need the member (sign-in, robot check): the extension, not another try
const answered = (a: CloudAnswer) => (a.kind === "multi" ? a.values.length > 0 : a.value.trim() !== "");
const missingOf = (answers: CloudAnswer[]) => answers.filter((a) => a.required && !answered(a)).length;

export function CloudPanel({ picks, cloud, accounts, onRefresh }: { picks: Pick[]; cloud: CloudApply[]; accounts: boolean; onRefresh: () => Promise<void> }) {
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const byPick = new Map(cloud.map((c) => [c.pickId, c]));
  const canFill = picks.filter((p) => p.status === "ready" && serverReady(p.applyUrl, accounts) && (!byPick.has(p.id) || AGAIN.includes(byPick.get(p.id)!.status)));
  const working = cloud.some((c) => ACTIVE.includes(c.status));
  const waiting = cloud.filter((c) => c.status === "filled");
  const clean = waiting.filter((c) => !c.partial && !missingOf(c.answers));
  const done = cloud.filter((c) => !ACTIVE.includes(c.status) && c.status !== "filled" && c.status !== "cancelled");

  // While the server works, look again every 20 seconds.
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => void onRefresh(), 20_000);
    return () => clearInterval(t);
  }, [working, onRefresh]);

  if (!canFill.length && !cloud.length) return null;

  const fill = async (ids: string[]) => {
    if (!ids.length) return;
    setBusy("fill");
    setMsg(null);
    const r = await queueCloudAction(ids);
    if (r.ok) {
      setMsg({ ok: true, text: r.queued ? `Rolearch is filling ${r.queued} ${r.queued === 1 ? "application" : "applications"}. You’ll get an email when ${r.queued === 1 ? "it’s" : "they’re"} ready to check. Nothing is sent until you approve.` : "Those are already being filled." });
      setChosen(new Set());
      await onRefresh();
    } else setMsg({ ok: false, text: r.message });
    setBusy("");
  };
  const approve = async (ids: string[]) => {
    setBusy("approve");
    setMsg(null);
    const r = await approveCloudAction(ids);
    if (r.ok) {
      setMsg({ ok: true, text: `${r.approved ? `Sending ${r.approved} ${r.approved === 1 ? "application" : "applications"} now.` : ""}${r.waiting ? ` ${r.waiting} still ${r.waiting === 1 ? "needs" : "need"} your answers first.` : ""}`.trim() });
      await onRefresh();
    } else setMsg({ ok: false, text: r.message });
    setBusy("");
  };

  return (
    <section id="cloud" aria-labelledby="cloud-h" className="scroll-mt-24 rounded-2xl border border-line bg-surface p-5">
      <h2 id="cloud-h" className="flex items-center gap-2 font-display text-2xl font-semibold">
        <Cloud aria-hidden="true" className="size-5" />
        Let Rolearch fill them
      </h2>
      <p className="mt-1 max-w-[70ch] text-sm text-muted">
        Rolearch fills the employer’s form on its own server while you’re away, then emails you. You check every answer, change anything, and approve. Only what you approve is sent. {accounts
          ? "Several browsers work at once, one application each. If a site asks for a robot check or turns Rolearch away, that one comes back to you."
          : "Works for Greenhouse, Lever, Ashby and similar forms. For Workday and employers’ own sites, turn on “Let Auto Apply make employer accounts for me” in Your Apply Inbox, or use the browser extension."}
      </p>

      {msg ? (
        <p role="status" className={`mt-3 rounded-xl px-4 py-3 text-sm ${msg.ok ? "bg-[#1f7a4d]/10 text-[#1f7a4d]" : "bg-[#b42318]/10 text-[#b42318]"}`}>
          {msg.text}
        </p>
      ) : null}

      {canFill.length ? (
        <div className="mt-4">
          <ul className="divide-y divide-line rounded-xl border border-line">
            {canFill.map((p) => (
              <li key={p.id} className="flex items-center gap-3 px-4 py-3">
                <input
                  type="checkbox"
                  checked={chosen.has(p.id)}
                  onChange={() =>
                    setChosen((s) => {
                      const n = new Set(s);
                      if (n.has(p.id)) n.delete(p.id);
                      else n.add(p.id);
                      return n;
                    })
                  }
                  aria-label={`Fill ${p.title} at ${p.company}`}
                  className="size-5 accent-[#0e1f2f]"
                />
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{p.title}</span> <span className="text-muted">· {p.company}</span>
                  {byPick.get(p.id) ? <span className="ms-2 text-xs text-muted">(try again)</span> : null}
                </span>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" onClick={() => fill([...chosen])} disabled={busy !== "" || !chosen.size} className={`${primary} bg-signal text-ink hover:bg-[#ebb877]`}>
              {busy === "fill" ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Cloud aria-hidden="true" className="size-4" />}
              Fill {chosen.size || ""} for me
            </button>
            {canFill.length > 1 ? (
              <button type="button" onClick={() => fill(canFill.map((p) => p.id))} disabled={busy !== ""} className={outline}>
                Fill all {canFill.length}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {working ? (
        <p className="mt-4 flex items-center gap-2 text-sm">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          {cloud.filter((c) => c.status === "queued" || c.status === "filling").length ? `Filling ${cloud.filter((c) => c.status === "queued" || c.status === "filling").length}… a few minutes each. You can close this page.` : ""}{" "}
          {cloud.filter((c) => c.status === "approved" || c.status === "submitting").length ? `Sending ${cloud.filter((c) => c.status === "approved" || c.status === "submitting").length}…` : ""}
        </p>
      ) : null}

      {waiting.length ? (
        <div className="mt-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h3 className="font-semibold">
              Waiting for your approval <span className="font-normal text-muted">({waiting.length})</span>
            </h3>
            {clean.length > 1 ? (
              <button type="button" onClick={() => approve(clean.map((c) => c.id))} disabled={busy !== ""} className={primary}>
                {busy === "approve" ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Send aria-hidden="true" className="size-4" />}
                Approve & send all {clean.length}
              </button>
            ) : null}
          </div>
          <ul className="mt-3 flex flex-col gap-4">
            {waiting.map((c) => (
              <CloudItem key={c.id} item={c} busy={busy !== ""} onApprove={() => approve([c.id])} onChange={onRefresh} />
            ))}
          </ul>
        </div>
      ) : null}

      {done.length ? (
        <div className="mt-6">
          <h3 className="font-semibold">Done</h3>
          <ul className="mt-2 divide-y divide-line rounded-xl border border-line">
            {done.map((c) => (
              <li key={c.id} className="px-4 py-3 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium">
                    {c.title} <span className="font-normal text-muted">· {c.company}</span>
                  </span>
                  {c.status === "needs_you" && NOTHING_TO_DO[c.problem] ? <span className="font-semibold text-muted">{NOTHING_TO_DO[c.problem]}</span> : <StatusTag status={c.status} />}
                </div>
                {c.note ? <p className="mt-1 text-muted">{c.note}</p> : null}
                <Steps steps={NOTHING_TO_DO[c.problem] ? c.steps.filter((s) => s.event !== "needs_you") : c.steps} />
                {(c.status === "needs_you" && !NOTHING_TO_DO[c.problem]) || c.status === "failed" || c.status === "unconfirmed" ? <ApplyLink pick={picks.find((p) => p.id === c.pickId)} /> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}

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
  retry: "Something broke, so it tried again later",
  pressed: "Pressed the employer’s Submit button",
  duplicate_stopped: "Stopped: already sent before",
  sent: "The employer confirmed it",
  unconfirmed: "The employer’s page didn’t confirm it",
  needs_you: "Handed it to you",
};
function Steps({ steps }: { steps: CloudApply["steps"] }) {
  const shown = steps.filter((s) => STEP[s.event]);
  if (!shown.length) return null;
  return (
    <details className="mt-1 text-sm">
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

function StatusTag({ status }: { status: CloudApply["status"] }) {
  const label: Partial<Record<CloudApply["status"], [string, string]>> = {
    sent: ["Sent", "text-[#1f7a4d]"],
    unconfirmed: ["Pressed Submit: check your email", "text-signal-ink"],
    needs_you: ["Needs you", "text-[#2c5585]"],
    failed: ["Didn’t work", "text-[#b42318]"],
  };
  const [text, tone] = label[status] ?? [status, "text-muted"];
  return <span className={`font-semibold ${tone}`}>{text}</span>;
}

function ApplyLink({ pick }: { pick?: Pick }) {
  if (!pick?.applyUrl) return null;
  return (
    <a href={pick.applyUrl} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 font-semibold text-signal-ink underline">
      Open the application <ArrowUpRight aria-hidden="true" className="size-3.5" />
    </a>
  );
}

/** Sites where the pages were saved as a draft on the way (an account, or more than one page). */
const accounts = (c: CloudApply) => c.steps.some((s) => s.event === "last_page" || s.event === "account_made" || s.event === "sign_in");

function CloudItem({ item, busy, onApprove, onChange }: { item: CloudApply; busy: boolean; onApprove: () => void; onChange: () => Promise<void> }) {
  const [answers, setAnswers] = useState(item.answers);
  const [dirty, setDirty] = useState<Set<number>>(new Set());
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const missing = missingOf(answers);
  const ai = answers.filter((a) => a.by === "ai").length;

  const set = (i: number, patch: Partial<CloudAnswer>) => {
    setAnswers((xs) => xs.map((a, j) => (j === i ? { ...a, ...patch } : a)));
    setDirty((d) => new Set(d).add(i));
  };
  const save = async () => {
    setSaving(true);
    setErr("");
    const r = await saveCloudAnswersAction(
      item.id,
      [...dirty].map((i) => ({ index: i, value: answers[i].value, values: answers[i].values })),
    );
    if (r.ok) {
      setAnswers(r.answers);
      setDirty(new Set());
      if (r.goesOn) await onChange(); // it goes back to being filled
    } else setErr(r.message);
    setSaving(false);
  };
  const takeBack = async () => {
    setSaving(true);
    const r = await cancelCloudAction(item.id);
    if (!r.ok) setErr(r.message);
    await onChange();
    setSaving(false);
  };

  return (
    <li className="rounded-xl border border-line bg-paper/40 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-semibold">
          {item.title} <span className="font-normal text-muted">· {item.company}</span>
        </p>
        <p className="text-sm text-muted">{missing ? <span className="font-semibold text-[#2c5585]">{missing === 1 ? "1 question needs you" : `${missing} questions need you`}</span> : "Filled, not sent"}</p>
      </div>

      <div className="mt-3 flex flex-col gap-4 sm:flex-row">
        {item.shots[0] ? (
          <a href={item.shots[0]} target="_blank" rel="noopener noreferrer" className="block shrink-0 sm:w-56" title="Open the filled form">
            {/* eslint-disable-next-line @next/next/no-img-element -- a short-lived private link, not an optimizable asset */}
            <img src={item.shots[0]} alt={`The filled application form for ${item.title}`} className="h-56 w-full rounded-lg object-cover object-top outline outline-1 -outline-offset-1 outline-black/10" />
            <span className="mt-1 block text-xs text-muted underline">See the whole form</span>
            <span className="mt-1 block text-xs text-muted">{accounts(item) ? "Not sent. This employer’s site keeps it as a draft until you approve it." : "Nothing has reached the employer yet, so the form may say your files didn’t upload. They go with the application when you approve it."}</span>
          </a>
        ) : null}
        <div className="min-w-0 flex-1 text-sm">
          {item.filled.length ? (
            <p className="text-muted">
              <strong className="text-ink">From your details:</strong> {item.filled.slice(0, 12).join(", ")}
              {item.filled.length > 12 ? ` and ${item.filled.length - 12} more` : ""}
            </p>
          ) : null}
          {answers.length ? (
            <details className="mt-2" open={missing > 0}>
              <summary className="cursor-pointer font-medium">
                {answers.length} {answers.length === 1 ? "question" : "questions"}
                {ai ? ` (${ai} answered by Rolearch from your resume)` : ""}: check or change
              </summary>
              <ol className="mt-3 flex flex-col gap-3">
                {answers.map((a, i) => (
                  <li key={i}>
                    <label className="block">
                      <span className={`block font-medium ${a.required && !answered(a) ? "text-[#2c5585]" : ""}`}>
                        {a.label}
                        {a.required ? " *" : ""}
                      </span>
                      <Answer a={a} onChange={(patch) => set(i, patch)} />
                    </label>
                  </li>
                ))}
              </ol>
            </details>
          ) : null}
          {err ? <p className="mt-2 text-[#b42318]">{err}</p> : null}
          <div className="mt-3 flex flex-wrap gap-2">
            {dirty.size ? (
              <button type="button" onClick={save} disabled={saving} className={outline}>
                {saving ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Check aria-hidden="true" className="size-4" />}
                {item.partial && !missing ? "Save and carry on" : "Save my answers"}
              </button>
            ) : item.partial ? null : (
              <button type="button" onClick={onApprove} disabled={busy || saving || missing > 0} className={primary}>
                <Send aria-hidden="true" className="size-4" />
                Approve & send
              </button>
            )}
            <button type="button" onClick={takeBack} disabled={busy || saving} className={outline}>
              <Undo2 aria-hidden="true" className="size-4" />
              Don’t send
            </button>
          </div>
          <Steps steps={item.steps} />
        </div>
      </div>
    </li>
  );
}

function Answer({ a, onChange }: { a: CloudAnswer; onChange: (patch: Partial<CloudAnswer>) => void }) {
  if (a.kind === "choice" && a.options.length)
    return (
      <select value={a.value} onChange={(e) => onChange({ value: e.target.value })} className={`${field} mt-1 h-11`}>
        <option value="">Choose…</option>
        {a.options.map((o) => (
          <option key={o} value={o}>
            {o}
          </option>
        ))}
      </select>
    );
  if (a.kind === "multi")
    return (
      <span className="mt-1 flex flex-col gap-1">
        {a.options.map((o) => (
          <span key={o} className="flex items-center gap-2">
            <input type="checkbox" checked={a.values.includes(o)} onChange={(e) => onChange({ values: e.target.checked ? [...a.values, o] : a.values.filter((v) => v !== o) })} className="size-4 accent-[#0e1f2f]" />
            {o}
          </span>
        ))}
      </span>
    );
  if (a.kind === "long") return <textarea value={a.value} onChange={(e) => onChange({ value: e.target.value })} rows={4} className={`${field} mt-1`} />;
  return <input value={a.value} onChange={(e) => onChange({ value: e.target.value })} className={`${field} mt-1 h-11`} />;
}
