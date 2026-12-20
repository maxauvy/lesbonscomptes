-- =====================================================================
--  Migration 009 : revenus (allocation CAF…) et mouvements récurrents.
--  - Nouveau type d'écriture « income » : reçu par l'un, partagé comme une
--    dépense mais dans l'autre sens. Clôture et rappels en tiennent compte.
--  - Modèles de dépenses et revenus de chaque mois (table recurrences),
--    proposés à leur auteur par l'application.
--  Pour une installation EXISTANTE (migration 008 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 009, une base existante est identique à schema.sql.
-- =====================================================================

-- Une nouvelle valeur d'énumération ne s'utilise qu'une fois validée :
-- d'où cette première transaction, à part.
begin;
alter type public.entry_kind add value if not exists 'income';
commit;

begin;

alter table public.entries
  add constraint entries_income_ok check (kind <> 'income' or (
        amount_cents between 1 and 100000000
    and spent_on is not null
    and char_length(btrim(coalesce(description, ''))) between 1 and 200
    and char_length(btrim(coalesce(category, ''))) between 1 and 40
    and author_share_pct between 0 and 100));

-- >>> récurrents (section autonome, livrée par supabase/migrations/009_revenus_recurrents.sql)
-- ---------------------------------------------------------------------
-- 14. Mouvements récurrents (dépenses et revenus de chaque mois)
--  Un modèle (cantine, assurance, allocation CAF…) n'est qu'une aide à la
--  saisie : chaque mois, l'application le PROPOSE à son auteur, qui
--  l'enregistre (montant modifiable) ou le saute. Ce qui est enregistré est
--  une écriture ordinaire, que l'autre parent valide. Le modèle ne compte
--  dans aucun solde : seul son auteur le crée et le modifie (l'autre le
--  voit) ; on l'arrête (active = false) sans jamais l'effacer.
--  next_on : prochaine échéance à proposer.
-- ---------------------------------------------------------------------

create table public.recurrences (
  id               uuid primary key default gen_random_uuid(),
  household_id     uuid not null references public.households (id),
  author           uuid not null default auth.uid() references auth.users (id),
  kind             text not null check (kind in ('expense', 'income')),
  amount_cents     integer not null check (amount_cents between 1 and 100000000),
  description      text not null check (char_length(btrim(description)) between 1 and 200),
  category         text not null check (char_length(btrim(category)) between 1 and 40),
  author_share_pct smallint not null check (author_share_pct between 0 and 100),
  day_of_month     smallint not null check (day_of_month between 1 and 28),
  next_on          date not null,
  ends_on          date,
  active           boolean not null default true,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index recurrences_household on public.recurrences (household_id);

-- Une écriture enregistrée depuis un modèle le désigne (gardes : section 4).
alter table public.entries
  add column recurrence_id uuid references public.recurrences (id),
  add constraint entries_recurrence_ok check (recurrence_id is null or kind in ('expense', 'income'));

create or replace function public.recurrences_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if tg_op = 'INSERT' then
    if new.author is distinct from v_uid then
      raise exception 'author_mismatch' using errcode = '42501';
    end if;
    if not exists (select 1 from public.members
                    where household_id = new.household_id and user_id = v_uid) then
      raise exception 'not_a_member' using errcode = '42501';
    end if;
    new.created_at := now();
  else
    -- Seul l'auteur modifie son modèle ; l'espace, l'auteur et le type ne changent pas.
    if old.author <> v_uid then
      raise exception 'only_author_can_edit' using errcode = '42501';
    end if;
    if new.household_id <> old.household_id or new.author <> old.author
       or new.kind <> old.kind or new.created_at <> old.created_at then
      raise exception 'recurrence_fixed_fields' using errcode = '22023';
    end if;
  end if;
  new.updated_at := now();
  return new;
end $$;

create trigger recurrences_guard_ins before insert or update on public.recurrences
  for each row execute function public.recurrences_guard();
create trigger recurrences_no_delete before delete on public.recurrences
  for each row execute function public.forbid_mutation();
create trigger recurrences_no_truncate before truncate on public.recurrences
  for each statement execute function public.forbid_mutation();

alter table public.recurrences enable row level security;
create policy recurrences_select on public.recurrences for select to authenticated
  using (public.is_member(household_id));
create policy recurrences_insert on public.recurrences for insert to authenticated
  with check (public.is_member(household_id) and author = (select auth.uid()));
create policy recurrences_update on public.recurrences for update to authenticated
  using (author = (select auth.uid())) with check (author = (select auth.uid()));
create policy recurrences_aal2   on public.recurrences as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());

revoke all on public.recurrences from public, anon, authenticated;
revoke all on function public.recurrences_guard() from public, anon, authenticated;
grant select, insert, update on public.recurrences to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.recurrences;
  end if;
end $$;
-- <<< récurrents

-- Gardes (section 4) : une écriture faite depuis un modèle désigne un modèle
-- de CE foyer, à soi, du même type.
create or replace function public.entries_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  prev public.entries;
  v_closed date;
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
  --    avec l'acceptation d'une clôture).
  select h.closed_through into v_closed from public.households h
   where h.id = new.household_id for share;
  if v_closed is not null and (
       (new.kind <> 'void' and new.spent_on <= v_closed)
    or (new.supersedes is not null and prev.spent_on <= v_closed)) then
    raise exception 'period_closed' using errcode = '42501';
  end if;
  return new;
end $$;

-- Rappels (section 11) : un revenu attend aussi la validation de l'autre.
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
     and (h.closed_through is null or e.spent_on > h.closed_through)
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
  n_exp integer; n_set integer; n_inc integer; n_thr integer; i integer;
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

    n_exp := 0; n_set := 0; n_inc := 0; n_thr := 0; i := 0;
    v_lh := ''; v_lt := ''; v_th := ''; v_tt := '';
    for it in select * from private.pending_for(m.user_id, p_now) loop
      i := i + 1;
      if it.kind = 'expense' then n_exp := n_exp + 1;
      elsif it.kind = 'income' then n_inc := n_inc + 1;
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
    if n_exp + n_set + n_inc > 0 then
      v_parts := v_parts || (concat_ws(' et ',
        case when n_exp > 0 then n_exp || ' dépense' || case when n_exp > 1 then 's' else '' end end,
        case when n_inc > 0 then n_inc || ' revenu' || case when n_inc > 1 then 's' else '' end end,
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
    items := n_exp + n_set + n_inc;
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

-- Clôture (section 12) : un revenu diminue ce que l'autre doit à celui qui l'a reçu.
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
     where e.household_id = p_h and e.kind <> 'void' and e.spent_on <= p_through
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
