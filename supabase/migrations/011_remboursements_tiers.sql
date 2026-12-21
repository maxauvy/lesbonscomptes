-- =====================================================================
--  Migration 011 : remboursements par un tiers (mutuelle, CAF, CE…).
--  Un revenu peut être rattaché à une dépense (entries.refund_of) : seul le
--  reste à charge se partage.
--  Pour une installation EXISTANTE (migration 010 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 011, une base existante est identique à schema.sql.
-- =====================================================================

begin;

-- >>> remboursements tiers (section autonome, livrée par supabase/migrations/011_remboursements_tiers.sql)
-- ---------------------------------------------------------------------
-- 16. Remboursements par un tiers (mutuelle, CAF, comité d'entreprise…)
--  Le parent qui a reçu le remboursement l'enregistre comme un revenu
--  rattaché à la dépense, partagé dans les mêmes proportions : seul le reste
--  à charge se partage, quel que soit le parent remboursé. Validation par
--  l'autre parent, comme tout revenu (contrôle dans entries_guard).
-- ---------------------------------------------------------------------

alter table public.entries
  add column refund_of uuid references public.entries (id),
  add constraint entries_refund_ok check (refund_of is null or kind = 'income');
-- <<< remboursements tiers

-- Garde : le remboursement désigne une dépense du même foyer.
create or replace function public.entries_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  prev public.entries;
  v_closed date;
  v_terms record;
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

  -- 3 bis) Mouvement récurrent : un modèle de CE foyer, à soi, du même type.
  if new.recurrence_id is not null and not exists (
       select 1 from public.recurrences r
        where r.id = new.recurrence_id and r.household_id = new.household_id
          and r.author = v_uid and r.kind = new.kind::text) then
    raise exception 'bad_recurrence' using errcode = '22023';
  end if;

  -- 3 quater) Remboursement par un tiers (mutuelle, CAF…) : un revenu
  --          rattaché à une dépense de CE foyer (section 16).
  if new.refund_of is not null and not exists (
       select 1 from public.entries x
        where x.id = new.refund_of and x.household_id = new.household_id and x.kind = 'expense') then
    raise exception 'bad_refund' using errcode = '22023';
  end if;

  -- 3 ter) Pension : seul le parent qui la verse, selon les modalités
  --        acceptées par les deux pour ce mois-là.
  if new.kind = 'pension' then
    select t.* into v_terms from private.pension_terms_at(new.household_id, new.pension_month) t;
    if not found or v_terms.amount_cents = 0 then
      raise exception 'no_pension' using errcode = '22023';
    end if;
    if v_terms.payer <> v_uid then
      raise exception 'not_the_payer' using errcode = '42501';
    end if;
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
  --    avec l'acceptation d'une clôture). La pension n'est pas concernée :
  --    elle vit à part du solde des frais (section 15).
  select h.closed_through into v_closed from public.households h
   where h.id = new.household_id for share;
  if v_closed is not null and new.kind <> 'pension' and prev.kind is distinct from 'pension' and (
       (new.kind <> 'void' and new.spent_on <= v_closed)
    or (new.supersedes is not null and prev.spent_on <= v_closed)) then
    raise exception 'period_closed' using errcode = '42501';
  end if;
  return new;
end $$;

commit;
