"use client";

import { Loader2, Plane } from "lucide-react";
import { useState } from "react";
import type { Autopilot } from "@/lib/agent";
import type { PilotStatus } from "@/lib/autopilot";
import { saveAutopilotAction } from "./actions";

const primary = "inline-flex min-h-11 shrink-0 whitespace-nowrap items-center justify-center gap-2 rounded-full bg-ink px-5 font-medium text-paper hover:bg-ink-hover disabled:opacity-50";
const outline = "inline-flex min-h-11 shrink-0 whitespace-nowrap items-center justify-center gap-2 rounded-full border border-ink/25 px-5 font-medium hover:border-ink disabled:opacity-50";
const select = "h-11 w-full rounded-xl border border-line bg-paper/40 px-3 text-[0.95rem]";

/** Autopilot settings and today's progress (lib/autopilot.ts). */
export function PilotPanel({ pilot, status, accounts, onSaved }: { pilot: Autopilot; status: PilotStatus | null; accounts: boolean; onSaved: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState(false);

  const save = async (form: FormData | null, on: boolean) => {
    setBusy(true);
    setError("");
    const r = await saveAutopilotAction({
      on,
      tiers: (form?.get("tiers") ?? pilot.tiers) === "strong" ? "strong" : "both",
      perDay: Number(form?.get("perDay") ?? pilot.perDay) as Autopilot["perDay"],
      every: Number(form?.get("every") ?? pilot.every) as Autopilot["every"],
      workday: form ? form.get("workday") === "on" : pilot.workday,
      autoSend: form ? form.get("autoSend") === "on" : pilot.autoSend,
      tz: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setOpen(false);
    onSaved();
  };

  const settings = (
    <form action={(f) => save(f, true)} className="mt-4 grid gap-4 sm:grid-cols-3">
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">Which jobs</span>
        <select name="tiers" defaultValue={pilot.tiers} className={select}>
          <option value="both">Strong matches and 50-50s</option>
          <option value="strong">Strong matches only</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">How many</span>
        <select name="perDay" defaultValue={String(pilot.perDay)} className={select}>
          <option value="0">Spread my plan over the month</option>
          <option value="5">Up to 5 a day</option>
          <option value="10">Up to 10 a day</option>
          <option value="20">Up to 20 a day</option>
        </select>
      </label>
      <label className="flex flex-col gap-1 text-sm">
        <span className="font-medium">{pilot.autoSend ? "Tell me what’s waiting" : "Ask me to approve"}</span>
        <select name="every" defaultValue={String(pilot.every)} className={select}>
          <option value="1">Every hour</option>
          <option value="2">Every 2 hours</option>
          <option value="3">Every 3 hours</option>
          <option value="6">Every 6 hours</option>
        </select>
      </label>
      <label className="flex items-start gap-3 text-sm sm:col-span-3">
        <input type="checkbox" name="autoSend" defaultChecked={pilot.autoSend} className="mt-0.5 size-5 accent-[#0e1f2f]" />
        <span>
          <span className="font-medium">Send them for me automatically</span>
          <span className="block text-muted">
            Auto Apply sends each finished application by itself, up to the number a day you chose above, without waiting for your approval. It counts an application only when the employer confirms it.
            {accounts ? " Workday and employers’ own sites are included: it signs in with the employer accounts it makes for you." : " To include Workday and employers’ own sites, also turn on “Let Auto Apply make employer accounts for me” in Your Apply Inbox below."} You can turn this off at any time.
          </span>
        </span>
      </label>
      <label className="flex items-start gap-3 text-sm sm:col-span-3">
        <input type="checkbox" name="workday" defaultChecked={pilot.workday} className="mt-0.5 size-5 accent-[#0e1f2f]" />
        <span>
          <span className="font-medium">Also prepare jobs on other sites</span>
          <span className="block text-muted">{accounts ? "Some sites ask for a robot check or turn Rolearch’s server away, and only you can finish those." : "Workday, Oracle and most company sites need an account, so Rolearch’s server leaves them to you unless you let it make employer accounts (in Your Apply Inbox)."} It tailors your resume and writes the cover letter; you open each one on your computer and the extension fills every page. About a minute each.</span>
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-2 sm:col-span-3">
        <button type="submit" disabled={busy} className={primary}>
          {busy ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Plane aria-hidden="true" className="size-4" />}
          {pilot.on ? "Save" : "Turn it on"}
        </button>
        {pilot.on ? (
          <button type="button" onClick={() => setOpen(false)} className={outline}>
            Cancel
          </button>
        ) : null}
        <span className="text-xs text-muted">No messages between 10 pm and 8 am your time.</span>
      </div>
    </form>
  );

  return (
    <section id="autopilot" className={`rounded-2xl border p-5 sm:p-6 ${pilot.on ? "border-ink bg-surface" : "border-line bg-surface"}`}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="max-w-[66ch]">
          <p className="flex items-center gap-2 font-semibold">
            <Plane aria-hidden="true" className="size-4" />
            Pick and fill jobs for me
            <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${pilot.on ? "bg-[#1f7a4d]/10 text-[#1f7a4d]" : "bg-ink/5 text-muted"}`}>{pilot.on ? "On" : "Off"}</span>
          </p>
          {pilot.on ? (
            <p className="mt-1 text-sm text-muted">
              Auto Apply is picking {pilot.tiers === "strong" ? "strong matches" : "strong matches and 50-50s"}, tailoring your resume, writing cover letters and filling the applications in the background. You don’t need to keep this page open.{" "}
              {pilot.autoSend
                ? `It sends finished applications by itself, up to ${status?.target ?? "your number"} a day, and counts the ones employers confirm in Your Apply Inbox.`
                : `${pilot.every === 1 ? "Every hour" : `Every ${pilot.every} hours`}, if something new is ready, you get an email and a phone alert: check it and approve. Nothing is sent until you do.`}
            </p>
          ) : (
            <p className="mt-1 text-sm text-muted">
              Let Auto Apply work while you’re away. It picks your best matches, tailors your resume, writes the cover letter and fills each application on Rolearch’s server. Every few hours you get one message: check what’s ready and
              approve it all with one click. Nothing is sent until you do.
            </p>
          )}
        </div>
        {pilot.on && !open ? (
          <div className="flex shrink-0 gap-2">
            <button type="button" onClick={() => setOpen(true)} className={outline}>
              Settings
            </button>
            <button type="button" onClick={() => save(null, false)} disabled={busy} className={outline}>
              {busy ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : null}
              Turn off
            </button>
          </div>
        ) : null}
      </div>

      {pilot.on && status ? (
        <dl className="mt-4 grid grid-cols-3 gap-3 text-sm">
          <div className="rounded-xl bg-paper/60 p-3">
            <dt className="text-muted">Started today</dt>
            <dd className="mt-0.5 text-lg font-semibold tabular-nums">
              {Math.min(status.startedToday, status.target)} <span className="text-sm font-normal text-muted">of {status.target}</span>
            </dd>
          </div>
          <div className="rounded-xl bg-paper/60 p-3">
            <dt className="text-muted">Being prepared</dt>
            <dd className="mt-0.5 text-lg font-semibold tabular-nums">{status.working}</dd>
          </div>
          <div className="rounded-xl bg-paper/60 p-3">
            <dt className="text-muted">Left this month</dt>
            <dd className="mt-0.5 text-lg font-semibold tabular-nums">{status.monthLeft < 0 ? "No limit" : status.monthLeft}</dd>
          </div>
        </dl>
      ) : null}

      {pilot.on && status?.extensionReady ? (
        <p className="mt-3 text-sm">
          <a href="#results" className="font-semibold text-signal-ink underline">
            {status.extensionReady} {status.extensionReady === 1 ? "application is" : "applications are"} ready for you to send
          </a>{" "}
          <span className="text-muted">with the extension, on your computer.</span>
        </p>
      ) : null}

      {!pilot.on || open ? settings : null}
      {!pilot.on || open ? (
        <p className="mt-3 text-xs text-muted">
          It takes jobs posted on Rolearch (sent only if “Send applications to jobs posted on Rolearch for me” is ticked in your details), employer forms Rolearch can fill from its server and, if you tick the box, jobs on other sites for you to send with the extension. Chat-style applications that
          confirm by text message stay in your list for you.
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-3 text-sm font-medium text-[#b42318]">
          {error}
        </p>
      ) : null}
    </section>
  );
}
