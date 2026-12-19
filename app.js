// Les Bons Comptes : interface (JS natif, sans build).
// Règle d'or côté sécurité : ce fichier N'EST PAS une frontière de confiance.
// Toutes les règles (identité, validation, immuabilité, isolation) sont
// imposées par la base (supabase/schema.sql). Ici on ne fait que de l'affichage.
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import {
  CATEGORIES, parseEuros, formatEuros, buildState, describeNet, netForUser,
  otherOwesCents, journalDigest, discussionDigest, buildThreads, csvToEntries, spendByCategory, statusGroups,
} from './ledger.js';

const root = document.getElementById('app');
const CONFIGURED = /^https:\/\/[a-z0-9-]+\.supabase\.(co|in)\/?$/i.test(SUPABASE_URL || '') && !!SUPABASE_ANON_KEY && !/VOTRE/.test(SUPABASE_ANON_KEY);

// ---------------------------------------------------------------- utilitaires DOM
// Jamais d'innerHTML avec des données : le texte saisi par l'autre parent est NON FIABLE.
function h(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'value') n.value = v;
    else if (v === true) n.setAttribute(k, '');
    else n.setAttribute(k, String(v));
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    n.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return n;
}
const uuid = () => crypto.randomUUID();
const todayLocal = () => new Date().toLocaleDateString('sv');
const fmtDay = (ymd) => {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
};
const dayKey = (iso) => new Date(iso).toLocaleDateString('sv');
const fmtTime = (iso) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
function fmtDayLabel(iso) {
  const k = dayKey(iso);
  const t = new Date(); const today = t.toLocaleDateString('sv');
  t.setDate(t.getDate() - 1);
  if (k === today) return 'Aujourd’hui';
  if (k === t.toLocaleDateString('sv')) return 'Hier';
  return new Date(iso).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
}
// Heure si aujourd'hui, sinon « hier » ou la date courte.
function fmtWhen(iso) {
  const l = fmtDayLabel(iso);
  if (l === 'Aujourd’hui') return fmtTime(iso);
  if (l === 'Hier') return 'Hier';
  return new Date(iso).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
}
const fmtStamp = (iso) => new Date(iso).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

const ERR = {
  author_mismatch: 'Identité incohérente : action refusée.',
  reviewer_mismatch: 'Identité incohérente : action refusée.',
  cannot_review_own_entry: 'Vous ne pouvez pas valider votre propre écriture : c’est à l’autre parent de le faire.',
  only_author_can_amend: 'Seul l’auteur d’une écriture peut la corriger ou l’annuler.',
  entry_superseded: 'Cette écriture vient d’être corrigée. Actualisez pour voir la dernière version.',
  not_a_member: 'Accès refusé à ce foyer.',
  household_incomplete: 'L’autre parent n’a pas encore rejoint le foyer.',
  no_invitation: 'Aucune invitation valide pour votre adresse e-mail.',
  household_full: 'Ce foyer est déjà complet.',
  same_email: 'Indiquez l’adresse e-mail de l’AUTRE parent.',
  invalid_email: 'Adresse e-mail invalide.',
  mfa_required: 'La double authentification est requise.',
  email_not_confirmed: 'Adresse e-mail non vérifiée.',
  already_member: 'Vous faites déjà partie d’un foyer.',
  bad_receipt_path: 'Justificatif invalide.',
  date_in_future: 'Date trop éloignée dans le futur.',
  ledger_is_append_only: 'Le journal ne peut pas être modifié : ajoutez une correction.',
  reviews_contest_needs_comment: 'Expliquez brièvement pourquoi vous contestez.',
  entries_expense_ok: 'Vérifiez les champs (montant, description, catégorie, part).',
  entries_one_successor: 'Cette écriture a déjà été corrigée : actualisez.',
  only_asker_can_change_status: 'Seul le parent qui a posé la question peut changer son statut.',
  thread_already_closed: 'Cette question est déjà close : actualisez.',
  thread_not_closed: 'Cette question est déjà ouverte : actualisez.',
  unknown_thread: 'Question introuvable : actualisez.',
  bad_entry_link: 'Écriture introuvable dans ce foyer.',
  thread_posts_reply_needs_body: 'Écrivez un message.',
  threads_title_check: 'Titre obligatoire (120 caractères maximum).',
  threads_due_only_tasks: 'Seules les tâches ont une échéance.',
};
function errText(e) {
  const m = String(e?.message || e || '');
  for (const k of Object.keys(ERR)) if (m.includes(k)) return ERR[k];
  if (e?.status === 429 || /rate limit|too many/i.test(m)) return 'Trop de tentatives ou d’e-mails envoyés : patientez quelques minutes.';
  if (/TOTP|mfa_verification|invalid.*code/i.test(m)) return 'Code incorrect : vérifiez celui affiché dans votre application d’authentification.';
  if (/expired or is invalid|invalid.*token|otp/i.test(m)) return 'Code incorrect ou expiré. Demandez-en un nouveau si besoin.';
  if (/signups? not allowed|signup.*disabled/i.test(m)) return 'Les inscriptions sont fermées. Seules les adresses déjà inscrites peuvent se connecter.';
  return `Une erreur est survenue (${m.slice(0, 120)}).`;
}
const isNetworkError = (e) => !e?.code && !e?.status && (!navigator.onLine || /fetch|network|load failed/i.test(String(e?.message || e)));

// ---------------------------------------------------------------- état
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* quota / mode privé */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
const S = {
  sb: null, screen: 'boot', user: null, members: [], me: null, entries: [], reviews: [],
  view: null, digest: null, tab: 'home', filter: 'todo', period: 'year', openChart: new Set(), sheet: null, flash: null, busy: false,
  queue: LS.get('queue', []), draft: null, invites: [], offline: false, ctx: {}, lastSync: null,
  // Questions / tâches. threadsAvailable = false tant que la migration 002 n'est pas passée.
  threads: [], posts: [], tview: null, ddigest: null, qfilter: 'open', compose: {}, threadsAvailable: true,
};
let channel = null;
let pollTimer = null;

function flash(type, text) {
  S.flash = { type, text };
  rerender();
  clearTimeout(flash.t);
  flash.t = setTimeout(() => { S.flash = null; rerender(); }, type === 'err' ? 9000 : 4000);
}
function show(screen, ctx = {}) { S.screen = screen; S.ctx = ctx; S.sheet = null; render(); }
async function busy(fn) {
  if (S.busy) return;
  S.busy = true; render();
  try { return await fn(); } finally { S.busy = false; render(); }
}

// ---------------------------------------------------------------- démarrage / routage
async function init() {
  if (!CONFIGURED) return show('config');
  S.sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });
  // Ne pas appeler d'API Supabase dans ce callback (risque de blocage) : on diffère.
  S.sb.auth.onAuthStateChange((evt) => {
    if (evt === 'SIGNED_OUT') setTimeout(() => { teardown(); show('login'); }, 0);
  });
  window.addEventListener('online', () => { S.offline = false; setTimeout(() => { flushQueue().then(() => refreshData()); }, 0); render(); });
  window.addEventListener('offline', () => { S.offline = true; render(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.screen === 'main') refreshData(); });
  await route();
}

async function route() {
  S.flash = null;
  const cache = LS.get('cache', null);
  if (!navigator.onLine && cache && cache.uid) {            // lancement hors ligne : lecture seule + file d'attente
    Object.assign(S, { offline: true, user: { id: cache.uid }, members: cache.members, entries: cache.entries, reviews: cache.reviews,
      threads: cache.threads || [], posts: cache.posts || [] });
    S.me = S.members.find((m) => m.user_id === cache.uid);
    recompute();
    return show('main');
  }
  const { data: { session } } = await S.sb.auth.getSession();
  if (!session) return show('login');
  S.user = session.user;
  const { data: aal, error: aalErr } = await S.sb.auth.mfa.getAuthenticatorAssuranceLevel();
  if (aalErr) { flash('err', errText(aalErr)); return show('login'); }
  if (aal.currentLevel !== 'aal2') return show(aal.nextLevel === 'aal2' ? 'mfa-challenge' : 'mfa-enroll');
  await loadHousehold();
}

async function loadHousehold() {
  const { data: members, error } = await S.sb.from('members').select('*').order('slot');
  if (error) { flash('err', errText(error)); return show('login'); }
  if (!members.length) {
    const { data: inv, error: e2 } = await S.sb.rpc('my_pending_invitations');
    if (e2) flash('err', errText(e2));
    S.invites = inv || [];
    return show(S.invites.length ? 'join' : 'create');
  }
  S.members = members;
  S.me = members.find((m) => m.user_id === S.user.id);
  if (members.length < 2) {
    const { data: inv } = await S.sb.from('invitations').select('*').maybeSingle();
    return show('waiting', { invitation: inv });
  }
  await refreshData();
  subscribe();
  clearInterval(pollTimer);
  pollTimer = setInterval(() => { if (!document.hidden) refreshData(); }, 90000);
  flushQueue();
  show('main');
}

function teardown() {
  if (channel) { S.sb.removeChannel(channel); channel = null; }
  clearInterval(pollTimer);
  Object.assign(S, {
    user: null, members: [], me: null, entries: [], reviews: [], view: null, digest: null,
    tab: 'home', filter: 'todo', sheet: null, draft: null, flash: null, invites: [], lastSync: null,
    threads: [], posts: [], tview: null, ddigest: null, qfilter: 'open', compose: {}, threadsAvailable: true,
  });
}

async function fetchAll(table) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await S.sb.from(table).select('*').order('created_at').order('id').range(from, from + 999);
    if (error) throw error;
    rows.push(...data);
    if (data.length < 1000) return rows;
  }
}
// Tables absentes (migration 002 pas encore exécutée) : le reste de l'app doit continuer à marcher.
const missingTable = (e) => e?.code === '42P01' || e?.code === 'PGRST205' || /does not exist|could not find the table/i.test(String(e?.message));
async function fetchThreads() {
  try {
    const [threads, posts] = await Promise.all([fetchAll('threads'), fetchAll('thread_posts')]);
    S.threadsAvailable = true;
    return { threads, posts };
  } catch (e) {
    if (!missingTable(e)) throw e;
    S.threadsAvailable = false;
    return { threads: [], posts: [] };
  }
}
async function refreshData() {
  if (S.offline || !S.sb) return;
  try {
    const [entries, reviews, { threads, posts }] = await Promise.all([fetchAll('entries'), fetchAll('reviews'), fetchThreads()]);
    Object.assign(S, { entries, reviews, threads, posts, lastSync: new Date() });
    LS.set('cache', { uid: S.user.id, members: S.members, entries, reviews, threads, posts });
    recompute();
    await digestNow();
    if (S.screen === 'main') rerender();
  } catch (e) {
    if (!isNetworkError(e)) flash('err', errText(e));
  }
}
function recompute() {
  S.view = buildState(S.entries, S.reviews, S.members);
  S.tview = buildThreads(S.threads, S.posts, S.user.id, S.entries);
}
async function digestNow() {
  S.digest = await journalDigest(S.entries, S.reviews);
  S.ddigest = await discussionDigest(S.threads, S.posts);
}

function subscribe() {
  if (channel || !S.members.length) return;
  const hid = S.members[0].household_id;
  let t;
  const onChange = () => { clearTimeout(t); t = setTimeout(refreshData, 400); };
  channel = S.sb.channel(`hh-${hid}`)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'entries', filter: `household_id=eq.${hid}` }, onChange)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'reviews', filter: `household_id=eq.${hid}` }, onChange)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'threads', filter: `household_id=eq.${hid}` }, onChange)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'thread_posts', filter: `household_id=eq.${hid}` }, onChange)
    .subscribe();
}

// ---------------------------------------------------------------- file d'attente d'envoi (hors ligne)
// Chaque ligne a un identifiant généré ici : renvoyer deux fois est sans effet (23505).
const QUEUE_TABLES = { entry: 'entries', review: 'reviews', thread: 'threads', post: 'thread_posts' };
function saveQueue() { LS.set('queue', S.queue); }
async function flushQueue() {
  if (S.offline || !S.sb || !S.queue.length) return;
  const rest = [];
  let stop = false;
  for (const item of S.queue) {
    if (stop) { rest.push(item); continue; }
    const table = QUEUE_TABLES[item.t];
    const { error } = await S.sb.from(table).insert(item.row);
    if (!error || error.code === '23505') continue;                 // envoyé (ou déjà reçu)
    if (isNetworkError(error)) { rest.push(item); stop = true; continue; }
    flash('err', `Un envoi a été refusé : ${errText(error)}`);       // refus définitif : on ne le rejoue pas
  }
  S.queue = rest; saveQueue();
  if (S.queue.length !== 0) render();
}
async function submitRow(t, row) {
  S.queue.push({ t, row }); saveQueue();
  await flushQueue();
  await refreshData();
  const stuck = S.queue.some((i) => i.row.id === row.id);
  if (stuck) flash('ok', 'Enregistré sur cet appareil : sera envoyé dès que la connexion revient.');
  return !stuck;
}

// ---------------------------------------------------------------- vues : écrans d'accès
function card(...kids) { return h('main', { class: 'card narrow' }, ...kids); }
function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'lbl' }, label), input, hint ? h('span', { class: 'hint' }, hint) : null);
}
function btn(text, onclick, cls = 'primary', extra = {}) {
  return h('button', { type: 'button', class: `btn ${cls}`, onclick, disabled: S.busy || extra.disabled }, text);
}
function brand() { return h('div', { class: 'brand' }, h('span', { class: 'dot a' }), h('span', { class: 'dot b' }), h('strong', {}, 'Les Bons Comptes')); }

function viewConfig() {
  return card(brand(), h('h1', {}, 'Configuration manquante'),
    h('p', {}, 'Ouvrez le fichier ', h('code', {}, 'config.js'), ' et renseignez l’URL du projet Supabase et la clé publique, puis republiez. Voir le README, étape 3.'));
}

function viewLogin() {
  const c = S.ctx;
  const emailStep = !c.sent;
  const form = h('form', {
    class: 'stack', autocomplete: 'on',
    onsubmit: (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      busy(async () => {
        if (emailStep) {
          const email = String(fd.get('email')).trim().toLowerCase();
          const { error } = await S.sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
          if (error) return flash('err', errText(error));
          show('login', { sent: true, email, at: Date.now() });
        } else {
          const token = String(fd.get('code')).replace(/\s/g, '');
          const { error } = await S.sb.auth.verifyOtp({ email: c.email, token, type: 'email' });
          if (error) return flash('err', errText(error));
          await route();
        }
      });
    },
  },
  emailStep
    ? [field('Votre adresse e-mail', h('input', { name: 'email', type: 'email', required: true, autocomplete: 'email', inputmode: 'email', autofocus: true, value: c.email || '' })),
      h('button', { class: 'btn primary', disabled: S.busy }, 'Recevoir un code')]
    : [h('p', {}, 'Un code à usage unique a été envoyé à ', h('strong', {}, c.email), '. Il est valable une heure.'),
      field('Code reçu par e-mail', h('input', { name: 'code', type: 'text', inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9 ]{6,10}', minlength: 6, maxlength: 12, required: true, autofocus: true })),
      h('button', { class: 'btn primary', disabled: S.busy }, 'Se connecter'),
      h('button', { type: 'button', class: 'btn link', onclick: () => show('login', { email: c.email }) }, 'Changer d’adresse / renvoyer un code')]);
  return card(brand(), h('h1', {}, 'Connexion'),
    h('p', { class: 'muted' }, 'Pas de mot de passe : un code vous est envoyé par e-mail. Une seconde vérification (application d’authentification) est ensuite demandée.'), form);
}

async function startEnroll() {
  const { data: f } = await S.sb.auth.mfa.listFactors();
  for (const x of (f?.all || [])) if (x.status === 'unverified') await S.sb.auth.mfa.unenroll({ factorId: x.id });
  const { data, error } = await S.sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: `Appareil ${new Date().toLocaleDateString('fr-FR')} ${Math.random().toString(36).slice(2, 6)}` });
  if (error) { flash('err', errText(error)); return null; }
  return data;
}
function viewMfaEnroll() {
  const c = S.ctx;
  if (!c.factor && !c.loading) {
    c.loading = true;
    startEnroll().then((factor) => { if (factor) { S.ctx = { ...S.ctx, factor, loading: false }; render(); } else S.ctx.loading = false; });
  }
  const f = c.factor;
  return card(brand(), h('h1', {}, 'Sécuriser votre compte'),
    h('p', {}, 'Pour que personne ne puisse se connecter à votre place, même en ayant accès à votre boîte mail, ce service exige un second facteur : un code à 6 chiffres généré par une application d’authentification sur VOTRE téléphone.'),
    h('ol', { class: 'steps' },
      h('li', {}, 'Installez une application d’authentification (Google Authenticator, Microsoft Authenticator, 2FAS, Aegis, Bitwarden…).'),
      h('li', {}, 'Ajoutez un compte en scannant ce QR code :')),
    f ? h('div', { class: 'qr' }, h('img', { src: f.totp.qr_code, alt: 'QR code à scanner', width: 200, height: 200 })) : h('p', { class: 'muted' }, 'Préparation…'),
    f ? h('details', {}, h('summary', {}, 'Saisir la clé à la main'), h('code', { class: 'secret' }, f.totp.secret)) : null,
    f ? h('form', {
      class: 'stack',
      onsubmit: (ev) => {
        ev.preventDefault();
        const code = String(new FormData(ev.target).get('code')).replace(/\s/g, '');
        busy(async () => {
          const { error } = await S.sb.auth.mfa.challengeAndVerify({ factorId: f.id, code });
          if (error) return flash('err', errText(error));
          if (c.returnTo) { S.ctx = {}; S.tab = c.returnTo; flash('ok', 'Nouvel appareil ajouté.'); return show('main'); }
          await route();
        });
      },
    }, field('Code à 6 chiffres affiché par l’application', h('input', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9 ]{6,8}', required: true })),
    h('button', { class: 'btn primary', disabled: S.busy }, 'Activer'),
    c.returnTo ? h('button', { type: 'button', class: 'btn link', onclick: () => { S.sb.auth.mfa.unenroll({ factorId: f.id }); show('main'); } }, 'Annuler') : null) : null);
}

function viewMfaChallenge() {
  return card(brand(), h('h1', {}, 'Second facteur'),
    h('p', {}, 'Saisissez le code à 6 chiffres affiché par votre application d’authentification.'),
    h('form', {
      class: 'stack',
      onsubmit: (ev) => {
        ev.preventDefault();
        const code = String(new FormData(ev.target).get('code')).replace(/\s/g, '');
        busy(async () => {
          const { data: f } = await S.sb.auth.mfa.listFactors();
          const factor = (f?.totp || []).find((x) => x.status === 'verified');
          if (!factor) return show('mfa-enroll');
          const { error } = await S.sb.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
          if (error) return flash('err', errText(error));
          await route();
        });
      },
    }, field('Code', h('input', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9 ]{6,8}', required: true, autofocus: true })),
    h('button', { class: 'btn primary', disabled: S.busy }, 'Valider'),
    h('button', { type: 'button', class: 'btn link', onclick: () => S.sb.auth.signOut() }, 'Se déconnecter')));
}

function viewCreate() {
  return card(brand(), h('h1', {}, 'Créer votre foyer'),
    h('p', {}, 'Vous êtes le premier parent à vous connecter. Indiquez l’adresse e-mail de l’AUTRE parent : lui seul (après vérification de cette adresse par code) pourra rejoindre le foyer. Le foyer est limité à deux personnes, définitivement.'),
    h('form', {
      class: 'stack',
      onsubmit: (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        busy(async () => {
          const { error } = await S.sb.rpc('create_household', {
            p_household_name: String(fd.get('hname')).trim(), p_my_name: String(fd.get('me')).trim(), p_partner_email: String(fd.get('partner')).trim(),
          });
          if (error) return flash('err', errText(error));
          await loadHousehold();
        });
      },
    },
    field('Votre prénom (affiché à l’autre parent)', h('input', { name: 'me', required: true, maxlength: 40, autocomplete: 'given-name' })),
    field('Nom du foyer', h('input', { name: 'hname', required: true, maxlength: 80, value: 'Frais des enfants' })),
    field('Adresse e-mail de l’autre parent', h('input', { name: 'partner', type: 'email', required: true, inputmode: 'email' }), 'Vérifiez-la bien : elle ne peut être corrigée que tant que l’autre parent n’a pas rejoint.'),
    h('button', { class: 'btn primary', disabled: S.busy }, 'Créer le foyer'),
    h('button', { type: 'button', class: 'btn link', onclick: () => S.sb.auth.signOut() }, 'Se déconnecter')));
}

function viewJoin() {
  const inv = S.invites[0];
  return card(brand(), h('h1', {}, 'Rejoindre le foyer'),
    h('div', { class: 'callout' },
      h('p', {}, h('strong', {}, inv.inviter_name), ' (', h('strong', {}, inv.inviter_email), ') vous invite à rejoindre « ', inv.household_name, ' ».'),
      h('p', { class: 'muted' }, 'Vérifiez que cette adresse est bien celle de l’autre parent avant de continuer. En cas de doute, ne rejoignez pas et contactez-le/la par un autre moyen.')),
    h('form', {
      class: 'stack',
      onsubmit: (ev) => {
        ev.preventDefault();
        const me = String(new FormData(ev.target).get('me')).trim();
        busy(async () => {
          const { error } = await S.sb.rpc('accept_invitation', { p_household: inv.household_id, p_my_name: me });
          if (error) return flash('err', errText(error));
          await loadHousehold();
        });
      },
    },
    field('Votre prénom (affiché à l’autre parent)', h('input', { name: 'me', required: true, maxlength: 40, autocomplete: 'given-name' })),
    h('button', { class: 'btn primary', disabled: S.busy }, 'Rejoindre le foyer'),
    h('button', { type: 'button', class: 'btn link', onclick: () => S.sb.auth.signOut() }, 'Se déconnecter')));
}

function viewWaiting() {
  const inv = S.ctx.invitation;
  return card(brand(), h('h1', {}, 'En attente de l’autre parent'),
    h('p', {}, 'Invitation envoyée à ', h('strong', {}, inv?.email || '…'), inv ? ` (valable jusqu’au ${new Date(inv.expires_at).toLocaleDateString('fr-FR')})` : '', '.'),
    h('p', {}, 'Il/elle doit ouvrir ce lien, se connecter avec cette adresse, activer son second facteur puis rejoindre le foyer :'),
    h('code', { class: 'secret' }, location.href.split('#')[0]),
    h('form', {
      class: 'stack',
      onsubmit: (ev) => {
        ev.preventDefault();
        const email = String(new FormData(ev.target).get('email')).trim();
        busy(async () => {
          const { error } = await S.sb.rpc('renew_invitation', { p_partner_email: email });
          if (error) return flash('err', errText(error));
          flash('ok', 'Invitation mise à jour.');
          await loadHousehold();
        });
      },
    }, h('details', {}, h('summary', {}, 'Corriger l’adresse / prolonger l’invitation'),
      field('Adresse e-mail de l’autre parent', h('input', { name: 'email', type: 'email', required: true })),
      h('button', { class: 'btn' }, 'Mettre à jour')),
    ),
    h('div', { class: 'row' }, btn('Actualiser', () => busy(loadHousehold), 'btn'), btn('Se déconnecter', () => S.sb.auth.signOut(), 'link')));
}

// ---------------------------------------------------------------- vue principale
function avatar(m, cls = '') {
  const initial = (m?.display_name || '?').trim().charAt(0).toUpperCase();
  return h('span', { class: `av p${m?.slot || 0} ${cls}`, 'aria-hidden': 'true' }, initial);
}
const memberOf = (userId) => S.members.find((m) => m.user_id === userId);
function nameOf(userId) { return S.members.find((m) => m.user_id === userId)?.display_name || '?'; }
const other = () => S.members.find((m) => m.user_id !== S.user.id);
const isMine = (e) => e.author === S.user.id;

function statusChip(it, short = false) {
  if (it.status === 'accepted') return h('span', { class: 'chip ok' }, it.kind === 'settlement' ? 'Reçu' : 'Validé');
  if (it.status === 'contested') return h('span', { class: 'chip bad' }, 'Contesté');
  if (!isMine(it)) return h('span', { class: 'chip wait' }, 'À valider');
  const full = `En attente de ${other().display_name}`;
  return h('span', { class: 'chip wait', title: full, 'aria-label': full }, short ? 'En attente' : full);
}
function itemTitle(it) {
  return it.kind === 'settlement'
    ? `Virement de ${nameOf(it.author)} à ${nameOf(S.members.find((m) => m.user_id !== it.author).user_id)}`
    : it.description;
}
function itemRow(it) {
  const talks = (S.tview?.byEntry.get(it.id) || []).filter((t) => t.status === 'open').length;
  const detail = (it.kind === 'settlement' ? (it.description || 'Remboursement') : it.category)
    + (talks ? ` · ${talks} question${talks > 1 ? 's' : ''} en cours` : '');
  return h('li', { class: `item ${it.status}` },
    h('button', { class: 'item-btn', type: 'button', onclick: () => { S.sheet = { type: 'detail', id: it.id }; render(); } },
      avatar(memberOf(it.author), it.kind === 'settlement' ? 'transfer' : ''),
      h('div', { class: 'item-main' },
        h('span', { class: 'item-title' }, itemTitle(it)),
        h('span', { class: 'item-sub' }, `${fmtDay(it.spent_on)} · ${detail}`)),
      h('div', { class: 'item-side' },
        h('span', { class: 'amount' }, formatEuros(it.amount_cents)),
        statusChip(it, true))));
}

// Phrase de solde du point de vue de l'utilisateur.
function netSentence(net) {
  const d = describeNet(net, S.members);
  if (d.settled) return 'Vous êtes à jour';
  return d.debtor.user_id === S.user.id
    ? `Vous devez ${formatEuros(d.cents)} à ${d.creditor.display_name}`
    : `${d.debtor.display_name} vous doit ${formatEuros(d.cents)}`;
}
// Effet d'un groupe d'écritures sur ce que l'utilisateur doit.
function impactText(net) {
  const mine = netForUser(net, S.members, S.user.id);       // > 0 : je devrai plus
  if (!mine) return 'sans effet sur le solde';
  const o = other().display_name;
  return mine > 0 ? `vous devrez ${formatEuros(mine)} de plus à ${o}` : `${o} vous devra ${formatEuros(-mine)} de plus`;
}
const daysSince = (iso) => Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000));
const sinceText = (iso) => { const d = daysSince(iso); return d === 0 ? 'depuis aujourd’hui' : d === 1 ? 'depuis hier' : `depuis ${d} jours`; };

function balanceCard() {
  const v = S.view;
  const me = S.me;
  const g = statusGroups(v.items, S.user.id);
  const o = other();
  const conf = describeNet(v.confirmedNet, S.members);
  const mine = netForUser(v.confirmedNet, S.members, S.user.id);
  const flow = conf.settled
    ? h('div', { class: 'flow even', 'aria-hidden': 'true' }, avatar(S.members[0], 'lg'), h('span', { class: 'flow-eq' }, '='), avatar(S.members[1], 'lg'))
    : h('div', { class: 'flow', 'aria-hidden': 'true' },
      h('span', { class: 'flow-who' }, avatar(conf.debtor, 'lg'), h('span', {}, conf.debtor.user_id === me.user_id ? 'Vous' : conf.debtor.display_name)),
      h('span', { class: 'flow-line' }, h('span', { class: 'flow-amount' }, formatEuros(conf.cents))),
      h('span', { class: 'flow-who' }, avatar(conf.creditor, 'lg'), h('span', {}, conf.creditor.user_id === me.user_id ? 'Vous' : conf.creditor.display_name)));
  // Légende : toutes les écritures par statut. Barre : seulement ce qui reste
  // ouvert (les validées s'accumulent et écraseraient le reste).
  const parts = [
    ['accepted', 'Validé par vous deux', g.accepted],
    ['review', 'À valider par vous', g.toReview],
    ['waiting', `En attente de ${o.display_name}`, g.waiting],
    ['contested', 'Contesté, hors solde', g.contested],
  ].filter(([, , x]) => x.count);
  const open = parts.filter(([k]) => k !== 'accepted');
  const openCents = open.reduce((t, [, , x]) => t + x.cents, 0);
  const bar = openCents ? [h('p', { class: 'stbar-cap' }, `Pas encore validé : ${formatEuros(openCents)} d’écritures`),
    h('div', { class: 'stbar', 'aria-hidden': 'true' },
      open.map(([k, , x]) => h('span', { class: `st-${k}`, 'data-w': (x.cents / openCents) * 100 })))] : null;
  const legend = parts.length ? h('ul', { class: 'stlegend' }, parts.map(([k, label, x]) => h('li', {},
    h('i', { class: `sw st-${k}` }),
    h('span', { class: 'st-label' }, label, h('span', { class: 'muted' }, ` · ${x.count}`)),
    h('span', { class: 'amount' }, formatEuros(x.cents))))) : null;
  const pending = g.toReview.count + g.waiting.count;
  const node = h('section', { class: `balance ${conf.settled ? 'even' : mine > 0 ? 'owe' : 'owed'}` },
    flow,
    h('p', { class: 'big' }, netSentence(v.confirmedNet)),
    h('p', { class: 'cap' }, 'Solde validé : seules les écritures acceptées par vous deux comptent'),
    bar, legend,
    pending && v.projectedNet !== v.confirmedNet
      ? h('div', { class: 'whatif' }, h('span', { class: 'muted' }, pending > 1 ? `Si les ${pending} écritures en attente sont validées` : 'Si l’écriture en attente est validée'),
        h('strong', {}, netSentence(v.projectedNet)))
      : null);
  node.querySelectorAll('.stbar span').forEach((el) => { el.style.width = `${el.dataset.w}%`; });
  return node;
}

// Liste d'actions de l'accueil : ce qui attend l'utilisateur, ce qui attend l'autre, les contestations.
function actionCards() {
  const v = S.view;
  const o = other();
  const g = statusGroups(v.items, S.user.id);
  const todo = v.items.filter((i) => i.status === 'pending' && !isMine(i));
  const waiting = v.items.filter((i) => i.status === 'pending' && isMine(i));
  const contested = v.items.filter((i) => i.status === 'contested');
  const goJournal = (filter) => () => { S.tab = 'journal'; S.filter = filter; render(); };
  const head = (title, n, cls) => h('div', { class: 'act-head' }, h('h2', {}, title), h('span', { class: `count ${cls}` }, String(n)));
  const cards = [];
  if (todo.length) {
    cards.push(h('section', { class: 'act act-review' },
      head('À valider par vous', todo.length, 'review'),
      h('p', { class: 'act-sub' }, `${formatEuros(g.toReview.cents)} · si vous validez tout, ${impactText(g.toReview.net)}`),
      h('ul', { class: 'list flat' }, todo.slice(0, 3).map(itemRow)),
      todo.length > 3 ? btn(`Voir les ${todo.length}`, goJournal('todo'), 'btn') : null));
  }
  if (contested.length) {
    const mineC = contested.filter(isMine).length;
    cards.push(h('section', { class: 'act act-contested' },
      head('Contestées', contested.length, 'contested'),
      h('p', { class: 'act-sub' }, [
        mineC ? `${mineC > 1 ? `${mineC} des vôtres` : 'La vôtre'} à corriger ou annuler` : null,
        contested.length - mineC ? `${contested.length - mineC} en attente d’une correction de ${o.display_name}` : null,
      ].filter(Boolean).join(' · ') + (contested.length > 1 ? '. Hors solde tant qu’elles ne sont pas réglées.' : '. Hors solde tant qu’elle n’est pas réglée.')),
      h('ul', { class: 'list flat' }, contested.slice(0, 3).map(itemRow))));
  }
  if (waiting.length) {
    cards.push(h('section', { class: 'act act-waiting' },
      h('button', { type: 'button', class: 'act-link', onclick: goJournal('mine') },
        head(`En attente de ${o.display_name}`, waiting.length, 'waiting'),
        h('p', { class: 'act-sub' }, `${formatEuros(g.waiting.cents)} · ${sinceText(g.waiting.oldest)} · une fois validées, ${impactText(g.waiting.net)}`))));
  }
  return cards;
}

// -- dépenses par catégorie (barres horizontales empilées par payeur)
const PERIODS = [['month', 'Ce mois'], ['year', 'Cette année'], ['all', 'Tout']];
function periodRange(k) {
  const t = todayLocal();
  if (k === 'month') return { from: `${t.slice(0, 7)}-01`, to: t };
  if (k === 'year') return { from: `${t.slice(0, 4)}-01-01`, to: t };
  return {};
}
// Garde ouvertes les catégories dépliées malgré les rafraîchissements.
const keepOpen = (key) => (ev) => { if (ev.target.open) S.openChart.add(key); else S.openChart.delete(key); };
function categoryChart() {
  const data = spendByCategory(S.view.items, periodRange(S.period));
  const [p1, p2] = [S.members.find((m) => m.slot === 1), S.members.find((m) => m.slot === 2)];
  const max = Math.max(1, ...data.rows.map((r) => r.total));
  const pct = (c, of) => Math.round((c / of) * 100);
  const seg = (slot, cents) => (cents ? h('span', { class: `seg-bar c${slot}`, 'data-w': (cents / max) * 100 }) : null);
  const rows = data.rows.map((r) => h('li', {},
    h('details', { class: 'cat', open: S.openChart.has(r.category), ontoggle: keepOpen(r.category) },
      h('summary', {},
        h('span', { class: 'cat-head' }, h('span', { class: 'cat-name' }, r.category), h('span', { class: 'amount' }, formatEuros(r.total))),
        h('span', { class: 'bar', role: 'img', 'aria-label': `${r.category} : ${p1.display_name} ${formatEuros(r.bySlot[1])}, ${p2.display_name} ${formatEuros(r.bySlot[2])}` },
          seg(1, r.bySlot[1]), seg(2, r.bySlot[2]))),
      h('p', { class: 'cat-split' },
        `${p1.display_name} ${formatEuros(r.bySlot[1])} (${pct(r.bySlot[1], r.total)}\u00a0%) · ${p2.display_name} ${formatEuros(r.bySlot[2])} (${pct(r.bySlot[2], r.total)}\u00a0%)`))));
  const node = h('section', { class: 'panel chart' },
    h('h2', {}, 'Dépenses par catégorie'),
    h('div', { class: 'seg small-seg', role: 'tablist' }, PERIODS.map(([k, label]) =>
      h('button', { type: 'button', class: S.period === k ? 'on' : '', 'aria-pressed': S.period === k, onclick: () => { S.period = k; render(); } }, label))),
    data.rows.length ? [
      h('p', { class: 'chart-total' }, h('span', { class: 'amount' }, formatEuros(data.total)),
        h('span', { class: 'muted' }, ` dépensés, dont ${p1.display_name} ${pct(data.bySlot[1], data.total)}\u00a0% et ${p2.display_name} ${pct(data.bySlot[2], data.total)}\u00a0%`)),
      h('div', { class: 'legend' },
        h('span', {}, h('i', { class: 'sw c1' }), p1.display_name),
        h('span', {}, h('i', { class: 'sw c2' }), p2.display_name)),
      h('ul', { class: 'cats' }, rows),
      h('p', { class: 'muted small' }, 'Dépenses validées et en attente, selon qui les a payées (les contestées sont exclues). Touchez une catégorie pour voir la répartition.'),
      h('details', { class: 'table-view', open: S.openChart.has('#table'), ontoggle: keepOpen('#table') }, h('summary', {}, 'Voir en tableau'),
        h('table', {},
          h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Catégorie'), h('th', { scope: 'col' }, p1.display_name), h('th', { scope: 'col' }, p2.display_name), h('th', { scope: 'col' }, 'Total'))),
          h('tbody', {}, data.rows.map((r) => h('tr', {}, h('th', { scope: 'row' }, r.category),
            h('td', {}, formatEuros(r.bySlot[1])), h('td', {}, formatEuros(r.bySlot[2])), h('td', {}, formatEuros(r.total))))),
          h('tfoot', {}, h('tr', {}, h('th', { scope: 'row' }, 'Total'),
            h('td', {}, formatEuros(data.bySlot[1])), h('td', {}, formatEuros(data.bySlot[2])), h('td', {}, formatEuros(data.total)))))),
    ] : h('p', { class: 'muted' }, 'Aucune dépense sur cette période.'));
  // Largeurs posées via CSSOM (la CSP interdit les attributs style="…").
  node.querySelectorAll('.seg-bar').forEach((el) => { el.style.width = `${el.dataset.w}%`; });
  return node;
}

// Le formulaire d'ajout n'a plus d'onglet : on l'ouvre depuis Accueil ou Dépenses,
// et on y revient après enregistrement ou abandon.
function openAdd(kind) {
  S.draft = null; S.ctx.kind = kind;
  S.addFrom = S.tab === 'add' ? (S.addFrom || 'journal') : S.tab;
  S.tab = 'add'; render();
}
function leaveAdd() { S.draft = null; S.tab = S.addFrom || 'journal'; }
const addButtons = () => h('div', { class: 'row actions' },
  btn('Ajouter une dépense', () => openAdd('expense')),
  btn('J’ai remboursé…', () => openAdd('settlement'), 'btn'));

function viewHome() {
  const v = S.view;
  return h('div', { class: 'stack' },
    balanceCard(),
    addButtons(),
    ...actionCards(),
    S.tview?.myTurnCount ? h('section', {}, h('h2', {}, `Questions et tâches : à vous (${S.tview.myTurnCount})`),
      h('ul', { class: 'list' }, S.tview.list.filter((t) => t.myTurn).map(threadRow))) : null,
    h('section', {}, h('h2', {}, 'Dernières écritures'),
      v.items.length ? h('ul', { class: 'list' }, v.items.slice(0, 5).map(itemRow)) : h('p', { class: 'muted' }, 'Rien pour l’instant. Chacun enregistre ce que lui-même a payé ; l’autre valide.')),
    v.items.some((i) => i.kind === 'expense') ? categoryChart() : null);
}

function viewJournal() {
  const v = S.view;
  const f = S.filter;
  const mineOrAll = {
    todo: (i) => i.status === 'pending' || i.status === 'contested',
    mine: (i) => isMine(i),
    all: () => true,
  }[f] || (() => true);
  const list = v.items.filter(mineOrAll);
  return h('div', { class: 'stack' },
    addButtons(),
    h('div', { class: 'seg', role: 'tablist' },
      [['todo', 'En cours'], ['mine', 'Les miennes'], ['all', 'Tout']].map(([k, label]) =>
        h('button', { type: 'button', class: f === k ? 'on' : '', 'aria-pressed': f === k, onclick: () => { S.filter = k; render(); } }, label))),
    list.length ? h('ul', { class: 'list' }, list.map(itemRow)) : h('p', { class: 'muted' }, 'Aucune écriture dans cette vue.'),
    v.voided.length ? h('details', {}, h('summary', {}, `Annulées (${v.voided.length})`),
      h('ul', { class: 'list' }, v.voided.map((it) => h('li', { class: 'item voided' },
        h('div', { class: 'item-main' }, h('span', { class: 'item-title' }, it.kind === 'settlement' ? 'Virement' : it.description),
          h('span', { class: 'item-sub' }, `${fmtDay(it.spent_on)} · annulée par ${nameOf(it.author)} le ${fmtStamp(it.voided_at)}${it.voided_note ? ` : ${it.voided_note}` : ''}`)),
        h('span', { class: 'amount' }, formatEuros(it.amount_cents)))))) : null);
}

// -- ajout / correction
function viewAdd() {
  const d = S.draft || {};
  const v = (name, fallback) => d._vals?.[name] ?? fallback;
  const kind = d.kind || S.ctx.kind || 'expense';
  const o = other();
  const amend = d.supersedes;
  const share0 = v('share', d.author_share_pct ?? 50);
  const hintEl = h('p', { class: 'hint calc' }, '');
  const upd = (form) => {
    const cents = parseEuros(form.elements.amount?.value);
    if (kind === 'expense') {
      const share = Math.min(100, Math.max(0, Number(form.elements.share.value)));
      hintEl.textContent = cents ? `${o.display_name} devra ${formatEuros(otherOwesCents({ kind: 'expense', amount_cents: cents, author_share_pct: share }))} (votre part : ${formatEuros(cents - otherOwesCents({ kind: 'expense', amount_cents: cents, author_share_pct: share }))}).` : '';
    } else hintEl.textContent = cents ? `Vous déclarez avoir versé ${formatEuros(cents)} à ${o.display_name}. Il/elle devra confirmer la réception.` : '';
  };
  const form = h('form', {
    class: 'stack',
    oninput: (ev) => {
      const vals = {};
      for (const [k, x] of new FormData(ev.currentTarget)) if (typeof x === 'string') vals[k] = x;
      S.draft = { ...(S.draft || {}), kind, supersedes: amend, _vals: vals };
      upd(ev.currentTarget);
    },
    onsubmit: (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const cents = parseEuros(fd.get('amount'));
      if (!cents) return flash('err', 'Montant invalide (ex. 42,50).');
      const row = {
        id: uuid(), household_id: S.members[0].household_id, kind, amount_cents: cents,
        spent_on: String(fd.get('date')), supersedes: amend || null,
        note: String(fd.get('note') || '').trim() || null,
      };
      if (kind === 'expense') {
        Object.assign(row, {
          description: String(fd.get('desc')).trim(), category: String(fd.get('cat')),
          author_share_pct: Math.min(100, Math.max(0, Math.round(Number(fd.get('share'))))),
        });
      } else row.description = String(fd.get('desc') || '').trim() || null;
      busy(async () => {
        const file = fd.get('receipt');
        if (kind === 'expense' && file && file.size) {
          if (S.offline) return flash('err', 'Hors ligne : ajoutez le justificatif plus tard, ou enregistrez sans.');
          try { row.receipt_path = await uploadReceipt(file, row.household_id); } catch (e) { return flash('err', e.message || errText(e)); }
        } else if (amend && d.receipt_path && kind === 'expense') row.receipt_path = d.receipt_path;
        const sent = await submitRow('entry', row);
        leaveAdd();
        if (sent) flash('ok', amend ? 'Correction enregistrée : l’autre parent doit la valider à nouveau.' : 'Enregistré. L’autre parent doit maintenant le valider.');
      });
    },
  },
  amend ? h('div', { class: 'callout' }, 'Vous corrigez une écriture. La version précédente reste visible dans l’historique et la nouvelle version devra être revalidée par l’autre parent.') : null,
  h('div', { class: 'seg' }, [['expense', 'Dépense'], ['settlement', 'Remboursement']].map(([k, l]) =>
    h('button', { type: 'button', class: kind === k ? 'on' : '', disabled: !!amend, onclick: () => { S.ctx.kind = k; S.draft = null; render(); } }, l))),
  h('p', { class: 'muted' }, kind === 'expense'
    ? 'Enregistrez uniquement ce que VOUS avez payé. L’autre parent enregistre ses propres dépenses.'
    : `Enregistrez un virement que VOUS avez fait à ${o.display_name}.`),
  field('Montant (€)', h('input', { name: 'amount', inputmode: 'decimal', required: true, autocomplete: 'off', value: v('amount', d.amount_cents ? String(d.amount_cents / 100).replace('.', ',') : '') })),
  field('Date', h('input', { name: 'date', type: 'date', required: true, value: v('date', d.spent_on || todayLocal()), max: todayLocal() })),
  kind === 'expense' ? [
    field('Description', h('input', { name: 'desc', required: true, maxlength: 200, value: v('desc', d.description || ''), placeholder: 'ex. Cantine novembre' })),
    field('Catégorie', h('select', { name: 'cat' }, CATEGORIES.map((c) => h('option', { value: c, selected: v('cat', d.category || 'Autre') === c }, c)))),
    h('div', { class: 'field' }, h('span', { class: 'lbl' }, 'Ma part (%)'),
      h('div', { class: 'chips' }, [0, 30, 50, 70].map((p) => h('button', { type: 'button', class: 'chip-btn', onclick: (ev) => { const f = ev.target.form; f.elements.share.value = p; upd(f); } }, `${p} %`))),
      h('input', { name: 'share', type: 'number', min: 0, max: 100, step: 1, required: true, inputmode: 'numeric', value: share0 }),
      h('span', { class: 'hint' }, '50 % = moitié-moitié. 0 % = l’autre parent rembourse tout. Cette répartition sera validée par l’autre parent.')),
    field('Justificatif (photo ou PDF, facultatif)', h('input', { name: 'receipt', type: 'file', accept: 'image/*,application/pdf' }), 'Les photos sont réduites et leurs métadonnées (GPS…) supprimées avant envoi.'),
  ] : field('Libellé (facultatif)', h('input', { name: 'desc', maxlength: 200, value: v('desc', d.description || ''), placeholder: 'ex. Virement du 12/12' })),
  field(amend ? 'Motif de la correction (visible par l’autre parent)' : 'Note (facultatif)', h('input', { name: 'note', maxlength: 500, value: v('note', amend ? '' : (d.note || '')) })),
  hintEl,
  h('button', { class: 'btn primary', disabled: S.busy }, amend ? 'Enregistrer la correction' : 'Enregistrer'),
  h('button', { type: 'button', class: 'btn link', onclick: () => { leaveAdd(); render(); } }, amend ? 'Annuler la correction' : 'Retour'));
  queueMicrotask(() => upd(form));
  return form;
}

async function uploadReceipt(file, householdId) {
  let blob = file; let ext; let type = file.type;
  if (file.type === 'application/pdf') { ext = 'pdf'; }
  else {
    try {
      const bmp = await createImageBitmap(file);
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const c = document.createElement('canvas');
      c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
      blob = await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('compression'))), 'image/jpeg', 0.82));
      type = 'image/jpeg'; ext = 'jpg';
    } catch { throw new Error('Image illisible. Utilisez une photo JPEG/PNG ou un PDF.'); }
  }
  if (blob.size > 5 * 1024 * 1024) throw new Error('Fichier trop volumineux (5 Mo maximum).');
  const path = `${householdId}/${uuid()}.${ext}`;
  const { error } = await S.sb.storage.from('receipts').upload(path, blob, { contentType: type, upsert: false });
  if (error) throw error;
  return path;
}

// -- sécurité / réglages
// Thème propre à cet appareil (pas synchronisé). theme.js l'applique au démarrage.
const THEMES = [['auto', 'Automatique'], ['light', 'Clair'], ['dark', 'Sombre']];
function setTheme(t) {
  if (t === 'auto') { LS.del('theme'); delete document.documentElement.dataset.theme; }
  else { LS.set('theme', t); document.documentElement.dataset.theme = t; }
  render();
}
function viewSettings() {
  const o = other();
  const csv = () => {
    const rows = [['Date', 'Type', 'Payé/versé par', 'Description', 'Catégorie', 'Montant (€)', 'Part de l’auteur (%)', 'Dû par l’autre (€)', 'Statut', 'Note']];
    for (const it of S.view.items) {
      rows.push([it.spent_on, it.kind === 'settlement' ? 'Remboursement' : 'Dépense', nameOf(it.author), it.description || '', it.category || '',
        (it.amount_cents / 100).toFixed(2).replace('.', ','), it.author_share_pct ?? '', (it.valueCents / 100).toFixed(2).replace('.', ','),
        { accepted: 'Validé', pending: 'En attente', contested: 'Contesté' }[it.status], it.note || '']);
    }
    const esc = (v) => { let s = String(v); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };
    const blob = new Blob(['\ufeff', rows.map((r) => r.map(esc).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const a = h('a', { href: URL.createObjectURL(blob), download: `lesbonscomptes-${todayLocal()}.csv` });
    document.body.append(a); a.click(); a.remove();
  };
  const pickCsv = async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) return flash('err', 'Fichier trop volumineux (2 Mo maximum).');
    let text;
    try { text = await file.text(); } catch { return flash('err', 'Fichier illisible.'); }
    const result = csvToEntries(text, {
      myName: S.me.display_name, otherName: o.display_name, today: todayLocal(),
      existing: S.view.items.filter(isMine), myId: S.user.id,
      items: [...S.view.items].reverse(),           // la plus ancienne d'abord en cas de descriptions identiques
      threads: S.threadsAvailable ? S.tview.list : null,
    });
    S.sheet = { type: 'import', result, fileName: file.name }; render();
  };
  return h('div', { class: 'stack' },
    h('section', { class: 'panel' }, h('h2', {}, 'Foyer'),
      h('ul', { class: 'plain' }, S.members.map((m) => h('li', {}, h('strong', {}, m.display_name), m.user_id === S.user.id ? ' (vous)' : '', ' · ', m.email))),
      h('p', { class: 'muted' }, 'Ces adresses sont celles vérifiées lors de la connexion. Si une adresse ne correspond pas à la bonne personne, arrêtez d’utiliser le foyer et parlez-en.')),
    h('section', { class: 'panel' }, h('h2', { id: 'theme-h' }, 'Apparence'),
      h('div', { class: 'seg', role: 'group', 'aria-labelledby': 'theme-h' }, THEMES.map(([k, label]) => {
        const on = (document.documentElement.dataset.theme || 'auto') === k;
        return h('button', { type: 'button', class: on ? 'on' : '', 'aria-pressed': on, onclick: () => setTheme(k) }, label);
      })),
      h('p', { class: 'muted small' }, 'Automatique suit le réglage du téléphone ou de l’ordinateur. Ce choix ne vaut que pour cet appareil.')),
    h('section', { class: 'panel' }, h('h2', {}, 'Empreinte du journal'),
      h('p', { class: 'digest' }, S.digest ? S.digest.short : '—'),
      h('p', { class: 'muted' }, `${S.digest?.count ?? 0} événement${(S.digest?.count ?? 0) > 1 ? 's' : ''}. Si vous et ${o.display_name} voyez la même empreinte au même nombre d’événements, vos journaux sont identiques. Notez-la ensemble de temps en temps (ex. à chaque règlement) : si le passé était modifié, elle changerait.`)),
    S.threadsAvailable ? h('section', { class: 'panel' }, h('h2', {}, 'Empreinte des discussions'),
      h('p', { class: 'digest ddigest' }, S.ddigest ? S.ddigest.short : '—'),
      h('p', { class: 'muted' }, `${S.ddigest?.count ?? 0} message${(S.ddigest?.count ?? 0) > 1 ? 's' : ''} (questions, réponses, changements de statut). Même principe que l’empreinte du journal, mais séparée : discuter ne change pas l’empreinte du journal.`)) : null,
    h('section', { class: 'panel' }, h('h2', {}, 'Compte'),
      h('div', { class: 'stack' },
        btn('Exporter en CSV', csv, 'btn'),
        h('label', { class: `btn file-btn${S.busy ? ' disabled' : ''}` }, 'Importer un CSV',
          h('input', { type: 'file', accept: '.csv,text/csv,text/plain', class: 'visually-hidden', disabled: S.busy, onchange: pickCsv })),
        h('p', { class: 'muted small' }, `Import : uniquement ce que vous avez vous-même payé ou écrit (colonnes Date, Type, Description, Catégorie, Montant, Part de l’auteur, Note ; même format que l’export). Type « Question », « Tâche » ou « Réponse » pour les discussions (voir le README). Les lignes de ${o.display_name} sont ignorées ; les écritures arrivent « en attente » de sa validation.`),
        btn('Ajouter un autre appareil d’authentification', () => show('mfa-enroll', { returnTo: 'settings' }), 'btn'),
        btn('Se déconnecter', () => {
          if (S.queue.length && !confirm(`${S.queue.length} envoi(s) non transmis seront perdus. Se déconnecter quand même ?`)) return;
          LS.del('cache'); S.queue = []; saveQueue(); S.sb.auth.signOut();
        }, 'btn danger'))),
    h('p', { class: 'muted small' }, 'Dernière synchronisation : ' + (S.lastSync ? S.lastSync.toLocaleTimeString('fr-FR') : 'jamais')));
}

// -- feuilles (détail / validation / annulation)
function importSheet(wrap) {
  const { result: r, fileName } = S.sheet;
  const o = other();
  const n = r.entries.length;
  const nt = r.threads.length;
  const np = r.posts.length;
  const total = r.entries.reduce((s, x) => s + x.entry.amount_cents, 0);
  const plural = (k, one, many) => `${k} ${k > 1 ? many : one}`;
  const what = [n ? plural(n, 'écriture', 'écritures') : null, nt ? plural(nt, 'question ou tâche', 'questions ou tâches') : null,
    np ? plural(np, 'réponse', 'réponses') : null].filter(Boolean);
  const listOf = (title, arr, cls) => (arr.length ? h('details', { open: cls === 'bad' }, h('summary', {}, `${title} (${arr.length})`),
    h('ul', { class: `plain small ${cls || ''}` }, arr.slice(0, 50).map((x) => h('li', {}, x.line ? `Ligne ${x.line} : ${x.reason}` : x.reason)),
      arr.length > 50 ? h('li', {}, `… et ${arr.length - 50} autre(s).`) : null)) : null);
  const go = () => busy(async () => {
    const hid = S.members[0].household_id;
    // Ordre d'envoi : écritures, puis questions (qui peuvent viser une écriture), puis réponses.
    const entryIds = r.entries.map(() => uuid());
    const threadIds = r.threads.map(() => uuid());
    r.entries.forEach(({ entry }, i) => S.queue.push({ t: 'entry', row: { id: entryIds[i], household_id: hid, supersedes: null, ...entry } }));
    r.threads.forEach(({ thread: { entryId, entryIndex, ...t } }, i) => S.queue.push({ t: 'thread', row: {
      id: threadIds[i], household_id: hid, ...t, entry_id: entryId ?? (entryIndex != null ? entryIds[entryIndex] : null) } }));
    r.posts.forEach(({ post: { threadId, threadIndex, body } }) => {
      const tid = threadId ?? threadIds[threadIndex];
      S.queue.push({ t: 'post', row: { id: uuid(), thread_id: tid, household_id: hid, kind: 'reply', body } });
    });
    saveQueue();
    await flushQueue();
    await refreshData();
    S.sheet = null;
    if (n) { S.tab = 'journal'; S.filter = 'mine'; } else S.tab = 'questions';
    flash('ok', S.queue.length
      ? `Import enregistré sur cet appareil : ${S.queue.length} envoi(s) partiront au retour de la connexion.`
      : `Importé : ${what.join(', ')}.${n ? ` ${o.display_name} doit maintenant valider les écritures.` : ''}`);
  });
  return wrap(h('h2', {}, 'Importer un CSV'),
    h('p', { class: 'muted' }, fileName),
    what.length ? h('p', {}, h('strong', {}, `Prêt à importer : ${what.join(', ')}.`),
      n ? ` Écritures : ${formatEuros(total)} au total, « en attente » jusqu’à validation par ${o.display_name}.` : '')
      : h('p', {}, 'Rien à importer.'),
    n ? h('ul', { class: 'list' }, r.entries.slice(0, 5).map(({ entry: e }) => h('li', { class: 'item preview' },
      h('div', { class: 'item-main' }, h('span', { class: 'item-title' }, e.kind === 'settlement' ? `Virement à ${o.display_name}` : e.description),
        h('span', { class: 'item-sub' }, `${fmtDay(e.spent_on)} · ${e.kind === 'settlement' ? (e.description || 'Remboursement') : `${e.category} · votre part ${e.author_share_pct} %`}`)),
      h('span', { class: 'amount' }, formatEuros(e.amount_cents))))) : null,
    n > 5 ? h('p', { class: 'muted small' }, `… et ${n - 5} autre(s) écriture(s).`) : null,
    nt ? h('ul', { class: 'list' }, r.threads.slice(0, 5).map(({ thread: t }) => h('li', { class: 'item preview' },
      h('div', { class: 'item-main' }, h('span', { class: 'item-title' }, t.title),
        h('span', { class: 'item-sub' }, t.kind === 'task' ? `Tâche${t.due_on ? ` pour le ${fmtDay(t.due_on)}` : ''}` : 'Question'))))) : null,
    nt > 5 ? h('p', { class: 'muted small' }, `… et ${nt - 5} autre(s) question(s) ou tâche(s).`) : null,
    listOf('Erreurs : lignes non importées', r.errors, 'bad'),
    listOf('Ignorées', r.skipped),
    listOf('Avertissements', r.warnings),
    what.length ? h('p', { class: 'muted small' }, 'Rien ne s’efface : une écriture importée par erreur devra être annulée une par une (elle restera visible dans « Annulées ») ; une question pourra être retirée.') : null,
    what.length ? btn('Importer', go) : null);
}

function sheetWrap(...kids) {
  const close = () => { S.sheet = null; render(); };
  return h('div', { class: 'overlay', onclick: (e) => { if (e.target === e.currentTarget) close(); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' }, ...kids, h('button', { type: 'button', class: 'btn link', onclick: close }, 'Fermer')));
}
function sheetView() {
  if (S.sheet.type === 'import') return importSheet(sheetWrap);
  if (S.sheet.type === 'thread') return threadSheet();
  if (S.sheet.type === 'new-thread') return newThreadSheet();
  const it = S.view.items.find((x) => x.id === S.sheet.id) || S.view.voided.find((x) => x.id === S.sheet.id);
  const wrap = sheetWrap;
  if (!it) { S.sheet = null; return null; }
  const live = S.view.items.includes(it);

  if (S.sheet.type === 'review') {
    const accept = S.sheet.decision === 'accepted';
    return wrap(h('h2', {}, accept ? (it.kind === 'settlement' ? 'Confirmer la réception' : 'Valider cette dépense') : 'Contester'),
      h('p', {}, `${itemTitle(it)} · ${formatEuros(it.amount_cents)}`),
      h('form', {
        class: 'stack',
        onsubmit: (ev) => {
          ev.preventDefault();
          const comment = String(new FormData(ev.target).get('comment')).trim() || null;
          busy(async () => {
            const ok = await submitRow('review', { id: uuid(), entry_id: it.id, household_id: it.household_id, decision: S.sheet.decision, comment });
            S.sheet = null;
            if (ok) flash('ok', accept ? 'Validé.' : 'Contestation envoyée.');
          });
        },
      }, field(accept ? 'Commentaire (facultatif)' : 'Pourquoi contestez-vous ?', h('textarea', { name: 'comment', rows: 3, maxlength: 500, required: !accept, autofocus: !accept })),
      h('button', { class: `btn ${accept ? 'primary' : 'danger'}`, disabled: S.busy }, accept ? 'Valider' : 'Envoyer la contestation')));
  }
  if (S.sheet.type === 'void') {
    return wrap(h('h2', {}, 'Annuler cette écriture'),
      h('p', {}, `${itemTitle(it)} · ${formatEuros(it.amount_cents)}`),
      h('p', { class: 'muted' }, 'L’écriture sortira du solde mais restera visible dans « Annulées ».'),
      h('form', {
        class: 'stack',
        onsubmit: (ev) => {
          ev.preventDefault();
          const note = String(new FormData(ev.target).get('note')).trim() || null;
          busy(async () => {
            const ok = await submitRow('entry', { id: uuid(), household_id: it.household_id, kind: 'void', supersedes: it.id, note });
            S.sheet = null;
            if (ok) flash('ok', 'Écriture annulée.');
          });
        },
      }, field('Motif (facultatif)', h('input', { name: 'note', maxlength: 500 })), h('button', { class: 'btn danger', disabled: S.busy }, 'Annuler l’écriture')));
  }

  // détail
  const mine = isMine(it);
  const receipt = it.receipt_path ? h('button', { type: 'button', class: 'btn', onclick: async () => {
    const { data, error } = await S.sb.storage.from('receipts').createSignedUrl(it.receipt_path, 120);
    if (error) return flash('err', errText(error));
    window.open(data.signedUrl, '_blank', 'noopener');
  } }, 'Voir le justificatif') : null;
  const lines = [
    ['Date', fmtDay(it.spent_on)],
    [it.kind === 'settlement' ? 'Versé par' : 'Payé par', nameOf(it.author)],
    it.kind === 'expense' ? ['Catégorie', it.category] : null,
    it.kind === 'expense' ? ['Répartition', `${it.author_share_pct} % pour ${nameOf(it.author)}, ${100 - it.author_share_pct} % pour l’autre`] : null,
    it.kind === 'expense' ? ['Dû par l’autre', formatEuros(it.valueCents ?? otherOwesCents(it))] : null,
    it.note ? ['Note', it.note] : null,
    ['Saisi le', fmtStamp(it.created_at)],
  ].filter(Boolean);
  const actions = !live ? null
    : mine
      ? h('div', { class: 'row' },
        btn('Corriger', () => { S.addFrom = S.tab === 'add' ? S.addFrom : S.tab; S.draft = { ...it, kind: it.kind, supersedes: it.id }; S.ctx.kind = it.kind; S.tab = 'add'; S.sheet = null; render(); }, 'btn'),
        btn('Annuler l’écriture', () => { S.sheet = { type: 'void', id: it.id }; render(); }, 'btn danger'))
      : h('div', { class: 'row' },
        btn(it.kind === 'settlement' ? 'Confirmer la réception' : 'Valider', () => { S.sheet = { type: 'review', id: it.id, decision: 'accepted' }; render(); }),
        btn('Contester', () => { S.sheet = { type: 'review', id: it.id, decision: 'contested' }; render(); }, 'btn danger'));
  return wrap(
    h('h2', {}, itemTitle(it)), h('p', { class: 'big-amount' }, formatEuros(it.amount_cents)), live ? statusChip(it) : h('span', { class: 'chip' }, 'Annulée'),
    h('dl', { class: 'kv' }, lines.map(([k, v]) => [h('dt', {}, k), h('dd', {}, v)])),
    receipt,
    live && it.reviews?.length ? h('div', {}, h('h3', {}, 'Validations'),
      h('ul', { class: 'plain' }, it.reviews.map((r) => h('li', {}, `${fmtStamp(r.created_at)} · ${nameOf(r.reviewer)} : ${r.decision === 'accepted' ? 'validé' : 'contesté'}${r.comment ? ` : « ${r.comment} »` : ''}`)))) : null,
    it.history?.length ? h('div', {}, h('h3', {}, 'Historique des versions'),
      h('ul', { class: 'plain' }, it.history.map((p) => h('li', {}, `${fmtStamp(p.created_at)} · ${formatEuros(p.amount_cents)}${p.description ? ` · ${p.description}` : ''}${p.author_share_pct != null ? ` · part ${p.author_share_pct} %` : ''}${p.note ? ` · ${p.note}` : ''}`)))) : null,
    actions,
    S.tview?.byEntry.get(it.id)?.length ? h('div', {}, h('h3', {}, 'Questions sur cette écriture'),
      h('ul', { class: 'list' }, S.tview.byEntry.get(it.id).map(threadRow))) : null,
    S.threadsAvailable ? h('div', {},
      btn('Poser une question sur cette écriture', () => { S.sheet = { type: 'new-thread', entryId: it.id }; render(); }, 'btn'),
      !mine && live && it.status === 'pending' ? h('p', { class: 'hint' }, 'Pour demander une précision sans contester. L’écriture reste en attente de votre validation.') : null) : null);
}

// ---------------------------------------------------------------- questions / tâches
// Règle (imposée par la base) : chacun répond, mais SEUL le parent qui a posé
// la question peut la marquer comme répondue / faite, la retirer ou la rouvrir.
const KIND = { question: { one: 'Question', done: 'Répondue', doneVerb: 'Marquer comme répondue' }, task: { one: 'Tâche', done: 'Faite', doneVerb: 'Marquer comme faite' } };
const draftOf = (key) => S.compose[key] ?? '';
const keep = (key) => ({ 'data-keep': key, oninput: (e) => { S.compose[key] = e.target.value; } });

function threadChip(t) {
  if (t.status === 'resolved') return h('span', { class: 'chip ok' }, KIND[t.kind].done);
  if (t.status === 'withdrawn') return h('span', { class: 'chip' }, 'Retirée');
  if (t.mine) return t.askerTurn ? h('span', { class: 'chip wait' }, 'Réponse à valider') : h('span', { class: 'chip' }, `En attente de ${other().display_name}`);
  return t.myTurn ? h('span', { class: 'chip wait' }, t.kind === 'task' ? 'À faire' : 'À vous de répondre') : h('span', { class: 'chip' }, `En attente de ${nameOf(t.author)}`);
}
function linkedEntry(t) {
  return t.entryHead ? (S.view.items.find((x) => x.id === t.entryHead) || S.view.voided.find((x) => x.id === t.entryHead)) : null;
}
// Aperçu du dernier message, comme dans une boîte de réception.
function threadPreview(t) {
  const last = t.posts.at(-1);
  if (!last) return t.body ? `${t.mine ? 'Vous' : nameOf(t.author)} : ${t.body}` : (t.mine ? 'Pas encore de réponse' : `${KIND[t.kind].one} de ${nameOf(t.author)}`);
  const who = last.author === S.user.id ? 'Vous' : nameOf(last.author);
  if (last.kind === 'reply') return `${who} : ${last.body}`;
  return `${who} ${{ resolved: t.kind === 'task' ? 'a marqué la tâche comme faite' : 'a marqué la question comme répondue', withdrawn: 'a retiré la demande', reopened: 'a rouvert la demande' }[last.kind]}`;
}
function threadRow(t) {
  const e = linkedEntry(t);
  const tags = [t.kind === 'task' ? 'Tâche' : null,
    t.due_on && t.status === 'open' ? `pour le ${fmtDay(t.due_on)}` : null,
    e ? `sur « ${e.kind === 'settlement' ? 'Virement' : e.description} »` : null].filter(Boolean).join(' · ');
  return h('li', { class: `item thread ${t.status}${t.myTurn ? ' turn' : ''}` },
    h('button', { class: 'item-btn', type: 'button', 'aria-label': `${t.title}${t.myTurn ? ' (à vous)' : ''}`, onclick: () => { S.sheet = { type: 'thread', id: t.id }; render(); } },
      avatar(memberOf(t.author)),
      h('div', { class: 'item-main' },
        h('span', { class: 'item-title' }, t.title),
        h('span', { class: 'preview' }, threadPreview(t)),
        tags ? h('span', { class: 'item-sub' }, tags) : null),
      h('div', { class: 'item-side' },
        h('span', { class: 'when' }, fmtWhen(t.lastActivity)),
        t.myTurn ? h('span', { class: 'turn-dot', title: 'À vous' }) : t.status !== 'open' ? threadChip(t) : null)));
}

function viewQuestions() {
  if (!S.threadsAvailable) {
    return h('section', { class: 'panel' }, h('h2', {}, 'Questions et tâches'),
      h('p', {}, 'Cette fonctionnalité n’est pas encore activée sur la base de données.'),
      h('p', { class: 'muted' }, 'La personne qui administre le projet Supabase doit exécuter une fois le fichier supabase/migrations/002_questions.sql (voir le README).'));
  }
  const tv = S.tview;
  const f = S.qfilter;
  const list = tv.list.filter((t) => (f === 'open' ? t.status === 'open' : t.status !== 'open'));
  return h('div', { class: 'stack' },
    btn('Poser une question ou demander une tâche', () => { S.sheet = { type: 'new-thread' }; render(); }),
    h('div', { class: 'seg', role: 'tablist' },
      [['open', `En cours (${tv.openCount})`], ['closed', 'Closes']].map(([k, label]) =>
        h('button', { type: 'button', class: f === k ? 'on' : '', 'aria-pressed': f === k, onclick: () => { S.qfilter = k; render(); } }, label))),
    list.length ? h('ul', { class: 'list' }, list.map(threadRow))
      : h('p', { class: 'muted' }, f === 'open'
        ? 'Aucune question en cours. Exemple : « As-tu pris rendez-vous chez le médecin ? ». Seule la personne qui pose la question pourra la marquer comme répondue.'
        : 'Aucune question close.'));
}

function newThreadSheet() {
  const entry = S.sheet.entryId ? (S.view.items.find((x) => x.id === S.sheet.entryId) || S.view.voided.find((x) => x.id === S.sheet.entryId)) : null;
  const kind = draftOf('new:kind') || 'question';
  const o = other();
  return sheetWrap(h('h2', {}, entry ? 'Question sur une écriture' : 'Nouvelle question ou tâche'),
    entry ? h('div', { class: 'callout' }, `${itemTitle(entry)} · ${formatEuros(entry.amount_cents)} · ${fmtDay(entry.spent_on)}`) : null,
    h('div', { class: 'seg' }, [['question', 'Question'], ['task', 'Tâche']].map(([k, l]) =>
      h('button', { type: 'button', class: kind === k ? 'on' : '', 'aria-pressed': kind === k, onclick: () => { S.compose['new:kind'] = k; render(); } }, l))),
    h('form', {
      class: 'stack',
      onsubmit: (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        const row = {
          id: uuid(), household_id: S.members[0].household_id, kind,
          title: String(fd.get('t_title')).trim(),
          body: String(fd.get('t_body') || '').trim() || null,
          due_on: kind === 'task' ? (String(fd.get('t_due') || '') || null) : null,
          entry_id: entry ? entry.id : null,
        };
        if (!row.title) return flash('err', ERR.threads_title_check);
        busy(async () => {
          const sent = await submitRow('thread', row);
          for (const k of ['new:kind', 'new:title', 'new:body', 'new:due']) delete S.compose[k];
          S.sheet = sent ? { type: 'thread', id: row.id } : null;
          if (sent) flash('ok', `${KIND[kind].one} envoyée à ${o.display_name}.`);
        });
      },
    },
    field(kind === 'task' ? 'Que faut-il faire ?' : 'Votre question',
      h('input', { name: 't_title', required: true, maxlength: 120, autocomplete: 'off', value: draftOf('new:title'), ...keep('new:title'),
        placeholder: kind === 'task' ? 'ex. Prendre rendez-vous chez le dentiste' : (entry ? 'ex. C’est pour quel enfant ?' : 'ex. As-tu pris rendez-vous chez le médecin ?') })),
    field('Détails (facultatif)', h('textarea', { name: 't_body', rows: 3, maxlength: 2000, value: draftOf('new:body'), ...keep('new:body') })),
    kind === 'task' ? field('Pour le (facultatif)', h('input', { name: 't_due', type: 'date', min: todayLocal(), value: draftOf('new:due'), ...keep('new:due') })) : null,
    h('p', { class: 'hint' }, `${o.display_name} pourra répondre. Vous seul(e) pourrez ensuite la marquer comme ${kind === 'task' ? 'faite' : 'répondue'}, si la réponse vous convient.`),
    h('button', { class: 'btn primary', disabled: S.busy }, 'Envoyer')));
}

function threadSheet() {
  const t = S.tview.list.find((x) => x.id === S.sheet.id);
  if (!t) { S.sheet = null; return null; }
  const K = KIND[t.kind];
  const key = `reply:${t.id}`;
  const e = linkedEntry(t);
  const noun = t.kind === 'task' ? 'tâche' : 'question';
  const close = () => { S.sheet = null; render(); };
  const send = (kind) => {
    const body = draftOf(key).trim() || null;
    if (kind === 'reply' && !body) return flash('err', ERR.thread_posts_reply_needs_body);
    busy(async () => {
      const ok = await submitRow('post', { id: uuid(), thread_id: t.id, household_id: t.household_id, kind, body });
      delete S.compose[key];
      S.sheet = { type: 'thread', id: t.id, toBottom: true };   // revient en bas du fil
      if (ok && kind !== 'reply') flash('ok', { resolved: `${K.one} marquée comme ${K.done.toLowerCase()}.`, withdrawn: `${K.one} retirée.`, reopened: `${K.one} rouverte.` }[kind]);
    });
  };

  // Fil : la question elle-même est le premier message, puis réponses et changements de statut.
  const stream = [{ ...t, kind: 'opening', body: t.body || null }, ...t.posts];
  const nodes = [];
  let prevDay = null;
  stream.forEach((p, i) => {
    const day = dayKey(p.created_at);
    if (day !== prevDay) { nodes.push(h('li', { class: 'day' }, h('span', {}, fmtDayLabel(p.created_at)))); prevDay = day; }
    if (p.kind !== 'reply' && p.kind !== 'opening') {
      const who = p.author === S.user.id ? 'Vous avez' : `${nameOf(p.author)} a`;
      const what = { resolved: `marqué la ${noun} comme ${K.done.toLowerCase()}`, withdrawn: `retiré la ${noun}`, reopened: `rouvert la ${noun}` }[p.kind];
      nodes.push(h('li', { class: `event ${p.kind}` },
        h('span', { class: 'event-pill' }, `${who} ${what} · ${fmtTime(p.created_at)}`),
        p.body ? h('span', { class: 'event-body' }, `« ${p.body} »`) : null));
      return;
    }
    // Regroupement : messages consécutifs d'une même personne à moins de 5 minutes d'intervalle.
    const next = stream[i + 1];
    const prev = stream[i - 1];
    const near = (a, b) => a && b && (a.kind === 'reply' || a.kind === 'opening') && a.author === b.author
      && dayKey(a.created_at) === dayKey(b.created_at) && Math.abs(new Date(a.created_at) - new Date(b.created_at)) < 5 * 60e3;
    const first = !near(prev, p);
    const last = !near(next, p);
    const mine = p.author === S.user.id;
    nodes.push(h('li', { class: `msg ${mine ? 'mine' : 'theirs'}${first ? ' first' : ''}${last ? ' last' : ''}` },
      !mine ? (last ? avatar(memberOf(p.author), 'sm') : h('span', { class: 'av-space' })) : null,
      h('div', { class: 'msg-col' },
        h('div', { class: `bubble${p.kind === 'opening' ? ' opening' : ''}` },
          p.kind === 'opening' ? [
            h('span', { class: 'opening-tag' }, t.due_on ? `${K.one} · pour le ${fmtDay(t.due_on)}` : K.one),
            h('strong', { class: 'opening-title' }, t.title),
            p.body ? h('span', { class: 'opening-body' }, p.body) : null,
          ] : p.body),
        last ? h('span', { class: 'msg-meta' }, mine ? fmtTime(p.created_at) : `${nameOf(p.author)} · ${fmtTime(p.created_at)}`) : null)));
  });

  const statusBar = t.mine
    ? h('div', { class: 'chat-actions' },
      t.status === 'open'
        ? [h('button', { type: 'button', class: `pill${t.askerTurn ? ' on' : ''}`, disabled: S.busy, onclick: () => send('resolved') }, `✓ ${K.doneVerb}`),
          h('button', { type: 'button', class: 'pill', disabled: S.busy, onclick: () => send('withdrawn'), 'aria-label': `Retirer la ${noun}` }, 'Retirer')]
        : h('button', { type: 'button', class: 'pill', disabled: S.busy, onclick: () => send('reopened') }, `Rouvrir la ${noun}`))
    : (t.status === 'open' ? h('p', { class: 'chat-note' }, `Seul(e) ${nameOf(t.author)} peut marquer cette ${t.kind === 'task' ? 'tâche comme faite' : 'question comme répondue'}.`) : null);

  const ta = h('textarea', { name: 'reply', rows: 1, maxlength: 2000, placeholder: 'Message', 'aria-label': t.mine ? 'Votre message' : 'Votre réponse',
    value: draftOf(key), ...keep(key),
    onkeydown: (ev) => {   // Entrée envoie sur ordinateur ; Maj+Entrée = retour à la ligne. Sur mobile, Entrée = retour à la ligne.
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && matchMedia('(pointer: fine)').matches) { ev.preventDefault(); send('reply'); }
    } });
  const grow = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`; };
  ta.addEventListener('input', grow);
  queueMicrotask(grow);

  return h('div', { class: 'overlay chat-overlay', onclick: (ev) => { if (ev.target === ev.currentTarget) close(); },
    onkeydown: (ev) => { if (ev.key === 'Escape') close(); } },
  h('div', { class: 'sheet chat-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': t.title },
    h('header', { class: 'chat-head' },
      h('button', { type: 'button', class: 'back', 'aria-label': 'Retour', onclick: close }, '‹'),
      h('div', { class: 'chat-head-main' },
        h('span', { class: 'chat-title' }, t.title),
        h('span', { class: 'chat-sub' }, threadChip(t), ` ${K.one} de ${t.mine ? 'vous' : nameOf(t.author)}`)),
      avatar(other())),
    e ? h('button', { type: 'button', class: 'chat-entry', onclick: () => { S.sheet = { type: 'detail', id: e.id }; render(); } },
      h('span', {}, `Écriture : ${itemTitle(e)}`), h('span', { class: 'amount' }, formatEuros(e.amount_cents))) : null,
    h('ul', { class: 'chat', 'aria-live': 'polite' }, nodes),
    h('div', { class: 'chat-foot' },
      statusBar,
      h('form', { class: 'composer', onsubmit: (ev) => { ev.preventDefault(); send('reply'); } },
        ta,
        h('button', { class: 'send', disabled: S.busy, 'aria-label': 'Envoyer' }, '↑')))));
}

function viewMain() {
  const todo = S.view.items.filter((i) => i.status === 'pending' && !isMine(i)).length;
  const tabs = [['home', 'Accueil', todo], ['journal', 'Dépenses'], ['questions', 'Questions', S.tview?.myTurnCount], ['settings', 'Réglages']];
  const current = S.tab === 'add' ? (S.addFrom || 'journal') : S.tab;
  const body = { home: viewHome, journal: viewJournal, questions: viewQuestions, add: viewAdd, settings: viewSettings }[S.tab]();
  return h('div', { class: 'shell' },
    h('header', { class: 'top' }, brand(), h('span', { class: 'who' }, S.me.display_name, avatar(S.me))),
    h('main', { class: 'content' }, body),
    h('nav', { class: 'tabbar', 'aria-label': 'Navigation' }, tabs.map(([k, label, n]) =>
      h('button', { type: 'button', class: current === k ? 'on' : '', 'aria-current': current === k ? 'page' : null, onclick: () => { S.draft = null; S.tab = k; render(); } },
        label, n ? h('span', { class: 'badge' }, n) : null))));
}

// ---------------------------------------------------------------- rendu
function banner() {
  const kids = [];
  if (S.offline) kids.push(h('div', { class: 'banner warn', role: 'status' }, 'Hors ligne : lecture seule des dernières données. Vos ajouts seront envoyés au retour de la connexion.'));
  if (S.queue.length) kids.push(h('div', { class: 'banner', role: 'status' }, `${S.queue.length} envoi(s) en attente de transmission.`));
  if (S.flash) kids.push(h('div', { class: `banner ${S.flash.type === 'err' ? 'bad' : 'ok'}`, role: S.flash.type === 'err' ? 'alert' : 'status' }, S.flash.text));
  return h('div', { class: 'banners' }, kids);
}
const SCREENS = {
  config: viewConfig, login: viewLogin, 'mfa-enroll': viewMfaEnroll, 'mfa-challenge': viewMfaChallenge,
  create: viewCreate, join: viewJoin, waiting: viewWaiting, main: viewMain,
  boot: () => card(brand(), h('p', { class: 'muted' }, 'Chargement…')),
};
function render() {
  const y = window.scrollY;
  document.documentElement.dataset.me = S.me?.slot ? String(S.me.slot) : '';
  // Une réponse de l'autre parent peut arriver pendant qu'on écrit : le texte est
  // conservé dans S.compose (champs data-keep), on restaure ici focus et défilement.
  const a = document.activeElement;
  const focusKey = a && root.contains(a) ? a.getAttribute('data-keep') : null;
  const sel = focusKey ? [a.selectionStart, a.selectionEnd] : null;
  const oldSheet = root.querySelector('.sheet');
  const sheetKey = oldSheet?.dataset.key;
  const sheetTop = oldSheet?.scrollTop ?? 0;
  root.replaceChildren(banner(), (SCREENS[S.screen] || SCREENS.boot)());
  if (S.screen === 'main' && S.sheet) {
    const node = sheetView();
    if (node) {
      root.append(node);
      const sheet = node.querySelector('.sheet');
      const key = `${S.sheet.type}:${S.sheet.id ?? S.sheet.entryId ?? ''}`;
      sheet.dataset.key = key;
      if (key === sheetKey) sheet.classList.add('no-anim');   // pas d'animation d'ouverture à chaque rafraîchissement
      if (key === sheetKey && !S.sheet.toBottom) sheet.scrollTop = sheetTop;
      else if (S.sheet.type === 'thread') sheet.scrollTop = sheet.scrollHeight;   // fil : derniers messages
      delete S.sheet.toBottom;
    }
  }
  if (focusKey) {
    const n = [...root.querySelectorAll('[data-keep]')].find((x) => x.getAttribute('data-keep') === focusKey);
    if (n) { n.focus({ preventScroll: true }); try { n.setSelectionRange(...sel); } catch { /* type sans sélection */ } }
  }
  window.scrollTo(0, y);
}
// Évite d'effacer un formulaire en cours de saisie quand des données arrivent.
function rerender() { if (S.screen === 'main' && S.tab === 'add' && !S.sheet) { root.firstChild?.replaceWith(banner()); return; } render(); }

// Anti-clickjacking : GitHub Pages ne permet pas d'envoyer l'en-tête
// `frame-ancestors` / `X-Frame-Options` (et la CSP en <meta> l'ignore). On refuse
// donc ici de fonctionner dans un cadre : un site tiers ne peut pas afficher
// l'application en transparence pour piéger des clics (« Valider »…).
// Un cadre « sandbox » sans scripts ne peut rien en faire non plus : l'app exige JS.
function isFramed() {
  try { return window.self !== window.top; } catch { return true; }   // accès refusé = cadre d'une autre origine
}
if (isFramed()) {
  root.replaceChildren(card(brand(), h('h1', {}, 'Ouverture bloquée'),
    h('p', {}, 'Pour votre sécurité, Les Bons Comptes ne s’ouvre pas à l’intérieur d’un autre site.'),
    h('a', { class: 'btn primary', href: location.href.split('#')[0], target: '_blank', rel: 'noopener noreferrer' }, 'Ouvrir Les Bons Comptes')));
} else {
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* hors ligne non disponible */ });
  }
  render();
  init().catch((e) => { console.error(e); flash('err', errText(e)); show('login'); });
}
