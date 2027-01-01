# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

**Utilisateurs principaux : deux parents séparés**, qui partagent les frais et la garde de leurs enfants. Le produit s'adresse à tous, y compris quand la relation est tendue : il doit rester neutre et utilisable sans bonne entente. Les parents qui s'entendent bien en profitent aussi.

- **Celui qui commence** crée l'espace et peut noter des dépenses avant que l'autre ne l'ait rejoint.
- **Celui qui est invité** n'a pas choisi l'outil. Il doit pouvoir comprendre ce qui l'attend et vérifier qui l'invite avant de s'engager.

Ce qu'ils viennent faire : noter une dépense en quelques secondes, répondre à ce qui attend leur accord, savoir qui doit combien, savoir chez qui sont les enfants.

**Lecteurs occasionnels** : un médiateur ou un avocat, à qui un parent remet le relevé PDF.

**Administrateur** : la personne qui gère l'application (`admin.html`), ou celle qui installe sa propre copie.

## Product Purpose

Les Bons Comptes aide deux parents séparés à partager les frais des enfants et à s'organiser pour la garde. Chacun note ce qu'il a payé, l'autre valide, et tous les deux voient le même solde. L'agenda de garde suit la même règle.

**Réussite visée** : une ouverture au public. Des parents inconnus du créateur s'inscrivent seuls, sans aide, et utilisent l'application dans la durée, soit sur la version hébergée, avec un paiement ou un abonnement envisagé, soit sur leur propre installation.

**Situation actuelle** (janvier 2027) : en test, gratuite, gérée bénévolement par un particulier, pas encore ouverte à un large public.

## Positioning

**Rien ne compte sans l'accord de l'autre.** Cette règle vaut pour les dépenses comme pour la garde. Elle est imposée par la base de données, pas seulement par l'interface : aucun parent ne peut valider à la place de l'autre ni réécrire le passé.

Le code est libre (AGPL-3.0 ou ultérieure) : chacun peut le relire et l'installer chez soi.

## Operating Context

- **Téléphone d'abord**, souvent pour un geste bref : noter une dépense, photographier un ticket, valider. À partir de 1080 px de large, l'affichage passe en colonnes avec un volet latéral.
- **Application web installable** (PWA). Les ajouts faits hors ligne partent au retour du réseau.
- **Usage asynchrone** : les deux parents ne sont pas là en même temps. Rappels par e-mail et notifications facultatives signalent ce qui attend une réponse ; aucune notification entre 21 h et 8 h, et elles n'indiquent ni montant ni libellé.
- **Connexion** : code reçu par e-mail, puis second facteur obligatoire. Pas de mot de passe.
- **Documents qui sortent de l'application** : relevé PDF, document de garde imprimable, sauvegarde ZIP avec justificatifs, CSV, calendrier en abonnement.

## Capabilities and Constraints

**Fonctions en place** : dépenses, revenus, remboursements entre parents et par un tiers, opérations mensuelles, partage par catégorie, pension alimentaire suivie à part, questions et tâches, accord avant dépense, validation automatique facultative, arrêt des comptes, bilan, agenda de garde (rythme, changements, vacances scolaires, jours fériés). Détail dans `README.md`.

**Règles du produit**
- Un espace réunit deux parents, à égalité : tous deux voient la même chose. Une troisième personne ne peut pas le rejoindre.
- Seul ce qui est validé entre dans le solde. Ce qui attend ou a reçu un « Pas d'accord » est montré à part.
- L'historique ne s'efface pas : une correction crée une nouvelle version, une annulation reste visible.
- Pour la garde, un silence ne vaut jamais accord. Pour les dépenses, la validation sans réponse n'existe que si les deux l'ont acceptée.
- L'application note les remboursements ; elle ne fait pas de virement.
- Elle ne remplace ni un jugement, ni une convention, ni un conseil juridique.

**Contraintes techniques confirmées**
- HTML, CSS et JavaScript simples, sans framework ni étape de build.
- Rien n'est chargé depuis un tiers : ni police, ni script, ni mesure d'audience. Une politique de sécurité (CSP) stricte l'impose ; les données passent par Supabase.
- Tout changement d'un fichier de l'application augmente la version dans `sw.js` et `app.js`.
- Tout changement de schéma passe par une migration dans `supabase/migrations/`.

**Vocabulaire de l'interface** : « dépense », « remboursement », « Pas d'accord » (et non « contester »), « ticket ou facture » (justificatif), « code de sécurité » et « application de codes » (second facteur), « code de vérification » (empreinte). Le CSV emploie les mêmes mots.

**Non décidé**
- Modèle payant : paiement unique ou abonnement, prix, ce qui resterait gratuit, qui paie (un parent ou les deux). Ne rien annoncer avant décision.
- Les textes publics disent aujourd'hui « gratuite, sans publicité ». Exact à ce jour, à revoir si le paiement est décidé. Ne pas promettre que ce sera toujours gratuit.
- Parcours d'auto-hébergement : il demande aujourd'hui un compte Supabase, un compte GitHub et une vingtaine de minutes. Le niveau d'aide visé n'est pas fixé.
- Date et conditions de sortie de la phase de test.

## Brand Commitments

À préserver dans tout travail de design :
- **Le nom et le logo** : « Les Bons Comptes », le logo aux deux points (`icons/logo.svg`) et ses déclinaisons (`visuels/`).
- **Une couleur par parent** : chacun garde la sienne partout, et l'interface prend celle de la personne connectée.
- **Le ton et les mots** : français simple, vouvoiement, sans jargon comptable, avec le vocabulaire ci-dessus.

Phrase de présentation actuelle : « Les frais et la garde des enfants, validés à deux. »

## Evidence on Hand

- Récit en huit étapes avec Camille et Julien, parents fictifs : `apercu.html`, captures réelles de l'application dans `apercu/`.
- Espace de démonstration rempli : `npm run serve:demo` (`demo/fake-db.json`, `demo/*.csv`).
- Visuels de présentation : `visuels/`, `docs/apercu.png`.
- Garanties de sécurité, chacune décrite dans `README.md` et couverte par `npm test`.
- Page sur les données personnelles, limites comprises : `donnees.html`.

**N'existe pas, à ne pas inventer** : témoignages, nombre d'utilisateurs, notes, presse, partenaires, caution de médiateurs ou d'avocats, valeur juridique reconnue, tarifs.

## Product Principles

1. **Ne jamais prendre parti.** Les deux parents ont les mêmes droits et la même information ; les mots restent factuels, même en cas de désaccord.
2. **L'accord est explicite.** On voit toujours ce qui est validé, ce qui attend, et de qui on attend une réponse.
3. **Le geste courant reste court.** Noter ou valider prend quelques secondes ; les règles plus riches restent facultatives.
4. **Tout s'explique et se retrouve.** Un solde se détaille jusqu'à chaque dépense, et rien ne disparaît sans trace.
5. **Dire les limites honnêtement.** Ce que l'application ne fait pas, et ce que l'administrateur peut voir, est écrit clairement.

## Accessibility & Inclusion

Aucune norme cible n'est encore fixée (non décidé). L'existant à ne pas dégrader : thèmes clair et sombre, réduction des animations respectée, focus clavier visible, libellés pour lecteurs d'écran.
