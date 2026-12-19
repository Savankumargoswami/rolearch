-- 074: Likes and comments on posts, and reports of comments. Run after 068_reports.sql. Safe to re-run.
-- Comments are user content, so they get the same protections as posts (App Store rule 1.2, Google Play UGC policy):
-- a quick server review before they go up, report, delete (your own, or any on your post), and nothing from people
-- you blocked.

-- ---------- Likes ----------
create table if not exists public.post_likes (
  post_id    uuid not null references public.posts (id) on delete cascade,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);
create index if not exists post_likes_user_idx on public.post_likes (user_id);
alter table public.post_likes enable row level security;
revoke all on public.post_likes from anon, authenticated;
grant select, insert, delete on public.post_likes to authenticated;

drop policy if exists "likes: members read" on public.post_likes;
create policy "likes: members read" on public.post_likes for select to authenticated using (true);
-- The posts policy (db/068) applies inside the check, so a post from someone you blocked can't be liked.
drop policy if exists "likes: like as yourself" on public.post_likes;
create policy "likes: like as yourself" on public.post_likes for insert to authenticated
  with check (user_id = (select auth.uid()) and exists (select 1 from public.posts as p where p.id = post_id));
drop policy if exists "likes: unlike as yourself" on public.post_likes;
create policy "likes: unlike as yourself" on public.post_likes for delete to authenticated
  using (user_id = (select auth.uid()));

-- ---------- Comments ----------
-- Members read and delete comments directly, but add them only through add_comment (after the server's review).
create table if not exists public.post_comments (
  id         uuid primary key default gen_random_uuid(),
  post_id    uuid not null references public.posts (id) on delete cascade,
  author_id  uuid not null references public.profiles (id) on delete cascade,
  body       text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists post_comments_post_idx on public.post_comments (post_id, created_at);
create index if not exists post_comments_author_idx on public.post_comments (author_id, created_at desc);
alter table public.post_comments enable row level security;
revoke all on public.post_comments from anon, authenticated;
grant select, delete on public.post_comments to authenticated;

drop policy if exists "comments: members read" on public.post_comments;
create policy "comments: members read" on public.post_comments for select to authenticated using (
  exists (select 1 from public.posts as p where p.id = post_id)
  and not exists (select 1 from public.blocks b where b.blocker_id = (select auth.uid()) and b.blocked_id = post_comments.author_id)
);
drop policy if exists "comments: delete own or on your post" on public.post_comments;
create policy "comments: delete own or on your post" on public.post_comments for delete to authenticated using (
  author_id = (select auth.uid())
  or exists (select 1 from public.posts as p where p.id = post_id and p.author_id = (select auth.uid()))
);

create or replace function public.add_comment(p_secret text, p_post uuid, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me     uuid := (select auth.uid());
  v_author uuid;
  v_id     uuid;
begin
  if v_me is null then raise exception 'not signed in'; end if;
  if p_secret is null or p_secret is distinct from (select value from private.settings where key = 'post_review_secret') then
    raise exception 'comment was not reviewed';
  end if;
  select p.author_id into v_author from public.posts p where p.id = p_post;
  if not found then raise exception 'not allowed'; end if;
  if v_author is not null and exists (
    select 1 from public.blocks b where (b.blocker_id = v_author and b.blocked_id = v_me) or (b.blocker_id = v_me and b.blocked_id = v_author)
  ) then raise exception 'blocked'; end if;
  if (select count(*) from public.post_comments c where c.author_id = v_me and c.created_at > now() - interval '1 hour') >= 30 then
    raise exception 'slow_down';
  end if;
  insert into public.post_comments (post_id, author_id, body) values (p_post, v_me, btrim(p_body)) returning id into v_id;
  return v_id;
end;
$$;
revoke all on function public.add_comment(text, uuid, text) from public, anon;
grant execute on function public.add_comment(text, uuid, text) to authenticated;

-- ---------- Reports of comments ----------
alter table public.content_reports add column if not exists comment_id uuid references public.post_comments (id) on delete set null;
alter table public.content_reports drop constraint if exists content_reports_kind_check;
alter table public.content_reports add constraint content_reports_kind_check check (kind in ('post', 'member', 'comment'));

-- Report someone else's comment; keeps a copy of the text in case it is deleted.
create or replace function public.report_comment(p_comment uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
  v_c  record;
begin
  select c.id, c.post_id, c.author_id, c.body into v_c from public.post_comments c where c.id = p_comment;
  if v_me is null or v_c.id is null or v_c.author_id = v_me then raise exception 'not allowed'; end if;
  if private.reports_today(v_me) >= 20 then raise exception 'slow_down'; end if;
  if exists (select 1 from public.content_reports where reporter_id = v_me and comment_id = p_comment) then return; end if;
  insert into public.content_reports (kind, post_id, comment_id, reporter_id, reported_id, reason, body_copy)
  values ('comment', v_c.post_id, v_c.id, v_me, v_c.author_id, left(coalesce(p_reason, ''), 500), v_c.body);
end;
$$;
revoke all on function public.report_comment(uuid, text) from public, anon;
grant execute on function public.report_comment(uuid, text) to authenticated;
