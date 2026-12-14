"use client";

import { ShimmerText } from "@/components/micro";
import { resumeText } from "@/lib/ats";
import { ApplicationChecklist } from "./application-checklist";
import { applyChoices, evidenceProblem, replaceText, sectionLabel, unsupported, withEvidence, workEvidence, type SkillEvidence } from "@/lib/tailor-evidence";
import { mentions } from "@/lib/skills";
import { FitReportView } from "./fit-report";
import { TrackApplication } from "./track-application";
import { RecruiterReview } from "./recruiter-review";
import { AgentDock, AgentStatus, useAgentTask } from "./ai-agent";
import { CircleAlert, CircleHelp, Check, Download, FileText, FileUp, Loader2, Lock, Save, ScanSearch, ShieldCheck, Sparkles, UserRound, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { coverLetter, checkProfile, checkUpload, downloadResume, optimizeForJob, rewriteEdit, saveVersion, type AtsTarget, type Checked, type OptimizedResult } from "@/app/ats/actions";
import { saveProfile } from "@/app/account/profile/actions";
import { ShareScore } from "@/components/share-score";
import { t, type MessageKey } from "@/i18n";
import type { AtsCheck, AtsKeyword, AtsPartId, AtsReport } from "@/lib/ats";
import { toProfile, type AtsDoc } from "@/lib/ats-doc";
import { savePending, takePending } from "@/lib/pending-scan";
import type { ScreenItem, ScreenStatus, Screening } from "@/lib/screening";

type Source = "profile" | "upload";
type Ready = Extract<Checked, { ok: true }> & { source: Source };
type Better = Extract<OptimizedResult, { ok: true }>;
type Mode = "deep" | "onepage";
type Format = "pdf" | "docx";

const PARTS: AtsPartId[] = ["searchability", "hard", "soft", "recruiter", "formatting"];

type Props = {
  target: AtsTarget;
  jobTitle: string;
  company: string;
  signedIn: boolean;
  hasProfile: boolean;
  /** Where a visitor comes back to after creating their account; their scan runs there. */
  next: string;
  /** False while the job to check against isn't complete (the free check's pasted job). */
  ready?: boolean;
  lead?: string;
  /** Hands back a pasted job restored from a visitor's waiting scan. */
  onRestore?: (target: AtsTarget) => void;
};

/** Saves a file the server sent as base64. */
function save(res: { filename: string; base64: string; type: string }) {
  const bytes = Uint8Array.from(atob(res.base64), (c) => c.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: res.type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = res.filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function AtsPanel({ target, jobTitle, company, signedIn, hasProfile, next, ready = true, lead, onRestore }: Props) {
  const router = useRouter();
  const pendingKey = typeof target === "string" ? `job:${target}` : "free";
  const [tab, setTab] = useState<Source>(hasProfile ? "profile" : "upload");
  const [phone, setPhone] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<Ready | null>(null);
  const [better, setBetter] = useState<Better | null>(null);
  // Skills the person added with evidence: where they used each one and what they did, in their own words.
  const [evidence, setEvidence] = useState<SkillEvidence[]>([]);
  const confirmed = evidence.map((e) => e.skill);
  const [mode, setMode] = useState<Mode>("deep");
  const [error, setError] = useState("");
  // Errors from tailoring, downloads and the cover letter show next to those buttons, not up at the scan form.
  const [actionError, setActionError] = useState("");
  const tailoredRef = useRef<HTMLDivElement>(null);
  const [note, setNote] = useState("");
  const [checking, startCheck] = useTransition();
  const [optimizing, startOptimize] = useTransition();
  const [downloading, startDownload] = useTransition();
  const [saving, startSave] = useTransition();
  useAgentTask("scan", checking);
  useAgentTask("tailor", optimizing);
  const [checked, setChecked] = useState<AtsTarget>(target);
  const resumed = useRef(false);

  function run(over?: { target: AtsTarget; file: File }) {
    const source: Source = over ? "upload" : tab;
    const goal = over?.target ?? target;
    const upload = over?.file ?? file;
    setError("");
    setNote("");
    setBetter(null);
    setEvidence([]);
    setChecked(goal);
    startCheck(async () => {
      let res: Checked;
      try {
        if (source === "profile") res = await checkProfile(goal, phone);
        else {
          if (!upload) return setError(t("profile.errNoFile"));
          const data = new FormData();
          data.set("resume", upload);
          res = await checkUpload(goal, data);
        }
      } catch {
        return setError(t("ats.errUnexpected"));
      }
      if (res.ok) setResult({ ...res, source, contact: { ...res.contact, phone: res.contact.phone || phone } });
      else setError(res.message);
    });
  }

  // A visitor started a free scan before signing up: run it now that they're in.
  useEffect(() => {
    if (!signedIn || resumed.current) return;
    resumed.current = true;
    takePending(pendingKey).then((scan) => {
      if (!scan) return;
      setTab("upload");
      setFile(scan.file);
      if (typeof scan.target !== "string") onRestore?.(scan.target);
      run({ target: scan.target, file: scan.file });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, on arrival
  }, [signedIn]);

  /** Visitors: keep the scan in this browser and create an account to see the result. */
  function scanAsVisitor() {
    if (!file) return setError(t("profile.errNoFile"));
    setError("");
    startCheck(async () => {
      await savePending({ key: pendingKey, target, file });
      router.push(`/signup?next=${encodeURIComponent(next)}`);
    });
  }

  /**
   * Tailors the scanned resume; or, with `more`, tailors the tailored one again with more skills the person added
   * evidence for. Each evidenced skill is first written into the role or project where they used it, in their words,
   * so nothing goes on the resume that the resume itself doesn't show.
   */
  function optimize(more?: SkillEvidence[]) {
    if (!result) return;
    setActionError("");
    const again = Boolean(more && better);
    const all = more ? [...evidence, ...more.filter((m) => !confirmed.includes(m.skill))] : evidence;
    if (more) setEvidence(all);
    const skills = all.map((e) => e.skill);
    startOptimize(async () => {
      const base = again && better ? withEvidence(better.resume, more ?? []) : withEvidence(result.resume, all);
      const res = await optimizeForJob(checked, base, result.contact, skills, result.file, mode).catch(() => ({ ok: false as const, message: t("ats.errUnexpected") }));
      if (!res.ok) return setActionError(res.message);
      // A second round still compares against the resume as first scanned.
      setBetter(again && better ? { ...res, before: better.before } : res);
      requestAnimationFrame(() => tailoredRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }));
    });
  }

  function download(resume: AtsDoc, format: Format) {
    if (!result) return;
    startDownload(async () => {
      setActionError("");
      const res = await downloadResume(resume, result.contact, company, format).catch(() => ({ ok: false as const, message: t("ats.errUnexpected") }));
      if (res.ok) save(res);
      else setActionError(res.message);
    });
  }

  function saveToProfile(resume: AtsDoc) {
    if (!better) return;
    startSave(async () => {
      const res = await saveProfile(toProfile(resume)).catch(() => ({ ok: false as const, message: t("ats.errUnexpected") }));
      if (res.ok) setNote(t("ats.savedToProfile"));
      else setActionError(res.message);
    });
  }

  if (!signedIn) {
    return (
      <Shell lead={lead}>
        <div className="mt-4 flex flex-col gap-3">
          <UploadField file={file} onFile={setFile} />
          <button
            type="button"
            onClick={scanAsVisitor}
            disabled={checking || !file || !ready}
            className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-full bg-ink px-5 font-medium text-paper transition-colors duration-200 hover:bg-ink-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {checking ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <ScanSearch aria-hidden="true" className="size-4" />}
            {t("ats.scanFree")}
          </button>
          <p className="flex items-start gap-2 text-sm text-muted">
            <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {t("ats.visitorNote")}
          </p>
          <p className="text-sm text-muted">
            {t("ats.haveAccount")}{" "}
            <Link href={`/signin?next=${encodeURIComponent(next)}`} className="font-medium text-ink underline underline-offset-4">
              {t("nav.signIn")}
            </Link>
          </p>
        </div>
        {error && (
          <p role="alert" className="mt-3 text-sm font-medium text-signal-ink">
            {error}
          </p>
        )}
      </Shell>
    );
  }

  const report = better?.report ?? result?.report ?? null;

  return (
    <Shell lead={lead}>
      <div role="tablist" aria-label={t("ats.title")} className="mt-4 grid grid-cols-2 gap-1 rounded-full bg-ink-soft p-1">
        {(["profile", "upload"] as const).map((s) => (
          <button
            key={s}
            role="tab"
            type="button"
            aria-selected={tab === s}
            onClick={() => setTab(s)}
            className={`inline-flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-full text-sm font-medium transition-colors duration-200 ${tab === s ? "bg-surface shadow-sm" : "text-muted hover:text-ink"}`}
          >
            {s === "profile" ? <UserRound aria-hidden="true" className="size-4" /> : <FileUp aria-hidden="true" className="size-4" />}
            {s === "profile" ? t("ats.tabProfile") : t("ats.tabUpload")}
          </button>
        ))}
      </div>

      <div role="tabpanel" className="mt-4 flex flex-col gap-3">
        {tab === "profile" ? (
          hasProfile ? (
            <label className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium">{t("ats.phoneLabel")}</span>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+1 555 123 4567"
                className="h-11 rounded-xl border border-line bg-surface px-3 text-[0.95rem] outline-none focus:border-ink"
              />
              <span className="text-muted">{t("ats.phoneHint")}</span>
            </label>
          ) : (
            <p className="text-sm text-muted">
              {t("ats.noProfile")}{" "}
              <Link href="/account/profile" className="font-medium text-ink underline underline-offset-4">
                {t("profile.build")}
              </Link>
            </p>
          )
        ) : (
          <UploadField file={file} onFile={setFile} />
        )}
        <button
          type="button"
          onClick={() => run()}
          disabled={checking || !ready || (tab === "profile" ? !hasProfile : !file)}
          className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-full bg-ink px-5 font-medium text-paper transition-colors duration-200 hover:bg-ink-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {checking ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <ScanSearch aria-hidden="true" className="size-4" />}
          {checking ? <ShimmerText className="[--mx-band:#e0a35b]">{tab === "upload" ? t("ats.reading") : t("ats.checking")}</ShimmerText> : t("ats.check")}
        </button>
      </div>

      {error && (
        <p role="alert" className="mt-3 text-sm font-medium text-signal-ink">
          {error}
        </p>
      )}

      {report && result && (
        <div className="mt-6 border-t border-line pt-5" aria-live="polite">
          {result.fit && <FitReportView fit={result.fit} jobTitle={jobTitle} jobId={typeof checked === "string" ? checked : undefined} />}
          {result.fit && <TrackApplication target={checked} company={company} />}
          <h3 className="mt-6 font-display text-lg font-semibold">{t("ats.scannerTitle")}</h3>
          <p className="mb-3 text-sm text-muted">{t("ats.scannerLead")}</p>
          <ScoreHeader score={report.score} before={better?.before} system={report.system} />
          {result.screening && result.screening.items.length + (result.screening.sponsorship === "unknown" ? 0 : 1) > 0 && <ScreeningCheck screening={result.screening} />}
          <Breakdown report={report} />
          <Keywords
            report={report}
            doc={result.resume}
            evidence={evidence}
            onAdd={(ev) => setEvidence((list) => [...list.filter((x) => x.skill !== ev.skill), ev])}
            onRemove={(k) => setEvidence((list) => list.filter((x) => x.skill !== k))}
            locked={Boolean(better)}
          />
          {(["searchability", "recruiter", "formatting"] as const).map((part) => (
            <Checks key={part} part={part} checks={report.checks.filter((c) => c.part === part)} jobTitle={jobTitle} report={report} />
          ))}
          <ShareScore before={better?.before ?? null} after={report.score} title={jobTitle} />
          {!better && (
            <RecruiterReview
              target={checked}
              doc={result.resume}
              onApply={(from, to) => setResult((r) => (r ? { ...r, resume: replaceText(r.resume, from, to) } : r))}
            />
          )}

          {!better ? (
            <div className="mt-5 rounded-2xl bg-ink p-4 text-paper">
              <p className="font-display font-semibold">{t("ats.optimizeTitle")}</p>
              <p className="mt-1 text-sm text-[#c9d2de]">{t("ats.optimizeLead")}</p>
              <fieldset className="mt-3 grid gap-2 sm:grid-cols-2">
                <legend className="sr-only">{t("ats.modeLabel")}</legend>
                {(["deep", "onepage"] as const).map((m) => (
                  <label
                    key={m}
                    className={`flex cursor-pointer flex-col rounded-xl border p-3 text-sm transition-colors ${mode === m ? "border-signal bg-signal/15" : "border-[#dfe5ec]/30 hover:border-[#dfe5ec]/60"}`}
                  >
                    <span className="flex items-center gap-2 font-medium">
                      <input type="radio" name="mode" value={m} checked={mode === m} onChange={() => setMode(m)} className="accent-[#d9a35b]" />
                      {t(m === "deep" ? "ats.modeDeep" : "ats.modeOnePage")}
                    </span>
                    <span className="mt-1 text-[#c9d2de]">{t(m === "deep" ? "ats.modeDeepLead" : "ats.modeOnePageLead")}</span>
                  </label>
                ))}
              </fieldset>
              <button
                type="button"
                onClick={() => optimize()}
                disabled={optimizing}
                className="mt-3 inline-flex min-h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-full bg-signal px-5 font-medium text-ink transition-colors duration-200 hover:bg-[#ebb877] disabled:cursor-wait disabled:opacity-70"
              >
                {optimizing ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Sparkles aria-hidden="true" className="size-4" />}
                {optimizing ? t("ats.optimizing") : t("ats.optimize")}
              </button>
              <p className="mt-3 text-center text-sm text-[#c9d2de]">{t("ats.downloadCurrent")}</p>
              <div className="mt-1 grid grid-cols-2 gap-2">
                {(["pdf", "docx"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => download(result.resume, f)}
                    disabled={downloading}
                    className="inline-flex min-h-10 cursor-pointer items-center justify-center gap-1.5 rounded-full border border-[#dfe5ec]/40 text-sm text-[#dfe5ec] hover:border-paper hover:text-paper disabled:opacity-60"
                  >
                    <Download aria-hidden="true" className="size-4" />
                    {f === "pdf" ? t("ats.downloadPdf") : t("ats.downloadWord")}
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <Improved
              key={`${better.report.score}-${better.changes.length}-${better.blocking.length}`}
              ref={tailoredRef}
              added={better.report.keywords.filter((k) => k.inResume > 0).length - result.report.keywords.filter((k) => k.inResume > 0).length}
              better={better}
              source={result.source} onDownload={(f, r) => download(r, f)} onSave={saveToProfile} downloading={downloading} saving={saving}
              target={checked} jobTitle={jobTitle} company={company} confirmed={confirmed}
              originalText={workEvidence(withEvidence(result.resume, evidence), (result.fit?.skills ?? []).filter((s) => s.tier === "verified").map((s) => s.name))} places={result.resume}
              onAgain={(more) => optimize(more)} optimizing={optimizing} />
          )}
          {actionError && (
            <p role="alert" className="mt-3 rounded-xl bg-[#b4532a]/10 px-3 py-2 text-sm font-medium text-[#b4532a]">
              {actionError}
            </p>
          )}
          <CoverLetter target={checked} resume={better?.resume ?? result.resume} contact={result.contact} onError={setActionError} />
          <ApplicationChecklist
            jobKey={typeof checked === "string" ? checked : `pasted-${jobTitle}-${company}`.slice(0, 120)}
            auto={{ fit: Boolean(result.fit), tailored: Boolean(better) }}
            confirm={result.fit?.confirm ?? []}
          />
          {note && (
            <p role="status" className="mt-3 text-sm font-medium">
              {note}
            </p>
          )}
          <p className="mt-4 text-xs leading-relaxed text-muted">{t("ats.disclaimer")}</p>
        </div>
      )}
    </Shell>
  );
}

function UploadField({ file, onFile }: { file: File | null; onFile: (f: File | null) => void }) {
  return (
    <label className="flex min-h-12 cursor-pointer items-center gap-3 rounded-xl border border-dashed border-muted/60 px-3 py-2 text-sm hover:border-ink">
      <FileUp aria-hidden="true" className="size-5 shrink-0 text-muted" />
      <span className="min-w-0 flex-1 truncate">{file ? file.name : t("ats.uploadLabel")}</span>
      <input
        type="file"
        accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        onChange={(e) => onFile(e.target.files?.[0] ?? null)}
        className="sr-only"
      />
    </label>
  );
}

function Shell({ children, lead }: { children: React.ReactNode; lead?: string }) {
  return (
    <section
      aria-labelledby="ats-h"
      className="rounded-3xl border border-line bg-surface p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.8),0_1px_2px_rgba(14,31,47,0.06),0_28px_70px_-24px_rgba(14,31,47,0.3)] sm:p-7"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 id="ats-h" className="flex items-center gap-3 font-display text-xl font-semibold sm:text-2xl">
          <span className="grid size-10 shrink-0 place-items-center rounded-2xl bg-ink text-signal shadow-[0_8px_20px_-8px_rgba(14,31,47,0.6)]">
            <ScanSearch aria-hidden="true" className="size-5" />
          </span>
          {t("ats.title")}
        </h2>
        <AgentStatus />
      </div>
      <p className="mt-2 text-sm text-muted">{lead ?? t("ats.lead")}</p>
      {children}
      <AgentDock />
    </section>
  );
}

const band = (s: number) => (s >= 75 ? "strong" : s >= 50 ? "good" : "low");

function ScoreHeader({ score, before, system }: { score: number; before?: number; system: string }) {
  const r = 34;
  const c = 2 * Math.PI * r;
  const b = band(score);
  const color = b === "strong" ? "var(--color-ink)" : b === "good" ? "var(--color-signal)" : "#b4532a";
  return (
    <div>
      {system && (
        <p className="mb-4 flex items-center gap-2 rounded-xl bg-ink-soft px-3 py-2 text-sm">
          <ShieldCheck aria-hidden="true" className="size-4 shrink-0 text-signal-ink" />
          <span>{t("ats.systemDetected", { s: system })}</span>
        </p>
      )}
      <div className="flex items-center gap-4">
        <svg viewBox="0 0 80 80" className="size-20 shrink-0 -rotate-90" role="img" aria-label={t("ats.scoreAria", { n: score })}>
          <circle cx="40" cy="40" r={r} fill="none" stroke="var(--color-ink-soft)" strokeWidth="8" />
          <circle cx="40" cy="40" r={r} fill="none" stroke={color} strokeWidth="8" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - score / 100)} className="transition-[stroke-dashoffset] duration-700" />
          <text x="40" y="40" dominantBaseline="central" textAnchor="middle" transform="rotate(90 40 40)" className="fill-ink font-display text-[22px] font-semibold">
            {score}
          </text>
        </svg>
        <div>
          <p className="font-display text-lg font-semibold">{t(`ats.band_${b}` as MessageKey)}</p>
          {before !== undefined ? (
            <p className="text-sm">
              <span className="text-muted line-through">{before}</span> → <strong className="text-ink">{score}</strong> {t("ats.afterTailoring")}
            </p>
          ) : (
            <p className="text-sm text-muted">{t("ats.target")}</p>
          )}
        </div>
      </div>
    </div>
  );
}

const SPONSOR_KEY = "rolearch.needsSponsorship";
const DEGREES = ["ats.degree_0", "ats.degree_1", "ats.degree_2", "ats.degree_3", "ats.degree_4"] as const;

/** The job's knock-out requirements against the resume: blockers, things to confirm, and passes. */
function ScreeningCheck({ screening }: { screening: Screening }) {
  const [sponsor, setSponsor] = useState<"" | "yes" | "no">("");
  useEffect(() => {
    try {
      const v = localStorage.getItem(SPONSOR_KEY);
      if (v === "yes" || v === "no") setSponsor(v);
    } catch {}
  }, []);
  const answer = (v: "yes" | "no") => {
    setSponsor(v);
    try {
      localStorage.setItem(SPONSOR_KEY, v);
    } catch {}
  };

  const items: ScreenItem[] = [...screening.items];
  if (screening.sponsorship !== "unknown") {
    const status: ScreenStatus = screening.sponsorship === "offered" || sponsor === "no" ? "pass" : sponsor === "yes" ? "blocker" : "check";
    items.push({ id: `sponsor_${screening.sponsorship}`, status, values: {} });
  }
  const order: Record<ScreenStatus, number> = { blocker: 0, check: 1, pass: 2 };
  items.sort((a, b) => order[a.status] - order[b.status]);
  const blockers = items.filter((i) => i.status === "blocker").length;
  const checks = items.filter((i) => i.status === "check").length;

  const text = (i: ScreenItem) => {
    const v = { ...i.values };
    if (i.id === "degree") {
      // "a bachelor's degree", "an associate degree", "no degree".
      const phrase = (n: number) => (n ? t(n === 1 ? "screen.degreeAn" : "screen.degreeA", { level: t(DEGREES[n] ?? DEGREES[2]) }) : t("screen.noDegree"));
      v.need = phrase(Number(i.values.need));
      v.have = phrase(Number(i.values.have));
    }
    return t(`screen.${i.id}_${i.status}` as MessageKey, v);
  };

  return (
    <div className="mt-5 rounded-2xl border border-line p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">{t("screen.title")}</h3>
        <span className={`text-sm font-medium ${blockers ? "text-[#b4532a]" : checks ? "text-signal-ink" : "text-muted"}`}>
          {blockers ? t("screen.blockers", { n: blockers }) : checks ? t("screen.toConfirm", { n: checks }) : t("screen.allClear")}
        </span>
      </div>
      <p className="mt-1 text-xs text-muted">{t("screen.lead")}</p>
      {screening.sponsorship !== "unknown" && (
        <fieldset className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <legend className="sr-only">{t("screen.sponsorQuestion")}</legend>
          <span className="font-medium">{t("screen.sponsorQuestion")}</span>
          {(["yes", "no"] as const).map((v) => (
            <label key={v} className="inline-flex min-h-9 cursor-pointer items-center gap-1.5">
              <input type="radio" name="needs-sponsorship" checked={sponsor === v} onChange={() => answer(v)} className="accent-ink" />
              {t(v === "yes" ? "screen.yes" : "screen.no")}
            </label>
          ))}
        </fieldset>
      )}
      <ul className="mt-3 flex flex-col gap-2">
        {items.map((i, n) => (
          <li key={`${i.id}-${n}`} className="flex gap-2.5 text-sm leading-snug">
            <span
              className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full ${
                i.status === "pass" ? "bg-ink text-paper" : i.status === "blocker" ? "bg-[#b4532a]/15 text-[#b4532a]" : "bg-signal/20 text-signal-ink"
              }`}
            >
              {i.status === "pass" ? (
                <Check aria-hidden="true" className="size-3" strokeWidth={3} />
              ) : i.status === "blocker" ? (
                <CircleAlert aria-hidden="true" className="size-3.5" strokeWidth={2.5} />
              ) : (
                <CircleHelp aria-hidden="true" className="size-3.5" strokeWidth={2.5} />
              )}
            </span>
            <span className={i.status === "pass" ? "text-muted" : ""}>
              <span className="sr-only">{t(`screen.status_${i.status}` as MessageKey)}: </span>
              {text(i)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Breakdown({ report }: { report: AtsReport }) {
  return (
    <ul className="mt-5 flex flex-col gap-3">
      {PARTS.map((id) => {
        const p = report.parts.find((x) => x.id === id)!;
        const pct = p.max ? (p.points / p.max) * 100 : 0;
        return (
          <li key={id} className="text-sm">
            <div className="flex justify-between gap-2">
              <span className="font-medium">{t(`ats.part_${id}` as MessageKey)}</span>
              <span className={p.issues ? "text-signal-ink" : "text-muted"}>{p.issues ? t("ats.issues", { n: p.issues }) : t("ats.noIssues")}</span>
            </div>
            <div className="mt-1 h-2 overflow-hidden rounded-full bg-ink-soft">
              <div className={`h-full rounded-full transition-[width] duration-700 ${pct >= 80 ? "bg-ink" : pct >= 50 ? "bg-signal" : "bg-[#b4532a]"}`} style={{ width: `${Math.max(3, pct)}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

type Toggle = { doc: AtsDoc; evidence: SkillEvidence[]; onAdd: (ev: SkillEvidence) => void; onRemove: (skill: string) => void; locked: boolean };

function Keywords({ report, ...rest }: { report: AtsReport } & Toggle) {
  return (
    <>
      {(["hard", "soft"] as const).map((kind) => (
        <KeywordList key={kind} kind={kind} list={report.keywords.filter((k) => k.kind === kind)} {...rest} />
      ))}
    </>
  );
}

/** The roles and projects on the resume, for "where did you use it?". */
function placesOf(doc: AtsDoc): { id: string; label: string }[] {
  return [
    ...doc.resume.experience.map((e, i) => ({ id: `exp:${i}`, label: [e.title, e.company].filter(Boolean).join(" · ") })),
    ...doc.resume.projects.map((p, i) => ({ id: `proj:${i}`, label: p.name ? t("ats.evProject", { name: p.name }) : "" })),
  ].filter((x) => x.label);
}

/**
 * Adding a missing skill takes evidence: the role or project where the person used it, and one line on what they
 * did with it. Without that, Rolearch won't put the skill on the resume.
 */
function EvidenceForm({ skill, doc, onSave, onCancel }: { skill: string; doc: AtsDoc; onSave: (ev: SkillEvidence) => void; onCancel: () => void }) {
  const places = placesOf(doc);
  const [place, setPlace] = useState(places[0]?.id ?? "");
  const [line, setLine] = useState("");
  const [problem, setProblem] = useState<"" | "short" | "name">("");
  if (!places.length) {
    return (
      <div className="mt-2 rounded-xl bg-ink-soft/60 p-3 text-sm">
        <p>{t("ats.evNoPlaces", { skill })}</p>
        <button type="button" onClick={onCancel} className="mt-2 min-h-9 cursor-pointer rounded-full border border-line px-3 text-xs font-semibold">
          {t("privacy.cancel")}
        </button>
      </div>
    );
  }
  return (
    <div className="mt-2 rounded-xl bg-ink-soft/60 p-3 text-sm">
      <p className="font-medium">{t("ats.evFormTitle", { skill })}</p>
      <label className="mt-2 flex flex-col gap-1">
        <span className="text-xs font-semibold tracking-wide text-muted uppercase">{t("ats.evWhere")}</span>
        <select value={place} onChange={(e) => setPlace(e.target.value)} className="h-10 rounded-lg border border-line bg-surface px-2">
          {places.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <label className="mt-2 flex flex-col gap-1">
        <span className="text-xs font-semibold tracking-wide text-muted uppercase">{t("ats.evWhat", { skill })}</span>
        <textarea
          value={line}
          onChange={(e) => {
            setLine(e.target.value);
            setProblem("");
          }}
          rows={2}
          maxLength={300}
          placeholder={t("ats.evWhatPh", { skill })}
          className="resize-y rounded-lg border border-line bg-surface px-2 py-1.5"
        />
      </label>
      {problem && (
        <p role="alert" className="mt-1 text-xs text-[#b4532a]">
          {problem === "short" ? t("ats.evTooShort") : t("ats.evNameIt", { skill })}
        </p>
      )}
      <span className="mt-2 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={() => {
            const why = evidenceProblem(skill, line);
            if (why) return setProblem(why);
            onSave({ skill, place, line: line.trim() });
          }}
          className="min-h-9 cursor-pointer rounded-full bg-ink px-3 text-xs font-semibold text-paper"
        >
          {t("ats.evAddIt")}
        </button>
        <button type="button" onClick={onCancel} className="min-h-9 cursor-pointer rounded-full border border-line px-3 text-xs font-semibold">
          {t("ats.evDontHave")}
        </button>
      </span>
      <p className="mt-2 text-xs text-muted">{t("ats.evFormNote")}</p>
    </div>
  );
}

function KeywordList({ kind, list, doc, evidence, onAdd, onRemove, locked }: { kind: "hard" | "soft"; list: AtsKeyword[] } & Toggle) {
  const [open, setOpen] = useState<string | null>(null);
  if (!list.length) return null;
  const missing = list.filter((k) => k.inResume === 0);
  const found = list.filter((k) => k.inResume > 0);
  return (
    <div className="mt-6">
      <h3 className="font-semibold">{t(kind === "hard" ? "ats.hardTitle" : "ats.softTitle", { found: found.length, total: list.length })}</h3>
      <p className="mt-1 text-xs text-muted">{t("ats.countsLead")}</p>
      {missing.length > 0 && (
        <>
          <p className="mt-2 text-sm text-muted">{locked ? t("ats.missingAfter") : t("ats.missingLead")}</p>
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {missing.map((k) => {
              const ev = evidence.find((e) => e.skill === k.name);
              return (
                <li key={k.name}>
                  <button
                    type="button"
                    disabled={locked}
                    aria-expanded={open === k.name}
                    onClick={() => (ev ? onRemove(k.name) : setOpen(open === k.name ? null : k.name))}
                    title={ev ? t("ats.evRemove") : t("ats.evAddTitle")}
                    className={`inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-sm transition-colors disabled:cursor-default disabled:opacity-70 ${ev ? "border-ink bg-ink text-paper" : "border-dashed border-muted/70 hover:border-ink"}`}
                  >
                    {ev ? <Check aria-hidden="true" className="size-3.5" /> : <X aria-hidden="true" className="size-3.5 text-[#b4532a]" />}
                    {k.name}
                    <span className="text-xs tabular-nums opacity-70">0/{k.inJob}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          {open && !locked && (
            <EvidenceForm
              key={open}
              skill={open}
              doc={doc}
              onSave={(ev) => {
                onAdd(ev);
                setOpen(null);
              }}
              onCancel={() => setOpen(null)}
            />
          )}
          {evidence.some((e) => missing.some((k) => k.name === e.skill)) && <p className="mt-2 text-xs text-muted">{t("ats.evAddedNote")}</p>}
        </>
      )}
      {found.length > 0 && (
        <ul className="mt-3 flex flex-wrap gap-1.5">
          {found.map((k) => (
            <li key={k.name} className="inline-flex items-center gap-1 rounded-full bg-ink-soft px-2.5 py-1 text-xs font-medium">
              <Check aria-hidden="true" className="size-3.5" />
              {k.name}
              <span className="tabular-nums text-muted">
                {k.inResume}/{k.inJob}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Checks({ part, checks, jobTitle, report }: { part: AtsPartId; checks: AtsCheck[]; jobTitle: string; report: AtsReport }) {
  if (!checks.length) return null;
  const sorted = [...checks].sort((a, b) => Number(a.ok) - Number(b.ok));
  const text = (c: AtsCheck) => {
    const [a, b] = c.detail.split("/");
    const vars = { title: jobTitle, have: report.resumeYears, need: report.requiredYears, a, b: b ?? "", d: c.detail, level: c.id === "degree" && /^[0-4]$/.test(c.detail) ? t(`ats.degree_${c.detail}` as MessageKey) : "" };
    return t(`ats.check_${c.id}_${c.ok ? "ok" : "fail"}` as MessageKey, vars);
  };
  return (
    <div className="mt-6">
      <h3 className="font-semibold">{t(`ats.part_${part}` as MessageKey)}</h3>
      <ul className="mt-2 flex flex-col gap-2">
        {sorted.map((c) => (
          <li key={c.id} className="flex gap-2.5 text-sm leading-snug">
            <span className={`mt-0.5 grid size-5 shrink-0 place-items-center rounded-full ${c.ok ? "bg-ink text-paper" : "bg-[#b4532a]/15 text-[#b4532a]"}`}>
              {c.ok ? <Check aria-hidden="true" className="size-3" strokeWidth={3} /> : <X aria-hidden="true" className="size-3" strokeWidth={3} />}
            </span>
            <span className={c.ok ? "text-muted" : ""}>{text(c)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Improved({
  ref,
  added,
  better,
  source,
  onDownload,
  onSave,
  downloading,
  saving,
  onAgain,
  optimizing,
  target,
  jobTitle,
  company,
  confirmed,
  originalText,
  places,
}: {
  target: AtsTarget;
  jobTitle: string;
  company: string;
  confirmed: string[];
  /** The resume as scanned (with any evidence the person added), for checking their own edits. */
  originalText: string;
  /** The scanned resume, for "where did you use it?". */
  places: AtsDoc;
  ref: React.Ref<HTMLDivElement>;
  added: number;
  better: Better;
  source: Source;
  onDownload: (format: Format, resume: AtsDoc) => void;
  onSave: (resume: AtsDoc) => void;
  downloading: boolean;
  saving: boolean;
  onAgain: (more: SkillEvidence[]) => void;
  optimizing: boolean;
}) {
  const [all, setAll] = useState(false);
  const [have, setHave] = useState<SkillEvidence[]>([]);
  const [asking, setAsking] = useState<string | null>(null);
  const [editError, setEditError] = useState<{ i: number; what: string[] } | null>(null);
  // Evidence-based review: every edit starts accepted; "Keep original" puts the person's own line back.
  const [keep, setKeep] = useState<Set<number>>(() => new Set());
  // Rewrites change an edit's wording; the document follows.
  const [items, setItems] = useState(better.changes);
  const [doc, setDoc] = useState(better.resume);
  const [rewriting, setRewriting] = useState<number | null>(null);
  // Inline edit: the candidate's own wording, saved as approved content (blueprint 6.2).
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [edited, setEdited] = useState<Set<number>>(() => new Set());
  const [rewriteError, setRewriteError] = useState<{ i: number; message: string } | null>(null);
  const [version, setVersion] = useState<"idle" | "saving" | "saved">("idle");
  const [versionError, setVersionError] = useState("");
  const final = applyChoices(doc, items, keep);
  const reached = better.report.score >= better.goal;
  const changes = all ? items : items.slice(0, 4);
  const keywordNames = better.report.keywords.map((k) => k.name);
  const adds = (c: { before: string; after: string }) => keywordNames.filter((k) => mentions(k, c.after) > 0 && mentions(k, c.before) === 0).slice(0, 6);

  async function rewrite(i: number) {
    setRewriting(i);
    setRewriteError(null);
    const c = items[i];
    const res = await rewriteEdit(target, c, confirmed).catch(() => ({ ok: false as const, message: t("ats.errUnexpected") }));
    setRewriting(null);
    if (!res.ok) return setRewriteError({ i, message: res.message });
    setDoc((d) => replaceText(d, c.after, res.after));
    setItems((xs) => xs.map((x, j) => (j === i ? { ...x, after: res.after } : x)));
    setKeep((k) => {
      const n = new Set(k);
      n.delete(i);
      return n;
    });
  }

  function startEdit(i: number) {
    setEditing(i);
    setDraft(items[i].after);
    setEditError(null);
  }

  function saveEdit(i: number) {
    const text = draft.trim();
    if (!text) return;
    const c = items[i];
    // The person's own wording can't bring in a job skill the resume doesn't show either.
    const bad = unsupported({ ...c, after: text }, originalText, keywordNames, confirmed);
    if (bad.length) return setEditError({ i, what: bad.slice(0, 3) });
    setEditError(null);
    setDoc((d) => replaceText(d, c.after, text));
    setItems((xs) => xs.map((x, j) => (j === i ? { ...x, after: text } : x)));
    setKeep((k) => {
      const n = new Set(k);
      n.delete(i);
      return n;
    });
    setEdited((e) => new Set(e).add(i));
    setEditing(null);
  }

  async function saveAsVersion() {
    setVersion("saving");
    setVersionError("");
    const res = await saveVersion(target, { title: jobTitle, company }, final, { accepted: items.length - keep.size, kept: keep.size }).catch(() => ({
      ok: false as const,
      message: t("ats.errUnexpected"),
    }));
    if (res.ok) setVersion("saved");
    else {
      setVersion("idle");
      setVersionError(res.message);
    }
  }
  return (
    <div ref={ref} className="mt-6 scroll-mt-24 rounded-2xl border border-signal/50 bg-signal/10 p-4">
      <p className="font-mono text-xs font-semibold tracking-[0.14em] text-signal-ink uppercase">{t("ats.reviewable")}</p>
      <p className="mt-0.5 flex items-center gap-2 font-display font-semibold">
        <Sparkles aria-hidden="true" className="size-4 text-signal-ink" />
        {t("ats.groundedTitle")}
      </p>
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {(["chipGaps", "chipExport", "chipVersions"] as const).map((k) => (
          <li key={k} className="rounded-md border border-line bg-surface px-2 py-0.5 font-mono text-[0.65rem] tracking-[0.08em] uppercase">
            {t(`ats.${k}`)}
          </li>
        ))}
      </ul>
      <p className="mt-1 text-sm">
        {t("ats.tailoredSummary", { before: better.before, after: better.report.score, n: better.changes.length })}{" "}
        {added > 0 ? t("ats.tailoredAdded", { n: added }) : t("ats.tailoredNoneAdded")}
      </p>
      <p className={`mt-2 text-sm font-medium ${reached ? "" : "text-signal-ink"}`}>
        {reached ? t("ats.goalReached", { goal: better.goal }) : t("ats.goalShort", { goal: better.goal, score: better.report.score })}
      </p>
      {better.blocking.length > 0 && (
        <div className="mt-3 rounded-xl bg-surface p-3 text-sm">
          <p className="font-medium">{t("ats.evAskTitle")}</p>
          <p className="mt-1 text-muted">{t("ats.goalLead")}</p>
          <ul className="mt-2 flex flex-wrap gap-1.5">
            {better.blocking.map((k) => {
              const on = have.some((h) => h.skill === k);
              return (
                <li key={k}>
                  <button
                    type="button"
                    aria-expanded={asking === k}
                    onClick={() => (on ? setHave((h) => h.filter((x) => x.skill !== k)) : setAsking(asking === k ? null : k))}
                    className={`inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded-full border px-3 transition-colors ${on ? "border-ink bg-ink text-paper" : "border-dashed border-muted/70 hover:border-ink"}`}
                  >
                    {on ? <Check aria-hidden="true" className="size-3.5" /> : <X aria-hidden="true" className="size-3.5 text-[#b4532a]" />}
                    {k}
                  </button>
                </li>
              );
            })}
          </ul>
          {asking && (
            <EvidenceForm
              key={asking}
              skill={asking}
              doc={places}
              onSave={(ev) => {
                setHave((h) => [...h.filter((x) => x.skill !== ev.skill), ev]);
                setAsking(null);
              }}
              onCancel={() => setAsking(null)}
            />
          )}
          <button
            type="button"
            onClick={() => onAgain(have)}
            disabled={optimizing || have.length === 0}
            className="mt-3 inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full bg-ink px-5 font-medium text-paper hover:bg-ink-hover disabled:cursor-not-allowed disabled:opacity-50"
          >
            {optimizing ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Sparkles aria-hidden="true" className="size-4" />}
            {optimizing ? t("ats.optimizing") : t("ats.goalAgain", { n: have.length })}
          </button>
          <p className="mt-2 text-xs text-muted">{t("ats.goalHonest")}</p>
        </div>
      )}
      {items.length > 0 && (
        <ol className="mt-3 flex flex-col gap-3">
          {changes.map((c, i) => {
            const kept = keep.has(i);
            return (
              <li key={i} className="rounded-xl bg-surface p-3 text-sm">
                <p className="text-xs font-semibold tracking-wide text-signal-ink uppercase">{sectionLabel(c.section)}</p>
                {c.requirement && (
                  <p className="mt-1.5">
                    <span className="text-xs font-semibold tracking-wide text-muted uppercase">{t("ats.evRequirement")}</span>
                    <span className="mt-0.5 block">{c.requirement}</span>
                  </p>
                )}
                {c.before && (
                  <p className="mt-1.5">
                    <span className="text-xs font-semibold tracking-wide text-muted uppercase">{t("ats.evOriginal")}</span>
                    <span className={`mt-0.5 block ${kept ? "" : "text-muted"}`}>{c.before}</span>
                  </p>
                )}
                <div className="mt-1.5 border-s-2 border-[#1f7a4d] ps-2">
                  <span className="text-xs font-semibold tracking-wide text-[#1f7a4d] uppercase">
                    {edited.has(i) ? t("ats.evYourEdit") : t("ats.evSuggested")}
                  </span>
                  {editing === i ? (
                    <>
                      <label className="sr-only" htmlFor={`edit-${i}`}>
                        {t("ats.evEdit")}
                      </label>
                      <textarea
                        id={`edit-${i}`}
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        rows={3}
                        maxLength={400}
                        className="mt-1 w-full resize-y rounded-lg border border-line bg-paper/40 px-2 py-1.5"
                      />
                      <span className="mt-1 flex gap-2">
                        <button type="button" onClick={() => saveEdit(i)} disabled={!draft.trim()} className="min-h-9 cursor-pointer rounded-full bg-ink px-3 text-xs font-semibold text-paper disabled:opacity-50">
                          {t("ats.evEditSave")}
                        </button>
                        <button type="button" onClick={() => setEditing(null)} className="min-h-9 cursor-pointer rounded-full border border-line px-3 text-xs font-semibold">
                          {t("privacy.cancel")}
                        </button>
                      </span>
                      {editError?.i === i && (
                        <span role="alert" className="mt-1 block text-xs text-[#b4532a]">
                          {t("ats.evEditBlocked", { what: editError.what.join(", ") })}
                        </span>
                      )}
                      <span className="mt-1 block text-xs text-muted">{t("ats.evEditNote")}</span>
                    </>
                  ) : (
                    <span className={`mt-0.5 block ${kept ? "text-muted line-through decoration-muted/60" : ""}`}>{c.after}</span>
                  )}
                </div>
                {c.why && <p className="mt-1 text-xs text-muted">{c.why}</p>}
                {adds(c).length > 0 && (
                  <p className="mt-1.5 flex flex-wrap items-center gap-1">
                    <span className="text-xs font-semibold tracking-wide text-muted uppercase">{t("ats.evAdds")}</span>
                    {adds(c).map((k) => (
                      <span key={k} className="rounded-md bg-[#3b6ea5]/12 px-1.5 py-0.5 font-mono text-xs text-[#2c5585]">
                        {k}
                      </span>
                    ))}
                  </p>
                )}
                {c.before && (
                  <div className="mt-2 flex flex-wrap gap-2" role="group" aria-label={t("ats.evChoice")}>
                    <button
                      type="button"
                      aria-pressed={!kept}
                      onClick={() => setKeep((k) => { const n = new Set(k); n.delete(i); return n; })}
                      className={`min-h-9 cursor-pointer rounded-full px-3 text-xs font-semibold ${!kept ? "bg-[#1f7a4d] text-white" : "border border-line hover:border-ink"}`}
                    >
                      {t("ats.evAccept")}
                    </button>
                    <button
                      type="button"
                      aria-pressed={kept}
                      onClick={() => setKeep((k) => new Set(k).add(i))}
                      className={`min-h-9 cursor-pointer rounded-full px-3 text-xs font-semibold ${kept ? "bg-ink text-paper" : "border border-line hover:border-ink"}`}
                    >
                      {t("ats.evKeep")}
                    </button>
                    <button
                      type="button"
                      onClick={() => startEdit(i)}
                      disabled={editing !== null}
                      className="inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-full border border-line px-3 text-xs font-semibold hover:border-ink disabled:opacity-50"
                    >
                      {t("ats.evEdit")}
                    </button>
                    <button
                      type="button"
                      onClick={() => rewrite(i)}
                      disabled={rewriting !== null}
                      className="inline-flex min-h-9 cursor-pointer items-center gap-1 rounded-full border border-line px-3 text-xs font-semibold hover:border-ink disabled:opacity-50"
                    >
                      {rewriting === i ? <Loader2 aria-hidden="true" className="size-3.5 animate-spin" /> : null}
                      {rewriting === i ? t("ats.evRewriting") : t("ats.evRewrite")}
                    </button>
                  </div>
                )}
                {rewriteError?.i === i && <p role="alert" className="mt-1.5 text-xs text-[#b4532a]">{rewriteError.message}</p>}
              </li>
            );
          })}
        </ol>
      )}
      {items.length > 4 && (
        <button type="button" onClick={() => setAll((v) => !v)} className="mt-2 min-h-9 cursor-pointer text-sm font-medium underline underline-offset-4">
          {all ? t("ats.showFewer") : t("ats.showAll", { n: items.length })}
        </button>
      )}
      {better.skipped.length > 0 && (
        <div className="mt-3 text-sm">
          <p className="font-medium">{t("ats.skippedTitle")}</p>
          <ul className="mt-1 list-disc space-y-0.5 ps-5 text-muted">
            {better.skipped.slice(0, 6).map((s) => (
              <li key={s.keyword}>
                <strong className="text-ink">{s.keyword}</strong>: {s.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      <details className="mt-4 rounded-xl bg-surface p-3 text-sm">
        <summary className="cursor-pointer font-medium">{t("ats.plainPreview")}</summary>
        <p className="mt-1 text-xs text-muted">{t("ats.plainPreviewNote")}</p>
        <pre className="mt-2 max-h-80 overflow-auto rounded-lg bg-paper/60 p-3 text-xs whitespace-pre-wrap">{resumeText(final)}</pre>
      </details>
      <div className="mt-4 flex flex-col gap-2">
        <p className="text-sm font-medium">{t("ats.download")}</p>
        <div className="grid grid-cols-2 gap-2">
          {(["pdf", "docx"] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => onDownload(f, final)}
              disabled={downloading}
              className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-full bg-ink px-4 font-medium text-paper hover:bg-ink-hover disabled:opacity-60"
            >
              {downloading ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Download aria-hidden="true" className="size-4" />}
              {f === "pdf" ? t("ats.downloadPdf") : t("ats.downloadWord")}
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={saveAsVersion}
          disabled={version !== "idle"}
          className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full border border-ink px-5 font-medium hover:bg-ink hover:text-paper disabled:opacity-60"
        >
          {version === "saving" ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Save aria-hidden="true" className="size-4" />}
          {version === "saving" ? t("ats.versionSaving") : version === "saved" ? t("ats.versionSaved") : t("ats.versionSave")}
        </button>
        {version === "saved" && (
          <Link href="/account/resumes" className="text-center text-sm font-medium underline underline-offset-4">
            {t("ats.versionOpen")}
          </Link>
        )}
        {versionError && <p role="alert" className="text-sm text-[#b4532a]">{versionError}</p>}
        {source === "profile" && (
          <button
            type="button"
            onClick={() => onSave(final)}
            disabled={saving}
            className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full border border-ink px-5 font-medium hover:bg-ink hover:text-paper disabled:opacity-60"
          >
            <Save aria-hidden="true" className="size-4" />
            {t("ats.saveToProfile")}
          </button>
        )}
      </div>
      <p className="mt-3 text-xs text-muted">{t("ats.reviewNote")}</p>
    </div>
  );
}

/** A cover letter for this job, written from the (tailored, if they tailored it) resume. */
function CoverLetter({ target, resume, contact, onError }: { target: AtsTarget; resume: AtsDoc; contact: { email: string; phone: string }; onError: (m: string) => void }) {
  const [text, setText] = useState("");
  const [busy, start] = useTransition();
  useAgentTask("letter", busy);
  const make = (format: Format) =>
    start(async () => {
      const res = await coverLetter(target, resume, contact, format).catch(() => ({ ok: false as const, message: t("ats.errUnexpected") }));
      if (!res.ok) return onError(res.message);
      save(res);
      setText(res.text ?? "");
    });
  return (
    <div className="mt-5 rounded-2xl border border-line p-4">
      <p className="flex items-center gap-2 font-semibold">
        <FileText aria-hidden="true" className="size-4 text-signal-ink" />
        {t("ats.letterTitle")}
      </p>
      <p className="mt-1 text-sm text-muted">{t("ats.letterLead")}</p>
      <div className="mt-3 grid grid-cols-2 gap-2">
        {(["pdf", "docx"] as const).map((f) => (
          <button
            key={f}
            type="button"
            onClick={() => make(f)}
            disabled={busy}
            className="inline-flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full border border-ink px-4 text-sm font-medium hover:bg-ink hover:text-paper disabled:opacity-60"
          >
            {busy ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Download aria-hidden="true" className="size-4" />}
            {f === "pdf" ? t("ats.downloadPdf") : t("ats.downloadWord")}
          </button>
        ))}
      </div>
      {text && <p className="mt-3 whitespace-pre-line rounded-xl bg-ink-soft p-3 text-sm leading-relaxed">{text}</p>}
    </div>
  );
}
