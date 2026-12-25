"use client";

import { Check, Copy, Eye, Inbox as InboxIcon, KeyRound, Loader2 } from "lucide-react";
import { useState } from "react";
import type { EmployerAccount, Inbox, InboxMail } from "@/lib/apply-inbox";
import { readMailAction, revealPasswordAction, saveInboxAction } from "./actions";

// The Apply Inbox on /agent (db/076): the member's private address for applications, what employers sent to it, and
// the employer accounts Auto Apply made for them (with their consent), each with its password on request.

const outline = "inline-flex min-h-10 shrink-0 whitespace-nowrap items-center justify-center gap-2 rounded-full border border-ink/25 px-4 text-sm font-medium hover:border-ink disabled:opacity-50";

const KIND: Record<InboxMail["kind"], { label: string; tone: string }> = {
  confirm: { label: "Application received", tone: "bg-[#1f7a4d]/10 text-[#1f7a4d]" },
  reply: { label: "From an employer", tone: "bg-signal/15 text-signal-ink" },
  code: { label: "Code", tone: "bg-ink/5 text-muted" },
  verify: { label: "Email check", tone: "bg-ink/5 text-muted" },
  other: { label: "", tone: "" },
};
const STATUS: Record<EmployerAccount["status"], string> = {
  creating: "Being made",
  verifying: "Checking the email",
  active: "Ready",
  needs_you: "Needs you",
  failed: "Didn’t work",
};

function when(iso: string) {
  const d = new Date(iso);
  const days = (Date.now() - d.getTime()) / 86_400_000;
  return days < 1 ? d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : d.toLocaleDateString([], { month: "short", day: "numeric" });
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        });
      }}
      className={outline}
    >
      {done ? <Check aria-hidden="true" className="size-4" /> : <Copy aria-hidden="true" className="size-4" />}
      {done ? "Copied" : "Copy"}
    </button>
  );
}

function Toggle({ checked, disabled, onChange, title, hint }: { checked: boolean; disabled?: boolean; onChange: (v: boolean) => void; title: string; hint: string }) {
  return (
    <label className="flex items-start gap-3 text-sm">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 size-5 shrink-0 accent-[#0e1f2f]" />
      <span>
        <span className="font-medium">{title}</span>
        <span className="block text-muted text-pretty">{hint}</span>
      </span>
    </label>
  );
}

function Account({ a }: { a: EmployerAccount }) {
  const [pw, setPw] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const show = async () => {
    setBusy(true);
    setErr("");
    const r = await revealPasswordAction(a.id);
    setBusy(false);
    if (r.ok) setPw(r.password);
    else setErr(r.message);
  };
  return (
    <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <p className="truncate font-medium">{a.site.split("/")[0]}</p>
        <p className="truncate text-sm text-muted">
          {a.login} · <span className={a.status === "active" ? "text-[#1f7a4d]" : a.status === "needs_you" || a.status === "failed" ? "text-[#b42318]" : ""}>{STATUS[a.status]}</span>
        </p>
        {a.note && a.status !== "active" ? <p className="mt-0.5 text-xs text-muted text-pretty">{a.note}</p> : null}
        {err ? <p className="mt-0.5 text-xs font-medium text-[#b42318]">{err}</p> : null}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {pw ? (
          <>
            <code className="rounded-lg bg-paper/70 px-2 py-1 text-sm tabular-nums">{pw}</code>
            <CopyButton text={pw} label="Copy password" />
          </>
        ) : (
          <button type="button" onClick={show} disabled={busy} className={outline}>
            {busy ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Eye aria-hidden="true" className="size-4" />}
            Show password
          </button>
        )}
      </div>
    </li>
  );
}

export function InboxPanel({ inbox, onRefresh }: { inbox: Inbox; onRefresh: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [read, setRead] = useState<Set<string>>(new Set());
  const [allMail, setAllMail] = useState(false);

  const save = async (s: { useForApplications?: boolean; accounts?: boolean; notify?: boolean }) => {
    setBusy(true);
    setError("");
    const r = await saveInboxAction(s);
    setBusy(false);
    if (!r.ok) return setError(r.message);
    await onRefresh();
  };
  const openMail = (m: InboxMail) => {
    setOpen(open === m.id ? null : m.id);
    if (!m.readAt && !read.has(m.id)) {
      setRead(new Set(read).add(m.id));
      void readMailAction(m.id);
    }
  };
  // Codes and email checks are mostly for Auto Apply; the member sees employers' messages first, and the last day's codes,
  // which an employer's own page may ask them for.
  const [dayAgo] = useState(() => Date.now() - 86_400_000);
  const mail = allMail ? inbox.mail : inbox.mail.filter((m) => m.kind !== "verify" && (m.kind !== "code" || Date.parse(m.receivedAt) > dayAgo));
  const hidden = inbox.mail.length - mail.length;

  return (
    <section id="inbox" className="rounded-2xl border border-line bg-surface p-5 sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="max-w-[66ch]">
          <p className="flex items-center gap-2 font-semibold">
            <InboxIcon aria-hidden="true" className="size-4" />
            Your Apply Inbox
          </p>
          <p className="mt-1 text-sm text-muted text-pretty">
            Employers see this private address instead of your personal email. Their replies, interview invites and confirmations arrive here. Codes and email checks from job sites are read by Auto Apply, so you never handle them.
          </p>
        </div>
        <div className="shrink-0 rounded-xl bg-paper/60 px-3 py-2 text-sm">
          <span className="text-muted">Confirmed applications</span>
          <span className="ml-2 text-lg font-semibold tabular-nums">{inbox.confirmed}</span>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <code className="rounded-xl border border-line bg-paper/50 px-3 py-2 text-[0.95rem] break-all">{inbox.address}</code>
        <CopyButton text={inbox.address} label="Copy your Apply Inbox address" />
      </div>

      <details className="mt-3 text-sm">
        <summary className="cursor-pointer font-medium">Use your own Gmail as well</summary>
        <div className="mt-2 max-w-[66ch] text-muted">
          <p>Already applying with your Gmail address? Forward employers’ emails here and Rolearch tracks those replies too. It never gets access to your Gmail: you choose what is forwarded, and you can stop it in Gmail at any time.</p>
          <ol className="mt-2 list-decimal space-y-1 ps-5">
            <li>In Gmail on a computer, open Settings, See all settings, then Forwarding and POP/IMAP.</li>
            <li>Choose “Add a forwarding address” and paste the address above.</li>
            <li>Gmail sends a code. Find it below under “Show codes and email checks”, and type it into Gmail.</li>
            <li>Make a filter for the emails you want here (for example, from “myworkday.com”) and choose “Forward it to” this address.</li>
          </ol>
        </div>
      </details>

      <div className="mt-5 grid gap-4">
        <Toggle
          checked={inbox.useForApplications}
          disabled={busy}
          onChange={(v) => save({ useForApplications: v, ...(v ? {} : { accounts: false }) })}
          title="Put this address on my applications"
          hint="On your applications, resume and cover letters, instead of your account email."
        />
        <Toggle
          checked={inbox.accounts}
          disabled={busy || !inbox.useForApplications}
          onChange={(v) => save({ accounts: v })}
          title="Let Auto Apply make employer accounts for me"
          hint="Workday and many employers’ sites ask for an account before you can apply. Auto Apply makes it with this address and a strong password, accepts the site’s account terms for you, checks the email itself, signs in and goes through the pages, which the site keeps as a draft. Each account and its password is listed below. Sites that ask for a robot check are left to you."
        />
        <Toggle checked={inbox.notify} disabled={busy} onChange={(v) => save({ notify: v })} title="Email me when an employer writes" hint="To your account email: interviews, questions and decisions. Not codes or receipts." />
      </div>
      {error ? (
        <p role="alert" className="mt-3 text-sm font-medium text-[#b42318]">
          {error}
        </p>
      ) : null}

      <div className="mt-6">
        <div className="flex items-center justify-between gap-3">
          <h3 className="font-semibold">Messages</h3>
          {hidden > 0 || allMail ? (
            <button type="button" onClick={() => setAllMail(!allMail)} className="text-sm font-medium text-signal-ink underline">
              {allMail ? "Hide codes and email checks" : `Show codes and email checks (${hidden})`}
            </button>
          ) : null}
        </div>
        {mail.length ? (
          <ul className="mt-2 divide-y divide-line">
            {mail.map((m) => {
              const unread = !m.readAt && !read.has(m.id);
              const k = KIND[m.kind];
              return (
                <li key={m.id}>
                  <button type="button" onClick={() => openMail(m)} aria-expanded={open === m.id} className="flex min-h-12 w-full items-center gap-3 py-2 text-left">
                    <span className={`w-28 shrink-0 truncate text-sm sm:w-40 ${unread ? "font-semibold" : "text-muted"}`}>{m.fromName || m.from}</span>
                    <span className={`min-w-0 flex-1 truncate text-sm ${unread ? "font-semibold" : ""}`}>{m.subject || "(no subject)"}</span>
                    {k.label ? <span className={`hidden shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold sm:inline ${k.tone}`}>{k.label}</span> : null}
                    <span className="w-16 shrink-0 text-right text-xs text-muted tabular-nums">{when(m.receivedAt)}</span>
                  </button>
                  {open === m.id ? (
                    <div className="mb-3 rounded-xl bg-paper/60 p-4 text-sm">
                      <p className="text-muted">
                        From {m.fromName ? `${m.fromName} <${m.from}>` : m.from}
                      </p>
                      <p className="mt-3 whitespace-pre-wrap break-words">{m.body || "(empty message)"}</p>
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-2 text-sm text-muted">Nothing yet. Employers’ replies will show up here.</p>
        )}
      </div>

      {inbox.employerAccounts.length ? (
        <div className="mt-6">
          <h3 className="flex items-center gap-2 font-semibold">
            <KeyRound aria-hidden="true" className="size-4" />
            Your employer accounts
          </h3>
          <p className="mt-1 text-sm text-muted text-pretty">Made for you by Auto Apply. They’re yours: sign in any time with these details to check an application.</p>
          <ul className="mt-1 divide-y divide-line">
            {inbox.employerAccounts.map((a) => (
              <Account key={a.id} a={a} />
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
