-- =====================================================================
--  Les Bons Comptes : schéma Supabase (Postgres)
--  À coller UNE FOIS dans Supabase > SQL Editor > Run.
--
--  Principes de sécurité (tout est appliqué PAR LA BASE, jamais par le
--  navigateur : un navigateur modifié ne change rien) :
--   1. Identité : l'auteur d'une écriture est toujours auth.uid(). Si le
--      client envoie un autre auteur, la base REFUSE (pas de substitution
--      silencieuse).
--   2. Journal en ajout seul : aucune modification ni suppression, même
--      pour un utilisateur connecté. Une correction = nouvelle version
--      qui référence l'ancienne ; seul l'auteur peut corriger/annuler.
--   3. Double validation : une dépense n'est "acceptée" que par L'AUTRE
--      parent. On ne peut jamais valider ses propres écritures.
--   4. Isolation : chaque foyer ne voit que ses lignes (RLS).
--   5. Foyer fermé à 2 membres, rejoint uniquement via une invitation
--      liée à l'e-mail vérifié de la personne invitée. Le premier parent
--      peut commencer seul : tout ce qu'il saisit attend la validation
--      de l'autre.
--   6. MFA (TOTP) obligatoire : sans session "aal2", aucune donnée lisible.
-- =====================================================================

begin;

-- ---------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------

create table public.households (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(btrim(name)) between 1 and 80),
  created_by  uuid not null references auth.users (id),
  created_at  timestamptz not null default now(),
  -- Validation automatique sans réponse (section 10) : en vigueur, et proposition en cours.
  auto_accept_days          smallint check (auto_accept_days between 1 and 90),
  auto_accept_since         timestamptz,
  auto_accept_proposed_days smallint check (auto_accept_proposed_days between 0 and 90),
  auto_accept_proposed_by   uuid references auth.users (id),
  constraint households_auto_accept_ok check ((auto_accept_days is null) = (auto_accept_since is null)),
  -- Clôture (section 12) : période arrêtée d'un commun accord, et proposition en cours.
  closed_through            date,
  closed_net                bigint,
  closure_proposed_through  date,
  closure_proposed_net      bigint,
  closure_proposed_by       uuid references auth.users (id),
  constraint households_closed_ok check ((closed_through is null) = (closed_net is null)),
  constraint households_closure_proposal_ok check (
    (closure_proposed_by is null) = (closure_proposed_through is null)
    and (closure_proposed_by is null) = (closure_proposed_net is null))
);

create table public.members (
  household_id  uuid not null references public.households (id),
  user_id       uuid not null references auth.users (id),
  slot          smallint not null check (slot in (1, 2)),
  display_name  text not null check (char_length(btrim(display_name)) between 1 and 40),
  email         text not null,
  joined_at     timestamptz not null default now(),
  primary key (household_id, user_id),
  unique (household_id, slot),
  unique (user_id)                       -- une personne = un seul foyer
);

create table public.invitations (
  household_id  uuid primary key references public.households (id),
  email         text not null,           -- en minuscules
  invited_by    uuid not null references auth.users (id),
  expires_at    timestamptz not null,
  used_at       timestamptz,
  -- Prénom provisoire donné par le créateur, en attendant que l'invité choisisse le sien.
  partner_name  text check (partner_name is null or char_length(btrim(partner_name)) between 1 and 40)
);

create type public.entry_kind as enum ('expense', 'settlement', 'void', 'income', 'pension');

-- Journal en ajout seul.
--  expense    : l'auteur a PAYÉ amount_cents. author_share_pct = part que
--               l'auteur supporte lui-même (le reste est dû par l'autre).
--  settlement : l'auteur a VERSÉ amount_cents à l'autre (remboursement).
--  void       : annule la version désignée par `supersedes`.
--  income     : l'auteur a REÇU amount_cents pour les enfants (allocation
--               CAF…). author_share_pct = part qu'il garde ; il doit le
--               reste à l'autre (une dépense, dans l'autre sens). Rattaché
--               à une dépense (refund_of), c'est un remboursement par un
--               tiers (mutuelle…) : seul le reste à charge est partagé.
--  pension    : l'auteur a VERSÉ amount_cents de pension alimentaire pour le
--               mois pension_month (section 15). Hors du solde des frais.
create table public.entries (
  id               uuid primary key default gen_random_uuid(),
  household_id     uuid not null references public.households (id),
  author           uuid not null default auth.uid() references auth.users (id),
  kind             public.entry_kind not null,
  supersedes       uuid references public.entries (id),
  amount_cents     integer,
  spent_on         date,
  description      text,
  category         text,
  author_share_pct smallint,
  receipt_path     text,
  note             text,
  created_at       timestamptz not null default now(),

  constraint entries_expense_ok check (kind <> 'expense' or (
        amount_cents between 1 and 100000000
    and spent_on is not null
    and char_length(btrim(coalesce(description, ''))) between 1 and 200
    and char_length(btrim(coalesce(category, ''))) between 1 and 40
    and author_share_pct between 0 and 100)),
  constraint entries_settlement_ok check (kind <> 'settlement' or (
        amount_cents between 1 and 100000000
    and spent_on is not null
    and author_share_pct is null
    and category is null
    and char_length(coalesce(description, '')) <= 200)),
  constraint entries_income_ok check (kind <> 'income' or (
        amount_cents between 1 and 100000000
    and spent_on is not null
    and char_length(btrim(coalesce(description, ''))) between 1 and 200
    and char_length(btrim(coalesce(category, ''))) between 1 and 40
    and author_share_pct between 0 and 100)),
  constraint entries_void_ok check (kind <> 'void' or (
        supersedes is not null
    and amount_cents is null and spent_on is null and description is null
    and category is null and author_share_pct is null and receipt_path is null)),
  constraint entries_note_len check (char_length(coalesce(note, '')) <= 500)
);

-- Une version ne peut avoir qu'un seul successeur (pas de fork de l'historique).
create unique index entries_one_successor on public.entries (supersedes)
  where supersedes is not null;
create index entries_household_created on public.entries (household_id, created_at);

create type public.review_decision as enum ('accepted', 'contested');

create table public.reviews (
  id            uuid primary key default gen_random_uuid(),
  entry_id      uuid not null references public.entries (id),
  household_id  uuid not null references public.households (id),
  reviewer      uuid not null default auth.uid() references auth.users (id),
  decision      public.review_decision not null,
  comment       text check (char_length(coalesce(comment, '')) <= 500),
  created_at    timestamptz not null default now(),
  constraint reviews_contest_needs_comment check (
    decision = 'accepted' or char_length(btrim(coalesce(comment, ''))) > 0)
);
create index reviews_entry on public.reviews (entry_id, created_at);

-- ---------------------------------------------------------------------
-- 2. Fonctions utilitaires (security definer : lisent sans passer par la RLS)
-- ---------------------------------------------------------------------

create or replace function public.is_member(h uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.members m
    where m.household_id = h and m.user_id = (select auth.uid())
  );
$$;

-- Vrai seulement si la session a passé le second facteur (TOTP).
create or replace function public.aal2()
returns boolean language sql stable set search_path = ''
as $$
  select coalesce((select auth.jwt() ->> 'aal'), '') = 'aal2';
$$;

-- Tant que le second parent n'a pas rejoint, chaque écriture du premier
-- prolonge l'invitation de 7 jours : elle n'expire pas pendant qu'il utilise
-- l'outil. Appelée uniquement par les gardes (aucun droit d'exécution donné).
create or replace function public.keep_invitation_alive(h uuid)
returns void language sql security definer set search_path = ''
as $$
  update public.invitations
     set expires_at = greatest(expires_at, now() + interval '7 days')
   where household_id = h and used_at is null;
$$;

-- ---------------------------------------------------------------------
-- 3. Création du foyer / invitation / adhésion (seul chemin pour écrire
--    dans households, members, invitations)
-- ---------------------------------------------------------------------

create or replace function public.create_household(
  p_household_name text, p_my_name text, p_partner_email text, p_partner_name text default null)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_partner text := lower(btrim(coalesce(p_partner_email, '')));
  v_h uuid;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  if exists (select 1 from public.members where user_id = v_uid) then
    raise exception 'already_member' using errcode = '23505';
  end if;
  select lower(u.email) into v_email from auth.users u
   where u.id = v_uid and u.email_confirmed_at is not null;
  if v_email is null then raise exception 'email_not_confirmed' using errcode = '42501'; end if;
  if v_partner !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'invalid_email' using errcode = '22023';
  end if;
  if v_partner = v_email then raise exception 'same_email' using errcode = '22023'; end if;

  insert into public.households (name, created_by)
    values (p_household_name, v_uid) returning id into v_h;
  insert into public.members (household_id, user_id, slot, display_name, email)
    values (v_h, v_uid, 1, p_my_name, v_email);
  insert into public.invitations (household_id, email, invited_by, expires_at, partner_name)
    values (v_h, v_partner, v_uid, now() + interval '7 days', nullif(btrim(coalesce(p_partner_name, '')), ''));
  return v_h;
end $$;

-- Corriger l'e-mail invité (et le prénom provisoire) / prolonger : uniquement
-- par le créateur, tant que le second parent n'a pas rejoint.
create or replace function public.renew_invitation(p_partner_email text, p_partner_name text default null)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_h uuid;
  v_partner text := lower(btrim(coalesce(p_partner_email, '')));
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  select household_id into v_h from public.members where user_id = v_uid and slot = 1;
  if v_h is null then raise exception 'not_creator' using errcode = '42501'; end if;
  if (select count(*) from public.members where household_id = v_h) <> 1 then
    raise exception 'household_full' using errcode = '42501';
  end if;
  if v_partner !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'invalid_email' using errcode = '22023';
  end if;
  if v_partner = (select email from public.members where user_id = v_uid) then
    raise exception 'same_email' using errcode = '22023';
  end if;
  update public.invitations
     set email = v_partner, expires_at = now() + interval '7 days', used_at = null,
         partner_name = coalesce(nullif(btrim(coalesce(p_partner_name, '')), ''), partner_name)
   where household_id = v_h;
end $$;

-- Invitations en attente pour l'e-mail VÉRIFIÉ de l'appelant. On renvoie
-- aussi l'e-mail et le prénom de la personne qui invite : l'invité doit
-- pouvoir vérifier de visu à qui il s'apprête à se lier. suggested_name : le
-- prénom provisoire choisi par le créateur, proposé (modifiable) à l'invité.
create or replace function public.my_pending_invitations()
returns table (household_id uuid, household_name text, inviter_name text,
               inviter_email text, expires_at timestamptz, suggested_name text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  select lower(u.email) into v_email from auth.users u
   where u.id = v_uid and u.email_confirmed_at is not null;
  return query
    select i.household_id, h.name, m.display_name, m.email, i.expires_at, i.partner_name
      from public.invitations i
      join public.households h on h.id = i.household_id
      join public.members m on m.household_id = i.household_id and m.user_id = i.invited_by
     where i.email = v_email and i.used_at is null and i.expires_at > now();
end $$;

create or replace function public.accept_invitation(p_household uuid, p_my_name text)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_inv public.invitations;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  if exists (select 1 from public.members where user_id = v_uid) then
    raise exception 'already_member' using errcode = '23505';
  end if;
  select lower(u.email) into v_email from auth.users u
   where u.id = v_uid and u.email_confirmed_at is not null;
  if v_email is null then raise exception 'email_not_confirmed' using errcode = '42501'; end if;

  select * into v_inv from public.invitations i
   where i.household_id = p_household and i.email = v_email
     and i.used_at is null and i.expires_at > now()
   for update;
  if not found then raise exception 'no_invitation' using errcode = '42501'; end if;
  if (select count(*) from public.members where household_id = p_household) <> 1 then
    raise exception 'household_full' using errcode = '42501';
  end if;

  insert into public.members (household_id, user_id, slot, display_name, email)
    values (p_household, v_uid, 2, p_my_name, v_email);
  update public.invitations set used_at = now() where household_id = p_household;
  return p_household;
end $$;

-- ---------------------------------------------------------------------
-- 4. Gardes (triggers) : c'est ici que l'usurpation est rendue impossible
-- ---------------------------------------------------------------------

create or replace function public.forbid_mutation()
returns trigger language plpgsql set search_path = ''
as $$
begin
  raise exception 'ledger_is_append_only' using errcode = '42501';
end $$;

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

  -- 3 quinquies) Accord avant de dépenser : une dépense rattachée à une
  --             demande d'accord de CE foyer, que l'autre parent a acceptée
  --             (section 17). Plusieurs dépenses par accord.
  if new.agreement_id is not null and not exists (
       select 1 from public.threads t
        where t.id = new.agreement_id and t.household_id = new.household_id
          and t.kind = 'agreement'
          and exists (select 1 from public.thread_posts p
                       where p.thread_id = t.id and p.kind = 'approved')) then
    raise exception 'bad_agreement' using errcode = '22023';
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
  -- Clôture : une période arrêtée d'un commun accord ne se rediscute plus
  -- (sauf la pension, à part du solde des frais).
  if e.kind <> 'pension' and e.spent_on <= (select h.closed_through from public.households h
                     where h.id = e.household_id for share) then
    raise exception 'period_closed' using errcode = '42501';
  end if;
  new.household_id := e.household_id;            -- dérivé, jamais pris du client
  new.created_at := now();
  return new;
end $$;

create trigger entries_guard_ins before insert on public.entries
  for each row execute function public.entries_guard();
create trigger entries_no_mutation before update or delete on public.entries
  for each row execute function public.forbid_mutation();
create trigger entries_no_truncate before truncate on public.entries
  for each statement execute function public.forbid_mutation();

create trigger reviews_guard_ins before insert on public.reviews
  for each row execute function public.reviews_guard();
create trigger reviews_no_mutation before update or delete on public.reviews
  for each row execute function public.forbid_mutation();
create trigger reviews_no_truncate before truncate on public.reviews
  for each statement execute function public.forbid_mutation();

-- ---------------------------------------------------------------------
-- 5. Row Level Security
-- ---------------------------------------------------------------------

alter table public.households  enable row level security;
alter table public.members     enable row level security;
alter table public.invitations enable row level security;
alter table public.entries     enable row level security;
alter table public.reviews     enable row level security;

create policy households_select  on public.households  for select to authenticated
  using (public.is_member(id));
create policy members_select     on public.members     for select to authenticated
  using (public.is_member(household_id));
create policy invitations_select on public.invitations for select to authenticated
  using (public.is_member(household_id));
create policy entries_select     on public.entries     for select to authenticated
  using (public.is_member(household_id));
create policy entries_insert     on public.entries     for insert to authenticated
  with check (public.is_member(household_id) and author = (select auth.uid()));
create policy reviews_select     on public.reviews     for select to authenticated
  using (public.is_member(household_id));
create policy reviews_insert     on public.reviews     for insert to authenticated
  with check (public.is_member(household_id) and reviewer = (select auth.uid()));

-- Pas de policy update/delete/insert sur households, members, invitations :
-- ces tables ne se modifient que par les fonctions ci-dessus.

-- MFA obligatoire : policies RESTRICTIVES (s'ajoutent aux précédentes).
-- Pour désactiver l'exigence MFA : supprimer ces 5 policies "*_aal2".
create policy households_aal2  on public.households  as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());
create policy members_aal2     on public.members     as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());
create policy invitations_aal2 on public.invitations as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());
create policy entries_aal2     on public.entries     as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());
create policy reviews_aal2     on public.reviews     as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());

-- ---------------------------------------------------------------------
-- 6. Droits SQL (principe du moindre privilège)
-- ---------------------------------------------------------------------

revoke all on all tables    in schema public from public, anon, authenticated;
revoke all on all functions in schema public from public, anon, authenticated;

grant usage on schema public to authenticated;
grant select on public.households, public.members, public.invitations,
                public.entries, public.reviews to authenticated;
grant insert on public.entries, public.reviews to authenticated;
grant execute on function
  public.is_member(uuid), public.aal2(),
  public.create_household(text, text, text, text),
  public.renew_invitation(text, text),
  public.my_pending_invitations(),
  public.accept_invitation(uuid, text)
  to authenticated;

-- ---------------------------------------------------------------------
-- 7. Justificatifs (Storage) : privés, 5 Mo, images/PDF, non modifiables
-- ---------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 5242880,
        array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do update
  set public = false, file_size_limit = 5242880,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

create policy receipts_select on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and exists (
    select 1 from public.members m
     where m.user_id = (select auth.uid())
       and m.household_id::text = (storage.foldername(name))[1]));
create policy receipts_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'receipts' and exists (
    select 1 from public.members m
     where m.user_id = (select auth.uid())
       and m.household_id::text = (storage.foldername(name))[1]));
-- Pas de policy update/delete : un justificatif déposé ne peut pas être remplacé.
create policy receipts_aal2 on storage.objects as restrictive for all to authenticated
  using (bucket_id <> 'receipts' or public.aal2())
  with check (bucket_id <> 'receipts' or public.aal2());

-- ---------------------------------------------------------------------
-- 8. Temps réel (si disponible)
-- ---------------------------------------------------------------------

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.entries, public.reviews;
  end if;
end $$;

-- >>> questions (section autonome, d'abord livrée par supabase/migrations/002_questions.sql ;
--     threads_guard modifié ensuite par 003_demarrer_seul.sql)
-- ---------------------------------------------------------------------
-- 9. Questions / tâches et discussions
--  threads      : une question ou une tâche posée par un parent (l'"auteur"),
--                 éventuellement rattachée à une écriture du journal.
--  thread_posts : fil chronologique : réponses (les deux parents) ET
--                 changements de statut (resolved / withdrawn / reopened),
--                 que SEUL l'auteur de la question peut faire : c'est à lui
--                 de dire si la réponse lui convient.
--  Même principe que le journal : ajout seul, identité = auth.uid(),
--  horodatage serveur, foyer dérivé côté serveur.
-- ---------------------------------------------------------------------

create type public.thread_kind as enum ('question', 'task', 'agreement');
create type public.thread_post_kind as enum ('reply', 'resolved', 'withdrawn', 'reopened', 'approved', 'declined');

create table public.threads (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id),
  author        uuid not null default auth.uid() references auth.users (id),
  kind          public.thread_kind not null,
  title         text not null check (char_length(btrim(title)) between 1 and 120),
  body          text check (char_length(coalesce(body, '')) <= 2000),
  due_on        date,
  entry_id      uuid references public.entries (id),
  created_at    timestamptz not null default now(),
  constraint threads_due_only_tasks check (kind in ('task', 'agreement') or due_on is null)
);
create index threads_household_created on public.threads (household_id, created_at);

create table public.thread_posts (
  id            uuid primary key default gen_random_uuid(),
  thread_id     uuid not null references public.threads (id),
  household_id  uuid not null references public.households (id),
  author        uuid not null default auth.uid() references auth.users (id),
  kind          public.thread_post_kind not null,
  body          text check (char_length(coalesce(body, '')) <= 2000),
  created_at    timestamptz not null default now(),
  constraint thread_posts_reply_needs_body check (
    kind <> 'reply' or char_length(btrim(coalesce(body, ''))) > 0)
);
create index thread_posts_thread on public.thread_posts (thread_id, created_at);
create index thread_posts_household_created on public.thread_posts (household_id, created_at);

create or replace function public.threads_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if new.author is distinct from v_uid then
    raise exception 'author_mismatch' using errcode = '42501';
  end if;
  new.created_at := now();
  if not exists (select 1 from public.members
                  where household_id = new.household_id and user_id = v_uid) then
    raise exception 'not_a_member' using errcode = '42501';
  end if;
  perform public.keep_invitation_alive(new.household_id);
  -- Une question sur une écriture : l'écriture doit être de CE foyer.
  if new.entry_id is not null and not exists (
       select 1 from public.entries e
        where e.id = new.entry_id and e.household_id = new.household_id) then
    raise exception 'bad_entry_link' using errcode = '22023';
  end if;
  return new;
end $$;

create or replace function public.thread_posts_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  t public.threads;
  v_last public.thread_post_kind;
  v_open boolean;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if new.author is distinct from v_uid then
    raise exception 'author_mismatch' using errcode = '42501';
  end if;
  -- Verrou : deux changements de statut simultanés sont traités l'un après l'autre.
  select * into t from public.threads where id = new.thread_id for update;
  if not found then raise exception 'unknown_thread' using errcode = '22023'; end if;
  if not exists (select 1 from public.members
                  where household_id = t.household_id and user_id = v_uid) then
    raise exception 'not_a_member' using errcode = '42501';
  end if;
  new.household_id := t.household_id;            -- dérivé, jamais pris du client
  new.created_at := now();

  if new.kind = 'reply' then return new; end if;
  -- Statut : dernier changement, hors accord donné (qui laisse le fil ouvert).
  select p.kind into v_last from public.thread_posts p
   where p.thread_id = t.id and p.kind not in ('reply', 'approved')
   order by p.created_at desc, p.id desc limit 1;
  v_open := v_last is null or v_last = 'reopened';
  -- Demande d'accord (section 17) : seul L'AUTRE parent répond, une fois,
  -- tant qu'elle est ouverte. « Pas d'accord » la ferme.
  if new.kind in ('approved', 'declined') then
    if t.kind <> 'agreement' then
      raise exception 'not_an_agreement' using errcode = '22023';
    end if;
    if t.author = v_uid then
      raise exception 'cannot_answer_own_request' using errcode = '42501';
    end if;
    if exists (select 1 from public.thread_posts p
                where p.thread_id = t.id and p.kind in ('approved', 'declined')) then
      raise exception 'agreement_already_answered' using errcode = '22023';
    end if;
    if not v_open then
      raise exception 'thread_already_closed' using errcode = '22023';
    end if;
    return new;
  end if;
  -- Règle centrale : seul le parent qui a posé la question en change le statut.
  if t.author <> v_uid then
    raise exception 'only_asker_can_change_status' using errcode = '42501';
  end if;
  if t.kind = 'agreement' then
    -- « Terminé » : seulement un accord donné. Un refus ne se rouvre pas :
    -- on refait une demande.
    if new.kind = 'resolved' and not exists (
         select 1 from public.thread_posts p where p.thread_id = t.id and p.kind = 'approved') then
      raise exception 'agreement_not_approved' using errcode = '22023';
    end if;
    if new.kind = 'reopened' and v_last = 'declined' then
      raise exception 'agreement_declined' using errcode = '22023';
    end if;
  end if;
  if new.kind = 'reopened' and v_open then
    raise exception 'thread_not_closed' using errcode = '22023';
  end if;
  if new.kind <> 'reopened' and not v_open then
    raise exception 'thread_already_closed' using errcode = '22023';
  end if;
  return new;
end $$;

create trigger threads_guard_ins before insert on public.threads
  for each row execute function public.threads_guard();
create trigger threads_no_mutation before update or delete on public.threads
  for each row execute function public.forbid_mutation();
create trigger threads_no_truncate before truncate on public.threads
  for each statement execute function public.forbid_mutation();

create trigger thread_posts_guard_ins before insert on public.thread_posts
  for each row execute function public.thread_posts_guard();
create trigger thread_posts_no_mutation before update or delete on public.thread_posts
  for each row execute function public.forbid_mutation();
create trigger thread_posts_no_truncate before truncate on public.thread_posts
  for each statement execute function public.forbid_mutation();

alter table public.threads      enable row level security;
alter table public.thread_posts enable row level security;

create policy threads_select      on public.threads      for select to authenticated
  using (public.is_member(household_id));
create policy threads_insert      on public.threads      for insert to authenticated
  with check (public.is_member(household_id) and author = (select auth.uid()));
create policy thread_posts_select on public.thread_posts for select to authenticated
  using (public.is_member(household_id));
create policy thread_posts_insert on public.thread_posts for insert to authenticated
  with check (public.is_member(household_id) and author = (select auth.uid()));
create policy threads_aal2        on public.threads      as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());
create policy thread_posts_aal2   on public.thread_posts as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());

-- Supabase accorde par défaut tous les droits sur les nouvelles tables : on les retire.
revoke all on public.threads, public.thread_posts from public, anon, authenticated;
revoke all on function public.threads_guard(), public.thread_posts_guard() from public, anon, authenticated;
grant select, insert on public.threads, public.thread_posts to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.threads, public.thread_posts;
  end if;
end $$;
-- <<< questions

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

-- >>> rappels (section autonome, livrée par supabase/migrations/005_rappels_email.sql)
-- ---------------------------------------------------------------------
-- 11. Rappels par e-mail
--  Chaque matin (pg_cron, 7 h UTC), un parent qui a quelque chose à valider,
--  ou une question qui attend sa réponse, reçoit un e-mail (API Brevo,
--  appelée depuis la base par pg_net) :
--   - premier rappel quand quelque chose attend depuis au moins 24 h,
--     puis au plus un tous les 3 jours tant que quelque chose attend ;
--   - en plus, un rappel dans les 2 jours qui précèdent une validation
--     d'office (section 10).
--  L'e-mail liste les libellés et montants en attente (10 au plus).
--  Chacun coupe ou rétablit SES rappels (Réglages) : set_email_reminders().
--  Configuration, hors de portée de l'API (schéma private, aucun droit) :
--   - private.reminder_settings : adresse de l'application, expéditeur ;
--   - clé Brevo dans Supabase Vault, secret nommé « brevo_api_key ».
--  Tant que l'un des deux manque, rien n'est envoyé.
-- ---------------------------------------------------------------------

alter table public.members add column email_reminders boolean not null default true;

create schema if not exists private;
revoke all on schema private from public;

create table private.reminder_settings (
  id            boolean primary key default true check (id),   -- une seule ligne
  app_url       text not null check (app_url ~ '^https://'),
  sender_email  text not null check (sender_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  sender_name   text not null default 'Les Bons Comptes'
);

-- Un rappel envoyé = une ligne. request_id : la requête pg_net (sa réponse
-- reste quelques heures dans net._http_response, pour vérifier l'envoi).
create table private.reminder_log (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  sent_at     timestamptz not null default now(),
  items       integer not null,
  threads     integer not null,
  request_id  bigint
);
create index reminder_log_user on private.reminder_log (user_id, sent_at);

-- Aucune policy : seul le propriétaire (postgres, donc le cron) y accède.
-- Défense en plus : le schéma private n'est ni exposé ni accordé à l'API.
alter table private.reminder_settings enable row level security;
alter table private.reminder_log      enable row level security;

create or replace function private.html(t text)
returns text language sql immutable set search_path = ''
as $$
  select replace(replace(replace(replace(replace(coalesce(t, ''),
    '&', '&amp;'), '<', '&lt;'), '>', '&gt;'), '"', '&quot;'), '''', '&#39;');
$$;

create or replace function private.euros(c bigint)
returns text language sql immutable set search_path = ''
as $$
  select (c / 100)::text || ',' || lpad((c % 100)::text, 2, '0') || ' €';
$$;

-- Ce qui attend la validation de p_user : mêmes règles que ledger.js
-- (version courante, écrite par l'autre, sans aucune réponse, pas encore
-- validée d'office). waiting_since : saisie, ou arrivée dans l'espace si après.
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
         greatest(e.created_at, h.auto_accept_since) + make_interval(days => h.auto_accept_days)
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
          or greatest(e.created_at, h.auto_accept_since) + make_interval(days => h.auto_accept_days) > p_now)
   order by e.spent_on, e.created_at;
$$;

-- Questions, tâches et demandes d'accord ouvertes dont le dernier geste
-- (question, réponse, réouverture) vient de l'autre parent : c'est à p_user
-- de répondre. Un accord donné ne demande rien à personne (fil ouvert pour
-- y rattacher les dépenses) : seule une réponse écrite ensuite compte.
-- (Comparaisons en texte : fonction SQL créée avant les valeurs de la section 17.)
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
     and g.author <> p_user
     and g.kind is distinct from 'approved'
     and coalesce((select p.kind::text from public.thread_posts p
                    where p.thread_id = t.id and p.kind::text not in ('reply', 'approved')
                    order by p.created_at desc, p.id desc limit 1), 'reopened') = 'reopened'
   order by g.created_at;
$$;

-- Les rappels à envoyer à l'instant p_now, prêts à partir (sujet, HTML, texte).
create or replace function private.reminders_due(p_now timestamptz default now())
returns table (user_id uuid, email text, name text, subject text, html text, txt text,
               items integer, threads integer)
language plpgsql stable set search_path = ''
as $$
declare
  s private.reminder_settings;
  m public.members;
  o public.members;
  it record;
  v_last timestamptz;
  v_oldest timestamptz;
  n_exp integer; n_set integer; n_inc integer; n_pen integer; n_thr integer; i integer;
  v_line text; v_lh text; v_lt text; v_th text; v_tt text;
  v_parts text[];
  -- Mise en page : couleurs de styles.css (papier, encre, parent 1, parent 2),
  -- tableaux et styles en ligne pour les messageries (Gmail, Outlook).
  v_font constant text := '-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif';
  v_round constant text := 'ui-rounded,SF Pro Rounded,Nunito,' || v_font;
  v_li constant text := '<li style="margin:0 0 6px;padding:10px 14px;background:#faf7f1;border-radius:10px;list-style:none">';
  v_ul constant text := '<ul style="margin:0 0 20px;padding:0">';
  v_h2 constant text := '<p style="margin:0 0 10px;font-weight:600">';
begin
  select * into s from private.reminder_settings;
  if not found then return; end if;
  for m in select * from public.members mb where mb.email_reminders order by mb.joined_at loop
    select * into o from public.members mb
     where mb.household_id = m.household_id and mb.user_id <> m.user_id;
    continue when not found;

    select max(l.sent_at) into v_last from private.reminder_log l where l.user_id = m.user_id;
    select least((select min(d.waiting_since) from private.pending_for(m.user_id, p_now) d),
                 (select min(t.waiting_since) from private.threads_for(m.user_id) t))
      into v_oldest;
    continue when v_oldest is null;
    -- 2 h de marge : le cron ne part jamais exactement à la même seconde.
    continue when not (
         (v_oldest <= p_now - interval '1 day'
          and (v_last is null or v_last <= p_now - interval '3 days' + interval '2 hours'))
      or exists (select 1 from private.pending_for(m.user_id, p_now) d
                  where d.deadline <= p_now + interval '2 days'
                    and (v_last is null or v_last < d.deadline - interval '2 days')));

    n_exp := 0; n_set := 0; n_inc := 0; n_pen := 0; n_thr := 0; i := 0;
    v_lh := ''; v_lt := ''; v_th := ''; v_tt := '';
    for it in select * from private.pending_for(m.user_id, p_now) loop
      i := i + 1;
      if it.kind = 'expense' then n_exp := n_exp + 1;
      elsif it.kind = 'income' then n_inc := n_inc + 1;
      elsif it.kind = 'pension' then n_pen := n_pen + 1;
      else n_set := n_set + 1; end if;
      continue when i > 10;
      v_line := case when it.kind = 'expense'
        then format('%s : %s payés par %s le %s (votre part : %s)', btrim(it.description),
                    private.euros(it.amount_cents), o.display_name, to_char(it.spent_on, 'DD/MM/YYYY'),
                    private.euros(it.my_part))
        when it.kind = 'income'
        then format('%s : %s reçus par %s le %s (votre part : %s)', btrim(it.description),
                    private.euros(it.amount_cents), o.display_name, to_char(it.spent_on, 'DD/MM/YYYY'),
                    private.euros(it.my_part))
        when it.kind = 'pension'
        then format('Pension alimentaire : %s que %s dit vous avoir versés le %s',
                    private.euros(it.amount_cents), o.display_name, to_char(it.spent_on, 'DD/MM/YYYY'))
        else format('Remboursement de %s que %s dit vous avoir versé le %s%s', private.euros(it.amount_cents),
                    o.display_name, to_char(it.spent_on, 'DD/MM/YYYY'),
                    case when btrim(coalesce(it.description, '')) <> '' then ' (' || btrim(it.description) || ')' else '' end)
        end
        || case when it.deadline is null then ''
                else format('. Sans réponse, validé%s d’office le %s', case when it.kind in ('expense', 'pension') then 'e' else '' end,
                            to_char(it.deadline at time zone 'Europe/Paris', 'DD/MM/YYYY')) end;
      v_lh := v_lh || v_li || private.html(v_line) || '</li>';
      v_lt := v_lt || '- ' || v_line || E'\n';
    end loop;
    if i > 10 then
      v_lh := v_lh || v_li || '… et ' || (i - 10) || ' autre(s)</li>';
      v_lt := v_lt || '- … et ' || (i - 10) || E' autre(s)\n';
    end if;
    for it in select * from private.threads_for(m.user_id) loop
      n_thr := n_thr + 1;
      continue when n_thr > 10;
      v_line := format('%s « %s »', case it.kind::text when 'task' then 'Tâche'
                                     when 'agreement' then 'Demande d’accord' else 'Question' end, btrim(it.title));
      v_th := v_th || v_li || private.html(v_line) || '</li>';
      v_tt := v_tt || '- ' || v_line || E'\n';
    end loop;
    if n_thr > 10 then
      v_th := v_th || v_li || '… et ' || (n_thr - 10) || ' autre(s)</li>';
      v_tt := v_tt || '- … et ' || (n_thr - 10) || E' autre(s)\n';
    end if;

    v_parts := array[]::text[];
    if n_exp + n_set + n_inc + n_pen > 0 then
      v_parts := v_parts || (concat_ws(' et ',
        case when n_exp > 0 then n_exp || ' dépense' || case when n_exp > 1 then 's' else '' end end,
        case when n_inc > 0 then n_inc || ' revenu' || case when n_inc > 1 then 's' else '' end end,
        case when n_set > 0 then n_set || ' remboursement' || case when n_set > 1 then 's' else '' end end,
        case when n_pen > 0 then n_pen || ' versement' || case when n_pen > 1 then 's' else '' end || ' de pension' end)
        || ' à valider');
    end if;
    if n_thr > 0 then
      v_parts := v_parts || (n_thr || ' question' || case when n_thr > 1 then 's' else '' end
        || ' en attente de votre réponse');
    end if;

    user_id := m.user_id;
    email := m.email;
    name := m.display_name;
    items := n_exp + n_set + n_inc + n_pen;
    threads := n_thr;
    subject := 'Les Bons Comptes : ' || array_to_string(v_parts, ', ');
    html := '<!doctype html><html lang="fr"><head><meta charset="utf-8">'
      || '<meta name="viewport" content="width=device-width, initial-scale=1">'
      || '<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">'
      || '<title>' || private.html(subject) || '</title></head>'
      || '<body style="margin:0;padding:0;background:#faf7f1">'
      || '<div style="display:none;max-height:0;overflow:hidden">' || private.html(array_to_string(v_parts, ', ')) || '</div>'
      || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#faf7f1">'
      || '<tr><td align="center" style="padding:32px 16px">'
      || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">'
      -- En-tête : le logo (servi par l'application publiée) et le nom.
      || '<tr><td style="padding:0 4px 16px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
      || '<td style="padding-right:12px;vertical-align:middle"><img src="' || private.html(rtrim(s.app_url, '/') || '/icons/icon-192.png')
      || '" width="52" height="52" alt="" style="display:block;border:0;border-radius:12px"></td>'
      || '<td style="vertical-align:middle;font-family:' || v_round || ';font-size:20px;font-weight:700;color:#1f2a30">Les Bons Comptes</td>'
      || '</tr></table></td></tr>'
      -- Carte : un liseré aux couleurs des deux parents, puis le contenu.
      || '<tr><td style="background:#ffffff;border:1px solid #e8e2d6;border-radius:22px;overflow:hidden">'
      || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>'
      || '<td width="50%" height="6" style="background:#13777a;font-size:0;line-height:0">&nbsp;</td>'
      || '<td width="50%" height="6" style="background:#e2a21f;font-size:0;line-height:0">&nbsp;</td>'
      || '</tr></table>'
      || '<div style="padding:28px 28px 32px;font-family:' || v_font || ';font-size:16px;line-height:1.5;color:#1f2a30">'
      || '<h1 style="margin:0 0 16px;font-family:' || v_round || ';font-size:22px;line-height:1.3;color:#1f2a30">Bonjour ' || private.html(m.display_name) || ',</h1>'
      || case when v_lh = '' then '' else
           v_h2 || private.html(o.display_name) || ' attend votre validation :</p>' || v_ul || v_lh || '</ul>' end
      || case when v_th = '' then '' else
           v_h2 || private.html(o.display_name) || ' attend votre réponse :</p>' || v_ul || v_th || '</ul>' end
      || '<p style="margin:28px 0 0"><a href="' || private.html(s.app_url) || '" style="display:inline-block;background:#13777a;color:#ffffff;padding:13px 22px;border-radius:14px;text-decoration:none;font-weight:600">Ouvrir Les Bons Comptes</a></p>'
      || '</div></td></tr>'
      || '<tr><td style="padding:16px 4px 0;font-family:' || v_font || ';font-size:13px;line-height:1.5;color:#5d6870">'
      || 'Vous recevez ce rappel au plus tous les 3 jours tant que quelque chose attend votre réponse. '
      || 'Pour ne plus le recevoir : Réglages, « Mon compte », puis « Rappels par e-mail ».</td></tr>'
      || '</table></td></tr></table></body></html>';
    txt := 'Bonjour ' || m.display_name || E',\n\n'
      || case when v_lt = '' then '' else o.display_name || E' attend votre validation :\n' || v_lt || E'\n' end
      || case when v_tt = '' then '' else o.display_name || E' attend votre réponse :\n' || v_tt || E'\n' end
      || 'Ouvrir Les Bons Comptes : ' || s.app_url || E'\n\n'
      || 'Vous recevez ce rappel au plus tous les 3 jours tant que quelque chose attend votre réponse. '
      || 'Pour ne plus le recevoir : Réglages, « Mon compte », puis « Rappels par e-mail ».';
    return next;
  end loop;
end $$;

-- Envoie les rappels dus (appelée chaque matin par pg_cron). Renvoie le
-- nombre d'e-mails confiés à pg_net.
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
  for r in select * from private.reminders_due(p_now) loop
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

-- Couper / rétablir SES rappels.
create or replace function public.set_email_reminders(p_on boolean)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  if p_on is null then raise exception 'bad_value' using errcode = '22023'; end if;
  update public.members set email_reminders = p_on where user_id = v_uid;
  if not found then raise exception 'not_a_member' using errcode = '42501'; end if;
end $$;

revoke all on all tables in schema private from public, anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;
revoke all on function public.set_email_reminders(boolean) from public, anon, authenticated;
grant execute on function public.set_email_reminders(boolean) to authenticated;

-- Planification : tous les matins à 7 h UTC (8 h ou 9 h à Paris).
do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron')
     and exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net with schema extensions;
    create extension if not exists pg_cron;
    perform cron.schedule('rappels-email', '0 7 * * *', 'select private.send_reminders()');
  else
    raise notice 'pg_cron ou pg_net indisponible : rappels non planifiés';
  end if;
end $$;
-- <<< rappels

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
     where e.household_id = p_h and e.kind not in ('void', 'pension') and e.spent_on <= p_through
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
                   when kind = 'income' then -round(amount_cents * (100 - author_share_pct) / 100.0)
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

-- >>> catégories des questions (section autonome, livrée par supabase/migrations/008_categories_questions.sql)
-- ---------------------------------------------------------------------
-- 13. Catégorie des questions / tâches
--  Mêmes catégories que les dépenses (liste dans ledger.js, comme pour
--  entries.category : la base ne vérifie que la longueur). Facultative :
--  les fils d'avant n'en ont pas, l'application prend alors celle de la
--  dépense liée, sinon « Autre ».
-- ---------------------------------------------------------------------

alter table public.threads
  add column category text,
  add constraint threads_category_check check (
    category is null or char_length(btrim(category)) between 1 and 40);
-- <<< catégories des questions

-- >>> récurrents (section autonome, livrée par supabase/migrations/009_revenus_recurrents.sql)
-- ---------------------------------------------------------------------
-- 14. Mouvements récurrents (dépenses et revenus de chaque mois)
--  Un modèle (cantine, assurance, allocation CAF…) n'est qu'une aide à la
--  saisie : chaque mois, l'application le PROPOSE à son auteur, qui
--  l'enregistre (montant modifiable) ou le saute. Ce qui est enregistré est
--  une écriture ordinaire, que l'autre parent valide. Le modèle ne compte
--  dans aucun solde : seul son auteur le crée et le modifie (l'autre le
--  voit) ; on l'arrête (active = false) sans jamais l'effacer.
--  next_on : prochaine échéance à proposer.
-- ---------------------------------------------------------------------

create table public.recurrences (
  id               uuid primary key default gen_random_uuid(),
  household_id     uuid not null references public.households (id),
  author           uuid not null default auth.uid() references auth.users (id),
  kind             text not null check (kind in ('expense', 'income')),
  amount_cents     integer not null check (amount_cents between 1 and 100000000),
  description      text not null check (char_length(btrim(description)) between 1 and 200),
  category         text not null check (char_length(btrim(category)) between 1 and 40),
  author_share_pct smallint not null check (author_share_pct between 0 and 100),
  day_of_month     smallint not null check (day_of_month between 1 and 28),
  next_on          date not null,
  ends_on          date,
  active           boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index recurrences_household on public.recurrences (household_id);

-- Une écriture enregistrée depuis un modèle le désigne (gardes : section 4).
alter table public.entries
  add column recurrence_id uuid references public.recurrences (id),
  add constraint entries_recurrence_ok check (recurrence_id is null or kind in ('expense', 'income'));

create or replace function public.recurrences_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if tg_op = 'INSERT' then
    if new.author is distinct from v_uid then
      raise exception 'author_mismatch' using errcode = '42501';
    end if;
    if not exists (select 1 from public.members
                    where household_id = new.household_id and user_id = v_uid) then
      raise exception 'not_a_member' using errcode = '42501';
    end if;
    new.created_at := now();
  else
    -- Seul l'auteur modifie son modèle ; l'espace, l'auteur et le type ne changent pas.
    if old.author <> v_uid then
      raise exception 'only_author_can_edit' using errcode = '42501';
    end if;
    if new.household_id <> old.household_id or new.author <> old.author
       or new.kind <> old.kind or new.created_at <> old.created_at then
      raise exception 'recurrence_fixed_fields' using errcode = '22023';
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;

create trigger recurrences_guard_ins before insert or update on public.recurrences
  for each row execute function public.recurrences_guard();
create trigger recurrences_no_delete before delete on public.recurrences
  for each row execute function public.forbid_mutation();
create trigger recurrences_no_truncate before truncate on public.recurrences
  for each statement execute function public.forbid_mutation();

alter table public.recurrences enable row level security;
create policy recurrences_select on public.recurrences for select to authenticated
  using (public.is_member(household_id));
create policy recurrences_insert on public.recurrences for insert to authenticated
  with check (public.is_member(household_id) and author = (select auth.uid()));
create policy recurrences_update on public.recurrences for update to authenticated
  using (author = (select auth.uid())) with check (author = (select auth.uid()));
create policy recurrences_aal2   on public.recurrences as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());

revoke all on public.recurrences from public, anon, authenticated;
revoke all on function public.recurrences_guard() from public, anon, authenticated;
grant select, insert, update on public.recurrences to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.recurrences;
  end if;
end $$;
-- <<< récurrents

-- >>> pension (section autonome, livrée par supabase/migrations/010_pension.sql)
-- ---------------------------------------------------------------------
-- 15. Pension alimentaire : à part du solde des frais
--  Modalités (qui verse, combien, à partir de quel mois, avant quel jour) :
--  l'un propose, L'AUTRE accepte (comme la clôture). Chaque accord est
--  ajouté à pension_terms (ajout seul) : on garde l'historique, et le
--  montant dû pour un mois est celui de l'accord en vigueur ce mois-là.
--  Montant 0 = plus de pension à partir de ce mois.
--  Versement : écriture « pension » saisie par le seul parent qui verse,
--  pour un mois donné ; l'autre en confirme la réception. Plusieurs
--  versements possibles pour un même mois (paiement en plusieurs fois).
--  Jamais dans le solde des frais ni dans la clôture.
-- ---------------------------------------------------------------------

alter table public.entries
  add column pension_month date,
  add constraint entries_pension_ok check (kind <> 'pension' or (
        amount_cents between 1 and 100000000
    and spent_on is not null
    and pension_month is not null
    and category is null and author_share_pct is null
    and char_length(coalesce(description, '')) <= 200)),
  add constraint entries_pension_month_ok check (
    pension_month is null or (kind = 'pension' and extract(day from pension_month) = 1));

alter table public.households
  add column pension_proposed_by      uuid references auth.users (id),
  add column pension_proposed_payer   uuid references auth.users (id),
  add column pension_proposed_amount  integer,
  add column pension_proposed_from    date,
  add column pension_proposed_due_day smallint,
  add constraint households_pension_proposal_ok check (
        (pension_proposed_by is null) = (pension_proposed_payer is null)
    and (pension_proposed_by is null) = (pension_proposed_amount is null)
    and (pension_proposed_by is null) = (pension_proposed_from is null)
    and (pension_proposed_by is null) = (pension_proposed_due_day is null));

create table public.pension_terms (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id),
  payer         uuid not null references auth.users (id),
  amount_cents  integer not null check (amount_cents between 0 and 100000000),
  from_month    date not null check (extract(day from from_month) = 1),
  due_day       smallint not null check (due_day between 1 and 28),
  proposed_by   uuid not null references auth.users (id),
  accepted_by   uuid not null references auth.users (id),
  created_at    timestamptz not null default now()
);
create index pension_terms_household on public.pension_terms (household_id, from_month);

create trigger pension_terms_no_mutation before update or delete on public.pension_terms
  for each row execute function public.forbid_mutation();
create trigger pension_terms_no_truncate before truncate on public.pension_terms
  for each statement execute function public.forbid_mutation();

-- Accord en vigueur pour un mois : le plus récent parmi ceux qui commencent
-- au plus tard ce mois-là.
create or replace function private.pension_terms_at(p_h uuid, p_month date)
returns setof public.pension_terms
language sql stable set search_path = ''
as $$
  select * from public.pension_terms
   where household_id = p_h and from_month <= p_month
   order by from_month desc, created_at desc, id desc
   limit 1;
$$;

-- Proposer des modalités. Une nouvelle proposition remplace celle en cours.
create or replace function public.propose_pension(p_payer uuid, p_amount integer, p_from date, p_due_day integer)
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
  if (select count(*) from public.members where household_id = v_h.id) <> 2 then
    raise exception 'partner_missing' using errcode = '42501';
  end if;
  if not exists (select 1 from public.members where household_id = v_h.id and user_id = p_payer) then
    raise exception 'bad_payer' using errcode = '22023';
  end if;
  if p_amount is null or p_amount not between 0 and 100000000
     or p_from is null or extract(day from p_from) <> 1
     or p_due_day is null or p_due_day not between 1 and 28 then
    raise exception 'bad_pension' using errcode = '22023';
  end if;
  update public.households
     set pension_proposed_by = v_uid, pension_proposed_payer = p_payer, pension_proposed_amount = p_amount,
         pension_proposed_from = p_from, pension_proposed_due_day = p_due_day
   where id = v_h.id;
end $$;

-- Répondre : accepter (uniquement l'AUTRE parent) ou refuser ; celui qui a
-- proposé peut retirer sa proposition.
create or replace function public.answer_pension(p_accept boolean)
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
  if v_h.pension_proposed_by is null then raise exception 'no_proposal' using errcode = '22023'; end if;
  if p_accept then
    if v_h.pension_proposed_by = v_uid then
      raise exception 'cannot_accept_own_proposal' using errcode = '42501';
    end if;
    insert into public.pension_terms (household_id, payer, amount_cents, from_month, due_day, proposed_by, accepted_by)
      values (v_h.id, v_h.pension_proposed_payer, v_h.pension_proposed_amount, v_h.pension_proposed_from,
              v_h.pension_proposed_due_day, v_h.pension_proposed_by, v_uid);
  end if;
  update public.households
     set pension_proposed_by = null, pension_proposed_payer = null, pension_proposed_amount = null,
         pension_proposed_from = null, pension_proposed_due_day = null
   where id = v_h.id;
end $$;

alter table public.pension_terms enable row level security;
create policy pension_terms_select on public.pension_terms for select to authenticated
  using (public.is_member(household_id));
create policy pension_terms_aal2   on public.pension_terms as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());

revoke all on public.pension_terms from public, anon, authenticated;
revoke all on function private.pension_terms_at(uuid, date) from public, anon, authenticated;
revoke all on function public.propose_pension(uuid, integer, date, integer), public.answer_pension(boolean) from public, anon, authenticated;
grant select on public.pension_terms to authenticated;
grant execute on function public.propose_pension(uuid, integer, date, integer), public.answer_pension(boolean) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.pension_terms;
  end if;
end $$;
-- <<< pension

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

-- >>> accords (section autonome, livrée par supabase/migrations/012_accords.sql)
-- ---------------------------------------------------------------------
-- 17. Accord avant de dépenser
--  Une demande d'accord est un fil (threads.kind = 'agreement') avec un
--  montant prévu et la part de son auteur. SEUL l'autre parent répond :
--  « D'accord » (post 'approved', le fil reste ouvert) ou « Pas d'accord »
--  (post 'declined', avec une raison, qui ferme le fil). Contrôles dans
--  thread_posts_guard. Les dépenses réelles s'y rattachent ensuite
--  (entries.agreement_id, contrôle dans entries_guard), une ou plusieurs,
--  et se valident comme toute dépense : l'accord ne compte dans aucun solde.
--  L'auteur le marque « terminé » (resolved) ou l'annule (withdrawn).
-- ---------------------------------------------------------------------

alter table public.threads
  add column amount_cents integer,
  add column author_share_pct smallint,
  add constraint threads_agreement_ok check (kind <> 'agreement' or (
        coalesce(amount_cents, 0) between 1 and 100000000
    and coalesce(author_share_pct, -1) between 0 and 100
    and entry_id is null)),
  add constraint threads_amount_only_agreements check (
    kind = 'agreement' or (amount_cents is null and author_share_pct is null));

alter table public.thread_posts
  add constraint thread_posts_decline_needs_body check (
    kind <> 'declined' or char_length(btrim(coalesce(body, ''))) > 0);

alter table public.entries
  add column agreement_id uuid references public.threads (id),
  add constraint entries_agreement_ok check (agreement_id is null or kind = 'expense');
-- <<< accords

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

-- >>> partage par catégorie (section autonome, livrée par supabase/migrations/014_partage_par_categorie.sql)
-- ---------------------------------------------------------------------
-- 19. Partage convenu par catégorie
--  { "Santé": 70 } : pour cette catégorie, le parent 1 prend 70 % des
--  dépenses et le parent 2 le reste. Catégorie absente = moitié-moitié.
--  L'un propose, L'AUTRE accepte. Chaque accord est ajouté à share_rules
--  (ajout seul) : le plus récent est en vigueur, on garde l'historique.
--  Il PRÉREMPLIT la saisie, sans rien imposer : chaque dépense garde sa
--  propre part (entries.author_share_pct), que l'autre valide comme avant.
-- ---------------------------------------------------------------------

create or replace function private.shares_ok(p jsonb)
returns boolean language sql immutable set search_path = ''
as $$
  select case when jsonb_typeof(p) = 'object' then
    (select count(*) <= 20 and coalesce(bool_and(
              k = btrim(k) and char_length(k) between 1 and 40
              and case when jsonb_typeof(v) = 'number'
                       then (v #>> '{}')::numeric between 0 and 100 and (v #>> '{}')::numeric % 1 = 0
                       else false end), true)
       from jsonb_each(p) as e(k, v))
    else false end;
$$;

alter table public.households
  add column shares_proposed_by uuid references auth.users (id),
  add column shares_proposed    jsonb,
  add constraint households_shares_proposal_ok check (
        (shares_proposed_by is null) = (shares_proposed is null));

create table public.share_rules (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id),
  shares        jsonb not null,
  proposed_by   uuid not null references auth.users (id),
  accepted_by   uuid not null references auth.users (id),
  created_at    timestamptz not null default now(),
  constraint share_rules_two_parents check (proposed_by <> accepted_by)
);
create index share_rules_household on public.share_rules (household_id, created_at);

create trigger share_rules_no_mutation before update or delete on public.share_rules
  for each row execute function public.forbid_mutation();
create trigger share_rules_no_truncate before truncate on public.share_rules
  for each statement execute function public.forbid_mutation();

-- Proposer un partage (parts du parent 1). Remplace la proposition en cours.
create or replace function public.propose_shares(p_shares jsonb)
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
  if (select count(*) from public.members where household_id = v_h.id) <> 2 then
    raise exception 'partner_missing' using errcode = '42501';
  end if;
  if private.shares_ok(p_shares) is not true then
    raise exception 'bad_shares' using errcode = '22023';
  end if;
  if p_shares = coalesce((select r.shares from public.share_rules r where r.household_id = v_h.id
                           order by r.created_at desc, r.id desc limit 1), '{}'::jsonb) then
    raise exception 'no_change' using errcode = '22023';
  end if;
  update public.households set shares_proposed_by = v_uid, shares_proposed = p_shares where id = v_h.id;
end $$;

-- Répondre : accepter (uniquement l'AUTRE parent) ou refuser ; celui qui a
-- proposé peut retirer sa proposition. p_shares : ce qui était affiché, pour
-- ne jamais accepter une proposition remplacée entre-temps.
create or replace function public.answer_shares(p_accept boolean, p_shares jsonb)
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
  if v_h.shares_proposed_by is null then raise exception 'no_proposal' using errcode = '22023'; end if;
  if p_accept then
    if v_h.shares_proposed_by = v_uid then
      raise exception 'cannot_accept_own_proposal' using errcode = '42501';
    end if;
    if p_shares is distinct from v_h.shares_proposed then
      raise exception 'shares_changed' using errcode = '22023';
    end if;
    insert into public.share_rules (household_id, shares, proposed_by, accepted_by)
      values (v_h.id, v_h.shares_proposed, v_h.shares_proposed_by, v_uid);
  end if;
  update public.households set shares_proposed_by = null, shares_proposed = null where id = v_h.id;
end $$;

alter table public.share_rules enable row level security;
create policy share_rules_select on public.share_rules for select to authenticated
  using (public.is_member(household_id));
create policy share_rules_aal2   on public.share_rules as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());

revoke all on public.share_rules from public, anon, authenticated;
revoke all on function private.shares_ok(jsonb) from public, anon, authenticated;
revoke all on function public.propose_shares(jsonb), public.answer_shares(boolean, jsonb) from public, anon, authenticated;
grant select on public.share_rules to authenticated;
grant execute on function public.propose_shares(jsonb), public.answer_shares(boolean, jsonb) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.share_rules;
  end if;
end $$;
-- <<< partage par catégorie

-- >>> notifications (section autonome, livrée par supabase/migrations/015_notifications.sql)
-- ---------------------------------------------------------------------
-- 20. Notifications (Web Push)
--  push_subscriptions : un appareil abonné = une ligne. L'adresse d'envoi
--  (endpoint) et les clés viennent du navigateur ; chacun ne voit et ne
--  gère que SES appareils, par save_push, delete_push et test_push.
--  Le chiffrement ne peut pas se faire en SQL : la base appelle (pg_net)
--  la fonction supabase/functions/push, qui chiffre, signe et envoie.
--  Configuration, hors de portée de l'API :
--   - private.push_settings : adresse de cette fonction, et « auto » ;
--   - Vault, secret « push_secret » : prouve à la fonction que l'appel
--     vient de cette base.
--  Tant que l'un des deux manque, rien n'est envoyé. Tant que « auto » est
--  faux, seule la notification de test part.
-- ---------------------------------------------------------------------

-- Seulement les services de notification des navigateurs (Google, Apple,
-- Mozilla, Microsoft) : la fonction n'appelle jamais une autre adresse.
create or replace function private.push_endpoint_ok(p text)
returns boolean language sql immutable set search_path = ''
as $$
  select coalesce(char_length(p) <= 1000 and p ~ ('^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com'
    || '|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)/[!-~]+$'), false);
$$;

create table public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users (id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null check (p256dh ~ '^[A-Za-z0-9_-]{87}$'),
  auth        text not null check (auth ~ '^[A-Za-z0-9_-]{22}$'),
  created_at  timestamptz not null default now()
);
create index push_subscriptions_user on public.push_subscriptions (user_id, created_at);

create table private.push_settings (
  id            boolean primary key default true check (id),   -- une seule ligne
  function_url  text not null check (function_url ~ '^https://'),
  auto          boolean not null default false
);
-- Un appel à la fonction = une ligne. request_id : la requête pg_net.
create table private.push_log (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  kind        text not null check (kind in ('test', 'auto')),
  sent_at     timestamptz not null default now(),
  devices     integer not null,
  request_id  bigint,
  checked     boolean not null default false
);
create index push_log_user on private.push_log (user_id, sent_at);
alter table private.push_settings enable row level security;
alter table private.push_log      enable row level security;

-- Abonner cet appareil. S'il l'était pour l'autre compte (appareil partagé),
-- il change de titulaire : jamais deux comptes sur un même appareil.
create or replace function public.save_push(p_endpoint text, p_p256dh text, p_auth text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  if not exists (select 1 from public.members where user_id = v_uid) then
    raise exception 'not_a_member' using errcode = '42501';
  end if;
  if not private.push_endpoint_ok(p_endpoint)
     or coalesce(p_p256dh, '') !~ '^[A-Za-z0-9_-]{87}$' or coalesce(p_auth, '') !~ '^[A-Za-z0-9_-]{22}$' then
    raise exception 'bad_push' using errcode = '22023';
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
    values (v_uid, p_endpoint, p_p256dh, p_auth)
    on conflict (endpoint) do update
      set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, created_at = now();
  -- 10 appareils au plus : les plus anciens laissent la place.
  delete from public.push_subscriptions
   where id in (select s.id from public.push_subscriptions s where s.user_id = v_uid
                 order by s.created_at desc, s.id desc offset 10);
end $$;

create or replace function public.delete_push(p_endpoint text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  delete from public.push_subscriptions where endpoint = p_endpoint and user_id = v_uid;
end $$;

-- Envoie un message aux appareils de p_user (ou au seul p_endpoint).
-- Rend le nombre d'appareils visés, ou null si l'envoi n'est pas configuré.
create or replace function private.push_post(p_user uuid, p_endpoint text, p_kind text, p_message jsonb)
returns integer language plpgsql set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
  v_to jsonb;
  v_req bigint;
begin
  select s.function_url into v_url from private.push_settings s;
  if v_url is null then return null; end if;
  select ds.decrypted_secret into v_secret from vault.decrypted_secrets ds where ds.name = 'push_secret';
  if v_secret is null then return null; end if;
  select jsonb_agg(jsonb_build_object('id', s.id, 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth))
    into v_to from public.push_subscriptions s
   where s.user_id = p_user and (p_endpoint is null or s.endpoint = p_endpoint);
  if v_to is null then return 0; end if;
  select net.http_post(
    url := v_url,
    headers := jsonb_build_object('content-type', 'application/json', 'x-push-secret', v_secret),
    body := jsonb_build_object('to', v_to, 'message', p_message),
    timeout_milliseconds := 15000) into v_req;
  insert into private.push_log (user_id, kind, devices, request_id)
    values (p_user, p_kind, jsonb_array_length(v_to), v_req);
  return jsonb_array_length(v_to);
end $$;

-- Notification de test, sur l'appareil qui la demande : une par minute.
create or replace function public.test_push(p_endpoint text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  n integer;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  -- Verrou : deux demandes simultanées ne passent pas ensemble.
  perform 1 from public.push_subscriptions s where s.endpoint = p_endpoint and s.user_id = v_uid for update;
  if not found then raise exception 'push_unknown' using errcode = '22023'; end if;
  if exists (select 1 from private.push_log l
              where l.user_id = v_uid and l.kind = 'test' and l.sent_at > now() - interval '1 minute') then
    raise exception 'push_too_soon' using errcode = '22023';
  end if;
  n := private.push_post(v_uid, p_endpoint, 'test', jsonb_build_object(
    'title', 'Les Bons Comptes', 'body', 'Les notifications fonctionnent sur cet appareil.', 'to', 'accueil'));
  if n is null then raise exception 'push_not_configured' using errcode = '22023'; end if;
end $$;

alter table public.push_subscriptions enable row level security;
create policy push_subscriptions_select on public.push_subscriptions for select to authenticated
  using (user_id = auth.uid());
create policy push_subscriptions_aal2   on public.push_subscriptions as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());

revoke all on public.push_subscriptions, private.push_settings, private.push_log from public, anon, authenticated;
revoke all on function private.push_endpoint_ok(text), private.push_post(uuid, text, text, jsonb) from public, anon, authenticated;
revoke all on function public.save_push(text, text, text), public.delete_push(text), public.test_push(text) from public, anon, authenticated;
grant select on public.push_subscriptions to authenticated;
grant execute on function public.save_push(text, text, text), public.delete_push(text), public.test_push(text) to authenticated;

-- -- Envoi automatique, groupé -------------------------------------------
--  Chaque saisie qui demande quelque chose à l'autre parent le met en file
--  (une ligne par personne). La notification part 5 minutes après la
--  DERNIÈRE saisie, 15 minutes au plus après la première, et jamais entre
--  21 h et 8 h (heure de Paris) : tout part alors à 8 h.
--  Son texte est calculé à l'envoi, sur ce qui attend encore : ce qui a été
--  annulé, validé ou répondu entre-temps n'est pas annoncé. Ni montant ni
--  libellé : elle s'affiche sur l'écran verrouillé.

create table private.push_queue (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  first_at   timestamptz not null default now(),
  last_at    timestamptz not null default now(),
  proposal   boolean not null default false       -- une proposition de règle a été faite
);
alter table private.push_queue enable row level security;

create or replace function private.push_quiet(p_at timestamptz)
returns boolean language sql stable set search_path = ''
as $$
  select extract(hour from p_at at time zone 'Europe/Paris') not between 8 and 20;
$$;

-- Met p_user en file, s'il a un appareil et si l'envoi automatique est
-- allumé. Ne fait jamais échouer la saisie qui l'a déclenché.
create or replace function private.push_enqueue(p_user uuid, p_proposal boolean default false)
returns void language plpgsql set search_path = ''
as $$
begin
  if p_user is null
     or not exists (select 1 from private.push_settings s where s.auto)
     or not exists (select 1 from public.push_subscriptions s where s.user_id = p_user) then return; end if;
  insert into private.push_queue as pq (user_id, proposal) values (p_user, p_proposal)
    on conflict (user_id) do update set last_at = now(), proposal = pq.proposal or excluded.proposal;
exception when others then
  raise warning 'notification non mise en file : %', sqlerrm;
end $$;

create or replace function private.push_on_insert()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_actor uuid;
  v_to uuid;
begin
  if tg_table_name = 'reviews' then
    -- « Pas d'accord » : à l'auteur de corriger. Une validation ne notifie pas.
    if to_jsonb(new) ->> 'decision' = 'contested' then
      select e.author into v_to from public.entries e where e.id = (to_jsonb(new) ->> 'entry_id')::uuid;
      perform private.push_enqueue(v_to);
    end if;
    return null;
  end if;
  if tg_table_name = 'entries' and to_jsonb(new) ->> 'kind' = 'void' then return null; end if;
  v_actor := (to_jsonb(new) ->> 'author')::uuid;
  select m.user_id into v_to from public.members m where m.household_id = new.household_id and m.user_id <> v_actor;
  perform private.push_enqueue(v_to);
  return null;
end $$;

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
    when new.shares_proposed_by      is distinct from old.shares_proposed_by      then new.shares_proposed_by end;
  if v_by is not null then
    perform private.push_enqueue(m.user_id, true) from public.members m where m.household_id = new.id and m.user_id <> v_by;
  end if;
  return null;
end $$;

create trigger entries_push after insert on public.entries
  for each row execute function private.push_on_insert();
create trigger reviews_push after insert on public.reviews
  for each row execute function private.push_on_insert();
create trigger threads_push after insert on public.threads
  for each row execute function private.push_on_insert();
create trigger thread_posts_push after insert on public.thread_posts
  for each row execute function private.push_on_insert();
create trigger households_push after update on public.households
  for each row execute function private.push_on_proposal();

-- Ce qu'il y a à annoncer à p_user depuis p_since ; null s'il n'y a plus rien.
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
      cross join lateral unnest(array[h.auto_accept_proposed_by, h.closure_proposed_by, h.pension_proposed_by, h.shares_proposed_by]) b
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

-- Oublie les appareils que leur service de notification dit disparus (404 :
-- adresse inconnue, 410 : désabonné), d'après les réponses aux envois passés.
create or replace function private.push_cleanup()
returns void language plpgsql set search_path = ''
as $$
declare
  r record;
begin
  for r in select l.id, l.user_id, x.status_code, x.content from private.push_log l
             join net._http_response x on x.id = l.request_id where not l.checked loop
    update private.push_log set checked = true where id = r.id;
    continue when r.status_code is distinct from 200;
    begin
      delete from public.push_subscriptions s
       where s.user_id = r.user_id and s.id::text in (
         select j ->> 'id' from jsonb_array_elements(r.content::jsonb -> 'results') j where j ->> 'status' in ('404', '410'));
    exception when others then
      raise warning 'réponse de la fonction push illisible : %', sqlerrm;
    end;
  end loop;
  delete from private.push_log where sent_at < now() - interval '30 days';
end $$;

-- Appelée chaque minute par pg_cron. Rend le nombre de personnes notifiées.
create or replace function private.send_pushes(p_now timestamptz default now())
returns integer language plpgsql set search_path = ''
as $$
declare
  r record;
  v_message jsonb;
  n integer := 0;
begin
  if not exists (select 1 from private.push_settings) then return 0; end if;
  perform private.push_cleanup();
  if not exists (select 1 from private.push_settings s where s.auto) then
    delete from private.push_queue;               -- éteint : rien ne s'accumule
    return 0;
  end if;
  if private.push_quiet(p_now) then return 0; end if;
  for r in select * from private.push_queue pq
            where least(pq.last_at + interval '5 minutes', pq.first_at + interval '15 minutes') <= p_now
              for update skip locked loop
    v_message := private.push_message(r.user_id, r.first_at, r.proposal, p_now);
    if v_message is not null and private.push_post(r.user_id, null, 'auto', v_message) > 0 then n := n + 1; end if;
    delete from private.push_queue where user_id = r.user_id;
  end loop;
  return n;
end $$;

revoke all on private.push_queue from public, anon, authenticated;
revoke all on function private.push_quiet(timestamptz), private.push_enqueue(uuid, boolean), private.push_on_insert(), private.push_on_proposal(),
  private.push_message(uuid, timestamptz, boolean, timestamptz), private.push_cleanup(), private.send_pushes(timestamptz) from public, anon, authenticated;

do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') and exists (select 1 from pg_extension where extname = 'pg_net') then
    perform cron.schedule('notifications', '* * * * *', 'select private.send_pushes()');
    -- Un passage par minute : on ne garde qu'une semaine de l'historique de CETTE tâche.
    perform cron.schedule('notifications-menage', '30 3 * * *',
      'delete from cron.job_run_details where end_time < now() - interval ''7 days'' and jobid in (select jobid from cron.job where jobname = ''notifications'')');
  else
    raise notice 'pg_cron ou pg_net indisponible : notifications non planifiées';
  end if;
end $$;
-- <<< notifications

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

-- >>> titre des notifications (section autonome, livrée par supabase/migrations/017_titre_notifications.sql)
-- ---------------------------------------------------------------------
-- 22. Titre des notifications
--  Le téléphone affiche déjà le nom de l'application (iOS : « from Les Bons
--  Comptes ») : le titre dit donc ce qui attend, sans répéter ce nom.
--  Mêmes fonctions que plus haut, seul le titre change.
-- ---------------------------------------------------------------------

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
    'title', case when cardinality(v_parts) > 1 then 'Des réponses vous attendent' when n_items > 0 then 'À valider'
                  when n_bad > 0 then 'Pas d’accord' when n_thr > 0 then 'Échange en attente' else 'Proposition' end,
    'body', v_other || ' ' || case when cardinality(v_parts) = 1 then v_parts[1]
      else array_to_string(v_parts[1:cardinality(v_parts) - 1], ', ') || ' et ' || v_parts[cardinality(v_parts)] end || '.',
    'to', case when n_thr + n_prop = 0 then 'depenses' when n_items + n_bad + n_prop = 0 then 'echanges' else 'accueil' end);
end $$;

create or replace function public.test_push(p_endpoint text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  n integer;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  -- Verrou : deux demandes simultanées ne passent pas ensemble.
  perform 1 from public.push_subscriptions s where s.endpoint = p_endpoint and s.user_id = v_uid for update;
  if not found then raise exception 'push_unknown' using errcode = '22023'; end if;
  if exists (select 1 from private.push_log l
              where l.user_id = v_uid and l.kind = 'test' and l.sent_at > now() - interval '1 minute') then
    raise exception 'push_too_soon' using errcode = '22023';
  end if;
  n := private.push_post(v_uid, p_endpoint, 'test', jsonb_build_object(
    'title', 'Test réussi', 'body', 'Les notifications fonctionnent sur cet appareil.', 'to', 'accueil'));
  if n is null then raise exception 'push_not_configured' using errcode = '22023'; end if;
end $$;
-- <<< titre des notifications

-- >>> invitation par e-mail (section autonome, livrée par supabase/migrations/018_invitation_email.sql)
-- ---------------------------------------------------------------------
-- 23. Invitation envoyée par e-mail, et notification d'arrivée
--  L'invitation part toute seule à la création de l'espace, puis si
--  l'adresse est corrigée ou l'invitation renouvelée après expiration.
--  Même configuration que les rappels (section 11) : Brevo, clé dans le
--  Vault. Sans elle, rien ne part et invitations.emailed_at reste vide :
--  l'application propose alors d'envoyer le message soi-même.
--  L'adresse est tapée à la main, donc peut-être fausse : l'e-mail ne dit
--  que qui invite. Envois limités, pour ne pas servir à en inonder d'autres.
-- ---------------------------------------------------------------------

alter table public.invitations add column emailed_at timestamptz;   -- dernier e-mail confié à Brevo pour CETTE adresse

create table private.invitation_log (
  id            bigint generated always as identity primary key,
  household_id  uuid not null references public.households (id) on delete cascade,
  email         text not null,
  sent_at       timestamptz not null default now(),
  request_id    bigint
);
create index invitation_log_sent on private.invitation_log (sent_at);
alter table private.invitation_log enable row level security;
revoke all on private.invitation_log from public, anon, authenticated;

-- Rend 'sent', 'not_configured' ou 'too_soon' (10 minutes entre deux envois à
-- la même adresse ; par jour, 5 par espace et 50 en tout).
create or replace function private.send_invitation(p_h uuid)
returns text language plpgsql set search_path = ''
as $$
declare
  s private.reminder_settings;
  i public.invitations;
  m public.members;
  v_key text;
  v_name text;
  v_subject text;
  v_url text;
  v_html text;
  v_req bigint;
  v_font constant text := '-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif';
  v_li constant text := '<li style="margin:0 0 8px">';
begin
  select * into i from public.invitations where household_id = p_h and used_at is null for update;
  if not found then raise exception 'no_invitation' using errcode = '42501'; end if;
  select * into m from public.members where household_id = p_h and user_id = i.invited_by;
  select * into s from private.reminder_settings;
  if s.app_url is null then return 'not_configured'; end if;
  select ds.decrypted_secret into v_key from vault.decrypted_secrets ds where ds.name = 'brevo_api_key';
  if v_key is null then return 'not_configured'; end if;
  if exists (select 1 from private.invitation_log l where l.email = i.email and l.sent_at > now() - interval '10 minutes')
     or (select count(*) from private.invitation_log l where l.household_id = p_h and l.sent_at > now() - interval '1 day') >= 5
     or (select count(*) from private.invitation_log l where l.sent_at > now() - interval '1 day') >= 50 then
    return 'too_soon';
  end if;

  -- Un prénom ne doit pas pouvoir former un lien dans la messagerie.
  v_name := btrim(regexp_replace(m.display_name, '[./:@\\[:cntrl:]]+', ' ', 'g'));
  if v_name = '' then v_name := 'L’autre parent'; end if;
  v_url := s.app_url;
  v_subject := v_name || ' vous invite à partager les frais des enfants';
  v_html := '<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    || '<meta name="color-scheme" content="light"><title>' || private.html(v_subject) || '</title></head>'
    || '<body style="margin:0;padding:0;background:#faf7f1"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#faf7f1">'
    || '<tr><td align="center" style="padding:32px 16px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">'
    || '<tr><td style="padding:0 4px 16px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
    || '<td style="padding-right:12px;vertical-align:middle"><img src="' || private.html(rtrim(v_url, '/') || '/icons/icon-192.png')
    || '" width="52" height="52" alt="" style="display:block;border:0;border-radius:12px"></td>'
    || '<td style="vertical-align:middle;font-family:' || v_font || ';font-size:20px;font-weight:700;color:#1f2a30">Les Bons Comptes</td></tr></table></td></tr>'
    || '<tr><td style="background:#ffffff;border:1px solid #e8e2d6;border-radius:22px;overflow:hidden">'
    || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>'
    || '<td width="50%" height="6" style="background:#13777a;font-size:0;line-height:0">&nbsp;</td>'
    || '<td width="50%" height="6" style="background:#e2a21f;font-size:0;line-height:0">&nbsp;</td></tr></table>'
    || '<div style="padding:28px 28px 32px;font-family:' || v_font || ';font-size:16px;line-height:1.5;color:#1f2a30">'
    || '<h1 style="margin:0 0 16px;font-size:22px;line-height:1.3">' || private.html(v_name) || ' vous invite</h1>'
    || '<p style="margin:0 0 16px"><strong>' || private.html(v_name) || '</strong> (' || private.html(m.email) || ') vous propose de noter les frais des enfants au même endroit : '
    || 'chacun note ce qu’il a payé, l’autre valide.</p>'
    || '<p style="margin:0 0 24px"><a href="' || private.html(v_url) || '" style="display:inline-block;background:#13777a;color:#ffffff;padding:13px 22px;border-radius:14px;text-decoration:none;font-weight:600">Rejoindre l’espace</a></p>'
    || '<p style="margin:0 0 10px;font-weight:600">L’inscription prend environ 3 minutes, une seule fois :</p><ol style="margin:0;padding-left:20px">'
    || v_li || 'Saisissez cette adresse : <strong>' || private.html(i.email) || '</strong>, puis le code reçu par e-mail.</li>'
    || v_li || 'Installez une application de codes (Google Authenticator par exemple) si on vous le demande.</li>'
    || v_li || 'Saisissez le code à 6 chiffres qu’elle affiche, puis votre prénom.</li></ol></div></td></tr>'
    || '<tr><td style="padding:16px 4px 0;font-family:' || v_font || ';font-size:13px;line-height:1.5;color:#5d6870">'
    || 'Vous ne connaissez pas cette personne ? Ignorez cet e-mail : sans action de votre part, rien n’est créé à votre nom et vous ne recevrez pas de rappel.</td></tr>'
    || '</table></td></tr></table></body></html>';

  select net.http_post(
    url := 'https://api.brevo.com/v3/smtp/email',
    headers := jsonb_build_object('api-key', v_key, 'content-type', 'application/json', 'accept', 'application/json'),
    body := jsonb_build_object(
      'sender', jsonb_build_object('name', s.sender_name, 'email', s.sender_email),
      'replyTo', jsonb_build_object('name', v_name, 'email', m.email),
      'to', jsonb_build_array(jsonb_build_object('email', i.email)),
      'subject', v_subject, 'htmlContent', v_html,
      'textContent', v_name || ' (' || m.email || ') vous propose de noter les frais des enfants au même endroit : chacun note ce qu’il a payé, l’autre valide.' || E'\n\n'
        || 'Rejoindre l’espace : ' || v_url || E'\n\nL’inscription prend environ 3 minutes, une seule fois :\n'
        || '1. Saisissez cette adresse : ' || i.email || E', puis le code reçu par e-mail.\n'
        || E'2. Installez une application de codes (Google Authenticator par exemple) si on vous le demande.\n'
        || E'3. Saisissez le code à 6 chiffres qu’elle affiche, puis votre prénom.\n\n'
        || 'Vous ne connaissez pas cette personne ? Ignorez cet e-mail : sans action de votre part, rien n’est créé à votre nom et vous ne recevrez pas de rappel.',
      'tags', jsonb_build_array('invitation'))) into v_req;
  insert into private.invitation_log (household_id, email, request_id) values (p_h, i.email, v_req);
  update public.invitations set emailed_at = now() where household_id = p_h;
  return 'sent';
end $$;

-- Envoi automatique. Une panne d'e-mail n'empêche jamais de créer l'espace.
create or replace function private.invitation_changed()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.used_at is not null then return null; end if;
  if tg_op = 'UPDATE' then
    if new.email = old.email and old.expires_at > now() then return null; end if;
    if new.email <> old.email then update public.invitations set emailed_at = null where household_id = new.household_id; end if;
  end if;
  begin
    perform private.send_invitation(new.household_id);
  exception when others then
    raise warning 'invitation non envoyée : %', sqlerrm;
  end;
  return null;
end $$;
create trigger invitations_email after insert or update of email on public.invitations
  for each row execute function private.invitation_changed();

-- « Renvoyer l'e-mail » : par le créateur, tant que l'autre n'a pas rejoint.
create or replace function public.resend_invitation()
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_h uuid;
  v_result text;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  select household_id into v_h from public.members where user_id = v_uid and slot = 1;
  if v_h is null then raise exception 'not_creator' using errcode = '42501'; end if;
  if (select count(*) from public.members where household_id = v_h) <> 1 then
    raise exception 'household_full' using errcode = '42501';
  end if;
  v_result := private.send_invitation(v_h);
  if v_result = 'too_soon' then raise exception 'invite_too_soon' using errcode = '22023'; end if;
  if v_result <> 'sent' then raise exception 'invite_not_configured' using errcode = '22023'; end if;
  perform public.keep_invitation_alive(v_h);
end $$;

-- L'autre parent a rejoint : le premier est prévenu (file d'attente, section 20).
create or replace function private.push_on_join()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform private.push_enqueue(m.user_id) from public.members m where m.household_id = new.household_id and m.user_id <> new.user_id;
  return null;
end $$;
create trigger members_push after insert on public.members
  for each row execute function private.push_on_join();

-- Même fonction que plus haut, avec l'arrivée de l'autre parent.
create or replace function private.push_message(p_user uuid, p_since timestamptz, p_proposal boolean, p_now timestamptz)
returns jsonb language plpgsql stable set search_path = ''
as $$
declare
  v_other text;
  v_joined boolean;
  v_kinds text[];
  n_items integer; n_bad integer; n_thr integer; n_prop integer := 0;
  v_parts text[] := array[]::text[];
  v_what text;
begin
  select o.display_name, o.joined_at >= p_since into v_other, v_joined from public.members me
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

  if v_joined then v_parts := v_parts || 'a rejoint l’espace'::text; end if;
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
    'title', case when v_joined then 'Vous êtes deux' when cardinality(v_parts) > 1 then 'Des réponses vous attendent' when n_items > 0 then 'À valider'
                  when n_bad > 0 then 'Pas d’accord' when n_thr > 0 then 'Échange en attente' else 'Proposition' end,
    'body', v_other || ' ' || case when cardinality(v_parts) = 1 then v_parts[1]
      else array_to_string(v_parts[1:cardinality(v_parts) - 1], ', ') || ' et ' || v_parts[cardinality(v_parts)] end || '.',
    'to', case when v_joined then 'accueil' when n_thr + n_prop = 0 then 'depenses' when n_items + n_bad + n_prop = 0 then 'echanges' else 'accueil' end);
end $$;

revoke all on function private.send_invitation(uuid), private.invitation_changed(), private.push_on_join() from public, anon, authenticated;
revoke all on function public.resend_invitation() from public, anon, authenticated;
grant execute on function public.resend_invitation() to authenticated;
-- <<< invitation par e-mail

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

-- >>> administration (section autonome, livrée par supabase/migrations/020_admin_consulter.sql)
-- ---------------------------------------------------------------------
-- 25. Espace administrateur : consulter (page admin.html)
--  La page est publique mais vide : c'est ici que l'accès se décide. Un
--  administrateur est une ligne de private.admins, ajoutée à la main dans
--  le SQL Editor (README), jamais depuis l'application. Second facteur
--  exigé, comme partout.
--  Ces fonctions ne rendent QUE des adresses, des dates et des comptages :
--  ni nom d'espace, ni prénom, ni libellé, ni montant, ni échange. C'est
--  l'engagement pris dans « Vos données » (donnees.html).
-- ---------------------------------------------------------------------

create table private.admins (
  user_id   uuid primary key references auth.users (id) on delete cascade,
  added_at  timestamptz not null default now()
);
-- Journal des actions de l'administrateur : la page peut le lire, pas le modifier.
create table private.admin_log (
  id        bigint generated always as identity primary key,
  admin_id  uuid references auth.users (id) on delete set null,
  at        timestamptz not null default now(),
  action    text not null
);
alter table private.admins    enable row level security;
alter table private.admin_log enable row level security;
revoke all on private.admins, private.admin_log from public, anon, authenticated;

create or replace function private.require_admin()
returns uuid language plpgsql stable set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  if not exists (select 1 from private.admins a where a.user_id = v_uid) then
    raise exception 'not_admin' using errcode = '42501';
  end if;
  return v_uid;
end $$;

-- Par espace : dates et comptages, rien du contenu.
create or replace function private.admin_space_stats()
returns table (household_id uuid, created_at timestamptz, ended_at timestamptz, parents bigint,
               last_activity timestamptz, entries bigint, threads bigint, files bigint, bytes bigint)
language sql stable set search_path = ''
as $$
  select h.id, h.created_at, h.ended_at,
         (select count(*) from public.members m where m.household_id = h.id),
         greatest(h.created_at, e.last, r.last, t.last, p.last),
         coalesce(e.n, 0), coalesce(t.n, 0), coalesce(o.n, 0), coalesce(o.bytes, 0)::bigint
    from public.households h
    left join (select x.household_id, count(*) as n, max(x.created_at) as last from public.entries x group by 1) e on e.household_id = h.id
    left join (select x.household_id, max(x.created_at) as last from public.reviews x group by 1) r on r.household_id = h.id
    left join (select x.household_id, count(*) as n, max(x.created_at) as last from public.threads x group by 1) t on t.household_id = h.id
    left join (select x.household_id, max(x.created_at) as last from public.thread_posts x group by 1) p on p.household_id = h.id
    left join (select (storage.foldername(x.name))[1] as folder, count(*) as n, sum((x.metadata ->> 'size')::bigint) as bytes
                 from storage.objects x where x.bucket_id = 'receipts' group by 1) o on o.folder = h.id::text;
$$;

create or replace function public.admin_overview()
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  v_admin uuid := private.require_admin();
  v jsonb;
  v_fail jsonb;
begin
  if not exists (select 1 from private.admin_log l where l.admin_id = v_admin and l.action = 'consultation' and l.at > now() - interval '30 minutes') then
    insert into private.admin_log (admin_id, action) values (v_admin, 'consultation');
  end if;
  select jsonb_build_object(
      'spaces', count(*),
      'waiting', count(*) filter (where s.parents < 2 and s.ended_at is null),
      'pairs', count(*) filter (where s.parents = 2 and s.ended_at is null),
      'ended', count(*) filter (where s.ended_at is not null),
      'active', count(*) filter (where s.last_activity > now() - interval '30 days'),
      'files', coalesce(sum(s.files), 0), 'bytes', coalesce(sum(s.bytes), 0))
    into v from private.admin_space_stats() s;
  v := v || jsonb_build_object(
    'accounts', (select count(*) from auth.users u where not exists (select 1 from private.admins a where a.user_id = u.id)),
    'invitations', (select count(*) from private.invitation_log l where l.sent_at > now() - interval '30 days'),
    'reminders', (select count(*) from private.reminder_log l where l.sent_at > now() - interval '30 days'),
    'pushes', (select count(*) from private.push_log l where l.sent_at > now() - interval '30 days' and l.kind = 'auto'),
    'weeks', (select jsonb_agg(jsonb_build_object('start', w::date, 'n',
                (select count(*) from public.households h where h.created_at at time zone 'Europe/Paris' >= w
                    and h.created_at at time zone 'Europe/Paris' < w + interval '7 days')) order by w)
                from generate_series(date_trunc('week', now() at time zone 'Europe/Paris') - interval '7 weeks',
                                     date_trunc('week', now() at time zone 'Europe/Paris'), interval '7 days') w),
    'journal', (select coalesce(jsonb_agg(jsonb_build_object('at', l.at, 'action', l.action) order by l.at desc, l.id desc), '[]')
                  from (select * from private.admin_log order by at desc, id desc limit 20) l));
  -- Réponses de Brevo et du service push : pg_net ne les garde que quelques heures.
  begin
    execute $q$
      select coalesce(jsonb_agg(jsonb_build_object('kind', x.kind, 'at', x.sent_at, 'status', r.status_code) order by x.sent_at desc), '[]')
        from (select 'invitation' as kind, sent_at, request_id from private.invitation_log
              union all select 'rappel', sent_at, request_id from private.reminder_log
              union all select 'notification', sent_at, request_id from private.push_log) x
        join net._http_response r on r.id = x.request_id
       where x.sent_at > now() - interval '1 day' and (r.status_code is null or r.status_code >= 300)$q$ into v_fail;
  exception when others then v_fail := null;       -- pg_net pas installé : on ne sait pas
  end;
  return v || jsonb_build_object('failures', v_fail);
end $$;

-- Espaces, du plus récemment actif au plus ancien. p_search : un bout d'adresse.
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
      'entries', p.entries, 'threads', p.threads, 'files', p.files, 'bytes', p.bytes,
      'parents', (select jsonb_agg(m.email order by m.slot) from public.members m where m.household_id = p.household_id),
      'invited', (select i.email from public.invitations i where i.household_id = p.household_id and i.used_at is null),
      'invited_at', (select i.emailed_at from public.invitations i where i.household_id = p.household_id and i.used_at is null))
      order by p.last_activity desc, p.household_id), '[]'))
    into v from page p;
  return v;
end $$;

-- Comptes qui n'ont ni créé ni rejoint d'espace (les administrateurs n'y sont pas).
create or replace function public.admin_lone_accounts()
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare v jsonb;
begin
  perform private.require_admin();
  with lone as (
    select u.email, u.created_at, u.last_sign_in_at from auth.users u
     where not exists (select 1 from public.members m where m.user_id = u.id)
       and not exists (select 1 from private.admins a where a.user_id = u.id)
  )
  select jsonb_build_object('total', (select count(*) from lone), 'rows', coalesce(jsonb_agg(to_jsonb(l) order by l.created_at desc), '[]'))
    into v from (select * from lone order by created_at desc limit 100) l;
  return v;
end $$;

revoke all on function private.require_admin(), private.admin_space_stats() from public, anon, authenticated;
revoke all on function public.admin_overview(), public.admin_spaces(text), public.admin_lone_accounts() from public, anon, authenticated;
grant execute on function public.admin_overview(), public.admin_spaces(text), public.admin_lone_accounts() to authenticated;
-- <<< administration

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

-- >>> garde (section autonome, livrée par supabase/migrations/025_garde.sql)
-- ---------------------------------------------------------------------
-- 30. Agenda de garde : un rythme, et des changements ponctuels
--  Tout passe par une demande (custody_requests), à laquelle l'autre parent
--  répond une seule fois (custody_answers). Les deux tables sont en ajout
--  seul : une demande refusée ou retirée garde sa trace.
--  - « rhythm » : cycle de 1 à 4 semaines qui part d'un lundi. pattern a un
--    chiffre par jour : le parent (1 ou 2) chez qui sont les enfants ce
--    soir-là, à partir de l'heure du relais (handover_time).
--  - « change » : du start_on au end_on (d'un relais à l'autre), les enfants
--    sont chez to_slot ; en échange, facultatif, du swap_start au swap_end
--    ils sont chez l'autre.
--  L'agenda n'est écrit nulle part, il se calcule : dernier changement
--  accepté pour ce soir-là, sinon dernier rythme accepté qui a commencé.
--  Même calcul dans agenda.js. Un silence ne vaut jamais accord.
-- ---------------------------------------------------------------------

create table public.custody_requests (
  id            uuid primary key default gen_random_uuid(),
  seq           bigint generated always as identity,
  household_id  uuid not null references public.households (id),
  author        uuid not null references auth.users (id),
  kind          text not null check (kind in ('rhythm', 'change')),
  start_on      date not null,
  pattern       text,
  handover_time time(0),
  end_on        date,
  to_slot       smallint,
  swap_start    date,
  swap_end      date,
  nights_before text,                            -- l'agenda de ces soirs-là au moment de la demande
  reason        text check (char_length(reason) between 1 and 500),
  created_at    timestamptz not null default now(),
  constraint custody_rhythm_ok check (kind <> 'rhythm' or (
        pattern is not null and pattern ~ '^([12]{7}){1,4}$'
    and handover_time is not null
    and extract(isodow from start_on) = 1
    and end_on is null and to_slot is null and swap_start is null and swap_end is null and nights_before is null)),
  constraint custody_change_ok check (kind <> 'change' or (
        end_on is not null and end_on > start_on and end_on - start_on <= 92
    and to_slot is not null and to_slot in (1, 2)
    and nights_before is not null
    and pattern is null and handover_time is null
    and (swap_start is null) = (swap_end is null)
    and (swap_start is null or (swap_end > swap_start and swap_end - swap_start <= 92
                                and (swap_start >= end_on or swap_end <= start_on)))))
);
create index custody_requests_household on public.custody_requests (household_id, seq);

create table public.custody_answers (
  id            uuid primary key default gen_random_uuid(),
  seq           bigint generated always as identity,
  request_id    uuid not null unique references public.custody_requests (id),
  household_id  uuid not null references public.households (id),
  author        uuid not null references auth.users (id),
  decision      text not null check (decision in ('accepted', 'refused', 'withdrawn')),
  comment       text check (char_length(comment) between 1 and 500),
  created_at    timestamptz not null default now(),
  constraint custody_refusal_needs_comment check (decision <> 'refused' or comment is not null)
);
create index custody_answers_household on public.custody_answers (household_id, seq);

create trigger custody_requests_no_mutation before update or delete on public.custody_requests
  for each row execute function public.forbid_mutation();
create trigger custody_requests_no_truncate before truncate on public.custody_requests
  for each statement execute function public.forbid_mutation();
create trigger custody_answers_no_mutation before update or delete on public.custody_answers
  for each row execute function public.forbid_mutation();
create trigger custody_answers_no_truncate before truncate on public.custody_answers
  for each statement execute function public.forbid_mutation();
create trigger custody_requests_open_ins before insert on public.custody_requests
  for each row execute function public.space_open_guard();
create trigger custody_answers_open_ins before insert on public.custody_answers
  for each row execute function public.space_open_guard();

-- Chez quel parent (1 ou 2) sont les enfants le soir du p_day ; null avant tout rythme.
create or replace function private.custody_night(p_h uuid, p_day date)
returns smallint language sql stable set search_path = ''
as $$
  select coalesce(
    (select case when p_day >= r.start_on and p_day < r.end_on then r.to_slot else (3 - r.to_slot)::smallint end
       from public.custody_requests r
       join public.custody_answers a on a.request_id = r.id and a.decision = 'accepted'
      where r.household_id = p_h and r.kind = 'change'
        and ((p_day >= r.start_on and p_day < r.end_on) or (p_day >= r.swap_start and p_day < r.swap_end))
      order by a.seq desc limit 1),
    (select substr(r.pattern, (p_day - r.start_on) % char_length(r.pattern) + 1, 1)::smallint
       from public.custody_requests r
       join public.custody_answers a on a.request_id = r.id and a.decision = 'accepted'
      where r.household_id = p_h and r.kind = 'rhythm' and r.start_on <= p_day
      order by a.seq desc limit 1));
$$;
-- Un chiffre par soir, du p_from au p_to (exclu) ; « - » là où aucun rythme ne s'applique.
create or replace function private.custody_nights(p_h uuid, p_from date, p_to date)
returns text language sql stable set search_path = ''
as $$
  select coalesce(string_agg(coalesce(private.custody_night(p_h, p_from + i)::text, '-'), '' order by i), '')
    from generate_series(0, p_to - p_from - 1) i;
$$;

-- L'espace de la personne connectée, verrouillé : deux gestes simultanés passent l'un après l'autre.
create or replace function private.custody_space()
returns public.households language plpgsql set search_path = ''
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
  if (select count(*) from public.members m where m.household_id = v_h.id) <> 2 then
    raise exception 'partner_missing' using errcode = '42501';
  end if;
  return v_h;
end $$;

-- Proposer un rythme, à partir du lundi de cette semaine au plus tôt : il ne réécrit pas le passé.
create or replace function public.propose_custody(p_from date, p_pattern text, p_time time, p_reason text default null)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_h public.households := private.custody_space();
  v_id uuid;
begin
  if p_from is null or extract(isodow from p_from) <> 1 or p_from < current_date - 7 or p_from > current_date + 730
     or p_pattern is null or p_pattern !~ '^([12]{7}){1,4}$' or p_time is null then
    raise exception 'bad_custody' using errcode = '22023';
  end if;
  if exists (select 1 from public.custody_requests r where r.household_id = v_h.id and r.kind = 'rhythm'
                and not exists (select 1 from public.custody_answers a where a.request_id = r.id)) then
    raise exception 'custody_already_proposed' using errcode = '22023';
  end if;
  insert into public.custody_requests (household_id, author, kind, start_on, pattern, handover_time, reason)
    values (v_h.id, auth.uid(), 'rhythm', p_from, p_pattern, date_trunc('minute', p_time), nullif(btrim(p_reason), ''))
    returning id into v_id;
  return v_id;
end $$;

-- Demander un changement ponctuel, avec ou sans échange. Jusqu'à 31 jours en
-- arrière : ce qui s'est décidé de vive voix peut être noté après coup.
create or replace function public.request_custody_change(p_start date, p_end date, p_to smallint,
  p_swap_start date default null, p_swap_end date default null, p_reason text default null)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_h public.households := private.custody_space();
  v_main text;
  v_swap text := '';
  v_id uuid;
begin
  if p_start is null or p_end is null or p_end <= p_start or p_end - p_start > 92
     or p_start < current_date - 31 or p_start > current_date + 730
     or p_to is null or p_to not in (1, 2)
     or (p_swap_start is null) <> (p_swap_end is null)
     or (p_swap_start is not null and (p_swap_end <= p_swap_start or p_swap_end - p_swap_start > 92
         or p_swap_start < current_date - 31 or p_swap_start > current_date + 730
         or (p_swap_start < p_end and p_swap_end > p_start))) then
    raise exception 'bad_custody' using errcode = '22023';
  end if;
  if (select count(*) from public.custody_requests r where r.household_id = v_h.id and r.author = auth.uid()
         and not exists (select 1 from public.custody_answers a where a.request_id = r.id)) >= 20 then
    raise exception 'custody_too_many' using errcode = '22023';
  end if;
  v_main := private.custody_nights(v_h.id, p_start, p_end);
  if p_swap_start is not null then v_swap := private.custody_nights(v_h.id, p_swap_start, p_swap_end); end if;
  if v_main || v_swap like '%-%' then raise exception 'no_custody' using errcode = '22023'; end if;
  -- Chaque période doit changer au moins un soir.
  if strpos(v_main, (3 - p_to)::text) = 0 or (p_swap_start is not null and strpos(v_swap, p_to::text) = 0) then
    raise exception 'custody_no_change' using errcode = '22023';
  end if;
  insert into public.custody_requests (household_id, author, kind, start_on, end_on, to_slot, swap_start, swap_end, nights_before, reason)
    values (v_h.id, auth.uid(), 'change', p_start, p_end, p_to, p_swap_start, p_swap_end, v_main || v_swap, nullif(btrim(p_reason), ''))
    returning id into v_id;
  return v_id;
end $$;

-- Répondre : accepter ou refuser (l'AUTRE parent, avec une raison pour un
-- refus), ou retirer sa propre demande. On n'accepte que ce qu'on a vu : si
-- l'agenda de ces soirs-là a changé depuis la demande, il faut la refaire.
create or replace function public.answer_custody(p_request uuid, p_decision text, p_comment text default null)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_h public.households := private.custody_space();
  r public.custody_requests;
begin
  select * into r from public.custody_requests x where x.id = p_request and x.household_id = v_h.id;
  if not found then raise exception 'unknown_custody_request' using errcode = '22023'; end if;
  if p_decision is null or p_decision not in ('accepted', 'refused', 'withdrawn') then
    raise exception 'bad_custody' using errcode = '22023';
  end if;
  if exists (select 1 from public.custody_answers a where a.request_id = r.id) then
    raise exception 'custody_already_answered' using errcode = '22023';
  end if;
  if (r.author = auth.uid()) <> (p_decision = 'withdrawn') then
    raise exception 'custody_not_yours_to_answer' using errcode = '42501';
  end if;
  if p_decision = 'refused' and btrim(coalesce(p_comment, '')) = '' then
    raise exception 'custody_refusal_needs_comment' using errcode = '22023';
  end if;
  if p_decision = 'accepted' then
    if r.start_on < current_date - (case r.kind when 'rhythm' then 7 else 31 end) then
      raise exception 'custody_too_late' using errcode = '22023';
    end if;
    if r.kind = 'change' and r.nights_before <> private.custody_nights(v_h.id, r.start_on, r.end_on)
         || (case when r.swap_start is null then '' else private.custody_nights(v_h.id, r.swap_start, r.swap_end) end) then
      raise exception 'custody_changed' using errcode = '22023';
    end if;
  end if;
  insert into public.custody_answers (request_id, household_id, author, decision, comment)
    values (r.id, v_h.id, auth.uid(), p_decision, nullif(btrim(p_comment), ''));
end $$;

alter table public.custody_requests enable row level security;
alter table public.custody_answers  enable row level security;
create policy custody_requests_select on public.custody_requests for select to authenticated
  using (public.is_member(household_id));
create policy custody_requests_aal2   on public.custody_requests as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());
create policy custody_answers_select  on public.custody_answers for select to authenticated
  using (public.is_member(household_id));
create policy custody_answers_aal2    on public.custody_answers as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());

-- Demandes de garde qui attendent la réponse de p_user (rappels, notifications).
create or replace function private.custody_for(p_user uuid)
returns table (kind text, start_on date, end_on date, waiting_since timestamptz)
language sql stable set search_path = ''
as $$
  select r.kind, r.start_on, r.end_on, r.created_at
    from public.members me
    join public.custody_requests r on r.household_id = me.household_id and r.author <> me.user_id
    join public.households h on h.id = me.household_id and h.ended_at is null
   where me.user_id = p_user
     and not exists (select 1 from public.custody_answers a where a.request_id = r.id)
   order by r.seq;
$$;

-- Notifications : la demande à l'autre parent, la réponse à celui qui a demandé.
create or replace function private.push_on_custody()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if to_jsonb(new) ->> 'decision' = 'withdrawn' then return null; end if;
  perform private.push_enqueue(m.user_id) from public.members m
    where m.household_id = new.household_id and m.user_id <> new.author;
  return null;
end $$;
create trigger custody_requests_push after insert on public.custody_requests
  for each row execute function private.push_on_custody();
create trigger custody_answers_push after insert on public.custody_answers
  for each row execute function private.push_on_custody();

-- Mêmes fonctions que plus haut, avec les demandes de garde.
create or replace function private.push_message(p_user uuid, p_since timestamptz, p_proposal boolean, p_now timestamptz)
returns jsonb language plpgsql stable set search_path = ''
as $$
declare
  v_other text;
  v_joined boolean;
  v_kinds text[];
  n_items integer; n_bad integer; n_thr integer; n_prop integer := 0; n_ask integer; n_yes integer; n_no integer;
  v_parts text[] := array[]::text[];
  v_what text;
begin
  select o.display_name, o.joined_at >= p_since into v_other, v_joined from public.members me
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
  select count(*) into n_ask from private.custody_for(p_user) c where c.waiting_since >= p_since;
  select count(*) filter (where a.decision = 'accepted'), count(*) filter (where a.decision = 'refused') into n_yes, n_no
    from public.custody_answers a join public.custody_requests r on r.id = a.request_id
   where r.author = p_user and a.created_at >= p_since;
  if p_proposal then
    select count(*) into n_prop from public.households h
      join public.members m on m.household_id = h.id and m.user_id = p_user
      cross join lateral unnest(array[h.auto_accept_proposed_by, h.closure_proposed_by, h.pension_proposed_by, h.shares_proposed_by, h.end_proposed_by]) b
     where b <> p_user;
  end if;

  if v_joined then v_parts := v_parts || 'a rejoint l’espace'::text; end if;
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
  if n_ask > 0 then
    v_parts := v_parts || ('attend votre réponse pour ' || case when n_ask = 1 then 'une demande' else n_ask || ' demandes' end || ' de garde');
  end if;
  if n_yes > 0 then
    v_parts := v_parts || ('a accepté ' || case when n_yes = 1 then 'votre demande' else n_yes || ' de vos demandes' end || ' de garde');
  end if;
  if n_no > 0 then
    v_parts := v_parts || ('a refusé ' || case when n_no = 1 then 'votre demande' else n_no || ' de vos demandes' end || ' de garde');
  end if;
  if cardinality(v_parts) = 0 then return null; end if;
  return jsonb_build_object(
    'title', case when v_joined then 'Vous êtes deux' when cardinality(v_parts) > 1 then 'Des réponses vous attendent' when n_items > 0 then 'À valider'
                  when n_bad > 0 then 'Pas d’accord' when n_thr > 0 then 'Échange en attente' when n_ask + n_yes + n_no > 0 then 'Agenda de garde' else 'Proposition' end,
    'body', v_other || ' ' || case when cardinality(v_parts) = 1 then v_parts[1]
      else array_to_string(v_parts[1:cardinality(v_parts) - 1], ', ') || ' et ' || v_parts[cardinality(v_parts)] end || '.',
    'to', case when v_joined then 'accueil' when n_thr + n_prop + n_ask + n_yes + n_no = 0 then 'depenses' when n_items + n_bad + n_prop + n_ask + n_yes + n_no = 0 then 'echanges'
                when n_items + n_bad + n_thr + n_prop = 0 then 'garde' else 'accueil' end);
end $$;

create or replace function private.reminders_due(p_now timestamptz default now())
returns table (user_id uuid, email text, name text, subject text, html text, txt text,
               items integer, threads integer)
language plpgsql stable set search_path = ''
as $$
declare
  s private.reminder_settings;
  m public.members;
  o public.members;
  it record;
  v_last timestamptz;
  v_oldest timestamptz;
  n_exp integer; n_set integer; n_inc integer; n_pen integer; n_thr integer; n_cus integer; i integer;
  v_line text; v_lh text; v_lt text; v_th text; v_tt text; v_ch text; v_ct text;
  v_parts text[];
  -- Mise en page : couleurs de styles.css (papier, encre, parent 1, parent 2),
  -- tableaux et styles en ligne pour les messageries (Gmail, Outlook).
  v_font constant text := '-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif';
  v_round constant text := 'ui-rounded,SF Pro Rounded,Nunito,' || v_font;
  v_li constant text := '<li style="margin:0 0 6px;padding:10px 14px;background:#faf7f1;border-radius:10px;list-style:none">';
  v_ul constant text := '<ul style="margin:0 0 20px;padding:0">';
  v_h2 constant text := '<p style="margin:0 0 10px;font-weight:600">';
begin
  select * into s from private.reminder_settings;
  if not found then return; end if;
  for m in select * from public.members mb where mb.email_reminders order by mb.joined_at loop
    select * into o from public.members mb
     where mb.household_id = m.household_id and mb.user_id <> m.user_id;
    continue when not found;

    select max(l.sent_at) into v_last from private.reminder_log l where l.user_id = m.user_id;
    select least((select min(d.waiting_since) from private.pending_for(m.user_id, p_now) d),
                 (select min(t.waiting_since) from private.threads_for(m.user_id) t),
                 (select min(c.waiting_since) from private.custody_for(m.user_id) c))
      into v_oldest;
    continue when v_oldest is null;
    -- 2 h de marge : le cron ne part jamais exactement à la même seconde.
    continue when not (
         (v_oldest <= p_now - interval '1 day'
          and (v_last is null or v_last <= p_now - interval '3 days' + interval '2 hours'))
      or exists (select 1 from private.pending_for(m.user_id, p_now) d
                  where d.deadline <= p_now + interval '2 days'
                    and (v_last is null or v_last < d.deadline - interval '2 days')));

    n_exp := 0; n_set := 0; n_inc := 0; n_pen := 0; n_thr := 0; n_cus := 0; i := 0;
    v_lh := ''; v_lt := ''; v_th := ''; v_tt := ''; v_ch := ''; v_ct := '';
    for it in select * from private.pending_for(m.user_id, p_now) loop
      i := i + 1;
      if it.kind = 'expense' then n_exp := n_exp + 1;
      elsif it.kind = 'income' then n_inc := n_inc + 1;
      elsif it.kind = 'pension' then n_pen := n_pen + 1;
      else n_set := n_set + 1; end if;
      continue when i > 10;
      v_line := case when it.kind = 'expense'
        then format('%s : %s payés par %s le %s (votre part : %s)', btrim(it.description),
                    private.euros(it.amount_cents), o.display_name, to_char(it.spent_on, 'DD/MM/YYYY'),
                    private.euros(it.my_part))
        when it.kind = 'income'
        then format('%s : %s reçus par %s le %s (votre part : %s)', btrim(it.description),
                    private.euros(it.amount_cents), o.display_name, to_char(it.spent_on, 'DD/MM/YYYY'),
                    private.euros(it.my_part))
        when it.kind = 'pension'
        then format('Pension alimentaire : %s que %s dit vous avoir versés le %s',
                    private.euros(it.amount_cents), o.display_name, to_char(it.spent_on, 'DD/MM/YYYY'))
        else format('Remboursement de %s que %s dit vous avoir versé le %s%s', private.euros(it.amount_cents),
                    o.display_name, to_char(it.spent_on, 'DD/MM/YYYY'),
                    case when btrim(coalesce(it.description, '')) <> '' then ' (' || btrim(it.description) || ')' else '' end)
        end
        || case when it.deadline is null then ''
                else format('. Sans réponse, validé%s d’office le %s', case when it.kind in ('expense', 'pension') then 'e' else '' end,
                            to_char(it.deadline at time zone 'Europe/Paris', 'DD/MM/YYYY')) end;
      v_lh := v_lh || v_li || private.html(v_line) || '</li>';
      v_lt := v_lt || '- ' || v_line || E'\n';
    end loop;
    if i > 10 then
      v_lh := v_lh || v_li || '… et ' || (i - 10) || ' autre(s)</li>';
      v_lt := v_lt || '- … et ' || (i - 10) || E' autre(s)\n';
    end if;
    for it in select * from private.threads_for(m.user_id) loop
      n_thr := n_thr + 1;
      continue when n_thr > 10;
      v_line := format('%s « %s »', case it.kind::text when 'task' then 'Tâche'
                                     when 'agreement' then 'Demande d’accord' else 'Question' end, btrim(it.title));
      v_th := v_th || v_li || private.html(v_line) || '</li>';
      v_tt := v_tt || '- ' || v_line || E'\n';
    end loop;
    if n_thr > 10 then
      v_th := v_th || v_li || '… et ' || (n_thr - 10) || ' autre(s)</li>';
      v_tt := v_tt || '- … et ' || (n_thr - 10) || E' autre(s)\n';
    end if;
    for it in select * from private.custody_for(m.user_id) loop
      n_cus := n_cus + 1;
      continue when n_cus > 10;
      v_line := case when it.kind = 'rhythm' then format('Rythme de garde à partir du %s', to_char(it.start_on, 'DD/MM/YYYY'))
                     else format('Changement du %s au %s', to_char(it.start_on, 'DD/MM/YYYY'), to_char(it.end_on, 'DD/MM/YYYY')) end;
      v_ch := v_ch || v_li || private.html(v_line) || '</li>';
      v_ct := v_ct || '- ' || v_line || E'\n';
    end loop;
    if n_cus > 10 then
      v_ch := v_ch || v_li || '… et ' || (n_cus - 10) || ' autre(s)</li>';
      v_ct := v_ct || '- … et ' || (n_cus - 10) || E' autre(s)\n';
    end if;

    v_parts := array[]::text[];
    if n_exp + n_set + n_inc + n_pen > 0 then
      v_parts := v_parts || (concat_ws(' et ',
        case when n_exp > 0 then n_exp || ' dépense' || case when n_exp > 1 then 's' else '' end end,
        case when n_inc > 0 then n_inc || ' revenu' || case when n_inc > 1 then 's' else '' end end,
        case when n_set > 0 then n_set || ' remboursement' || case when n_set > 1 then 's' else '' end end,
        case when n_pen > 0 then n_pen || ' versement' || case when n_pen > 1 then 's' else '' end || ' de pension' end)
        || ' à valider');
    end if;
    if n_thr > 0 then
      v_parts := v_parts || (n_thr || ' question' || case when n_thr > 1 then 's' else '' end
        || ' en attente de votre réponse');
    end if;
    if n_cus > 0 then
      v_parts := v_parts || (n_cus || ' demande' || case when n_cus > 1 then 's' else '' end || ' de garde');
    end if;

    user_id := m.user_id;
    email := m.email;
    name := m.display_name;
    items := n_exp + n_set + n_inc + n_pen;
    threads := n_thr + n_cus;
    subject := 'Les Bons Comptes : ' || array_to_string(v_parts, ', ');
    html := '<!doctype html><html lang="fr"><head><meta charset="utf-8">'
      || '<meta name="viewport" content="width=device-width, initial-scale=1">'
      || '<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">'
      || '<title>' || private.html(subject) || '</title></head>'
      || '<body style="margin:0;padding:0;background:#faf7f1">'
      || '<div style="display:none;max-height:0;overflow:hidden">' || private.html(array_to_string(v_parts, ', ')) || '</div>'
      || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#faf7f1">'
      || '<tr><td align="center" style="padding:32px 16px">'
      || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">'
      -- En-tête : le logo (servi par l'application publiée) et le nom.
      || '<tr><td style="padding:0 4px 16px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
      || '<td style="padding-right:12px;vertical-align:middle"><img src="' || private.html(rtrim(s.app_url, '/') || '/icons/icon-192.png')
      || '" width="52" height="52" alt="" style="display:block;border:0;border-radius:12px"></td>'
      || '<td style="vertical-align:middle;font-family:' || v_round || ';font-size:20px;font-weight:700;color:#1f2a30">Les Bons Comptes</td>'
      || '</tr></table></td></tr>'
      -- Carte : un liseré aux couleurs des deux parents, puis le contenu.
      || '<tr><td style="background:#ffffff;border:1px solid #e8e2d6;border-radius:22px;overflow:hidden">'
      || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>'
      || '<td width="50%" height="6" style="background:#13777a;font-size:0;line-height:0">&nbsp;</td>'
      || '<td width="50%" height="6" style="background:#e2a21f;font-size:0;line-height:0">&nbsp;</td>'
      || '</tr></table>'
      || '<div style="padding:28px 28px 32px;font-family:' || v_font || ';font-size:16px;line-height:1.5;color:#1f2a30">'
      || '<h1 style="margin:0 0 16px;font-family:' || v_round || ';font-size:22px;line-height:1.3;color:#1f2a30">Bonjour ' || private.html(m.display_name) || ',</h1>'
      || case when v_lh = '' then '' else
           v_h2 || private.html(o.display_name) || ' attend votre validation :</p>' || v_ul || v_lh || '</ul>' end
      || case when v_th = '' then '' else
           v_h2 || private.html(o.display_name) || ' attend votre réponse :</p>' || v_ul || v_th || '</ul>' end
      || case when v_ch = '' then '' else
           v_h2 || 'Agenda de garde, ' || private.html(o.display_name) || ' attend votre réponse :</p>' || v_ul || v_ch || '</ul>' end
      || '<p style="margin:28px 0 0"><a href="' || private.html(s.app_url) || '" style="display:inline-block;background:#13777a;color:#ffffff;padding:13px 22px;border-radius:14px;text-decoration:none;font-weight:600">Ouvrir Les Bons Comptes</a></p>'
      || '</div></td></tr>'
      || '<tr><td style="padding:16px 4px 0;font-family:' || v_font || ';font-size:13px;line-height:1.5;color:#5d6870">'
      || 'Vous recevez ce rappel au plus tous les 3 jours tant que quelque chose attend votre réponse. '
      || 'Pour ne plus le recevoir : Réglages, « Mon compte », puis « Rappels par e-mail ».</td></tr>'
      || '</table></td></tr></table></body></html>';
    txt := 'Bonjour ' || m.display_name || E',\n\n'
      || case when v_lt = '' then '' else o.display_name || E' attend votre validation :\n' || v_lt || E'\n' end
      || case when v_tt = '' then '' else o.display_name || E' attend votre réponse :\n' || v_tt || E'\n' end
      || case when v_ct = '' then '' else 'Agenda de garde, ' || o.display_name || E' attend votre réponse :\n' || v_ct || E'\n' end
      || 'Ouvrir Les Bons Comptes : ' || s.app_url || E'\n\n'
      || 'Vous recevez ce rappel au plus tous les 3 jours tant que quelque chose attend votre réponse. '
      || 'Pour ne plus le recevoir : Réglages, « Mon compte », puis « Rappels par e-mail ».';
    return next;
  end loop;
end $$;

-- Effacement et administration : les deux nouvelles tables.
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
  v_tables constant text[] := array['custody_answers', 'custody_requests', 'thread_posts', 'reviews', 'entries', 'threads', 'recurrences', 'household_events',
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

create or replace function private.admin_space_stats()
returns table (household_id uuid, created_at timestamptz, ended_at timestamptz, parents bigint,
               last_activity timestamptz, entries bigint, threads bigint, files bigint, bytes bigint)
language sql stable set search_path = ''
as $$
  select h.id, h.created_at, h.ended_at,
         (select count(*) from public.members m where m.household_id = h.id),
         greatest(h.created_at, e.last, r.last, t.last, p.last, c.last, d.last),
         coalesce(e.n, 0), coalesce(t.n, 0), coalesce(o.n, 0), coalesce(o.bytes, 0)::bigint
    from public.households h
    left join (select x.household_id, count(*) as n, max(x.created_at) as last from public.entries x group by 1) e on e.household_id = h.id
    left join (select x.household_id, max(x.created_at) as last from public.reviews x group by 1) r on r.household_id = h.id
    left join (select x.household_id, count(*) as n, max(x.created_at) as last from public.threads x group by 1) t on t.household_id = h.id
    left join (select x.household_id, max(x.created_at) as last from public.thread_posts x group by 1) p on p.household_id = h.id
    left join (select x.household_id, max(x.created_at) as last from public.custody_requests x group by 1) c on c.household_id = h.id
    left join (select x.household_id, max(x.created_at) as last from public.custody_answers x group by 1) d on d.household_id = h.id
    left join (select (storage.foldername(x.name))[1] as folder, count(*) as n, sum((x.metadata ->> 'size')::bigint) as bytes
                 from storage.objects x where x.bucket_id = 'receipts' group by 1) o on o.folder = h.id::text;
$$;

revoke all on public.custody_requests, public.custody_answers from public, anon, authenticated;
revoke all on function private.custody_night(uuid, date), private.custody_nights(uuid, date, date), private.custody_space(),
  private.custody_for(uuid), private.push_on_custody() from public, anon, authenticated;
revoke all on function public.propose_custody(date, text, time, text),
  public.request_custody_change(date, date, smallint, date, date, text), public.answer_custody(uuid, text, text) from public, anon, authenticated;
grant select on public.custody_requests, public.custody_answers to authenticated;
grant execute on function public.propose_custody(date, text, time, text),
  public.request_custody_change(date, date, smallint, date, date, text), public.answer_custody(uuid, text, text) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.custody_requests, public.custody_answers;
  end if;
end $$;
-- <<< garde

-- >>> abonnement (section autonome, livrée par supabase/migrations/026_abonnement_garde.sql)
-- ---------------------------------------------------------------------
-- 31. Agenda de garde dans un calendrier : liens d'abonnement, en lecture seule
--  Un parent crée un lien par personne ou par appareil. Qui a le lien voit
--  l'agenda (prénoms des parents, dates et heures), sans compte : ni les
--  demandes, ni leurs motifs, ni le reste de l'espace.
--  - La base ne garde que l'empreinte du lien : il s'affiche une seule fois,
--    et ni une sauvegarde ni l'administration ne permettent de le retrouver.
--  - Les deux parents voient quels liens existent ; seul son auteur coupe le
--    sien, même dans un espace fermé ou suspendu.
--  - La fonction serveur « agenda » (supabase/functions/agenda) est seule à
--    lire l'agenda par un lien, avec la clé du serveur.
-- ---------------------------------------------------------------------

create table private.custody_links (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id) on delete cascade,
  author        uuid not null references auth.users (id) on delete cascade,
  label         text not null check (char_length(label) between 1 and 40),
  token_hash    bytea not null unique,
  created_at    timestamptz not null default now(),
  last_used_at  timestamptz,
  revoked_at    timestamptz
);
create index custody_links_household on private.custody_links (household_id);
create trigger custody_links_open_ins before insert on private.custody_links
  for each row execute function public.space_open_guard();

-- Séjours chez l'un puis chez l'autre, d'un relais au suivant, du p_from au p_to.
create or replace function private.custody_stays(p_h uuid, p_from date, p_to date)
returns table (slot smallint, start_on date, start_time time, end_on date, end_time time)
language plpgsql stable set search_path = ''
as $$
declare
  v_day date := p_from;
  v_night smallint;
  v_time time;
begin
  while v_day <= p_to loop
    v_night := case when v_day < p_to then private.custody_night(p_h, v_day) end;
    if v_night is distinct from slot then
      select r.handover_time into v_time
        from public.custody_requests r join public.custody_answers a on a.request_id = r.id and a.decision = 'accepted'
       where r.household_id = p_h and r.kind = 'rhythm' and r.start_on <= v_day order by a.seq desc limit 1;
      if slot is not null then end_on := v_day; end_time := v_time; return next; end if;
      slot := v_night; start_on := v_day; start_time := v_time;
    end if;
    v_day := v_day + 1;
  end loop;
end $$;

-- Créer un lien. Rend le secret, qui n'est gardé nulle part.
create or replace function public.create_custody_link(p_label text)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  v_h public.households := private.custody_space();
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if char_length(btrim(coalesce(p_label, ''))) not between 1 and 40 then
    raise exception 'bad_link_label' using errcode = '22023';
  end if;
  if (select count(*) from private.custody_links l where l.household_id = v_h.id and l.author = auth.uid() and l.revoked_at is null) >= 10 then
    raise exception 'custody_too_many_links' using errcode = '22023';
  end if;
  insert into private.custody_links (household_id, author, label, token_hash)
    values (v_h.id, auth.uid(), btrim(p_label), sha256(convert_to(v_token, 'UTF8')));
  return v_token;
end $$;

-- Couper un de ses liens. Il reste dans la base, sans plus rien ouvrir.
create or replace function public.revoke_custody_link(p_link uuid)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  update private.custody_links l set revoked_at = now()
   where l.id = p_link and l.author = auth.uid() and l.revoked_at is null;
  if not found then raise exception 'unknown_custody_link' using errcode = '22023'; end if;
end $$;

-- Liens actifs de l'espace, pour les deux parents.
create or replace function public.custody_links()
returns table (id uuid, author uuid, label text, created_at timestamptz, last_used_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  return query select l.id, l.author, l.label, l.created_at, l.last_used_at
    from private.custody_links l join public.members m on m.household_id = l.household_id and m.user_id = auth.uid()
   where l.revoked_at is null order by l.created_at;
end $$;

-- Ce que voit un calendrier abonné : trois mois en arrière, un an en avant.
-- null : lien inconnu ou coupé. Réservé à la fonction serveur « agenda ».
create or replace function public.custody_feed(p_token text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  l private.custody_links;
  v_month date := date_trunc('month', now() at time zone 'Europe/Paris')::date;
begin
  select * into l from private.custody_links x
   where x.token_hash = sha256(convert_to(coalesce(p_token, ''), 'UTF8')) and x.revoked_at is null;
  if not found then return null; end if;
  -- Une écriture par heure au plus : certains calendriers reviennent souvent.
  update private.custody_links x set last_used_at = now()
   where x.id = l.id and (x.last_used_at is null or x.last_used_at < now() - interval '1 hour');
  return jsonb_build_object(
    'space', left(md5(l.household_id::text), 16),
    'version', (select coalesce(max(a.seq), 0) from public.custody_answers a where a.household_id = l.household_id),
    'updated_at', coalesce((select max(a.created_at) from public.custody_answers a where a.household_id = l.household_id), l.created_at),
    'stays', (select coalesce(jsonb_agg(jsonb_build_object('who', m.display_name,
        'start_on', s.start_on, 'start_time', to_char(s.start_time, 'HH24:MI'), 'end_on', s.end_on, 'end_time', to_char(s.end_time, 'HH24:MI')) order by s.start_on), '[]')
      from private.custody_stays(l.household_id, (v_month - interval '3 months')::date, (v_month + interval '13 months')::date) s
      join public.members m on m.household_id = l.household_id and m.slot = s.slot));
end $$;

-- Espace administrateur : l'agenda en nombres. Ni dates de garde, ni motifs, ni noms de liens.
create or replace function public.admin_custody()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare v jsonb;
begin
  perform private.require_admin();
  with per as (
    select h.id,
           exists (select 1 from public.custody_requests r join public.custody_answers a on a.request_id = r.id and a.decision = 'accepted'
                    where r.household_id = h.id and r.kind = 'rhythm') as active,
           (select count(*) from public.custody_requests r where r.household_id = h.id) as requests,
           (select count(*) from public.custody_requests r where r.household_id = h.id
               and not exists (select 1 from public.custody_answers a where a.request_id = r.id)) as pending,
           (select count(*) from private.custody_links l where l.household_id = h.id and l.revoked_at is null) as links,
           (select max(l.last_used_at) from private.custody_links l where l.household_id = h.id) as last_read
      from public.households h
  )
  select jsonb_build_object(
      'active', count(*) filter (where p.active),
      'links', coalesce(sum(p.links), 0),
      'read', (select count(*) from private.custody_links l where l.revoked_at is null and l.last_used_at > now() - interval '7 days'),
      'spaces', coalesce(jsonb_object_agg(p.id, jsonb_build_object('active', p.active, 'requests', p.requests, 'pending', p.pending,
        'links', p.links, 'last_read', p.last_read)) filter (where p.requests + p.links > 0), '{}'))
    into v from per p;
  return v;
end $$;

revoke all on private.custody_links from public, anon, authenticated;
revoke all on function private.custody_stays(uuid, date, date) from public, anon, authenticated;
revoke all on function public.create_custody_link(text), public.revoke_custody_link(uuid), public.custody_links(),
  public.custody_feed(text), public.admin_custody() from public, anon, authenticated;
grant execute on function public.create_custody_link(text), public.revoke_custody_link(uuid), public.custody_links(), public.admin_custody() to authenticated;
grant execute on function public.custody_feed(text) to service_role;
-- <<< abonnement

-- >>> vacances (section autonome, livrée par supabase/migrations/027_vacances.sql)
-- ---------------------------------------------------------------------
-- 32. Agenda de garde : partage des vacances scolaires
--  Une troisième sorte de demande, « holidays », décidée à deux comme le
--  rythme : une zone, et une règle pour chaque sorte de vacances, dans
--  l'ordre Toussaint, Noël, hiver, printemps, été :
--    R  : rythme habituel, comme si ce n'étaient pas des vacances ;
--    H1 : moitié chacun ; W1 : tout chez l'un ; Q1 : quatre quarts alternés.
--  Le chiffre est le parent (1 ou 2) qui commence les années paires ; l'autre
--  commence les années impaires. L'année est celle du premier soir.
--  Un soir se calcule donc ainsi : dernier changement accepté, sinon dernier
--  partage des vacances accepté, sinon dernier rythme. Même calcul dans agenda.js.
-- ---------------------------------------------------------------------

-- Dates officielles (node supabase/vacances.mjs). Une fonction plutôt qu'une table : une
-- base neuve reste vide, ce que la restauration d'une sauvegarde exige.
-- first_on : premier soir de vacances, après la classe ; back_on : jour de la reprise.
create or replace function private.school_holidays()
returns table (zone text, kind text, first_on date, back_on date)
language sql immutable set search_path = ''
as $$
  values
    ('A', 'ete', date '2026-07-03', date '2026-09-01'),
    ('A', 'toussaint', date '2026-10-16', date '2026-11-02'),
    ('A', 'noel', date '2026-12-18', date '2027-01-04'),
    ('A', 'hiver', date '2027-02-12', date '2027-03-01'),
    ('A', 'printemps', date '2027-04-09', date '2027-04-26'),
    ('A', 'ete', date '2027-07-02', date '2027-09-02'),
    ('A', 'toussaint', date '2027-10-22', date '2027-11-08'),
    ('A', 'noel', date '2027-12-17', date '2028-01-03'),
    ('A', 'hiver', date '2028-02-18', date '2028-03-06'),
    ('A', 'printemps', date '2028-04-21', date '2028-05-09'),
    ('B', 'ete', date '2026-07-03', date '2026-09-01'),
    ('B', 'toussaint', date '2026-10-16', date '2026-11-02'),
    ('B', 'noel', date '2026-12-18', date '2027-01-04'),
    ('B', 'hiver', date '2027-02-19', date '2027-03-08'),
    ('B', 'printemps', date '2027-04-16', date '2027-05-03'),
    ('B', 'ete', date '2027-07-02', date '2027-09-02'),
    ('B', 'toussaint', date '2027-10-22', date '2027-11-08'),
    ('B', 'noel', date '2027-12-17', date '2028-01-03'),
    ('B', 'hiver', date '2028-02-04', date '2028-02-21'),
    ('B', 'printemps', date '2028-04-07', date '2028-04-24'),
    ('C', 'ete', date '2026-07-03', date '2026-09-01'),
    ('C', 'toussaint', date '2026-10-16', date '2026-11-02'),
    ('C', 'noel', date '2026-12-18', date '2027-01-04'),
    ('C', 'hiver', date '2027-02-05', date '2027-02-22'),
    ('C', 'printemps', date '2027-04-02', date '2027-04-19'),
    ('C', 'ete', date '2027-07-02', date '2027-09-02'),
    ('C', 'toussaint', date '2027-10-22', date '2027-11-08'),
    ('C', 'noel', date '2027-12-17', date '2028-01-03'),
    ('C', 'hiver', date '2028-02-11', date '2028-02-28'),
    ('C', 'printemps', date '2028-04-14', date '2028-05-02'),
    ('Corse', 'ete', date '2026-07-03', date '2026-09-03'),
    ('Corse', 'toussaint', date '2026-10-16', date '2026-11-02'),
    ('Corse', 'noel', date '2026-12-18', date '2027-01-04'),
    ('Corse', 'hiver', date '2027-02-12', date '2027-03-01'),
    ('Corse', 'printemps', date '2027-04-09', date '2027-04-26');
$$;
-- Les mêmes, pour l'application.
create or replace function public.school_holidays()
returns table (zone text, kind text, first_on date, back_on date)
language sql stable security definer set search_path = ''
as $$ select * from private.school_holidays() v order by v.zone, v.first_on; $$;

alter table public.custody_requests drop constraint custody_requests_kind_check;
alter table public.custody_requests
  add column zone text,
  add column holidays text,
  add constraint custody_requests_kind_check check (kind in ('rhythm', 'change', 'holidays')),
  add constraint custody_holidays_ok check (case when kind = 'holidays' then
        zone is not null and zone in ('A', 'B', 'C', 'Corse')
    and holidays is not null and holidays ~ '^(R|[HWQ][12])( (R|[HWQ][12])){4}$'
    and pattern is null and handover_time is null and end_on is null and to_slot is null
    and swap_start is null and swap_end is null and nights_before is null
    else zone is null and holidays is null end);

-- Chez qui le partage des vacances place les enfants ce soir-là ; null : le rythme habituel s'applique.
-- La veille de la reprise, les enfants sont déjà revenus au rythme habituel.
create or replace function private.holiday_night(p_h uuid, p_day date)
returns smallint language sql stable set search_path = ''
as $$
  select (case when left(x.rule, 1) = 'R' then null
               when (extract(year from x.first_on)::int
                     + (p_day - x.first_on) * (case left(x.rule, 1) when 'H' then 2 when 'Q' then 4 else 1 end) / (x.back_on - 1 - x.first_on)) % 2 = 0
                 then right(x.rule, 1)::int
               else 3 - right(x.rule, 1)::int end)::smallint
    from (select v.first_on, v.back_on,
                 split_part(r.holidays, ' ', array_position(array['toussaint', 'noel', 'hiver', 'printemps', 'ete'], v.kind)) as rule
            from (select q.zone, q.holidays from public.custody_requests q
                    join public.custody_answers a on a.request_id = q.id and a.decision = 'accepted'
                   where q.household_id = p_h and q.kind = 'holidays' and q.start_on <= p_day
                   order by a.seq desc limit 1) r
            join private.school_holidays() v on v.zone = r.zone and p_day >= v.first_on and p_day < v.back_on - 1) x;
$$;

-- Même fonction que dans la section 30, avec les vacances entre les changements et le rythme.
create or replace function private.custody_night(p_h uuid, p_day date)
returns smallint language sql stable set search_path = ''
as $$
  select coalesce(
    (select case when p_day >= r.start_on and p_day < r.end_on then r.to_slot else (3 - r.to_slot)::smallint end
       from public.custody_requests r
       join public.custody_answers a on a.request_id = r.id and a.decision = 'accepted'
      where r.household_id = p_h and r.kind = 'change'
        and ((p_day >= r.start_on and p_day < r.end_on) or (p_day >= r.swap_start and p_day < r.swap_end))
      order by a.seq desc limit 1),
    private.holiday_night(p_h, p_day),
    (select substr(r.pattern, (p_day - r.start_on) % char_length(r.pattern) + 1, 1)::smallint
       from public.custody_requests r
       join public.custody_answers a on a.request_id = r.id and a.decision = 'accepted'
      where r.household_id = p_h and r.kind = 'rhythm' and r.start_on <= p_day
      order by a.seq desc limit 1));
$$;

-- Proposer un partage des vacances. p_from : premier soir de vacances de la zone, à venir ou de cette semaine.
create or replace function public.propose_holidays(p_zone text, p_from date, p_rules text, p_reason text default null)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_h public.households := private.custody_space();
  v_id uuid;
begin
  if p_zone is null or p_from is null or p_from < current_date - 7
     or p_rules is null or p_rules !~ '^(R|[HWQ][12])( (R|[HWQ][12])){4}$'
     or not exists (select 1 from private.school_holidays() v where v.zone = p_zone and v.first_on = p_from) then
    raise exception 'bad_holidays' using errcode = '22023';
  end if;
  -- Il faut un rythme : c'est lui qui donne l'heure du relais, et le reste de l'année.
  if private.custody_night(v_h.id, p_from) is null then raise exception 'no_custody' using errcode = '22023'; end if;
  if exists (select 1 from public.custody_requests r where r.household_id = v_h.id and r.kind = 'holidays'
                and not exists (select 1 from public.custody_answers a where a.request_id = r.id)) then
    raise exception 'holidays_already_proposed' using errcode = '22023';
  end if;
  insert into public.custody_requests (household_id, author, kind, start_on, zone, holidays, reason)
    values (v_h.id, auth.uid(), 'holidays', p_from, p_zone, p_rules, nullif(btrim(p_reason), ''))
    returning id into v_id;
  return v_id;
end $$;

-- Mêmes fonctions que plus haut : le délai pour répondre, le rappel et les comptages connaissent les vacances.
create or replace function public.answer_custody(p_request uuid, p_decision text, p_comment text default null)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_h public.households := private.custody_space();
  r public.custody_requests;
begin
  select * into r from public.custody_requests x where x.id = p_request and x.household_id = v_h.id;
  if not found then raise exception 'unknown_custody_request' using errcode = '22023'; end if;
  if p_decision is null or p_decision not in ('accepted', 'refused', 'withdrawn') then
    raise exception 'bad_custody' using errcode = '22023';
  end if;
  if exists (select 1 from public.custody_answers a where a.request_id = r.id) then
    raise exception 'custody_already_answered' using errcode = '22023';
  end if;
  if (r.author = auth.uid()) <> (p_decision = 'withdrawn') then
    raise exception 'custody_not_yours_to_answer' using errcode = '42501';
  end if;
  if p_decision = 'refused' and btrim(coalesce(p_comment, '')) = '' then
    raise exception 'custody_refusal_needs_comment' using errcode = '22023';
  end if;
  if p_decision = 'accepted' then
    if r.start_on < current_date - (case r.kind when 'change' then 31 else 7 end) then
      raise exception 'custody_too_late' using errcode = '22023';
    end if;
    if r.kind = 'change' and r.nights_before <> private.custody_nights(v_h.id, r.start_on, r.end_on)
         || (case when r.swap_start is null then '' else private.custody_nights(v_h.id, r.swap_start, r.swap_end) end) then
      raise exception 'custody_changed' using errcode = '22023';
    end if;
  end if;
  insert into public.custody_answers (request_id, household_id, author, decision, comment)
    values (r.id, v_h.id, auth.uid(), p_decision, nullif(btrim(p_comment), ''));
end $$;

create or replace function private.reminders_due(p_now timestamptz default now())
returns table (user_id uuid, email text, name text, subject text, html text, txt text,
               items integer, threads integer)
language plpgsql stable set search_path = ''
as $$
declare
  s private.reminder_settings;
  m public.members;
  o public.members;
  it record;
  v_last timestamptz;
  v_oldest timestamptz;
  n_exp integer; n_set integer; n_inc integer; n_pen integer; n_thr integer; n_cus integer; i integer;
  v_line text; v_lh text; v_lt text; v_th text; v_tt text; v_ch text; v_ct text;
  v_parts text[];
  -- Mise en page : couleurs de styles.css (papier, encre, parent 1, parent 2),
  -- tableaux et styles en ligne pour les messageries (Gmail, Outlook).
  v_font constant text := '-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif';
  v_round constant text := 'ui-rounded,SF Pro Rounded,Nunito,' || v_font;
  v_li constant text := '<li style="margin:0 0 6px;padding:10px 14px;background:#faf7f1;border-radius:10px;list-style:none">';
  v_ul constant text := '<ul style="margin:0 0 20px;padding:0">';
  v_h2 constant text := '<p style="margin:0 0 10px;font-weight:600">';
begin
  select * into s from private.reminder_settings;
  if not found then return; end if;
  for m in select * from public.members mb where mb.email_reminders order by mb.joined_at loop
    select * into o from public.members mb
     where mb.household_id = m.household_id and mb.user_id <> m.user_id;
    continue when not found;

    select max(l.sent_at) into v_last from private.reminder_log l where l.user_id = m.user_id;
    select least((select min(d.waiting_since) from private.pending_for(m.user_id, p_now) d),
                 (select min(t.waiting_since) from private.threads_for(m.user_id) t),
                 (select min(c.waiting_since) from private.custody_for(m.user_id) c))
      into v_oldest;
    continue when v_oldest is null;
    -- 2 h de marge : le cron ne part jamais exactement à la même seconde.
    continue when not (
         (v_oldest <= p_now - interval '1 day'
          and (v_last is null or v_last <= p_now - interval '3 days' + interval '2 hours'))
      or exists (select 1 from private.pending_for(m.user_id, p_now) d
                  where d.deadline <= p_now + interval '2 days'
                    and (v_last is null or v_last < d.deadline - interval '2 days')));

    n_exp := 0; n_set := 0; n_inc := 0; n_pen := 0; n_thr := 0; n_cus := 0; i := 0;
    v_lh := ''; v_lt := ''; v_th := ''; v_tt := ''; v_ch := ''; v_ct := '';
    for it in select * from private.pending_for(m.user_id, p_now) loop
      i := i + 1;
      if it.kind = 'expense' then n_exp := n_exp + 1;
      elsif it.kind = 'income' then n_inc := n_inc + 1;
      elsif it.kind = 'pension' then n_pen := n_pen + 1;
      else n_set := n_set + 1; end if;
      continue when i > 10;
      v_line := case when it.kind = 'expense'
        then format('%s : %s payés par %s le %s (votre part : %s)', btrim(it.description),
                    private.euros(it.amount_cents), o.display_name, to_char(it.spent_on, 'DD/MM/YYYY'),
                    private.euros(it.my_part))
        when it.kind = 'income'
        then format('%s : %s reçus par %s le %s (votre part : %s)', btrim(it.description),
                    private.euros(it.amount_cents), o.display_name, to_char(it.spent_on, 'DD/MM/YYYY'),
                    private.euros(it.my_part))
        when it.kind = 'pension'
        then format('Pension alimentaire : %s que %s dit vous avoir versés le %s',
                    private.euros(it.amount_cents), o.display_name, to_char(it.spent_on, 'DD/MM/YYYY'))
        else format('Remboursement de %s que %s dit vous avoir versé le %s%s', private.euros(it.amount_cents),
                    o.display_name, to_char(it.spent_on, 'DD/MM/YYYY'),
                    case when btrim(coalesce(it.description, '')) <> '' then ' (' || btrim(it.description) || ')' else '' end)
        end
        || case when it.deadline is null then ''
                else format('. Sans réponse, validé%s d’office le %s', case when it.kind in ('expense', 'pension') then 'e' else '' end,
                            to_char(it.deadline at time zone 'Europe/Paris', 'DD/MM/YYYY')) end;
      v_lh := v_lh || v_li || private.html(v_line) || '</li>';
      v_lt := v_lt || '- ' || v_line || E'\n';
    end loop;
    if i > 10 then
      v_lh := v_lh || v_li || '… et ' || (i - 10) || ' autre(s)</li>';
      v_lt := v_lt || '- … et ' || (i - 10) || E' autre(s)\n';
    end if;
    for it in select * from private.threads_for(m.user_id) loop
      n_thr := n_thr + 1;
      continue when n_thr > 10;
      v_line := format('%s « %s »', case it.kind::text when 'task' then 'Tâche'
                                     when 'agreement' then 'Demande d’accord' else 'Question' end, btrim(it.title));
      v_th := v_th || v_li || private.html(v_line) || '</li>';
      v_tt := v_tt || '- ' || v_line || E'\n';
    end loop;
    if n_thr > 10 then
      v_th := v_th || v_li || '… et ' || (n_thr - 10) || ' autre(s)</li>';
      v_tt := v_tt || '- … et ' || (n_thr - 10) || E' autre(s)\n';
    end if;
    for it in select * from private.custody_for(m.user_id) loop
      n_cus := n_cus + 1;
      continue when n_cus > 10;
      v_line := case when it.kind = 'rhythm' then format('Rythme de garde à partir du %s', to_char(it.start_on, 'DD/MM/YYYY'))
                     when it.kind = 'holidays' then format('Partage des vacances à partir du %s', to_char(it.start_on, 'DD/MM/YYYY'))
                     else format('Changement du %s au %s', to_char(it.start_on, 'DD/MM/YYYY'), to_char(it.end_on, 'DD/MM/YYYY')) end;
      v_ch := v_ch || v_li || private.html(v_line) || '</li>';
      v_ct := v_ct || '- ' || v_line || E'\n';
    end loop;
    if n_cus > 10 then
      v_ch := v_ch || v_li || '… et ' || (n_cus - 10) || ' autre(s)</li>';
      v_ct := v_ct || '- … et ' || (n_cus - 10) || E' autre(s)\n';
    end if;

    v_parts := array[]::text[];
    if n_exp + n_set + n_inc + n_pen > 0 then
      v_parts := v_parts || (concat_ws(' et ',
        case when n_exp > 0 then n_exp || ' dépense' || case when n_exp > 1 then 's' else '' end end,
        case when n_inc > 0 then n_inc || ' revenu' || case when n_inc > 1 then 's' else '' end end,
        case when n_set > 0 then n_set || ' remboursement' || case when n_set > 1 then 's' else '' end end,
        case when n_pen > 0 then n_pen || ' versement' || case when n_pen > 1 then 's' else '' end || ' de pension' end)
        || ' à valider');
    end if;
    if n_thr > 0 then
      v_parts := v_parts || (n_thr || ' question' || case when n_thr > 1 then 's' else '' end
        || ' en attente de votre réponse');
    end if;
    if n_cus > 0 then
      v_parts := v_parts || (n_cus || ' demande' || case when n_cus > 1 then 's' else '' end || ' de garde');
    end if;

    user_id := m.user_id;
    email := m.email;
    name := m.display_name;
    items := n_exp + n_set + n_inc + n_pen;
    threads := n_thr + n_cus;
    subject := 'Les Bons Comptes : ' || array_to_string(v_parts, ', ');
    html := '<!doctype html><html lang="fr"><head><meta charset="utf-8">'
      || '<meta name="viewport" content="width=device-width, initial-scale=1">'
      || '<meta name="color-scheme" content="light"><meta name="supported-color-schemes" content="light">'
      || '<title>' || private.html(subject) || '</title></head>'
      || '<body style="margin:0;padding:0;background:#faf7f1">'
      || '<div style="display:none;max-height:0;overflow:hidden">' || private.html(array_to_string(v_parts, ', ')) || '</div>'
      || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#faf7f1">'
      || '<tr><td align="center" style="padding:32px 16px">'
      || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">'
      -- En-tête : le logo (servi par l'application publiée) et le nom.
      || '<tr><td style="padding:0 4px 16px"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
      || '<td style="padding-right:12px;vertical-align:middle"><img src="' || private.html(rtrim(s.app_url, '/') || '/icons/icon-192.png')
      || '" width="52" height="52" alt="" style="display:block;border:0;border-radius:12px"></td>'
      || '<td style="vertical-align:middle;font-family:' || v_round || ';font-size:20px;font-weight:700;color:#1f2a30">Les Bons Comptes</td>'
      || '</tr></table></td></tr>'
      -- Carte : un liseré aux couleurs des deux parents, puis le contenu.
      || '<tr><td style="background:#ffffff;border:1px solid #e8e2d6;border-radius:22px;overflow:hidden">'
      || '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>'
      || '<td width="50%" height="6" style="background:#13777a;font-size:0;line-height:0">&nbsp;</td>'
      || '<td width="50%" height="6" style="background:#e2a21f;font-size:0;line-height:0">&nbsp;</td>'
      || '</tr></table>'
      || '<div style="padding:28px 28px 32px;font-family:' || v_font || ';font-size:16px;line-height:1.5;color:#1f2a30">'
      || '<h1 style="margin:0 0 16px;font-family:' || v_round || ';font-size:22px;line-height:1.3;color:#1f2a30">Bonjour ' || private.html(m.display_name) || ',</h1>'
      || case when v_lh = '' then '' else
           v_h2 || private.html(o.display_name) || ' attend votre validation :</p>' || v_ul || v_lh || '</ul>' end
      || case when v_th = '' then '' else
           v_h2 || private.html(o.display_name) || ' attend votre réponse :</p>' || v_ul || v_th || '</ul>' end
      || case when v_ch = '' then '' else
           v_h2 || 'Agenda de garde, ' || private.html(o.display_name) || ' attend votre réponse :</p>' || v_ul || v_ch || '</ul>' end
      || '<p style="margin:28px 0 0"><a href="' || private.html(s.app_url) || '" style="display:inline-block;background:#13777a;color:#ffffff;padding:13px 22px;border-radius:14px;text-decoration:none;font-weight:600">Ouvrir Les Bons Comptes</a></p>'
      || '</div></td></tr>'
      || '<tr><td style="padding:16px 4px 0;font-family:' || v_font || ';font-size:13px;line-height:1.5;color:#5d6870">'
      || 'Vous recevez ce rappel au plus tous les 3 jours tant que quelque chose attend votre réponse. '
      || 'Pour ne plus le recevoir : Réglages, « Mon compte », puis « Rappels par e-mail ».</td></tr>'
      || '</table></td></tr></table></body></html>';
    txt := 'Bonjour ' || m.display_name || E',\n\n'
      || case when v_lt = '' then '' else o.display_name || E' attend votre validation :\n' || v_lt || E'\n' end
      || case when v_tt = '' then '' else o.display_name || E' attend votre réponse :\n' || v_tt || E'\n' end
      || case when v_ct = '' then '' else 'Agenda de garde, ' || o.display_name || E' attend votre réponse :\n' || v_ct || E'\n' end
      || 'Ouvrir Les Bons Comptes : ' || s.app_url || E'\n\n'
      || 'Vous recevez ce rappel au plus tous les 3 jours tant que quelque chose attend votre réponse. '
      || 'Pour ne plus le recevoir : Réglages, « Mon compte », puis « Rappels par e-mail ».';
    return next;
  end loop;
end $$;

create or replace function public.admin_custody()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare v jsonb;
begin
  perform private.require_admin();
  with per as (
    select h.id,
           exists (select 1 from public.custody_requests r join public.custody_answers a on a.request_id = r.id and a.decision = 'accepted'
                    where r.household_id = h.id and r.kind = 'rhythm') as active,
           exists (select 1 from public.custody_requests r join public.custody_answers a on a.request_id = r.id and a.decision = 'accepted'
                    where r.household_id = h.id and r.kind = 'holidays') as holidays,
           (select count(*) from public.custody_requests r where r.household_id = h.id) as requests,
           (select count(*) from public.custody_requests r where r.household_id = h.id
               and not exists (select 1 from public.custody_answers a where a.request_id = r.id)) as pending,
           (select count(*) from private.custody_links l where l.household_id = h.id and l.revoked_at is null) as links,
           (select max(l.last_used_at) from private.custody_links l where l.household_id = h.id) as last_read
      from public.households h
  )
  select jsonb_build_object(
      'active', count(*) filter (where p.active),
      -- Première zone à court de dates : au-delà, le rythme habituel s'applique sans prévenir.
      'holidays_until', (select min(x.last) from (select max(v.back_on) as last from private.school_holidays() v group by v.zone) x),
      'links', coalesce(sum(p.links), 0),
      'read', (select count(*) from private.custody_links l where l.revoked_at is null and l.last_used_at > now() - interval '7 days'),
      'spaces', coalesce(jsonb_object_agg(p.id, jsonb_build_object('active', p.active, 'holidays', p.holidays, 'requests', p.requests, 'pending', p.pending,
        'links', p.links, 'last_read', p.last_read)) filter (where p.requests + p.links > 0), '{}'))
    into v from per p;
  return v;
end $$;

revoke all on function private.school_holidays(), private.holiday_night(uuid, date) from public, anon, authenticated;
revoke all on function public.school_holidays(), public.propose_holidays(text, date, text, text) from public, anon, authenticated;
grant execute on function public.school_holidays(), public.propose_holidays(text, date, text, text) to authenticated;
-- <<< vacances

-- >>> calendriers (section autonome, livrée par supabase/migrations/028_calendrier_par_parent.sql)
-- ---------------------------------------------------------------------
-- 33. Agenda de garde : un calendrier abonné par parent
--  Un calendrier abonné n'a qu'une couleur : pour en voir deux, il en faut
--  deux. Le flux dit donc de quel parent (1 ou 2) est chaque séjour, car
--  deux prénoms peuvent être identiques. La fonction serveur « agenda »
--  fait le tri ; le lien et ce qu'il laisse voir ne changent pas.
-- ---------------------------------------------------------------------

-- Ce que voit un calendrier abonné : trois mois en arrière, un an en avant.
-- null : lien inconnu ou coupé. Réservé à la fonction serveur « agenda ».
create or replace function public.custody_feed(p_token text)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  l private.custody_links;
  v_month date := date_trunc('month', now() at time zone 'Europe/Paris')::date;
begin
  select * into l from private.custody_links x
   where x.token_hash = sha256(convert_to(coalesce(p_token, ''), 'UTF8')) and x.revoked_at is null;
  if not found then return null; end if;
  -- Une écriture par heure au plus : certains calendriers reviennent souvent.
  update private.custody_links x set last_used_at = now()
   where x.id = l.id and (x.last_used_at is null or x.last_used_at < now() - interval '1 hour');
  return jsonb_build_object(
    'space', left(md5(l.household_id::text), 16),
    'version', (select coalesce(max(a.seq), 0) from public.custody_answers a where a.household_id = l.household_id),
    'updated_at', coalesce((select max(a.created_at) from public.custody_answers a where a.household_id = l.household_id), l.created_at),
    'parents', (select jsonb_object_agg(m.slot, m.display_name) from public.members m where m.household_id = l.household_id),
    'stays', (select coalesce(jsonb_agg(jsonb_build_object('slot', m.slot, 'who', m.display_name,
        'start_on', s.start_on, 'start_time', to_char(s.start_time, 'HH24:MI'), 'end_on', s.end_on, 'end_time', to_char(s.end_time, 'HH24:MI')) order by s.start_on), '[]')
      from private.custody_stays(l.household_id, (v_month - interval '3 months')::date, (v_month + interval '13 months')::date) s
      join public.members m on m.household_id = l.household_id and m.slot = s.slot));
end $$;

revoke all on function public.custody_feed(text) from public, anon, authenticated;
grant execute on function public.custody_feed(text) to service_role;
-- <<< calendriers

-- >>> liens (section autonome, livrée par supabase/migrations/029_liens_reaffichables.sql)
-- ---------------------------------------------------------------------
-- 34. Agenda de garde : retrouver ses liens d'abonnement
--  - Le secret d'un lien est gardé, pour que son auteur puisse le revoir.
--    Qui lit la base y voit déjà l'agenda : l'empreinte seule ne protégeait
--    rien de plus. Un lien coupé perd son secret.
--  - L'autre parent sait qu'un lien existe, qui l'a créé et quand. Il ne voit
--    ni son nom, ni son usage, ni le lien lui-même.
--  - Les liens créés avant cette migration ne peuvent pas être retrouvés.
-- ---------------------------------------------------------------------

alter table private.custody_links add column token text check (token ~ '^[0-9a-f]{64}$');

-- Créer un lien. Rend son secret.
create or replace function public.create_custody_link(p_label text)
returns text language plpgsql security definer set search_path = ''
as $$
declare
  v_h public.households := private.custody_space();
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  if char_length(btrim(coalesce(p_label, ''))) not between 1 and 40 then
    raise exception 'bad_link_label' using errcode = '22023';
  end if;
  if (select count(*) from private.custody_links l where l.household_id = v_h.id and l.author = auth.uid() and l.revoked_at is null) >= 10 then
    raise exception 'custody_too_many_links' using errcode = '22023';
  end if;
  insert into private.custody_links (household_id, author, label, token_hash, token)
    values (v_h.id, auth.uid(), btrim(p_label), sha256(convert_to(v_token, 'UTF8')), v_token);
  return v_token;
end $$;

-- Couper un de ses liens. Il reste dans la base, sans son secret et sans plus rien ouvrir.
create or replace function public.revoke_custody_link(p_link uuid)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  update private.custody_links l set revoked_at = now(), token = null
   where l.id = p_link and l.author = auth.uid() and l.revoked_at is null;
  if not found then raise exception 'unknown_custody_link' using errcode = '22023'; end if;
end $$;

-- Liens actifs de l'espace. Nom, dernière lecture et secret : seulement pour l'auteur.
drop function public.custody_links();
create or replace function public.custody_links()
returns table (id uuid, author uuid, label text, created_at timestamptz, last_used_at timestamptz, token text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  return query select l.id, l.author, case when l.author = auth.uid() then l.label end, l.created_at,
         case when l.author = auth.uid() then l.last_used_at end, case when l.author = auth.uid() then l.token end
    from private.custody_links l join public.members m on m.household_id = l.household_id and m.user_id = auth.uid()
   where l.revoked_at is null order by l.created_at;
end $$;

revoke all on function public.create_custody_link(text), public.revoke_custody_link(uuid), public.custody_links() from public, anon, authenticated;
grant execute on function public.create_custody_link(text), public.revoke_custody_link(uuid), public.custody_links() to authenticated;
-- <<< liens

commit;
