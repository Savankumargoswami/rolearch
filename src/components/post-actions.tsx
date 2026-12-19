"use client";

import { Flag, Loader2, MessageCircle, Send, Share2, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { flagComment, likePost, loadComments, postComment, removeComment } from "@/app/posts/actions";
import { LikeButton, toast } from "@/components/micro";
import type { Comment } from "@/lib/social";
import { Avatar } from "./avatar";

const SITE = "https://www.rolearch.com";

/** Like, comment and share under a post. Comments load when opened (or straight away on the post's own page). */
export function PostActions({
  postId,
  likes,
  liked,
  comments: commentCount,
  viewerId,
  postAuthorId,
  initial,
}: {
  postId: string;
  likes: number;
  liked: boolean;
  comments: number;
  viewerId: string;
  postAuthorId: string;
  /** The post's own page passes its comments, already loaded, and shows them open. */
  initial?: Comment[];
}) {
  const [like, setLike] = useState({ on: liked, n: likes });
  const [shown, setShown] = useState(Boolean(initial));
  const [list, setList] = useState<Comment[] | null>(initial ?? null);
  const [count, setCount] = useState(commentCount);
  const [, start] = useTransition();

  const toggleComments = () => {
    setShown(!shown);
    if (!shown && list === null) start(async () => setList(await loadComments(postId)));
  };

  const toggleLike = () => {
    const next = { on: !like.on, n: like.n + (like.on ? -1 : 1) };
    setLike(next);
    start(async () => {
      const res = await likePost(postId, next.on);
      if (res.ok && res.likes !== undefined) setLike({ on: next.on, n: res.likes });
      else {
        setLike(like);
        toast("That didn’t work. Try again.", "error");
      }
    });
  };

  const share = async () => {
    const url = `${SITE}/posts/${postId}`;
    try {
      if (navigator.share) await navigator.share({ title: "A post on Rolearch", url });
      else {
        await navigator.clipboard.writeText(url);
        toast("Link copied");
      }
    } catch {
      // The member closed the share sheet.
    }
  };

  const btn = "inline-flex min-h-10 cursor-pointer items-center gap-1.5 rounded-full px-3 text-sm font-medium text-ink transition-colors hover:bg-ink-soft active:scale-[0.96]";
  return (
    <div className="mt-3 border-t border-line pt-2">
      <div className="flex items-center gap-1">
        <LikeButton liked={like.on} count={like.n} onToggle={toggleLike} label={like.on ? "Unlike" : "Like"} />
        <button type="button" className={btn} aria-expanded={shown} onClick={toggleComments}>
          <MessageCircle aria-hidden="true" className="size-5" />
          <span className="tabular-nums">{count}</span>
          <span className="sr-only">comments</span>
        </button>
        <button type="button" className={`${btn} ms-auto`} onClick={share}>
          <Share2 aria-hidden="true" className="size-5" />
          Share
        </button>
      </div>
      {shown && (
        <Comments
          postId={postId}
          list={list}
          viewerId={viewerId}
          postAuthorId={postAuthorId}
          onAdd={(c) => {
            setList((l) => [...(l ?? []), c]);
            setCount((n) => n + 1);
          }}
          onRemove={(id) => {
            setList((l) => l?.filter((c) => c.id !== id) ?? null);
            setCount((n) => Math.max(0, n - 1));
          }}
        />
      )}
    </div>
  );
}

function Comments({
  postId,
  list,
  viewerId,
  postAuthorId,
  onAdd,
  onRemove,
}: {
  postId: string;
  list: Comment[] | null;
  viewerId: string;
  postAuthorId: string;
  onAdd: (c: Comment) => void;
  onRemove: (id: string) => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  const send = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || pending) return;
    start(async () => {
      const res = await postComment(postId, text);
      if (res.ok) {
        onAdd(res.comment);
        setText("");
        setError("");
      } else setError(res.message);
    });
  };
  return (
    <div className="mt-2">
      {list === null ? (
        <p className="flex items-center gap-2 py-3 text-sm text-muted">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" /> Loading comments
        </p>
      ) : list.length === 0 ? (
        <p className="py-3 text-sm text-muted">No comments yet. Be the first.</p>
      ) : (
        <ul className="flex flex-col gap-3 py-3">
          {list.map((c) => (
            <CommentRow key={c.id} c={c} canDelete={c.author.id === viewerId || postAuthorId === viewerId} canReport={c.author.id !== viewerId} onRemove={onRemove} />
          ))}
        </ul>
      )}
      <form onSubmit={send} className="flex items-end gap-2">
        <label className="sr-only" htmlFor={`comment-${postId}`}>
          Write a comment
        </label>
        <textarea
          id={`comment-${postId}`}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={1000}
          rows={1}
          placeholder="Write a comment"
          className="min-h-11 flex-1 resize-y rounded-2xl border border-line bg-paper px-4 py-2.5 text-[15px] outline-none focus:border-ink"
        />
        <button
          type="submit"
          disabled={pending || !text.trim()}
          aria-label="Post comment"
          className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-full bg-ink text-paper transition-colors hover:bg-ink-hover active:scale-[0.96] disabled:opacity-50"
        >
          {pending ? <Loader2 aria-hidden="true" className="size-4 animate-spin" /> : <Send aria-hidden="true" className="size-4" />}
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-2 text-sm text-[#b4532a]">
          {error}
        </p>
      )}
    </div>
  );
}

function CommentRow({ c, canDelete, canReport, onRemove }: { c: Comment; canDelete: boolean; canReport: boolean; onRemove: (id: string) => void }) {
  const [pending, start] = useTransition();
  const remove = () =>
    start(async () => {
      if (!confirm("Delete this comment?")) return;
      const res = await removeComment(c.id);
      if (res.ok) onRemove(c.id);
      else toast("That didn’t work. Try again.", "error");
    });
  const report = () =>
    start(async () => {
      const res = await flagComment(c.id);
      toast(res.ok ? "Reported. Thanks, the Rolearch team will review it." : "That didn’t work. Try again.", res.ok ? "ok" : "error");
    });
  const icon = "grid size-8 cursor-pointer place-items-center rounded-full text-muted hover:bg-ink-soft hover:text-ink disabled:opacity-50";
  return (
    <li className="flex gap-2.5">
      <Link href={`/u/${c.author.id}`} className="shrink-0 rounded-full">
        <Avatar url={c.author.avatarUrl} name={c.author.name} size={32} />
      </Link>
      <div className="min-w-0 flex-1 rounded-2xl bg-ink-soft px-3.5 py-2">
        <p className="text-sm">
          <Link href={`/u/${c.author.id}`} className="font-semibold hover:underline">
            {c.author.name}
          </Link>
          <span className="text-muted"> · {c.ago}</span>
        </p>
        <p className="mt-0.5 text-[15px] leading-relaxed whitespace-pre-line break-words">{c.body}</p>
      </div>
      <div className="flex shrink-0 flex-col">
        {canDelete && (
          <button type="button" className={icon} disabled={pending} onClick={remove} aria-label="Delete comment" title="Delete comment">
            <Trash2 aria-hidden="true" className="size-4" />
          </button>
        )}
        {canReport && (
          <button type="button" className={icon} disabled={pending} onClick={report} aria-label="Report comment" title="Report comment">
            <Flag aria-hidden="true" className="size-4" />
          </button>
        )}
      </div>
    </li>
  );
}
