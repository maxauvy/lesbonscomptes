-- =====================================================================
--  Migration 026 : l'agenda de garde dans un calendrier.
--  Liens d'abonnement en lecture seule (iCalendar), que chaque parent crée
--  et coupe, et comptages pour l'espace administrateur.
--  Déployer D'ABORD la fonction serveur « agenda » (README, « Le lien vers un
--  calendrier ») : l'application propose les liens dès que ce fichier est passé.
--  Pour une installation EXISTANTE (migration 025 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 026, une base existante est identique à schema.sql.
-- =====================================================================

begin;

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

commit;
