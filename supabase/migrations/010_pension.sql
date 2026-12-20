-- =====================================================================
--  Migration 010 : pension alimentaire, à part du solde des frais.
--  - Modalités (qui verse, combien, depuis quand, avant quel jour)
--    proposées par l'un, acceptées par l'autre (table pension_terms).
--  - Nouveau type d'écriture « pension » : versement d'un mois, saisi par
--    le parent qui verse, réception confirmée par l'autre. Ni dans le solde
--    des frais, ni dans la clôture.
--  Pour une installation EXISTANTE (migration 009 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 010, une base existante est identique à schema.sql.
-- =====================================================================

-- Une nouvelle valeur d'énumération ne s'utilise qu'une fois validée :
-- d'où cette première transaction, à part.
begin;
alter type public.entry_kind add value if not exists 'pension';
commit;

begin;

-- >>> pension (section autonome, livrée par supabase/migrations/010_pension.sql)
-- ---------------------------------------------------------------------
-- 15. Pension alimentaire : à part du solde des frais
--  Modalités (qui verse, combien, à partir de quel mois, avant quel jour) :
--  l'un propose, L'AUTRE accepte (comme la clôture). Chaque accord est
--  ajouté à pension_terms (ajout seul) : on garde l'historique, et le
--  montant dû pour un mois est celui de l'accord en vigueur ce mois-là.
--  Montant 0 = plus de pension à partir de ce mois.
--  Versement : écriture « pension » saisie par le seul parent qui verse,
--  pour un mois donné ; l'autre en confirme la réception. Plusieurs
--  versements possibles pour un même mois (paiement en plusieurs fois).
--  Jamais dans le solde des frais ni dans la clôture.
-- ---------------------------------------------------------------------

alter table public.entries
  add column pension_month date,
  add constraint entries_pension_ok check (kind <> 'pension' or (
        amount_cents between 1 and 100000000
    and spent_on is not null
    and pension_month is not null
    and category is null and author_share_pct is null
    and char_length(coalesce(description, '')) <= 200)),
  add constraint entries_pension_month_ok check (
    pension_month is null or (kind = 'pension' and extract(day from pension_month) = 1));

alter table public.households
  add column pension_proposed_by      uuid references auth.users (id),
  add column pension_proposed_payer   uuid references auth.users (id),
  add column pension_proposed_amount  integer,
  add column pension_proposed_from    date,
  add column pension_proposed_due_day smallint,
  add constraint households_pension_proposal_ok check (
        (pension_proposed_by is null) = (pension_proposed_payer is null)
    and (pension_proposed_by is null) = (pension_proposed_amount is null)
    and (pension_proposed_by is null) = (pension_proposed_from is null)
    and (pension_proposed_by is null) = (pension_proposed_due_day is null));

create table public.pension_terms (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id),
  payer         uuid not null references auth.users (id),
  amount_cents  integer not null check (amount_cents between 0 and 100000000),
  from_month    date not null check (extract(day from from_month) = 1),
  due_day       smallint not null check (due_day between 1 and 28),
  proposed_by   uuid not null references auth.users (id),
  accepted_by   uuid not null references auth.users (id),
  created_at    timestamptz not null default now()
);
create index pension_terms_household on public.pension_terms (household_id, from_month);

create trigger pension_terms_no_mutation before update or delete on public.pension_terms
  for each row execute function public.forbid_mutation();
create trigger pension_terms_no_truncate before truncate on public.pension_terms
  for each statement execute function public.forbid_mutation();

-- Accord en vigueur pour un mois : le plus récent parmi ceux qui commencent
-- au plus tard ce mois-là.
create or replace function private.pension_terms_at(p_h uuid, p_month date)
returns setof public.pension_terms
language sql stable set search_path = ''
as $$
  select * from public.pension_terms
   where household_id = p_h and from_month <= p_month
   order by from_month desc, created_at desc, id desc
   limit 1;
$$;

-- Proposer des modalités. Une nouvelle proposition remplace celle en cours.
create or replace function public.propose_pension(p_payer uuid, p_amount integer, p_from date, p_due_day integer)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_h public.households;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  select h.* into v_h from public.households h
    join public.members m on m.household_id = h.id and m.user_id = v_uid
   for update of h;
  if not found then raise exception 'not_a_member' using errcode = '42501'; end if;
  if (select count(*) from public.members where household_id = v_h.id) <> 2 then
    raise exception 'partner_missing' using errcode = '42501';
  end if;
  if not exists (select 1 from public.members where household_id = v_h.id and user_id = p_payer) then
    raise exception 'bad_payer' using errcode = '22023';
  end if;
  if p_amount is null or p_amount not between 0 and 100000000
     or p_from is null or extract(day from p_from) <> 1
     or p_due_day is null or p_due_day not between 1 and 28 then
    raise exception 'bad_pension' using errcode = '22023';
  end if;
  update public.households
     set pension_proposed_by = v_uid, pension_proposed_payer = p_payer, pension_proposed_amount = p_amount,
         pension_proposed_from = p_from, pension_proposed_due_day = p_due_day
   where id = v_h.id;
end $$;

-- Répondre : accepter (uniquement l'AUTRE parent) ou refuser ; celui qui a
-- proposé peut retirer sa proposition.
create or replace function public.answer_pension(p_accept boolean)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_h public.households;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if not public.aal2() then raise exception 'mfa_required' using errcode = '42501'; end if;
  select h.* into v_h from public.households h
    join public.members m on m.household_id = h.id and m.user_id = v_uid
   for update of h;
  if not found then raise exception 'not_a_member' using errcode = '42501'; end if;
  if v_h.pension_proposed_by is null then raise exception 'no_proposal' using errcode = '22023'; end if;
  if p_accept then
    if v_h.pension_proposed_by = v_uid then
      raise exception 'cannot_accept_own_proposal' using errcode = '42501';
    end if;
    insert into public.pension_terms (household_id, payer, amount_cents, from_month, due_day, proposed_by, accepted_by)
      values (v_h.id, v_h.pension_proposed_payer, v_h.pension_proposed_amount, v_h.pension_proposed_from,
              v_h.pension_proposed_due_day, v_h.pension_proposed_by, v_uid);
  end if;
  update public.households
     set pension_proposed_by = null, pension_proposed_payer = null, pension_proposed_amount = null,
         pension_proposed_from = null, pension_proposed_due_day = null
   where id = v_h.id;
end $$;

alter table public.pension_terms enable row level security;
create policy pension_terms_select on public.pension_terms for select to authenticated
  using (public.is_member(household_id));
create policy pension_terms_aal2   on public.pension_terms as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());

revoke all on public.pension_terms from public, anon, authenticated;
revoke all on function private.pension_terms_at(uuid, date) from public, anon, authenticated;
revoke all on function public.propose_pension(uuid, integer, date, integer), public.answer_pension(boolean) from public, anon, authenticated;
grant select on public.pension_terms to authenticated;
grant execute on function public.propose_pension(uuid, integer, date, integer), public.answer_pension(boolean) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.pension_terms;
  end if;
end $$;
-- <<< pension

-- Gardes, rappels et clôture : la pension (contrôle du parent qui verse,
-- hors clôture, texte des rappels, hors solde).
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

create or replace function public.reviews_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  e public.entries;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if new.reviewer is distinct from v_uid then
    raise exception 'reviewer_mismatch' using errcode = '42501';
  end if;
  select * into e from public.entries where id = new.entry_id;
  if not found then raise exception 'unknown_entry' using errcode = '22023'; end if;
  if not exists (select 1 from public.members
                  where household_id = e.household_id and user_id = v_uid) then
    raise exception 'not_a_member' using errcode = '42501';
  end if;
  -- Règle centrale : on ne valide JAMAIS sa propre écriture.
  if e.author = v_uid then raise exception 'cannot_review_own_entry' using errcode = '42501'; end if;
  if e.kind = 'void' then raise exception 'cannot_review_void' using errcode = '22023'; end if;
  if exists (select 1 from public.entries n where n.supersedes = e.id) then
    raise exception 'entry_superseded' using errcode = '22023';
  end if;
  -- Clôture : une période arrêtée d'un commun accord ne se rediscute plus
  -- (sauf la pension, à part du solde des frais).
  if e.kind <> 'pension' and e.spent_on <= (select h.closed_through from public.households h
                     where h.id = e.household_id for share) then
    raise exception 'period_closed' using errcode = '42501';
  end if;
  new.household_id := e.household_id;            -- dérivé, jamais pris du client
  new.created_at := now();
  return new;
end $$;

create or replace function private.pending_for(p_user uuid, p_now timestamptz)
returns table (kind public.entry_kind, amount_cents integer, spent_on date, description text,
               my_part integer, waiting_since timestamptz, deadline timestamptz)
language sql stable set search_path = ''
as $$
  select e.kind, e.amount_cents, e.spent_on, e.description,
         case when e.kind in ('expense', 'income')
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
     and (h.closed_through is null or e.spent_on > h.closed_through or e.kind = 'pension')
     and (h.auto_accept_days is null
          or greatest(e.created_at, h.auto_accept_since) + make_interval(days => h.auto_accept_days) > p_now)
   order by e.spent_on, e.created_at;
$$;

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
      v_line := format('%s « %s »', case when it.kind = 'task' then 'Tâche' else 'Question' end, btrim(it.title));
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

create or replace function private.closure_totals(p_h uuid, p_through date)
returns table (pending integer, contested integer, net bigint)
language sql stable set search_path = ''
as $$
  with cur as (
    select e.kind, e.amount_cents, e.author_share_pct, e.spent_on, e.created_at, m.slot,
           (select r.decision from public.reviews r where r.entry_id = e.id
             order by r.created_at desc, r.id desc limit 1) as last
      from public.entries e
      join public.members m on m.household_id = e.household_id and m.user_id = e.author
     where e.household_id = p_h and e.kind not in ('void', 'pension') and e.spent_on <= p_through
       and not exists (select 1 from public.entries n where n.supersedes = e.id)
  ), st as (
    select cur.*,
           case when cur.last is not null then cur.last::text
                when h.closed_through is not null and cur.spent_on <= h.closed_through then 'accepted'
                when h.auto_accept_days is not null
                 and greatest(cur.created_at, h.auto_accept_since) + make_interval(days => h.auto_accept_days) <= now()
                  then 'accepted'
                else 'pending' end as status
      from cur cross join public.households h
     where h.id = p_h
  )
  select (count(*) filter (where status = 'pending'))::integer,
         (count(*) filter (where status = 'contested'))::integer,
         coalesce(sum(case when status = 'accepted' then
           (case when slot = 1 then 1 else -1 end)
           * (case when kind = 'expense' then round(amount_cents * (100 - author_share_pct) / 100.0)
                   when kind = 'income' then -round(amount_cents * (100 - author_share_pct) / 100.0)
                   else amount_cents end) end), 0)::bigint
    from st;
$$;

commit;
