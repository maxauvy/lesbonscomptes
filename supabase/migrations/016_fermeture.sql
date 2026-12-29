-- =====================================================================
--  Migration 016 : fermer l'espace, d'un commun accord.
--  - L'un propose, l'autre accepte : tout passe en lecture seule, reste
--    lisible et exportable, et peut être rouvert de la même façon.
--  Pour une installation EXISTANTE (migration 015 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 016, une base existante est identique à schema.sql.
-- =====================================================================

begin;

-- >>> fermeture (section autonome, livrée par supabase/migrations/016_fermeture.sql)
-- ---------------------------------------------------------------------
-- 21. Fermeture de l'espace, d'un commun accord
--  Quand il n'y a plus rien à partager : l'un propose, L'AUTRE accepte, et
--  l'espace passe en lecture seule. Tout reste lisible et exportable.
--   - Rien ne doit attendre une réponse. Un solde non nul est permis : il
--     est enregistré avec la proposition, et recalculé à l'acceptation.
--   - Lecture seule imposée ici, pas par l'application : ni écriture, ni
--     réponse, ni échange, ni règle, ni justificatif.
--   - Les propositions en cours (partage, clôture…) tombent.
--   - Réversible, de la même façon : l'un propose de rouvrir, l'autre
--     accepte. household_end_events garde chaque étape (ajout seul).
-- ---------------------------------------------------------------------

alter table public.households
  add column ended_at         timestamptz,
  add column ended_net        bigint,
  add column end_proposed_by  uuid references auth.users (id),
  add column end_proposed_net bigint,
  add constraint households_ended_ok check ((ended_at is null) = (ended_net is null)),
  add constraint households_end_proposal_ok check ((end_proposed_by is null) = (end_proposed_net is null));

create table public.household_end_events (
  id            uuid primary key default gen_random_uuid(),
  seq           bigint generated always as identity,
  household_id  uuid not null references public.households (id),
  actor         uuid not null references auth.users (id),
  reopen        boolean not null,                -- false : fermer ; true : rouvrir
  step          text not null check (step in ('proposed', 'accepted', 'refused', 'withdrawn')),
  net_cents     bigint not null,
  created_at    timestamptz not null default now()
);
create index household_end_events_household on public.household_end_events (household_id, seq);
create trigger household_end_events_no_mutation before update or delete on public.household_end_events
  for each row execute function public.forbid_mutation();
create trigger household_end_events_no_truncate before truncate on public.household_end_events
  for each statement execute function public.forbid_mutation();

-- Ce qui attend encore (écritures des deux parents, pension comprise) et le solde.
create or replace function private.end_totals(p_h uuid)
returns table (pending integer, net bigint)
language sql stable set search_path = ''
as $$
  select (select count(*) from public.members m cross join lateral private.pending_for(m.user_id, now()) d
           where m.household_id = p_h)::integer,
         (select t.net from private.closure_totals(p_h, 'infinity'::date) t);
$$;

-- Proposer de fermer (p_reopen = false) ou de rouvrir (true). Le sens est
-- redit par l'application : une page pas à jour ne propose pas l'inverse.
create or replace function public.propose_end(p_reopen boolean)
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
  if p_reopen is null or p_reopen <> (v_h.ended_at is not null) then raise exception 'end_state' using errcode = '22023'; end if;
  if v_h.end_proposed_by is not null then raise exception 'end_already_proposed' using errcode = '22023'; end if;
  select * into t from private.end_totals(v_h.id);
  if not p_reopen and t.pending > 0 then raise exception 'end_pending' using errcode = '22023'; end if;
  update public.households set end_proposed_by = v_uid, end_proposed_net = t.net where id = v_h.id;
  insert into public.household_end_events (household_id, actor, reopen, step, net_cents)
    values (v_h.id, v_uid, p_reopen, 'proposed', t.net);
end $$;

-- Accepter : uniquement l'AUTRE parent. Refuser : l'autre ; retirer : l'auteur.
create or replace function public.answer_end(p_accept boolean, p_reopen boolean)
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
  if p_accept is null or p_reopen is null or p_reopen <> (v_h.ended_at is not null) then
    raise exception 'end_state' using errcode = '22023';
  end if;
  if v_h.end_proposed_by is null then raise exception 'no_proposal' using errcode = '22023'; end if;
  if p_accept and v_h.end_proposed_by = v_uid then
    raise exception 'cannot_accept_own_proposal' using errcode = '42501';
  end if;
  if p_accept and p_reopen then
    update public.households set ended_at = null, ended_net = null, end_proposed_by = null, end_proposed_net = null where id = v_h.id;
  elsif p_accept then
    select * into t from private.end_totals(v_h.id);
    if t.pending > 0 then raise exception 'end_pending' using errcode = '22023'; end if;
    if t.net <> v_h.end_proposed_net then raise exception 'end_changed' using errcode = '22023'; end if;
    update public.households
       set ended_at = now(), ended_net = t.net, end_proposed_by = null, end_proposed_net = null,
           auto_accept_proposed_days = null, auto_accept_proposed_by = null,
           closure_proposed_through = null, closure_proposed_net = null, closure_proposed_by = null,
           pension_proposed_by = null, pension_proposed_payer = null, pension_proposed_amount = null,
           pension_proposed_from = null, pension_proposed_due_day = null,
           shares_proposed_by = null, shares_proposed = null
     where id = v_h.id;
  else
    update public.households set end_proposed_by = null, end_proposed_net = null where id = v_h.id;
  end if;
  insert into public.household_end_events (household_id, actor, reopen, step, net_cents)
    values (v_h.id, v_uid, p_reopen,
            case when p_accept then 'accepted' when v_h.end_proposed_by = v_uid then 'withdrawn' else 'refused' end,
            v_h.end_proposed_net);
end $$;

-- Lecture seule. Le verrou partagé fait attendre une acceptation en cours :
-- rien ne se glisse entre le calcul du solde et la fermeture. Ces gardes
-- passent après celles de chaque table (ordre alphabétique des déclencheurs).
create or replace function public.space_open_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_ended timestamptz;
begin
  select h.ended_at into v_ended from public.households h where h.id = new.household_id for share;
  if v_ended is not null then raise exception 'space_ended' using errcode = '42501'; end if;
  return new;
end $$;
create trigger entries_open_ins before insert on public.entries
  for each row execute function public.space_open_guard();
create trigger reviews_open_ins before insert on public.reviews
  for each row execute function public.space_open_guard();
create trigger threads_open_ins before insert on public.threads
  for each row execute function public.space_open_guard();
create trigger thread_posts_open_ins before insert on public.thread_posts
  for each row execute function public.space_open_guard();
create trigger recurrences_open_ins before insert or update on public.recurrences
  for each row execute function public.space_open_guard();

-- Les règles de l'espace ne changent plus : seule la fermeture elle-même bouge.
create or replace function public.households_open_guard()
returns trigger language plpgsql set search_path = ''
as $$
declare
  c constant text[] := array['ended_at', 'ended_net', 'end_proposed_by', 'end_proposed_net'];
begin
  if old.ended_at is not null and (to_jsonb(new) - c) is distinct from (to_jsonb(old) - c) then
    raise exception 'space_ended' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger households_open_upd before update on public.households
  for each row execute function public.households_open_guard();

create policy receipts_open on storage.objects as restrictive for insert to authenticated
  with check (bucket_id <> 'receipts' or not exists (
    select 1 from public.households h
     where h.id::text = (storage.foldername(objects.name))[1] and h.ended_at is not null));   -- pas « name » seul : households en a un aussi

alter table public.household_end_events enable row level security;
create policy household_end_events_select on public.household_end_events for select to authenticated
  using (public.is_member(household_id));
create policy household_end_events_aal2   on public.household_end_events as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());

revoke all on public.household_end_events from public, anon, authenticated;
revoke all on function private.end_totals(uuid), public.space_open_guard(), public.households_open_guard() from public, anon, authenticated;
revoke all on function public.propose_end(boolean), public.answer_end(boolean, boolean) from public, anon, authenticated;
grant select on public.household_end_events to authenticated;
grant execute on function public.propose_end(boolean), public.answer_end(boolean, boolean) to authenticated;

-- Espace fermé : plus de rappel pour les échanges restés ouverts.
create or replace function private.threads_for(p_user uuid)
returns table (kind public.thread_kind, title text, waiting_since timestamptz)
language sql stable set search_path = ''
as $$
  select t.kind, t.title, greatest(g.created_at, me.joined_at)
    from public.members me
    join public.threads t on t.household_id = me.household_id
    cross join lateral (
      select x.author, x.created_at, x.kind from (
        select p.author, p.created_at, p.id, p.kind::text as kind from public.thread_posts p
         where p.thread_id = t.id
           and (p.kind::text in ('reply', 'approved')
                or (p.kind::text = 'reopened' and not exists (     -- rouvrir un accord donné ne demande rien
                      select 1 from public.thread_posts a where a.thread_id = t.id and a.kind::text = 'approved')))
        union all
        select t.author, t.created_at, t.id, null) x
       order by x.created_at desc, x.id desc limit 1) g
   where me.user_id = p_user
     and not exists (select 1 from public.households h where h.id = me.household_id and h.ended_at is not null)
     and g.author <> p_user
     and g.kind is distinct from 'approved'
     and coalesce((select p.kind::text from public.thread_posts p
                    where p.thread_id = t.id and p.kind::text not in ('reply', 'approved')
                    order by p.created_at desc, p.id desc limit 1), 'reopened') = 'reopened'
   order by g.created_at;
$$;

-- Notifications : une proposition de fermer ou de rouvrir compte comme les autres.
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
    when new.shares_proposed_by      is distinct from old.shares_proposed_by      then new.shares_proposed_by
    when new.end_proposed_by         is distinct from old.end_proposed_by         then new.end_proposed_by end;
  if v_by is not null then
    perform private.push_enqueue(m.user_id, true) from public.members m where m.household_id = new.id and m.user_id <> v_by;
  end if;
  return null;
end $$;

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
      cross join lateral unnest(array[h.auto_accept_proposed_by, h.closure_proposed_by, h.pension_proposed_by, h.shares_proposed_by, h.end_proposed_by]) b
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

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.household_end_events;
  end if;
end $$;
-- <<< fermeture

commit;
