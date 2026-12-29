-- =====================================================================
--  Migration 024 : corrige le bouton « Sauvegarder maintenant » (« UPDATE
--  requires a WHERE clause »). Aucune donnée n'est modifiée.
--  Pour une installation EXISTANTE (migration 023 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 024, une base existante est identique à schema.sql.
-- =====================================================================

begin;

-- >>> bouton de sauvegarde (section autonome, livrée par supabase/migrations/024_bouton_sauvegarde.sql)
-- ---------------------------------------------------------------------
-- 29. Demander une sauvegarde : même fonction que dans la section 28, avec
--  un « where ». Supabase refuse sans cela tout update ou delete demandé
--  depuis l'application, même à l'intérieur d'une fonction (safeupdate).
-- ---------------------------------------------------------------------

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
  update private.backup_settings b set requested_at = now(), request_id = v_req where b.singleton;
  insert into private.admin_log (admin_id, action) values (v_admin, 'sauvegarde demandée');
end $$;
-- <<< bouton de sauvegarde

commit;
