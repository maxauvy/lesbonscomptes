-- =====================================================================
--  Migration 002 : questions / tâches et discussions.
--  Pour une installation EXISTANTE (schema.sql déjà exécuté avant cette
--  fonctionnalité) : Supabase > SQL Editor > coller ce fichier > Run.
--  Une nouvelle installation n'en a pas besoin : schema.sql l'inclut.
--  Le contenu entre les marqueurs est identique à la section 9 de
--  schema.sql (vérifié par npm test).
-- =====================================================================

begin;

-- >>> questions (section autonome, reprise telle quelle dans supabase/migrations/002_questions.sql)
-- ---------------------------------------------------------------------
-- 9. Questions / tâches et discussions
--  threads      : une question ou une tâche posée par un parent (l'"auteur"),
--                 éventuellement rattachée à une écriture du journal.
--  thread_posts : fil chronologique : réponses (les deux parents) ET
--                 changements de statut (resolved / withdrawn / reopened),
--                 que SEUL l'auteur de la question peut faire : c'est à lui
--                 de dire si la réponse lui convient.
--  Même principe que le journal : ajout seul, identité = auth.uid(),
--  horodatage serveur, foyer dérivé côté serveur.
-- ---------------------------------------------------------------------

create type public.thread_kind as enum ('question', 'task');
create type public.thread_post_kind as enum ('reply', 'resolved', 'withdrawn', 'reopened');

create table public.threads (
  id            uuid primary key default gen_random_uuid(),
  household_id  uuid not null references public.households (id),
  author        uuid not null default auth.uid() references auth.users (id),
  kind          public.thread_kind not null,
  title         text not null check (char_length(btrim(title)) between 1 and 120),
  body          text check (char_length(coalesce(body, '')) <= 2000),
  due_on        date,
  entry_id      uuid references public.entries (id),
  created_at    timestamptz not null default now(),
  constraint threads_due_only_tasks check (kind = 'task' or due_on is null)
);
create index threads_household_created on public.threads (household_id, created_at);

create table public.thread_posts (
  id            uuid primary key default gen_random_uuid(),
  thread_id     uuid not null references public.threads (id),
  household_id  uuid not null references public.households (id),
  author        uuid not null default auth.uid() references auth.users (id),
  kind          public.thread_post_kind not null,
  body          text check (char_length(coalesce(body, '')) <= 2000),
  created_at    timestamptz not null default now(),
  constraint thread_posts_reply_needs_body check (
    kind <> 'reply' or char_length(btrim(coalesce(body, ''))) > 0)
);
create index thread_posts_thread on public.thread_posts (thread_id, created_at);
create index thread_posts_household_created on public.thread_posts (household_id, created_at);

create or replace function public.threads_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = '28000'; end if;
  if new.author is distinct from v_uid then
    raise exception 'author_mismatch' using errcode = '42501';
  end if;
  new.created_at := now();
  if not exists (select 1 from public.members
                  where household_id = new.household_id and user_id = v_uid) then
    raise exception 'not_a_member' using errcode = '42501';
  end if;
  if (select count(*) from public.members where household_id = new.household_id) <> 2 then
    raise exception 'household_incomplete' using errcode = '42501';
  end if;
  -- Une question sur une écriture : l'écriture doit être de CE foyer.
  if new.entry_id is not null and not exists (
       select 1 from public.entries e
        where e.id = new.entry_id and e.household_id = new.household_id) then
    raise exception 'bad_entry_link' using errcode = '22023';
  end if;
  return new;
end $$;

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

  if new.kind <> 'reply' then
    -- Règle centrale : seul le parent qui a posé la question en change le statut.
    if t.author <> v_uid then
      raise exception 'only_asker_can_change_status' using errcode = '42501';
    end if;
    select p.kind into v_last from public.thread_posts p
     where p.thread_id = t.id and p.kind <> 'reply'
     order by p.created_at desc, p.id desc limit 1;
    v_open := v_last is null or v_last = 'reopened';
    if new.kind = 'reopened' and v_open then
      raise exception 'thread_not_closed' using errcode = '22023';
    end if;
    if new.kind <> 'reopened' and not v_open then
      raise exception 'thread_already_closed' using errcode = '22023';
    end if;
  end if;
  return new;
end $$;

create trigger threads_guard_ins before insert on public.threads
  for each row execute function public.threads_guard();
create trigger threads_no_mutation before update or delete on public.threads
  for each row execute function public.forbid_mutation();
create trigger threads_no_truncate before truncate on public.threads
  for each statement execute function public.forbid_mutation();

create trigger thread_posts_guard_ins before insert on public.thread_posts
  for each row execute function public.thread_posts_guard();
create trigger thread_posts_no_mutation before update or delete on public.thread_posts
  for each row execute function public.forbid_mutation();
create trigger thread_posts_no_truncate before truncate on public.thread_posts
  for each statement execute function public.forbid_mutation();

alter table public.threads      enable row level security;
alter table public.thread_posts enable row level security;

create policy threads_select      on public.threads      for select to authenticated
  using (public.is_member(household_id));
create policy threads_insert      on public.threads      for insert to authenticated
  with check (public.is_member(household_id) and author = (select auth.uid()));
create policy thread_posts_select on public.thread_posts for select to authenticated
  using (public.is_member(household_id));
create policy thread_posts_insert on public.thread_posts for insert to authenticated
  with check (public.is_member(household_id) and author = (select auth.uid()));
create policy threads_aal2        on public.threads      as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());
create policy thread_posts_aal2   on public.thread_posts as restrictive for all to authenticated
  using (public.aal2()) with check (public.aal2());

-- Supabase accorde par défaut tous les droits sur les nouvelles tables : on les retire.
revoke all on public.threads, public.thread_posts from public, anon, authenticated;
revoke all on function public.threads_guard(), public.thread_posts_guard() from public, anon, authenticated;
grant select, insert on public.threads, public.thread_posts to authenticated;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.threads, public.thread_posts;
  end if;
end $$;
-- <<< questions

commit;
