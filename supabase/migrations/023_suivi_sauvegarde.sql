-- =====================================================================
--  Migration 023 : date de la dernière sauvegarde de nuit, et bouton pour
--  en lancer une, dans l'espace administrateur. Aucune donnée existante
--  n'est modifiée.
--  Pour une installation EXISTANTE (migration 022 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 023, une base existante est identique à schema.sql.
-- =====================================================================

begin;

-- >>> suivi des sauvegardes (section autonome, livrée par supabase/migrations/023_suivi_sauvegarde.sql)
-- ---------------------------------------------------------------------
-- 28. Sauvegarde de nuit (sauvegarde/README.md) : la suivre et la lancer
--  - Après chaque réussite, la sauvegarde ajoute une ligne. C'est la seule
--    chose que son compte, en lecture seule, peut écrire.
--  - Un administrateur peut en demander une : la base appelle GitHub, avec
--    un jeton gardé dans le Vault (backup_github_token). La page
--    d'administration ne voit ni le jeton, ni le nom du dépôt.
-- ---------------------------------------------------------------------

create table private.backups (
  id     bigint generated always as identity primary key,
  at     timestamptz not null default now(),
  bytes  bigint  not null check (bytes > 0),      -- base chiffrée, sans les justificatifs
  files  integer not null check (files >= 0),     -- justificatifs en tout
  sent   integer not null check (sent >= 0)       -- dont nouveaux
);
create table private.backup_settings (
  singleton    boolean primary key default true check (singleton),
  repository   text not null check (repository ~ '^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'),
  requested_at timestamptz,
  request_id   bigint
);
alter table private.backups         enable row level security;
alter table private.backup_settings enable row level security;

create or replace function private.backup_done(p_bytes bigint, p_files integer, p_sent integer)
returns void language sql security definer set search_path = ''
as $$ insert into private.backups (bytes, files, sent) values (p_bytes, p_files, p_sent); $$;

create or replace function public.admin_backup()
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  s private.backup_settings;
  v_ready boolean := false;
  v_status integer;
begin
  perform private.require_admin();
  select * into s from private.backup_settings;
  if found then
    begin
      execute $q$select exists (select 1 from vault.decrypted_secrets where name = 'backup_github_token')$q$ into v_ready;
      execute 'select r.status_code from net._http_response r where r.id = $1' into v_status using s.request_id;
    exception when others then null;                 -- Vault ou pg_net absent : pas de bouton
    end;
  end if;
  return jsonb_build_object(
    'last', (select jsonb_build_object('at', b.at, 'bytes', b.bytes, 'files', b.files, 'sent', b.sent)
               from private.backups b order by b.at desc, b.id desc limit 1),
    'can_request', v_ready, 'requested_at', s.requested_at, 'status', v_status);
end $$;

-- Demander une sauvegarde : une toutes les 10 minutes au plus.
create or replace function public.admin_request_backup()
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_admin uuid := private.require_admin();
  s private.backup_settings;
  v_token text;
  v_req bigint;
begin
  select * into s from private.backup_settings for update;
  if not found then raise exception 'backup_not_configured' using errcode = '22023'; end if;
  if s.requested_at > now() - interval '10 minutes' then raise exception 'backup_too_soon' using errcode = '22023'; end if;
  select ds.decrypted_secret into v_token from vault.decrypted_secrets ds where ds.name = 'backup_github_token';
  if v_token is null then raise exception 'backup_not_configured' using errcode = '22023'; end if;
  select net.http_post(
    url := 'https://api.github.com/repos/' || s.repository || '/actions/workflows/sauvegarde.yml/dispatches',
    headers := jsonb_build_object('content-type', 'application/json', 'accept', 'application/vnd.github+json',
      'user-agent', 'backup-trigger', 'authorization', 'Bearer ' || v_token),
    body := jsonb_build_object('ref', 'main'),
    timeout_milliseconds := 15000) into v_req;
  update private.backup_settings set requested_at = now(), request_id = v_req;
  insert into private.admin_log (admin_id, action) values (v_admin, 'sauvegarde demandée');
end $$;

revoke all on private.backups, private.backup_settings from public, anon, authenticated;
revoke all on function private.backup_done(bigint, integer, integer) from public, anon, authenticated;
revoke all on function public.admin_backup(), public.admin_request_backup() from public, anon, authenticated;
grant execute on function public.admin_backup(), public.admin_request_backup() to authenticated;
-- Le compte de lecture (sauvegarde/role.sql) existe déjà si la sauvegarde est en place.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'sauvegarde') then
    grant execute on function private.backup_done(bigint, integer, integer) to sauvegarde;
  end if;
end $$;
-- <<< suivi des sauvegardes

commit;
