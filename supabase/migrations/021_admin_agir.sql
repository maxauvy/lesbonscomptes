-- =====================================================================
--  Migration 021 : espace administrateur, actions (suspendre, effacer en
--  deux temps, dépanner). N'efface et ne suspend rien par elle-même.
--  Pour une installation EXISTANTE (migration 020 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 021, une base existante est identique à schema.sql.
-- =====================================================================

begin;

-- >>> administration : agir (section autonome, livrée par supabase/migrations/021_admin_agir.sql)
-- ---------------------------------------------------------------------
-- 26. Espace administrateur : agir
--  - Suspendre : l'espace passe en lecture seule, les parents peuvent
--    toujours le consulter et télécharger leur sauvegarde.
--  - Effacer, en deux temps : programmer (e-mail aux parents, suspension),
--    puis confirmer après le délai. Rien ne s'efface tout seul.
--  - Dépanner : renvoyer une invitation, retirer un second facteur perdu.
--  Ce qui ne se rattrape pas exige un code de sécurité saisi il y a moins
--  de 5 minutes : une session laissée ouverte ne suffit pas.
--  Le journal garde l'action et un identifiant abrégé, jamais une adresse :
--  il survit à l'effacement.
-- ---------------------------------------------------------------------

alter table public.households
  add column suspended_at       timestamptz,
  add column erase_after        timestamptz,       -- effacement programmé : possible à partir de cette date
  add column erase_confirmed_at timestamptz,       -- confirmé : l'administrateur a une heure pour effacer les fichiers, puis l'espace
  add constraint households_erase_ok check (
    (erase_after is null or suspended_at is not null) and (erase_confirmed_at is null or erase_after is not null));

-- Lecture seule : mêmes gardes que l'espace fermé (section 21).
create or replace function public.space_open_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v public.households;
begin
  select * into v from public.households h where h.id = new.household_id for share;
  if v.suspended_at is not null then raise exception 'space_suspended' using errcode = '42501'; end if;
  if v.ended_at is not null then raise exception 'space_ended' using errcode = '42501'; end if;
  return new;
end $$;
create trigger members_open_ins before insert on public.members
  for each row execute function public.space_open_guard();
create trigger invitations_open before insert or update on public.invitations
  for each row execute function public.space_open_guard();

create or replace function public.households_open_guard()
returns trigger language plpgsql set search_path = ''
as $$
declare
  a constant text[] := array['suspended_at', 'erase_after', 'erase_confirmed_at'];
  c constant text[] := array['ended_at', 'ended_net', 'end_proposed_by', 'end_proposed_net'];
begin
  if old.suspended_at is not null and (to_jsonb(new) - a) is distinct from (to_jsonb(old) - a) then
    raise exception 'space_suspended' using errcode = '42501';
  end if;
  if old.ended_at is not null and (to_jsonb(new) - a - c) is distinct from (to_jsonb(old) - a - c) then
    raise exception 'space_ended' using errcode = '42501';
  end if;
  return new;
end $$;

drop policy receipts_open on storage.objects;
create policy receipts_open on storage.objects as restrictive for insert to authenticated
  with check (bucket_id <> 'receipts' or not exists (
    select 1 from public.households h
     where h.id::text = (storage.foldername(objects.name))[1] and (h.ended_at is not null or h.suspended_at is not null)));

-- Pas de rappel pour un espace où l'on ne peut plus répondre.
create or replace function private.send_reminders(p_now timestamptz default now())
returns integer language plpgsql set search_path = ''
as $$
declare
  s private.reminder_settings;
  v_key text;
  r record;
  v_req bigint;
  n integer := 0;
begin
  select * into s from private.reminder_settings;
  if not found then
    raise notice 'rappels : private.reminder_settings est vide, rien n''est envoyé';
    return 0;
  end if;
  select ds.decrypted_secret into v_key from vault.decrypted_secrets ds where ds.name = 'brevo_api_key';
  if v_key is null then
    raise notice 'rappels : pas de secret « brevo_api_key » dans le Vault, rien n''est envoyé';
    return 0;
  end if;
  for r in select d.* from private.reminders_due(p_now) d
            where not exists (select 1 from public.members m join public.households h on h.id = m.household_id
                               where m.user_id = d.user_id and h.suspended_at is not null) loop
    select net.http_post(
      url := 'https://api.brevo.com/v3/smtp/email',
      headers := jsonb_build_object('api-key', v_key, 'content-type', 'application/json', 'accept', 'application/json'),
      body := jsonb_build_object(
        'sender', jsonb_build_object('name', s.sender_name, 'email', s.sender_email),
        'to', jsonb_build_array(jsonb_build_object('email', r.email, 'name', r.name)),
        'subject', r.subject, 'htmlContent', r.html, 'textContent', r.txt,
        'tags', jsonb_build_array('rappel'))) into v_req;
    insert into private.reminder_log (user_id, sent_at, items, threads, request_id)
      values (r.user_id, p_now, r.items, r.threads, v_req);
    n := n + 1;
  end loop;
  return n;
end $$;

-- Code de sécurité saisi il y a moins de 5 minutes (JWT : amr, méthode totp).
create or replace function private.require_fresh_admin()
returns uuid language plpgsql stable set search_path = ''
as $$
declare
  v_uid uuid := private.require_admin();
begin
  if not exists (
    select 1 from jsonb_array_elements(coalesce(auth.jwt() -> 'amr', '[]')) x
     where x ->> 'method' = 'totp' and to_timestamp((x ->> 'timestamp')::double precision) > now() - interval '5 minutes') then
    raise exception 'fresh_code' using errcode = '42501';
  end if;
  return v_uid;
end $$;

create or replace function private.admin_note(p_action text, p_id uuid)
returns void language sql set search_path = ''
as $$ insert into private.admin_log (admin_id, action) values (auth.uid(), p_action || ' (' || left(p_id::text, 8) || ')'); $$;

-- E-mail d'information, même présentation que les autres. Rend faux s'il n'a pas pu partir.
create or replace function private.send_notice(p_to text, p_title text, p_lines text[])
returns boolean language plpgsql set search_path = ''
as $$
declare
  s private.reminder_settings;
  v_key text;
  v_html text;
  v_font constant text := '-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif';
begin
  select * into s from private.reminder_settings;
  if s.app_url is null then return false; end if;
  select ds.decrypted_secret into v_key from vault.decrypted_secrets ds where ds.name = 'brevo_api_key';
  if v_key is null then return false; end if;
  select string_agg('<p style="margin:0 0 14px">' || private.html(l) || '</p>', '' order by n) into v_html from unnest(p_lines) with ordinality x(l, n);
  perform net.http_post(
    url := 'https://api.brevo.com/v3/smtp/email',
    headers := jsonb_build_object('api-key', v_key, 'content-type', 'application/json', 'accept', 'application/json'),
    body := jsonb_build_object(
      'sender', jsonb_build_object('name', s.sender_name, 'email', s.sender_email),
      'to', jsonb_build_array(jsonb_build_object('email', p_to)),
      'subject', 'Les Bons Comptes : ' || p_title,
      'htmlContent', '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>'
        || '<body style="margin:0;padding:32px 16px;background:#faf7f1"><div style="max-width:504px;margin:0 auto;padding:28px;background:#ffffff;border:1px solid #e8e2d6;border-top:6px solid #13777a;border-radius:22px;font-family:' || v_font || ';font-size:16px;line-height:1.5;color:#1f2a30">'
        || '<p style="margin:0 0 6px;font-weight:700;color:#5d6870">Les Bons Comptes</p><h1 style="margin:0 0 16px;font-size:22px;line-height:1.3">' || private.html(upper(left(p_title, 1)) || substr(p_title, 2)) || '</h1>' || v_html
        || '<p style="margin:24px 0 0"><a href="' || private.html(s.app_url) || '" style="display:inline-block;background:#13777a;color:#ffffff;padding:13px 22px;border-radius:14px;text-decoration:none;font-weight:600">Ouvrir Les Bons Comptes</a></p></div></body></html>',
      'textContent', array_to_string(p_lines, E'\n\n') || E'\n\nOuvrir Les Bons Comptes : ' || s.app_url,
      'tags', jsonb_build_array('administration')));
  return true;
exception when others then
  raise warning 'e-mail non envoyé : %', sqlerrm;
  return false;
end $$;

create or replace function private.admin_target(p_household uuid)
returns public.households language plpgsql set search_path = ''
as $$
declare v public.households;
begin
  select * into v from public.households h where h.id = p_household for update;
  if not found then raise exception 'space_unknown' using errcode = '22023'; end if;
  return v;
end $$;

create or replace function public.admin_suspend(p_household uuid, p_suspend boolean)
returns void language plpgsql security definer set search_path = ''
as $$
declare v public.households;
begin
  perform private.require_admin();
  v := private.admin_target(p_household);
  if v.erase_after is not null then raise exception 'erase_scheduled' using errcode = '22023'; end if;
  if p_suspend is null or p_suspend = (v.suspended_at is not null) then return; end if;
  update public.households set suspended_at = case when p_suspend then now() end where id = v.id;
  perform private.admin_note(case when p_suspend then 'espace suspendu' else 'espace rétabli' end, v.id);
end $$;

-- Programmer : p_now (espace de test) ne laisse aucun délai et n'écrit à personne.
-- Rend le nombre de parents prévenus par e-mail.
create or replace function public.admin_schedule_erase(p_household uuid, p_now boolean default false)
returns integer language plpgsql security definer set search_path = ''
as $$
declare
  v public.households;
  v_after timestamptz := now() + case when p_now then interval '0' else interval '7 days' end;
  v_mail text;
  n integer := 0;
begin
  perform private.require_admin();
  v := private.admin_target(p_household);
  if v.erase_after is not null then raise exception 'erase_scheduled' using errcode = '22023'; end if;
  if exists (select 1 from public.members m join private.admins a on a.user_id = m.user_id where m.household_id = v.id) then
    raise exception 'admin_account' using errcode = '22023';
  end if;
  update public.households set suspended_at = coalesce(suspended_at, now()), erase_after = v_after where id = v.id;
  perform private.admin_note(case when p_now then 'effacement immédiat demandé' else 'effacement programmé' end, v.id);
  if p_now then return 0; end if;
  for v_mail in select m.email from public.members m where m.household_id = v.id order by m.slot loop
    if private.send_notice(v_mail, 'votre espace va être effacé', array[
      'Votre espace partagé sera effacé définitivement à partir du ' || to_char(v_after at time zone 'Europe/Paris', 'DD/MM/YYYY')
        || ' : les deux comptes, les dépenses, les échanges et les justificatifs.',
      'D’ici là, il reste consultable, mais plus rien ne peut y être ajouté. Téléchargez votre sauvegarde : Réglages, partie « Documents ».',
      'Si vous avez besoin de cet historique ou si c’est une erreur, écrivez avant cette date à la personne qui gère l’application. Son adresse est sur la page « Vos données », accessible depuis les Réglages.']) then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- Annuler : l'espace est aussi rétabli.
create or replace function public.admin_cancel_erase(p_household uuid)
returns integer language plpgsql security definer set search_path = ''
as $$
declare
  v public.households;
  v_mail text;
  n integer := 0;
begin
  perform private.require_admin();
  v := private.admin_target(p_household);
  if v.erase_after is null then raise exception 'not_scheduled' using errcode = '22023'; end if;
  update public.households set suspended_at = null, erase_after = null, erase_confirmed_at = null where id = v.id;
  perform private.admin_note('effacement annulé', v.id);
  for v_mail in select m.email from public.members m where m.household_id = v.id order by m.slot loop
    if private.send_notice(v_mail, 'votre espace ne sera pas effacé', array['L’effacement de votre espace partagé est annulé. Vous pouvez de nouveau l’utiliser normalement.']) then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- Confirmer : adresse d'un parent retapée et code tout juste saisi. Rend les
-- fichiers à effacer ; l'accès à CES fichiers s'ouvre pour une heure.
create or replace function public.admin_confirm_erase(p_household uuid, p_email text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v public.households;
begin
  perform private.require_fresh_admin();
  v := private.admin_target(p_household);
  if v.erase_after is null then raise exception 'not_scheduled' using errcode = '22023'; end if;
  if v.erase_after > now() then raise exception 'erase_too_early' using errcode = '22023'; end if;
  if not exists (select 1 from public.members m where m.household_id = v.id and lower(m.email) = lower(btrim(p_email))) then
    raise exception 'email_mismatch' using errcode = '22023';
  end if;
  update public.households set erase_confirmed_at = now() where id = v.id;
  perform private.admin_note('effacement confirmé', v.id);
  return (select coalesce(jsonb_agg(o.name order by o.name), '[]') from storage.objects o
           where o.bucket_id = 'receipts' and (storage.foldername(o.name))[1] = v.id::text);
end $$;

create or replace function public.admin_may_erase_file(p_name text)
returns boolean language sql stable security definer set search_path = ''
as $$
  select public.aal2() and exists (select 1 from private.admins a where a.user_id = (select auth.uid()))
     and exists (select 1 from public.households h where h.id::text = (storage.foldername(p_name))[1]
                    and h.erase_confirmed_at > now() - interval '1 hour');
$$;
-- Storage exige de pouvoir lire une ligne pour l'effacer.
create policy receipts_admin_select on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and public.admin_may_erase_file(name));
create policy receipts_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'receipts' and public.admin_may_erase_file(name));

-- Dernier pas, une fois les fichiers effacés (erase_household le vérifie).
create or replace function public.admin_erase(p_household uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v public.households;
  v_mail text;
begin
  perform private.require_admin();
  v := private.admin_target(p_household);
  if v.erase_confirmed_at is null or v.erase_confirmed_at < now() - interval '1 hour' then
    raise exception 'not_confirmed' using errcode = '22023';
  end if;
  if exists (select 1 from public.members m join private.admins a on a.user_id = m.user_id where m.household_id = v.id) then
    raise exception 'admin_account' using errcode = '22023';
  end if;
  select m.email into v_mail from public.members m where m.household_id = v.id and m.slot = 1;
  perform private.admin_note('espace effacé', v.id);
  perform private.erase_household(v_mail, true);
end $$;

-- Un compte ordinaire, retrouvé par son adresse. Jamais celui d'un administrateur.
create or replace function private.admin_user(p_email text)
returns uuid language plpgsql stable set search_path = ''
as $$
declare v uuid;
begin
  select u.id into v from auth.users u where lower(u.email) = lower(btrim(p_email));
  if v is null then raise exception 'account_unknown' using errcode = '22023'; end if;
  if exists (select 1 from private.admins a where a.user_id = v) then raise exception 'admin_account' using errcode = '22023'; end if;
  return v;
end $$;

create or replace function public.admin_erase_account(p_email text)
returns void language plpgsql security definer set search_path = ''
as $$
declare v uuid;
begin
  perform private.require_fresh_admin();
  v := private.admin_user(p_email);
  if exists (select 1 from public.members m where m.user_id = v) then raise exception 'account_in_space' using errcode = '22023'; end if;
  perform private.admin_note('compte sans espace effacé', v);
  delete from auth.users u where u.id = v;
end $$;

create or replace function public.admin_resend_invitation(p_household uuid)
returns void language plpgsql security definer set search_path = ''
as $$
declare v_result text;
begin
  perform private.require_admin();
  perform private.admin_target(p_household);
  update public.invitations set expires_at = greatest(expires_at, now() + interval '7 days') where household_id = p_household and used_at is null;
  v_result := private.send_invitation(p_household);
  if v_result = 'too_soon' then raise exception 'invite_too_soon' using errcode = '22023'; end if;
  if v_result <> 'sent' then raise exception 'invite_not_configured' using errcode = '22023'; end if;
  perform private.admin_note('invitation renvoyée', p_household);
end $$;

-- Téléphone perdu : retire les applications de codes et ferme les sessions. La
-- personne se reconnecte avec le code reçu par e-mail, puis en enregistre une autre.
create or replace function public.admin_reset_mfa(p_email text)
returns boolean language plpgsql security definer set search_path = ''
as $$
declare v uuid;
begin
  perform private.require_fresh_admin();
  v := private.admin_user(p_email);
  delete from auth.mfa_factors f where f.user_id = v;
  delete from auth.sessions x where x.user_id = v;
  perform private.admin_note('second facteur réinitialisé', v);
  return private.send_notice((select u.email from auth.users u where u.id = v), 'votre code de sécurité a été réinitialisé', array[
    'À votre demande, votre application de codes a été retirée de votre compte. À la prochaine connexion, vous en enregistrerez une nouvelle.',
    'Vous n’avez rien demandé ? Changez vite le mot de passe de votre boîte mail et écrivez à la personne qui gère l’application. Son adresse est sur la page « Vos données ».']);
end $$;

-- Même liste que plus haut, avec la suspension et l'effacement programmé.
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
      'suspended_at', (select h.suspended_at from public.households h where h.id = p.household_id),
      'erase_after', (select h.erase_after from public.households h where h.id = p.household_id),
      'entries', p.entries, 'threads', p.threads, 'files', p.files, 'bytes', p.bytes,
      'parents', (select jsonb_agg(m.email order by m.slot) from public.members m where m.household_id = p.household_id),
      'invited', (select i.email from public.invitations i where i.household_id = p.household_id and i.used_at is null),
      'invited_at', (select i.emailed_at from public.invitations i where i.household_id = p.household_id and i.used_at is null))
      order by p.last_activity desc, p.household_id), '[]'))
    into v from page p;
  return v;
end $$;

revoke all on function private.require_fresh_admin(), private.admin_note(text, uuid), private.send_notice(text, text, text[]),
  private.admin_target(uuid), private.admin_user(text) from public, anon, authenticated;
revoke all on function public.admin_suspend(uuid, boolean), public.admin_schedule_erase(uuid, boolean), public.admin_cancel_erase(uuid),
  public.admin_confirm_erase(uuid, text), public.admin_may_erase_file(text), public.admin_erase(uuid), public.admin_erase_account(text),
  public.admin_resend_invitation(uuid), public.admin_reset_mfa(text) from public, anon, authenticated;
grant execute on function public.admin_suspend(uuid, boolean), public.admin_schedule_erase(uuid, boolean), public.admin_cancel_erase(uuid),
  public.admin_confirm_erase(uuid, text), public.admin_may_erase_file(text), public.admin_erase(uuid), public.admin_erase_account(text),
  public.admin_resend_invitation(uuid), public.admin_reset_mfa(text) to authenticated;
-- <<< administration : agir

commit;
