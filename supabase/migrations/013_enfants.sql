-- =====================================================================
--  Migration 013 : enfants.
--  Une liste de prénoms par espace, et le choix d'un ou plusieurs enfants
--  sur chaque dépense, revenu ou opération mensuelle. Les dépenses déjà
--  enregistrées restent sans enfant précisé.
--  Pour une installation EXISTANTE (migration 012 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 013, une base existante est identique à schema.sql.
-- =====================================================================

begin;

-- >>> enfants (section autonome, livrée par supabase/migrations/013_enfants.sql)
-- ---------------------------------------------------------------------
-- 18. Enfants
--  households.children : prénoms proposés à la saisie, liste commune que
--  chacun des deux parents complète ou réduit (add_child, remove_child).
--  entries.children : le ou les enfants concernés par une dépense ou un
--  revenu (null = non précisé). Ce sont les PRÉNOMS eux-mêmes, pas un lien
--  vers la liste : la changer ne réécrit donc jamais une dépense passée.
--  recurrences.children : repris à chaque mois enregistré.
--  Virgule et point-virgule interdits : ils séparent les prénoms dans le CSV.
-- ---------------------------------------------------------------------

create or replace function public.children_ok(p text[])
returns boolean language sql immutable set search_path = ''
as $$
  select coalesce(array_ndims(p), 0) = 1 and cardinality(p) <= 12
     and not exists (select 1 from unnest(p) n
                      where n is null or n <> btrim(n) or char_length(n) not between 1 and 40 or n ~ '[,;[:cntrl:]]')
     and (select count(distinct lower(n)) from unnest(p) n) = cardinality(p);
$$;

alter table public.households
  add column children text[] not null default '{}',
  add constraint households_children_ok check (cardinality(children) = 0 or public.children_ok(children));
alter table public.entries
  add column children text[],
  add constraint entries_children_ok check (children is null or (kind in ('expense', 'income') and public.children_ok(children)));
alter table public.recurrences
  add column children text[],
  add constraint recurrences_children_ok check (children is null or public.children_ok(children));

-- Ajouter un prénom à la liste (sans effet s'il y est déjà).
create or replace function public.add_child(p_name text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_h public.households;
  v_name text := btrim(coalesce(p_name, ''));
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  select h.* into v_h from public.households h
    join public.members m on m.household_id = h.id and m.user_id = v_uid
   for update of h;
  if not found then raise exception 'not_a_member' using errcode = '42501'; end if;
  if not public.children_ok(array[v_name]) then
    raise exception 'bad_child' using errcode = '22023';
  end if;
  if exists (select 1 from unnest(v_h.children) n where lower(n) = lower(v_name)) then return; end if;
  if cardinality(v_h.children) >= 12 then raise exception 'too_many_children' using errcode = '22023'; end if;
  update public.households set children = children || v_name where id = v_h.id;
end $$;

-- Ne plus proposer un prénom. Les dépenses déjà enregistrées le gardent.
create or replace function public.remove_child(p_name text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  update public.households h set children = array_remove(h.children, p_name)
   where exists (select 1 from public.members m where m.household_id = h.id and m.user_id = v_uid);
  if not found then raise exception 'not_a_member' using errcode = '42501'; end if;
end $$;

-- children_ok sert aux contrôles des tables : qui écrit doit pouvoir l'exécuter.
revoke all on function public.children_ok(text[]), public.add_child(text), public.remove_child(text) from public, anon, authenticated;
grant execute on function public.children_ok(text[]), public.add_child(text), public.remove_child(text) to authenticated;
-- <<< enfants

commit;
