// Logique pure (aucun accès réseau ni DOM) : calcul des soldes à partir du
// journal. Partagée par l'application et les tests.
//
// Convention : "slot 1" = le parent qui a créé le foyer, "slot 2" = l'invité.
// Le solde net est exprimé comme "ce que le slot 2 doit au slot 1" (négatif
// si c'est l'inverse).

export const CATEGORIES = [
  'École', 'Santé', 'Activités', 'Vêtements', 'Garde', 'Transport',
  'Alimentation', 'Loisirs', 'Autre',
];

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

/** Part due PAR L'AUTRE parent pour une écriture (en centimes). */
export function otherOwesCents(e) {
  if (e.kind === 'settlement') return e.amount_cents;
  if (e.kind === 'expense') return Math.round((e.amount_cents * (100 - e.author_share_pct)) / 100);
  return 0;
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
 */
export function buildState(entries, reviews, members) {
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
    items.push({
      ...e,
      authorSlot: slotOf.get(e.author),
      status: last ? last.decision : 'pending',   // pending | accepted | contested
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

/** Traduit un solde net (slot2 doit au slot1) en phrase exploitable. */
export function describeNet(net, members) {
  const p1 = members.find((m) => m.slot === 1);
  const p2 = members.find((m) => m.slot === 2);
  if (!p1 || !p2 || net === 0) return { settled: true, cents: 0 };
  return net > 0
    ? { settled: false, cents: net, debtor: p2, creditor: p1 }
    : { settled: false, cents: -net, debtor: p1, creditor: p2 };
}

/** Ce que doit l'utilisateur courant : > 0 il doit, < 0 on lui doit. */
export function netForUser(net, members, userId) {
  const me = members.find((m) => m.user_id === userId);
  if (!me) return 0;
  return me.slot === 1 ? -net : net;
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
  'description', 'category', 'author_share_pct', 'receipt_path', 'note', 'created_at'];
const REVIEW_FIELDS = ['id', 'entry_id', 'reviewer', 'decision', 'comment', 'created_at'];

function canonical(type, row, fields) {
  return JSON.stringify([type, ...fields.map((f) => row[f] ?? null)]);
}

export async function journalDigest(entries, reviews, subtle = globalThis.crypto.subtle) {
  const rows = [
    ...entries.map((e) => ({ t: 'e', row: e })),
    ...reviews.map((r) => ({ t: 'r', row: r })),
  ].sort((a, b) => (a.row.created_at === b.row.created_at
    ? (a.row.id < b.row.id ? -1 : 1)
    : (a.row.created_at < b.row.created_at ? -1 : 1)));

  const enc = new TextEncoder();
  let h = '';
  for (const { t, row } of rows) {
    const data = enc.encode(h + canonical(t, row, t === 'e' ? ENTRY_FIELDS : REVIEW_FIELDS));
    const buf = await subtle.digest('SHA-256', data);
    h = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  const short = h ? `${h.slice(0, 4)}-${h.slice(4, 8)}`.toUpperCase() : '—';
  return { count: rows.length, hex: h, short };
}
