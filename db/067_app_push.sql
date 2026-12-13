-- 067: push notifications for the Rolearch phone app (Expo). Each phone registers its Expo push token; the
-- website sends follow and message alerts to those tokens through Expo's push service, alongside web push (db/066).
-- Run after 066. Safe to run again.

create table if not exists public.app_push_tokens (
  token text primary key check (token ~ '^Expo(nent)?PushToken\[[A-Za-z0-9_-]{10,200}\]$'),
  user_id uuid not null references auth.users (id) on delete cascade,
  platform text not null check (platform in ('ios', 'android')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists app_push_tokens_user on public.app_push_tokens (user_id);
alter table public.app_push_tokens enable row level security;
-- Members never read or write the table directly; the functions below do it.
revoke all on public.app_push_tokens from anon, authenticated;

-- The signed-in member's phone registers (or takes over) a token. A phone that changes account moves its token.
create or replace function public.register_push_token(p_token text, p_platform text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'signed_out'; end if;
  if (select count(*) from public.app_push_tokens where user_id = auth.uid()) >= 10
     and not exists (select 1 from public.app_push_tokens where token = p_token and user_id = auth.uid()) then
    -- Keep the newest 10 phones per member.
    delete from public.app_push_tokens where token in (
      select token from public.app_push_tokens where user_id = auth.uid() order by updated_at asc limit 1);
  end if;
  insert into public.app_push_tokens (token, user_id, platform)
  values (p_token, auth.uid(), p_platform)
  on conflict (token) do update set user_id = excluded.user_id, platform = excluded.platform, updated_at = now();
end;
$$;
revoke all on function public.register_push_token(text, text) from public, anon;
grant execute on function public.register_push_token(text, text) to authenticated;

-- Signing out on a phone stops its alerts.
create or replace function public.unregister_push_token(p_token text)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.app_push_tokens where token = p_token and user_id = auth.uid();
$$;
revoke all on function public.unregister_push_token(text) from public, anon;
grant execute on function public.unregister_push_token(text) to authenticated;

-- Server only (secret): a member's phone tokens, unless they turned social alerts off (notify_prefs, db/066).
create or replace function public.app_push_targets(p_secret text, p_user uuid)
returns table (token text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_secret is null or p_secret is distinct from (select value from private.settings where key = 'post_review_secret') then
    raise exception 'not allowed';
  end if;
  return query
    select t.token from public.app_push_tokens t
    where t.user_id = p_user
      and coalesce((select p.push_social from public.notify_prefs p where p.user_id = p_user), true);
end;
$$;
revoke all on function public.app_push_targets(text, uuid) from public, anon, authenticated;

-- Server only (secret): forget tokens Expo says no longer exist (app removed from the phone).
create or replace function public.drop_push_tokens(p_secret text, p_tokens text[])
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_secret is null or p_secret is distinct from (select value from private.settings where key = 'post_review_secret') then
    raise exception 'not allowed';
  end if;
  delete from public.app_push_tokens where token = any (p_tokens);
end;
$$;
revoke all on function public.drop_push_tokens(text, text[]) from public, anon, authenticated;

-- Daily job alerts on the phone (the app's Settings switch), like browser job alerts (db/052): off until turned on.
alter table public.app_push_tokens add column if not exists job_alerts boolean not null default false;

-- The signed-in member reads (p_on null) or sets job alerts for their own phone's token.
create or replace function public.app_job_alerts(p_token text, p_on boolean default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare v boolean;
begin
  if auth.uid() is null then raise exception 'signed_out'; end if;
  if p_on is not null then
    update public.app_push_tokens set job_alerts = p_on, updated_at = now() where token = p_token and user_id = auth.uid();
  end if;
  select job_alerts into v from public.app_push_tokens where token = p_token and user_id = auth.uid();
  return v;
end;
$$;
revoke all on function public.app_job_alerts(text, boolean) from public, anon;
grant execute on function public.app_job_alerts(text, boolean) to authenticated;

-- Server only (secret): phones with job alerts on, with the member's first target role.
create or replace function public.app_job_alert_recipients(p_secret text)
returns table (token text, target_role text)
language plpgsql
security definer
set search_path = ''
as $$
begin
  if p_secret is null or p_secret is distinct from (select value from private.settings where key = 'post_review_secret') then
    raise exception 'not allowed';
  end if;
  return query
    select t.token, nullif(trim(coalesce(p.preferences -> 'targetRoles' ->> 0, p.preferences -> 'target_roles' ->> 0, '')), '')
    from public.app_push_tokens t
    left join public.profiles p on p.id = t.user_id
    where t.job_alerts;
end;
$$;
revoke all on function public.app_job_alert_recipients(text) from public, anon, authenticated;
