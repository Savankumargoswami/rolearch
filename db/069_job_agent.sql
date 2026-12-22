-- 069: the job agent. A member tells their agent what they want (roles, places, work mode, minimum pay and the usual
-- application answers); every day it ranks open jobs against their profile and lists them in three groups (strong
-- match, 50-50, unlikely). The member approves the ones to go for; the agent tailors a resume and cover letter for
-- each, and for jobs posted on Rolearch submits the application in their name (consent recorded below). For jobs on
-- other sites it prepares everything and the member applies there.
-- Run after 068. Safe to run again.

create table if not exists public.agent_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  active boolean not null default false,
  roles text[] not null default '{}' check (cardinality(roles) <= 3),
  -- Cities or states; empty = anywhere in the US.
  locations text[] not null default '{}' check (cardinality(locations) <= 10),
  work_mode text not null default 'any' check (work_mode in ('any', 'remote', 'hybrid', 'onsite')),
  -- Yearly, in US dollars; null = no minimum.
  min_pay integer check (min_pay is null or (min_pay >= 0 and min_pay <= 2000000)),
  work_auth text check (work_auth in ('yes', 'no')),
  sponsorship text check (sponsorship in ('yes', 'no')),
  phone text not null default '' check (char_length(phone) <= 40),
  location text not null default '' check (char_length(location) <= 120),
  linkedin text not null default '' check (char_length(linkedin) <= 300),
  website text not null default '' check (char_length(website) <= 300),
  start_date text not null default '' check (char_length(start_date) <= 40),
  -- When the member agreed that the agent may submit approved applications to jobs posted on Rolearch in their name.
  consent_at timestamptz,
  last_run_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
alter table public.agent_profiles enable row level security;
revoke all on public.agent_profiles from anon;
grant select, insert, update, delete on public.agent_profiles to authenticated;
drop policy if exists "agent profiles: own row" on public.agent_profiles;
create policy "agent profiles: own row" on public.agent_profiles for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create table if not exists public.agent_picks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  job_id text not null check (char_length(job_id) <= 160),
  title text not null default '' check (char_length(title) <= 200),
  company text not null default '' check (char_length(company) <= 200),
  place text not null default '' check (char_length(place) <= 200),
  -- strong = good match, maybe = 50-50, unlikely = probably no call.
  tier text not null check (tier in ('strong', 'maybe', 'unlikely')),
  score integer not null default 0 check (score between 0 and 100),
  verdict text not null default '' check (char_length(verdict) <= 20),
  reason text not null default '' check (char_length(reason) <= 400),
  on_rolearch boolean not null default false,
  apply_url text not null default '' check (char_length(apply_url) <= 1000),
  -- new: waiting for the member; approved: go for it; skipped; ready: resume and letter done, apply on the employer's
  -- site; submitted: sent through Rolearch; needs_you: the employer asks something only the member can answer; failed.
  status text not null default 'new' check (status in ('new', 'approved', 'skipped', 'ready', 'submitted', 'needs_you', 'failed')),
  resume_version_id uuid references public.resume_versions (id) on delete set null,
  cover_letter text not null default '' check (char_length(cover_letter) <= 8000),
  before_score integer check (before_score between 0 and 100),
  after_score integer check (after_score between 0 and 100),
  note text not null default '' check (char_length(note) <= 600),
  found_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, job_id)
);
create index if not exists agent_picks_user on public.agent_picks (user_id, found_at desc);
alter table public.agent_picks enable row level security;
revoke all on public.agent_picks from anon;
grant select, insert, update, delete on public.agent_picks to authenticated;
drop policy if exists "agent picks: own rows" on public.agent_picks;
create policy "agent picks: own rows" on public.agent_picks for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
