"use client";

// Small motion pieces used across the site. Styles live in globals.css under "Micro-interactions" (classes mx-*);
// each one is switched off for people who ask for reduced motion.
import { Plus } from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";

const reduced = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** 1. A card that leans toward the mouse and catches light where it points. */
export function Tilt({ children, className = "", max = 7 }: { children: ReactNode; className?: string; max?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const move = (e: React.PointerEvent) => {
    const el = ref.current;
    if (!el || e.pointerType !== "mouse" || reduced()) return;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    el.style.setProperty("--ry", `${(x - 0.5) * 2 * max}deg`);
    el.style.setProperty("--rx", `${(0.5 - y) * 2 * max}deg`);
    el.style.setProperty("--gx", `${x * 100}%`);
    el.style.setProperty("--gy", `${y * 100}%`);
    el.dataset.active = "";
  };
  const leave = () => {
    const el = ref.current;
    if (!el) return;
    el.style.setProperty("--rx", "0deg");
    el.style.setProperty("--ry", "0deg");
    delete el.dataset.active;
  };
  return (
    <div ref={ref} onPointerMove={move} onPointerLeave={leave} className={`mx-tilt ${className}`}>
      {children}
    </div>
  );
}

/** 2. A number whose changed digits rise into place. */
export function NumberPop({ value, className = "" }: { value: number | string; className?: string }) {
  const text = typeof value === "number" ? value.toLocaleString("en") : value;
  const [prev, setPrev] = useState(text);
  const [moved, setMoved] = useState(false);
  if (text !== prev) {
    setPrev(text);
    setMoved(true);
  }
  const chars = [...text];
  return (
    <span className={`inline-flex tabular-nums ${className}`} aria-label={text}>
      {chars.map((c, i) => (
        <span key={`${chars.length - i}-${c}`} aria-hidden="true" className={moved ? "mx-digit" : ""} style={{ animationDelay: `${(chars.length - 1 - i) * 30}ms` }}>
          {c}
        </span>
      ))}
    </span>
  );
}

/** 3. Text that swaps state: the old words leave upward while the new ones arrive. */
export function TextSwap({ text, className = "" }: { text: string; className?: string }) {
  const [shown, setShown] = useState(text);
  const [leaving, setLeaving] = useState<string | null>(null);
  if (text !== shown) {
    setLeaving(shown);
    setShown(text);
  }
  return (
    <span className={`mx-stack ${className}`}>
      {leaving !== null && (
        <span aria-hidden="true" className="mx-swap-out" onAnimationEnd={() => setLeaving(null)}>
          {leaving}
        </span>
      )}
      <span key={shown} className={leaving !== null ? "mx-swap-in" : ""}>
        {shown}
      </span>
    </span>
  );
}

/** 4. A burst of confetti from an element (or the middle of the screen). */
export function confetti(from?: Element | null, count = 36) {
  if (typeof document === "undefined" || reduced()) return;
  const r = from?.getBoundingClientRect();
  const x = r ? r.left + r.width / 2 : innerWidth / 2;
  const y = r ? r.top + r.height / 2 : innerHeight / 2;
  const box = document.createElement("div");
  box.setAttribute("aria-hidden", "true");
  box.style.cssText = "position:fixed;inset:0;pointer-events:none;z-index:70;overflow:hidden";
  document.body.appendChild(box);
  const colors = ["#e0a35b", "#0e1f2f", "#3b6ea5", "#f2c98f", "#8f5b12"];
  let left = count;
  for (let i = 0; i < count; i++) {
    const p = document.createElement("i");
    const w = 5 + Math.random() * 5;
    p.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${w * (Math.random() < 0.5 ? 0.45 : 1)}px;background:${colors[i % colors.length]};border-radius:${Math.random() < 0.3 ? "50%" : "2px"}`;
    box.appendChild(p);
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.1;
    const speed = 90 + Math.random() * 170;
    const dx = Math.cos(angle) * speed;
    const dy = Math.sin(angle) * speed;
    const spin = (Math.random() - 0.5) * 720;
    p.animate(
      [
        { transform: "translate(-50%,-50%) rotate(0deg)", opacity: 1 },
        {
          transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) rotate(${spin / 2}deg)`,
          opacity: 1,
          offset: 0.45,
        },
        {
          transform: `translate(calc(-50% + ${dx * 1.25}px), calc(-50% + ${dy + 240}px)) rotate(${spin}deg)`,
          opacity: 0,
        },
      ],
      {
        duration: 1100 + Math.random() * 500,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      },
    ).onfinish = () => {
      if (--left === 0) box.remove();
    };
  }
}

/** The SVG filter that makes the gooey plus melt; rendered once by GooeyPlus. */
function GooFilter() {
  return (
    <svg aria-hidden="true" width="0" height="0" className="absolute">
      <filter id="mx-goo">
        <feGaussianBlur in="SourceGraphic" stdDeviation="9" result="b" />
        <feColorMatrix in="b" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 22 -9" />
      </filter>
    </svg>
  );
}

/** 5. A round + that melts upward into its actions. */
export function GooeyPlus({
  label,
  actions,
}: {
  label: string;
  actions: {
    label: string;
    icon: ReactNode;
    onClick?: () => void;
    href?: string;
  }[];
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mx-goo size-14" data-open={open ? "" : undefined}>
      <GooFilter />
      <div className="mx-goo-blobs" aria-hidden="true">
        {[0, ...actions.map((_, i) => i + 1)].map((i) => (
          <span key={i} className="mx-goo-blob" style={{ "--i": i } as CSSProperties} />
        ))}
      </div>
      {actions.map((a, i) => {
        const style = { "--i": i + 1 } as CSSProperties;
        const inner = (
          <>
            {a.icon}
            <span className="pointer-events-none absolute right-[calc(100%+0.6rem)] rounded-full bg-ink px-3 py-1 text-sm whitespace-nowrap text-paper">{a.label}</span>
          </>
        );
        return a.href ? (
          <a key={a.label} href={a.href} className="mx-goo-item" inert={!open} style={style} tabIndex={open ? 0 : -1} aria-label={a.label}>
            {inner}
          </a>
        ) : (
          <button
            key={a.label}
            type="button"
            className="mx-goo-item cursor-pointer"
            inert={!open}
            style={style}
            tabIndex={open ? 0 : -1}
            aria-label={a.label}
            onClick={() => {
              setOpen(false);
              a.onClick?.();
            }}
          >
            {inner}
          </button>
        );
      })}
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="absolute inset-0 grid cursor-pointer place-items-center rounded-full text-paper active:scale-[0.96]"
      >
        <Plus aria-hidden="true" className="mx-goo-plus size-6" />
      </button>
    </div>
  );
}

/** 6. Two icons that trade places with a quick blur and scale. */
export function IconSwap({ on, off, onIcon, className = "" }: { on: boolean; off: ReactNode; onIcon: ReactNode; className?: string }) {
  return (
    <span className={`mx-icon ${className}`} aria-hidden="true">
      <span data-off={on ? "" : undefined}>{off}</span>
      <span data-off={on ? undefined : ""}>{onIcon}</span>
    </span>
  );
}

/** 7. A ring that draws itself, then a tick. */
export function SuccessCheck({ size = 56, className = "" }: { size?: number; className?: string }) {
  return (
    <svg viewBox="0 0 56 56" width={size} height={size} aria-hidden="true" className={`mx-success ${className}`} fill="none" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="28" cy="28" r="25" stroke="#e0a35b" strokeWidth="3" transform="rotate(-90 28 28)" />
      <path d="M17 29l7 7 15-16" stroke="currentColor" strokeWidth="3.5" />
    </svg>
  );
}

/** 8. Overlapping avatars that fan apart on hover. Children are the avatars. */
export function AvatarGroup({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`mx-avatars ${className}`}>{children}</div>;
}

/** 9. Up to three cards stacked that fan out on hover. */
export function CardStack({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`mx-cards ${className}`}>{children}</div>;
}

/** 10. Shakes its children when it appears with a truthy `trigger`, and again whenever `trigger` changes to a new truthy value. */
export function Shake({ trigger, children, className = "" }: { trigger: unknown; children: ReactNode; className?: string }) {
  const [seen, setSeen] = useState(trigger);
  const [n, setN] = useState(trigger ? 1 : 0);
  if (trigger !== seen) {
    setSeen(trigger);
    if (trigger) setN(n + 1);
  }
  return (
    <div key={n} className={`${n ? "mx-shake" : ""} ${className}`}>
      {children}
    </div>
  );
}

/** 11. The letters of cleared text, drifting off and dissolving over the input. Put it in the input's box. */
export function Dissolve({ text, className = "", onDone }: { text: string; className?: string; onDone: () => void }) {
  const chars = [...text];
  return (
    <span aria-hidden="true" className={`mx-ghost pointer-events-none absolute inset-0 flex items-center overflow-hidden ${className}`}>
      {chars.map((c, i) => (
        <span
          key={i}
          style={
            {
              "--i": i,
              "--dx": `${(((i * 37) % 11) - 5) * 2}px`,
              "--dy": `${-6 - ((i * 53) % 9)}px`,
            } as CSSProperties
          }
          onAnimationEnd={i === chars.length - 1 ? onDone : undefined}
        >
          {c}
        </span>
      ))}
    </span>
  );
}

/** 12. A shimmering placeholder bar. */
export function Skeleton({ className = "" }: { className?: string }) {
  return <span aria-hidden="true" className={`mx-skel block ${className}`} />;
}

/** 13. Words that arrive one by one out of a soft blur. */
export function TextReveal({ text, className = "", delay = 0 }: { text: string; className?: string; delay?: number }) {
  return (
    <span className={`mx-words ${className}`} aria-label={text} style={{ "--d": `${delay}ms` } as CSSProperties}>
      {text.split(/(\s+)/).map((w, i) =>
        /^\s+$/.test(w) ? (
          w
        ) : (
          <span key={i} aria-hidden="true" style={{ "--i": i / 2 } as CSSProperties}>
            {w}
          </span>
        ),
      )}
    </span>
  );
}

/** 14. Text with a band of light running across it, for "working on it" labels. */
export function ShimmerText({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <span className={`mx-shimmer ${className}`}>{children}</span>;
}

/** 15. A box with slow amber and blue light drifting inside it, while AI works. */
export function OrganicShimmer({ children, className = "" }: { children?: ReactNode; className?: string }) {
  return <div className={`mx-organic ${className}`}>{children}</div>;
}

/** 16. A button that grows into its own menu. `button` is the closed face; children are the menu rows. */
export function MorphMenu({ button, label, children, width = 240 }: { button: ReactNode; label: string; children: ReactNode; width?: number }) {
  const [open, setOpen] = useState(false);
  const [size, setSize] = useState({ w: 44, h: 44 });
  const btn = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && (setOpen(false), btn.current?.focus());
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  const toggle = () => {
    const r = btn.current?.getBoundingClientRect();
    if (r) setSize({ w: r.width, h: r.height });
    setOpen((o) => !o);
  };
  return (
    <div ref={box} className="relative inline-block">
      <button ref={btn} type="button" aria-label={label} aria-expanded={open} aria-haspopup="menu" onClick={toggle} className="relative z-[41] cursor-pointer rounded-full">
        {button}
      </button>
      <div
        role="menu"
        data-open={open ? "" : undefined}
        inert={!open}
        className="mx-morph glass-ink rounded-[1.1rem] p-2 pt-[calc(var(--bh)+0.5rem)] text-paper"
        style={
          {
            "--bw": `${size.w}px`,
            "--bh": `${size.h}px`,
            width,
          } as CSSProperties
        }
        onClick={(e) => (e.target as HTMLElement).closest("a,button") && setOpen(false)}
      >
        {children}
      </div>
    </div>
  );
}

// 17. Toasts: call toast("Link copied") from anywhere; <Toaster /> in the layout shows them.
type Toast = {
  id: number;
  text: string;
  tone: "ok" | "error";
  leaving?: boolean;
};
let toasts: Toast[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
export function toast(text: string, tone: "ok" | "error" = "ok") {
  const id = nextId++;
  toasts = [...toasts.slice(-2), { id, text, tone }];
  emit();
  setTimeout(() => {
    toasts = toasts.map((t) => (t.id === id ? { ...t, leaving: true } : t));
    emit();
  }, 2600);
}
function dismiss(id: number) {
  toasts = toasts.filter((t) => t.id !== id);
  emit();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export function Toaster() {
  const list = useSyncExternalStore(
    subscribe,
    () => toasts,
    () => toasts,
  );
  return (
    <div className="mx-toasts" role="status" aria-live="polite">
      {list.map((t) => (
        <div
          key={t.id}
          data-leaving={t.leaving ? "" : undefined}
          onAnimationEnd={t.leaving ? () => dismiss(t.id) : undefined}
          className={`mx-toast flex items-center gap-2 rounded-full px-4 py-2.5 text-sm font-medium shadow-[0_12px_32px_-12px_rgb(14_31_47/0.5)] ${t.tone === "error" ? "bg-[#7a2e14] text-white" : "glass-ink text-paper"}`}
        >
          <span aria-hidden="true" className={`size-2 rounded-full ${t.tone === "error" ? "bg-[#ffb59a]" : "bg-signal"}`} />
          {t.text}
        </div>
      ))}
    </div>
  );
}

/** 18. A heart that squeezes, pops and throws a ring when liked. */
export function LikeButton({ liked, count, onToggle, label = "Like" }: { liked: boolean; count?: number; onToggle: () => void; label?: string }) {
  return (
    <button
      type="button"
      aria-pressed={liked}
      aria-label={label}
      onClick={onToggle}
      data-on={liked ? "" : undefined}
      className="mx-like inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full px-3 text-sm font-medium text-ink transition-colors hover:bg-ink-soft active:scale-[0.96]"
    >
      <span className="relative grid size-6 place-items-center">
        <span className="mx-like-ring" />
        <svg
          viewBox="0 0 24 24"
          className="mx-like-heart size-5"
          aria-hidden="true"
          fill={liked ? "#e0567a" : "none"}
          stroke={liked ? "#e0567a" : "currentColor"}
          strokeWidth="2"
          strokeLinejoin="round"
          style={{ transition: "fill 200ms, stroke 200ms" }}
        >
          <path d="M12 20.5s-7.5-4.6-9.3-9.2C1.4 7.9 3.6 4.5 7 4.5c2 0 3.4 1.1 5 3 1.6-1.9 3-3 5-3 3.4 0 5.6 3.4 4.3 6.8-1.8 4.6-9.3 9.2-9.3 9.2z" />
        </svg>
      </span>
      {count !== undefined && <NumberPop value={count} />}
    </button>
  );
}

/** 20. A checkbox whose tick draws itself. Same props as an <input type="checkbox">. */
export function Checkbox(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <span className="mx-check-wrap">
      <input type="checkbox" {...props} className={`mx-check ${props.className ?? ""}`} />
      <svg viewBox="0 0 16 16" fill="none" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3.5 8.5l3 3 6-7" />
      </svg>
    </span>
  );
}

/** 4 (on arrival): one burst of confetti when this shows up, if `since` (e.g. a passed test) was in the last 15 minutes. */
export function Celebrate({ since }: { since: string }) {
  useEffect(() => {
    if (Date.now() - new Date(since).getTime() > 15 * 60_000) return;
    const id = setTimeout(() => confetti(null, 60), 350);
    return () => clearTimeout(id);
  }, [since]);
  return null;
}
