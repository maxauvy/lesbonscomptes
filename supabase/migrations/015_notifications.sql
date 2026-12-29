-- =====================================================================
--  Migration 015 : notifications (Web Push).
--  - Appareils abonnés, notification de test, envoi groupé de ce qui
--    attend une réponse. Rien ne part tant que la fonction « push » et
--    les réglages du README (étape 7) ne sont pas en place.
--  Pour une installation EXISTANTE (migration 014 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 015, une base existante est identique à schema.sql.
-- =====================================================================

begin;

-- >>> notifications (section autonome, livrée par supabase/migrations/015_notifications.sql)
-- ---------------------------------------------------------------------
-- 20. Notifications (Web Push)
--  push_subscriptions : un appareil abonné = une ligne. L'adresse d'envoi
--  (endpoint) et les clés viennent du navigateur ; chacun ne voit et ne
--  gère que SES appareils, par save_push, delete_push et test_push.
--  Le chiffrement ne peut pas se faire en SQL : la base appelle (pg_net)
--  la fonction supabase/functions/push, qui chiffre, signe et envoie.
--  Configuration, hors de portée de l'API :
--   - private.push_settings : adresse de cette fonction, et « auto » ;
--   - Vault, secret « push_secret » : prouve à la fonction que l'appel
--     vient de cette base.
--  Tant que l'un des deux manque, rien n'est envoyé. Tant que « auto » est
--  faux, seule la notification de test part.
-- ---------------------------------------------------------------------

-- Seulement les services de notification des navigateurs (Google, Apple,
-- Mozilla, Microsoft) : la fonction n'appelle jamais une autre adresse.
create or replace function private.push_endpoint_ok(p text)
returns boolean language sql immutable set search_path = ''
as $$
  select coalesce(char_length(p) <= 1000 and p ~ ('^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com'
    || '|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)/[!-~]+$'), false);
$$;

create table public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth        text not null check (auth ~ '^[A-Za-z0-9_-]{22}$'),
  created_at  timestamptz not null default now()
);
create index push_subscriptions_user on public.push_subscriptions (user_id, created_at);

create table private.push_settings (
  id            boolean primary key default true check (id),   -- une seule ligne
  function_url  text not null check (function_url ~ '^https://'),
  auto          boolean not null default false
);
-- Un appel à la fonction = une ligne. request_id : la requête pg_net.
create table private.push_log (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  kind        text not null check (kind in ('test', 'auto')),
  sent_at     timestamptz not null default now(),
  devices     integer not null,
  request_id  bigint,
  checked     boolean not null default false
);
create index push_log_user on private.push_log (user_id, sent_at);
alter table private.push_settings enable row level security;
alter table private.push_log      enable row level security;

-- Abonner cet appareil. S'il l'était pour l'autre compte (appareil partagé),
-- il change de titulaire : jamais deux comptes sur un même appareil.
create or replace function public.save_push(p_endpoint text, p_p256dh text, p_auth text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  if not exists (select 1 from public.members where user_id = v_uid) then
    raise exception 'not_a_member' using errcode = '42501';
  end if;
  if not private.push_endpoint_ok(p_endpoint)
     or coalesce(p_p256dh, '') !~ '^[A-Za-z0-9_-]{87}$' or coalesce(p_auth, '') !~ '^[A-Za-z0-9_-]{22}$' then
    raise exception 'bad_push' using errcode = '22023';
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
    values (v_uid, p_endpoint, p_p256dh, p_auth)
    on conflict (endpoint) do update
      set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
  -- 10 appareils au plus : les plus anciens laissent la place.
  delete from public.push_subscriptions
   where id in (select s.id from public.push_subscriptions s where s.user_id = v_uid
                 order by s.created_at desc, s.id desc offset 10);
end $$;

create or replace function public.delete_push(p_endpoint text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = v_uid;
end $$;

-- Envoie un message aux appareils de p_user (ou au seul p_endpoint).
-- Rend le nombre d'appareils visés, ou null si l'envoi n'est pas configuré.
create or replace function private.push_post(p_user uuid, p_endpoint text, p_kind text, p_message jsonb)
returns integer language plpgsql set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
  v_to jsonb;
  v_req bigint;
begin
  select s.function_url into v_url from private.push_settings s;
  if v_url is null then return null; end if;
  select ds.decrypted_secret into v_secret from vault.decrypted_secrets ds where ds.name = 'push_secret';
  if v_secret is null then return null; end if;
  select jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth))
    into v_to from public.push_subscriptions s
   where s.user_id = p_user and (p_endpoint is null or s.endpoint = p_endpoint);
  if v_to is null then return 0; end if;
  select net.http_post(
    url := v_url,
    headers := jsonb_build_object('content-type', 'application/json', 'x-push-secret', v_secret),
    body := jsonb_build_object('to', v_to, 'message', p_message),
    timeout_milliseconds := 15000) into v_req;
  insert into private.push_log (user_id, kind, devices, request_id)
    values (p_user, p_kind, jsonb_array_length(v_to), v_req);
  return jsonb_array_length(v_to);
end $$;

-- Notification de test, sur l'appareil qui la demande : une par minute.
create or replace function public.test_push(p_endpoint text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  n integer;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  -- Verrou : deux demandes simultanées ne passent pas ensemble.
  perform 1 from public.push_subscriptions s where s.endpoint = p_endpoint and s.user_id = v_uid for update;
  if not found then raise exception 'push_unknown' using errcode = '22023'; end if;
  if exists (select 1 from private.push_log l
              where l.user_id = v_uid and l.kind = 'test' and l.sent_at > now() - interval '1 minute') then
    raise exception 'push_too_soon' using errcode = '22023';
  end if;
  n := private.push_post(v_uid, p_endpoint, 'test', jsonb_build_object(
    'title', 'Les Bons Comptes', 'body', 'Les notifications fonctionnent sur cet appareil.', 'to', 'accueil'));
  if n is null then raise exception 'push_not_configured' using errcode = '22023'; end if;
end $$;

alter table public.push_subscriptions enable row level security;
create policy push_subscriptions_select on public.push_subscriptions for select to authenticated
  using (user_id = auth.uid());
create policy push_subscriptions_aal2   on public.push_subscriptions as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());

revoke all on public.push_subscriptions, private.push_settings, private.push_log from public, anon, authenticated;
revoke all on function private.push_endpoint_ok(text), private.push_post(uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.save_push(text, text, text), public.delete_push(text), public.test_push(text) from public, anon, authenticated;
grant select on public.push_subscriptions to authenticated;
grant execute on function public.save_push(text, text, text), public.delete_push(text), public.test_push(text) to authenticated;

-- -- Envoi automatique, groupé -------------------------------------------
--  Chaque saisie qui demande quelque chose à l'autre parent le met en file
--  (une ligne par personne). La notification part 5 minutes après la
--  DERNIÈRE saisie, 15 minutes au plus après la première, et jamais entre
--  21 h et 8 h (heure de Paris) : tout part alors à 8 h.
--  Son texte est calculé à l'envoi, sur ce qui attend encore : ce qui a été
--  annulé, validé ou répondu entre-temps n'est pas annoncé. Ni montant ni
--  libellé : elle s'affiche sur l'écran verrouillé.

create table private.push_queue (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  first_at   timestamptz not null default now(),
  last_at    timestamptz not null default now(),
  proposal   boolean not null default false       -- une proposition de règle a été faite
);
alter table private.push_queue enable row level security;

create or replace function private.push_quiet(p_at timestamptz)
returns boolean language sql stable set search_path = ''
as $$
  select extract(hour from p_at at time zone 'Europe/Paris') not between 8 and 20;
$$;

-- Met p_user en file, s'il a un appareil et si l'envoi automatique est
-- allumé. Ne fait jamais échouer la saisie qui l'a déclenché.
create or replace function private.push_enqueue(p_user uuid, p_proposal boolean default false)
returns void language plpgsql set search_path = ''
as $$
begin
  if p_user is null
     or not exists (select 1 from private.push_settings s where s.auto)
     or not exists (select 1 from public.push_subscriptions s where s.user_id = p_user) then return; end if;
  insert into private.push_queue as pq (user_id, proposal) values (p_user, p_proposal)
    on conflict (user_id) do update set last_at = now(), proposal = pq.proposal or excluded.proposal;
exception when others then
  raise warning 'notification non mise en file : %', sqlerrm;
end $$;

create or replace function private.push_on_insert()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid;
  v_to uuid;
begin
  if tg_table_name = 'reviews' then
    -- « Pas d'accord » : à l'auteur de corriger. Une validation ne notifie pas.
    if to_jsonb(new) ->> 'decision' = 'contested' then
      select e.author into v_to from public.entries e where e.id = (to_jsonb(new) ->> 'entry_id')::uuid;
      perform private.push_enqueue(v_to);
    end if;
    return null;
  end if;
  if tg_table_name = 'entries' and to_jsonb(new) ->> 'kind' = 'void' then return null; end if;
  v_actor := (to_jsonb(new) ->> 'author')::uuid;
  select m.user_id into v_to from public.members m where m.household_id = new.household_id and m.user_id <> v_actor;
  perform private.push_enqueue(v_to);
  return null;
end $$;

create or replace function private.push_on_proposal()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_by uuid;
begin
  v_by := case
    when new.auto_accept_proposed_by is distinct from old.auto_accept_proposed_by then new.auto_accept_proposed_by
    when new.closure_proposed_by     is distinct from old.closure_proposed_by     then new.closure_proposed_by
    when new.pension_proposed_by     is distinct from old.pension_proposed_by     then new.pension_proposed_by
    when new.shares_proposed_by      is distinct from old.shares_proposed_by      then new.shares_proposed_by end;
  if v_by is not null then
    perform private.push_enqueue(m.user_id, true) from public.members m where m.household_id = new.id and m.user_id <> v_by;
  end if;
  return null;
end $$;

create trigger entries_push after insert on public.entries
  for each row execute function private.push_on_insert();
create trigger reviews_push after insert on public.reviews
  for each row execute function private.push_on_insert();
create trigger threads_push after insert on public.threads
  for each row execute function private.push_on_insert();
create trigger thread_posts_push after insert on public.thread_posts
  for each row execute function private.push_on_insert();
create trigger households_push after update on public.households
  for each row execute function private.push_on_proposal();

-- Ce qu'il y a à annoncer à p_user depuis p_since ; null s'il n'y a plus rien.
create or replace function private.push_message(p_user uuid, p_since timestamptz, p_proposal boolean, p_now timestamptz)
returns jsonb language plpgsql stable set search_path = ''
as $$
declare
  v_other text;
  v_kinds text[];
  n_items integer; n_bad integer; n_thr integer; n_prop integer := 0;
  v_parts text[] := array[]::text[];
  v_what text;
begin
  select o.display_name into v_other from public.members me
    join public.members o on o.household_id = me.household_id and o.user_id <> me.user_id
   where me.user_id = p_user;
  if not found then return null; end if;

  select count(*), array_agg(distinct d.kind::text) into n_items, v_kinds
    from private.pending_for(p_user, p_now) d where d.waiting_since >= p_since;
  select count(*) into n_bad from public.entries e
    cross join lateral (select r.decision::text as decision, r.created_at from public.reviews r
                         where r.entry_id = e.id order by r.created_at desc, r.id desc limit 1) r
   where e.author = p_user and r.decision = 'contested' and r.created_at >= p_since
     and not exists (select 1 from public.entries n where n.supersedes = e.id);
  select count(*) into n_thr from private.threads_for(p_user) t where t.waiting_since >= p_since;
  if p_proposal then
    select count(*) into n_prop from public.households h
      join public.members m on m.household_id = h.id and m.user_id = p_user
      cross join lateral unnest(array[h.auto_accept_proposed_by, h.closure_proposed_by, h.pension_proposed_by, h.shares_proposed_by]) b
     where b <> p_user;
  end if;

  if n_items > 0 then
    v_what := case when cardinality(v_kinds) > 1 then 'mixed' else v_kinds[1] end;
    v_parts := v_parts || ('a ajouté ' || case
      when n_items = 1 then case v_what when 'expense' then 'une dépense' when 'income' then 'un revenu'
                                        when 'pension' then 'un versement de pension' else 'un remboursement' end
      else n_items || case v_what when 'expense' then ' dépenses' when 'income' then ' revenus' when 'pension' then ' versements de pension'
                                  when 'settlement' then ' remboursements' else ' opérations' end end || ' à valider');
  end if;
  if n_bad > 0 then
    v_parts := v_parts || ('n’est pas d’accord avec ' || case when n_bad = 1 then 'une' else n_bad::text end || ' de vos saisies');
  end if;
  if n_thr > 0 then
    v_parts := v_parts || ('attend votre réponse' || case when n_thr > 1 then ' dans ' || n_thr || ' échanges' else '' end);
  end if;
  if n_prop > 0 then
    v_parts := v_parts || ('vous fait ' || case when n_prop = 1 then 'une proposition' else n_prop || ' propositions' end);
  end if;
  if cardinality(v_parts) = 0 then return null; end if;
  return jsonb_build_object(
    'title', 'Les Bons Comptes',
    'body', v_other || ' ' || case when cardinality(v_parts) = 1 then v_parts[1]
      else array_to_string(v_parts[1:cardinality(v_parts) - 1], ', ') || ' et ' || v_parts[cardinality(v_parts)] end || '.',
    'to', case when n_thr + n_prop = 0 then 'depenses' when n_items + n_bad + n_prop = 0 then 'echanges' else 'accueil' end);
end $$;

-- Oublie les appareils que leur service de notification dit disparus (404 :
-- adresse inconnue, 410 : désabonné), d'après les réponses aux envois passés.
create or replace function private.push_cleanup()
returns void language plpgsql set search_path = ''
as $$
declare
  r record;
begin
  for r in select l.id, l.user_id, x.status_code, x.content from private.push_log l
             join net._http_response x on x.id = l.request_id where not l.checked loop
    update private.push_log set checked = true where id = r.id;
    continue when r.status_code is distinct from 200;
    begin
      delete from public.push_subscriptions s
       where s.user_id = r.user_id and s.id::text in (
         select j ->> 'id' from jsonb_array_elements(r.content::jsonb -> 'results') j where j ->> 'status' in ('404', '410'));
    exception when others then
      raise warning 'réponse de la fonction push illisible : %', sqlerrm;
    end;
  end loop;
  delete from private.push_log where sent_at < now() - interval '30 days';
end $$;

-- Appelée chaque minute par pg_cron. Rend le nombre de personnes notifiées.
create or replace function private.send_pushes(p_now timestamptz default now())
returns integer language plpgsql set search_path = ''
as $$
declare
  r record;
  v_message jsonb;
  n integer := 0;
begin
  if not exists (select 1 from private.push_settings) then return 0; end if;
  perform private.push_cleanup();
  if not exists (select 1 from private.push_settings s where s.auto) then
    delete from private.push_queue;               -- éteint : rien ne s'accumule
    return 0;
  end if;
  if private.push_quiet(p_now) then return 0; end if;
  for r in select * from private.push_queue pq
            where least(pq.last_at + interval '5 minutes', pq.first_at + interval '15 minutes') <= p_now
              for update skip locked loop
    v_message := private.push_message(r.user_id, r.first_at, r.proposal, p_now);
    if v_message is not null and private.push_post(r.user_id, null, 'auto', v_message) > 0 then n := n + 1; end if;
    delete from private.push_queue where user_id = r.user_id;
  end loop;
  return n;
end $$;

revoke all on private.push_queue from public, anon, authenticated;
revoke all on function private.push_quiet(timestamptz), private.push_enqueue(uuid, boolean), private.push_on_insert(), private.push_on_proposal(),
  private.push_message(uuid, timestamptz, boolean, timestamptz), private.push_cleanup(), private.send_pushes(timestamptz) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.schedule('notifications', '* * * * *', 'select private.send_pushes()');
    -- Un passage par minute : on ne garde qu'une semaine de l'historique de CETTE tâche.
    perform cron.schedule('notifications-menage', '30 3 * * *',
      'delete from cron.job_run_details where end_time < now() - interval ''7 days'' and jobid in (select jobid from cron.job where jobname = ''notifications'')');
  else
    raise notice 'pg_cron ou pg_net indisponible : notifications non planifiées';
  end if;
end $$;
-- <<< notifications

commit;
