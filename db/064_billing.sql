-- 064: paid plans through Paddle. One subscription row per member, written only by the Paddle webhook
-- (/api/paddle/webhook, with the service key), and the monthly usage counts that the plan limits are checked against.
-- Safe to re-run.

-- ---------- subscriptions ----------
create table if not exists public.subscriptions (
  user_id                uuid primary key references auth.users (id) on delete cascade,
  plan                   text not null check (plan in ('pro', 'premium')),
  status                 text not null,          -- Paddle's: active, trialing, past_due, paused, canceled
  paddle_subscription_id text not null unique,
  paddle_customer_id     text not null,
  price_id               text not null,
  period_start           timestamptz,            -- the current billing month; limits reset at its start
  period_end             timestamptz,
  cancel_at              timestamptz,            -- set when the member has cancelled: the plan ends then
  event_at               timestamptz not null,   -- when Paddle's latest applied event happened (older ones are ignored)
  updated_at             timestamptz not null default now()
);

alter table public.subscriptions enable row level security;
revoke all on public.subscriptions from anon, authenticated;
grant select on public.subscriptions to authenticated;
drop policy if exists "subscriptions: read own" on public.subscriptions;
create policy "subscriptions: read own" on public.subscriptions for select to authenticated using (user_id = (select auth.uid()));

-- Each webhook event is applied once (Paddle retries until it gets a 200).
create schema if not exists private;
create table if not exists private.paddle_events (
  event_id    text primary key,
  received_at timestamptz not null default now()
);

-- Called by the webhook with the service key only.
create or replace function public.apply_paddle_subscription(
  p_event_id text, p_occurred timestamptz, p_user uuid, p_subscription text, p_customer text, p_price text,
  p_plan text, p_status text, p_period_start timestamptz, p_period_end timestamptz, p_cancel_at timestamptz
) returns text language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid;
begin
  insert into private.paddle_events (event_id) values (p_event_id) on conflict do nothing;
  if not found then
    return 'duplicate';
  end if;
  v_user := coalesce(p_user, (select user_id from public.subscriptions where paddle_subscription_id = p_subscription));
  if v_user is null or not exists (select 1 from auth.users where id = v_user) then
    return 'no member';
  end if;
  -- A member's newer subscription replaces an older one; an event older than the one already applied is ignored.
  delete from public.subscriptions where paddle_subscription_id = p_subscription and user_id <> v_user;
  insert into public.subscriptions as s (user_id, plan, status, paddle_subscription_id, paddle_customer_id, price_id,
                                         period_start, period_end, cancel_at, event_at, updated_at)
  values (v_user, p_plan, p_status, p_subscription, p_customer, p_price, p_period_start, p_period_end, p_cancel_at, p_occurred, now())
  on conflict (user_id) do update set
    plan = excluded.plan, status = excluded.status, paddle_subscription_id = excluded.paddle_subscription_id,
    paddle_customer_id = excluded.paddle_customer_id, price_id = excluded.price_id, period_start = excluded.period_start,
    period_end = excluded.period_end, cancel_at = excluded.cancel_at, event_at = excluded.event_at, updated_at = now()
  where s.event_at <= excluded.event_at
     or (s.paddle_subscription_id <> excluded.paddle_subscription_id and s.status in ('canceled', 'paused'));
  return 'ok';
end;
$$;
revoke all on function public.apply_paddle_subscription(text, timestamptz, uuid, text, text, text, text, text, timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_paddle_subscription(text, timestamptz, uuid, text, text, text, text, text, timestamptz, timestamptz, timestamptz) to service_role;

-- ---------- monthly usage ----------
create table if not exists public.plan_usage (
  user_id uuid not null references auth.users (id) on delete cascade,
  kind    text not null check (kind in ('ats', 'tailor', 'letter')),
  at      timestamptz not null default now()
);
create index if not exists plan_usage_user_idx on public.plan_usage (user_id, kind, at desc);

-- Members read their own counts; rows are only ever added through use_plan below, never edited or deleted.
alter table public.plan_usage enable row level security;
revoke all on public.plan_usage from anon, authenticated;
grant select on public.plan_usage to authenticated;
drop policy if exists "plan usage: read own" on public.plan_usage;
create policy "plan usage: read own" on public.plan_usage for select to authenticated using (user_id = (select auth.uid()));

-- Counts one use if the member is under p_limit since p_since; true when it was counted. One at a time per member and
-- kind, so two tabs can't both take the last use. (A member calling it directly can only add uses to their own count.)
create or replace function public.use_plan(p_kind text, p_limit integer, p_since timestamptz) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid := (select auth.uid());
begin
  if v_user is null or p_kind not in ('ats', 'tailor', 'letter') then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtext(v_user::text || ':' || p_kind));
  if p_limit is not null and (select count(*) from public.plan_usage where user_id = v_user and kind = p_kind and at >= p_since) >= p_limit then
    return false;
  end if;
  insert into public.plan_usage (user_id, kind) values (v_user, p_kind);
  return true;
end;
$$;
revoke all on function public.use_plan(text, integer, timestamptz) from public, anon;
grant execute on function public.use_plan(text, integer, timestamptz) to authenticated;

-- Skill tests started since a date, and whether one for this skill and level is still open (resuming it is free).
create or replace function public.skill_starts(p_since timestamptz, p_skill text, p_level text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'started', (select count(*) from public.skill_attempts where user_id = (select auth.uid()) and started_at >= p_since),
    'open', exists (select 1 from public.skill_attempts where user_id = (select auth.uid()) and skill = p_skill and level = p_level
                    and status = 'in_progress' and deadline > now())
  );
$$;
revoke all on function public.skill_starts(timestamptz, text, text) from public, anon;
grant execute on function public.skill_starts(timestamptz, text, text) to authenticated;

-- Usage rows older than about two billing months aren't needed.
create or replace function public.prune_plan_usage() returns void language sql security definer set search_path = '' as $$
  delete from public.plan_usage where at < now() - interval '70 days';
$$;
revoke all on function public.prune_plan_usage() from public, anon, authenticated;
