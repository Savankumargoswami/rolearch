-- Auto Apply in the background: an application to a job posted on Rolearch, filed by Rolearch's server for a member who
-- allowed it. apply_to_job (db/014) needs the member signed in; nobody is when the server works, so this runs it as that
-- member. Only the server's service key can call it. Safe to run more than once.
create or replace function public.apply_to_job_for(p_user uuid, p_job text, p_answers jsonb, p_note text, p_snapshot jsonb, p_match_score integer, p_match jsonb, p_ats_score integer)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_claims text := coalesce(current_setting('request.jwt.claims', true), '');
  v_sub text := coalesce(current_setting('request.jwt.claim.sub', true), '');
begin
  -- Their own yes: "Send applications to jobs posted on Rolearch for me".
  if not exists (select 1 from public.agent_profiles where user_id = p_user and consent_at is not null) then
    raise exception 'the member has not allowed this';
  end if;
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  v_id := public.apply_to_job((select value from private.settings where key = 'post_review_secret'), p_job, p_answers, p_note, p_snapshot, p_match_score, p_match, p_ats_score);
  perform set_config('request.jwt.claims', v_claims, true);
  perform set_config('request.jwt.claim.sub', v_sub, true);
  return v_id;
end;
$$;
revoke all on function public.apply_to_job_for(uuid, text, jsonb, text, jsonb, integer, jsonb, integer) from public, anon, authenticated;
grant execute on function public.apply_to_job_for(uuid, text, jsonb, text, jsonb, integer, jsonb, integer) to service_role;
