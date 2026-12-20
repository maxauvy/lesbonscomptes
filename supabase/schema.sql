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
  constraint households_auto_accept_ok check ((auto_accept_days is null) = (auto_accept_since is null))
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

create type public.entry_kind as enum ('expense', 'settlement', 'void');

-- Journal en ajout seul.
--  expense    : l'auteur a PAYÉ amount_cents. author_share_pct = part que
--               l'auteur supporte lui-même (le reste est dû par l'autre).
--  settlement : l'auteur a VERSÉ amount_cents à l'autre (remboursement).
--  void       : annule la version désignée par `supersedes`.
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

create type public.thread_kind as enum ('question', 'task');
create type public.thread_post_kind as enum ('reply', 'resolved', 'withdrawn', 'reopened');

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
  constraint threads_due_only_tasks check (kind = 'task' or due_on is null)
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

  if new.kind <> 'reply' then
    -- Règle centrale : seul le parent qui a posé la question en change le statut.
    if t.author <> v_uid then
      raise exception 'only_asker_can_change_status' using errcode = '42501';
    end if;
    select p.kind into v_last from public.thread_posts p
     where p.thread_id = t.id and p.kind <> 'reply'
     order by p.created_at desc, p.id desc limit 1;
    v_open := v_last is null or v_last = 'reopened';
    if new.kind = 'reopened' and v_open then
      raise exception 'thread_not_closed' using errcode = '22023';
    end if;
    if new.kind <> 'reopened' and not v_open then
      raise exception 'thread_already_closed' using errcode = '22023';
    end if;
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

commit;
