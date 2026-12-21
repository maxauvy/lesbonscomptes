# Les Bons Comptes

Petit outil de partage de frais pour **deux parents** (type Tricount, limité à deux personnes).
Application web installable sur téléphone (PWA), hébergée sur **GitHub Pages**, avec **Supabase** comme base de données et pour la connexion.

## Comment ça marche

- Chacun enregistre **ce qu'il a lui-même payé** (dépense, avec sa part et un justificatif facultatif), **ce qu'il a reçu pour les enfants** (revenu : allocation CAF…, dont il doit sa part à l'autre) ou **un virement qu'il a fait** à l'autre.
- **Chaque mois** : une dépense ou un revenu qui revient (cantine, assurance, allocations) peut être reproposé chaque mois à son auteur, sur l'accueil : un clic pour l'enregistrer, la ligne pour corriger le montant du mois, ou « Pas ce mois-ci ». Rien ne s'enregistre tout seul, et l'autre parent valide comme d'habitude. Liste et modification dans *Réglages → Chaque mois*.
- **Remboursements par un tiers** (mutuelle, CAF, comité d'entreprise) : depuis le détail d'une dépense, « Remboursement reçu ». Le parent qui l'a reçu (quel qu'il soit) l'enregistre ; il est partagé comme la dépense, si bien qu'au final **seul le reste à charge se partage**. La dépense affiche ce qui a été remboursé et la part de chacun après remboursement ; le résumé par catégorie compte le reste à charge.
- **Accord avant de dépenser** pour les frais exceptionnels : dans *Questions*, « Accord » (pour quoi, montant prévu, votre part, réponse souhaitée avant le…). **Seul l'autre parent répond** : « D'accord » (en un clic, depuis l'accueil) ou « Pas d'accord » en disant pourquoi ; une question se pose simplement dans le fil. Une fois l'accord donné, les dépenses réelles s'y rattachent, **une ou plusieurs**, par l'un ou l'autre parent (« Saisir une dépense de cet accord », ou le choix « Accord » du formulaire d'ajout). Elles se valident comme les autres : la dépense affiche l'accord et **l'écart avec le montant prévu** (« dans l'accord », « 40 € au-dessus »), sans marge imposée, à l'autre parent de juger. L'accord lui-même ne compte dans aucun solde. L'auteur le marque « terminé » ou l'annule ; un refus ne se rouvre pas, on refait une demande.
- **Installer l'application** sur l'écran d'accueil (ou le Dock / le bureau) : une carte de l'accueil explique le geste selon l'appareil. Chrome, Edge ou Samsung Internet (Android, ordinateur) : un bouton « Installer » ouvre l'invitation du navigateur. iPhone / iPad : *Partager → Sur l'écran d'accueil*. Safari sur Mac : *Fichier → Ajouter au Dock*. Firefox Android : menu ⋮ → *Installer*. « Plus tard » la masque sur cet appareil ; la marche à suivre reste dans *Réglages*. Rien n'est proposé dans l'application déjà installée. Sur iPhone et sur Mac, l'application installée demande de se reconnecter une fois.
- **Pension alimentaire**, suivie **à part du solde des frais** : les deux parents s'accordent sur les modalités (qui verse, combien, depuis quel mois, avant quel jour ; l'un propose dans *Réglages*, l'autre accepte). Chaque mois, le parent qui verse enregistre son virement (en une ou plusieurs fois), l'autre confirme la réception. L'accueil montre le mois en cours et les retards ; le relevé a sa section « Pension alimentaire ». Une révision (indexation, nouveau jugement) s'applique à partir du mois choisi, les mois d'avant gardent leur montant. La clôture des comptes ne la concerne pas.
- L'**autre parent valide, ou répond « Pas d'accord »** en expliquant pourquoi. Seul ce qui est validé est pris en compte dans le solde ; ce qui attend une validation est montré à part ; ce qui a reçu un « Pas d'accord » est exclu.
- **Validation automatique (facultative, si les deux l'acceptent)** : une dépense ou un remboursement resté **sans aucune réponse** pendant 7, 15 ou 30 jours est « validé d'office », pour qu'un parent qui ne répond pas ne bloque pas tout. On peut toujours répondre « Pas d'accord » ensuite, et la date de validation d'office est affichée sur chaque dépense en attente. La règle se propose à la création de l'espace ou dans *Réglages* ; elle ne s'applique et ne change que si **l'autre parent l'accepte**, et chaque étape est gardée dans un historique. Pour ce qui attendait déjà, le délai part du jour de l'acceptation.
- **Arrêter les comptes (clôture)** : par exemple chaque mois, l'un propose « comptes arrêtés au 30/11 : tel solde », l'autre accepte (*Réglages → Arrêter les comptes*, ou la carte sur l'accueil). C'est possible une fois que plus rien n'attend de réponse jusqu'à cette date. Ensuite, jusqu'à cette date, plus rien ne s'ajoute, ne se corrige, ne s'annule ni ne se conteste : on ne revient plus sur le passé. Une dépense avec un « Pas d'accord » reste alors définitivement hors des comptes. Si le solde change entre la proposition et la réponse, l'acceptation est refusée.
- **Rappels par e-mail** : quand quelque chose attend la réponse d'un parent depuis plus d'un jour, il reçoit un e-mail (libellés, montants, lien vers l'application), puis au plus un tous les 3 jours tant que ça attend, et un de plus 2 jours avant une validation d'office. Chacun peut couper les siens dans *Réglages*.
- Rien ne s'efface : une correction crée une nouvelle version (à revalider), une annulation reste visible dans « Annulées ».
- Fonctionne hors ligne : les ajouts sont mis en file d'attente et envoyés au retour du réseau.
- **Questions et tâches** (« As-tu pris rendez-vous chez le médecin ? », « Peux-tu acheter les fournitures ? »), libres ou rattachées à une dépense pour demander une précision **sans la contester**, classées dans les mêmes catégories que les dépenses (filtrables et regroupables par catégorie). Les deux parents échangent dans un fil de discussion, mais **seul le parent qui a posé la question peut la marquer comme répondue / faite** (ou la retirer, ou la rouvrir) : c'est à lui de dire si la réponse lui convient.
- **Relevé imprimable** (PDF) sur une période, présentable à un tiers, et **sauvegarde complète** (ZIP, avec les photos des justificatifs) : voir plus bas.
- Export et import CSV, et deux **codes de vérification** (dépenses, discussions) à comparer de temps en temps entre les deux parents : *Réglages → Vérifier que rien n'a été modifié (avancé)* (voir plus bas).

## Avant de commencer : qui contrôle quoi ?

Deux éléments sont la « racine de confiance » de l'outil :
- le **projet Supabase** (les données et les règles de sécurité) ;
- le **dépôt GitHub** (le code qui s'exécute dans le navigateur de chacun).

Celui qui contrôle l'un ou l'autre peut, techniquement, agir à la place d'un parent (les règles de la section « Ce que la sécurité garantit » protègent des *utilisateurs*, pas de l'*administrateur*). Si la personne qui installe l'outil n'est pas l'un des deux parents, par exemple le conjoint de l'un d'eux, l'autre parent n'a aucune raison de lui faire confiance par défaut, et c'est normal. Pour que l'outil soit acceptable par les deux :

1. **Supabase** : le projet est créé sur le compte de l'un des parents, et **l'autre parent est invité comme Owner** (Organization → Team). Le développeur fait l'installation guidée, puis quitte l'organisation ou n'y garde aucun rôle administrateur.
2. **GitHub** : le dépôt appartient à l'un des parents (ou à une organisation GitHub gratuite dont les deux sont propriétaires) et l'autre y a un accès administrateur. Le code est volontairement petit et ne charge rien depuis un tiers : l'autre parent (ou quelqu'un de son choix) peut le relire, et `npm test` rejoue les tests de sécurité.
3. **Ne partagez jamais** le mot de passe de la base ni la clé « secret » / `service_role`.
4. Le développeur n'a pas besoin d'accéder aux données une fois l'outil en service. Si vous devez y accéder pour dépanner, faites-le devant les deux parents.

## Installation (une seule personne, environ 20 minutes)

Les intitulés exacts des menus Supabase peuvent légèrement varier.

### 1. Créer le projet Supabase
1. Créez un compte sur supabase.com, puis un projet. Choisissez une **région européenne** (Paris ou Francfort). Rangez le mot de passe de base de données dans un gestionnaire de mots de passe.
2. Voir « Avant de commencer » : le projet doit être **co-administré par les deux parents** (Organization → Team → invitation en Owner).

### 2. Installer le schéma
**SQL Editor → New query** : collez tout le contenu de `supabase/schema.sql` → **Run**. Le script doit se terminer sans erreur. Il crée les tables, les règles de sécurité et le stockage privé des justificatifs.

### 3. Configurer la connexion par e-mail (code à 6 chiffres)
Depuis juin 2026, les nouveaux projets gratuits ne peuvent plus modifier les modèles d'e-mail avec l'envoi par défaut de Supabase, et cet envoi par défaut est de toute façon très limité (quelques e-mails par heure, destinataires restreints). Il faut donc un expéditeur SMTP à vous (gratuit chez la plupart des services d'e-mail transactionnel, par exemple Brevo ou Resend) :

1. **Authentication → SMTP Settings** : activez le SMTP personnalisé et renseignez les identifiants fournis par votre service d'envoi.
2. **Authentication → Email Templates** : dans **Magic Link** et dans **Confirm signup**, sujet `Votre code Les Bons Comptes`, et remplacez le contenu (onglet *Source*) par celui de **`supabase/emails/code-connexion.html`** : un e-mail aux couleurs de l'application, avec son logo. Le logo est chargé depuis l'application publiée via `{{ .SiteURL }}` : renseignez la *Site URL* (étape 5.3), avec le `/` final.
   Il faut bien la variable `{{ .Token }}` (le code), pas `{{ .ConfirmationURL }}` (un lien).
3. **Authentication → Sign In / Providers → Email** : laissez l'e-mail activé et la confirmation d'e-mail activée.
4. L'authentification TOTP (second facteur) est gratuite et activée par défaut : rien à faire.
5. **Alertes de sécurité** : chacun reçoit un e-mail quand un appareil de connexion (second facteur) est ajouté ou retiré de son compte, ou quand son adresse change. C'est Supabase qui les envoie, par le même SMTP. Dans **Authentication → Email Templates**, partie des notifications de sécurité (si elle n'apparaît pas : menu de l'avatar → *Feature previews* → « Security notification templates »), activez et collez (onglet *Source*) :
   | Notification | Sujet | Modèle |
   |---|---|---|
   | MFA factor enrolled | `Les Bons Comptes : un appareil de connexion a été ajouté` | `supabase/emails/securite-facteur-ajoute.html` |
   | MFA factor unenrolled | `Les Bons Comptes : un appareil de connexion a été retiré` | `supabase/emails/securite-facteur-supprime.html` |
   | Email address changed | `Les Bons Comptes : votre adresse e-mail a été modifiée` | `supabase/emails/securite-email-modifie.html` |

   Sans elles, l'application fonctionne, sans alerte. Un compte piraté pourrait alors ajouter un appareil sans que son titulaire le sache.

### 4. Renseigner `config.js`
**Project Settings → API** : copiez l'**URL du projet** et la **clé publique** (« anon » ou « publishable ») dans `config.js`.
Ces deux valeurs sont publiques par conception. **Ne mettez jamais la clé `service_role` / « secret » dans ce fichier.**

### 5. Publier sur GitHub Pages
1. Créez un dépôt GitHub et envoyez-y tous les fichiers de ce dossier (sans `node_modules`).
   Un dépôt **public** est sans risque : il ne contient aucune donnée, seulement le code et les deux valeurs publiques de l'étape 4. (Pages sur dépôt privé exige un abonnement payant.)
2. **Settings → Pages → Deploy from a branch → `main` / `(root)`**. L'adresse sera de la forme `https://votre-nom.github.io/nom-du-depot/`.
3. **Authentication → URL Configuration** → *Site URL* = cette adresse, avec le `/` final (le logo des e-mails de code en dépend).

### 6. Activer les rappels par e-mail (5 minutes)
Le schéma programme déjà l'envoi, chaque matin à 7 h UTC (`pg_cron`, appel HTTP par `pg_net`). Rien ne part tant que les deux réglages ci-dessous manquent.
1. **Brevo → SMTP & API → API Keys** : créez une clé API (elle commence par `xkeysib-`). L'adresse d'expédition doit être un expéditeur validé dans Brevo (*Senders, Domains*) : celle qui envoie déjà les codes de connexion convient.
2. **SQL Editor** (la clé va dans le coffre-fort chiffré de Supabase, le Vault ; ni l'une ni l'autre ligne n'est lisible par l'application) :
   ```sql
   select vault.create_secret('xkeysib-…', 'brevo_api_key');
   insert into private.reminder_settings (app_url, sender_email)
   values ('https://votre-nom.github.io/nom-du-depot/', 'expediteur@votre-domaine.fr');
   ```
3. **Vérifier** :
   - `select jobname, schedule from cron.job;` doit montrer `rappels-email`. Sinon, activez **pg_cron** et **pg_net** (*Database → Extensions*), puis relancez `select cron.schedule('rappels-email', '0 7 * * *', 'select private.send_reminders()');`.
   - Ce qui partirait maintenant, sans rien envoyer : `select email, subject from private.reminders_due();`.
   - Les derniers envois et la réponse de Brevo (201 = accepté ; gardée quelques heures) :
     `select l.sent_at, l.items, l.threads, r.status_code, r.content from private.reminder_log l left join net._http_response r on r.id = l.request_id order by l.sent_at desc limit 10;`

Changer la clé : `select vault.update_secret((select id from vault.secrets where name = 'brevo_api_key'), 'xkeysib-…');`. Changer l'heure (UTC) : relancer `cron.schedule` avec le même nom et une autre heure.

### 7. Première connexion (à faire ensemble, 5 minutes)
La page d'accueil explique l'application avant toute inscription : comment ça marche, ce qui est garanti, les étapes de l'inscription (dont l'application de codes et pourquoi) et une courte FAQ. À la première arrivée dans l'application, une **visite guidée** en 5 bulles montre le solde, le bouton +, les dépenses, les questions et les réglages ; elle peut être passée, et revue dans *Réglages*.

**Parent 1**
1. Ouvre l'adresse, saisit son e-mail, entre le code reçu.
2. Scanne le QR code avec une application d'authentification (Google/Microsoft Authenticator, 2FAS, Aegis, Bitwarden…). **Conseil : « Recevoir aussi les codes sur un autre téléphone » dans Réglages**, pour ne pas être bloqué en cas de perte du téléphone.
3. Crée l'espace partagé en indiquant le **prénom** (provisoire) et l'**e-mail de l'autre parent** (vérifiez-le bien).
4. Peut **commencer tout de suite**, sans attendre l'autre parent : tout ce qu'il saisit reste en attente de validation. L'encart « Inviter » de l'accueil propose un **message tout prêt** (lien + étapes) à envoyer par SMS, WhatsApp ou e-mail. L'invitation est prolongée de 7 jours à chaque écriture, et peut être renouvelée depuis cet encart.

**Parent 2**
1. Ouvre la même adresse, se connecte avec **son** e-mail, configure son second facteur. Sur téléphone, un bouton ouvre directement l'application d'authentification : pas besoin de scanner un QR code.
2. Voit « *Alice (adresse) vous invite…* », **vérifie que l'adresse affichée est bien celle de l'autre parent**, saisit son prénom (celui proposé par l'autre parent est pré-rempli), rejoint l'espace. Si l'autre parent avait déjà commencé, un écran de bienvenue résume ce qui l'attend (nombre de dépenses, total, sa part) avec « Tout valider ».

**Puis, une fois les deux dans l'espace** : Supabase → **Authentication → Sign In / Providers → désactivez « Allow new users to sign up »**. Plus personne d'autre ne pourra créer de compte, même en connaissant l'adresse. Installer sur l'écran d'accueil : l'application le propose elle-même (voir ci-dessous).

## Vocabulaire de l'interface
L'interface évite le jargon comptable. Correspondance avec le code et la base : *écriture* (`entries`) = « dépense » ou « remboursement » ; *contester* (`contested`) = « Pas d'accord » ; *second facteur* (TOTP) = « code de sécurité » / « application de codes » ; *justificatif* = « ticket ou facture » ; *empreinte* = « code de vérification ». Le CSV utilise les mêmes mots que l'interface.

## Mettre à jour une installation existante
Exécutez une fois, dans l'ordre, les migrations que votre base n'a pas encore (SQL Editor → New query → coller → Run), **avant** de publier le nouveau code :
- **`supabase/migrations/003_demarrer_seul.sql`** : le premier parent peut commencer avant que l'autre ait rejoint, prénom provisoire de l'autre parent, invitation prolongée tant qu'on l'utilise. Sans elle, l'ajout est refusé tant que l'espace n'a qu'un membre.
- **`supabase/migrations/004_validation_sans_reponse.sql`** (après la 003) : validation automatique sans réponse, d'un commun accord. Sans elle, l'application fonctionne mais n'affiche pas ce réglage.
- **`supabase/migrations/005_rappels_email.sql`** (après la 004) : rappels par e-mail, puis l'étape 6 de l'installation. Sans elle, l'application fonctionne mais n'affiche pas ce réglage.
- **`supabase/migrations/006_cloture.sql`** (après la 005) : arrêter les comptes à une date, d'un commun accord. Sans elle, l'application fonctionne mais n'affiche pas ce réglage.
- **`supabase/migrations/007_rappels_aux_couleurs.sql`** (après la 006) : e-mails de rappel aux couleurs de l'application, avec le logo. Pensez aussi à recoller le modèle du code de connexion (étape 3.2).
- **`supabase/migrations/008_categories_questions.sql`** (après la 007) : une catégorie pour les questions et tâches. Sans elle, l'application fonctionne : les questions partent sans catégorie (celle de la dépense liée, sinon « Autre », à l'affichage).
- **`supabase/migrations/009_revenus_recurrents.sql`** (après la 008) : les revenus (allocation CAF…) et les mouvements de chaque mois. Sans elle, l'application fonctionne mais ne propose ni l'un ni l'autre.
- **`supabase/migrations/010_pension.sql`** (après la 009) : la pension alimentaire. Coller le fichier en entier (deux transactions à la suite). Sans elle, l'application fonctionne, sans la pension.
- **`supabase/migrations/011_remboursements_tiers.sql`** (après la 010) : rattacher un remboursement (mutuelle…) à sa dépense. Sans elle, l'application fonctionne, sans le bouton « Remboursement reçu ».
- **`supabase/migrations/012_accords.sql`** (après la 011) : l'accord avant de dépenser. Sans elle, l'application fonctionne, sans le choix « Accord » dans *Questions*.

Si votre base a été créée **avant** l'arrivée des questions / tâches, exécutez une fois **`supabase/migrations/002_questions.sql`** (SQL Editor → New query → coller → Run), puis publiez le nouveau code. Tant que ce n'est pas fait, l'onglet « Questions » l'indique et le reste de l'application fonctionne normalement. Une nouvelle installation n'en a pas besoin : `schema.sql` contient déjà tout.

## Relevé imprimable et sauvegarde complète

**Réglages → Relevé imprimable (PDF)** : on choisit une période (tout, cette année, l'année dernière, le mois dernier, ou deux dates), puis *Imprimer ou enregistrer en PDF*. Le relevé, présentable à un tiers (médiateur, avocat…), contient :
- une synthèse : solde au début et à la fin de la période, ce que chacun a payé et ce qui reste à sa charge après partage, les remboursements ;
- les dépenses et remboursements validés, avec **qui les a validés et quand** (ou « d'office ») ;
- ce qui attend une validation, les « Pas d'accord » avec leur motif, et ce qui a été annulé ;
- le code de vérification, que l'autre parent peut comparer avec le sien pour confirmer que le relevé n'a pas été retouché.

**Réglages → Sauvegarde complète (ZIP)** télécharge une archive avec :
- `LISEZMOI.txt` ;
- le **CSV** décrit ci-dessous, réimportable ;
- `releve-AAAA-MM-JJ.html` : le relevé de tout l'historique, à ouvrir dans un navigateur, avec des liens vers les justificatifs ;
- `justificatifs/` : **toutes les photos et PDF joints**, toutes versions comprises, nommés « date description (code).jpg ». Le code court figure aussi dans le relevé (« oui · 1a2b3c4d »).

Comme l'offre gratuite de Supabase n'a pas de sauvegarde, faites-en une chaque mois et gardez-en chacun une copie.

## Exporter et importer (CSV)

**Réglages → Exporter en CSV seul** produit le même CSV que dans la sauvegarde, sans les justificatifs : dépenses et remboursements en cours, puis chaque question ou tâche suivie de ses réponses. **Réglages → Importer un CSV** relit exactement ce format. Séparateur `;`, virgule décimale, dates `AAAA-MM-JJ` (ou `JJ/MM/AAAA` à l'import).

| Colonne | Dépense | Remboursement | Question / Tâche | Réponse |
|---|---|---|---|---|
| `Date` | date de la dépense | date du remboursement | date de création (ignorée à l'import) | date d'envoi (ignorée à l'import) |
| `Type` | `Dépense` ou `Revenu` | `Remboursement` (ou `Pension`, exportée seulement) | `Question` ou `Tâche` (ou `Accord`, exporté seulement) | `Réponse` |
| `Par` | qui a payé (ou reçu, pour un revenu) | qui a remboursé | qui l'a posée | qui a répondu |
| `Description` | ce qui a été payé | libellé (facultatif) | le titre | le titre de la question visée |
| `Catégorie` | `Scolarité`, `Santé`… (sinon `Autre`) | — | la même liste (facultative : sinon celle de la dépense liée, ou `Autre`) | — |
| `Montant (€)` | montant | montant | pour un accord : le montant prévu | — |
| `Part du payeur (%)` | part supportée par celui qui a payé ; pour un revenu, part gardée par celui qui l'a reçu (50 par défaut) | — | pour un accord : la part de celui qui l'a demandé | — |
| `Dû par l’autre (€)`, `Statut` | calculées à l'export (négatif pour un revenu : c'est celui qui l'a reçu qui doit), ignorées à l'import | | | |
| `Note` | note | note | détails | le message |
| `Échéance` | — | — | pour une tâche (facultative) | — |
| `À propos de` | pour un revenu : la dépense qu'il rembourse (mutuelle…) ; pour une dépense, l'accord auquel elle est rattachée (exporté seulement) | — | description d'une dépense à laquelle rattacher la question | — |
| `Justificatif` | nom du fichier dans la sauvegarde ZIP (`oui` dans le CSV seul) ; ignorée à l'import | — | — | — |

- Chacun n'importe que **ce que lui-même a payé, versé ou écrit** : les lignes dont `Par` est l'autre parent sont ignorées (c'est à lui de les importer) ; `Par` vide ou `moi` = vous. Tout arrive **en attente** de validation par l'autre.
- Un fichier fait à la main peut n'avoir que quelques colonnes : au minimum `Date` et `Montant` (sans colonne `Type`, chaque ligne est une dépense). Une colonne inconnue est signalée puis ignorée.
- Un aperçu montre les lignes prêtes, les erreurs (avec le numéro de ligne) et les lignes ignorées avant d'envoyer quoi que ce soit. Une dépense identique à une dépense déjà présente (même date, type, montant et description) est ignorée : réimporter le même fichier n'ajoute rien. Les questions et réponses déjà présentes sont ignorées aussi.
- Une réponse vise une question déjà présente (ou plus haut dans le fichier) ; sinon elle est ignorée, et il suffit de réimporter le fichier plus tard. Les changements de statut (répondue, faite, retirée) ne s'importent pas : ils se font dans l'application.
- Rien ne s'efface : ce qui a été importé par erreur s'annule une par une.

**Données de démonstration** : `demo/demo-parent-1.csv` et `demo/demo-parent-2.csv`, environ 4 mois de frais fictifs, plus des questions, des tâches et leurs réponses. À importer **dans cet ordre** :
1. le parent qui a créé l'espace importe `demo-parent-1.csv` (ses réponses sont ignorées : les questions de l'autre n'existent pas encore) ;
2. l'autre parent importe `demo-parent-2.csv` ;
3. le premier parent **réimporte** `demo-parent-1.csv` : seules ses réponses sont ajoutées, le reste est reconnu comme déjà présent.

Le journal étant définitif, **ne les importez pas dans votre vrai espace** : utilisez un projet Supabase séparé pour une démo.

## Ce que la sécurité garantit (et comment c'est vérifié)

Toutes les règles sont imposées **par la base de données**, pas par l'application : un navigateur modifié ou un appel direct à l'API ne les contourne pas. Elles sont couvertes par `npm test` (46 scénarios sur un vrai Postgres, dont toutes les tentatives ci-dessous, et j'ai vérifié que les principales gardes sont bien détectées : en en désactivant une, un test échoue).

| Tentative d'un parent contre l'autre | Résultat |
|---|---|
| Enregistrer une dépense « au nom de » l'autre | **Refusé** : l'auteur est toujours l'identité authentifiée ; une valeur différente envoyée par le client provoque une erreur |
| Valider sa propre dépense ou valider à la place de l'autre | **Refusé** |
| Mettre en place ou changer seul la validation automatique, ou réécrire son historique | **Refusé** : une proposition ne s'applique que si l'autre parent l'accepte ; règle et historique ne se modifient qu'à travers ces deux étapes, historique en ajout seul |
| Arrêter les comptes seul, à un solde faux, ou revenir sur une période arrêtée (ajout antidaté, correction, annulation, « Pas d'accord » tardif) | **Refusé** : la clôture ne s'applique que si l'autre parent l'accepte, au solde recalculé par la base ; ensuite, toute écriture ou validation jusqu'à cette date est refusée |
| Modifier ou annuler une écriture de l'autre | **Refusé** (seul l'auteur corrige/annule, et jamais en écrasant : nouvelle version) |
| Modifier, supprimer ou réécrire le passé | **Impossible** par l'API ; les triggers bloquent même un `UPDATE`/`DELETE` lancé depuis le tableau de bord |
| Falsifier la date de saisie | **Ignoré** : horodatage serveur |
| Valider ses propres écritures en attendant l'arrivée de l'autre parent | **Refusé** : l'espace peut être utilisé seul, mais tout reste en attente jusqu'à la validation par l'autre parent |
| Rejoindre l'espace avec une autre adresse, ou une 3ᵉ personne | **Refusé** : invitation liée à l'e-mail vérifié, espace fermé à 2, usage unique, expire 7 jours après la dernière écriture du premier parent |
| Marquer comme répondue / faite (ou retirer, rouvrir) une question posée par l'autre | **Refusé** : seul le parent qui a posé la question change son statut |
| Répondre « au nom de » l'autre, ou réécrire / supprimer un message déjà envoyé | **Refusé** : auteur = identité authentifiée ; discussions en ajout seul, comme le journal |
| Rattacher une question à une écriture d'un autre espace | **Refusé** |
| Lire les données d'un autre espace / sans compte | **Refusé** (RLS ; rôle anonyme sans aucun droit) |
| Se connecter avec seulement l'accès à la boîte mail de l'autre | **Refusé** : sans le second facteur (téléphone de l'autre), impossible de se connecter, de valider ou de lire l'espace. Seuls les **rappels par e-mail** déjà reçus montrent les libellés et montants alors en attente ; chacun peut couper les siens |
| Couper les rappels de l'autre, ou lire la clé et la configuration d'envoi | **Refusé** : chacun ne règle que ses propres rappels ; clé (Vault) et configuration (schéma `private`) hors de portée de l'API |
| Injecter du HTML/JS via une description | **Inerte** : tout est affiché comme du texte, et une CSP interdit scripts externes et connexions hors Supabase |

## Limites à connaître honnêtement

1. **Celui qui administre la base ou le dépôt peut tout faire techniquement** (voir « Avant de commencer »). Un administrateur déterminé pourrait, par exemple, insérer une écriture en se faisant passer pour l'autre ; elle serait toutefois **visible** dans le journal de l'autre parent, avec sa date. En plus d'une administration partagée entre les deux parents, le **code de vérification des dépenses** (*Réglages → Vérifier que rien n'a été modifié*, techniquement une empreinte du journal) permet de détecter une réécriture du passé : c'est une empreinte cryptographique de tout l'historique. À événements identiques, les deux parents voient la même. Notez-la ensemble de temps en temps (par exemple à chaque règlement) : si le passé est réécrit, elle change. Un second code, pour les **discussions**, fait de même pour les questions et réponses ; elle est séparée pour que discuter ne change pas le premier. Option la plus stricte : faire héberger le projet par un tiers que les deux jugent neutre (médiateur, proche commun).
2. **Cela ne remplace pas un accord ni un conseil juridique.** L'outil trace et fait valider ; il ne dit pas qui doit quoi au sens du jugement ou de la convention de divorce. Les parts par défaut (50 %) sont proposées, à vous de les convenir.
3. **Pas de sauvegarde automatique sur l'offre gratuite**, et les projets gratuits sont **mis en pause après environ une semaine sans activité** (restaurables depuis le tableau de bord pendant un délai limité). L'usage normal de l'application suffit à l'éviter. Faites une **sauvegarde complète (ZIP)** chaque mois, elle contient aussi les justificatifs, et gardez-en chacun une copie.
4. **Perte du téléphone / de l'application d'authentification** : sans second facteur, pas d'accès. D'où l'intérêt d'en enregistrer deux. Sinon, l'administrateur peut supprimer le facteur de la personne dans Supabase (SQL Editor : `delete from auth.mfa_factors where user_id = (select id from auth.users where email = 'adresse@exemple.fr');`) ; la personne devra tout de même recevoir le code envoyé à **son** e-mail, donc l'administrateur n'obtient pas pour autant l'accès à son compte.
5. **Justificatifs** : photos réduites et débarrassées de leurs métadonnées (GPS) avant envoi, stockées dans un espace privé, non remplaçables. Les deux parents y ont accès.
6. **Données personnelles** : l'espace contient des noms, e-mails, dépenses liées aux enfants. Hébergement en région UE recommandé (étape 1). Les rappels passent par **Brevo** (société française, données hébergées dans l’UE), qui voit donc le contenu de ces e-mails : prénoms, libellés et montants en attente.

## Idées pour la suite
Répartitions pré-remplies par catégorie avec accord des deux, notifications instantanées (nouvelle question, réponse reçue), export des discussions, plusieurs enfants/étiquettes, fermeture de l'espace.

## Développement

```bash
npm install
npm test            # 65 tests : règles de sécurité SQL (PGlite), soldes, import CSV, questions
```
Test d'interface bout en bout (facultatif, nécessite Chrome et `pip install playwright`) :
`python3 -m http.server 8765` dans ce dossier, puis `CHROME_PATH=/usr/bin/google-chrome python3 tests/e2e/run.py`.

**Essayer l'application sur l'ordinateur, sans la vraie base** : `tests/e2e/serve.py` sert l'application en remplaçant Supabase par le faux client des tests (`tests/e2e/fake-supabase.js`, données gardées dans le navigateur). Connexion avec n'importe quelle adresse, code e-mail `123456`, second facteur `654321`.
```bash
npm run serve:demo  # espace de démo déjà rempli (demo/fake-db.json) : se connecter avec camille@exemple.fr ou thomas@exemple.fr
npm run serve       # espace vide : on crée tout soi-même
```
Puis ouvrir http://localhost:8765/ (dans Chrome, outils de développement → mode appareil pour voir le format téléphone). Pour tout effacer et repartir de zéro : http://localhost:8765/reset. `python3 tests/e2e/serve.py --real` sert les fichiers tels quels, donc avec la **vraie** base.

**Captures de démo en format mobile** (nécessite `pip install playwright`) : `npm run demo:shots` crée l'espace de Camille et Thomas, importe les deux CSV de `demo/`, valide la plupart des écritures et écrit 10 captures (1170×2532 px) dans `demo/captures-mobile/` (ignoré par git). Il régénère aussi `demo/fake-db.json`, l'espace servi par `npm run serve:demo`.

**Intégration continue** (`.github/workflows/ci.yml`) : à chaque pull request vers `main` et après chaque fusion, GitHub Actions lance `npm test` (job « Tests ») et le parcours complet dans Chromium (job « Parcours complet dans un navigateur »). Aucun secret n'est utilisé. Pour bloquer la fusion d'une PR dont les tests échouent : **Settings → Rules → Rulesets → Protect main → Require status checks to pass**, puis ajouter les deux vérifications.

`vendor/supabase.js` est une copie de `@supabase/supabase-js` (v2.120.1) pour éviter tout script chargé depuis un tiers. Pour la mettre à jour : `npm update @supabase/supabase-js && cp node_modules/@supabase/supabase-js/dist/umd/supabase.js vendor/`.

Structure : `supabase/schema.sql` (base et sécurité) · `ledger.js` (calcul des soldes, empreinte) · `app.js` (interface) · `sw.js` (hors ligne) · `tests/`.
