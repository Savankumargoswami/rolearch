"use client";

import { ArrowRight, Bookmark, BookmarkCheck, Briefcase, Check, Copy, ImagePlus, PenLine } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  AvatarGroup,
  CardStack,
  Checkbox,
  confetti,
  Dissolve,
  GooeyPlus,
  IconSwap,
  LikeButton,
  MorphMenu,
  NumberPop,
  OrganicShimmer,
  Shake,
  ShimmerText,
  Skeleton,
  SuccessCheck,
  TextReveal,
  TextSwap,
  Tilt,
  toast,
} from "@/components/micro";

const btn = "inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full bg-ink px-4 text-sm font-medium text-paper transition-colors hover:bg-ink-hover active:scale-[0.96]";
const ghost = "inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-full border border-line px-4 text-sm font-medium text-ink transition-colors hover:border-ink active:scale-[0.96]";

function Demo({ n, title, hint, children }: { n: number; title: string; hint: string; children: ReactNode }) {
  return (
    <section className="flex min-h-64 flex-col rounded-3xl border bg-surface p-5 shadow-[0_12px_32px_-18px_rgb(14_31_47/0.25)]">
      <p className="text-xs font-semibold tracking-wider text-signal-ink uppercase">{String(n).padStart(2, "0")}</p>
      <h2 className="font-display text-lg font-semibold">{title}</h2>
      <p className="text-sm text-muted">{hint}</p>
      <div className="grid flex-1 place-items-center py-4">{children}</div>
    </section>
  );
}

const PEOPLE = [
  ["MC", "#e0a35b"],
  ["JR", "#3b6ea5"],
  ["AS", "#0e1f2f"],
  ["LP", "#8f5b12"],
  ["KT", "#5d7fa3"],
];

export function MotionLab() {
  const [count, setCount] = useState(1284);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const [done, setDone] = useState(0);
  const [error, setError] = useState("");
  const [tries, setTries] = useState(0);
  const [q, setQ] = useState("Product designer");
  const [ghostText, setGhostText] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [replay, setReplay] = useState(0);
  const [liked, setLiked] = useState(false);
  const [likes, setLikes] = useState(41);
  const [checks, setChecks] = useState([true, false, false]);

  return (
    <div className="mx-auto max-w-6xl px-4 py-10">
      <h1 className="font-display text-4xl font-semibold">Motion lab</h1>
      <p className="mt-1 text-muted">All 20 micro-interactions. Hover, click and type to try each one. Not shown on the live site.</p>
      <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Demo n={1} title="3D tilt" hint="Move the mouse over the card.">
          <Tilt className="w-full max-w-64 rounded-2xl">
            <div className="rounded-2xl bg-ink p-5 text-paper">
              <p className="text-xs text-paper/70">Fit score</p>
              <p className="font-display text-4xl font-semibold">86%</p>
              <p className="mt-2 text-sm text-paper/80">Senior Product Designer · Airbnb</p>
            </div>
          </Tilt>
        </Demo>

        <Demo n={2} title="Number pop-in" hint="Changed digits rise into place.">
          <div className="flex flex-col items-center gap-3">
            <NumberPop value={count} className="font-display text-5xl font-semibold" />
            <div className="flex gap-2">
              <button className={ghost} onClick={() => setCount((c) => c - 7)}>
                −7
              </button>
              <button className={btn} onClick={() => setCount((c) => c + 13)}>
                +13
              </button>
            </div>
          </div>
        </Demo>

        <Demo n={3} title="Text state swaps" hint="Click to switch between states.">
          <button className={btn} onClick={() => setSaved((s) => !s)}>
            <TextSwap text={saved ? "Saved to tracker" : "Save job"} />
          </button>
        </Demo>

        <Demo n={4} title="Confetti burst" hint="For a sent application or a passed test.">
          <button className={btn} onClick={(e) => confetti(e.currentTarget)}>
            Send application
          </button>
        </Demo>

        <Demo n={5} title="Gooey plus reveal" hint="Click the + : it melts into its actions.">
          <div className="pt-52">
            <GooeyPlus
              label="Create"
              actions={[
                {
                  label: "Write a post",
                  icon: <PenLine className="size-5" />,
                  onClick: () => toast("Write a post"),
                },
                {
                  label: "Add a photo",
                  icon: <ImagePlus className="size-5" />,
                  onClick: () => toast("Add a photo"),
                },
                {
                  label: "Hiring post",
                  icon: <Briefcase className="size-5" />,
                  onClick: () => toast("Hiring post"),
                },
              ]}
            />
          </div>
        </Demo>

        <Demo n={6} title="Icon swap" hint="Icons cross-fade with a blur.">
          <div className="flex gap-3">
            <button className={ghost} onClick={() => setSaved((s) => !s)} aria-label="Save">
              <IconSwap on={saved} off={<Bookmark className="size-5" />} onIcon={<BookmarkCheck className="size-5 text-signal-ink" />} />
            </button>
            <button
              className={ghost}
              onClick={() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              }}
            >
              <IconSwap on={copied} off={<Copy className="size-4" />} onIcon={<Check className="size-4" />} />
              <TextSwap text={copied ? "Copied" : "Copy link"} />
            </button>
          </div>
        </Demo>

        <Demo n={7} title="Success check" hint="The ring draws, then the tick.">
          <div className="flex flex-col items-center gap-3">
            {done ? <SuccessCheck key={done} size={72} className="text-ink" /> : <div className="size-[72px]" />}
            <button className={btn} onClick={() => setDone((d) => d + 1)}>
              Save settings
            </button>
          </div>
        </Demo>

        <Demo n={8} title="Avatar group hover" hint="Hover the faces.">
          <AvatarGroup>
            {PEOPLE.map(([i, c]) => (
              <span key={i} title={i} className="grid size-11 place-items-center rounded-full text-sm font-semibold text-white" style={{ background: c }}>
                {i}
              </span>
            ))}
          </AvatarGroup>
        </Demo>

        <Demo n={9} title="Card stack hover" hint="Hover the stack.">
          <CardStack className="w-56 pt-6">
            {["Airbnb · 86%", "Stripe · 81%", "Figma · 77%"].map((t, i) => (
              <div key={t} className={`rounded-2xl border p-4 shadow-[0_12px_32px_-18px_rgb(14_31_47/0.4)] ${i === 0 ? "bg-white" : "bg-[#f7f4ee]"}`}>
                <p className="text-xs text-muted">Best fit</p>
                <p className="font-semibold">{t}</p>
              </div>
            ))}
          </CardStack>
        </Demo>

        <Demo n={10} title="Error state shake" hint="Sign in with an empty password.">
          <form
            className="w-full max-w-64"
            onSubmit={(e) => {
              e.preventDefault();
              setTries((t) => t + 1);
              setError("Enter your password.");
            }}
          >
            <Shake trigger={tries}>
              <input type="password" placeholder="Password" className={`w-full rounded-xl border bg-white/70 px-3 py-2 ${error ? "border-[#b4532a]" : "border-line"}`} />
            </Shake>
            {error && <p className="mt-1 text-sm text-[#b4532a]">{error}</p>}
            <button className={`${btn} mt-3`}>Sign in</button>
          </form>
        </Demo>

        <Demo n={11} title="Input clear with dissolve" hint="Click × : the letters float off.">
          <div className="relative w-full max-w-64">
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              className="w-full rounded-full border border-line bg-white/70 py-2 pr-10 pl-4"
              style={{ color: ghostText ? "transparent" : undefined }}
            />
            {ghostText && <Dissolve text={ghostText} className="pl-4" onDone={() => setGhostText(null)} />}
            {q && (
              <button
                aria-label="Clear"
                className="absolute top-1/2 right-2 grid size-7 -translate-y-1/2 cursor-pointer place-items-center rounded-full text-muted hover:bg-ink-soft"
                onClick={() => {
                  setGhostText(q);
                  setQ("");
                }}
              >
                ×
              </button>
            )}
            {!q && !ghostText && (
              <button className="mt-2 text-sm text-signal-ink underline" onClick={() => setQ("Product designer")}>
                Type it back
              </button>
            )}
          </div>
        </Demo>

        <Demo n={12} title="Skeleton loader and reveal" hint="Shimmers while loading, then reveals.">
          <div className="w-full max-w-64">
            {loading ? (
              <div className="space-y-2">
                <Skeleton className="h-5 w-2/3" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-5/6" />
              </div>
            ) : (
              <div className="mx-reveal">
                <p className="font-semibold">Senior Product Designer</p>
                <p className="text-sm text-muted">Airbnb · Remote · 86% fit for you, because of your 6 years in design systems.</p>
              </div>
            )}
            <button className={`${ghost} mt-3`} onClick={() => setLoading((l) => !l)}>
              {loading ? "Finish loading" : "Load again"}
            </button>
          </div>
        </Demo>

        <Demo n={13} title="Text reveal" hint="Words arrive one by one.">
          <div className="text-center">
            <p className="font-display text-2xl font-semibold">
              <TextReveal key={replay} text="Your skills. Your next opportunity." />
            </p>
            <button className={`${ghost} mt-3`} onClick={() => setReplay((r) => r + 1)}>
              Replay
            </button>
          </div>
        </Demo>

        <Demo n={14} title="Shimmer text" hint="For short 'working on it' moments.">
          <p className="text-lg font-medium text-muted">
            <ShimmerText>Checking your resume against the job…</ShimmerText>
          </p>
        </Demo>

        <Demo n={15} title="Organic shimmer" hint="For longer AI work, like interview prep.">
          <OrganicShimmer className="grid h-32 w-full max-w-64 place-items-center rounded-2xl border bg-white/40">
            <ShimmerText className="text-sm font-medium text-ink">Writing your questions…</ShimmerText>
          </OrganicShimmer>
        </Demo>

        <Demo n={16} title="Dropdown menu morph" hint="The button grows into its menu.">
          <div className="flex w-full justify-end pr-6">
            <MorphMenu label="Account" button={<span className="grid size-11 place-items-center rounded-full bg-ink font-semibold text-paper">MC</span>}>
              {["Your profile", "Tracker", "Settings", "Sign out"].map((t, i) => (
                <button key={t} role="menuitem" style={{ "--i": i } as React.CSSProperties} className="block w-full cursor-pointer rounded-xl px-3 py-2 text-left text-sm hover:bg-white/10">
                  {t}
                </button>
              ))}
            </MorphMenu>
          </div>
        </Demo>

        <Demo n={17} title="Toast open / close" hint="Slides up, then leaves softly.">
          <div className="flex gap-2">
            <button className={btn} onClick={() => toast("Link copied")}>
              Show toast
            </button>
            <button className={ghost} onClick={() => toast("Couldn't save. Try again.", "error")}>
              Error toast
            </button>
          </div>
        </Demo>

        <Demo n={18} title="Like button" hint="Click the heart.">
          <LikeButton
            liked={liked}
            count={likes}
            onToggle={() => {
              setLiked(!liked);
              setLikes((n) => n + (liked ? -1 : 1));
            }}
          />
        </Demo>

        <Demo n={19} title="Learn more hover" hint="Hover the link.">
          <a href="#" className="mx-more inline-flex items-center gap-1 font-medium text-ink">
            See how fit scores work <ArrowRight className="size-4" aria-hidden="true" />
          </a>
        </Demo>

        <Demo n={20} title="Checkbox check" hint="Tick the boxes.">
          <div className="space-y-2">
            {["Resume attached", "Cover note written", "Portfolio link added"].map((t, i) => (
              <label key={t} className="flex cursor-pointer items-center gap-3">
                <Checkbox checked={checks[i]} onChange={() => setChecks((c) => c.map((v, j) => (j === i ? !v : v)))} />
                <span className={checks[i] ? "text-muted line-through decoration-1 transition-colors" : "transition-colors"}>{t}</span>
              </label>
            ))}
          </div>
        </Demo>
      </div>
    </div>
  );
}
