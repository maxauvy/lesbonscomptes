-- =====================================================================
--  Migration 029 : l'auteur d'un lien vers l'agenda peut le réafficher ;
--  l'autre parent sait que le lien existe, sans voir son nom.
--  Les liens déjà créés continuent de fonctionner, sans pouvoir être revus.
--  Pour une installation EXISTANTE (migration 028 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 029, une base existante est identique à schema.sql.
-- =====================================================================

begin;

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
