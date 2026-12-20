-- =====================================================================
--  Migration 005 : rappels par e-mail.
--  Chaque matin, un parent qui a quelque chose à valider ou une question
--  qui attend sa réponse reçoit un e-mail (Brevo), au plus tous les 3 jours,
--  plus un rappel avant chaque validation d'office. Chacun peut les couper.
--  Pour une installation EXISTANTE (migration 004 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier > Run, puis renseigner la
--  configuration (README, « Rappels par e-mail »). Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003, 004 et 005, une base existante est identique à schema.sql.
-- =====================================================================

begin;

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
         case when e.kind = 'expense'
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
     and (h.auto_accept_days is null
          or greatest(e.created_at, h.auto_accept_since) + make_interval(days => h.auto_accept_days) > p_now)
   order by e.spent_on, e.created_at;
$$;

-- Questions et tâches ouvertes dont le dernier geste (question, réponse,
-- réouverture) vient de l'autre parent : c'est à p_user de répondre.
create or replace function private.threads_for(p_user uuid)
returns table (kind public.thread_kind, title text, waiting_since timestamptz)
language sql stable set search_path = ''
as $$
  select t.kind, t.title, greatest(g.created_at, me.joined_at)
    from public.members me
    join public.threads t on t.household_id = me.household_id
    cross join lateral (
      select x.author, x.created_at from (
        select p.author, p.created_at, p.id from public.thread_posts p
         where p.thread_id = t.id and p.kind in ('reply', 'reopened')
        union all
        select t.author, t.created_at, t.id) x
       order by x.created_at desc, x.id desc limit 1) g
   where me.user_id = p_user
     and g.author <> p_user
     and coalesce((select p.kind from public.thread_posts p
                    where p.thread_id = t.id and p.kind <> 'reply'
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
  n_exp integer; n_set integer; n_thr integer; i integer;
  v_line text; v_lh text; v_lt text; v_th text; v_tt text;
  v_parts text[];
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

    n_exp := 0; n_set := 0; n_thr := 0; i := 0;
    v_lh := ''; v_lt := ''; v_th := ''; v_tt := '';
    for it in select * from private.pending_for(m.user_id, p_now) loop
      i := i + 1;
      if it.kind = 'expense' then n_exp := n_exp + 1; else n_set := n_set + 1; end if;
      continue when i > 10;
      v_line := case when it.kind = 'expense'
        then format('%s : %s payés par %s le %s (votre part : %s)', btrim(it.description),
                    private.euros(it.amount_cents), o.display_name, to_char(it.spent_on, 'DD/MM/YYYY'),
                    private.euros(it.my_part))
        else format('Remboursement de %s que %s dit vous avoir versé le %s%s', private.euros(it.amount_cents),
                    o.display_name, to_char(it.spent_on, 'DD/MM/YYYY'),
                    case when btrim(coalesce(it.description, '')) <> '' then ' (' || btrim(it.description) || ')' else '' end)
        end
        || case when it.deadline is null then ''
                else format('. Sans réponse, validé%s d’office le %s', case when it.kind = 'expense' then 'e' else '' end,
                            to_char(it.deadline at time zone 'Europe/Paris', 'DD/MM/YYYY')) end;
      v_lh := v_lh || '<li style="margin:0 0 8px">' || private.html(v_line) || '</li>';
      v_lt := v_lt || '- ' || v_line || E'\n';
    end loop;
    if i > 10 then
      v_lh := v_lh || '<li style="margin:0 0 8px">… et ' || (i - 10) || ' autre(s)</li>';
      v_lt := v_lt || '- … et ' || (i - 10) || E' autre(s)\n';
    end if;
    for it in select * from private.threads_for(m.user_id) loop
      n_thr := n_thr + 1;
      continue when n_thr > 10;
      v_line := format('%s « %s »', case when it.kind = 'task' then 'Tâche' else 'Question' end, btrim(it.title));
      v_th := v_th || '<li style="margin:0 0 8px">' || private.html(v_line) || '</li>';
      v_tt := v_tt || '- ' || v_line || E'\n';
    end loop;
    if n_thr > 10 then
      v_th := v_th || '<li style="margin:0 0 8px">… et ' || (n_thr - 10) || ' autre(s)</li>';
      v_tt := v_tt || '- … et ' || (n_thr - 10) || E' autre(s)\n';
    end if;

    v_parts := array[]::text[];
    if n_exp + n_set > 0 then
      v_parts := v_parts || (concat_ws(' et ',
        case when n_exp > 0 then n_exp || ' dépense' || case when n_exp > 1 then 's' else '' end end,
        case when n_set > 0 then n_set || ' remboursement' || case when n_set > 1 then 's' else '' end end)
        || ' à valider');
    end if;
    if n_thr > 0 then
      v_parts := v_parts || (n_thr || ' question' || case when n_thr > 1 then 's' else '' end
        || ' en attente de votre réponse');
    end if;

    user_id := m.user_id;
    email := m.email;
    name := m.display_name;
    items := n_exp + n_set;
    threads := n_thr;
    subject := 'Les Bons Comptes : ' || array_to_string(v_parts, ', ');
    html := '<!doctype html><html lang="fr"><body style="margin:0;padding:0;background:#faf7f1">'
      || '<div style="max-width:560px;margin:0 auto;padding:24px;font-family:-apple-system,BlinkMacSystemFont,''Segoe UI'',Roboto,Helvetica,Arial,sans-serif;font-size:16px;line-height:1.5;color:#1f2a2b">'
      || '<p style="margin:0 0 20px;font-size:18px;font-weight:700;color:#13777a">Les Bons Comptes</p>'
      || '<p style="margin:0 0 16px">Bonjour ' || private.html(m.display_name) || ',</p>'
      || case when v_lh = '' then '' else
           '<p style="margin:0 0 8px">' || private.html(o.display_name) || ' attend votre validation :</p>'
           || '<ul style="margin:0 0 16px;padding-left:20px">' || v_lh || '</ul>' end
      || case when v_th = '' then '' else
           '<p style="margin:0 0 8px">' || private.html(o.display_name) || ' attend votre réponse :</p>'
           || '<ul style="margin:0 0 16px;padding-left:20px">' || v_th || '</ul>' end
      || '<p style="margin:24px 0"><a href="' || private.html(s.app_url) || '" style="display:inline-block;background:#13777a;color:#ffffff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">Ouvrir Les Bons Comptes</a></p>'
      || '<p style="margin:0;font-size:13px;color:#5b6566">Vous recevez ce rappel au plus tous les 3 jours tant que quelque chose attend votre réponse. '
      || 'Pour ne plus le recevoir : Réglages, puis « Rappels par e-mail ».</p>'
      || '</div></body></html>';
    txt := 'Bonjour ' || m.display_name || E',\n\n'
      || case when v_lt = '' then '' else o.display_name || E' attend votre validation :\n' || v_lt || E'\n' end
      || case when v_tt = '' then '' else o.display_name || E' attend votre réponse :\n' || v_tt || E'\n' end
      || 'Ouvrir Les Bons Comptes : ' || s.app_url || E'\n\n'
      || 'Vous recevez ce rappel au plus tous les 3 jours tant que quelque chose attend votre réponse. '
      || 'Pour ne plus le recevoir : Réglages, puis « Rappels par e-mail ».';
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

commit;
