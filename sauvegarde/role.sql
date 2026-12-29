-- Compte de base de données réservé à la sauvegarde : il lit tout, il ne peut rien écrire.
-- Supabase > SQL Editor, après avoir remplacé le mot de passe (openssl rand -hex 32).
create role sauvegarde login password 'MOT-DE-PASSE-A-REMPLACER' bypassrls;
grant pg_read_all_data to sauvegarde;
alter role sauvegarde set default_transaction_read_only = on;
