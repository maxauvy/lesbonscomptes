-- =====================================================================
--  Migration 019 : effacer un espace à la demande d'un parent.
--  N'efface rien par elle-même : elle ajoute la fonction, réservée au SQL
--  Editor (README, « Effacer un espace »).
--  Pour une installation EXISTANTE (migration 018 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 019, une base existante est identique à schema.sql.
-- =====================================================================

begin;

-- >>> effacement (section autonome, livrée par supabase/migrations/019_effacement.sql)
-- ---------------------------------------------------------------------
-- 24. Effacer un espace à la demande (README, « Effacer un espace »)
--  Réservé à l'administrateur, depuis le SQL Editor : aucun droit pour
--  l'API, donc aucun parent ne peut effacer l'historique de l'autre.
--  Sans « true », la fonction ne fait que montrer ce qui serait effacé.
--  Les justificatifs s'effacent d'abord dans Storage : supprimer leurs
--  lignes en SQL laisserait les fichiers en place. Tant qu'il en reste,
--  l'effacement est refusé.
-- ---------------------------------------------------------------------
create or replace function private.erase_household(p_email text, p_confirm boolean default false)
returns table (element text, valeur text) language plpgsql set search_path = ''
as $$
declare
  v_uid uuid;
  v_h uuid;
  v_users uuid[];
  v_files bigint;
  t text;
  -- Des plus dépendantes aux moins dépendantes. Une table oubliée ici ferait
  -- échouer l'effacement en entier (clé étrangère), sans rien effacer à moitié.
  v_tables constant text[] := array['thread_posts', 'reviews', 'entries', 'threads', 'recurrences', 'household_events',
    'closure_events', 'household_end_events', 'pension_terms', 'share_rules', 'invitations', 'members'];
begin
  select u.id into v_uid from auth.users u where lower(u.email) = lower(btrim(p_email));
  if v_uid is null then raise exception 'aucun compte pour cette adresse'; end if;
  select m.household_id into v_h from public.members m where m.user_id = v_uid;
  select coalesce(array_agg(m.user_id), array[v_uid]) into v_users from public.members m where m.household_id = v_h;
  select count(*) into v_files from storage.objects o where (storage.foldername(o.name))[1] = v_h::text;

  return query select 'Espace'::text, coalesce((select h.name from public.households h where h.id = v_h), 'aucun');
  return query select 'Compte'::text, u.email::text from auth.users u where u.id = any (v_users) order by u.email;
  return query select 'Dépenses et autres écritures'::text, count(*)::text from public.entries e where e.household_id = v_h;
  return query select 'Échanges'::text, count(*)::text from public.threads x where x.household_id = v_h;
  return query select 'Justificatifs à effacer d’abord dans Storage'::text,
    v_files || case when v_files > 0 then ' (dossier ' || v_h || ')' else '' end;
  if not coalesce(p_confirm, false) then
    return query select 'Résultat'::text, 'rien n’a été effacé (simulation)'::text;
    return;
  end if;
  if v_files > 0 then
    raise exception 'il reste % justificatif(s) : effacez d''abord le dossier % dans Storage', v_files, v_h;
  end if;

  if v_h is not null then
    -- Le journal refuse toute modification : ses gardes sont levés le temps de
    -- cette transaction (tables verrouillées), et reviennent si elle échoue.
    foreach t in array v_tables loop execute format('alter table public.%I disable trigger user', t); end loop;
    update public.entries e set agreement_id = null where e.household_id = v_h and e.agreement_id is not null;
    update public.threads x set entry_id = null where x.household_id = v_h and x.entry_id is not null;
    foreach t in array v_tables loop execute format('delete from public.%I where household_id = $1', t) using v_h; end loop;
    foreach t in array v_tables loop execute format('alter table public.%I enable trigger user', t); end loop;
    delete from public.households h where h.id = v_h;
  end if;
  delete from auth.users u where u.id = any (v_users);   -- avec leurs appareils, rappels et notifications
  return query select 'Résultat'::text, 'effacé définitivement'::text;
end $$;
revoke all on function private.erase_household(text, boolean) from public, anon, authenticated;
-- <<< effacement

commit;
