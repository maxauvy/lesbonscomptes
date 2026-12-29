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
-- <<< notifications

commit;
