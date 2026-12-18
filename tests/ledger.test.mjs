import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEuros, formatEuros, otherOwesCents, buildState, describeNet, netForUser, journalDigest } from '../ledger.js';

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

test('jeux de démo : toutes les lignes sont importables', () => {
  for (const f of ['demo/demo-parent-1.csv', 'demo/demo-parent-2.csv']) {
    const r = csvToEntries(readFileSync(new URL(`../${f}`, import.meta.url), 'utf8'), OPTS);
    assert.deepEqual([r.errors, r.skipped, r.warnings], [[], [], []], f);
    assert.ok(r.entries.length >= 15, f);
  }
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
