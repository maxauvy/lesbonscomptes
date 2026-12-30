# Sauvegarde automatique

Chaque nuit, la base et les justificatifs de **tous les espaces** sont chiffrés, puis envoyés dans un dossier Dropbox. Le travail est fait par GitHub Actions, dans un **dépôt privé** distinct de celui-ci.

- **Dropbox ne voit que des fichiers illisibles.** La clé qui les ouvre n'est ni dans Dropbox, ni sur GitHub, ni dans Supabase : seulement chez vous.
- **Lecture seule** : le compte de base de données et la fonction `sauvegarde` ne permettent pas de modifier ou d'effacer quoi que ce soit. Seule exception : le compte ajoute une ligne « sauvegarde réussie » (date et taille), affichée dans l'espace administrateur.
- **Durée** : 30 jours, plus le temps pendant lequel Dropbox permet de récupérer un fichier supprimé (30 jours pour Basic, Plus et Family, 180 pour Professional). Si vous avez une offre à 180 jours, corrigez la durée dans `donnees.html`.
- **Ce qui est sauvegardé** : toutes les tables de l'application. Une nouvelle fonctionnalité (l'agenda de garde, par exemple) y entre dès que sa migration est passée, sans rien changer ici.
- **Pas sauvegardés** : les seconds facteurs (chacun réenregistre le sien), les secrets du Vault et les réglages du projet.

## Mise en place (environ 30 minutes, une seule fois)

Aucun de ces secrets ne va dans ce dépôt-ci, qui est public, ni dans une conversation.

1. **La clé de chiffrement**, sur votre ordinateur :
   ```bash
   brew install age
   age-keygen -o cle-sauvegarde.txt
   ```
   Copiez **tout le contenu** du fichier dans votre gestionnaire de mots de passe, vérifiez qu'il y est bien, puis supprimez le fichier. **Sans cette clé, les sauvegardes sont perdues.** La ligne `age1pq1…` (clé publique, très longue : près de 2 000 caractères) sert à l'étape 5.
2. **Dropbox** : sur https://www.dropbox.com/developers/apps, *Create app* → *Scoped access* → **App folder** (l'application ne voit que son dossier). Onglet *Permissions* : cochez `files.metadata.read`, `files.content.read` et `files.content.write`, puis *Submit*. Ensuite, dans un terminal : `node sauvegarde/dropbox-autoriser.mjs`.
3. **La base** : dans le SQL Editor, `sauvegarde/role.sql`, avec un mot de passe de `openssl rand -hex 32`. L'adresse à utiliser est celle de *Connect → Session pooler*, avec `sauvegarde` à la place de `postgres` :
   `postgresql://sauvegarde.VOTRE-PROJET:MOT-DE-PASSE@aws-….pooler.supabase.com:5432/postgres`
4. **Les justificatifs** : une fonction qui sait seulement les lire. `SECRET` = un autre `openssl rand -hex 32`.
   ```bash
   npx supabase secrets set --project-ref VOTRE-PROJET BACKUP_SECRET=SECRET
   npx supabase functions deploy sauvegarde --project-ref VOTRE-PROJET --no-verify-jwt --use-api
   ```
5. **Le dépôt privé** : créez-le sur GitHub (**Private**, sans autre membre). Mettez-y `sauvegarder.mjs` et `outils.mjs` à la racine, et `modele/sauvegarde.yml` dans `.github/workflows/`. Puis *Settings → Secrets and variables → Actions* :

   | Onglet | Nom | Valeur |
   |---|---|---|
   | Variables | `AGE_RECIPIENT` | la clé publique `age1pq1…`, en entier |
   | Variables | `BACKUP_URL` | `https://VOTRE-PROJET.supabase.co/functions/v1/sauvegarde` |
   | Secrets | `BACKUP_SECRET` | le `SECRET` de l'étape 4 |
   | Secrets | `DATABASE_URL` | l'adresse de l'étape 3 |
   | Secrets | `DROPBOX_KEY`, `DROPBOX_SECRET`, `DROPBOX_REFRESH` | étape 2 |

6. **Essayer** : onglet *Actions → Sauvegarde → Run workflow*. Le journal doit finir par « Ménage : 0 fichier(s) ». GitHub prévient par e-mail quand une sauvegarde échoue : vérifiez que c'est activé (*Settings → Notifications → Actions*).

## La lancer depuis l'espace administrateur (facultatif, 5 minutes)

La page affiche toujours la date de la dernière réussite. Pour ajouter le bouton « Sauvegarder maintenant » :

1. Sur GitHub : *Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token*. *Repository access* : **Only select repositories**, le dépôt privé seul. *Permissions → Repositories* : **Actions**, en *Read and write*, et rien d'autre. Choisissez une durée d'un an au plus. Ce jeton ne donne accès ni aux secrets, ni au code, ni à l'autre dépôt.
2. Dans le SQL Editor :
   ```sql
   select vault.create_secret('LE-JETON', 'backup_github_token');
   insert into private.backup_settings (repository) values ('VOTRE-COMPTE/VOTRE-DEPOT-PRIVE');
   ```

À l'expiration, la page affiche « GitHub a refusé la demande ». Les sauvegardes de nuit, elles, continuent. Pour mettre un nouveau jeton : `select vault.update_secret((select id from vault.secrets where name = 'backup_github_token'), 'NOUVEAU-JETON');`

## Vérifier une sauvegarde (à faire une fois, puis de temps en temps)

Téléchargez le dossier de l'application depuis Dropbox, remettez la clé dans un fichier, puis :
```bash
AGE_KEY_FILE=cle-sauvegarde.txt node sauvegarde/restaurer.mjs DOSSIER
```
Le nombre de comptes, d'espaces et d'écritures s'affiche. Rien n'est écrit. Supprimez ensuite la clé et le dossier.

## Restaurer

Toujours dans un projet Supabase **neuf** : le script refuse une base qui contient déjà des données.

1. Créez le projet, passez `supabase/schema.sql` (la version de l'époque de la sauvegarde), et installez `psql` 17 (`brew install postgresql@17`).
2. ```bash
   PSQL="$(brew --prefix postgresql@17)/bin/psql" AGE_KEY_FILE=cle-sauvegarde.txt \
   DATABASE_URL='postgresql://postgres.NOUVEAU:MOT-DE-PASSE@…pooler.supabase.com:5432/postgres' \
   SUPABASE_URL=https://NOUVEAU.supabase.co SUPABASE_SECRET_KEY=… \
   node sauvegarde/restaurer.mjs DOSSIER [AAAA-MM-JJ]
   ```
   Sans date, la plus récente est utilisée.
3. Refaites les réglages du projet : `config.js`, e-mails (étapes 3 et 6 du README principal), notifications (étape 7, dont l'adresse de la fonction dans `private.push_settings`). Chacun se reconnecte et enregistre un nouveau second facteur.
