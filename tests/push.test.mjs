// Fonction serveur « push » : chiffrement, signature, et refus de tout ce qui n'est pas prévu.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encrypt, vapid, toB64u, fromB64u } from '../supabase/functions/push/webpush.js';
import { handle, endpointOk } from '../supabase/functions/push/handler.js';

const dec = new TextDecoder();
const ec = (name, usages) => crypto.subtle.generateKey({ name, namedCurve: 'P-256' }, true, usages);

test('push : exemple officiel de la RFC 8291 (section 5), à l’octet près', async () => {
  const pub = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
  const raw = fromB64u(pub);
  const jwk = { kty: 'EC', crv: 'P-256', x: toB64u(raw.slice(1, 33)), y: toB64u(raw.slice(33)), d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' };
  const alg = { name: 'ECDH', namedCurve: 'P-256' };
  const keys = { privateKey: await crypto.subtle.importKey('jwk', jwk, alg, false, ['deriveBits']), publicKey: await crypto.subtle.importKey('raw', raw, alg, true, []) };
  const out = await encrypt('When I grow up, I want to be a watermelon', {
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4', auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  }, { salt: fromB64u('DGv6ra1nlYgDCS1FRnbzlw'), keys });
  assert.equal(toB64u(out), 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN');
});

test('push : la signature VAPID se vérifie avec la clé publique, pour le bon destinataire', async () => {
  const k = await ec('ECDSA', ['sign', 'verify']);
  const jwk = await crypto.subtle.exportKey('jwk', k.privateKey);
  const now = Date.UTC(2027, 0, 1);
  const [, t, pub] = (await vapid('https://web.push.apple.com/abc', jwk, 'https://exemple.fr/', now)).match(/^vapid t=(\S+), k=(\S+)$/);
  const [h, p, s] = t.split('.');
  assert.deepEqual(JSON.parse(dec.decode(fromB64u(h))), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(dec.decode(fromB64u(p))), { aud: 'https://web.push.apple.com', exp: now / 1000 + 43200, sub: 'https://exemple.fr/' });
  assert.equal(pub, toB64u(await crypto.subtle.exportKey('raw', k.publicKey)));
  assert.ok(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, k.publicKey, fromB64u(s), new TextEncoder().encode(`${h}.${p}`)));
});

test('push : seulement les services des navigateurs', () => {
  for (const ok of ['https://fcm.googleapis.com/fcm/send/x', 'https://web.push.apple.com/x', 'https://updates.push.services.mozilla.com/wpush/v2/x', 'https://wns2-par02p.notify.windows.com/w/?token=x']) assert.ok(endpointOk(ok), ok);
  for (const bad of ['http://fcm.googleapis.com/x', 'https://fcm.googleapis.com.evil.fr/x', 'https://evil.fr/?fcm.googleapis.com', 'https://evilpush.apple.com/x', 'https://a@web.push.apple.com/x',
    'https://web.push.apple.com:8443/x', 'https://localhost/x', 'https://169.254.169.254/x', '', null]) assert.ok(!endpointOk(bad), String(bad));
});

test('push : la fonction exige le secret, envoie à chaque appareil et rend chaque résultat', async () => {
  const k = await ec('ECDSA', ['sign', 'verify']);
  const env = { secret: 's3cret', subject: 'https://exemple.fr/', jwk: JSON.stringify(await crypto.subtle.exportKey('jwk', k.privateKey)) };
  const device = await ec('ECDH', ['deriveBits']);
  const sub = { p256dh: toB64u(await crypto.subtle.exportKey('raw', device.publicKey)), auth: toB64u(crypto.getRandomValues(new Uint8Array(16))) };
  const sent = [];
  const send = async (url, o) => { sent.push([url, o]); if (url.endsWith('panne')) throw new TypeError('réseau'); return new Response(url.endsWith('parti') ? 'gone' : null, { status: url.endsWith('parti') ? 410 : 201 }); };
  const call = (body, secret = 's3cret', method = 'POST', e = env) => handle(new Request('https://f/', { method, headers: { 'x-push-secret': secret }, body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined }), e, send);
  const message = { title: 'T', body: 'Bonjour', to: 'accueil' };
  const to = ['ok', 'parti', 'panne'].map((n) => ({ id: n, endpoint: `https://web.push.apple.com/${n}`, ...sub })).concat({ id: 'x', endpoint: 'https://evil.fr/x', ...sub });

  assert.equal((await call({ to, message }, 'autre')).status, 401);
  assert.equal((await call({ to, message }, '')).status, 401);
  assert.equal((await call(null, 's3cret', 'GET')).status, 405);
  assert.equal((await call('{')).status, 400);
  assert.equal((await call({ to: Array(21).fill(to[0]), message })).status, 400);
  assert.equal((await call({ to, message: { body: 'x'.repeat(4000) } })).status, 400);
  assert.equal((await call({ to, message }, '', 'POST', { ...env, secret: '' })).status, 500);        // jamais ouverte par oubli
  assert.equal(sent.length, 0);

  const res = await call({ to, message });
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).results.map((r) => [r.id, r.status]), [['ok', 201], ['parti', 410], ['panne', 0], ['x', 0]]);
  assert.equal(sent.length, 3);
  const [, o] = sent[0];
  assert.equal(o.headers['content-encoding'], 'aes128gcm');
  assert.ok(!dec.decode(o.body).includes('Bonjour'));
  assert.notDeepEqual(o.body.slice(0, 16), sent[1][1].body.slice(0, 16));                              // sel neuf à chaque envoi
});
