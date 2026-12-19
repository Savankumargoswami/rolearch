import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import { PostCard } from "@/components/post-card";
import { getPost, listComments, viewerId } from "@/lib/social";
import { createClient } from "@/lib/supabase/server";

// One post with its comments: where a shared post link opens. Posts are for members, so visitors sign in first.
export const metadata: Metadata = { title: "Post", robots: { index: false } };

type Params = Promise<{ id: string }>;

export default function PostPage({ params }: { params: Params }) {
  return (
    <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6 sm:py-14">
      <Link href="/feed" className="text-sm font-medium text-muted underline-offset-4 hover:text-ink hover:underline">
        ← All posts
      </Link>
      <Suspense fallback={<div className="mt-6 h-64 animate-pulse rounded-2xl bg-ink-soft" aria-hidden="true" />}>
        <OnePost params={params} />
      </Suspense>
    </div>
  );
}

async function OnePost({ params }: { params: Params }) {
  const { id } = await params;
  const supabase = await createClient();
  const me = await viewerId(supabase);
  if (!me) redirect(`/signin?next=${encodeURIComponent(`/posts/${id}`)}`);
  const post = await getPost(supabase, id);
  if (!post) notFound();
  const comments = await listComments(supabase, post.id);
  return (
    <div className="mt-6">
      <PostCard post={post} viewerId={me} comments={comments} />
    </div>
  );
}
