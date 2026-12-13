"use client";

import { Ellipsis, Flag, Lock, SendHorizontal, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { blockMember, deleteMessage, pollThread, reportMessage, sendMessage } from "@/app/messages/actions";
import { t } from "@/i18n";
import type { Message } from "@/lib/messaging";

const time = new Intl.DateTimeFormat("en", { hour: "numeric", minute: "2-digit" });
const day = new Intl.DateTimeFormat("en", { weekday: "short", month: "short", day: "numeric" });

function dayLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const yesterday = new Date(Date.now() - 86_400_000);
  if (d.toDateString() === today.toDateString()) return t("inbox.today");
  if (d.toDateString() === yesterday.toDateString()) return t("inbox.yesterday");
  return day.format(d);
}

/** The messages with one member, newest at the bottom, and the box to write in. New messages arrive by asking the
 *  server every few seconds while the tab is visible (the session cookie isn't readable by scripts, by design). */
export function MessageThread({ other, initial, canSend, lockedText }: { other: { id: string; name: string }; initial: Message[]; canSend: boolean; lockedText: string }) {
  const [messages, setMessages] = useState(initial);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [menu, setMenu] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const end = useRef<HTMLDivElement>(null);
  const lastId = useRef(initial.at(-1)?.id ?? null);
  const router = useRouter();

  // Keep the newest message in view.
  useEffect(() => {
    end.current?.scrollIntoView({ block: "end" });
    lastId.current = messages.at(-1)?.id ?? null;
  }, [messages]);

  // Ask for new messages while this tab is visible: every 5 s during a conversation, every 20 s once it's been quiet
  // for 2 minutes (each check is a server request, so an idle tab shouldn't keep asking fast).
  const lastActive = useRef(0);
  useEffect(() => {
    let timer = 0;
    let stopped = false;
    lastActive.current = Date.now();
    const schedule = () => {
      if (!stopped) timer = window.setTimeout(tick, Date.now() - lastActive.current < 120_000 ? 5000 : 20_000);
    };
    const tick = async () => {
      window.clearTimeout(timer);
      if (document.visibilityState === "visible") {
        const fresh = await pollThread(other.id, lastId.current).catch(() => null);
        if (fresh) {
          lastActive.current = Date.now();
          setMessages(fresh);
        }
      }
      schedule();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") tick();
    };
    schedule();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [other.id]);

  function send() {
    const body = draft.trim();
    if (!body || pending) return;
    setError("");
    start(async () => {
      const res = await sendMessage(other.id, body);
      if (res.ok) {
        lastActive.current = Date.now();
        setDraft("");
        setMessages(res.messages);
      } else setError(res.message);
    });
  }

  function remove(id: string) {
    setMenu(null);
    if (!window.confirm(t("inbox.deleteConfirm"))) return;
    start(async () => {
      if ((await deleteMessage(id)).ok) {
        setMessages((m) => m.filter((x) => x.id !== id));
        setNote(t("inbox.deleted"));
      }
    });
  }

  function report(id: string) {
    setMenu(null);
    const reason = window.prompt(t("inbox.reportPrompt"));
    if (reason === null) return;
    start(async () => {
      if ((await reportMessage(id, reason)).ok) setNote(t("inbox.reported"));
    });
  }

  const labels = messages.map((m) => dayLabel(m.at));
  return (
    <>
      <div className="flex-1 overflow-y-auto px-3 py-4 sm:px-5" aria-live="polite">
        {messages.length === 0 && canSend && (
          <div className="mx-auto max-w-sm py-10 text-center">
            <p className="font-display text-xl font-semibold tracking-[-0.02em] text-balance">{t("inbox.startTitle", { name: other.name })}</p>
            <p className="mt-2 text-muted text-pretty">{t("inbox.startLead")}</p>
          </div>
        )}
        <ol className="flex flex-col gap-1.5">
          {messages.map((m, i) => {
            const label = labels[i];
            const showDay = i === 0 || label !== labels[i - 1];
            return (
              <li key={m.id} className="flex flex-col">
                {showDay && <p className="my-3 text-center text-xs font-medium uppercase tracking-[0.12em] text-muted">{label}</p>}
                <div className={`group flex items-end gap-1.5 ${m.mine ? "flex-row-reverse" : ""}`}>
                  <div
                    className={`max-w-[78%] rounded-[1.25rem] px-4 py-2.5 text-[0.98rem] leading-snug break-words whitespace-pre-wrap ${
                      m.mine ? "rounded-br-md bg-ink text-paper" : "rounded-bl-md bg-white text-ink shadow-[0_1px_2px_rgba(14,31,47,0.08),0_0_0_1px_rgba(14,31,47,0.06)]"
                    }`}
                  >
                    {m.body}
                    <span className={`mt-1 block text-[0.72rem] tabular-nums ${m.mine ? "text-paper/60" : "text-muted"}`}>{time.format(new Date(m.at))}</span>
                  </div>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setMenu(menu === m.id ? null : m.id)}
                      aria-label={t("inbox.menu")}
                      aria-expanded={menu === m.id}
                      className="grid size-9 cursor-pointer place-items-center rounded-full text-muted opacity-0 transition-opacity duration-150 group-hover:opacity-100 hover:bg-ink-soft focus-visible:opacity-100 aria-expanded:opacity-100 max-sm:opacity-60"
                    >
                      <Ellipsis aria-hidden="true" className="size-4" />
                    </button>
                    {menu === m.id && (
                      <div className={`absolute bottom-10 z-10 min-w-36 rounded-xl bg-white p-1 shadow-[0_10px_30px_-10px_rgba(14,31,47,0.35),0_0_0_1px_rgba(14,31,47,0.08)] ${m.mine ? "right-0" : "left-0"}`}>
                        {m.mine ? (
                          <button type="button" onClick={() => remove(m.id)} className="flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm hover:bg-ink-soft">
                            <Trash2 aria-hidden="true" className="size-4" />
                            {t("inbox.delete")}
                          </button>
                        ) : (
                          <button type="button" onClick={() => report(m.id)} className="flex min-h-10 w-full cursor-pointer items-center gap-2 rounded-lg px-3 text-left text-sm hover:bg-ink-soft">
                            <Flag aria-hidden="true" className="size-4" />
                            {t("inbox.report")}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ol>
        <div ref={end} />
      </div>

      <div className="border-t border-line p-3 sm:p-4">
        {note && (
          <p role="status" className="mb-2 text-sm text-muted">
            {note}
          </p>
        )}
        {canSend ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              send();
            }}
            className="flex items-end gap-2"
          >
            <label htmlFor="dm-body" className="sr-only">
              {t("inbox.placeholder")}
            </label>
            <textarea
              id="dm-body"
              value={draft}
              onChange={(e) => setDraft(e.target.value.slice(0, 2000))}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                }
              }}
              rows={1}
              placeholder={t("inbox.placeholder")}
              className="max-h-40 min-h-12 flex-1 resize-none rounded-3xl border border-line bg-white px-4 py-3 text-[0.98rem] [field-sizing:content] focus:border-ink focus:outline-none"
            />
            <button
              type="submit"
              disabled={pending || !draft.trim()}
              aria-label={pending ? t("inbox.sending") : t("inbox.send")}
              className="grid size-12 shrink-0 cursor-pointer place-items-center rounded-full bg-ink text-paper transition-[background-color,transform,opacity] duration-200 hover:bg-ink-hover active:scale-[0.96] disabled:cursor-default disabled:opacity-40"
            >
              <SendHorizontal aria-hidden="true" className="size-5" />
            </button>
          </form>
        ) : (
          <p className="flex items-start gap-2 rounded-2xl bg-ink-soft px-4 py-3 text-sm text-muted">
            <Lock aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
            {lockedText}
          </p>
        )}
        {error && (
          <p role="alert" className="mt-2 text-sm text-signal-ink">
            {error}
          </p>
        )}
        <div className="mt-2 flex justify-end">
          <BlockLink id={other.id} name={other.name} onDone={() => router.refresh()} />
        </div>
      </div>
    </>
  );
}

function BlockLink({ id, name, onDone }: { id: string; name: string; onDone: () => void }) {
  const [pending, start] = useTransition();
  return (
    <button
      type="button"
      disabled={pending}
      onClick={() => {
        if (!window.confirm(t("inbox.blockConfirm", { name }))) return;
        start(async () => {
          if ((await blockMember(id)).ok) onDone();
        });
      }}
      className="min-h-9 cursor-pointer rounded-full px-3 text-xs font-medium text-muted underline-offset-4 hover:text-ink hover:underline"
    >
      {t("inbox.block", { name })}
    </button>
  );
}
