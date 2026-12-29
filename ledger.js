// Logique pure (aucun accès réseau ni DOM) : calcul des soldes à partir du
// journal. Partagée par l'application et les tests.
//
// Convention : "slot 1" = le parent qui a créé le foyer, "slot 2" = l'invité.
// Le solde net est exprimé comme "ce que le slot 2 doit au slot 1" (négatif
// si c'est l'inverse).

// Communes aux dépenses et aux questions / tâches.
export const CATEGORIES = [
  'Scolarité', 'Santé', 'Activités', 'Vêtements', 'Garde', 'Transport',
  'Alimentation', 'Loisirs', 'Autre',
];

// Anciens noms : le journal ne se modifie pas, on les traduit à l'affichage.
const RENAMED_CATEGORIES = { 'École': 'Scolarité' };

/** Nom actuel d'une catégorie enregistrée (null si absente). */
export function categoryName(c) {
  if (!c) return null;
  return RENAMED_CATEGORIES[c] ?? c;
}

/** "12,50" | "12.5" | "1 234,5" -> 1250 ; null si invalide. */
export function parseEuros(input) {
  const s = String(input ?? '').replace(/[\s\u00a0\u202f€]/g, '').replace(',', '.');
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return null;
  const cents = Math.round(parseFloat(s) * 100);
  return cents > 0 && cents <= 100000000 ? cents : null;
}

export function formatEuros(cents, { sign = false } = {}) {
  const abs = Math.abs(cents);
  const txt = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' }).format(abs / 100);
  if (!sign) return cents < 0 ? `-${txt}` : txt;
  return cents > 0 ? `+${txt}` : cents < 0 ? `-${txt}` : txt;
}

/** Part due PAR L'AUTRE parent pour une écriture (en centimes). Négative
 *  pour un revenu : c'est l'auteur, qui l'a reçu, qui doit sa part à l'autre. */
export function otherOwesCents(e) {
  if (e.kind === 'settlement') return e.amount_cents;
  if (e.kind === 'expense') return Math.round((e.amount_cents * (100 - e.author_share_pct)) / 100);
  if (e.kind === 'income') return -Math.round((e.amount_cents * (100 - e.author_share_pct)) / 100);
  return 0;
}

/** Dépense ou revenu : description, catégorie et partage (pas un remboursement). */
export const isShared = (e) => e.kind === 'expense' || e.kind === 'income';

// ---------------------------------------------------------------- enfants
// entries.children : prénoms du ou des enfants concernés (null = non précisé).

/** « Léa », « Léa et Tom », « Léa, Tom et Zoé » ; '' si non précisé. */
export function childrenLabel(children) {
  const c = children || [];
  return c.length < 2 ? (c[0] ?? '') : `${c.slice(0, -1).join(', ')} et ${c.at(-1)}`;
}

/** Prénoms à proposer dans les filtres : la liste de l'espace, puis ceux qui n'y
 *  sont plus mais figurent encore sur des dépenses. */
export function knownChildren(list, items) {
  return [...new Set([...(list || []), ...items.flatMap((i) => i.children || [])])];
}

export const NO_CHILD = ',sans';                  // jamais un prénom : la virgule y est interdite

/** Dépenses et revenus qui concernent `child` (seul ou avec d'autres), ou sans enfant précisé (NO_CHILD). */
export function forChild(items, child) {
  if (!child) return items;
  return items.filter((i) => isShared(i) && (child === NO_CHILD ? !i.children?.length : !!i.children?.includes(child)));
}

function latestReview(reviews) {
  return reviews.reduce((best, r) => {
    if (!best) return r;
    if (r.created_at > best.created_at) return r;
    if (r.created_at === best.created_at && r.id > best.id) return r;
    return best;
  }, null);
}

/**
 * Construit l'état à afficher.
 * @param entries  lignes de `entries` (toutes versions, y compris void)
 * @param reviews  lignes de `reviews`
 * @param members  lignes de `members` ({user_id, slot, display_name, email})
 * @param rule     validation automatique sans réponse, acceptée par les deux
 *                 parents : { days, since, pauses, suspendedAt } (champs
 *                 auto_accept_*, pauses et suspended_at de households),
 *                 ou null. Une dépense ou un remboursement resté SANS AUCUNE
 *                 réponse `days` jours après max(saisie, since) est « validé
 *                 d'office » (status accepted, tacit true). Comme une validation
 *                 explicite, l'autre parent peut ensuite répondre « Pas d'accord ».
 *                 Le temps passé en suspension ne compte pas (même calcul que
 *                 private.auto_deadline) : pendant celle-ci, pas d'échéance.
 * @param now      instant de référence (ms), pour les tests
 * @param closedThrough  date de clôture AAAA-MM-JJ (comptes arrêtés d'un commun
 *                 accord), ou null. Jusqu'à cette date (incluse) tout est figé
 *                 (closed true) ; ce qui n'avait reçu aucune réponse avait
 *                 forcément été validé d'office (la base refuse de clôturer
 *                 tant que quelque chose attend), et le reste même si la règle
 *                 est retirée ensuite.
 */
export function buildState(entries, reviews, members, { rule = null, now = Date.now(), closedThrough = null } = {}) {
  const ruleOn = rule && rule.days > 0 && rule.since;
  const deadlineOf = (e) => {
    if (!ruleOn) return null;
    const start = Math.max(Date.parse(e.created_at), Date.parse(rule.since));
    let end = start + rule.days * 86400000;
    const pauses = (rule.pauses || []).map((p) => [Date.parse(p.from), Date.parse(p.to)]).sort((a, b) => a[0] - b[0]);
    for (const [from, to] of pauses) if (end > from && start < to) end += to - Math.max(from, start);
    if (rule.suspendedAt && end > Date.parse(rule.suspendedAt)) return null;
    return new Date(end).toISOString();
  };
  const slotOf = new Map(members.map((m) => [m.user_id, m.slot]));
  const byId = new Map(entries.map((e) => [e.id, e]));
  const successor = new Map();
  for (const e of entries) if (e.supersedes) successor.set(e.supersedes, e.id);

  const reviewsByEntry = new Map();
  for (const r of reviews) {
    if (!reviewsByEntry.has(r.entry_id)) reviewsByEntry.set(r.entry_id, []);
    reviewsByEntry.get(r.entry_id).push(r);
  }

  const chainOf = (head) => {                     // plus ancienne -> plus récente
    const chain = [];
    for (let e = head; e; e = e.supersedes ? byId.get(e.supersedes) : null) chain.unshift(e);
    return chain;
  };

  const items = [];
  const voided = [];
  for (const e of entries) {
    if (successor.has(e.id)) continue;            // remplacée : n'est plus la version courante
    if (e.kind === 'void') {
      const chain = chainOf(e);
      const last = chain[chain.length - 2];
      if (last) voided.push({ ...last, voided_at: e.created_at, voided_note: e.note, history: chain.slice(0, -1) });
      continue;
    }
    const list = reviewsByEntry.get(e.id) ?? [];
    const last = latestReview(list);
    const closed = !!closedThrough && e.spent_on <= closedThrough && e.kind !== 'pension';   // la pension vit à part
    const deadline = last ? null : deadlineOf(e);
    const tacit = !last && (closed || (!!deadline && Date.parse(deadline) <= now));
    items.push({
      ...e,
      category: categoryName(e.category),
      authorSlot: slotOf.get(e.author),
      status: last ? last.decision : tacit ? 'accepted' : 'pending',   // pending | accepted | contested
      tacit,                                      // validée d'office, faute de réponse
      closed,                                     // période close : plus rien ne change
      autoAcceptAt: deadline,                     // échéance (passée si tacit), sinon null
      lastReview: last,
      reviews: [...list].sort((a, b) => (a.created_at < b.created_at ? -1 : 1)),
      history: chainOf(e).slice(0, -1),
      valueCents: otherOwesCents(e),
    });
  }
  items.sort((a, b) => (a.spent_on === b.spent_on ? (a.created_at < b.created_at ? 1 : -1) : a.spent_on < b.spent_on ? 1 : -1));

  const net = (statuses) => items
    .filter((i) => statuses.includes(i.status))
    .reduce((sum, i) => sum + (i.authorSlot === 1 ? i.valueCents : -i.valueCents), 0);

  // Remboursements par un tiers : chaque revenu rattaché suit les corrections
  // de sa dépense (refundHead) ; la dépense connaît ses remboursements et ce
  // qui reste à charge (les « Pas d'accord » ne comptent pas).
  const headOf = (id) => {
    for (let n = successor.get(id); n && byId.get(n).kind !== 'void'; n = successor.get(id)) id = n;
    return id;
  };
  const itemById = new Map(items.map((i) => [i.id, i]));
  for (const it of items) {
    if (it.kind === 'expense') Object.assign(it, { refunds: [], refundedCents: 0 });
  }
  for (const it of items) {
    if (!it.refund_of) continue;
    it.refundHead = headOf(it.refund_of);
    const dep = itemById.get(it.refundHead);
    if (!dep || dep.kind !== 'expense') continue;
    dep.refunds.push(it);
    if (it.status !== 'contested') dep.refundedCents += it.amount_cents;
  }

  return {
    items,
    voided,
    // "confirmé" = uniquement ce que l'autre parent a validé
    confirmedNet: net(['accepted']),
    // "avec en attente" = + écritures pas encore examinées (les contestées sont exclues)
    projectedNet: net(['accepted', 'pending']),
    contestedCount: items.filter((i) => i.status === 'contested').length,
    pendingCount: items.filter((i) => i.status === 'pending').length,
  };
}

/**
 * Ce que donnerait une clôture au `through` (AAAA-MM-JJ, inclus) : mêmes
 * règles que private.closure_totals dans la base.
 * @param items  `buildState(...).items`
 * @returns {{ pending, contested, net, count }}  net : positif = le parent 2 doit au parent 1
 */
export function closurePreview(items, through) {
  const inside = items.filter((i) => i.spent_on <= through);
  return {
    count: inside.length,
    pending: inside.filter((i) => i.status === 'pending').length,
    contested: inside.filter((i) => i.status === 'contested').length,
    net: inside.filter((i) => i.status === 'accepted')
      .reduce((sum, i) => sum + (i.authorSlot === 1 ? i.valueCents : -i.valueCents), 0),
  };
}

/** Derniers jours des mois que l'on peut clôturer : après la clôture précédente
 *  (ou la première dépense), jusqu'au mois dernier. Plus récent en premier. */
export function closureChoices(items, { closedThrough = null, today }) {
  const pad = (n) => String(n).padStart(2, '0');
  const monthEnd = (y, m) => `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
  const start = closedThrough
    ? closedThrough
    : items.reduce((min, i) => (i.spent_on < min ? i.spent_on : min), today);
  let [y, m] = start.split('-').map(Number);
  const out = [];
  for (let d = monthEnd(y, m); d < today; ) {
    if (!closedThrough || d > closedThrough) out.push(d);
    m += 1; if (m > 12) { m = 1; y += 1; }
    d = monthEnd(y, m);
  }
  return out.reverse();
}

/**
 * Dépenses par catégorie, réparties selon le parent qui a payé.
 * Compte les dépenses validées et en attente (les contestées et les
 * remboursements sont exclus), moins ce qu'un tiers (mutuelle…) a remboursé :
 * c'est le reste à charge. `from` / `to` : bornes AAAA-MM-JJ incluses.
 * @param items  `buildState(...).items`
 * @returns {{ rows: [{ category, total, bySlot: {1, 2} }], total, bySlot: {1, 2} }}
 *          rows triées du plus gros total au plus petit.
 */
export function spendByCategory(items, { from = null, to = null } = {}) {
  const map = new Map();
  const bySlot = { 1: 0, 2: 0 };
  for (const it of items) {
    if (it.kind !== 'expense' || it.status === 'contested') continue;
    if ((from && it.spent_on < from) || (to && it.spent_on > to)) continue;
    const slot = it.authorSlot === 2 ? 2 : 1;
    const cost = Math.max(0, it.amount_cents - (it.refundedCents || 0));
    if (!map.has(it.category)) map.set(it.category, { category: it.category, total: 0, bySlot: { 1: 0, 2: 0 } });
    const row = map.get(it.category);
    row.total += cost; row.bySlot[slot] += cost; bySlot[slot] += cost;
  }
  const rows = [...map.values()].sort((a, b) => b.total - a.total || a.category.localeCompare(b.category, 'fr'));
  return { rows, total: bySlot[1] + bySlot[2], bySlot };
}

/**
 * Dépenses de chaque mois, jusqu'au mois de `today` : `max` mois au plus, en partant
 * du premier mois qui a une dépense. Mêmes règles que `spendByCategory`.
 * @returns [{ key: 'AAAA-MM', total, bySlot: {1, 2} }]  du plus ancien au plus récent, mois vides compris.
 */
export function spendByMonth(items, today, max = 12) {
  const key = (y, m) => `${y}-${String(m).padStart(2, '0')}`;
  const counted = items.filter((i) => i.kind === 'expense' && i.status !== 'contested');
  if (!counted.length) return [];
  const first = counted.reduce((a, i) => (i.spent_on < a ? i.spent_on : a), today).slice(0, 7);
  const out = [];
  let [y, m] = today.split('-').map(Number);
  while (out.length < max && key(y, m) >= first) {
    const k = key(y, m);
    const { total, bySlot } = spendByCategory(counted, { from: `${k}-01`, to: `${k}-31` });
    out.push({ key: k, total, bySlot });
    m -= 1; if (!m) { m = 12; y -= 1; }
  }
  return out.reverse();
}

/**
 * Contenu d'un relevé sur une période (bornes AAAA-MM-JJ incluses ; `from`
 * null = depuis le début). Mêmes règles que le solde : seul ce qui est
 * validé compte ; en attente et « Pas d'accord » sont listés à part.
 * @param items    `buildState(...).items`
 * @param voided   `buildState(...).voided`
 * @returns {{ from, to, accepted, pending, contested, voided, paid, borne,
 *   settled, received, pension, openingNet, closingNet }}  (pension : versements
 *   de la période, à part : validés ou en attente)  listes chronologiques ; montants en
 *   centimes par slot ; net : positif = le parent 2 doit au parent 1.
 * @param child  prénom : seulement les dépenses et revenus qui le concernent,
 *   seul ou avec d'autres (comptés en entier). Un solde n'a alors pas de sens
 *   (les remboursements entre parents ne visent aucun enfant) : openingNet et
 *   closingNet valent null. `unassigned` : dépenses et revenus de la période
 *   sans enfant précisé, donc absents de ce relevé.
 */
export function statement(allItems, allVoided = [], { from = null, to, child = null }) {
  const items = forChild(allItems, child), voided = forChild(allVoided, child);
  const inside = (i) => (!from || i.spent_on >= from) && i.spent_on <= to;
  const chrono = (a, b) => (a.spent_on === b.spent_on ? (a.created_at < b.created_at ? -1 : 1) : a.spent_on < b.spent_on ? -1 : 1);
  const all = items.filter(inside).sort(chrono);
  const list = all.filter((i) => i.kind !== 'pension');          // la pension a sa propre section
  const accepted = list.filter((i) => i.status === 'accepted');
  const netOf = (pred) => items.filter((i) => i.status === 'accepted' && pred(i))
    .reduce((sum, i) => sum + (i.authorSlot === 1 ? i.valueCents : -i.valueCents), 0);
  const paid = { 1: 0, 2: 0 };     // dépenses validées, payées par chacun
  const borne = { 1: 0, 2: 0 };    // à la charge de chacun, après partage
  const settled = { 1: 0, 2: 0 };  // remboursements validés, versés par chacun
  const received = { 1: 0, 2: 0 }; // revenus validés (allocations…), reçus par chacun
  for (const i of accepted) {
    const me = i.authorSlot === 2 ? 2 : 1, them = 3 - me;
    if (i.kind === 'settlement') { settled[me] += i.amount_cents; continue; }
    if (i.kind === 'income') { received[me] += i.amount_cents; continue; }
    paid[me] += i.amount_cents;
    borne[me] += i.amount_cents - i.valueCents;
    borne[them] += i.valueCents;
  }
  return {
    from, to, child, accepted, paid, borne, settled, received,
    unassigned: child ? forChild(allItems, NO_CHILD).filter(inside).length : 0,
    pending: list.filter((i) => i.status === 'pending'),
    contested: list.filter((i) => i.status === 'contested'),
    voided: voided.filter(inside).sort(chrono),
    pension: all.filter((i) => i.kind === 'pension' && i.status !== 'contested'),
    openingNet: child ? null : from ? netOf((i) => i.spent_on < from) : 0,
    closingNet: child ? null : netOf((i) => i.spent_on <= to),
  };
}

/**
 * Noms des justificatifs dans la sauvegarde ZIP, lisibles et uniques :
 * « justificatifs/2026-11-30 Cantine novembre (1a2b3c4d).jpg ».
 * Toutes les versions sont reprises (une correction peut changer de photo).
 * @param entries lignes de `entries`
 * @returns {Map<receipt_path, string>}
 */
export function receiptNames(entries) {
  const out = new Map();
  const clean = (x) => String(x ?? '').normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ').replace(/^[.\s]+|[.\s]+$/g, '').slice(0, 60).trim();
  const sorted = [...entries].sort((a, b) => (a.created_at < b.created_at ? -1 : 1));
  for (const e of sorted) {
    if (!e.receipt_path || out.has(e.receipt_path)) continue;
    const ext = (/\.([a-z0-9]{1,5})$/i.exec(e.receipt_path)?.[1] || 'bin').toLowerCase();
    const id = String(e.receipt_path.split('/').pop()).slice(0, 8);
    out.set(e.receipt_path, `justificatifs/${e.spent_on} ${clean(e.description) || 'Justificatif'} (${id}).${ext}`);
  }
  return out;
}

/** Traduit un solde net (slot2 doit au slot1) en phrase exploitable. */
export function describeNet(net, members) {
  const p1 = members.find((m) => m.slot === 1);
  const p2 = members.find((m) => m.slot === 2);
  if (!p1 || !p2 || net === 0) return { settled: true, cents: 0 };
  return net > 0
    ? { settled: false, cents: net, debtor: p2, creditor: p1 }
    : { settled: false, cents: -net, debtor: p1, creditor: p2 };
}

/**
 * Écritures regroupées par statut, du point de vue de l'utilisateur `userId`.
 *  - accepted  : validées par l'autre parent (comptent dans le solde)
 *  - toReview  : écrites par l'autre, en attente de la validation de `userId`
 *  - waiting   : écrites par `userId`, en attente de l'autre
 *  - contested : contestées (ne comptent dans aucun solde)
 * Chaque groupe : { count, cents (somme des montants), net (effet sur le
 * solde, même convention que `confirmedNet`), oldest (created_at le plus ancien) }.
 * @param items `buildState(...).items`
 */
export function statusGroups(items, userId) {
  const empty = () => ({ count: 0, cents: 0, net: 0, oldest: null });
  const g = { accepted: empty(), toReview: empty(), waiting: empty(), contested: empty() };
  for (const it of items) {
    const key = it.status === 'accepted' ? 'accepted' : it.status === 'contested' ? 'contested'
      : it.author === userId ? 'waiting' : 'toReview';
    const x = g[key];
    x.count += 1;
    x.cents += it.amount_cents;
    x.net += it.authorSlot === 1 ? it.valueCents : -it.valueCents;
    if (!x.oldest || it.created_at < x.oldest) x.oldest = it.created_at;
  }
  return g;
}

/**
 * Détail du solde validé, vu par `userId` : des lignes { key, items, cents } dont la
 * somme est exactement le solde. cents > 0 : l'autre parent doit ; < 0 : userId doit.
 * Tout ce qui précède un arrêt des comptes tient en une ligne (`closed`).
 */
export function balanceBreakdown(items, userId) {
  const lines = ['closed', 'expenseMine', 'expenseOther', 'incomeMine', 'incomeOther', 'settlementMine', 'settlementOther']
    .map((key) => ({ key, items: [], cents: 0 }));
  for (const it of items) {
    if (it.status !== 'accepted' || it.kind === 'pension') continue;
    const mine = it.author === userId;
    const line = lines.find((l) => l.key === (it.closed ? 'closed' : `${it.kind}${mine ? 'Mine' : 'Other'}`));
    line.items.push(it);
    line.cents += mine ? it.valueCents : -it.valueCents;
  }
  const kept = lines.filter((l) => l.items.length);
  return { lines: kept, total: kept.reduce((n, l) => n + l.cents, 0) };
}

/**
 * Ce que `userId` peut encore rembourser : le solde validé qu'il doit, moins ses
 * remboursements que l'autre n'a pas encore confirmés (pour ne pas payer deux fois).
 */
export function leftToRepay(items, userId) {
  const owed = Math.max(0, -balanceBreakdown(items, userId).total);
  const sent = items.filter((i) => i.kind === 'settlement' && i.status === 'pending' && i.author === userId)
    .reduce((n, i) => n + i.amount_cents, 0);
  return { owed, sent, left: Math.max(0, owed - sent) };
}

/** Ce que doit l'utilisateur courant : > 0 il doit, < 0 on lui doit. */
export function netForUser(net, members, userId) {
  const me = members.find((m) => m.user_id === userId);
  if (!me) return 0;
  return me.slot === 1 ? -net : net;
}

// ---------------------------------------------------------------------
// CSV : un seul format pour l'export (sauvegarde complète) et l'import.
//
// Colonnes, dans l'ordre de l'export (séparateur « ; », virgule décimale) :
//   Date · Type · Par · Description · Catégorie · Enfants · Montant (€) ·
//   Part du payeur (%) · Dû par l'autre (€) · Statut · Note · Échéance · À propos de ·
//   Justificatif
//
// Type : Dépense, Revenu, Remboursement, Question, Tâche ou Réponse.
//  - Dépense / Revenu / Remboursement : Date, Montant ; pour une dépense ou
//    un revenu aussi Description, Catégorie (sinon « Autre ») et Part du
//    payeur (sinon 50 ; pour un revenu : la part gardée par qui l'a reçu),
//    et Enfants (facultatif : prénoms de la liste, séparés par des virgules).
//  - Question / Tâche : Description = titre, Note = détails, Catégorie
//    (facultative), Échéance (tâche, facultative), À propos de = description
//    d'une dépense de l'espace.
//  - Réponse : Description = titre de la question, Note = le message.
// « Dû par l'autre », « Statut » et « Justificatif » (nom du fichier dans
// la sauvegarde ZIP, sinon « oui ») sont remplis à l'export et ignorés à
// l'import. Un fichier fait à la main peut n'avoir que quelques colonnes
// (au minimum Date et Montant s'il n'y a pas de colonne Type), séparées par
// « ; », « , » ou une tabulation ; dates AAAA-MM-JJ ou JJ/MM/AAAA.
//
// Règle de sécurité : chacun n'importe QUE ce qu'il a lui-même payé, versé ou
// écrit (la base refuserait de toute façon un autre auteur). Les lignes de
// l'autre parent sont écartées, et tout ce qui est importé arrive « en
// attente » de validation par l'autre parent.
// ---------------------------------------------------------------------

export const IMPORT_MAX_ROWS = 2000;

export const CSV_COLUMNS = ['Date', 'Type', 'Par', 'Description', 'Catégorie', 'Enfants', 'Montant (€)',
  'Part du payeur (%)', 'Dû par l’autre (€)', 'Statut', 'Note', 'Échéance', 'À propos de', 'Justificatif'];

const TYPE_LABEL = { expense: 'Dépense', income: 'Revenu', settlement: 'Remboursement', pension: 'Pension', question: 'Question', task: 'Tâche', agreement: 'Accord', reply: 'Réponse' };

/** Découpe un texte CSV en lignes de cellules (guillemets, "" et sauts de ligne gérés). */
export function parseCsv(text) {
  const s = String(text ?? '').replace(/^\ufeff/, '');
  const firstLine = s.split(/\r?\n/, 1)[0] ?? '';
  const count = (ch) => firstLine.split(ch).length - 1;
  const sep = [';', '\t', ','].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ';');
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

/** Sérialise des lignes en CSV « ; » (guillemets partout ; formules neutralisées pour les tableurs). */
export function toCsv(rows) {
  const esc = (v) => {
    let x = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(x) && !/^-\d+(,\d+)?$/.test(x)) x = `'${x}`;   // =HYPERLINK(…) & co. restent du texte ; -60,00 reste un nombre
    return `"${x.replace(/"/g, '""')}"`;
  };
  return rows.map((r) => r.map(esc).join(';')).join('\r\n');
}

const norm = (v) => String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[’']/g, ' ').replace(/[^a-z0-9%€]+/g, ' ').trim();
const euros = (cents) => (cents / 100).toFixed(2).replace('.', ',');

/**
 * Recherche dans les dépenses, revenus, remboursements et versements : garde ceux
 * qui contiennent TOUS les mots (sans tenir compte des accents ni des majuscules),
 * dans la description, la catégorie, les enfants, la note, le motif d'un « Pas
 * d'accord » ou d'une annulation, le type, le parent ou le mois. Un nombre cherche
 * aussi le début du montant : « 72 » ou « 72,80 ».
 * @param nameOf (userId) => prénom
 */
export function searchItems(items, query, nameOf = () => '') {
  const words = String(query ?? '').split(/\s+/).map((w) => ({
    text: norm(w), amount: /^\d+([.,]\d{0,2})?€?$/.test(w) ? w.replace('.', ',').replace('€', '') : null,
  })).filter((w) => w.text);
  if (!words.length) return items;
  return items.filter((i) => {
    const hay = norm([i.description, i.category, ...(i.children || []), i.note, i.lastReview?.comment, i.voided_note,
      TYPE_LABEL[i.kind], nameOf(i.author), monthLabel(i.spent_on), i.pension_month ? monthLabel(i.pension_month) : ''].join(' '));
    // « 72,80 » ne doit pas trouver un 72 et un 80 dans le texte : le montant seulement.
    return words.every((w) => (w.amount && euros(i.amount_cents).startsWith(w.amount)) || (!/[.,]/.test(w.amount || '') && hay.includes(w.text)));
  });
}

/**
 * Export complet de l'espace, vu par `myId` : dépenses et remboursements en
 * cours (pas les annulés), puis chaque question / tâche suivie de ses réponses.
 * @param items    S.view.items (buildState)
 * @param threads  S.tview.list (buildThreads), ou [] si la fonctionnalité est absente
 * @param nameOf   (userId) => prénom
 * @returns {string} CSV sans BOM
 */
export function exportCsv({ items, threads = [], nameOf, receiptNames = null }) {
  const rows = [CSV_COLUMNS];
  const blank = () => Object.fromEntries(CSV_COLUMNS.map((c) => [c, '']));
  const push = (o) => rows.push(CSV_COLUMNS.map((c) => o[c]));
  const day = (iso) => String(iso ?? '').slice(0, 10);
  const byTime = (a, b) => (a.spent_on === b.spent_on ? (a.created_at < b.created_at ? -1 : 1) : a.spent_on < b.spent_on ? -1 : 1);
  const descOf = new Map(items.map((it) => [it.id, it.description || '']));
  const agreementOf = new Map(threads.filter((t) => t.kind === 'agreement').map((t) => [t.id, t.title]));
  for (const it of [...items].sort(byTime)) {
    const settle = it.kind === 'settlement';
    const pension = it.kind === 'pension';
    const e = it.kind === 'expense' ? 'e' : '';
    push({ ...blank(),
      Date: it.spent_on, Type: TYPE_LABEL[it.kind], Par: nameOf(it.author),
      Description: it.description || (pension ? `Pension ${deName(monthLabel(it.pension_month))}` : ''),
      Catégorie: it.category || '', Enfants: (it.children || []).join(', '), 'Montant (€)': euros(it.amount_cents),
      'Part du payeur (%)': settle || pension ? '' : it.author_share_pct, 'Dû par l’autre (€)': pension ? '' : euros(otherOwesCents(it)),
      Statut: { accepted: it.tacit ? `Validé${e} d’office` : settle || pension ? 'Reçu' : `Validé${e}`, pending: 'En attente', contested: 'Pas d’accord' }[it.status] || '',
      Note: it.note || '',
      'À propos de': it.refundHead ? (descOf.get(it.refundHead) ?? descOf.get(it.refund_of) ?? '')
        : it.agreement_id && agreementOf.has(it.agreement_id) ? `Accord « ${agreementOf.get(it.agreement_id)} »` : '',
      Justificatif: it.receipt_path ? (receiptNames?.get(it.receipt_path) ?? 'oui') : '' });
  }
  const tStatus = (t) => (t.kind === 'agreement' ? AGREEMENT_STATUS[agreementState(t)]
    : t.status === 'open' ? 'En cours' : t.status === 'withdrawn' ? 'Retirée' : t.kind === 'task' ? 'Faite' : 'Répondue');
  for (const t of [...threads].sort((a, b) => (a.created_at < b.created_at ? -1 : 1))) {
    push({ ...blank(), Date: day(t.created_at), Type: TYPE_LABEL[t.kind], Par: nameOf(t.author), Description: t.title,
      Catégorie: t.category || '', Statut: tStatus(t), Note: t.body || '', Échéance: t.due_on || '',
      'Montant (€)': t.kind === 'agreement' ? euros(t.amount_cents) : '', 'Part du payeur (%)': t.kind === 'agreement' ? t.author_share_pct : '',
      'À propos de': t.entry_id ? (descOf.get(t.entryHead ?? t.entry_id) ?? descOf.get(t.entry_id) ?? '') : '' });
    for (const p of (t.posts || []).filter((x) => x.kind === 'reply' || x.kind === 'declined')) {
      push({ ...blank(), Date: day(p.created_at), Type: 'Réponse', Par: nameOf(p.author), Description: t.title, Note: p.body || '' });
    }
  }
  return toCsv(rows);
}

// En-têtes reconnus à l'import (après normalisation : minuscules, sans accents).
const HEADERS = [
  ['date', (k) => k === 'date'],
  ['kind', (k) => k === 'type'],
  ['payer', (k) => k === 'par' || k === 'qui' || k === 'auteur' || k.startsWith('paye')],
  ['description', (k) => k === 'description' || k === 'libelle' || k === 'titre'],
  ['category', (k) => k.startsWith('categorie')],
  ['children', (k) => k === 'enfant' || k === 'enfants'],
  ['amount', (k) => k.startsWith('montant')],
  ['share', (k) => k.startsWith('part du payeur') || k.startsWith('ma part') || k === 'part' || k === 'part %'],
  ['note', (k) => k === 'note' || k === 'message' || k === 'details' || k === 'commentaire'],
  ['due', (k) => k === 'echeance'],
  ['about', (k) => k === 'a propos de'],
  ['ignored', (k) => k.startsWith('du par l autre') || k === 'statut' || k === 'justificatif'],   // calculées à l'export
];

function parseDay(v) {
  const s = String(v ?? '').trim();
  let y, m, d;
  let r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (r) [, y, m, d] = r.map(Number);
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s))) [, d, m, y] = r.map(Number);
  else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d || y < 2000) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

// Annule la protection anti-formule ajoutée par l'export ('=…, '+…, '-…, '@…).
const unprotect = (v) => String(v ?? '').replace(/^'(?=[=+\-@\t\r])/, '').trim();

export const dupKey = (e) => [e.kind, e.spent_on, e.amount_cents, norm(e.description)].join('|');

function kindOf(v) {
  const t = norm(v);
  if (t === '' || t.startsWith('depense')) return 'expense';
  if (t.startsWith('rembours')) return 'settlement';
  if (t.startsWith('revenu')) return 'income';
  if (t.startsWith('pension')) return 'pension';
  if (t === 'question') return 'question';
  if (t.startsWith('tache')) return 'task';
  if (t.startsWith('accord')) return 'agreement';
  if (t.startsWith('reponse')) return 'reply';
  return null;
}

/**
 * Lit un CSV et prépare dépenses, remboursements, questions / tâches et
 * réponses à envoyer (sans id ni espace).
 *
 * @param text      contenu du fichier
 * @param myName    prénom de l'utilisateur courant
 * @param otherName prénom de l'autre parent
 * @param today     date du jour AAAA-MM-JJ (dates de dépense futures refusées)
 * @param closedThrough  date de clôture AAAA-MM-JJ : dépenses jusqu'à cette date refusées
 * @param refundsOn      remboursements par un tiers activés (migration 011) : un revenu
 *                       avec « À propos de » est rattaché à cette dépense (refundOf ou refundIndex)
 * @param children  prénoms de la liste de l'espace, ou null si la migration 013 n'est pas
 *                  passée ; un prénom absent de la liste est signalé et ignoré
 * @param existing  dépenses et remboursements déjà saisis par l'utilisateur (doublons écartés)
 * @param myId      identifiant de l'utilisateur (doublons de réponses)
 * @param items     dépenses de l'espace ({id, description}) pour « À propos de »
 * @param threads   questions de l'espace ({id, title, posts:[{author, kind, body}]}),
 *                  ou null si la fonctionnalité n'est pas activée sur la base
 * @returns {{ entries, threads, posts, skipped, errors, warnings }}
 *   threads[].thread a soit `entryId` (dépense existante), soit `entryIndex`
 *   (indice dans `entries` d'une dépense créée par ce même import) ;
 *   posts[].post a soit `threadId`, soit `threadIndex`, sur le même principe.
 */
export function importCsv(text, { myName, otherName, today, existing = [], myId = null, items = [], threads = [], closedThrough = null, refundsOn = false, children = null }) {
  const out = { entries: [], threads: [], posts: [], skipped: [], errors: [], warnings: [] };
  const rows = parseCsv(text);
  if (!rows.length) { out.errors.push({ line: 0, reason: 'Fichier vide.' }); return out; }
  const col = {};
  rows[0].forEach((h, i) => {
    const k = norm(h);
    const hit = HEADERS.find(([name, test]) => (name === 'ignored' || col[name] == null) && test(k));
    if (hit) { if (hit[0] !== 'ignored') col[hit[0]] = i; }
    else if (k) out.warnings.push({ line: 1, reason: `Colonne « ${String(h).trim()} » inconnue : ignorée.` });
  });
  if (col.kind == null) {              // sans colonne Type : uniquement des dépenses
    for (const [req, label] of [['date', 'Date'], ['amount', 'Montant']]) {
      if (col[req] == null) {
        out.errors.push({ line: 1, reason: `Colonne « ${label} » introuvable dans l’en-tête.` });
        return out;
      }
    }
  }
  if (rows.length - 1 > IMPORT_MAX_ROWS) {
    out.errors.push({ line: 0, reason: `Trop de lignes (${rows.length - 1}, maximum ${IMPORT_MAX_ROWS}).` });
    return out;
  }
  const seen = new Set(existing.map(dupKey));
  const me = norm(myName), them = norm(otherName);
  const catOf = new Map([...CATEGORIES.map((c) => [norm(c), c]),
    ...Object.entries(RENAMED_CATEGORIES).map(([old, c]) => [norm(old), c])]);
  const threadsOn = Array.isArray(threads);
  const threadByTitle = new Map((threads || []).map((t) => [norm(t.title), t]));
  const newThreadByTitle = new Map();       // titre normalisé -> indice dans out.threads
  const itemByDesc = new Map();
  for (const it of items) if (it.description && !itemByDesc.has(norm(it.description))) itemByDesc.set(norm(it.description), it);
  const newEntryByDesc = new Map();         // description normalisée -> indice dans out.entries
  const expenseByDesc = new Map();          // pour rattacher un remboursement (mutuelle…) à sa dépense
  for (const it of items) if (it.kind === 'expense' && it.description && !expenseByDesc.has(norm(it.description))) expenseByDesc.set(norm(it.description), it);
  const newExpenseByDesc = new Map();
  const childOf = new Map((children || []).map((c) => [norm(c), c]));
  const seenReplies = new Set();
  for (const t of threads || []) {
    for (const p of t.posts || []) if (p.kind === 'reply' && p.author === myId) seenReplies.add(`${t.id}|${norm(p.body)}`);
  }

  rows.slice(1).forEach((r, idx) => {
    const line = idx + 2;
    const get = (name) => (col[name] == null ? '' : unprotect(r[col[name]]));
    const fail = (reason) => out.errors.push({ line, reason });
    const skip = (reason) => out.skipped.push({ line, reason });

    const kind = kindOf(get('kind'));
    if (!kind) return fail(`Type inconnu « ${get('kind')} » (attendu : Dépense, Revenu, Remboursement, Question, Tâche ou Réponse).`);
    const isTalk = kind === 'question' || kind === 'task' || kind === 'reply';
    if (kind === 'pension') return skip('Pension : se saisit dans l’appli, mois par mois (accueil, carte « Pension »).');
    if (kind === 'agreement') return skip('Demande d’accord : se fait dans l’appli (Échanges), pour que l’autre parent y réponde.');

    const payer = norm(get('payer'));
    if (payer && payer !== 'moi' && payer !== me) {
      if (payer === them) return skip(`${isTalk ? 'Écrite' : 'Payée'} par ${otherName} : c’est à ${otherName} de l’importer.`);
      return fail(`« Par » inconnu : « ${get('payer')} » (attendu : ${myName} ou ${otherName}).`);
    }

    // -- questions, tâches, réponses
    if (isTalk) {
      if (!threadsOn) return skip('Les questions ne sont pas encore activées sur la base de données.');
      const title = get('description');
      const body = get('note');
      if (body.length > 2000) return fail('Message trop long (2000 caractères maximum).');
      if (kind === 'reply') {
        if (!title) return fail('Réponse : indiquez dans « Description » le titre de la question.');
        if (!body) return fail('Réponse : le message (colonne « Note ») est vide.');
        const key = norm(title);
        const known = threadByTitle.get(key);
        const ref = known ? { threadId: known.id } : newThreadByTitle.has(key) ? { threadIndex: newThreadByTitle.get(key) } : null;
        if (!ref) return skip(`Question « ${title} » introuvable : importez d’abord le fichier de l’autre parent, puis réimportez celui-ci.`);
        const dk = `${ref.threadId ?? `new${ref.threadIndex}`}|${norm(body)}`;
        if (seenReplies.has(dk)) return skip('Réponse déjà présente.');
        seenReplies.add(dk);
        return out.posts.push({ line, post: { ...ref, body } });
      }
      if (!title) return fail(`${kind === 'task' ? 'Tâche' : 'Question'} : titre manquant (colonne « Description »).`);
      if (title.length > 120) return fail('Titre trop long (120 caractères maximum).');
      const key = norm(title);
      if (threadByTitle.has(key) || newThreadByTitle.has(key)) return skip('Question déjà présente.');
      let due_on = null;
      if (get('due')) {
        if (kind !== 'task') out.warnings.push({ line, reason: 'Échéance ignorée : seules les tâches en ont une.' });
        else if (!(due_on = parseDay(get('due')))) return fail(`Échéance invalide « ${get('due')} » (ex. 2026-11-30 ou 30/11/2026).`);
      }
      const link = {};
      const about = get('about');
      if (about) {
        const it = itemByDesc.get(norm(about));
        if (it) link.entryId = it.id;
        else if (newEntryByDesc.has(norm(about))) link.entryIndex = newEntryByDesc.get(norm(about));
        else out.warnings.push({ line, reason: `Dépense « ${about} » introuvable : question importée sans lien.` });
      }
      let category = null;               // vide : celle de la dépense liée, sinon « Autre » (à l'affichage)
      if (get('category')) {
        category = catOf.get(norm(get('category')));
        if (!category) {
          category = 'Autre';
          out.warnings.push({ line, reason: `Catégorie « ${get('category')} » inconnue : classée en « Autre ».` });
        }
      }
      newThreadByTitle.set(key, out.threads.length);
      return out.threads.push({ line, thread: { kind, title, body: body || null, due_on, category, ...link } });
    }

    // -- dépenses et remboursements
    if (col.date == null || col.amount == null) return fail('Colonnes « Date » et « Montant » nécessaires pour une dépense ou un remboursement.');
    const spent_on = parseDay(get('date'));
    if (!spent_on) return fail(`Date invalide « ${get('date')} » (ex. 2026-11-30 ou 30/11/2026).`);
    if (today && spent_on > today) return fail(`Date dans le futur (${spent_on}).`);
    if (closedThrough && spent_on <= closedThrough) {
      return fail(`Comptes arrêtés au ${closedThrough.split('-').reverse().join('/')} : aucun ajout possible jusqu’à cette date incluse.`);
    }
    const amount_cents = parseEuros(get('amount'));
    if (!amount_cents) return fail(`Montant invalide « ${get('amount')} » (ex. 42,50).`);
    const description = get('description');
    if (description.length > 200) return fail('Description trop longue (200 caractères maximum).');
    const note = get('note');
    if (note.length > 500) return fail('Note trop longue (500 caractères maximum).');

    const e = { kind, amount_cents, spent_on, note: note || null };
    const link = {};
    if (kind === 'expense' || kind === 'income') {
      if (!description) return fail('Description manquante.');
      const rawShare = get('share').replace(/[\s%]/g, '').replace(',', '.');
      const share = rawShare === '' ? 50 : Number(rawShare);
      if (!Number.isFinite(share) || share < 0 || share > 100) return fail(`Part du payeur invalide « ${get('share')} » (entre 0 et 100).`);
      let category = catOf.get(norm(get('category')));
      if (!category) {
        category = 'Autre';
        if (get('category')) out.warnings.push({ line, reason: `Catégorie « ${get('category')} » inconnue : classée en « Autre ».` });
      }
      Object.assign(e, { description, category, author_share_pct: Math.round(share) });
      const names = get('children').split(',').map((x) => x.trim()).filter(Boolean);
      if (names.length && !children) out.warnings.push({ line, reason: 'Enfants ignorés : pas encore activés sur la base de données.' });
      else if (names.length) {
        const unknown = names.filter((x) => !childOf.has(norm(x)));
        if (unknown.length) out.warnings.push({ line, reason: `${unknown.length > 1 ? 'Prénoms ignorés' : 'Prénom ignoré'} : ${unknown.map((x) => `« ${x} »`).join(', ')}. Ajoutez-${unknown.length > 1 ? 'les' : 'le'} d’abord dans Réglages → Nos règles.` });
        const kids = [...new Set(names.map((x) => childOf.get(norm(x))).filter(Boolean))];
        if (kids.length) e.children = kids;
      }
      const about = get('about');
      if (about && kind === 'income') {
        const dep = expenseByDesc.get(norm(about));
        const k = norm(about);
        if (!refundsOn) out.warnings.push({ line, reason: 'Rattachement à une dépense ignoré : pas encore activé sur la base de données.' });
        else if (dep) link.refundOf = dep.id;
        else if (newExpenseByDesc.has(k)) link.refundIndex = newExpenseByDesc.get(k);
        else out.warnings.push({ line, reason: `Dépense « ${about} » introuvable : revenu importé sans rattachement.` });
      }
    } else {
      e.description = description || null;
    }
    if (seen.has(dupKey(e))) return skip('Déjà présente.');           // deux lignes identiques DANS le fichier restent permises
    if (e.description && !newEntryByDesc.has(norm(e.description))) newEntryByDesc.set(norm(e.description), out.entries.length);
    if (kind === 'expense' && !newExpenseByDesc.has(norm(e.description))) newExpenseByDesc.set(norm(e.description), out.entries.length);
    out.entries.push({ line, entry: e, ...link });
  });
  return out;
}

// ---------------------------------------------------------------------
// Empreinte du journal (détection d'altération).
// Chaîne de hachage SHA-256 sur toutes les écritures et validations triées
// par date serveur. Les deux parents voient la même empreinte tant que les
// données sont identiques ; si quelqu'un (y compris l'administrateur de la
// base) change le passé, l'empreinte ne correspond plus à celle notée
// auparavant. À comparer de temps en temps (ex. à chaque clôture mensuelle).
// ---------------------------------------------------------------------

const ENTRY_FIELDS = ['id', 'household_id', 'author', 'kind', 'supersedes', 'amount_cents', 'spent_on',
  'description', 'category', 'author_share_pct', 'receipt_path', 'note', 'recurrence_id', 'pension_month', 'refund_of', 'agreement_id', 'created_at'];
const REVIEW_FIELDS = ['id', 'entry_id', 'reviewer', 'decision', 'comment', 'created_at'];

function canonical(type, row, fields) {
  // Enfants : ajoutés seulement s'il y en a, pour que les codes déjà notés restent valables.
  return JSON.stringify([type, ...fields.map((f) => row[f] ?? null), ...(type === 'e' && row.children ? [row.children] : [])]);
}

// Chaîne de hachage commune. `sources` : [[lettre, lignes, champs], ...]
async function chainDigest(sources, subtle) {
  const rows = sources.flatMap(([t, list, fields]) => list.map((row) => ({ t, row, fields })))
    .sort((a, b) => (a.row.created_at === b.row.created_at
      ? (a.row.id < b.row.id ? -1 : 1)
      : (a.row.created_at < b.row.created_at ? -1 : 1)));

  const enc = new TextEncoder();
  let h = '';
  for (const { t, row, fields } of rows) {
    const data = enc.encode(h + canonical(t, row, fields));
    const buf = await subtle.digest('SHA-256', data);
    h = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  const short = h ? `${h.slice(0, 4)}-${h.slice(4, 8)}`.toUpperCase() : '—';
  return { count: rows.length, hex: h, short };
}

export function journalDigest(entries, reviews, subtle = globalThis.crypto.subtle) {
  return chainDigest([['e', entries, ENTRY_FIELDS], ['r', reviews, REVIEW_FIELDS]], subtle);
}

// Empreinte séparée pour les discussions : l'empreinte du journal (déjà
// notée par les parents) ne change pas quand on discute.
const THREAD_FIELDS = ['id', 'household_id', 'author', 'kind', 'title', 'body', 'due_on', 'entry_id', 'category', 'amount_cents', 'author_share_pct', 'created_at'];
const POST_FIELDS = ['id', 'thread_id', 'author', 'kind', 'body', 'created_at'];

export function discussionDigest(threads, posts, subtle = globalThis.crypto.subtle) {
  return chainDigest([['t', threads, THREAD_FIELDS], ['p', posts, POST_FIELDS]], subtle);
}

// ---------------------------------------------------------------------
// Questions / tâches.
// Statut officiel : dernier changement de statut (que seul l'auteur de la
// question peut faire, imposé par la base) -> open | resolved | withdrawn.
// Pour un fil ouvert, on calcule en plus à qui c'est le tour, d'après le
// dernier "geste" (création, réponse, réouverture) :
//   geste de l'auteur  -> l'autre parent doit répondre ;
//   geste de l'autre   -> l'auteur doit dire si la réponse lui convient.
// Demande d'accord : SEUL l'autre parent répond (approved / declined, une
// fois). « Pas d'accord » ferme le fil ; un accord donné le laisse ouvert
// pour y rattacher les dépenses, sans rien demander à personne (comme
// private.threads_for côté base) : seule une réponse écrite ensuite compte.
// ---------------------------------------------------------------------

/** État d'une demande d'accord : waiting | approved | declined | done | withdrawn. */
export function agreementState(t) {
  if (t.status === 'withdrawn') return 'withdrawn';
  if (t.decision?.kind === 'declined') return 'declined';
  if (t.decision?.kind === 'approved') return t.status === 'resolved' ? 'done' : 'approved';
  return 'waiting';
}
const AGREEMENT_STATUS = { waiting: 'En attente de réponse', approved: 'Accord donné', declined: 'Pas d’accord', done: 'Terminé', withdrawn: 'Retirée' };

/**
 * Dépenses rattachées à un accord (versions courantes, S.view.items) et
 * total engagé : les « Pas d'accord » ne comptent pas. overCents > 0 :
 * au-dessus du montant prévu ; < 0 : en dessous.
 */
export function agreementSpend(t, items) {
  const list = items.filter((i) => i.kind === 'expense' && i.agreement_id === t.id);
  const spentCents = list.filter((i) => i.status !== 'contested').reduce((s, i) => s + i.amount_cents, 0);
  return { items: list, spentCents, overCents: spentCents - t.amount_cents };
}

const byTime = (a, b) => (a.created_at === b.created_at ? (a.id < b.id ? -1 : 1) : (a.created_at < b.created_at ? -1 : 1));

function successorMap(entries) {
  const m = new Map();
  for (const e of entries) if (e.supersedes) m.set(e.supersedes, e);
  return m;
}

/** Identifiant de la version courante d'une écriture (suit les corrections). */
export function currentEntryId(entryId, entries, successor = successorMap(entries)) {
  let id = entryId;
  for (let n = successor.get(id); n && n.kind !== 'void'; n = successor.get(id)) id = n.id;
  return id;
}

/**
 * Échanges à imprimer : ceux où il s'est passé quelque chose entre from et to
 * (jours locaux inclus), du plus ancien au plus récent. Chacun reste ENTIER :
 * une réponse sans sa question, ou coupée de la suite, tromperait le lecteur.
 */
export function threadsBetween(list, { from = null, to = null } = {}) {
  const day = (iso) => new Date(iso).toLocaleDateString('sv');
  const inside = (iso) => (!from || day(iso) >= from) && (!to || day(iso) <= to);
  return list.filter((t) => [t, ...t.posts].some((x) => inside(x.created_at)))
    .sort((a, b) => (a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0));
}

export function buildThreads(threads, posts, userId, entries = []) {
  const successor = successorMap(entries);
  const entryById = new Map(entries.map((e) => [e.id, e]));
  const postsBy = new Map();
  for (const p of posts) {
    if (!postsBy.has(p.thread_id)) postsBy.set(p.thread_id, []);
    postsBy.get(p.thread_id).push(p);
  }
  const list = threads.map((t) => {
    const ps = (postsBy.get(t.id) ?? []).slice().sort(byTime);
    const lastStatus = ps.filter((p) => p.kind !== 'reply' && p.kind !== 'approved').at(-1);
    const status = !lastStatus || lastStatus.kind === 'reopened' ? 'open' : lastStatus.kind;
    const decision = ps.find((p) => p.kind === 'approved' || p.kind === 'declined') ?? null;
    const approved = decision?.kind === 'approved';
    const gestures = ps.filter((p) => p.kind === 'reply' || p.kind === 'approved' || (p.kind === 'reopened' && !approved));
    const lastGesture = gestures.at(-1) ?? t;
    // L'autre a répondu en dernier (un accord donné ne demande rien à personne).
    const askerTurn = lastGesture.kind !== 'approved' && lastGesture.author !== t.author;
    const otherTurn = lastGesture.kind !== 'approved' && lastGesture.author === t.author;
    const mine = t.author === userId;
    const lastActivity = (ps.at(-1) ?? t).created_at;
    const entryHead = t.entry_id ? currentEntryId(t.entry_id, entries, successor) : null;
    return {
      ...t,
      posts: ps,
      status,                                  // open | resolved | withdrawn | declined
      decision,                                // demande d'accord : post approved / declined, ou null
      closedBy: lastStatus && status !== 'open' ? lastStatus : null,
      mine,
      askerTurn,
      myTurn: status === 'open' && (mine ? askerTurn : otherTurn),
      replyCount: ps.filter((p) => p.kind === 'reply').length,
      lastActivity,
      entryHead,
      // Sans catégorie choisie (fils d'avant) : celle de la dépense liée, sinon « Autre ».
      category: categoryName(t.category) ?? categoryName(entryById.get(entryHead)?.category) ?? 'Autre',
    };
  });
  list.sort((a, b) => {
    if ((a.status === 'open') !== (b.status === 'open')) return a.status === 'open' ? -1 : 1;
    return a.lastActivity < b.lastActivity ? 1 : a.lastActivity > b.lastActivity ? -1 : 0;
  });
  const byEntry = new Map();
  for (const t of list) {
    if (!t.entryHead) continue;
    if (!byEntry.has(t.entryHead)) byEntry.set(t.entryHead, []);
    byEntry.get(t.entryHead).push(t);
  }
  return {
    list,
    byEntry,
    myTurnCount: list.filter((t) => t.myTurn).length,
    openCount: list.filter((t) => t.status === 'open').length,
  };
}

// ---------------------------------------------------------------------
// Mouvements récurrents : modèles (table recurrences) proposés chaque mois
// à leur auteur. next_on = prochaine échéance ; elle avance quand l'auteur
// enregistre ou saute ce mois-ci. Une écriture du même mois faite depuis le
// modèle (même annulée ou corrigée) vaut « déjà fait » : on avance aussi.
// ---------------------------------------------------------------------

const pad2 = (n) => String(n).padStart(2, '0');

/** Échéance du mois suivant, au jour `day` (1 à 28). */
export function nextMonthDay(ymd, day) {
  let [y, m] = ymd.split('-').map(Number);
  m += 1; if (m > 12) { m = 1; y += 1; }
  return `${y}-${pad2(m)}-${pad2(day)}`;
}

/** Première échéance : ce mois-ci au jour `day` s'il n'est pas encore passé, sinon le mois suivant. */
export function firstMonthDay(today, day) {
  const here = `${today.slice(0, 7)}-${pad2(day)}`;
  return here >= today ? here : nextMonthDay(here, day);
}

/**
 * @param recurrences lignes de `recurrences`
 * @param entries     lignes de `entries` (toutes versions)
 * @param userId      l'utilisateur courant (on ne propose que SES modèles)
 * @param today       AAAA-MM-JJ
 * @returns {{ due: [{ rec, on }], advance: [{ id, next_on }] }}
 *   due : échéances à proposer maintenant (la plus ancienne de chaque modèle) ;
 *   advance : modèles dont next_on doit avancer (mois déjà enregistrés).
 */
export function recurrencesDue(recurrences, entries, userId, today) {
  const done = new Set(entries.filter((e) => e.recurrence_id).map((e) => `${e.recurrence_id}|${String(e.spent_on).slice(0, 7)}`));
  const due = [];
  const advance = [];
  for (const rec of recurrences) {
    if (rec.author !== userId || !rec.active) continue;
    let on = rec.next_on;
    while (done.has(`${rec.id}|${on.slice(0, 7)}`)) on = nextMonthDay(on, rec.day_of_month);
    if (on !== rec.next_on) advance.push({ id: rec.id, next_on: on });
    if (on <= today && (!rec.ends_on || on <= rec.ends_on)) due.push({ rec, on });
  }
  due.sort((a, b) => (a.on < b.on ? -1 : a.on > b.on ? 1 : 0));
  return { due, advance };
}


// ---------------------------------------------------------------------
// Pension alimentaire : à part du solde des frais.
// Partage convenu par catégorie (share_rules, migration 014) : `shares` donne la
// part du parent 1, en %. Catégorie absente = moitié-moitié.
/** Accord en vigueur à un instant donné (sans `at` : le dernier), ou null. */
export function shareRuleAt(rules, at = null) {
  let cur = null;
  for (const r of rules || []) {
    if (at && Date.parse(r.created_at) > Date.parse(at)) continue;
    if (!cur || r.created_at > cur.created_at) cur = r;
  }
  return cur;
}
/** Part convenue (en %) du parent `slot` pour une catégorie. */
export function agreedShare(shares, category, slot) {
  const p1 = shares?.[category] ?? 50;
  return slot === 2 ? 100 - p1 : p1;
}

// Modalités (pension_terms) acceptées par les deux ; pour chaque mois, le
// montant dû est celui de l'accord en vigueur ce mois-là (0 = plus de pension).
// ---------------------------------------------------------------------

const MONTHS_FR = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
/** « décembre 2026 » pour '2026-12-01'. */
export const monthLabel = (ymd) => (ymd ? `${MONTHS_FR[Number(ymd.slice(5, 7)) - 1]} ${ymd.slice(0, 4)}` : '');
/** Premier jour du mois de `ymd`, décalé de `delta` mois. */
export function monthStart(ymd, delta = 0) {
  const y = Number(ymd.slice(0, 4)), m = Number(ymd.slice(5, 7)) - 1 + delta;
  const d = new Date(Date.UTC(y, m, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

/** Accord en vigueur pour un mois (même règle que private.pension_terms_at). */
export function pensionTermsAt(terms, month) {
  return terms.filter((t) => t.from_month <= month)
    .sort((a, b) => (a.from_month !== b.from_month ? (a.from_month < b.from_month ? 1 : -1)
      : a.created_at !== b.created_at ? (a.created_at < b.created_at ? 1 : -1) : (a.id < b.id ? 1 : -1)))[0] || null;
}

/**
 * Mois par mois, du premier accord jusqu'au mois de `today` : dû, reçu
 * (versements confirmés ou validés d'office), en attente de confirmation.
 * Les versements « Pas d'accord » ne comptent pas.
 * @param terms  lignes de pension_terms
 * @param items  `buildState(...).items`
 * @returns {{ months: [{ month, payer, due, dueOn, received, waiting, missing,
 *   status: 'paid'|'waiting'|'late'|'due'|'none' }], late }}  months : le plus
 *   récent en premier ; late : total manquant des mois en retard (centimes).
 */
export function pensionMonths(terms, items, today) {
  if (!terms.length) return { months: [], late: 0 };
  const pays = items.filter((i) => i.kind === 'pension' && i.status !== 'contested');
  const last = monthStart(today);
  const months = [];
  let late = 0;
  for (let m = terms.reduce((a, t) => (t.from_month < a ? t.from_month : a), last); m <= last; m = monthStart(m, 1)) {
    const t = pensionTermsAt(terms, m);
    const mine = pays.filter((i) => i.pension_month === m);
    const received = mine.filter((i) => i.status === 'accepted').reduce((n, i) => n + i.amount_cents, 0);
    const waiting = mine.filter((i) => i.status === 'pending').reduce((n, i) => n + i.amount_cents, 0);
    const due = t ? t.amount_cents : 0;
    if (!due && !mine.length) continue;
    const dueOn = `${m.slice(0, 8)}${String(t?.due_day ?? 1).padStart(2, '0')}`;
    const missing = Math.max(0, due - received - waiting);
    const status = !due ? 'none' : received >= due ? 'paid' : !missing ? 'waiting' : today > dueOn ? 'late' : 'due';
    if (status === 'late') late += missing;
    months.push({ month: m, payer: t?.payer ?? mine[0]?.author ?? null, due, dueOn, received, waiting, missing, status });
  }
  return { months: months.reverse(), late };
}

// « de Bob », « d’Alice », « d’août » : l’élision devant une voyelle ou un h.
export const deName = (n) => (/^[aeiouyhàâäéèêëîïôöûüÿ]/i.test(n) ? `d’${n}` : `de ${n}`);
