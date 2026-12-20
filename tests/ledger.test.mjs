import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEuros, formatEuros, otherOwesCents, buildState, describeNet, netForUser, journalDigest, discussionDigest, buildThreads, currentEntryId, statusGroups } from '../ledger.js';

const A = 'user-a', B = 'user-b';
const members = [
  { user_id: A, slot: 1, display_name: 'Alice', email: 'a@ex.fr' },
  { user_id: B, slot: 2, display_name: 'Bob', email: 'b@ex.fr' },
];
let n = 0;
const ts = () => `2026-12-01T10:00:${String(n++).padStart(2, '0')}.000000+00:00`;
const exp = (id, author, amount, share = 50, over = {}) => ({
  id, author, kind: 'expense', supersedes: null, amount_cents: amount, spent_on: '2026-12-01',
  description: id, category: 'École', author_share_pct: share, created_at: ts(), ...over });
const rev = (id, entry_id, reviewer, decision, over = {}) => ({ id, entry_id, reviewer, decision, comment: null, created_at: ts(), ...over });

test('parseEuros : formats français et rejets', () => {
  assert.equal(parseEuros('12,50'), 1250);
  assert.equal(parseEuros('12.5'), 1250);
  assert.equal(parseEuros('1 234,56 €'), 123456);
  assert.equal(parseEuros('0'), null);
  assert.equal(parseEuros('-5'), null);
  assert.equal(parseEuros('1,234'), null);
  assert.equal(parseEuros('abc'), null);
  assert.equal(parseEuros(''), null);
  assert.equal(parseEuros('0,01'), 1);
});

test('formatEuros', () => {
  assert.match(formatEuros(1250), /12,50\s€/);
  assert.match(formatEuros(-1250), /^-12,50\s€/);
  assert.match(formatEuros(500, { sign: true }), /^\+5,00/);
});

test('part due par l’autre : 50/50, 100 % payé, 0 % (tout à l’autre), arrondi', () => {
  assert.equal(otherOwesCents(exp('x', A, 10000, 50)), 5000);
  assert.equal(otherOwesCents(exp('x', A, 10000, 100)), 0);
  assert.equal(otherOwesCents(exp('x', A, 10000, 0)), 10000);
  assert.equal(otherOwesCents(exp('x', A, 1001, 50)), 501);   // 500,5 -> 501 (arrondi au plus proche)
  assert.equal(otherOwesCents({ kind: 'settlement', amount_cents: 777 }), 777);
});

test('solde : seules les écritures acceptées comptent dans le "confirmé"', () => {
  const entries = [exp('e1', A, 10000), exp('e2', B, 4000), exp('e3', A, 2000)];
  const reviews = [rev('r1', 'e1', B, 'accepted'), rev('r2', 'e2', A, 'accepted')];
  const s = buildState(entries, reviews, members);
  // e1 : B doit 50 € à A ; e2 : A doit 20 € à B ; e3 en attente
  assert.equal(s.confirmedNet, 5000 - 2000);
  assert.equal(s.projectedNet, 5000 - 2000 + 1000);
  assert.equal(s.pendingCount, 1);
  assert.deepEqual(describeNet(s.confirmedNet, members).debtor.display_name, 'Bob');
});

test('solde : une écriture contestée sort du solde projeté', () => {
  const entries = [exp('e1', A, 10000)];
  const reviews = [rev('r1', 'e1', B, 'contested', { comment: 'Pas d’accord' })];
  const s = buildState(entries, reviews, members);
  assert.equal(s.items[0].status, 'contested');
  assert.equal(s.confirmedNet, 0);
  assert.equal(s.projectedNet, 0);
  assert.equal(s.contestedCount, 1);
});

test('solde : la dernière validation l’emporte (contesté puis accepté)', () => {
  const entries = [exp('e1', A, 10000)];
  const reviews = [rev('r1', 'e1', B, 'contested', { comment: '?' }), rev('r2', 'e1', B, 'accepted')];
  const s = buildState(entries, reviews, members);
  assert.equal(s.items[0].status, 'accepted');
  assert.equal(s.confirmedNet, 5000);
});

test('versions : la correction remplace l’ancienne et repart en attente', () => {
  const e1 = exp('e1', A, 10000);
  const e1b = exp('e1b', A, 12000, 50, { supersedes: 'e1', note: 'Montant corrigé' });
  const reviews = [rev('r1', 'e1', B, 'accepted')];
  const s = buildState([e1, e1b], reviews, members);
  assert.equal(s.items.length, 1);
  assert.equal(s.items[0].id, 'e1b');
  assert.equal(s.items[0].status, 'pending');            // l'ancienne validation ne se transmet pas
  assert.equal(s.items[0].history.length, 1);
  assert.equal(s.confirmedNet, 0);
  assert.equal(s.projectedNet, 6000);
});

test('annulation : l’écriture annulée sort du solde mais reste dans l’historique', () => {
  const e1 = exp('e1', A, 10000);
  const v = { id: 'v1', author: A, kind: 'void', supersedes: 'e1', created_at: ts(), note: 'Doublon' };
  const s = buildState([e1, v], [rev('r1', 'e1', B, 'accepted')], members);
  assert.equal(s.items.length, 0);
  assert.equal(s.confirmedNet, 0);
  assert.equal(s.voided.length, 1);
  assert.equal(s.voided[0].id, 'e1');
  assert.equal(s.voided[0].voided_note, 'Doublon');
});

test('remboursement accepté : compense la dette', () => {
  const entries = [exp('e1', A, 10000),
    { id: 's1', author: B, kind: 'settlement', supersedes: null, amount_cents: 5000, spent_on: '2026-12-05', created_at: ts() }];
  const reviews = [rev('r1', 'e1', B, 'accepted'), rev('r2', 's1', A, 'accepted')];
  const s = buildState(entries, reviews, members);
  assert.equal(s.confirmedNet, 0);
  assert.equal(describeNet(s.confirmedNet, members).settled, true);
});

test('remboursement non encore confirmé : ne réduit pas le solde confirmé', () => {
  const entries = [exp('e1', A, 10000),
    { id: 's1', author: B, kind: 'settlement', supersedes: null, amount_cents: 5000, spent_on: '2026-12-05', created_at: ts() }];
  const s = buildState(entries, [rev('r1', 'e1', B, 'accepted')], members);
  assert.equal(s.confirmedNet, 5000);
  assert.equal(s.projectedNet, 0);
});

test('point de vue : netForUser', () => {
  assert.equal(netForUser(3000, members, A), -3000);   // B doit 30 € à A -> A "doit" -30
  assert.equal(netForUser(3000, members, B), 3000);
});

test('empreinte : déterministe, indépendante de l’ordre, sensible à toute altération', async () => {
  const entries = [exp('e1', A, 10000), exp('e2', B, 4000)];
  const reviews = [rev('r1', 'e1', B, 'accepted')];
  const d1 = await journalDigest(entries, reviews);
  const d2 = await journalDigest([...entries].reverse(), reviews);
  assert.equal(d1.hex, d2.hex);
  assert.equal(d1.count, 3);
  assert.match(d1.short, /^[0-9A-F]{4}-[0-9A-F]{4}$/);
  const tampered = entries.map((e) => (e.id === 'e1' ? { ...e, amount_cents: 10001 } : e));
  assert.notEqual((await journalDigest(tampered, reviews)).hex, d1.hex);
  const retro = reviews.map((r) => ({ ...r, decision: 'contested' }));
  assert.notEqual((await journalDigest(entries, retro)).hex, d1.hex);
  assert.notEqual((await journalDigest(entries.slice(1), reviews)).hex, d1.hex);
  assert.equal((await journalDigest([], [])).short, '—');
});

// ---------------------------------------------------------------- Questions / tâches
const thr = (id, author, over = {}) => ({ id, household_id: 'h', author, kind: 'question', title: id, body: null, due_on: null, entry_id: null, created_at: ts(), ...over });
const pst = (id, thread_id, author, kind = 'reply', body = 'x') => ({ id, thread_id, author, kind, body, created_at: ts() });

test('questions : tour de parole et statut, selon le point de vue', () => {
  const t = thr('t1', A);
  let s = buildThreads([t], [], A);
  assert.equal(s.list[0].status, 'open');
  assert.equal(s.list[0].myTurn, false);                 // Alice attend la réponse
  assert.equal(buildThreads([t], [], B).list[0].myTurn, true);   // Bob doit répondre
  assert.equal(buildThreads([t], [], B).myTurnCount, 1);

  const posts = [pst('p1', 't1', B, 'reply', 'Oui, mardi')];
  s = buildThreads([t], posts, A);
  assert.equal(s.list[0].askerTurn, true);
  assert.equal(s.list[0].myTurn, true);                  // Alice doit valider la réponse
  assert.equal(buildThreads([t], posts, B).list[0].myTurn, false);

  posts.push(pst('p2', 't1', A, 'reply', 'Quelle heure ?'));
  assert.equal(buildThreads([t], posts, B).list[0].myTurn, true);  // relance : à Bob

  posts.push(pst('p3', 't1', B, 'reply', '17h'), pst('p4', 't1', A, 'resolved', null));
  s = buildThreads([t], posts, A);
  assert.equal(s.list[0].status, 'resolved');
  assert.equal(s.list[0].closedBy.id, 'p4');
  assert.equal(s.myTurnCount, 0);
  assert.equal(s.list[0].replyCount, 3);

  posts.push(pst('p5', 't1', A, 'reopened', 'En fait non'));
  s = buildThreads([t], posts, B);
  assert.equal(s.list[0].status, 'open');
  assert.equal(s.list[0].myTurn, true);                  // réouverture = à Bob de répondre
});

test('questions : retirée, puis tri (ouvertes d’abord, activité récente en tête)', () => {
  const t1 = thr('a', A), t2 = thr('b', B), t3 = thr('c', A);
  const posts = [pst('x1', 'a', A, 'withdrawn', null), pst('x2', 'b', A, 'reply', 'ok')];
  const s = buildThreads([t1, t2, t3], posts, A);
  assert.deepEqual(s.list.map((t) => [t.id, t.status]), [['b', 'open'], ['c', 'open'], ['a', 'withdrawn']]);
  assert.equal(s.openCount, 2);
});

test('questions : rattachement à une écriture qui suit ses corrections', () => {
  const v1 = exp('v1', A, 1000);
  const v2 = exp('v2', A, 1200, 50, { supersedes: 'v1' });
  const v3 = { id: 'v3', author: A, kind: 'void', supersedes: 'v2', created_at: ts() };
  assert.equal(currentEntryId('v1', [v1, v2]), 'v2');
  assert.equal(currentEntryId('v1', [v1, v2, v3]), 'v2');  // annulée : reste sur la dernière version
  const s = buildThreads([thr('t', B, { entry_id: 'v1' })], [], A, [v1, v2]);
  assert.equal(s.byEntry.get('v2').length, 1);
});

test('empreinte des discussions : séparée, déterministe, sensible à toute altération', async () => {
  const t = thr('t9', A);
  const posts = [pst('q1', 't9', B, 'reply', 'oui'), pst('q2', 't9', A, 'resolved', null)];
  const d1 = await discussionDigest([t], posts);
  assert.equal(d1.count, 3);
  assert.equal((await discussionDigest([t], [...posts].reverse())).hex, d1.hex);
  assert.notEqual((await discussionDigest([t], [{ ...posts[0], body: 'non' }, posts[1]])).hex, d1.hex);
  assert.notEqual((await discussionDigest([t], posts.slice(0, 1))).hex, d1.hex);
  // L'empreinte du journal ne dépend pas des discussions
  assert.equal((await journalDigest([], [])).short, '—');
});

// ------------------------------------------------------------ import CSV
import { parseCsv, csvToEntries } from '../ledger.js';
import { readFileSync } from 'node:fs';

const OPTS = { myName: 'Alice', otherName: 'Bob', today: '2026-12-18' };

test('parseCsv : séparateurs, guillemets, BOM, sauts de ligne', () => {
  assert.deepEqual(parseCsv('﻿a;b\r\n"x;y";"il dit ""oui"""\n'), [['a', 'b'], ['x;y', 'il dit "oui"']]);
  assert.deepEqual(parseCsv('a,b\n1,2'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv('a\tb\n"multi\nligne"\t2\n\n'), [['a', 'b'], ['multi\nligne', '2']]);
});

test('import : relit le fichier produit par l’export', () => {
  const csv = '﻿"Date";"Type";"Payé/versé par";"Description";"Catégorie";"Montant (€)";"Part de l’auteur (%)";"Dû par l’autre (€)";"Statut";"Note"\r\n'
    + '"2026-11-30";"Dépense";"Alice";"Cantine";"École";"72,80";"50";"36,40";"Validé";""\r\n'
    + '"2026-12-01";"Remboursement";"Alice";"";"";"100,00";"";"100,00";"En attente";"\'-solde"\r\n'
    + '"2026-12-02";"Dépense";"Bob";"Pharmacie";"Santé";"10,00";"50";"5,00";"Validé";""';
  const r = csvToEntries(csv, OPTS);
  assert.deepEqual(r.errors, []);
  assert.equal(r.entries.length, 2);
  assert.deepEqual(r.entries[0].entry, { kind: 'expense', amount_cents: 7280, spent_on: '2026-11-30', note: null, description: 'Cantine', category: 'École', author_share_pct: 50 });
  assert.deepEqual(r.entries[1].entry, { kind: 'settlement', amount_cents: 10000, spent_on: '2026-12-01', note: '-solde', description: null });
  assert.equal(r.skipped.length, 1);                 // payée par Bob : à lui de l'importer
  assert.match(r.skipped[0].reason, /Bob/);
});

test('import : erreurs ligne par ligne, catégorie inconnue, doublons', () => {
  const csv = 'date,montant,description,categorie,part\n'
    + '31/02/2026,10,X,École,50\n'          // date impossible
    + '2027-01-15,10,X,École,50\n'          // futur
    + '2026-12-01,-3,X,École,50\n'          // montant
    + '2026-12-01,10,,École,50\n'           // description
    + '2026-12-01,10,X,École,150\n'         // part
    + '01/12/2026,"12,5",Judo,Sport,\n'      // catégorie inconnue -> Autre, part 50 par défaut
    + '2026-12-03,20,Cantine,ecole,30';     // déjà présente
  const existing = [{ kind: 'expense', spent_on: '2026-12-03', amount_cents: 2000, description: 'cantine' }];
  const r = csvToEntries(csv, { ...OPTS, existing });
  assert.deepEqual(r.errors.map((e) => e.line), [2, 3, 4, 5, 6]);
  assert.equal(r.entries.length, 1);
  assert.deepEqual(r.entries[0].entry, { kind: 'expense', amount_cents: 1250, spent_on: '2026-12-01', note: null, description: 'Judo', category: 'Autre', author_share_pct: 50 });
  assert.equal(r.warnings.length, 1);
  assert.deepEqual(r.skipped.map((s) => s.line), [8]);
});

test('import : en-tête sans Date/Montant refusé, payeur inconnu signalé', () => {
  assert.match(csvToEntries('a;b\n1;2', OPTS).errors[0].reason, /Date/);
  const r = csvToEntries('Date;Montant;Description;Payé par\n2026-12-01;5;X;Eve', OPTS);
  assert.match(r.errors[0].reason, /Payeur inconnu/);
});

test('jeux de démo : parent 1, parent 2, puis parent 1 à nouveau importent tout', () => {
  const read = (f) => readFileSync(new URL(`../demo/${f}`, import.meta.url), 'utf8');
  const A = { myName: 'Alice', otherName: 'Bob', myId: 'A' }, B = { myName: 'Bob', otherName: 'Alice', myId: 'B' };
  // Simule la base : ce qui a été importé jusque-là.
  const items = [], threads = [];
  const apply = (r, author) => {
    const ids = r.entries.map(({ entry }) => { const id = `e${items.length}`; items.push({ id, author, ...entry }); return id; });
    const tids = r.threads.map(({ thread }) => { const id = `t${threads.length}`; threads.push({ id, author, title: thread.title, entry_id: thread.entryId ?? ids[thread.entryIndex] ?? null, posts: [] }); return id; });
    for (const { post } of r.posts) threads.find((t) => t.id === (post.threadId ?? tids[post.threadIndex])).posts.push({ author, kind: 'reply', body: post.body });
  };
  const run = (f, who) => csvToEntries(read(f), { ...OPTS, ...who, existing: items.filter((e) => e.author === who.myId), items, threads });

  const r1 = run('demo-parent-1.csv', A);
  assert.deepEqual([r1.errors, r1.warnings], [[], []]);
  assert.deepEqual([r1.entries.length, r1.threads.length, r1.posts.length, r1.skipped.length], [20, 3, 0, 3]);   // réponses : questions de Bob pas encore là
  apply(r1, 'A');

  const r2 = run('demo-parent-2.csv', B);
  assert.deepEqual([r2.errors, r2.warnings, r2.skipped], [[], [], []]);
  assert.deepEqual([r2.entries.length, r2.threads.length, r2.posts.length], [18, 3, 3]);
  apply(r2, 'B');
  assert.ok(threads.find((t) => t.title.startsWith('Licence judo')).entry_id, 'question de Bob liée à la dépense d’Alice');

  const r3 = run('demo-parent-1.csv', A);                        // 2e passage : seules les réponses restent
  assert.deepEqual([r3.errors, r3.warnings], [[], []]);
  assert.deepEqual([r3.entries.length, r3.threads.length, r3.posts.length], [0, 0, 3]);
  apply(r3, 'A');
  assert.equal(csvToEntries(read('demo-parent-1.csv'), { ...OPTS, ...A, existing: items.filter((e) => e.author === 'A'), items, threads }).posts.length, 0);
  assert.equal(threads.length, 6);
  assert.ok(threads.every((t) => t.posts.length === 1));
});

// ------------------------------------------------------------ dépenses par catégorie
import { spendByCategory } from '../ledger.js';

test('spendByCategory : par catégorie et par payeur, contestées et virements exclus, période', () => {
  const items = [
    { kind: 'expense', category: 'Santé', amount_cents: 3000, authorSlot: 1, status: 'accepted', spent_on: '2026-11-02' },
    { kind: 'expense', category: 'Santé', amount_cents: 1000, authorSlot: 2, status: 'pending', spent_on: '2026-12-02' },
    { kind: 'expense', category: 'École', amount_cents: 5000, authorSlot: 2, status: 'accepted', spent_on: '2026-12-05' },
    { kind: 'expense', category: 'Loisirs', amount_cents: 9999, authorSlot: 1, status: 'contested', spent_on: '2026-12-05' },
    { kind: 'settlement', amount_cents: 7777, authorSlot: 1, status: 'accepted', spent_on: '2026-12-05' },
  ];
  const all = spendByCategory(items);
  assert.deepEqual(all.rows.map((r) => [r.category, r.total, r.bySlot[1], r.bySlot[2]]), [['École', 5000, 0, 5000], ['Santé', 4000, 3000, 1000]]);
  assert.deepEqual([all.total, all.bySlot[1], all.bySlot[2]], [9000, 3000, 6000]);
  const dec = spendByCategory(items, { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(dec.rows.map((r) => [r.category, r.total]), [['École', 5000], ['Santé', 1000]]);
  assert.equal(spendByCategory([], {}).rows.length, 0);
});

test('import : questions, tâches et réponses', () => {
  const csv = 'Type;Auteur;Date;Description;Montant;Note;Écriture\n'
    + 'Dépense;Alice;2026-12-01;Cantine;20;;\n'
    + 'Question;Alice;;Cantine : tarif réduit ?;;On y a droit ?;Cantine\n'          // lien vers l'écriture du même fichier
    + 'Tâche;;2026-12-28;Prendre rdv dentiste;;Contrôle annuel;\n'                 // échéance future autorisée
    + 'Question;;;Lunettes;;;Pharmacie\n'                                         // lien vers une écriture existante
    + 'Question;;;Inconnue;;;Écriture fantôme\n'                                  // lien introuvable : avertissement
    + 'Réponse;;;Cantine : tarif réduit ?;;Je regarde demain;\n'                  // réponse à une question du fichier
    + 'Réponse;;;Sortie au zoo ?;;Oui pour moi;\n'                                // réponse à une question existante
    + 'Réponse;;;Sortie au zoo ?;;Déjà dit;\n'                                    // doublon d'une réponse existante
    + 'Réponse;;;Question absente;;Coucou;\n'                                     // question introuvable : ignorée
    + 'Question;Bob;;Question de Bob;;;\n'                                        // écrite par l'autre : ignorée
    + 'Question;;;Sortie au zoo ?;;;\n'                                           // déjà présente
    + 'Réponse;;;Lunettes;;;\n'                                                   // message vide : erreur
    + 'Tâche;;31/02/2026;Date fausse;;;';                                         // date invalide : erreur
  const threads = [{ id: 'th-zoo', title: 'Sortie au zoo ?', posts: [{ author: 'me', kind: 'reply', body: 'Déjà dit' }] }];
  const items = [{ id: 'e-pharma', description: 'Pharmacie' }];
  const r = csvToEntries(csv, { ...OPTS, myId: 'me', items, threads });
  assert.equal(r.entries.length, 1);
  assert.deepEqual(r.threads.map((x) => x.thread), [
    { kind: 'question', title: 'Cantine : tarif réduit ?', body: 'On y a droit ?', due_on: null, entryIndex: 0 },
    { kind: 'task', title: 'Prendre rdv dentiste', body: 'Contrôle annuel', due_on: '2026-12-28' },
    { kind: 'question', title: 'Lunettes', body: null, due_on: null, entryId: 'e-pharma' },
    { kind: 'question', title: 'Inconnue', body: null, due_on: null },
  ]);
  assert.deepEqual(r.posts.map((x) => x.post), [
    { threadIndex: 0, body: 'Je regarde demain' },
    { threadId: 'th-zoo', body: 'Oui pour moi' },
  ]);
  assert.deepEqual(r.skipped.map((x) => x.line), [9, 10, 11, 12]);
  assert.match(r.skipped[1].reason, /importez d’abord/);
  assert.deepEqual(r.errors.map((x) => x.line), [13, 14]);
  assert.deepEqual(r.warnings.map((x) => x.line), [6]);
});

test('import : questions ignorées si la fonctionnalité n’est pas activée', () => {
  const r = csvToEntries('Type;Description;Note\nQuestion;Test;\n', { ...OPTS, threads: null });
  assert.equal(r.threads.length, 0);
  assert.match(r.skipped[0].reason, /pas encore activées/);
});

test('statusGroups : groupes vus par chaque parent, cohérents avec les soldes', () => {
  const entries = [exp('g1', A, 10000), exp('g2', B, 4000), exp('g3', A, 2000), exp('g4', B, 3000), exp('g5', B, 1700)];
  const reviews = [rev('q1', 'g1', B, 'accepted'), rev('q2', 'g2', A, 'accepted'), rev('q3', 'g5', A, 'contested')];
  const s = buildState(entries, reviews, members);
  const ga = statusGroups(s.items, A);
  assert.deepEqual([ga.accepted.count, ga.accepted.cents, ga.accepted.net], [2, 14000, s.confirmedNet]);
  assert.deepEqual([ga.toReview.count, ga.toReview.cents, ga.toReview.net], [1, 3000, -1500]);  // g4 de Bob
  assert.deepEqual([ga.waiting.count, ga.waiting.cents, ga.waiting.net], [1, 2000, 1000]);      // g3 d'Alice
  assert.deepEqual([ga.contested.count, ga.contested.cents], [1, 1700]);
  assert.equal(ga.accepted.net + ga.toReview.net + ga.waiting.net, s.projectedNet);
  assert.equal(ga.toReview.oldest, entries[3].created_at);
  const gb = statusGroups(s.items, B);                                                          // vue de Bob : inversée
  assert.deepEqual([gb.toReview.count, gb.waiting.count], [1, 1]);
  assert.equal(gb.toReview.net, ga.waiting.net);
});
