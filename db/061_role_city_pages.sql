-- 061: city role pages (/roles/{role}/{city}, 2,448 of the 2,601 role pages) fill in seconds instead of timing out.
-- On 20 Nov 2026 a city page's search (054/060, through search_jobs) walked every open job in the city's area (23,684
-- around Phoenix) and read each one's full search text, which is stored apart from the row: over 2 minutes per page
-- on a database waiting on disk, so city pages never filled.
-- Role pages only list jobs whose title names the role, so a city page now searches job titles only, through a small
-- index of open jobs' titles, combined with the existing location index. Statewide/national, remote and visa pages
-- keep the full search. Run after 060. Safe to re-run.
--
-- 1. The title index. Building it reads the table once (about 15 minutes) without blocking the site. The SQL editor
--    gives up after a few minutes and leaves it broken, so build it over a direct connection.
--    If an earlier try left it broken: drop index concurrently public.jobs_open_title_idx;
create index concurrently if not exists jobs_open_title_idx on public.jobs using gin (to_tsvector('simple', title)) where status = 'open';

-- 1 is built on production (20 Nov, valid, 51 MB). Run 2 and 3 in the SQL editor.
-- 2. City pages search titles; other pages are unchanged (060).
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

  -- City pages: open US jobs in the area whose title has every word of the role (as a word start), newest first.
  tsq := to_tsquery('simple', array_to_string(array(
           select quote_literal(w) || ':*'
           from unnest(regexp_split_to_array(lower(trim(l.q)), '\s+')) as raw,
                lateral (select regexp_replace(raw, '[^[:alnum:]+#]', '', 'g') as w) as clean
           where w <> ''), ' & '));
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

-- 3. Refresh a role's pages one after another. On production (20 Nov) the first city of a role took ~30 s, reading
--    that role's jobs from disk; its other cities then took under 2 s from memory. Same as 060 otherwise, with room
--    for more pages per run (the time budget still decides when to stop).
create or replace function private.refresh_role_listings(budget interval default '150 seconds')
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  started timestamptz := clock_timestamp();
  l public.role_listings;
  j jsonb; p jsonb; t bigint;
  done int := 0;
begin
  for l in
    select * from public.role_listings
    order by greatest(refreshed_at, failed_at) asc nulls first, q, place_slug
    limit 300
  loop
    exit when clock_timestamp() - started > budget;
    begin
      select r.rows, r.paid, r.total into j, p, t from private.role_listing_page(l) r;
      update public.role_listings set jobs = j, paid = p, total = t, refreshed_at = now(), failed_at = null
      where role_slug = l.role_slug and place_slug = l.place_slug;
      done := done + 1;
    exception
      when query_canceled then
        -- The run's time limit: mark this page to retry later and stop, keeping the pages already done.
        update public.role_listings set failed_at = now() where role_slug = l.role_slug and place_slug = l.place_slug;
        exit;
      when others then
        -- A failed search: try this page again later, after the others.
        update public.role_listings set failed_at = now() where role_slug = l.role_slug and place_slug = l.place_slug;
    end;
  end loop;
  return done;
end;
$$;
