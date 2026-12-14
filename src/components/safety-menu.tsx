"use client";

import { Ban, Flag, MoreHorizontal, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { blockMember, unblockMember } from "@/app/messages/actions";
import { reportMember, reportPost } from "@/app/posts/actions";
import { MorphMenu, toast } from "@/components/micro";
import { t } from "@/i18n";

/** The "…" menu on someone else's post or profile: report the post, report the member, block or unblock them.
 *  Reports go to the Rolearch team (db/068, emailed within 30 minutes); blocking hides their posts from you and stops
 *  follows and messages both ways. */
export function SafetyMenu({ memberId, name, postId, blocked = false, light = false }: { memberId: string; name: string; postId?: string; blocked?: boolean; light?: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const who = name || t("social.member");
  const run = (job: () => Promise<{ ok: boolean }>, done: string, refresh = false) =>
    start(async () => {
      const res = await job();
      toast(res.ok ? done : t("safety.err"), res.ok ? "ok" : "error");
      if (res.ok && refresh) router.refresh();
    });
  const item = "flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-xl px-3 text-start text-sm font-medium hover:bg-paper/10 disabled:opacity-60";
  return (
    <MorphMenu
      label={t("safety.menu", { name: who })}
      width={230}
      button={
        <span className={`grid size-11 place-items-center rounded-full ${light ? "border border-ink/25 hover:border-ink" : "text-muted hover:bg-ink-soft hover:text-ink"} in-aria-expanded:border-transparent in-aria-expanded:text-paper in-aria-expanded:hover:bg-transparent`}>
          <MoreHorizontal aria-hidden="true" className="size-5" />
        </span>
      }
    >
      <ul className="grid gap-0.5">
        {postId && (
          <li>
            <button type="button" role="menuitem" disabled={pending} className={item} onClick={() => run(() => reportPost(postId), t("safety.reported"))}>
              <Flag aria-hidden="true" className="size-4" />
              {t("safety.reportPost")}
            </button>
          </li>
        )}
        <li>
          <button type="button" role="menuitem" disabled={pending} className={item} onClick={() => run(() => reportMember(memberId), t("safety.reported"))}>
            <Flag aria-hidden="true" className="size-4" />
            {t("safety.reportMember", { name: who })}
          </button>
        </li>
        <li>
          {blocked ? (
            <button type="button" role="menuitem" disabled={pending} className={item} onClick={() => run(() => unblockMember(memberId), t("safety.unblocked", { name: who }), true)}>
              <Undo2 aria-hidden="true" className="size-4" />
              {t("safety.unblock", { name: who })}
            </button>
          ) : (
            <button
              type="button"
              role="menuitem"
              disabled={pending}
              className={`${item} text-[#f0b9a8]`}
              onClick={() => window.confirm(t("safety.blockConfirm", { name: who })) && run(() => blockMember(memberId), t("safety.blocked", { name: who }), true)}
            >
              <Ban aria-hidden="true" className="size-4" />
              {t("safety.block", { name: who })}
            </button>
          )}
        </li>
      </ul>
    </MorphMenu>
  );
}
