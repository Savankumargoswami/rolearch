-- Auto Apply engine: many independent browser workers, a trace of every step, a guard against sending twice, and the
-- numbers to judge it by. Builds on db/075 (cloud_applies is the task queue) and db/076 (Apply Inbox).
--
-- Each application is its own task. A worker takes one, works in its own private browser session, and a problem with
-- one never touches the others. Workers: worker/rolearch_worker/cloud_apply.py (and engine.py, guided.py).
-- Run in Supabase -> SQL Editor after 075 and 076. Safe to run more than once.

alter table public.cloud_applies
  -- Not before this time (a task that failed for a passing reason waits before its next try).
  add column if not exists run_after timestamptz not null default now(),
  -- Which worker has it, and the last step it reached.
  add column if not exists worker text not null default '',
  add column if not exists step text not null default '',
  -- Why it stopped, as a short code (captcha, blocked, sign_in, questions, closed, duplicate, ...), for the numbers.
  add column if not exists problem text not null default '',
  -- The AI-guided worker does it (a site without its own code).
  add column if not exists guided boolean not null default false,
  -- Stopped part way because a question needs the member: it goes on from the start once they answer.
  add column if not exists partial boolean not null default false,
  -- A person was needed at some point.
  add column if not exists human boolean not null default false,
  -- How many times the AI looked at a page, for cost.
  add column if not exists looks integer not null default 0;
alter table public.cloud_applies add column if not exists host text generated always as (lower(split_part(apply_url, '/', 3))) stored;
create index if not exists cloud_applies_running on public.cloud_applies (host, user_id) where status in ('filling', 'submitting');

-- What happened, step by step. Never holds answers, passwords or codes.
create table if not exists public.cloud_apply_events (
  id bigint generated always as identity primary key,
  apply_id uuid not null references public.cloud_applies (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  at timestamptz not null default now(),
  event text not null check (char_length(event) <= 40),
  detail text not null default '' check (char_length(detail) <= 300),
  worker text not null default ''
);
create index if not exists cloud_apply_events_apply on public.cloud_apply_events (apply_id, id);
create index if not exists cloud_apply_events_at on public.cloud_apply_events (at desc, event);

-- One row per member and job, written BEFORE the employer's Submit button is pressed. The primary key makes a second
-- press for the same job impossible, whichever worker tries and however the first one ended.
create table if not exists public.application_submits (
  user_id uuid not null references auth.users (id) on delete cascade,
  job_key text not null check (char_length(job_key) between 3 and 600),
  apply_id uuid references public.cloud_applies (id) on delete set null,
  pressed_at timestamptz not null default now(),
  primary key (user_id, job_key)
);

-- Workers that are up, and what each is doing.
create table if not exists public.apply_workers (
  name text primary key,
  started_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  apply_id uuid,
  done integer not null default 0
);

alter table public.cloud_apply_events enable row level security;
alter table public.application_submits enable row level security;
alter table public.apply_workers enable row level security;
revoke all on public.cloud_apply_events, public.application_submits, public.apply_workers from anon, authenticated;
grant select on public.cloud_apply_events to authenticated;
drop policy if exists "apply events: read own" on public.cloud_apply_events;
create policy "apply events: read own" on public.cloud_apply_events for select to authenticated using (user_id = (select auth.uid()));

-- The numbers. Each is given as its two counts (n of d), so a rate is never shown without how little it rests on.
create or replace function public.apply_metrics(p_days integer default 30)
returns jsonb language sql stable security definer set search_path = '' as $$
with since as (select now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 365))) as t),
picks as (select p.* from public.agent_picks p, since where p.found_at >= since.t),
a as (select c.* from public.cloud_applies c, since where c.queued_at >= since.t),
ended as (select * from a where status not in ('queued', 'filling', 'cancelled')),
ev as (select e.* from public.cloud_apply_events e join a on a.id = e.apply_id),
pressed as (select distinct apply_id from ev where event = 'pressed'),
verify as (select apply_id, bool_or(event = 'verify_ok') as ok from ev where event in ('verify_wait', 'verify_ok') group by apply_id),
sent as (select a.*, p.confirmed_by, p.job_id from a join public.agent_picks p on p.id = a.pick_id where a.id in (select apply_id from pressed) or a.status in ('sent', 'unconfirmed')),
outcomes as (select s.id, t.status from sent s left join public.tracked_jobs t on t.user_id = s.user_id and t.job_id = s.job_id where s.status = 'sent')
select jsonb_build_object(
  'discovery', jsonb_build_object('n', (select count(*) from picks where tier in ('strong', 'maybe')), 'd', (select count(*) from picks)),
  'compatible', jsonb_build_object('n', (select count(*) from ended where problem not in ('blocked', 'unsupported', 'no_form', 'captcha', 'sign_in')), 'd', (select count(*) from ended)),
  'filled', jsonb_build_object('n', (select count(*) from ended where filled_at is not null and not partial), 'd', (select count(*) from ended)),
  'confirmed', jsonb_build_object('n', (select count(*) from sent where status = 'sent'), 'd', (select count(*) from sent)),
  'verified', jsonb_build_object('n', (select count(*) from verify where ok), 'd', (select count(*) from verify)),
  'human', jsonb_build_object('n', (select count(*) from ended where human), 'd', (select count(*) from ended)),
  -- More than one press for the same member and job. The ledger should hold this at zero.
  'duplicate', jsonb_build_object('n', (select count(*) from (select apply_id from ev where event = 'pressed' group by apply_id having count(*) > 1) x), 'd', (select count(*) from pressed)),
  'duplicates_stopped', (select count(*) from ev where event = 'duplicate_stopped'),
  -- Marked sent with nothing from the employer to show for it: neither its page nor its email.
  'false_success', jsonb_build_object('n', (select count(*) from sent where status = 'sent' and coalesce(confirmed_by, '') = ''), 'd', (select count(*) from sent where status = 'sent')),
  -- Marked sent on the page's word alone, with no email two days later: worth a look.
  'page_only', jsonb_build_object('n', (select count(*) from sent where status = 'sent' and confirmed_by = 'page' and sent_at < now() - interval '2 days'), 'd', (select count(*) from sent where status = 'sent' and sent_at < now() - interval '2 days')),
  'interview', jsonb_build_object('n', (select count(*) from outcomes where status in ('screen', 'interviewing', 'offer')), 'd', (select count(*) from outcomes)),
  'offer', jsonb_build_object('n', (select count(*) from outcomes where status = 'offer'), 'd', (select count(*) from outcomes)),
  'looks', (select coalesce(sum(looks), 0) from a),
  'by_site', (select coalesce(jsonb_agg(x order by x.tasks desc), '[]'::jsonb) from (
      select case when host ~ '(^|\.)greenhouse\.io$' then 'Greenhouse' when host ~ '(^|\.)lever\.co$' then 'Lever' when host ~ '(^|\.)ashbyhq\.com$' then 'Ashby'
                  when host ~ '(^|\.)myworkday(jobs|site)\.com$' then 'Workday' when host ~ '(^|\.)(oraclecloud\.com|taleo\.net)$' then 'Oracle' when host ~ '(^|\.)icims\.com$' then 'iCIMS'
                  when host ~ '(^|\.)hireology\.com$' then 'Hireology' when host ~ '(^|\.)apploi\.com$' then 'Apploi' else 'Other sites' end as site,
             count(*) as tasks, count(*) filter (where filled_at is not null and not partial) as filled, count(*) filter (where status = 'sent') as sent,
             count(*) filter (where human) as human
      from ended group by 1) x),
  'problems', (select coalesce(jsonb_agg(x order by x.n desc), '[]'::jsonb) from (select problem, count(*) as n from ended where problem <> '' group by 1) x),
  'queue', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) as n from public.cloud_applies where status in ('queued', 'filling', 'filled', 'approved', 'submitting') group by 1) x),
  'workers', (select coalesce(jsonb_agg(jsonb_build_object('name', name, 'up', seen_at > now() - interval '3 minutes' or apply_id is not null and seen_at > now() - interval '20 minutes', 'busy', apply_id is not null, 'done', done) order by name), '[]'::jsonb) from public.apply_workers where seen_at > now() - interval '1 day')
);
$$;
revoke all on function public.apply_metrics(integer) from public, anon, authenticated;
grant execute on function public.apply_metrics(integer) to service_role;
