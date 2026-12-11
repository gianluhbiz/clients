-- Statistiche visite dei tuoi siti.
-- Da incollare in Supabase: SQL Editor -> New query -> Run (dopo schema.sql).
--
-- Privacy: nessun cookie, nessun IP salvato. Ogni visitatore diventa un codice
-- anonimo (hash con un sale che cambia ogni giorno e viene cancellato),
-- quindi non è possibile riconoscere la stessa persona da un giorno all'altro.

-- Siti da monitorare ---------------------------------------------------------

create table if not exists public.sites (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null,
  domain text not null default '',
  created_at timestamptz not null default now()
);

alter table public.sites enable row level security;
revoke all on public.sites from anon;
grant select, insert, update, delete on public.sites to authenticated;

drop policy if exists "I tuoi siti" on public.sites;
create policy "I tuoi siti" on public.sites
  for all to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

-- Visite (una riga per pagina vista) ----------------------------------------

create table if not exists public.pageviews (
  id bigint generated always as identity primary key,
  site_id uuid not null references public.sites (id) on delete cascade,
  created_at timestamptz not null default now(),
  path text not null,
  referrer text, -- solo il dominio di provenienza, es. google.com
  source text,   -- utm_source, se presente nel link
  device text not null, -- mobile | tablet | desktop
  visitor text not null -- codice anonimo valido un solo giorno
);

create index if not exists pageviews_site_time_idx on public.pageviews (site_id, created_at desc);

alter table public.pageviews enable row level security;
revoke all on public.pageviews from anon, authenticated;
grant select, delete on public.pageviews to authenticated;

drop policy if exists "Visite dei tuoi siti" on public.pageviews;
create policy "Visite dei tuoi siti" on public.pageviews
  for select to authenticated
  using (exists (select 1 from public.sites s where s.id = site_id and s.user_id = (select auth.uid())));

drop policy if exists "Cancella visite dei tuoi siti" on public.pageviews;
create policy "Cancella visite dei tuoi siti" on public.pageviews
  for delete to authenticated
  using (exists (select 1 from public.sites s where s.id = site_id and s.user_id = (select auth.uid())));

-- Sale giornaliero, in uno schema non esposto dall'API ----------------------

create schema if not exists private;
revoke all on schema private from anon, authenticated;

create table if not exists private.daily_salt (
  day date primary key,
  salt text not null default gen_random_uuid()::text
);

-- Nessuna policy: nessuno può leggerla dall'API. La funzione track (security definer) sì.
alter table private.daily_salt enable row level security;

-- Registra una visita: chiamata dallo snippet nei tuoi siti -----------------

create or replace function public.track(
  p_site uuid,
  p_path text,
  p_referrer text default null,
  p_source text default null
) returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  h json := coalesce(current_setting('request.headers', true)::json, '{}'::json);
  ua text := coalesce(h ->> 'user-agent', '');
  ip text := trim(split_part(coalesce(h ->> 'x-forwarded-for', h ->> 'x-real-ip', ''), ',', 1));
  d date := (now() at time zone 'Europe/Rome')::date;
  v_domain text;
  v_salt text;
  v_ref text;
begin
  -- Ignora bot e browser automatici
  if ua = '' or ua ~* '(bot|crawl|spider|slurp|preview|headless|lighthouse|monitor)' then
    return;
  end if;

  select lower(regexp_replace(domain, '^(https?://)?(www\.)?', '')) into v_domain
  from public.sites where id = p_site;
  if not found then
    return;
  end if;

  insert into private.daily_salt (day) values (d) on conflict do nothing;
  select salt into v_salt from private.daily_salt where day = d;
  delete from private.daily_salt where day < d - 1;

  v_ref := nullif(lower(substring(p_referrer from '^https?://(?:www\.)?([^/:?#]+)')), '');
  if v_ref is not null and v_domain <> '' and v_ref = split_part(v_domain, '/', 1) then
    v_ref := null; -- navigazione interna al sito
  end if;

  insert into public.pageviews (site_id, path, referrer, source, device, visitor)
  values (
    p_site,
    left(coalesce(nullif(p_path, ''), '/'), 300),
    left(v_ref, 200),
    left(nullif(lower(trim(p_source)), ''), 100),
    case
      when ua ~* '(ipad|tablet)' then 'tablet'
      when ua ~* '(mobi|android|iphone)' then 'mobile'
      else 'desktop'
    end,
    encode(sha256(convert_to(v_salt || ip || ua || p_site::text, 'UTF8')), 'hex')
  );
end;
$$;

revoke all on function public.track(uuid, text, text, text) from public;
grant execute on function public.track(uuid, text, text, text) to anon, authenticated;

-- Statistiche per la dashboard (rispetta la RLS: vedi solo i tuoi siti) ----

create or replace function public.site_stats(p_site uuid, p_days int)
returns json
language sql
stable
security invoker
set search_path = ''
as $$
  with v as (
    select *, created_at at time zone 'Europe/Rome' as local_at
    from public.pageviews
    where site_id = p_site
      and created_at >= (date_trunc('day', now() at time zone 'Europe/Rome') - make_interval(days => greatest(p_days, 1) - 1))
        at time zone 'Europe/Rome'
  )
  select json_build_object(
    'views', (select count(*) from v),
    'visitors', (select count(distinct visitor || local_at::date::text) from v),
    'live', (
      select count(distinct visitor) from public.pageviews
      where site_id = p_site and created_at > now() - interval '5 minutes'
    ),
    'series', coalesce((
      select json_agg(x order by x.bucket) from (
        select
          to_char(date_trunc(case when p_days <= 1 then 'hour' else 'day' end, local_at), 'YYYY-MM-DD"T"HH24:MI') as bucket,
          count(*) as views,
          count(distinct visitor) as visitors
        from v group by 1
      ) x
    ), '[]'::json),
    'pages', coalesce((
      select json_agg(x) from (
        select path as name, count(*) as n from v group by 1 order by 2 desc limit 8
      ) x
    ), '[]'::json),
    'sources', coalesce((
      select json_agg(x) from (
        select coalesce(source, referrer, 'Diretto') as name, count(distinct visitor || local_at::date::text) as n
        from v group by 1 order by 2 desc limit 8
      ) x
    ), '[]'::json),
    'devices', coalesce((
      select json_agg(x) from (
        select device as name, count(distinct visitor || local_at::date::text) as n
        from v group by 1 order by 2 desc
      ) x
    ), '[]'::json)
  )
$$;

revoke all on function public.site_stats(uuid, int) from public;
grant execute on function public.site_stats(uuid, int) to authenticated;
