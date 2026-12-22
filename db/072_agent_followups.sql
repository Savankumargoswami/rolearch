-- Job agent step 5: follow-up reminders (lib/agent-followups.ts, cron /api/cron/agent-followups).
-- When an application goes out (submitted through Rolearch, or the extension sees the employer's "thanks" page, or the
-- member presses "I sent it"), the tracker gets a follow-up date 7 days later. On that day, if the application is still
-- at "applied", the member gets one email and phone notification with a short follow-up note drafted for them.
--   reminded_on     the follow-up date already reminded about (a new date the member sets gets its own reminder)
--   follow_up_draft the drafted note, shown on /agent and in the app for the member to copy and send themselves
-- Run once on production after 069-071. Safe to run twice.

alter table public.tracked_jobs
  add column if not exists reminded_on date,
  add column if not exists follow_up_draft text not null default '';

alter table public.tracked_jobs drop constraint if exists tracked_jobs_follow_up_draft_len;
alter table public.tracked_jobs add constraint tracked_jobs_follow_up_draft_len check (char_length(follow_up_draft) <= 2000);

-- The cron reads due rows by date.
create index if not exists tracked_jobs_follow_up_due on public.tracked_jobs (follow_up_on) where follow_up_on is not null;
