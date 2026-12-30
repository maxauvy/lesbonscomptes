// Essai complet : sauvegarder une base remplie, la restaurer dans une base neuve, comparer.
// Demande un vrai Postgres, pg_dump/psql 17 et age (job « Sauvegarde et restauration » de la CI) :
//   PG_ADMIN=postgresql://postgres:postgres@localhost:5432/postgres node tests/sauvegarde-essai.mjs
// Dropbox et le stockage sont imités ; la fonction « sauvegarde » est la vraie.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { BIN, contentHash, counts, pgEnv, sql } from '../sauvegarde/outils.mjs';
import { handle } from '../supabase/functions/sauvegarde/handler.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const ADMIN = process.env.PG_ADMIN;
const at = (db, user) => { const u = new URL(ADMIN); u.pathname = `/${db}`; if (user) [u.username, u.password] = user; return u.href; };
const psql = (url, q) => execFileSync(BIN.psql, ['-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1'], { env: { ...process.env, ...pgEnv(url) }, input: q, stdio: ['pipe', 'pipe', 'pipe'] }).toString().trim();
const step = (t) => console.log(`✔ ${t}`);
const fails = async (p, re) => { const r = await p; assert.notEqual(r.code, 0, r.out); assert.match(r.out, re); };

// -- deux bases : celle d'origine, et une neuve
const setup = readFileSync(join(root, 'tests/fixtures/supabase.sql'), 'utf8');
const [mockRoles, mockRest] = [setup.match(/^create role.*$/m)[0], setup.replace(/^create role.*$/m, '')];
const schema = readFileSync(join(root, 'supabase/schema.sql'), 'utf8');
psql(ADMIN, 'drop database if exists origine'); psql(ADMIN, 'drop database if exists neuve');
psql(ADMIN, 'drop role if exists sauvegarde'); psql(ADMIN, 'drop role if exists anon'); psql(ADMIN, 'drop role if exists authenticated'); psql(ADMIN, 'drop role if exists service_role');
psql(ADMIN, mockRoles);
const IDENT = 'create table auth.identities (id uuid primary key, user_id uuid references auth.users (id) on delete cascade, provider text);';
for (const db of ['origine', 'neuve']) { psql(ADMIN, `create database ${db}`); psql(at(db), `${mockRest}\n${IDENT}`); psql(at(db), schema); }
psql(at('origine'), readFileSync(join(root, 'sauvegarde/role.sql'), 'utf8').replace('MOT-DE-PASSE-A-REMPLACER', 'lecture'));
const A = '00000000-0000-4000-8000-00000000000a'; const B = '00000000-0000-4000-8000-00000000000b';
const as = (id, mail, q) => `set role authenticated; select set_config('request.jwt.claims', '{"sub":"${id}","aal":"aal2","role":"authenticated","email":"${mail}"}', false); ${q}; reset role;`;
psql(at('origine'), `insert into auth.users (id, email, email_confirmed_at) values ('${A}', 'a@ex.fr', now()), ('${B}', 'b@ex.fr', now());
  insert into auth.identities values (gen_random_uuid(), '${A}', 'email'), (gen_random_uuid(), '${B}', 'email');
  ${as(A, 'a@ex.fr', `select public.create_household('Famille', 'Aïcha', 'b@ex.fr')`)}`);
const H = psql(at('origine'), 'select id from public.households');
psql(at('origine'), as(B, 'b@ex.fr', `select public.accept_invitation('${H}', 'Bob')`));
const files = Object.fromEntries(['un.jpg', 'Deux.PDF', 'trois.png'].map((f) => [`${H}/${f}`, randomBytes(5000)]));
for (const n of Object.keys(files)) psql(at('origine'), `insert into storage.objects (bucket_id, name, owner) values ('receipts', '${n}', '${A}')`);
psql(at('origine'), as(A, 'a@ex.fr', `insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct)
  select '${H}', 'expense', 1000 + i, '2026-12-01', E'Pharmacie n°' || i || E'\\t\\\\ l''été 🎒', 'sante', 50 from generate_series(1, 200) i`));
// L'agenda de garde : un rythme accepté, un changement refusé, un lien d'abonnement.
const MONDAY = "date_trunc('week', current_date)::date";
psql(at('origine'), as(A, 'a@ex.fr', `select public.propose_custody(${MONDAY}, '11111112222222', '18:00', 'L''école 🎒')`));
psql(at('origine'), as(B, 'b@ex.fr', `select public.answer_custody((select id from public.custody_requests where kind = 'rhythm'), 'accepted')`));
psql(at('origine'), as(A, 'a@ex.fr', `select public.request_custody_change(${MONDAY} + 4, ${MONDAY} + 6, 2::smallint)`));
psql(at('origine'), as(B, 'b@ex.fr', `select public.answer_custody((select id from public.custody_requests where kind = 'change'), 'refused', 'Pas cette fois')`));
psql(at('origine'), as(A, 'a@ex.fr', `select public.propose_holidays('A', (select min(first_on) from public.school_holidays() where zone = 'A' and first_on > current_date), 'H1 H2 R W1 Q2')`));
psql(at('origine'), as(B, 'b@ex.fr', `select public.answer_custody((select id from public.custody_requests where kind = 'holidays'), 'accepted')`));
const LINK = psql(at('origine'), as(B, 'b@ex.fr', `select 'lien ' || public.create_custody_link('Mamie')`)).match(/lien (\w{64})/)[1];
const feedOf = (db) => psql(at(db), `select public.custody_feed('${LINK}')`);
const calendar = feedOf('origine');                          // avant la sauvegarde : note aussi la date de lecture

// -- imitations : Dropbox, stockage d'origine (derrière la vraie fonction), stockage neuf
const box = new Map(); const uploads = []; let corrupt = false; const restored = new Map(); const secret = 'k'.repeat(64);
const server = createServer(async (req, res) => {
  const body = Buffer.concat(await req.toArray()); const url = new URL(req.url, 'http://x');
  const send = (code, b) => { res.writeHead(code); res.end(Buffer.isBuffer(b) ? b : JSON.stringify(b)); };
  const arg = () => JSON.parse(req.headers['dropbox-api-arg'] || body); const missing = () => send(409, { error_summary: 'path/not_found/' });
  if (url.pathname === '/oauth2/token') return new URLSearchParams(body.toString()).get('refresh_token') === 'ok' ? send(200, { access_token: 'jeton' }) : send(400, {});
  if (url.pathname.startsWith('/2/')) {
    if (req.headers.authorization !== 'Bearer jeton') return send(401, {});
    const key = (p) => [...box.keys()].find((k) => k.toLowerCase() === p.toLowerCase());
    switch (url.pathname.slice('/2/files/'.length)) {
      case 'list_folder': case 'list_folder/continue': {                                      // une entrée par page
        const [p, i] = arg().cursor ? JSON.parse(arg().cursor) : [arg().path, 0];
        const all = [...box.keys()].filter((k) => k.startsWith(`${p}/`)); if (!all.length) return missing();
        return send(200, { entries: [{ '.tag': 'folder' }, { '.tag': 'file', path_lower: all[i].toLowerCase() }], has_more: i + 1 < all.length, cursor: JSON.stringify([p, i + 1]) });
      }
      case 'upload': box.set(arg().path, body); uploads.push(arg().path); return send(200, { content_hash: corrupt ? 'autre' : contentHash(body) });
      case 'download': return key(arg().path) ? send(200, box.get(key(arg().path))) : missing();
      case 'delete_v2': return key(arg().path) ? (box.delete(key(arg().path)), send(200, {})) : missing();
      default: return send(404, {});
    }
  }
  if (url.pathname === '/fonction') {
    const r = await handle(new Request(`http://x${req.url}`, { headers: { 'x-backup-secret': req.headers['x-backup-secret'] || '' } }), { secret, url: 'http://stockage', key: 'sb_secret_x' },
      async (u) => { const f = files[u.split('/receipts/')[1]]; return f ? new Response(f) : new Response('not_found', { status: 404 }); });
    return send(r.status, Buffer.from(await r.arrayBuffer()));
  }
  if (req.method === 'POST' && url.pathname.startsWith('/storage/v1/object/receipts/')) { restored.set(url.pathname.split('/receipts/')[1], [body, req.headers['content-type']]); return send(200, {}); }
  return send(404, {});
}).listen(0, '127.0.0.1');
await new Promise((r) => { server.on('listening', r); });
const here = `http://127.0.0.1:${server.address().port}`;

const dir = mkdtempSync(join(tmpdir(), 'essai-')); const keyFile = join(dir, 'cle.txt');
execFileSync(process.env.AGE_KEYGEN || 'age-keygen', ['-o', keyFile], { stdio: 'ignore' });
const recipient = readFileSync(keyFile, 'utf8').match(/age1\w+/)[0];
assert.match(recipient, /^age1pq1/);                        // même format que la vraie clé
const node = (file, args, env) => new Promise((ok) => {
  const p = spawn(process.execPath, [join(root, 'sauvegarde', file), ...args], { env: { ...process.env, RETRY_MS: '1', ...env } });
  let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; }); p.on('close', (code) => ok({ code, out }));
});
const SOURCE = at('origine', ['sauvegarde', 'lecture']);
const backup = (NOW, more = {}) => node('sauvegarder.mjs', [], { NOW, AGE_RECIPIENT: recipient, DATABASE_URL: SOURCE, BACKUP_URL: `${here}/fonction`, BACKUP_SECRET: secret,
  DROPBOX_KEY: 'k', DROPBOX_SECRET: 's', DROPBOX_REFRESH: 'ok', DROPBOX_API: here, DROPBOX_CONTENT: here, ...more });
const good = async (...a) => { const r = await backup(...a); assert.equal(r.code, 0, r.out); return r.out; };

try {
  // 1. première nuit
  const out = await good('2027-01-01T02:00:00Z');
  assert.match(out, /3 en tout, 3 nouveaux envoyés/);
  assert.deepEqual([...box.keys()].sort(), ['/absents.json', '/base/2027-01-01.tgz.age', ...Object.keys(files).map((n) => `/justificatifs/${n}.age`)].sort());
  for (const [k, v] of box) if (k.endsWith('.age')) assert.match(v.subarray(0, 30).toString('latin1'), /^age-encryption\.org\/v1/);
  for (const s of ['a@ex.fr', 'Pharmacie', H, 'lecture', secret, 'jeton']) assert.ok(!out.includes(s), `le journal ne doit pas contenir ${s}`);
  step('première sauvegarde : tout y est, tout est chiffré, rien dans le journal');

  // 2. le compte de sauvegarde ne peut pas écrire, même en levant la lecture seule
  for (const q of ['delete from public.entries', 'update public.households set name = null', `insert into auth.users (id) values (gen_random_uuid())`, 'delete from storage.objects', 'insert into private.backups (bytes, files, sent) values (1, 1, 1)'])
    assert.throws(() => psql(SOURCE, `set default_transaction_read_only = off; set transaction_read_only = off; ${q}`), /permission denied/);
  step('le compte de sauvegarde ne peut rien modifier');

  // 3. restauration dans une base neuve
  const save = join(dir, 'dropbox');
  for (const [k, v] of box) { mkdirSync(dirname(join(save, k)), { recursive: true }); writeFileSync(join(save, k), v); }
  const restore = (env = {}) => node('restaurer.mjs', [save], { AGE_KEY_FILE: keyFile, DATABASE_URL: '', ...env });
  const NEW = { DATABASE_URL: at('neuve'), SUPABASE_URL: here, SUPABASE_SECRET_KEY: 'sb_secret_y' };
  const look = await restore(); assert.equal(look.code, 0, look.out); assert.match(look.out, /2 comptes, 1 espaces, 200 écritures, 3 justificatifs[^]*Rien n’a été écrit/);
  assert.equal((await counts(at('neuve')))['public.entries'], 0);
  const done = await restore(NEW); assert.equal(done.code, 0, done.out); assert.match(done.out, /toutes les lignes y sont/);
  // La réussite est notée après l'export : elle n'est donc pas dans la sauvegarde elle-même.
  assert.deepEqual(await sql(at('origine'), 'select files, sent, bytes from private.backups'), [{ files: 3, sent: 3, bytes: box.get('/base/2027-01-01.tgz.age').length }]);
  for (const t of Object.keys(await counts(at('origine'))).filter((x) => x !== 'private.backups')) {
    const q = `select to_jsonb(x) as r from ${t} x order by to_jsonb(x)::text`;
    assert.deepEqual(await sql(at('neuve'), q), await sql(at('origine'), q), t);
  }
  // L'agenda de garde se recalcule à l'identique, et le lien d'abonnement ouvre toujours, sans être lisible dans la sauvegarde.
  const now = await counts(at('neuve')); assert.deepEqual(['public.custody_requests', 'public.custody_answers', 'private.custody_links'].map((t) => now[t]), [3, 3, 1]);
  assert.match(calendar, /Bob/); assert.equal(feedOf('neuve'), calendar);
  const plain = execFileSync(BIN.tar, ['-xzOf', '-'], { input: execFileSync(BIN.age, ['-d', '-i', keyFile, join(save, 'base/2027-01-01.tgz.age')]) }).toString();
  assert.ok(plain.includes('Pas cette fois') && plain.includes('Mamie') && !plain.includes(LINK));
  for (const [n, b] of Object.entries(files)) assert.ok(restored.get(n)[0].equals(b), n);
  assert.deepEqual([...restored.values()].map((v) => v[1]).sort(), ['application/pdf', 'image/jpeg', 'image/png']);
  psql(at('neuve'), as(A, 'a@ex.fr', `insert into public.entries (household_id, kind, amount_cents, spent_on, description, category, author_share_pct) values ('${H}', 'expense', 1, '2026-12-02', 'Après', 'sante', 50)`));
  step('restauration : mêmes lignes dans chaque table, mêmes fichiers, et l’application peut écrire');
  await fails(restore(NEW), /n’est pas vide/);
  execFileSync(process.env.AGE_KEYGEN || 'age-keygen', ['-o', join(dir, 'autre.txt')], { stdio: 'ignore' });
  await fails(restore({ AGE_KEY_FILE: join(dir, 'autre.txt') }), /age a échoué/);
  step('restauration refusée sur une base remplie, ou avec une autre clé');

  // 4. les nuits suivantes
  uploads.length = 0; assert.match(await good('2027-01-02T02:00:00Z'), /0 nouveaux/);
  assert.deepEqual(uploads, ['/base/2027-01-02.tgz.age', '/absents.json']);
  const lost = `${H}/un.jpg`; psql(at('origine'), `delete from storage.objects where name = '${lost}'`);
  await good('2027-01-03T02:00:00Z'); await good('2027-01-31T02:00:00Z');
  assert.ok(box.has('/base/2027-01-01.tgz.age') && box.has(`/justificatifs/${lost}.age`));   // 30 jours : encore là
  step('nuits suivantes : seulement les nouveaux fichiers, rien d’effacé avant 30 jours');

  // 5. un échec n'efface jamais rien
  const before = [...box.keys()].sort();
  corrupt = true; await fails(backup('2027-03-15T02:00:00Z'), /pas identique/); corrupt = false;
  await fails(backup('2027-03-15T02:00:00Z', { DROPBOX_REFRESH: 'retire' }), /refuse la connexion/);
  await fails(backup('2027-03-15T02:00:00Z', { DATABASE_URL: SOURCE.replace('lecture', 'faux') }), /ÉCHEC/);
  psql(at('origine'), `insert into storage.objects (bucket_id, name) values ('receipts', '${H}/quatre.jpg')`); files[`${H}/quatre.jpg`] = randomBytes(10);
  await fails(backup('2027-03-15T02:00:00Z', { BACKUP_SECRET: 'faux' }), /1 justificatif\(s\) non sauvegardé/);
  for (const k of before) assert.ok(box.has(k), k);
  box.delete('/base/2027-03-15.tgz.age');
  step('en cas d’échec : code d’erreur, et aucune ancienne sauvegarde effacée');

  assert.equal((await sql(at('origine'), 'select count(*)::int as n from private.backups'))[0].n, 4);   // aucun échec compté comme une réussite

  // 6. le ménage
  await good('2027-02-03T02:00:00Z');
  assert.deepEqual([...box.keys()].filter((k) => k.startsWith('/base/')).sort(), ['/base/2027-01-31.tgz.age', '/base/2027-02-03.tgz.age']);
  assert.ok(!box.has(`/justificatifs/${lost}.age`) && box.has(`/justificatifs/${H}/Deux.PDF.age`) && box.has(`/justificatifs/${H}/quatre.jpg.age`));
  psql(at('origine'), 'revoke execute on function private.backup_done(bigint, integer, integer) from sauvegarde');
  assert.match(await good('2027-02-04T02:00:00Z'), /Réussite non notée/);                    // la sauvegarde compte quand même
  step('ménage : anciennes sauvegardes et justificatif disparu effacés, le reste gardé');
} finally { server.close(); }
