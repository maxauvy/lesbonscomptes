// Un fichier de l'application a changé ? Le numéro de version doit avoir augmenté, sinon
// personne n'est prévenu de la mise à jour.   node tests/version.mjs origin/main
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const base = process.argv[2] || 'origin/main';
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' });
const read = (sw) => Number(sw.match(/lesbonscomptes-v(\d+)/)[1]);
const sw = readFileSync('sw.js', 'utf8');
const files = [...sw.match(/const SHELL = \[([^\]]+)\]/)[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).filter((f) => f !== './');
const changed = git('diff', '--name-only', base, '--', 'sw.js', ...files).trim().split('\n').filter(Boolean);
const [was, now] = [read(git('show', `${base}:sw.js`)), read(sw)];
if (changed.length && now <= was) {
  console.error(`Version ${now}, comme avant, alors que ces fichiers ont changé : ${changed.join(', ')}.\nAugmentez le numéro dans sw.js (CACHE) et dans app.js (VERSION).`);
  process.exit(1);
}
console.log(changed.length ? `Version ${was} → ${now}.` : 'Aucun fichier de l’application n’a changé.');
