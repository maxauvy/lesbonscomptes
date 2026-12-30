// Relevé imprimable (ou enregistrable en PDF) des dépenses et remboursements
// sur une période, présentable à un tiers (médiateur, avocat, juge).
// Construit nœud par nœud : jamais d'innerHTML, le texte saisi est NON FIABLE.
// Le même document sert à l'impression et, autonome, dans la sauvegarde ZIP.
import { formatEuros, describeNet, monthLabel, deName, childrenLabel, agreementState, monthStart } from './ledger.js';
import { countNights, describePattern, describeHolidays } from './agenda.js';

function h(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null && v !== false) n.setAttribute(k, String(v));
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return n;
}
const day = (ymd) => {
  const [y, m, d] = String(ymd).slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
};
const stamp = (iso) => new Date(iso).toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const dayBefore = (ymd) => {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d - 1).toLocaleDateString('sv');
};

/**
 * @param st   ledger.statement(...)
 * @param ctx  { householdName, members, nameOf, me, digest, receiptNames, links, closedThrough, now, showChildren }
 *   links : vrai dans la sauvegarde ZIP (liens vers les justificatifs à côté).
 * @returns {HTMLElement} <article class="releve">
 */
export function statementDocument(st, ctx) {
  const { members, nameOf } = ctx;
  const p = { 1: members.find((m) => m.slot === 1), 2: members.find((m) => m.slot === 2) };
  const eur = (c) => formatEuros(c);
  const netText = (net) => {
    const d = describeNet(net, members);
    return d.settled ? 'personne ne doit rien à personne' : `${d.debtor.display_name} doit ${eur(d.cents)} à ${d.creditor.display_name}`;
  };
  const period = st.from ? `du ${day(st.from)} au ${day(st.to)}` : `jusqu’au ${day(st.to)} (depuis le début)`;

  const receipt = (it) => {
    if (!it.receipt_path) return '—';
    const name = ctx.receiptNames?.get(it.receipt_path);
    if (!name) return 'oui';
    // Code court = fin du nom du fichier dans la sauvegarde ZIP (« … (4ffdfc4f).jpg »).
    const label = `oui · ${/\(([^)]+)\)\.[a-z0-9]+$/i.exec(name)?.[1] ?? ''}`;
    return ctx.links ? h('a', { href: name, title: name }, label) : label;
  };
  const what = (it) => [
    it.kind === 'income' ? h('span', { class: 'rl-muted' }, it.refund_of ? 'Remboursement reçu : ' : 'Revenu : ') : null,
    it.kind === 'pension' ? `Pension ${deName(monthLabel(it.pension_month))}` : null,
    it.kind === 'settlement' ? `Remboursement à ${members.find((m) => m.user_id !== it.author)?.display_name ?? '?'}${it.description ? ` (${it.description})` : ''}` : it.kind === 'pension' ? null : it.description,
    ctx.showChildren && it.children?.length ? h('div', { class: 'rl-muted' }, `Pour ${childrenLabel(it.children)}`) : null,
    it.refundedCents ? h('div', { class: 'rl-muted' }, `Remboursé par un tiers : ${eur(it.refundedCents)} (reste à charge ${eur(Math.max(0, it.amount_cents - it.refundedCents))})`) : null,
    it.history?.length ? h('span', { class: 'rl-muted' }, ` · corrigée${it.history.length > 1 ? ` ${it.history.length} fois` : ''}`) : null,
    it.note ? h('div', { class: 'rl-muted' }, `Note : ${it.note}`) : null,
  ];
  const validation = (it) => {
    if (it.status === 'accepted' && it.tacit) return `D’office${it.autoAcceptAt ? `, le ${day(it.autoAcceptAt.slice(0, 10))}` : ''} (sans réponse dans le délai convenu)`;
    if (it.lastReview) return `${nameOf(it.lastReview.reviewer)}, le ${stamp(it.lastReview.created_at)}`;
    return '—';
  };
  const table = (rows, cols) => h('table', {},
    h('thead', {}, h('tr', {}, cols.map(([label, , cls]) => h('th', { class: cls }, label)))),
    h('tbody', {}, rows.map((it) => h('tr', {}, cols.map(([, cell, cls]) => h('td', { class: cls }, cell(it)))))));
  // Pension alimentaire : à part du solde. Mois de la période (dû, reçu, en
  // attente, retard), puis les versements eux-mêmes.
  const pensionSection = () => {
    const first = st.from ? `${st.from.slice(0, 8)}01` : '';
    const months = (ctx.pensionMonths || []).filter((m) => m.month >= first && m.month <= st.to).reverse();
    if (!months.length && !st.pension?.length) return null;
    const STATUS = { paid: 'Reçue', waiting: 'Versée, réception à confirmer', due: 'À verser', late: 'En retard', none: '—' };
    const late = months.filter((m) => m.status === 'late').reduce((n, m) => n + m.missing, 0);
    return h('section', {},
      h('h2', {}, 'Pension alimentaire'),
      h('p', { class: 'rl-muted' }, 'Elle est suivie à part et n’entre pas dans le solde des frais ci-dessus.'
        + (late ? ` Retard sur la période : ${eur(late)}.` : '')),
      months.length ? table(months, [
        ['Mois', (m) => monthLabel(m.month)],
        ['Versée par', (m) => nameOf(m.payer)],
        ['Due', (m) => eur(m.due), 'rl-num'],
        ['Reçue', (m) => eur(m.received), 'rl-num'],
        ['À confirmer', (m) => (m.waiting ? eur(m.waiting) : '—'), 'rl-num'],
        ['Manque', (m) => (m.missing ? eur(m.missing) : '—'), 'rl-num'],
        ['État', (m) => STATUS[m.status]],
      ]) : null,
      st.pension?.length ? [h('h3', {}, 'Versements'), table(st.pension, [
        ['Date', (it) => day(it.spent_on), 'rl-nowrap'],
        ['Par', (it) => nameOf(it.author)],
        ['Mois', (it) => monthLabel(it.pension_month)],
        ['Montant', (it) => eur(it.amount_cents), 'rl-num'],
        ['Réception', (it) => (it.status === 'pending' ? 'À confirmer' : validation(it))],
      ])] : null);
  };
  const base = [
    ['Date', (it) => day(it.spent_on), 'rl-nowrap'],
    ['Par', (it) => nameOf(it.author)],
    ['Objet', what],
    ['Catégorie', (it) => (it.kind === 'settlement' ? '—' : it.category)],
    ['Montant', (it) => eur(it.amount_cents), 'rl-num'],
    ['Part de l’auteur', (it) => (it.kind === 'settlement' ? '—' : `${it.author_share_pct} %`), 'rl-num'],
    ['Dû par l’autre', (it) => eur(it.valueCents), 'rl-num'],
  ];
  const section = (title, rows, cols, empty, intro) => h('section', {},
    h('h2', {}, title, rows.length ? h('span', { class: 'rl-count' }, ` (${rows.length})`) : null),
    intro ? h('p', { class: 'rl-muted' }, intro) : null,
    rows.length ? table(rows, cols) : h('p', { class: 'rl-muted' }, empty));
  const sum = (rows) => rows.reduce((s, i) => s + i.amount_cents, 0);

  return h('article', { class: 'releve' },
    h('header', {},
      h('p', { class: 'rl-kicker' }, 'Les Bons Comptes · relevé des frais'),
      h('h1', {}, ctx.householdName || 'Frais des enfants'),
      st.child ? h('p', { class: 'rl-period' }, `Dépenses et revenus pour ${st.child}`) : null,
      h('p', { class: 'rl-period' }, `Période ${period}`),
      h('p', { class: 'rl-muted' }, `Parents : ${p[1]?.display_name} (${p[1]?.email}) et ${p[2]?.display_name} (${p[2]?.email}). `
        + `Établi le ${stamp(ctx.now || new Date().toISOString())} par ${ctx.me.display_name}.`
        + (ctx.endedAt ? ` Espace fermé d’un commun accord le ${stamp(ctx.endedAt)}.` : ''))),

    h('section', { class: 'rl-summary' },
      h('h2', {}, 'Synthèse'),
      h('table', { class: 'rl-kv' }, h('tbody', {},
        st.from && !st.child ? h('tr', {}, h('th', {}, `Solde au ${day(dayBefore(st.from))}`), h('td', {}, netText(st.openingNet))) : null,
        h('tr', {}, h('th', {}, 'Dépenses validées, payées par'), h('td', {}, `${p[1].display_name} : ${eur(st.paid[1])} · ${p[2].display_name} : ${eur(st.paid[2])}`)),
        h('tr', {}, h('th', {}, 'À la charge de chacun, après partage'), h('td', {}, `${p[1].display_name} : ${eur(st.borne[1])} · ${p[2].display_name} : ${eur(st.borne[2])}`)),
        st.received[1] || st.received[2] ? h('tr', {}, h('th', {}, 'Revenus validés (allocations, remboursements mutuelle…), reçus par'), h('td', {}, `${p[1].display_name} : ${eur(st.received[1])} · ${p[2].display_name} : ${eur(st.received[2])}`)) : null,
        st.child ? null : h('tr', {}, h('th', {}, 'Remboursements validés, versés par'), h('td', {}, `${p[1].display_name} : ${eur(st.settled[1])} · ${p[2].display_name} : ${eur(st.settled[2])}`)),
        st.child ? null : h('tr', { class: 'rl-total' }, h('th', {}, `Solde au ${day(st.to)}`), h('td', {}, netText(st.closingNet))),
        h('tr', {}, h('th', {}, st.child ? 'Non comptés ci-dessus' : 'Non comptés dans le solde'), h('td', {},
          `${st.pending.length} en attente de validation (${eur(sum(st.pending))}) · ${st.contested.length} avec « Pas d’accord » (${eur(sum(st.contested))})`)))),
      st.child ? h('p', { class: 'rl-muted' }, `Ce relevé ne contient que les dépenses et les revenus qui concernent ${st.child}. Ceux qui concernent aussi d’autres enfants y figurent en entier. `
        + 'Il n’indique pas de solde : les remboursements entre parents portent sur l’ensemble des frais.'
        + (st.unassigned ? ` Sur la période, ${st.unassigned > 1 ? `${st.unassigned} dépenses ou revenus sans enfant précisé n’y figurent pas` : 'une dépense ou un revenu sans enfant précisé n’y figure pas'}.` : '')) : null,
      h('p', { class: 'rl-muted' }, 'Seul ce que l’autre parent a validé (ou ce qui a été validé d’office, selon la règle acceptée par les deux) ' + (st.child ? 'est compté dans ces totaux. ' : 'compte dans le solde. ')
        + (st.child ? '' : 'Le solde tient compte de tout ce qui précède la fin de la période. ')
        + '« Part de l’auteur » est la part que le parent qui a payé garde à sa charge (pour un revenu, celle qu’il garde). '
        + '« Dû par l’autre » est négatif pour un revenu, car c’est alors celui qui l’a reçu qui doit cette part à l’autre.'
        + (ctx.closedThrough ? ` Les comptes ont été arrêtés d’un commun accord au ${day(ctx.closedThrough)}. Rien ne peut plus changer avant cette date.` : ''))),

    section(st.child ? 'Dépenses et revenus validés' : 'Dépenses et remboursements validés', st.accepted,
      [...base, ['Validé par', validation], ['Justificatif', receipt, 'rl-small']], 'Aucun sur la période.'),
    section('En attente de validation', st.pending,
      [...base, ['Saisi le', (it) => stamp(it.created_at), 'rl-nowrap'], ['Justificatif', receipt, 'rl-small']], 'Aucun.'),
    section('« Pas d’accord »', st.contested,
      [...base, ['Réponse', (it) => [`${nameOf(it.lastReview?.reviewer)}, le ${it.lastReview ? stamp(it.lastReview.created_at) : '—'}`,
        it.lastReview?.comment ? h('div', {}, `« ${it.lastReview.comment} »`) : null]], ['Justificatif', receipt, 'rl-small']],
      'Aucun.', st.child ? 'Exclus des totaux.' : 'Exclus du solde.'),
    pensionSection(),
    st.voided.length ? section('Annulés par leur auteur', st.voided,
      [['Date', (it) => day(it.spent_on), 'rl-nowrap'], ['Par', (it) => nameOf(it.author)], ['Objet', what],
        ['Montant', (it) => eur(it.amount_cents), 'rl-num'],
        ['Annulé le', (it) => [stamp(it.voided_at), it.voided_note ? h('div', { class: 'rl-muted' }, `Motif : ${it.voided_note}`) : null]]],
      '', 'Ils restent visibles, mais ne sont pas comptés dans le solde.') : null,

    h('footer', {},
      h('h2', {}, 'Vérification'),
      h('p', {}, 'Code de vérification des dépenses : ', h('strong', { class: 'rl-code' }, ctx.digest?.short || '—'),
        ` (${ctx.digest?.count ?? 0} événements, tout l’historique).`),
      ctx.digest?.hex ? h('p', { class: 'rl-muted rl-mono' }, `Empreinte complète (SHA-256 chaînée) : ${ctx.digest.hex}`) : null,
      h('p', { class: 'rl-muted' }, 'Ce code est calculé à partir de tout l’historique (saisies, corrections, validations). Les deux parents voient le même tant que rien n’a été modifié. '
        + 'En le comparant avec celui qu’affiche l’application de l’autre parent (Réglages → Documents → Vérifier que rien n’a été modifié), on peut confirmer que ce relevé n’a pas été retouché.'),
      h('p', { class: 'rl-muted' }, 'Document établi automatiquement à partir des saisies et des validations des deux parents. Il ne remplace ni un accord, ni une décision de justice.')));
}

/**
 * Échanges imprimables : questions, tâches et demandes d'accord, mot pour mot.
 * @param list  ledger.threadsBetween(...)
 * @param ctx   { householdName, members, nameOf, me, digest (celui des discussions), entryOf, from, to, now }
 */
export function discussionsDocument(list, ctx) {
  const { members, nameOf } = ctx;
  const [a, b] = [1, 2].map((n) => members.find((m) => m.slot === n));
  const KIND = { question: 'Question', task: 'Tâche', agreement: 'Demande d’accord' };
  const AGREED = { waiting: 'Sans réponse', approved: 'Accord donné', done: 'Accord donné, terminée', declined: 'Refusée', withdrawn: 'Retirée' };
  const state = (t) => (t.kind === 'agreement' ? AGREED[agreementState(t)]
    : t.status === 'open' ? 'En cours' : t.status === 'withdrawn' ? 'Retirée' : t.kind === 'task' ? 'Faite' : 'Répondue');
  const did = (t, p) => ({ reply: 'a répondu', approved: 'a donné son accord', declined: 'a refusé', withdrawn: 'a retiré sa demande', reopened: 'a rouvert l’échange',
    resolved: `a marqué l’échange comme ${{ task: 'fait', agreement: 'terminé' }[t.kind] || 'répondu'}` })[p.kind];
  const message = (x, verb) => h('div', { class: 'rl-msg' },
    h('p', { class: 'rl-who' }, h('strong', {}, nameOf(x.author)), ` ${verb}, le ${stamp(x.created_at)}`),
    x.body ? h('p', { class: 'rl-body' }, x.body) : null);
  const facts = (t) => {
    const e = t.entry_id ? ctx.entryOf(t.entryHead ?? t.entry_id) : null;
    return [state(t), t.category,
      t.kind === 'agreement' ? `Montant prévu : ${formatEuros(t.amount_cents)}, dont ${t.author_share_pct} % pour ${nameOf(t.author)}` : null,
      t.due_on ? `${t.kind === 'agreement' ? 'Prévu' : 'À faire'} pour le ${day(t.due_on)}` : null,
      e ? `À propos de « ${e.description || 'remboursement'} » du ${day(e.spent_on)} (${formatEuros(e.amount_cents)})` : null].filter(Boolean).join(' · ');
  };
  return h('article', { class: 'releve' },
    h('header', {},
      h('p', { class: 'rl-kicker' }, 'Les Bons Comptes · échanges'),
      h('h1', {}, ctx.householdName || 'Frais des enfants'),
      h('p', { class: 'rl-period' }, ctx.from ? `Période du ${day(ctx.from)} au ${day(ctx.to)}` : `Jusqu’au ${day(ctx.to)} (depuis le début)`),
      h('p', { class: 'rl-muted' }, `Parents : ${a?.display_name} (${a?.email}) et ${b?.display_name} (${b?.email}). `
        + `Établi le ${stamp(ctx.now || new Date().toISOString())} par ${ctx.me.display_name}.`),
      h('p', { class: 'rl-muted' }, 'Questions, tâches et demandes d’accord, du plus ancien au plus récent, mot pour mot. Un échange actif pendant la période est reproduit en entier, même s’il a commencé avant ou continué après.')),
    list.length ? list.map((t) => h('section', { class: 'rl-thread' },
      h('h2', {}, `${KIND[t.kind]} : ${t.title}`),
      h('p', { class: 'rl-muted' }, facts(t)),
      message(t, { task: 'a créé cette tâche', agreement: 'a demandé cet accord' }[t.kind] || 'a posé cette question'),
      t.posts.map((p) => message(p, did(t, p))))) : h('p', {}, 'Aucun échange sur la période.'),
    h('footer', {},
      h('h2', {}, 'Vérification'),
      h('p', {}, 'Code de vérification des discussions : ', h('strong', { class: 'rl-code' }, ctx.digest?.short || '—'), ` (${ctx.digest?.count ?? 0} messages, tout l’historique).`),
      ctx.digest?.hex ? h('p', { class: 'rl-muted rl-mono' }, `Empreinte complète (SHA-256 chaînée) : ${ctx.digest.hex}`) : null,
      h('p', { class: 'rl-muted' }, 'Ce code est calculé à partir de tous les messages, qui ne peuvent être ni modifiés ni supprimés. En le comparant avec celui qu’affiche l’application de l’autre parent '
        + '(Réglages → Documents → Vérifier que rien n’a été modifié), on peut confirmer que l’historique est le même des deux côtés.')));
}

/**
 * Agenda de garde imprimable : rythmes, soirs chez chacun mois par mois, et toutes les demandes avec leur réponse.
 * @param c    agenda.buildCustody(...)
 * @param ctx  { householdName, members, nameOf, me, today, now }
 */
export function custodyDocument(c, ctx) {
  const { members, nameOf } = ctx;
  const at = (slot) => members.find((m) => m.slot === slot)?.display_name ?? '?';
  const STATUS = { pending: 'En attente', accepted: 'Acceptée', refused: 'Refusée', withdrawn: 'Retirée' };
  const table = (head, rows) => h('table', {}, h('thead', {}, h('tr', {}, head.map((x) => h('th', {}, x)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, r.map((x) => h('td', {}, x))))));
  const what = (r) => (r.kind === 'holidays'
    ? [`Partage des vacances (${r.zone === 'Corse' ? 'Corse' : `zone ${r.zone}`}) à partir du ${day(r.start_on)}`, describeHolidays(r.holidays, (s) => `chez ${at(s)}`).map(([name, text]) => h('div', { class: 'rl-muted' }, `${name} : ${text}`))]
    : r.kind === 'rhythm'
    ? [`Rythme à partir du ${day(r.start_on)}, relais à ${r.handover_time.slice(0, 5)}`, describePattern(r.pattern, at).map((w, i, all) => h('div', { class: 'rl-muted' }, all.length > 1 ? `Semaine ${i + 1} : ${w}` : w))]
    : [`Chez ${at(r.to_slot)} du ${day(r.start_on)} au ${day(r.end_on)}`, r.swap_start ? h('div', {}, `En échange, chez ${at(3 - r.to_slot)} du ${day(r.swap_start)} au ${day(r.swap_end)}`) : null]);
  // Des soirs passés seulement : ceux qui viennent peuvent encore changer.
  const months = [];
  const first = c.rhythms.reduce((a, r) => (!a || r.start_on < a ? r.start_on : a), null);
  if (first) {
    for (let m = monthStart(first); m <= ctx.today; m = monthStart(m, 1)) {
      const end = monthStart(m, 1);
      const n = countNights(c, m, end < ctx.today ? end : ctx.today);
      if (n[1] + n[2]) months.push([monthLabel(m), String(n[1]), String(n[2])]);
    }
  }
  return h('article', { class: 'releve' },
    h('header', {},
      h('p', { class: 'rl-kicker' }, 'Les Bons Comptes · agenda de garde'),
      h('h1', {}, ctx.householdName || 'Garde des enfants'),
      h('p', { class: 'rl-muted' }, `Parents : ${[1, 2].map((s) => members.find((m) => m.slot === s)).map((m) => `${m?.display_name} (${m?.email})`).join(' et ')}. `
        + `Établi le ${stamp(ctx.now || new Date().toISOString())} par ${ctx.me.display_name}.`),
      h('p', { class: 'rl-muted' }, 'Les dates vont d’un relais à l’autre. L’agenda convenu ne dit pas ce qui s’est réellement passé : il montre ce que les deux parents ont accepté.')),
    months.length ? h('section', {}, h('h2', {}, 'Soirs convenus, mois par mois'),
      h('p', { class: 'rl-muted' }, `Jusqu’à la veille du ${day(ctx.today)}.`), table(['Mois', `Chez ${at(1)}`, `Chez ${at(2)}`], months)) : null,
    h('section', {}, h('h2', {}, 'Toutes les demandes'),
      table(['Demandée', 'Objet', 'Motif', 'Réponse'], [...c.list].reverse().map((r) => [
        [`${nameOf(r.author)}, le ${stamp(r.created_at)}`], what(r), r.reason ? `« ${r.reason} »` : '—',
        r.answer ? [`${STATUS[r.status]} par ${nameOf(r.answer.author)}, le ${stamp(r.answer.created_at)}`, r.answer.comment ? h('div', {}, `« ${r.answer.comment} »`) : null] : STATUS.pending]))),
    h('footer', {}, h('p', { class: 'rl-muted' }, 'Document établi automatiquement à partir des demandes et des réponses des deux parents, qui ne peuvent être ni modifiées ni supprimées. Il ne remplace ni un accord, ni une décision de justice.')));
}
