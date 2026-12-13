import type { Metadata } from "next";
import { MessageCircle } from "lucide-react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Avatar } from "@/components/avatar";
import { FollowButton } from "@/components/follow-button";
import { t } from "@/i18n";
import { listNotifications, messagingOn } from "@/lib/messaging";
import { viewerId } from "@/lib/social";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: t("notify.title"), robots: { index: false } };

export default function NotificationsPage() {
  if (!messagingOn) notFound();
  return (
    <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6 sm:py-14">
      <h1 className="font-display text-4xl font-semibold tracking-[-0.03em]">{t("notify.title")}</h1>
      <p className="mt-2 max-w-[60ch] text-muted">{t("notify.lead")}</p>
      <Suspense fallback={<div className="mt-8 h-64 animate-pulse rounded-2xl bg-ink-soft" aria-hidden="true" />}>
        <List />
      </Suspense>
    </div>
  );
}

async function List() {
  const supabase = await createClient();
  const me = await viewerId(supabase);
  if (!me) redirect(`/signin?next=${encodeURIComponent("/notifications")}`);
  const items = await listNotifications(supabase, me);
  // Opening the page counts as seeing them; this render still shows which ones were new.
  if (items.some((n) => n.unread)) await supabase.rpc("mark_notifications_read");
  if (!items.length) return <p className="mt-8 rounded-2xl border border-line bg-surface p-6 text-muted">{t("notify.empty")}</p>;
  return (
    <ul className="mt-8 divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
      {items.map((n) => (
        <li key={n.id} className={`flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-4 sm:flex-nowrap sm:px-5 ${n.unread ? "bg-signal/10" : ""}`}>
          <Link href={`/u/${n.actor.id}`} className="flex min-w-0 flex-1 items-center gap-4 max-sm:basis-full">
            <Avatar url={n.actor.avatarUrl} name={n.actor.name} size={48} />
            <span className="min-w-0">
              <span className="block text-pretty">
                {n.kind === "mutual" ? t("notify.mutual", { name: n.actor.name }) : t("notify.follow", { name: n.actor.name })}
              </span>
              <span className="mt-0.5 block truncate text-sm text-muted">
                {n.actor.headline ? `${n.actor.headline} · ` : ""}
                <span className="tabular-nums">{n.ago}</span>
              </span>
            </span>
          </Link>
          <div className="shrink-0 max-sm:ml-16">
            {n.kind === "mutual" || n.youFollow ? (
              <Link
                href={`/messages/${n.actor.id}`}
                className="inline-flex min-h-11 items-center gap-2 rounded-full bg-ink px-5 font-medium text-paper transition-[background-color,transform] duration-200 hover:bg-ink-hover active:scale-[0.96]"
              >
                <MessageCircle aria-hidden="true" className="size-4" />
                {t("inbox.message")}
              </Link>
            ) : (
              <FollowButton profileId={n.actor.id} initialFollowing={false} light label={t("notify.followBack")} />
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
