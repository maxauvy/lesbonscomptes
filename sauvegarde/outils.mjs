// Ce que partagent sauvegarder.mjs et restaurer.mjs. Aucune dépendance : Node, pg_dump/psql et age.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

/** Lance une commande. Jamais par un shell, et sans jamais répéter ses arguments dans une erreur. */
export function run(cmd, args, { input, env } = {}) {
  return new Promise((ok, ko) => {
    const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = []; let err = '';
    p.stdout.on('data', (d) => out.push(d)); p.stderr.on('data', (d) => { err += d; });
    p.on('error', () => ko(new Error(`commande introuvable : ${cmd}`)));
    p.on('close', (code) => (code === 0 ? ok(Buffer.concat(out)) : ko(new Error(`${cmd} a échoué (${code}) : ${clean(err)}`))));
    p.stdin.on('error', () => {}); p.stdin.end(input);
  });
}
// Les erreurs de Postgres peuvent citer l'adresse de connexion, ou une ligne de données.
const clean = (s) => s.split('\n').filter((l) => !/^(DETAIL|CONTEXT|LINE|COPY)/.test(l)).join(' ').replace(/postgres(ql)?:\/\/\S+/g, '[connexion]').slice(0, 400);

export const BIN = { pg_dump: process.env.PG_DUMP || 'pg_dump', psql: process.env.PSQL || 'psql', age: process.env.AGE || 'age', tar: 'tar' };

/** L'adresse de connexion passe par l'environnement : une ligne de commande est visible des autres programmes. */
export function pgEnv(url) {
  const u = new URL(url);
  return { PGHOST: u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: u.pathname.slice(1) || 'postgres',
    PGSSLMODE: u.searchParams.get('sslmode') || (['localhost', '127.0.0.1'].includes(u.hostname) ? 'prefer' : 'require'), PGCONNECT_TIMEOUT: '20' };
}
export const sql = async (url, q) => JSON.parse((await run(BIN.psql, ['-X', '-At', '-v', 'ON_ERROR_STOP=1', '-c', `select coalesce(json_agg(to_json(resultat.*)), '[]') from (${q}) resultat`], { env: pgEnv(url) })).toString() || '[]');

/** Nombre de lignes de chaque table sauvegardée : écrit dans la sauvegarde, comparé après restauration. */
export async function counts(url) {
  const tables = await sql(url, `select format('%I.%I', n.nspname, c.relname) as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind = 'r' and (n.nspname in ('public', 'private') or (n.nspname = 'auth' and c.relname in ('users', 'identities'))) order by 1`);
  const rows = await sql(url, tables.map(({ t }) => `select '${t}' as t, count(*)::int as n from ${t}`).join(' union all '));
  return Object.fromEntries(rows.map((r) => [r.t, r.n]).sort(([a], [b]) => (a < b ? -1 : 1)));
}

const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
/** fetch, avec trois nouveaux essais si le service est débordé ou injoignable. */
export async function get(url, opts = {}, pause = Number(process.env.RETRY_MS || 2000)) {
  for (let i = 0; ; i++) {
    let r;
    try { r = await fetch(url, { ...opts, signal: AbortSignal.timeout(120000) }); } catch { if (i === 3) throw new Error(`injoignable : ${new URL(url).host}`); }
    if (r && ((r.status !== 429 && r.status < 500) || i === 3)) return r;
    const after = Number(r?.headers.get('retry-after')) * 1000;
    await r?.body?.cancel(); await wait(Math.min(after || pause * 2 ** i, 60000));
  }
}

/** Empreinte calculée par Dropbox : sha256 des sha256 de chaque bloc de 4 Mo. */
export function contentHash(buf) {
  const h = createHash('sha256');
  for (let i = 0; i < buf.length; i += 4194304) h.update(createHash('sha256').update(buf.subarray(i, i + 4194304)).digest());
  return h.digest('hex');
}

/** Dropbox, limité au dossier de l'application. */
export async function dropbox({ key, secret, refresh }, base = {}) {
  const API = base.api || 'https://api.dropboxapi.com'; const CONTENT = base.content || 'https://content.dropboxapi.com';
  const fail = async (what, r) => new Error(`Dropbox, ${what} : ${r.status} ${(await r.text()).slice(0, 200)}`);
  const t = await get(`${API}/oauth2/token`, { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${key}:${secret}`).toString('base64')}` },
    body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh }) });
  if (!t.ok) throw new Error(`Dropbox refuse la connexion (${t.status}) : l’autorisation a peut-être été retirée`);
  const authorization = `Bearer ${(await t.json()).access_token}`;
  const call = (path, body) => get(`${API}/2/files/${path}`, { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return {
    async list(path) {
      const all = []; let r = await call('list_folder', { path, recursive: true, limit: 2000 });
      if (r.status === 409 && (await r.clone().text()).includes('not_found')) return all;
      for (;;) {
        if (!r.ok) throw await fail('liste', r);
        const d = await r.json(); all.push(...d.entries.filter((e) => e['.tag'] === 'file').map((e) => e.path_lower));
        if (!d.has_more) return all;
        r = await call('list_folder/continue', { cursor: d.cursor });
      }
    },
    async upload(path, buf) {
      if (buf.length > 150e6) throw new Error(`fichier de ${Math.round(buf.length / 1e6)} Mo : au-delà de 150 Mo, il faut adapter l’envoi`);
      const r = await get(`${CONTENT}/2/files/upload`, { method: 'POST', body: buf, headers: { authorization, 'content-type': 'application/octet-stream',
        'dropbox-api-arg': JSON.stringify({ path, mode: 'overwrite', mute: true }) } });
      if (!r.ok) throw await fail('envoi', r);
      if ((await r.json()).content_hash !== contentHash(buf)) throw new Error('Dropbox, envoi : le fichier reçu n’est pas identique');
    },
    async download(path) {
      const r = await get(`${CONTENT}/2/files/download`, { method: 'POST', headers: { authorization, 'dropbox-api-arg': JSON.stringify({ path }) } });
      if (r.status === 409 && (await r.clone().text()).includes('not_found')) return null;
      if (!r.ok) throw await fail('lecture', r);
      return Buffer.from(await r.arrayBuffer());
    },
    async remove(path) {
      const r = await call('delete_v2', { path });
      if (!r.ok && !(r.status === 409 && (await r.clone().text()).includes('not_found'))) throw await fail('suppression', r);
    },
  };
}
