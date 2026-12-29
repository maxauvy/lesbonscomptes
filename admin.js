// Espace administrateur (admin.html). Cette page n'accorde rien : chaque fonction
// admin_* de la base vérifie elle-même que le compte est administrateur.
// Session à part de celle de l'application, et oubliée à la fermeture de l'onglet.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const root = document.getElementById('admin');
const IDLE = 30 * 60 * 1000;                       // déconnexion après 30 minutes sans activité
const A = { screen: 'loading', msg: null, busy: false, email: '', factor: null, search: '', data: null };
let sb;

// Le texte passe toujours par des nœuds texte : une adresse ne peut pas devenir du HTML.
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(9).filter((x) => x != null && x !== false));
  return el;
}

const ERR = {
  not_admin: 'Ce compte n’est pas administrateur.',
  mfa_required: 'Le code de sécurité est nécessaire. Reconnectez-vous.',
  not_authenticated: 'Votre session a expiré. Reconnectez-vous.',
  PGRST202: 'La base n’est pas à jour : passez la migration 020 (README, « Espace administrateur »).',
  mfa_verification_failed: 'Ce code n’est pas le bon. Saisissez celui qui s’affiche en ce moment.',
  otp_expired: 'Ce code est faux ou a expiré.',
  over_email_send_rate_limit: 'Trop de codes demandés. Attendez quelques minutes.',
};
const errText = (e) => ERR[Object.keys(ERR).find((k) => e.code === k || String(e.message).includes(k))] || `Une erreur est survenue : ${e.message}`;
const fail = (e) => { A.msg = errText(e); };

async function busy(fn) {
  if (A.busy) return;
  A.busy = true; A.msg = null;
  for (const b of root.querySelectorAll('button')) b.disabled = true;
  try { await fn(); } catch (e) { fail(e); } finally { A.busy = false; render(); }
}

// ---------------------------------------------------------------- connexion
async function route() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { A.screen = 'login'; return; }
  A.email = session.user.email;
  const { data: aal, error } = await sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (error) throw error;
  if (aal.currentLevel === 'aal2') return load();
  if (aal.nextLevel === 'aal2') { A.screen = 'code'; return; }
  const { data: f } = await sb.auth.mfa.listFactors();
  for (const x of (f?.all || []).filter((y) => y.status === 'unverified')) await sb.auth.mfa.unenroll({ factorId: x.id });
  const { data, error: e2 } = await sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: `Administration ${Math.random().toString(36).slice(2, 6)}` });
  if (e2) throw e2;
  A.factor = data; A.screen = 'enroll';
}
async function load() {
  const [o, s, l] = await Promise.all([sb.rpc('admin_overview'), sb.rpc('admin_spaces', { p_search: A.search }), sb.rpc('admin_lone_accounts')]);
  const error = o.error || s.error || l.error;
  if (error) { A.data = null; A.screen = String(error.message).includes('not_admin') ? 'denied' : 'error'; fail(error); return; }
  A.data = { overview: o.data, spaces: s.data, lone: l.data, at: new Date() }; A.screen = 'main';
}
async function signOut() { await sb.auth.signOut({ scope: 'local' }); Object.assign(A, { screen: 'login', data: null, factor: null, search: '', email: '' }); }

const card = (...kids) => h('main', { class: 'adm-login card stack' }, h('p', { class: 'muted small' }, 'Les Bons Comptes · Administration'), ...kids);
const message = () => (A.msg ? h('p', { class: 'adm-err', role: 'alert' }, A.msg) : null);
const outBtn = () => h('button', { type: 'button', class: 'btn link', onclick: () => busy(signOut) }, 'Se déconnecter');
function form(label, attrs, submit, fn) {
  return h('form', { class: 'stack', onsubmit: (ev) => { ev.preventDefault(); const v = String(new FormData(ev.target).get('v')).trim(); busy(() => fn(v)); } },
    h('label', { class: 'adm-field' }, h('span', {}, label), h('input', { name: 'v', required: true, autofocus: true, ...attrs })),
    h('button', { class: 'btn primary' }, submit));
}
const CODE = { inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9 ]{6,10}' };
const digits = (v) => v.replace(/\s/g, '');

const screens = {
  loading: () => card(h('p', {}, 'Chargement…')),
  login: () => card(h('h1', {}, 'Administration'), message(),
    form('Adresse e-mail', { type: 'email', autocomplete: 'email', value: A.email }, 'Recevoir un code', async (v) => {
      const { error } = await sb.auth.signInWithOtp({ email: v.toLowerCase(), options: { shouldCreateUser: true } });
      if (error) throw error;
      A.email = v.toLowerCase(); A.screen = 'mail';
    })),
  mail: () => card(h('h1', {}, 'Vérifiez vos e-mails'), message(), h('p', {}, 'Un code a été envoyé à ', h('strong', {}, A.email), '.'),
    form('Code reçu par e-mail', CODE, 'Se connecter', async (v) => {
      const { error } = await sb.auth.verifyOtp({ email: A.email, token: digits(v), type: 'email' });
      if (error) throw error;
      await route();
    }), h('button', { type: 'button', class: 'btn link', onclick: () => { A.screen = 'login'; A.msg = null; render(); } }, 'Changer d’adresse')),
  code: () => card(h('h1', {}, 'Code de sécurité'), message(),
    form('Code affiché par votre application de codes', CODE, 'Valider', async (v) => {
      const { data: f, error: e } = await sb.auth.mfa.listFactors();
      if (e) throw e;
      let error;
      for (const { id } of f.totp.filter((x) => x.status === 'verified')) {
        ({ error } = await sb.auth.mfa.challengeAndVerify({ factorId: id, code: digits(v) }));
        if (error?.code !== 'mfa_verification_failed') break;
      }
      if (error) throw error;
      await route();
    }), outBtn()),
  enroll: () => card(h('h1', {}, 'Sécuriser ce compte'), message(),
    h('p', {}, 'Scannez ce QR code avec votre application de codes, puis saisissez le code affiché.'),
    h('div', { class: 'qr' }, h('img', { src: A.factor.totp.qr_code, alt: 'QR code à scanner', width: 200, height: 200 })),
    h('details', {}, h('summary', {}, 'Saisir la clé à la main'), h('code', { class: 'secret' }, A.factor.totp.secret)),
    form('Code à 6 chiffres', CODE, 'Activer', async (v) => {
      const { error } = await sb.auth.mfa.challengeAndVerify({ factorId: A.factor.id, code: digits(v) });
      if (error) throw error;
      A.factor = null; await route();
    }), outBtn()),
  denied: () => card(h('h1', {}, 'Accès refusé'), h('p', {}, h('strong', {}, A.email), ' n’est pas administrateur.'),
    h('p', { class: 'muted' }, 'Un administrateur s’ajoute uniquement depuis la base (README, « Espace administrateur »).'),
    h('button', { type: 'button', class: 'btn', onclick: () => busy(load) }, 'Réessayer'), outBtn()),
  error: () => card(h('h1', {}, 'Impossible d’afficher la page'), message(),
    h('button', { type: 'button', class: 'btn', onclick: () => busy(route) }, 'Réessayer'), outBtn()),
  main: viewMain,
};

// ---------------------------------------------------------------- consultation
const nb = (n) => Number(n || 0).toLocaleString('fr-FR');
const size = (b) => (b >= 1e6 ? `${(b / 1e6).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mo` : `${nb(Math.ceil((b || 0) / 1e3))} ko`);
const day = (d) => (d ? new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : 'jamais');
const stamp = (d) => new Date(d).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const tile = (value, label, hint) => h('div', { class: 'adm-tile' }, h('strong', {}, value), h('span', {}, label), hint ? h('small', {}, hint) : null);
const status = (s) => (s.ended_at ? 'Fermé' : s.parents.length < 2 ? 'En attente' : 'À deux');

function table(caption, heads, rows) {
  return h('table', { class: 'adm-table' }, h('caption', { class: 'adm-hidden' }, caption),
    h('thead', {}, h('tr', {}, heads.map((x) => h('th', { scope: 'col' }, x)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => h('td', { 'data-label': heads[i] }, h('div', {}, c)))))));
}
const more = (d) => (d.total > d.rows.length ? h('p', { class: 'muted small' }, `Les ${d.rows.length} premiers sur ${nb(d.total)}. Affinez la recherche pour voir les autres.`) : null);

function viewMain() {
  const { overview: o, spaces, lone, at } = A.data;
  const max = Math.max(1, ...o.weeks.map((w) => w.n));
  const bar = (n) => { const b = h('span', { class: 'adm-bar', 'aria-hidden': 'true' }); b.style.width = `${(n / max) * 100}%`; return b; };
  return h('main', { class: 'adm-page' },
    h('header', { class: 'adm-top' }, h('h1', {}, 'Administration'),
      h('div', {}, h('button', { type: 'button', class: 'btn', onclick: () => busy(load) }, 'Actualiser'), outBtn())),
    h('p', { class: 'muted small' }, `${A.email} · chiffres de ${at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`), message(),

    h('section', { class: 'panel' }, h('h2', {}, 'Vue d’ensemble'), h('div', { class: 'adm-tiles' },
      tile(nb(o.accounts), 'comptes', `dont ${nb(lone.total)} sans espace`),
      tile(nb(o.spaces), 'espaces', `${nb(o.pairs)} à deux, ${nb(o.waiting)} en attente, ${nb(o.ended)} fermé${o.ended > 1 ? 's' : ''}`),
      tile(nb(o.active), 'espaces actifs', 'sur 30 jours'),
      tile(size(o.bytes), 'de justificatifs', `${nb(o.files)} fichiers`),
      tile(nb(o.invitations + o.reminders), 'e-mails sur 30 jours', `${nb(o.invitations)} invitations, ${nb(o.reminders)} rappels. Codes de connexion non comptés.`),
      tile(nb(o.pushes), 'notifications', 'sur 30 jours'))),

    h('div', { class: 'adm-two' },
      h('section', { class: 'panel' }, h('h2', {}, 'Espaces créés par semaine'),
        h('table', { class: 'adm-weeks' }, h('tbody', {}, o.weeks.map((w) => h('tr', {},
          h('th', { scope: 'row' }, new Date(`${w.start}T12:00:00`).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })),
          h('td', {}, bar(w.n)), h('td', {}, nb(w.n))))))),
      h('section', { class: 'panel' }, h('h2', {}, 'Envois en échec'),
        o.failures === null ? h('p', { class: 'muted' }, 'Information indisponible : l’envoi depuis la base n’est pas activé.')
          : o.failures.length ? h('ul', { class: 'adm-fails' }, o.failures.map((f) => h('li', {}, `${f.kind[0].toUpperCase()}${f.kind.slice(1)}, ${stamp(f.at)} : ${f.status ? `refusé (${f.status})` : 'pas de réponse'}`)))
            : h('p', {}, 'Aucun.'),
        h('p', { class: 'muted small' }, 'Les réponses ne sont gardées que quelques heures.'))),

    h('section', { class: 'panel' }, h('h2', {}, `Espaces (${nb(spaces.total)})`),
      h('form', { class: 'adm-search', role: 'search', onsubmit: (ev) => { ev.preventDefault(); A.search = String(new FormData(ev.target).get('q')).trim(); busy(load); } },
        h('input', { type: 'search', name: 'q', value: A.search, placeholder: 'Adresse d’un parent', 'aria-label': 'Rechercher par adresse', autocomplete: 'off' }), h('button', { class: 'btn' }, 'Rechercher')),
      spaces.rows.length ? table('Espaces', ['Parents', 'État', 'Créé le', 'Dernière activité', 'Écritures', 'Échanges', 'Justificatifs'], spaces.rows.map((s) => [
        [...s.parents.map((p) => h('div', {}, p)), s.invited ? h('div', { class: 'muted small' }, `${s.invited} (${s.invited_at ? `invitation envoyée le ${day(s.invited_at)}` : 'invitation non envoyée par e-mail'})`) : null],
        status(s), day(s.created_at), day(s.last_activity), nb(s.entries), nb(s.threads), s.files ? `${nb(s.files)} (${size(s.bytes)})` : '0']))
        : h('p', { class: 'muted' }, A.search ? 'Aucun espace pour cette adresse.' : 'Aucun espace pour l’instant.'), more(spaces)),

    h('section', { class: 'panel' }, h('h2', {}, `Comptes sans espace (${nb(lone.total)})`),
      lone.rows.length ? table('Comptes sans espace', ['Adresse', 'Créé le', 'Dernière connexion'], lone.rows.map((u) => [u.email, day(u.created_at), day(u.last_sign_in_at)]))
        : h('p', { class: 'muted' }, 'Aucun.'), more(lone)),

    h('details', { class: 'panel' }, h('summary', {}, 'Journal de l’administration'),
      h('ul', {}, o.journal.map((j) => h('li', {}, `${stamp(j.at)} : ${j.action}`)))),
    h('p', { class: 'muted small' }, 'Cette page n’affiche ni les dépenses, ni les montants, ni les échanges, ni les prénoms.'));
}

function render() { root.replaceChildren(screens[A.screen]()); root.querySelector('[autofocus]')?.focus(); }

let idle;
function touch() { clearTimeout(idle); idle = setTimeout(() => { if (!['login', 'loading'].includes(A.screen)) busy(async () => { await signOut(); A.msg = 'Vous avez été déconnecté après 30 minutes sans activité.'; }); }, IDLE); }
for (const ev of ['pointerdown', 'keydown']) addEventListener(ev, touch, { passive: true });

render();
sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storage: sessionStorage, storageKey: 'administration' },
});
touch();
route().catch((e) => { fail(e); A.screen = 'error'; }).finally(render);
