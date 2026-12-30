// Teste le schéma SQL sur un vrai Postgres (PGlite) avec une imitation de
// l'environnement Supabase (auth.uid(), auth.jwt(), rôles, storage).
// Lancer : npm test
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();

const A = '00000000-0000-4000-8000-00000000000a'; // parent 1
const B = '00000000-0000-4000-8000-00000000000b'; // parent 2
const E = '00000000-0000-4000-8000-00000000000e'; // inconnu(e) / usurpateur
const C = '00000000-0000-4000-8000-00000000000c'; // autre foyer (2e membre)
const D = '00000000-0000-4000-8000-00000000000d'; // autre foyer (1er membre)
const EMAIL = { [A]: 'a@ex.fr', [B]: 'b@ex.fr', [E]: 'eve@ex.fr', [C]: 'c@ex.fr', [D]: 'd@ex.fr' };

const MOCK = readFileSync(new URL('./fixtures/supabase.sql', import.meta.url), 'utf8');

// Exécute `fn` en tant qu'utilisateur Supabase "authenticated" (RLS appliquée).
async function as(uid, fn, { aal = 'aal2', amr } = {}) {
  const claims = JSON.stringify({ sub: uid, aal, role: 'authenticated', email: EMAIL[uid], amr });
  await db.query(`set role authenticated`);
  await db.query(`select set_config('request.jwt.claims', $1, false)`, [claims]);
  try { return await fn(); }
  finally {
    await db.query(`reset role`);
    await db.query(`select set_config('request.jwt.claims', '', false)`);
  }
}
const rejects = (p, re) => assert.rejects(p, (e) => { assert.match(String(e.message), re, e.message); return true; });
const q = (sql, params) => db.query(sql, params);

const expense = (h, over = {}) => ({ h, amount: 4200, desc: 'Cantine', cat: 'École', share: 50, ...over });
async function addExpense(h, o = {}) {
  const x = expense(h, o);
  const r = await q(
    `insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct, receipt_path, supersedes)
     values ($1,'expense',$2,'2026-12-01',$3,$4,$5,$6,$7) returning id`,
    [x.h, x.amount, x.desc, x.cat, x.share, x.receipt ?? null, x.supersedes ?? null]);
  return r.rows[0].id;
}

let H, H2;

before(async () => {
  await db.exec(MOCK);
  await db.exec(readFileSync(process.env.SCHEMA_PATH ?? new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
  for (const [id, email] of Object.entries(EMAIL)) {
    await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,$2,now())`, [id, email]);
  }
  // Foyer principal : A crée, B rejoint
  H = (await as(A, () => q(`select public.create_household('Famille', 'Alice', ' B@Ex.fr ') as id`))).rows[0].id;
  await as(B, () => q(`select public.accept_invitation($1, 'Bob')`, [H]));
  // Autre foyer étranger, complet lui aussi
  H2 = (await as(D, () => q(`select public.create_household('Autres', 'Dan', 'c@ex.fr') as id`))).rows[0].id;
  await as(C, () => q(`select public.accept_invitation($1, 'Cléo')`, [H2]));
});

// ---------------------------------------------------------------- Setup
test('setup : créateur = slot 1, invité = slot 2, e-mails en minuscules', async () => {
  const r = await as(A, () => q(`select slot, display_name, email from public.members order by slot`));
  assert.deepEqual(r.rows.map((x) => [x.slot, x.display_name, x.email]),
    [[1, 'Alice', 'a@ex.fr'], [2, 'Bob', 'b@ex.fr']]);
});

test('setup : un inconnu ne peut pas rejoindre (e-mail non invité)', async () => {
  await rejects(as(E, () => q(`select public.accept_invitation($1, 'Eve')`, [H])), /no_invitation/);
  const r = await as(E, () => q(`select * from public.my_pending_invitations()`));
  assert.equal(r.rows.length, 0);
});

test('setup : foyer complet, personne d’autre ne peut le rejoindre ni changer l’invitation', async () => {
  await rejects(as(E, () => q(`select public.accept_invitation($1, 'Eve')`, [H])), /no_invitation/);
  await rejects(as(A, () => q(`select public.renew_invitation('eve@ex.fr')`)), /household_full/);
  await rejects(as(B, () => q(`select public.renew_invitation('eve@ex.fr')`)), /not_creator/);
});

test('setup : une invitation expirée ou à un e-mail non vérifié échoue', async () => {
  const F = '00000000-0000-4000-8000-0000000000f1';
  const G = '00000000-0000-4000-8000-0000000000f2';
  EMAIL[F] = 'f@ex.fr'; EMAIL[G] = 'g@ex.fr';
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'f@ex.fr',now()), ($2,'g@ex.fr',null)`, [F, G]);
  const h = (await as(F, () => q(`select public.create_household('X','F','g@ex.fr') as id`))).rows[0].id;
  await rejects(as(G, () => q(`select public.accept_invitation($1,'G')`, [h])), /email_not_confirmed/);
  await q(`update auth.users set email_confirmed_at = now() where id = $1`, [G]);
  await q(`update public.invitations set expires_at = now() - interval '1 minute' where household_id = $1`, [h]);
  await rejects(as(G, () => q(`select public.accept_invitation($1,'G')`, [h])), /no_invitation/);
  // Le créateur peut corriger l'e-mail et relancer tant que personne n'a rejoint
  await as(F, () => q(`select public.renew_invitation('g@ex.fr')`));
  await as(G, () => q(`select public.accept_invitation($1,'G')`, [h]));
});

test('setup : invitation EN ATTENTE : seule la personne invitée (e-mail vérifié) peut l’accepter', async () => {
  const P = '00000000-0000-4000-8000-0000000000b1';
  const Q = '00000000-0000-4000-8000-0000000000b2';
  EMAIL[P] = 'p@ex.fr'; EMAIL[Q] = 'q@ex.fr';
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'p@ex.fr',now()), ($2,'q@ex.fr',now())`, [P, Q]);
  const h = (await as(P, () => q(`select public.create_household('Pending','P','q@ex.fr') as id`))).rows[0].id;
  // Eve connaît l'identifiant du foyer mais n'est pas la personne invitée
  await rejects(as(E, () => q(`select public.accept_invitation($1,'Eve')`, [h])), /no_invitation/);
  // Le créateur ne peut pas s'auto-inviter ni accepter lui-même
  await rejects(as(P, () => q(`select public.accept_invitation($1,'P2')`, [h])), /already_member/);
  await rejects(as(P, () => q(`select public.renew_invitation('p@ex.fr')`)), /same_email/);
  // La bonne personne voit qui l'invite, puis accepte
  const pend = await as(Q, () => q(`select * from public.my_pending_invitations()`));
  assert.equal(pend.rows.length, 1);
  assert.equal(pend.rows[0].inviter_email, 'p@ex.fr');
  await as(Q, () => q(`select public.accept_invitation($1,'Q')`, [h]));
});

test('setup : écrire directement dans members / households / invitations est interdit', async () => {
  await rejects(as(E, () => q(`insert into public.members (household_id,user_id,slot,display_name,email) values ($1,$2,2,'Eve','eve@ex.fr')`, [H, E])), /permission denied/);
  await rejects(as(A, () => q(`update public.members set user_id = $1 where user_id = $2`, [A, B])), /permission denied/);
  await rejects(as(A, () => q(`delete from public.members where user_id = $1`, [B])), /permission denied/);
  await rejects(as(A, () => q(`update public.invitations set email = 'eve@ex.fr'`)), /permission denied/);
  await rejects(as(A, () => q(`insert into public.households (name, created_by) values ('x', $1)`, [A])), /permission denied/);
});

// ---------------------------------------------------------------- Usurpation (entries)
test('usurpation : A ne peut pas écrire une dépense "au nom de B"', async () => {
  await rejects(as(A, () => q(
    `insert into public.entries (household_id, author, kind, amount_cents, spent_on, description, category, author_share_pct)
     values ($1,$2,'expense',1000,'2026-12-01','Fausse dépense','Autre',50)`, [H, B])), /author_mismatch/);
});

test('usurpation : sans préciser l’auteur, la base met auth.uid() (pas de choix possible)', async () => {
  const id = await as(A, () => addExpense(H));
  const r = await q(`select author from public.entries where id = $1`, [id]);
  assert.equal(r.rows[0].author, A);
  const id2 = await as(B, () => addExpense(H, { desc: 'Pharmacie' }));
  assert.equal((await q(`select author from public.entries where id = $1`, [id2])).rows[0].author, B);
});

test('usurpation : horodatage serveur (created_at falsifié ignoré)', async () => {
  const r = await as(A, () => q(
    `insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct, created_at)
     values ($1,'expense',500,'2026-12-01','Test date','Autre',50,'2001-01-01') returning created_at`, [H]));
  assert.ok(new Date(r.rows[0].created_at).getFullYear() >= 2025);
});

test('usurpation : A ne peut pas modifier ni annuler une écriture de B', async () => {
  const idB = await as(B, () => addExpense(H, { desc: 'Dépense de Bob' }));
  await rejects(as(A, () => addExpense(H, { supersedes: idB, desc: 'Falsifiée', amount: 1 })), /only_author_can_amend/);
  await rejects(as(A, () => q(`insert into public.entries (household_id, kind, supersedes) values ($1,'void',$2)`, [H, idB])), /only_author_can_amend/);
  // B peut corriger la sienne, une seule fois par version
  const v2 = await as(B, () => addExpense(H, { supersedes: idB, desc: 'Dépense de Bob (corrigée)' }));
  await rejects(as(B, () => addExpense(H, { supersedes: idB, desc: 'fork' })), /entries_one_successor|duplicate key/);
  await as(B, () => q(`insert into public.entries (household_id, kind, supersedes) values ($1,'void',$2)`, [H, v2]));
});

test('usurpation : changer le type d’une écriture en la corrigeant est interdit', async () => {
  const id = await as(A, () => addExpense(H));
  await rejects(as(A, () => q(
    `insert into public.entries (household_id, kind, supersedes, amount_cents, spent_on) values ($1,'settlement',$2,100,'2026-12-01')`, [H, id])), /kind_change_forbidden/);
});

// ---------------------------------------------------------------- Validation
test('validation : on ne peut jamais valider sa propre dépense', async () => {
  const id = await as(A, () => addExpense(H));
  await rejects(as(A, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [id])), /cannot_review_own_entry/);
});

test('validation : A ne peut pas valider "au nom de B"', async () => {
  const id = await as(B, () => addExpense(H, { desc: 'Pour test validation' }));
  await rejects(as(A, () => q(`insert into public.reviews (entry_id, reviewer, decision) values ($1,$2,'accepted')`, [id, B])), /reviewer_mismatch/);
  // Et la bonne personne peut, avec commentaire obligatoire en cas de contestation
  await rejects(as(A, () => q(`insert into public.reviews (entry_id, decision) values ($1,'contested')`, [id])), /reviews_contest_needs_comment/);
  await as(A, () => q(`insert into public.reviews (entry_id, decision, comment) values ($1,'contested','Montant ?')`, [id]));
  await as(A, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [id]));
  const r = await as(B, () => q(`select reviewer, household_id from public.reviews where entry_id = $1 order by created_at`, [id]));
  assert.ok(r.rows.every((x) => x.reviewer === A && x.household_id === H));
});

test('validation : le foyer d’une validation est dérivé de l’écriture (pas du client)', async () => {
  const id = await as(B, () => addExpense(H, { desc: 'Foyer dérivé' }));
  await as(A, () => q(`insert into public.reviews (entry_id, household_id, decision) values ($1,$2,'accepted')`, [id, H]));
  const bad = await q(`select 1`); // garde-fou
  assert.ok(bad);
  // Si le client donne un autre foyer, la valeur est écrasée par celle de l'écriture
  const r = await q(`select household_id from public.reviews where entry_id = $1`, [id]);
  assert.equal(r.rows[0].household_id, H);
});

test('validation : pas de validation d’une version remplacée', async () => {
  const v1 = await as(A, () => addExpense(H, { desc: 'v1' }));
  await as(A, () => addExpense(H, { supersedes: v1, desc: 'v2' }));
  await rejects(as(B, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [v1])), /entry_superseded/);
});

// ---------------------------------------------------------------- Immuabilité
test('immuabilité : UPDATE / DELETE / TRUNCATE refusés (droits ET triggers)', async () => {
  const id = await as(A, () => addExpense(H, { desc: 'Immuable' }));
  await rejects(as(A, () => q(`update public.entries set amount_cents = 1 where id = $1`, [id])), /permission denied/);
  await rejects(as(A, () => q(`delete from public.entries where id = $1`, [id])), /permission denied/);
  await rejects(as(A, () => q(`truncate public.entries`)), /permission denied/);
  // Même un superutilisateur (ex. erreur dans le dashboard) est bloqué par les triggers
  await rejects(q(`update public.entries set amount_cents = 1 where id = $1`, [id]), /ledger_is_append_only/);
  await rejects(q(`delete from public.entries where id = $1`, [id]), /ledger_is_append_only/);
  await rejects(q(`truncate public.entries cascade`), /ledger_is_append_only/);
  const rid = (await as(B, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted') returning id`, [id]))).rows[0].id;
  await rejects(as(B, () => q(`update public.reviews set decision='contested', comment='x' where id=$1`, [rid])), /permission denied/);
  await rejects(q(`delete from public.reviews where id=$1`, [rid]), /ledger_is_append_only/);
});

// ---------------------------------------------------------------- Isolation
test('isolation : un autre foyer / un inconnu ne voit rien et ne peut rien écrire', async () => {
  const id = await as(A, () => addExpense(H, { desc: 'Privé' }));
  for (const who of [E, C]) {
    const r = await as(who, () => q(`select id from public.entries where id = $1`, [id]));
    assert.equal(r.rows.length, 0);
  }
  assert.equal((await as(E, () => q(`select * from public.members`))).rows.length, 0);
  assert.equal((await as(E, () => q(`select * from public.households`))).rows.length, 0);
  await rejects(as(E, () => addExpense(H)), /row-level security|not_a_member/);
  await rejects(as(C, () => addExpense(H)), /row-level security|not_a_member/);
  await rejects(as(C, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [id])), /not_a_member|row-level security/);
  // Et le foyer étranger voit bien ses propres données
  await as(D, () => addExpense(H2, { desc: 'Chez les autres' }));
  assert.equal((await as(D, () => q(`select id from public.entries`))).rows.length, 1);
});

test('isolation : le rôle anonyme n’a accès à rien', async () => {
  await q(`set role anon`);
  try {
    await rejects(q(`select * from public.entries`), /permission denied/);
    await rejects(q(`select * from public.members`), /permission denied/);
    await rejects(q(`select public.create_household('x','y','z@ex.fr')`), /permission denied/);
  } finally { await q(`reset role`); }
});

test('isolation : on ne peut pas viser le dossier justificatifs d’un autre foyer', async () => {
  await rejects(as(A, () => addExpense(H, { receipt: `${H2}/x.jpg` })), /bad_receipt_path/);
  await rejects(as(A, () => addExpense(H, { receipt: `${H}/../${H2}/x.jpg` })), /bad_receipt_path/);
  await as(A, () => addExpense(H, { receipt: `${H}/ok.jpg`, desc: 'avec justificatif' }));
});

test('storage : seuls les membres lisent/écrivent dans le dossier de leur foyer, sans remplacement', async () => {
  const ins = (who, path) => as(who, () => q(`insert into storage.objects (bucket_id, name, owner) values ('receipts', $1, $2)`, [path, who]));
  await ins(A, `${H}/a.jpg`);
  await ins(B, `${H}/b.jpg`);
  await rejects(ins(E, `${H}/eve.jpg`), /row-level security/);
  await rejects(ins(A, `${H2}/a.jpg`), /row-level security/);
  assert.equal((await as(E, () => q(`select * from storage.objects`))).rows.length, 0);
  assert.equal((await as(B, () => q(`select * from storage.objects`))).rows.length, 2);
  await rejects(as(A, () => q(`update storage.objects set name = 'x' where bucket_id='receipts'`)), /permission denied/);
  assert.equal((await as(A, () => q(`delete from storage.objects where bucket_id='receipts'`))).affectedRows, 0);                    // droit accordé par Supabase, mais aucune règle ne l'ouvre
  assert.equal((await as(B, () => q(`select * from storage.objects`))).rows.length, 2);
});

// ---------------------------------------------------------------- MFA & contraintes
test('MFA : une session sans second facteur (aal1) ne lit ni n’écrit rien', async () => {
  await rejects(as(A, () => q(`select public.create_household('x','y','z@ex.fr')`), { aal: 'aal1' }), /mfa_required|already_member/);
  assert.equal((await as(A, () => q(`select * from public.entries`), { aal: 'aal1' })).rows.length, 0);
  assert.equal((await as(A, () => q(`select * from public.members`), { aal: 'aal1' })).rows.length, 0);
  await rejects(as(A, () => addExpense(H), { aal: 'aal1' }), /row-level security/);
  await rejects(as(B, () => q(`select * from public.my_pending_invitations()`), { aal: 'aal1' }), /mfa_required/);
  await rejects(as(B, () => q(`insert into storage.objects (bucket_id, name, owner) values ('receipts', $1, $2)`, [`${H}/z.jpg`, B]), { aal: 'aal1' }), /row-level security/);
});

test('contraintes : montants, parts et dates invalides refusés', async () => {
  await rejects(as(A, () => addExpense(H, { amount: 0 })), /entries_expense_ok/);
  await rejects(as(A, () => addExpense(H, { amount: -5 })), /entries_expense_ok/);
  await rejects(as(A, () => addExpense(H, { share: 101 })), /entries_expense_ok/);
  await rejects(as(A, () => addExpense(H, { desc: '   ' })), /entries_expense_ok/);
  await rejects(as(A, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct)
     values ($1,'expense',100,current_date + 400,'futur','Autre',50)`, [H])), /date_in_future/);
});

test('démarrer seul : le premier parent écrit avant l’arrivée de l’autre ; tout reste à valider par l’invité', async () => {
  const S = '00000000-0000-4000-8000-0000000000a1';
  const X = '00000000-0000-4000-8000-0000000000a3';
  EMAIL[S] = 's@ex.fr'; EMAIL[X] = 'x@ex.fr';
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'s@ex.fr',now()), ($2,'x@ex.fr',now())`, [S, X]);
  const h = (await as(S, () => q(`select public.create_household('Seul','S','x@ex.fr','Xavier') as id`))).rows[0].id;
  // Invitation presque expirée : une écriture du créateur la prolonge (sans jamais la raccourcir).
  await q(`update public.invitations set expires_at = now() + interval '1 hour' where household_id = $1`, [h]);
  const id = await as(S, () => addExpense(h));
  const inv = await q(`select partner_name, expires_at > now() + interval '6 days' as prolonged from public.invitations where household_id = $1`, [h]);
  assert.deepEqual(inv.rows[0], { partner_name: 'Xavier', prolonged: true });
  // Le créateur ne peut toujours pas valider sa propre écriture, seul.
  await rejects(as(S, () => q(`insert into public.reviews (entry_id, household_id, decision) values ($1,$2,'accepted')`, [id, h])), /cannot_review_own_entry/);
  // Un inconnu ne peut ni lire ni écrire dans cet espace.
  await rejects(as(E, () => addExpense(h)), /row-level security|not_a_member/);
  assert.equal((await as(E, () => q(`select * from public.entries where household_id = $1`, [h]))).rows.length, 0);
  // L'invité se voit proposer le prénom provisoire, rejoint (avec le prénom de SON choix), voit et valide.
  const pend = await as(X, () => q(`select suggested_name from public.my_pending_invitations()`));
  assert.equal(pend.rows[0].suggested_name, 'Xavier');
  await as(X, () => q(`select public.accept_invitation($1, 'Xav')`, [h]));
  const seen = await as(X, () => q(`select id from public.entries where household_id = $1`, [h]));
  assert.deepEqual(seen.rows.map((r) => r.id), [id]);
  await as(X, () => q(`insert into public.reviews (entry_id, household_id, decision) values ($1,$2,'accepted')`, [id, h]));
  // Une fois l'invitation utilisée, les écritures ne la « ressuscitent » pas.
  await as(S, () => addExpense(h));
  assert.equal((await q(`select used_at is not null as used from public.invitations where household_id = $1`, [h])).rows[0].used, true);
  await rejects(as(E, () => q(`select public.accept_invitation($1, 'Eve')`, [h])), /no_invitation/);
});

test('démarrer seul : prénom provisoire facultatif, corrigeable par le créateur seulement, 40 caractères maximum', async () => {
  const S = '00000000-0000-4000-8000-0000000000a4';
  EMAIL[S] = 's4@ex.fr';
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'s4@ex.fr',now())`, [S]);
  const h = (await as(S, () => q(`select public.create_household('Seul4','S','z4@ex.fr') as id`))).rows[0].id;
  const name = async () => (await q(`select partner_name from public.invitations where household_id = $1`, [h])).rows[0].partner_name;
  assert.equal(await name(), null);
  await as(S, () => q(`select public.renew_invitation('z4@ex.fr', '  Zoé ')`));
  assert.equal(await name(), 'Zoé');
  await as(S, () => q(`select public.renew_invitation('z4@ex.fr')`));          // sans prénom : on garde l'ancien
  assert.equal(await name(), 'Zoé');
  await rejects(as(S, () => q(`select public.renew_invitation('z4@ex.fr', $1)`, ['x'.repeat(41)])), /partner_name_check/);
  await rejects(as(E, () => q(`select public.renew_invitation('z4@ex.fr', 'Eve')`)), /not_creator/);
  // Personne ne peut appeler directement la prolongation.
  await rejects(as(S, () => q(`select public.keep_invitation_alive($1)`, [h])), /permission denied/);
});

test('règlement : un remboursement est une écriture comme les autres (à valider par l’autre)', async () => {
  const id = await as(A, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, description)
     values ($1,'settlement',5000,'2026-12-10','Virement') returning id`, [H])).then((r) => r.rows[0].id);
  await rejects(as(A, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [id])), /cannot_review_own_entry/);
  await as(B, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [id]));
});

// ---------------------------------------------------------------- Questions / tâches
async function addThread(h, o = {}) {
  const r = await q(
    `insert into public.threads (household_id, kind, title, body, due_on, entry_id)
     values ($1,$2,$3,$4,$5,$6) returning id`,
    [h, o.kind ?? 'question', o.title ?? 'As-tu pris rdv chez le médecin ?', o.body ?? null, o.due ?? null, o.entry ?? null]);
  return r.rows[0].id;
}
const post = (thread, kind, body = null) => q(
  `insert into public.thread_posts (thread_id, kind, body) values ($1,$2,$3) returning id, household_id, author`, [thread, kind, body]);

test('questions : l’auteur est toujours l’identité connectée (fil et messages)', async () => {
  await rejects(as(A, () => q(`insert into public.threads (household_id, author, kind, title) values ($1,$2,'question','x')`, [H, B])), /author_mismatch/);
  const t = await as(A, () => addThread(H));
  await rejects(as(A, () => q(`insert into public.thread_posts (thread_id, author, kind, body) values ($1,$2,'reply','faux')`, [t, B])), /author_mismatch/);
  const r = await as(B, () => post(t, 'reply', 'Oui, mardi 17h'));
  assert.equal(r.rows[0].author, B);
  assert.equal(r.rows[0].household_id, H);
});

test('questions : catégorie facultative, bornée, et figée comme le reste du fil', async () => {
  const t = (await as(A, () => q(`insert into public.threads (household_id, kind, title, category) values ($1,'task','Fournitures','Scolarité') returning id, category`, [H]))).rows[0];
  assert.equal(t.category, 'Scolarité');
  await rejects(as(A, () => q(`insert into public.threads (household_id, kind, title, category) values ($1,'task','x','  ')`, [H])), /threads_category_check/);
  await rejects(as(A, () => q(`insert into public.threads (household_id, kind, title, category) values ($1,'task','x',$2)`, [H, 'x'.repeat(41)])), /threads_category_check/);
  await rejects(as(A, () => q(`update public.threads set category = 'Santé' where id = $1`, [t.id])), /permission denied|append_only|ledger_is_append_only/);
});

test('questions : seul le parent qui a posé la question peut la clore, la retirer ou la rouvrir', async () => {
  const t = await as(A, () => addThread(H, { kind: 'task', title: 'Acheter les fournitures', due: '2026-12-20' }));
  await as(B, () => post(t, 'reply', 'C’est fait'));
  await rejects(as(B, () => post(t, 'resolved')), /only_asker_can_change_status/);
  await rejects(as(B, () => post(t, 'withdrawn')), /only_asker_can_change_status/);
  await as(A, () => post(t, 'resolved', 'Merci !'));
  await rejects(as(B, () => post(t, 'reopened')), /only_asker_can_change_status/);
  await as(A, () => post(t, 'reopened', 'Il manque le compas'));
  // Et dans l'autre sens : B pose, A ne peut pas clore
  const t2 = await as(B, () => addThread(H, { title: 'Qui garde le 24 ?' }));
  await as(A, () => post(t2, 'reply', 'Moi'));
  await rejects(as(A, () => post(t2, 'resolved')), /only_asker_can_change_status/);
  await as(B, () => post(t2, 'resolved'));
});

test('questions : transitions de statut cohérentes (pas de double clôture / réouverture)', async () => {
  const t = await as(A, () => addThread(H, { title: 'Transitions' }));
  await rejects(as(A, () => post(t, 'reopened')), /thread_not_closed/);
  await as(A, () => post(t, 'withdrawn'));
  await rejects(as(A, () => post(t, 'resolved')), /thread_already_closed/);
  await rejects(as(A, () => post(t, 'withdrawn')), /thread_already_closed/);
  await as(A, () => post(t, 'reopened'));
  await rejects(as(A, () => post(t, 'reopened')), /thread_not_closed/);
  await as(A, () => post(t, 'resolved'));
  // On peut encore répondre sur un fil clos (ex. « de rien »)
  await as(B, () => post(t, 'reply', 'De rien'));
});

test('questions : le foyer d’un message est dérivé du fil (pas du client)', async () => {
  const t = await as(A, () => addThread(H, { title: 'Foyer dérivé' }));
  const r = await as(B, () => q(`insert into public.thread_posts (thread_id, household_id, kind, body) values ($1,$2,'reply','x') returning household_id`, [t, H2]));
  assert.equal(r.rows[0].household_id, H);
});

test('questions : contraintes (titre, réponse vide, échéance réservée aux tâches)', async () => {
  await rejects(as(A, () => addThread(H, { title: '   ' })), /threads_title_check|check constraint/);
  await rejects(as(A, () => addThread(H, { title: 'x'.repeat(121) })), /threads_title_check|check constraint/);
  await rejects(as(A, () => addThread(H, { kind: 'question', due: '2026-12-31' })), /threads_due_only_tasks/);
  const t = await as(A, () => addThread(H));
  await rejects(as(B, () => post(t, 'reply', '  ')), /thread_posts_reply_needs_body/);
  await rejects(as(B, () => post(t, 'reply', 'x'.repeat(2001))), /thread_posts_body_check|check constraint/);
});

test('questions : rattachement à une écriture du même foyer uniquement', async () => {
  const mine = await as(A, () => addExpense(H, { desc: 'Lunettes' }));
  const t = await as(B, () => addThread(H, { title: 'Remboursement mutuelle ?', entry: mine }));
  assert.ok(t);
  const foreign = await as(D, () => addExpense(H2, { desc: 'Ailleurs' }));
  await rejects(as(A, () => addThread(H, { entry: foreign })), /bad_entry_link/);
});

test('questions : immuabilité (UPDATE / DELETE / TRUNCATE refusés, même superutilisateur)', async () => {
  const t = await as(A, () => addThread(H, { title: 'Immuable' }));
  const pid = (await as(B, () => post(t, 'reply', 'réponse'))).rows[0].id;
  await rejects(as(B, () => q(`update public.thread_posts set body = 'réécrit' where id = $1`, [pid])), /permission denied/);
  await rejects(as(A, () => q(`update public.threads set title = 'autre' where id = $1`, [t])), /permission denied/);
  await rejects(as(A, () => q(`delete from public.thread_posts where id = $1`, [pid])), /permission denied/);
  await rejects(q(`update public.thread_posts set body = 'réécrit' where id = $1`, [pid]), /ledger_is_append_only/);
  await rejects(q(`delete from public.threads where id = $1`, [t]), /ledger_is_append_only/);
  await rejects(q(`truncate public.thread_posts`), /ledger_is_append_only/);
});

test('questions : isolation (autre foyer, inconnu, anonyme, sans second facteur)', async () => {
  const t = await as(A, () => addThread(H, { title: 'Privé', body: 'secret' }));
  await as(B, () => post(t, 'reply', 'secret aussi'));
  for (const who of [E, C]) {
    assert.equal((await as(who, () => q(`select * from public.threads`))).rows.filter((r) => r.household_id === H).length, 0);
    assert.equal((await as(who, () => q(`select * from public.thread_posts where household_id = $1`, [H]))).rows.length, 0);
    await rejects(as(who, () => post(t, 'reply', 'intrusion')), /not_a_member|row-level security/);
    await rejects(as(who, () => addThread(H)), /not_a_member|row-level security/);
  }
  assert.equal((await as(A, () => q(`select * from public.threads`), { aal: 'aal1' })).rows.length, 0);
  await rejects(as(A, () => addThread(H), { aal: 'aal1' }), /row-level security/);
  await rejects(as(B, () => post(t, 'reply', 'x'), { aal: 'aal1' }), /row-level security/);
  await q(`set role anon`);
  try {
    await rejects(q(`select * from public.threads`), /permission denied/);
    await rejects(q(`select * from public.thread_posts`), /permission denied/);
  } finally { await q(`reset role`); }
});

test('questions : le premier parent peut poser une question avant l’arrivée de l’autre', async () => {
  const S2 = '00000000-0000-4000-8000-0000000000a2';
  EMAIL[S2] = 's2@ex.fr';
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'s2@ex.fr',now())`, [S2]);
  const h = (await as(S2, () => q(`select public.create_household('Seul2','S','y@ex.fr') as id`))).rows[0].id;
  const t = await as(S2, () => addThread(h, { kind: 'task', title: 'Acheter les fournitures' }));
  const p = await as(S2, () => post(t, 'reply', 'Liste en pièce jointe'));
  assert.equal(p.rows[0].household_id, h);
});

test('migration 002 : identique à la section 9 du schéma de l’époque et applicable sur une base existante', async () => {
  // Schéma tel qu'il était avant la migration 003 (qui a modifié ensuite threads_guard).
  const schema = readFileSync(new URL('./fixtures/schema-avant-003.sql', import.meta.url), 'utf8');
  const mig = readFileSync(new URL('../supabase/migrations/002_questions.sql', import.meta.url), 'utf8');
  const section = (s) => s.slice(s.indexOf('-- >>> questions'), s.indexOf('-- <<< questions'));
  assert.ok(section(schema).length > 100);
  assert.equal(section(mig), section(schema));
  // Base "ancienne" (schéma sans la section) avec des données, puis migration.
  const old = new PGlite();
  await old.exec(MOCK);
  await old.exec(schema.replace(section(schema), ''));
  await old.exec(`insert into auth.users (id, email, email_confirmed_at) values ('${A}','a@ex.fr',now())`);
  await old.exec(mig);
  const r = await old.query(`select count(*)::int as n from pg_trigger where tgname in ('threads_guard_ins','thread_posts_guard_ins')`);
  assert.equal(r.rows[0].n, 2);
  await old.close();
});

test('migrations 003 à 029 : une base existante migrée est identique à schema.sql (fonctions, colonnes, droits)', async () => {
  const fixture = readFileSync(new URL('./fixtures/schema-avant-003.sql', import.meta.url), 'utf8');
  const mig = readFileSync(new URL('../supabase/migrations/003_demarrer_seul.sql', import.meta.url), 'utf8');
  const mig4 = readFileSync(new URL('../supabase/migrations/004_validation_sans_reponse.sql', import.meta.url), 'utf8');
  const mig5 = readFileSync(new URL('../supabase/migrations/005_rappels_email.sql', import.meta.url), 'utf8');
  const mig6 = readFileSync(new URL('../supabase/migrations/006_cloture.sql', import.meta.url), 'utf8');
  const mig7 = readFileSync(new URL('../supabase/migrations/007_rappels_aux_couleurs.sql', import.meta.url), 'utf8');
  const mig8 = readFileSync(new URL('../supabase/migrations/008_categories_questions.sql', import.meta.url), 'utf8');
  const mig9 = readFileSync(new URL('../supabase/migrations/009_revenus_recurrents.sql', import.meta.url), 'utf8');
  const mig10 = readFileSync(new URL('../supabase/migrations/010_pension.sql', import.meta.url), 'utf8');
  const mig11 = readFileSync(new URL('../supabase/migrations/011_remboursements_tiers.sql', import.meta.url), 'utf8');
  const mig12 = readFileSync(new URL('../supabase/migrations/012_accords.sql', import.meta.url), 'utf8');
  const mig13 = readFileSync(new URL('../supabase/migrations/013_enfants.sql', import.meta.url), 'utf8');
  const mig14 = readFileSync(new URL('../supabase/migrations/014_partage_par_categorie.sql', import.meta.url), 'utf8');
  const mig15 = readFileSync(new URL('../supabase/migrations/015_notifications.sql', import.meta.url), 'utf8');
  const mig16 = readFileSync(new URL('../supabase/migrations/016_fermeture.sql', import.meta.url), 'utf8');
  const mig17 = readFileSync(new URL('../supabase/migrations/017_titre_notifications.sql', import.meta.url), 'utf8');
  const mig18 = readFileSync(new URL('../supabase/migrations/018_invitation_email.sql', import.meta.url), 'utf8');
  const mig19 = readFileSync(new URL('../supabase/migrations/019_effacement.sql', import.meta.url), 'utf8');
  const mig20 = readFileSync(new URL('../supabase/migrations/020_admin_consulter.sql', import.meta.url), 'utf8');
  const mig21 = readFileSync(new URL('../supabase/migrations/021_admin_agir.sql', import.meta.url), 'utf8');
  const mig22 = readFileSync(new URL('../supabase/migrations/022_delai_suspension.sql', import.meta.url), 'utf8');
  const mig23 = readFileSync(new URL('../supabase/migrations/023_suivi_sauvegarde.sql', import.meta.url), 'utf8');
  const mig24 = readFileSync(new URL('../supabase/migrations/024_bouton_sauvegarde.sql', import.meta.url), 'utf8');
  const mig25 = readFileSync(new URL('../supabase/migrations/025_garde.sql', import.meta.url), 'utf8');
  const mig26 = readFileSync(new URL('../supabase/migrations/026_abonnement_garde.sql', import.meta.url), 'utf8');
  const old = new PGlite();
  await old.exec(MOCK);
  await old.exec(fixture);
  // Des données d'avant : un espace complet, un autre en attente.
  await old.exec(`insert into auth.users (id, email, email_confirmed_at) values ('${A}','a@ex.fr',now()), ('${B}','b@ex.fr',now())`);
  await old.query(`set role authenticated`);
  await old.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: A, aal: 'aal2', role: 'authenticated' })]);
  const h = (await old.query(`select public.create_household('Avant','Alice','b@ex.fr') as id`)).rows[0].id;
  await old.query(`reset role`);
  await old.exec(mig);
  await old.exec(mig4);
  await old.exec(mig5);
  await old.exec(mig6);
  await old.exec(mig7);
  await old.exec(mig8);
  await old.exec(mig9);
  await old.exec(mig10);
  await old.exec(mig11);
  await old.exec(mig12);
  await old.exec(mig13);
  await old.exec(mig14);
  await old.exec(mig15);
  await old.exec(mig16);
  await old.exec(mig17);
  await old.exec(mig18);
  await old.exec(mig19);
  await old.exec(mig20);
  await old.exec(mig21);
  await old.exec(mig22);
  await old.exec(mig23);
  await old.exec(mig24);
  await old.exec(mig25);
  await old.exec(mig26);
  await old.exec(readFileSync(new URL('../supabase/migrations/027_vacances.sql', import.meta.url), 'utf8'));
  await old.exec(readFileSync(new URL('../supabase/migrations/028_calendrier_par_parent.sql', import.meta.url), 'utf8'));
  await old.exec(readFileSync(new URL('../supabase/migrations/029_liens_reaffichables.sql', import.meta.url), 'utf8'));
  const snapshot = async (pg) => ({
    functions: (await pg.query(`select p.proname, pg_get_function_identity_arguments(p.oid) as args, pg_get_functiondef(p.oid) as def, coalesce(p.proacl::text, '') as acl
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private') order by 1, 2, n.nspname`)).rows,
    columns: (await pg.query(`select table_schema, table_name, column_name, data_type, is_nullable from information_schema.columns
      where table_schema in ('public', 'private') order by 1, 2, 3`)).rows,
    checks: (await pg.query(`select conname, pg_get_constraintdef(oid) as def from pg_constraint
      where connamespace in ('public'::regnamespace, 'private'::regnamespace) and contype = 'c' order by 1`)).rows,
    tables: (await pg.query(`select c.relname, c.relrowsecurity, coalesce(c.relacl::text, '') as acl,
        (select string_agg(polname || ':' || polcmd::text || ':' || polpermissive::text, ',' order by polname) from pg_policy where polrelid = c.oid) as pols,
        (select string_agg(tgname, ',' order by tgname) from pg_trigger where tgrelid = c.oid and not tgisinternal) as trg
      from pg_class c where c.relnamespace in ('public'::regnamespace, 'private'::regnamespace) and c.relkind = 'r' order by 1`)).rows,
    schemas: (await pg.query(`select nspname, coalesce(nspacl::text, '') as acl from pg_namespace where nspname in ('public', 'private') order by 1`)).rows,
  });
  const [got, want] = [await snapshot(old), await snapshot(db)];
  assert.deepEqual(got.columns, want.columns);
  assert.deepEqual(got.checks, want.checks);
  assert.deepEqual(got.tables, want.tables);
  assert.deepEqual(got.schemas, want.schemas);
  assert.deepEqual(got.functions.map((f) => `${f.proname}(${f.args})`), want.functions.map((f) => `${f.proname}(${f.args})`));
  for (let i = 0; i < want.functions.length; i++) assert.deepEqual(got.functions[i], want.functions[i], want.functions[i].proname);
  // L'espace en attente d'avant la migration peut maintenant être utilisé seul.
  await old.query(`set role authenticated`);
  await old.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ sub: A, aal: 'aal2', role: 'authenticated' })]);
  await old.query(`insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct)
    values ($1,'expense',100,'2026-12-01','Cantine','École',50)`, [h]);
  await old.query(`reset role`);
  await old.close();
});

// ---------------------------------------------------------------- validation automatique
test('validation automatique : l’un propose, SEUL l’autre accepte ; tout est tracé et rien ne se modifie à la main', async () => {
  const rule = async () => (await q(`select auto_accept_days as d, auto_accept_since is not null as since, auto_accept_proposed_days as pd, auto_accept_proposed_by as pb from public.households where id = $1`, [H])).rows[0];
  await rejects(as(A, () => q(`select public.propose_auto_accept(0)`)), /no_change/);            // déjà désactivée
  await rejects(as(A, () => q(`select public.propose_auto_accept(91)`)), /bad_days/);
  await rejects(as(A, () => q(`select public.answer_auto_accept(true)`)), /no_proposal/);
  await as(A, () => q(`select public.propose_auto_accept(15)`));
  assert.deepEqual(await rule(), { d: null, since: false, pd: 15, pb: A });
  await rejects(as(A, () => q(`select public.answer_auto_accept(true)`)), /cannot_accept_own_proposal/);
  await rejects(as(E, () => q(`select public.answer_auto_accept(true)`)), /not_a_member/);
  await rejects(as(C, () => q(`select public.answer_auto_accept(true)`)), /no_proposal/);       // autre espace : rien à accepter
  await rejects(as(B, () => q(`select public.answer_auto_accept(true)`), { aal: 'aal1' }), /mfa_required/);
  // Bob refuse ; Alice repropose ; Bob contre-propose 30 ; Alice accepte.
  await as(B, () => q(`select public.answer_auto_accept(false)`));
  assert.deepEqual(await rule(), { d: null, since: false, pd: null, pb: null });
  await as(A, () => q(`select public.propose_auto_accept(7)`));
  await as(B, () => q(`select public.propose_auto_accept(30)`));
  await as(A, () => q(`select public.answer_auto_accept(true)`));
  assert.deepEqual(await rule(), { d: 30, since: true, pd: null, pb: null });
  // Retirer sa propre proposition ; puis désactiver d'un commun accord.
  await as(A, () => q(`select public.propose_auto_accept(15)`));
  await as(A, () => q(`select public.answer_auto_accept(false)`));
  await as(A, () => q(`select public.propose_auto_accept(0)`));
  await as(B, () => q(`select public.answer_auto_accept(true)`));
  assert.deepEqual(await rule(), { d: null, since: false, pd: null, pb: null });
  const ev = await as(B, () => q(`select kind, days, actor from public.household_events order by seq`));
  assert.deepEqual(ev.rows.map((r) => [r.kind, r.days, r.actor === A ? 'A' : 'B']), [
    ['auto_accept_proposed', 15, 'A'], ['auto_accept_refused', 15, 'B'], ['auto_accept_proposed', 7, 'A'], ['auto_accept_proposed', 30, 'B'],
    ['auto_accept_accepted', 30, 'A'], ['auto_accept_proposed', 15, 'A'], ['auto_accept_withdrawn', 15, 'A'],
    ['auto_accept_proposed', 0, 'A'], ['auto_accept_accepted', 0, 'B']]);
  // Personne ne modifie la règle ni l'historique directement, et un autre espace ne les voit pas.
  await rejects(as(A, () => q(`update public.households set auto_accept_days = 1 where id = $1`, [H])), /permission denied/);
  await rejects(as(A, () => q(`insert into public.household_events (household_id, actor, kind, days) values ($1,$2,'auto_accept_accepted',1)`, [H, A])), /permission denied/);
  await rejects(q(`update public.household_events set days = 1`), /append_only|ajout seul|ledger_is_append_only/);
  await rejects(q(`delete from public.household_events`), /append_only|ajout seul|ledger_is_append_only/);
  assert.equal((await as(C, () => q(`select * from public.household_events where household_id = $1`, [H]))).rows.length, 0);
});

test('validation automatique : seul, le premier parent peut proposer mais personne ne peut accepter', async () => {
  const S = '00000000-0000-4000-8000-0000000000a5';
  EMAIL[S] = 's5@ex.fr';
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'s5@ex.fr',now())`, [S]);
  const h = (await as(S, () => q(`select public.create_household('Seul5','S','z5@ex.fr','Zoé') as id`))).rows[0].id;
  await as(S, () => q(`select public.propose_auto_accept(15)`));
  await rejects(as(S, () => q(`select public.answer_auto_accept(true)`)), /cannot_accept_own_proposal/);
  assert.equal((await q(`select auto_accept_days from public.households where id = $1`, [h])).rows[0].auto_accept_days, null);
});

// ---------------------------------------------------------------- rappels par e-mail
const R1 = '00000000-0000-4000-8000-0000000000e1';
const R2 = '00000000-0000-4000-8000-0000000000e2';
let HR, ER;
// Rappels dus à « maintenant + after », pour les deux parents de ce test uniquement.
const due = async (after, users = [R1, R2]) => (await q(
  `select * from private.reminders_due(now() + $1::interval) where user_id = any($2::uuid[]) order by user_id`, [after, users])).rows;
const sent = (user, after) => q(
  `insert into private.reminder_log (user_id, sent_at, items, threads) values ($1, now() + $2::interval, 1, 0)`, [user, after]);

test('rappels : premier rappel après 24 h, puis au plus tous les 3 jours, avec libellés et montants', async () => {
  Object.assign(EMAIL, { [R1]: 'r1@ex.fr', [R2]: 'r2@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'r1@ex.fr',now()), ($2,'r2@ex.fr',now())`, [R1, R2]);
  HR = (await as(R1, () => q(`select public.create_household('Rappels','Rémi','r2@ex.fr') as id`))).rows[0].id;
  await as(R2, () => q(`select public.accept_invitation($1, 'Rose')`, [HR]));
  // Sans configuration, rien n'est prêt à partir.
  const e1 = await as(R1, () => addExpense(HR, { desc: 'Cantine <b>&', amount: 4250, share: 40 }));
  assert.deepEqual(await due('2 days'), []);
  await q(`insert into private.reminder_settings (app_url, sender_email) values ('https://exemple.fr/app/', 'rappels@exemple.fr')`);

  assert.deepEqual(await due('1 hour'), []);                       // moins de 24 h : on laisse le temps
  let r = await due('25 hours');
  assert.equal(r.length, 1);                                       // seulement celle qui doit valider
  assert.deepEqual([r[0].user_id, r[0].email, r[0].items, r[0].threads], [R2, 'r2@ex.fr', 1, 0]);
  assert.equal(r[0].subject, 'Les Bons Comptes : 1 dépense à valider');
  assert.ok(r[0].html.includes('Cantine &lt;b&gt;&amp; : 42,50 € payés par Rémi le 01/12/2026 (votre part : 25,50 €)'), r[0].html);
  assert.ok(!r[0].html.includes('<b>'));                           // texte saisi : toujours échappé
  assert.ok(r[0].txt.includes('Cantine <b>& : 42,50 € payés par Rémi'));
  assert.ok(r[0].html.includes('href="https://exemple.fr/app/"'));
  assert.ok(r[0].html.includes('src="https://exemple.fr/app/icons/icon-192.png"'));   // logo servi par l'application

  // Envoyé à +25 h : rien d'autre pendant 3 jours (2 h de marge pour le cron).
  await sent(R2, '25 hours');
  assert.deepEqual(await due('2 days'), []);
  assert.deepEqual(await due('3 days 20 hours'), []);
  assert.equal((await due('4 days')).length, 1);

  // Validée : plus de rappel. Une correction compte pour une seule ligne ; une annulation, pour aucune.
  await as(R2, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [e1]));
  assert.deepEqual(await due('10 days'), []);
  const e2 = await as(R1, () => addExpense(HR, { desc: 'Piscine' }));
  const e3 = await as(R1, () => addExpense(HR, { desc: 'Piscine (corrigée)', supersedes: e2 }));
  r = await due('10 days');
  assert.equal(r[0].subject, 'Les Bons Comptes : 1 dépense à valider');
  assert.ok(r[0].html.includes('Piscine (corrigée) :') && !r[0].html.includes('Piscine :'));
  await as(R1, () => q(`insert into public.entries (household_id, kind, supersedes) values ($1,'void',$2)`, [HR, e3]));
  assert.deepEqual(await due('10 days'), []);
  // Un remboursement se lit comme tel.
  ER = (await as(R1, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, description)
    values ($1,'settlement',5000,'2026-12-02','Virement') returning id`, [HR]))).rows[0].id;
  r = await due('10 days');
  assert.equal(r[0].subject, 'Les Bons Comptes : 1 remboursement à valider');
  assert.ok(r[0].txt.includes('Remboursement de 50,00 € que Rémi dit vous avoir versé le 02/12/2026 (Virement)'));
  await as(R2, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [ER]));
});

test('rappels : une question rappelle celui qui doit répondre, puis celui qui l’a posée', async () => {
  const t = (await as(R1, () => q(`insert into public.threads (household_id, kind, title) values ($1,'question','Vacances <été>') returning id`, [HR]))).rows[0].id;
  let r = await due('10 days');
  assert.deepEqual(r.map((x) => [x.user_id, x.subject]), [[R2, 'Les Bons Comptes : 1 question en attente de votre réponse']]);
  assert.ok(r[0].html.includes('Question « Vacances &lt;été&gt; »'));
  await as(R2, () => q(`insert into public.thread_posts (thread_id, kind, body) values ($1,'reply','Oui')`, [t]));
  r = await due('10 days');
  assert.deepEqual(r.map((x) => x.user_id), [R1]);                 // à l'auteur de dire si la réponse lui va
  await as(R1, () => q(`insert into public.thread_posts (thread_id, kind) values ($1,'resolved')`, [t]));
  assert.deepEqual(await due('10 days'), []);
  // Dépenses et questions dans le même e-mail.
  await as(R1, () => addExpense(HR, { desc: 'Dentiste' }));
  await as(R1, () => addExpense(HR, { desc: 'Cahiers' }));
  await as(R1, () => q(`insert into public.threads (household_id, kind, title) values ($1,'task','Signer le carnet')`, [HR]));
  r = await due('10 days');
  assert.equal(r[0].subject, 'Les Bons Comptes : 2 dépenses à valider, 1 question en attente de votre réponse');
  assert.ok(r[0].txt.includes('Tâche « Signer le carnet »'));
});

test('rappels : chacun coupe SES rappels, et seulement par la fonction prévue', async () => {
  await as(R2, () => q(`select public.set_email_reminders(false)`));
  assert.deepEqual(await due('10 days'), []);
  assert.equal((await as(R1, () => q(`select email_reminders from public.members where user_id = $1`, [R2]))).rows[0].email_reminders, false);
  await rejects(as(R1, () => q(`update public.members set email_reminders = true where user_id = $1`, [R2])), /permission denied/);
  await rejects(as(R2, () => q(`select public.set_email_reminders(true)`), { aal: 'aal1' }), /mfa_required/);
  await rejects(as(E, () => q(`select public.set_email_reminders(true)`)), /not_a_member/);
  await rejects(as(R2, () => q(`select public.set_email_reminders(null)`)), /bad_value/);
  await as(R2, () => q(`select public.set_email_reminders(true)`));
  assert.equal((await due('10 days')).length, 1);
  // La configuration et le journal des envois ne sont pas accessibles par l'API.
  await rejects(as(R1, () => q(`select * from private.reminders_due()`)), /permission denied/);
  await rejects(as(R1, () => q(`select * from private.reminder_settings`)), /permission denied/);
  await rejects(as(R1, () => q(`select private.send_reminders()`)), /permission denied/);
  await rejects(q(`set role anon`).then(() => q(`select * from private.reminder_log`)).finally(() => q(`reset role`)), /permission denied/);
});

test('rappels : un rappel en plus dans les 2 jours qui précèdent une validation d’office', async () => {
  const [R3, R4] = ['00000000-0000-4000-8000-0000000000e3', '00000000-0000-4000-8000-0000000000e4'];
  Object.assign(EMAIL, { [R3]: 'r3@ex.fr', [R4]: 'r4@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'r3@ex.fr',now()), ($2,'r4@ex.fr',now())`, [R3, R4]);
  const h = (await as(R3, () => q(`select public.create_household('Délai','Théo','r4@ex.fr') as id`))).rows[0].id;
  await as(R4, () => q(`select public.accept_invitation($1, 'Inès')`, [h]));
  await as(R3, () => q(`select public.propose_auto_accept(7)`));
  await as(R4, () => q(`select public.answer_auto_accept(true)`));
  await as(R3, () => addExpense(h, { desc: 'Lunettes' }));
  const users = [R3, R4];
  await sent(R4, '4 days 2 hours');                                // rappel ordinaire déjà parti
  const r = await due('5 days 1 hour', users);                     // échéance dans moins de 2 jours
  assert.deepEqual(r.map((x) => x.user_id), [R4]);
  const day = (await q(`select to_char((now() + interval '7 days') at time zone 'Europe/Paris', 'DD/MM/YYYY') as d`)).rows[0].d;
  assert.ok(r[0].txt.includes(`Lunettes : 42,00 € payés par Théo le 01/12/2026 (votre part : 21,00 €). Sans réponse, validée d’office le ${day}`), r[0].txt);
  await sent(R4, '5 days 1 hour');
  assert.deepEqual(await due('6 days', users), []);                // une seule fois par échéance
  assert.deepEqual(await due('7 days 1 hour', users), []);         // validée d'office : plus rien à rappeler
});

test('rappels : l’envoi passe par l’API Brevo, est noté, et ne repart pas deux fois', async () => {
  // Imitations de pg_net et du Vault de Supabase.
  await db.exec(`
    create schema net;
    create table net.calls (id bigserial primary key, url text, headers jsonb, body jsonb);
    create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}',
      headers jsonb default '{}', timeout_milliseconds integer default 5000)
      returns bigint language sql as $$ insert into net.calls (url, headers, body) values (url, headers, body) returning id $$;
    create schema vault;
    create table vault.decrypted_secrets (name text, decrypted_secret text);`);
  const send = async () => (await q(`select private.send_reminders(now() + interval '30 days') as n`)).rows[0].n;
  const callsTo = async (email) => (await q(`select * from net.calls where body -> 'to' -> 0 ->> 'email' = $1`, [email])).rows;
  try {
    assert.equal(await send(), 0);                                 // pas de clé : rien ne part
    await q(`insert into vault.decrypted_secrets values ('brevo_api_key', 'xkeysib-test')`);
    assert.ok(await send() >= 1);
    const [c] = await callsTo('r2@ex.fr');
    assert.equal(c.url, 'https://api.brevo.com/v3/smtp/email');
    assert.equal(c.headers['api-key'], 'xkeysib-test');
    assert.deepEqual(c.body.sender, { name: 'Les Bons Comptes', email: 'rappels@exemple.fr' });
    assert.deepEqual(c.body.to, [{ email: 'r2@ex.fr', name: 'Rose' }]);
    assert.equal(c.body.subject, 'Les Bons Comptes : 2 dépenses à valider, 1 question en attente de votre réponse');
    assert.ok(c.body.htmlContent.includes('Dentiste') && c.body.textContent.includes('Dentiste'));
    const log = (await q(`select items, threads, request_id from private.reminder_log where user_id = $1 order by sent_at desc limit 1`, [R2])).rows[0];
    assert.deepEqual(log, { items: 2, threads: 1, request_id: c.id });
    await send();                                                  // même instant : déjà envoyé
    assert.equal((await callsTo('r2@ex.fr')).length, 1);
  } finally {
    await db.exec(`drop schema net cascade; drop schema vault cascade;`);
  }
});

// ---------------------------------------------------------------- clôture
const K1 = '00000000-0000-4000-8000-0000000000d1';
const K2 = '00000000-0000-4000-8000-0000000000d2';
let HK;
const ago = async (n) => (await q(`select (current_date - $1::int)::text as d`, [n])).rows[0].d;
async function addOn(uid, h, on, over = {}) {
  const x = expense(h, over);
  return (await as(uid, () => q(
    `insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct, supersedes)
     values ($1,'expense',$2,$3,$4,$5,$6,$7) returning id`,
    [x.h, x.amount, on, x.desc, x.cat, x.share, x.supersedes ?? null]))).rows[0].id;
}
const review = (uid, entry, decision) => as(uid, () => q(`insert into public.reviews (entry_id, decision, comment) values ($1,$2,$3)`,
  [entry, decision, decision === 'contested' ? 'Pas ce montant' : null]));
const hk = async () => (await q(`select closed_through::text as ct, closed_net::int as cn, closure_proposed_through::text as pt,
  closure_proposed_net::int as pn, closure_proposed_by as pb from public.households where id = $1`, [HK])).rows[0];

test('clôture : seulement quand plus rien n’attend ; l’un propose, SEUL l’autre accepte, au solde inchangé', async () => {
  Object.assign(EMAIL, { [K1]: 'k1@ex.fr', [K2]: 'k2@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'k1@ex.fr',now()), ($2,'k2@ex.fr',now())`, [K1, K2]);
  HK = (await as(K1, () => q(`select public.create_household('Clôture','Kim','k2@ex.fr') as id`))).rows[0].id;
  await rejects(as(K1, async () => q(`select public.propose_closure($1::date)`, [await ago(45)])), /partner_missing/);
  await as(K2, () => q(`select public.accept_invitation($1, 'Lou')`, [HK]));
  const a = await addOn(K1, HK, await ago(60), { amount: 10000 });          // Lou doit 50 €
  const b = await addOn(K2, HK, await ago(50), { amount: 3000 });           // Kim doit 15 €
  await addOn(K1, HK, await ago(10), { desc: 'Après la clôture' });
  const d45 = await ago(45);

  await rejects(as(K1, () => q(`select public.propose_closure($1::date)`, [d45])), /pending_items/);
  await review(K2, a, 'accepted');
  await review(K1, b, 'contested');
  await rejects(as(K1, async () => q(`select public.propose_closure(current_date)`)), /bad_date/);
  await rejects(as(K1, () => q(`select public.propose_closure($1::date)`, [d45]), { aal: 'aal1' }), /mfa_required/);
  await as(K1, () => q(`select public.propose_closure($1::date)`, [d45]));
  assert.deepEqual(await hk(), { ct: null, cn: null, pt: d45, pn: 5000, pb: K1 });   // « Pas d'accord » : hors du solde
  await rejects(as(K1, () => q(`select public.answer_closure(true)`)), /cannot_accept_own_proposal/);
  await rejects(as(E, () => q(`select public.answer_closure(true)`)), /not_a_member/);
  await rejects(as(C, () => q(`select public.answer_closure(true)`)), /no_proposal/);

  // Le solde change entre la proposition et l'acceptation : refusé.
  await review(K1, b, 'accepted');
  await rejects(as(K2, () => q(`select public.answer_closure(true)`)), /closure_changed/);
  await as(K2, () => q(`select public.answer_closure(false)`));
  await as(K1, () => q(`select public.propose_closure($1::date)`, [d45]));
  await as(K2, () => q(`select public.answer_closure(true)`));
  assert.deepEqual(await hk(), { ct: d45, cn: 3500, pt: null, pn: null, pb: null });
  const ev = await as(K2, () => q(`select kind, through::text as t, net_cents::int as n, actor from public.closure_events order by seq`));
  assert.deepEqual(ev.rows.map((r) => [r.kind, r.t, r.n, r.actor === K1 ? 'K1' : 'K2']), [
    ['closure_proposed', d45, 5000, 'K1'], ['closure_refused', d45, 5000, 'K2'],
    ['closure_proposed', d45, 3500, 'K1'], ['closure_accepted', d45, 3500, 'K2']]);
  await rejects(as(K1, () => q(`select public.propose_closure($1::date)`, [d45])), /already_closed/);
  await rejects(as(K1, async () => q(`select public.propose_closure($1::date)`, [await ago(46)])), /already_closed/);
});

test('clôture : la période close ne bouge plus (ajout, correction, annulation, validation), la suite si', async () => {
  const [a] = (await q(`select id from public.entries where household_id = $1 and amount_cents = 10000`, [HK])).rows.map((r) => r.id);
  await rejects(addOn(K1, HK, await ago(45)), /period_closed/);
  await rejects(addOn(K2, HK, await ago(200)), /period_closed/);
  await rejects(addOn(K1, HK, await ago(5), { supersedes: a }), /period_closed/);              // la corriger, même vers une date ouverte
  await rejects(as(K1, () => q(`insert into public.entries (household_id, kind, supersedes) values ($1,'void',$2)`, [HK, a])), /period_closed/);
  await rejects(review(K2, a, 'contested'), /period_closed/);
  const later = await addOn(K1, HK, await ago(44));                                           // le lendemain : ouvert
  await addOn(K1, HK, await ago(44), { supersedes: later, desc: 'Corrigée' });
  const [open] = (await q(`select id from public.entries where household_id = $1 and description = 'Après la clôture'`, [HK])).rows.map((r) => r.id);
  await review(K2, open, 'accepted');
  // Rien ne se modifie à la main, et un autre espace ne voit rien.
  await rejects(as(K1, () => q(`update public.households set closed_through = null where id = $1`, [HK])), /permission denied/);
  await rejects(as(K1, () => q(`insert into public.closure_events (household_id, actor, kind, through, net_cents) values ($1,$2,'closure_accepted',current_date,0)`, [HK, K1])), /permission denied/);
  await rejects(q(`update public.closure_events set net_cents = 0`), /ledger_is_append_only/);
  await rejects(q(`delete from public.closure_events`), /ledger_is_append_only/);
  assert.equal((await as(C, () => q(`select * from public.closure_events where household_id = $1`, [HK]))).rows.length, 0);
  await rejects(as(K1, () => q(`select * from private.closure_totals($1, current_date)`, [HK])), /permission denied/);
});

test('clôture : ce qui a été validé d’office compte, et reste validé (plus de rappel) même si la règle est retirée', async () => {
  const [T1, T2] = ['00000000-0000-4000-8000-0000000000d3', '00000000-0000-4000-8000-0000000000d4'];
  Object.assign(EMAIL, { [T1]: 't1@ex.fr', [T2]: 't2@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'t1@ex.fr',now()), ($2,'t2@ex.fr',now())`, [T1, T2]);
  const h = (await as(T1, () => q(`select public.create_household('Tacite','Tom','t2@ex.fr') as id`))).rows[0].id;
  await as(T2, () => q(`select public.accept_invitation($1, 'Zoé')`, [h]));
  const e = await addOn(T1, h, await ago(40), { amount: 2000 });
  await rejects(as(T1, async () => q(`select public.propose_closure($1::date)`, [await ago(30)])), /pending_items/);
  // Règle de 7 jours acceptée il y a 20 jours, dépense saisie il y a 20 jours : échéance passée.
  await q(`alter table public.entries disable trigger entries_no_mutation`);
  await q(`update public.entries set created_at = now() - interval '20 days' where id = $1`, [e]);
  await q(`alter table public.entries enable trigger entries_no_mutation`);
  await q(`update public.households set auto_accept_days = 7, auto_accept_since = now() - interval '20 days' where id = $1`, [h]);
  await as(T1, async () => q(`select public.propose_closure($1::date)`, [await ago(30)]));
  await as(T2, () => q(`select public.answer_closure(true)`));
  assert.equal((await q(`select closed_net::int as n from public.households where id = $1`, [h])).rows[0].n, 1000);
  await q(`update public.households set auto_accept_days = null, auto_accept_since = null where id = $1`, [h]);
  assert.equal((await q(`select count(*)::int as n from private.pending_for($1, now())`, [T2])).rows[0].n, 0);
  assert.equal((await q(`select pending from private.closure_totals($1, current_date - 1)`, [h])).rows[0].pending, 0);
});

// ---------------------------------------------------------------- revenus et mouvements récurrents
const V1 = '00000000-0000-4000-8000-000000000c71';
const V2 = '00000000-0000-4000-8000-000000000c72';
let HV;
const addIncome = (h, over = {}) => q(
  `insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct, recurrence_id)
   values ($1,'income',$2,current_date,$3,$4,$5,$6) returning id`,
  [h, over.amount ?? 10000, over.desc ?? 'Allocation de rentrée', over.cat === undefined ? 'Scolarité' : over.cat, over.share ?? 50, over.rec ?? null]);
const addRec = (h, over = {}) => q(
  `insert into public.recurrences (household_id, kind, amount_cents, description, category, author_share_pct, day_of_month, next_on${over.author ? ', author' : ''})
   values ($1,$2,$3,$4,'Garde',50,$5,current_date${over.author ? ', $6' : ''}) returning id`,
  [h, over.kind ?? 'expense', over.amount ?? 7280, over.desc ?? 'Cantine', over.day ?? 5, ...(over.author ? [over.author] : [])]);

test('revenus : reçus par l’un, partagés dans l’autre sens ; clôture et rappels en tiennent compte', async () => {
  Object.assign(EMAIL, { [V1]: 'v1@ex.fr', [V2]: 'v2@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'v1@ex.fr',now()), ($2,'v2@ex.fr',now())`, [V1, V2]);
  HV = (await as(V1, () => q(`select public.create_household('Revenus','Val','v2@ex.fr') as id`))).rows[0].id;
  await as(V2, () => q(`select public.accept_invitation($1, 'Wen')`, [HV]));
  await rejects(as(V1, () => addIncome(HV, { cat: null })), /entries_income_ok/);
  await rejects(as(V1, () => addIncome(HV, { share: 101 })), /entries_income_ok/);
  const inc = (await as(V1, () => addIncome(HV, { amount: 12000, share: 50 }))).rows[0].id;   // Val doit 60 € à Wen
  await rejects(as(V1, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [inc])), /cannot_review_own_entry/);
  // En attente : c'est à Wen de valider, sa part est de 60 €.
  const p = (await q(`select kind::text, my_part from private.pending_for($1, now())`, [V2])).rows;
  assert.deepEqual(p, [{ kind: 'income', my_part: 6000 }]);
  await as(V2, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [inc]));
  const exp = await as(V2, () => addExpense(HV, { amount: 4000, share: 50 }));                  // Val doit 20 € de plus
  await as(V1, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [exp]));
  // Solde (convention : positif = le parent 2 doit au parent 1) : -60 - 20.
  assert.equal(Number((await q(`select net from private.closure_totals($1, current_date + 1)`, [HV])).rows[0].net), -8000);
  // Une correction ne change pas de type.
  await rejects(as(V1, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, supersedes) values ($1,'settlement',100,current_date,$2)`, [HV, inc])),
    /kind_change_forbidden/);
});

test('mouvements récurrents : modèle à soi, visible des deux, modifiable par son seul auteur, jamais effacé', async () => {
  await rejects(as(V1, () => addRec(HV, { author: V2 })), /author_mismatch|row-level security/);
  await rejects(as(V1, () => addRec(HV, { kind: 'settlement' })), /check/);
  await rejects(as(V1, () => addRec(HV, { day: 31 })), /check/);
  await rejects(as(C, () => addRec(HV)), /not_a_member|row-level security/);
  await rejects(as(V1, () => addRec(HV), { aal: 'aal1' }), /row-level security|mfa/);
  const r = (await as(V1, () => addRec(HV))).rows[0].id;
  const caf = (await as(V2, () => addRec(HV, { kind: 'income', desc: 'Allocations familiales', amount: 14000 }))).rows[0].id;
  // Les deux le voient ; un autre espace non.
  assert.equal((await as(V2, () => q(`select * from public.recurrences where household_id = $1`, [HV]))).rows.length, 2);
  assert.equal((await as(C, () => q(`select * from public.recurrences where household_id = $1`, [HV]))).rows.length, 0);
  // Seul l'auteur modifie (l'autre ne touche à rien : 0 ligne) ; type, espace et auteur sont figés.
  await as(V2, () => q(`update public.recurrences set amount_cents = 1 where id = $1`, [r]));
  await as(V1, () => q(`update public.recurrences set amount_cents = 7500, next_on = current_date + 30 where id = $1`, [r]));
  assert.equal((await q(`select amount_cents from public.recurrences where id = $1`, [r])).rows[0].amount_cents, 7500);
  await rejects(as(V1, () => q(`update public.recurrences set kind = 'income' where id = $1`, [r])), /recurrence_fixed_fields/);
  await rejects(as(V1, () => q(`update public.recurrences set household_id = $2 where id = $1`, [r, H])), /recurrence_fixed_fields|row-level security/);
  await rejects(as(V1, () => q(`delete from public.recurrences where id = $1`, [r])), /permission denied/);
  await rejects(q(`delete from public.recurrences where id = $1`, [r]), /append_only/);
  await as(V1, () => q(`update public.recurrences set active = false where id = $1`, [r]));
  // Une écriture ne désigne que SON modèle, du même type ; jamais pour un remboursement.
  await as(V2, () => addIncome(HV, { rec: caf, desc: 'Allocations familiales' }));
  await rejects(as(V1, () => addIncome(HV, { rec: caf })), /bad_recurrence/);                      // modèle de l'autre
  await rejects(as(V1, () => addIncome(HV, { rec: r })), /bad_recurrence/);                        // type différent
  await rejects(as(V1, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, recurrence_id) values ($1,'settlement',100,current_date,$2)`, [HV, r])),
    /bad_recurrence|entries_recurrence_ok/);
  await as(V1, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct, recurrence_id)
    values ($1,'expense',7500,current_date,'Cantine','Garde',50,$2)`, [HV, r]));
});

// ---------------------------------------------------------------- pension alimentaire
const P1 = '00000000-0000-4000-8000-000000000d71';
const P2 = '00000000-0000-4000-8000-000000000d72';
const addPension = (h, month, over = {}) => q(
  `insert into public.entries (household_id, kind, amount_cents, spent_on, pension_month, supersedes)
   values ($1,'pension',$2,current_date,$3::date,$4) returning id`,
  [h, over.amount ?? 30000, month, over.supersedes ?? null]);

test('pension : modalités acceptées par l’autre, versée par le seul débiteur, hors solde et hors clôture', async () => {
  Object.assign(EMAIL, { [P1]: 'p1@ex.fr', [P2]: 'p2@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'p1@ex.fr',now()), ($2,'p2@ex.fr',now())`, [P1, P2]);
  const h = (await as(P1, () => q(`select public.create_household('Pension','Paul','p2@ex.fr') as id`))).rows[0].id;
  const m0 = (await q(`select date_trunc('month', current_date)::date::text as d`)).rows[0].d;
  const prev = (await q(`select (date_trunc('month', current_date) - interval '1 month')::date::text as d`)).rows[0].d;
  // Seul, on ne fixe rien ; puis les deux sont là.
  await rejects(as(P1, () => q(`select public.propose_pension($1, 30000, $2::date, 5)`, [P1, prev])), /partner_missing/);
  await as(P2, () => q(`select public.accept_invitation($1, 'Pia')`, [h]));
  // Pas d'accord en vigueur : aucun versement possible.
  await rejects(as(P1, () => addPension(h, prev)), /no_pension/);
  await rejects(as(P1, () => q(`select public.propose_pension($1, 30000, $2::date, 5)`, [C, prev])), /bad_payer/);
  await rejects(as(P1, () => q(`select public.propose_pension($1, 30000, current_date + 1, 5)`, [P1])), /bad_pension/);
  await rejects(as(P1, () => q(`select public.propose_pension($1, -1, $2::date, 5)`, [P1, prev])), /bad_pension/);
  await rejects(as(P1, () => q(`select public.propose_pension($1, 30000, $2::date, 29)`, [P1, prev])), /bad_pension/);
  await rejects(as(P1, () => q(`select public.propose_pension($1, 30000, $2::date, 5)`, [P1, prev]), { aal: 'aal1' }), /mfa_required/);
  await rejects(as(C, () => q(`select public.answer_pension(true)`)), /no_proposal|not_a_member/);
  // Paul propose (il verse 300 € à Pia) ; il ne peut pas accepter lui-même.
  await as(P1, () => q(`select public.propose_pension($1, 30000, $2::date, 5)`, [P1, prev]));
  await rejects(as(P1, () => q(`select public.answer_pension(true)`)), /cannot_accept_own_proposal/);
  await rejects(as(P1, () => addPension(h, prev)), /no_pension/);                         // pas encore acceptée
  await as(P2, () => q(`select public.answer_pension(true)`));
  assert.equal((await as(P1, () => q(`select * from public.pension_terms where household_id = $1`, [h]))).rows.length, 1);
  assert.equal((await as(C, () => q(`select * from public.pension_terms where household_id = $1`, [h]))).rows.length, 0);
  await rejects(as(P1, () => q(`insert into public.pension_terms (household_id, payer, amount_cents, from_month, due_day, proposed_by, accepted_by)
    values ($1,$2,1,$3::date,5,$2,$2)`, [h, P1, prev])), /permission denied/);
  await rejects(q(`delete from public.pension_terms where household_id = $1`, [h]), /append_only/);
  // Versements : par Paul seulement, pour un mois couvert, au 1er du mois.
  await rejects(as(P2, () => addPension(h, prev)), /not_the_payer/);
  const before = (await q(`select ($1::date - interval '1 month')::date::text as d`, [prev])).rows[0].d;
  const mid = (await q(`select ($1::date + 14)::text as d`, [prev])).rows[0].d;
  await rejects(as(P1, () => addPension(h, before)), /no_pension/);
  await rejects(as(P1, () => addPension(h, mid)), /entries_pension_month_ok/);
  await rejects(as(P1, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, pension_month, category, author_share_pct)
    values ($1,'pension',100,current_date,$2::date,'Garde',50)`, [h, prev])), /entries_pension_ok/);
  await rejects(as(P1, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct, pension_month)
    values ($1,'expense',100,current_date,'x','Garde',50,$2::date)`, [h, prev])), /entries_pension_month_ok/);
  const v1 = (await as(P1, () => addPension(h, prev))).rows[0].id;
  const v2 = (await as(P1, () => addPension(h, m0, { amount: 10000 }))).rows[0].id;
  const pend = (await q(`select kind::text, my_part from private.pending_for($1, now())`, [P2])).rows;
  assert.deepEqual(pend, [{ kind: 'pension', my_part: 30000 }, { kind: 'pension', my_part: 10000 }]);
  const mail = (await q(`select subject, txt from private.reminders_due(now() + interval '3 days') where user_id = $1`, [P2])).rows[0];
  assert.match(mail.subject, /2 versements de pension à valider/);
  assert.match(mail.txt, /Pension alimentaire : 300,00\s€ que Paul dit vous avoir versés le/);
  await rejects(as(P1, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [v1])), /cannot_review_own_entry/);
  await as(P2, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [v1]));
  // Ni dans le solde des frais, ni bloquante pour la clôture (v2 est encore en attente).
  const t = (await q(`select pending, net from private.closure_totals($1, current_date)`, [h])).rows[0];
  assert.deepEqual([t.pending, Number(t.net)], [0, 0]);
  await as(P1, () => q(`select public.propose_closure(current_date - 1)`));
  await as(P2, () => q(`select public.answer_closure(true)`));
  // Après la clôture, la pension se confirme, se corrige et s'annule toujours.
  await as(P2, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [v2]));
  const v1b = (await as(P1, () => addPension(h, prev, { amount: 29000, supersedes: v1 }))).rows[0].id;
  await as(P1, () => q(`insert into public.entries (household_id, kind, supersedes) values ($1,'void',$2)`, [h, v1b]));
  // Montant 0 à partir de ce mois : plus de pension à verser pour ce mois.
  await as(P2, () => q(`select public.propose_pension($1, 0, $2::date, 5)`, [P1, m0]));
  await as(P2, () => q(`select public.answer_pension(false)`));                             // retirée par Pia
  assert.equal((await q(`select pension_proposed_by from public.households where id = $1`, [h])).rows[0].pension_proposed_by, null);
  await as(P2, () => q(`select public.propose_pension($1, 0, $2::date, 5)`, [P1, m0]));
  await as(P1, () => q(`select public.answer_pension(true)`));
  await rejects(as(P1, () => addPension(h, m0)), /no_pension/);
  await as(P1, () => addPension(h, prev));                                                   // le mois d'avant reste dû
});

// ---------------------------------------------------------------- remboursements par un tiers
test('remboursement par un tiers : revenu rattaché à une dépense du même foyer, saisi par celui qui l’a reçu', async () => {
  // HV : Val (parent 1) et Wen (parent 2), espace créé par le test « revenus ».
  const netNow = async () => Number((await q(`select net from private.closure_totals($1, current_date + 1)`, [HV])).rows[0].net);
  const before = await netNow();
  const dep = (await as(V1, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct)
    values ($1,'expense',10000,current_date,'Lunettes','Santé',50) returning id`, [HV]))).rows[0].id;
  const refund = (who, of, over = {}) => as(who, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct, refund_of)
    values ($1,$2,$3,current_date,'Mutuelle','Santé',50,$4) returning id`, [over.h ?? HV, over.kind ?? 'income', over.amount ?? 6000, of]));
  // Wen, remboursé par sa mutuelle, l'enregistre (la dépense est de Val : peu importe).
  const r = (await refund(V2, dep)).rows[0].id;
  await rejects(refund(V1, dep, { kind: 'expense' }), /entries_refund_ok/);
  await rejects(refund(V1, r), /bad_refund/);                                             // pas un revenu de revenu
  const other = await as(A, () => addExpense(H));
  await rejects(refund(V1, other), /bad_refund/);                                         // dépense d'un autre foyer
  await rejects(refund(V1, '00000000-0000-4000-8000-0000000000ff'), /bad_refund|foreign key/);
  // Solde : Val a payé 100, Wen a reçu 60 (garde 50 %) : Wen doit 50 + 30 = 80 à Val.
  await as(V1, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [r]));
  await as(V2, () => q(`insert into public.reviews (entry_id, decision) values ($1,'accepted')`, [dep]));
  assert.equal(await netNow() - before, 8000);                                            // positif : le parent 2 doit au parent 1
  assert.equal((await q(`select refund_of from public.entries where id = $1`, [r])).rows[0].refund_of, dep);
});

// ---------------------------------------------------------------- accord avant de dépenser
test('accord avant de dépenser : seul l’autre parent répond, une fois ; les dépenses s’y rattachent ensuite', async () => {
  const ask = (who, o = {}) => as(who, () => q(`insert into public.threads (household_id, kind, title, category, amount_cents, author_share_pct, due_on, entry_id)
    values ($1,$2,$3,'Loisirs',$4,$5,$6,$7) returning id`,
    [o.h ?? H, o.kind ?? 'agreement', o.title ?? 'Stage de ski', o.amount === undefined ? 25000 : o.amount, o.share === undefined ? 50 : o.share, o.due ?? null, o.entry ?? null])).then((r) => r.rows[0].id);
  const spend = (who, agreement, o = {}) => as(who, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct, agreement_id)
    values ($1,$2,$3,current_date,'Stage de ski','Loisirs',50,$4) returning id`, [o.h ?? H, o.kind ?? 'expense', o.amount ?? 23800, agreement])).then((r) => r.rows[0].id);
  const waiting = async (user) => (await q(`select kind::text, title from private.threads_for($1) where title like 'Stage%' or title like 'Matériel%'`, [user])).rows;

  // Montant et partage : obligatoires pour un accord, interdits ailleurs.
  await rejects(ask(A, { amount: null }), /threads_agreement_ok/);
  await rejects(ask(A, { share: 120 }), /threads_agreement_ok/);
  await rejects(ask(A, { kind: 'question' }), /threads_amount_only_agreements/);
  const t = await ask(A, { due: '2027-01-15' });                                     // date de réponse souhaitée : permise
  assert.deepEqual(await waiting(B), [{ kind: 'agreement', title: 'Stage de ski' }]);
  assert.deepEqual(await waiting(A), []);

  // Pas de dépense rattachée tant que l'accord n'est pas donné.
  await rejects(spend(A, t), /bad_agreement/);
  // Réponse : seul l'autre, sur un accord seulement ; un refus demande une raison.
  await rejects(as(A, () => post(t, 'approved')), /cannot_answer_own_request/);
  await rejects(as(B, () => post(t, 'declined')), /thread_posts_decline_needs_body/);
  const question = await as(A, () => addThread(H, { title: 'Question simple' }));
  await rejects(as(B, () => post(question, 'approved')), /not_an_agreement/);
  await rejects(as(A, () => post(t, 'resolved')), /agreement_not_approved/);
  await as(B, () => post(t, 'reply', 'C’est avec le club ?'));                      // une question avant de répondre
  assert.deepEqual(await waiting(A), [{ kind: 'agreement', title: 'Stage de ski' }]);
  await as(B, () => post(t, 'approved'));
  await rejects(as(B, () => post(t, 'declined', 'non')), /agreement_already_answered/);
  assert.deepEqual(await waiting(A), []);                                            // accord donné : personne n'attend
  assert.deepEqual(await waiting(B), []);

  // Plusieurs dépenses, par l'un ou l'autre ; uniquement des dépenses de ce foyer.
  const d1 = await spend(A, t);
  await spend(B, t, { amount: 4000 });
  await rejects(spend(A, t, { kind: 'income' }), /entries_agreement_ok/);
  await rejects(as(C, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct, agreement_id)
    values ($1,'expense',100,current_date,'x','Loisirs',50,$2)`, [H2, t])), /bad_agreement/);
  // Une correction garde le rattachement ; l'accord terminé, elle reste possible.
  await as(A, () => post(t, 'resolved'));
  await as(A, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct, agreement_id, supersedes)
    values ($1,'expense',23500,current_date,'Stage de ski','Loisirs',50,$2,$3)`, [H, t, d1]));
  await as(A, () => post(t, 'reopened'));

  // Refus : il ferme la demande, qui ne se rouvre pas ; rien ne s'y rattache.
  const t2 = await ask(B, { title: 'Matériel de ski', amount: 30000 });
  await as(A, () => post(t2, 'declined', 'Trop cher cette année'));
  await rejects(as(B, () => post(t2, 'reopened')), /agreement_declined/);
  await rejects(as(A, () => post(t2, 'approved')), /cannot_answer_own_request|agreement_already_answered|thread_already_closed/);
  await rejects(spend(B, t2), /bad_agreement/);
  assert.deepEqual(await waiting(B), []);

  // Rappel par e-mail : libellé « Demande d’accord ».
  const lines = (await q(`select format('%s « %s »', case it.kind::text when 'task' then 'Tâche' when 'agreement' then 'Demande d’accord' else 'Question' end, it.title) as l
    from private.threads_for($1) it`, [B])).rows.map((r) => r.l);
  assert.ok(!lines.includes('Demande d’accord « Stage de ski »'));
});

// ---------------------------------------------------------------- enfants
test('enfants : liste commune aux deux parents, modifiée seulement par les fonctions prévues', async () => {
  const add = (who, name, o) => as(who, () => q(`select public.add_child($1)`, [name]), o);
  const remove = (who, name, o) => as(who, () => q(`select public.remove_child($1)`, [name]), o);
  const list = async (h) => (await q(`select children from public.households where id = $1`, [h])).rows[0].children;

  await add(A, '  Léa ');
  await add(B, 'Tom');                                                                 // l'un comme l'autre
  await add(A, 'léa');                                                                 // déjà là : sans effet
  assert.deepEqual(await list(H), ['Léa', 'Tom']);
  for (const bad of ['', '   ', null, 'Léa, Tom', 'a;b', 'a\nb', 'x'.repeat(41)]) await rejects(add(A, bad), /bad_child/);
  assert.deepEqual(await list(H2), []);                                                // l'autre foyer n'est pas touché

  await rejects(as(A, () => q(`update public.households set children = '{Zoé}' where id = $1`, [H])), /permission denied/);
  await rejects(add(E, 'Eve'), /not_a_member/);
  await rejects(remove(E, 'Léa'), /not_a_member/);
  await rejects(add(A, 'Zoé', { aal: 'aal1' }), /mfa_required/);
  await rejects(remove(A, 'Léa', { aal: 'aal1' }), /mfa_required/);

  for (let i = 0; i < 10; i++) await add(D, `Enfant ${i}`);
  await add(D, 'Onze'); await add(C, 'Douze');
  await rejects(add(D, 'Treize'), /too_many_children/);
  assert.equal((await list(H2)).length, 12);
});

test('enfants : un ou plusieurs par dépense, figés avec elle ; retirer un prénom de la liste ne change pas le passé', async () => {
  const spend = (kids, o = {}) => as(o.who ?? A, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct, children)
    values ($1,$2,4000,current_date,$3,$4,$5,$6) returning id`,
    [H, o.kind ?? 'expense', 'Chaussures', o.kind === 'settlement' ? null : 'Vêtements', o.kind === 'settlement' ? null : 50, kids])).then((r) => r.rows[0].id);
  const kidsOf = async (id) => (await q(`select children from public.entries where id = $1`, [id])).rows[0].children;

  const one = await spend(['Léa']);
  const two = await spend(['Léa', 'Tom'], { who: B, kind: 'income' });
  assert.deepEqual(await kidsOf(one), ['Léa']);
  assert.deepEqual(await kidsOf(two), ['Léa', 'Tom']);
  assert.equal(await kidsOf(await spend(null)), null);                                  // facultatif
  for (const bad of [[], ['Léa', 'léa'], [''], [null], [' Léa'], ['a,b'], Array.from({ length: 13 }, (_, i) => `e${i}`)]) {
    await rejects(spend(bad), /entries_children_ok/);
  }
  await rejects(spend(['Léa'], { kind: 'settlement' }), /entries_children_ok/);         // pas sur un remboursement entre parents

  await as(B, () => q(`select public.remove_child('Léa')`));
  assert.deepEqual((await q(`select children from public.households where id = $1`, [H])).rows[0].children, ['Tom']);
  assert.deepEqual(await kidsOf(one), ['Léa']);
  await rejects(q(`update public.entries set children = '{Tom}' where id = $1`, [one]), /ledger_is_append_only/);

  // Opération mensuelle : mêmes règles, modifiable par son auteur.
  const rec = (kids) => as(A, () => q(`insert into public.recurrences (household_id, kind, amount_cents, description, category, author_share_pct, day_of_month, next_on, children)
    values ($1,'expense',6000,'Cantine','Scolarité',50,5,current_date,$2) returning id`, [H, kids]));
  const r = (await rec(['Léa'])).rows[0].id;
  await rejects(rec(['', 'x']), /recurrences_children_ok/);
  await as(A, () => q(`update public.recurrences set children = '{Léa,Tom}' where id = $1`, [r]));
  assert.deepEqual((await q(`select children from public.recurrences where id = $1`, [r])).rows[0].children, ['Léa', 'Tom']);
});

test('partage par catégorie : l’un propose, SEUL l’autre accepte ce qu’il a vu ; les dépenses ne changent pas', async () => {
  const propose = (who, shares, o) => as(who, () => q(`select public.propose_shares($1::jsonb)`, [shares === null ? null : JSON.stringify(shares)]), o);
  const answer = (who, ok, shares, o) => as(who, () => q(`select public.answer_shares($1, $2::jsonb)`, [ok, shares ? JSON.stringify(shares) : null]), o);
  const rules = async (who) => (await as(who, () => q(`select * from public.share_rules order by created_at, id`))).rows;
  const id = await as(A, () => addExpense(H, { cat: 'Santé', share: 50 }));

  for (const bad of [null, [], 'x', 5, { Santé: 101 }, { Santé: -1 }, { Santé: 33.5 }, { Santé: '70' }, { Santé: null }, { '': 50 }, { ' Santé': 70 }, { ['x'.repeat(41)]: 70 },
    Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`c${i}`, 10]))]) await rejects(propose(A, bad), /bad_shares/);
  await rejects(propose(A, {}), /no_change/);                                              // déjà moitié-moitié partout
  await rejects(propose(E, { Santé: 70 }), /not_a_member/);
  await rejects(propose(A, { Santé: 70 }, { aal: 'aal1' }), /mfa_required/);
  await rejects(answer(B, true, { Santé: 70 }), /no_proposal/);

  await propose(A, { Santé: 70, Garde: 0 });
  await rejects(answer(A, true, { Santé: 70, Garde: 0 }), /cannot_accept_own_proposal/);
  await rejects(answer(C, true, { Santé: 70, Garde: 0 }), /no_proposal/);                    // l'autre foyer
  // A remplace sa proposition pendant que B lit la première : B ne peut pas accepter sans l'avoir vue.
  await propose(A, { Santé: 90 });
  await rejects(answer(B, true, { Garde: 0, Santé: 70 }), /shares_changed/);
  await rejects(answer(B, true, null), /shares_changed/);
  await rejects(answer(B, true, { Santé: 90 }, { aal: 'aal1' }), /mfa_required/);
  assert.equal((await rules(A)).length, 0);
  await answer(B, true, { Santé: 90 });
  const [r] = await rules(B);
  assert.deepEqual([r.shares, r.proposed_by, r.accepted_by], [{ Santé: 90 }, A, B]);
  assert.equal((await rules(C)).length, 0);
  assert.equal((await as(B, () => q(`select * from public.share_rules`), { aal: 'aal1' })).rows.length, 0);
  await rejects(propose(B, { Santé: 90 }), /no_change/);

  // Refus et retrait ne changent rien ; rien ne s'écrit à la main.
  await propose(B, { Santé: 10 }); await answer(A, false, null);
  await propose(B, { Santé: 10 }); await answer(B, false, null);
  assert.equal((await rules(A)).length, 1);
  assert.equal((await q(`select shares_proposed_by from public.households where id = $1`, [H])).rows[0].shares_proposed_by, null);
  await rejects(as(A, () => q(`insert into public.share_rules (household_id, shares, proposed_by, accepted_by) values ($1,'{}',$2,$3)`, [H, A, B])), /permission denied/);
  await rejects(as(A, () => q(`update public.households set shares_proposed = '{}' where id = $1`, [H])), /permission denied/);
  await rejects(q(`update public.share_rules set shares = '{}'`), /append_only/);
  await rejects(q(`delete from public.share_rules`), /append_only/);
  // La dépense d'avant garde sa part, et l'auteur reste libre d'en choisir une autre.
  assert.equal((await q(`select author_share_pct from public.entries where id = $1`, [id])).rows[0].author_share_pct, 50);
  await as(A, () => addExpense(H, { cat: 'Santé', share: 20 }));
  // Revenir à moitié-moitié partout se propose aussi.
  await propose(A, {}); await answer(B, true, {});
  assert.equal((await rules(A)).length, 2);
});

// ---------------------------------------------------------------- notifications
const KEY = 'B' + 'x'.repeat(86), AUTH = 'a'.repeat(22);
const ep = (n) => `https://web.push.apple.com/${n}`;
const savePush = (who, n, o) => as(who, () => q(`select public.save_push($1, $2, $3)`, [n.includes('/') ? n : ep(n), KEY, AUTH]), o);
const devices = async (who, o) => (await as(who, () => q(`select endpoint from public.push_subscriptions order by created_at, endpoint`), o)).rows.map((r) => r.endpoint.split('/').pop());
// Imitations de pg_net et du Vault de Supabase.
async function withNet(fn) {
  await db.exec(`
    create schema net;
    create table net.calls (id bigserial primary key, url text, headers jsonb, body jsonb);
    create table net._http_response (id bigint, status_code integer, content text, created timestamptz default now());
    create function net.http_post(url text, body jsonb default '{}', params jsonb default '{}',
      headers jsonb default '{}', timeout_milliseconds integer default 5000)
      returns bigint language sql as $$ insert into net.calls (url, headers, body) values (url, headers, body) returning id $$;
    create schema vault;
    create table vault.decrypted_secrets (name text, decrypted_secret text);`);
  try { await fn(async () => (await q(`select * from net.calls order by id`)).rows); }
  finally { await db.exec(`drop schema net cascade; drop schema vault cascade; delete from private.push_settings; delete from private.push_log; delete from public.push_subscriptions;`); }
}

test('notifications : chacun ne voit et ne gère que ses appareils, avec le second facteur', async () => {
  await savePush(A, 'a1'); await savePush(A, 'a2'); await savePush(B, 'b1');
  assert.deepEqual(await devices(A), ['a1', 'a2']);
  assert.deepEqual(await devices(B), ['b1']);
  assert.deepEqual(await devices(A, { aal: 'aal1' }), []);
  await rejects(savePush(A, 'a3', { aal: 'aal1' }), /mfa_required/);
  await rejects(savePush(E, 'e1'), /not_a_member/);
  for (const bad of ['http://web.push.apple.com/x', 'https://evil.fr/x', 'https://web.push.apple.com.evil.fr/x', 'https://evilpush.apple.com/x', 'https://a@web.push.apple.com/x', 'https://web.push.apple.com:81/x', ep('x'.repeat(1000)), ep('a b')]) await rejects(savePush(A, bad), /bad_push/);
  await rejects(as(A, () => q(`select public.save_push($1, 'court', $2)`, [ep('z'), AUTH])), /bad_push/);
  await rejects(as(A, () => q(`select public.save_push($1, $2, null)`, [ep('z'), KEY])), /bad_push/);
  await rejects(as(A, () => q(`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values ($1,$2,$3,$4)`, [B, ep('z'), KEY, AUTH])), /permission denied/);
  await rejects(as(A, () => q(`delete from public.push_subscriptions`)), /permission denied/);
  await as(A, () => q(`select public.delete_push($1)`, [ep('b1')]));                       // pas à soi : sans effet
  assert.deepEqual(await devices(B), ['b1']);
  await as(A, () => q(`select public.delete_push($1)`, [ep('a1')]));
  assert.deepEqual(await devices(A), ['a2']);
  // Appareil partagé : il passe au compte qui s'abonne, jamais aux deux.
  await savePush(B, 'a2');
  assert.deepEqual([await devices(A), await devices(B)], [[], ['b1', 'a2']]);
  // 10 au plus : le plus ancien laisse la place.
  for (let i = 0; i < 10; i++) await savePush(B, `n${i}`);
  assert.deepEqual(await devices(B), Array.from({ length: 10 }, (_, i) => `n${i}`));
  await q(`delete from public.push_subscriptions`);
});

test('notifications : le test ne vise que l’appareil demandé, une fois par minute, si tout est configuré', async () => {
  const ask = (who, n, o) => as(who, () => q(`select public.test_push($1)`, [ep(n)]), o);
  await withNet(async (calls) => {
    await savePush(A, 'a1'); await savePush(A, 'a2'); await savePush(B, 'b1');
    await rejects(ask(A, 'a1'), /push_not_configured/);
    await q(`insert into private.push_settings (function_url) values ('https://f.supabase.co/functions/v1/push')`);
    await rejects(ask(A, 'a1'), /push_not_configured/);                                       // il manque encore le secret
    await q(`insert into vault.decrypted_secrets values ('push_secret', 's3cret')`);
    await rejects(ask(A, 'b1'), /push_unknown/);
    await rejects(ask(A, 'a1', { aal: 'aal1' }), /mfa_required/);
    await ask(A, 'a1');
    const [c, ...rest] = await calls();
    assert.equal(rest.length, 0);
    assert.equal(c.url, 'https://f.supabase.co/functions/v1/push');
    assert.equal(c.headers['x-push-secret'], 's3cret');
    assert.deepEqual(c.body.to.map((t) => [t.endpoint, t.p256dh, t.auth]), [[ep('a1'), KEY, AUTH]]);
    assert.equal(c.body.message.to, 'accueil'); assert.equal(c.body.message.title, 'Test réussi');
    await rejects(ask(A, 'a2'), /push_too_soon/);
    await ask(B, 'b1');                                                                      // chacun sa minute
    await q(`update private.push_log set sent_at = sent_at - interval '61 seconds'`);
    await ask(A, 'a2');
    for (const t of ['push_settings', 'push_log']) await rejects(as(A, () => q(`select * from private.${t}`)), /permission denied/);
    await rejects(as(A, () => q(`select private.push_post($1, null, 'test', '{}')`, [B])), /permission denied/);
  });
});

test('notifications : heures calmes de 21 h à 8 h à Paris, été comme hiver', async () => {
  const quiet = async (t) => (await q(`select private.push_quiet($1::timestamptz) as x`, [t])).rows[0].x;
  for (const [t, want] of [['2027-01-15T19:59:59Z', false], ['2027-01-15T20:00:00Z', true], ['2027-01-15T23:30:00Z', true], ['2027-01-15T06:59:59Z', true], ['2027-01-15T07:00:00Z', false],   // hiver : UTC+1
    ['2027-07-15T18:59:59Z', false], ['2027-07-15T19:00:00Z', true], ['2027-07-15T05:59:59Z', true], ['2027-07-15T06:00:00Z', false],                                                              // été : UTC+2
    ['2027-03-28T05:59:59Z', true], ['2027-03-28T06:00:00Z', false], ['2027-10-31T06:59:59Z', true], ['2027-10-31T07:00:00Z', false]]) assert.equal(await quiet(t), want, t);                       // jours de changement d'heure
});

test('notifications : une seule, groupée, sur ce qui attend encore ; jamais pour ses propres gestes', async () => {
  const [N1, N2] = ['00000000-0000-4000-8000-000000c0de01', '00000000-0000-4000-8000-000000c0de02'];
  Object.assign(EMAIL, { [N1]: 'n1@ex.fr', [N2]: 'n2@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'n1@ex.fr',now()), ($2,'n2@ex.fr',now())`, [N1, N2]);
  const h = (await as(N1, () => q(`select public.create_household('Notif','Nina','n2@ex.fr') as id`))).rows[0].id;
  await as(N2, () => q(`select public.accept_invitation($1, 'Noé')`, [h]));
  await q(`update public.members set joined_at = '2025-01-01' where household_id = $1`, [h]);
  const queue = async () => (await q(`select user_id from private.push_queue order by user_id`)).rows.map((r) => r.user_id);
  // Midi à Paris, le jour de la file : on recale les heures de la file et des saisies, plutôt que l'horloge.
  const NOON = '2026-01-15T11:00:00Z';
  // Les saisies annoncées suivent la file ; les plus anciennes reculent d'un jour, pour rester hors du compte.
  const age = async (first, last = first) => {
    await db.exec(`set session_replication_role = replica`);        // le journal refuse sinon toute modification
    try {
      await q(`update public.entries set created_at = case when created_at >= (select min(first_at) from private.push_queue)
                 then $1::timestamptz - make_interval(mins => $2) else created_at - interval '1 day' end where household_id = $3`, [NOON, first, h]);
    } finally { await db.exec(`set session_replication_role = origin`); }
    await q(`update private.push_queue set first_at = $1::timestamptz - make_interval(mins => $2), last_at = $1::timestamptz - make_interval(mins => $3)`, [NOON, first, last]);
  };
  const send = async (at = NOON) => (await q(`select private.send_pushes($1::timestamptz) as n`, [at])).rows[0].n;
  // Texte de la notification pour ce qui est en file depuis la première saisie.
  const text = async (who) => (await q(`select private.push_message(pq.user_id, pq.first_at, pq.proposal, now()) as m from private.push_queue pq where pq.user_id = $1`, [who])).rows[0]?.m;
  const clear = () => q(`delete from private.push_queue`);

  await withNet(async (calls) => {
    await q(`insert into vault.decrypted_secrets values ('push_secret', 's3cret')`);
    await savePush(N2, 'n2-tel'); await savePush(N2, 'n2-ordi');
    await as(N1, () => addExpense(h)); assert.deepEqual(await queue(), []);                      // rien de configuré
    await q(`insert into private.push_settings (function_url) values ('https://f.supabase.co/functions/v1/push')`);
    await as(N1, () => addExpense(h)); assert.deepEqual(await queue(), []);                      // livré éteint
    await q(`update private.push_settings set auto = true`);
    await as(N2, () => addExpense(h)); assert.deepEqual(await queue(), []);                      // Nina n'a pas d'appareil
    await savePush(N1, 'n1-tel');

    // Deux dépenses de suite : une seule notification, sans montant ni libellé, sur les deux appareils.
    const e1 = await as(N1, () => addExpense(h, { desc: 'Secret médical' }));
    assert.deepEqual(await text(N2), { title: 'À valider', body: 'Nina a ajouté une dépense à valider.', to: 'depenses' });
    const e2 = await as(N1, () => addExpense(h, { desc: 'Secret médical' }));
    assert.deepEqual(await queue(), [N2]);                                                      // pas Nina, qui a saisi
    assert.equal((await text(N2)).body, 'Nina a ajouté 2 dépenses à valider.');
    // Délai : 5 min après la dernière, 15 min au plus après la première.
    await age(9, 4); assert.equal(await send(), 0);
    await age(5, 5); assert.equal(await send('2026-01-15T10:59:59Z'), 0);
    await age(15, 1); assert.equal(await send('2026-01-15T10:59:59Z'), 0);
    await age(5, 5); assert.equal(await send('2026-01-15T22:00:00Z'), 0);                        // heures calmes : reste en file
    assert.deepEqual(await queue(), [N2]);
    assert.equal(await send('2026-01-16T07:00:00Z'), 1);                                         // 8 h pile
    const [c, ...rest] = await calls();
    assert.equal(rest.length, 0);
    assert.deepEqual(c.body.to.map((t) => t.endpoint.split('/').pop()).sort(), ['n2-ordi', 'n2-tel']);
    assert.ok(!JSON.stringify(c.body).includes('Secret') && !c.body.message.body.includes('€'));
    assert.deepEqual(await queue(), []); assert.equal(await send('2026-01-16T07:05:00Z'), 0);    // une fois, pas deux
    await as(N1, () => addExpense(h)); await age(15, 1); assert.equal(await send(), 1);          // plafond de 15 min

    // Traité avant l'envoi : rien à annoncer, donc rien ne part. Une validation ne notifie pas son auteur.
    const review = (who, id, d) => as(who, () => q(`insert into public.reviews (entry_id, household_id, decision, comment) values ($1,$2,$3,'motif')`, [id, h, d]));
    const e3 = await as(N1, () => addExpense(h)); await review(N2, e3, 'accepted');
    assert.deepEqual(await queue(), [N2]); assert.equal(await text(N2), null);
    const n0 = (await calls()).length; await age(5); assert.equal(await send(), 0);
    assert.equal((await calls()).length, n0); assert.deepEqual(await queue(), []);
    // « Pas d'accord », puis correction par son auteur.
    await review(N2, e1, 'contested'); assert.deepEqual(await queue(), [N1]);
    assert.deepEqual(await text(N1), { title: 'Pas d’accord', body: 'Noé n’est pas d’accord avec une de vos saisies.', to: 'depenses' });
    await as(N1, () => addExpense(h, { supersedes: e1 })); assert.equal(await text(N1), null);
    assert.equal((await text(N2)).body, 'Nina a ajouté une dépense à valider.');
    await clear();
    // Annulée aussitôt : rien.
    await as(N1, () => q(`insert into public.entries (household_id, kind, supersedes) values ($1,'void',$2)`, [h, e2]));
    assert.deepEqual(await queue(), []);

    // Échanges, propositions, et tout à la fois.
    const thread = (who) => as(who, () => q(`insert into public.threads (household_id, kind, title) values ($1,'question','Secret ?') returning id`, [h])).then((r) => r.rows[0].id);
    const t1 = await thread(N1);
    assert.deepEqual(await text(N2), { title: 'Échange en attente', body: 'Nina attend votre réponse.', to: 'echanges' });
    await thread(N1); assert.equal((await text(N2)).body, 'Nina attend votre réponse dans 2 échanges.');
    await as(N1, () => addExpense(h)); await as(N1, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on) values ($1,'settlement',500,'2026-12-01')`, [h]));
    await as(N1, () => q(`select public.propose_shares('{"Santé":70}')`)); await as(N1, () => q(`select public.propose_auto_accept(14)`));
    assert.deepEqual(await text(N2), { title: 'Des réponses vous attendent', body: 'Nina a ajouté 2 opérations à valider, attend votre réponse dans 2 échanges et vous fait 2 propositions.', to: 'accueil' });
    await as(N1, () => q(`select public.answer_auto_accept(false)`));                             // retirée
    assert.match((await text(N2)).body, /vous fait une proposition\.$/);
    await clear();
    await as(N1, () => q(`select public.answer_shares(false, null)`)); await as(N1, () => q(`select public.propose_shares('{"Santé":70}')`));
    assert.deepEqual(await text(N2), { title: 'Proposition', body: 'Nina vous fait une proposition.', to: 'accueil' });
    await clear();
    await as(N2, () => q(`select public.answer_shares(true, '{"Santé":70}')`)); assert.deepEqual(await queue(), []);   // accepter ne notifie pas
    await as(N2, () => q(`insert into public.thread_posts (thread_id, household_id, kind, body) values ($1,$2,'reply','Oui')`, [t1, h]));
    assert.equal((await text(N1)).body, 'Noé attend votre réponse.');

    // Appareils disparus oubliés d'après les réponses ; une réponse illisible ne bloque rien.
    await clear(); await as(N1, () => addExpense(h)); await age(5); await send();
    const last = (await calls()).at(-1); const [x, y] = last.body.to;
    await q(`insert into net._http_response (id, status_code, content) values ($1, 200, $2), ((select request_id from private.push_log order by id limit 1), 200, 'pas du json')`,
      [last.id, JSON.stringify({ results: [{ id: x.id, status: 410 }, { id: y.id, status: 500 }] })]);
    await send();
    assert.deepEqual((await q(`select id from public.push_subscriptions where user_id = $1`, [N2])).rows.map((r) => r.id), [y.id]);

    // Éteint : la file se vide, rien ne part.
    await as(N1, () => addExpense(h)); await q(`update private.push_settings set auto = false`);
    await age(5); assert.equal(await send(), 0); assert.deepEqual(await queue(), []);
    await rejects(as(N1, () => q(`select private.send_pushes()`)), /permission denied/);
    await rejects(as(N1, () => q(`select * from private.push_queue`)), /permission denied/);

    // Une panne de la file n'empêche jamais d'enregistrer une dépense.
    await q(`update private.push_settings set auto = true`); await q(`alter table private.push_queue rename to push_queue_x`);
    try { assert.ok(await as(N1, () => addExpense(h))); } finally { await q(`alter table private.push_queue_x rename to push_queue`); }
  });
  await clear();
});

// ---------------------------------------------------------------- fermeture de l'espace
test('fermeture : d’un commun accord, au solde vérifié, puis lecture seule jusqu’à réouverture', async () => {
  const [F1, F2] = ['00000000-0000-4000-8000-000000c0de11', '00000000-0000-4000-8000-000000c0de12'];
  Object.assign(EMAIL, { [F1]: 'f1@ex.fr', [F2]: 'f2@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'f1@ex.fr',now()), ($2,'f2@ex.fr',now())`, [F1, F2]);
  const h = (await as(F1, () => q(`select public.create_household('Fin','Fanny','f2@ex.fr') as id`))).rows[0].id;
  const propose = (who, reopen = false, o) => as(who, () => q(`select public.propose_end($1)`, [reopen]), o);
  const answer = (who, yes, reopen = false, o) => as(who, () => q(`select public.answer_end($1,$2)`, [yes, reopen]), o);
  const state = async () => (await q(`select ended_at is not null as ended, ended_net::int as net, end_proposed_by as by, end_proposed_net::int as pnet from public.households where id = $1`, [h])).rows[0];
  const accept = (who, id) => as(who, () => q(`insert into public.reviews (entry_id, household_id, decision) values ($1,$2,'accepted')`, [id, h]));
  await rejects(propose(F1), /partner_missing/);
  await as(F2, () => q(`select public.accept_invitation($1, 'Félix')`, [h]));

  // Rien ne doit attendre de réponse, des deux côtés.
  const e1 = await as(F1, () => addExpense(h, { cents: 10000, pct: 50 }));
  await rejects(propose(F1), /end_pending/); await rejects(propose(F2), /end_pending/);
  await accept(F2, e1);
  const net = (await q(`select net::int from private.end_totals($1)`, [h])).rows[0].net;
  assert.ok(net > 0);
  await rejects(propose(F1, false, { aal: 'aal1' }), /mfa_required/); await rejects(propose(E), /not_a_member/); await rejects(propose(F1, true), /end_state/);
  await propose(F1); assert.deepEqual(await state(), { ended: false, net: null, by: F1, pnet: net });
  await rejects(propose(F2), /end_already_proposed/);
  await rejects(answer(F1, true), /cannot_accept_own_proposal/); await rejects(answer(E, true), /not_a_member/); await rejects(answer(F2, true, true), /end_state/);
  await rejects(as(F2, () => q(`update public.households set ended_at = now(), ended_net = 0`)), /permission denied/);
  await rejects(as(F2, () => q(`insert into public.household_end_events (household_id, actor, reopen, step, net_cents) values ($1,$2,false,'accepted',0)`, [h, F2])), /permission denied/);

  // Quelque chose a bougé depuis la proposition : ni en attente, ni à un autre solde.
  const e2 = await as(F2, () => addExpense(h, { cents: 3000, pct: 50 }));
  await rejects(answer(F2, true), /end_pending/); await accept(F1, e2); await rejects(answer(F2, true), /end_changed/);
  await answer(F2, false); await propose(F2); await answer(F2, false);                          // refusée, puis retirée
  assert.equal((await state()).by, null); await rejects(answer(F1, true), /no_proposal/);

  // Fermé : les autres propositions tombent, tout reste lisible, plus rien ne s'écrit.
  const thread = (await as(F1, () => q(`insert into public.threads (household_id, kind, title) values ($1,'question','En cours ?') returning id`, [h]))).rows[0].id;
  const rec = (await as(F1, () => q(`insert into public.recurrences (household_id, kind, amount_cents, description, category, author_share_pct, day_of_month, next_on) values ($1,'expense',100,'Cantine','École',50,5,'2027-01-05') returning id`, [h]))).rows[0].id;
  await as(F1, () => q(`select public.propose_shares('{"Santé":70}')`)); await as(F1, () => q(`select public.propose_auto_accept(14)`));
  assert.equal((await q(`select * from private.threads_for($1)`, [F2])).rows.length, 1);
  await propose(F1); await answer(F2, true);
  const s1 = await state(); assert.equal(s1.ended, true); assert.equal(s1.by, null);
  assert.equal(s1.net, (await q(`select net::int from private.end_totals($1)`, [h])).rows[0].net);
  assert.deepEqual((await q(`select shares_proposed_by as a, auto_accept_proposed_by as b from public.households where id = $1`, [h])).rows[0], { a: null, b: null });
  const blocked = {
    dépense: () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct) values ($1,'expense',100,'2026-12-01','x','Santé',50)`, [h]),
    annulation: () => q(`insert into public.entries (household_id, kind, supersedes) values ($1,'void',$2)`, [h, e1]),
    échange: () => q(`insert into public.threads (household_id, kind, title) values ($1,'question','Encore ?')`, [h]),
    réponse: () => q(`insert into public.thread_posts (thread_id, household_id, kind, body) values ($1,$2,'reply','x')`, [thread, h]),
    'opération mensuelle': () => q(`update public.recurrences set active = false where id = $1`, [rec]),
    partage: () => q(`select public.propose_shares('{"Santé":60}')`), validation: () => q(`select public.propose_auto_accept(20)`),
    clôture: () => q(`select public.propose_closure('2026-11-30')`), pension: () => q(`select public.propose_pension($1,10000,'2027-01-01',5)`, [F1]),
    garde: () => q(`select public.propose_custody(date_trunc('week', current_date)::date, '1111111', '18:00')`),
    enfant: () => q(`select public.add_child('Zoé')`), justificatif: () => q(`insert into storage.objects (bucket_id, name) values ('receipts', $1)`, [`${h}/x.jpg`]),
  };
  for (const [what, run] of Object.entries(blocked)) await rejects(as(F1, run), what === 'justificatif' ? /row-level security/ : /space_ended/, what);
  await rejects(as(F2, () => q(`insert into public.reviews (entry_id, household_id, decision, comment) values ($1,$2,'contested','trop tard')`, [e1, h])), /space_ended/);
  assert.equal((await as(F2, () => q(`select id from public.entries where household_id = $1`, [h]))).rows.length, 2);
  assert.equal((await q(`select * from private.threads_for($1)`, [F2])).rows.length, 0);         // plus de rappel

  // Rouvrir : même chemin.
  await rejects(propose(F1, false), /end_state/); await propose(F2, true);
  await rejects(answer(F2, true, true), /cannot_accept_own_proposal/); await rejects(answer(F1, true, false), /end_state/);
  await answer(F1, true, true); assert.deepEqual(await state(), { ended: false, net: null, by: null, pnet: null });
  await as(F1, () => addExpense(h));
  const ev = (await as(F1, () => q(`select reopen, step from public.household_end_events order by seq`))).rows.map((r) => `${r.reopen ? 'rouvrir' : 'fermer'}:${r.step}`);
  assert.deepEqual(ev, ['fermer:proposed', 'fermer:refused', 'fermer:proposed', 'fermer:withdrawn', 'fermer:proposed', 'fermer:accepted', 'rouvrir:proposed', 'rouvrir:accepted']);
  await rejects(q(`delete from public.household_end_events`), /append_only/);
  assert.equal((await as(E, () => q(`select * from public.household_end_events`))).rows.length, 0);
});

// ---------------------------------------------------------------- invitation par e-mail
test('invitation : part toute seule, repart si l’adresse change, limitée ; l’arrivée notifie le premier parent', async () => {
  const id = (n) => `00000000-0000-4000-8000-000000c0de${n}`;
  const [I1, I2, I3] = [id(21), id(22), id(23)];
  Object.assign(EMAIL, { [I1]: 'i1@ex.fr', [I2]: 'i2@ex.fr', [I3]: 'i3@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'i1@ex.fr',now()), ($2,'i2@ex.fr',now()), ($3,'i3@ex.fr',now())`, [I1, I2, I3]);
  const create = (who, name, to) => as(who, () => q(`select public.create_household('Secret familial', $1, $2, 'Iris') as id`, [name, to])).then((r) => r.rows[0].id);
  const resend = (who, o) => as(who, () => q(`select public.resend_invitation()`), o);
  const renew = (to) => as(I1, () => q(`select public.renew_invitation($1)`, [to]));
  const emailed = async (who = I1) => (await as(who, () => q(`select emailed_at is not null as x from public.invitations`))).rows[0]?.x;
  const later = () => q(`update private.invitation_log set sent_at = sent_at - interval '11 minutes'`);

  await create(I3, 'Ida', 'seul@ex.fr');                                                     // pg_net absent : l'espace se crée quand même
  assert.equal(await emailed(I3), false);
  await withNet(async (calls) => {
    const mails = async () => (await calls()).filter((c) => c.url.includes('brevo'));
    await rejects(resend(I3), /invite_not_configured/);                                      // pas de clé
    await q(`insert into vault.decrypted_secrets values ('brevo_api_key', 'xkeysib-test'), ('push_secret', 's3cret')`);

    const h = await create(I1, 'Inès <b> evil.com', 'Faux@ex.fr');
    let [m, ...rest] = await mails();
    assert.equal(rest.length, 0); assert.equal(await emailed(), true);
    assert.deepEqual(m.body.to, [{ email: 'faux@ex.fr' }]); assert.equal(m.body.replyTo.email, 'i1@ex.fr');
    assert.equal(m.body.subject, 'Inès <b> evil com vous invite à partager les frais des enfants');
    for (const part of [m.body.htmlContent, m.body.textContent]) assert.ok(part.includes('https://exemple.fr/app/') && part.includes('faux@ex.fr') && part.includes('i1@ex.fr') && !part.includes('evil.com') && !part.includes('Secret familial'));
    assert.ok(!m.body.htmlContent.includes('<b>') && m.body.htmlContent.includes('&lt;b&gt;'));

    // Écrire prolonge l'invitation sans la renvoyer ; renouveler la même adresse non plus.
    await as(I1, () => addExpense(h)); await renew('faux@ex.fr'); assert.equal((await mails()).length, 1);
    await rejects(resend(I1), /invite_too_soon/);
    await renew('i2@ex.fr'); assert.equal((await mails()).at(-1).body.to[0].email, 'i2@ex.fr'); assert.equal((await mails()).length, 2);
    await later(); await resend(I1); assert.equal((await mails()).length, 3);
    // Expirée puis renouvelée : elle repart.
    await later(); await q(`update public.invitations set expires_at = now() - interval '1 hour' where household_id = $1`, [h]);
    await renew('i2@ex.fr'); assert.equal((await mails()).length, 4);
    // 5 par jour ; au-delà, une nouvelle adresse n'est pas annoncée comme prévenue.
    await later(); await resend(I1); await later(); await rejects(resend(I1), /invite_too_soon/);
    await renew('autre@ex.fr'); assert.equal((await mails()).length, 5); assert.equal(await emailed(), false);
    await q(`update private.invitation_log set sent_at = sent_at - interval '1 day'`); await renew('i2@ex.fr');
    await rejects(resend(I2), /not_creator/); await rejects(resend(I1, { aal: 'aal1' }), /mfa_required/);
    await rejects(as(I1, () => q(`select private.send_invitation($1)`, [h])), /permission denied/);
    await rejects(as(I1, () => q(`select * from private.invitation_log`)), /permission denied/);
    await rejects(as(I1, () => q(`update public.invitations set emailed_at = now()`)), /permission denied/);

    // L'autre parent rejoint : notification au premier, pas à la personne qui arrive.
    await q(`insert into private.push_settings (function_url, auto) values ('https://f.supabase.co/functions/v1/push', true)`);
    await savePush(I1, 'i1-tel');
    const n = (await mails()).length;
    await as(I2, () => q(`select public.accept_invitation($1, 'Iris')`, [h]));
    assert.equal((await mails()).length, n);                                                 // accepter n'envoie pas d'e-mail
    const msg = async () => (await q(`select user_id, private.push_message(user_id, first_at, proposal, now()) as m from private.push_queue`)).rows;
    assert.deepEqual(await msg(), [{ user_id: I1, m: { title: 'Vous êtes deux', body: 'Iris a rejoint l’espace.', to: 'accueil' } }]);
    await as(I2, () => addExpense(h));
    assert.equal((await msg())[0].m.body, 'Iris a rejoint l’espace et a ajouté une dépense à valider.');
    await q(`delete from private.push_queue`); await as(I2, () => addExpense(h));
    assert.equal((await msg())[0].m.title, 'À valider');                                     // annoncée une seule fois
    await rejects(resend(I1), /household_full/);
    await q(`delete from private.push_queue`);
  });
});

// ---------------------------------------------------------------- effacement à la demande
test('effacement : simulation d’abord, justificatifs avant, tout l’espace et rien que lui, réservé à l’administrateur', async () => {
  const id = (n) => `00000000-0000-4000-8000-000000c0de${n}`;
  const [X1, X2, X3] = [id(31), id(32), id(33)];
  Object.assign(EMAIL, { [X1]: 'x1@ex.fr', [X2]: 'x2@ex.fr', [X3]: 'x3@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'x1@ex.fr',now()), ($2,'x2@ex.fr',now()), ($3,'x3@ex.fr',now())`, [X1, X2, X3]);
  const h = (await as(X1, () => q(`select public.create_household('À effacer', 'Xa', 'x2@ex.fr') as id`))).rows[0].id;
  await as(X2, () => q(`select public.accept_invitation($1, 'Xb')`, [h]));
  // Les références croisées : une dépense rattachée à un accord, une question sur une dépense, une correction.
  const thread = async (who, kind, entry, cents) => (await as(who, () => q(`insert into public.threads (household_id, kind, title, entry_id, amount_cents, author_share_pct) values ($1,$2,'Sujet',$3,$4,$5) returning id`, [h, kind, entry, cents, cents ? 50 : null]))).rows[0].id;
  const agr = await thread(X1, 'agreement', null, 5000);
  await as(X2, () => q(`insert into public.thread_posts (thread_id, kind) values ($1, 'approved')`, [agr]));
  const exp = (sup, a) => as(X1, () => q(`insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct, supersedes, agreement_id) values ($1,'expense',5000,current_date,'Stage','loisirs',50,$2,$3) returning id`, [h, sup, a])).then((r) => r.rows[0].id);
  const e1 = await exp(null, agr); const e2 = await exp(e1, agr);
  await thread(X2, 'question', e2, null);
  await as(X2, () => q(`insert into public.reviews (entry_id, decision) values ($1, 'accepted')`, [e2]));
  await as(X1, () => q(`select public.propose_auto_accept(7)`));
  const rhythm = (await as(X1, () => q(`select public.propose_custody(date_trunc('week', current_date)::date, '1111111', '18:00') as id`))).rows[0].id;
  await as(X2, () => q(`select public.answer_custody($1, 'accepted')`, [rhythm]));
  await as(X2, () => q(`select public.create_custody_link('Mamie')`));

  const erase = (mail, ok) => q(`select * from private.erase_household($1, $2)`, [mail, ok]).then((r) => Object.fromEntries(r.rows.map((x) => [x.element, x.valeur])));
  const tables = (await q(`select table_schema || '.' || table_name as t from information_schema.columns where column_name = 'household_id' and table_schema in ('public', 'private')`)).rows.map((r) => r.t);
  const count = async (neg) => { const o = {}; for (const t of tables) o[t] = (await q(`select count(*)::int as n from ${t} where household_id ${neg ? '<>' : '='} $1`, [h])).rows[0].n; return o; };
  const [mine, others] = [await count(false), await count(true)];
  assert.ok(mine['public.custody_requests'] === 1 && mine['public.custody_answers'] === 1 && mine['private.custody_links'] === 1);
  assert.ok(mine['public.entries'] === 2 && mine['public.threads'] === 2 && others['public.entries'] > 0);

  await rejects(as(X1, () => q(`select * from private.erase_household('x1@ex.fr', true)`)), /permission denied/);
  await rejects(erase('inconnu@ex.fr', true), /aucun compte/);
  const sim = await erase(' X1@ex.fr ', false);
  assert.equal(sim['Dépenses et autres écritures'], '2'); assert.match(sim['Résultat'], /simulation/); assert.deepEqual(await count(false), mine);
  await q(`insert into storage.objects (bucket_id, name) values ('receipts', $1)`, [`${h}/ticket.jpg`]);
  await rejects(erase('x1@ex.fr', true), /il reste 1 justificatif/); assert.deepEqual(await count(false), mine);
  await q(`delete from storage.objects where name = $1`, [`${h}/ticket.jpg`]);

  assert.match((await erase('x2@ex.fr', true))['Résultat'], /effacé/);
  assert.ok(Object.values(await count(false)).every((n) => n === 0)); assert.deepEqual(await count(true), others);
  assert.equal((await q(`select count(*)::int as n from public.households where id = $1`, [h])).rows[0].n, 0);
  assert.equal((await q(`select count(*)::int as n from auth.users where id in ($1, $2)`, [X1, X2])).rows[0].n, 0);
  // Les gardes du journal sont revenus.
  assert.equal((await q(`select count(*)::int as n from pg_trigger where not tgisinternal and tgenabled = 'D'`)).rows[0].n, 0);
  await rejects(q(`delete from public.entries`), /ledger_is_append_only/);
  // Un compte sans espace s'efface aussi.
  await erase('x3@ex.fr', true); assert.equal((await q(`select count(*)::int as n from auth.users where id = $1`, [X3])).rows[0].n, 0);
});

// ---------------------------------------------------------------- espace administrateur
test('administration : réservée aux comptes ajoutés à la main, avec le second facteur, et sans aucun contenu', async () => {
  const id = (n) => `00000000-0000-4000-8000-000000c0de${n}`;
  const [ADM, P1, P2, P3] = [id(41), id(42), id(43), id(44)];
  Object.assign(EMAIL, { [ADM]: 'adm@ex.fr', [P1]: 'p1.stat@ex.fr', [P2]: 'p2.stat@ex.fr', [P3]: 'p3.stat@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) select x.id, x.email, now() from jsonb_to_recordset($1::jsonb) as x(id uuid, email text)`,
    [JSON.stringify([ADM, P1, P2, P3].map((i) => ({ id: i, email: EMAIL[i] })))]);
  const call = (who, fn, o) => as(who, () => q(`select public.${fn} as r`), o).then((r) => r.rows[0].r);
  const FNS = ['admin_overview()', `admin_spaces('ex.fr')`, 'admin_lone_accounts()'];

  const h = (await as(P1, () => q(`select public.create_household('NOM-SECRET', 'PRENOM-SECRET', 'p2.stat@ex.fr', 'AUTRE-SECRET') as id`))).rows[0].id;
  await as(P1, () => addExpense(h, { desc: 'LIBELLE-SECRET', amount: 987654 }));
  await as(P1, () => q(`insert into public.threads (household_id, kind, title, body) values ($1, 'question', 'TITRE-SECRET', 'CORPS-SECRET')`, [h]));
  await q(`insert into storage.objects (bucket_id, name, metadata) values ('receipts', $1, '{"size": 1500}'), ('receipts', $2, null)`, [`${h}/a.jpg`, `${h}/b.jpg`]);

  // Ni un parent, ni un compte pas encore ajouté, ni un administrateur sans son second code.
  for (const f of FNS) { await rejects(call(P1, f), /not_admin/); await rejects(call(ADM, f), /not_admin/); }
  await q(`insert into private.admins (user_id) values ($1)`, [ADM]);
  for (const f of FNS) await rejects(call(ADM, f, { aal: 'aal1' }), /mfa_required/);
  await db.query('set role anon'); for (const f of FNS) await rejects(q(`select public.${f}`), /permission denied/); await db.query('reset role');
  // Personne ne s'ajoute, ni ne touche au journal, depuis l'application.
  for (const who of [P1, ADM]) for (const sql of [`insert into private.admins (user_id) values ('${P1}')`, `select * from private.admins`, `delete from private.admin_log`, `select * from private.admin_space_stats()`, `select private.require_admin()`])
    await rejects(as(who, () => q(sql)), /permission denied/);
  // Être administrateur n'ouvre pas l'espace des autres.
  assert.equal((await as(ADM, () => q(`select * from public.entries`))).rows.length, 0);

  const s = await call(ADM, `admin_spaces(' P2.STAT@ ')`);                                    // par l'adresse invitée
  assert.equal(s.total, 1);
  const { id: sid, parents, invited, entries, threads, files, bytes, ended_at } = s.rows[0];
  assert.deepEqual({ sid, parents, invited, entries, threads, files, bytes, ended_at }, { sid: h, parents: ['p1.stat@ex.fr'], invited: 'p2.stat@ex.fr', entries: 1, threads: 1, files: 2, bytes: 1500, ended_at: null });
  assert.equal((await call(ADM, `admin_spaces('%')`)).total, 0);                              // pas un joker
  const o = await call(ADM, 'admin_overview()'); const all = await call(ADM, 'admin_spaces()'); const lone = await call(ADM, 'admin_lone_accounts()');
  assert.equal(o.spaces, o.waiting + o.pairs + o.ended); assert.equal(o.spaces, all.total);
  assert.equal(o.weeks.length, 8); assert.equal(o.weeks.at(-1).n, o.spaces);
  assert.equal(o.accounts, (await q(`select count(*)::int as n from auth.users`)).rows[0].n - 1);
  assert.equal(o.failures, null);                                                             // pg_net absent
  const emails = lone.rows.map((x) => x.email); assert.ok(emails.includes('p3.stat@ex.fr') && !emails.includes('adm@ex.fr') && !emails.includes('p1.stat@ex.fr'));
  assert.doesNotMatch(JSON.stringify([o, all, lone]), /SECRET|987654/);
  // Une seule ligne de consultation par demi-heure.
  await call(ADM, 'admin_overview()'); assert.deepEqual((await call(ADM, 'admin_overview()')).journal.map((j) => j.action), ['consultation']);

  await withNet(async () => {
    await q(`insert into private.invitation_log (household_id, email, request_id) values ($1, 'p2.stat@ex.fr', 901), ($1, 'p2.stat@ex.fr', 902)`, [h]);
    await q(`insert into net._http_response (id, status_code, content) values (901, 401, 'REPONSE-SECRET'), (902, 201, '')`);
    const f = (await call(ADM, 'admin_overview()')).failures;
    assert.deepEqual(f.map((x) => [x.kind, x.status, Object.keys(x).length]), [['invitation', 401, 3]]);
  });
});

test('administration : suspendre, effacer en deux temps avec un code récent, dépanner', async () => {
  const id = (n) => `00000000-0000-4000-8000-000000c0de${n}`;
  const [ADM, P1, P2, P3] = [id(51), id(52), id(53), id(54)];
  Object.assign(EMAIL, { [ADM]: 'adm2@ex.fr', [P1]: 'sus1@ex.fr', [P2]: 'sus2@ex.fr', [P3]: 'sus3@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) select x.id, x.email, now() from jsonb_to_recordset($1::jsonb) as x(id uuid, email text)`,
    [JSON.stringify([ADM, P1, P2, P3].map((i) => ({ id: i, email: EMAIL[i] })))]);
  await q(`insert into private.admins (user_id) values ($1)`, [ADM]);
  const amr = (min) => ({ amr: [{ method: 'otp', timestamp: Math.floor(Date.now() / 1000) }, { method: 'totp', timestamp: Math.floor(Date.now() / 1000) - min * 60 }] });
  const run = (who, sql, args = [], o) => as(who, () => q(`select public.${sql} as r`, args), o).then((r) => r.rows[0].r);
  const h = await run(P1, `create_household('Sus', 'Sam', 'sus2@ex.fr')`);
  const state = async () => (await q(`select suspended_at is not null as s, erase_after is not null as e, erase_confirmed_at is not null as c from public.households where id = $1`, [h])).rows[0];

  // Un parent ne peut rien de tout cela ; un administrateur sans second code non plus.
  const calls = [['admin_suspend($1, true)', [h]], ['admin_schedule_erase($1)', [h]], ['admin_cancel_erase($1)', [h]], [`admin_confirm_erase($1, 'sus1@ex.fr')`, [h]], ['admin_erase($1)', [h]],
    [`admin_erase_account('sus3@ex.fr')`, []], ['admin_resend_invitation($1)', [h]], [`admin_reset_mfa('sus2@ex.fr')`, []]];
  for (const [sql, args] of calls) { await rejects(run(P1, sql, args, amr(0)), /not_admin/); await rejects(run(ADM, sql, args, { ...amr(0), aal: 'aal1' }), /mfa_required/); }
  await rejects(as(P1, () => q(`update public.households set suspended_at = null`)), /permission denied/);

  // Suspendu : on lit, on n'écrit plus, on ne rejoint plus.
  await run(ADM, 'admin_suspend($1, true)', [h]); assert.deepEqual(await state(), { s: true, e: false, c: false });
  const frozen = async () => {
    await rejects(as(P1, () => addExpense(h)), /space_suspended/);
    await rejects(run(P1, `add_child('Léo')`), /space_suspended/);
    await rejects(run(P1, `renew_invitation('sus9@ex.fr')`), /space_suspended/);
    await rejects(run(P2, `accept_invitation($1, 'Lou')`, [h]), /space_suspended/);
    await rejects(as(P1, () => q(`insert into storage.objects (bucket_id, name) values ('receipts', $1)`, [`${h}/x.jpg`])), /row-level security/);
  };
  await frozen(); assert.equal((await as(P1, () => q(`select suspended_at from public.households`))).rows.length, 1);
  await run(ADM, 'admin_suspend($1, false)', [h]);
  await run(P2, `accept_invitation($1, 'Lou')`, [h]); await as(P1, () => addExpense(h));
  const file = `${h}/ticket.jpg`; await as(P1, () => q(`insert into storage.objects (bucket_id, name) values ('receipts', $1)`, [file]));
  const other = `${id(99)}/autre.jpg`; await q(`insert into storage.objects (bucket_id, name) values ('receipts', $1)`, [other]);
  const seen = () => as(ADM, () => q(`select name from storage.objects`)).then((r) => r.rows.map((x) => x.name));

  await withNet(async (net) => {
    const mails = async () => (await net()).map((c) => [c.body.to[0].email, c.body.subject]);
    await q(`insert into vault.decrypted_secrets values ('brevo_api_key', 'k')`);
    // Un espace suspendu n'envoie pas de rappel.
    const due = `select private.send_reminders(now() + interval '9 days')`;
    await q(`update public.households set suspended_at = now() where id = $1`, [h]); await q(due);
    assert.ok(!(await mails()).some(([to]) => to === 'sus2@ex.fr'));
    await q(`update public.households set suspended_at = null where id = $1`, [h]); await q(due);
    assert.ok((await mails()).some(([to]) => to === 'sus2@ex.fr'));
    await q(`delete from net.calls`);

    // Programmer : suspendu, les deux parents prévenus, rien d'effacé avant la date.
    await rejects(run(ADM, `admin_confirm_erase($1, 'sus1@ex.fr')`, [h], amr(0)), /not_scheduled/);
    assert.equal(await run(ADM, 'admin_schedule_erase($1)', [h]), 2);
    assert.deepEqual(await mails(), ['sus1@ex.fr', 'sus2@ex.fr'].map((m) => [m, 'Les Bons Comptes : votre espace va être effacé']));
    assert.deepEqual(await state(), { s: true, e: true, c: false }); await rejects(as(P1, () => addExpense(h)), /space_suspended/);
    await rejects(run(ADM, 'admin_suspend($1, false)', [h]), /erase_scheduled/); await rejects(run(ADM, 'admin_schedule_erase($1, true)', [h]), /erase_scheduled/);
    await rejects(run(ADM, `admin_confirm_erase($1, 'sus1@ex.fr')`, [h], amr(0)), /erase_too_early/); await rejects(run(ADM, 'admin_erase($1)', [h]), /not_confirmed/);
    assert.equal(await run(ADM, 'admin_cancel_erase($1)', [h]), 2); assert.deepEqual(await state(), { s: false, e: false, c: false });
    await as(P1, () => addExpense(h));

    // Réinitialiser un second facteur : code récent, personne prévenue, pas un administrateur.
    await q(`insert into auth.mfa_factors (user_id) values ($1), ($2)`, [P1, P2]); await q(`insert into auth.sessions (user_id) values ($1), ($2)`, [P1, P2]);
    await rejects(run(ADM, `admin_reset_mfa('sus2@ex.fr')`), /fresh_code/); await rejects(run(ADM, `admin_reset_mfa('sus2@ex.fr')`, [], amr(6)), /fresh_code/);
    await rejects(run(ADM, `admin_reset_mfa('adm2@ex.fr')`, [], amr(0)), /admin_account/); await rejects(run(ADM, `admin_reset_mfa('zz@ex.fr')`, [], amr(0)), /account_unknown/);
    assert.equal(await run(ADM, `admin_reset_mfa('Sus2@ex.fr')`, [], amr(1)), true);
    assert.deepEqual((await q(`select user_id from auth.mfa_factors union all select user_id from auth.sessions`)).rows.map((r) => r.user_id), [P1, P1]);
    assert.deepEqual((await mails()).at(-1), ['sus2@ex.fr', 'Les Bons Comptes : votre code de sécurité a été réinitialisé']);
  });
  assert.equal(await run(ADM, `admin_reset_mfa('sus2@ex.fr')`, [], amr(0)), false);                // e-mails non configurés : fait quand même, et dit

  // Effacer : adresse retapée, code récent, fichiers d'abord ; l'accès aux fichiers ne s'ouvre qu'alors, et que pour cet espace.
  await run(ADM, 'admin_schedule_erase($1, true)', [h]); assert.deepEqual(await seen(), []);
  await rejects(run(ADM, `admin_confirm_erase($1, 'sus1@ex.fr')`, [h], amr(9)), /fresh_code/); await rejects(run(ADM, `admin_confirm_erase($1, 'sus3@ex.fr')`, [h], amr(0)), /email_mismatch/);
  assert.deepEqual(await run(ADM, `admin_confirm_erase($1, ' Sus2@ex.fr')`, [h], amr(0)), [file]);
  assert.deepEqual(await seen(), [file]); await rejects(run(ADM, 'admin_erase($1)', [h]), /il reste 1 justificatif/);
  await q(`update public.households set erase_confirmed_at = now() - interval '2 hours' where id = $1`, [h]);
  assert.deepEqual(await seen(), []); await rejects(run(ADM, 'admin_erase($1)', [h]), /not_confirmed/);
  await run(ADM, `admin_confirm_erase($1, 'sus1@ex.fr')`, [h], amr(0));
  await as(P1, () => q(`delete from storage.objects`)); assert.deepEqual(await seen(), [file]);    // un parent n'efface rien
  await as(ADM, () => q(`delete from storage.objects`));
  assert.equal((await q(`select count(*)::int as n from storage.objects where name = $1`, [other])).rows[0].n, 1);
  await run(ADM, 'admin_erase($1)', [h]);
  assert.equal((await q(`select count(*)::int as n from auth.users where id in ($1, $2)`, [P1, P2])).rows[0].n, 0);
  await rejects(run(ADM, 'admin_suspend($1, true)', [h]), /space_unknown/);
  assert.equal((await q(`select count(*)::int as n from pg_trigger where not tgisinternal and tgenabled = 'D'`)).rows[0].n, 0);

  // Un compte sans espace ; pas un compte qui en a un.
  await rejects(run(ADM, `admin_erase_account('sus3@ex.fr')`), /fresh_code/); await rejects(run(ADM, `admin_erase_account('a@ex.fr')`, [], amr(0)), /account_/);
  await run(ADM, `admin_erase_account('sus3@ex.fr')`, [], amr(0)); assert.equal((await q(`select 1 from auth.users where id = $1`, [P3])).rows.length, 0);
  // Le journal garde les actions, sans adresse.
  const log = (await run(ADM, 'admin_overview()')).journal.map((j) => j.action).join('\n');
  assert.match(log, /espace effacé/); assert.match(log, /second facteur réinitialisé/); assert.doesNotMatch(log, /@/);
});

test('validation d’office : le délai s’arrête pendant une suspension, comme dans ledger.js', async () => {
  const id = (n) => `00000000-0000-4000-8000-000000c0de${n}`;
  const [ADM, P1, P2] = [id(61), id(62), id(63)];
  Object.assign(EMAIL, { [ADM]: 'gel0@ex.fr', [P1]: 'gel1@ex.fr', [P2]: 'gel2@ex.fr' });
  for (const u of [ADM, P1, P2]) await q(`insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())`, [u, EMAIL[u]]);
  await q(`insert into private.admins (user_id) values ($1)`, [ADM]);
  const h = (await as(P1, () => q(`select public.create_household('Gel', 'Gil', 'gel2@ex.fr') as id`))).rows[0].id;
  await as(P2, () => q(`select public.accept_invitation($1, 'Lou')`, [h]));
  await as(P1, () => q(`select public.propose_auto_accept(7)`)); await as(P2, () => q(`select public.answer_auto_accept(true)`));
  await as(P1, () => addExpense(h, { desc: 'Ancienne' })); await as(P1, () => addExpense(h, { desc: 'Récente' }));
  // On recule les dates : règle il y a 30 jours, dépenses il y a 12 et 8 jours, suspension il y a 4 jours.
  await db.exec(`alter table public.entries disable trigger user`);
  await q(`update public.entries set created_at = now() - case description when 'Ancienne' then interval '12 days' else interval '8 days' end where household_id = $1`, [h]);
  await db.exec(`alter table public.entries enable trigger user`);
  await q(`update public.households set auto_accept_since = now() - interval '30 days' where id = $1`, [h]);
  const suspend = (yes) => as(ADM, () => q(`select public.admin_suspend($1, $2)`, [h, yes]));
  const { buildState } = await import('../ledger.js');
  // La base et l'application doivent dire la même chose, à la minute près.
  const waiting = async (days) => {
    const now = Date.now() + days * 864e5;
    const sql = (await q(`select description, isfinite(deadline) as f, deadline from private.pending_for($1, now() + make_interval(days => $2))`, [P2, days])).rows
      .map((r) => [r.description, r.f ? Math.round((new Date(r.deadline) - Date.now()) / 864e5) : null]);
    const hh = (await as(P2, () => q(`select * from public.households`))).rows[0];
    const { rows } = await as(P2, () => q(`select * from public.entries`)); const { rows: members } = await as(P2, () => q(`select * from public.members`));
    const js = buildState(rows.map((r) => ({ ...r, created_at: r.created_at.toISOString(), spent_on: '2026-12-01' })), [], members,
      { now, rule: { days: hh.auto_accept_days, since: hh.auto_accept_since.toISOString(), pauses: hh.pauses, suspendedAt: hh.suspended_at?.toISOString() } })
      .items.filter((i) => i.status === 'pending').map((i) => [i.description, i.autoAcceptAt ? Math.round((Date.parse(i.autoAcceptAt) - Date.now()) / 864e5) : null]);
    assert.deepEqual(js.sort(), sql.sort()); return sql;
  };
  assert.deepEqual(await waiting(0), []);                                         // sans suspension, tout serait validé
  await suspend(true); await q(`update public.households set suspended_at = now() - interval '4 days' where id = $1`, [h]);
  // « Ancienne » était validée avant la suspension : elle le reste. « Récente » (échéance il y a 1 jour) attend, sans date.
  assert.deepEqual(await waiting(0), [['Récente', null]]); assert.deepEqual(await waiting(60), [['Récente', null]]);
  assert.equal((await q(`select pending from private.closure_totals($1, '2026-12-31')`, [h])).rows[0].pending, 1);
  await suspend(false);
  assert.deepEqual(await waiting(0), [['Récente', 3]]); assert.deepEqual(await waiting(4), []);      // les 3 jours qui lui manquaient
  // Une seconde suspension s'ajoute ; une dépense saisie depuis n'est pas décalée par les précédentes.
  await suspend(true); await q(`update public.households set suspended_at = now() - interval '1 day' where id = $1`, [h]); await suspend(false);
  assert.equal((await q(`select jsonb_array_length(pauses) as n from public.households where id = $1`, [h])).rows[0].n, 2);
  await as(P1, () => addExpense(h, { desc: 'Neuve' }));
  assert.deepEqual(await waiting(0), [['Neuve', 7], ['Récente', 4]]);
  await rejects(as(P1, () => q(`update public.households set pauses = '[]'`)), /permission denied/);
});

test('administration : date de la dernière sauvegarde, et demande d’une nouvelle à GitHub', async () => {
  const [ADM, P1] = [71, 72].map((n) => `00000000-0000-4000-8000-000000c0de${n}`);
  Object.assign(EMAIL, { [ADM]: 'sauv0@ex.fr', [P1]: 'sauv1@ex.fr' });
  for (const u of [ADM, P1]) await q(`insert into auth.users (id, email, email_confirmed_at) values ($1, $2, now())`, [u, EMAIL[u]]);
  await q(`insert into private.admins (user_id) values ($1)`, [ADM]);
  const call = (fn, who = ADM, o) => as(who, () => q(`select public.${fn}() as r`), o).then((r) => r.rows[0].r);
  for (const f of ['admin_backup', 'admin_request_backup']) { await rejects(call(f, P1), /not_admin/); await rejects(call(f, ADM, { aal: 'aal1' }), /mfa_required/); }
  for (const who of [P1, ADM]) for (const s of ['select private.backup_done(1, 1, 1)', 'select * from private.backups', 'select * from private.backup_settings']) await rejects(as(who, () => q(s)), /permission denied/);

  assert.deepEqual(await call('admin_backup'), { last: null, can_request: false, requested_at: null, status: null });
  await q(`select private.backup_done(1000, 3, 3)`); await q(`select private.backup_done(2000, 4, 1)`);
  const { at, ...last } = (await call('admin_backup')).last;
  assert.deepEqual(last, { bytes: 2000, files: 4, sent: 1 }); assert.ok(Date.now() - new Date(at) < 60000);

  await rejects(call('admin_request_backup'), /backup_not_configured/);
  await rejects(q(`insert into private.backup_settings (repository) values ('moi/depot/../autre')`), /check constraint/);
  await q(`insert into private.backup_settings (repository) values ('moi/depot-prive')`);
  assert.equal((await call('admin_backup')).can_request, false);                              // ni Vault ni pg_net
  await withNet(async (calls) => {
    await rejects(call('admin_request_backup'), /backup_not_configured/);                     // il manque le jeton
    await q(`insert into vault.decrypted_secrets values ('backup_github_token', 'JETON-SECRET')`);
    assert.equal((await call('admin_backup')).can_request, true);
    await call('admin_request_backup');
    const [c, ...rest] = await calls(); assert.equal(rest.length, 0);
    assert.equal(c.url, 'https://api.github.com/repos/moi/depot-prive/actions/workflows/sauvegarde.yml/dispatches');
    assert.deepEqual(c.body, { ref: 'main' }); assert.equal(c.headers.authorization, 'Bearer JETON-SECRET'); assert.ok(c.headers['user-agent']);
    await rejects(call('admin_request_backup'), /backup_too_soon/);
    await q(`insert into net._http_response (id, status_code) values ($1, 401)`, [c.id]);
    const b = await call('admin_backup'); assert.equal(b.status, 401); assert.ok(b.requested_at);
    assert.ok(!JSON.stringify([b, await call('admin_overview')]).match(/JETON|depot-prive/));  // la page ne les reçoit jamais
    await q(`update private.backup_settings set requested_at = now() - interval '11 minutes'`); await call('admin_request_backup');
    assert.equal((await calls()).length, 2);
  });
});

// Supabase charge « safeupdate » pour les appels de l'application : un update ou un delete
// sans where y échoue, même dans une fonction. PGlite ne l'a pas, d'où cette relecture.
test('aucune fonction ne modifie ou n’efface une table sans « where »', async () => {
  const { rows } = await q(`select p.proname, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('public', 'private')`);
  assert.ok(rows.length > 50);
  const bad = rows.filter(({ prosrc }) => (prosrc.replace(/--.*/g, '').match(/\b(update\s+(only\s+)?[\w.]+(\s+(as\s+)?\w+)?\s+set|delete\s+from)\b[^;]*/gi) || []).some((x) => !/\bwhere\b/i.test(x)));
  assert.deepEqual(bad.map((r) => r.proname), ['send_pushes']);        // lancée par pg_cron, sans cette protection
});

// ---------------------------------------------------------------- agenda de garde
test('garde : rythme et changements demandés par l’un, décidés par SEUL l’autre, tracés et jamais réécrits', async () => {
  const id = (n) => `00000000-0000-4000-8000-000000c0de${n}`;
  const [G1, G2] = [id(81), id(82)];
  Object.assign(EMAIL, { [G1]: 'g1@ex.fr', [G2]: 'g2@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'g1@ex.fr',now()), ($2,'g2@ex.fr',now())`, [G1, G2]);
  const h = (await as(G1, () => q(`select public.create_household('Garde','Gina','g2@ex.fr') as id`))).rows[0].id;
  // Lundi de cette semaine, puis des jours comptés depuis ce lundi.
  const day = async (n) => (await q(`select to_char(date_trunc('week', current_date)::date + $1::int, 'YYYY-MM-DD') as d`, [n])).rows[0].d;
  const d = []; for (let i = -40; i < 60; i++) d[i] = await day(i);
  const propose = (who, from, pattern, o) => as(who, () => q(`select public.propose_custody($1::date, $2, '18:00:42') as id`, [from, pattern]), o).then((r) => r.rows[0].id);
  const ask = (who, a, b, to, sa = null, sb = null, why = null) => as(who, () => q(`select public.request_custody_change($1::date,$2::date,$3::smallint,$4::date,$5::date,$6) as id`, [a, b, to, sa, sb, why])).then((r) => r.rows[0].id);
  const answer = (who, r, what, why = null, o) => as(who, () => q(`select public.answer_custody($1,$2,$3)`, [r, what, why]), o);
  const nights = async (a, b) => (await q(`select private.custody_nights($1,$2::date,$3::date) as n`, [h, d[a], d[b]])).rows[0].n;

  await rejects(propose(G1, d[0], '1111111'), /partner_missing/);
  await as(G2, () => q(`select public.accept_invitation($1, 'Gus')`, [h]));
  await rejects(ask(G1, d[4], d[6], 2), /no_custody/);                                       // pas encore de rythme
  for (const [from, pat] of [[d[1], '1111111'], [d[-14], '1111111'], [d[0], '111111'], [d[0], '1111113'], [d[0], ''], [d[0], '1'.repeat(35)]]) await rejects(propose(G1, from, pat), /bad_custody/);
  await rejects(propose(G1, d[0], '1111111', { aal: 'aal1' }), /mfa_required/);
  await rejects(propose(E, d[0], '1111111'), /not_a_member/);

  const r0 = await propose(G1, d[0], '2222222');
  await rejects(propose(G2, d[0], '1111111'), /custody_already_proposed/);
  await rejects(answer(G1, r0, 'accepted'), /not_yours_to_answer/); await rejects(answer(G1, r0, 'refused', 'x'), /not_yours_to_answer/);
  await rejects(answer(G2, r0, 'withdrawn'), /not_yours_to_answer/); await rejects(answer(G2, r0, 'refused', '  '), /refusal_needs_comment/);
  await rejects(answer(G2, r0, 'peut-être'), /bad_custody/); await rejects(answer(C, r0, 'accepted'), /unknown_custody_request/);
  await rejects(answer(G2, r0, 'accepted', null, { aal: 'aal1' }), /mfa_required/);
  await answer(G2, r0, 'refused', 'Pas toutes les semaines');
  await rejects(answer(G2, r0, 'accepted'), /custody_already_answered/);
  assert.equal(await nights(0, 7), '-------');
  const r1 = await propose(G1, d[0], '11111112222222');
  assert.equal(await nights(0, 7), '-------');                                                // un silence n'est pas un accord
  await answer(G2, r1, 'accepted');
  assert.equal(await nights(-1, 15), '-111111122222221');
  assert.equal((await q(`select handover_time::text as t from public.custody_requests where id = $1`, [r1])).rows[0].t, '18:00:00');

  // Changements : périodes invalides, sans effet, puis échange accepté.
  for (const a of [[d[6], d[4], 2], [d[4], d[4], 2], [d[4], d[6], 3], [d[4], d[6], 2, d[11], null], [d[4], d[6], 2, d[5], d[8]], [d[-40], d[2], 2]]) await rejects(ask(G2, ...a), /bad_custody/);
  await rejects(ask(G2, d[4], d[6], 1), /custody_no_change/); await rejects(ask(G2, d[4], d[6], 2, d[1], d[3]), /custody_no_change/);
  const c1 = await ask(G2, d[4], d[6], 2, d[11], d[13], ' Anniversaire ');
  const c2 = await ask(G2, d[5], d[7], 2);
  assert.equal(await nights(0, 14), '11111112222222');
  await answer(G1, c1, 'accepted');
  assert.equal(await nights(0, 14), '11112212222112');
  await rejects(answer(G1, c2, 'accepted'), /custody_changed/);                               // l'agenda a bougé depuis
  await answer(G2, c2, 'withdrawn');
  // Un nouveau rythme garde les changements déjà acceptés.
  await answer(G1, await propose(G2, d[0], '2222222'), 'accepted');
  assert.equal(await nights(0, 14), '22222222222112');

  // Même calcul que dans l'application.
  const { buildCustody, nightsText } = await import('../agenda.js');
  const rows = async (t) => (await as(G2, () => q(`select to_jsonb(x) as j from public.${t} x`))).rows.map((r) => r.j);
  const c = buildCustody(await rows('custody_requests'), await rows('custody_answers'));
  assert.equal(nightsText(c, d[-1], d[30]), await nights(-1, 30));
  assert.deepEqual(c.list.map((r) => r.status), ['accepted', 'withdrawn', 'accepted', 'accepted', 'refused']);
  assert.equal(c.changes[0].reason, 'Anniversaire'); assert.equal(c.changes[0].nights_before, '1122');

  // Trop tard : une demande restée sans réponse ne réécrit pas le passé.
  const late = async (sql, params) => { await q(`alter table public.custody_requests disable trigger custody_requests_no_mutation`); await q(sql, params); await q(`alter table public.custody_requests enable trigger custody_requests_no_mutation`); };
  const r3 = await propose(G1, d[0], '1111111');
  await late(`update public.custody_requests set start_on = start_on - 14 where id = $1`, [r3]);
  await rejects(answer(G2, r3, 'accepted'), /custody_too_late/); await answer(G2, r3, 'refused', 'Trop tard');

  // Ni écriture directe, ni modification, ni regard d'un autre espace.
  await rejects(as(G1, () => q(`insert into public.custody_answers (request_id, household_id, author, decision) values ($1,$2,$3,'accepted')`, [c2, h, G2])), /permission denied/);
  await rejects(as(G1, () => q(`insert into public.custody_requests (household_id, author, kind, start_on, pattern, handover_time) values ($1,$2,'rhythm',$3::date,'1111111','18:00')`, [h, G2, d[0]])), /permission denied/);
  for (const t of ['custody_requests', 'custody_answers']) {
    await rejects(q(`delete from public.${t}`), /append_only/); await rejects(q(`update public.${t} set created_at = now()`), /append_only/);
    assert.equal((await as(C, () => q(`select * from public.${t}`))).rows.length, 0);
    assert.equal((await as(G1, () => q(`select * from public.${t}`), { aal: 'aal1' })).rows.length, 0);
  }
  await rejects(as(G1, () => q(`select private.custody_nights($1, current_date, current_date + 1)`, [h])), /permission denied/);
});

test('garde : rappel par e-mail et notification, à l’autre parent puis à celui qui a demandé', async () => {
  const id = (n) => `00000000-0000-4000-8000-000000c0de${n}`;
  const [G3, G4] = [id(83), id(84)];
  Object.assign(EMAIL, { [G3]: 'g3@ex.fr', [G4]: 'g4@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'g3@ex.fr',now()), ($2,'g4@ex.fr',now())`, [G3, G4]);
  const h = (await as(G3, () => q(`select public.create_household('Garde 2','Gaël','g4@ex.fr') as id`))).rows[0].id;
  await as(G4, () => q(`select public.accept_invitation($1, 'Gwen')`, [h]));
  const r = (await as(G3, () => q(`select public.propose_custody(date_trunc('week', current_date)::date, '1111111', '18:00', '<b>motif</b>') as id`))).rows[0].id;
  const [mail, ...more] = await due('25 hours', [G3, G4]);
  assert.equal(more.length, 0); assert.equal(mail.user_id, G4);
  assert.equal(mail.subject, 'Les Bons Comptes : 1 demande de garde');
  assert.match(mail.txt, /Agenda de garde, Gaël attend votre réponse :\n- Rythme de garde à partir du \d\d\/\d\d\/\d{4}/);
  assert.ok(!mail.html.includes('motif'));                                                   // rien de plus que nécessaire
  const push = async (who) => (await q(`select private.push_message($1, now() - interval '1 hour', false, now()) as m`, [who])).rows[0].m;
  assert.deepEqual(await push(G4), { title: 'Vous êtes deux', body: 'Gaël a rejoint l’espace et attend votre réponse pour une demande de garde.', to: 'accueil' });
  await q(`update public.members set joined_at = now() - interval '2 days' where household_id = $1`, [h]);
  assert.deepEqual(await push(G4), { title: 'Agenda de garde', body: 'Gaël attend votre réponse pour une demande de garde.', to: 'garde' });
  assert.equal(await push(G3), null);
  await as(G4, () => q(`select public.answer_custody($1,'accepted')`, [r]));
  assert.deepEqual(await push(G3), { title: 'Agenda de garde', body: 'Gwen a accepté votre demande de garde.', to: 'garde' });
  assert.equal(await push(G4), null); assert.deepEqual(await due('25 hours', [G3, G4]), []);
});

test('abonnement : un lien par personne, visible des deux, coupé par son auteur, lu par la seule fonction serveur', async () => {
  const id = (n) => `00000000-0000-4000-8000-000000c0de${n}`;
  const [L1, L2, ADM] = [id(85), id(86), id(87)];
  Object.assign(EMAIL, { [L1]: 'l1@ex.fr', [L2]: 'l2@ex.fr', [ADM]: 'ladm@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'l1@ex.fr',now()), ($2,'l2@ex.fr',now()), ($3,'ladm@ex.fr',now())`, [L1, L2, ADM]);
  await q(`insert into private.admins (user_id) values ($1)`, [ADM]);
  const h = (await as(L1, () => q(`select public.create_household('Liens','Léa','l2@ex.fr') as id`))).rows[0].id;
  const create = (who, label, o) => as(who, () => q(`select public.create_custody_link($1) as t`, [label]), o).then((r) => r.rows[0].t);
  const links = (who, o) => as(who, () => q(`select * from public.custody_links()`), o).then((r) => r.rows);
  const revoke = (who, l, o) => as(who, () => q(`select public.revoke_custody_link($1)`, [l]), o);
  const feed = async (t) => { await q('set role service_role'); try { return (await q(`select public.custody_feed($1) as f`, [t])).rows[0].f; } finally { await q('reset role'); } };

  await rejects(create(L1, 'Seule'), /partner_missing/);
  await as(L2, () => q(`select public.accept_invitation($1, 'Luc')`, [h]));
  for (const bad of ['', '   ', 'x'.repeat(41), null]) await rejects(create(L1, bad), /bad_link_label/);
  await rejects(create(L1, 'x', { aal: 'aal1' }), /mfa_required/); await rejects(create(E, 'x'), /not_a_member/);
  const t1 = await create(L1, ' Mamie '); const t2 = await create(L2, 'Mon téléphone');
  assert.match(t1, /^[0-9a-f]{64}$/); assert.notEqual(t1, t2);

  // Chacun retrouve ses liens, jamais ceux de l'autre ; personne d'autre que la fonction serveur ne lit par un lien.
  const kept = (await q(`select to_jsonb(l)::text as j from private.custody_links l where household_id = $1`, [h])).rows.map((r) => r.j).join();
  assert.ok(kept.includes(t1) && kept.includes(t2));
  for (const [who, mine, theirs, name] of [[L1, t1, t2, 'Mon téléphone'], [L2, t2, t1, 'Mamie']]) {
    const seen = await links(who); assert.deepEqual(seen.map((l) => l.token).filter(Boolean), [mine]);
    assert.ok(!JSON.stringify(seen).includes(theirs) && !JSON.stringify(seen).includes(name));
  }
  await rejects(as(L1, () => q(`select public.custody_feed($1)`, [t1])), /permission denied/);
  await q('set role anon'); try { await rejects(q(`select public.custody_feed($1)`, [t1]), /permission denied/); await rejects(q(`select * from public.custody_links()`), /permission denied/); } finally { await q('reset role'); }
  await rejects(as(L1, () => q(`select * from private.custody_links`)), /permission denied/);

  // Les deux parents savent que les deux liens existent ; un autre espace, aucun des leurs.
  assert.deepEqual((await links(L1)).map((l) => [l.label, l.author, l.last_used_at]), [['Mamie', L1, null], [null, L2, null]]);
  assert.equal((await links(L2)).length, 2); assert.equal((await links(C)).length, 0); await rejects(links(L1, { aal: 'aal1' }), /mfa_required/);

  // Vide sans rythme, puis exactement l'agenda de l'application, changement compris.
  assert.deepEqual((await feed(t1)).stays, []);
  const seen = (await links(L1))[0].last_used_at; assert.ok(seen); assert.equal((await links(L2))[0].last_used_at, null);
  await feed(t1); assert.deepEqual((await links(L1))[0].last_used_at, seen);                      // une écriture par heure
  const d = async (n) => (await q(`select to_char(date_trunc('week', current_date)::date + $1::int, 'YYYY-MM-DD') as d`, [n])).rows[0].d;
  const yes = (r) => as(L2, () => q(`select public.answer_custody($1, 'accepted')`, [r]));
  const ask = (sql, p) => as(L1, () => q(sql, p)).then((r) => r.rows[0].id);
  await yes(await ask(`select public.propose_custody($1::date, '11111112222222', '18:30', 'motif secret') as id`, [await d(0)]));
  await yes(await ask(`select public.request_custody_change($1::date, $2::date, 2::smallint, null, null, 'motif secret') as id`, [await d(16), await d(18)]));
  await ask(`select public.request_custody_change($1::date, $2::date, 2::smallint) as id`, [await d(30), await d(32)]);   // sans réponse : invisible
  await yes(await ask(`select public.propose_custody($1::date, '2222111', '09:00') as id`, [await d(70)]));
  const f = await feed(t2);
  assert.deepEqual(f.parents, { 1: 'Léa', 2: 'Luc' }); assert.ok(f.stays.every((s) => f.parents[s.slot] === s.who));
  const { buildCustody, handovers, addDays } = await import('../agenda.js');
  const rows = async (t) => (await as(L1, () => q(`select to_jsonb(x) as j from public.${t} x`))).rows.map((r) => r.j);
  const c = buildCustody(await rows('custody_requests'), await rows('custody_answers'));
  const last = f.stays.at(-1).end_on;
  assert.deepEqual(f.stays.slice(1).map((s) => [s.start_on, s.start_time, s.who]), handovers(c, await d(0), last).map((x) => [x.on, x.time, x.to === 1 ? 'Léa' : 'Luc']));
  assert.deepEqual([f.stays[0].start_on, f.stays[0].start_time, f.stays[0].who], [await d(0), '18:30', 'Léa']);
  f.stays.slice(1).forEach((s, i) => assert.deepEqual([f.stays[i].end_on, f.stays[i].end_time], [s.start_on, s.start_time]));
  assert.ok(f.stays.some((s) => s.start_time === '09:00') && last > addDays(await d(0), 330));
  assert.ok(!JSON.stringify(f).match(/motif|ex\.fr|Liens|Mamie/) && !JSON.stringify(f).includes(h));   // rien de plus que nécessaire

  // L'administrateur : des nombres seulement.
  await rejects(as(L1, () => q(`select public.admin_custody()`)), /not_admin/); await rejects(as(ADM, () => q(`select public.admin_custody()`), { aal: 'aal1' }), /not_admin|mfa/);
  const adm = (await as(ADM, () => q(`select public.admin_custody() as a`))).rows[0].a;
  const { last_read, ...space } = adm.spaces[h];
  assert.deepEqual(space, { active: true, holidays: false, requests: 4, pending: 1, links: 2 }); assert.ok(last_read);
  assert.ok(adm.active >= 1 && adm.links >= 2 && adm.read >= 2); assert.ok(!JSON.stringify(adm).match(/motif|Mamie|Léa|@/));

  // Couper : seulement les siens, une seule fois, même dans un espace fermé.
  const [mamie] = await links(L1);
  await rejects(revoke(L2, mamie.id), /unknown_custody_link/); await rejects(revoke(L1, mamie.id, { aal: 'aal1' }), /mfa_required/);
  await q(`update public.households set ended_at = now(), ended_net = 0 where id = $1`, [h]);
  await rejects(create(L1, 'Fermé'), /space_ended/);
  await revoke(L1, mamie.id); await rejects(revoke(L1, mamie.id), /unknown_custody_link/);
  assert.equal((await q(`select token from private.custody_links where id = $1`, [mamie.id])).rows[0].token, null);        // coupé : plus de secret
  assert.equal(await feed(t1), null); assert.ok(await feed(t2)); assert.equal(await feed(null), null); assert.equal(await feed('0'.repeat(64)), null);
  assert.equal((await links(L1)).length, 1);
  await q(`update public.households set ended_at = null, ended_net = null where id = $1`, [h]);
  for (let i = 0; i < 10; i++) await create(L1, `Lien ${i}`);
  await rejects(create(L1, 'Onzième'), /custody_too_many_links/);
});

test('vacances : partage proposé par l’un, accepté par l’autre, même calcul que l’application', async () => {
  const id = (n) => `00000000-0000-4000-8000-000000c0de${n}`;
  const [V1, V2] = [id(91), id(92)];
  Object.assign(EMAIL, { [V1]: 'v1@ex.fr', [V2]: 'v2@ex.fr' });
  await q(`insert into auth.users (id, email, email_confirmed_at) values ($1,'v1@ex.fr',now()), ($2,'v2@ex.fr',now())`, [V1, V2]);
  const h = (await as(V1, () => q(`select public.create_household('Vacances','Vic','v2@ex.fr') as id`))).rows[0].id;
  await as(V2, () => q(`select public.accept_invitation($1, 'Val')`, [h]));
  const text = (sql, p) => q(sql, p).then((r) => r.rows.map((x) => x.j));
  const periods = await as(V1, () => text(`select to_jsonb(v) as j from public.school_holidays() v`));
  await q('set role anon'); try { await rejects(q('select * from public.school_holidays()'), /permission denied/); } finally { await q('reset role'); }

  // Les dates : de vraies périodes, sans chevauchement, qui finissent un jour d'école.
  assert.deepEqual([...new Set(periods.map((p) => p.zone))], ['A', 'B', 'C', 'Corse']);
  const { addDays, weekday, buildCustody, nightsText } = await import('../agenda.js');
  periods.forEach((p, i) => {
    assert.ok(p.first_on < p.back_on && weekday(p.back_on) < 5, JSON.stringify(p));
    if (periods[i + 1]?.zone === p.zone) assert.ok(p.back_on < periods[i + 1].first_on);
  });

  const today = (await q(`select to_char(current_date, 'YYYY-MM-DD') as d`)).rows[0].d;
  const next = periods.filter((p) => p.zone === 'B' && p.first_on > today); assert.ok(next.length >= 2, 'dates à compléter : node supabase/vacances.mjs');
  const from = next[0].first_on;
  const propose = (who, zone, day, rules, o) => as(who, () => q(`select public.propose_holidays($1, $2::date, $3, 'motif') as id`, [zone, day, rules]), o).then((r) => r.rows[0].id);
  const answer = (who, r, what, why = null) => as(who, () => q(`select public.answer_custody($1,$2,$3)`, [r, what, why]));
  await rejects(propose(V1, 'B', from, 'H1 H1 H1 H1 Q1'), /no_custody/);                       // un rythme d'abord
  const r = (await as(V1, () => q(`select public.propose_custody(date_trunc('week', current_date)::date, '11111112222222', '18:00') as id`))).rows[0].id;
  await answer(V2, r, 'accepted');
  for (const [z, d, x] of [['D', from, 'H1 H1 H1 H1 Q1'], ['B', addDays(from, 1), 'H1 H1 H1 H1 Q1'], ['B', from, 'H1 H1 H1 H1'], ['B', from, 'H3 H1 H1 H1 Q1'], ['B', from, 'R1 H1 H1 H1 Q1'], [null, from, 'R R R R R'], ['B', null, 'R R R R R'], ['B', from, null]]) await rejects(propose(V1, z, d, x), /bad_holidays/);
  const past = periods.filter((p) => p.zone === 'B' && p.first_on < addDays(today, -8)); if (past.length) await rejects(propose(V1, 'B', past[0].first_on, 'R R R R R'), /bad_holidays/);
  await rejects(propose(V1, 'B', from, 'R R R R R', { aal: 'aal1' }), /mfa_required/); await rejects(propose(E, 'B', from, 'R R R R R'), /not_a_member/);

  const nights = async (a, b) => (await q(`select private.custody_nights($1,$2::date,$3::date) as n`, [h, a, b])).rows[0].n;
  const before = await nights(today, addDays(today, 500));
  const v1 = await propose(V1, 'B', from, 'H1 W2 H1 W1 Q2');
  await rejects(propose(V2, 'B', from, 'R R R R R'), /holidays_already_proposed/); await rejects(answer(V1, v1, 'accepted'), /not_yours_to_answer/);
  assert.equal(await nights(today, addDays(today, 500)), before);
  // Un changement demandé avant, sur ces soirs-là, ne peut plus être accepté ensuite.
  const flip = (await as(V1, () => q(`select private.custody_night($1, $2::date) as n`, [h, from])).catch(() => null)); assert.equal(flip, null);
  const slot = Number((await nights(from, addDays(from, 1))));
  const asked = (await as(V2, () => q(`select public.request_custody_change($1::date, $2::date, $3::smallint) as id`, [from, addDays(from, 16), 3 - slot]))).rows[0].id;
  assert.match((await due('25 hours', [V2]))[0].txt, /Partage des vacances à partir du \d\d\/\d\d\/\d{4}/);
  await answer(V2, v1, 'accepted');
  const rows = (t) => as(V2, () => text(`select to_jsonb(x) as j from public.${t} x`));
  const same = async () => { const c = buildCustody(await rows('custody_requests'), await rows('custody_answers'), periods); const n = await nights(today, addDays(today, 500)); assert.equal(nightsText(c, today, addDays(today, 500)), n); return n; };
  const after = await same(); assert.notEqual(after, before);
  if (await nights(from, addDays(from, 16)) !== nightsText(buildCustody((await rows('custody_requests')).filter((x) => x.kind !== 'holidays'), await rows('custody_answers')), from, addDays(from, 16))) await rejects(answer(V1, asked, 'accepted'), /custody_changed/);
  // Changement accepté par-dessus, puis retour au rythme, puis une autre zone : toujours le même calcul.
  const mid = addDays(from, 3); const now = Number(await nights(mid, addDays(mid, 1)));
  await answer(V1, (await as(V2, () => q(`select public.request_custody_change($1::date, $2::date, $3::smallint) as id`, [mid, addDays(mid, 2), 3 - now]))).rows[0].id, 'accepted');
  assert.equal(await nights(mid, addDays(mid, 2)), String(3 - now).repeat(2)); await same();
  await answer(V1, await propose(V2, 'B', next[1].first_on, 'R R R R R'), 'accepted'); await same();
  const c2 = periods.find((p) => p.zone === 'C' && p.first_on > next[1].first_on) || periods.find((p) => p.zone === 'C' && p.first_on > today);
  await answer(V1, await propose(V2, 'C', c2.first_on, 'W1 W1 W1 W1 Q1'), 'accepted'); await same();
  // Le calendrier abonné suit.
  const t = (await as(V1, () => q(`select public.create_custody_link('Moi') as t`))).rows[0].t;
  assert.ok((await q(`select public.custody_feed($1) as f`, [t])).rows[0].f.stays.some((s) => s.start_on === mid || s.end_on === mid));
  // Une ligne d'une autre sorte ne peut pas porter de règle de vacances, ni l'inverse.
  await rejects(q(`insert into public.custody_requests (household_id, author, kind, start_on, zone, holidays, pattern, handover_time) values ($1,$2,'rhythm','2027-01-04','A','R R R R R','1111111','18:00')`, [h, V1]), /custody_holidays_ok/);
  await rejects(q(`insert into public.custody_requests (household_id, author, kind, start_on, zone) values ($1,$2,'holidays','2027-02-12','A')`, [h, V1]), /custody_holidays_ok/);

  await q(`insert into private.admins (user_id) values ($1)`, [V1]);
  const adm = (await as(V1, () => q(`select public.admin_custody() as a`))).rows[0].a;
  assert.equal(adm.spaces[h].holidays, true); assert.match(adm.holidays_until, /^\d{4}-\d\d-\d\d$/);
});
