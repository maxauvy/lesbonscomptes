-- =====================================================================
--  Migration 012 : accord avant de dépenser.
--  Un parent demande l'accord de l'autre avant une dépense exceptionnelle
--  (montant prévu, partage) ; seul l'autre répond (d'accord / pas d'accord,
--  avec une raison). Les dépenses réelles, une ou plusieurs, s'y rattachent
--  ensuite et se valident comme les autres.
--  Pour une installation EXISTANTE (migration 011 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 012, une base existante est identique à schema.sql.
-- =====================================================================

-- Une nouvelle valeur d'énumération ne s'utilise qu'une fois validée :
-- d'où cette première transaction, à part.
begin;
alter type public.thread_kind add value if not exists 'agreement';
alter type public.thread_post_kind add value if not exists 'approved';
alter type public.thread_post_kind add value if not exists 'declined';
commit;

begin;

-- Une demande d'accord peut, comme une tâche, avoir une date (réponse souhaitée avant le…).
alter table public.threads drop constraint threads_due_only_tasks;
alter table public.threads add constraint threads_due_only_tasks check (kind in ('task', 'agreement') or due_on is null);

-- >>> accords (section autonome, livrée par supabase/migrations/012_accords.sql)
-- ---------------------------------------------------------------------
-- 17. Accord avant de dépenser
--  Une demande d'accord est un fil (threads.kind = 'agreement') avec un
--  montant prévu et la part de son auteur. SEUL l'autre parent répond :
--  « D'accord » (post 'approved', le fil reste ouvert) ou « Pas d'accord »
--  (post 'declined', avec une raison, qui ferme le fil). Contrôles dans
--  thread_posts_guard. Les dépenses réelles s'y rattachent ensuite
--  (entries.agreement_id, contrôle dans entries_guard), une ou plusieurs,
--  et se valident comme toute dépense : l'accord ne compte dans aucun solde.
--  L'auteur le marque « terminé » (resolved) ou l'annule (withdrawn).
-- ---------------------------------------------------------------------

alter table public.threads
  add column amount_cents integer,
  add column author_share_pct smallint,
  add constraint threads_agreement_ok check (kind <> 'agreement' or (
        coalesce(amount_cents, 0) between 1 and 100000000
    and coalesce(author_share_pct, -1) between 0 and 100
    and entry_id is null)),
  add constraint threads_amount_only_agreements check (
    kind = 'agreement' or (amount_cents is null and author_share_pct is null));

alter table public.thread_posts
  add constraint thread_posts_decline_needs_body check (
    kind <> 'declined' or char_length(btrim(coalesce(body, ''))) > 0);

alter table public.entries
  add column agreement_id uuid references public.threads (id),
  add constraint entries_agreement_ok check (agreement_id is null or kind = 'expense');
-- <<< accords

-- Réponse à une demande d'accord : seul l'autre parent, une fois.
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

  if new.kind = 'reply' then return new; end if;
  -- Statut : dernier changement, hors accord donné (qui laisse le fil ouvert).
  select p.kind into v_last from public.thread_posts p
   where p.thread_id = t.id and p.kind not in ('reply', 'approved')
   order by p.created_at desc, p.id desc limit 1;
  v_open := v_last is null or v_last = 'reopened';
  -- Demande d'accord (section 17) : seul L'AUTRE parent répond, une fois,
  -- tant qu'elle est ouverte. « Pas d'accord » la ferme.
  if new.kind in ('approved', 'declined') then
    if t.kind <> 'agreement' then
      raise exception 'not_an_agreement' using errcode = '22023';
    end if;
    if t.author = v_uid then
      raise exception 'cannot_answer_own_request' using errcode = '42501';
    end if;
    if exists (select 1 from public.thread_posts p
                where p.thread_id = t.id and p.kind in ('approved', 'declined')) then
      raise exception 'agreement_already_answered' using errcode = '22023';
    end if;
    if not v_open then
      raise exception 'thread_already_closed' using errcode = '22023';
    end if;
    return new;
  end if;
  -- Règle centrale : seul le parent qui a posé la question en change le statut.
  if t.author <> v_uid then
    raise exception 'only_asker_can_change_status' using errcode = '42501';
  end if;
  if t.kind = 'agreement' then
    -- « Terminé » : seulement un accord donné. Un refus ne se rouvre pas :
    -- on refait une demande.
    if new.kind = 'resolved' and not exists (
         select 1 from public.thread_posts p where p.thread_id = t.id and p.kind = 'approved') then
      raise exception 'agreement_not_approved' using errcode = '22023';
    end if;
    if new.kind = 'reopened' and v_last = 'declined' then
      raise exception 'agreement_declined' using errcode = '22023';
    end if;
  end if;
  if new.kind = 'reopened' and v_open then
    raise exception 'thread_not_closed' using errcode = '22023';
  end if;
  if new.kind <> 'reopened' and not v_open then
    raise exception 'thread_already_closed' using errcode = '22023';
  end if;
  return new;
end $$;

-- Rappels : un accord donné n'attend la réponse de personne.
create or replace function private.threads_for(p_user uuid)
returns table (kind public.thread_kind, title text, waiting_since timestamptz)
language sql stable set search_path = ''
as $$
  select t.kind, t.title, greatest(g.created_at, me.joined_at)
    from public.members me
    join public.threads t on t.household_id = me.household_id
    cross join lateral (
      select x.author, x.created_at, x.kind from (
        select p.author, p.created_at, p.id, p.kind::text as kind from public.thread_posts p
         where p.thread_id = t.id
           and (p.kind::text in ('reply', 'approved')
                or (p.kind::text = 'reopened' and not exists (     -- rouvrir un accord donné ne demande rien
                      select 1 from public.thread_posts a where a.thread_id = t.id and a.kind::text = 'approved')))
        union all
        select t.author, t.created_at, t.id, null) x
       order by x.created_at desc, x.id desc limit 1) g
   where me.user_id = p_user
     and g.author <> p_user
     and g.kind is distinct from 'approved'
     and coalesce((select p.kind::text from public.thread_posts p
                    where p.thread_id = t.id and p.kind::text not in ('reply', 'approved')
                    order by p.created_at desc, p.id desc limit 1), 'reopened') = 'reopened'
   order by g.created_at;
$$;

-- Rappels : libellé « Demande d’accord ».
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
  n_exp integer; n_set integer; n_inc integer; n_pen integer; n_thr integer; i integer;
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

    n_exp := 0; n_set := 0; n_inc := 0; n_pen := 0; n_thr := 0; i := 0;
    v_lh := ''; v_lt := ''; v_th := ''; v_tt := '';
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

    user_id := m.user_id;
    email := m.email;
    name := m.display_name;
    items := n_exp + n_set + n_inc + n_pen;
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

-- Garde : une dépense ne se rattache qu'à un accord donné, de ce foyer.
create or replace function public.entries_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  prev public.entries;
  v_closed date;
  v_terms record;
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

  -- 3 bis) Mouvement récurrent : un modèle de CE foyer, à soi, du même type.
  if new.recurrence_id is not null and not exists (
       select 1 from public.recurrences r
        where r.id = new.recurrence_id and r.household_id = new.household_id
          and r.author = v_uid and r.kind = new.kind::text) then
    raise exception 'bad_recurrence' using errcode = '22023';
  end if;

  -- 3 quater) Remboursement par un tiers (mutuelle, CAF…) : un revenu
  --          rattaché à une dépense de CE foyer (section 16).
  if new.refund_of is not null and not exists (
       select 1 from public.entries x
        where x.id = new.refund_of and x.household_id = new.household_id and x.kind = 'expense') then
    raise exception 'bad_refund' using errcode = '22023';
  end if;

  -- 3 quinquies) Accord avant de dépenser : une dépense rattachée à une
  --             demande d'accord de CE foyer, que l'autre parent a acceptée
  --             (section 17). Plusieurs dépenses par accord.
  if new.agreement_id is not null and not exists (
       select 1 from public.threads t
        where t.id = new.agreement_id and t.household_id = new.household_id
          and t.kind = 'agreement'
          and exists (select 1 from public.thread_posts p
                       where p.thread_id = t.id and p.kind = 'approved')) then
    raise exception 'bad_agreement' using errcode = '22023';
  end if;

  -- 3 ter) Pension : seul le parent qui la verse, selon les modalités
  --        acceptées par les deux pour ce mois-là.
  if new.kind = 'pension' then
    select t.* into v_terms from private.pension_terms_at(new.household_id, new.pension_month) t;
    if not found or v_terms.amount_cents = 0 then
      raise exception 'no_pension' using errcode = '22023';
    end if;
    if v_terms.payer <> v_uid then
      raise exception 'not_the_payer' using errcode = '42501';
    end if;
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

  -- 5) Clôture : rien ne s'ajoute, ne se corrige ni ne s'annule dans une
  --    période arrêtée d'un commun accord (verrou partagé : pas de course
  --    avec l'acceptation d'une clôture). La pension n'est pas concernée :
  --    elle vit à part du solde des frais (section 15).
  select h.closed_through into v_closed from public.households h
   where h.id = new.household_id for share;
  if v_closed is not null and new.kind <> 'pension' and prev.kind is distinct from 'pension' and (
       (new.kind <> 'void' and new.spent_on <= v_closed)
    or (new.supersedes is not null and prev.spent_on <= v_closed)) then
    raise exception 'period_closed' using errcode = '42501';
  end if;
  return new;
end $$;

commit;
