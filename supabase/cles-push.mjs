// Crée les clés des notifications, une seule fois : node supabase/cles-push.mjs
// Rien n'est écrit sur le disque : tout s'affiche ici, à recopier (README, étape 7).
import { readFileSync } from 'node:fs';

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const { privateKey, publicKey } = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', privateKey);
const pub = b64u(await crypto.subtle.exportKey('raw', publicKey));
const secret = b64u(crypto.getRandomValues(new Uint8Array(32)));
const url = readFileSync(new URL('../config.js', import.meta.url), 'utf8').match(/SUPABASE_URL = '(https:\/\/([a-z0-9-]+)\.[^']+?)\/?'/);
const [base, ref] = url ? [url[1], url[2]] : ['https://VOTRE-PROJET.supabase.co', 'VOTRE-PROJET'];

console.log(`1. PUBLIQUE : dans config.js

export const VAPID_PUBLIC_KEY = '${pub}';

2. SECRET : dans un terminal (remplacez l'adresse par celle de votre application)

npx supabase secrets set --project-ref ${ref} \\
  VAPID_JWK='${JSON.stringify({ kty, crv, x, y, d })}' \\
  PUSH_SECRET='${secret}' \\
  VAPID_SUBJECT='https://VOTRE-COMPTE.github.io/lesbonscomptes/'

3. SECRET : dans Supabase > SQL Editor, une fois la migration 015 passée

select vault.create_secret('${secret}', 'push_secret');
insert into private.push_settings (function_url) values ('${base}/functions/v1/push');

Ne gardez les parties 2 et 3 ni dans le dépôt, ni dans une conversation.`);
