-- =====================================================================
--  Migration 025 : agenda de garde.
--  Un rythme (cycle de 1 à 4 semaines, heure de relais) et des changements
--  ponctuels, avec ou sans échange. L'un demande, l'autre accepte ou refuse
--  en disant pourquoi ; tout est gardé, y compris les refus.
--  Rappels par e-mail, notifications et effacement d'un espace en tiennent
--  compte.
--  Pour une installation EXISTANTE (migration 024 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier en entier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 025, une base existante est identique à schema.sql.
-- =====================================================================

begin;

-- >>> garde (section autonome, livrée par supabase/migrations/025_garde.sql)
-- ---------------------------------------------------------------------
-- 30. Agenda de garde : un rythme, et des changements ponctuels
--  Tout passe par une demande (custody_requests), à laquelle l'autre parent
--  répond une seule fois (custody_answers). Les deux tables sont en ajout
--  seul : une demande refusée ou retirée garde sa trace.
--  - « rhythm » : cycle de 1 à 4 semaines qui part d'un lundi. pattern a un
--    chiffre par jour : le parent (1 ou 2) chez qui sont les enfants ce
--    soir-là, à partir de l'heure du relais (handover_time).
--  - « change » : du start_on au end_on (d'un relais à l'autre), les enfants
--    sont chez to_slot ; en échange, facultatif, du swap_start au swap_end
--    ils sont chez l'autre.
--  L'agenda n'est écrit nulle part, il se calcule : dernier changement
--  accepté pour ce soir-là, sinon dernier rythme accepté qui a commencé.
--  Même calcul dans agenda.js. Un silence ne vaut jamais accord.
-- ---------------------------------------------------------------------

create table public.custody_requests (
  id            uuid primary key default gen_random_uuid(),
  seq           bigint generated always as identity,
  household_id  uuid not null references public.households (id),
  author        uuid not null references auth.users (id),
  kind          text not null check (kind in ('rhythm', 'change')),
  start_on      date not null,
  pattern       text,
  handover_time time(0),
  end_on        date,
  to_slot       smallint,
  swap_start    date,
  swap_end      date,
  nights_before text,                            -- l'agenda de ces soirs-là au moment de la demande
  reason        text check (char_length(reason) between 1 and 500),
  created_at    timestamptz not null default now(),
  constraint custody_rhythm_ok check (kind <> 'rhythm' or (
        pattern is not null and pattern ~ '^([12]{7}){1,4}$'
    and handover_time is not null
    and extract(isodow from start_on) = 1
    and end_on is null and to_slot is null and swap_start is null and swap_end is null and nights_before is null)),
  constraint custody_change_ok check (kind <> 'change' or (
        end_on is not null and end_on > start_on and end_on - start_on <= 92
    and to_slot is not null and to_slot in (1, 2)
    and nights_before is not null
    and pattern is null and handover_time is null
    and (swap_start is null) = (swap_end is null)
    and (swap_start is null or (swap_end > swap_start and swap_end - swap_start <= 92
                                and (swap_start >= end_on or swap_end <= start_on)))))
);
create index custody_requests_household on public.custody_requests (household_id, seq);

create table public.custody_answers (
  id            uuid primary key default gen_random_uuid(),
  seq           bigint generated always as identity,
  request_id    uuid not null unique references public.custody_requests (id),
  household_id  uuid not null references public.households (id),
  author        uuid not null references auth.users (id),
  decision      text not null check (decision in ('accepted', 'refused', 'withdrawn')),
  comment       text check (char_length(comment) between 1 and 500),
  created_at    timestamptz not null default now(),
  constraint custody_refusal_needs_comment check (decision <> 'refused' or comment is not null)
);
create index custody_answers_household on public.custody_answers (household_id, seq);

create trigger custody_requests_no_mutation before update or delete on public.custody_requests
  for each row execute function public.forbid_mutation();
create trigger custody_requests_no_truncate before truncate on public.custody_requests
  for each statement execute function public.forbid_mutation();
create trigger custody_answers_no_mutation before update or delete on public.custody_answers
  for each row execute function public.forbid_mutation();
create trigger custody_answers_no_truncate before truncate on public.custody_answers
  for each statement execute function public.forbid_mutation();
create trigger custody_requests_open_ins before insert on public.custody_requests
  for each row execute function public.space_open_guard();
create trigger custody_answers_open_ins before insert on public.custody_answers
  for each row execute function public.space_open_guard();

-- Chez quel parent (1 ou 2) sont les enfants le soir du p_day ; null avant tout rythme.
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
    (select substr(r.pattern, (p_day - r.start_on) % char_length(r.pattern) + 1, 1)::smallint
       from public.custody_requests r
       join public.custody_answers a on a.request_id = r.id and a.decision = 'accepted'
      where r.household_id = p_h and r.kind = 'rhythm' and r.start_on <= p_day
      order by a.seq desc limit 1));
$$;
-- Un chiffre par soir, du p_from au p_to (exclu) ; « - » là où aucun rythme ne s'applique.
create or replace function private.custody_nights(p_h uuid, p_from date, p_to date)
returns text language sql stable set search_path = ''
as $$
  select coalesce(string_agg(coalesce(private.custody_night(p_h, p_from + i)::text, '-'), '' order by i), '')
    from generate_series(0, p_to - p_from - 1) i;
$$;

-- L'espace de la personne connectée, verrouillé : deux gestes simultanés passent l'un après l'autre.
create or replace function private.custody_space()
returns public.households language plpgsql set search_path = ''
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
  if (select count(*) from public.members m where m.household_id = v_h.id) <> 2 then
    raise exception 'partner_missing' using errcode = '42501';
  end if;
  return v_h;
end $$;

-- Proposer un rythme, à partir du lundi de cette semaine au plus tôt : il ne réécrit pas le passé.
create or replace function public.propose_custody(p_from date, p_pattern text, p_time time, p_reason text default null)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_h public.households := private.custody_space();
  v_id uuid;
begin
  if p_from is null or extract(isodow from p_from) <> 1 or p_from < current_date - 7 or p_from > current_date + 730
     or p_pattern is null or p_pattern !~ '^([12]{7}){1,4}$' or p_time is null then
    raise exception 'bad_custody' using errcode = '22023';
  end if;
  if exists (select 1 from public.custody_requests r where r.household_id = v_h.id and r.kind = 'rhythm'
                and not exists (select 1 from public.custody_answers a where a.request_id = r.id)) then
    raise exception 'custody_already_proposed' using errcode = '22023';
  end if;
  insert into public.custody_requests (household_id, author, kind, start_on, pattern, handover_time, reason)
    values (v_h.id, auth.uid(), 'rhythm', p_from, p_pattern, date_trunc('minute', p_time), nullif(btrim(p_reason), ''))
    returning id into v_id;
  return v_id;
end $$;

-- Demander un changement ponctuel, avec ou sans échange. Jusqu'à 31 jours en
-- arrière : ce qui s'est décidé de vive voix peut être noté après coup.
create or replace function public.request_custody_change(p_start date, p_end date, p_to smallint,
  p_swap_start date default null, p_swap_end date default null, p_reason text default null)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_h public.households := private.custody_space();
  v_main text;
  v_swap text := '';
  v_id uuid;
begin
  if p_start is null or p_end is null or p_end <= p_start or p_end - p_start > 92
     or p_start < current_date - 31 or p_start > current_date + 730
     or p_to is null or p_to not in (1, 2)
     or (p_swap_start is null) <> (p_swap_end is null)
     or (p_swap_start is not null and (p_swap_end <= p_swap_start or p_swap_end - p_swap_start > 92
         or p_swap_start < current_date - 31 or p_swap_start > current_date + 730
         or (p_swap_start < p_end and p_swap_end > p_start))) then
    raise exception 'bad_custody' using errcode = '22023';
  end if;
  if (select count(*) from public.custody_requests r where r.household_id = v_h.id and r.author = auth.uid()
         and not exists (select 1 from public.custody_answers a where a.request_id = r.id)) >= 20 then
    raise exception 'custody_too_many' using errcode = '22023';
  end if;
  v_main := private.custody_nights(v_h.id, p_start, p_end);
  if p_swap_start is not null then v_swap := private.custody_nights(v_h.id, p_swap_start, p_swap_end); end if;
  if v_main || v_swap like '%-%' then raise exception 'no_custody' using errcode = '22023'; end if;
  -- Chaque période doit changer au moins un soir.
  if strpos(v_main, (3 - p_to)::text) = 0 or (p_swap_start is not null and strpos(v_swap, p_to::text) = 0) then
    raise exception 'custody_no_change' using errcode = '22023';
  end if;
  insert into public.custody_requests (household_id, author, kind, start_on, end_on, to_slot, swap_start, swap_end, nights_before, reason)
    values (v_h.id, auth.uid(), 'change', p_start, p_end, p_to, p_swap_start, p_swap_end, v_main || v_swap, nullif(btrim(p_reason), ''))
    returning id into v_id;
  return v_id;
end $$;

-- Répondre : accepter ou refuser (l'AUTRE parent, avec une raison pour un
-- refus), ou retirer sa propre demande. On n'accepte que ce qu'on a vu : si
-- l'agenda de ces soirs-là a changé depuis la demande, il faut la refaire.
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
    if r.start_on < current_date - (case r.kind when 'rhythm' then 7 else 31 end) then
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

alter table public.custody_requests enable row level security;
alter table public.custody_answers  enable row level security;
create policy custody_requests_select on public.custody_requests for select to authenticated
  using (public.is_member(household_id));
create policy custody_requests_aal2   on public.custody_requests as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());
create policy custody_answers_select  on public.custody_answers for select to authenticated
  using (public.is_member(household_id));
create policy custody_answers_aal2    on public.custody_answers as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());

-- Demandes de garde qui attendent la réponse de p_user (rappels, notifications).
create or replace function private.custody_for(p_user uuid)
returns table (kind text, start_on date, end_on date, waiting_since timestamptz)
language sql stable set search_path = ''
as $$
  select r.kind, r.start_on, r.end_on, r.created_at
    from public.members me
    join public.custody_requests r on r.household_id = me.household_id and r.author <> me.user_id
    join public.households h on h.id = me.household_id and h.ended_at is null
   where me.user_id = p_user
     and not exists (select 1 from public.custody_answers a where a.request_id = r.id)
   order by r.seq;
$$;

-- Notifications : la demande à l'autre parent, la réponse à celui qui a demandé.
create or replace function private.push_on_custody()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if to_jsonb(new) ->> 'decision' = 'withdrawn' then return null; end if;
  perform private.push_enqueue(m.user_id) from public.members m
    where m.household_id = new.household_id and m.user_id <> new.author;
  return null;
end $$;
create trigger custody_requests_push after insert on public.custody_requests
  for each row execute function private.push_on_custody();
create trigger custody_answers_push after insert on public.custody_answers
  for each row execute function private.push_on_custody();

-- Mêmes fonctions que plus haut, avec les demandes de garde.
create or replace function private.push_message(p_user uuid, p_since timestamptz, p_proposal boolean, p_now timestamptz)
returns jsonb language plpgsql stable set search_path = ''
as $$
declare
  v_other text;
  v_joined boolean;
  v_kinds text[];
  n_items integer; n_bad integer; n_thr integer; n_prop integer := 0; n_ask integer; n_yes integer; n_no integer;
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
  select count(*) into n_ask from private.custody_for(p_user) c where c.waiting_since >= p_since;
  select count(*) filter (where a.decision = 'accepted'), count(*) filter (where a.decision = 'refused') into n_yes, n_no
    from public.custody_answers a join public.custody_requests r on r.id = a.request_id
   where r.author = p_user and a.created_at >= p_since;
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
  if n_ask > 0 then
    v_parts := v_parts || ('attend votre réponse pour ' || case when n_ask = 1 then 'une demande' else n_ask || ' demandes' end || ' de garde');
  end if;
  if n_yes > 0 then
    v_parts := v_parts || ('a accepté ' || case when n_yes = 1 then 'votre demande' else n_yes || ' de vos demandes' end || ' de garde');
  end if;
  if n_no > 0 then
    v_parts := v_parts || ('a refusé ' || case when n_no = 1 then 'votre demande' else n_no || ' de vos demandes' end || ' de garde');
  end if;
  if cardinality(v_parts) = 0 then return null; end if;
  return jsonb_build_object(
    'title', case when v_joined then 'Vous êtes deux' when cardinality(v_parts) > 1 then 'Des réponses vous attendent' when n_items > 0 then 'À valider'
                  when n_bad > 0 then 'Pas d’accord' when n_thr > 0 then 'Échange en attente' when n_ask + n_yes + n_no > 0 then 'Agenda de garde' else 'Proposition' end,
    'body', v_other || ' ' || case when cardinality(v_parts) = 1 then v_parts[1]
      else array_to_string(v_parts[1:cardinality(v_parts) - 1], ', ') || ' et ' || v_parts[cardinality(v_parts)] end || '.',
    'to', case when v_joined then 'accueil' when n_thr + n_prop + n_ask + n_yes + n_no = 0 then 'depenses' when n_items + n_bad + n_prop + n_ask + n_yes + n_no = 0 then 'echanges'
                when n_items + n_bad + n_thr + n_prop = 0 then 'garde' else 'accueil' end);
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

-- Effacement et administration : les deux nouvelles tables.
create or replace function private.erase_household(p_email text, p_confirm boolean default false)
returns table (element text, valeur text) language plpgsql set search_path = ''
as $$
declare
  v_uid uuid;
  v_h uuid;
  v_users uuid[];
  v_files bigint;
  t text;
  -- Des plus dépendantes aux moins dépendantes. Une table oubliée ici ferait
  -- échouer l'effacement en entier (clé étrangère), sans rien effacer à moitié.
  v_tables constant text[] := array['custody_answers', 'custody_requests', 'thread_posts', 'reviews', 'entries', 'threads', 'recurrences', 'household_events',
    'closure_events', 'household_end_events', 'pension_terms', 'share_rules', 'invitations', 'members'];
begin
  select u.id into v_uid from auth.users u where lower(u.email) = lower(btrim(p_email));
  if v_uid is null then raise exception 'aucun compte pour cette adresse'; end if;
  select m.household_id into v_h from public.members m where m.user_id = v_uid;
  select coalesce(array_agg(m.user_id), array[v_uid]) into v_users from public.members m where m.household_id = v_h;
  select count(*) into v_files from storage.objects o where (storage.foldername(o.name))[1] = v_h::text;

  return query select 'Espace'::text, coalesce((select h.name from public.households h where h.id = v_h), 'aucun');
  return query select 'Compte'::text, u.email::text from auth.users u where u.id = any (v_users) order by u.email;
  return query select 'Dépenses et autres écritures'::text, count(*)::text from public.entries e where e.household_id = v_h;
  return query select 'Échanges'::text, count(*)::text from public.threads x where x.household_id = v_h;
  return query select 'Justificatifs à effacer d’abord dans Storage'::text,
    v_files || case when v_files > 0 then ' (dossier ' || v_h || ')' else '' end;
  if not coalesce(p_confirm, false) then
    return query select 'Résultat'::text, 'rien n’a été effacé (simulation)'::text;
    return;
  end if;
  if v_files > 0 then
    raise exception 'il reste % justificatif(s) : effacez d''abord le dossier % dans Storage', v_files, v_h;
  end if;

  if v_h is not null then
    -- Le journal refuse toute modification : ses gardes sont levés le temps de
    -- cette transaction (tables verrouillées), et reviennent si elle échoue.
    foreach t in array v_tables loop execute format('alter table public.%I disable trigger user', t); end loop;
    update public.entries e set agreement_id = null where e.household_id = v_h and e.agreement_id is not null;
    update public.threads x set entry_id = null where x.household_id = v_h and x.entry_id is not null;
    foreach t in array v_tables loop execute format('delete from public.%I where household_id = $1', t) using v_h; end loop;
    foreach t in array v_tables loop execute format('alter table public.%I enable trigger user', t); end loop;
    delete from public.households h where h.id = v_h;
  end if;
  delete from auth.users u where u.id = any (v_users);   -- avec leurs appareils, rappels et notifications
  return query select 'Résultat'::text, 'effacé définitivement'::text;
end $$;

create or replace function private.admin_space_stats()
returns table (household_id uuid, created_at timestamptz, ended_at timestamptz, parents bigint,
               last_activity timestamptz, entries bigint, threads bigint, files bigint, bytes bigint)
language sql stable set search_path = ''
as $$
  select h.id, h.created_at, h.ended_at,
         (select count(*) from public.members m where m.household_id = h.id),
         greatest(h.created_at, e.last, r.last, t.last, p.last, c.last, d.last),
         coalesce(e.n, 0), coalesce(t.n, 0), coalesce(o.n, 0), coalesce(o.bytes, 0)::bigint
    from public.households h
    left join (select x.household_id, count(*) as n, max(x.created_at) as last from public.entries x group by 1) e on e.household_id = h.id
    left join (select x.household_id, max(x.created_at) as last from public.reviews x group by 1) r on r.household_id = h.id
    left join (select x.household_id, count(*) as n, max(x.created_at) as last from public.threads x group by 1) t on t.household_id = h.id
    left join (select x.household_id, max(x.created_at) as last from public.thread_posts x group by 1) p on p.household_id = h.id
    left join (select x.household_id, max(x.created_at) as last from public.custody_requests x group by 1) c on c.household_id = h.id
    left join (select x.household_id, max(x.created_at) as last from public.custody_answers x group by 1) d on d.household_id = h.id
    left join (select (storage.foldername(x.name))[1] as folder, count(*) as n, sum((x.metadata ->> 'size')::bigint) as bytes
                 from storage.objects x where x.bucket_id = 'receipts' group by 1) o on o.folder = h.id::text;
$$;

revoke all on public.custody_requests, public.custody_answers from public, anon, authenticated;
revoke all on function private.custody_night(uuid, date), private.custody_nights(uuid, date, date), private.custody_space(),
  private.custody_for(uuid), private.push_on_custody() from public, anon, authenticated;
revoke all on function public.propose_custody(date, text, time, text),
  public.request_custody_change(date, date, smallint, date, date, text), public.answer_custody(uuid, text, text) from public, anon, authenticated;
grant select on public.custody_requests, public.custody_answers to authenticated;
grant execute on function public.propose_custody(date, text, time, text),
  public.request_custody_change(date, date, smallint, date, date, text), public.answer_custody(uuid, text, text) to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.custody_requests, public.custody_answers;
  end if;
end $$;
-- <<< garde

commit;
