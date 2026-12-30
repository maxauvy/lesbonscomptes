-- =====================================================================
--  Migration 027 : partage des vacances scolaires dans l'agenda de garde.
--  L'un propose (moitiés, période entière, quinzaines, ou rythme habituel),
--  l'autre accepte. Dates officielles des zones A, B, C et de la Corse.
--  Pour une installation EXISTANTE (migration 026 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 027, une base existante est identique à schema.sql.
-- =====================================================================

begin;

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

commit;
