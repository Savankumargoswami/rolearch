"use server";

import { after } from "next/server";
import { t } from "@/i18n";
import { messagingOn, pushTo } from "@/lib/messaging";
import { addComment, comments, deleteComment, reportComment, setLike, type CommentResult } from "@/lib/post-engagement";
import { publishPost, tellAuthor, type PostResult } from "@/lib/post-publish";
import type { Comment } from "@/lib/social";
import { createClient } from "@/lib/supabase/server";

async function currentUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  return { supabase, user };
}


const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Report someone else's post to the Rolearch team (db/068). */
export async function reportPost(id: string): Promise<{ ok: boolean }> {
  if (!UUID.test(id)) return { ok: false };
  const { supabase, user } = await currentUser();
  if (!user) return { ok: false };
  const { error } = await supabase.rpc("report_post", { p_post: id, p_reason: "" });
  if (error) console.error("[posts] report failed:", error.message);
  return { ok: !error };
}

/** Report a member (their profile, name or photo) to the Rolearch team. */
export async function reportMember(id: string): Promise<{ ok: boolean }> {
  if (!UUID.test(id)) return { ok: false };
  const { supabase, user } = await currentUser();
  if (!user || user.id === id) return { ok: false };
  const { error } = await supabase.rpc("report_member", { p_id: id, p_reason: "" });
  if (error) console.error("[posts] member report failed:", error.message);
  return { ok: !error };
}

export async function createPost(form: FormData): Promise<PostResult> {
  const { supabase, user } = await currentUser();
  if (!user) return { ok: false, message: t("profile.errSignedOut") };
  return publishPost(supabase, user, form);
}

export async function deletePost(id: string): Promise<PostResult> {
  const { supabase, user } = await currentUser();
  if (!user) return { ok: false, message: t("profile.errSignedOut") };
  const { data } = await supabase.from("posts").select("images").eq("id", id).eq("author_id", user.id).maybeSingle();
  if (!data) return { ok: false, message: t("posts.errSave") };
  const { error } = await supabase.from("posts").delete().eq("id", id).eq("author_id", user.id);
  if (error) return { ok: false, message: t("posts.errSave") };
  const images = (data.images as string[] | null) ?? [];
  if (images.length) await supabase.storage.from("post-images").remove(images);
  return { ok: true };
}

export async function setFollow(profileId: string, follow: boolean): Promise<PostResult> {
  const { supabase, user } = await currentUser();
  if (!user) return { ok: false, message: t("profile.errSignedOut") };
  if (profileId === user.id) return { ok: false, message: t("posts.errSave") };
  const { error } = follow
    ? await supabase.from("follows").upsert({ follower_id: user.id, following_id: profileId }, { ignoreDuplicates: true })
    : await supabase.from("follows").delete().eq("follower_id", user.id).eq("following_id", profileId);
  if (error) {
    if (error.message.includes("blocked")) return { ok: false, message: t("social.errBlocked") };
    if (error.message.includes("slow_down")) return { ok: false, message: t("social.errSlowDown") };
    return { ok: false, message: t("posts.errFollow") };
  }
  // The database already wrote the in-app notification (db/066); this sends it to their phone or desktop too.
  if (follow && messagingOn) {
    const [{ data: me }, { data: back }] = await Promise.all([
      supabase.from("profiles").select("full_name").eq("id", user.id).maybeSingle(),
      supabase.from("follows").select("follower_id").eq("follower_id", profileId).eq("following_id", user.id).maybeSingle(),
    ]);
    const name = me?.full_name || t("social.member");
    after(() =>
      back
        ? pushTo(profileId, { title: t("notify.pushMutual", { name }), body: t("notify.pushMutualBody"), url: `/messages/${user.id}`, tag: `follow-${user.id}` })
        : pushTo(profileId, { title: t("notify.pushFollow", { name }), body: t("notify.pushFollowBody"), url: "/notifications", tag: `follow-${user.id}` }),
    );
  }
  return { ok: true };
}

/** Says (or takes back) that the signed-in member is interested in a hiring post; the author gets an email. */
export async function setInterest(postId: string, interested: boolean): Promise<PostResult> {
  const { supabase, user } = await currentUser();
  if (!user) return { ok: false, message: t("profile.errSignedOut") };
  if (!/^[0-9a-f-]{36}$/i.test(postId)) return { ok: false, message: t("posts.errSave") };
  if (!interested) {
    await supabase.from("post_interest").delete().eq("post_id", postId).eq("user_id", user.id);
    return { ok: true };
  }
  const { error } = await supabase.from("post_interest").insert({ post_id: postId, user_id: user.id });
  // Already interested (primary key) is fine; anything else (own post, not a hiring post) is refused by the policy.
  if (error && error.code !== "23505") {
    console.error("[posts] interest failed:", error.message);
    return { ok: false, message: t("posts.errSave") };
  }
  if (!error) await tellAuthor(supabase, postId, user.id);
  return { ok: true };
}

/** Likes or unlikes a post; returns the new count. */
export async function likePost(postId: string, like: boolean): Promise<{ ok: boolean; likes?: number }> {
  const { supabase, user } = await currentUser();
  if (!user) return { ok: false };
  const likes = await setLike(supabase, user.id, postId, like);
  return likes === null ? { ok: false } : { ok: true, likes };
}

export async function loadComments(postId: string): Promise<Comment[]> {
  const { supabase, user } = await currentUser();
  return user ? comments(supabase, postId) : [];
}

export async function postComment(postId: string, body: string): Promise<CommentResult> {
  const { supabase, user } = await currentUser();
  if (!user) return { ok: false, message: t("profile.errSignedOut") };
  return addComment(supabase, user.id, postId, body);
}

export async function removeComment(commentId: string): Promise<{ ok: boolean }> {
  const { supabase, user } = await currentUser();
  return { ok: Boolean(user) && (await deleteComment(supabase, commentId)) };
}

export async function flagComment(commentId: string): Promise<{ ok: boolean }> {
  const { supabase, user } = await currentUser();
  return { ok: Boolean(user) && (await reportComment(supabase, commentId)) };
}
