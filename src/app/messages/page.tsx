import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Avatar } from "@/components/avatar";
import { t } from "@/i18n";
import { listConversations, messagingOn } from "@/lib/messaging";
import { viewerId } from "@/lib/social";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: t("inbox.title"), robots: { index: false } };

export default function MessagesPage() {
  if (!messagingOn) notFound();
  return (
    <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6 sm:py-14">
      <h1 className="font-display text-4xl font-semibold tracking-[-0.03em]">{t("inbox.title")}</h1>
      <p className="mt-2 max-w-[60ch] text-muted">{t("inbox.lead")}</p>
      <Suspense fallback={<div className="mt-8 h-64 animate-pulse rounded-2xl bg-ink-soft" aria-hidden="true" />}>
        <Inbox />
      </Suspense>
    </div>
  );
}

async function Inbox() {
  const supabase = await createClient();
  const me = await viewerId(supabase);
  if (!me) redirect(`/signin?next=${encodeURIComponent("/messages")}`);
  const items = await listConversations(supabase, me);
  if (!items.length) return <p className="mt-8 rounded-2xl border border-line bg-surface p-6 text-muted">{t("inbox.empty")}</p>;
  return (
    <ul className="mt-8 divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
      {items.map((c) => (
        <li key={c.with.id}>
          <Link href={`/messages/${c.with.id}`} className="flex min-h-18 items-center gap-4 px-4 py-3 transition-colors duration-200 hover:bg-ink-soft sm:px-5">
            <Avatar url={c.with.avatarUrl} name={c.with.name} size={48} />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-3">
                <span className={`truncate ${c.unread ? "font-semibold text-ink" : "font-medium"}`}>{c.with.name}</span>
                <span className="shrink-0 text-sm tabular-nums text-muted">{c.ago}</span>
              </span>
              <span className={`mt-0.5 block truncate text-[0.95rem] ${c.unread ? "text-ink" : "text-muted"}`}>
                {c.mine && t("inbox.you")}
                {c.preview}
              </span>
            </span>
            {c.unread && (
              <span className="size-2.5 shrink-0 rounded-full bg-signal" role="img" aria-label={t("inbox.unread")} />
            )}
          </Link>
        </li>
      ))}
    </ul>
  );
}
