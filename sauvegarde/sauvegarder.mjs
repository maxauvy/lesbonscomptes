// Sauvegarde de nuit : base et justificatifs, chiffrés puis envoyés dans Dropbox.
// Lancé par GitHub Actions dans un dépôt PRIVÉ (sauvegarde/README.md). Le journal ne
// contient que des nombres : ni adresse, ni nom de fichier.
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BIN, run, pgEnv, sql, counts, get, dropbox } from './outils.mjs';

const KEEP = 30;                                              // jours
const DAY = 864e5;
const e = process.env;
const missing = ['DATABASE_URL', 'AGE_RECIPIENT', 'BACKUP_URL', 'BACKUP_SECRET', 'DROPBOX_KEY', 'DROPBOX_SECRET', 'DROPBOX_REFRESH'].filter((k) => !e[k]);
if (missing.length) { console.error(`Il manque : ${missing.join(', ')}`); process.exit(1); }
const now = e.NOW ? new Date(e.NOW) : new Date();
const today = now.toISOString().slice(0, 10);
const seal = (buf) => run(BIN.age, ['-r', e.AGE_RECIPIENT], { input: buf });

async function main() {
  let base;
  const box = await dropbox({ key: e.DROPBOX_KEY, secret: e.DROPBOX_SECRET, refresh: e.DROPBOX_REFRESH }, { api: e.DROPBOX_API, content: e.DROPBOX_CONTENT });
  const dir = await mkdtemp(join(tmpdir(), 'sauvegarde-'));
  try {
    // 1. La base. Les données d'abord, les comptes ensuite : un compte créé entre les deux ne manque à personne.
    // Les seconds facteurs et les clés du Vault n'y sont pas : ils se recréent (README).
    const dump = async (name, args) => {
      const out = await run(BIN.pg_dump, ['--no-owner', ...args], { env: pgEnv(e.DATABASE_URL) });
      if (!out.includes('PostgreSQL database dump complete')) throw new Error(`export incomplet : ${name}`);
      await writeFile(join(dir, name), out);
    };
    const before = await counts(e.DATABASE_URL);
    if (!('public.entries' in before) || !('auth.users' in before)) throw new Error('la base ne ressemble pas à celle de l’application');
    await dump('structure.sql', ['--schema-only', '-n', 'public', '-n', 'private']);
    await dump('donnees.sql', ['--data-only', '-n', 'public', '-n', 'private']);
    await dump('comptes.sql', ['--data-only', '-t', 'auth.users', '-t', 'auth.identities']);
    await writeFile(join(dir, 'manifeste.json'), JSON.stringify({ date: now.toISOString(), lignes: before }, null, 1));
    await run(BIN.tar, ['-czf', join(dir, 'base.tgz'), '-C', dir, 'structure.sql', 'donnees.sql', 'comptes.sql', 'manifeste.json']);
    base = await seal(await readFile(join(dir, 'base.tgz')));
    await box.upload(`/base/${today}.tgz.age`, base);
    console.log(`Base : ${Object.keys(before).length} tables, ${Math.ceil(base.length / 1000)} ko, envoyée et vérifiée.`);
  } finally { await rm(dir, { recursive: true, force: true }); }

  // 2. Les justificatifs : un fichier ne change jamais, on n'envoie donc que les nouveaux.
  const names = (await sql(e.DATABASE_URL, `select name from storage.objects where bucket_id = 'receipts' order by name`)).map((r) => r.name);
  const there = new Set(await box.list('/justificatifs'));
  const where = (n) => `/justificatifs/${n}.age`.toLowerCase();
  const todo = names.filter((n) => !there.has(where(n)));
  let sent = 0; let gone = 0; const errors = [];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let n = todo.shift(); n; n = todo.shift()) {
      try {
        const r = await get(`${e.BACKUP_URL}?name=${encodeURIComponent(n)}`, { headers: { 'x-backup-secret': e.BACKUP_SECRET } });
        if (r.status === 404) { gone++; continue; }                // effacé depuis la liste
        if (!r.ok) throw new Error(`lecture d’un justificatif refusée (${r.status})`);
        await box.upload(`/justificatifs/${n}.age`, await seal(Buffer.from(await r.arrayBuffer()))); sent++;
      } catch (x) { errors.push(x.message); }
    }
  }));
  console.log(`Justificatifs : ${names.length} en tout, ${sent} nouveaux envoyés${gone ? `, ${gone} introuvables` : ''}.`);

  // 3. Le ménage, seulement après une sauvegarde réussie. Un justificatif disparu de la base est
  // gardé 30 jours : les sauvegardes de la base qui le citent existent encore.
  if (errors.length) throw new Error(`${errors.length} justificatif(s) non sauvegardé(s) : ${[...new Set(errors)].join(' ; ')}`);
  const limit = new Date(now - KEEP * DAY).toISOString().slice(0, 10);
  let removed = 0;
  for (const p of await box.list('/base')) {
    const d = p.match(/^\/base\/(\d{4}-\d\d-\d\d)\.tgz\.age$/)?.[1];
    if (d && d < limit) { await box.remove(p); removed++; }
  }
  const known = new Set(names.map(where));
  const old = JSON.parse((await box.download('/absents.json')) || '{}');
  const absent = {};
  for (const p of there) if (!known.has(p)) absent[p] = old[p] || today;
  for (const [p, since] of Object.entries(absent)) if (since < limit) { await box.remove(p); delete absent[p]; removed++; }
  await box.upload('/absents.json', Buffer.from(JSON.stringify(absent)));
  console.log(`Ménage : ${removed} fichier(s) de plus de ${KEEP} jours effacé(s).`);

  // 4. Le dire à l'espace administrateur. La sauvegarde est faite : si cette note échoue, ce n'est pas un échec.
  try {
    await run(BIN.psql, ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-c', 'set default_transaction_read_only = off',
      '-c', `select private.backup_done(${base.length}, ${names.length}, ${sent})`], { env: pgEnv(e.DATABASE_URL) });
  } catch (x) { console.log(`Réussite non notée dans l’administration (migration 023 ?) : ${x.message}`); }
}
main().catch((x) => { console.error(`ÉCHEC : ${x.message}`); process.exit(1); });
