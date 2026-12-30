// Agenda de garde : calcul pur, sans affichage ni réseau.
// Rien n'est stocké jour par jour : l'agenda se déduit des demandes acceptées
// (custody_requests, custody_answers), avec la même règle que private.custody_night
// (supabase/schema.sql, sections 30 et 32).
//
// Vocabulaire : un « soir » est la nuit qui commence ce jour-là, après l'heure
// du relais. Un parent est désigné par son numéro (slot), 1 ou 2.
// Les jours sont des textes 'AAAA-MM-JJ', calculés en UTC : aucun effet de
// l'heure d'été.

const DAY = 86400000;
const toMs = (ymd) => Date.parse(`${ymd}T00:00:00Z`);
export const addDays = (ymd, n) => new Date(toMs(ymd) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((toMs(b) - toMs(a)) / DAY);
/** 0 = lundi … 6 = dimanche. */
export const weekday = (ymd) => (new Date(toMs(ymd)).getUTCDay() + 6) % 7;
export const mondayOf = (ymd) => addDays(ymd, -weekday(ymd));

const within = (day, from, to) => !!from && day >= from && day < to;
/** Chez qui une demande de changement place les enfants ce soir-là ; null : elle n'en dit rien. */
export function changeNight(r, day) {
  if (within(day, r.start_on, r.end_on)) return r.to_slot;
  return within(day, r.swap_start, r.swap_end) ? 3 - r.to_slot : null;
}

/**
 * @param requests lignes de custody_requests
 * @param answers  lignes de custody_answers
 * @param periods  vacances scolaires (public.school_holidays) : [{ zone, kind, first_on, back_on }]
 * @returns {{ list, rhythms, changes, holidays, pending, periods }}  list : toutes les demandes, la
 *   plus récente en premier, avec status ('pending' | 'accepted' | 'refused' |
 *   'withdrawn') et answer ; rhythms, changes, holidays : acceptés, le dernier accepté en premier.
 */
export function buildCustody(requests, answers, periods = []) {
  const byRequest = new Map(answers.map((a) => [a.request_id, a]));
  const list = requests.map((r) => ({ ...r, answer: byRequest.get(r.id) || null, status: byRequest.get(r.id)?.decision || 'pending' }))
    .sort((a, b) => b.seq - a.seq);
  const accepted = list.filter((r) => r.status === 'accepted').sort((a, b) => b.answer.seq - a.answer.seq);
  return { list, rhythms: accepted.filter((r) => r.kind === 'rhythm'), changes: accepted.filter((r) => r.kind === 'change'),
    holidays: accepted.filter((r) => r.kind === 'holidays'), periods,
    pending: list.filter((r) => r.status === 'pending') };
}

/** Rythme en vigueur : le dernier accepté parmi ceux qui ont commencé. */
export const rhythmAt = (c, day) => c.rhythms.find((r) => r.start_on <= day) || null;

/** Sortes de vacances, dans l'ordre des règles de custody_requests.holidays. */
export const HOLIDAYS = [['toussaint', 'Toussaint'], ['noel', 'Noël'], ['hiver', 'Hiver'], ['printemps', 'Printemps'], ['ete', 'Été']];
const PARTS = { W: 1, H: 2, Q: 4 };
/** Partage des vacances en vigueur : le dernier accepté parmi ceux qui ont commencé. */
export const holidayRuleAt = (c, day) => c.holidays.find((r) => r.start_on <= day) || null;
/**
 * Ce qu'une règle (« H1 H2 R W1 Q1 ») donne pour une période : null (rythme habituel), ou
 * [{ from, to, slot }], d'un relais à l'autre. Dernier relais : la veille de la reprise.
 */
export function holidayParts(rules, p) {
  const rule = rules.split(' ')[HOLIDAYS.findIndex(([k]) => k === p.kind)];
  if (!rule || rule === 'R') return null;
  const parts = PARTS[rule[0]]; const even = Number(rule[1]); const year = Number(p.first_on.slice(0, 4));
  const n = daysBetween(p.first_on, p.back_on) - 1;
  const at = (i) => addDays(p.first_on, Math.ceil((n * i) / parts));
  return Array.from({ length: parts }, (_, i) => ({ from: at(i), to: at(i + 1), slot: (year + i) % 2 === 0 ? even : 3 - even }));
}
function holidayNight(c, day) {
  const r = holidayRuleAt(c, day);
  const p = r && c.periods.find((x) => x.zone === r.zone && day >= x.first_on && day < addDays(x.back_on, -1));
  return (p && holidayParts(r.holidays, p)?.find((x) => day >= x.from && day < x.to)?.slot) || null;
}

/** Jours fériés (métropole) d'une année : Map 'AAAA-MM-JJ' → nom. Affichés, sans effet sur la garde. */
export function publicHolidays(year) {
  // Pâques, calendrier grégorien (algorithme de Meeus).
  const a = year % 19; const b = Math.floor(year / 100); const c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const k = h + l - 7 * m + 114;
  const easter = `${year}-${String(Math.floor(k / 31)).padStart(2, '0')}-${String((k % 31) + 1).padStart(2, '0')}`;
  return new Map([[`${year}-01-01`, 'Jour de l’an'], [addDays(easter, 1), 'Lundi de Pâques'], [`${year}-05-01`, 'Fête du Travail'], [`${year}-05-08`, 'Victoire de 1945'],
    [addDays(easter, 39), 'Ascension'], [addDays(easter, 50), 'Lundi de Pentecôte'], [`${year}-07-14`, 'Fête nationale'], [`${year}-08-15`, 'Assomption'],
    [`${year}-11-01`, 'Toussaint'], [`${year}-11-11`, 'Armistice'], [`${year}-12-25`, 'Noël']]);
}

/** Chez qui sont les enfants ce soir-là (1, 2), ou null avant tout rythme. */
export function nightAt(c, day) {
  for (const r of c.changes) { const s = changeNight(r, day); if (s) return s; }
  const v = holidayNight(c, day);
  if (v) return v;
  const r = rhythmAt(c, day);
  return r ? Number(r.pattern[daysBetween(r.start_on, day) % r.pattern.length]) : null;
}
/** Heure du relais ce jour-là, 'HH:MM'. */
export const timeAt = (c, day) => rhythmAt(c, day)?.handover_time.slice(0, 5) ?? null;

/** Un chiffre par soir, de `from` à `to` (exclu), « - » sans rythme (comme private.custody_nights). */
export function nightsText(c, from, to) {
  let s = '';
  for (let d = from; d < to; d = addDays(d, 1)) s += nightAt(c, d) ?? '-';
  return s;
}
/** Nombre de soirs chez chacun, de `from` à `to` (exclu). */
export function countNights(c, from, to) {
  const n = { 1: 0, 2: 0 };
  for (const x of nightsText(c, from, to)) if (x !== '-') n[x]++;
  return n;
}

/** Relais de `from` à `to` (exclu) : [{ on, time, from, to }]. */
export function handovers(c, from, to) {
  const out = [];
  let prev = nightAt(c, addDays(from, -1));
  for (let d = from; d < to; d = addDays(d, 1)) {
    const s = nightAt(c, d);
    if (prev && s && s !== prev) out.push({ on: d, time: timeAt(c, d), from: prev, to: s });
    prev = s;
  }
  return out;
}

/**
 * Où sont les enfants maintenant, et le prochain relais (dans les 120 jours).
 * Avant l'heure du relais, ils sont encore là où ils ont dormi la veille.
 * @param time heure locale, 'HH:MM'
 */
export function whereNow(c, today, time) {
  const night = nightAt(c, today);
  if (!night) return null;
  const before = nightAt(c, addDays(today, -1));
  const slot = before && before !== night && time < timeAt(c, today) ? before : night;
  const next = handovers(c, today, addDays(today, 120)).find((x) => x.on > today || time < x.time) || null;
  return { slot, next };
}

/** Semaines (lundi à dimanche) qui couvrent un mois ; `month` : son premier jour. */
export function monthWeeks(month) {
  const weeks = [];
  for (let d = mondayOf(month); d.slice(0, 7) <= month.slice(0, 7); d = addDays(d, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(d, i)));
  }
  return weeks;
}

/** L'agenda a-t-il changé, sur ces soirs-là, depuis la demande ? Elle ne peut alors plus être acceptée. */
export const isStale = (c, r) => r.kind === 'change' && r.nights_before
  !== nightsText(c, r.start_on, r.end_on) + (r.swap_start ? nightsText(c, r.swap_start, r.swap_end) : '');
/** Soirs qui changent de parent : { main, swap }. */
export function movedNights(r) {
  const n = daysBetween(r.start_on, r.end_on);
  const count = (s, x) => [...s].filter((y) => y === String(x)).length;
  return { main: count(r.nights_before.slice(0, n), 3 - r.to_slot), swap: count(r.nights_before.slice(n), r.to_slot) };
}

/** Cycles de départ. `day` : jour du relais (0 = lundi) ; `first` : le parent qui a les enfants à ce relais, la première semaine. */
export const PRESETS = {
  alternate: (first, day) => Array.from({ length: 14 }, (_, i) => (i >= day && i < day + 7 ? first : 3 - first)).join(''),
  // Du vendredi au dimanche soir chez `first`, une semaine sur deux ; le reste du temps chez l'autre.
  weekend: (first) => Array.from({ length: 14 }, (_, i) => (i === 4 || i === 5 ? first : 3 - first)).join(''),
};

const DAYS_SHORT = ['lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.', 'dim.'];
/** Un cycle en toutes lettres, semaine par semaine : « du lun. au jeu. chez Bob, du ven. au dim. chez Alice ». */
export function describePattern(pattern, nameOf) {
  const weeks = [];
  for (let w = 0; w < pattern.length; w += 7) {
    const parts = [];
    for (let i = 0; i < 7;) {
      let j = i;
      while (j < 6 && pattern[w + j + 1] === pattern[w + i]) j++;
      const who = `chez ${nameOf(Number(pattern[w + i]))}`;
      parts.push(i === 0 && j === 6 ? `toute la semaine ${who}` : i === j ? `${DAYS_SHORT[i]} ${who}` : `du ${DAYS_SHORT[i]} au ${DAYS_SHORT[j]} ${who}`);
      i = j + 1;
    }
    weeks.push(parts.join(', '));
  }
  return weeks;
}

/** Une règle de vacances en toutes lettres : [[« Noël », « … »], …]. chezOf(slot) : « chez Alice ». */
export function describeHolidays(rules, chezOf) {
  return rules.split(' ').map((rule, i) => {
    const s = Number(rule[1]);
    return [HOLIDAYS[i][1], rule === 'R' ? 'rythme habituel'
      : rule[0] === 'W' ? `en entier ${chezOf(s)} les années paires, ${chezOf(3 - s)} les années impaires`
        : `${rule[0] === 'H' ? 'par moitié' : 'en quatre parts alternées'}, ${chezOf(s)} en premier les années paires, ${chezOf(3 - s)} les années impaires`];
  });
}
