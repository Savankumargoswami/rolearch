"use client";

import { useState, useTransition } from "react";
import { setNotifyPref, unblockMember } from "@/app/messages/actions";
import { Avatar } from "@/components/avatar";
import { t } from "@/i18n";

type Person = { id: string; name: string; headline: string; avatarUrl: string };

/** Message emails, follower and message notifications on devices, and the members you blocked. */
export function MessagingSettings({ prefs, blocked }: { prefs: { emailMessages: boolean; pushSocial: boolean }; blocked: Person[] }) {
  const [list, setList] = useState(blocked);
  const [busy, start] = useTransition();
  return (
    <div className="rounded-2xl border border-line bg-surface p-5">
      <p className="font-semibold">{t("notify.settingsTitle")}</p>
      <div className="mt-3 flex flex-col gap-3">
        <Toggle label={t("notify.emailMessages")} initial={prefs.emailMessages} pref="email_messages" />
        <Toggle label={t("notify.pushSocial")} initial={prefs.pushSocial} pref="push_social" />
      </div>
      <p className="mt-6 font-semibold">{t("notify.blockedTitle")}</p>
      {list.length === 0 ? (
        <p className="mt-1 text-sm text-muted">{t("notify.blockedNone")}</p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {list.map((p) => (
            <li key={p.id} className="flex items-center gap-3 py-2.5">
              <Avatar url={p.avatarUrl} name={p.name} size={36} />
              <span className="min-w-0 flex-1 truncate">{p.name}</span>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  start(async () => {
                    if ((await unblockMember(p.id)).ok) setList((l) => l.filter((x) => x.id !== p.id));
                  })
                }
                className="inline-flex min-h-10 cursor-pointer items-center rounded-full border border-ink/25 px-4 text-sm font-medium transition-colors duration-200 hover:border-ink disabled:opacity-60"
              >
                {t("notify.unblock")}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Toggle({ label, initial, pref }: { label: string; initial: boolean; pref: "email_messages" | "push_social" }) {
  const [on, setOn] = useState(initial);
  const [busy, start] = useTransition();
  return (
    <div className="flex items-start justify-between gap-4">
      <span className="text-sm">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={label}
        disabled={busy}
        onClick={() =>
          start(async () => {
            const next = !on;
            setOn(next);
            if (!(await setNotifyPref(pref, next)).ok) setOn(!next);
          })
        }
        className={`relative inline-flex h-7 w-12 shrink-0 cursor-pointer items-center rounded-full transition-colors duration-200 disabled:opacity-60 ${on ? "bg-[#1f7a4d]" : "bg-ink/25"}`}
      >
        <span className={`inline-block size-5 rounded-full bg-white shadow transition-transform duration-200 ${on ? "translate-x-6" : "translate-x-1"}`} />
      </button>
    </div>
  );
}
