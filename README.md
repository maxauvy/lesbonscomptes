# Les Bons Comptes

![Trois écrans de Les Bons Comptes : l'accueil avec le solde et ce qui attend une validation, l'ajout d'une dépense, l'agenda de garde du mois](docs/apercu.png)

**Les frais et la garde des enfants, validés à deux.**

Les Bons Comptes aide deux parents séparés à partager les frais des enfants et à s'organiser pour la garde. Chacun note ce qu'il a payé, l'autre valide, et tous les deux voient le même solde, à jour. L'agenda de garde suit la même règle : rien ne change sans l'accord des deux. C'est une application web qui s'installe sur le téléphone comme une vraie application. Elle est gratuite, sans publicité, et les données restent entre vous deux.

- **Noter une dépense prend quelques secondes** : le montant, ce que c'était, la catégorie, et une photo du ticket si vous voulez.
- **Rien ne compte sans l'accord de l'autre.** Il valide d'un clic, ou répond « Pas d'accord » en expliquant pourquoi.
- **L'agenda de garde se décide à deux** : le rythme, les vacances scolaires, puis chaque changement demandé, accepté ou refusé. Il se suit aussi dans le calendrier du téléphone.
- **On peut poser une question sans contester** (« Remboursée par la mutuelle ? ») et se répartir des tâches.
- **L'historique ne s'efface pas.** Une correction garde l'ancienne version, et les deux parents voient exactement la même chose.
- **Un relevé PDF** peut être montré à un médiateur ou à un avocat, et une sauvegarde complète se télécharge à tout moment.

> L'application ne remplace ni un jugement ni une convention : elle garde une trace et fait valider. C'est à vous de convenir des parts, 50 % par défaut.

**Sommaire** : [Ce que fait l'application](#ce-que-fait-lapplication) · [Avant de commencer](#avant-de-commencer--qui-contrôle-quoi-) · [Installation](#installation-une-seule-personne-environ-20-minutes) · [Mettre à jour](#mettre-à-jour-une-installation-existante) · [Relevé et sauvegarde](#relevé-imprimable-et-sauvegarde-complète) · [CSV](#exporter-et-importer-csv) · [Sécurité](#ce-que-la-sécurité-garantit-et-comment-cest-vérifié) · [Limites](#limites-à-connaître-honnêtement) · [Développement](#développement) · [Licence](#licence)

## Ce que fait l'application

### Au quotidien
- **Dépenses** : chacun note ce qu'il a payé lui-même, avec sa part (moitié-moitié par défaut) et un justificatif s'il le souhaite. L'autre parent valide, ou répond « Pas d'accord » en disant pourquoi. Seul ce qui est validé entre dans le solde. Ce qui attend une réponse est montré à part, et ce qui a reçu un « Pas d'accord » est mis de côté.
- **Plusieurs enfants** : à partir de deux prénoms dans *Réglages → Nos règles*, chaque dépense ou revenu peut indiquer le ou les enfants concernés. On peut ensuite filtrer les dépenses par enfant, et faire un relevé pour un seul. C'est facultatif, et la liste est commune aux deux parents.
- **Recherche** : en haut de *Dépenses*, par mot (description, catégorie, enfant, note, parent, mois…) ou par montant, sans se soucier des accents. Le nombre de résultats et le total dépensé s'affichent.
- **Revenus** : une somme reçue pour les enfants (allocation CAF…) se note aussi. Celui qui l'a reçue en doit sa part à l'autre.
- **Remboursements entre parents** : un virement fait à l'autre se note de la même façon, et l'autre en confirme la réception.
- **Le solde s'explique** : sur l'accueil, « Voir le calcul » montre d'où il vient, ligne par ligne, jusqu'à chaque dépense. Celui qui doit peut y « Noter un remboursement », montant déjà rempli (moins ce que l'autre n'a pas encore confirmé). L'application ne fait pas de virement : elle le note.
- **Corrections** : une correction crée une nouvelle version, à valider à nouveau. Une annulation reste visible dans « Annulées ».
- **Échanges** : poser une question ou confier une tâche. « As-tu pris rendez-vous chez le médecin ? », « Peux-tu acheter les fournitures ? ». Une question peut aussi porter sur une dépense, pour demander une précision sans la contester. Les deux parents échangent dans un fil, mais seul celui qui a posé la question la marque comme répondue ou faite. Celui qui reçoit une tâche peut répondre « C'est fait » d'un geste. Questions et tâches se classent dans les mêmes catégories que les dépenses.
- **À qui de jouer** : dans *Dépenses*, « À traiter » montre ce qui vous attend (à valider, ou à corriger après un « Pas d'accord »), « En attente » ce qui dépend de l'autre parent.
- **Bilan** : dans *Dépenses*, « Bilan » montre les dépenses mois par mois (12 mois au plus), avec la part payée par chacun, et leur répartition par catégorie. Toucher un mois affiche ses catégories.
- **Sur téléphone**, la barre du bas mène à l'accueil, aux dépenses, aux échanges et à l'agenda de garde. Les *Réglages* s'ouvrent en touchant votre prénom, en haut à droite.
- **Sur ordinateur**, à partir de 1080 pixels de large, l'affichage change : menu à gauche, accueil en colonnes, dépenses en tableau (avec un filtre par catégorie). Un volet à droite montre la fiche, la conversation ou le formulaire d'ajout, sans quitter la liste. Dans une fenêtre plus étroite, on retrouve l'affichage du téléphone.
- **Hors ligne**, les ajouts sont gardés sur le téléphone et partent au retour du réseau.

### L'argent qui revient chaque mois
- **Opérations mensuelles** : une dépense ou un revenu régulier (cantine, assurance, allocations) peut vous être reproposé chaque mois sur l'accueil. Un clic pour l'enregistrer, la ligne pour corriger le montant du mois, ou « Pas ce mois-ci ». Rien ne s'enregistre tout seul. La liste se trouve dans *Réglages → Nos règles*.
- **Remboursements par un tiers** (mutuelle, CAF, comité d'entreprise) : depuis une dépense, « Remboursement reçu ». Le parent qui a été remboursé l'enregistre, et le remboursement se partage comme la dépense, si bien qu'au final seul le reste à charge est partagé.
- **Partage par catégorie** : par défaut, tout est partagé moitié-moitié. L'un peut proposer un autre partage pour certaines catégories (Santé 70 / 30…) dans *Réglages → Nos règles*, l'autre l'accepte. Il est alors prérempli à la saisie. On peut toujours en choisir un autre pour une dépense : l'application le signale à celui qui valide. Les dépenses déjà notées ne changent pas.
- **Pension alimentaire**, suivie à part du solde des frais. L'un propose les modalités dans *Réglages → Nos règles* (qui verse, combien, depuis quel mois, avant quel jour), l'autre les accepte. Chaque mois, le parent qui verse enregistre son virement, en une ou plusieurs fois, et l'autre confirme l'avoir reçu. Les retards apparaissent sur l'accueil et dans le relevé. Une révision s'applique à partir du mois choisi, sans toucher aux mois d'avant.

### Décider ensemble
- **Accord avant de dépenser**, pour les frais exceptionnels : dans *Échanges*, « Demander un accord » (pour quoi, montant prévu, votre part, réponse souhaitée avant le…). Seul l'autre parent répond, « D'accord » ou « Pas d'accord » avec une raison. Une fois l'accord donné, chacun peut y rattacher une ou plusieurs dépenses, qui se valident comme les autres. Chaque dépense affiche l'écart avec le montant prévu (« dans l'accord », « 40 € au-dessus »), sans marge imposée : c'est à l'autre parent de juger. L'accord lui-même ne compte dans aucun solde.
- **Validation automatique**, si vous l'acceptez tous les deux : une dépense restée sans aucune réponse pendant 7, 15 ou 30 jours est validée d'office, pour qu'un parent qui ne répond pas ne bloque pas tout. On peut toujours répondre « Pas d'accord » ensuite. La règle ne s'applique et ne change que si l'autre l'accepte, et chaque étape est gardée dans un historique.
- **Arrêter les comptes** : par exemple chaque mois, l'un propose « comptes arrêtés au 30/11, avec tel solde », l'autre accepte. Tout ce qui précède est alors figé : plus rien ne s'ajoute, ne se corrige ni ne se conteste avant cette date. C'est possible une fois que plus rien n'attend de réponse sur la période.

### L'agenda de garde
- **Le rythme** : chez qui sont les enfants, soir par soir, sur un cycle d'une à quatre semaines qui se répète (une semaine sur deux, un week-end sur deux, ou le vôtre), avec l'heure du relais. L'un propose, l'autre accepte ou refuse en disant pourquoi. C'est une vraie alternance : elle ne suit pas les semaines paires et impaires, qui donneraient deux semaines de suite au même parent quand une année compte 53 semaines, comme 2026.
- **Demander un changement** : toucher un jour de l'agenda, choisir les dates (d'un relais à l'autre), et proposer si on veut un échange. L'agenda ne bouge que si l'autre accepte : **un silence ne vaut jamais accord**, même avec la validation automatique des dépenses. Ce qui s'est décidé de vive voix peut être noté jusqu'à 31 jours après.
- **Tout reste** : demandes acceptées, refusées ou retirées, avec les raisons et les dates. L'accueil dit où sont les enfants et quand a lieu le prochain relais. Un document imprimable donne le nombre de soirs chez chacun, mois par mois, et toutes les demandes.
- **Dans votre calendrier** : un lien d'abonnement (iCalendar) montre l'agenda en lecture seule dans le calendrier du téléphone, ou chez un proche, sans compte. Il se met à jour tout seul, sans rien réimporter. Un calendrier abonné n'ayant qu'une couleur, chaque lien en propose deux, un par parent (ou un seul pour tout). On crée un lien par personne et on le coupe quand on veut, ce qui coupe ses calendriers ; on peut aussi réafficher ses propres liens. L'autre parent sait qu'un lien existe et quand il a été créé, mais pas son nom. Le lien ne montre que les jours de garde et les prénoms des parents.
- **Vacances scolaires** : pour la Toussaint, Noël, l'hiver, le printemps et l'été, vous convenez d'un partage par moitié, en entier, par quinzaine (l'été), ou du rythme habituel. On part de « la moitié chacun » et on ne change que les exceptions, avec les vraies dates sous les yeux. Celui qui commence une année passe en second la suivante. L'autre parent voit les dates précises avant d'accepter, et la règle vaut ensuite chaque année. Elle passe devant le rythme ; un changement accepté passe devant elle. Les vacances vont du dernier jour de classe à la veille de la reprise, à l'heure habituelle du relais.
- **Jours fériés** : affichés dans le mois, sans effet sur la garde.
- L'agenda est commun à tous les enfants. Dates officielles des zones A, B, C et de la Corse ; outre-mer, les vacances se demandent comme des changements, tout comme les ponts.

### Garder une trace
- **Rappels par e-mail** quand quelque chose attend votre réponse depuis plus d'un jour, puis tous les 3 jours au plus, et 2 jours avant une validation d'office. Chacun peut couper les siens dans *Réglages → Mon compte*.
- **Relevé imprimable** (PDF) sur une période, et **sauvegarde complète** (ZIP, avec les photos des justificatifs) : voir [plus bas](#relevé-imprimable-et-sauvegarde-complète).
- **Export et import CSV**, et deux **codes de vérification** à comparer de temps en temps entre parents, pour s'assurer que personne n'a modifié le passé (*Réglages → Documents → Vérifier que rien n'a été modifié*).
- **Installation sur le téléphone ou l'ordinateur** : un « Conseil », en bas de l'accueil, explique le geste selon l'appareil. Une fois fermé, il reste dans *Réglages → Mon compte*. Avec Chrome, Edge ou Samsung Internet, un bouton « Installer » suffit. Sur iPhone et iPad : *Partager → Sur l'écran d'accueil*. Avec Safari sur Mac : *Fichier → Ajouter au Dock*. Sur iPhone et sur Mac, il faut se reconnecter une fois dans l'application installée.

---

*La suite s'adresse à la personne qui installe l'application : il faut un compte Supabase et un compte GitHub, gratuits tous les deux, et une vingtaine de minutes.*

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
2. **Settings → Pages → Deploy from a branch → `main` / `(root)`**. L'adresse sera de la forme `https://votre-nom.github.io/nom-du-depot/`. Dans `index.html`, `apercu.html` et `donnees.html`, remplacez l'adresse des balises `og:url` et `og:image` par la vôtre : elles servent à l'aperçu affiché quand on partage le lien.
3. **Authentication → URL Configuration** → *Site URL* = cette adresse, avec le `/` final (le logo des e-mails de code en dépend).

### 6. Activer les e-mails : invitation et rappels (5 minutes)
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

### 7. Activer les notifications (facultatif, 15 minutes)
Une notification sur le téléphone regroupe ce qui attend une réponse : dépenses à valider, « Pas d'accord », échanges, propositions. Elle part **5 minutes après la dernière saisie** de l'autre parent (15 minutes au plus après la première), jamais entre **21 h et 8 h** (heure de Paris : tout part alors à 8 h), et n'indique ni montant ni libellé. Ce qui est annulé ou traité entre-temps n'est pas annoncé. Sans cette étape, l'application fonctionne et ne les propose pas.

1. **Clés** : `node supabase/cles-push.mjs` affiche une clé **publique** et deux blocs **secrets**. Rien n'est écrit sur le disque. À ne faire qu'une fois : changer de clés oblige chacun à réactiver ses notifications.
2. **`config.js`** : copiez-y la clé publique (`VAPID_PUBLIC_KEY`), puis publiez. Les blocs secrets ne vont **jamais** dans le dépôt.
3. **Fonction serveur**, dans un terminal, à la racine du dépôt (`VOTRE-PROJET` = le début de l'URL Supabase) :
   ```bash
   npx supabase login
   # ici, la commande « secrets set » affichée par le script (bloc 2), avec l'adresse de votre application
   npx supabase functions deploy push --project-ref VOTRE-PROJET --no-verify-jwt --use-api
   ```
   `--no-verify-jwt` est nécessaire : c'est la base qui appelle la fonction, pas un parent connecté. La fonction refuse tout appel sans le secret partagé.
4. **SQL Editor** : les deux lignes du bloc 3 (secret dans le Vault, adresse de la fonction).
5. **Essayer** sur chaque téléphone : *Réglages → Mon compte → Notifications → Activer sur cet appareil*, puis *Envoyer un test*. Sur **iPhone** (iOS 16.4 ou plus récent), l'application doit d'abord être installée sur l'écran d'accueil et ouverte depuis son icône.
6. **Allumer l'envoi automatique**, une fois les tests reçus : `update private.push_settings set auto = true;` (et `false` pour tout arrêter).

**Si rien n'arrive** :
- Les derniers envois et la réponse, appareil par appareil (201 = accepté ; gardée quelques heures) :
  `select l.sent_at, l.kind, l.devices, r.status_code, r.content, r.error_msg from private.push_log l left join net._http_response r on r.id = l.request_id order by l.sent_at desc limit 10;`
  Un `status_code` 401 : le secret du Vault et celui de la fonction diffèrent. 500 : il manque un secret à la fonction. Un appareil à 403 : la clé de `config.js` et `VAPID_JWK` ne vont pas ensemble.
- Le test arrive, mais pas le reste : `select jobname, schedule from cron.job;` doit montrer `notifications`. Sinon, relancez `select cron.schedule('notifications', '* * * * *', 'select private.send_pushes()');`. Ce qui attend de partir : `select * from private.push_queue;`.
- Accepté, mais invisible : regardez les réglages de notification du téléphone (mode Concentration, « Ne pas déranger », économie de batterie).

### Le lien vers un calendrier (facultatif, 2 minutes)
Une seconde fonction serveur rend l'agenda de garde au format iCalendar. Il n'y a aucun secret à régler :
```bash
npx supabase functions deploy agenda --project-ref VOTRE-PROJET --no-verify-jwt --use-api
```
`--no-verify-jwt` est nécessaire : un calendrier ne sait pas se connecter. C'est le secret contenu dans chaque lien qui ouvre l'agenda, et lui seul.

**Vérifier** : `https://VOTRE-PROJET.supabase.co/functions/v1/agenda/essai.ics` doit répondre « Lien inconnu. ». Sans cette fonction, un lien créé dans l'application n'ouvre rien. Un lien contient l'adresse du projet : après une restauration dans un projet neuf, il faut en créer de nouveaux.

### 8. Première connexion (à faire ensemble, 5 minutes)
La page d'accueil explique l'application avant toute inscription : comment ça marche, ce qui est garanti, les étapes de l'inscription (dont l'application de codes et pourquoi) et une courte FAQ. À la première arrivée dans l'application, une **visite guidée** en 6 bulles montre le solde, le bouton +, les dépenses, les échanges, l'agenda de garde et les réglages ; elle peut être passée, et revue dans *Réglages*.

**Parent 1**
1. Ouvre l'adresse, saisit son e-mail, entre le code reçu.
2. Scanne le QR code avec une application d'authentification (Google/Microsoft Authenticator, 2FAS, Aegis, Bitwarden…). **Conseil : « Recevoir aussi les codes sur un autre téléphone » dans Réglages → Mon compte**, pour ne pas être bloqué en cas de perte du téléphone.
3. Crée l'espace partagé en indiquant le **prénom** (provisoire) et l'**e-mail de l'autre parent** (vérifiez-le bien).
4. Peut **commencer tout de suite**, sans attendre l'autre parent : tout ce qu'il saisit reste en attente de validation. L'**invitation part toute seule par e-mail** à la création (si l'étape 6 est faite) ; elle dit seulement qui invite, avec le lien et les étapes. L'encart de l'accueil permet de la renvoyer, ou propose un **message tout prêt** (lien + étapes) à envoyer par SMS, WhatsApp ou e-mail. L'invitation est prolongée de 7 jours à chaque écriture, et peut être renouvelée depuis cet encart.

**Parent 2**
1. Ouvre la même adresse, se connecte avec **son** e-mail, configure son second facteur. Sur téléphone, un bouton ouvre directement l'application d'authentification : pas besoin de scanner un QR code.
2. Voit « *Alice (adresse) vous invite…* », **vérifie que l'adresse affichée est bien celle de l'autre parent**, saisit son prénom (celui proposé par l'autre parent est pré-rempli), rejoint l'espace. Si l'autre parent avait déjà commencé, un écran de bienvenue résume ce qui l'attend (nombre de dépenses, total, sa part) avec « Tout valider ».

**Puis, une fois les deux dans l'espace** : Supabase → **Authentication → Sign In / Providers → désactivez « Allow new users to sign up »**. Plus personne d'autre ne pourra créer de compte, même en connaissant l'adresse. Installer sur l'écran d'accueil : l'application le propose elle-même (voir plus haut).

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
- **`supabase/migrations/012_accords.sql`** (après la 011) : l'accord avant de dépenser. Sans elle, l'application fonctionne, sans « Demander un accord » dans *Échanges*.
- **`supabase/migrations/013_enfants.sql`** (après la 012) : la liste des enfants, et le choix d'un ou plusieurs enfants par dépense. Sans elle, l'application fonctionne, sans ce choix.
- **`supabase/migrations/014_partage_par_categorie.sql`** (après la 013) : le partage convenu par catégorie, et le bon chemin vers les réglages dans les e-mails de rappel. Sans elle, l'application fonctionne, sans ce réglage.
- **`supabase/migrations/015_notifications.sql`** (après la 014) : les notifications, puis l'étape 7 de l'installation. Sans elle, l'application fonctionne et ne les propose pas.
- **`supabase/migrations/016_fermeture.sql`** (après la 015) : fermer l'espace d'un commun accord. Sans elle, l'application fonctionne, sans ce réglage.
- **`supabase/migrations/017_titre_notifications.sql`** (après la 016) : le titre des notifications dit ce qui attend, au lieu de répéter le nom de l'application.
- **`supabase/migrations/018_invitation_email.sql`** (après la 017) : l'invitation part toute seule par e-mail, et le premier parent reçoit une notification quand l'autre rejoint l'espace. Sans elle, l'application fonctionne, mais l'invitation reste à envoyer soi-même.
- **`supabase/migrations/019_effacement.sql`** (après la 018) : fonction pour effacer un espace à la demande. Elle n'efface rien par elle-même, et l'application fonctionne sans.
- **`supabase/migrations/020_admin_consulter.sql`** (après la 019) : espace administrateur, consultation. L'application fonctionne sans.
- **`supabase/migrations/021_admin_agir.sql`** (après la 020) : suspendre ou effacer un espace, et dépanner, depuis l'espace administrateur. À passer avant de publier la nouvelle page.
- **`supabase/migrations/022_delai_suspension.sql`** (après la 021) : le délai de validation d'office s'arrête pendant une suspension. L'application fonctionne sans, mais le délai continue alors de courir.
- **`supabase/migrations/023_suivi_sauvegarde.sql`** (après la 022) : date de la dernière sauvegarde de nuit et bouton pour en lancer une, dans l'espace administrateur. L'application fonctionne sans.
- **`supabase/migrations/024_bouton_sauvegarde.sql`** (après la 023) : corrige le bouton « Sauvegarder maintenant ».
- **`supabase/migrations/025_garde.sql`** (après la 024) : agenda de garde. L'application fonctionne sans, l'agenda n'apparaît pas.
- **`supabase/migrations/026_abonnement_garde.sql`** (après la 025) : liens d'abonnement vers un calendrier, et agenda de garde dans l'espace administrateur. Déployez **d'abord** la fonction serveur (« Le lien vers un calendrier ») : l'application propose les liens dès que la migration est passée. Elle fonctionne sans.
- **`supabase/migrations/027_vacances.sql`** (après la 026) : partage des vacances scolaires dans l'agenda de garde. L'application fonctionne sans, et ne le propose pas.
- **`supabase/migrations/028_calendrier_par_parent.sql`** (après la 027) : un calendrier abonné par parent. Redéployez aussi la fonction serveur « agenda », **avant** de publier l'application : sans elles, les nouveaux liens n'ouvrent rien. Les anciens continuent de fonctionner.
- **`supabase/migrations/029_liens_reaffichables.sql`** (après la 028) : réafficher ses liens vers l'agenda, et cacher leur nom à l'autre parent. L'application fonctionne sans. Les liens créés avant ne peuvent pas être réaffichés.

Si votre base a été créée **avant** l'arrivée des questions / tâches, exécutez une fois **`supabase/migrations/002_questions.sql`** (SQL Editor → New query → coller → Run), puis publiez le nouveau code. Tant que ce n'est pas fait, l'onglet « Questions » l'indique et le reste de l'application fonctionne normalement. Une nouvelle installation n'en a pas besoin : `schema.sql` contient déjà tout.

### Ajouter une année de vacances
Une fois par an, quand le ministère a publié les dates. Sans elles, le rythme habituel s'applique pendant les vacances : l'agenda dit jusqu'où les dates sont connues, et l'espace administrateur prévient quatre mois avant qu'une zone soit à court.
1. `node supabase/vacances.mjs` affiche les dates officielles (data.education.gouv.fr).
2. Dans une nouvelle migration, et à l'identique dans `schema.sql`, redéfinissez `private.school_holidays()` avec ces lignes. **Gardez les années passées** : l'agenda des mois écoulés en dépend.

## Relevé imprimable et sauvegarde complète

**Réglages → Documents → Relevé imprimable (PDF)** : on choisit une période (tout, cette année, l'année dernière, le mois dernier, ou deux dates), puis *Imprimer ou enregistrer en PDF*. Le relevé, présentable à un tiers (médiateur, avocat…), contient :
- une synthèse : solde au début et à la fin de la période, ce que chacun a payé et ce qui reste à sa charge après partage, les remboursements ;
- les dépenses et remboursements validés, avec **qui les a validés et quand** (ou « d'office ») ;
- ce qui attend une validation, les « Pas d'accord » avec leur motif, et ce qui a été annulé ;
- le code de vérification, que l'autre parent peut comparer avec le sien pour confirmer que le relevé n'a pas été retouché.

À partir de deux enfants, le relevé peut se limiter à **un seul enfant** : ses dépenses et revenus, avec ce que chacun a payé et ce qui reste à sa charge. Une dépense commune à plusieurs enfants y figure en entier. Il n'indique pas de solde, car les remboursements entre parents portent sur l'ensemble des frais, et il signale combien de dépenses n'ont pas d'enfant précisé.

**Réglages → Documents → Échanges imprimables (PDF)** : les questions, tâches et demandes d'accord de la période, avec toutes les réponses, mot pour mot et datées, et le code de vérification des discussions. Un échange actif pendant la période y figure en entier.

**Réglages → Documents → Agenda de garde imprimable (PDF)** : le nombre de soirs convenus chez chacun, mois par mois, et toutes les demandes avec leur réponse.

**Réglages → Documents → Sauvegarde complète (ZIP)** télécharge une archive avec :
- `LISEZMOI.txt` ;
- le **CSV** décrit ci-dessous, réimportable ;
- `releve-AAAA-MM-JJ.html` : le relevé de tout l'historique, à ouvrir dans un navigateur, avec des liens vers les justificatifs ;
- `echanges-AAAA-MM-JJ.html` : tous les échanges, dans la même présentation que le document imprimable ;
- `garde-AAAA-MM-JJ.html` : l'agenda de garde et toutes ses demandes, si vous l'utilisez ;
- `justificatifs/` : **toutes les photos et PDF joints**, toutes versions comprises, nommés « date description (code).jpg ». Le code court figure aussi dans le relevé (« oui · 1a2b3c4d »).

L'administrateur peut aussi mettre en place une **sauvegarde automatique** chiffrée de tous les espaces, chaque nuit, dans Dropbox : voir [`sauvegarde/README.md`](sauvegarde/README.md). Elle ne remplace pas la vôtre : faites-en une chaque mois et gardez-en chacun une copie.

## Fermer l'espace

Quand il n'y a plus de frais à partager : **Réglages → Nos règles → Fermer l'espace**. L'un propose, l'autre accepte, comme pour les autres règles.
- **Avant** : plus rien ne doit attendre de réponse. L'application indique ce qui restera : le solde, les « Pas d'accord », les échanges en cours. Un solde non nul n'empêche pas de fermer : les deux parents l'acceptent tel quel, et il est figé.
- **Après** : tout est en lecture seule, pour les deux, et reste téléchargeable (relevé, échanges, sauvegarde). Plus de rappel ni de retard de pension.
- **Rouvrir** : possible à tout moment, là aussi si les deux sont d'accord. Chaque étape est gardée dans l'historique.

Un parent ne peut avoir qu'un espace à la fois, même fermé. Rien n'est effacé : pour supprimer vraiment les données, c'est l'administrateur du projet Supabase qui doit le faire.

## Espace administrateur

`admin.html` (à la suite de l'adresse de l'application) montre les comptes, les espaces, leur activité et les envois en échec. Elle n'affiche **que des adresses, des dates et des comptages** : aucune dépense, aucun montant, aucun échange, aucun jour de garde, aucun prénom. Pour l'agenda de garde, elle indique s'il est utilisé, le nombre de demandes et de liens de calendrier actifs, et la date de dernière lecture. La page est publique mais vide ; c'est la base qui vérifie, à chaque appel, que le compte est administrateur et a saisi son code de sécurité.

Pour ajouter un administrateur :
1. Choisissez une **adresse réservée à cet usage**, différente de celle d'un parent. Un alias (`nom+admin@…`) convient.
2. Ouvrez `admin.html`, connectez-vous avec cette adresse et enregistrez l'application de codes. La page répond « Accès refusé » : c'est normal.
3. Dans **SQL Editor** (la commande doit répondre avec une ligne) :
   ```sql
   insert into private.admins (user_id) select id from auth.users where email = 'adresse@exemple.fr' returning *;
   ```
4. Revenez sur la page et appuyez sur « Réessayer ».

Pour retirer l'accès : `delete from private.admins where user_id = (select id from auth.users where email = 'adresse@exemple.fr');`. La session est séparée de celle de l'application, et se termine en fermant l'onglet ou après 30 minutes sans activité.

### Ce qu'on peut y faire

Le bouton « Gérer » d'un espace permet de :
- **suspendre** : lecture seule, avec un bandeau. Les parents peuvent toujours tout consulter et télécharger leur sauvegarde. Les rappels s'arrêtent, et le délai de validation d'office aussi : il reprend où il en était quand l'espace est rétabli ;
- **effacer** : voir « Effacer un espace » ;
- **renvoyer une invitation** ;
- **réinitialiser le code de sécurité** d'une personne qui a perdu son téléphone. **Vérifiez d'abord que la demande vient d'elle, par un autre moyen que l'e-mail** : quelqu'un qui a pris le contrôle de sa boîte mail ferait la même demande.

La partie « Sauvegarde » donne la date de la dernière [sauvegarde de nuit](sauvegarde/README.md) réussie, signale un retard de plus de 36 heures, et permet d'en lancer une si le jeton GitHub est configuré.

Effacer et réinitialiser exigent un code de sécurité saisi à l'instant. Chaque action est notée dans le journal, sans adresse.

## Effacer un espace

La page publique « Vos données » (`donnees.html`) indique à qui écrire pour faire effacer un espace. **Si vous installez votre propre copie, adaptez cette page** : nom, contact, mention « en test » (aussi dans `testNotice`, `app.js`), pays d'hébergement, services utilisés.

À la réception d'une demande (réponse sous un mois au plus) :
1. Vérifiez qu'elle vient de l'adresse du compte. Si l'autre parent a rejoint l'espace, **prévenez-le** et laissez-lui le temps de télécharger sa sauvegarde ou de s'y opposer.
2. Dans l'espace administrateur, « Gérer », puis **« Programmer l'effacement »** : l'espace est suspendu et les parents reçoivent un e-mail. Si la page dit qu'un e-mail n'a pas pu partir, écrivez vous-même.
3. Sept jours plus tard, revenez l'**effacer définitivement** : rien ne s'efface tout seul. D'ici là, vous pouvez annuler. « Effacer tout de suite » ne prévient personne : à réserver aux espaces de test.

**En secours, sans la page :**
1. Dans **SQL Editor**, regardez ce qui serait effacé. Cette commande n'efface rien :
   ```sql
   select * from private.erase_household('adresse@exemple.fr');
   ```
2. S'il reste des justificatifs, effacez dans **Storage → receipts** le dossier indiqué.
3. Effacez pour de bon. **C'est irréversible** et cela concerne les comptes des deux parents :
   ```sql
   select * from private.erase_household('adresse@exemple.fr', true);
   ```

Pour retirer seulement l'adresse d'une personne invitée qui n'a pas rejoint : `delete from public.invitations where email = 'adresse@exemple.fr' and used_at is null;` puis `delete from private.invitation_log where email = 'adresse@exemple.fr';`

## Exporter et importer (CSV)

**Réglages → Documents → Exporter seulement le CSV** produit le même CSV que dans la sauvegarde, sans les justificatifs : dépenses et remboursements en cours, puis chaque question ou tâche suivie de ses réponses. **Réglages → Documents → Importer un CSV** relit exactement ce format. Séparateur `;`, virgule décimale, dates `AAAA-MM-JJ` (ou `JJ/MM/AAAA` à l'import).

| Colonne | Dépense | Remboursement | Question / Tâche | Réponse |
|---|---|---|---|---|
| `Date` | date de la dépense | date du remboursement | date de création (ignorée à l'import) | date d'envoi (ignorée à l'import) |
| `Type` | `Dépense` ou `Revenu` | `Remboursement` (ou `Pension`, exportée seulement) | `Question` ou `Tâche` (ou `Accord`, exporté seulement) | `Réponse` |
| `Par` | qui a payé (ou reçu, pour un revenu) | qui a remboursé | qui l'a posée | qui a répondu |
| `Description` | ce qui a été payé | libellé (facultatif) | le titre | le titre de la question visée |
| `Catégorie` | `Scolarité`, `Santé`… (sinon `Autre`) | — | la même liste (facultative : sinon celle de la dépense liée, ou `Autre`) | — |
| `Enfants` | prénoms de la liste des Réglages, séparés par des virgules (facultatif) ; un prénom inconnu est signalé puis ignoré | — | — | — |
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

**Données de démonstration** : `demo/demo-parent-1.csv` et `demo/demo-parent-2.csv`, environ 4 mois de frais fictifs pour deux enfants, plus des questions, des tâches et leurs réponses. Ajoutez d'abord **Léa** et **Tom** dans *Réglages → Nos règles* (sinon les prénoms sont ignorés), puis importez **dans cet ordre** :
1. le parent qui a créé l'espace importe `demo-parent-1.csv` (ses réponses sont ignorées : les questions de l'autre n'existent pas encore) ;
2. l'autre parent importe `demo-parent-2.csv` ;
3. le premier parent **réimporte** `demo-parent-1.csv` : seules ses réponses sont ajoutées, le reste est reconnu comme déjà présent.

Le journal étant définitif, **ne les importez pas dans votre vrai espace** : utilisez un projet Supabase séparé pour une démo.

## Ce que la sécurité garantit (et comment c'est vérifié)

Toutes les règles sont imposées **par la base de données**, pas par l'application : un navigateur modifié ou un appel direct à l'API ne les contourne pas. Elles sont couvertes par `npm test` (71 scénarios sur un vrai Postgres, dont toutes les tentatives ci-dessous, et j'ai vérifié que les principales gardes sont bien détectées : en en désactivant une, un test échoue).

| Tentative d'un parent contre l'autre | Résultat |
|---|---|
| Enregistrer une dépense « au nom de » l'autre | **Refusé** : l'auteur est toujours l'identité authentifiée ; une valeur différente envoyée par le client provoque une erreur |
| Valider sa propre dépense ou valider à la place de l'autre | **Refusé** |
| Mettre en place ou changer seul la validation automatique, ou réécrire son historique | **Refusé** : une proposition ne s'applique que si l'autre parent l'accepte ; règle et historique ne se modifient qu'à travers ces deux étapes, historique en ajout seul |
| Arrêter les comptes seul, à un solde faux, ou revenir sur une période arrêtée (ajout antidaté, correction, annulation, « Pas d'accord » tardif) | **Refusé** : la clôture ne s'applique que si l'autre parent l'accepte, au solde recalculé par la base ; ensuite, toute écriture ou validation jusqu'à cette date est refusée |
| Ouvrir l'espace administrateur avec un compte de parent, ou se nommer administrateur | **Refusé** par la base : liste remplie uniquement dans le SQL Editor, second facteur exigé |
| Profiter d'une session d'administrateur restée ouverte pour effacer un espace ou réinitialiser un code | **Refusé** : code de sécurité saisi depuis moins de 5 minutes, et adresse d'un parent à retaper. Les fichiers d'un espace ne s'ouvrent à l'administrateur qu'une fois son effacement confirmé, pour une heure |
| Se servir de l'invitation pour envoyer des e-mails en nombre ou un message de son cru | **Limité** : texte écrit par la base, prénom sans lien possible, 10 minutes entre deux envois à une adresse, 5 par jour et par espace, 50 par jour en tout |
| Fermer l'espace seul, à un solde qui a changé, ou y écrire une fois fermé | **Refusé** : fermeture et réouverture demandent l'accord de l'autre parent, le solde est recalculé par la base, et l'espace fermé refuse toute écriture, validation, réponse, règle ou justificatif |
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
| Voir ou supprimer les appareils de l'autre, lui envoyer une notification de son cru, ou lire le secret d'envoi | **Refusé** : chacun ne voit et ne gère que ses appareils, le texte est toujours écrit par la base, le secret (Vault) et la configuration sont hors de portée de l'API |
| Lire les notifications de l'autre sur un appareil partagé | **Évité** : se déconnecter désabonne l'appareil, et un appareil n'appartient qu'à un seul compte à la fois |
| Changer après coup l'enfant concerné par une dépense | **Impossible** : le prénom est enregistré avec la dépense, qui ne se modifie pas. Chaque parent peut compléter ou réduire la liste des prénoms proposés, mais cela ne change rien aux dépenses passées |
| Changer seul l'agenda de garde, répondre à sa propre demande, accepter une demande devenue sans objet, ou effacer un refus | **Refusé** : seul l'autre parent répond, une seule fois ; la base compare l'agenda à ce qu'il était au moment de la demande ; demandes et réponses en ajout seul |
| Lire l'agenda de garde avec un lien deviné ou coupé, voir ou couper celui de l'autre | **Refusé** : le secret fait 64 caractères, seul son auteur peut le revoir, et il est effacé quand le lien est coupé. Un lien ne donne accès qu'à l'agenda, en lecture seule. Qui administre la base peut lire les liens, mais il y voit déjà l'agenda |
| Injecter du HTML/JS via une description | **Inerte** : tout est affiché comme du texte, et une CSP interdit scripts externes et connexions hors Supabase |

## Limites à connaître honnêtement

1. **Celui qui administre la base ou le dépôt peut tout faire techniquement** (voir « Avant de commencer »). Un administrateur déterminé pourrait, par exemple, insérer une écriture en se faisant passer pour l'autre ; elle serait toutefois **visible** dans le journal de l'autre parent, avec sa date. En plus d'une administration partagée entre les deux parents, le **code de vérification des dépenses** (*Réglages → Documents → Vérifier que rien n'a été modifié*, techniquement une empreinte du journal) permet de détecter une réécriture du passé : c'est une empreinte cryptographique de tout l'historique. À événements identiques, les deux parents voient la même. Notez-la ensemble de temps en temps (par exemple à chaque règlement) : si le passé est réécrit, elle change. Un second code, pour les **discussions**, fait de même pour les questions et réponses ; elle est séparée pour que discuter ne change pas le premier. Option la plus stricte : faire héberger le projet par un tiers que les deux jugent neutre (médiateur, proche commun).
2. **Cela ne remplace pas un accord ni un conseil juridique.** L'outil trace et fait valider ; il ne dit pas qui doit quoi au sens du jugement ou de la convention de divorce. Les parts par défaut (50 %) sont proposées, à vous de les convenir.
3. **Pas de sauvegarde automatique sur l'offre gratuite** de Supabase, sauf à mettre en place [celle de ce dépôt](sauvegarde/README.md), et les projets gratuits sont **mis en pause après environ une semaine sans activité** (restaurables depuis le tableau de bord pendant un délai limité). L'usage normal de l'application suffit à l'éviter. Faites une **sauvegarde complète (ZIP)** chaque mois, elle contient aussi les justificatifs, et gardez-en chacun une copie.
4. **Perte du téléphone / de l'application d'authentification** : sans second facteur, pas d'accès. D'où l'intérêt d'en enregistrer deux. Sinon, l'administrateur peut réinitialiser son code depuis l'espace administrateur, ou dans Supabase (SQL Editor : `delete from auth.mfa_factors where user_id = (select id from auth.users where email = 'adresse@exemple.fr');`) ; la personne devra tout de même recevoir le code envoyé à **son** e-mail, donc l'administrateur n'obtient pas pour autant l'accès à son compte.
5. **Justificatifs** : photos réduites et débarrassées de leurs métadonnées (GPS) avant envoi, stockées dans un espace privé, non remplaçables. Les deux parents y ont accès.
6. **Données personnelles** : l'espace contient des noms, e-mails, dépenses liées aux enfants. Hébergement en région UE recommandé (étape 1). La page « Vos données » (`donnees.html`) l'explique aux utilisateurs, et un espace peut être effacé à la demande (voir « Effacer un espace »). Les rappels passent par **Brevo** (société française, données hébergées dans l’UE), qui voit donc le contenu de ces e-mails : prénoms, libellés et montants en attente. Les **notifications** passent par le service du navigateur (Apple, Google, Mozilla ou Microsoft) : leur contenu est chiffré de bout en bout jusqu'à l'appareil, ces services voient seulement qu'un message part et quand.
7. **Lien vers un calendrier** : qui a le lien voit l'agenda, et peut le transmettre. Le service de calendrier (Google, Apple…) en reçoit une copie. Couper un lien arrête les mises à jour, mais n'efface pas ce qui a déjà été copié. C'est aussi ce service qui choisit quand il se met à jour : de quelques heures à plus d'un jour.

## Développement

```bash
npm install
npm test            # 144 tests : règles de sécurité SQL (PGlite), soldes, import CSV, questions, accords
```
Test d'interface bout en bout (facultatif, nécessite Chrome et `pip install playwright`) :
`python3 -m http.server 8765` dans ce dossier, puis `CHROME_PATH=/usr/bin/google-chrome python3 tests/e2e/run.py`.

**Essayer l'application sur l'ordinateur, sans la vraie base** : `tests/e2e/serve.py` sert l'application en remplaçant Supabase par le faux client des tests (`tests/e2e/fake-supabase.js`, données gardées dans le navigateur). Connexion avec n'importe quelle adresse, code e-mail `123456`, second facteur `654321`.
```bash
npm run serve:demo  # espace de démo déjà rempli (demo/fake-db.json) : se connecter avec camille@exemple.fr ou julien@exemple.fr
npm run serve       # espace vide : on crée tout soi-même
```
Puis ouvrir http://localhost:8765/ (dans Chrome, outils de développement → mode appareil pour voir le format téléphone). Pour tout effacer et repartir de zéro : http://localhost:8765/reset. `python3 tests/e2e/serve.py --real` sert les fichiers tels quels, donc avec la **vraie** base.

**Page publique « À quoi ça ressemble »** (`apercu.html`, liée depuis la page d'accueil) : un mois raconté avec Camille et Julien, en huit étapes, sans compte et sans aucun appel à la base. Les captures de `apercu/` se refont avec `npm run apercu:captures` (nécessite `pip install playwright`), à relancer quand un de ces écrans change.

**Image d'en-tête du README** (nécessite `pip install playwright`) : `npm run readme:image` refait `docs/apercu.png` à partir de l'application, avec le faux Supabase. À relancer quand l'accueil, l'ajout ou l'agenda changent.

**Visuels pour les réseaux** (nécessite `pip install playwright`) : `npm run visuels` refait `visuels/` (carrousel, post, story, bannière et image d'aperçu des liens) à partir des captures de `apercu/`. Le logo et la photo de profil ne sont pas touchés.

**Captures de démo en format mobile** (nécessite `pip install playwright`) : `npm run demo:shots` crée l'espace de Camille et Julien, importe les deux CSV de `demo/`, valide la plupart des écritures et écrit 10 captures (1170×2532 px) dans `demo/captures-mobile/` (ignoré par git). Il régénère aussi `demo/fake-db.json`, l'espace servi par `npm run serve:demo`.

**Intégration continue** (`.github/workflows/ci.yml`) : à chaque pull request vers `main` et après chaque fusion, GitHub Actions lance `npm test` (job « Tests ») et les parcours dans Chromium (job « Parcours complet dans un navigateur ») et un essai de sauvegarde puis de restauration sur un vrai Postgres (job « Sauvegarde et restauration »). Aucun secret n'est utilisé. Pour bloquer la fusion d'une PR dont les tests échouent : **Settings → Rules → Rulesets → Protect main → Require status checks to pass**, puis ajouter les trois vérifications.

**Numéro de version** : dès qu'un fichier de l'application change, augmentez-le aux deux endroits, `CACHE` dans `sw.js` et `VERSION` dans `app.js`. L'application compare son numéro à celui de `sw.js` en ligne, au démarrage et quand on y revient (toutes les 10 minutes au plus). S'il est plus récent, l'accueil affiche « Une nouvelle version est prête » ; Réglages → Mon compte montre la version et permet de vérifier. Elle ne se recharge jamais seule, pour ne pas perdre une saisie. `npm test` vérifie que les deux numéros sont égaux, et la CI qu'ils ont augmenté (`node tests/version.mjs origin/main`).

`vendor/supabase.js` est une copie de `@supabase/supabase-js` (v2.120.1) pour éviter tout script chargé depuis un tiers. Pour la mettre à jour : `npm update @supabase/supabase-js && cp node_modules/@supabase/supabase-js/dist/umd/supabase.js vendor/`, puis reporter la version et, si elles ont changé, les licences dans `vendor/LICENCES.txt`.

Structure : `supabase/schema.sql` (base et sécurité) · `ledger.js` (calcul des soldes, empreinte) · `agenda.js` (calcul de l'agenda de garde) · `app.js` (interface) · `sw.js` (hors ligne, notifications) · `supabase/functions/push/` (envoi des notifications) · `supabase/functions/agenda/` (agenda de garde pour un calendrier) · `sauvegarde/` et `supabase/functions/sauvegarde/` (sauvegarde de nuit) · `tests/`.

## Licence

Copyright © 2026 Maxime Auvy.

Les Bons Comptes est un logiciel libre, sous licence [GNU AGPL](LICENSE), version 3 ou, à votre choix, toute version ultérieure. Il est fourni sans aucune garantie. En résumé (seul le texte de la licence fait foi) :

- **Vous pouvez** l'installer, l'utiliser, le relire, le modifier et le redistribuer.
- **Si vous distribuez une version modifiée, ou la proposez en ligne à d'autres personnes**, l'autre parent compris, vous devez leur donner accès à son code, sous la même licence. Le plus simple : publiez-la dans un dépôt public et indiquez son adresse dans `config.js` (`SOURCE_URL`). C'est elle qu'ouvre le lien « Code source » de l'application.

`vendor/supabase.js` vient de Supabase et garde [ses propres licences](vendor/LICENCES.txt).
