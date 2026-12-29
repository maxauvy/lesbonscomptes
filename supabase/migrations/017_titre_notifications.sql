-- =====================================================================
--  Migration 017 : un titre utile pour les notifications (« À valider »…),
--  à la place du nom de l'application, que le téléphone affiche déjà.
--  Pour une installation EXISTANTE (migration 016 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 017, une base existante est identique à schema.sql.
-- =====================================================================

begin;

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

commit;
