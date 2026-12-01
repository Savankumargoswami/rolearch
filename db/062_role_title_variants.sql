-- 062: city role pages also match the other ways job titles spell the role. Run after 061. Safe to re-run.
-- On 30 Nov 2026, 44 city pages were empty because 061 matches job titles word by word and titles write the same role
-- differently: "Front-End Developer" or "Front End Engineer" (not "frontend"), "UI/UX Designer", "Fullstack",
-- "Cybersecurity Analyst", "ML Engineer", "Talent Acquisition Partner", "Python Engineer".
-- Statewide, remote and visa pages are unchanged.

-- The search for one role, as a title query: each word of the role as a word start, or one of its other spellings.
create or replace function private.role_title_query(q text)
returns tsquery
language sql
immutable
set search_path = ''
as $$
  select to_tsquery('simple', array_to_string(array(
    select case w
             when 'frontend' then '(frontend:* | front <-> end:*)'
             when 'fullstack' then '(fullstack:* | full <-> stack:*)'
             when 'machinelearning' then '(machine <-> learning:* | ml:*)'
             when 'ux' then '(ux:* | ui:* | user <-> experience)'
             when 'security' then '(security:* | cybersecurity:*)'
             when 'developer' then '(developer:* | engineer:*)'
             when 'recruiter' then '(recruit:* | talent <-> acquisition:*)'
             else quote_literal(w) || ':*'
           end
    from unnest(regexp_split_to_array(
           -- two-word spellings first, so each becomes one word above
           regexp_replace(regexp_replace(regexp_replace(lower(trim(q)),
             '\mfront[ -]?end\M', 'frontend', 'g'),
             '\mfull[ -]?stack\M', 'fullstack', 'g'),
             '\mmachine learning\M', 'machinelearning', 'g'),
           '\s+')) as raw,
         lateral (select regexp_replace(raw, '[^[:alnum:]+#]', '', 'g') as w) as clean
    where w <> ''), ' & '))
$$;
revoke all on function private.role_title_query(text) from public;

-- 061's role_listing_page, with the city search using role_title_query.
create or replace function private.role_listing_page(l public.role_listings)
returns table (rows jsonb, paid jsonb, total bigint)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  tsq tsquery;
  dlat double precision := 1.0;  -- about 110 km, as search_jobs
  dlon double precision;
begin
  if l.near_lat is null then
    -- Statewide, remote and visa pages: the full search (060).
    return query
    with hits as (
      select s.*, row_number() over () as n
      from public.search_jobs(q => l.q, remote_only => l.remote_only, visa_only => l.visa_only, pay_only => false,
                              lim => 100, country_in => 'US') as s
    ),
    titled as (
      select h.* from hits h
      where not exists (
        select 1 from unnest(regexp_split_to_array(lower(trim(l.q)), '\s+')) as w
        where h.title !~* ('\m' || w)
      )
    ),
    chosen as (
      select * from titled where (select count(*) from titled) >= 5
      union all
      select * from hits where (select count(*) from titled) < 5
    ),
    pay as (select * from chosen where salary_min is not null)
    select coalesce((select jsonb_agg(to_jsonb(c) - 'n' - 'total' order by c.n) from (select * from chosen order by n limit 30) c), '[]'::jsonb),
           case when (select count(*) from pay) >= 3
                then (select jsonb_agg(to_jsonb(p) - 'n' - 'total' order by p.n) from (select * from pay order by n limit 30) p) end,
           coalesce((select max(h.total) from hits h), 0);
    return;
  end if;

  -- City pages: open US jobs in the area whose title names the role (any of its spellings), newest first.
  tsq := private.role_title_query(l.q);
  dlon := 1.0 / greatest(cos(radians(l.near_lat)), 0.2);
  return query
  with area as materialized (
    select j.id, j.title, j.company, j.city, j.country, j.region, j.workplace, j.visa,
           j.salary_min, j.salary_max, j.salary_currency, j.salary_period, j.level, j.years,
           j.skills, j.posted_at, j.category, j.verified, j.source, j.company_domain
    from public.jobs as j
    where j.status = 'open'
      and to_tsvector('simple', j.title) @@ tsq
      and j.lat between l.near_lat - dlat and l.near_lat + dlat
      and j.lon between l.near_lon - dlon and l.near_lon + dlon
      and j.country_code = 'US'
    limit 10000
  ),
  newest as (select a.*, row_number() over (order by a.posted_at desc nulls last, a.id) as n from area a),
  pay as (select * from newest where salary_min is not null)
  select coalesce((select jsonb_agg(to_jsonb(c) - 'n' order by c.n) from (select * from newest order by n limit 30) c), '[]'::jsonb),
         case when (select count(*) from pay) >= 3
              then (select jsonb_agg(to_jsonb(p) - 'n' order by p.n) from (select * from pay order by n limit 30) p) end,
         (select count(*) from area);
end;
$$;
revoke all on function private.role_listing_page(public.role_listings) from public;

-- Redo the city pages of the roles that gained spellings first (the refresh takes the oldest pages first).
update public.role_listings set refreshed_at = '2000-01-01', failed_at = null
where near_lat is not null
  and q ~ '\m(front[ -]?end|full[ -]?stack|machine learning|ux|security|developer|recruiter)\M';
