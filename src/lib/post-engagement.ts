// Likes, comments and comment reports (db/074). Shared by the website (server actions) and the phone app
// (/api/app/posts/{id}...), so both follow the same rules.
import "server-only";
import { reviewComment } from "./post-review";
import { listComments, type Comment } from "./social";
import type { createClient } from "./supabase/server";

type Supabase = Awaited<ReturnType<typeof createClient>>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (id: string) => UUID.test(id);

export type CommentResult = { ok: true; comment: Comment } | { ok: false; rejected?: boolean; message: string };

/** Likes or unlikes a post. Returns the new like count, or null if it didn't work. */
export async function setLike(supabase: Supabase, userId: string, postId: string, like: boolean): Promise<number | null> {
  if (!isId(postId)) return null;
  const { error } = like
    ? await supabase.from("post_likes").insert({ post_id: postId, user_id: userId })
    : await supabase.from("post_likes").delete().eq("post_id", postId).eq("user_id", userId);
  // Liking twice (primary key) is fine; anything else (a hidden post) is refused by the policy.
  if (error && error.code !== "23505") {
    console.error("[posts] like failed:", error.message);
    return null;
  }
  const { count } = await supabase.from("post_likes").select("post_id", { count: "exact", head: true }).eq("post_id", postId);
  return count ?? 0;
}

/** Reviews a comment, and only if it's fine adds it under the post. */
export async function addComment(supabase: Supabase, userId: string, postId: string, raw: string): Promise<CommentResult> {
  const body = raw.trim();
  if (!isId(postId)) return { ok: false, message: "That post is gone." };
  if (!body) return { ok: false, message: "Write a comment first." };
  if (body.length > 1000) return { ok: false, message: "Keep comments under 1,000 characters." };
  const { data: post } = await supabase.from("posts").select("body").eq("id", postId).maybeSingle();
  if (!post) return { ok: false, message: "That post is gone." };

  const review = await reviewComment(body, post.body as string);
  if ("error" in review) return { ok: false, message: review.error === "unavailable" ? "Comments are switched off right now." : "Couldn't check your comment. Try again." };
  if (!review.allowed) return { ok: false, rejected: true, message: review.reason };

  const { data: id, error } = await supabase.rpc("add_comment", { p_secret: process.env.POST_REVIEW_SECRET, p_post: postId, p_body: body });
  if (error || typeof id !== "string") {
    if (error?.message.includes("slow_down")) return { ok: false, message: "You've commented a lot in the last hour. Try again later." };
    if (error?.message.includes("blocked")) return { ok: false, message: "You can't comment on this post." };
    console.error("[posts] comment failed:", error?.message);
    return { ok: false, message: "Couldn't post your comment. Try again." };
  }
  const { data: me } = await supabase.from("profiles").select("full_name, headline, avatar_url").eq("id", userId).maybeSingle();
  return {
    ok: true,
    comment: { id, body, ago: "now", author: { id: userId, name: me?.full_name || "Rolearch member", headline: me?.headline ?? "", avatarUrl: me?.avatar_url ?? "" } },
  };
}

export async function comments(supabase: Supabase, postId: string): Promise<Comment[]> {
  return isId(postId) ? listComments(supabase, postId) : [];
}

/** Deletes a comment: your own, or any comment on your post (row-level security checks which). */
export async function deleteComment(supabase: Supabase, commentId: string): Promise<boolean> {
  if (!isId(commentId)) return false;
  const { data, error } = await supabase.from("post_comments").delete().eq("id", commentId).select("id");
  if (error) console.error("[posts] comment delete failed:", error.message);
  return !error && (data?.length ?? 0) > 0;
}

/** Reports someone else's comment to the Rolearch team. */
export async function reportComment(supabase: Supabase, commentId: string): Promise<boolean> {
  if (!isId(commentId)) return false;
  const { error } = await supabase.rpc("report_comment", { p_comment: commentId, p_reason: "" });
  if (error) console.error("[posts] comment report failed:", error.message);
  return !error;
}
