-- =====================================================================
--  Migration 007 : e-mails de rappel aux couleurs de l'application.
--  Même contenu qu'avant, mis en page avec la palette de styles.css et le
--  logo (icons/icon-192.png, servi par l'application publiée à app_url).
--  Pour une installation EXISTANTE (migration 006 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 007, une base existante est identique à schema.sql.
-- =====================================================================

begin;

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
      v_line := format('%s « %s »', case when it.kind = 'task' then 'Tâche' else 'Question' end, btrim(it.title));
      v_th := v_th || v_li || private.html(v_line) || '</li>';
      v_tt := v_tt || '- ' || v_line || E'\n';
    end loop;
    if n_thr > 10 then
      v_th := v_th || v_li || '… et ' || (n_thr - 10) || ' autre(s)</li>';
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
      || 'Pour ne plus le recevoir : Réglages, puis « Rappels par e-mail ».</td></tr>'
      || '</table></td></tr></table></body></html>';
    txt := 'Bonjour ' || m.display_name || E',\n\n'
      || case when v_lt = '' then '' else o.display_name || E' attend votre validation :\n' || v_lt || E'\n' end
      || case when v_tt = '' then '' else o.display_name || E' attend votre réponse :\n' || v_tt || E'\n' end
      || 'Ouvrir Les Bons Comptes : ' || s.app_url || E'\n\n'
      || 'Vous recevez ce rappel au plus tous les 3 jours tant que quelque chose attend votre réponse. '
      || 'Pour ne plus le recevoir : Réglages, puis « Rappels par e-mail ».';
    return next;
  end loop;
end $$;

commit;
