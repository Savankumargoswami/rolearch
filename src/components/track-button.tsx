"use client";

import { IconSwap, TextSwap, toast } from "@/components/micro";
import { ArrowUpRight, Bookmark, BookmarkCheck, Check } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { trackJob, untrackJob } from "@/app/tracker/actions";
import { t } from "@/i18n";

/** Save a job to the member's tracker (or take it out again while it's only saved). */
export function TrackButton({ id, status }: { id: string; status: string | null }) {
  const router = useRouter();
  const [current, setCurrent] = useState(status);
  const [pending, start] = useTransition();
  const tracked = current !== null;
  // Interested / Analyzing / Ready can still be untracked here; applied and later are managed from the tracker.
  const locked = tracked && current !== "saved" && current !== "analyzing" && current !== "ready";

  return (
    <button
      type="button"
      aria-pressed={tracked}
      disabled={pending || locked}
      onClick={() =>
        start(async () => {
          const res = tracked ? await untrackJob(id) : await trackJob(id, "saved");
          if (res.ok) {
            setCurrent(tracked ? null : "saved");
            toast(tracked ? t("tracker.removedToast") : t("tracker.savedToast"));
            router.refresh();
          } else toast(t("tracker.errToast"), "error");
        })
      }
      className="inline-flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-full border border-ink px-5 font-medium transition-colors duration-200 hover:bg-ink-soft disabled:cursor-default disabled:hover:bg-transparent"
    >
      <IconSwap on={tracked} off={<Bookmark className="size-4" strokeWidth={1.75} />} onIcon={<BookmarkCheck className="size-4 fill-ink text-paper" strokeWidth={1.75} />} />
      <TextSwap text={tracked ? t("tracker.saved") : t("tracker.save")} />
    </button>
  );
}

/** Counts the click for partner reports (db/051): the job only, once per job per tab. Never delays the link. */
export function countApplyClick(id: string) {
  try {
    const key = `apply-click:${id}`;
    if (sessionStorage.getItem(key)) return;
    sessionStorage.setItem(key, "1");
  } catch {}
  try {
    navigator.sendBeacon?.("/api/apply-click", new Blob([JSON.stringify({ id })], { type: "application/json" }));
  } catch {}
}

/** "Apply on company site", then asks whether they applied so the tracker can record it. */
export function ExternalApply({ id, url, company, applied }: { id: string; url: string; company: string; applied: boolean }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState(applied);
  const [pending, start] = useTransition();

  return (
    <>
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => {
          countApplyClick(id);
          if (!done) setAsking(true);
        }}
        className="inline-flex min-h-12 items-center justify-center gap-2 rounded-full bg-ink px-5 font-medium text-paper transition-colors duration-200 hover:bg-ink-hover"
      >
        {t("job.apply")}
        <ArrowUpRight aria-hidden="true" className="size-4 rtl:-scale-x-100" />
        <span className="sr-only">{t("job.opensNewTab")}</span>
      </a>
      {asking && !done && (
        <div role="status" className="rounded-xl border border-line bg-paper p-3">
          <p className="text-sm font-medium">{t("apply.externalAsk", { company })}</p>
          <div className="mt-2 flex gap-2">
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const res = await trackJob(id, "applied");
                  if (res.ok) {
                    setDone(true);
                    router.refresh();
                  }
                })
              }
              className="inline-flex min-h-10 cursor-pointer items-center rounded-full bg-ink px-4 text-sm font-medium text-paper hover:bg-ink-hover"
            >
              {t("apply.externalYes")}
            </button>
            <button type="button" onClick={() => setAsking(false)} className="inline-flex min-h-10 cursor-pointer items-center rounded-full border border-line px-4 text-sm hover:border-ink">
              {t("apply.externalNo")}
            </button>
          </div>
        </div>
      )}
      {done && asking && (
        <p role="status" className="flex items-center gap-1.5 text-sm text-muted">
          <Check aria-hidden="true" className="size-4" />
          {t("apply.externalTracked")}
        </p>
      )}
    </>
  );
}

/** A link to the employer's site that counts the click like the apply button does. */
export function CountedLink({ id, ...props }: { id: string } & React.AnchorHTMLAttributes<HTMLAnchorElement>) {
  return <a {...props} onClick={() => countApplyClick(id)} />;
}
