-- =====================================================================
--  Migration 008 : une catégorie pour les questions et tâches (les mêmes
--  que pour les dépenses), pour les trier et les filtrer.
--  Pour une installation EXISTANTE (migration 007 déjà passée) :
--  Supabase > SQL Editor > coller ce fichier > Run. Une nouvelle
--  installation n'en a pas besoin : schema.sql l'inclut. npm test vérifie
--  qu'après 003 à 008, une base existante est identique à schema.sql.
-- =====================================================================

begin;

-- >>> catégories des questions (section autonome, livrée par supabase/migrations/008_categories_questions.sql)
-- ---------------------------------------------------------------------
-- 13. Catégorie des questions / tâches
--  Mêmes catégories que les dépenses (liste dans ledger.js, comme pour
--  entries.category : la base ne vérifie que la longueur). Facultative :
--  les fils d'avant n'en ont pas, l'application prend alors celle de la
--  dépense liée, sinon « Autre ».
-- ---------------------------------------------------------------------

alter table public.threads
  add column category text,
  add constraint threads_category_check check (
    category is null or char_length(btrim(category)) between 1 and 40);
-- <<< catégories des questions

commit;
