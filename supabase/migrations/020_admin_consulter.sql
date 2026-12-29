-- =====================================================================
--  Migration 020 : espace administrateur, consultation (admin.html).
--  Personne n'est administrateur après cette migration : l'ajout se fait à
--  la main (README, « Espace administrateur »).
--  Pour une installation EXISTANTE (migration 019 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 020, une base existante est identique à schema.sql.
-- =====================================================================

begin;

-- >>> administration (section autonome, livrée par supabase/migrations/020_admin_consulter.sql)
-- ---------------------------------------------------------------------
-- 25. Espace administrateur : consulter (page admin.html)
--  La page est publique mais vide : c'est ici que l'accès se décide. Un
--  administrateur est une ligne de private.admins, ajoutée à la main dans
--  le SQL Editor (README), jamais depuis l'application. Second facteur
--  exigé, comme partout.
--  Ces fonctions ne rendent QUE des adresses, des dates et des comptages :
--  ni nom d'espace, ni prénom, ni libellé, ni montant, ni échange. C'est
--  l'engagement pris dans « Vos données » (donnees.html).
-- ---------------------------------------------------------------------

create table private.admins (
  user_id   uuid primary key references auth.users (id) on delete cascade,
  added_at  timestamptz not null default now()
);
-- Journal des actions de l'administrateur : la page peut le lire, pas le modifier.
create table private.admin_log (
  id        bigint generated always as identity primary key,
  admin_id  uuid references auth.users (id) on delete set null,
  at        timestamptz not null default now(),
  action    text not null
);
alter table private.admins    enable row level security;
alter table private.admin_log enable row level security;
revoke all on private.admins, private.admin_log from public, anon, authenticated;

create or replace function private.require_admin()
returns uuid language plpgsql stable set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  if not exists (select 1 from private.admins a where a.user_id = v_uid) then
    raise exception 'not_admin' using errcode = '42501';
  end if;
  return v_uid;
end $$;

-- Par espace : dates et comptages, rien du contenu.
create or replace function private.admin_space_stats()
returns table (household_id uuid, created_at timestamptz, ended_at timestamptz, parents bigint,
               last_activity timestamptz, entries bigint, threads bigint, files bigint, bytes bigint)
language sql stable set search_path = ''
as $$
  select h.id, h.created_at, h.ended_at,
         (select count(*) from public.members m where m.household_id = h.id),
         greatest(h.created_at, e.last, r.last, t.last, p.last),
         coalesce(e.n, 0), coalesce(t.n, 0), coalesce(o.n, 0), coalesce(o.bytes, 0)::bigint
    from public.households h
    left join (select x.household_id, count(*) as n, max(x.created_at) as last from public.entries x group by 1) e on e.household_id = h.id
    left join (select x.household_id, max(x.created_at) as last from public.reviews x group by 1) r on r.household_id = h.id
    left join (select x.household_id, count(*) as n, max(x.created_at) as last from public.threads x group by 1) t on t.household_id = h.id
    left join (select x.household_id, max(x.created_at) as last from public.thread_posts x group by 1) p on p.household_id = h.id
    left join (select (storage.foldername(x.name))[1] as folder, count(*) as n, sum((x.metadata ->> 'size')::bigint) as bytes
                 from storage.objects x where x.bucket_id = 'receipts' group by 1) o on o.folder = h.id::text;
$$;

create or replace function public.admin_overview()
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_admin uuid := private.require_admin();
  v jsonb;
  v_fail jsonb;
begin
  if not exists (select 1 from private.admin_log l where l.admin_id = v_admin and l.action = 'consultation' and l.at > now() - interval '30 minutes') then
    insert into private.admin_log (admin_id, action) values (v_admin, 'consultation');
  end if;
  select jsonb_build_object(
      'spaces', count(*),
      'waiting', count(*) filter (where s.parents < 2 and s.ended_at is null),
      'pairs', count(*) filter (where s.parents = 2 and s.ended_at is null),
      'ended', count(*) filter (where s.ended_at is not null),
      'active', count(*) filter (where s.last_activity > now() - interval '30 days'),
      'files', coalesce(sum(s.files), 0), 'bytes', coalesce(sum(s.bytes), 0))
    into v from private.admin_space_stats() s;
  v := v || jsonb_build_object(
    'accounts', (select count(*) from auth.users u where not exists (select 1 from private.admins a where a.user_id = u.id)),
    'invitations', (select count(*) from private.invitation_log l where l.sent_at > now() - interval '30 days'),
    'reminders', (select count(*) from private.reminder_log l where l.sent_at > now() - interval '30 days'),
    'pushes', (select count(*) from private.push_log l where l.sent_at > now() - interval '30 days' and l.kind = 'auto'),
    'weeks', (select jsonb_agg(jsonb_build_object('start', w::date, 'n',
                (select count(*) from public.households h where h.created_at at time zone 'Europe/Paris' >= w
                    and h.created_at at time zone 'Europe/Paris' < w + interval '7 days')) order by w)
                from generate_series(date_trunc('week', now() at time zone 'Europe/Paris') - interval '7 weeks',
                                     date_trunc('week', now() at time zone 'Europe/Paris'), interval '7 days') w),
    'journal', (select coalesce(jsonb_agg(jsonb_build_object('at', l.at, 'action', l.action) order by l.at desc, l.id desc), '[]')
                  from (select * from private.admin_log order by at desc, id desc limit 20) l));
  -- Réponses de Brevo et du service push : pg_net ne les garde que quelques heures.
  begin
    execute $q$
      select coalesce(jsonb_agg(jsonb_build_object('kind', x.kind, 'at', x.sent_at, 'status', r.status_code) order by x.sent_at desc), '[]')
        from (select 'invitation' as kind, sent_at, request_id from private.invitation_log
              union all select 'rappel', sent_at, request_id from private.reminder_log
              union all select 'notification', sent_at, request_id from private.push_log) x
        join net._http_response r on r.id = x.request_id
       where x.sent_at > now() - interval '1 day' and (r.status_code is null or r.status_code >= 300)$q$ into v_fail;
  exception when others then v_fail := null;       -- pg_net pas installé : on ne sait pas
  end;
  return v || jsonb_build_object('failures', v_fail);
end $$;

-- Espaces, du plus récemment actif au plus ancien. p_search : un bout d'adresse.
create or replace function public.admin_spaces(p_search text default null)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_search text := lower(btrim(coalesce(p_search, '')));
  v jsonb;
begin
  perform private.require_admin();
  with found as (
    select s.* from private.admin_space_stats() s
     where v_search = ''
        or exists (select 1 from public.members m where m.household_id = s.household_id and strpos(lower(m.email), v_search) > 0)
        or exists (select 1 from public.invitations i where i.household_id = s.household_id and i.used_at is null and strpos(i.email, v_search) > 0)
  ), page as (select * from found order by last_activity desc, household_id limit 100)
  select jsonb_build_object('total', (select count(*) from found), 'rows', coalesce(jsonb_agg(jsonb_build_object(
      'id', p.household_id, 'created_at', p.created_at, 'ended_at', p.ended_at, 'last_activity', p.last_activity,
      'entries', p.entries, 'threads', p.threads, 'files', p.files, 'bytes', p.bytes,
      'parents', (select jsonb_agg(m.email order by m.slot) from public.members m where m.household_id = p.household_id),
      'invited', (select i.email from public.invitations i where i.household_id = p.household_id and i.used_at is null),
      'invited_at', (select i.emailed_at from public.invitations i where i.household_id = p.household_id and i.used_at is null))
      order by p.last_activity desc, p.household_id), '[]'))
    into v from page p;
  return v;
end $$;

-- Comptes qui n'ont ni créé ni rejoint d'espace (les administrateurs n'y sont pas).
create or replace function public.admin_lone_accounts()
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v jsonb;
begin
  perform private.require_admin();
  with lone as (
    select u.email, u.created_at, u.last_sign_in_at from auth.users u
     where not exists (select 1 from public.members m where m.user_id = u.id)
       and not exists (select 1 from private.admins a where a.user_id = u.id)
  )
  select jsonb_build_object('total', (select count(*) from lone), 'rows', coalesce(jsonb_agg(to_jsonb(l) order by l.created_at desc), '[]'))
    into v from (select * from lone order by created_at desc limit 100) l;
  return v;
end $$;

revoke all on function private.require_admin(), private.admin_space_stats() from public, anon, authenticated;
revoke all on function public.admin_overview(), public.admin_spaces(text), public.admin_lone_accounts() from public, anon, authenticated;
grant execute on function public.admin_overview(), public.admin_spaces(text), public.admin_lone_accounts() to authenticated;
-- <<< administration

commit;
