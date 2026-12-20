-- =====================================================================
--  Migration 006 : clôture (arrêter les comptes à une date, d'un commun accord).
--  L'un propose « comptes arrêtés au 30/11 : tel solde », l'autre accepte ;
--  ensuite, jusqu'à cette date, plus rien ne s'ajoute, ne se corrige ni ne
--  se valide.
--  Pour une installation EXISTANTE (migration 005 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 006, une base existante est identique à schema.sql.
-- =====================================================================

begin;

alter table public.households
  add column closed_through            date,
  add column closed_net                bigint,
  add column closure_proposed_through  date,
  add column closure_proposed_net      bigint,
  add column closure_proposed_by       uuid references auth.users (id),
  add constraint households_closed_ok check ((closed_through is null) = (closed_net is null)),
  add constraint households_closure_proposal_ok check (
    (closure_proposed_by is null) = (closure_proposed_through is null)
    and (closure_proposed_by is null) = (closure_proposed_net is null));

-- Gardes (section 4) : refuser toute écriture ou validation dans une période close.
create or replace function public.entries_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  prev public.entries;
  v_closed date;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  -- 1) Identité : jamais prise du client.
  if new.author is distinct from v_uid then
    raise exception 'author_mismatch' using errcode = '42501';
  end if;
  new.created_at := now();                       -- horodatage serveur

  -- 2) Foyer : l'auteur en est membre. Le premier parent peut commencer seul :
  --    ses écritures restent en attente jusqu'à ce que l'autre arrive et valide.
  if not exists (select 1 from public.members
                  where household_id = new.household_id and user_id = v_uid) then
    raise exception 'not_a_member' using errcode = '42501';
  end if;
  perform public.keep_invitation_alive(new.household_id);

  -- 3) Justificatif : doit être dans le dossier de CE foyer.
  if new.receipt_path is not null
     and (new.receipt_path not like new.household_id::text || '/%'
          or char_length(new.receipt_path) > 200
          or new.receipt_path like '%..%') then
    raise exception 'bad_receipt_path' using errcode = '22023';
  end if;

  if new.kind <> 'void' and new.spent_on > current_date + 31 then
    raise exception 'date_in_future' using errcode = '22023';
  end if;

  -- 4) Versions : seul l'auteur corrige ou annule SA propre écriture.
  if new.supersedes is not null then
    select * into prev from public.entries where id = new.supersedes;
    if not found or prev.household_id <> new.household_id then
      raise exception 'bad_supersedes' using errcode = '22023';
    end if;
    if prev.author <> v_uid then
      raise exception 'only_author_can_amend' using errcode = '42501';
    end if;
    if prev.kind = 'void' then raise exception 'bad_supersedes' using errcode = '22023'; end if;
    if new.kind <> 'void' and new.kind <> prev.kind then
      raise exception 'kind_change_forbidden' using errcode = '22023';
    end if;
  end if;

  -- 5) Clôture : rien ne s'ajoute, ne se corrige ni ne s'annule dans une
  --    période arrêtée d'un commun accord (verrou partagé : pas de course
  --    avec l'acceptation d'une clôture).
  select h.closed_through into v_closed from public.households h
   where h.id = new.household_id for share;
  if v_closed is not null and (
       (new.kind <> 'void' and new.spent_on <= v_closed)
    or (new.supersedes is not null and prev.spent_on <= v_closed)) then
    raise exception 'period_closed' using errcode = '42501';
  end if;
  return new;
end $$;

create or replace function public.reviews_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  e public.entries;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if new.reviewer is distinct from v_uid then
    raise exception 'reviewer_mismatch' using errcode = '42501';
  end if;
  select * into e from public.entries where id = new.entry_id;
  if not found then raise exception 'unknown_entry' using errcode = '22023'; end if;
  if not exists (select 1 from public.members
                  where household_id = e.household_id and user_id = v_uid) then
    raise exception 'not_a_member' using errcode = '42501';
  end if;
  -- Règle centrale : on ne valide JAMAIS sa propre écriture.
  if e.author = v_uid then raise exception 'cannot_review_own_entry' using errcode = '42501'; end if;
  if e.kind = 'void' then raise exception 'cannot_review_void' using errcode = '22023'; end if;
  if exists (select 1 from public.entries n where n.supersedes = e.id) then
    raise exception 'entry_superseded' using errcode = '22023';
  end if;
  -- Clôture : une période arrêtée d'un commun accord ne se rediscute plus.
  if e.spent_on <= (select h.closed_through from public.households h
                     where h.id = e.household_id for share) then
    raise exception 'period_closed' using errcode = '42501';
  end if;
  new.household_id := e.household_id;            -- dérivé, jamais pris du client
  new.created_at := now();
  return new;
end $$;

-- Rappels (section 11) : rien à valider dans une période close.
create or replace function private.pending_for(p_user uuid, p_now timestamptz)
returns table (kind public.entry_kind, amount_cents integer, spent_on date, description text,
               my_part integer, waiting_since timestamptz, deadline timestamptz)
language sql stable set search_path = ''
as $$
  select e.kind, e.amount_cents, e.spent_on, e.description,
         case when e.kind = 'expense'
              then round(e.amount_cents * (100 - e.author_share_pct) / 100.0)::integer
              else e.amount_cents end,
         greatest(e.created_at, me.joined_at),
         greatest(e.created_at, h.auto_accept_since) + make_interval(days => h.auto_accept_days)
    from public.members me
    join public.households h on h.id = me.household_id
    join public.entries e on e.household_id = me.household_id
   where me.user_id = p_user
     and e.author <> p_user
     and e.kind <> 'void'
     and not exists (select 1 from public.entries n where n.supersedes = e.id)
     and not exists (select 1 from public.reviews r where r.entry_id = e.id)
     and (h.closed_through is null or e.spent_on > h.closed_through)
     and (h.auto_accept_days is null
          or greatest(e.created_at, h.auto_accept_since) + make_interval(days => h.auto_accept_days) > p_now)
   order by e.spent_on, e.created_at;
$$;

-- >>> clôture (section autonome, livrée par supabase/migrations/006_cloture.sql)
-- ---------------------------------------------------------------------
-- 12. Clôture : arrêter les comptes à une date, d'un commun accord
--  L'un propose « comptes arrêtés au 30/11 : tel solde », L'AUTRE accepte.
--  Ensuite, jusqu'à cette date, plus rien ne s'ajoute, ne se corrige, ne
--  s'annule ni ne se valide (gardes des sections 4) : le passé est figé.
--  Conditions : les deux parents ont rejoint l'espace, la date est passée
--  et postérieure à la clôture précédente, et RIEN n'est en attente jusqu'à
--  cette date (validé, validé d'office ou « Pas d'accord », qui reste alors
--  définitivement hors du solde). À l'acceptation, le solde est recalculé :
--  s'il a changé depuis la proposition, l'acceptation est refusée.
--  Chaque étape est tracée dans closure_events (ajout seul).
-- ---------------------------------------------------------------------

create type public.closure_event_kind as enum
  ('closure_proposed', 'closure_accepted', 'closure_refused', 'closure_withdrawn');

create table public.closure_events (
  id            uuid primary key default gen_random_uuid(),
  seq           bigint generated always as identity,
  household_id  uuid not null references public.households (id),
  actor         uuid not null references auth.users (id),
  kind          public.closure_event_kind not null,
  through       date not null,
  net_cents     bigint not null,
  created_at    timestamptz not null default now()
);
create index closure_events_household on public.closure_events (household_id, seq);

create trigger closure_events_no_mutation before update or delete on public.closure_events
  for each row execute function public.forbid_mutation();
create trigger closure_events_no_truncate before truncate on public.closure_events
  for each statement execute function public.forbid_mutation();

-- Jusqu'à p_through (inclus, date de la dépense) : nombre d'éléments en
-- attente, nombre de « Pas d'accord », et solde validé (positif : le
-- parent 2 doit au parent 1). Mêmes règles que ledger.js (buildState) :
-- dernière réponse, sinon validée d'office (délai échu, ou période déjà close).
create or replace function private.closure_totals(p_h uuid, p_through date)
returns table (pending integer, contested integer, net bigint)
language sql stable set search_path = ''
as $$
  with cur as (
    select e.kind, e.amount_cents, e.author_share_pct, e.spent_on, e.created_at, m.slot,
           (select r.decision from public.reviews r where r.entry_id = e.id
             order by r.created_at desc, r.id desc limit 1) as last
      from public.entries e
      join public.members m on m.household_id = e.household_id and m.user_id = e.author
     where e.household_id = p_h and e.kind <> 'void' and e.spent_on <= p_through
       and not exists (select 1 from public.entries n where n.supersedes = e.id)
  ), st as (
    select cur.*,
           case when cur.last is not null then cur.last::text
                when h.closed_through is not null and cur.spent_on <= h.closed_through then 'accepted'
                when h.auto_accept_days is not null
                 and greatest(cur.created_at, h.auto_accept_since) + make_interval(days => h.auto_accept_days) <= now()
                  then 'accepted'
                else 'pending' end as status
      from cur cross join public.households h
     where h.id = p_h
  )
  select (count(*) filter (where status = 'pending'))::integer,
         (count(*) filter (where status = 'contested'))::integer,
         coalesce(sum(case when status = 'accepted' then
           (case when slot = 1 then 1 else -1 end)
           * (case when kind = 'expense' then round(amount_cents * (100 - author_share_pct) / 100.0)
                   else amount_cents end) end), 0)::bigint
    from st;
$$;

-- Proposer de clôturer jusqu'à p_through. Une nouvelle proposition remplace
-- celle en cours.
create or replace function public.propose_closure(p_through date)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_h public.households;
  t record;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  select h.* into v_h from public.households h
    join public.members m on m.household_id = h.id and m.user_id = v_uid
   for update of h;
  if not found then raise exception 'not_a_member' using errcode = '42501'; end if;
  if (select count(*) from public.members where household_id = v_h.id) <> 2 then
    raise exception 'partner_missing' using errcode = '42501';
  end if;
  if p_through is null or p_through >= current_date then raise exception 'bad_date' using errcode = '22023'; end if;
  if p_through <= v_h.closed_through then raise exception 'already_closed' using errcode = '22023'; end if;
  select * into t from private.closure_totals(v_h.id, p_through);
  if t.pending > 0 then raise exception 'pending_items' using errcode = '22023'; end if;
  update public.households
     set closure_proposed_through = p_through, closure_proposed_net = t.net, closure_proposed_by = v_uid
   where id = v_h.id;
  insert into public.closure_events (household_id, actor, kind, through, net_cents)
    values (v_h.id, v_uid, 'closure_proposed', p_through, t.net);
end $$;

-- Répondre à la proposition en cours. Accepter : uniquement l'AUTRE parent,
-- et seulement si le solde n'a pas changé. Refuser : l'autre ; le parent qui
-- a proposé peut, lui, retirer sa proposition.
create or replace function public.answer_closure(p_accept boolean)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_h public.households;
  t record;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  select h.* into v_h from public.households h
    join public.members m on m.household_id = h.id and m.user_id = v_uid
   for update of h;
  if not found then raise exception 'not_a_member' using errcode = '42501'; end if;
  if v_h.closure_proposed_by is null then raise exception 'no_proposal' using errcode = '22023'; end if;
  if p_accept then
    if v_h.closure_proposed_by = v_uid then
      raise exception 'cannot_accept_own_proposal' using errcode = '42501';
    end if;
    select * into t from private.closure_totals(v_h.id, v_h.closure_proposed_through);
    if t.pending > 0 then raise exception 'pending_items' using errcode = '22023'; end if;
    if t.net <> v_h.closure_proposed_net then raise exception 'closure_changed' using errcode = '22023'; end if;
    update public.households
       set closed_through = v_h.closure_proposed_through, closed_net = v_h.closure_proposed_net,
           closure_proposed_through = null, closure_proposed_net = null, closure_proposed_by = null
     where id = v_h.id;
  else
    update public.households
       set closure_proposed_through = null, closure_proposed_net = null, closure_proposed_by = null
     where id = v_h.id;
  end if;
  insert into public.closure_events (household_id, actor, kind, through, net_cents)
    values (v_h.id, v_uid,
            case when p_accept then 'closure_accepted'
                 when v_h.closure_proposed_by = v_uid then 'closure_withdrawn'
                 else 'closure_refused' end::public.closure_event_kind,
            v_h.closure_proposed_through, v_h.closure_proposed_net);
end $$;

alter table public.closure_events enable row level security;
create policy closure_events_select on public.closure_events for select to authenticated
  using (public.is_member(household_id));
create policy closure_events_aal2   on public.closure_events as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());

revoke all on public.closure_events from public, anon, authenticated;
revoke all on function private.closure_totals(uuid, date) from public, anon, authenticated;
revoke all on function public.propose_closure(date), public.answer_closure(boolean) from public, anon, authenticated;
grant select on public.closure_events to authenticated;
grant execute on function public.propose_closure(date), public.answer_closure(boolean) to authenticated;
-- <<< clôture

commit;
