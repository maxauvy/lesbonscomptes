import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDays, weekday, mondayOf, buildCustody, nightAt, timeAt, nightsText, countNights, handovers, whereNow, monthWeeks,
  isStale, movedNights, PRESETS, describePattern, holidayParts, publicHolidays, describeHolidays } from '../agenda.js';

let seq = 0;
const rhythm = (start_on, pattern, time = '18:00:00') => ({ id: `r${++seq}`, seq, kind: 'rhythm', start_on, pattern, handover_time: time });
const change = (start_on, end_on, to_slot, o = {}) => ({ id: `r${++seq}`, seq, kind: 'change', start_on, end_on, to_slot, swap_start: null, swap_end: null, ...o });
const yes = (r, decision = 'accepted') => ({ id: `a${++seq}`, seq, request_id: r.id, decision });
const make = (...rs) => buildCustody(rs, rs.map((r) => yes(r)));

test('agenda : jours et semaines, heure d’été et année à 53 semaines comprises', () => {
  assert.equal(addDays('2027-03-27', 1), '2027-03-28'); assert.equal(addDays('2027-03-28', 1), '2027-03-29');
  assert.equal(weekday('2026-12-28'), 0); assert.equal(weekday('2027-01-03'), 6); assert.equal(mondayOf('2027-01-01'), '2026-12-28');
  const w = monthWeeks('2027-02-01');
  assert.deepEqual([w.length, w[0][0], w[3][6]], [4, '2027-02-01', '2027-02-28']);
  assert.deepEqual([monthWeeks('2027-01-01').length, monthWeeks('2027-01-01')[0][0]], [5, '2026-12-28']);
  assert.equal(monthWeeks('2026-12-01').at(-1)[6], '2027-01-03');
});

test('agenda : vraie alternance, y compris de la semaine 53 à la semaine 1', () => {
  const c = make(rhythm('2026-12-21', PRESETS.alternate(1, 0)));
  assert.equal(nightsText(c, '2026-12-21', '2027-01-18'), '1111111222222211111112222222');
  assert.equal(nightAt(c, '2026-12-20'), null);
  assert.equal(nightsText(c, '2026-12-19', '2026-12-22'), '--1');
  assert.deepEqual(countNights(c, '2026-12-19', '2027-01-04'), { 1: 7, 2: 7 });
});

test('agenda : cycles de départ et description', () => {
  assert.equal(PRESETS.alternate(2, 4), '11112222222111');
  assert.equal(PRESETS.weekend(2), '11112211111111');
  const name = (s) => ({ 1: 'Alice', 2: 'Bob' })[s];
  assert.deepEqual(describePattern('11112211111111', name), ['du lun. au jeu. chez Alice, du ven. au sam. chez Bob, dim. chez Alice', 'toute la semaine chez Alice']);
});

test('agenda : un changement et son échange passent devant le rythme ; le dernier accepté l’emporte', () => {
  const r = rhythm('2027-01-04', PRESETS.alternate(1, 0));
  const ch = change('2027-01-08', '2027-01-10', 2, { swap_start: '2027-01-15', swap_end: '2027-01-17', nights_before: '1122' });
  const waiting = buildCustody([r, ch], [yes(r)]);
  assert.equal(nightAt(waiting, '2027-01-08'), 1);                             // sans réponse, rien ne change
  assert.equal(isStale(waiting, ch), false); assert.deepEqual(movedNights(ch), { main: 2, swap: 2 });
  assert.equal(waiting.pending.length, 1);
  assert.equal(nightAt(buildCustody([r, ch], [yes(r), yes(ch, 'refused')]), '2027-01-08'), 1);

  const c = make(r, ch);
  assert.equal(nightsText(c, '2027-01-04', '2027-01-18'), '11112212222112');
  assert.equal(isStale(c, ch), true);
  // Un nouveau rythme ne défait pas un changement déjà accepté ; un autre changement, si.
  const r2 = rhythm('2027-01-04', '2222222', '08:30:00');
  assert.equal(nightsText(make(r, ch, r2), '2027-01-04', '2027-01-18'), '22222222222112');
  assert.equal(nightAt(make(r, ch, r2, change('2027-01-15', '2027-01-16', 2)), '2027-01-15'), 2);
  // L'ordre des réponses compte, pas celui des demandes.
  const [a, b] = [change('2027-01-08', '2027-01-09', 1), change('2027-01-08', '2027-01-09', 2)];
  assert.equal(nightAt(buildCustody([r, a, b], [yes(r), yes(b), yes(a)]), '2027-01-08'), 1);
});

test('agenda : un rythme plus récent s’applique à partir de son début, sans toucher à avant', () => {
  const c = make(rhythm('2027-01-04', '1111111'), rhythm('2027-02-01', '2222222', '09:00:00'));
  assert.deepEqual([nightAt(c, '2027-01-31'), nightAt(c, '2027-02-01')], [1, 2]);
  assert.deepEqual([timeAt(c, '2027-01-31'), timeAt(c, '2027-02-01')], ['18:00', '09:00']);
  assert.deepEqual(handovers(c, '2027-01-04', '2027-03-01'), [{ on: '2027-02-01', time: '09:00', from: 1, to: 2 }]);
});

test('agenda : où sont les enfants maintenant, avant et après l’heure du relais', () => {
  const c = make(rhythm('2027-01-04', PRESETS.alternate(1, 4)));               // relais le vendredi 18 h
  assert.deepEqual(whereNow(c, '2027-01-08', '17:59'), { slot: 2, next: { on: '2027-01-08', time: '18:00', from: 2, to: 1 } });
  assert.deepEqual(whereNow(c, '2027-01-08', '18:00'), { slot: 1, next: { on: '2027-01-15', time: '18:00', from: 1, to: 2 } });
  assert.equal(whereNow(c, '2027-01-01', '10:00'), null);
  assert.deepEqual(whereNow(make(rhythm('2027-01-04', '1111111')), '2027-01-05', '10:00'), { slot: 1, next: null });
});

const NOEL = { zone: 'A', kind: 'noel', first_on: '2026-12-18', back_on: '2027-01-04' };
const HIVER = { zone: 'A', kind: 'hiver', first_on: '2027-02-12', back_on: '2027-03-01' };
const ETE = { zone: 'A', kind: 'ete', first_on: '2027-07-02', back_on: '2027-09-02' };
const holidays = (start_on, rules, zone = 'A') => ({ id: `r${++seq}`, seq, kind: 'holidays', start_on, zone, holidays: rules });

test('vacances : moitiés, période entière, quarts, et alternance selon l’année', () => {
  assert.deepEqual(holidayParts('R H1 R R R', NOEL), [{ from: '2026-12-18', to: '2026-12-26', slot: 1 }, { from: '2026-12-26', to: '2027-01-03', slot: 2 }]);   // 2026, paire
  assert.deepEqual(holidayParts('R R H1 R R', HIVER).map((x) => x.slot), [2, 1]);                                                                              // 2027, impaire
  assert.deepEqual(holidayParts('R R W1 R R', HIVER), [{ from: '2027-02-12', to: '2027-02-28', slot: 2 }]);
  const q = holidayParts('R R R R Q2', ETE);
  assert.deepEqual(q.map((x) => x.slot), [1, 2, 1, 2]); assert.equal(q[0].from, '2027-07-02'); assert.equal(q[3].to, '2027-09-01');
  q.slice(1).forEach((x, i) => assert.equal(x.from, q[i].to));
  assert.equal(holidayParts('H1 R H1 H1 H1', NOEL), null);
});

test('vacances : devant le rythme, derrière un changement accepté, et seulement après leur début', () => {
  const r = rhythm('2026-11-30', '1111111');
  const v = holidays('2026-12-18', 'R W2 R H1 R');
  const ch = change('2026-12-24', '2026-12-26', 1, { nights_before: '22' });
  const all = [r, v, ch]; const c = buildCustody(all, all.map((x) => yes(x)), [NOEL, HIVER, { ...HIVER, zone: 'B', first_on: '2027-02-19', back_on: '2027-03-08' }]);
  assert.equal(nightsText(c, '2026-12-17', '2027-01-05'), '1222222112222222211');       // la veille de la reprise : rythme
  assert.equal(nightAt(c, '2027-02-20'), 1);
  assert.equal(nightAt(buildCustody(all, [yes(r)], [NOEL]), '2026-12-20'), 1);            // sans réponse, rien ne change
  // Un nouveau partage remplace l'ancien en entier, zone comprise.
  const v2 = holidays('2027-02-19', 'W1 W1 W1 W1 W1', 'B'); const more = buildCustody([...all, v2], [...all, v2].map((x) => yes(x)), c.periods);
  assert.equal(nightAt(more, '2027-02-13'), 1); assert.equal(nightAt(more, '2027-03-01'), 2); assert.equal(nightAt(more, '2026-12-20'), 2);
});

test('jours fériés : Pâques et les fêtes qui en dépendent', () => {
  for (const [y, monday, ascension, pentecost] of [[2026, '2026-04-06', '2026-05-14', '2026-05-25'], [2027, '2027-03-29', '2027-05-06', '2027-05-17'], [2028, '2028-04-17', '2028-05-25', '2028-06-05'], [2038, '2038-04-26', '2038-06-03', '2038-06-14']]) {
    const f = publicHolidays(y); assert.equal(f.size, 11);
    assert.deepEqual([f.get(monday), f.get(ascension), f.get(pentecost)], ['Lundi de Pâques', 'Ascension', 'Lundi de Pentecôte'], y);
  }
  assert.deepEqual(describeHolidays('R H1 W2 R Q1', (s) => `chez ${'?AB'[s]}`).map(([, t]) => t), ['rythme habituel', 'par moitié, chez A en premier les années paires, chez B les années impaires',
    'en entier chez B les années paires, chez A les années impaires', 'rythme habituel', 'en quatre parts alternées, chez A en premier les années paires, chez B les années impaires']);
});
