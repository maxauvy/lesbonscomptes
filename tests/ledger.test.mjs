import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEuros, formatEuros, otherOwesCents, buildState, describeNet, netForUser, journalDigest, discussionDigest, buildThreads, currentEntryId, statusGroups, closurePreview, closureChoices, balanceBreakdown, leftToRepay } from '../ledger.js';

const A = 'user-a', B = 'user-b';
const members = [
  { user_id: A, slot: 1, display_name: 'Alice', email: 'a@ex.fr' },
  { user_id: B, slot: 2, display_name: 'Bob', email: 'b@ex.fr' },
];
let n = 0;
const ts = () => `2026-12-01T10:00:${String(n++).padStart(2, '0')}.000000+00:00`;
const exp = (id, author, amount, share = 50, over = {}) => ({
  id, author, kind: 'expense', supersedes: null, amount_cents: amount, spent_on: '2026-12-01',
  description: id, category: 'Scolarité', author_share_pct: share, created_at: ts(), ...over });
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

test('catégories : « École » devenue « Scolarité », catégorie des questions (choisie, sinon celle de la dépense, sinon « Autre »)', () => {
  const old = exp('old', A, 1000, 50, { category: 'École' });
  const corr = exp('corr', A, 1200, 50, { category: 'Santé', supersedes: 'old' });
  assert.equal(buildState([old], [], members).items[0].category, 'Scolarité');
  const t = (id, over) => thr(id, A, over);
  const s = buildThreads([t('libre'), t('choisie', { category: 'Garde' }), t('ancienne', { category: 'École' }),
    t('liee', { entry_id: 'old' }), t('liee-choisie', { entry_id: 'old', category: 'Loisirs' })], [], A, [old, corr]);
  const cat = Object.fromEntries(s.list.map((x) => [x.id, x.category]));
  assert.deepEqual(cat, { libre: 'Autre', choisie: 'Garde', ancienne: 'Scolarité', liee: 'Santé', 'liee-choisie': 'Loisirs' });   // liée : version courante
  const r = importCsv('Type;Description;Catégorie\nTâche;A;Ecole\nTâche;B;santé\nQuestion;C;Bricolage\nTâche;D;\n', { ...OPTS, threads: [] });
  assert.deepEqual(r.threads.map((x) => x.thread.category), ['Scolarité', 'Santé', 'Autre', null]);
  assert.deepEqual(r.warnings.map((x) => x.line), [4]);
  assert.equal(importCsv('Date;Montant;Description;Catégorie\n2026-12-01;10;X;École\n', OPTS).entries[0].entry.category, 'Scolarité');
});

test('empreinte des discussions : séparée, déterministe, sensible à toute altération', async () => {
  const t = thr('t9', A);
  const posts = [pst('q1', 't9', B, 'reply', 'oui'), pst('q2', 't9', A, 'resolved', null)];
  const d1 = await discussionDigest([t], posts);
  assert.equal(d1.count, 3);
  assert.equal((await discussionDigest([t], [...posts].reverse())).hex, d1.hex);
  assert.notEqual((await discussionDigest([t], [{ ...posts[0], body: 'non' }, posts[1]])).hex, d1.hex);
  assert.notEqual((await discussionDigest([t], posts.slice(0, 1))).hex, d1.hex);
  assert.notEqual((await discussionDigest([{ ...t, category: 'Santé' }], posts)).hex, d1.hex);
  // L'empreinte du journal ne dépend pas des discussions
  assert.equal((await journalDigest([], [])).short, '—');
});

// ------------------------------------------------------------ CSV (export et import)
import { parseCsv, importCsv, exportCsv, CSV_COLUMNS } from '../ledger.js';
import { readFileSync } from 'node:fs';

const OPTS = { myName: 'Alice', otherName: 'Bob', today: '2026-12-18' };
const nameOfTest = (id) => ({ [A]: 'Alice', [B]: 'Bob' }[id]);

test('parseCsv : séparateurs, guillemets, BOM, sauts de ligne', () => {
  assert.deepEqual(parseCsv('\ufeffa;b\r\n"x;y";"il dit ""oui"""\n'), [['a', 'b'], ['x;y', 'il dit "oui"']]);
  assert.deepEqual(parseCsv('a,b\n1,2'), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv('a\tb\n"multi\nligne"\t2\n\n'), [['a', 'b'], ['multi\nligne', '2']]);
});

test('export : colonnes, libellés du quotidien, statuts, questions suivies de leurs réponses, formules neutralisées', () => {
  const entries = [
    exp('Cantine', A, 7280, 50, { spent_on: '2026-11-30' }),
    { id: 's1', author: A, kind: 'settlement', supersedes: null, amount_cents: 10000, spent_on: '2026-12-01', description: null, note: '-solde', created_at: ts() },
    exp('=HYPERLINK("x")', B, 1000, 30, { category: 'Santé' }),
  ];
  const reviews = [rev('r1', 'Cantine', B, 'accepted'), rev('r2', '=HYPERLINK("x")', A, 'contested', { comment: 'non' })];
  const items = buildState(entries, reviews, members).items;
  const t1 = thr('Remboursée ?', B, { entry_id: 'Cantine', body: 'Par la mutuelle' });
  const t2 = thr('Dentiste', A, { kind: 'task', due_on: '2027-01-10' });
  const threads = buildThreads([t1, t2], [pst('p1', t1.id, A, 'reply', 'Oui'), pst('p2', t1.id, B, 'resolved', null)], A, entries).list;
  const rows = parseCsv(exportCsv({ items, threads, nameOf: nameOfTest }));
  assert.deepEqual(rows[0], CSV_COLUMNS);
  const at = (r, c) => r[CSV_COLUMNS.indexOf(c)];
  assert.deepEqual(rows.slice(1).map((r) => [at(r, 'Type'), at(r, 'Par'), at(r, 'Description'), at(r, 'Statut')]), [
    ['Dépense', 'Alice', 'Cantine', 'Validée'],
    ['Remboursement', 'Alice', '', 'En attente'],                 // même date que la suivante, saisi avant
    ['Dépense', 'Bob', '\'=HYPERLINK("x")', 'Pas d’accord'],
    ['Question', 'Bob', 'Remboursée ?', 'Répondue'],
    ['Réponse', 'Alice', 'Remboursée ?', ''],
    ['Tâche', 'Alice', 'Dentiste', 'En cours'],
  ]);
  assert.deepEqual([at(rows[1], 'Montant (€)'), at(rows[1], 'Part du payeur (%)'), at(rows[1], 'Dû par l’autre (€)')], ['72,80', '50', '36,40']);
  assert.equal(at(rows[2], 'Note'), '\'-solde');
  assert.equal(at(rows[4], 'À propos de'), 'Cantine');
  assert.equal(at(rows[6], 'Échéance'), '2027-01-10');
  assert.deepEqual([at(rows[4], 'Catégorie'), at(rows[6], 'Catégorie')], ['Scolarité', 'Autre']);   // celle de la dépense liée, sinon « Autre »
});

test('aller-retour : ce qu’Alice exporte, Alice le réimporte dans un espace vide (sa part seulement)', () => {
  const entries = [
    exp('Cantine', A, 7280, 50, { spent_on: '2026-11-30', note: '=1+1' }),
    exp('Pharmacie', B, 1000, 50),
    { id: 's1', author: A, kind: 'settlement', supersedes: null, amount_cents: 10000, spent_on: '2026-12-01', description: 'Virement', note: null, created_at: ts() },
  ];
  const items = buildState(entries, [], members).items;
  const tA = thr('Cantine : tarif réduit ?', A, { entry_id: 'Cantine', body: 'On y a droit ?' });
  const tB = thr('Mutuelle ?', B);
  const threads = buildThreads([tA, tB], [pst('p1', tB.id, A, 'reply', 'Je regarde')], A, entries).list;
  const r = importCsv(exportCsv({ items, threads, nameOf: nameOfTest }), { ...OPTS, myId: 'A2', items: [], threads: [] });
  assert.deepEqual([r.errors, r.warnings], [[], []]);
  assert.deepEqual(r.entries.map((x) => x.entry), [
    { kind: 'expense', amount_cents: 7280, spent_on: '2026-11-30', note: '=1+1', description: 'Cantine', category: 'Scolarité', author_share_pct: 50 },
    { kind: 'settlement', amount_cents: 10000, spent_on: '2026-12-01', note: null, description: 'Virement' },
  ]);
  assert.deepEqual(r.threads.map((x) => x.thread), [{ kind: 'question', title: 'Cantine : tarif réduit ?', body: 'On y a droit ?', due_on: null, category: 'Scolarité', entryIndex: 0 }]);
  // Pharmacie et la question de Bob : à Bob de les importer ; la réponse d'Alice attend la question de Bob.
  assert.equal(r.skipped.length, 3);
  assert.match(r.skipped.map((x) => x.reason).join(' | '), /Bob.*Bob.*importez d’abord/);
});

test('import : erreurs ligne par ligne, catégorie inconnue, doublons', () => {
  const csv = 'date,montant,description,categorie,part\n'
    + '31/02/2026,10,X,Scolarité,50\n'          // date impossible
    + '2027-01-15,10,X,Scolarité,50\n'          // futur
    + '2026-12-01,-3,X,Scolarité,50\n'          // montant
    + '2026-12-01,10,,Scolarité,50\n'           // description
    + '2026-12-01,10,X,Scolarité,150\n'         // part
    + '01/12/2026,"12,5",Judo,Sport,\n'      // catégorie inconnue -> Autre, part 50 par défaut
    + '2026-12-03,20,Cantine,ecole,30';     // déjà présente
  const existing = [{ kind: 'expense', spent_on: '2026-12-03', amount_cents: 2000, description: 'cantine' }];
  const r = importCsv(csv, { ...OPTS, existing });
  assert.deepEqual(r.errors.map((e) => e.line), [2, 3, 4, 5, 6]);
  assert.equal(r.entries.length, 1);
  assert.deepEqual(r.entries[0].entry, { kind: 'expense', amount_cents: 1250, spent_on: '2026-12-01', note: null, description: 'Judo', category: 'Autre', author_share_pct: 50 });
  assert.equal(r.warnings.length, 1);
  assert.deepEqual(r.skipped.map((s) => s.line), [8]);
});

test('import : en-tête sans Date/Montant refusé, « Par » inconnu signalé, colonne inconnue signalée, type inconnu', () => {
  assert.match(importCsv('a;b\n1;2', OPTS).errors[0].reason, /Date/);
  const r = importCsv('Date;Montant;Description;Par;Humeur\n2026-12-01;5;X;Eve;bonne', OPTS);
  assert.match(r.errors[0].reason, /« Par » inconnu/);
  assert.deepEqual(r.warnings.map((w) => [w.line, w.reason]), [[1, 'Colonne « Humeur » inconnue : ignorée.']]);
  assert.match(importCsv('Type;Date;Montant\nVirement;2026-12-01;5', OPTS).errors[0].reason, /Type inconnu/);
  // « moi » et le prénom de l'utilisateur, sans accents ni majuscules, sont acceptés
  assert.equal(importCsv('Date;Montant;Description;Par\n2026-12-01;5;X;moi\n2026-12-01;6;Y;ALICE', OPTS).entries.length, 2);
});

test('import : questions, tâches et réponses', () => {
  const csv = 'Type;Par;Description;Montant;Date;Note;Échéance;À propos de\n'
    + 'Dépense;Alice;Cantine;20;2026-12-01;;;\n'
    + 'Question;Alice;Cantine : tarif réduit ?;;;On y a droit ?;;Cantine\n'        // lien vers une dépense du même fichier
    + 'Tâche;;Prendre rdv dentiste;;;Contrôle annuel;2026-12-28;\n'                // échéance future autorisée
    + 'Question;;Lunettes;;;;;Pharmacie\n'                                         // lien vers une dépense existante
    + 'Question;;Inconnue;;;;;Dépense fantôme\n'                                   // lien introuvable : avertissement
    + 'Réponse;;Cantine : tarif réduit ?;;;Je regarde demain;;\n'                  // réponse à une question du fichier
    + 'Réponse;;Sortie au zoo ?;;;Oui pour moi;;\n'                                // réponse à une question existante
    + 'Réponse;;Sortie au zoo ?;;;Déjà dit;;\n'                                    // doublon d'une réponse existante
    + 'Réponse;;Question absente;;;Coucou;;\n'                                     // question introuvable : ignorée
    + 'Question;Bob;Question de Bob;;;;;\n'                                        // écrite par l'autre : ignorée
    + 'Question;;Sortie au zoo ?;;;;;\n'                                           // déjà présente
    + 'Réponse;;Lunettes;;;;;\n'                                                   // message vide : erreur
    + 'Tâche;;Date fausse;;;;31/02/2026;\n'                                        // échéance invalide : erreur
    + 'Question;;Avec échéance;;;;2026-12-30;';                                    // échéance sur une question : avertissement
  const threads = [{ id: 'th-zoo', title: 'Sortie au zoo ?', posts: [{ author: 'me', kind: 'reply', body: 'Déjà dit' }] }];
  const items = [{ id: 'e-pharma', description: 'Pharmacie' }];
  const r = importCsv(csv, { ...OPTS, myId: 'me', items, threads });
  assert.equal(r.entries.length, 1);
  assert.deepEqual(r.threads.map((x) => x.thread), [
    { kind: 'question', title: 'Cantine : tarif réduit ?', body: 'On y a droit ?', due_on: null, category: null, entryIndex: 0 },
    { kind: 'task', title: 'Prendre rdv dentiste', body: 'Contrôle annuel', due_on: '2026-12-28', category: null },
    { kind: 'question', title: 'Lunettes', body: null, due_on: null, category: null, entryId: 'e-pharma' },
    { kind: 'question', title: 'Inconnue', body: null, due_on: null, category: null },
    { kind: 'question', title: 'Avec échéance', body: null, due_on: null, category: null },
  ]);
  assert.deepEqual(r.posts.map((x) => x.post), [
    { threadIndex: 0, body: 'Je regarde demain' },
    { threadId: 'th-zoo', body: 'Oui pour moi' },
  ]);
  assert.deepEqual(r.skipped.map((x) => x.line), [9, 10, 11, 12]);
  assert.match(r.skipped[1].reason, /importez d’abord/);
  assert.deepEqual(r.errors.map((x) => x.line), [13, 14]);
  assert.deepEqual(r.warnings.map((x) => x.line), [6, 15]);
});

test('import : questions ignorées si la fonctionnalité n’est pas activée', () => {
  const r = importCsv('Type;Description;Note\nQuestion;Test;\n', { ...OPTS, threads: null });
  assert.equal(r.threads.length, 0);
  assert.match(r.skipped[0].reason, /pas encore activées/);
});

test('jeux de démo : parent 1, parent 2, puis parent 1 à nouveau importent tout', () => {
  const read = (f) => readFileSync(new URL(`../demo/${f}`, import.meta.url), 'utf8');
  const PA = { myName: 'Alice', otherName: 'Bob', myId: 'A' }, PB = { myName: 'Bob', otherName: 'Alice', myId: 'B' };
  // Simule la base : ce qui a été importé jusque-là.
  const items = [], threads = [];
  const apply = (r, author) => {
    const ids = r.entries.map(({ entry }) => { const id = `e${items.length}`; items.push({ id, author, ...entry }); return id; });
    const tids = r.threads.map(({ thread }) => { const id = `t${threads.length}`; threads.push({ id, author, title: thread.title, entry_id: thread.entryId ?? ids[thread.entryIndex] ?? null, posts: [] }); return id; });
    for (const { post } of r.posts) threads.find((t) => t.id === (post.threadId ?? tids[post.threadIndex])).posts.push({ author, kind: 'reply', body: post.body });
  };
  const run = (f, who) => importCsv(read(f), { ...OPTS, ...who, existing: items.filter((e) => e.author === who.myId), items, threads, children: ['Léa', 'Tom'] });

  const r1 = run('demo-parent-1.csv', PA);
  assert.deepEqual([r1.errors, r1.warnings], [[], []]);
  assert.deepEqual(r1.entries.find((x) => x.entry.description === 'Cantine septembre').entry.children, ['Léa', 'Tom']);
  assert.deepEqual([r1.entries.length, r1.threads.length, r1.posts.length, r1.skipped.length], [20, 3, 0, 3]);   // réponses : questions de Bob pas encore là
  apply(r1, 'A');

  const r2 = run('demo-parent-2.csv', PB);
  assert.deepEqual([r2.errors, r2.warnings, r2.skipped], [[], [], []]);
  assert.deepEqual([r2.entries.length, r2.threads.length, r2.posts.length], [18, 3, 3]);
  apply(r2, 'B');
  assert.ok(threads.find((t) => t.title.startsWith('Licence judo')).entry_id, 'question de Bob liée à la dépense d’Alice');
  assert.ok(threads.find((t) => t.title.startsWith('Inscrire au stage')), 'tâche avec échéance');

  const r3 = run('demo-parent-1.csv', PA);                       // 2e passage : seules les réponses restent
  assert.deepEqual([r3.errors, r3.warnings], [[], []]);
  assert.deepEqual([r3.entries.length, r3.threads.length, r3.posts.length], [0, 0, 3]);
  apply(r3, 'A');
  assert.equal(importCsv(read('demo-parent-1.csv'), { ...OPTS, ...PA, existing: items.filter((e) => e.author === 'A'), items, threads }).posts.length, 0);
  assert.equal(threads.length, 6);
  assert.ok(threads.every((t) => t.posts.length === 1));
});

// ------------------------------------------------------------ dépenses par catégorie
import { spendByCategory, spendByMonth, shareRuleAt, agreedShare } from '../ledger.js';

test('spendByCategory : par catégorie et par payeur, contestées et virements exclus, période', () => {
  const items = [
    { kind: 'expense', category: 'Santé', amount_cents: 3000, authorSlot: 1, status: 'accepted', spent_on: '2026-11-02' },
    { kind: 'expense', category: 'Santé', amount_cents: 1000, authorSlot: 2, status: 'pending', spent_on: '2026-12-02' },
    { kind: 'expense', category: 'Scolarité', amount_cents: 5000, authorSlot: 2, status: 'accepted', spent_on: '2026-12-05' },
    { kind: 'expense', category: 'Loisirs', amount_cents: 9999, authorSlot: 1, status: 'contested', spent_on: '2026-12-05' },
    { kind: 'settlement', amount_cents: 7777, authorSlot: 1, status: 'accepted', spent_on: '2026-12-05' },
  ];
  const all = spendByCategory(items);
  assert.deepEqual(all.rows.map((r) => [r.category, r.total, r.bySlot[1], r.bySlot[2]]), [['Scolarité', 5000, 0, 5000], ['Santé', 4000, 3000, 1000]]);
  assert.deepEqual([all.total, all.bySlot[1], all.bySlot[2]], [9000, 3000, 6000]);
  const dec = spendByCategory(items, { from: '2026-12-01', to: '2026-12-31' });
  assert.deepEqual(dec.rows.map((r) => [r.category, r.total]), [['Scolarité', 5000], ['Santé', 1000]]);
  assert.equal(spendByCategory([], {}).rows.length, 0);
});

test('partage convenu : le dernier accord à la date demandée, vu de chaque parent, moitié-moitié sinon', () => {
  const rules = [{ created_at: '2026-12-10T10:00:00+00:00', shares: { Santé: 60 } }, { created_at: '2026-11-01T10:00:00+00:00', shares: { Santé: 70, Garde: 0 } }];
  assert.equal(shareRuleAt([]), null);
  assert.equal(shareRuleAt(rules).shares.Santé, 60);
  assert.equal(shareRuleAt(rules, '2026-12-01T00:00:00Z').shares.Santé, 70);
  assert.equal(shareRuleAt(rules, '2026-10-01T00:00:00Z'), null);
  const { shares } = rules[1];
  assert.deepEqual([agreedShare(shares, 'Santé', 1), agreedShare(shares, 'Santé', 2)], [70, 30]);
  assert.deepEqual([agreedShare(shares, 'Garde', 1), agreedShare(shares, 'Garde', 2)], [0, 100]);
  assert.deepEqual([agreedShare(shares, 'Autre', 2), agreedShare(null, 'Santé', 1)], [50, 50]);
});

test('spendByMonth : mois vides compris, à partir du premier mois, 12 au plus, année franchie', () => {
  const e = (spent_on, amount_cents, authorSlot = 1, more = {}) => ({ kind: 'expense', category: 'Santé', status: 'accepted', spent_on, amount_cents, authorSlot, ...more });
  const items = [e('2026-11-30', 3000), e('2026-11-02', 1000, 2, { status: 'pending' }), e('2027-01-31', 5000, 1, { refundedCents: 2000 }),
    e('2026-09-01', 9999, 1, { status: 'contested' }), { ...e('2026-08-01', 7777), kind: 'settlement' }];
  assert.deepEqual(spendByMonth(items, '2027-01-31'), [
    { key: '2026-11', total: 4000, bySlot: { 1: 3000, 2: 1000 } },
    { key: '2026-12', total: 0, bySlot: { 1: 0, 2: 0 } },
    { key: '2027-01', total: 3000, bySlot: { 1: 3000, 2: 0 } }]);
  const long = spendByMonth([e('2024-01-01', 100), ...items], '2027-01-31');
  assert.deepEqual([long.length, long[0].key, long.at(-1).key], [12, '2026-02', '2027-01']);
  assert.deepEqual(spendByMonth([], '2027-01-31'), []);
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

test('validation automatique : sans aucune réponse après N jours, validée d’office ; jamais rétroactive ; une réponse l’emporte', () => {
  const day = 86400000;
  const t0 = Date.parse('2026-12-01T10:00:00Z');
  const at = (d) => new Date(t0 + d * day).toISOString();
  const entries = [
    exp('vieille', A, 1000, 50, { created_at: at(-40) }),   // saisie bien avant l'accord
    exp('sans-reponse', A, 2000, 50, { created_at: at(1) }),
    exp('contestee', A, 4000, 50, { created_at: at(1) }),
    exp('recente', A, 8000, 50, { created_at: at(10) }),
  ];
  const reviews = [rev('r1', 'contestee', B, 'contested', { comment: 'non', created_at: at(2) })];
  const rule = { days: 15, since: at(0) };
  const st = (now) => Object.fromEntries(buildState(entries, reviews, members, { rule, now: t0 + now * day }).items.map((i) => [i.id, [i.status, i.tacit]]));
  // Sans règle : rien ne change.
  assert.equal(buildState(entries, reviews, members).items.find((i) => i.id === 'vieille').status, 'pending');
  assert.deepEqual(st(14), { vieille: ['pending', false], 'sans-reponse': ['pending', false], contestee: ['contested', false], recente: ['pending', false] });
  // J+15 : la vieille (décompte depuis l'accord), J+16 : celle saisie à J+1 ; la contestée reste contestée.
  assert.deepEqual(st(15), { vieille: ['accepted', true], 'sans-reponse': ['pending', false], contestee: ['contested', false], recente: ['pending', false] });
  assert.deepEqual(st(16), { vieille: ['accepted', true], 'sans-reponse': ['accepted', true], contestee: ['contested', false], recente: ['pending', false] });
  const s = buildState(entries, reviews, members, { rule, now: t0 + 16 * day });
  assert.equal(s.confirmedNet, 500 + 1000);                     // validées d'office : comptées
  assert.equal(s.items.find((i) => i.id === 'recente').autoAcceptAt, at(25));
  const csvRows = parseCsv(exportCsv({ items: s.items, nameOf: nameOfTest }));
  assert.ok(csvRows.some((r) => r.includes('vieille') && r.includes('Validée d’office')));
  // Un « Pas d'accord » après coup l'emporte, comme sur une validation explicite.
  const late = buildState(entries, [...reviews, rev('r2', 'vieille', B, 'contested', { comment: 'en fait non', created_at: at(20) })], members, { rule, now: t0 + 20 * day });
  assert.deepEqual([late.items.find((i) => i.id === 'vieille').status, late.items.find((i) => i.id === 'vieille').tacit], ['contested', false]);
});

test('clôture : période figée, aperçu identique à la base, mois proposés', () => {
  const entries = [
    exp('oct-ok', A, 10000, 50, { spent_on: '2026-10-10' }),
    exp('oct-non', B, 3000, 50, { spent_on: '2026-10-20' }),
    exp('oct-muet', A, 2000, 50, { spent_on: '2026-10-25' }),        // aucune réponse : validée d'office avant la clôture
    exp('nov', A, 800, 50, { spent_on: '2026-11-05' }),
    { id: 'remb', author: B, kind: 'settlement', supersedes: null, amount_cents: 1500, spent_on: '2026-10-30', description: '', category: null, author_share_pct: null, created_at: ts() },
  ];
  const reviews = [rev('r1', 'oct-ok', B, 'accepted'), rev('r2', 'oct-non', A, 'contested', { comment: 'non' }), rev('r3', 'remb', A, 'accepted')];
  // Sans clôture : la muette attend ; l'aperçu le signale.
  let s = buildState(entries, reviews, members);
  assert.deepEqual(closurePreview(s.items, '2026-10-31'), { count: 4, pending: 1, contested: 1, net: 5000 - 1500 });
  // Clôturé au 31/10 : tout octobre est figé, la muette compte comme validée, novembre reste ouvert.
  s = buildState(entries, reviews, members, { closedThrough: '2026-10-31' });
  const by = Object.fromEntries(s.items.map((i) => [i.id, [i.status, i.closed]]));
  assert.deepEqual(by, { 'oct-ok': ['accepted', true], 'oct-non': ['contested', true], 'oct-muet': ['accepted', true], nov: ['pending', false], remb: ['accepted', true] });
  assert.equal(s.items.find((i) => i.id === 'oct-muet').tacit, true);
  assert.deepEqual(closurePreview(s.items, '2026-10-31'), { count: 4, pending: 0, contested: 1, net: 5000 + 1000 - 1500 });
  assert.equal(s.confirmedNet, 5000 + 1000 - 1500);
  // Mois proposés : fins de mois après la clôture (ou la première dépense), jusqu'au mois dernier, à cheval sur l'année.
  assert.deepEqual(closureChoices(s.items, { today: '2027-01-15' }), ['2026-12-31', '2026-11-30', '2026-10-31']);
  assert.deepEqual(closureChoices(s.items, { closedThrough: '2026-10-31', today: '2027-01-15' }), ['2026-12-31', '2026-11-30']);
  assert.deepEqual(closureChoices(s.items, { closedThrough: '2026-12-31', today: '2027-01-15' }), []);
  assert.deepEqual(closureChoices([], { today: '2027-03-01' }), []);
  assert.deepEqual(closureChoices([{ spent_on: '2028-02-10' }], { today: '2028-03-31' }), ['2028-02-29']);
});

test('clôture : l’import refuse les dates d’une période close', () => {
  const csv = 'Date;Montant;Description\n2026-10-31;12;Avant\n2026-11-01;12;Après\n';
  const r = importCsv(csv, { myName: 'Alice', otherName: 'Bob', today: '2026-12-20', closedThrough: '2026-10-31' });
  assert.deepEqual(r.errors.map((e) => [e.line, e.reason]), [[2, 'Comptes arrêtés au 31/10/2026 : aucun ajout possible jusqu’à cette date incluse.']]);
  assert.deepEqual(r.entries.map((x) => x.entry?.description ?? x.description), ['Après']);
});

// ------------------------------------------------------------ relevé et sauvegarde
import { statement, receiptNames } from '../ledger.js';

test('relevé : période, soldes d’ouverture et de fin, répartition, listes à part', () => {
  const entries = [
    exp('avant', A, 2000, 50, { spent_on: '2026-10-15' }),                             // validée, avant la période
    exp('cantine', A, 10000, 30, { spent_on: '2026-11-05' }),                           // validée : Bob doit 70
    exp('pharma', B, 3000, 50, { spent_on: '2026-11-10' }),                             // validée : Alice doit 15
    { id: 'vir', author: B, kind: 'settlement', supersedes: null, amount_cents: 2000, spent_on: '2026-11-20', description: null, created_at: ts() },
    exp('attente', B, 999, 50, { spent_on: '2026-11-21' }),
    exp('refus', A, 5000, 50, { spent_on: '2026-11-22' }),
    exp('apres', A, 4000, 50, { spent_on: '2026-12-02' }),                              // validée, après la période
    exp('annulee', A, 700, 50, { spent_on: '2026-11-03' }),
    { id: 'void1', author: A, kind: 'void', supersedes: 'annulee', created_at: ts(), note: 'doublon' },
  ];
  const reviews = [rev('r0', 'avant', B, 'accepted'), rev('r1', 'cantine', B, 'accepted'), rev('r2', 'pharma', A, 'accepted'),
    rev('r3', 'vir', A, 'accepted'), rev('r4', 'refus', B, 'contested', { comment: 'pas prévu' }), rev('r5', 'apres', B, 'accepted')];
  const s = buildState(entries, reviews, members);
  const st = statement(s.items, s.voided, { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(st.accepted.map((i) => i.id), ['cantine', 'pharma', 'vir']);            // ordre chronologique
  assert.deepEqual([st.pending.map((i) => i.id), st.contested.map((i) => i.id), st.voided.map((i) => i.id)], [['attente'], ['refus'], ['annulee']]);
  assert.deepEqual([st.paid, st.borne, st.settled], [{ 1: 10000, 2: 3000 }, { 1: 3000 + 1500, 2: 7000 + 1500 }, { 1: 0, 2: 2000 }]);
  assert.equal(st.openingNet, 1000);                                                   // « avant » : Bob doit 10
  assert.equal(st.closingNet, 1000 + 7000 - 1500 - 2000);                              // « apres » exclue
  // Sans début : depuis l'origine ; le solde de fin = celui de closurePreview à la même date.
  const all = statement(s.items, s.voided, { to: '2026-11-30' });
  assert.equal(all.openingNet, 0);
  assert.equal(all.closingNet, closurePreview(s.items, '2026-11-30').net);
  assert.equal(all.accepted.length, 4);
});

test('sauvegarde : noms des justificatifs lisibles, uniques, toutes versions ; colonne Justificatif du CSV', () => {
  const v1 = exp('v1', A, 1000, 50, { description: 'Lunettes : verres/monture', receipt_path: 'h/0123abcd-1111.jpg', spent_on: '2026-11-02' });
  const v2 = exp('v2', A, 1200, 50, { description: 'Lunettes : verres/monture', receipt_path: 'h/89ef4567-2222.pdf', spent_on: '2026-11-02', supersedes: 'v1' });
  const v3 = exp('v3', B, 500, 50, { description: '..', receipt_path: 'h/deadbeef-3333.JPG' });
  const names = receiptNames([v3, v2, v1]);
  assert.deepEqual([...names.values()], [
    'justificatifs/2026-11-02 Lunettes verres monture (0123abcd).jpg',
    'justificatifs/2026-11-02 Lunettes verres monture (89ef4567).pdf',
    'justificatifs/2026-12-01 Justificatif (deadbeef).jpg',
  ]);
  const items = buildState([v1, v2, v3], [], members).items;
  const at = (rows, i, c) => rows[i][CSV_COLUMNS.indexOf(c)];
  const withNames = parseCsv(exportCsv({ items, nameOf: nameOfTest, receiptNames: names }));
  assert.equal(at(withNames, 1, 'Justificatif'), 'justificatifs/2026-11-02 Lunettes verres monture (89ef4567).pdf');
  assert.equal(at(parseCsv(exportCsv({ items, nameOf: nameOfTest })), 1, 'Justificatif'), 'oui');
  // Réimport : colonne reconnue et ignorée, sans avertissement.
  const r = importCsv(exportCsv({ items, nameOf: nameOfTest, receiptNames: names }), { ...OPTS, threads: [] });
  assert.deepEqual(r.warnings, []);
});

// ------------------------------------------------------------ revenus et mouvements récurrents
import { nextMonthDay, firstMonthDay, recurrencesDue, isShared } from '../ledger.js';

test('revenus : celui qui reçoit doit sa part à l’autre ; solde, relevé, CSV aller-retour', () => {
  const inc = exp('caf', A, 12000, 50, { kind: 'income', description: 'Allocation de rentrée', category: 'Scolarité' });   // Alice doit 60
  const dep = exp('cantine', B, 4000, 50);                                                                                      // Alice doit 20
  assert.equal(otherOwesCents(inc), -6000);
  assert.ok(isShared(inc) && isShared(dep) && !isShared({ kind: 'settlement' }));
  const s = buildState([inc, dep], [rev('r1', 'caf', B, 'accepted'), rev('r2', 'cantine', A, 'accepted')], members);
  assert.equal(s.confirmedNet, -6000 - 2000);
  assert.equal(netForUser(s.confirmedNet, members, A), 8000);                       // Alice doit 80 €
  assert.equal(spendByCategory(s.items).total, 4000);                               // les revenus ne sont pas des dépenses
  const st = statement(s.items, [], { to: '2026-12-31' });
  assert.deepEqual([st.received, st.paid, st.closingNet], [{ 1: 12000, 2: 0 }, { 1: 0, 2: 4000 }, -8000]);
  const rows = parseCsv(exportCsv({ items: s.items, nameOf: nameOfTest }));
  const r = rows.find((x) => x[CSV_COLUMNS.indexOf('Type')] === 'Revenu');
  assert.deepEqual(['Par', 'Part du payeur (%)', 'Dû par l’autre (€)', 'Statut'].map((c) => r[CSV_COLUMNS.indexOf(c)]), ['Alice', '50', '-60,00', 'Validé']);
  const back = importCsv(exportCsv({ items: s.items, nameOf: nameOfTest }), { ...OPTS, threads: [] });
  assert.deepEqual(back.entries.map((x) => x.entry), [{ kind: 'income', amount_cents: 12000, spent_on: '2026-12-01', note: null,
    description: 'Allocation de rentrée', category: 'Scolarité', author_share_pct: 50 }]);
});

test('mouvements récurrents : échéances du mois, rattrapage, déjà enregistré, arrêt et fin', () => {
  assert.equal(nextMonthDay('2026-12-05', 5), '2027-01-05');
  assert.equal(nextMonthDay('2026-01-28', 28), '2026-02-28');
  assert.equal(firstMonthDay('2026-12-04', 5), '2026-12-05');
  assert.equal(firstMonthDay('2026-12-20', 5), '2027-01-05');
  const rec = (id, over = {}) => ({ id, author: A, active: true, day_of_month: 5, next_on: '2026-11-05', ends_on: null, ...over });
  const recs = [rec('cantine'), rec('caf', { next_on: '2026-12-10', day_of_month: 10 }), rec('futur', { next_on: '2027-01-05' }),
    rec('arrete', { active: false }), rec('fini', { ends_on: '2026-10-31' }), rec('bob', { author: B })];
  // Novembre déjà enregistré depuis le modèle « cantine » : on avance à décembre, qui est dû.
  const entries = [{ id: 'e1', recurrence_id: 'cantine', spent_on: '2026-11-06' }];
  const r = recurrencesDue(recs, entries, A, '2026-12-18');
  assert.deepEqual(r.due.map((d) => [d.rec.id, d.on]), [['cantine', '2026-12-05'], ['caf', '2026-12-10']]);
  assert.deepEqual(r.advance, [{ id: 'cantine', next_on: '2026-12-05' }]);
  assert.deepEqual(recurrencesDue(recs, entries, A, '2026-12-07').due.map((d) => d.rec.id), ['cantine']);   // caf : le 10
  assert.deepEqual(recurrencesDue(recs, [], B, '2026-12-18').due.map((d) => d.rec.id), ['bob']);            // chacun les siens
});

import { pensionMonths, pensionTermsAt, monthLabel, monthStart } from '../ledger.js';
test('pension : mois dus, reçus, en attente, en retard ; hors solde, hors clôture, à part dans le relevé et le CSV', () => {
  assert.equal(monthLabel('2026-12-01'), 'décembre 2026');
  assert.deepEqual([monthStart('2026-12-20'), monthStart('2026-12-20', 1), monthStart('2026-01-05', -1)], ['2026-12-01', '2027-01-01', '2025-12-01']);
  // Bob verse 300 € à Alice depuis septembre, avant le 5 ; 320 € à partir de novembre ; plus rien à partir de février.
  const terms = [
    { id: 't1', payer: B, amount_cents: 30000, from_month: '2026-09-01', due_day: 5, created_at: '2026-09-01T00:00:00Z' },
    { id: 't2', payer: B, amount_cents: 32000, from_month: '2026-11-01', due_day: 5, created_at: '2026-10-20T00:00:00Z' },
    { id: 't3', payer: B, amount_cents: 0, from_month: '2027-02-01', due_day: 5, created_at: '2026-12-01T00:00:00Z' },
  ];
  assert.equal(pensionTermsAt(terms, '2026-10-01').id, 't1');
  assert.equal(pensionTermsAt(terms, '2026-12-01').id, 't2');
  assert.equal(pensionTermsAt(terms, '2026-08-01'), null);
  const pen = (id, month, amount, over = {}) => exp(id, B, amount, null, { kind: 'pension', description: null, category: null, pension_month: month, spent_on: month.replace(/01$/, '03'), ...over });
  const entries = [pen('sep', '2026-09-01', 30000), pen('oct1', '2026-10-01', 10000), pen('oct2', '2026-10-01', 5000),
    pen('nov', '2026-11-01', 32000), pen('dec', '2026-12-01', 32000), pen('refus', '2026-10-01', 15000), exp('cantine', A, 4000, 50)];
  const reviews = [rev('r1', 'sep', A, 'accepted'), rev('r2', 'oct1', A, 'accepted'), rev('r3', 'refus', A, 'contested'), rev('r4', 'cantine', B, 'accepted')];
  // Période close au 30/11 : la dépense est figée, mais pas la pension (nov reste en attente).
  const s = buildState(entries, reviews, members, { closedThrough: '2026-11-30' });
  assert.equal(s.confirmedNet, 2000);                                               // seule la cantine compte
  assert.equal(s.items.find((i) => i.id === 'nov').status, 'pending');
  assert.equal(otherOwesCents(entries[0]), 0);
  const r = pensionMonths(terms, s.items, '2026-12-20');
  assert.deepEqual(r.months.map((m) => [m.month, m.due, m.received, m.waiting, m.missing, m.status]), [
    ['2026-12-01', 32000, 0, 32000, 0, 'waiting'],
    ['2026-11-01', 32000, 0, 32000, 0, 'waiting'],
    ['2026-10-01', 30000, 10000, 5000, 15000, 'late'],                              // le versement refusé ne compte pas
    ['2026-09-01', 30000, 30000, 0, 0, 'paid'],
  ]);
  assert.equal(r.late, 15000);
  assert.equal(r.months[0].payer, B);
  assert.equal(pensionMonths(terms, s.items, '2026-12-04').months[0].status, 'waiting');
  assert.equal(pensionMonths(terms, [], '2026-12-04').months[0].status, 'due');   // pas encore le 5
  assert.equal(pensionMonths(terms, [], '2027-03-10').months[0].month, '2027-01-01');   // février, mars : plus rien de dû
  assert.deepEqual(pensionMonths([], s.items, '2026-12-20'), { months: [], late: 0 });
  // Relevé : à part, sans le refusé ; CSV : type Pension, ignorée à l'import.
  const st = statement(s.items, [], { from: '2026-10-01', to: '2026-10-31' });
  assert.deepEqual(st.pension.map((i) => i.id).sort(), ['oct1', 'oct2']);
  assert.ok(!st.accepted.some((i) => i.kind === 'pension') && !st.pending.some((i) => i.kind === 'pension'));
  assert.deepEqual(st.paid, { 1: 0, 2: 0 });
  const csv = exportCsv({ items: s.items, nameOf: nameOfTest });
  const row = parseCsv(csv).find((x) => x[CSV_COLUMNS.indexOf('Description')] === 'Pension de septembre 2026');
  assert.deepEqual(['Type', 'Par', 'Part du payeur (%)', 'Dû par l’autre (€)', 'Statut'].map((c) => row[CSV_COLUMNS.indexOf(c)]), ['Pension', 'Bob', '', '', 'Reçu']);
  const back = importCsv(csv.replaceAll('"Bob"', '"Alice"'), { ...OPTS, threads: [] });
  assert.equal(back.entries.filter((x) => x.entry.kind === 'pension').length, 0);
  assert.ok(back.skipped.some((x) => /Pension : se saisit dans l’appli/.test(x.reason)));
});

test('remboursement par un tiers : seul le reste à charge se partage, quel que soit le parent remboursé', () => {
  // Alice paie 100 € de lunettes (50/50) ; la mutuelle de Bob lui rembourse 60 € (il garde sa part : 50 %).
  const dep = exp('lunettes', A, 10000, 50, { category: 'Santé', description: 'Lunettes' });
  const fix = exp('lunettes2', A, 12000, 50, { category: 'Santé', description: 'Lunettes', supersedes: 'lunettes' });   // corrigée ensuite
  const mut = exp('mutuelle', B, 6000, 50, { kind: 'income', category: 'Santé', description: 'Remboursement mutuelle', refund_of: 'lunettes' });
  const refus = exp('refus', B, 1000, 50, { kind: 'income', category: 'Santé', description: 'Erreur', refund_of: 'lunettes' });
  const s = buildState([dep, fix, mut, refus], [rev('r1', 'lunettes2', B, 'accepted'), rev('r2', 'mutuelle', A, 'accepted'), rev('r3', 'refus', A, 'contested')], members);
  // Bob doit 60 (sa moitié de 120) + 30 (la moitié du remboursement reçu) = 90 ; chacun a 30 € à sa charge.
  assert.equal(netForUser(s.confirmedNet, members, B), 9000);                       // positif : Bob doit
  const l = s.items.find((i) => i.id === 'lunettes2');
  assert.deepEqual([l.refunds.map((r) => r.id).sort(), l.refundedCents], [['mutuelle', 'refus'], 6000]);   // le refusé ne compte pas
  assert.equal(s.items.find((i) => i.id === 'mutuelle').refundHead, 'lunettes2');                         // suit la correction
  assert.deepEqual(spendByCategory(s.items).rows, [{ category: 'Santé', total: 6000, bySlot: { 1: 6000, 2: 0 } }]);
  // CSV : rattachement exporté (« À propos de ») puis retrouvé à l'import, vers une dépense existante ou du même fichier.
  const csv = exportCsv({ items: s.items, nameOf: nameOfTest });
  const row = parseCsv(csv).find((x) => x[CSV_COLUMNS.indexOf('Description')] === 'Remboursement mutuelle');
  assert.equal(row[CSV_COLUMNS.indexOf('À propos de')], 'Lunettes');
  const asAlice = csv.replaceAll('"Bob"', '"Alice"');
  const r1 = importCsv(asAlice, { ...OPTS, threads: [], items: s.items, refundsOn: true });
  assert.equal(r1.entries.find((x) => x.entry.description === 'Remboursement mutuelle').refundOf, 'lunettes2');
  const r2 = importCsv(asAlice, { ...OPTS, threads: [], refundsOn: true });
  const i2 = r2.entries.findIndex((x) => x.entry.description === 'Lunettes');
  assert.equal(r2.entries.find((x) => x.entry.description === 'Remboursement mutuelle').refundIndex, i2);
  const r3 = importCsv(asAlice, { ...OPTS, threads: [] });
  assert.ok(!('refundOf' in r3.entries.find((x) => x.entry.description === 'Remboursement mutuelle')));
  assert.ok(r3.warnings.some((w) => /pas encore activé/.test(w.reason)));
});

// ---------------------------------------------------------------- accord avant de dépenser
import { agreementState, agreementSpend } from '../ledger.js';

test('accord : seul l’autre répond ; un accord donné n’attend personne ; refus = fermé', () => {
  const t = thr('a1', A, { kind: 'agreement', title: 'Stage de ski', amount_cents: 25000, author_share_pct: 50 });
  const view = (posts, who) => buildThreads([t], posts, who).list[0];
  assert.equal(agreementState(view([], A)), 'waiting');
  assert.equal(view([], A).myTurn, false);
  assert.equal(view([], B).myTurn, true);                          // Bob doit répondre
  const posts = [pst('q1', 'a1', B, 'reply', 'Avec le club ?')];
  assert.equal(view(posts, A).myTurn, true);                       // question de Bob : à Alice
  posts.push(pst('q2', 'a1', A, 'reply', 'Oui'));
  assert.equal(view(posts, B).myTurn, true);
  posts.push(pst('q3', 'a1', B, 'approved', null));
  let v = view(posts, A);
  assert.equal(agreementState(v), 'approved');
  assert.equal(v.status, 'open');
  assert.equal(v.myTurn, false);
  assert.equal(view(posts, B).myTurn, false);                      // personne n'attend
  posts.push(pst('q4', 'a1', A, 'resolved', null));
  assert.equal(agreementState(view(posts, A)), 'done');
  posts.push(pst('q5', 'a1', A, 'reopened', null));                // rouvrir pour une dépense oubliée
  assert.equal(view(posts, B).myTurn, false);
  assert.equal(agreementState(view(posts, B)), 'approved');

  const refus = [pst('r1', 'a1', B, 'declined', 'Trop cher')];
  v = view(refus, A);
  assert.equal(agreementState(v), 'declined');
  assert.equal(v.status, 'declined');
  assert.equal(v.myTurn, false);
  assert.equal(agreementState(view([pst('w1', 'a1', A, 'withdrawn', null)], A)), 'withdrawn');
});

test('accord : dépenses rattachées, total engagé et écart (les « Pas d’accord » ne comptent pas)', () => {
  const t = { id: 'a1', amount_cents: 25000 };
  const items = [
    { id: 'e1', kind: 'expense', agreement_id: 'a1', amount_cents: 23800, status: 'accepted' },
    { id: 'e2', kind: 'expense', agreement_id: 'a1', amount_cents: 4000, status: 'pending' },
    { id: 'e3', kind: 'expense', agreement_id: 'a1', amount_cents: 9900, status: 'contested' },
    { id: 'e4', kind: 'expense', agreement_id: null, amount_cents: 500, status: 'accepted' },
  ];
  const s = agreementSpend(t, items);
  assert.deepEqual(s.items.map((i) => i.id), ['e1', 'e2', 'e3']);
  assert.equal(s.spentCents, 27800);
  assert.equal(s.overCents, 2800);
  assert.equal(agreementSpend(t, items.slice(0, 1)).overCents, -1200);
});

test('accord : export CSV (montant, partage, statut, dépense rattachée) ; import ignoré', () => {
  const t = buildThreads([thr('a1', A, { kind: 'agreement', title: 'Stage de ski', amount_cents: 25000, author_share_pct: 50 })],
    [pst('p1', 'a1', B, 'approved', null)], A).list;
  const items = [{ id: 'e1', kind: 'expense', author: A, agreement_id: 'a1', amount_cents: 23800, author_share_pct: 50, spent_on: '2027-02-02',
    description: 'Stage', category: 'Loisirs', status: 'pending', created_at: ts() }];
  const csv = exportCsv({ items, threads: t, nameOf: (id) => (id === A ? 'Alice' : 'Bob') });
  const rows = parseCsv(csv);
  const head = rows[0];
  const acc = rows.find((r) => r[head.indexOf('Type')] === 'Accord');
  assert.equal(acc[head.indexOf('Montant (€)')], '250,00');
  assert.equal(acc[head.indexOf('Statut')], 'Accord donné');
  const dep = rows.find((r) => r[head.indexOf('Type')] === 'Dépense');
  assert.equal(dep[head.indexOf('À propos de')], 'Accord « Stage de ski »');
  const imp = importCsv(csv, { myName: 'Alice', otherName: 'Bob', today: '2027-12-31', threads: [] });
  assert.ok(imp.skipped.some((x) => /Demande d’accord/.test(x.reason)));
});

// ---------------------------------------------------------------- enfants
import { childrenLabel, knownChildren, forChild, NO_CHILD, statement as statementOf } from '../ledger.js';

test('enfants : libellé, prénoms connus (liste puis dépenses passées), filtre', () => {
  assert.deepEqual([null, ['Léa'], ['Léa', 'Tom'], ['Léa', 'Tom', 'Zoé']].map(childrenLabel), ['', 'Léa', 'Léa et Tom', 'Léa, Tom et Zoé']);
  const items = buildState([
    exp('Judo', A, 1000, 50, { children: ['Tom'] }), exp('Manteaux', B, 9000, 50, { children: ['Zoé', 'Tom'] }), exp('Essence', A, 500),
    { id: 's', author: A, kind: 'settlement', supersedes: null, amount_cents: 100, spent_on: '2026-12-01', description: null, created_at: ts() },
  ], [], members).items;
  assert.deepEqual(knownChildren(['Léa', 'Tom'], items), ['Léa', 'Tom', 'Zoé']);
  const ids = (c) => forChild(items, c).map((i) => i.id).sort();
  assert.deepEqual(ids('Tom'), ['Judo', 'Manteaux']);
  assert.deepEqual(ids('Léa'), []);
  assert.deepEqual(ids(NO_CHILD), ['Essence']);                       // jamais un remboursement entre parents
  assert.equal(ids('').length, 4);
});

test('enfants : relevé d’un seul enfant, sans solde, dépenses communes en entier', () => {
  const entries = [exp('Judo', A, 1000, 50, { children: ['Tom'] }), exp('Manteaux', B, 9000, 50, { children: ['Léa', 'Tom'] }), exp('Essence', A, 500)];
  const reviews = [rev('k1', 'Judo', B, 'accepted'), rev('k2', 'Manteaux', A, 'accepted'), rev('k3', 'Essence', B, 'accepted')];
  const { items, voided } = buildState(entries, reviews, members);
  const st = statementOf(items, voided, { from: '2026-12-01', to: '2026-12-31', child: 'Tom' });
  assert.deepEqual([st.accepted.length, st.paid, st.borne], [2, { 1: 1000, 2: 9000 }, { 1: 5000, 2: 5000 }]);
  assert.deepEqual([st.openingNet, st.closingNet, st.unassigned], [null, null, 1]);
  const all = statementOf(items, voided, { from: null, to: '2026-12-31' });
  assert.deepEqual([all.accepted.length, all.closingNet, all.unassigned], [3, -3750, 0]);
});

test('enfants : aller-retour CSV, prénom inconnu signalé, base pas à jour', () => {
  const items = buildState([exp('Manteaux', A, 9000, 50, { children: ['Léa', 'Tom'] })], [], members).items;
  const text = exportCsv({ items, nameOf: nameOfTest });
  assert.equal(parseCsv(text)[1][CSV_COLUMNS.indexOf('Enfants')], 'Léa, Tom');
  const r = importCsv(text, { ...OPTS, children: ['Léa', 'Tom'] });
  assert.deepEqual([r.warnings, r.entries[0].entry.children], [[], ['Léa', 'Tom']]);
  const csv = 'Date;Montant;Description;Enfant\n2026-12-01;5;X;lea, Max,LÉA\n2026-12-01;6;Y;';
  const u = importCsv(csv, { ...OPTS, children: ['Léa', 'Tom'] });
  assert.deepEqual(u.entries[0].entry.children, ['Léa']);
  assert.match(u.warnings[0].reason, /« Max »/);
  assert.ok(!('children' in u.entries[1].entry));
  const off = importCsv(csv, OPTS);
  assert.ok(!('children' in off.entries[0].entry));
  assert.match(off.warnings[0].reason, /pas encore activés/);
});

test('enfants : le code de vérification les couvre, sans changer pour les dépenses qui n’en ont pas', async () => {
  const e = exp('Judo', A, 1000);
  const plain = (await journalDigest([e], [])).hex;
  assert.equal((await journalDigest([{ ...e, children: null }], [])).hex, plain);
  const tom = (await journalDigest([{ ...e, children: ['Tom'] }], [])).hex;
  assert.notEqual(tom, plain);
  assert.notEqual((await journalDigest([{ ...e, children: ['Léa'] }], [])).hex, tom);
});

import { searchItems } from '../ledger.js';
test('recherche : tous les mots, sans accents ni majuscules, montants, mois, parent', () => {
  const { items, voided } = buildState([
    exp('Cantine de l’école', A, 7280, 50, { spent_on: '2026-11-30', children: ['Léa'] }),
    exp('Pédiatre', B, 3000, 50, { category: 'Santé', note: 'Vaccin 72 et 80' }),
    { id: 's', author: B, kind: 'settlement', supersedes: null, amount_cents: 12000, spent_on: '2026-12-04', description: 'Virement', created_at: ts() },
    exp('Trottinette', A, 5000), { id: 'v', author: A, kind: 'void', supersedes: 'Trottinette', note: 'erreur', created_at: ts() },
  ], [rev('x1', 'Pédiatre', A, 'contested', { comment: 'Déjà remboursé' })], members);
  const ids = (q) => searchItems(items, q, nameOfTest).map((i) => i.id).sort();
  assert.equal(ids('').length, 3);
  assert.equal(ids('  - ').length, 3);
  for (const q of ['cantine', 'ECOLE', 'l’école', "l'ecole", 'lea scolarité', 'novembre 2026', '72,80', '72.8', '72,80€']) assert.deepEqual(ids(q), ['Cantine de l’école'], q);
  for (const q of ['pediatre', 'sante bob', 'vaccin', 'deja', '30,00']) assert.deepEqual(ids(q), ['Pédiatre'], q);
  assert.deepEqual(ids('72'), ['Cantine de l’école', 'Pédiatre']);            // début du montant, ou nombre dans le texte
  assert.deepEqual(ids('remboursement'), ['s']);
  assert.deepEqual(ids('cantine pediatre'), []);
  assert.deepEqual(ids('2,80'), []);
  assert.deepEqual(searchItems(voided, 'erreur').map((i) => i.id), ['Trottinette']);
});

test('calcul du solde : les lignes donnent exactement le solde, vu de chaque parent', () => {
  const es = [
    exp('cantine', A, 1001, 50), exp('judo', B, 9000, 30), exp('refusee', A, 5000), exp('attente', B, 4000),
    { ...exp('caf', A, 20000, 50), kind: 'income' }, { ...exp('prime', B, 3333, 50), kind: 'income' },
    { ...exp('virement', A, 2500), kind: 'settlement', author_share_pct: null }, { ...exp('pension', A, 15000), kind: 'pension', author_share_pct: null },
    exp('ancienne', B, 700, 50, { spent_on: '2026-10-05' }),
  ];
  const rs = [['cantine', B], ['judo', A], ['caf', B], ['prime', A], ['virement', B], ['pension', B]].map(([id, by]) => rev(`r-${id}`, id, by, 'accepted'));
  rs.push(rev('r-non', 'refusee', B, 'contested'));
  const st = buildState(es, rs, members, { closedThrough: '2026-10-31' });
  const a = balanceBreakdown(st.items, A), b = balanceBreakdown(st.items, B);
  assert.equal(a.total, st.confirmedNet); assert.equal(b.total + a.total, 0);
  assert.equal(a.lines.reduce((x, l) => x + l.cents, 0), a.total);
  assert.deepEqual(a.lines.map((l) => [l.key, l.cents]), [['closed', -350], ['expenseMine', 501], ['expenseOther', -6300],
    ['incomeMine', -10000], ['incomeOther', 1667], ['settlementMine', 2500]]);
  assert.ok(!a.lines.some((l) => l.items.some((i) => ['refusee', 'attente', 'pension'].includes(i.id))));
});

test('reste à rembourser : un remboursement pas encore confirmé est déduit, un refusé non', () => {
  const pay = (id, by, cents) => ({ ...exp(id, by, cents), kind: 'settlement', author_share_pct: null });
  const run = (extra, rs = []) => leftToRepay(buildState([exp('judo', B, 10000), ...extra], [rev('ok', 'judo', A, 'accepted'), ...rs], members).items, A);
  assert.deepEqual(run([]), { owed: 5000, sent: 0, left: 5000 });
  assert.deepEqual(run([pay('v1', A, 2000)]), { owed: 5000, sent: 2000, left: 3000 });
  assert.deepEqual(run([pay('v1', A, 6000)]), { owed: 5000, sent: 6000, left: 0 });
  assert.deepEqual(run([pay('v1', A, 2000)], [rev('non', 'v1', B, 'contested')]), { owed: 5000, sent: 0, left: 5000 });
  assert.deepEqual(run([pay('v1', A, 2000)], [rev('oui', 'v1', B, 'accepted')]), { owed: 3000, sent: 0, left: 3000 });
  assert.equal(leftToRepay(buildState([exp('judo', B, 10000)], [rev('ok', 'judo', A, 'accepted')], members).items, B).left, 0);
});

// ------------------------------------------------------------ échanges imprimables
import { threadsBetween } from '../ledger.js';
test('échanges imprimables : ceux actifs sur la période, entiers, du plus ancien au plus récent', () => {
  const at = (d) => `2026-${d}T12:00:00Z`;
  const T = (id, d) => ({ id, author: A, kind: 'question', title: id, body: null, entry_id: null, created_at: at(d) });
  const P = (id, thread_id, d) => ({ id, thread_id, author: B, kind: 'reply', body: id, created_at: at(d) });
  const { list } = buildThreads([T('ancien', '09-01'), T('long', '10-01'), T('dedans', '11-10'), T('apres', '12-05')],
    [P('p1', 'long', '10-02'), P('p2', 'long', '11-15'), P('p3', 'long', '12-20')], A);
  const got = threadsBetween(list, { from: '2026-11-01', to: '2026-11-30' });
  assert.deepEqual(got.map((t) => t.id), ['long', 'dedans']);
  assert.deepEqual(got[0].posts.map((p) => p.id), ['p1', 'p2', 'p3']);                   // jamais coupé
  assert.deepEqual(threadsBetween(list, { from: '2026-11-10', to: '2026-11-10' }).map((t) => t.id), ['dedans']);   // bornes incluses
  assert.deepEqual(threadsBetween(list).map((t) => t.id), ['ancien', 'long', 'dedans', 'apres']);
});

test('validation automatique : le temps passé en suspension ne compte pas', () => {
  const t0 = Date.parse('2026-12-01T10:00:00Z');
  const at = (d) => new Date(t0 + d * 86400000).toISOString();
  const st = (created, now, extra) => { const i = buildState([exp('e', A, 1000, 50, { created_at: at(created) })], [], members, { rule: { days: 7, since: at(-30), ...extra }, now: t0 + now * 86400000 }).items[0]; return [i.status, i.autoAcceptAt]; };
  const pauses = [{ from: at(5), to: at(9) }, { from: at(10), to: at(20) }];
  assert.deepEqual(st(0, 8, { suspendedAt: at(5) }), ['pending', null]);              // suspendu avant l'échéance : gelé
  assert.deepEqual(st(-3, 8, { suspendedAt: at(5) }), ['accepted', at(4)]);           // validée avant la suspension : le reste
  assert.deepEqual(st(0, 10, { pauses: pauses.slice(0, 1) }), ['pending', at(11)]);   // J+7, plus 4 jours
  assert.deepEqual(st(0, 20, { pauses }), ['pending', at(21)]);                       // la seconde s'ajoute
  assert.deepEqual(st(9.5, 20, { pauses }), ['pending', at(26.5)]);                   // saisie entre les deux : seule la seconde compte
  assert.deepEqual(st(21, 22, { pauses }), ['pending', at(28)]);                      // saisie après : aucune
});
