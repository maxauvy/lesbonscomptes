// Une seule fois : obtient l'autorisation durable de Dropbox. node sauvegarde/dropbox-autoriser.mjs
// Rien n'est écrit sur le disque.
import { createInterface } from 'node:readline/promises';

const rl = createInterface({ input: process.stdin, output: process.stdout });
const key = (await rl.question('App key : ')).trim();
const secret = (await rl.question('App secret : ')).trim();
console.log(`\nOuvrez cette page, acceptez, puis copiez le code affiché :\nhttps://www.dropbox.com/oauth2/authorize?${new URLSearchParams({ client_id: key, token_access_type: 'offline', response_type: 'code' })}\n`);
const code = (await rl.question('Code : ')).trim();
rl.close();
const r = await fetch('https://api.dropboxapi.com/oauth2/token', { method: 'POST',
  body: new URLSearchParams({ code, grant_type: 'authorization_code', client_id: key, client_secret: secret }) });
const d = await r.json();
if (!r.ok || !d.refresh_token) { console.error(`Dropbox a refusé : ${d.error_description || r.status}. Le code ne sert qu'une fois : recommencez.`); process.exit(1); }
console.log(`\nDROPBOX_REFRESH, à copier dans les secrets du dépôt privé et nulle part ailleurs :\n\n${d.refresh_token}`);
