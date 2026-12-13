-- 066: follow notifications and direct messages between members who follow each other.
--   * Following someone sends them a notification ("Maya started following you", with Follow back). When the follow
--     makes it mutual, both get "You follow each other" and can message.
--   * Messages: one conversation per pair of members, text only. Sending goes through send_message(), which checks
--     that both follow each other, that neither blocked the other, and the rate limits. Members can't insert directly.
--   * Blocks (either way: no messages, no follows) and reports (a copy of the reported text, read only by the server).
-- Run after 065. Safe to re-run.

-- ---------- Notifications ----------
create table if not exists public.notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (id) on delete cascade,
  kind       text not null check (kind in ('follow', 'mutual')),
  actor_id   uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  read_at    timestamptz
);
create index if not exists notifications_user_idx on public.notifications (user_id, created_at desc);
alter table public.notifications enable row level security;
revoke all on public.notifications from anon, authenticated;
grant select on public.notifications to authenticated;
drop policy if exists "notifications: read own" on public.notifications;
create policy "notifications: read own" on public.notifications for select to authenticated using (user_id = (select auth.uid()));

-- ---------- Blocks ----------
create table if not exists public.blocks (
  blocker_id uuid not null references public.profiles (id) on delete cascade,
  blocked_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (blocker_id, blocked_id),
  check (blocker_id <> blocked_id)
);
create index if not exists blocks_blocked_idx on public.blocks (blocked_id);
alter table public.blocks enable row level security;
revoke all on public.blocks from anon, authenticated;
grant select, delete on public.blocks to authenticated;
drop policy if exists "blocks: read own" on public.blocks;
create policy "blocks: read own" on public.blocks for select to authenticated using (blocker_id = (select auth.uid()));
drop policy if exists "blocks: remove own" on public.blocks;
create policy "blocks: remove own" on public.blocks for delete to authenticated using (blocker_id = (select auth.uid()));

-- ---------- Follows: limits and the notification triggers ----------
create or replace function private.follows_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if exists (select 1 from public.blocks b where (b.blocker_id = new.follower_id and b.blocked_id = new.following_id)
                                              or (b.blocker_id = new.following_id and b.blocked_id = new.follower_id)) then
    raise exception 'blocked';
  end if;
  if (select count(*) from public.follows f where f.follower_id = new.follower_id and f.created_at > now() - interval '1 day') >= 200 then
    raise exception 'slow_down';
  end if;
  return new;
end;
$$;

create or replace function private.follows_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- At most one follow notification per person per day, however often they follow and unfollow.
    if not exists (select 1 from public.notifications n where n.user_id = new.following_id and n.actor_id = new.follower_id
                     and n.kind = 'follow' and n.created_at > now() - interval '1 day') then
      insert into public.notifications (user_id, kind, actor_id) values (new.following_id, 'follow', new.follower_id);
    end if;
    if exists (select 1 from public.follows f where f.follower_id = new.following_id and f.following_id = new.follower_id) then
      -- Now mutual: both can message. The follow-back notification is replaced by this one.
      delete from public.notifications n where n.user_id = new.following_id and n.actor_id = new.follower_id and n.kind = 'follow' and n.read_at is null;
      insert into public.notifications (user_id, kind, actor_id)
      select u, 'mutual', a from (values (new.following_id, new.follower_id), (new.follower_id, new.following_id)) as v(u, a)
      where not exists (select 1 from public.notifications n where n.user_id = v.u and n.actor_id = v.a and n.kind = 'mutual' and n.created_at > now() - interval '1 day');
    end if;
    return new;
  end if;
  -- Unfollow: take back notifications the other person hasn't seen yet.
  delete from public.notifications n
  where n.read_at is null
    and ((n.user_id = old.following_id and n.actor_id = old.follower_id) or (n.kind = 'mutual' and n.user_id = old.follower_id and n.actor_id = old.following_id));
  return old;
end;
$$;

drop trigger if exists follows_guard on public.follows;
create trigger follows_guard before insert on public.follows for each row execute function private.follows_guard();
drop trigger if exists follows_notify on public.follows;
create trigger follows_notify after insert or delete on public.follows for each row execute function private.follows_notify();

-- ---------- Conversations and messages ----------
create table if not exists public.conversations (
  id              uuid primary key default gen_random_uuid(),
  user_a          uuid not null references public.profiles (id) on delete cascade,
  user_b          uuid not null references public.profiles (id) on delete cascade,
  created_by      uuid not null references public.profiles (id) on delete cascade,
  created_at      timestamptz not null default now(),
  last_message_at timestamptz not null default now(),
  last_sender     uuid,
  last_preview    text not null default '',
  a_read_at       timestamptz,
  b_read_at       timestamptz,
  check (user_a < user_b),
  unique (user_a, user_b)
);
create index if not exists conversations_b_idx on public.conversations (user_b, last_message_at desc);
create index if not exists conversations_a_idx on public.conversations (user_a, last_message_at desc);
alter table public.conversations enable row level security;
revoke all on public.conversations from anon, authenticated;
grant select on public.conversations to authenticated;
drop policy if exists "conversations: members read" on public.conversations;
create policy "conversations: members read" on public.conversations for select to authenticated
  using ((select auth.uid()) in (user_a, user_b));

create table if not exists public.messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  sender_id       uuid not null references public.profiles (id) on delete cascade,
  body            text not null check (char_length(body) between 1 and 2000),
  created_at      timestamptz not null default now()
);
create index if not exists messages_conversation_idx on public.messages (conversation_id, created_at desc);
create index if not exists messages_sender_idx on public.messages (sender_id, created_at desc);
alter table public.messages enable row level security;
revoke all on public.messages from anon, authenticated;
grant select, delete on public.messages to authenticated;
drop policy if exists "messages: members read" on public.messages;
create policy "messages: members read" on public.messages for select to authenticated
  using (exists (select 1 from public.conversations c where c.id = conversation_id and (select auth.uid()) in (c.user_a, c.user_b)));
drop policy if exists "messages: delete own" on public.messages;
create policy "messages: delete own" on public.messages for delete to authenticated using (sender_id = (select auth.uid()));

-- A deleted message must not linger as the inbox preview.
create or replace function private.messages_after_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.conversations c
  set last_preview = coalesce(m.body_preview, ''), last_sender = m.sender_id
  from (select left(x.body, 140) as body_preview, x.sender_id from public.messages x
        where x.conversation_id = old.conversation_id order by x.created_at desc limit 1) m
  where c.id = old.conversation_id;
  if not found then
    update public.conversations set last_preview = '', last_sender = null where id = old.conversation_id;
  end if;
  return old;
end;
$$;
drop trigger if exists messages_after_delete on public.messages;
create trigger messages_after_delete after delete on public.messages for each row execute function private.messages_after_delete();

create table if not exists public.message_reports (
  id          uuid primary key default gen_random_uuid(),
  message_id  uuid references public.messages (id) on delete set null,
  reporter_id uuid not null references public.profiles (id) on delete cascade,
  reported_id uuid references public.profiles (id) on delete set null,
  reason      text not null default '' check (char_length(reason) <= 500),
  body_copy   text not null,
  created_at  timestamptz not null default now()
);
alter table public.message_reports enable row level security;
revoke all on public.message_reports from anon, authenticated;

-- Message and follow notification settings (a row only once the member changes one).
create table if not exists public.notify_prefs (
  user_id         uuid primary key references public.profiles (id) on delete cascade,
  email_messages  boolean not null default true,
  push_social     boolean not null default true,
  last_emailed_at timestamptz
);
alter table public.notify_prefs enable row level security;
revoke all on public.notify_prefs from anon, authenticated;
grant select (user_id, email_messages, push_social), insert (user_id, email_messages, push_social),
      update (email_messages, push_social) on public.notify_prefs to authenticated;
drop policy if exists "notify_prefs: read own" on public.notify_prefs;
create policy "notify_prefs: read own" on public.notify_prefs for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "notify_prefs: add own" on public.notify_prefs;
create policy "notify_prefs: add own" on public.notify_prefs for insert to authenticated with check (user_id = (select auth.uid()));
drop policy if exists "notify_prefs: change own" on public.notify_prefs;
create policy "notify_prefs: change own" on public.notify_prefs for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- ---------- Functions ----------
-- Whether two members can message: both follow each other and neither blocked the other.
create or replace function public.can_message(p_with uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select (select auth.uid()) is not null and p_with <> (select auth.uid())
    and exists (select 1 from public.follows where follower_id = (select auth.uid()) and following_id = p_with)
    and exists (select 1 from public.follows where follower_id = p_with and following_id = (select auth.uid()))
    and not exists (select 1 from public.blocks where (blocker_id = (select auth.uid()) and blocked_id = p_with)
                                                   or (blocker_id = p_with and blocked_id = (select auth.uid())));
$$;
revoke all on function public.can_message(uuid) from public, anon;
grant execute on function public.can_message(uuid) to authenticated;

-- Sends a message; returns the conversation's id. Errors: not_mutual, blocked, slow_down, bad_body.
create or replace function public.send_message(p_to uuid, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me   uuid := (select auth.uid());
  v_body text := btrim(coalesce(p_body, ''));
  v_a    uuid;
  v_b    uuid;
  v_id   uuid;
begin
  if v_me is null then raise exception 'not signed in'; end if;
  if p_to is null or p_to = v_me then raise exception 'not_mutual'; end if;
  if char_length(v_body) < 1 or char_length(v_body) > 2000 then raise exception 'bad_body'; end if;
  if exists (select 1 from public.blocks where (blocker_id = v_me and blocked_id = p_to) or (blocker_id = p_to and blocked_id = v_me)) then
    raise exception 'blocked';
  end if;
  if not exists (select 1 from public.follows where follower_id = v_me and following_id = p_to)
     or not exists (select 1 from public.follows where follower_id = p_to and following_id = v_me) then
    raise exception 'not_mutual';
  end if;
  if (select count(*) from public.messages where sender_id = v_me and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'slow_down';
  end if;

  v_a := least(v_me, p_to);
  v_b := greatest(v_me, p_to);
  select id into v_id from public.conversations where user_a = v_a and user_b = v_b;
  if v_id is null then
    if (select count(*) from public.conversations where created_by = v_me and created_at > now() - interval '1 day') >= 10 then
      raise exception 'slow_down';
    end if;
    insert into public.conversations (user_a, user_b, created_by) values (v_a, v_b, v_me)
    on conflict (user_a, user_b) do nothing returning id into v_id;
    if v_id is null then select id into v_id from public.conversations where user_a = v_a and user_b = v_b; end if;
  end if;

  insert into public.messages (conversation_id, sender_id, body) values (v_id, v_me, v_body);
  update public.conversations
  set last_message_at = now(), last_sender = v_me, last_preview = left(v_body, 140),
      a_read_at = case when v_me = v_a then now() else a_read_at end,
      b_read_at = case when v_me = v_b then now() else b_read_at end
  where id = v_id;
  return v_id;
end;
$$;
revoke all on function public.send_message(uuid, text) from public, anon;
grant execute on function public.send_message(uuid, text) to authenticated;

create or replace function public.mark_conversation_read(p_with uuid)
returns void
language sql
security definer
set search_path = ''
as $$
  update public.conversations
  set a_read_at = case when user_a = (select auth.uid()) then now() else a_read_at end,
      b_read_at = case when user_b = (select auth.uid()) then now() else b_read_at end
  where user_a = least((select auth.uid()), p_with) and user_b = greatest((select auth.uid()), p_with);
$$;
revoke all on function public.mark_conversation_read(uuid) from public, anon;
grant execute on function public.mark_conversation_read(uuid) to authenticated;

create or replace function public.mark_notifications_read()
returns void
language sql
security definer
set search_path = ''
as $$
  update public.notifications set read_at = now() where user_id = (select auth.uid()) and read_at is null;
$$;
revoke all on function public.mark_notifications_read() from public, anon;
grant execute on function public.mark_notifications_read() to authenticated;

-- Header badges: conversations with unread messages, and unread notifications.
create or replace function public.inbox_counts()
returns table (messages integer, notifications integer)
language sql
stable
security definer
set search_path = ''
as $$
  select
    (select count(*)::int from public.conversations c
      where (select auth.uid()) in (c.user_a, c.user_b) and c.last_sender is not null and c.last_sender <> (select auth.uid())
        and c.last_message_at > coalesce(case when c.user_a = (select auth.uid()) then c.a_read_at else c.b_read_at end, '-infinity')),
    (select count(*)::int from public.notifications n where n.user_id = (select auth.uid()) and n.read_at is null);
$$;
revoke all on function public.inbox_counts() from public, anon;
grant execute on function public.inbox_counts() to authenticated;

-- Block: also ends the follows both ways and removes unseen notifications between the two.
create or replace function public.block_member(p_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me uuid := (select auth.uid());
begin
  if v_me is null or p_id is null or p_id = v_me then raise exception 'not allowed'; end if;
  insert into public.blocks (blocker_id, blocked_id) values (v_me, p_id) on conflict do nothing;
  delete from public.follows where (follower_id = v_me and following_id = p_id) or (follower_id = p_id and following_id = v_me);
  delete from public.notifications where (user_id = v_me and actor_id = p_id) or (user_id = p_id and actor_id = v_me);
end;
$$;
revoke all on function public.block_member(uuid) from public, anon;
grant execute on function public.block_member(uuid) to authenticated;

-- Report a message someone sent you; keeps a copy of the text.
create or replace function public.report_message(p_message uuid, p_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_me  uuid := (select auth.uid());
  v_msg record;
begin
  select m.id, m.sender_id, m.body into v_msg
  from public.messages m join public.conversations c on c.id = m.conversation_id
  where m.id = p_message and v_me in (c.user_a, c.user_b) and m.sender_id <> v_me;
  if v_msg.id is null then raise exception 'not allowed'; end if;
  if (select count(*) from public.message_reports where reporter_id = v_me and created_at > now() - interval '1 day') >= 20 then
    raise exception 'slow_down';
  end if;
  insert into public.message_reports (message_id, reporter_id, reported_id, reason, body_copy)
  values (v_msg.id, v_me, v_msg.sender_id, left(coalesce(p_reason, ''), 500), v_msg.body);
end;
$$;
revoke all on function public.report_message(uuid, text) from public, anon;
grant execute on function public.report_message(uuid, text) to authenticated;

-- Server only (secret): the devices to notify about a follow or a message, unless the member turned it off.
create or replace function public.social_push_targets(p_secret text, p_user uuid)
returns table (endpoint text, p256dh text, auth text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_secret is null or p_secret is distinct from (select value from private.settings where key = 'post_review_secret') then
    raise exception 'not allowed';
  end if;
  return query
    select s.endpoint, s.p256dh, s.auth from public.push_subscriptions s
    where s.user_id = p_user
      and coalesce((select p.push_social from public.notify_prefs p where p.user_id = p_user), true);
end;
$$;
revoke all on function public.social_push_targets(text, uuid) from public, anon, authenticated;

-- Server only (secret): members with messages unread for 30+ minutes who haven't had a message email in 6 hours.
create or replace function public.message_digest(p_secret text)
returns table (user_id uuid, email text, first_name text, senders text[], conversations integer)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_secret is null or p_secret is distinct from (select value from private.settings where key = 'post_review_secret') then
    raise exception 'not allowed';
  end if;
  return query
    with unread as (
      select case when c.user_a = c.last_sender then c.user_b else c.user_a end as rcpt, c.last_sender as sender
      from public.conversations c
      where c.last_sender is not null
        and c.last_message_at < now() - interval '30 minutes'
        and c.last_message_at > now() - interval '3 days'
        and c.last_message_at > coalesce(case when c.user_a = c.last_sender then c.b_read_at else c.a_read_at end, '-infinity')
    )
    select u.rcpt, au.email::text, split_part(coalesce(p.full_name, ''), ' ', 1),
           array_agg(coalesce(nullif(sp.full_name, ''), 'A Rolearch member') order by sp.full_name), count(*)::int
    from unread u
    join auth.users au on au.id = u.rcpt
    join public.profiles p on p.id = u.rcpt
    join public.profiles sp on sp.id = u.sender
    left join public.notify_prefs np on np.user_id = u.rcpt
    where coalesce(np.email_messages, true)
      and coalesce(np.last_emailed_at, '-infinity') < now() - interval '6 hours'
      and au.email is not null
    group by u.rcpt, au.email, p.full_name;
end;
$$;
revoke all on function public.message_digest(text) from public, anon, authenticated;

create or replace function public.message_digest_sent(p_secret text, p_users uuid[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_secret is null or p_secret is distinct from (select value from private.settings where key = 'post_review_secret') then
    raise exception 'not allowed';
  end if;
  insert into public.notify_prefs (user_id, last_emailed_at) select unnest(p_users), now()
  on conflict (user_id) do update set last_emailed_at = now();
end;
$$;
revoke all on function public.message_digest_sent(text, uuid[]) from public, anon, authenticated;
