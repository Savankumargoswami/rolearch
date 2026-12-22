import { Bell, LogIn, MessageCircle, UserRound } from "lucide-react";
import { NumberPop } from "@/components/micro";
import Link from "next/link";
import { cookies } from "next/headers";
import { t } from "@/i18n";
import { inboxCounts, messagingOn } from "@/lib/messaging";
import { authConfigured, createClient } from "@/lib/supabase/server";
import { type MenuItem, MobileMenu } from "./mobile-menu";
import { NavLink } from "./nav-link";

const buttonClass =
  "inline-flex min-h-11 shrink-0 items-center gap-2 whitespace-nowrap rounded-full bg-ink px-3 text-[0.95rem] font-medium text-paper transition-colors duration-200 hover:bg-ink-hover sm:px-4";

const common: MenuItem[] = [
  { href: "/skills", label: t("nav.skills"), icon: "skills" },
  { href: "/ats", label: t("nav.ats"), icon: "ats" },
  { href: "/roadmaps", label: t("nav.roadmaps"), icon: "roadmaps" },
  { href: "/guides", label: t("nav.guides"), icon: "guides" },
  { href: "/blog", label: t("nav.blog"), icon: "blog" },
  { href: "/features", label: t("nav.features"), icon: "features" },
  { href: "/pricing", label: t("nav.pricing"), icon: "pricing" },
];

/** Shown to visitors who aren't signed in, and as the placeholder while the session is read. */
export function GuestLinks() {
  return (
    <>
      <Link href="/signin" className={buttonClass}>
        <LogIn aria-hidden="true" className="size-4 max-sm:hidden" />
        {t("nav.signIn")}
      </Link>
      <MobileMenu
        items={[
          { href: "/signup", label: t("nav.signUp"), icon: "join", primary: true },
          { href: "/discover", label: t("nav.discover"), icon: "discover" },
          ...common,
          { href: "/feed", label: t("nav.posts"), icon: "posts" },
          { href: "/employers", label: t("nav.companies"), icon: "companies" },
        ]}
      />
    </>
  );
}

/** Reads the session cookie, so the header renders it behind a Suspense boundary. */
export async function HeaderAccount() {
  const hasSession = (await cookies()).getAll().some((c) => c.name.startsWith("sb-"));
  if (!authConfigured || !hasSession) return <GuestLinks />;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return <GuestLinks />;
  const company = user.user_metadata?.account_type === "company";
  const items: MenuItem[] = [
    { href: "/dashboard", label: t("nav.dashboard"), icon: "dashboard" },
    company ? { href: "/hire", label: t("nav.hiring"), icon: "hiring" } : { href: "/tracker", label: t("nav.tracker"), icon: "tracker" },
    ...(company ? [] : [{ href: "/agent", label: "Auto Apply", icon: "agent" } as MenuItem]),
    { href: "/discover", label: t("nav.discover"), icon: "discover" },
    { href: "/gaps", label: t("nav.gaps"), icon: "gaps" },
    { href: "/account/resumes", label: t("nav.versions"), icon: "versions" },
    { href: "/interview", label: t("nav.interview"), icon: "interview" },
    { href: "/feed", label: t("nav.posts"), icon: "posts" },
    ...common,
  ];
  if (!company) items.push({ href: "/employers", label: t("nav.companies"), icon: "companies" });
  else items.splice(1, 0, { href: "/hire/talent", label: t("nav.talent"), icon: "talent" });
  if (!company) items.push({ href: "/account/billing", label: t("nav.billing"), icon: "billing" });
  items.push({ href: "/account/privacy", label: t("nav.privacy"), icon: "privacy" });
  const counts = messagingOn ? await inboxCounts(supabase) : null;
  if (counts) items.unshift({ href: "/messages", label: t("nav.messages"), icon: "messages", count: counts.messages }, { href: "/notifications", label: t("nav.notifications"), icon: "notifications", count: counts.notifications });
  return (
    <>
      {counts && (
        <>
          <IconLink href="/notifications" label={t("nav.notifications")} count={counts.notifications}>
            <Bell aria-hidden="true" className="size-5" />
          </IconLink>
          <IconLink href="/messages" label={t("nav.messages")} count={counts.messages}>
            <MessageCircle aria-hidden="true" className="size-5" />
          </IconLink>
        </>
      )}
      <NavLink href="/account" className={buttonClass}>
        <UserRound aria-hidden="true" className="size-4" />
        <span className="hidden min-[400px]:inline">{t("nav.profile")}</span>
        <span className="sr-only min-[400px]:hidden">{t("nav.profile")}</span>
      </NavLink>
      <MobileMenu items={items} />
    </>
  );
}

/** A round icon button with an unread count. */
function IconLink({ href, label, count, children }: { href: string; label: string; count: number; children: React.ReactNode }) {
  const shown = count > 9 ? "9+" : String(count);
  return (
    <Link
      href={href}
      aria-label={count ? `${label} (${count})` : label}
      className="relative grid size-11 shrink-0 place-items-center rounded-full text-ink transition-colors duration-200 hover:bg-ink-soft max-sm:hidden"
    >
      {children}
      {count > 0 && (
        <span aria-hidden="true" className="absolute top-1 right-0.5 grid h-[1.15rem] min-w-[1.15rem] place-items-center rounded-full bg-signal px-1 text-[0.68rem] font-semibold tabular-nums text-ink ring-2 ring-paper">
          <NumberPop value={shown} />
        </span>
      )}
    </Link>
  );
}
