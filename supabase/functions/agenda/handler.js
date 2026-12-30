// L'agenda de garde au format iCalendar (RFC 5545), pour un calendrier abonné.
//   GET …/functions/v1/agenda/SECRET.ics      les deux parents
//   GET …/functions/v1/agenda/SECRET-1.ics    seulement chez le parent 1 (ou 2) : un calendrier
//                                             abonné n'a qu'une couleur, il en faut donc deux.
// Lecture seule. Le secret de l'adresse est la seule autorisation : la base n'en
// garde que l'empreinte, et ne rend rien pour un lien inconnu ou coupé.
const PATH = /\/([0-9a-f]{64})(?:-([12]))?(\.ics)?$/;
// Les couleurs de l'application : un nom CSS (RFC 7986), et la valeur exacte que lisent les calendriers d'Apple.
const COLORS = { 1: ['teal', '#13777A'], 2: ['goldenrod', '#E2A21F'] };

/** Nouvelles clés (SUPABASE_SECRET_KEYS, JSON) ou ancienne (service_role). */
export function serverKey(get) {
  try { const all = JSON.parse(get('SUPABASE_SECRET_KEYS')); const k = all.default || Object.values(all)[0]; if (k) return k; } catch { /* anciennes clés */ }
  return get('SUPABASE_SERVICE_ROLE_KEY');
}

const escape = (s) => String(s).replace(/[\\;,]/g, '\\$&').replace(/\r\n|\r|\n/g, '\\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
// 75 octets au plus par ligne, sans couper un caractère en deux.
const bytes = new TextEncoder();
export function fold(line) {
  let out = ''; let n = 0;
  for (const c of line) {
    const k = bytes.encode(c).length;
    if (n + k > 75) { out += '\r\n '; n = 1; }
    out += c; n += k;
  }
  return out;
}
const local = (day, time) => `${day.replaceAll('-', '')}T${time.replace(':', '')}00`;
const PARIS = ['BEGIN:VTIMEZONE', 'TZID:Europe/Paris',
  'BEGIN:DAYLIGHT', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'TZNAME:CEST', 'DTSTART:19700329T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'TZNAME:CET', 'DTSTART:19701025T030000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD',
  'END:VTIMEZONE'];

/** feed : ce que rend public.custody_feed ; slot : un seul parent (1 ou 2), ou rien pour les deux. Même agenda, même texte : l'empreinte (ETag) en dépend. */
export function calendar(feed, slot = null) {
  const stamp = new Date(feed.updated_at).toISOString().replace(/[-:]|\.\d+/g, '');
  const name = slot ? `Garde · chez ${feed.parents[slot]}` : 'Garde des enfants';
  const color = slot ? [`COLOR:${COLORS[slot][0]}`, `X-APPLE-CALENDAR-COLOR:${COLORS[slot][1]}`] : [];
  const events = feed.stays.filter((s) => !slot || s.slot === slot).flatMap((s) => ['BEGIN:VEVENT',
    `UID:garde-${s.start_on}-${feed.space}@lesbonscomptes`, `DTSTAMP:${stamp}`, `LAST-MODIFIED:${stamp}`, `SEQUENCE:${feed.version}`,
    `DTSTART;TZID=Europe/Paris:${local(s.start_on, s.start_time)}`, `DTEND;TZID=Europe/Paris:${local(s.end_on, s.end_time)}`,
    `SUMMARY:${escape(`Enfants chez ${s.who}`)}`,
    'TRANSP:TRANSPARENT', 'END:VEVENT']);                                  // n'occupe pas la personne abonnée
  return `${['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Les Bons Comptes//Agenda de garde//FR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `NAME:${escape(name)}`, `X-WR-CALNAME:${escape(name)}`, ...color, 'X-WR-TIMEZONE:Europe/Paris',
    'REFRESH-INTERVAL;VALUE=DURATION:PT4H', 'X-PUBLISHED-TTL:PT4H', ...PARIS, ...events, 'END:VCALENDAR'].map(fold).join('\r\n')}\r\n`;
}

const reply = (status, text, headers = {}) => new Response(text, { status, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-robots-tag': 'noindex', ...headers } });

/** env : { url, key } */
export async function handle(req, env, send = fetch) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return reply(405, 'Lecture seule.', { allow: 'GET, HEAD' });
  if (!env.url || !env.key) return reply(500, 'Fonction non configurée.');
  const [, token, only] = new URL(req.url).pathname.match(PATH) || [];
  const slot = Number(only) || null;
  if (!token) return reply(404, 'Lien inconnu.');
  const headers = { apikey: env.key, 'content-type': 'application/json' };
  if (env.key.startsWith('ey')) headers.authorization = `Bearer ${env.key}`;       // ancienne clé : un JWT
  // Une panne n'est jamais un 404 : le calendrier garderait alors ce qu'il a, au lieu de se vider.
  let feed;
  try {
    const r = await send(`${env.url}/rest/v1/rpc/custody_feed`, { method: 'POST', headers, body: JSON.stringify({ p_token: token }) });
    if (!r.ok) throw new Error(String(r.status));
    feed = await r.json();
  } catch { return reply(503, 'Agenda momentanément indisponible.', { 'retry-after': '600' }); }
  if (!feed) return reply(404, 'Lien inconnu ou désactivé.');
  // Base pas encore à jour (migration 028) : une panne passagère, pas un agenda vide.
  if (slot && !feed.parents?.[slot]) return reply(503, 'Agenda momentanément indisponible.', { 'retry-after': '600' });
  const body = calendar(feed, slot);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.encode(body)));
  const etag = `"${[...hash.slice(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('')}"`;
  const cache = { etag, 'cache-control': 'private, no-cache', 'x-robots-tag': 'noindex' };
  // Rien de neuf : le calendrier ne retélécharge pas l'agenda.
  if ((req.headers.get('if-none-match') || '').split(',').some((t) => t.trim().replace(/^W\//, '') === etag)) return new Response(null, { status: 304, headers: cache });
  return new Response(req.method === 'HEAD' ? null : body, { status: 200, headers: { ...cache, 'content-type': 'text/calendar; charset=utf-8', 'content-disposition': 'inline; filename="garde.ics"' } });
}
