"use client";

import { Check, Loader2, Send, Undo2 } from "lucide-react";
import { useState } from "react";
import type { CloudAnswer, CloudApply } from "@/lib/cloud-apply";
import { cancelCloudAction, saveCloudAnswersAction } from "./actions";

// One filled application on /agent (db/075): a picture of the employer's form and every answer, which the member can change,
// then approve. Only approved ones are sent.

const primary = "inline-flex min-h-11 shrink-0 whitespace-nowrap items-center justify-center gap-2 rounded-full bg-ink px-5 font-medium text-paper hover:bg-ink-hover disabled:opacity-50";
const outline = "inline-flex min-h-11 shrink-0 whitespace-nowrap items-center justify-center gap-2 rounded-full border border-ink/25 px-5 font-medium hover:border-ink disabled:opacity-50";
const field = "w-full rounded-xl border border-line bg-paper/40 px-3 py-2 text-[0.95rem]";
const answered = (a: CloudAnswer) => (a.kind === "multi" ? a.values.length > 0 : a.value.trim() !== "");
const shorten = (s: string) => (s.length > 90 ? `${s.slice(0, 88).trimEnd()}…` : s);
export const missingOf = (answers: CloudAnswer[]) => answers.filter((a) => a.required && !answered(a));

/** Sites where the pages were saved as a draft on the way (an account, or more than one page). */
const accounts = (c: CloudApply) => c.steps.some((s) => s.event === "last_page" || s.event === "account_made" || s.event === "sign_in");

export function CloudItem({ item, url, busy, onApprove, onChange }: { item: CloudApply; url: string; busy: boolean; onApprove: () => void; onChange: () => Promise<void> }) {
  const [answers, setAnswers] = useState(item.answers);
  const [dirty, setDirty] = useState<Set<number>>(new Set());
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState("");
  const [saved, setSaved] = useState(false);
  const missing = missingOf(answers).length;
  // What needed the member when this opened comes first, and stays in place while they type.
  const [first] = useState(() => new Set(item.answers.flatMap((a, i) => (a.required && !answered(a) ? [i] : []))));
  const rest = answers.map((_, i) => i).filter((i) => !first.has(i));
  const ai = answers.filter((a) => a.by === "ai").length;

  const set = (i: number, patch: Partial<CloudAnswer>) => {
    setAnswers((xs) => xs.map((a, j) => (j === i ? { ...a, ...patch } : a)));
    setDirty((d) => new Set(d).add(i));
    setSaved(false);
  };
  const save = async (send = false) => {
    setSaving(true);
    setErr("");
    const r = await saveCloudAnswersAction(
      item.id,
      [...dirty].map((i) => ({ index: i, value: answers[i].value, values: answers[i].values })),
    );
    if (r.ok) {
      setAnswers(r.answers);
      setDirty(new Set());
      setSaved(true);
      if (send && !missingOf(r.answers).length) onApprove();
      else if (r.goesOn) await onChange(); // it goes back to being filled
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

  const question = (i: number) => {
    const a = answers[i];
    const empty = a.required && !answered(a);
    if (a.kind === "agree")
      return (
        <li key={i}>
          <label className="flex items-start gap-3">
            <input type="checkbox" checked={a.value === "yes"} onChange={(e) => set(i, { value: e.target.checked ? "yes" : "" })} className="mt-0.5 size-5 shrink-0 accent-[#0e1f2f]" />
            <span className={empty ? "text-[#2c5585]" : ""}>
              {a.label}
              {a.required ? " *" : ""}
            </span>
          </label>
        </li>
      );
    return (
      <li key={i}>
        <label className="block">
          <span className={`block font-medium ${empty ? "text-[#2c5585]" : ""}`}>
            {a.label}
            {a.required ? " *" : ""}
          </span>
          <Answer a={a} onChange={(patch) => set(i, patch)} />
        </label>
      </li>
    );
  };

  return (
    <div className="mb-5">
      <div className="flex flex-col gap-4 sm:flex-row">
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
          {first.size ? (
            <div className="mt-3 rounded-xl border border-[#2c5585]/40 bg-[#2c5585]/5 p-4">
              <p className="font-semibold text-[#2c5585]">{first.size === 1 ? "Only you can answer this one" : `Only you can answer these ${first.size}`}</p>
              <ol className="mt-2 flex flex-col gap-3">{[...first].map(question)}</ol>
              {url && answers.some((a) => a.kind === "agree") ? (
                <a href={url} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex min-h-10 items-center underline">
                  Read it on the employer’s form
                </a>
              ) : null}
            </div>
          ) : null}
          {rest.length ? (
            <details className="mt-2">
              <summary className="cursor-pointer font-medium">
                {rest.length} {first.size ? "other " : ""}{rest.length === 1 ? "question" : "questions"}
                {ai ? ` (${ai} answered by Rolearch from your resume)` : ""}: check or change
              </summary>
              <ol className="mt-3 flex flex-col gap-3">{rest.map(question)}</ol>
            </details>
          ) : null}
          {err ? <p className="mt-2 text-[#b42318]">{err}</p> : null}
          {missing ? (
            <p role="status" className="mt-3 font-medium text-[#2c5585]">
              {saved ? "Saved, but not sent. " : "Not sent. "}
              {missing === 1 ? "1 question still needs your answer" : `${missing} questions still need your answer`}: “{shorten(answers.find((a) => a.required && !answered(a))?.label ?? "")}”
            </p>
          ) : saved && !dirty.size && !item.partial ? (
            <p role="status" className="mt-3 font-medium">Saved. Press “Approve & send” to send it.</p>
          ) : null}
          <div className="mt-3 flex flex-wrap gap-2">
            {dirty.size && !missing && !item.partial ? (
              <button type="button" onClick={() => save(true)} disabled={busy || saving} className={primary}>
                {saving ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Send aria-hidden="true" className="size-4" />}
                Save and send
              </button>
            ) : null}
            {dirty.size ? (
              <button type="button" onClick={() => save()} disabled={busy || saving} className={outline}>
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
        </div>
      </div>
    </div>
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
