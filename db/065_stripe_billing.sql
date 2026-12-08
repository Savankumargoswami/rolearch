-- 065: billing moves from Paddle to Stripe. The subscription columns and the webhook function lose their Paddle names;
-- the webhook is now /api/stripe/webhook. Safe to re-run. Needs db/064 first.

-- ---------- columns ----------
do $$
begin
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'subscriptions' and column_name = 'paddle_subscription_id') then
    alter table public.subscriptions rename column paddle_subscription_id to subscription_id;
  end if;
  if exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'subscriptions' and column_name = 'paddle_customer_id') then
    alter table public.subscriptions rename column paddle_customer_id to customer_id;
  end if;
  if to_regclass('private.paddle_events') is not null and to_regclass('private.billing_events') is null then
    alter table private.paddle_events rename to billing_events;
  end if;
end $$;

comment on column public.subscriptions.status is 'Stripe''s: active, trialing, past_due, canceled, unpaid, incomplete, incomplete_expired, paused';
comment on column public.subscriptions.event_at is 'when the saved state was read from Stripe (an older one is never written over a newer one)';

-- ---------- the webhook's function ----------
drop function if exists public.apply_paddle_subscription(text, timestamptz, uuid, text, text, text, text, text, timestamptz, timestamptz, timestamptz);

-- Called by the webhook with the service key only. Each Stripe event id is applied once (Stripe retries until it gets a 2xx).
create or replace function public.apply_subscription(
  p_event_id text, p_occurred timestamptz, p_user uuid, p_subscription text, p_customer text, p_price text,
  p_plan text, p_status text, p_period_start timestamptz, p_period_end timestamptz, p_cancel_at timestamptz
) returns text language plpgsql security definer set search_path = '' as $$
declare
  v_user uuid;
begin
  insert into private.billing_events (event_id) values (p_event_id) on conflict do nothing;
  if not found then
    return 'duplicate';
  end if;
  v_user := coalesce(p_user, (select user_id from public.subscriptions where subscription_id = p_subscription));
  if v_user is null or not exists (select 1 from auth.users where id = v_user) then
    return 'no member';
  end if;
  -- A member's newer subscription replaces an older one; a state older than the one already saved is ignored.
  delete from public.subscriptions where subscription_id = p_subscription and user_id <> v_user;
  insert into public.subscriptions as s (user_id, plan, status, subscription_id, customer_id, price_id,
                                         period_start, period_end, cancel_at, event_at, updated_at)
  values (v_user, p_plan, p_status, p_subscription, p_customer, p_price, p_period_start, p_period_end, p_cancel_at, p_occurred, now())
  on conflict (user_id) do update set
    plan = excluded.plan, status = excluded.status, subscription_id = excluded.subscription_id,
    customer_id = excluded.customer_id, price_id = excluded.price_id, period_start = excluded.period_start,
    period_end = excluded.period_end, cancel_at = excluded.cancel_at, event_at = excluded.event_at, updated_at = now()
  where s.event_at <= excluded.event_at
     or (s.subscription_id <> excluded.subscription_id and s.status in ('canceled', 'paused', 'unpaid', 'incomplete_expired'));
  return 'ok';
end;
$$;
revoke all on function public.apply_subscription(text, timestamptz, uuid, text, text, text, text, text, timestamptz, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_subscription(text, timestamptz, uuid, text, text, text, text, text, timestamptz, timestamptz, timestamptz) to service_role;
