---
name: Les Bons Comptes
description: Les frais et la garde des enfants, validés à deux
colors:
  lagon: "#13777a"
  lagon-encre: "#ffffff"
  lagon-doux: "#dcefee"
  lagon-texte: "#0f6466"
  mimosa: "#e2a21f"
  mimosa-encre: "#2b1f00"
  mimosa-doux: "#fbefd3"
  mimosa-texte: "#855a00"
  papier: "#faf7f1"
  surface: "#ffffff"
  encre: "#1f2a30"
  encre-douce: "#5d6870"
  trait: "#e8e2d6"
  accord: "#1b6f55"
  accord-fond: "#dcefe7"
  desaccord: "#b3261e"
  desaccord-fond: "#fbe5e2"
  attente: "#6b5200"
  attente-fond: "#f8edc9"
  lagon-nuit: "#3bb5b0"
  lagon-encre-nuit: "#04201f"
  lagon-doux-nuit: "#15393a"
  lagon-texte-nuit: "#7fd6d1"
  mimosa-nuit: "#f0b941"
  mimosa-encre-nuit: "#261b00"
  mimosa-doux-nuit: "#3a2e10"
  mimosa-texte-nuit: "#f3cd74"
  papier-nuit: "#111719"
  surface-nuit: "#1a2225"
  encre-nuit: "#e9efed"
  encre-douce-nuit: "#9aaaa8"
  trait-nuit: "#2a3437"
  accord-nuit: "#7fd3b4"
  accord-fond-nuit: "#14342b"
  desaccord-nuit: "#f6a59c"
  desaccord-fond-nuit: "#3b1916"
  attente-nuit: "#f1d27a"
  attente-fond-nuit: "#352b0e"
typography:
  display:
    fontFamily: "ui-rounded, 'SF Pro Rounded', Nunito, system-ui, sans-serif"
    fontSize: "2.75rem"
    fontWeight: 800
    lineHeight: 1.1
    letterSpacing: "-0.03em"
    fontFeature: "tnum"
  headline:
    fontFamily: "ui-rounded, 'SF Pro Rounded', Nunito, system-ui, sans-serif"
    fontSize: "1.6rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.01em"
  title:
    fontFamily: "ui-rounded, 'SF Pro Rounded', Nunito, system-ui, sans-serif"
    fontSize: "1.1rem"
    fontWeight: 700
    lineHeight: 1.45
  body:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.45
  amount:
    fontFamily: "ui-rounded, 'SF Pro Rounded', Nunito, system-ui, sans-serif"
    fontSize: "1.02rem"
    fontWeight: 700
    lineHeight: 1.45
    fontFeature: "tnum"
  label:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.92rem"
    fontWeight: 600
    lineHeight: 1.45
  caption:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"
    fontSize: "0.85rem"
    fontWeight: 400
    lineHeight: 1.45
  mono:
    fontFamily: "ui-monospace, Menlo, Consolas, monospace"
    fontSize: "0.9rem"
rounded:
  sm: "10px"
  md: "14px"
  lg: "22px"
  pill: "999px"
components:
  button:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.encre}"
    rounded: "{rounded.pill}"
    padding: "0.65rem 1.1rem"
    height: "3.1rem"
  button-primary:
    backgroundColor: "{colors.lagon}"
    textColor: "{colors.lagon-encre}"
    rounded: "{rounded.pill}"
    padding: "0.65rem 1.1rem"
    height: "3.1rem"
  button-primary-parent-2:
    backgroundColor: "{colors.mimosa}"
    textColor: "{colors.mimosa-encre}"
    rounded: "{rounded.pill}"
  button-danger:
    textColor: "{colors.desaccord}"
    rounded: "{rounded.pill}"
  button-link:
    textColor: "{colors.encre-douce}"
    height: "2.6rem"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.encre}"
    rounded: "{rounded.md}"
    padding: "0.7rem 0.85rem"
    height: "3rem"
  card:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.lg}"
    padding: "1.1rem 1.2rem"
  chip:
    backgroundColor: "{colors.trait}"
    textColor: "{colors.encre}"
    rounded: "{rounded.pill}"
    padding: "0.12rem 0.6rem"
  chip-ok:
    backgroundColor: "{colors.accord-fond}"
    textColor: "{colors.accord}"
  chip-bad:
    backgroundColor: "{colors.desaccord-fond}"
    textColor: "{colors.desaccord}"
  avatar-parent-1:
    backgroundColor: "{colors.lagon}"
    textColor: "{colors.lagon-encre}"
    size: "2.1rem"
  avatar-parent-2:
    backgroundColor: "{colors.mimosa}"
    textColor: "{colors.mimosa-encre}"
    size: "2.1rem"
  tab-add:
    backgroundColor: "{colors.lagon}"
    textColor: "{colors.lagon-encre}"
    rounded: "18px"
    size: "3.3rem"
---

# Design System: Les Bons Comptes

## Overview

**Creative North Star: "Les deux points, d'accord"**

Le logo contient tout le système : deux cercles de même taille, un par parent, et une zone commune cochée. L'interface répond sans cesse à deux questions, « qui ? » et « est-ce validé par vous deux ? ». La couleur répond à la première. Une icône et un mot répondent à la seconde.

Le caractère est doux et net. Doux par le papier crème, les formes rondes et les ombres à peine visibles. Net par l'encre très contrastée, les montants gras et une seule action principale par bloc. Le ton visuel reste égal dans l'accord comme dans le désaccord.

L'application refuse quatre ressemblances : une banque ou un logiciel de comptabilité, un outil juridique, une application enfantine, une application de couple ou de médiation.

**Key Characteristics:**
- Deux couleurs de parent, à égalité, et un fond neutre chaud.
- L'interface prend la couleur de la personne connectée.
- Cartes blanches très arrondies sur papier crème.
- Un grand montant par écran, en chiffres gras alignés.
- Statuts toujours écrits, jamais portés par la couleur seule.
- Thèmes clair et sombre traités à égalité.

## Colors

Un lagon et un mimosa de même importance, posés sur un papier crème et une encre bleu-gris.

### Primary
- **Lagon** (#13777a ; sombre #3bb5b0) : le parent 1, celui qui a créé l'espace. Sa pastille, sa part dans les graphiques, et toute l'interface quand il est connecté. C'est aussi la couleur des pages publiques et de la barre du navigateur.
- **Lagon doux** (#dcefee) et **Lagon texte** (#0f6466) : fond léger et texte coloré lisible.

### Secondary
- **Mimosa** (#e2a21f ; sombre #f0b941) : le parent 2, avec exactement les mêmes rôles. Son texte posé dessus est brun foncé (#2b1f00), jamais blanc.
- **Mimosa doux** (#fbefd3) et **Mimosa texte** (#855a00) : fond léger et texte coloré lisible.

Dans le code, `--p1` et `--p2` désignent un parent précis. `--me`, `--me-ink`, `--me-soft` et `--me-text` désignent la personne connectée et changent avec `html[data-me="2"]`.

### Tertiary
Les états, réservés au sens :
- **Accord** (#1b6f55 sur #dcefe7) : validé, réglé, comptes à zéro.
- **Désaccord** (#b3261e sur #fbe5e2) : « Pas d'accord », erreur, action destructrice.
- **Attente** (#6b5200 sur #f8edc9) : bandeau d'information ou avertissement, partage inhabituel à signaler.

### Neutral
- **Papier** (#faf7f1 ; sombre #111719) : fond de page, et creux à l'intérieur d'une surface.
- **Surface** (#ffffff ; sombre #1a2225) : cartes, champs, barres, feuilles.
- **Encre** (#1f2a30 ; sombre #e9efed) : texte principal.
- **Encre douce** (#5d6870 ; sombre #9aaaa8) : texte secondaire, intitulés, aides.
- **Trait** (#e8e2d6 ; sombre #2a3437) : bordures, séparateurs, fond des sélecteurs et des pastilles neutres.

### Named Rules
**The Une couleur, une personne Rule.** Lagon et mimosa désignent un parent, ou la personne connectée. Ils ne servent jamais à opposer bien et mal, ni à décorer une catégorie.

**The Parité Rule.** Tout ce qui existe pour un parent existe pour l'autre, à la même taille et au même contraste. Test : connecté avec l'autre compte, l'écran doit être aussi lisible et aussi fini.

**The Dégradé commun Rule.** Le dégradé lagon doux vers mimosa doux représente les deux parents ensemble. Il est réservé à l'accueil public, à la connexion et aux conseils ; il n'habille jamais des comptes.

## Typography

**Display Font:** ui-rounded (avec SF Pro Rounded, Nunito, system-ui en repli)
**Body Font:** system-ui (avec -apple-system, Segoe UI, Roboto)
**Mono Font:** ui-monospace (avec Menlo, Consolas)

**Character:** Les polices sont celles de l'appareil ; aucune n'est chargée. L'arrondi n'apparaît donc que là où le système le fournit. Ailleurs, les titres et les montants tiennent par leur graisse : la hiérarchie ne doit jamais dépendre de l'arrondi.

### Hierarchy
- **Display** (800, 2.75rem, 1.1, -0.03em) : le solde, un seul par écran. Le montant d'une fiche descend à 2.1rem.
- **Headline** (700, 1.6rem, 1.2, -0.01em) : titre de page. Les pages publiques montent jusqu'à 3rem.
- **Title** (700, 1.1rem) : titre de section ou de panneau ; 1.25rem en tête d'une fiche.
- **Body** (400, 1rem, 1.45) : texte courant. Les pages de lecture passent à 1.6 d'interligne, sur 42rem de large au plus.
- **Amount** (700, 1.02rem, chiffres tabulaires) : montants dans les listes.
- **Label** (600, 0.92rem) : intitulé de champ.
- **Caption** (400, 0.85rem) : aide, date, détail secondaire. Les pastilles et la navigation descendent à 0.72–0.75rem, toujours en gras.
- **Mono** (0.9rem) : clés et codes techniques.

### Named Rules
**The Chiffres alignés Rule.** Tout montant est gras et en chiffres tabulaires. Aligné à droite dans les listes et les tableaux, il ne se coupe jamais en deux lignes.

**The Champ à 16 px Rule.** Le texte d'un champ ne descend jamais sous 16px, sinon l'iPhone zoome à la saisie.

## Layout

Une colonne sur téléphone (40rem au plus, 1rem de marge), avec une barre flottante en bas. Les actions qui concluent une saisie restent fixées en bas de l'écran.

- **359px et moins** : le prénom disparaît de l'en-tête, les sélecteurs se resserrent.
- **700px** : les feuilles se centrent comme des fenêtres, au lieu de monter du bas.
- **900px** : l'accueil public passe en deux colonnes, la connexion se centre.
- **1080px** : menu à gauche (6.5rem), contenu (84rem au plus), volet à droite (23rem, puis 26rem à partir de 1360px). Les dépenses deviennent un tableau et l'accueil passe en colonnes.

Il n'existe pas d'échelle d'espacement nommée. Le rythme observé, en rem : 0.4 à 0.6 entre éléments liés, 0.8 à 0.9 entre blocs d'un formulaire, 1.5 à 1.6 entre sections et colonnes. L'intérieur des cartes va de 1 à 1.4rem.

Les éléments côte à côte passent à la ligne selon leur contenu (`.two-cols`), pour supporter un texte agrandi.

## Elevation & Depth

Presque plat. La profondeur vient d'abord du contraste entre papier et surface ; une ombre ambiante très légère soulève les cartes en thème clair. En thème sombre, les cartes n'ont aucune ombre : seule la différence de ton les sépare du fond.

### Shadow Vocabulary
- **Lift** (`0 1px 0 rgba(31, 42, 48, .04), 0 8px 24px -12px rgba(31, 42, 48, .18)`) : cartes et panneaux, en clair seulement.
- **Barre flottante** (`0 12px 32px -14px rgba(31, 42, 48, .4)`) : navigation du téléphone.
- **Curseur** (`0 1px 3px rgba(31, 42, 48, .15)`) : option active d'un sélecteur.
- **Bulle** (`0 1px 1px rgba(31, 42, 48, .08)`) : messages.

### Named Rules
**The Pas d'ombre dans une ombre Rule.** À l'intérieur d'une feuille ou du volet, un panneau perd son ombre et prend un trait de 1px.

Le mouvement reste discret : 0.15s sur les couleurs, 0.22s pour la montée d'une feuille, coupés si la personne demande moins d'animations.

## Shapes

Le cercle du logo se retrouve partout : pastilles de personne, boutons ronds, étapes. Les conteneurs sont très arrondis (22px), les champs et encarts moyennement (14px), les petits éléments moins (10px). Ce qui se touche est en forme de gélule (999px).

Les bordures font 1px pour séparer et 1.5px pour délimiter un champ ou un bouton. Le tireté signale ce qui n'est pas encore là : étape à venir, photo à ajouter, montant à saisir, changement demandé dans l'agenda.

Les icônes sont au trait, sur une grille de 24, épaisseur 2.2, extrémités rondes, dans la couleur du texte voisin.

## Components

### Buttons
Doux et net : une gélule pleine largeur sur téléphone.
- **Shape:** gélule (999px), 3.1rem de haut, texte à 650. Dans « À vous de valider », 14px de rayon et 2.8rem de haut.
- **Primary:** couleur de la personne connectée, texte assorti. « Valider » utilise ce style, pas un vert.
- **Default:** surface, encre, trait de 1.5px. « Pas d'accord » utilise ce style : une réponse normale, pas un danger.
- **Danger:** contour et texte désaccord, fond transparent.
- **Link:** texte encre douce souligné, sans cadre.
- **Focus:** contour de 3px dans la teinte de texte de la personne (`--me-text`), décalé de 2px.
- **Disabled:** opacité 0.55, curseur d'attente. Pas d'effet de survol sur les boutons ordinaires.

### Chips
- **Statut:** petite gélule (0.75rem, 700) avec une icône et un mot. Neutre pour ce qui attend l'autre, couleur de la personne pour « À valider », accord et désaccord pour les réponses. Dans le tableau, « Validée » est un simple texte discret.
- **Choix (`.pick`):** gélules de 2.6rem ; l'option choisie se remplit de la couleur de la personne.

### Cards / Containers
- **Corner Style:** très arrondi (22px).
- **Background:** surface sur papier.
- **Shadow Strategy:** Lift, voir Elevation & Depth.
- **Border:** aucune, sauf à l'intérieur d'une feuille.
- **Internal Padding:** 1.1rem 1.2rem.
- Les listes sont une seule carte avec des séparateurs de 1px, pas une carte par ligne. Exception : « À vous de valider », où chaque carte porte ses actions.

### Inputs / Fields
- **Style:** surface, trait de 1.5px, 14px de rayon, 3rem de haut, intitulé au-dessus.
- **Focus:** bordure et contour de 3px dans la teinte de texte de la personne (`--me-text`).
- **Montant à l'ajout:** un grand nombre centré, souligné d'un tireté, sans cadre.
- **Sélecteur (`.seg`):** rail en trait, option active en surface légèrement soulevée.

### Navigation
- **Téléphone:** barre flottante à 24px de rayon, icône et mot, bouton « + » plein au centre. L'onglet actif prend la couleur de la personne et une graisse de 800.
- **Ordinateur:** menu vertical de 6.5rem ; l'onglet actif a un fond doux, « Ajouter » passe en tête.

### Pastille de personne
L'initiale dans un cercle plein de la couleur du parent (2.1rem). En contour seulement pour un remboursement. Elle accompagne tout ce qu'un parent a fait.

### Parcours d'une dépense
Une ligne verticale de points : coche verte pour le fait, anneau de la couleur de la personne pour l'étape en cours, tireté pour la suite. Chaque étape est nommée et datée.

### Agenda de garde
Une case par jour, dans la couleur douce du parent qui a les enfants le soir, toujours doublée de son initiale. Un jour de relais est partagé en diagonale. Trait plein pour aujourd'hui, tireté pour un changement demandé.

### Relevé imprimable
Un document à part : fond blanc, police du système, filets fins, lagon pour les titres. Toujours en clair, sans ombre ni arrondi.

## Do's and Don'ts

### Do:
- **Do** utiliser `--me` et ses variantes pour les actions, et `--p1` ou `--p2` seulement pour nommer un parent précis.
- **Do** vérifier chaque écran avec les deux comptes, en clair et en sombre.
- **Do** doubler toute couleur d'un mot, d'une icône ou d'une initiale.
- **Do** utiliser `--me-text`, `--p1-text` ou `--p2-text` pour du texte coloré sur fond clair.
- **Do** garder une seule action principale par bloc.
- **Do** donner au moins 2.6rem de haut à ce qui se touche ; quelques petits contrôles actuels (2 à 2.4rem) sont en dessous et ne servent pas de modèle.
- **Do** dessiner les nouvelles icônes sur la même grille de 24, au trait de 2.2.

### Don't:
- **Don't** écrire en mimosa (#e2a21f) sur papier ou surface : le contraste n'est que de 2,1 à 2,2.
- **Don't** tracer un contour de focus avec `--me` : en clair, le mimosa se voit mal. Utiliser `--me-text`.
- **Don't** poser du blanc sur le désaccord du thème sombre (#f6a59c) : le contraste n'est que de 1,95. Écrire en `--surface`, comme le compteur de la navigation.
- **Don't** mettre « Valider » en vert et « Pas d'accord » en rouge : aucune des deux réponses n'est la bonne.
- **Don't** donner à l'application l'air d'une banque ou d'un logiciel de comptabilité : bleu institutionnel, tableaux denses, graphiques partout.
- **Don't** reprendre les signes d'un outil juridique : balances, tampons, atmosphère de procédure.
- **Don't** infantiliser : mascottes, couleurs bonbon, confettis.
- **Don't** mettre en scène la relation : cœurs, familles souriantes, encouragements.
- **Don't** charger une police, une icône ou une image depuis un tiers.
- **Don't** ajouter une ombre à un panneau déjà posé dans une feuille.
