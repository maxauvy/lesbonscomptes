// Sauvegarde : la fonction qui rend les justificatifs, et l'empreinte de Dropbox.
// La sauvegarde et la restauration complètes, sur un vrai Postgres : tests/sauvegarde-essai.mjs (CI).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { handle, serverKey } from '../supabase/functions/sauvegarde/handler.js';
import { contentHash, pgEnv } from '../sauvegarde/outils.mjs';

const secret = 's'.repeat(64);
const name = '00000000-0000-4000-8000-00000000000a/photo-1.jpg';
const ask = (n, { method = 'GET', s = secret } = {}) => new Request(`https://x.fr/f?name=${encodeURIComponent(n)}`, { method, headers: { 'x-backup-secret': s } });

test('sauvegarde : la fonction rend un justificatif à qui a le secret, et rien d’autre', async () => {
  const calls = [];
  const send = async (url, o) => { calls.push([url, o]); return new Response('image'); };
  const env = { secret, url: 'https://p.supabase.co', key: 'sb_secret_x' };
  const r = await handle(ask(name), env, send);
  assert.equal(r.status, 200); assert.equal(await r.text(), 'image');
  assert.equal(calls[0][0], `https://p.supabase.co/storage/v1/object/authenticated/receipts/${name}`);
  assert.deepEqual(calls[0][1], { headers: { apikey: 'sb_secret_x' } });                      // lecture, sans Authorization
  await handle(ask(name), { ...env, key: 'eyJancienne' }, send);
  assert.equal(calls[1][1].headers.authorization, 'Bearer eyJancienne');
  const status = async (q, e = env) => (await handle(q, e, send)).status;
  assert.equal(await status(ask(name, { s: 'faux' })), 401); assert.equal(await status(ask(name, { s: '' })), 401);
  for (const method of ['POST', 'DELETE', 'PUT']) assert.equal(await status(ask(name, { method })), 405);
  for (const bad of ['', 'photo.jpg', '../autre/x.jpg', `${name}/../../x`, name.replace('photo-1.jpg', '..'), `${name}?a=1`]) assert.equal(await status(ask(bad)), 400, bad);
  assert.equal(await status(ask(name), { ...env, secret: '' }), 500); assert.equal(await status(ask(name), { ...env, secret: 'court' }), 500);
  assert.equal(calls.length, 2);                                                               // aucun refus n'a touché au stockage
  assert.equal((await handle(ask(name), env, async () => new Response('{"error":"not_found"}', { status: 400 }))).status, 404);
  assert.equal((await handle(ask(name), env, async () => new Response('interne', { status: 500 }))).status, 502);
});

test('sauvegarde : clé du serveur, empreinte de Dropbox, adresse de connexion', () => {
  const from = (o) => serverKey((k) => o[k]);
  assert.equal(from({ SUPABASE_SECRET_KEYS: '{"autre":"b","default":"a"}', SUPABASE_SERVICE_ROLE_KEY: 'c' }), 'a');
  assert.equal(from({ SUPABASE_SERVICE_ROLE_KEY: 'c' }), 'c');
  const sha = (...b) => { const h = createHash('sha256'); b.forEach((x) => h.update(x)); return h.digest(); };
  const big = Buffer.alloc(4194304 + 10, 7);
  assert.equal(contentHash(big), sha(sha(big.subarray(0, 4194304)), sha(big.subarray(4194304))).toString('hex'));
  const e = pgEnv('postgresql://sauvegarde.ref:a%40b@h.supabase.com:5432/postgres');
  assert.deepEqual([e.PGUSER, e.PGPASSWORD, e.PGSSLMODE], ['sauvegarde.ref', 'a@b', 'require']);
});
