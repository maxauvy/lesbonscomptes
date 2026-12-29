// Web Push sans dépendance, avec WebCrypto : chiffrement du message (RFC 8291,
// aes128gcm de la RFC 8188) et signature de l'expéditeur (VAPID, RFC 8292).
// Tourne dans Supabase Edge Functions (Deno) et dans Node, pour les tests.
const enc = new TextEncoder();
export const toB64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const EC = { name: 'ECDH', namedCurve: 'P-256' };

async function hkdf(salt, secret, info, bytes) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

/**
 * Chiffre `text` pour un appareil. `fixed` (sel et clés imposés) ne sert qu'à
 * vérifier l'exemple de la RFC : en service, tout est tiré au hasard à chaque envoi.
 */
export async function encrypt(text, { p256dh, auth }, fixed = null) {
  const ua = fromB64u(p256dh);
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const keys = fixed?.keys ?? await crypto.subtle.generateKey(EC, true, ['deriveBits']);
  const as = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: await crypto.subtle.importKey('raw', ua, EC, false, []) }, keys.privateKey, 256));
  const ikm = await hkdf(fromB64u(auth), shared, concat(enc.encode('WebPush: info\0'), ua, as), 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // Un seul bloc : le message, puis 0x02 (dernier bloc).
  const sealed = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(enc.encode(text), Uint8Array.of(2))));
  const head = new Uint8Array(21);
  head.set(salt); new DataView(head.buffer).setUint32(16, 4096); head[20] = as.length;
  return concat(head, as, sealed);
}

/** En-tête Authorization : prouve au service de notification qui envoie. */
export async function vapid(endpoint, jwk, subject, now = Date.now()) {
  const { kty, crv, x, y, d } = jwk;
  const key = await crypto.subtle.importKey('jwk', { kty, crv, x, y, d }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const part = (o) => toB64u(enc.encode(JSON.stringify(o)));
  const data = `${part({ typ: 'JWT', alg: 'ES256' })}.${part({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(data));
  return `vapid t=${data}.${toB64u(sig)}, k=${toB64u(concat(Uint8Array.of(4), fromB64u(x), fromB64u(y)))}`;
}
