-- =====================================================================
--  Migration 003 : le premier parent peut commencer avant que l'autre
--  ait rejoint l'espace.
--   - les écritures et les questions ne sont plus refusées tant que
--     l'espace n'a qu'un membre (elles restent en attente de validation) ;
--   - chaque écriture du premier parent prolonge l'invitation de 7 jours ;
--   - prénom provisoire de l'autre parent (proposé à l'invité, modifiable).
--  Pour une installation EXISTANTE : Supabase > SQL Editor > coller ce
--  fichier > Run. Une nouvelle installation n'en a pas besoin : schema.sql
--  l'inclut. npm test vérifie qu'après cette migration, une base existante
--  a exactement les mêmes fonctions, colonnes et droits que schema.sql.
-- =====================================================================

begin;

alter table public.invitations
  add column partner_name text check (partner_name is null or char_length(btrim(partner_name)) between 1 and 40);

-- Signatures modifiées : on retire les anciennes versions pour éviter deux
-- fonctions homonymes.
drop function public.create_household(text, text, text);
drop function public.renew_invitation(text);
drop function public.my_pending_invitations();

create or replace function public.keep_invitation_alive(h uuid)
returns void language sql security definer set search_path = ''
as $$
  update public.invitations
     set expires_at = greatest(expires_at, now() + interval '7 days')
   where household_id = h and used_at is null;
$$;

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

revoke all on function
  public.keep_invitation_alive(uuid),
  public.create_household(text, text, text, text),
  public.renew_invitation(text, text),
  public.my_pending_invitations()
  from public, anon, authenticated;
grant execute on function
  public.create_household(text, text, text, text),
  public.renew_invitation(text, text),
  public.my_pending_invitations()
  to authenticated;

commit;
