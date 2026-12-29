// Reçoit de la base la liste des appareils et le message, chiffre, signe et envoie.
// Aucun accès à la base : elle ne connaît que ce qu'on lui donne, et ne note rien.
import { encrypt, vapid } from './webpush.js';

// Même liste que private.push_endpoint_ok (schema.sql).
const HOSTS = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*(push\.apple\.com|push\.services\.mozilla\.com|notify\.windows\.com))$/;
export function endpointOk(s) {
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && !u.port && !u.username && !u.password && HOSTS.test(u.hostname);
  } catch { return false; }
}

// Comparaison à durée constante (sur les empreintes : longueurs égales).
async function same(a, b) {
  const [x, y] = await Promise.all([a, b].map(async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))));
  return x.reduce((d, v, i) => d | (v ^ y[i]), 0) === 0;
}
const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** env : { secret, jwk (texte JSON), subject } */
export async function handle(req, env, send = fetch) {
  if (req.method !== 'POST') return reply(405, { error: 'method' });
  if (!env.secret || !env.jwk || !env.subject) return reply(500, { error: 'not_configured' });
  if (!await same(req.headers.get('x-push-secret') || '', env.secret)) return reply(401, { error: 'secret' });
  let body, jwk;
  try { body = await req.json(); } catch { return reply(400, { error: 'json' }); }
  try { jwk = JSON.parse(env.jwk); } catch { return reply(500, { error: 'not_configured' }); }
  if (!Array.isArray(body?.to) || body.to.length > 20 || !body.message) return reply(400, { error: 'body' });
  const text = JSON.stringify(body.message);
  if (new TextEncoder().encode(text).length > 3000) return reply(400, { error: 'too_long' });
  const results = await Promise.all(body.to.map(async (s) => {
    if (!endpointOk(s.endpoint)) return { id: s.id, status: 0, error: 'endpoint' };
    try {
      const res = await send(s.endpoint, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
        // Un jour pour joindre l'appareil ; au-delà, l'e-mail de rappel prend le relais.
        headers: { authorization: await vapid(s.endpoint, jwk, env.subject), 'content-encoding': 'aes128gcm', 'content-type': 'application/octet-stream', ttl: '86400', urgency: 'normal' },
        body: await encrypt(text, s),
      });
      const why = res.ok ? '' : (await res.text()).slice(0, 200);
      return why ? { id: s.id, status: res.status, error: why } : { id: s.id, status: res.status };
    } catch (e) { return { id: s.id, status: 0, error: String(e?.name || e) }; }
  }));
  return reply(200, { results });
}
