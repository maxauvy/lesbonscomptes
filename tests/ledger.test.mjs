import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEuros, formatEuros, otherOwesCents, buildState, describeNet, netForUser, journalDigest, discussionDigest, buildThreads, currentEntryId } from '../ledger.js';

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
