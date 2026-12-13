import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { Avatar } from "@/components/avatar";
import { MessageThread } from "@/components/message-thread";
import { t } from "@/i18n";
import { canMessage, hasBlocked, loadPerson, loadThread, messagingOn, UUID } from "@/lib/messaging";
import { viewerId } from "@/lib/social";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: t("inbox.title"), robots: { index: false } };

/** One conversation, addressed by the other member's id, so a first message needs no setup. */
export default function ConversationPage({ params }: { params: Promise<{ id: string }> }) {
  if (!messagingOn) notFound();
  return (
    <div className="mx-auto max-w-2xl px-4 py-6 sm:px-6 sm:py-10">
      <Link href="/messages" className="inline-flex min-h-11 items-center gap-1.5 font-medium text-muted transition-colors duration-200 hover:text-ink">
        <ArrowLeft aria-hidden="true" className="size-4" />
        {t("inbox.back")}
      </Link>
      <Suspense fallback={<div className="mt-4 h-[60vh] animate-pulse rounded-3xl bg-ink-soft" aria-hidden="true" />}>
        <Conversation params={params} />
      </Suspense>
    </div>
  );
}

async function Conversation({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const me = await viewerId(supabase);
  if (!me) redirect(`/signin?next=${encodeURIComponent(`/messages/${id}`)}`);
  if (!UUID.test(id) || id === me) notFound();
  const person = await loadPerson(supabase, id);
  if (!person) notFound();
  const [messages, open, blocked] = await Promise.all([loadThread(supabase, me, id), canMessage(supabase, id), hasBlocked(supabase, id)]);
  if (messages.length) await supabase.rpc("mark_conversation_read", { p_with: id });
  return (
    <section className="mt-3 flex h-[calc(100dvh-11rem)] min-h-[28rem] flex-col overflow-hidden rounded-3xl border border-line bg-surface sm:h-[calc(100dvh-13rem)]">
      <header className="flex items-center gap-3 border-b border-line px-4 py-3 sm:px-5">
        <Avatar url={person.avatarUrl} name={person.name} size={44} />
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-display text-xl font-semibold tracking-[-0.02em]">{person.name}</h1>
          {person.headline && <p className="truncate text-sm text-muted">{person.headline}</p>}
        </div>
        <Link href={`/u/${person.id}`} className="inline-flex min-h-10 shrink-0 items-center rounded-full border border-ink/25 px-4 text-sm font-medium transition-colors duration-200 hover:border-ink">
          {t("inbox.viewProfile")}
        </Link>
      </header>
      <MessageThread
        other={{ id: person.id, name: person.name }}
        initial={messages}
        canSend={open}
        lockedText={blocked ? t("inbox.blockedYou", { name: person.name }) : t("inbox.locked")}
      />
    </section>
  );
}
