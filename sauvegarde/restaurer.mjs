// Remet une sauvegarde dans un projet Supabase NEUF, où schema.sql vient d'être passé.
//   node sauvegarde/restaurer.mjs <dossier téléchargé depuis Dropbox> [AAAA-MM-JJ]
// Sans DATABASE_URL : ouvre seulement la sauvegarde et la vérifie, sans rien écrire.
import { mkdtemp, rm, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { BIN, run, pgEnv, counts, get } from './outils.mjs';

const [folder, wanted] = process.argv.slice(2);
const { AGE_KEY_FILE, DATABASE_URL, SUPABASE_URL, SUPABASE_SECRET_KEY } = process.env;
const TYPES = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' };
const unseal = async (path) => run(BIN.age, ['-d', '-i', AGE_KEY_FILE], { input: await readFile(path) });

async function main() {
  if (!folder || !AGE_KEY_FILE) throw new Error('usage : AGE_KEY_FILE=cle.txt node restaurer.mjs <dossier> [date]');
  if (DATABASE_URL && (!SUPABASE_URL || !SUPABASE_SECRET_KEY)) throw new Error('il manque SUPABASE_URL ou SUPABASE_SECRET_KEY, pour les justificatifs');
  const days = (await readdir(join(folder, 'base'))).filter((f) => /^\d{4}-\d\d-\d\d\.tgz\.age$/.test(f)).sort();
  const file = wanted ? `${wanted}.tgz.age` : days.at(-1);
  if (!days.includes(file)) throw new Error('aucune sauvegarde à cette date');
  const all = (await readdir(join(folder, 'justificatifs'), { recursive: true, withFileTypes: true }).catch(() => []))
    .filter((f) => f.isFile() && f.name.endsWith('.age')).map((f) => join(f.parentPath, f.name));

  const dir = await mkdtemp(join(tmpdir(), 'restauration-'));
  try {
    await run(BIN.tar, ['-xzf', '-', '-C', dir], { input: await unseal(join(folder, 'base', file)) });
    const manifest = JSON.parse(await readFile(join(dir, 'manifeste.json'), 'utf8'));
    console.log(`Sauvegarde du ${manifest.date} : ${manifest.lignes['auth.users']} comptes, ${manifest.lignes['public.households']} espaces, ${manifest.lignes['public.entries']} écritures, ${all.length} justificatifs.`);
    if (all.length) await unseal(all[0]);
    if (!DATABASE_URL) { console.log('Elle s’ouvre correctement. Rien n’a été écrit.'); return; }

    // Jamais par-dessus des données : une erreur d'adresse ne doit rien pouvoir abîmer.
    const now = await counts(DATABASE_URL);
    const full = Object.entries(now).filter(([, n]) => n > 0);
    if (full.length) throw new Error(`la base d’arrivée n’est pas vide (${full.map(([t]) => t).join(', ')}) : utilisez un projet neuf`);
    const lost = Object.keys(manifest.lignes).filter((t) => !(t in now));
    if (lost.length) throw new Error(`tables absentes de la base d’arrivée (${lost.join(', ')}) : passez le schema.sql de la même époque`);
    // Déclencheurs coupés le temps de l'import : ni gardes, ni e-mails, ni notifications. Tout ou rien.
    await run(BIN.psql, ['-X', '-q', '--single-transaction', '-v', 'ON_ERROR_STOP=1', '-c', 'set session_replication_role = replica',
      '-f', join(dir, 'comptes.sql'), '-f', join(dir, 'donnees.sql')], { env: pgEnv(DATABASE_URL) });
    const after = await counts(DATABASE_URL);
    // Les comptages et l'export se suivent de quelques secondes : un petit écart est possible, il est signalé.
    const diff = Object.keys(manifest.lignes).filter((t) => after[t] !== manifest.lignes[t]);
    console.log(diff.length ? `Base restaurée. Nombre de lignes différent pour : ${diff.map((t) => `${t} (${manifest.lignes[t]} → ${after[t]})`).join(', ')}` : 'Base restaurée : toutes les lignes y sont.');
  } finally { await rm(dir, { recursive: true, force: true }); }

  let n = 0; let bad = 0;
  for (const path of all) {
    const name = relative(join(folder, 'justificatifs'), path).split(sep).join('/').replace(/\.age$/, '');
    const headers = { apikey: SUPABASE_SECRET_KEY, 'content-type': TYPES[name.split('.').pop().toLowerCase()] || 'application/octet-stream', 'x-upsert': 'true' };
    if (SUPABASE_SECRET_KEY.startsWith('ey')) headers.authorization = `Bearer ${SUPABASE_SECRET_KEY}`;
    const r = await get(`${SUPABASE_URL}/storage/v1/object/receipts/${name}`, { method: 'POST', headers, body: await unseal(path) });
    if (r.ok) n++; else bad++;
  }
  console.log(`Justificatifs : ${n} remis en place${bad ? `, ${bad} en échec` : ''}.`);
  if (bad) process.exitCode = 1;
}
main().catch((x) => { console.error(`ÉCHEC : ${x.message}`); process.exit(1); });
