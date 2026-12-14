-- 068: Report posts and members, hide posts from people you blocked, and alert the team about new reports.
-- App Store rule 1.2 (user-generated content): members can report content and block people, and reports are acted on
-- quickly. Message reports and blocks already exist (db/066); this adds the rest.

-- ---------- Reports of posts and members ----------
create table if not exists public.content_reports (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('post', 'member')),
  post_id     uuid references public.posts (id) on delete set null,
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  reported_id uuid references public.profiles (id) on delete set null,
  reason      text not null default '' check (char_length(reason) <= 500),
  body_copy   text not null default '',
  created_at  timestamptz not null default now(),
  alerted_at  timestamptz
);
create index if not exists content_reports_alert_idx on public.content_reports (created_at) where alerted_at is null;
alter table public.content_reports enable row level security;
revoke all on public.content_reports from anon, authenticated;

alter table public.message_reports add column if not exists alerted_at timestamptz;
create index if not exists message_reports_alert_idx on public.message_reports (created_at) where alerted_at is null;

-- At most 20 reports a day per member, across posts, members and messages.
create or replace function private.reports_today(p_me uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select (select count(*) from public.content_reports where reporter_id = p_me and created_at > now() - interval '1 day')::integer
       + (select count(*) from public.message_reports where reporter_id = p_me and created_at > now() - interval '1 day')::integer;
$$;
revoke all on function private.reports_today(uuid) from public, anon, authenticated;

-- Report someone else's post; keeps a copy of the text in case it is deleted.
create or replace function public.report_post(p_post uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me   uuid := (select auth.uid());
  v_post record;
begin
  select p.id, p.author_id, p.body into v_post from public.posts p where p.id = p_post;
  if v_me is null or v_post.id is null or v_post.author_id is not distinct from v_me then raise exception 'not allowed'; end if;
  if private.reports_today(v_me) >= 20 then raise exception 'slow_down'; end if;
  if exists (select 1 from public.content_reports where reporter_id = v_me and post_id = p_post) then return; end if;
  insert into public.content_reports (kind, post_id, reporter_id, reported_id, reason, body_copy)
  values ('post', v_post.id, v_me, v_post.author_id, left(coalesce(p_reason, ''), 500), v_post.body);
end;
$$;
revoke all on function public.report_post(uuid, text) from public, anon;
grant execute on function public.report_post(uuid, text) to authenticated;

-- Report a member (their profile, name or photo).
create or replace function public.report_member(p_id uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
begin
  if v_me is null or p_id is null or p_id = v_me or not exists (select 1 from public.profiles where id = p_id) then raise exception 'not allowed'; end if;
  if private.reports_today(v_me) >= 20 then raise exception 'slow_down'; end if;
  if exists (select 1 from public.content_reports where reporter_id = v_me and kind = 'member' and reported_id = p_id and created_at > now() - interval '1 day') then return; end if;
  insert into public.content_reports (kind, reporter_id, reported_id, reason)
  values ('member', v_me, p_id, left(coalesce(p_reason, ''), 500));
end;
$$;
revoke all on function public.report_member(uuid, text) from public, anon;
grant execute on function public.report_member(uuid, text) to authenticated;

-- Undo a block (blocks: remove own already allows the delete; this is the same through one call).
create or replace function public.unblock_member(p_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.blocks where blocker_id = (select auth.uid()) and blocked_id = p_id;
$$;
revoke all on function public.unblock_member(uuid) from public, anon;
grant execute on function public.unblock_member(uuid) to authenticated;

-- ---------- Posts from people you blocked are hidden from you ----------
-- Members can read their own rows in blocks (db/066), so this needs no extra rights.
drop policy if exists "posts: members read" on public.posts;
create policy "posts: members read" on public.posts for select to authenticated using (
  author_id is null
  or not exists (select 1 from public.blocks b where b.blocker_id = (select auth.uid()) and b.blocked_id = posts.author_id)
);

-- ---------- New reports for the alert email (cron, server only) ----------
create or replace function public.report_alerts(p_secret text)
returns table (id uuid, kind text, created_at timestamptz, reason text, body_copy text, post_id uuid,
               reporter_id uuid, reporter_name text, reported_id uuid, reported_name text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_secret is null or p_secret is distinct from (select value from private.settings where key = 'post_review_secret') then
    raise exception 'not allowed';
  end if;
  return query
    select r.id, r.kind, r.created_at, r.reason, r.body_copy, r.post_id, r.reporter_id, coalesce(a.full_name, ''), r.reported_id, coalesce(b.full_name, '')
    from public.content_reports r
    left join public.profiles a on a.id = r.reporter_id
    left join public.profiles b on b.id = r.reported_id
    where r.alerted_at is null
    union all
    select m.id, 'message'::text, m.created_at, m.reason, m.body_copy, null::uuid, m.reporter_id, coalesce(a.full_name, ''), m.reported_id, coalesce(b.full_name, '')
    from public.message_reports m
    left join public.profiles a on a.id = m.reporter_id
    left join public.profiles b on b.id = m.reported_id
    where m.alerted_at is null
    order by 3
    limit 200;
end;
$$;
revoke all on function public.report_alerts(text) from public, anon, authenticated;

create or replace function public.report_alerts_sent(p_secret text, p_ids uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_secret is null or p_secret is distinct from (select value from private.settings where key = 'post_review_secret') then
    raise exception 'not allowed';
  end if;
  update public.content_reports set alerted_at = now() where id = any (p_ids) and alerted_at is null;
  update public.message_reports set alerted_at = now() where id = any (p_ids) and alerted_at is null;
end;
$$;
revoke all on function public.report_alerts_sent(text, uuid[]) from public, anon, authenticated;
