// Espace administrateur (admin.html). Cette page n'accorde rien : chaque fonction
// admin_* de la base vérifie elle-même que le compte est administrateur.
// Session à part de celle de l'application, et oubliée à la fermeture de l'onglet.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

const root = document.getElementById('admin');
const IDLE = 30 * 60 * 1000;                       // déconnexion après 30 minutes sans activité
const A = { screen: 'loading', msg: null, busy: false, email: '', factor: null, search: '', data: null, space: null, ask: null, done: null };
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
  fresh_code: 'Saisissez le code qui s’affiche en ce moment dans votre application de codes.',
  erase_too_early: 'Le délai de 7 jours n’est pas encore écoulé.',
  erase_scheduled: 'Un effacement est programmé : annulez-le d’abord.',
  not_scheduled: 'Aucun effacement n’est programmé pour cet espace.',
  not_confirmed: 'La confirmation a expiré. Recommencez.',
  email_mismatch: 'Cette adresse n’est pas celle d’un parent de cet espace.',
  'il reste': 'Des justificatifs n’ont pas pu être effacés, donc l’espace non plus. Réessayez.',
  admin_account: 'Impossible : c’est le compte d’un administrateur.',
  account_in_space: 'Ce compte appartient à un espace : effacez l’espace.',
  account_unknown: 'Ce compte n’existe plus.',
  space_unknown: 'Cet espace n’existe plus.',
  space_suspended: 'Espace suspendu : rétablissez-le d’abord.',
  invite_too_soon: 'Invitation déjà envoyée il y a peu. Réessayez dans quelques minutes.',
  invite_not_configured: 'L’envoi d’e-mails n’est pas configuré (README, étape 6).',
  backup_too_soon: 'Une sauvegarde a déjà été demandée il y a moins de 10 minutes.',
  backup_not_configured: 'Le lancement depuis cette page n’est pas configuré (sauvegarde/README.md).',
  no_invitation: 'Il n’y a pas d’invitation en attente.',
  not_admin: 'Ce compte n’est pas administrateur.',
  mfa_required: 'Le code de sécurité est nécessaire. Reconnectez-vous.',
  not_authenticated: 'Votre session a expiré. Reconnectez-vous.',
  PGRST202: 'La base n’est pas à jour : passez les migrations 020 et 021 (README, « Espace administrateur »).',
  mfa_verification_failed: 'Ce code n’est pas le bon. Saisissez celui qui s’affiche en ce moment.',
  otp_expired: 'Ce code est faux ou a expiré.',
  over_email_send_rate_limit: 'Trop de codes demandés. Attendez quelques minutes.',
};
const errText = (e) => ERR[Object.keys(ERR).find((k) => e.code === k || String(e.message).includes(k))] || `Une erreur est survenue : ${e.message}`;
const fail = (e) => { A.msg = errText(e); };

async function busy(fn) {
  if (A.busy) return;
  A.busy = true; A.msg = A.done = null;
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
  const [o, s, l, b, c] = await Promise.all([sb.rpc('admin_overview'), sb.rpc('admin_spaces', { p_search: A.search }), sb.rpc('admin_lone_accounts'), sb.rpc('admin_backup'), sb.rpc('admin_custody')]);
  const error = o.error || s.error || l.error;
  if (error) { A.data = null; A.screen = String(error.message).includes('not_admin') ? 'denied' : 'error'; fail(error); return; }
  A.data = { overview: o.data, spaces: s.data, lone: l.data, backup: b.error ? null : b.data, custody: c.error ? null : c.data, at: new Date() };   // null : migration 023 (026 pour la garde) pas passée
  if (A.space) A.space = s.data.rows.find((x) => x.id === A.space.id) || null;
  A.screen = A.space ? 'space' : 'main';
  followBackup();
}
async function signOut() { await sb.auth.signOut({ scope: 'local' }); Object.assign(A, { screen: 'login', data: null, factor: null, search: '', email: '', space: null, ask: null, done: null }); }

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

// Vérifie un code sur chaque appareil enregistré. Sert à la connexion, puis avant chaque action irréversible.
async function checkCode(v) {
  const { data: f, error: e } = await sb.auth.mfa.listFactors();
  if (e) throw e;
  let error = { code: 'mfa_verification_failed', message: '' };
  for (const { id } of f.totp.filter((x) => x.status === 'verified')) {
    ({ error } = await sb.auth.mfa.challengeAndVerify({ factorId: id, code: digits(v) }));
    if (error?.code !== 'mfa_verification_failed') break;
  }
  if (error) throw error;
}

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
    form('Code affiché par votre application de codes', CODE, 'Valider', async (v) => { await checkCode(v); await route(); }), outBtn()),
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
  space: viewSpace,
};

// ---------------------------------------------------------------- consultation
const nb = (n) => Number(n || 0).toLocaleString('fr-FR');
const size = (b) => (b >= 1e6 ? `${(b / 1e6).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mo` : `${nb(Math.ceil((b || 0) / 1e3))} ko`);
const day = (d) => (d ? new Date(d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : 'jamais');
const stamp = (d) => new Date(d).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const tile = (value, label, hint) => h('div', { class: 'adm-tile' }, h('strong', {}, value), h('span', {}, label), hint ? h('small', {}, hint) : null);
const status = (s) => (s.erase_after ? 'À effacer' : s.suspended_at ? 'Suspendu' : s.ended_at ? 'Fermé' : s.parents.length < 2 ? 'En attente' : 'À deux');

function table(caption, heads, rows) {
  return h('table', { class: 'adm-table' }, h('caption', { class: 'adm-hidden' }, caption),
    h('thead', {}, h('tr', {}, heads.map((x) => h('th', { scope: 'col' }, x)))),
    h('tbody', {}, rows.map((r) => h('tr', {}, r.map((c, i) => h('td', { 'data-label': heads[i] }, h('div', {}, c)))))));
}
const more = (d) => (d.total > d.rows.length ? h('p', { class: 'muted small' }, `Les ${d.rows.length} premiers sur ${nb(d.total)}. Affinez la recherche pour voir les autres.`) : null);

// ---------------------------------------------------------------- actions
async function rpc(fn, args) { const { data, error } = await sb.rpc(fn, args); if (error) throw error; return data; }
const act = (label, fn, cls = 'btn') => h('button', { type: 'button', class: cls, onclick: () => busy(fn) }, label);
const open = (label, ask, cls = 'btn') => h('button', { type: 'button', class: cls, onclick: () => { A.ask = ask; A.msg = A.done = null; render(); } }, label);
const done = async (text) => { A.ask = null; await load(); if (!A.msg) A.done = text; };
const notified = (n, s) => (n === s.parents.length ? 'Les parents sont prévenus par e-mail.' : `Attention : ${s.parents.length - n} parent(s) n’ont pas pu être prévenus par e-mail. Écrivez-leur vous-même.`);

// Les fichiers d'abord (l'accès s'ouvre pour une heure), l'espace ensuite : la base refuse s'il en reste.
async function eraseSpace(id, email) {
  const files = await rpc('admin_confirm_erase', { p_household: id, p_email: email });
  for (let i = 0; i < files.length; i += 100) {
    const { error } = await sb.storage.from('receipts').remove(files.slice(i, i + 100));
    if (error) throw error;
  }
  await rpc('admin_erase', { p_household: id });
}
// Une question avant d'agir : ce qui va se passer, puis ce qu'il faut saisir.
function ask({ title, text, email, code, submit, run }) {
  return h('form', { class: 'stack adm-ask', onsubmit: (ev) => {
    ev.preventDefault(); const fd = new FormData(ev.target);
    busy(async () => { if (code) await checkCode(String(fd.get('code'))); await run(String(fd.get('email') || '').trim()); });
  } }, h('h3', {}, title), h('p', {}, text),
  email ? h('label', { class: 'adm-field' }, h('span', {}, 'Retapez l’adresse d’un des parents'), h('input', { name: 'email', type: 'email', required: true, autocomplete: 'off', autofocus: true })) : null,
  code ? h('label', { class: 'adm-field' }, h('span', {}, 'Code affiché par votre application de codes'), h('input', { name: 'code', required: true, ...CODE, autofocus: !email })) : null,
  h('div', { class: 'adm-row' }, h('button', { class: 'btn danger' }, submit), h('button', { type: 'button', class: 'btn link', onclick: () => { A.ask = A.msg = null; render(); } }, 'Annuler')));
}
const ASK = {
  schedule: (s) => ({ title: 'Programmer l’effacement ?', submit: 'Programmer', text: 'L’espace passe en lecture seule et les parents reçoivent un e-mail. Vous pourrez l’effacer dans 7 jours, ou annuler d’ici là.',
    run: async () => done(`Effacement programmé. ${notified(await rpc('admin_schedule_erase', { p_household: s.id }), s)}`) }),
  now: (s) => ({ title: 'Effacer tout de suite ?', submit: 'Effacer définitivement', email: true, code: true, text: 'À réserver à un espace de test : personne n’est prévenu, et rien ne pourra être récupéré.',
    run: async (email) => {
      if (!s.parents.some((p) => p.toLowerCase() === email.toLowerCase())) throw { message: 'email_mismatch' };
      if (!s.erase_after) {
        await rpc('admin_schedule_erase', { p_household: s.id, p_now: true });
        s.erase_after = s.suspended_at = new Date().toISOString();       // si la suite échoue, on pourra reprendre ici
      }
      await eraseSpace(s.id, email); A.space = null; await done('Espace effacé.');
    } }),
  erase: (s) => ({ title: 'Effacer définitivement ?', submit: 'Effacer définitivement', email: true, code: true, text: `Les ${s.parents.length > 1 ? 'deux comptes' : 'données du compte'}, ${nb(s.entries)} écritures, ${nb(s.threads)} échanges et ${nb(s.files)} justificatifs seront perdus. Rien ne pourra être récupéré.`,
    run: async (email) => { await eraseSpace(s.id, email); A.space = null; await done('Espace effacé.'); } }),
  mfa: (s, email) => ({ title: `Réinitialiser le code de sécurité de ${email} ?`, submit: 'Réinitialiser', code: true, text: 'À faire seulement si cette personne a perdu son téléphone, et après avoir vérifié que la demande vient bien d’elle, par un autre moyen que l’e-mail. Elle sera déconnectée partout, et prévenue par e-mail.',
    run: async () => { const ok = await rpc('admin_reset_mfa', { p_email: email }); await done(`Code réinitialisé. ${ok ? 'La personne est prévenue par e-mail.' : 'L’e-mail n’a pas pu partir : prévenez-la vous-même.'}`); } }),
  account: (_, email) => ({ title: `Effacer le compte ${email} ?`, submit: 'Effacer ce compte', code: true, text: 'Ce compte n’a pas d’espace. La personne pourra s’inscrire de nouveau.',
    run: async () => { await rpc('admin_erase_account', { p_email: email }); await done('Compte effacé.'); } }),
};
const doneNote = () => (A.done ? h('p', { class: 'adm-ok', role: 'status' }, A.done) : null);
const asking = () => (A.ask ? ask(ASK[A.ask[0]](A.space, A.ask[1])) : null);

// Des nombres seulement : ni jours de garde, ni motifs, ni noms donnés aux liens.
function custodyText(c) {
  if (!c) return 'Pas utilisé';
  const s = (n) => (n > 1 ? 's' : '');
  return `${c.active ? 'Rythme en place' : 'Pas encore de rythme accepté'}${c.holidays ? ', vacances partagées' : ''}, ${nb(c.requests)} demande${s(c.requests)}${c.pending ? ` dont ${nb(c.pending)} en attente` : ''}, ${nb(c.links)} lien${s(c.links)} de calendrier actif${s(c.links)}${c.last_read ? ` (dernière lecture le ${stamp(c.last_read)})` : ''}`;
}

function viewSpace() {
  const s = A.space;
  const ready = s.erase_after && new Date(s.erase_after) <= new Date();
  return h('main', { class: 'adm-page adm-narrow' },
    h('div', {}, h('button', { type: 'button', class: 'btn link adm-back', onclick: () => { A.space = A.ask = A.msg = A.done = null; A.screen = 'main'; render(); } }, '‹ Tous les espaces')),
    h('h1', {}, s.parents.join(' et ')), message(), doneNote(),
    h('section', { class: 'panel' }, h('dl', { class: 'adm-dl' }, [
      ['État', s.erase_after ? `Suspendu, effacement ${ready ? 'possible depuis' : 'prévu à partir'} ${ready ? 'le' : 'du'} ${day(s.erase_after)}` : s.suspended_at ? `Suspendu depuis le ${day(s.suspended_at)}` : status(s)],
      ['Créé le', day(s.created_at)], ['Dernière activité', day(s.last_activity)],
      ['Contenu', `${nb(s.entries)} écritures, ${nb(s.threads)} échanges, ${nb(s.files)} justificatifs`],
      A.data.custody ? ['Agenda de garde', custodyText(A.data.custody.spaces[s.id])] : null,
      s.invited ? ['Personne invitée', s.invited] : null].filter(Boolean).map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))))),
    A.ask ? h('section', { class: 'panel' }, asking()) : [
      h('section', { class: 'panel stack' }, h('h2', {}, 'Dépanner'),
        s.invited && !s.suspended_at ? act(`Renvoyer l’invitation à ${s.invited}`, async () => { await rpc('admin_resend_invitation', { p_household: s.id }); await done('Invitation renvoyée.'); }) : null,
        s.parents.map((p) => open(`Téléphone perdu : réinitialiser le code de ${p}`, ['mfa', p]))),
      h('section', { class: 'panel stack' }, h('h2', {}, 'Suspendre ou effacer'),
        s.erase_after ? [
          act('Annuler l’effacement et rétablir l’espace', async () => done(`Effacement annulé. ${notified(await rpc('admin_cancel_erase', { p_household: s.id }), s)}`)),
          ready ? open('Effacer définitivement', ['erase'], 'btn danger') : h('p', { class: 'muted small' }, `Vous pourrez l’effacer à partir du ${day(s.erase_after)}. Rien ne s’efface tout seul.`),
        ] : [
          act(s.suspended_at ? 'Rétablir l’espace' : 'Suspendre (lecture seule)', async () => { await rpc('admin_suspend', { p_household: s.id, p_suspend: !s.suspended_at }); await done(s.suspended_at ? 'Espace rétabli.' : 'Espace suspendu. Les parents le voient en ouvrant l’application.'); }),
          open('Programmer l’effacement (7 jours)', ['schedule'], 'btn danger'),
          open('Effacer tout de suite (espace de test)', ['now'], 'btn link'),
        ])]);
}

// Où en est la sauvegarde demandée : 'refused', 'running', 'late' (rien au bout de 20 minutes), ou null.
function backupState(b) {
  if (!b?.requested_at || (b.last && b.last.at >= b.requested_at)) return null;
  if (b.status >= 300) return 'refused';
  return Date.now() - new Date(b.requested_at) < 20 * 60000 ? 'running' : 'late';
}
// Tant qu'une sauvegarde tourne, on demande des nouvelles, sans déranger une saisie en cours.
let follow;
function followBackup() {
  clearTimeout(follow);
  if (backupState(A.data?.backup) !== 'running') return;
  follow = setTimeout(async () => {
    if (!A.data) return;
    const { data } = await sb.rpc('admin_backup');
    if (!A.data) return;
    if (data) A.data.backup = data;
    if (A.screen === 'main' && !A.busy && !A.ask && backupState(A.data.backup) !== 'running') document.getElementById('sauvegarde')?.replaceWith(viewBackup(A.data.backup));
    followBackup();
  }, 10000);
}
function viewBackup(b) {
  const st = backupState(b); const old = b?.last && Date.now() - new Date(b.last.at) > 36 * 3600000;
  const when = b?.requested_at && stamp(b.requested_at);
  return h('section', { class: 'panel stack', id: 'sauvegarde' }, h('h2', {}, 'Sauvegarde'),
    !b ? h('p', { class: 'muted' }, 'Information indisponible : passez la migration 023.') : [
      b.last ? h('p', {}, 'Dernière sauvegarde réussie : ', h('strong', {}, stamp(b.last.at)), `. Base : ${size(b.last.bytes)}. Justificatifs : ${nb(b.last.files)}, dont ${nb(b.last.sent)} nouveau${b.last.sent > 1 ? 'x' : ''}.`)
        : h('p', { class: 'muted' }, 'Aucune sauvegarde réussie enregistrée pour l’instant.'),
      old ? h('p', { class: 'adm-err' }, 'Rien depuis plus de 36 heures. Regardez l’onglet Actions du dépôt de sauvegarde sur GitHub.') : null,
      st === 'running' ? h('p', { role: 'status' }, `Sauvegarde demandée le ${when}. Elle prend une à deux minutes, et le résultat s’affichera ici.`) : null,
      st === 'refused' ? h('p', { class: 'adm-err' }, `GitHub a refusé la demande du ${when} (${b.status}). Le jeton a peut-être expiré.`) : null,
      st === 'late' ? h('p', { class: 'adm-err' }, `La sauvegarde demandée le ${when} n’a pas abouti. Regardez l’onglet Actions du dépôt de sauvegarde sur GitHub.`) : null,
      b.can_request ? (st === 'running' ? null : h('div', { class: 'adm-row' }, act('Sauvegarder maintenant', async () => { await rpc('admin_request_backup'); await done('Sauvegarde demandée.'); })))
        : h('p', { class: 'muted small' }, 'Pour la lancer d’ici, il manque un jeton GitHub (sauvegarde/README.md).')]);
}

function viewMain() {
  const { overview: o, spaces, lone, at } = A.data;
  const max = Math.max(1, ...o.weeks.map((w) => w.n));
  const bar = (n) => { const b = h('span', { class: 'adm-bar', 'aria-hidden': 'true' }); b.style.width = `${(n / max) * 100}%`; return b; };
  return h('main', { class: 'adm-page' },
    h('header', { class: 'adm-top' }, h('h1', {}, 'Administration'),
      h('div', {}, h('button', { type: 'button', class: 'btn', onclick: () => busy(load) }, 'Actualiser'), outBtn())),
    h('p', { class: 'muted small' }, `${A.email} · chiffres de ${at.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`), message(), doneNote(),

    h('section', { class: 'panel' }, h('h2', {}, 'Vue d’ensemble'), h('div', { class: 'adm-tiles' },
      tile(nb(o.accounts), 'comptes', `dont ${nb(lone.total)} sans espace`),
      tile(nb(o.spaces), 'espaces', `${nb(o.pairs)} à deux, ${nb(o.waiting)} en attente, ${nb(o.ended)} fermé${o.ended > 1 ? 's' : ''}`),
      tile(nb(o.active), 'espaces actifs', 'sur 30 jours'),
      tile(size(o.bytes), 'de justificatifs', `${nb(o.files)} fichiers`),
      tile(nb(o.invitations + o.reminders), 'e-mails sur 30 jours', `${nb(o.invitations)} invitations, ${nb(o.reminders)} rappels. Codes de connexion non comptés.`),
      tile(nb(o.pushes), 'notifications', 'sur 30 jours'),
      A.data.custody ? tile(nb(A.data.custody.active), `agenda${A.data.custody.active > 1 ? 's' : ''} de garde`, `${nb(A.data.custody.links)} liens de calendrier, dont ${nb(A.data.custody.read)} lus sur 7 jours`) : null)),

    // Sans nouvelles dates, le rythme habituel s'appliquerait pendant les vacances, sans prévenir personne.
    A.data.custody?.holidays_until && new Date(A.data.custody.holidays_until) - Date.now() < 120 * 864e5
      ? h('p', { class: 'adm-err' }, `Vacances scolaires : une zone au moins n’a plus de dates après le ${day(`${A.data.custody.holidays_until}T12:00:00`)}. Ajoutez l’année suivante (README, « Ajouter une année de vacances »).`) : null,
    viewBackup(A.data.backup),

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
      spaces.rows.length ? table('Espaces', ['Parents', 'État', 'Créé le', 'Dernière activité', 'Écritures', 'Échanges', 'Justificatifs', 'Actions'], spaces.rows.map((s) => [
        [...s.parents.map((p) => h('div', {}, p)), s.invited ? h('div', { class: 'muted small' }, `${s.invited} (${s.invited_at ? `invitation envoyée le ${day(s.invited_at)}` : 'invitation non envoyée par e-mail'})`) : null],
        status(s), day(s.created_at), day(s.last_activity), nb(s.entries), nb(s.threads), s.files ? `${nb(s.files)} (${size(s.bytes)})` : '0',
        h('button', { type: 'button', class: 'btn adm-small', 'aria-label': `Gérer l’espace de ${s.parents.join(' et ')}`, onclick: () => { Object.assign(A, { space: s, ask: null, msg: null, done: null, screen: 'space' }); render(); scrollTo(0, 0); } }, 'Gérer')]))
        : h('p', { class: 'muted' }, A.search ? 'Aucun espace pour cette adresse.' : 'Aucun espace pour l’instant.'), more(spaces)),

    h('section', { class: 'panel' }, h('h2', {}, `Comptes sans espace (${nb(lone.total)})`),
      A.ask ? asking() : null,
      lone.rows.length ? table('Comptes sans espace', ['Adresse', 'Créé le', 'Dernière connexion', 'Actions'], lone.rows.map((u) => [u.email, day(u.created_at), day(u.last_sign_in_at),
        h('button', { type: 'button', class: 'btn adm-small', 'aria-label': `Effacer le compte ${u.email}`, onclick: () => { A.ask = ['account', u.email]; A.msg = A.done = null; render(); } }, 'Effacer')]))
        : h('p', { class: 'muted' }, 'Aucun.'), more(lone)),

    h('details', { class: 'panel' }, h('summary', {}, 'Journal de l’administration'),
      h('ul', {}, o.journal.map((j) => h('li', {}, `${stamp(j.at)} : ${j.action}`)))),
    h('p', { class: 'muted small' }, 'Cette page n’affiche ni les dépenses, ni les montants, ni les échanges, ni les jours de garde, ni les prénoms.'));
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
