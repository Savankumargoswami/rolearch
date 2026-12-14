"use client";

import { IconSwap, TextSwap } from "@/components/micro";
import { UserCheck, UserPlus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { setFollow } from "@/app/posts/actions";
import { t } from "@/i18n";

/** Follow / Following toggle. Updates right away and rolls back if saving fails. */
/** label: text for the not-following state ("Follow back" on notifications). Following or unfollowing refreshes the
 *  page, so anything that depends on it (the Message button) updates. */
export function FollowButton({ profileId, initialFollowing, light = false, label }: { profileId: string; initialFollowing: boolean; light?: boolean; label?: string }) {
  const router = useRouter();
  const [following, setFollowing] = useState(initialFollowing);
  const [error, setError] = useState("");
  const [pending, start] = useTransition();

  function toggle() {
    const next = !following;
    setFollowing(next);
    setError("");
    start(async () => {
      const res = await setFollow(profileId, next);
      if (!res.ok) {
        setFollowing(!next);
        setError(res.message);
      } else router.refresh();
    });
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <button
        type="button"
        onClick={toggle}
        disabled={pending}
        aria-pressed={following}
        className={`inline-flex min-h-12 cursor-pointer items-center gap-2 rounded-full px-6 font-medium transition-[background-color,color,transform] duration-200 active:scale-95 ${
          following ? (light ? "border border-ink/30 text-ink hover:border-ink" : "border border-white/40 text-paper hover:border-signal") : "bg-signal text-ink hover:bg-[#ebb877]"
        }`}
      >
        <IconSwap on={following} off={<UserPlus className="size-4" />} onIcon={<UserCheck className="size-4" />} />
        <TextSwap text={following ? t("social.following") : (label ?? t("social.follow"))} />
      </button>
      {error && (
        <p role="alert" className={`text-sm ${light ? "text-signal-ink" : "text-signal"}`}>
          {error}
        </p>
      )}
    </div>
  );
}
