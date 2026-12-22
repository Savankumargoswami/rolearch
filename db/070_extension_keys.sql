-- 070: keys that connect the Rolearch browser extension to a member's account, so "Fill this application" can put
-- their answers, tailored resume and cover letter into an employer's form in their own browser. The member creates a
-- key on /agent ("Connect the extension"); only its SHA-256 hash is stored. The extension sends the key; the server
-- looks up the hash with the service role. Members can see and remove their own keys.
-- Run after 069. Safe to run again.

create table if not exists public.extension_keys (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references auth.users (id) on delete cascade,
  key_hash     text not null unique check (char_length(key_hash) = 64),
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);
create index if not exists extension_keys_user_idx on public.extension_keys (user_id, created_at desc);

alter table public.extension_keys enable row level security;
revoke all on public.extension_keys from anon;
grant select, insert, delete on public.extension_keys to authenticated;
drop policy if exists "extension keys: own rows" on public.extension_keys;
create policy "extension keys: own rows" on public.extension_keys for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
