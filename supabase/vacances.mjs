// Dates officielles des vacances scolaires, prêtes à coller dans private.school_holidays().
//   node supabase/vacances.mjs
// À relancer quand le ministère publie une nouvelle année (README, « Ajouter une année de vacances »).
// Source : data.education.gouv.fr, jeu « fr-en-calendrier-scolaire » (Licence Ouverte).
const ZONES = { 'Zone A': 'A', 'Zone B': 'B', 'Zone C': 'C', Corse: 'Corse' };
const KINDS = [[/Toussaint/, 'toussaint'], [/Noël/, 'noel'], [/Hiver/, 'hiver'], [/Printemps/, 'printemps'], [/^Vacances d.Été/, 'ete']];
const SINCE = process.argv[2] || '2026-07-01';

const where = `zones in (${Object.keys(ZONES).map((z) => `"${z}"`).join(',')}) and start_date >= date'${SINCE}'`;
const r = await fetch(`https://data.education.gouv.fr/api/explore/v2.1/catalog/datasets/fr-en-calendrier-scolaire/exports/json?where=${encodeURIComponent(where)}`);
if (!r.ok) throw new Error(`data.education.gouv.fr répond ${r.status}`);

const paris = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Europe/Paris' });
const plus = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const out = new Map();
for (const x of await r.json()) {
  const kind = KINDS.find(([re]) => re.test(x.description))?.[1];
  // « Début des Vacances d’Été » : la reprise n'est pas encore publiée. Les enseignants reprennent plus tôt.
  if (!kind || x.population === 'Enseignants') continue;
  const [start, back] = [paris(x.start_date), paris(x.end_date)];
  if (Date.parse(back) - Date.parse(start) < 7 * 864e5) continue;
  // Un samedi : les cours finissent la veille au soir pour la plupart des enfants.
  const first = new Date(`${start}T00:00:00Z`).getUTCDay() === 6 ? plus(start, -1) : start;
  const key = `${ZONES[x.zones]} ${first}`;
  const row = `    ('${ZONES[x.zones]}', '${kind}', date '${first}', date '${back}')`;
  // Une même zone regroupe plusieurs académies : elles doivent donner les mêmes dates.
  if (out.has(key) && out.get(key) !== row) throw new Error(`dates différentes dans une même zone : ${key}`);
  out.set(key, row);
}
console.log([...out].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row).join(',\n'));
