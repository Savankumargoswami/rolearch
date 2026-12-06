-- 063: which job pages we told Google about through the Indexing API (worker: python -m rolearch_worker google-index).
-- Google allows 200 notices a day by default, so each job is announced once when it opens and once when it closes.
-- Safe to re-run.

create table if not exists public.google_index_notices (
  job_id text primary key,
  kind text not null check (kind in ('updated', 'deleted')),
  sent_at timestamptz not null default now()
);

-- Only the worker (database owner) reads or writes it; the site never does.
alter table public.google_index_notices enable row level security;
revoke all on public.google_index_notices from anon, authenticated;

-- Announced jobs that are still marked open, to find the ones that have closed since.
create index if not exists google_index_notices_updated_idx on public.google_index_notices (sent_at) where kind = 'updated';
