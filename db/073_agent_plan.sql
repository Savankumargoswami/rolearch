-- The Agent plan (src/lib/plans.ts): everything in Premium plus the job agent, with a monthly number of applications
-- the agent prepares (tailored resume + cover letter, and sent when the job is posted on Rolearch).
--   subscriptions.plan  may now be 'agent' (the Stripe webhook writes it for the Agent price)
--   agent_picks.prepared_at  when the agent prepared a job, so the month's count is exact
-- Run after 072. Safe to run twice.

alter table public.subscriptions drop constraint if exists subscriptions_plan_check;
alter table public.subscriptions add constraint subscriptions_plan_check check (plan in ('pro', 'premium', 'agent'));

alter table public.agent_picks add column if not exists prepared_at timestamptz;
create index if not exists agent_picks_prepared on public.agent_picks (user_id, prepared_at) where prepared_at is not null;
