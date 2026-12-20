-- =====================================================================
--  Migration 004 : validation automatique sans réponse.
--  Si les deux parents l'acceptent, une dépense ou un remboursement resté
--  sans réponse N jours est « validé d'office ». La règle ne change que
--  par accord des deux (proposition de l'un, acceptation de l'autre),
--  et chaque étape est tracée.
--  Pour une installation EXISTANTE (migration 003 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 et 004, une base existante est identique à schema.sql.
-- =====================================================================

begin;

alter table public.households
  add column auto_accept_days          smallint check (auto_accept_days between 1 and 90),
  add column auto_accept_since         timestamptz,
  add column auto_accept_proposed_days smallint check (auto_accept_proposed_days between 0 and 90),
  add column auto_accept_proposed_by   uuid references auth.users (id),
  add constraint households_auto_accept_ok check ((auto_accept_days is null) = (auto_accept_since is null));

-- >>> validation automatique (section autonome, livrée par supabase/migrations/004_validation_sans_reponse.sql)
-- ---------------------------------------------------------------------
-- 10. Validation automatique sans réponse
--  Si les DEUX parents l'ont accepté, une dépense ou un remboursement resté
--  sans aucune réponse N jours après sa saisie est « validé d'office ». Ce
--  statut est calculé (ledger.js) à partir de created_at (horodatage serveur)
--  et de la règle ci-dessous ; rien n'est écrit dans le journal.
--  La règle ne change que par accord : l'un propose, L'AUTRE accepte. Le
--  décompte repart de l'acceptation (auto_accept_since) : rien n'est validé
--  d'office rétroactivement. Chaque étape est tracée dans household_events
--  (ajout seul).
-- ---------------------------------------------------------------------

create type public.household_event_kind as enum
  ('auto_accept_proposed', 'auto_accept_accepted', 'auto_accept_refused', 'auto_accept_withdrawn');

create table public.household_events (
  id            uuid primary key default gen_random_uuid(),
  seq           bigint generated always as identity,      -- ordre exact des étapes
  household_id  uuid not null references public.households (id),
  actor         uuid not null references auth.users (id),
  kind          public.household_event_kind not null,
  days          smallint check (days between 0 and 90),   -- 0 = désactiver
  created_at    timestamptz not null default now()
);
create index household_events_household on public.household_events (household_id, seq);

create trigger household_events_no_mutation before update or delete on public.household_events
  for each row execute function public.forbid_mutation();
create trigger household_events_no_truncate before truncate on public.household_events
  for each statement execute function public.forbid_mutation();

-- Proposer une règle (p_days = 1..90 jours, ou 0 pour la désactiver). Une
-- nouvelle proposition remplace celle en cours (contre-proposition).
create or replace function public.propose_auto_accept(p_days integer)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_h public.households;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  select h.* into v_h from public.households h
    join public.members m on m.household_id = h.id and m.user_id = v_uid
   for update of h;
  if not found then raise exception 'not_a_member' using errcode = '42501'; end if;
  if p_days is null or p_days < 0 or p_days > 90 then raise exception 'bad_days' using errcode = '22023'; end if;
  if p_days = coalesce(v_h.auto_accept_days, 0) then raise exception 'no_change' using errcode = '22023'; end if;
  update public.households
     set auto_accept_proposed_days = p_days, auto_accept_proposed_by = v_uid
   where id = v_h.id;
  insert into public.household_events (household_id, actor, kind, days)
    values (v_h.id, v_uid, 'auto_accept_proposed', p_days);
end $$;

-- Répondre à la proposition en cours. Accepter : uniquement l'AUTRE parent.
-- Refuser : l'autre parent ; le parent qui a proposé peut, lui, la retirer.
create or replace function public.answer_auto_accept(p_accept boolean)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_h public.households;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  select h.* into v_h from public.households h
    join public.members m on m.household_id = h.id and m.user_id = v_uid
   for update of h;
  if not found then raise exception 'not_a_member' using errcode = '42501'; end if;
  if v_h.auto_accept_proposed_by is null then raise exception 'no_proposal' using errcode = '22023'; end if;
  if p_accept then
    if v_h.auto_accept_proposed_by = v_uid then
      raise exception 'cannot_accept_own_proposal' using errcode = '42501';
    end if;
    update public.households
       set auto_accept_days = nullif(v_h.auto_accept_proposed_days, 0),
           auto_accept_since = case when v_h.auto_accept_proposed_days = 0 then null else now() end,
           auto_accept_proposed_days = null, auto_accept_proposed_by = null
     where id = v_h.id;
  else
    update public.households
       set auto_accept_proposed_days = null, auto_accept_proposed_by = null
     where id = v_h.id;
  end if;
  insert into public.household_events (household_id, actor, kind, days)
    values (v_h.id, v_uid,
            case when p_accept then 'auto_accept_accepted'
                 when v_h.auto_accept_proposed_by = v_uid then 'auto_accept_withdrawn'
                 else 'auto_accept_refused' end::public.household_event_kind,
            v_h.auto_accept_proposed_days);
end $$;

alter table public.household_events enable row level security;
create policy household_events_select on public.household_events for select to authenticated
  using (public.is_member(household_id));
create policy household_events_aal2   on public.household_events as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());

revoke all on public.household_events from public, anon, authenticated;
revoke all on function public.propose_auto_accept(integer), public.answer_auto_accept(boolean) from public, anon, authenticated;
grant select on public.household_events to authenticated;
grant execute on function public.propose_auto_accept(integer), public.answer_auto_accept(boolean) to authenticated;
-- <<< validation automatique

commit;
