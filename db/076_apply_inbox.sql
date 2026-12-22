-- Apply Inbox (Auto Apply). Every member gets a private Rolearch address on apply.rolearch.com that employers see
-- instead of their personal email. Mail to it is received by Rolearch's own mail receiver on the DigitalOcean server
-- (worker/rolearch_worker/mail_receiver.py) and kept here; nothing goes through an outside email service.
--
-- With the member's consent (accounts_consent_at), Auto Apply makes the employer accounts some sites ask for (Workday
-- first) with that address and a password it generates, reads the site's verification email itself, and keeps the
-- password encrypted (AES-GCM; the key is only on the worker and the website's server). The member can see every
-- account and its password on /agent. Sites that show a robot check (CAPTCHA) or block automated browsers are left to
-- the member: Rolearch never tries to get past those.
--
-- Run in Supabase -> SQL Editor. Safe to run more than once.

create table if not exists public.apply_inboxes (
  user_id uuid primary key references auth.users (id) on delete cascade,
  -- The part before @apply.rolearch.com: first name and 6 random letters/digits, e.g. "maya.k7f2q9".
  local text not null unique check (local ~ '^[a-z0-9]([a-z0-9.]{0,30}[a-z0-9])?$'),
  -- Put this address (not the account email) on applications, resumes and cover letters.
  use_for_applications boolean not null default true,
  -- When the member let Auto Apply make employer accounts for them (null = not allowed).
  accounts_consent_at timestamptz,
  -- Tell the member by email (to their account email) when an employer writes (not for codes and receipts).
  notify boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.apply_mail (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  mail_from text not null default '' check (char_length(mail_from) <= 320),
  from_name text not null default '' check (char_length(from_name) <= 200),
  subject text not null default '' check (char_length(subject) <= 500),
  -- Plain text of the message (HTML turned into text), cut to 20,000 characters.
  body text not null default '' check (char_length(body) <= 20000),
  -- One-time codes and verification links found in it, for the worker.
  codes text[] not null default '{}' check (cardinality(codes) <= 5),
  links text[] not null default '{}' check (cardinality(links) <= 5),
  -- code: a one-time code; verify: a "confirm your email" link; confirm: the employer received an application;
  -- reply: anything else from an employer (interview, rejection, question); other: everything else.
  kind text not null default 'other' check (kind in ('code', 'verify', 'confirm', 'reply', 'other')),
  -- The sending domain, e.g. "myworkday.com", to match codes to the site that asked for them.
  host text not null default '' check (char_length(host) <= 200),
  -- The application this message is about, when the receiver could tell.
  pick_id uuid references public.agent_picks (id) on delete set null,
  received_at timestamptz not null default now(),
  -- When the worker used its code or link.
  used_at timestamptz,
  read_at timestamptz,
  notified_at timestamptz
);
create index if not exists apply_mail_user on public.apply_mail (user_id, received_at desc);
create index if not exists apply_mail_codes on public.apply_mail (user_id, received_at desc) where kind in ('code', 'verify') and used_at is null;

create table if not exists public.employer_accounts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- The site the account is on: Workday accounts belong to one employer's site, e.g. "acme.wd5.myworkdayjobs.com/External".
  site text not null check (char_length(site) between 3 and 300),
  login text not null check (char_length(login) <= 320),
  -- 12-byte nonce + AES-256-GCM ciphertext of the password. Never readable by members' own database access.
  secret bytea,
  status text not null default 'creating' check (status in ('creating', 'verifying', 'active', 'needs_you', 'failed')),
  note text not null default '' check (char_length(note) <= 400),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  unique (user_id, site)
);

-- Confirmed applications: the employer's page or the employer's email said it was received.
alter table public.agent_picks add column if not exists confirmed_at timestamptz;
alter table public.agent_picks add column if not exists confirmed_by text not null default '' check (confirmed_by in ('', 'page', 'email', 'page+email'));

-- Auto Apply sends this one without waiting for approval (the member turned on automatic sending).
alter table public.cloud_applies add column if not exists auto boolean not null default false;
alter table public.cloud_applies add column if not exists account_id uuid references public.employer_accounts (id) on delete set null;

alter table public.apply_inboxes enable row level security;
alter table public.apply_mail enable row level security;
alter table public.employer_accounts enable row level security;
revoke all on public.apply_inboxes, public.apply_mail, public.employer_accounts from anon, authenticated;
grant select on public.apply_inboxes, public.apply_mail to authenticated;
-- Everything but the encrypted password.
grant select (id, user_id, site, login, status, note, created_at, last_used_at) on public.employer_accounts to authenticated;
drop policy if exists "apply inbox: read own" on public.apply_inboxes;
create policy "apply inbox: read own" on public.apply_inboxes for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "apply mail: read own" on public.apply_mail;
create policy "apply mail: read own" on public.apply_mail for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists "employer accounts: read own" on public.employer_accounts;
create policy "employer accounts: read own" on public.employer_accounts for select to authenticated using (user_id = (select auth.uid()));
