"use client";

import { Bell, Bot, Inbox, BadgeCheck, BookOpenText, Compass, CreditCard, LayoutGrid, Newspaper, FileStack, LayoutDashboard, Route, ShieldCheck, UserSearch, Building2, Tag, ChartNoAxesColumn, FileSearch, Map, Menu, MessageSquare, MessagesSquare, UserPlus, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef } from "react";
import { t } from "@/i18n";

const ICONS = { messages: Inbox, notifications: Bell, talent: UserSearch, dashboard: LayoutDashboard, privacy: ShieldCheck, gaps: Route, versions: FileStack, discover: Compass, agent: Bot, interview: MessagesSquare, skills: BadgeCheck, ats: FileSearch, roadmaps: Map, companies: Building2, posts: MessageSquare, tracker: ChartNoAxesColumn, hiring: Building2, join: UserPlus, features: LayoutGrid, pricing: Tag, billing: CreditCard, blog: Newspaper, guides: BookOpenText };
export type MenuItem = { href: string; label: string; icon: keyof typeof ICONS; primary?: boolean; count?: number };

/** The header's menu, on every screen size: everything that isn't search, Jobs or Profile. Closes on a link, a tap outside, or Escape. */
export function MobileMenu({ items }: { items: MenuItem[] }) {
  const box = useRef<HTMLDetailsElement>(null);
  const close = () => box.current?.removeAttribute("open");
  useEffect(() => {
    const outside = (e: PointerEvent) => {
      if (box.current?.open && !box.current.contains(e.target as Node)) box.current.removeAttribute("open");
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") box.current?.removeAttribute("open");
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, []);
  return (
    <details ref={box} className="group relative shrink-0">
      <summary
        aria-label={t("nav.menu")}
        className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-full border border-line bg-surface px-2.5 text-[0.95rem] text-ink transition-colors duration-200 hover:border-ink sm:px-4 [&::-webkit-details-marker]:hidden"
      >
        <span className="mx-icon" aria-hidden="true">
          <Menu className="size-5 group-open:scale-25 group-open:opacity-0 group-open:blur-[4px]" />
          <X className="size-5 scale-25 opacity-0 blur-[4px] group-open:scale-100 group-open:opacity-100 group-open:blur-none" />
        </span>
        <span className="hidden sm:inline">{t("nav.menu")}</span>
        {/* On phones the bell and messages icons live in this menu, so it carries their unread dot. */}
        {items.some((l) => l.count) && <span aria-hidden="true" className="-ms-1 size-2 rounded-full bg-signal sm:hidden" />}
      </summary>
      {/* Solid, not glass: the header already blurs, and a blur nested inside it can't see the page, so a see-through panel let page text show through. */}
      <ul className="mx-menu-morph absolute end-0 top-13 z-30 max-h-[calc(100dvh-5rem)] w-[min(17rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-2xl border border-line bg-[#fbfbf9] p-2 shadow-[0_18px_40px_-18px_rgba(14,31,47,0.45)]">
        {items.map((l, i) => {
          const Icon = ICONS[l.icon];
          return (
            <li key={l.href} style={{ "--i": i } as React.CSSProperties}>
              <Link
                href={l.href}
                onClick={close}
                className={`flex min-h-12 items-center gap-3 rounded-xl px-3 text-[0.95rem] ${l.primary ? "mb-1 bg-ink font-medium text-paper hover:bg-ink-hover" : "hover:bg-ink-soft"}`}
              >
                <Icon aria-hidden="true" className={`size-[1.15rem] ${l.primary ? "" : "text-muted"}`} />
                {l.label}
                {l.count ? (
                  <span className="ms-auto grid h-5 min-w-5 place-items-center rounded-full bg-signal px-1.5 text-xs font-semibold tabular-nums text-ink">{l.count > 9 ? "9+" : l.count}</span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
