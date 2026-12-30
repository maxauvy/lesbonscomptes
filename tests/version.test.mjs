// Le numéro affiché par l'application est celui que le service worker met en ligne.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
test('version : même numéro dans app.js et sw.js, et tous les fichiers chargés sont disponibles hors ligne', () => {
  const sw = read('sw.js'); const app = read('app.js');
  assert.equal(app.match(/^const VERSION = (\d+);/m)[1], sw.match(/const CACHE = 'lesbonscomptes-v(\d+)'/)[1]);
  const shell = [...sw.match(/const SHELL = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  for (const f of shell.filter((x) => x !== './')) assert.ok(existsSync(new URL(`../${f}`, import.meta.url)), f);
  for (const f of ['app.js', 'releve.js', 'agenda.js', 'ledger.js']) for (const [, dep] of read(f).matchAll(/from '\.\/([\w.-]+)'/g)) assert.ok(shell.includes(dep), `${f} charge ${dep}, absent de SHELL`);
});
