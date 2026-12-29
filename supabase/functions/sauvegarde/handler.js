// Rend UN justificatif, en lecture seule, à la sauvegarde de nuit (sauvegarde/README.md).
// La clé de Supabase, qui permettrait aussi d'écrire et d'effacer, ne sort pas d'ici :
// la sauvegarde ne connaît que le secret de cette fonction.
const NAME = /^[0-9a-f-]{36}\/[A-Za-z0-9._-]{1,120}$/;

// Comparaison à durée constante (sur les empreintes : longueurs égales).
async function same(a, b) {
  const [x, y] = await Promise.all([a, b].map(async (s) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))));
  return x.reduce((d, v, i) => d | (v ^ y[i]), 0) === 0;
}
const reply = (status, error) => new Response(JSON.stringify({ error }), { status, headers: { 'content-type': 'application/json' } });

/** Nouvelles clés (SUPABASE_SECRET_KEYS, JSON) ou ancienne (service_role). */
export function serverKey(get) {
  try { const all = JSON.parse(get('SUPABASE_SECRET_KEYS')); const k = all.default || Object.values(all)[0]; if (k) return k; } catch { /* anciennes clés */ }
  return get('SUPABASE_SERVICE_ROLE_KEY');
}

/** env : { secret, url, key } */
export async function handle(req, env, send = fetch) {
  if (req.method !== 'GET') return reply(405, 'method');
  if (!env.secret || env.secret.length < 32 || !env.url || !env.key) return reply(500, 'not_configured');
  if (!await same(req.headers.get('x-backup-secret') || '', env.secret)) return reply(401, 'secret');
  const name = new URL(req.url).searchParams.get('name') || '';
  if (!NAME.test(name) || name.includes('..')) return reply(400, 'name');
  const headers = { apikey: env.key };
  if (env.key.startsWith('ey')) headers.authorization = `Bearer ${env.key}`;       // ancienne clé : un JWT
  const r = await send(`${env.url}/storage/v1/object/authenticated/receipts/${name}`, { headers });
  if (!r.ok) {
    const t = await r.text();
    return reply(r.status === 404 || /not.?found/i.test(t) ? 404 : 502, r.status === 404 || /not.?found/i.test(t) ? 'not_found' : 'storage');
  }
  return new Response(r.body, { status: 200, headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store' } });
}
