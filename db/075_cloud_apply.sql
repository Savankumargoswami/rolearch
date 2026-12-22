-- Cloud apply (job agent step 6). For jobs the agent prepared, the member can ask Rolearch to fill the employer's
-- application form on Rolearch's own server (a real browser, worker/rolearch_worker/cloud_apply.py). The server fills
-- the form, keeps the answers it gave and a picture of the filled form, and stops. The member gets an email, checks
-- each application on /agent (they can change any answer), and approves it. Only then does the server open the form
-- again, put the same answers in, and press the employer's Submit button once. Nothing is sent without that approval.
--
--   queued      the member asked for it; waiting for the server
--   filling     the server is filling the form now
--   filled      filled and waiting for the member's approval (or for answers only the member can give)
--   approved    the member approved it; waiting for the server to send it
--   submitting  the server is sending it now (never retried: if it stops here it becomes "unconfirmed")
--   sent        the employer confirmed it
--   unconfirmed Submit was pressed but the employer's page didn't confirm it
--   needs_you   the server can't do it (sign-in, robot check, a form it can't read): the member applies themselves
--   failed      something broke; the member can try again or apply themselves
--   cancelled   the member took it back before it was sent
--
-- Members can read their own rows. Every change goes through the website's server (service role) or the worker.
-- Run in Supabase -> SQL Editor. Safe to run more than once.

create table if not exists public.cloud_applies (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  pick_id uuid not null references public.agent_picks (id) on delete cascade,
  status text not null default 'queued' check (status in ('queued', 'filling', 'filled', 'approved', 'submitting', 'sent', 'unconfirmed', 'needs_you', 'failed', 'cancelled')),
  apply_url text not null check (char_length(apply_url) <= 1000),
  -- The page the form is on (after following "Apply" or an embedded form), opened again to send it.
  form_url text not null default '' check (char_length(form_url) <= 1000),
  -- The answers the server gave, in form order: [{ label, kind, options, required, value, values, by }]
  -- by = "ai" (Rolearch answered), "you" (the member answered or changed it), "" (left for the member).
  answers jsonb not null default '[]'::jsonb check (jsonb_typeof(answers) = 'array' and octet_length(answers::text) <= 60000),
  -- The fixed fields filled from the member's details (name, email, resume file...), for the review list.
  filled jsonb not null default '[]'::jsonb check (jsonb_typeof(filled) = 'array' and octet_length(filled::text) <= 8000),
  -- Pictures of the filled form (and of the employer's reply after sending) in the private cloud-apply bucket.
  shots text[] not null default '{}' check (cardinality(shots) <= 6),
  note text not null default '' check (char_length(note) <= 600),
  attempts integer not null default 0,
  -- The worker's key for this one application while it works on it (only its hash; db access is the worker's own).
  run_key_hash text,
  queued_at timestamptz not null default now(),
  claimed_at timestamptz,
  filled_at timestamptz,
  approved_at timestamptz,
  sent_at timestamptz,
  notified_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (pick_id)
);
create index if not exists cloud_applies_queue on public.cloud_applies (status, queued_at) where status in ('queued', 'approved', 'filling', 'submitting');
create index if not exists cloud_applies_user on public.cloud_applies (user_id, updated_at desc);
create index if not exists cloud_applies_notify on public.cloud_applies (user_id) where status = 'filled' and notified_at is null;

alter table public.cloud_applies enable row level security;
revoke all on public.cloud_applies from anon, authenticated;
grant select on public.cloud_applies to authenticated;
drop policy if exists "cloud applies: read own" on public.cloud_applies;
create policy "cloud applies: read own" on public.cloud_applies for select to authenticated using (user_id = (select auth.uid()));

-- Pictures of filled forms: private; the website shows them to their member through short-lived signed links.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('cloud-apply', 'cloud-apply', false, 3145728, array['image/jpeg'])
on conflict (id) do nothing;
