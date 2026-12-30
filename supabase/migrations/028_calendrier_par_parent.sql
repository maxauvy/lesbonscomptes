-- =====================================================================
--  Migration 028 : un calendrier abonné par parent, donc une couleur chacun.
--  Les liens déjà créés continuent de fonctionner.
--  Pour une installation EXISTANTE (migration 027 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run, puis déployer
--  la fonction serveur « agenda ». Une nouvelle installation n'en a pas
--  besoin : schema.sql l'inclut. npm test vérifie qu'après 003 à 028, une
--  base existante est identique à schema.sql.
-- =====================================================================

begin;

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

commit;
