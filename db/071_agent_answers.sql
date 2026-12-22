-- 071: more answers for the job agent, so the browser extension can fill whole application forms. The member's own
-- choices for the questions employers ask that the agent can't work out from the resume: expected pay, relocation,
-- the voluntary equal-opportunity questions (gender, race, veteran, disability; "decline" when they leave them empty)
-- and notes the agent may use in written answers. Kept as one small JSON object:
--   { salary, relocate, gender, race, veteran, disability, notes }
-- Run after 070. Safe to run again.

alter table public.agent_profiles add column if not exists answers jsonb not null default '{}'::jsonb;
alter table public.agent_profiles drop constraint if exists agent_profiles_answers_size;
alter table public.agent_profiles add constraint agent_profiles_answers_size
  check (jsonb_typeof(answers) = 'object' and octet_length(answers::text) <= 4000);
