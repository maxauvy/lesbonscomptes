// Le flux iCalendar de l'agenda de garde (supabase/functions/agenda).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calendar, fold, handle, serverKey } from '../supabase/functions/agenda/handler.js';

const token = 'a1'.repeat(32);
const feed = { space: '0123456789abcdef', version: 7, updated_at: '2026-12-30T09:15:42.123+00:00', stays: [
  { who: 'Léa', start_on: '2026-12-28', start_time: '18:30', end_on: '2027-01-04', end_time: '18:30' },
  { who: 'Jean; \\Luc,\r\nBEGIN:VEVENT', start_on: '2027-01-04', start_time: '18:30', end_on: '2027-01-11', end_time: '09:00' }] };
const env = { url: 'https://p.supabase.co', key: 'sb_secret_x' };
const ask = (path = `/functions/v1/agenda/${token}.ics`, o = {}) => new Request(`https://x.fr${path}`, o);
const from = (body, status = 200) => { const calls = []; const send = async (...a) => { calls.push(a); return new Response(JSON.stringify(body), { status }); }; send.calls = calls; return send; };

test('calendrier : format iCalendar, heure de Paris, texte échappé', () => {
  const ics = calendar(feed);
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n') && ics.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!/[^\r]\n/.test(ics) && ics.split('\r\n').every((l) => Buffer.byteLength(l) <= 75));
  const lines = ics.replace(/\r\n /g, '').split('\r\n');
  for (const l of ['DTSTART;TZID=Europe/Paris:20261228T183000', 'DTEND;TZID=Europe/Paris:20270111T090000', 'DTSTAMP:20261230T091542Z', 'SEQUENCE:7',
    'UID:garde-2026-12-28-0123456789abcdef@lesbonscomptes', 'SUMMARY:Enfants chez Léa', 'SUMMARY:Enfants chez Jean\\; \\\\Luc\\,\\nBEGIN:VEVENT']) assert.ok(lines.includes(l), l);
  assert.equal(lines.filter((l) => l === 'BEGIN:VEVENT').length, 2);                         // un prénom n'injecte rien
  assert.equal(calendar({ ...feed, stays: [] }).match(/VEVENT/), null);
  const long = `SUMMARY:${'é🎒'.repeat(60)}`;
  assert.equal(fold(long).replaceAll('\r\n ', ''), long); assert.ok(fold(long).split('\r\n').every((l) => Buffer.byteLength(l) <= 75 && !l.includes('\ufffd')));
});

test('calendrier : lecture seule, secret obligatoire, et rien à retélécharger sans changement', async () => {
  const send = from(feed);
  const r = await handle(ask(), env, send);
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'text/calendar; charset=utf-8'); assert.equal(await r.text(), calendar(feed));
  const [url, o] = send.calls[0];
  assert.equal(url, 'https://p.supabase.co/rest/v1/rpc/custody_feed'); assert.deepEqual(JSON.parse(o.body), { p_token: token });
  assert.equal(o.headers.apikey, 'sb_secret_x'); assert.ok(!('authorization' in o.headers));
  await handle(ask(), { ...env, key: 'eyJancienne' }, send); assert.equal(send.calls[1][1].headers.authorization, 'Bearer eyJancienne');

  const etag = r.headers.get('etag');
  for (const v of [etag, `W/${etag}`, `"autre", ${etag}`]) {
    const same = await handle(ask(undefined, { headers: { 'if-none-match': v } }), env, from(feed));
    assert.equal(same.status, 304); assert.equal(await same.text(), ''); assert.equal(same.headers.get('etag'), etag);
  }
  assert.equal((await handle(ask(undefined, { headers: { 'if-none-match': etag } }), env, from({ ...feed, version: 8 }))).status, 200);
  const head = await handle(ask(undefined, { method: 'HEAD' }), env, from(feed)); assert.equal(head.status, 200); assert.equal(await head.text(), '');

  const none = from(feed);
  for (const p of ['/functions/v1/agenda', '/functions/v1/agenda/', '/functions/v1/agenda/court.ics', `/functions/v1/agenda/${token}0.ics`, `/functions/v1/agenda/${token}.ics/x`, `/functions/v1/agenda?k=${token}`]) assert.equal((await handle(ask(p), env, none)).status, 404, p);
  for (const method of ['POST', 'PUT', 'DELETE']) assert.equal((await handle(ask(undefined, { method }), env, none)).status, 405);
  assert.equal((await handle(ask(), { url: env.url }, none)).status, 500);
  assert.equal(none.calls.length, 0);                                                          // aucun refus n'a touché à la base
});

test('calendrier : lien coupé 404, panne 503 (jamais un agenda vide)', async () => {
  assert.equal((await handle(ask(), env, from(null))).status, 404);
  for (const send of [from({ message: 'interne' }, 500), from({ message: 'introuvable' }, 404), async () => { throw new Error('réseau'); }]) {
    const r = await handle(ask(), env, send); assert.equal(r.status, 503); assert.ok(!(await r.text()).includes('interne'));
  }
  assert.equal(serverKey((k) => ({ SUPABASE_SECRET_KEYS: '{"default":"a"}' })[k]), 'a'); assert.equal(serverKey((k) => ({ SUPABASE_SERVICE_ROLE_KEY: 'c' })[k]), 'c');
});
