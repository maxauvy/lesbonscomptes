-- =====================================================================
--  Migration 018 : l'invitation part toute seule par e-mail, et le premier
--  parent reçoit une notification quand l'autre rejoint l'espace.
--  L'envoi utilise la configuration des rappels (README, étape 6).
--  Pour une installation EXISTANTE (migration 017 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 018, une base existante est identique à schema.sql.
-- =====================================================================

begin;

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

commit;
