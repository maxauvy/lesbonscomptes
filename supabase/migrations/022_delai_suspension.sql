-- =====================================================================
--  Migration 022 : le délai de validation d'office s'arrête pendant la
--  suspension d'un espace. Aucune donnée existante n'est modifiée.
--  Pour une installation EXISTANTE (migration 021 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 022, une base existante est identique à schema.sql.
-- =====================================================================

begin;

-- >>> délai gelé (section autonome, livrée par supabase/migrations/022_delai_suspension.sql)
-- ---------------------------------------------------------------------
-- 27. Validation d'office : le délai s'arrête pendant une suspension
--  Personne ne peut répondre dans un espace suspendu : le temps passé ainsi
--  ne compte pas. Ce qui était déjà validé d'office avant le reste ; tout le
--  reste retrouve, au rétablissement, le temps qu'il lui manquait.
--  households.pauses : suspensions terminées, [{from, to}], dans l'ordre.
--  Même calcul dans ledger.js (deadlineOf).
-- ---------------------------------------------------------------------

alter table public.households add column pauses jsonb not null default '[]';

create or replace function private.auto_deadline(p_start timestamptz, p_days integer, p_pauses jsonb, p_suspended timestamptz)
returns timestamptz language plpgsql stable set search_path = ''
as $$
declare
  d timestamptz := p_start + make_interval(days => p_days);
  p record;
begin
  for p in select x.a, x.b from jsonb_to_recordset(p_pauses) as r("from" timestamptz, "to" timestamptz)
            cross join lateral (select r."from" as a, r."to" as b) x order by x.a loop
    if d > p.a and p_start < p.b then d := d + (p.b - greatest(p.a, p_start)); end if;
  end loop;
  if p_suspended is not null and d > p_suspended then return 'infinity'; end if;   -- gelé : pas d'échéance connue
  return d;
end $$;

create or replace function public.households_open_guard()
returns trigger language plpgsql set search_path = ''
as $$
declare
  a constant text[] := array['suspended_at', 'erase_after', 'erase_confirmed_at', 'pauses'];
  c constant text[] := array['ended_at', 'ended_net', 'end_proposed_by', 'end_proposed_net'];
begin
  -- Fin d'une suspension : on garde sa durée, pour décaler les échéances.
  if old.suspended_at is not null and new.suspended_at is null then
    new.pauses := old.pauses || jsonb_build_array(jsonb_build_object('from', old.suspended_at, 'to', now()));
  end if;
  if old.suspended_at is not null and (to_jsonb(new) - a) is distinct from (to_jsonb(old) - a) then
    raise exception 'space_suspended' using errcode = '42501';
  end if;
  if old.ended_at is not null and (to_jsonb(new) - a - c) is distinct from (to_jsonb(old) - a - c) then
    raise exception 'space_ended' using errcode = '42501';
  end if;
  return new;
end $$;

-- Mêmes fonctions que plus haut, avec le délai gelé.
create or replace function private.pending_for(p_user uuid, p_now timestamptz)
returns table (kind public.entry_kind, amount_cents integer, spent_on date, description text,
               my_part integer, waiting_since timestamptz, deadline timestamptz)
language sql stable set search_path = ''
as $$
  select e.kind, e.amount_cents, e.spent_on, e.description,
         case when e.kind in ('expense', 'income')
              then round(e.amount_cents * (100 - e.author_share_pct) / 100.0)::integer
              else e.amount_cents end,
         greatest(e.created_at, me.joined_at),
         private.auto_deadline(greatest(e.created_at, h.auto_accept_since), h.auto_accept_days, h.pauses, h.suspended_at)
    from public.members me
    join public.households h on h.id = me.household_id
    join public.entries e on e.household_id = me.household_id
   where me.user_id = p_user
     and e.author <> p_user
     and e.kind <> 'void'
     and not exists (select 1 from public.entries n where n.supersedes = e.id)
     and not exists (select 1 from public.reviews r where r.entry_id = e.id)
     and (h.closed_through is null or e.spent_on > h.closed_through or e.kind = 'pension')
     and (h.auto_accept_days is null
          or private.auto_deadline(greatest(e.created_at, h.auto_accept_since), h.auto_accept_days, h.pauses, h.suspended_at) > p_now)
   order by e.spent_on, e.created_at;
$$;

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
     where e.household_id = p_h and e.kind not in ('void', 'pension') and e.spent_on <= p_through
       and not exists (select 1 from public.entries n where n.supersedes = e.id)
  ), st as (
    select cur.*,
           case when cur.last is not null then cur.last::text
                when h.closed_through is not null and cur.spent_on <= h.closed_through then 'accepted'
                when h.auto_accept_days is not null
                 and private.auto_deadline(greatest(cur.created_at, h.auto_accept_since), h.auto_accept_days, h.pauses, h.suspended_at) <= now()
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
                   when kind = 'income' then -round(amount_cents * (100 - author_share_pct) / 100.0)
                   else amount_cents end) end), 0)::bigint
    from st;
$$;

revoke all on function private.auto_deadline(timestamptz, integer, jsonb, timestamptz) from public, anon, authenticated;
-- <<< délai gelé

commit;
