// Les Bons Comptes : interface (JS natif, sans build).
// Règle d'or côté sécurité : ce fichier N'EST PAS une frontière de confiance.
// Toutes les règles (identité, validation, immuabilité, isolation) sont
// imposées par la base (supabase/schema.sql). Ici on ne fait que de l'affichage.
import * as CONFIG from './config.js';
import {
  CATEGORIES, parseEuros, formatEuros, buildState, describeNet,
  otherOwesCents, journalDigest, discussionDigest, buildThreads, importCsv, exportCsv, spendByCategory, spendByMonth, shareRuleAt, agreedShare, statusGroups, balanceBreakdown, leftToRepay,
  closurePreview, closureChoices, statement, threadsBetween, receiptNames, isShared, nextMonthDay, recurrencesDue, pensionMonths, pensionTermsAt, monthLabel as monthFr, monthStart,
  agreementState, agreementSpend, deName, childrenLabel, knownChildren, forChild, NO_CHILD, searchItems,
} from './ledger.js';
import {
  addDays, daysBetween, mondayOf, buildCustody, changeNight, rhythmAt, nightAt, timeAt, nightsText, countNights, whereNow, monthWeeks, isStale, movedNights, PRESETS, describePattern,
  HOLIDAYS, holidayRuleAt, holidayParts, describeHolidays, publicHolidays,
} from './agenda.js';
import { makeZip } from './zip.js';
import { statementDocument, discussionsDocument, custodyDocument } from './releve.js';

// Version de ce code : le même numéro que dans sw.js (vérifié par npm test).
const VERSION = 29;
const { SUPABASE_URL, SUPABASE_ANON_KEY } = CONFIG;
const VAPID_KEY = CONFIG.VAPID_PUBLIC_KEY || '';        // absente d'un config.js plus ancien : pas de notifications
const SOURCE_URL = CONFIG.SOURCE_URL || 'https://github.com/maxauvy/lesbonscomptes';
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
  cannot_review_own_entry: 'Vous ne pouvez pas valider ce que vous avez saisi vous-même : c’est à l’autre parent de le faire.',
  only_author_can_amend: 'Seul le parent qui a fait cette saisie peut la corriger ou l’annuler.',
  entry_superseded: 'Une correction vient d’être enregistrée. Actualisez la page pour voir la nouvelle version.',
  not_a_member: 'Vous n’avez pas accès à cet espace.',
  household_incomplete: 'L’autre parent n’a pas encore rejoint l’espace (base à mettre à jour : migration 003).',
  no_invitation: 'Il n’y a pas d’invitation en cours pour votre adresse e-mail.',
  household_full: 'Cet espace compte déjà deux parents.',
  same_email: 'Indiquez l’adresse e-mail de l’autre parent, pas la vôtre.',
  invalid_email: 'Adresse e-mail invalide.',
  mfa_required: 'Vous devez d’abord saisir votre code de sécurité.',
  email_not_confirmed: 'Votre adresse e-mail n’a pas encore été vérifiée.',
  already_member: 'Vous avez déjà un espace partagé.',
  bad_receipt_path: 'Le fichier joint n’est pas valide.',
  bad_recurrence: 'Cette opération mensuelle est introuvable. Actualisez la page.',
  bad_refund: 'Ce remboursement doit être rattaché à une dépense de votre espace.',
  bad_agreement: 'Cet accord n’a pas encore été donné, ou il n’appartient pas à votre espace. Actualisez la page.',
  entries_agreement_ok: 'Seule une dépense peut être rattachée à un accord.',
  not_an_agreement: 'Ce n’est pas une demande d’accord.',
  cannot_answer_own_request: 'C’est à l’autre parent de répondre à votre demande.',
  agreement_already_answered: 'Cette demande a déjà reçu une réponse. Actualisez la page.',
  agreement_not_approved: 'L’accord n’a pas encore été donné : pour l’instant, vous pouvez seulement retirer la demande.',
  agreement_declined: 'Cette demande a été refusée. Vous pouvez en faire une nouvelle si besoin.',
  thread_posts_decline_needs_body: 'Expliquez d’abord pourquoi dans le message, puis appuyez sur « Pas d’accord ».',
  threads_agreement_ok: 'Indiquez le montant prévu et la part de chacun.',
  threads_amount_only_agreements: 'Seules les demandes d’accord peuvent avoir un montant.',
  entries_refund_ok: 'Seul un revenu peut être rattaché à une dépense.',
  no_pension: 'Aucune pension n’a été convenue pour ce mois. Mettez-vous d’abord d’accord sur son montant (Réglages → Nos règles).',
  not_the_payer: 'Seul le parent qui verse la pension peut enregistrer les versements.',
  bad_payer: 'Le parent qui verse doit faire partie de l’espace.',
  bad_pension: 'Vérifiez la pension : le montant (0 pour l’arrêter), le mois de début et le jour limite (entre 1 et 28).',
  entries_pension_ok: 'Il manque une information : indiquez le montant, la date et le mois du versement.',
  entries_pension_month_ok: 'Le mois de la pension n’est pas valide.',
  entries_income_ok: 'Il manque une information : indiquez la description, la catégorie et la part de chacun.',
  only_author_can_edit: 'Seul le parent qui l’a créé peut le modifier.',
  recurrence_fixed_fields: 'Ce champ ne peut pas être modifié.',
  date_in_future: 'Cette date est trop éloignée.',
  ledger_is_append_only: 'L’historique ne peut pas être modifié : ajoutez une correction.',
  reviews_contest_needs_comment: 'Expliquez brièvement ce qui ne va pas.',
  entries_expense_ok: 'Vérifiez le montant, la description, la catégorie et la part de chacun.',
  entries_one_successor: 'Une correction a déjà été enregistrée. Actualisez la page.',
  only_asker_can_change_status: 'Seul le parent qui a posé la question peut changer son statut.',
  thread_already_closed: 'Cette question est déjà terminée. Actualisez la page.',
  thread_not_closed: 'Cette question est déjà ouverte. Actualisez la page.',
  unknown_thread: 'Cette question est introuvable. Actualisez la page.',
  bad_entry_link: 'Cette dépense est introuvable dans votre espace.',
  thread_posts_reply_needs_body: 'Écrivez un message.',
  threads_title_check: 'Indiquez un titre (120 caractères maximum).',
  threads_due_only_tasks: 'Seules les tâches et les demandes d’accord peuvent avoir une date.',
  threads_category_check: 'Catégorie invalide.',
  bad_push: 'Ce navigateur utilise un service de notifications que l’application ne connaît pas.',
  push_unknown: 'Cet appareil n’est plus abonné. Activez à nouveau les notifications.',
  push_too_soon: 'Un test vient de partir. Attendez une minute avant d’en demander un autre.',
  push_not_configured: 'L’envoi des notifications n’est pas encore configuré (README, étape 7).',
  bad_shares: 'Chaque part doit être un nombre entier entre 0 et 100.',
  shares_changed: 'Cette proposition vient d’être modifiée. Actualisez la page pour voir la nouvelle.',
  no_change: 'C’est déjà la règle en vigueur.',
  bad_days: 'Durée invalide (de 1 à 90 jours).',
  no_proposal: 'Il n’y a plus de proposition en cours. Actualisez la page.',
  cannot_accept_own_proposal: 'C’est à l’autre parent d’accepter votre proposition.',
  period_closed: 'Les comptes sont arrêtés jusqu’à cette date incluse. Il n’est plus possible d’y ajouter, d’y corriger ou d’y contester quoi que ce soit.',
  pending_items: 'Des dépenses antérieures à cette date attendent encore une réponse. Il faut d’abord les valider ou répondre « Pas d’accord ».',
  closure_changed: 'Les comptes ont changé depuis cette proposition. Refusez-la, puis faites-en une nouvelle.',
  already_closed: 'Les comptes sont déjà arrêtés à cette date.',
  invite_too_soon: 'L’invitation vient déjà d’être envoyée. Attendez un peu avant de la renvoyer, ou transmettez le message vous-même.',
  invite_not_configured: 'L’envoi d’e-mails n’est pas configuré (README, étape 6). Transmettez le message vous-même.',
  space_suspended: 'Cet espace est suspendu : on peut tout consulter, mais plus rien n’y changer.',
  space_ended: 'Cet espace est fermé : on peut tout consulter, mais plus rien n’y changer.',
  end_pending: 'Quelque chose attend encore une réponse. Il faut d’abord tout valider ou répondre « Pas d’accord ».',
  end_changed: 'Les comptes ont changé depuis cette proposition. Refusez-la, puis faites-en une nouvelle.',
  end_state: 'La situation de l’espace a changé. Actualisez la page.',
  end_already_proposed: 'Il y a déjà une proposition en cours. Actualisez la page.',
  partner_missing: 'Ce sera possible une fois que l’autre parent aura rejoint l’espace.',
  bad_date: 'Choisissez une date passée.',
  bad_child: 'Prénom invalide (40 caractères maximum, sans virgule ni point-virgule).',
  too_many_children: 'La liste est limitée à 12 prénoms.',
  children_ok: 'Le choix des enfants est invalide.',
  bad_custody: 'Vérifiez les dates : le rythme part d’un lundi, à partir de cette semaine, et un changement couvre trois mois au plus.',
  no_custody: 'L’agenda n’est pas encore défini à ces dates.',
  custody_already_proposed: 'Une proposition de rythme attend déjà une réponse. Actualisez la page.',
  custody_already_answered: 'Cette demande a déjà reçu une réponse. Actualisez la page.',
  custody_not_yours_to_answer: 'C’est à l’autre parent de répondre à cette demande.',
  custody_refusal_needs_comment: 'Expliquez brièvement pourquoi vous refusez.',
  custody_no_change: 'Cette demande ne changerait rien : les enfants sont déjà chez ce parent à ces dates.',
  custody_changed: 'L’agenda de ces jours-là a changé depuis cette demande. Il faut en faire une nouvelle.',
  custody_too_late: 'Cette demande est trop ancienne pour être acceptée. Il faut en faire une nouvelle.',
  custody_too_many: 'Vous avez déjà 20 demandes en attente. Retirez-en, ou attendez une réponse.',
  bad_holidays: 'Vérifiez la zone et les vacances choisies, puis réessayez.',
  holidays_already_proposed: 'Une proposition pour les vacances attend déjà une réponse. Actualisez la page.',
  bad_link_label: 'Indiquez pour qui est ce lien, en 40 caractères au plus.',
  custody_too_many_links: 'Vous avez déjà 10 liens actifs. Coupez-en un avant d’en créer un autre.',
  unknown_custody_link: 'Ce lien est déjà coupé. Actualisez la page.',
  unknown_custody_request: 'Cette demande est introuvable. Actualisez la page.',
};
function errText(e) {
  const m = String(e?.message || e || '');
  for (const k of Object.keys(ERR)) if (m.includes(k)) return ERR[k];
  if (e?.status === 429 || /rate limit|too many/i.test(m)) return 'Il y a eu trop de tentatives ou trop d’e-mails envoyés. Patientez quelques minutes.';
  if (/TOTP|mfa_verification|invalid.*code/i.test(m)) return 'Ce code est incorrect. Saisissez celui qui s’affiche en ce moment dans votre application de codes.';
  if (/expired or is invalid|invalid.*token|otp/i.test(m)) return 'Ce code est incorrect ou a expiré. Demandez-en un nouveau si besoin.';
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
  view: null, digest: null, tab: 'home', part: 'rules', filter: 'all', fcat: '', bilan: false, month: '', paneClosed: false, period: 'year', openChart: new Set(), sheet: null, flash: null, busy: false,
  queue: LS.get('queue', []), draft: null, invites: [], offline: false, ctx: {}, lastSync: null,
  // Questions / tâches. threadsAvailable = false tant que la migration 002 n'est pas passée.
  threads: [], posts: [], tview: null, ddigest: null, qfilter: 'open', qcat: LS.get('qcat', ''), child: LS.get('child', ''), compose: {}, threadsAvailable: true,
  // Mouvements de chaque mois (modèles). recurrencesAvailable = false tant que la migration 009 n'est pas passée.
  recurrences: [], recurrencesAvailable: false,
  // Pension alimentaire (migration 010) : accords successifs acceptés par les deux.
  pensionTerms: [], pensionAvailable: false,
  // Partage convenu par catégorie (migration 014) : accords successifs.
  shareRules: [], sharesAvailable: false,
  // Agenda de garde (migration 025) : demandes et réponses ; `custody` en est déduit (agenda.js).
  custodyRequests: [], custodyAnswers: [], custodyAvailable: false, custody: null, custodyMonth: null, custodyForm: null, custodyAll: false,
  schoolHolidays: [], holidaysRead: false, holidayForm: null,         // dates officielles (migration 027) ; vide : vacances pas proposées
  custodyLinks: null,                            // liens d'abonnement (migration 026) ; null : pas proposés
  // Remboursements par un tiers (migration 011) : colonne entries.refund_of.
  refundsAvailable: false,
  // Accord avant de dépenser (migration 012) : colonne entries.agreement_id.
  agreementsAvailable: false,
  // Défilement : page affichée, position de chacune, et s'il faut la retrouver (retour).
  shown: null, scrolls: {}, keepScroll: false, opener: null,
};
let channel = null;
let pollTimer = null;

// Version large (ordinateur) : menu à gauche, et un volet à droite à la place des feuilles
// (fiche, « Pas d'accord », conversation, ajout). En dessous de cette largeur, rien ne change.
// Même seuil dans styles.css.
const WIDE = matchMedia('(min-width: 1080px)');
const isWide = () => WIDE.matches;
WIDE.addEventListener('change', () => {
  if (S.sheet?.auto) S.sheet = null;            // fiche ouverte d'office dans le volet : pas de fenêtre en rétrécissant
  if (S.screen !== 'main') return;
  const form = root.querySelector('.add-form');
  render();
  if (form) root.querySelector('.add-form')?.replaceWith(form);     // saisie en cours gardée, photo comprise
});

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
  document.addEventListener('visibilitychange', () => { if (!document.hidden && S.screen === 'main') { refreshData(); checkVersion(); } });
  await route();
  checkVersion();
}

// -- version : une application installée peut rester ouverte des jours avec un ancien code.
// On compare avec le numéro en ligne au démarrage et à chaque retour, toutes les 10 minutes au plus.
async function checkVersion(asked = false) {
  if (!asked && Date.now() - (S.versionAt || 0) < 10 * 60000) return;
  S.versionAt = Date.now();
  let online = null;
  try {
    const res = await fetch('sw.js', { cache: 'no-store' });
    if (res.ok) online = Number((await res.text()).match(/lesbonscomptes-v(\d+)/)?.[1]) || null;
  } catch { /* hors ligne */ }
  const before = S.versionOnline;
  if (online) S.versionOnline = online; else S.versionAt = 0;          // pas de réponse : on redemandera au prochain retour
  S.versionFailed = !online;
  if (asked || S.versionOnline !== before) render();
}
const outdated = () => S.versionOnline > VERSION;
// Jamais tout seul : recharger ferait perdre une saisie en cours.
function updateApp() {
  if (S.custodyForm || S.holidayForm || Object.entries(S.compose).some(([k, v]) => k !== 'new:kind' && String(v || '').trim())) {
    if (!confirm('Un texte ou une proposition que vous n’avez pas envoyé sera perdu. Mettre à jour quand même ?')) return;
  }
  busy(async () => {
    // Remplace aussi les copies que garde le navigateur, sinon l'ancien code pourrait revenir.
    const own = performance.getEntriesByType('resource').map((r) => r.name).filter((u) => u.startsWith(location.origin) && /\.(js|css)$/.test(new URL(u).pathname));
    await Promise.allSettled([location.href.split('#')[0], ...own].map((u) => fetch(u, { cache: 'reload' })));
    location.reload();
  });
}
function updateNote() {
  if (!outdated()) return null;
  return h('section', { class: 'callout update-note', role: 'status' }, h('p', {}, h('strong', {}, 'Une nouvelle version est prête.'), ' Vos données ne changent pas.'), btn('Mettre à jour', updateApp));
}
function versionPanel() {
  return h('section', { class: 'panel version-panel' }, h('h2', {}, 'Version de l’application'),
    h('p', { role: 'status' }, h('strong', {}, `Version ${VERSION}`), outdated() ? ` · la version ${S.versionOnline} est prête`
      : S.versionFailed ? ' · impossible de vérifier, réessayez avec du réseau' : S.versionOnline ? ' · à jour' : ''),
    outdated() ? btn('Mettre à jour', updateApp) : btn('Vérifier', () => busy(() => checkVersion(true)), 'btn'));
}

async function route() {
  S.flash = null;
  const cache = LS.get('cache', null);
  if (!navigator.onLine && cache && cache.uid) {            // lancement hors ligne : lecture seule + file d'attente
    Object.assign(S, { offline: true, user: { id: cache.uid }, members: cache.members, entries: cache.entries, reviews: cache.reviews,
      threads: cache.threads || [], posts: cache.posts || [], recurrences: cache.recurrences || [], recurrencesAvailable: !!cache.recurrences?.length,
      refundsAvailable: (cache.entries || []).some((e) => 'refund_of' in e),
      agreementsAvailable: (cache.entries || []).some((e) => 'agreement_id' in e),
      schoolHolidays: cache.schoolHolidays || [],
      custodyRequests: cache.custodyRequests || [], custodyAnswers: cache.custodyAnswers || [], custodyAvailable: !!cache.custodyRequests?.length,
      shareRules: cache.shareRules || [], sharesAvailable: !!cache.household && 'shares_proposed_by' in cache.household,
      pensionTerms: cache.pensionTerms || [], pensionAvailable: !!cache.household && 'pension_proposed_by' in cache.household, household: cache.household || null });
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
  S.me = members.find((m) => m.user_id === S.user.id);
  await setMembers(members);
  await refreshData();
  subscribe();
  clearInterval(pollTimer);
  pollTimer = setInterval(() => { if (!document.hidden) refreshData(); }, 90000);
  flushQueue();
  if (!LS.get(`toured:${S.user.id}`, false)) S.tourPending = true;   // première arrivée sur cet appareil
  show('main');
  maybeWelcome();
  openFromNotification();
  syncPush();
}

// Le premier parent peut commencer seul. En attendant l'autre, on le représente
// par un membre provisoire (slot 2) : le solde, « X vous devra… » et les questions
// fonctionnent normalement. Il n'existe que dans cette page, jamais en base.
const INVITEE = 'invite-en-attente';
const isInviteePending = () => S.members.some((m) => m.placeholder);
async function setMembers(members) {
  S.invitation = null;
  if (members.length >= 2) { S.members = members; return; }
  const { data: inv } = await S.sb.from('invitations').select('*').maybeSingle();
  S.invitation = inv || null;
  S.members = [...members, {
    household_id: members[0].household_id, user_id: INVITEE, slot: 2, placeholder: true,
    display_name: inv?.partner_name || 'L’autre parent', email: inv?.email || '',
  }];
}

function teardown() {
  if (channel) { S.sb.removeChannel(channel); channel = null; }
  clearInterval(pollTimer);
  Object.assign(S, {
    user: null, members: [], me: null, entries: [], reviews: [], view: null, digest: null, push: null,
    tab: 'home', part: 'rules', filter: 'all', sheet: null, draft: null, flash: null, invites: [], invitation: null, lastSync: null,
    threads: [], posts: [], tview: null, ddigest: null, qfilter: 'open', qcat: LS.get('qcat', ''), child: LS.get('child', ''), compose: {}, threadsAvailable: true,
    recurrences: [], recurrencesAvailable: false,
    custodyRequests: [], custodyAnswers: [], custodyAvailable: false, custody: null, custodyMonth: null, custodyForm: null, custodyAll: false, custodyLinks: null, holidaysRead: false, holidayForm: null,
    household: null, hevents: [], rulesAvailable: false, cevents: [], closuresAvailable: false, closureSel: null,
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
// Mouvements de chaque mois (migration 009) : absents, l'application fonctionne sans.
// Remboursements par un tiers : la colonne existe-t-elle (migration 011) ?
async function probeRefunds() {
  const { error } = await S.sb.from('entries').select('refund_of').limit(1);
  if (error && !missingTable(error)) throw error;
  S.refundsAvailable = !error;
}
// Accord avant de dépenser : la colonne existe-t-elle (migration 012) ?
async function probeAgreements() {
  const { error } = await S.sb.from('entries').select('agreement_id').limit(1);
  if (error && !missingTable(error)) throw error;
  S.agreementsAvailable = !error;
}
async function fetchRecurrences() {
  try {
    const rows = await fetchAll('recurrences');
    S.recurrencesAvailable = true;
    return rows;
  } catch (e) {
    if (!missingTable(e)) throw e;
    S.recurrencesAvailable = false;
    return [];
  }
}
async function updateRecurrence(id, patch) {
  if (S.offline) throw new Error('Vous êtes hors ligne. Réessayez quand la connexion sera rétablie.');
  const { error } = await S.sb.from('recurrences').update(patch).eq('id', id);
  if (error) throw error;
  const r = S.recurrences.find((x) => x.id === id);
  if (r) Object.assign(r, patch);
}
// Après l'enregistrement d'une échéance : on propose la suivante (le mois d'après).
async function advanceRecurrence(rec) {
  try { await updateRecurrence(rec.id, { next_on: nextMonthDay(rec.next_on, rec.day_of_month) }); }
  catch { /* rattrapé au prochain chargement : le mois enregistré compte comme fait */ }
}
// Mois déjà enregistrés depuis un modèle (ex. hors ligne, ou depuis un autre appareil) : on avance.
async function catchUpRecurrences() {
  if (locked()) return;
  if (!S.recurrencesAvailable || S.offline) return;
  const { advance } = recurrencesDue(S.recurrences, S.entries, S.user.id, todayLocal());
  for (const a of advance) { try { await updateRecurrence(a.id, { next_on: a.next_on }); } catch { /* plus tard */ } }
}
async function refreshData() {
  if (S.offline || !S.sb) return;
  try {
    if (isInviteePending()) {
      const { data: members } = await S.sb.from('members').select('*').order('slot');
      if (members?.length) {
        await setMembers(members);
        if (!isInviteePending()) { flash('ok', `${other().display_name} a rejoint l’espace.`); subscribe(); }
      }
    }
    const [entries, reviews, { threads, posts }, recurrences] = await Promise.all([fetchAll('entries'), fetchAll('reviews'), fetchThreads(), fetchRecurrences(), fetchRule(), fetchCustody(), probeRefunds(), probeAgreements()]);
    Object.assign(S, { entries, reviews, threads, posts, recurrences, lastSync: new Date() });
    LS.set('cache', { uid: S.user.id, members: S.members, entries, reviews, threads, posts, recurrences, pensionTerms: S.pensionTerms, shareRules: S.shareRules, custodyRequests: S.custodyRequests, custodyAnswers: S.custodyAnswers, schoolHolidays: S.schoolHolidays, household: S.household });
    recompute();
    await catchUpRecurrences();
    await digestNow();
    if (S.screen === 'main') rerender();
  } catch (e) {
    if (!isNetworkError(e)) flash('err', errText(e));
  }
}
// Validation automatique sans réponse (migration 004) : la règle acceptée par les
// deux parents, la proposition en cours, et l'historique des étapes.
async function fetchRule() {
  try {
    const [{ data: hh, error }, { data: ev, error: e2 }] = await Promise.all([
      S.sb.from('households').select('*').maybeSingle(),
      S.sb.from('household_events').select('*').order('seq'),
    ]);
    if (error) throw error;
    if (e2) throw e2;
    S.household = hh || null;
    S.hevents = ev || [];
    S.rulesAvailable = !!hh && 'auto_accept_days' in hh;
    // Clôture (migration 006).
    S.closuresAvailable = !!hh && 'closed_through' in hh;
    S.cevents = [];
    if (S.closuresAvailable) {
      const { data, error: e3 } = await S.sb.from('closure_events').select('*').order('seq');
      if (e3) throw e3;
      S.cevents = data || [];
    }
    // Pension alimentaire (migration 010).
    S.pensionAvailable = !!hh && 'pension_proposed_by' in hh;
    S.pensionTerms = S.pensionAvailable ? await fetchAll('pension_terms') : [];
    // Partage par catégorie (migration 014).
    S.sharesAvailable = !!hh && 'shares_proposed_by' in hh;
    S.shareRules = S.sharesAvailable ? await fetchAll('share_rules') : [];
    // Fermeture de l'espace (migration 016).
    S.endAvailable = !!hh && 'ended_at' in hh;
    S.endEvents = S.endAvailable ? await fetchAll('household_end_events') : [];
  } catch (e) {
    if (!missingTable(e)) throw e;
    S.rulesAvailable = false; S.hevents = [];
    S.closuresAvailable = false; S.cevents = [];
    S.pensionAvailable = false; S.pensionTerms = [];
    S.sharesAvailable = false; S.shareRules = [];
    S.endAvailable = false; S.endEvents = [];
  }
}
// Agenda de garde (migration 025) : absent, l'application fonctionne sans.
async function fetchCustody() {
  try {
    // Les réponses d'abord : une réponse arrivée entre les deux lectures ne manque jamais de sa demande.
    const answers = await fetchAll('custody_answers');
    const requests = await fetchAll('custody_requests');
    Object.assign(S, { custodyRequests: requests, custodyAnswers: answers, custodyAvailable: true });
    // Liens d'abonnement : jamais gardés hors ligne. Une panne passagère ne vide pas la liste.
    const [{ data: links, error }, dates] = await Promise.all([S.sb.rpc('custody_links'), S.holidaysRead ? null : S.sb.rpc('school_holidays')]);
    // Une fois par session : ces dates changent une fois par an.
    if (!dates) { /* déjà lues */ } else if (!dates.error) Object.assign(S, { schoolHolidays: dates.data, holidaysRead: true }); else if (dates.error.code === 'PGRST202') S.schoolHolidays = [];
    if (!error) S.custodyLinks = links; else if (error.code === 'PGRST202') S.custodyLinks = null;
  } catch (e) {
    if (!missingTable(e)) throw e;
    Object.assign(S, { custodyRequests: [], custodyAnswers: [], custodyAvailable: false });
  }
}
// Espace fermé (migration 016) : tout se lit, rien ne s'écrit. La base l'impose ; ici on retire les boutons.
const ended = () => !!S.household?.ended_at;
// Espace suspendu par l'administrateur (migration 021) : même lecture seule.
const suspended = () => !!S.household?.suspended_at;
const locked = () => ended() || suspended();
const lockedText = () => (suspended() ? ERR.space_suspended : ERR.space_ended);
const lastDay = () => (ended() ? dayKey(S.household.ended_at) : todayLocal());     // la pension s'arrête de courir à la fermeture
const closedThrough = () => S.household?.closed_through || null;
// Enfants (migration 013) : liste commune de l'espace. Avec un seul enfant, rien à
// choisir ni à afficher ; à partir de deux (liste ou dépenses passées), on précise.
const childrenOn = () => !!S.household && 'children' in S.household;
const childrenList = () => S.household?.children || [];
const allChildren = () => (childrenOn() ? knownChildren(childrenList(), S.view.items) : []);
const showChildren = () => allChildren().length > 1;
const childrenSub = (x) => (x.children?.length && showChildren() ? ` · ${childrenLabel(x.children)}` : '');
const closureProposal = () => (S.household?.closure_proposed_by
  ? { through: S.household.closure_proposed_through, net: Number(S.household.closure_proposed_net), by: S.household.closure_proposed_by } : null);
const ruleOf = (hh) => (hh?.auto_accept_days ? { days: hh.auto_accept_days, since: hh.auto_accept_since, pauses: hh.pauses, suspendedAt: hh.suspended_at } : null);
const ruleProposal = () => (S.household?.auto_accept_proposed_by ? { days: S.household.auto_accept_proposed_days, by: S.household.auto_accept_proposed_by } : null);
const daysLabel = (d) => (d ? `${d} jours` : 'désactiver');

function recompute() {
  S.view = buildState(S.entries, S.reviews, S.members, { rule: ruleOf(S.household), closedThrough: closedThrough() });
  S.tview = buildThreads(S.threads, S.posts, S.user.id, S.entries);
  S.custody = buildCustody(S.custodyRequests, S.custodyAnswers, S.schoolHolidays);
  if (locked()) { S.tview.myTurnCount = 0; for (const t of S.tview.list) t.myTurn = false; }     // plus personne n'est attendu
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
    .on('postgres_changes', { event: '*', schema: 'public', table: 'recurrences', filter: `household_id=eq.${hid}` }, onChange)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'pension_terms', filter: `household_id=eq.${hid}` }, onChange)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'share_rules', filter: `household_id=eq.${hid}` }, onChange)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'household_end_events', filter: `household_id=eq.${hid}` }, onChange)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'custody_requests', filter: `household_id=eq.${hid}` }, onChange)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'custody_answers', filter: `household_id=eq.${hid}` }, onChange)
    .subscribe();
}

// ---------------------------------------------------------------- file d'attente d'envoi (hors ligne)
// Chaque ligne a un identifiant généré ici : renvoyer deux fois est sans effet (23505).
const QUEUE_TABLES = { entry: 'entries', review: 'reviews', thread: 'threads', post: 'thread_posts', rec: 'recurrences' };
function saveQueue() { LS.set('queue', S.queue); }
async function flushQueue() {
  if (S.offline || !S.sb || !S.queue.length) return;
  const rest = [];
  let stop = false;
  for (const item of S.queue) {
    if (stop) { rest.push(item); continue; }
    const table = QUEUE_TABLES[item.t];
    let { error } = await S.sb.from(table).insert(item.row);
    // Migration 008 pas encore passée : la question part sans sa catégorie.
    if (error && item.t === 'thread' && 'category' in item.row && /category/.test(String(error.message))
        && (error.code === 'PGRST204' || error.code === '42703')) {
      const { category, ...row } = item.row;
      ({ error } = await S.sb.from(table).insert(row));
    }
    if (!error || error.code === '23505') continue;                 // envoyé (ou déjà reçu)
    if (isNetworkError(error)) { rest.push(item); stop = true; continue; }
    flash('err', `L’un de vos envois a été refusé : ${errText(error)}`);       // refus définitif : on ne le rejoue pas
  }
  S.queue = rest; saveQueue();
  if (S.queue.length !== 0) render();
}
async function submitRow(t, row) {
  S.queue.push({ t, row }); saveQueue();
  await flushQueue();
  await refreshData();
  const stuck = S.queue.some((i) => i.row.id === row.id);
  if (stuck) flash('ok', 'C’est enregistré sur cet appareil et sera envoyé dès que la connexion sera rétablie.');
  return !stuck;
}

// ---------------------------------------------------------------- vues : écrans d'accès
function card(...kids) { return h('main', { class: 'card narrow' }, ...kids); }
const wideCard = (...kids) => h('main', { class: 'card narrow roomy' }, ...kids);       // deux colonnes sur grand écran
function field(label, input, hint) {
  return h('label', { class: 'field' }, h('span', { class: 'lbl' }, label), input, hint ? h('span', { class: 'hint' }, hint) : null);
}
// Choix parmi quelques valeurs (catégories, part) : boutons radio habillés en pastilles.
function pick(name, value, label, checked, extra = {}) {
  return h('label', { class: 'pick' },
    h('input', { type: 'radio', name, value, checked, class: 'visually-hidden', ...extra }), h('span', {}, label));
}
// Un ou plusieurs enfants : mêmes pastilles, en cases à cocher. Affiché à partir de
// deux prénoms (la liste de l'espace, plus ceux déjà choisis qui n'y sont plus).
function childrenPicks(chosen) {
  const names = [...new Set([...childrenList(), ...(chosen || [])])];
  if (!childrenOn() || names.length < 2) return null;
  return h('fieldset', { class: 'picks cats-pick kids-pick' }, h('legend', {}, 'Pour quel enfant ? (facultatif)'),
    names.map((n) => pick('child', n, n, (chosen || []).includes(n), { type: 'checkbox' })),
    h('span', { class: 'hint' }, 'Vous pouvez en choisir plusieurs.'));
}
// Choix fait dans un formulaire. Sans pastilles : on garde ce qui était là, sinon l'enfant unique.
function chosenChildren(form, before) {
  if (form.querySelector('.kids-pick')) { const c = new FormData(form).getAll('child').map(String); return c.length ? c : null; }
  if (before?.length) return before;
  return before === undefined && childrenList().length === 1 ? [...childrenList()] : null;
}
function btn(text, onclick, cls = 'primary', extra = {}) {
  return h('button', { type: 'button', class: `btn ${cls}`, onclick, disabled: S.busy || extra.disabled }, text);
}
// Logo « les deux points, d'accord » : un cercle par parent, la zone commune validée.
// Couleurs prises dans le thème (clair / sombre) ; même dessin que icons/logo.svg.
function logoMark(size = 28) {
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
  const svg = el('svg', { viewBox: '0 0 64 64', width: size, height: size, class: 'logo', 'aria-hidden': 'true' });
  svg.append(
    el('circle', { class: 'logo-p1', cx: 24, cy: 32, r: 18 }),
    el('circle', { class: 'logo-p2', cx: 40, cy: 32, r: 18 }),
    el('path', { class: 'logo-lens', d: 'M32 15.9 A18 18 0 0 1 32 48.1 A18 18 0 0 1 32 15.9 Z' }),
    el('path', { class: 'logo-check', d: 'M27.2 32.4 L30.6 35.8 L36.9 28.6', fill: 'none', 'stroke-width': 2.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  return svg;
}
function brand() { return h('div', { class: 'brand' }, logoMark(30), h('strong', {}, 'Les Bons Comptes')); }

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
      h('button', { type: 'button', class: 'btn link', onclick: () => show('login', { email: c.email }) }, 'Changer d’adresse ou recevoir un nouveau code')]);
  if (!emailStep) {
    return card(brand(), h('h1', {}, 'Vérifiez vos e-mails'), form);
  }
  return landing(form);
}

// Page d'accueil : ce qu'est l'application, avant de donner son adresse. Le
// formulaire reste en haut ; le reste se lit en faisant défiler.
const dataLink = (text = 'Vos données : qui les voit, où elles sont') => h('a', { href: 'donnees.html' }, text);
// Demandé par la licence (AGPL, article 13) : ceux qui utilisent l'application peuvent en obtenir le code.
const sourceLink = () => h('a', { href: SOURCE_URL, target: '_blank', rel: 'noopener noreferrer' }, 'Code source');
// Dit avant l'inscription, pas seulement dans la page « Vos données ».
const testNotice = () => h('p', { class: 'muted small test-notice' }, h('strong', {}, 'Application en test, sans garantie. '),
  'Un espace peut être suspendu ou effacé sans préavis : téléchargez régulièrement une sauvegarde. ', h('a', { href: 'donnees.html' }, 'En savoir plus'));
function landing(form) {
  const step = (n, ic, title, text) => h('li', { class: 'lp-step' },
    h('span', { class: `lp-num p${n === 2 ? 2 : 1}`, 'aria-hidden': 'true' }, icon(ic, 20)),
    h('div', {}, h('strong', {}, title), h('p', {}, text)));
  const faq = (q, ...a) => h('details', { class: 'lp-faq' }, h('summary', {}, q), h('p', {}, ...a));
  return h('main', { class: 'landing narrow' },
    h('section', { class: 'card lp-hero' },
      h('div', { class: 'lp-pitch' },
        h('div', { class: 'lp-brand' }, logoMark(96), h('strong', {}, 'Les Bons Comptes')),
        h('h1', {}, 'Les frais et la garde des enfants, validés à deux.'),
        h('p', { class: 'lp-lead' }, 'Une application pensée pour les parents séparés. Chacun note ce qu’il a payé pour les enfants, l’autre valide. L’agenda de garde suit la même règle : rien ne change sans l’accord des deux.')),
      h('div', { class: 'lp-form' }, h('h2', { class: 'lp-form-title' }, 'Se connecter ou s’inscrire'), form,
        h('p', { class: 'muted small' }, 'Vous n’avez pas de mot de passe à retenir : à chaque connexion, y compris la première, vous recevez un code par e-mail.'),
        testNotice())),
    // Avant de s'inscrire : la page « À quoi ça ressemble », annoncée par trois mini-écrans.
    h('a', { class: 'lp-preview', href: 'apercu.html' },
      h('span', { class: 'lp-thumbs', 'aria-hidden': 'true' },
        ['1-noter', '4-solde', '2-valider'].map((n) => h('img', { src: `apercu/mini-${n}.webp`, alt: '', width: 160, height: 346 }))),
      h('span', { class: 'lp-preview-text' }, h('strong', {}, 'Voir à quoi ça ressemble'),
        h('span', {}, 'Suivez deux parents pendant un mois, en 8 étapes illustrées.')),
      h('span', { class: 'lp-preview-go', 'aria-hidden': 'true' }, '›')),
    h('section', { class: 'lp-block lp-how' }, h('h2', {}, 'Comment ça marche'),
      h('ol', { class: 'lp-steps' },
        step(1, 'plus', 'Chacun note ce qu’il a payé', 'Cantine, pharmacie, judo… Il suffit d’indiquer le montant et à quoi il correspond. Si vous remboursez l’autre parent, vous le notez de la même façon.'),
        step(2, 'check', 'L’autre parent valide ou répond « Pas d’accord »', 'S’il est d’accord, il valide en un clic. Sinon, il explique pourquoi, et la dépense peut être corrigée.'),
        step(1, 'home', 'Les comptes restent à jour', 'Seules les dépenses validées sont prises en compte dans le solde. Et si vous avez une simple question sur une dépense, vous pouvez la poser sans la refuser.'),
        step(2, 'calendar', 'L’agenda de garde se décide aussi à deux', 'Vous fixez le rythme et le partage des vacances une fois. Ensuite, chacun peut demander un changement, que l’autre accepte ou refuse. Vous pouvez suivre l’agenda dans le calendrier de votre téléphone.')),
      h('p', { class: 'lp-tour' }, h('a', { href: 'apercu.html' }, 'Voir un exemple en images'))),
    h('section', { class: 'lp-block lp-rules' }, h('h2', {}, 'Les règles, les mêmes pour vous deux'),
      h('ul', { class: 'lp-promises' },
        h('li', {}, icon('check', 18), h('span', {}, h('strong', {}, 'Chacun valide ce que l’autre a noté. '), 'Il est impossible de valider ses propres dépenses.')),
        h('li', {}, icon('check', 18), h('span', {}, h('strong', {}, 'L’historique est conservé. '), 'Si une dépense est corrigée ou annulée, l’ancienne version reste consultable. Vous voyez tous les deux exactement le même historique.')),
        h('li', {}, icon('check', 18), h('span', {}, h('strong', {}, 'Vos données restent entre vous deux. '), 'L’application est gratuite et sans publicité. Vos données ne sont jamais revendues, et vous pouvez les exporter quand vous voulez.')))),
    h('section', { class: 'lp-block lp-join' }, h('h2', {}, 'L’inscription, étape par étape'),
      h('ol', { class: 'lp-signup' },
        h('li', {}, h('strong', {}, 'Votre adresse e-mail'), ', pour recevoir un code à 6 chiffres.'),
        h('li', {}, h('strong', {}, 'Un code de sécurité'), ' avec l’application gratuite Google Authenticator. L’installation prend environ deux minutes et ne se fait qu’une fois. Ainsi, même si quelqu’un accédait à votre boîte mail, il ne pourrait pas valider de dépenses à votre place.'),
        h('li', {}, h('strong', {}, 'Votre espace'), ', avec votre prénom, celui de l’autre parent et son adresse e-mail. Vous pouvez commencer sans attendre son inscription.')),
      h('p', { class: 'muted small' }, 'Ensuite, vous restez connecté sur cet appareil.')),
    h('section', { class: 'lp-block lp-faqs' }, h('h2', {}, 'Questions fréquentes'),
      faq('Et si l’autre parent ne répond pas ?', 'Les dépenses qu’il n’a pas encore validées restent « en attente », et vous le voyez tous les deux. Il reçoit un rappel par e-mail tous les 3 jours. Vous pouvez aussi convenir ensemble que les dépenses restées sans réponse seront validées automatiquement au bout de 7, 15 ou 30 jours.'),
      faq('Et s’il n’est pas d’accord ?', 'Il répond « Pas d’accord » et explique pourquoi. La dépense n’est alors pas comptée dans le solde. Vous pouvez en discuter dans l’application, puis la corriger ou l’annuler.'),
      faq('Et si l’autre parent ne répond pas à une demande de changement de garde ?', 'Rien ne change : pour la garde, un silence ne vaut jamais accord. La demande reste visible jusqu’à ce qu’il réponde ou que vous la retiriez.'),
      faq('Et si je change de téléphone ?', 'Le plus simple est de prévoir le coup en ajoutant un second appareil dans les Réglages. Sinon, la personne qui gère l’application peut réinitialiser votre code de sécurité. Vous aurez toujours besoin du code reçu par e-mail pour vous reconnecter.'),
      faq('Qui voit mes données ?', 'Dans l’application, seuls vous et l’autre parent y avez accès. Techniquement, la personne qui gère l’application peut aussi accéder à la base de données. C’est pourquoi l’historique est protégé : s’il était modifié, cela se verrait. ', dataLink('Tout savoir sur vos données')),
      faq('Est-ce que ça remplace un accord ou un jugement ?', 'Non. L’application garde une trace de ce que vous validez, mais c’est à vous de décider de la part de chacun (50 % par défaut) et des jours de garde. Si un jugement les fixe, c’est lui qui s’applique.')),
    h('p', { class: 'lp-foot muted small' }, h('a', { href: '#top', onclick: (ev) => { ev.preventDefault(); scrollTo({ top: 0, behavior: 'smooth' }); document.querySelector('input[name=email]')?.focus({ preventScroll: true }); } }, 'Commencer avec mon adresse e-mail'), ' · ', h('a', { href: 'donnees.html' }, 'Vos données'), ' · ', sourceLink()));
}

// Sur téléphone, on ne peut pas scanner un QR code affiché sur son propre écran :
// on propose plutôt le lien otpauth:// qui ouvre directement l'application.
const MOBILE = matchMedia('(pointer: coarse)').matches && /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
const platform = () => (/iPhone|iPad|iPod/i.test(navigator.userAgent) ? 'ios' : /Android/i.test(navigator.userAgent) ? 'android' : null);
const AUTH_APP = {
  ios: 'https://apps.apple.com/app/google-authenticator/id388497605',
  android: 'https://play.google.com/store/apps/details?id=com.google.android.apps.authenticator2',
};
function copyBtn(text, label) {
  return btn(label, async () => {
    try { await navigator.clipboard.writeText(text); flash('ok', 'Copié.'); } catch { flash('err', 'La copie n’a pas fonctionné. Sélectionnez le texte à la main.'); }
  }, 'btn');
}

// La personne quitte la page pour aller dans son application d'authentification :
// si le navigateur recharge l'onglet entre-temps, on reprend le MÊME facteur (sinon
// le compte enregistré dans l'application ne correspondrait plus). Gardé le temps
// de l'activation seulement, dans sessionStorage (cet onglet uniquement).
const PENDING_FACTOR = 'lbc.pendingFactor';
async function startEnroll() {
  const { data: f } = await S.sb.auth.mfa.listFactors();
  const unverified = (f?.all || []).filter((x) => x.status === 'unverified');
  let kept = null;
  try { kept = JSON.parse(sessionStorage.getItem(PENDING_FACTOR) || 'null'); } catch { /* ignoré */ }
  if (kept && kept.uid === S.user?.id && unverified.some((x) => x.id === kept.factor.id)) return kept.factor;
  for (const x of unverified) await S.sb.auth.mfa.unenroll({ factorId: x.id });
  const { data, error } = await S.sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: `Appareil ${new Date().toLocaleDateString('fr-FR')} ${Math.random().toString(36).slice(2, 6)}` });
  if (error) { flash('err', errText(error)); return null; }
  try { sessionStorage.setItem(PENDING_FACTOR, JSON.stringify({ uid: S.user?.id, factor: data })); } catch { /* ignoré */ }
  return data;
}
const forgetPendingFactor = () => { try { sessionStorage.removeItem(PENDING_FACTOR); } catch { /* ignoré */ } };
function viewMfaEnroll() {
  const c = S.ctx;
  if (!c.factor && !c.loading) {
    c.loading = true;
    startEnroll().then((factor) => { if (factor) { S.ctx = { ...S.ctx, factor, loading: false }; render(); } else S.ctx.loading = false; });
  }
  const f = c.factor;
  const uri = f && /^otpauth:\/\//.test(f.totp.uri || '') ? f.totp.uri : null;
  const store = AUTH_APP[platform()];
  return wideCard(brand(), h('div', { class: 'enroll' }, h('div', {}, h('h1', {}, 'Sécuriser votre compte'),
    h('p', {}, 'Cette étape prend environ 2 minutes et ne se fait qu’une fois. Ensuite, vous restez connecté sur ce téléphone.'),
    h('p', { class: 'muted' }, 'Ainsi, personne ne peut se connecter à votre place, même en ayant accès à votre boîte mail : il faut aussi un code qui ne s’affiche que sur votre téléphone.'),
    h('ol', { class: 'steps big-steps' },
      h('li', {}, h('strong', {}, 'Installez Google Authenticator'), ' (gratuit). ',
        store ? h('a', { href: store, target: '_blank', rel: 'noopener' }, 'L’installer') : null,
        h('span', { class: 'hint block' }, 'Vous avez déjà une application de ce type (Microsoft Authenticator, 2FAS…) ? Elle convient aussi.')),
      h('li', {}, h('strong', {}, MOBILE ? 'Appuyez sur le bouton ci-dessous' : 'Scannez ce QR code avec l’application'),
        MOBILE ? '. L’application s’ouvre et enregistre le compte.' : ' (bouton « + », puis « Scanner un QR code »).'),
      h('li', {}, h('strong', {}, 'Revenez ici'), ' et saisissez le code à 6 chiffres affiché par l’application.'))),
    h('div', {}, !f ? h('p', { class: 'muted' }, 'Préparation…')
      : MOBILE
        ? [uri ? h('a', { class: 'btn primary', href: uri }, 'Ouvrir mon application de codes') : null,
          h('details', {}, h('summary', {}, 'Ça ne marche pas ? Saisir la clé à la main'),
            h('p', { class: 'hint' }, 'Dans l’application : « + », puis « Saisir une clé de configuration ». Nom : Les Bons Comptes. Clé :'),
            h('code', { class: 'secret' }, f.totp.secret),
            copyBtn(f.totp.secret, 'Copier la clé'),
            h('p', { class: 'hint' }, 'Ou ouvrez cette page sur un ordinateur pour scanner le QR code.'))]
        : [h('div', { class: 'qr' }, h('img', { src: f.totp.qr_code, alt: 'QR code à scanner', width: 200, height: 200 })),
          h('details', {}, h('summary', {}, 'Saisir la clé à la main'), h('code', { class: 'secret' }, f.totp.secret))],
    f ? h('form', {
      class: 'stack',
      onsubmit: (ev) => {
        ev.preventDefault();
        const code = String(new FormData(ev.target).get('code')).replace(/\s/g, '');
        busy(async () => {
          const { error } = await S.sb.auth.mfa.challengeAndVerify({ factorId: f.id, code });
          if (error) return flash('err', errText(error));
          forgetPendingFactor();
          if (c.returnTo) { S.ctx = {}; S.tab = c.returnTo; flash('ok', 'Nouvel appareil ajouté.'); return show('main'); }
          await route();
        });
      },
    }, field('Code à 6 chiffres affiché par l’application', h('input', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9 ]{6,8}', required: true }), 'Le code change toutes les 30 secondes : saisissez celui qui s’affiche en ce moment.'),
    h('button', { class: 'btn primary', disabled: S.busy }, 'Activer'),
    c.returnTo ? h('button', { type: 'button', class: 'btn link', onclick: () => { forgetPendingFactor(); S.sb.auth.mfa.unenroll({ factorId: f.id }); show('main'); } }, 'Annuler') : null) : null)));
}

function viewMfaChallenge() {
  return card(brand(), h('h1', {}, 'Code de sécurité'),
    h('p', {}, 'Saisissez le code à 6 chiffres qui s’affiche en ce moment dans votre application de codes (Google Authenticator…).'),
    h('form', {
      class: 'stack',
      onsubmit: (ev) => {
        ev.preventDefault();
        const code = String(new FormData(ev.target).get('code')).replace(/\s/g, '');
        busy(async () => {
          const { data: f, error: listErr } = await S.sb.auth.mfa.listFactors();
          if (listErr) return flash('err', errText(listErr));
          const factors = (f?.totp || []).filter((x) => x.status === 'verified');
          if (!factors.length) return show('mfa-enroll');
          // Chaque téléphone enregistré a ses propres codes : on essaie le code sur chacun,
          // sauf si l'erreur n'est pas un code refusé (réseau, trop de tentatives…).
          let error;
          for (const { id } of factors) {
            ({ error } = await S.sb.auth.mfa.challengeAndVerify({ factorId: id, code }));
            if (error?.code !== 'mfa_verification_failed') break;
          }
          if (error) return flash('err', errText(error));
          await route();
        });
      },
    }, field('Code', h('input', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9 ]{6,8}', required: true, autofocus: true })),
    h('button', { class: 'btn primary', disabled: S.busy }, 'Valider'),
    h('button', { type: 'button', class: 'btn link', onclick: () => S.sb.auth.signOut() }, 'Se déconnecter')));
}

function viewCreate() {
  return wideCard(brand(), h('h1', {}, 'Créer votre espace partagé'),
    h('p', {}, 'Vous êtes le premier parent à vous connecter. Indiquez l’adresse e-mail de l’autre parent : lui seul pourra rejoindre l’espace, après avoir confirmé son adresse avec un code. Personne d’autre n’y aura accès.'),
    h('p', { class: 'muted' }, 'Vous pouvez commencer tout de suite. L’autre parent validera vos dépenses quand il vous aura rejoint.'),
    h('form', {
      class: 'stack create-form',
      onsubmit: (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        busy(async () => {
          const { error } = await S.sb.rpc('create_household', {
            p_household_name: String(fd.get('hname')).trim(), p_my_name: String(fd.get('me')).trim(), p_partner_email: String(fd.get('partner')).trim(),
            p_partner_name: String(fd.get('pname')).trim(),
          });
          if (error) return flash('err', errText(error));
          const days = Number(fd.get('auto') || 0);
          if (days) {                                       // simple proposition : l'autre parent l'acceptera ou non en arrivant
            const { error: e2 } = await S.sb.rpc('propose_auto_accept', { p_days: days });
            if (e2) flash('err', errText(e2));
          }
          for (const kid of String(fd.get('kids') || '').split(/[,;]/).map((x) => x.trim()).filter(Boolean)) {
            const { error: e3 } = await S.sb.rpc('add_child', { p_name: kid });
            if (e3) { flash('err', `« ${kid} » n’a pas été ajouté. Vous pourrez le faire dans Réglages → Nos règles.`); break; }
          }
          await loadHousehold();
          if (invitationSent() && S.flash?.type !== 'err') flash('ok', `Votre espace est prêt. L’invitation est partie à ${S.invitation.email}.`);
        });
      },
    },
    field('Votre prénom (affiché à l’autre parent)', h('input', { name: 'me', required: true, maxlength: 40, autocomplete: 'given-name' })),
    field('Nom de l’espace', h('input', { name: 'hname', required: true, maxlength: 80, value: 'Frais des enfants' })),
    field('Prénom de l’autre parent', h('input', { name: 'pname', required: true, maxlength: 40 }), 'L’autre parent pourra le modifier en rejoignant l’espace.'),
    field('Prénoms des enfants (facultatif)', h('input', { name: 'kids', maxlength: 300, autocomplete: 'off', placeholder: 'ex. Léa, Tom' }), 'Séparez-les par une virgule. À partir de deux enfants, vous pourrez indiquer pour qui est chaque dépense.'),
    field('Adresse e-mail de l’autre parent', h('input', { name: 'partner', type: 'email', required: true, inputmode: 'email' }), 'Une invitation lui sera envoyée par e-mail dès la création, avec votre prénom et votre adresse. Vérifiez-la bien : vous ne pourrez plus la corriger une fois que l’autre parent aura rejoint l’espace.'),
    field('Si l’autre parent ne répond pas', h('select', { name: 'auto' },
      h('option', { value: 0 }, 'Tout valider à la main'), [7, 15, 30].map((d) => h('option', { value: d }, `Valider d’office après ${d} jours`))),
      'L’autre parent devra accepter cette proposition. Vous pourrez changer de règle ensemble plus tard, dans les Réglages.'),
    testNotice(),
    h('p', { class: 'muted small' }, dataLink()),
    h('button', { class: 'btn primary', disabled: S.busy }, 'Créer l’espace'),
    h('button', { type: 'button', class: 'btn link', onclick: () => S.sb.auth.signOut() }, 'Se déconnecter')));
}

function viewJoin() {
  const inv = S.invites[0];
  return card(brand(), h('h1', {}, 'Rejoindre l’espace'),
    h('div', { class: 'callout' },
      h('p', {}, h('strong', {}, inv.inviter_name), ' (', h('strong', {}, inv.inviter_email), ') vous invite à rejoindre « ', inv.household_name, ' ».'),
      h('p', { class: 'muted' }, 'Vérifiez que cette adresse est bien celle de l’autre parent avant de continuer. En cas de doute, ne rejoignez pas l’espace et contactez cette personne par un autre moyen.')),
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
    field('Votre prénom (affiché à l’autre parent)', h('input', { name: 'me', required: true, maxlength: 40, autocomplete: 'given-name', value: inv.suggested_name || '' }),
      inv.suggested_name ? `C’est le prénom indiqué par ${inv.inviter_name}. Modifiez-le si besoin.` : null),
    testNotice(),
    h('p', { class: 'muted small' }, dataLink()),
    h('button', { class: 'btn primary', disabled: S.busy }, 'Rejoindre l’espace'),
    h('button', { type: 'button', class: 'btn link', onclick: () => S.sb.auth.signOut() }, 'Se déconnecter')));
}

function inviteMessage(email, started) {
  const url = location.href.split('#')[0];
  return `Bonjour, je t’invite sur Les Bons Comptes pour qu’on note les frais des enfants au même endroit. Chacun note ce qu’il a payé et l’autre valide en un clic.${started ? ' J’ai déjà commencé, tu n’auras qu’à vérifier et valider.' : ''}

L’inscription prend environ 3 minutes et ne se fait qu’une fois :
1. Ouvre ce lien sur ton téléphone : ${url}
2. Saisis ton adresse${email ? ` (${email})` : ''} et le code reçu par e-mail.
3. Installe Google Authenticator si on te le demande, puis appuie sur « Ouvrir mon application de codes ».
4. Reviens sur la page et saisis le code à 6 chiffres, puis ton prénom.

Ensuite, tu restes connecté et tu n’as plus de code à saisir.`;
}
// emailed_at (migration 018) : l'e-mail est parti à l'adresse actuelle. Vide : à transmettre soi-même.
const invitationSent = () => !!S.invitation?.emailed_at;
const invitationExpired = () => !!S.invitation && new Date(S.invitation.expires_at) <= new Date();

// Validation automatique : proposition de l'autre parent, à accepter ou refuser.
function ruleExplain(days) {
  return days
    ? `Une dépense ou un remboursement resté sans réponse pendant ${days} jours sera validé d’office. Il sera toujours possible de répondre « Pas d’accord » ensuite. Pour ce qui est déjà en attente, le délai commence le jour où la règle est acceptée.`
    : 'Plus rien ne sera validé d’office. Il faudra tout valider à la main.';
}
function answerRule(accept) {
  const mineP = ruleProposal()?.by === S.user.id;
  busy(async () => {
    const { error } = await S.sb.rpc('answer_auto_accept', { p_accept: accept });
    if (error) return flash('err', errText(error));
    await refreshData();
    flash('ok', accept ? 'Règle acceptée : elle s’applique dès maintenant.' : mineP ? 'Proposition retirée.' : 'Proposition refusée.');
  });
}
function ruleProposalCard() {
  const p = ruleProposal();
  const who = nameOf(p.by);
  return h('section', { class: 'callout rule-callout' },
    h('p', {}, h('strong', {}, p.days
      ? `${who} propose qu’une dépense restée sans réponse pendant ${p.days} jours soit validée d’office.`
      : `${who} propose de désactiver la validation automatique.`)),
    h('p', {}, ruleExplain(p.days)),
    h('div', { class: 'row' },
      btn('Accepter', () => answerRule(true), 'ok'),
      btn('Refuser', () => answerRule(false), 'btn')));
}
const RULE_CHOICES = [[7, '7 jours'], [15, '15 jours'], [30, '30 jours'], [0, 'Désactiver']];
function rulePanel() {
  if (!S.rulesAvailable) return null;
  const hh = S.household;
  const p = ruleProposal();
  const o = other();
  const event = (e) => {
    const me = e.actor === S.user.id;
    const who = me ? 'Vous' : nameOf(e.actor);
    const what = {
      auto_accept_proposed: e.days ? `proposé un délai de ${e.days} jours` : 'proposé de désactiver la règle',
      auto_accept_accepted: e.days ? `accepté un délai de ${e.days} jours` : 'accepté de désactiver la règle',
      auto_accept_refused: 'refusé la proposition', auto_accept_withdrawn: 'retiré sa proposition' }[e.kind];
    return h('li', {}, `${fmtStamp(e.created_at)} · ${who} ${me ? 'avez' : 'a'} ${me ? what.replace('sa proposition', 'votre proposition') : what}`);
  };
  return h('section', { class: 'panel rule-panel' }, h('h2', {}, 'Validation automatique'),
    h('p', {}, h('strong', {}, hh?.auto_accept_days
      ? `Une dépense est validée d’office après ${hh.auto_accept_days} jours sans réponse.`
      : 'Elle est désactivée : vous validez tout à la main.')),
    h('p', { class: 'muted small' }, 'Cette règle évite qu’une dépense reste bloquée si l’autre parent ne répond pas. Elle ne s’applique que si vous l’acceptez tous les deux, et ne peut être modifiée que d’un commun accord.'),
    p ? h('div', { class: 'callout' },
      p.by === S.user.id
        ? [h('p', {}, `Vous avez proposé : ${daysLabel(p.days)}. ${isInviteePending() ? `${o.display_name} pourra accepter ou refuser en rejoignant l’espace.` : `En attente de la réponse ${deName(o.display_name)}.`}`),
          btn('Retirer ma proposition', () => answerRule(false), 'btn')]
        : [h('p', {}, `${nameOf(p.by)} propose : ${daysLabel(p.days)}.`), h('p', { class: 'muted small' }, ruleExplain(p.days)),
          h('div', { class: 'row' }, btn('Accepter', () => answerRule(true), 'ok'), btn('Refuser', () => answerRule(false), 'btn'))]) : null,
    h('form', {
      class: 'row-inline rule-form',
      onsubmit: (ev) => {
        ev.preventDefault();
        const days = Number(new FormData(ev.target).get('days'));
        busy(async () => {
          const { error } = await S.sb.rpc('propose_auto_accept', { p_days: days });
          if (error) return flash('err', errText(error));
          await refreshData();
          flash('ok', `Proposition envoyée à ${o.display_name}.`);
        });
      },
    },
    h('label', { class: 'muted small', for: 'rule-days' }, hh?.auto_accept_days ? 'Changer le délai :' : 'Délai à proposer :'),
    h('select', { id: 'rule-days', name: 'days' }, RULE_CHOICES.filter(([d]) => d !== (hh?.auto_accept_days || 0)).map(([d, l]) => h('option', { value: d }, l))),
    h('button', { class: 'btn', disabled: S.busy }, p?.by === S.user.id ? 'Changer ma proposition' : `Proposer à ${o.display_name}`)),
    S.hevents.length ? h('details', {}, h('summary', {}, `Historique (${S.hevents.length})`), h('ul', { class: 'plain small' }, S.hevents.map(event))) : null);
}

// Rappels par e-mail (migration 005) : chacun coupe ou rétablit les siens.
// Mouvements de chaque mois : les siens (modifiables, à arrêter) et ceux de l'autre (lecture seule).
function recurrencesPanel() {
  if (!S.recurrencesAvailable) return null;
  const o = other();
  const live = S.recurrences.filter((r) => r.active);
  const mine = live.filter((r) => r.author === S.user.id);
  const theirs = live.filter((r) => r.author !== S.user.id);
  const row = (r, edit) => h('li', { class: 'item' },
    h(edit ? 'button' : 'div', { class: 'item-btn', ...(edit ? { type: 'button', onclick: () => { S.sheet = { type: 'rec-edit', id: r.id }; render(); } } : {}) },
      h('div', { class: 'item-main' },
        h('span', { class: 'item-title' }, r.description),
        h('span', { class: 'item-sub' }, `${recKind(r)} · le ${r.day_of_month} de chaque mois · ${r.category}${childrenSub(r)} · part ${r.author_share_pct} %`
          + (edit ? ` · prochaine date : ${fmtDay(r.next_on)}` : '') + (r.ends_on ? ` · jusqu’au ${fmtDay(r.ends_on)}` : ''))),
      h('div', { class: 'item-side' }, h('span', { class: 'amount' }, formatEuros(r.amount_cents)))));
  return h('section', { class: 'panel rec-panel' }, h('h2', {}, 'Opérations mensuelles'),
    mine.length ? h('ul', { class: 'list' }, mine.map((r) => row(r, true)))
      : h('p', { class: 'muted' }, 'Vous n’en avez pas pour l’instant.'),
    theirs.length ? [h('h3', {}, `Celles ${deName(o.display_name)}`), h('ul', { class: 'list' }, theirs.map((r) => row(r, false)))] : null,
    h('p', { class: 'muted small' }, 'Pour en ajouter une, enregistrez une dépense ou un revenu (cantine, assurance, allocation CAF…) en cochant « Me le reproposer chaque mois ». '
      + 'Vous la retrouverez chaque mois sur l’accueil, prête à enregistrer, et l’autre parent la validera comme d’habitude.'));
}
function recurrenceSheet() {
  const r = S.recurrences.find((x) => x.id === S.sheet.id);
  if (!r || r.author !== S.user.id) { S.sheet = null; return null; }
  const pad = (n) => String(n).padStart(2, '0');
  return sheetWrap(h('h2', {}, `${recKind(r)} mensuel${r.kind === 'income' ? '' : 'le'}`),
    h('form', {
      class: 'stack',
      onsubmit: (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        const cents = parseEuros(fd.get('amount'));
        if (!cents) return flash('err', 'Montant invalide (ex. 42,50).');
        const day = Math.min(28, Math.max(1, Math.round(Number(fd.get('day')))));
        const patch = {
          amount_cents: cents, description: String(fd.get('desc')).trim(), category: String(fd.get('cat')),
          author_share_pct: Math.min(100, Math.max(0, Math.round(Number(fd.get('share'))))),
          day_of_month: day, next_on: `${r.next_on.slice(0, 8)}${pad(day)}`, ends_on: String(fd.get('ends') || '') || null,
        };
        if (childrenOn()) patch.children = chosenChildren(ev.target, r.children ?? null);
        busy(async () => {
          try { await updateRecurrence(r.id, patch); } catch (e) { return flash('err', e.message || errText(e)); }
          S.sheet = null; flash('ok', 'C’est modifié. Les mois déjà enregistrés ne changent pas.');
        });
      },
    },
    field('Description', h('input', { name: 'desc', required: true, maxlength: 200, value: r.description })),
    field('Montant habituel', h('input', { name: 'amount', inputmode: 'decimal', required: true, value: String(r.amount_cents / 100).replace('.', ',') }),
      'C’est le montant proposé chaque mois. Vous pourrez toujours le corriger au moment d’enregistrer.'),
    field('Catégorie', h('select', { name: 'cat' }, CATEGORIES.map((c) => h('option', { value: c, selected: c === r.category }, c)))),
    childrenPicks(r.children),
    field(r.kind === 'income' ? 'Part que vous gardez, en %' : 'Votre part, en %', h('input', { name: 'share', type: 'number', min: 0, max: 100, step: 1, required: true, value: r.author_share_pct })),
    h('div', { class: 'two-cols' },
      field('Jour du mois', h('input', { name: 'day', type: 'number', min: 1, max: 28, step: 1, required: true, value: r.day_of_month })),
      field('Jusqu’au (facultatif)', h('input', { name: 'ends', type: 'date', value: r.ends_on || '' }))),
    h('p', { class: 'hint' }, `Prochaine proposition : ${fmtDay(r.next_on)}. Les mois déjà enregistrés ne changent pas.`),
    h('button', { class: 'btn primary', disabled: S.busy }, 'Enregistrer')),
    btn('Arrêter cette opération', () => {
      if (!confirm(`Ne plus proposer « ${r.description} » chaque mois ? Ce qui a déjà été enregistré sera conservé.`)) return;
      busy(async () => {
        try { await updateRecurrence(r.id, { active: false }); } catch (e) { return flash('err', e.message || errText(e)); }
        S.sheet = null; flash('ok', `« ${r.description} » ne sera plus proposé.`);
      });
    }, 'btn danger'));
}
// Enfants : prénoms proposés à la saisie. Chacun des deux parents peut compléter la liste.
function childrenPanel() {
  if (!childrenOn()) return null;
  const list = childrenList();
  const change = (fn, name, text) => busy(async () => {
    if (S.offline) return flash('err', 'Vous êtes hors ligne. Réessayez quand la connexion sera rétablie.');
    const { error } = await S.sb.rpc(fn, { p_name: name });
    if (error) return flash('err', errText(error));
    if (fn === 'add_child') S.compose['new:child'] = '';
    await refreshData();
    flash('ok', text);
  });
  return h('section', { class: 'panel kids-panel' }, h('h2', {}, 'Enfants'),
    list.length ? h('ul', { class: 'plain kids-list' }, list.map((n) => h('li', {}, h('span', {}, n),
      h('button', { type: 'button', class: 'btn link', 'aria-label': `Retirer ${n}`, disabled: S.busy, onclick: () => {
        if (confirm(`Ne plus proposer « ${n} » ? Les dépenses déjà enregistrées garderont ce prénom.`)) change('remove_child', n, `« ${n} » ne sera plus proposé.`);
      } }, 'Retirer')))) : null,
    h('form', { class: 'kids-form', onsubmit: (ev) => {
      ev.preventDefault();
      const name = String(new FormData(ev.target).get('kid')).trim();
      if (name) change('add_child', name, `« ${name} » est dans la liste.`);
    } },
    h('input', { name: 'kid', required: true, maxlength: 40, autocomplete: 'off', placeholder: 'Prénom', 'aria-label': 'Prénom de l’enfant', value: draftOf('new:child'), ...keep('new:child') }),
    h('button', { class: 'btn', disabled: S.busy }, 'Ajouter')),
    h('p', { class: 'muted small' }, 'À partir de deux enfants, vous pouvez indiquer pour qui est chaque dépense (un ou plusieurs), puis filtrer la liste et le relevé. '
      + 'Cette liste est commune aux deux parents. La modifier ne change pas les dépenses déjà enregistrées.'));
}
// ---------------------------------------------------------------- notifications (migration 015)
// Un abonnement appartient à un navigateur, sur un appareil, pour le compte qui l'a demandé
// (LS « push »). S.push : ce que ce navigateur permet et l'état réel, relu à chaque ouverture.
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const b64uBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
// « ready » n'aboutit jamais sans service worker (http, navigation privée) : on n'attend pas plus de 4 s.
const swReady = () => Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => setTimeout(() => no(new Error('sw_missing')), 4000))]);
const savePush = async (sub) => {
  const { keys } = sub.toJSON();
  const { error } = await S.sb.rpc('save_push', { p_endpoint: sub.endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth });
  if (error) throw error;
};
async function syncPush() {
  if (!VAPID_KEY || S.offline) return;
  const { data, error } = await S.sb.from('push_subscriptions').select('*');
  if (error || !S.user) return;                          // base pas encore à jour : le panneau ne s'affiche pas
  const st = { on: false, endpoint: null };
  try {
    const sub = pushSupported() ? await (await swReady()).pushManager.getSubscription() : null;
    if (sub && LS.get('push', null) !== S.user.id) await sub.unsubscribe();           // reste d'un autre compte
    else if (sub) {
      if (!data.some((r) => r.endpoint === sub.endpoint)) await savePush(sub);        // adresse renouvelée par le navigateur
      Object.assign(st, { on: true, endpoint: sub.endpoint });
    }
  } catch { /* état inconnu : on propose d'activer */ }
  S.push = st;
  if (S.tab === 'settings' || (S.tab === 'home' && isInviteePending())) rerender();
}
function enablePush() {
  // La demande d'autorisation doit suivre directement le geste : rien d'asynchrone avant.
  const asked = Notification.requestPermission();
  busy(async () => {
    if (await asked !== 'granted') return flash('err', 'Les notifications ne sont pas autorisées sur cet appareil.');
    try {
      const { pushManager } = await swReady();
      // Un abonnement fait avec une ancienne clé empêcherait d'en créer un nouveau.
      await (await pushManager.getSubscription())?.unsubscribe();
      const sub = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uBytes(VAPID_KEY) });
      try { await savePush(sub); } catch (e) { await sub.unsubscribe(); throw e; }
      LS.set('push', S.user.id);
      S.push = { on: true, endpoint: sub.endpoint };
      flash('ok', 'Notifications activées sur cet appareil.');
    } catch (e) { console.error(e); flash('err', e?.message && ERR[e.message] ? errText(e) : 'Ce navigateur n’a pas pu activer les notifications. Vérifiez votre connexion, puis réessayez.'); }
  });
}
// Désabonne cet appareil : la base l'oublie, et l'adresse cesse de fonctionner même si la base ne répond pas.
async function dropPush() {
  if (!pushSupported() || LS.get('push', null) == null) return;
  LS.del('push');
  const sub = await (await swReady()).pushManager.getSubscription();
  if (!sub) return;
  await Promise.allSettled([S.sb.rpc('delete_push', { p_endpoint: sub.endpoint }), sub.unsubscribe()]);
}
const disablePush = () => busy(async () => {
  try { await dropPush(); } catch { /* déjà désabonné */ }
  S.push = { on: false, endpoint: null };
  flash('ok', 'Notifications désactivées sur cet appareil.');
});
const testPush = () => busy(async () => {
  const { error } = await S.sb.rpc('test_push', { p_endpoint: S.push.endpoint });
  if (error) return flash('err', errText(error));
  flash('ok', 'Test envoyé. La notification devrait arriver dans quelques secondes.');
});
// Se déconnecter désabonne l'appareil, sans jamais bloquer la déconnexion.
async function logout() {
  await Promise.race([dropPush().catch(() => {}), new Promise((r) => setTimeout(r, 3000))]);
  await S.sb.auth.signOut();
}
function pushPanel() {
  if (!VAPID_KEY || !S.push) return null;
  const panel = (...kids) => h('section', { class: 'panel push-panel' }, h('h2', {}, 'Notifications'), ...kids);
  const why = h('p', { class: 'muted small' }, `Une notification regroupe ce qui attend votre réponse, environ 5 minutes après la dernière saisie ${deName(other().display_name)}. Rien entre 21 h et 8 h. Elle n’indique ni montant ni libellé.`);
  if (S.push.on) {
    return panel(h('p', {}, h('strong', {}, 'Activées sur cet appareil.')), why,
      h('div', { class: 'row' }, btn('Envoyer un test', testPush, 'btn'), btn('Désactiver', disablePush, 'btn')));
  }
  // iPhone et iPad : seulement depuis l'application installée sur l'écran d'accueil.
  if (installPlatform() === 'ios' && !isStandalone()) return panel(why, h('p', {}, 'Sur iPhone et iPad, installez d’abord l’application (voir plus bas), puis ouvrez-la depuis son icône pour activer les notifications.'));
  if (!pushSupported()) return panel(h('p', {}, installPlatform() === 'ios' ? 'Les notifications demandent iOS 16.4 ou une version plus récente.' : 'Ce navigateur ne permet pas les notifications. Les rappels par e-mail restent actifs.'));
  if (Notification.permission === 'denied') return panel(h('p', {}, 'Les notifications sont bloquées pour cette application. Autorisez-les dans les réglages de l’appareil ou du navigateur, puis rouvrez l’application.'));
  return panel(why, btn('Activer sur cet appareil', enablePush, 'btn'));
}
// Ouverture depuis une notification : « #voir=… » (application fermée) ou message de sw.js (déjà ouverte).
// L'écran demandé attend la connexion s'il le faut.
const NOTIF_TO = { depenses: () => { S.tab = 'journal'; S.filter = 'todo'; }, echanges: () => { S.tab = 'questions'; S.qfilter = 'open'; }, garde: () => { S.tab = 'custody'; }, accueil: () => { S.tab = 'home'; } };
let notifTo = null;
function noteNotification(to) { if (Object.hasOwn(NOTIF_TO, to)) notifTo = to; }
function openFromNotification() {
  if (!notifTo || S.screen !== 'main') return;
  // Une saisie en cours n'est pas interrompue : la notification a rempli son rôle.
  const typing = S.tab === 'add' || (S.sheet && !S.sheet.auto && S.sheet.type !== 'detail');
  const go = NOTIF_TO[notifTo];
  notifTo = null;
  if (typing) return;
  Object.assign(S, { sheet: null, bilan: false, month: '', fcat: '', paneClosed: false, tour: null });
  clearSearch(); go(); render();
}
{
  const m = /^#voir=([a-z]+)$/.exec(location.hash);
  if (m) { noteNotification(m[1]); history.replaceState(null, '', location.pathname + location.search); }
  navigator.serviceWorker?.addEventListener('message', (ev) => {
    if (!ev.data?.goto) return;
    noteNotification(ev.data.goto);
    if (S.screen === 'main') { openFromNotification(); refreshData(); }
  });
}

function remindersPanel() {
  if (typeof S.me?.email_reminders !== 'boolean') return null;   // base pas encore à jour
  const on = S.me.email_reminders;
  const set = (v) => busy(async () => {
    const { error } = await S.sb.rpc('set_email_reminders', { p_on: v });
    if (error) return flash('err', errText(error));
    S.me.email_reminders = v;
    flash('ok', v ? 'Rappels par e-mail activés.' : 'Rappels par e-mail désactivés.');
  });
  return h('section', { class: 'panel reminders-panel' }, h('h2', { id: 'remind-h' }, 'Rappels par e-mail'),
    h('div', { class: 'seg', role: 'group', 'aria-labelledby': 'remind-h' }, [[true, 'Activés'], [false, 'Désactivés']].map(([v, label]) =>
      h('button', { type: 'button', class: on === v ? 'on' : '', 'aria-pressed': String(on === v), disabled: S.busy, onclick: () => { if (on !== v) set(v); } }, label))),
    h('p', { class: 'muted small' }, `Vous recevez un e-mail à ${S.me.email} quand quelque chose attend votre réponse depuis plus d’un jour. Tant que vous n’avez pas répondu, un rappel suit au maximum tous les 3 jours, ainsi que 2 jours avant une validation d’office. L’e-mail indique les libellés et les montants concernés.`));
}

// Clôture (migration 006) : arrêter les comptes à une date, d'un commun accord.
// past : « devait » (clôture acceptée) ; sinon « doit » (à cette date).
function closureSentence(net, past = false) {
  const d = describeNet(net, S.members);
  if (d.settled) return past ? 'vous étiez à jour' : 'vous êtes à jour';
  const v = past ? 'deviez' : 'devez', v3 = past ? 'devait' : 'doit';
  return d.debtor.user_id === S.user.id
    ? `vous ${v} ${formatEuros(d.cents)} à ${d.creditor.display_name}`
    : `${d.debtor.display_name} vous ${v3} ${formatEuros(d.cents)}`;
}
const closureEffect = (contested) => 'Ensuite, il ne sera plus possible d’ajouter, de corriger, d’annuler ou de contester quoi que ce soit jusqu’à cette date incluse.'
  + (contested ? ` ${contested === 1 ? 'Une dépense marquée « Pas d’accord » restera' : `${contested} dépenses marquées « Pas d’accord » resteront`} définitivement exclue${contested > 1 ? 's' : ''} des comptes.` : '');
function answerClosure(accept) {
  const mineP = closureProposal()?.by === S.user.id;
  busy(async () => {
    const { error } = await S.sb.rpc('answer_closure', { p_accept: accept });
    if (error) return flash('err', errText(error));
    await refreshData();
    flash('ok', accept ? 'Comptes arrêtés.' : mineP ? 'Proposition retirée.' : 'Proposition refusée.');
  });
}
// Proposition de l'autre parent, sur l'accueil. Si les comptes ont bougé depuis,
// l'acceptation serait refusée par la base : on ne propose alors que de refuser.
function closureProposalCard() {
  const p = closureProposal();
  const now = closurePreview(S.view.items, p.through);
  const changed = now.pending > 0 || now.net !== p.net;
  return h('section', { class: 'callout closure-callout' },
    h('p', {}, h('strong', {}, `${nameOf(p.by)} propose d’arrêter les comptes au ${fmtDay(p.through)}.`)),
    h('p', {}, `À cette date, ${closureSentence(p.net)}.`),
    h('p', { class: 'muted small' }, closureEffect(now.contested)),
    changed ? h('p', { class: 'warn' }, 'Les comptes ont changé depuis cette proposition. Refusez-la, puis faites-en une nouvelle.') : null,
    h('div', { class: 'row' },
      changed ? null : btn('Accepter', () => answerClosure(true), 'ok'),
      btn('Refuser', () => answerClosure(false), 'btn')));
}
// ---------------------------------------------------------------- fermer l'espace (migration 016)
const endProposal = () => (S.household?.end_proposed_by ? { by: S.household.end_proposed_by, net: Number(S.household.end_proposed_net) } : null);
const EVER = '9999-12-31';                                  // tout l'historique, dates à venir comprises
function endCall(fn, args, done) {
  busy(async () => {
    if (S.offline) return flash('err', 'Vous êtes hors ligne. Réessayez quand la connexion sera rétablie.');
    const { error } = await S.sb.rpc(fn, args);
    if (error) return flash('err', errText(error));
    await refreshData();
    flash('ok', done);
  });
}
const answerEnd = (accept, reopen) => endCall('answer_end', { p_accept: accept, p_reopen: reopen },
  accept ? (reopen ? 'L’espace est rouvert.' : 'L’espace est fermé. Pensez à garder chacun une sauvegarde.') : endProposal()?.by === S.user.id ? 'Proposition retirée.' : 'Proposition refusée.');
// Ce que la fermeture laisse derrière elle : solde figé, désaccords, échanges sans suite.
function endLeft(now) {
  const open = S.tview?.openCount || 0;
  return [
    describeNet(now.net, S.members).settled ? 'Personne ne doit rien à personne.' : `${cap(closureSentence(now.net))} : ce solde sera figé tel quel, l’application ne suivra plus son remboursement.`,
    now.contested ? `${now.contested === 1 ? 'Une saisie marquée « Pas d’accord » restera exclue' : `${now.contested} saisies marquées « Pas d’accord » resteront exclues`} des comptes.` : null,
    open ? `${open === 1 ? 'Un échange en cours restera' : `${open} échanges en cours resteront`} sans suite.` : null,
  ].filter(Boolean);
}
const END_EFFECT = 'Plus personne ne pourra rien ajouter, valider ou changer. Tout restera lisible et téléchargeable, et vous pourrez rouvrir l’espace si vous êtes d’accord tous les deux.';
const endAnswers = (reopen, changed) => h('div', { class: 'row' },
  changed ? null : btn(reopen ? 'Rouvrir' : 'Accepter et fermer', () => { if (reopen || confirm('Fermer l’espace ? Plus rien ne pourra y être ajouté ni changé.')) answerEnd(true, reopen); }, 'ok'),
  btn('Refuser', () => answerEnd(false, reopen), 'btn'));
function endAsk(p) {
  if (ended()) return [h('p', {}, h('strong', {}, `${nameOf(p.by)} propose de rouvrir l’espace.`)), h('p', { class: 'muted small' }, 'Vous pourrez de nouveau noter des dépenses, valider et échanger.'), endAnswers(true)];
  const now = closurePreview(S.view.items, EVER);
  const changed = now.pending > 0 || now.net !== p.net;
  return [h('p', {}, h('strong', {}, `${nameOf(p.by)} propose de fermer l’espace.`)),
    h('ul', { class: 'small' }, endLeft(now).map((x) => h('li', {}, x))),
    h('p', { class: 'muted small' }, END_EFFECT),
    changed ? h('p', { class: 'warn' }, ERR.end_changed) : null,
    endAnswers(false, changed)];
}
const endProposalCard = () => h('section', { class: 'callout end-callout' }, endAsk(endProposal()));
const endedText = () => `Espace fermé le ${fmtDay(lastDay())}, d’un commun accord.`;
const suspendedCard = () => h('section', { class: 'callout ended-card suspended-card' },
  h('p', {}, h('strong', {}, S.household.erase_after ? `Cet espace sera effacé définitivement à partir du ${fmtDay(dayKey(S.household.erase_after))}.` : 'Cet espace est suspendu.')),
  h('p', { class: 'muted small' }, `Tout reste lisible, mais plus rien ne peut changer. ${S.household.auto_accept_days && S.household.pauses ? 'En attendant, rien n’est validé d’office. ' : ''}${S.household.erase_after ? 'Téléchargez votre sauvegarde avant cette date. ' : ''}Une question ou une erreur ? `, h('a', { href: 'donnees.html' }, 'Contacter la personne qui gère l’application')),
  btn('Sauvegarde complète (ZIP)', backupZip, 'btn'));
const endedCard = () => h('section', { class: 'callout ended-card' }, h('p', {}, h('strong', {}, endedText())),
  h('p', { class: 'muted small' }, 'Tout reste lisible, mais plus rien ne peut changer. Gardez chacun une sauvegarde complète.'),
  btn('Sauvegarde complète (ZIP)', backupZip, 'btn'));
function endPanel() {
  if (!S.endAvailable || isInviteePending()) return null;
  const o = other();
  const p = endProposal();
  const re = ended();
  const now = closurePreview(S.view.items, EVER);
  const did = { proposed: 'proposé', accepted: 'accepté', refused: 'refusé', withdrawn: 'retiré la proposition' };
  return h('section', { class: 'panel end-panel' }, h('h2', {}, 'Fermer l’espace'),
    re ? h('p', {}, h('strong', {}, endedText()), ` ${cap(closureSentence(Number(S.household.ended_net), true))}.`)
      : h('p', { class: 'muted small' }, `Quand vous n’aurez plus de frais à partager. ${END_EFFECT}`),
    p ? h('div', { class: 'callout' }, p.by === S.user.id
      ? [h('p', {}, `Vous avez proposé de ${re ? 'rouvrir' : 'fermer'} l’espace. En attente de la réponse ${deName(o.display_name)}.`), btn('Retirer ma proposition', () => answerEnd(false, re), 'btn')]
      : endAsk(p))
    : re ? btn('Proposer de rouvrir', () => endCall('propose_end', { p_reopen: true }, `Proposition envoyée à ${o.display_name}.`), 'btn')
    : now.pending ? h('p', { class: 'warn' }, `${now.pending === 1 ? 'Une saisie attend' : `${now.pending} saisies attendent`} encore une réponse. Il faut d’abord ${now.pending === 1 ? 'la' : 'les'} valider ou répondre « Pas d’accord ».`)
    : h('details', { ...keepOpen('#end') }, h('summary', {}, 'Préparer la fermeture'), h('div', { class: 'stack' },
      h('ul', { class: 'small' }, endLeft(now).map((x) => h('li', {}, x))),
      h('p', { class: 'small' }, 'Avant de fermer, téléchargez chacun une sauvegarde (elle restera possible après).'),
      btn('Sauvegarde complète (ZIP)', backupZip, 'btn'),
      btn(`Proposer à ${o.display_name} de fermer`, () => endCall('propose_end', { p_reopen: false }, `Proposition envoyée à ${o.display_name}.`), 'btn'))),
    S.endEvents.length ? h('details', {}, h('summary', {}, `Étapes (${S.endEvents.length})`), h('ul', { class: 'plain small' }, [...S.endEvents].reverse().map((e) =>
      h('li', {}, `${fmtStamp(e.created_at)} · ${e.actor === S.user.id ? 'Vous avez' : `${nameOf(e.actor)} a`} ${did[e.step]}${e.step === 'withdrawn' ? '' : e.reopen ? ' la réouverture' : ' la fermeture'}`)))) : null);
}
function closurePanel() {
  if (!S.closuresAvailable) return null;
  const hh = S.household;
  const o = other();
  const p = closureProposal();
  const ct = closedThrough();
  const choices = closureChoices(S.view.items, { closedThrough: ct, today: todayLocal() });
  if (!choices.includes(S.closureSel)) S.closureSel = choices[0] || null;
  const pre = S.closureSel ? closurePreview(S.view.items, S.closureSel) : null;
  const event = (e) => {
    const me = e.actor === S.user.id;
    const what = { closure_proposed: 'proposé', closure_accepted: 'accepté', closure_refused: 'refusé', closure_withdrawn: 'retiré' }[e.kind];
    return h('li', {}, `${fmtStamp(e.created_at)} · ${me ? 'Vous avez' : `${nameOf(e.actor)} a`} ${what} l’arrêt au ${fmtDay(e.through)} (${formatEuros(Math.abs(Number(e.net_cents)))})`);
  };
  return h('section', { class: 'panel closure-panel' }, h('h2', {}, 'Arrêter les comptes'),
    h('p', {}, h('strong', {}, ct ? `Comptes arrêtés au ${fmtDay(ct)} : ${closureSentence(Number(hh.closed_net), true)}.` : 'Les comptes n’ont pas encore été arrêtés.')),
    h('p', { class: 'muted small' }, 'Vous pouvez arrêter les comptes ensemble à une date donnée, par exemple à la fin de chaque mois. Tout ce qui précède est alors figé : il n’est plus possible d’y ajouter, d’y corriger ou d’y contester quoi que ce soit.'),
    isInviteePending() ? h('p', { class: 'muted small' }, `Ce sera possible quand ${o.display_name} aura rejoint l’espace.`)
    : p ? h('div', { class: 'callout' },
      p.by === S.user.id
        ? [h('p', {}, `Vous avez proposé d’arrêter les comptes au ${fmtDay(p.through)} (${closureSentence(p.net)}). En attente de la réponse ${deName(o.display_name)}.`),
          btn('Retirer ma proposition', () => answerClosure(false), 'btn')]
        : [h('p', {}, `${nameOf(p.by)} propose d’arrêter les comptes au ${fmtDay(p.through)} : ${closureSentence(p.net)}.`),
          h('div', { class: 'row' }, btn('Accepter', () => answerClosure(true), 'ok'), btn('Refuser', () => answerClosure(false), 'btn'))])
    : !choices.length ? h('p', { class: 'muted small' }, 'Il n’y a rien à arrêter pour l’instant : il faut attendre la fin du mois.')
    : h('form', {
      class: 'closure-form stack',
      onsubmit: (ev) => {
        ev.preventDefault();
        busy(async () => {
          const { error } = await S.sb.rpc('propose_closure', { p_through: S.closureSel });
          if (error) return flash('err', errText(error));
          await refreshData();
          flash('ok', `Proposition envoyée à ${o.display_name}.`);
        });
      },
    },
    h('label', { class: 'muted small', for: 'closure-through' }, 'Arrêter les comptes au :'),
    h('select', { id: 'closure-through', name: 'through', onchange: (ev) => { S.closureSel = ev.target.value; render(); } },
      choices.map((d) => h('option', { value: d, selected: d === S.closureSel }, fmtDay(d)))),
    pre.pending
      ? h('p', { class: 'warn' }, `${pre.pending === 1 ? 'Une dépense attend' : `${pre.pending} dépenses attendent`} encore une réponse avant cette date. Il faut d’abord ${pre.pending === 1 ? 'la' : 'les'} valider ou répondre « Pas d’accord ».`)
      : [h('p', {}, `À cette date, ${closureSentence(pre.net)}.`), h('p', { class: 'muted small' }, closureEffect(pre.contested))],
    h('button', { class: 'btn', disabled: S.busy || pre.pending > 0 }, `Proposer à ${o.display_name}`)),
    S.cevents.length ? h('details', {}, h('summary', {}, `Historique (${S.cevents.length})`), h('ul', { class: 'plain small' }, S.cevents.map(event))) : null);
}

// En attendant l'autre parent : un encart sur l'accueil (au lieu d'un écran bloquant).
function inviteCallout() {
  const o = other();
  return h('section', { class: 'callout invite-callout' },
    h('p', {}, h('strong', {}, `${o.display_name} n’a pas encore rejoint l’espace.`)),
    h('p', {}, `Vous pouvez déjà tout enregistrer, mais rien ne sera pris en compte avant la validation ${deName(o.display_name)}.`),
    invitationExpired() ? h('p', { class: 'warn' }, 'L’invitation a expiré : renouvelez-la ci-dessous.') : null,
    invitationExpired() ? null
      : invitationSent() ? h('p', { class: 'muted small' }, `Invitation envoyée par e-mail à ${S.invitation.email} le ${fmtStamp(S.invitation.emailed_at)}.`)
      : h('p', { class: 'warn' }, `L’invitation n’est pas partie par e-mail : c’est à vous de l’envoyer à ${o.display_name}.`),
    btn(invitationSent() ? `Relancer ${o.display_name}` : `Inviter ${o.display_name}`, () => { S.sheet = { type: 'invite' }; render(); }, 'btn'),
    VAPID_KEY && S.push && !S.push.on ? btn('Recevoir une notification à son arrivée', () => { S.part = 'account'; goTab('settings'); }, 'btn link') : null);
}

async function reloadMembers() {
  const { data: members } = await S.sb.from('members').select('*').order('slot');
  await setMembers(members || S.members.filter((m) => !m.placeholder));
  recompute();
}
function inviteSheet() {
  if (!isInviteePending()) { S.sheet = null; return null; }
  const inv = S.invitation;
  const o = other();
  const msg = inviteMessage(inv?.email, S.entries.length > 0);
  return sheetWrap(h('h2', {}, `Inviter ${o.display_name}`),
    inv ? h('p', {}, 'Invitation pour ', h('strong', {}, inv.email), invitationExpired()
      ? ' (elle a expiré, renouvelez-la ci-dessous).'
      : ` (valable jusqu’au ${new Date(inv.expires_at).toLocaleDateString('fr-FR')}, et prolongée chaque fois que vous enregistrez quelque chose).`) : null,
    inv && 'emailed_at' in inv && !invitationExpired() ? h('div', { class: 'stack' },
      invitationSent() ? h('p', { class: 'invite-sent' }, `E-mail envoyé le ${fmtStamp(inv.emailed_at)}. S’il n’est pas arrivé, demandez à ${o.display_name} de regarder dans ses spams.`) : null,
      btn(invitationSent() ? 'Renvoyer l’e-mail' : 'Envoyer l’invitation par e-mail', () => busy(async () => {
        if (S.offline) return flash('err', 'Vous êtes hors ligne. Réessayez quand la connexion sera rétablie.');
        const { error } = await S.sb.rpc('resend_invitation');
        if (error) return flash('err', errText(error));
        await reloadMembers();
        flash('ok', `Invitation envoyée à ${inv.email}.`);
      }), 'btn')) : null,
    h('p', {}, `${invitationSent() ? 'Un message direct passe souvent mieux : envoyez-lui aussi celui-ci' : 'Envoyez-lui ce message'} par SMS ou WhatsApp. Il explique chaque étape.`),
    h('pre', { class: 'secret invite-msg' }, msg),
    navigator.share
      ? btn('Envoyer le message', async () => { try { await navigator.share({ text: msg }); } catch { /* partage annulé */ } })
      : null,
    copyBtn(msg, 'Copier le message'),
    h('form', {
      class: 'stack',
      onsubmit: (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        busy(async () => {
          const { error } = await S.sb.rpc('renew_invitation', { p_partner_email: String(fd.get('email')).trim(), p_partner_name: String(fd.get('pname')).trim() });
          if (error) return flash('err', errText(error));
          const before = inv?.emailed_at;
          await reloadMembers();
          flash('ok', invitationSent() && S.invitation.emailed_at !== before ? `Invitation envoyée à ${S.invitation.email}.` : 'Invitation mise à jour et prolongée de 7 jours.');
        });
      },
    }, h('details', { open: invitationExpired() }, h('summary', {}, invitationExpired() ? 'Renouveler l’invitation' : 'Corriger l’adresse ou le prénom, ou prolonger l’invitation'),
      field('Prénom de l’autre parent', h('input', { name: 'pname', required: true, maxlength: 40, value: inv?.partner_name || '' })),
      field('Adresse e-mail de l’autre parent', h('input', { name: 'email', type: 'email', required: true, value: inv?.email || '' })),
      h('button', { class: 'btn', disabled: S.busy }, invitationExpired() ? 'Renouveler' : 'Mettre à jour'))));
}

// À l'arrivée du second parent : ce que l'autre a déjà saisi, une seule fois par appareil.
function maybeWelcome() {
  if (!S.me || S.me.slot !== 2 || isInviteePending()) return;
  const key = `welcomed:${S.user.id}`;
  if (LS.get(key, false)) return;
  const joined = S.me.joined_at || new Date().toISOString();
  const before = (x) => new Date(x.created_at) <= new Date(joined);
  const ids = S.view.items.filter((i) => !isMine(i) && i.status === 'pending' && before(i)).map((i) => i.id);
  LS.set(key, true);
  if (!ids.length) return;
  S.sheet = { type: 'welcome', ids, joined }; render();
}
function welcomeSheet() {
  const o = other();
  const items = S.sheet.ids.map((id) => S.view.items.find((x) => x.id === id)).filter((it) => it && it.status === 'pending');
  if (!items.length) { S.sheet = null; return null; }
  const exp = items.filter((i) => i.kind === 'expense');
  const set = items.filter((i) => i.kind === 'settlement');
  const inc = items.filter((i) => i.kind === 'income');
  const pen = items.filter((i) => i.kind === 'pension');
  const sum = (l) => l.reduce((n, i) => n + i.amount_cents, 0);
  const part = exp.reduce((n, i) => n + (i.valueCents ?? otherOwesCents(i)), 0);
  const since = items.map((i) => i.spent_on).sort()[0];
  const asked = (S.tview?.list || []).filter((t) => !t.mine && t.status === 'open' && new Date(t.created_at) <= new Date(S.sheet.joined)).length;
  const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;
  return sheetWrap(h('h2', {}, `Bienvenue, ${S.me.display_name} !`),
    h('p', {}, `${o.display_name} a commencé à noter les frais en attendant votre arrivée${since ? `, depuis le ${fmtDay(since)}` : ''} :`),
    h('ul', { class: 'plain recap' },
      exp.length ? h('li', {}, h('span', {}, plural(exp.length, 'dépense', 'dépenses')), h('span', { class: 'amount' }, formatEuros(sum(exp)))) : null,
      set.length ? h('li', {}, h('span', {}, plural(set.length, 'remboursement à vous', 'remboursements à vous')), h('span', { class: 'amount' }, formatEuros(sum(set)))) : null,
      inc.length ? h('li', {}, h('span', {}, plural(inc.length, 'revenu reçu (allocation…)', 'revenus reçus (allocations…)')), h('span', { class: 'amount' }, formatEuros(sum(inc)))) : null,
      pen.length ? h('li', {}, h('span', {}, plural(pen.length, 'versement de pension', 'versements de pension')), h('span', { class: 'amount' }, formatEuros(sum(pen)))) : null,
      asked ? h('li', {}, h('span', {}, plural(asked, 'question ou tâche qui vous attend', 'questions ou tâches qui vous attendent'))) : null),
    exp.length ? h('p', {}, 'Votre part de ces dépenses : ', h('strong', {}, formatEuros(part)), '.') : null,
    h('p', { class: 'hint' }, 'Rien n’est pris en compte tant que vous n’avez pas validé. Vous pouvez tout vérifier ligne par ligne et répondre « Pas d’accord » si quelque chose ne va pas, ou tout valider en une fois.'),
    btn('Voir le détail', () => { S.sheet = null; S.tab = 'journal'; S.filter = 'todo'; clearSearch(); render(); }),
    btn(`Tout valider (${items.length})`, () => { S.sheet = { type: 'review-all', ids: items.map((i) => i.id) }; render(); }, 'btn'));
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

// Icônes au trait (SVG construit nœud par nœud : pas d'innerHTML, compatible CSP).
const ICONS = {
  home: ['M3 11 12 4l9 7v8a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z'],
  calendar: ['M5 5h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z', 'M4 10h16M8 3v4M16 3v4'],
  file: ['M14 3H6v18h12V7z', 'M14 3v4h4'],
  list: ['M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01'],
  plus: ['M12 5v14M5 12h14'],
  task: ['M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z', 'm8 12 3 3 5-6'],
  agree: ['M9 6.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z', 'M15 6.5a5.5 5.5 0 1 0 0 11 5.5 5.5 0 0 0 0-11z'],      // les deux cercles du logo
  chat: ['M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z'],
  gear: ['M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z', 'M12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1'],
  check: ['M20 6 9 17l-5-5'],
  clock: ['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z', 'M12 7v5l3 2'],
  cross: ['M18 6 6 18M6 6l12 12'],
  alert: ['M12 6v8M12 18h.01'],
  back: ['m15 6-6 6 6 6'],
  undo: ['M9 14 4 9l5-5', 'M4 9h11a5 5 0 0 1 0 10h-3'],
  camera: ['M4 8h3l2-3h6l2 3h3v11H4z', 'M12 9.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z'],
  share: ['M12 3v12', 'm8 7 4-4 4 4', 'M7 10H5v11h14V10h-2'],                // « Partager » d'iPhone
  install: ['M12 4v11', 'm7 10 5 5 5-5', 'M5 20h14'],
};
function icon(name, size = 20) {
  const NS = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(NS, 'svg');
  for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor',
    'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', class: 'ic' })) s.setAttribute(k, String(v));
  for (const d of ICONS[name]) { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.append(p); }
  return s;
}

// Statut d'une écriture : toujours une icône ET un mot (jamais la couleur seule).
function statusChip(it, short = false) {
  const chip = (cls, ic, text, full) => h('span', { class: `chip ${cls}`, title: full || null }, icon(ic, 13), text);
  const fem = it.kind === 'expense' ? 'e' : '';      // « dépense » est féminin ; « revenu », « remboursement », « versement » non
  if (it.status === 'accepted') return chip('ok', 'check', it.tacit ? `Validé${fem} d’office` : isTransfer(it) ? 'Reçu' : `Validé${fem}`,
    it.tacit ? `Pas de réponse dans le délai convenu : validé${fem} automatiquement` : null);
  if (it.status === 'contested') return chip('bad', 'cross', 'Pas d’accord');
  if (!isMine(it)) return chip('todo', 'alert', 'À valider');
  const o = other().display_name;
  return chip('wait', 'clock', short ? 'En attente' : `En attente ${deName(o)}`, `En attente de la validation ${deName(o)}`);
}
// « 3 dépenses, 1 remboursement » : plus parlant qu'un terme générique.
function countLabel(items) {
  const n = items.filter((i) => i.kind === 'expense').length;
  const v = items.filter((i) => i.kind === 'income').length;
  const p = items.filter((i) => i.kind === 'pension').length;
  const r = items.length - n - v - p;
  return [n ? `${n} dépense${n > 1 ? 's' : ''}` : null, v ? `${v} revenu${v > 1 ? 's' : ''}` : null,
    r ? `${r} remboursement${r > 1 ? 's' : ''}` : null, p ? `${p} versement${p > 1 ? 's' : ''} de pension` : null].filter(Boolean).join(', ') || '0 dépense';
}
const whoLabel = (it) => (isMine(it) ? 'Vous' : nameOf(it.author));
// Remboursement ou versement de pension : de l'argent passé de l'un à l'autre,
// dont l'autre confirme la réception (pas de catégorie ni de partage).
const isTransfer = (it) => it.kind === 'settlement' || it.kind === 'pension';
function itemTitle(it) {
  if (it.kind === 'pension') return `Pension ${deName(monthFr(it.pension_month))}`;
  return it.kind === 'settlement'
    ? (isMine(it) ? `Remboursement à ${other().display_name}` : `Remboursement ${deName(nameOf(it.author))}`)
    : it.description;
}
// Dans une liste : « Validée » est le cas courant, on ne met en avant que le reste.
// Le mot reste lu par les lecteurs d'écran, et écrit sans pastille dans le tableau (colonne « Statut »).
function rowStatus(it, column = false) {
  if (it.status !== 'accepted' || it.tacit) return statusChip(it, true);
  return h('span', { class: column ? 'muted small' : 'visually-hidden' }, isTransfer(it) ? 'Reçu' : `Validé${it.kind === 'expense' ? 'e' : ''}`);
}
function itemRow(it) {
  const talks = (S.tview?.byEntry.get(it.id) || []).filter((t) => t.status === 'open').length;
  const detail = (it.kind === 'settlement' ? (it.description || 'Remboursement') : it.kind === 'pension' ? `Pension alimentaire · ${isMine(it) ? `versée à ${other().display_name}` : `${deName(nameOf(it.author))}`}`
    : it.kind === 'income' ? `${it.refund_of ? 'Remboursement reçu' : 'Revenu'} · ${it.category}`
    : it.refundedCents ? `${it.category} · remboursé ${formatEuros(it.refundedCents)}` : it.category)
    + childrenSub(it)
    + (talks ? ` · ${talks} question${talks > 1 ? 's' : ''} en cours` : '');
  return h('li', { class: `item ${it.status}` },
    h('button', { class: 'item-btn', type: 'button', onclick: () => { S.sheet = { type: 'detail', id: it.id }; render(); } },
      avatar(memberOf(it.author), isTransfer(it) ? 'transfer' : ''),
      h('div', { class: 'item-main' },
        h('span', { class: 'item-title' }, itemTitle(it)),
        h('span', { class: 'item-sub' }, `${whoLabel(it)} · ${fmtDay(it.spent_on)} · ${detail}`)),
      h('div', { class: 'item-side' },
        h('span', { class: 'amount' }, formatEuros(it.amount_cents)),
        rowStatus(it))));
}

function quickAccept(it) {
  if (locked()) return flash('err', lockedText());
  busy(async () => {
    const ok = await submitRow('review', { id: uuid(), entry_id: it.id, household_id: it.household_id, decision: 'accepted', comment: null });
    if (!ok) return;
    if (isWide() && nextTodo()) S.sheet = null;            // le volet passe à la suivante
    flash('ok', `Validé : ${itemTitle(it)} (${formatEuros(it.amount_cents)}).`);
  });
}

// Phrase de solde du point de vue de l'utilisateur.
function netSentence(net) {
  const d = describeNet(net, S.members);
  if (d.settled) return 'Vous êtes à jour';
  return d.debtor.user_id === S.user.id
    ? `Vous devez ${formatEuros(d.cents)} à ${d.creditor.display_name}`
    : `${d.debtor.display_name} vous doit ${formatEuros(d.cents)}`;
}
// Solde : une phrase courte au-dessus d'un grand montant, puis une ligne d'état.
function balanceCard() {
  const v = S.view;
  const g = statusGroups(v.items, S.user.id);
  const d = describeNet(v.confirmedNet, S.members);
  const label = d.settled ? 'Vous êtes à jour'
    : d.debtor.user_id === S.user.id ? `Vous devez à ${d.creditor.display_name}` : `${d.debtor.display_name} vous doit`;
  const pending = g.toReview.count + g.waiting.count;
  return h('section', { class: `balance${d.settled ? ' even' : ''}` },
    h('p', { class: 'bal-label' }, label),
    h('p', { class: 'bal-amount' }, formatEuros(d.cents)),
    h('p', { class: 'bal-cap' }, icon('check', 14), isInviteePending() ? `Validé par vous deux (rien pour l’instant, ${other().display_name} n’a pas encore rejoint l’espace)` : 'Validé par vous deux'),
    pending && v.projectedNet !== v.confirmedNet
      ? h('p', { class: 'bal-next' }, `En comptant ce qui est encore à valider : ${netSentence(v.projectedNet).replace(/^Vous/, 'vous')}`)
      : null,
    closedThrough() ? h('p', { class: 'bal-next bal-closed' }, icon('check', 13), `Comptes arrêtés au ${fmtDay(closedThrough())}`) : null,
    balanceActions());
}
// Sous le solde : noter un remboursement (à celui qui doit), et le calcul.
function balanceActions() {
  const { items } = S.view;
  const { owed, sent, left } = leftToRepay(items, S.user.id);
  const calc = balanceBreakdown(items, S.user.id).lines.length > 0;
  if (!owed && !calc) return null;
  return [
    owed && sent ? h('p', { class: 'bal-next' }, `${other().display_name} doit encore confirmer avoir reçu ${formatEuros(sent)}.`) : null,
    h('div', { class: 'bal-actions' },
      left && !locked() ? btn('Noter un remboursement', () => startSettlement(left), 'btn bal-pay') : null,
      calc ? btn('Voir le calcul', () => { S.sheet = { type: 'balance' }; render(); }, 'btn link bal-calc') : null),
  ];
}
function startSettlement(cents) {
  openAdd('settlement', { kind: 'settlement', amount_cents: cents, fromBalance: true });
}
// D'où vient le solde : une ligne par sorte de mouvement, chacune se déplie sur ses écritures.
function balanceSheet() {
  const o = other().display_name;
  const { lines, total } = balanceBreakdown(S.view.items, S.user.id);
  const LABEL = {
    closed: `Comptes arrêtés au ${closedThrough() ? fmtDay(closedThrough()) : ''}`,
    expenseMine: `Vos dépenses : part ${deName(o)}`, expenseOther: `Dépenses ${deName(o)} : votre part`,
    incomeMine: `Revenus que vous avez reçus : part ${deName(o)}`, incomeOther: `Revenus reçus par ${o} : votre part`,
    settlementMine: `Vos remboursements à ${o}`, settlementOther: `Remboursements ${deName(o)}`,
  };
  const signed = (c) => `${c > 0 ? '+' : c < 0 ? '−' : ''}\u00a0${formatEuros(Math.abs(c))}`;
  const waiting = S.view.items.filter((i) => i.status === 'pending' && i.kind !== 'pension').length;
  const refused = S.view.items.filter((i) => i.status === 'contested' && i.kind !== 'pension').length;
  const out = [waiting ? `${waiting} encore à valider` : null, refused ? `${refused} « Pas d’accord »` : null].filter(Boolean).join(' et ');
  return sheetWrap(h('h2', {}, 'Le calcul du solde'),
    h('p', { class: 'muted' }, `Un + est en votre faveur, un − en faveur ${deName(o)}. Touchez une ligne pour voir ce qu’elle contient.`),
    h('section', { class: 'panel bd' },
      lines.map((l) => h('details', { ...keepOpen(`bal:${l.key}`) },
        h('summary', {}, h('span', {}, LABEL[l.key], h('span', { class: 'bd-n' }, countLabel(l.items))), h('span', { class: 'amount' }, signed(l.cents))),
        h('ul', { class: 'plain' }, l.items.map((it) => h('li', {},
          h('button', { type: 'button', class: 'bd-row', onclick: () => { S.sheet = { type: 'detail', id: it.id }; render(); } },
            h('span', {}, itemTitle(it), h('span', { class: 'bd-n' }, `${fmtDay(it.spent_on)}${isTransfer(it) ? '' : ` · ${formatEuros(it.amount_cents)} au total`}`)),
            h('span', { class: 'amount' }, signed(isMine(it) ? it.valueCents : -it.valueCents)))))))),
      h('p', { class: 'bd-total' }, h('span', {}, !total ? 'Vous êtes à jour' : total > 0 ? `${o} vous doit` : `Vous devez à ${o}`), h('span', { class: 'amount' }, formatEuros(Math.abs(total))))),
    out ? h('p', { class: 'muted small' }, `Pas compté ici : ${out}.`) : null,
    S.pensionTerms.length ? h('p', { class: 'muted small' }, 'La pension alimentaire est suivie à part.') : null);
}

// Une écriture de l'autre parent à valider : on peut valider ou contester sans ouvrir la fiche.
function todoCard(it) {
  const settlement = isTransfer(it);
  const review = (decision) => () => { S.sheet = { type: 'review', id: it.id, decision }; render(); };
  return h('li', { class: 'item todo-card' },
    h('button', { class: 'item-btn', type: 'button', onclick: () => { S.sheet = { type: 'detail', id: it.id }; render(); } },
      avatar(memberOf(it.author), settlement ? 'transfer' : ''),
      h('div', { class: 'item-main' },
        h('span', { class: 'item-title' }, itemTitle(it)),
        h('span', { class: 'item-sub' }, `${whoLabel(it)} · ${fmtDay(it.spent_on)}${childrenSub(it)}`)),
      h('div', { class: 'item-side' },
        h('span', { class: 'amount' }, formatEuros(it.amount_cents)),
        settlement ? null : h('span', { class: 'item-sub' }, `votre part ${formatEuros(Math.abs(it.valueCents ?? otherOwesCents(it)))}`))),
    unusualShare(it) ? h('p', { class: 'auto-note share-note' }, icon('alert', 13), h('span', {}, unusualShare(it))) : null,
    it.autoAcceptAt ? h('p', { class: 'auto-note' }, icon('clock', 13), h('span', {}, `Sans réponse de votre part, validé${it.kind === 'expense' ? 'e' : ''} d’office le ${fmtStamp(it.autoAcceptAt)}`)) : null,
    // « Valider » envoie directement (un geste) ; contester demande toujours un motif.
    h('div', { class: 'todo-actions' },
      btn(settlement ? '✓ Bien reçu' : '✓ Valider', () => quickAccept(it), 'ok'),
      btn('Pas d’accord', review('contested'), 'btn')));
}


// -- dépenses par catégorie (barres horizontales empilées par payeur)
const PERIODS = [['month', 'Ce mois'], ['year', 'Cette année'], ['all', 'Tout']];
function periodRange(k) {
  const t = todayLocal();
  if (k === 'month') return { from: `${t.slice(0, 7)}-01`, to: t };
  if (k === 'year') return { from: `${t.slice(0, 4)}-01-01`, to: t };
  return {};
}
// Garde ouverts les blocs dépliés malgré les rafraîchissements. L'événement « toggle » arrive avec un
// léger retard : render() relit donc aussi l'état réel juste avant de tout redessiner.
const noteOpen = (el) => { if (el.open) S.openChart.add(el.dataset.open); else S.openChart.delete(el.dataset.open); };
const keepOpen = (key) => ({ open: S.openChart.has(key), 'data-open': key, ontoggle: (ev) => { if (ev.target.isConnected) noteOpen(ev.target); } });
// `month` (AAAA-MM) : le mois choisi dans « Bilan », à la place de la période.
function categoryChart(items = S.view.items, child = '', month = '') {
  const data = spendByCategory(items, month ? { from: `${month}-01`, to: `${month}-31` } : periodRange(S.period));
  const [p1, p2] = [S.members.find((m) => m.slot === 1), S.members.find((m) => m.slot === 2)];
  const max = Math.max(1, ...data.rows.map((r) => r.total));
  const pct = (c, of) => Math.round((c / of) * 100);
  const seg = (slot, cents) => (cents ? h('span', { class: `seg-bar c${slot}`, 'data-w': (cents / max) * 100 }) : null);
  const rows = data.rows.map((r) => h('li', {},
    h('details', { class: 'cat', ...keepOpen(r.category) },
      h('summary', {},
        h('span', { class: 'cat-head' }, h('span', { class: 'cat-name' }, r.category), h('span', { class: 'amount' }, formatEuros(r.total))),
        h('span', { class: 'bar', role: 'img', 'aria-label': `${r.category} : ${p1.display_name} ${formatEuros(r.bySlot[1])}, ${p2.display_name} ${formatEuros(r.bySlot[2])}` },
          seg(1, r.bySlot[1]), seg(2, r.bySlot[2]))),
      h('p', { class: 'cat-split' },
        `${p1.display_name} ${formatEuros(r.bySlot[1])} (${pct(r.bySlot[1], r.total)}\u00a0%) · ${p2.display_name} ${formatEuros(r.bySlot[2])} (${pct(r.bySlot[2], r.total)}\u00a0%)`),
      isWide() ? h('button', { type: 'button', class: 'btn link cat-go', onclick: () => { S.tab = 'journal'; S.bilan = false; S.sheet = null; S.paneClosed = false; S.filter = 'all'; S.fcat = r.category; clearSearch(); render(); } }, 'Voir ces dépenses') : null)));
  const node = h('section', { class: 'panel chart' },
    h('h2', {}, `Dépenses par catégorie${child}`),
    month ? h('p', { class: 'chart-month' }, monthLabel(`${month}-01`)) : null,
    h('div', { class: 'seg small-seg', role: 'group', 'aria-label': 'Période' }, PERIODS.map(([k, label]) =>
      h('button', { type: 'button', class: !month && S.period === k ? 'on' : '', 'aria-pressed': String(!month && S.period === k), onclick: () => { S.period = k; S.month = ''; render(); } }, label))),
    data.rows.length ? [
      h('p', { class: 'chart-total' }, h('span', { class: 'amount' }, formatEuros(data.total)),
        h('span', { class: 'muted' }, ` dépensés, dont ${p1.display_name} ${pct(data.bySlot[1], data.total)}\u00a0% et ${p2.display_name} ${pct(data.bySlot[2], data.total)}\u00a0%`)),
      h('div', { class: 'legend' },
        h('span', {}, h('i', { class: 'sw c1' }), p1.display_name),
        h('span', {}, h('i', { class: 'sw c2' }), p2.display_name)),
      h('ul', { class: 'cats' }, rows),
      h('p', { class: 'muted small' }, 'Ce graphique montre qui a payé les dépenses validées ou en attente. Celles marquées « Pas d’accord » n’y figurent pas. Touchez une catégorie pour voir le détail.'),
      h('details', { class: 'table-view', ...keepOpen('#table') }, h('summary', {}, 'Voir sous forme de tableau'),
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

// -- Bilan : dépenses de chaque mois (colonnes empilées par payeur). Toucher un mois montre ses catégories.
function monthChart(items, child = '') {
  const data = spendByMonth(items, todayLocal());
  const [p1, p2] = [1, 2].map((s) => S.members.find((m) => m.slot === s));
  const now = todayLocal().slice(0, 7);
  const full = data.filter((d) => d.key !== now);          // le mois en cours n'est pas fini : hors moyenne
  const mean = full.length ? Math.round(full.reduce((a, d) => a + d.total, 0) / full.length) : 0;
  // Graduation du haut : 1, 2 ou 5 × 10ⁿ, doublée ; la ligne du milieu tombe donc sur un compte rond.
  const max = Math.max(100, ...data.map((d) => d.total));
  const pow = 10 ** Math.floor(Math.log10(max / 2));
  const half = [1, 2, 5, 10].map((n) => n * pow).find((n) => n * 2 >= max);
  const axis = (c) => `${(c / 100).toLocaleString('fr-FR')}\u00a0€`;
  const say = (d) => `${p1.display_name} ${formatEuros(d.bySlot[1])}, ${p2.display_name} ${formatEuros(d.bySlot[2])}`;
  const short = (k, style) => new Date(Number(k.slice(0, 4)), Number(k.slice(5)) - 1, 1).toLocaleDateString('fr-FR', { month: style }).replace('.', '');
  const picked = data.find((d) => d.key === S.month);
  const readout = h('p', { class: 'mc-read' });
  const read = (d) => readout.replaceChildren(...(d
    ? [h('strong', {}, `${monthLabel(`${d.key}-01`)}${d.key === now ? ' (en cours)' : ''} : ${formatEuros(d.total)}`), h('span', {}, say(d))]
    : [h('strong', {}, full.length ? `En moyenne ${formatEuros(mean)} par mois` : 'Premier mois'), h('span', {}, full.length ? 'Hors mois en cours. Touchez un mois pour voir ses catégories.' : 'La comparaison commencera le mois prochain.')]));
  read(picked);
  const bar = (d, slot) => (d.bySlot[slot] ? h('span', { class: `mc-bar c${slot}`, 'data-h': (d.bySlot[slot] / (half * 2)) * 100 }) : null);
  const node = h('section', { class: 'panel chart' },
    h('h2', {}, `Dépenses par mois${child}`), readout,
    h('div', { class: 'legend' }, h('span', {}, h('i', { class: 'sw c1' }), p1.display_name), h('span', {}, h('i', { class: 'sw c2' }), p2.display_name)),
    h('div', { class: 'mc-plot' },
      h('div', { class: 'mc-axis', 'aria-hidden': 'true' }, [half * 2, half, 0].map((c) => h('span', {}, axis(c)))),
      h('div', { class: 'mc-cols', role: 'group', 'aria-label': 'Choisir un mois', onpointerleave: () => read(picked) }, data.map((d) => h('button', {
        type: 'button', class: `mc-col${picked === d ? ' on' : ''}`, 'data-keep': `month:${d.key}`, 'aria-pressed': String(picked === d),
        'aria-label': `${monthLabel(`${d.key}-01`)} : ${formatEuros(d.total)}. ${say(d)}`,
        onpointerenter: () => read(d), onfocus: () => read(d), onblur: () => read(picked),
        onclick: () => { S.month = picked === d ? '' : d.key; render(); },
      }, h('span', { class: 'mc-stack' }, bar(d, 2), bar(d, 1)),
      h('span', { class: 'mc-label' }, short(d.key, data.length > 7 ? 'narrow' : 'short')))))),
    h('details', { class: 'table-view', ...keepOpen('#months') }, h('summary', {}, 'Voir sous forme de tableau'),
      h('table', {},
        h('thead', {}, h('tr', {}, ['Mois', p1.display_name, p2.display_name, 'Total'].map((t) => h('th', { scope: 'col' }, t)))),
        h('tbody', {}, data.map((d) => h('tr', {}, h('th', { scope: 'row' }, monthLabel(`${d.key}-01`)), [d.bySlot[1], d.bySlot[2], d.total].map((c) => h('td', {}, formatEuros(c)))))))));
  node.querySelectorAll('.mc-bar').forEach((el) => { el.style.height = `${el.dataset.h}%`; });      // CSSOM : voir categoryChart
  return node;
}
const journalSwitch = () => h('div', { class: 'seg view-seg', role: 'group', 'aria-label': 'Affichage' }, [[false, 'Liste'], [true, 'Bilan']].map(([k, label]) =>
  h('button', { type: 'button', class: S.bilan === k ? 'on' : '', 'aria-pressed': String(S.bilan === k), onclick: () => openJournal(k) }, label)));
function openJournal(bilan) { Object.assign(S, { tab: 'journal', bilan, month: '', sheet: null, paneClosed: false }); render(); }
function viewBilan() {
  const d = journalData();
  const some = d.forKid.some((i) => i.kind === 'expense' && i.status !== 'contested');
  return h('div', { class: 'stack' },
    isWide() ? h('div', { class: 'page-head' }, h('h1', { class: 'page-title' }, 'Bilan des dépenses'), journalSwitch()) : journalSwitch(),
    childFilter(d), childHint(d),
    some ? h('div', { class: 'bilan' }, monthChart(d.forKid, d.childSuffix), categoryChart(d.forKid, d.childSuffix, S.month))
      : h('p', { class: 'muted' }, d.child ? 'Il n’y a rien pour ce choix.' : 'Le bilan s’affichera dès la première dépense.'));
}

// Le formulaire d'ajout n'a plus d'onglet : on l'ouvre avec le bouton + de la barre du bas,
// et on y revient après enregistrement ou abandon.
function openAdd(kind, draft = null) {
  if (locked()) return flash('err', lockedText());
  clearSearch();                                   // la nouvelle dépense doit être visible au retour
  S.fcat = ''; S.bilan = false; S.sheet = null;
  S.draft = draft; S.ctx.kind = kind;
  S.addFrom = S.tab === 'add' ? (S.addFrom || 'journal') : S.tab;
  S.tab = 'add'; render();
}
function leaveAdd() { S.draft = null; S.tab = S.addFrom || 'journal'; S.keepScroll = true; }
function viewHome() {
  const v = S.view;
  const todo = suspended() ? [] : v.items.filter((i) => i.status === 'pending' && !isMine(i));
  const rest = v.items.filter((i) => !todo.includes(i));
  // Les 5 plus récentes, plus toute contestation encore ouverte (pour ne pas l'oublier).
  const recent = rest.slice(0, 5);
  recent.push(...rest.slice(5).filter((i) => i.status === 'contested'));
  // Demandes d'accord qui attendent MA réponse : une carte chacune, avec « D'accord » en un clic.
  const mineToAnswer = (t) => t.kind === 'agreement' && !t.mine && t.myTurn && agreementState(t) === 'waiting' && !t.posts.length;
  const asks = (S.tview?.list || []).filter(mineToAnswer);
  const turns = (S.tview?.list || []).filter((t) => t.myTurn && !mineToAnswer(t));
  const proposals = suspended() ? [suspendedCard()] : [
    ended() ? endedCard() : null,
    endProposal() && endProposal().by !== S.user.id ? endProposalCard() : null,
    isInviteePending() ? inviteCallout() : null,
    ruleProposal() && ruleProposal().by !== S.user.id && !isInviteePending() ? ruleProposalCard() : null,
    closureProposal() && closureProposal().by !== S.user.id ? closureProposalCard() : null,
    pensionProposal() && pensionProposal().by !== S.user.id ? pensionProposalCard() : null,
    sharesProposal() && sharesProposal().by !== S.user.id ? sharesProposalCard() : null,
    custodyWaiting().map(custodyCallout),
  ];
  const toReview = todo.length ? h('section', { class: 'todo' },
      h('h2', { class: 'sec-head' }, 'À vous de valider', h('span', { class: 'count' }, String(todo.length))),
      h('ul', { class: 'cards' }, todo.slice(0, 3).map(todoCard)),
      todo.length > 3 ? btn(`Voir les ${todo.length}`, () => { S.tab = 'journal'; S.filter = 'todo'; clearSearch(); render(); }, 'btn') : null,
      todo.length > 1 ? btn(`Tout valider (${todo.length})`, () => { S.sheet = { type: 'review-all', ids: todo.map((i) => i.id) }; render(); }, 'btn all-ok') : null) : null;
  const agreements = asks.length ? h('section', { class: 'todo' },
      h('h2', { class: 'sec-head' }, 'Accords demandés', h('span', { class: 'count' }, String(asks.length))),
      h('ul', { class: 'cards' }, asks.map(agreementCard))) : null;
  const questions = turns.length ? h('section', {}, h('h2', {}, `Échanges qui vous attendent (${turns.length})`),
      h('ul', { class: 'list' }, turns.map(threadRow))) : null;
  const latest = h('section', {}, isWide() && recent.length ? h('div', { class: 'latest-head' }, h('h2', {}, 'Derniers ajouts'), btn('Toutes les dépenses', () => goTab('journal'), 'btn link')) : h('h2', {}, 'Derniers ajouts'),
      recent.length ? h('ul', { class: 'list' }, recent.map(itemRow))
        : h('p', { class: 'muted' }, v.items.length ? 'Les dernières saisies sont à valider ci-dessus.' : 'Il n’y a rien pour l’instant. Appuyez sur + pour noter ce que vous avez payé : l’autre parent n’aura plus qu’à valider.'));
  if (isWide()) {
    return h('div', { class: 'stack home-wide' }, h('h1', { class: 'page-title' }, 'Accueil'), proposals,
      h('div', { class: 'home-top' }, balanceCard(), monthSummary()),
      h('div', { class: 'home-cols' },
        h('div', { class: 'stack' }, toReview, recurrenceCard(), agreements, latest),
        h('div', { class: 'stack' }, questions, custodyCard(), pensionCard(), v.items.some((i) => i.kind === 'expense') ? categoryChart() : null, installCard())));
  }
  return h('div', { class: 'stack' }, proposals, balanceCard(), toReview, custodyCard(), recurrenceCard(), pensionCard(), agreements, questions, latest, installCard());
}

// -- mouvements de chaque mois
const recKind = (r) => (r.kind === 'income' ? 'Revenu' : 'Dépense');
// Proposés à leur auteur : un clic pour enregistrer l'échéance telle quelle,
// la ligne pour l'ouvrir et corriger (montant du mois…), ou « Pas ce mois-ci ».
function recurrenceCard() {
  if (!S.recurrencesAvailable || locked()) return null;
  const { due } = recurrencesDue(S.recurrences, S.entries, S.user.id, todayLocal());
  if (!due.length) return null;
  return h('section', { class: 'todo rec-due' },
    h('h2', { class: 'sec-head' }, 'À enregistrer ce mois-ci', h('span', { class: 'count' }, String(due.length))),
    h('ul', { class: 'cards' }, due.map(({ rec, on }) => h('li', { class: 'item todo-card' },
      h('button', { class: 'item-btn', type: 'button', 'aria-label': `Modifier avant d’enregistrer : ${rec.description}`, onclick: () => editOccurrence(rec, on) },
        avatar(S.me),
        h('div', { class: 'item-main' },
          h('span', { class: 'item-title' }, rec.description),
          h('span', { class: 'item-sub' }, `${recKind(rec)} · ${fmtDay(on)} · ${rec.category}${childrenSub(rec)}`)),
        h('div', { class: 'item-side' }, h('span', { class: 'amount' }, formatEuros(rec.amount_cents)))),
      h('div', { class: 'todo-actions' },
        btn('✓ Enregistrer', () => recordOccurrence(rec, on), 'ok'),
        btn('Pas ce mois-ci', () => skipOccurrence(rec), 'btn'))))),
    h('p', { class: 'hint' }, `Touchez une ligne pour changer le montant ou la date de ce mois-ci. ${other().display_name} devra valider, comme d’habitude.`));
}
function recordOccurrence(rec, on) {
  if (closedThrough() && on <= closedThrough()) return flash('err', `Les comptes sont arrêtés au ${fmtDay(closedThrough())} : touchez la ligne pour choisir une date ultérieure, ou appuyez sur « Pas ce mois-ci ».`);
  busy(async () => {
    const row = {
      id: uuid(), household_id: rec.household_id, kind: rec.kind, amount_cents: rec.amount_cents, spent_on: on,
      description: rec.description, category: rec.category, author_share_pct: rec.author_share_pct,
      note: null, supersedes: null, recurrence_id: rec.id,
    };
    if (rec.children) row.children = rec.children;
    const sent = await submitRow('entry', row);
    if (sent) { await advanceRecurrence(rec); flash('ok', `« ${rec.description} » enregistré. ${other().display_name} doit maintenant le valider.`); }
  });
}
function editOccurrence(rec, on) {
  S.addFrom = S.tab;
  S.draft = { kind: rec.kind, amount_cents: rec.amount_cents, description: rec.description, category: rec.category,
    author_share_pct: rec.author_share_pct, spent_on: on, recurrence_id: rec.id, children: rec.children ?? null, _more: true };
  S.ctx.kind = rec.kind; S.tab = 'add'; S.sheet = null; render();
}
function skipOccurrence(rec) {
  busy(async () => {
    try { await updateRecurrence(rec.id, { next_on: nextMonthDay(rec.next_on, rec.day_of_month) }); }
    catch (e) { return flash('err', e.message || errText(e)); }
    flash('ok', `« ${rec.description} » ne sera pas enregistré ce mois-ci. Vous le retrouverez le mois prochain.`);
  });
}

// Remboursement par un tiers : un revenu pré-rempli, rattaché à la dépense et
// partagé dans les mêmes proportions (celui qui le reçoit garde SA part de la dépense).
function startRefund(it) {
  S.addFrom = S.tab === 'add' ? S.addFrom : S.tab;
  S.draft = { kind: 'income', description: `Remboursement : ${it.description}`.slice(0, 200), category: it.category,
    author_share_pct: isMine(it) ? it.author_share_pct : 100 - it.author_share_pct, refund_of: it.id,
    children: it.children ?? null, amount_cents: null, _more: false };
  S.ctx.kind = 'income'; S.tab = 'add'; S.sheet = null; render();
}

// -- pension alimentaire (à part du solde des frais)
const pensionProposal = () => {
  const x = S.household;
  return x?.pension_proposed_by ? { by: x.pension_proposed_by, payer: x.pension_proposed_payer, amount: x.pension_proposed_amount,
    from: x.pension_proposed_from, dueDay: x.pension_proposed_due_day } : null;
};
// « Bob vous verse 300,00 € avant le 5 de chaque mois » (point de vue de l'utilisateur).
function pensionSentence(payer, amount, dueDay) {
  if (!amount) return 'plus de pension';
  const o = other();
  return payer === S.user.id ? `vous versez ${formatEuros(amount)} à ${o.display_name} avant le ${dueDay} de chaque mois`
    : `${nameOf(payer)} vous verse ${formatEuros(amount)} avant le ${dueDay} de chaque mois`;
}
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const PENSION_STATUS = {
  paid: ['ok', 'check', 'Reçue'], waiting: ['', 'clock', 'À confirmer'], due: ['', 'clock', 'À verser'], late: ['bad', 'cross', 'En retard'], none: ['', 'check', 'Rien de dû'],
};
const pensionChip = (m) => { const [cls, ic, text] = PENSION_STATUS[m.status]; return h('span', { class: `chip ${cls}` }, icon(ic, 13), text); };
function pensionMonthLine(m) {
  const parts = [`dû ${formatEuros(m.due)}`];
  if (m.received) parts.push(`reçu ${formatEuros(m.received)}`);
  if (m.waiting) parts.push(`à confirmer ${formatEuros(m.waiting)}`);
  if (m.missing) parts.push(`${m.status === 'late' ? 'manque' : 'reste'} ${formatEuros(m.missing)}`);
  return h('li', { class: 'item' }, h('div', { class: 'item-btn' },
    h('div', { class: 'item-main' }, h('span', { class: 'item-title' }, cap(monthFr(m.month))),
      h('span', { class: 'item-sub' }, `${parts.join(' · ')}${m.status === 'due' ? ` · avant le ${fmtDay(m.dueOn)}` : ''}`)),
    h('div', { class: 'item-side' }, pensionChip(m))));
}
function pensionCard() {
  if (!S.pensionAvailable || !S.pensionTerms.length) return null;
  const { months, late } = pensionMonths(S.pensionTerms, S.view.items, lastDay());
  const cur = pensionTermsAt(S.pensionTerms, monthStart(todayLocal()));
  if (!months.length && !cur?.amount_cents) return null;
  const iPay = (cur?.payer ?? months[0]?.payer) === S.user.id;
  const open = months.filter((m) => m.missing > 0 && m.payer === S.user.id);
  const next = open[open.length - 1];                               // le plus ancien mois incomplet
  return h('section', { class: 'panel pension-card' },
    h('h2', { class: 'sec-head' }, 'Pension alimentaire'),
    cur?.amount_cents ? h('p', { class: 'muted small' }, `${cap(pensionSentence(cur.payer, cur.amount_cents, cur.due_day))}.`) : null,
    late ? h('p', { class: 'warn' }, iPay ? `En retard : ${formatEuros(late)} à verser.` : `En retard : ${formatEuros(late)} pas encore reçus.`) : null,
    h('ul', { class: 'list' }, months.slice(0, 2).map(pensionMonthLine)),
    h('div', { class: 'row' },
      next && !locked() ? btn(`Verser ${monthFr(next.month).split(' ')[0]}`, () => { S.sheet = { type: 'pension-pay', month: next.month }; render(); }, 'ok') : null,
      btn('Tous les mois', () => { S.sheet = { type: 'pension-months' }; render(); }, 'btn')),
    !iPay && months.some((m) => m.waiting) ? h('p', { class: 'hint' }, 'Si un versement est à confirmer, vous le trouverez dans « À vous de valider ».') : null);
}
function pensionPaySheet() {
  const amend = S.sheet.amend ? S.view.items.find((x) => x.id === S.sheet.amend) : null;
  const { months } = pensionMonths(S.pensionTerms, S.view.items, lastDay());
  const mineMonths = months.filter((m) => m.payer === S.user.id && m.due > 0);
  const month = amend?.pension_month || S.sheet.month || mineMonths.find((m) => m.missing)?.month || mineMonths[0]?.month;
  if (!month) { S.sheet = null; flash('err', 'Vous n’avez pas de pension à verser pour l’instant.'); return null; }
  const m = months.find((x) => x.month === month);
  const pad = (c) => (c / 100).toFixed(2).replace('.', ',').replace(',00', '');
  const o = other();
  return sheetWrap(h('h2', {}, amend ? 'Corriger le versement' : 'Pension versée'),
    h('p', { class: 'muted' }, `${o.display_name} confirmera la réception. Ce versement ne modifie pas le solde des frais.`),
    h('form', {
      class: 'stack',
      onsubmit: (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        const cents = parseEuros(fd.get('amount'));
        if (!cents) return flash('err', 'Montant invalide (ex. 300 ou 300,00).');
        const row = {
          id: uuid(), household_id: S.members[0].household_id, kind: 'pension', amount_cents: cents,
          spent_on: String(fd.get('date')), pension_month: String(fd.get('month')),
          description: null, category: null, author_share_pct: null, note: String(fd.get('note') || '').trim() || null,
          supersedes: amend?.id ?? null,
        };
        busy(async () => {
          const ok = await submitRow('entry', row);
          S.sheet = null;
          if (ok) flash('ok', `Versement enregistré. ${o.display_name} doit en confirmer la réception.`);
        });
      },
    },
    field('Pour le mois de', h('select', { name: 'month' }, (amend ? months.filter((x) => x.month === month) : mineMonths).map((x) =>
      h('option', { value: x.month, selected: x.month === month }, `${cap(monthFr(x.month))}${x.missing ? ` (reste ${formatEuros(x.missing)})` : ''}`)))),
    field('Montant versé', h('input', { name: 'amount', inputmode: 'decimal', required: true, autofocus: true,
      value: pad(amend ? amend.amount_cents : (m?.missing || m?.due || 0)) }), 'Si vous payez en plusieurs fois, enregistrez chaque virement séparément.'),
    field('Date du virement', h('input', { name: 'date', type: 'date', required: true, max: todayLocal(), value: amend?.spent_on || todayLocal() })),
    field('Note (facultatif)', h('input', { name: 'note', maxlength: 500, value: amend?.note || '' })),
    h('button', { class: 'btn primary', disabled: S.busy }, amend ? 'Enregistrer la correction' : `Enregistrer et envoyer à ${o.display_name}`)));
}
function pensionMonthsSheet() {
  const { months, late } = pensionMonths(S.pensionTerms, S.view.items, lastDay());
  const terms = [...S.pensionTerms].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return sheetWrap(h('h2', {}, 'Pension, mois par mois'),
    late ? h('p', { class: 'warn' }, `Total en retard : ${formatEuros(late)}.`) : h('p', { class: 'muted' }, 'Aucun retard.'),
    h('ul', { class: 'list' }, months.map(pensionMonthLine)),
    h('h3', {}, 'Accords successifs'),
    h('ul', { class: 'plain small' }, terms.map((t) => h('li', {},
      `À partir ${deName(monthFr(t.from_month))} : ${pensionSentence(t.payer, t.amount_cents, t.due_day)} (accepté le ${fmtStamp(t.created_at)})`))));
}
function answerPension(accept) {
  const mineP = pensionProposal()?.by === S.user.id;
  busy(async () => {
    const { error } = await S.sb.rpc('answer_pension', { p_accept: accept });
    if (error) return flash('err', errText(error));
    await refreshData();
    flash('ok', accept ? 'Pension enregistrée.' : mineP ? 'Proposition retirée.' : 'Proposition refusée.');
  });
}
function pensionProposalCard() {
  const p = pensionProposal();
  return h('section', { class: 'callout pension-callout' },
    h('p', {}, h('strong', {}, `${nameOf(p.by)} propose, pour la pension alimentaire, à partir ${deName(monthFr(p.from))} : ${pensionSentence(p.payer, p.amount, p.dueDay)}.`)),
    h('p', { class: 'muted small' }, 'Il s’agit du montant fixé par le jugement ou par votre convention. La pension est suivie à part et ne modifie pas le solde des frais.'),
    h('div', { class: 'row' }, btn('Accepter', () => answerPension(true), 'ok'), btn('Refuser', () => answerPension(false), 'btn')));
}
function pensionPanel() {
  if (!S.pensionAvailable) return null;
  const o = other();
  const p = pensionProposal();
  const cur = pensionTermsAt(S.pensionTerms, monthStart(todayLocal()));
  const f = S.pensionForm ||= { payer: cur?.payer ?? S.user.id, amount: cur ? String(cur.amount_cents / 100).replace('.', ',') : '', from: todayLocal().slice(0, 7), due: cur?.due_day ?? 5 };
  return h('section', { class: 'panel pension-panel' }, h('h2', {}, 'Pension alimentaire'),
    h('p', {}, h('strong', {}, cur?.amount_cents ? `${cap(pensionSentence(cur.payer, cur.amount_cents, cur.due_day))}.` : 'Aucune pension n’est enregistrée.')),
    h('p', { class: 'muted small' }, 'Elle est suivie à part du solde des frais. Chaque mois, le parent qui la verse enregistre le versement et l’autre confirme l’avoir reçu. Les retards apparaissent sur l’accueil et dans le relevé.'),
    isInviteePending() ? h('p', { class: 'muted small' }, `Ce sera possible quand ${o.display_name} aura rejoint l’espace.`)
    : p ? h('div', { class: 'callout' },
      p.by === S.user.id
        ? [h('p', {}, `Vous avez proposé, à partir ${deName(monthFr(p.from))} : ${pensionSentence(p.payer, p.amount, p.dueDay)}. En attente de la réponse ${deName(o.display_name)}.`),
          btn('Retirer ma proposition', () => answerPension(false), 'btn')]
        : [h('p', {}, `${nameOf(p.by)} propose, à partir ${deName(monthFr(p.from))} : ${pensionSentence(p.payer, p.amount, p.dueDay)}.`),
          h('div', { class: 'row' }, btn('Accepter', () => answerPension(true), 'ok'), btn('Refuser', () => answerPension(false), 'btn'))])
    : h('details', { class: 'pension-form' }, h('summary', {}, cur ? 'Modifier le montant (révision, indexation…) ou arrêter la pension' : 'Indiquer la pension'),
      h('form', {
        class: 'stack',
        oninput: (ev) => { f[ev.target.name] = ev.target.value; },
        onsubmit: (ev) => {
          ev.preventDefault();
          const cents = String(f.amount).trim() === '0' ? 0 : parseEuros(f.amount);
          if (cents == null) return flash('err', 'Montant invalide (ex. 300, ou 0 pour arrêter).');
          busy(async () => {
            const { error } = await S.sb.rpc('propose_pension', { p_payer: f.payer, p_amount: cents, p_from: `${f.from}-01`, p_due_day: Number(f.due) });
            if (error) return flash('err', errText(error));
            S.pensionForm = null;
            await refreshData();
            flash('ok', `Proposition envoyée à ${o.display_name}.`);
          });
        },
      },
      field('Qui la verse ?', h('select', { name: 'payer' },
        h('option', { value: S.user.id, selected: f.payer === S.user.id }, 'Moi'),
        h('option', { value: o.user_id, selected: f.payer === o.user_id }, o.display_name))),
      field('Montant par mois', h('input', { name: 'amount', inputmode: 'decimal', required: true, value: f.amount, placeholder: 'ex. 300' }), 'Indiquez 0 pour arrêter la pension à partir du mois choisi.'),
      h('div', { class: 'two-cols' },
        field('À partir de', h('input', { name: 'from', type: 'month', required: true, value: f.from })),
        field('Jour limite de versement', h('input', { name: 'due', type: 'number', min: 1, max: 28, step: 1, required: true, value: f.due }))),
      h('p', { class: 'hint' }, `${o.display_name} devra accepter. Le montant des mois précédents ne change pas.`),
      h('button', { class: 'btn', disabled: S.busy }, `Proposer à ${o.display_name}`))),
    S.pensionTerms.length ? btn('Mois par mois', () => { S.sheet = { type: 'pension-months' }; render(); }, 'btn') : null);
}

// -- agenda de garde (migration 025) : un rythme et des changements, demandés par l'un, décidés par l'autre.
// Tout le calcul est dans agenda.js ; un parent y est désigné par son numéro (slot).
const memberAt = (slot) => S.members.find((m) => m.slot === slot);
const chez = (slot) => (slot === S.me.slot ? 'chez vous' : `chez ${memberAt(slot)?.display_name ?? '?'}`);
const parentAt = (slot) => (slot === S.me.slot ? 'vous' : memberAt(slot)?.display_name ?? '?');
const longDay = (ymd, year = false) => new Date(`${ymd}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', ...(year ? { year: 'numeric' } : {}) });
const shortDay = (ymd) => new Date(`${ymd}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', ...(ymd.slice(0, 4) === todayLocal().slice(0, 4) ? {} : { year: 'numeric' }) });
const hourFr = (t) => { const [hh, mm] = t.split(':'); return `${Number(hh)}\u00a0h${mm === '00' ? '' : `\u00a0${mm}`}`; };
const soirs = (n) => `${n} soir${n > 1 ? 's' : ''}`;
const nowTime = () => new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
const custodyOn = () => S.custodyAvailable && !!S.custody;
const custodyWaiting = () => (custodyOn() && !locked() ? S.custody.pending.filter((r) => r.author !== S.user.id) : []);
// « du ven. 8 janv. à 18 h au dim. 10 janv. à 18 h » : d'un relais à l'autre.
function spanText(from, to) {
  const at = (d) => { const t = timeAt(S.custody, d); return `${shortDay(d)}${t ? ` à ${hourFr(t)}` : ''}`; };
  return `du ${at(from)} au ${at(to)}`;
}
function custodyTitle(r) {
  if (r.kind === 'rhythm') return `Rythme de garde à partir du ${longDay(r.start_on, true)}`;
  if (r.kind === 'holidays') return `Partage des vacances à partir du ${longDay(r.start_on, true)}`;
  return `Enfants ${chez(r.to_slot)} ${spanText(r.start_on, r.end_on)}`;
}
function custodyBody(r) {
  if (r.kind === 'rhythm') {
    const weeks = describePattern(r.pattern, parentAt);
    return [patternGrid(r.pattern), h('p', { class: 'muted small' }, `Relais à ${hourFr(r.handover_time)}. ${weeks.length > 1 ? `Ces ${weeks.length} semaines se répètent.` : 'Chaque semaine est identique.'}`),
      r.reason ? h('p', { class: 'small' }, `« ${r.reason} »`) : null];
  }
  if (r.kind === 'holidays') return holidayBody(r, r.status === 'pending' ? r.start_on : null);   // en attente : les dates restent sous les yeux
  const n = movedNights(r);
  return [
    r.swap_start ? h('p', {}, `En échange : ${chez(3 - r.to_slot)} ${spanText(r.swap_start, r.swap_end)}.`) : null,
    h('p', { class: 'muted small' }, r.swap_start ? `${soirs(n.main)} contre ${soirs(n.swap)}.` : `${soirs(n.main)} en plus ${chez(r.to_slot)}, sans échange.`),
    r.reason ? h('p', { class: 'small' }, `« ${r.reason} »`) : null];
}

// Une case par jour : la couleur et l'initiale du parent chez qui les enfants passent la soirée.
// `pick` : fonction appelée au toucher (formulaire) ; sinon la grille se lit seulement.
function patternGrid(pattern, pickDay = null) {
  const D = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
  const weeks = pattern.length / 7;
  return h('table', { class: `cyc${pickDay ? ' edit' : ''}` },
    h('thead', {}, h('tr', {}, weeks > 1 ? h('td', {}) : null, D.map((d) => h('th', { scope: 'col' }, h('abbr', { title: d }, d[0]))))),
    h('tbody', {}, Array.from({ length: weeks }, (_, w) => h('tr', {}, weeks > 1 ? h('th', { scope: 'row' }, h('abbr', { title: `Semaine ${w + 1}` }, `S${w + 1}`)) : null, D.map((d, i) => {
      const k = w * 7 + i;
      const slot = Number(pattern[k]);
      const initial = (memberAt(slot)?.display_name || '?').trim().charAt(0).toUpperCase();
      const label = `${d}${weeks > 1 ? `, semaine ${w + 1}` : ''} : ${chez(slot)}`;
      return h('td', {}, pickDay
        ? h('button', { type: 'button', class: `cyc-day n${slot}`, 'data-keep': `cyc${k}`, 'aria-label': `${label}. Changer`, onclick: () => pickDay(k) }, initial)
        : h('span', { class: `cyc-day n${slot}`, title: label }, h('span', { 'aria-hidden': 'true' }, initial), h('span', { class: 'visually-hidden' }, label)));
    })))));
}

// Réponse à une demande.
function answerCustody(r, decision, comment = null) {
  busy(async () => {
    const { error } = await S.sb.rpc('answer_custody', { p_request: r.id, p_decision: decision, p_comment: comment });
    await refreshData();
    if (error) return flash('err', errText(error));
    S.sheet = null;
    flash('ok', { accepted: 'Accepté : l’agenda est à jour.', refused: `Refus envoyé à ${nameOf(r.author)}.`, withdrawn: 'Demande retirée.' }[decision]);
  });
}
function custodyActions(r) {
  if (locked()) return null;
  if (r.author === S.user.id) return btn('Retirer ma demande', () => answerCustody(r, 'withdrawn'), 'btn');
  const stale = isStale(S.custody, r);
  return [stale ? h('p', { class: 'warn' }, `L’agenda de ces jours-là a changé depuis cette demande. Refusez-la : ${nameOf(r.author)} pourra en faire une nouvelle.`) : null,
    h('div', { class: 'row' }, stale ? null : btn('Accepter', () => answerCustody(r, 'accepted'), 'ok'),
      btn('Refuser…', () => { S.sheet = { type: 'custody-refuse', id: r.id }; render(); }, 'btn'))];
}
function custodyCallout(r) {
  const mine = r.author === S.user.id;
  const late = r.kind === 'rhythm' && S.custody.rhythms.length;
  return h('section', { class: 'callout custody-callout' },
    h('p', { class: 'muted small' }, mine ? `Votre demande, en attente de la réponse ${deName(other().display_name)}` : `${nameOf(r.author)} vous demande, le ${fmtStamp(r.created_at)}`),
    h('p', {}, h('strong', {}, custodyTitle(r))), custodyBody(r),
    late ? h('p', { class: 'muted small' }, 'Les changements déjà acceptés et le partage des vacances restent valables.') : null,
    custodyActions(r));
}
function custodyRefuseSheet() {
  const r = S.custody.pending.find((x) => x.id === S.sheet.id);
  if (!r) { S.sheet = null; return null; }
  return sheetWrap(h('h2', {}, 'Refuser cette demande ?'), h('p', {}, custodyTitle(r)),
    h('form', { class: 'stack', onsubmit: (ev) => { ev.preventDefault(); answerCustody(r, 'refused', String(S.sheet.comment || '').trim()); } },
      field('Pourquoi ?', h('textarea', { name: 'comment', 'data-keep': 'custody-why', rows: 3, maxlength: 500, required: true, autofocus: true, value: S.sheet.comment || '',
        oninput: (ev) => { S.sheet.comment = ev.target.value; } }), `${nameOf(r.author)} verra votre réponse. Elle reste dans l’historique, et l’agenda ne change pas.`),
      h('button', { class: 'btn primary', disabled: S.busy }, 'Envoyer le refus')));
}

// Où sont les enfants, et le prochain relais.
function whereText() {
  const w = whereNow(S.custody, todayLocal(), nowTime());
  if (!w) {
    const first = [...S.custody.rhythms].sort((a, b) => (a.start_on < b.start_on ? -1 : 1))[0];
    return { title: 'L’agenda n’a pas encore commencé', sub: `Premier jour : ${longDay(first.start_on)}.` };
  }
  return { slot: w.slot, title: `Les enfants sont ${chez(w.slot)}`,
    sub: w.next ? `Prochain relais : ${w.next.on === todayLocal() ? 'aujourd’hui' : longDay(w.next.on)} à ${hourFr(w.next.time)}, ${chez(w.next.to)}.` : 'Aucun relais prévu.' };
}
function custodyNow() {
  const w = whereText();
  return h('div', { class: 'custody-now' }, w.slot ? avatar(memberAt(w.slot)) : null, h('div', {}, h('strong', {}, w.title), h('p', { class: 'muted small' }, w.sub)));
}
// Tant qu'aucun rythme n'est accepté, l'accueil explique à quoi sert l'agenda.
function custodyStart() {
  if (locked() || isInviteePending()) return null;
  const mine = S.custody.pending.find((r) => r.kind === 'rhythm');
  if (mine && mine.author !== S.user.id) return null;                  // la demande est déjà en haut de l'accueil
  if (!mine && LS.get('custodyHidden', false)) return null;
  return h('section', { class: 'panel custody-start' }, h('h2', { class: 'sec-head' }, icon('calendar', 20), ' Agenda de garde'),
    h('p', {}, mine ? `Votre proposition de rythme attend la réponse ${deName(other().display_name)}.` : 'Chez qui sont les enfants, et quand ? Fixez le rythme à deux, puis demandez un changement quand il le faut.'),
    btn(mine ? 'Voir l’agenda' : 'Définir le rythme de garde', () => goTab('custody'), 'btn'),
    mine ? null : btn('Ne plus proposer', () => { LS.set('custodyHidden', true); flash('ok', 'C’est noté. L’agenda reste dans le menu.'); render(); }, 'btn link'));
}
function custodyCard() {
  if (!custodyOn()) return null;
  if (!S.custody.rhythms.length) return custodyStart();
  const monday = mondayOf(todayLocal());
  return h('section', { class: 'panel custody-card' }, h('h2', { class: 'sec-head' }, 'Agenda de garde'), custodyNow(),
    calendarTable([Array.from({ length: 7 }, (_, i) => addDays(monday, i))], null, false),
    btn('Voir l’agenda', () => goTab('custody'), 'btn'));
}

// Une case : la moitié du haut est la journée avant le relais, celle du bas la soirée.
function calendarTable(weeks, month, canAsk) {
  const c = S.custody;
  const today = todayLocal();
  const oldest = addDays(today, -31);
  const cell = (d) => {
    const night = nightAt(c, d);
    const before = nightAt(c, addDays(d, -1)) ?? night;
    const changed = c.changes.some((r) => changeNight(r, d));
    const asked = c.pending.some((r) => { const to = r.kind === 'change' ? changeNight(r, d) : null; return to && to !== night; });
    const out = month && d.slice(0, 7) !== month.slice(0, 7);
    const fete = ferie(d); const vac = schoolBreak(d);
    const cls = `cal-day${fete ? ' ferie' : ''}${vac ? ' vac' : ''}${night ? ` b${before} n${night}` : ''}${d === today ? ' today' : ''}${asked ? ' asked' : ''}${out ? ' out' : ''}`;
    const label = `${longDay(d)} : ${!night ? 'pas de garde définie' : before === night ? chez(night) : `${chez(before)}, puis ${chez(night)} à ${hourFr(timeAt(c, d))}`}`
      + `${changed ? ' (changement accepté)' : ''}${asked ? ' (changement demandé)' : ''}${fete ? `, ${fete}, férié` : ''}${vac ? ', vacances scolaires' : ''}`;
    const kids = [h('span', { class: 'cal-n' }, String(Number(d.slice(8)))),
      h('span', { class: 'cal-w' }, night ? (memberAt(night)?.display_name || '?').trim().charAt(0).toUpperCase() : '', changed ? h('span', { class: 'cal-mark' }, '•') : null)];
    return h('td', {}, canAsk && night && d >= oldest
      ? h('button', { type: 'button', class: cls, 'data-keep': `cal${d}`, 'aria-label': `${label}. Demander un changement`, 'aria-current': d === today ? 'date' : null, onclick: () => openCustodyChange(d) }, kids)
      : h('span', { class: cls, title: label }, h('span', { class: 'visually-hidden' }, label), kids.map((k) => { k.setAttribute('aria-hidden', 'true'); return k; })));
  };
  return h('table', { class: 'cal' },
    h('thead', {}, h('tr', {}, ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'].map((d) => h('th', { scope: 'col' }, h('abbr', { title: d }, d.slice(0, 3)))))),
    h('tbody', {}, weeks.map((w) => h('tr', {}, w.map(cell)))));
}
function custodyMonth() {
  const month = S.custodyMonth || monthStart(todayLocal());
  const n = countNights(S.custody, month, monthStart(month, 1));
  const go = (m) => () => { S.custodyMonth = m; render(); };
  const canAsk = !locked();
  return h('section', { class: 'panel custody-month' },
    h('div', { class: 'cal-head' },
      h('button', { type: 'button', class: 'cal-go', 'data-keep': 'cal-prev', 'aria-label': 'Mois précédent', onclick: go(monthStart(month, -1)) }, '‹'),
      h('h2', { 'aria-live': 'polite' }, cap(monthFr(month))),
      h('button', { type: 'button', class: 'cal-go', 'data-keep': 'cal-next', 'aria-label': 'Mois suivant', onclick: go(monthStart(month, 1)) }, '›')),
    month === monthStart(todayLocal()) ? null : btn('Revenir à aujourd’hui', go(null), 'btn link'),
    calendarTable(monthWeeks(month), month, canAsk),
    h('p', { class: 'cal-legend small' }, [S.me, other()].map((m) => h('span', {}, h('span', { class: `cal-sw n${m.slot}` }), `${m.user_id === S.user.id ? 'Chez vous' : `Chez ${m.display_name}`} : ${soirs(n[m.slot])}`))),
    monthNotes(month),
    h('p', { class: 'hint' }, `• changement accepté · cadre en pointillé : changement demandé · trait en haut : vacances · chiffre sur fond foncé : férié.${canAsk ? ' Touchez un jour pour demander un changement.' : ''}`),
    canAsk ? btn('Demander un changement', () => openCustodyChange(null), 'primary') : null);
}

// -- demander un changement. Tout est gardé dans S.sheet : un rafraîchissement n'efface pas la saisie.
function openCustodyChange(day) {
  const from = day || todayLocal();
  S.sheet = { type: 'custody-change', start: from, end: addDays(from, 1), to: 3 - (nightAt(S.custody, from) || S.me.slot), swap: false, swapStart: '', swapEnd: '', reason: '' };
  render();
}
// Ce que la saisie en cours changerait, ou ce qui l'empêche.
function changeCheck(f) {
  const bad = (a, b) => (!a || !b ? 'Indiquez les deux dates.' : b <= a ? 'La fin doit être après le début : les dates vont d’un relais à l’autre.' : daysBetween(a, b) > 92 ? 'Une demande couvre trois mois au plus.' : null);
  let error = bad(f.start, f.end) || (f.swap ? bad(f.swapStart, f.swapEnd) : null);
  if (!error && f.swap && f.swapStart < f.end && f.swapEnd > f.start) error = 'Les deux périodes de l’échange se chevauchent.';
  if (error) return { error };
  const before = nightsText(S.custody, f.start, f.end);
  const swap = f.swap ? nightsText(S.custody, f.swapStart, f.swapEnd) : '';
  if (`${before}${swap}`.includes('-')) return { error: 'L’agenda n’est pas encore défini à ces dates.' };
  const n = movedNights({ start_on: f.start, end_on: f.end, to_slot: f.to, nights_before: before + swap });
  if (!n.main) return { error: `Les enfants sont déjà ${chez(f.to)} à ces dates.` };
  if (f.swap && !n.swap) return { error: `Pour l’échange, les enfants sont déjà ${chez(3 - f.to)} à ces dates.` };
  return { n };
}
function custodyChangeSheet() {
  const f = S.sheet;
  const o = other();
  const check = changeCheck(f);
  const min = addDays(todayLocal(), -31);
  const date = (k, label) => field(label, h('input', { name: k, 'data-keep': `cc-${k}`, type: 'date', required: true, min, value: f[k],
    onchange: (ev) => {
      f[k] = ev.target.value;
      if (k === 'start' && f.start && f.end <= f.start) f.end = addDays(f.start, 1);
      if (k === 'swapStart' && f.swapStart && f.swapEnd <= f.swapStart) f.swapEnd = addDays(f.swapStart, 1);
      render();
    } }));
  return sheetWrap(h('h2', {}, 'Demander un changement'),
    h('p', { class: 'muted' }, `L’agenda ne change que si ${o.display_name} accepte. Les dates vont d’un relais à l’autre, à l’heure habituelle.`),
    h('form', {
      class: 'stack',
      onsubmit: (ev) => {
        ev.preventDefault();
        if (check.error) return flash('err', check.error);
        busy(async () => {
          const { error } = await S.sb.rpc('request_custody_change', { p_start: f.start, p_end: f.end, p_to: f.to,
            p_swap_start: f.swap ? f.swapStart : null, p_swap_end: f.swap ? f.swapEnd : null, p_reason: f.reason.trim() || null });
          if (error) return flash('err', errText(error));
          S.sheet = null;
          await refreshData();
          flash('ok', `Demande envoyée à ${o.display_name}.`);
        });
      },
    },
    h('fieldset', { class: 'picks cats-pick' }, h('legend', {}, 'Les enfants seraient'),
      [S.me.slot, o.slot].map((s) => pick('to', s, cap(chez(s)), f.to === s, { 'data-keep': `cc-to${s}`, onchange: () => { f.to = s; render(); } }))),
    h('div', { class: 'two-cols' }, date('start', 'Du'), date('end', 'Au')),
    h('label', { class: 'check-row one' }, h('input', { type: 'checkbox', name: 'swap', 'data-keep': 'cc-swap', checked: f.swap, onchange: (ev) => {
      f.swap = ev.target.checked;
      if (f.swap && !f.swapStart) { f.swapStart = addDays(f.start || todayLocal(), 7); f.swapEnd = addDays(f.swapStart, Math.max(1, f.end > f.start ? daysBetween(f.start, f.end) : 1)); }
      render();
    } }), 'Proposer un échange'),
    f.swap ? h('fieldset', { class: 'picks' }, h('legend', {}, `En échange, les enfants seraient ${chez(3 - f.to)}`),
      h('div', { class: 'two-cols' }, date('swapStart', 'Du'), date('swapEnd', 'Au'))) : null,
    field('Motif (facultatif)', h('textarea', { name: 'reason', 'data-keep': 'cc-reason', rows: 2, maxlength: 500, value: f.reason, oninput: (ev) => { f.reason = ev.target.value; } })),
    h('p', { class: 'callout custody-preview', role: 'status' }, check.error
      || `${soirs(check.n.main)} en plus ${chez(f.to)}${f.swap ? `, ${soirs(check.n.swap)} en échange ${chez(3 - f.to)}` : ''}.`),
    h('button', { class: 'btn primary', disabled: S.busy || !!check.error }, `Envoyer à ${o.display_name}`)));
}

// -- le rythme : modèles de départ, puis chaque jour se change d'un geste.
function newRhythm() {
  const cur = S.custody.rhythms[0];
  const f = { preset: cur ? 'custom' : 'alternate', first: S.me.slot, day: 4, time: cur ? cur.handover_time.slice(0, 5) : '18:00', from: addDays(mondayOf(todayLocal()), 7), reason: '' };
  f.pattern = cur ? cur.pattern : PRESETS.alternate(f.first, f.day);
  return f;
}
function rhythmForm() {
  const o = other();
  const f = S.custodyForm ||= newRhythm();
  const set = (patch) => { Object.assign(f, patch); if (f.preset !== 'custom') f.pattern = PRESETS[f.preset](f.first, f.day); render(); };
  const weeks = f.pattern.length / 7;
  const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
  return h('form', {
    class: 'stack',
    onsubmit: (ev) => {
      ev.preventDefault();
      busy(async () => {
        const { error } = await S.sb.rpc('propose_custody', { p_from: f.from, p_pattern: f.pattern, p_time: f.time, p_reason: f.reason.trim() || null });
        if (error) return flash('err', errText(error));
        S.custodyForm = null; S.openChart.delete('#custody');
        await refreshData();
        flash('ok', `Proposition envoyée à ${o.display_name}.`);
      });
    },
  },
  h('fieldset', { class: 'picks cats-pick' }, h('legend', {}, 'Quel rythme ?'),
    [['alternate', 'Une semaine sur deux'], ['weekend', 'Un week-end sur deux'], ['custom', 'Autre']].map(([k, label]) =>
      pick('preset', k, label, f.preset === k, { 'data-keep': `cy-${k}`, onchange: () => set({ preset: k }) }))),
  f.preset === 'custom' ? field('Le cycle se répète', h('select', { name: 'weeks', 'data-keep': 'cy-weeks', onchange: (ev) => { const n = Number(ev.target.value) * 7; set({ pattern: f.pattern.repeat(4).slice(0, n) }); } },
    [1, 2, 3, 4].map((n) => h('option', { value: n, selected: n === weeks }, n === 1 ? 'chaque semaine' : `toutes les ${n} semaines`))))
    : h('div', { class: 'two-cols' },
      field(f.preset === 'weekend' ? 'Le week-end est' : 'La première semaine est', h('select', { name: 'first', 'data-keep': 'cy-first', onchange: (ev) => set({ first: Number(ev.target.value) }) },
        [S.me.slot, o.slot].map((s) => h('option', { value: s, selected: s === f.first }, chez(s))))),
      f.preset === 'alternate' ? field('Jour du relais', h('select', { name: 'day', 'data-keep': 'cy-day', onchange: (ev) => set({ day: Number(ev.target.value) }) },
        DAYS.map((d, i) => h('option', { value: i, selected: i === f.day }, d)))) : null),
  h('div', {}, h('p', { class: 'lbl' }, 'Où les enfants passent la soirée et la nuit'),
    patternGrid(f.pattern, (k) => set({ preset: 'custom', pattern: f.pattern.slice(0, k) + (3 - Number(f.pattern[k])) + f.pattern.slice(k + 1) })),
    h('p', { class: 'hint' }, 'Touchez un jour pour changer de parent.')),
  h('div', { class: 'two-cols' },
    field('Heure du relais', h('input', { name: 'time', 'data-keep': 'cy-time', type: 'time', required: true, value: f.time, oninput: (ev) => { f.time = ev.target.value; } })),
    field('À partir du lundi', h('input', { name: 'from', 'data-keep': 'cy-from', type: 'date', required: true, min: mondayOf(todayLocal()), value: f.from,
      onchange: (ev) => { if (ev.target.value) { f.from = mondayOf(ev.target.value); render(); } } }))),
  field('Message (facultatif)', h('input', { name: 'reason', 'data-keep': 'cy-reason', maxlength: 500, value: f.reason, oninput: (ev) => { f.reason = ev.target.value; } })),
  h('p', { class: 'hint' }, `Le cycle part du ${longDay(f.from, true)}. ${o.display_name} devra accepter ; les jours d’avant ne changent pas.`),
  h('button', { class: 'btn primary', disabled: S.busy }, `Proposer à ${o.display_name}`));
}
function rhythmPanel() {
  const cur = rhythmAt(S.custody, todayLocal());
  const next = S.custody.rhythms.find((r) => r.start_on > todayLocal() && (!cur || r.answer.seq > cur.answer.seq));
  const waiting = S.custody.pending.some((r) => r.kind === 'rhythm');
  return h('section', { class: 'panel custody-rhythm' }, h('h2', {}, 'Rythme de garde'),
    cur ? custodyBody(cur) : null,
    next ? [h('p', {}, h('strong', {}, `À partir du ${longDay(next.start_on, true)} :`)), custodyBody(next)] : null,
    !cur && !next ? h('p', { class: 'muted' }, 'Indiquez chez qui sont les enfants, semaine après semaine. L’autre parent accepte, puis chacun peut demander des changements ponctuels.') : null,
    locked() ? null : isInviteePending() ? h('p', { class: 'muted small' }, `Ce sera possible quand ${other().display_name} aura rejoint l’espace.`)
      : waiting ? h('p', { class: 'muted small' }, 'Une proposition de rythme attend une réponse.')
      : S.custody.rhythms.length ? h('details', { ...keepOpen('#custody') }, h('summary', {}, 'Proposer un autre rythme'), rhythmForm()) : rhythmForm());
}
// -- vacances scolaires (migration 027) : une règle par sorte de vacances, décidée à deux comme le rythme.
const holidayName = (p) => (p.kind === 'ete' ? 'Été' : HOLIDAYS.find(([k]) => k === p.kind)[1]);
const vacances = (p) => ({ toussaint: 'Vacances de la Toussaint', noel: 'Vacances de Noël', hiver: 'Vacances d’hiver', printemps: 'Vacances de printemps', ete: 'Vacances d’été' })[p.kind];
const ZONES = { A: 'Zone A', B: 'Zone B', C: 'Zone C', Corse: 'Corse' };
const zonePeriods = (zone) => S.custody.periods.filter((p) => p.zone === zone);
const dayMonth = (ymd) => new Date(`${ymd}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
const holidayTitle = (p) => `${holidayName(p)} ${p.first_on.slice(0, 4)}`;
// Ce que la règle donne pour une période : « Chez vous, du ven. 12 févr. au sam. 20 févr. »
function holidayDates(rules, p) {
  const parts = holidayParts(rules, p);
  return parts ? parts.map((x) => h('span', { class: 'hol-part' }, h('span', { class: `cal-sw n${x.slot}`, 'aria-hidden': 'true' }),
    h('span', {}, h('strong', {}, cap(chez(x.slot))), `, du ${dayMonth(x.from)} au ${dayMonth(x.to)}`)))
    : h('span', { class: 'hol-part muted' }, 'Comme d’habitude, selon le rythme');
}
// Vacances par vacances : ce sont ces dates que l'autre parent accepte.
const holidayPreview = (rules, zone, from) => h('ul', { class: 'plain hol-list' }, zonePeriods(zone).filter((p) => p.back_on > from).slice(0, 5)
  .map((p) => h('li', {}, h('strong', {}, holidayTitle(p)), holidayDates(rules, p))));
// from : les vacances à montrer, à partir de ce jour ; rien : seulement sur demande.
function holidayBody(r, from = null) {
  const turns = r.holidays.split(' ').some((x) => x !== 'R');
  const rule = h('ul', { class: 'plain small' }, describeHolidays(r.holidays, chez).map(([name, text]) => h('li', {}, h('strong', {}, `${name} : `), text)));
  return [h('p', {}, `${ZONES[r.zone]}. ${turns ? 'Ce partage vaut chaque année, en inversant les rôles d’une année à l’autre.' : 'Le rythme habituel continue pendant les vacances.'}`),
    from ? holidayPreview(r.holidays, r.zone, from) : null,
    h('details', { ...keepOpen(`hol:${r.id}`) }, h('summary', {}, from ? 'La règle, année par année' : 'Voir le détail'), rule, from ? null : holidayPreview(r.holidays, r.zone, r.start_on)),
    r.reason ? h('p', { class: 'small' }, `« ${r.reason} »`) : null];
}
// Dans la base, une règle dit qui commence les années paires. À l'écran, on ne parle que de
// vraies dates : qui commence cette fois-ci. Le même calcul sert dans les deux sens.
const evenOdd = (slot, year) => (Number(year) % 2 === 0 ? Number(slot) : 3 - slot);
function holidayForm() {
  const o = other();
  const cur = S.custody.holidays[0];
  const today = todayLocal();
  const f = S.holidayForm ||= { zone: cur?.zone || '', rules: cur ? cur.holidays.split(' ') : null, from: '', reason: '', edit: '' };
  const periods = f.zone ? zonePeriods(f.zone).filter((p) => p.first_on >= today) : [];
  if (!periods.some((p) => p.first_on === f.from)) f.from = periods[0]?.first_on || '';
  const year = (f.from || today).slice(0, 4);
  if (f.from) f.rules ||= HOLIDAYS.map(() => `H${evenOdd(S.me.slot, year)}`);             // au départ : la moitié chacun
  const rules = f.rules || [];
  const set = (fn) => { f.rules = rules.map(fn); render(); };
  const firsts = new Set(rules.filter((r) => r !== 'R').map((r) => evenOdd(r[1], year)));
  const summer = rules[4]?.[0];
  // Les prochaines vacances de chaque sorte, dans l'ordre du calendrier ; à la fin, celles sans date connue.
  const list = HOLIDAYS.map(([kind, name], i) => ({ kind, name, i, p: periods.find((p) => p.kind === kind && p.first_on >= f.from) }))
    .sort((a, b) => (a.p?.first_on || '9').localeCompare(b.p?.first_on || '9'));
  const names = [[S.me.slot, 'Vous'], [o.slot, o.display_name]];
  const row = ({ kind, name, i, p }) => {
    const [mode, digit] = rules[i]; const y = p ? p.first_on.slice(0, 4) : year; const open = f.edit === kind;
    const title = p ? holidayTitle(p) : name;
    return h('li', {}, h('div', { class: 'hol-head' }, h('strong', {}, title),
      h('button', { type: 'button', class: 'link-btn', 'data-keep': `ho-e${kind}`, 'aria-expanded': String(open), 'aria-label': `${open ? 'Fermer' : 'Changer'} : ${title}`, onclick: () => { f.edit = open ? '' : kind; render(); } }, open ? 'Fermer' : 'Changer')),
    p ? holidayDates(rules.join(' '), p) : h('span', { class: 'hol-part muted' }, `Dates pas encore connues. ${cap(describeHolidays(rules.join(' '), chez)[i][1])}.`),
    open ? h('div', { class: 'hol-edit' },
      h('fieldset', { class: 'picks' }, h('legend', {}, 'Partage'), h('div', { class: 'chips-row' },
        [['H', 'La moitié chacun'], ...(kind === 'ete' ? [['Q', 'Par quinzaine']] : []), ['W', 'En entier chez l’un'], ['R', 'Comme d’habitude']].map(([v, label]) =>
          pick(`mode-${kind}`, v, label, mode === v, { 'data-keep': `ho-m${kind}${v}`, onchange: () => set((r, k) => (k !== i ? r : v === 'R' ? 'R' : `${v}${digit || evenOdd([...firsts][0] || S.me.slot, year)}`)) })))),
      mode === 'R' ? null : h('fieldset', { class: 'picks' }, h('legend', {}, mode === 'W' ? `En ${y}, chez qui ?` : `En ${y}, qui commence ?`), h('div', { class: 'chips-row' },
        names.map(([slot, label]) => pick(`first-${kind}`, slot, mode === 'W' ? cap(chez(slot)) : label, evenOdd(digit, y) === slot, { 'data-keep': `ho-f${kind}${slot}`, onchange: () => set((r, k) => (k === i ? `${mode}${evenOdd(slot, y)}` : r)) }))))) : null);
  };
  return h('form', {
    class: 'stack',
    onsubmit: (ev) => {
      ev.preventDefault();
      busy(async () => {
        const { error } = await S.sb.rpc('propose_holidays', { p_zone: f.zone, p_from: f.from, p_rules: f.rules.join(' '), p_reason: f.reason.trim() || null });
        if (error) return flash('err', errText(error));
        S.holidayForm = null; S.openChart.delete('#holidays'); S.openChart.delete('#holidays-more');
        await refreshData();
        flash('ok', `Proposition envoyée à ${o.display_name}.`);
      });
    },
  },
  field('Zone de l’école', h('select', { name: 'zone', 'data-keep': 'ho-zone', required: true, onchange: (ev) => { f.zone = ev.target.value; render(); } },
    f.zone ? null : h('option', { value: '', selected: true }, 'Choisir…'), Object.entries(ZONES).map(([k, label]) => h('option', { value: k, selected: k === f.zone }, label))),
  f.zone ? null : 'A : Besançon, Bordeaux, Clermont-Ferrand, Dijon, Grenoble, Limoges, Lyon, Poitiers. C : Créteil, Montpellier, Paris, Toulouse, Versailles. B : les autres académies de métropole.'),
  !f.zone ? null : !f.from ? h('p', { class: 'warn' }, 'Les prochaines dates officielles de cette zone ne sont pas encore connues.') : [
    h('fieldset', { class: 'picks' }, h('legend', {}, `En ${year}, qui commence les vacances ?`), h('div', { class: 'chips-row' },
      names.map(([slot, label]) => pick('first', slot, label, firsts.size === 1 && firsts.has(slot), { 'data-keep': `ho-first${slot}`, onchange: () => set((r) => (r === 'R' ? r : `${r[0]}${evenOdd(slot, year)}`)) }))),
    h('p', { class: 'hint' }, `La première partie chez l’un, la suite chez l’autre. En ${Number(year) + 1}, ce sera l’inverse, et ainsi de suite.`)),
    h('fieldset', { class: 'picks' }, h('legend', {}, 'L’été'), h('div', { class: 'chips-row' },
      [['H', 'La moitié chacun'], ['Q', 'Par quinzaine']].map(([v, label]) => pick('summer', v, label, summer === v, { 'data-keep': `ho-summer${v}`,
        onchange: () => set((r, k) => (k === 4 ? `${v}${r[1] || evenOdd([...firsts][0] || S.me.slot, year)}` : r)) })))),
    h('div', {}, h('p', { class: 'lbl' }, 'Ce que ça donne'), h('ul', { class: 'plain hol-list' }, list.map(row)),
      h('p', { class: 'hint' }, 'Du dernier jour de classe à la veille de la reprise, à l’heure habituelle du relais.')),
    h('details', { ...keepOpen('#holidays-more') }, h('summary', {}, 'Commencer plus tard, ajouter un message'), h('div', { class: 'stack' },
      field('À partir des vacances', h('select', { name: 'from', 'data-keep': 'ho-from', onchange: (ev) => { f.from = ev.target.value; render(); } },
        periods.map((p) => h('option', { value: p.first_on, selected: p.first_on === f.from }, `${holidayTitle(p)} (${dayMonth(p.first_on)})`)))),
      field('Message (facultatif)', h('input', { name: 'reason', 'data-keep': 'ho-reason', maxlength: 500, value: f.reason, oninput: (ev) => { f.reason = ev.target.value; } })))),
    h('button', { class: 'btn primary', disabled: S.busy }, `Proposer à ${o.display_name}`)]);
}
function holidaysPanel() {
  const c = S.custody;
  if (!c.periods.length) return null;                                  // migration 027 pas passée
  const cur = holidayRuleAt(c, todayLocal());
  const next = c.holidays.find((r) => r.start_on > todayLocal() && (!cur || r.answer.seq > cur.answer.seq));
  const zone = (next || cur)?.zone;
  const until = zone && zonePeriods(zone).at(-1);
  return h('section', { class: 'panel custody-holidays' }, h('h2', {}, 'Vacances scolaires'),
    cur ? holidayBody(cur, next ? null : todayLocal()) : null,
    next ? [h('p', {}, h('strong', {}, `À partir du ${longDay(next.start_on, true)} :`)), holidayBody(next, next.start_on)] : null,
    !cur && !next ? h('p', { class: 'muted small' }, 'Pour l’instant, le rythme habituel continue pendant les vacances. Convenez d’un partage une fois : il vaut ensuite chaque année.') : null,
    until ? h('p', { class: 'hint' }, `Dates officielles connues jusqu’aux vacances ${{ toussaint: 'de la Toussaint', noel: 'de Noël', hiver: 'd’hiver', printemps: 'de printemps', ete: 'd’été' }[until.kind]} ${until.first_on.slice(0, 4)}. Ensuite, le rythme habituel s’applique tant que les suivantes ne sont pas ajoutées.`) : null,
    locked() ? null : c.pending.some((r) => r.kind === 'holidays') ? h('p', { class: 'muted small' }, 'Une proposition attend une réponse.')
      : h('details', { ...keepOpen('#holidays') }, h('summary', {}, cur || next ? 'Proposer un autre partage' : 'Partager les vacances'), holidayForm()));
}
// Repères du mois : jours fériés, et vacances de la zone convenue.
const ferie = (d) => publicHolidays(Number(d.slice(0, 4))).get(d);
function schoolBreak(d) {
  const zone = (holidayRuleAt(S.custody, d) || S.custody.holidays[0])?.zone;
  return zone ? zonePeriods(zone).find((p) => d > p.first_on && d < p.back_on) : null;
}
function monthNotes(month) {
  const days = monthWeeks(month).flat().filter((d) => d.slice(0, 7) === month.slice(0, 7));
  const breaks = [...new Set(days.map(schoolBreak).filter(Boolean))];
  const notes = [...breaks.map((p) => `${vacances(p)} : du ${shortDay(p.first_on)} après la classe, reprise le ${shortDay(p.back_on)}`),
    ...days.filter(ferie).map((d) => `${shortDay(d)} : ${ferie(d)}, férié`)];
  return notes.length ? h('ul', { class: 'plain cal-notes small' }, notes.map((t) => h('li', {}, t))) : null;
}

const CUSTODY_STATUS = { pending: ['wait', 'clock', 'En attente'], accepted: ['ok', 'check', 'Acceptée'], refused: ['bad', 'cross', 'Refusée'], withdrawn: ['', 'undo', 'Retirée'] };
function custodyHistory() {
  const list = S.custody.list.filter((r) => r.answer);
  if (!list.length) return null;
  return h('section', { class: 'panel custody-history' }, h('h2', {}, 'Demandes passées'),
    h('ul', { class: 'plain' }, list.slice(0, S.custodyAll ? undefined : 10).map((r) => {
      const [cls, ic, text] = CUSTODY_STATUS[r.status];
      return h('li', {}, h('details', { ...keepOpen(`custody:${r.id}`) },
        h('summary', {}, h('span', {}, custodyTitle(r)), h('span', { class: `chip ${cls}` }, icon(ic, 13), text)),
        custodyBody(r),
        h('p', { class: 'muted small' }, `Demandée par ${whoIs(r.author)} le ${fmtStamp(r.created_at)}. ${text} par ${whoIs(r.answer.author)} le ${fmtStamp(r.answer.created_at)}${r.answer.comment ? ` : « ${r.answer.comment} »` : '.'}`)));
    })),
    list.length > 10 && !S.custodyAll ? btn(`Voir les ${list.length}`, () => { S.custodyAll = true; render(); }, 'btn') : null);
}
const whoIs = (id) => (id === S.user.id ? 'vous' : nameOf(id));
function viewCustody() {
  if (!custodyOn()) { S.tab = 'home'; return viewHome(); }
  const started = S.custody.rhythms.length > 0;
  const waiting = locked() ? [] : S.custody.pending;
  return h('div', { class: 'stack custody' },
    h('div', { class: 'page-head' }, h('h1', { class: 'page-title' }, 'Agenda de garde')),
    locked() ? h('p', { class: 'muted small' }, lockedText()) : null,
    waiting.map(custodyCallout),
    started ? h('div', { class: 'custody-cols' },
      h('div', { class: 'stack' }, h('section', { class: 'panel' }, custodyNow()), custodyMonth()),
      h('div', { class: 'stack' }, rhythmPanel(), holidaysPanel(), linksPanel(), custodyHistory())) : [rhythmPanel(), custodyHistory()]);
}

// -- l'agenda dans un calendrier (migration 026) : un lien d'abonnement par personne, en lecture seule.
const linkUrl = (token) => `${SUPABASE_URL.replace(/\/$/, '')}/functions/v1/agenda/${token}.ics`;
function linksPanel() {
  if (!S.custodyLinks) return null;
  return h('section', { class: 'panel custody-links' }, h('h2', {}, 'Dans votre calendrier'),
    h('p', { class: 'muted small' }, 'Suivez l’agenda depuis le calendrier de votre téléphone, ou partagez-le en lecture seule avec un proche ou une nounou. Il se met à jour tout seul.'),
    S.custodyLinks.length ? h('ul', { class: 'plain' }, S.custodyLinks.map((l) => h('li', {},
      // Le lien de l'autre parent : on sait qu'il existe, pas pour qui (migration 029).
      l.author !== S.user.id ? h('p', { class: 'muted small' }, `Un lien créé par ${nameOf(l.author)} le ${fmtStamp(l.created_at)}.`) : h('div', {}, h('strong', {}, l.label),
        h('p', { class: 'muted small' }, `Créé le ${fmtStamp(l.created_at)}. ${l.last_used_at ? `Dernière lecture le ${fmtStamp(l.last_used_at)}.` : 'Pas encore utilisé.'}`)),
      l.author === S.user.id ? h('div', { class: 'link-acts' }, l.token ? h('button', { type: 'button', class: 'btn', 'aria-label': `Afficher le lien « ${l.label} »`, onclick: () => { S.sheet = { type: 'custody-link', label: l.label, url: linkUrl(l.token) }; render(); } }, 'Afficher') : null, h('button', { type: 'button', class: 'btn', disabled: S.busy, 'aria-label': `Couper le lien « ${l.label} »`, onclick: () => {
        if (!confirm(`Couper le lien « ${l.label} » ? Les calendriers qui l’utilisent ne seront plus mis à jour.`)) return;
        busy(async () => {
          const { error } = await S.sb.rpc('revoke_custody_link', { p_link: l.id });
          await refreshData();
          if (error) return flash('err', errText(error));
          flash('ok', 'Lien coupé.');
        });
      } }, 'Couper')) : null))) : null,
    locked() ? null : btn('Créer un lien', () => { S.sheet = { type: 'custody-link', label: '', url: null }; render(); }, 'btn'));
}
function custodyLinkSheet() {
  const f = S.sheet;
  if (!f.url) {
    return sheetWrap(h('h2', {}, 'Créer un lien vers l’agenda'),
      h('p', {}, `Toute personne qui a ce lien voit les jours de garde et vos deux prénoms, sans se connecter. Elle ne voit ni les demandes, ni leurs motifs, ni les dépenses, et ne peut rien modifier. ${other().display_name} verra que ce lien existe, mais pas son nom.`),
      h('form', { class: 'stack', onsubmit: (ev) => {
        ev.preventDefault();
        busy(async () => {
          const { data, error } = await S.sb.rpc('create_custody_link', { p_label: f.label });
          if (error) return flash('err', errText(error));
          f.url = linkUrl(data);
          await refreshData();
        });
      } },
      field('Pour qui ?', h('input', { name: 'label', 'data-keep': 'cl-label', required: true, maxlength: 40, autofocus: true, value: f.label, placeholder: 'Mon téléphone, Mamie…', oninput: (ev) => { f.label = ev.target.value; } }),
        'Un lien par personne : vous pourrez couper l’un sans toucher aux autres.'),
      h('button', { class: 'btn primary', disabled: S.busy }, 'Créer le lien')));
  }
  // Un calendrier abonné n'a qu'une couleur : deux calendriers pour en voir deux (migration 028).
  const cals = f.single ? [{ name: 'Garde des enfants', url: f.url }]
    : [S.me, other()].map((m) => ({ slot: m.slot, name: `Garde · chez ${m.display_name}`, url: f.url.replace(/\.ics$/, `-${m.slot}.ics`) }));
  const webcal = (url) => url.replace(/^https:/, 'webcal:');
  return sheetWrap(h('h2', {}, `Lien pour « ${f.label.trim()} »`),
    // Avant la migration 029, la base ne garde pas le lien.
    S.custodyLinks?.some((l) => l.token && linkUrl(l.token) === f.url) ? null : h('p', { class: 'warn' }, 'Copiez-le ou ajoutez-le maintenant : il ne sera plus affiché.'),
    h('div', { class: 'seg', role: 'group', 'aria-label': 'Nombre de calendriers' }, [[false, 'Deux couleurs'], [true, 'Un seul calendrier']].map(([k, label]) =>
      h('button', { type: 'button', class: !!f.single === k ? 'on' : '', 'aria-pressed': String(!!f.single === k), onclick: () => { f.single = k; render(); } }, label))),
    f.single ? null : h('p', { class: 'muted small' }, 'Un calendrier abonné n’a qu’une couleur : ajoutez les deux.'),
    cals.map((c) => h('section', { class: 'link-cal' },
      h('h3', {}, c.slot ? h('span', { class: `cal-sw n${c.slot}` }) : null, c.name),
      h('p', { class: 'link-box' }, c.url),
      h('div', { class: 'stack' },
        h('a', { class: 'btn primary', href: webcal(c.url), 'aria-label': `Ajouter « ${c.name} » à ce calendrier (iPhone, Mac)` }, 'Ajouter à ce calendrier (iPhone, Mac)'),
        h('a', { class: 'btn', href: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(webcal(c.url))}`, target: '_blank', rel: 'noopener noreferrer', 'aria-label': `Ajouter « ${c.name} » à Google Agenda` }, 'Ajouter à Google Agenda'),
        copyBtn(c.url, 'Copier le lien')))),
    navigator.share ? btn(f.single ? 'Envoyer le lien' : 'Envoyer les deux liens', async () => { try { await navigator.share({ text: `L’agenda de garde des enfants, à ajouter comme abonnement dans votre calendrier :\n${cals.map((c) => (f.single ? c.url : `${c.name} : ${c.url}`)).join('\n')}` }); } catch { /* partage annulé */ } }) : null,
    f.single ? null : h('p', { class: 'hint' }, 'Si les couleurs ne sont pas celles de l’application, changez-les dans les réglages de votre calendrier. Couper ce lien coupe les deux calendriers.'),
    h('p', { class: 'hint' }, 'Google Agenda : à faire depuis un ordinateur ; le calendrier apparaît ensuite sur le téléphone. Dans une autre application, cherchez « S’abonner à un calendrier » ou « Ajouter à partir de l’URL », et non « Importer ».'),
    h('p', { class: 'hint' }, 'C’est votre calendrier qui décide quand il se met à jour : quelques heures en général, parfois plus d’un jour avec Google. Pour un changement de dernière minute, fiez-vous à l’application.'));
}
// Réglages → Nos règles : un rappel, et le chemin vers l'agenda.
function custodyPanel() {
  if (!custodyOn()) return null;
  const cur = rhythmAt(S.custody, todayLocal()) || S.custody.rhythms[0];
  return h('section', { class: 'panel' }, h('h2', {}, 'Agenda de garde'),
    cur ? custodyBody(cur) : h('p', { class: 'muted small' }, 'Chez qui sont les enfants, et quand. Vous fixez le rythme à deux, puis chaque changement se demande, s’accepte ou se refuse, et reste dans l’historique.'),
    btn(cur ? 'Voir l’agenda' : 'Définir le rythme de garde', () => goTab('custody'), 'btn'));
}
const custodyDoc = () => custodyDocument(S.custody, { householdName: S.household?.name, members: S.members, nameOf, me: S.me, today: todayLocal() });

// -- partage convenu par catégorie (migration 014) : prérempli à la saisie, jamais imposé
const sharesNow = () => shareRuleAt(S.shareRules)?.shares || {};
const myAgreedShare = (cat) => agreedShare(sharesNow(), cat, S.me.slot);
const sharesProposal = () => (S.household?.shares_proposed_by ? { by: S.household.shares_proposed_by, shares: S.household.shares_proposed } : null);
// Part convenue au moment où la dépense a été notée.
const agreedAt = (it, slot) => agreedShare(shareRuleAt(S.shareRules, it.created_at)?.shares, it.category, slot);
// Une dépense à valider dont le partage s'écarte de ce qui était convenu : on le dit à celui qui valide.
function unusualShare(it) {
  if (it.kind !== 'expense' || it.status !== 'pending' || it.agreement_id || !it.created_at || !shareRuleAt(S.shareRules, it.created_at)) return null;
  const mine = isMine(it) ? it.author_share_pct : 100 - it.author_share_pct;
  const agreed = agreedAt(it, S.me.slot);
  return mine === agreed ? null : `Votre part est de ${mine}\u00a0%, au lieu des ${agreed}\u00a0% convenus pour «\u00a0${it.category}\u00a0»`;
}
const shareText = (shares, cat) => { const n = agreedShare(shares, cat, S.me.slot); return n === 50 ? 'moitié-moitié' : `vous ${n}\u00a0%, ${other().display_name} ${100 - n}\u00a0%`; };
const shareCats = (...maps) => [...new Set([...CATEGORIES, ...maps.flatMap((m) => Object.keys(m))])];
// Ce que la proposition change, catégorie par catégorie.
function sharesDiff(shares) {
  const now = sharesNow();
  return h('ul', { class: 'plain shares-list' }, shareCats(now, shares).filter((c) => agreedShare(shares, c, 1) !== agreedShare(now, c, 1)).map((c) => h('li', {},
    h('strong', {}, c), ` : ${shareText(shares, c)} `, h('span', { class: 'muted small' }, `(aujourd’hui : ${shareText(now, c)})`))));
}
function answerShares(accept) {
  const p = sharesProposal();
  busy(async () => {
    const { error } = await S.sb.rpc('answer_shares', { p_accept: accept, p_shares: p?.shares ?? null });
    await refreshData();
    if (error) return flash('err', errText(error));
    flash('ok', accept ? 'Partage enregistré. Il sera proposé pour les prochaines dépenses.' : p?.by === S.user.id ? 'Proposition retirée.' : 'Proposition refusée.');
  });
}
function sharesProposalCard() {
  const p = sharesProposal();
  return h('section', { class: 'callout shares-callout' },
    h('p', {}, h('strong', {}, `${nameOf(p.by)} propose un partage par catégorie\u00a0:`)), sharesDiff(p.shares),
    h('p', { class: 'muted small' }, 'Il sera prérempli pour les prochaines dépenses. Celles déjà notées ne changent pas, et vous validerez toujours chaque dépense.'),
    h('div', { class: 'row' }, btn('Accepter', () => answerShares(true), 'ok'), btn('Refuser', () => answerShares(false), 'btn')));
}
function sharesPanel() {
  if (!S.sharesAvailable) return null;
  const o = other();
  const p = sharesProposal();
  const now = sharesNow();
  const special = shareCats(now).filter((c) => agreedShare(now, c, 1) !== 50);
  const f = S.sharesForm ||= {};              // parts modifiées, vues de la personne connectée
  const mine = (c) => f[c] ?? String(agreedShare(now, c, S.me.slot));
  const rest = (c) => { const n = Number(mine(c)); return mine(c).trim() !== '' && Number.isInteger(n) && n >= 0 && n <= 100 ? `${o.display_name} : ${100 - n}\u00a0%` : 'entre 0 et 100'; };
  const past = [...S.shareRules].sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  return h('section', { class: 'panel shares-panel' }, h('h2', {}, 'Partage par catégorie'),
    special.length ? h('ul', { class: 'plain shares-list' }, special.map((c) => h('li', {}, h('strong', {}, c), ` : ${shareText(now, c)}`)),
      h('li', { class: 'muted' }, 'Les autres : moitié-moitié'))
      : h('p', {}, h('strong', {}, 'Toutes les dépenses sont partagées moitié-moitié par défaut.')),
    h('p', { class: 'muted small' }, 'Ce partage est prérempli quand l’un de vous note une dépense. On peut toujours en choisir un autre\u00a0: l’application le signale alors à celui qui valide.'),
    isInviteePending() ? h('p', { class: 'muted small' }, `Ce sera possible quand ${o.display_name} aura rejoint l’espace.`)
    : p ? h('div', { class: 'callout' },
      h('p', {}, p.by === S.user.id ? `Vous avez proposé ce partage. En attente de la réponse ${deName(o.display_name)}.` : `${nameOf(p.by)} propose ce partage :`), sharesDiff(p.shares),
      p.by === S.user.id ? btn('Retirer ma proposition', () => answerShares(false), 'btn')
        : h('div', { class: 'row' }, btn('Accepter', () => answerShares(true), 'ok'), btn('Refuser', () => answerShares(false), 'btn')))
    : h('details', { ...keepOpen('#shares') }, h('summary', {}, 'Proposer un autre partage'),
      h('form', {
        class: 'stack',
        onsubmit: (ev) => {
          ev.preventDefault();
          const shares = {};
          for (const c of shareCats(now)) {
            const n = Number(mine(c));
            if (n !== 50) shares[c] = S.me.slot === 2 ? 100 - n : n;
          }
          busy(async () => {
            const { error } = await S.sb.rpc('propose_shares', { p_shares: shares });
            if (error) return flash('err', errText(error));
            S.sharesForm = null;
            await refreshData();
            S.openChart.delete('#shares');
            flash('ok', `Proposition envoyée à ${o.display_name}.`);
          });
        },
      },
      h('p', { class: 'lbl' }, 'Votre part, en %'),
      shareCats(now).map((c, i) => {
        const out = h('span', { class: 'muted small' }, rest(c));
        return h('div', { class: 'share-line' }, h('label', { for: `share-${i}` }, c),
          h('input', { id: `share-${i}`, name: `share-${i}`, 'data-keep': `share:${c}`, type: 'number', min: 0, max: 100, step: 1, required: true, inputmode: 'numeric', value: mine(c),
            oninput: (ev) => { f[c] = ev.target.value; out.textContent = rest(c); } }), out);
      }),
      h('p', { class: 'hint' }, `${o.display_name} devra accepter. Les dépenses déjà notées ne changent pas.`),
      h('button', { class: 'btn', disabled: S.busy }, `Proposer à ${o.display_name}`))),
    past.length ? h('details', {}, h('summary', {}, `Accords passés (${past.length})`), h('ul', { class: 'plain small' }, past.map((r) => {
      const list = shareCats(r.shares).filter((c) => agreedShare(r.shares, c, 1) !== 50);
      return h('li', {}, `Accepté par ${nameOf(r.accepted_by)} le ${fmtStamp(r.created_at)} : ${list.length ? list.map((c) => `${c} (${shareText(r.shares, c)})`).join(', ') : 'moitié-moitié partout'}`);
    }))) : null);
}

// Résumé du mois : combien a été dépensé, et par qui (les contestées sont exclues).
function monthSummary(items = S.view.items, child = '') {
  const data = spendByCategory(items, periodRange('month'));
  const o = other();
  const mine = data.bySlot[S.me.slot] || 0;
  const theirs = data.bySlot[o.slot] || 0;
  const month = new Date().toLocaleDateString('fr-FR', { month: 'long' });
  const who = (m, cents, cls) => h('span', { class: `ms-who ${cls}` }, avatar(m, 'xs'), `${m.user_id === S.user.id ? 'Vous' : m.display_name} ${formatEuros(cents)}`);
  const node = h('section', { class: 'panel month' },
    h('div', { class: 'ms-head' },
      h('span', { class: 'ms-label' }, `${month.charAt(0).toUpperCase()}${month.slice(1)} · dépensé${child}`),
      h('span', { class: 'ms-total' }, formatEuros(data.total))),
    data.total ? [
      h('div', { class: 'ms-bar', 'aria-hidden': 'true' },
        mine ? h('span', { class: `seg-bar c${S.me.slot}`, 'data-w': (mine / data.total) * 100 }) : null,
        theirs ? h('span', { class: `seg-bar c${o.slot}`, 'data-w': (theirs / data.total) * 100 }) : null),
      h('div', { class: 'ms-legend' }, who(S.me, mine, 'me'), who(o, theirs, 'them')),
    ] : h('p', { class: 'muted small' }, 'Aucune dépense ce mois-ci.'),
    items.some((i) => i.kind === 'expense')
      ? h('button', { type: 'button', class: 'btn link ms-link', onclick: () => openJournal(true) }, 'Voir le bilan')
      : null);
  // Largeurs posées via CSSOM (la CSP interdit les attributs style="…").
  node.querySelectorAll('.seg-bar').forEach((el) => { el.style.width = `${el.dataset.w}%`; });
  return node;
}

const monthLabel = (ymd) => {
  const [y, m] = String(ymd).split('-').map(Number);
  const s = new Date(y, m - 1, 1).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
};

// Recherche : seuls les résultats sont redessinés pendant la frappe. Remplacer le
// champ lui-même casserait la saisie des accents et les claviers Android.
function viewJournal() {
  if (S.bilan) return viewBilan();
  const results = h('div', { class: 'stack' });
  const filters = h('div', { class: 'j-filters' });
  const wide = isWide();
  const update = () => {
    const d = journalData();
    if (wide) filters.replaceChildren(...[childFilter(d), categoryFilter(d), statusFilter(d)].filter(Boolean));
    results.replaceChildren(...(wide ? journalTable(d) : journalResults(d)));
  };
  update();
  const search = S.view.items.length || S.view.voided.length ? h('input', { type: 'search', name: 'search', class: 'search', maxlength: 100, autocomplete: 'off', enterkeyhint: 'search',
    placeholder: 'Rechercher : cantine, 72,80…', 'aria-label': 'Rechercher dans les dépenses', value: searchText(), 'data-keep': 'search',
    oninput: (ev) => { S.compose.search = ev.target.value; update(); },
    onkeydown: (ev) => { if (ev.key === 'Enter') ev.target.blur(); } }) : null;          // referme le clavier du téléphone
  const some = S.view.items.some((i) => i.kind === 'expense');
  if (!wide) return h('div', { class: 'stack' }, some ? journalSwitch() : null, search, results);
  return h('div', { class: 'stack' },
    h('div', { class: 'page-head' }, h('h1', { class: 'page-title' }, 'Dépenses'), some ? journalSwitch() : null, h('p', { class: 'page-net' }, netSentence(S.view.confirmedNet))),
    h('div', { class: 'j-bar' }, search, filters), results);
}
const searchText = () => S.compose.search || '';
const clearSearch = () => { S.compose.search = ''; };
// À qui de jouer : ce que l'autre a saisi se valide, ce qu'il a refusé se corrige ; et l'inverse.
const onMe = (i) => (i.status === 'pending' ? !isMine(i) : i.status === 'contested' && isMine(i));
const onOther = (i) => (i.status === 'pending' ? isMine(i) : i.status === 'contested' && !isMine(i));
// Ce qui est affiché dans Dépenses, une fois appliqués la recherche et les filtres.
function journalData() {
  const v = S.view;
  const q = searchText().trim();
  const f = S.filter;
  // Filtre par enfant : il vaut pour toute la page (résumé, liste, graphique).
  const kids = allChildren();
  const noChild = v.items.some((i) => isShared(i) && !i.children?.length);
  const child = kids.length > 1 && (kids.includes(S.child) || (S.child === NO_CHILD && noChild)) ? S.child : '';
  const childSuffix = !child ? '' : child === NO_CHILD ? ' · enfant non précisé' : ` · ${child}`;
  const forKid = forChild(v.items, child);
  // Filtre par catégorie : version large seulement (ailleurs, la recherche trouve aussi les catégories).
  const cats = CATEGORIES.filter((c) => v.items.some((i) => isShared(i) && i.category === c));
  const cat = isWide() && cats.includes(S.fcat) ? S.fcat : '';
  const inCat = (l) => (cat ? l.filter((i) => isShared(i) && i.category === cat) : l);
  const items = searchItems(inCat(forKid), q, nameOf);
  const voided = searchItems(inCat(forChild(v.voided, child)), q, nameOf);
  const filters = {
    all: () => true,
    todo: onMe,
    waiting: onOther,
    mine: (i) => isMine(i),
  };
  const list = items.filter(filters[f] || filters.all);
  // Regroupement par mois (les écritures sont déjà triées de la plus récente à la plus ancienne).
  const groups = [];
  for (const it of list) {
    const key = String(it.spent_on).slice(0, 7);
    if (groups.at(-1)?.key !== key) groups.push({ key, label: monthLabel(it.spent_on), items: [] });
    groups.at(-1).items.push(it);
  }
  return { q, f, kids, noChild, child, childSuffix, forKid, cats, cat, items, voided, list, groups, todoCount: items.filter(onMe).length, waitingCount: items.filter(onOther).length };
}
function childFilter({ kids, child, noChild }) {
  return kids.length > 1 ? h('label', { class: 'field cat-filter child-filter' }, h('span', { class: 'lbl' }, 'Enfant'),
    h('select', { name: 'child', 'data-keep': 'child', onchange: (ev) => { S.child = ev.target.value; LS.set('child', S.child); render(); } },
      h('option', { value: '', selected: !child }, 'Tous'),
      kids.map((k) => h('option', { value: k, selected: child === k }, k)),
      noChild ? h('option', { value: NO_CHILD, selected: child === NO_CHILD }, 'Non précisé') : null)) : null;
}
function categoryFilter({ cats, cat }) {
  return cats.length > 1 ? h('label', { class: 'field cat-filter' }, h('span', { class: 'lbl' }, 'Catégorie'),
    h('select', { name: 'fcat', 'data-keep': 'fcat', onchange: (ev) => { S.fcat = ev.target.value; render(); } },
      h('option', { value: '', selected: !cat }, 'Toutes'),
      cats.map((c) => h('option', { value: c, selected: cat === c }, c)))) : null;
}
function statusFilter({ f, todoCount, waitingCount }) {
  return h('div', { class: 'seg status-seg', role: 'group', 'aria-label': 'Afficher' },
    [['all', 'Tout'], ['todo', `À traiter${todoCount ? ` (${todoCount})` : ''}`], ['waiting', `En attente${waitingCount ? ` (${waitingCount})` : ''}`], ['mine', 'Les miennes']].map(([k, label]) =>
      h('button', { type: 'button', class: f === k ? 'on' : '', 'aria-pressed': String(f === k), onclick: () => { S.filter = k; render(); } }, label)));
}
const childHint = ({ child }) => (child && child !== NO_CHILD ? h('p', { class: 'hint' }, 'Une dépense pour plusieurs enfants est comptée en entier pour chacun.') : null);
const searchSummary = ({ q, list }) => h('p', { class: 'search-sum', role: 'status' }, list.length ? `${countLabel(list)} · dépensé ${formatEuros(spendByCategory(list).total)}` : q ? `Aucun résultat pour « ${q} ».` : 'Aucun résultat.');
function voidedList({ voided, q }) {
  return voided.length ? h('details', { open: !!q }, h('summary', {}, `Annulées (${voided.length})`),
    h('ul', { class: 'list' }, voided.map((it) => h('li', { class: 'item voided' },
      h('div', { class: 'item-main' }, h('span', { class: 'item-title' }, it.kind === 'settlement' ? 'Remboursement' : it.kind === 'pension' ? itemTitle(it) : it.description),
        h('span', { class: 'item-sub' }, `${fmtDay(it.spent_on)} · annulée par ${nameOf(it.author)} le ${fmtStamp(it.voided_at)}${it.voided_note ? ` : ${it.voided_note}` : ''}`)),
      h('span', { class: 'amount' }, formatEuros(it.amount_cents)))))) : null;
}
function journalEmpty({ q, f, child, cat }) {
  if (q) return f !== 'all' || child || cat ? h('p', { class: 'muted' }, 'Essayez avec « Tout »' + (child ? ' et tous les enfants' : '') + (cat ? `${child ? ',' : ''} et toutes les catégories` : '') + '.') : null;
  return h('p', { class: 'muted' }, f === 'todo' ? 'Vous n’avez rien à traiter.' : f === 'waiting' ? `Vous n’attendez rien ${deName(other().display_name)}.` : child || cat ? 'Il n’y a rien pour ce choix.' : 'Il n’y a rien pour l’instant. Appuyez sur + pour ajouter une dépense.');
}
function journalResults(d) {
  const { q, items, groups, childSuffix } = d;
  return [
    childFilter(d),
    childHint(d),
    // Pendant une recherche : le nombre de résultats et leur total, à la place du résumé du mois.
    q ? searchSummary(d) : monthSummary(items, childSuffix),
    statusFilter(d),
    groups.length ? groups.map((g) => h('section', { class: 'month-group' },
      h('h2', { class: 'month-head' }, h('span', {}, g.label), h('span', {}, countLabel(g.items))),
      h('ul', { class: 'list' }, g.items.map(itemRow)))) : journalEmpty(d),
    voidedList(d),
  ].flat().filter(Boolean);
}
// Version large : un tableau, un groupe de lignes par mois. Le résumé du mois et le graphique
// sont sur l'accueil, et dans le volet quand aucune fiche n'est ouverte.
const fmtDayShort = (ymd) => { const [y, m, d] = String(ymd).split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }); };
function journalTable(d) {
  const kidsCol = showChildren();
  const cols = [['Date', ''], ['Dépense', ''], ['Catégorie', ''], kidsCol ? ['Enfants', 'c-more'] : null, ['Montant', 'num'], ['Votre part', 'num c-more'], ['Statut', '']].filter(Boolean);
  const row = (it) => {
    const open = S.sheet?.id === it.id && paneTab(S.sheet) === 'journal';
    const talks = (S.tview?.byEntry.get(it.id) || []).filter((t) => t.status === 'open').length;
    const sub = [isTransfer(it) && it.kind === 'settlement' ? it.description : null, it.refundedCents ? `remboursé ${formatEuros(it.refundedCents)}` : null,
      talks ? `${talks} question${talks > 1 ? 's' : ''} en cours` : null].filter(Boolean).join(' · ');
    const owed = Math.abs(otherOwesCents(it));
    const cat = it.kind === 'settlement' ? 'Remboursement' : it.kind === 'pension' ? 'Pension'
      : it.kind === 'income' ? `${it.refund_of ? 'Remboursement reçu' : 'Revenu'} · ${it.category}` : it.category;
    // Toute la ligne se clique ; au clavier, c'est le bouton du titre (son clic remonte à la ligne).
    return h('tr', { class: `${it.status}${open ? ' on' : ''}`, onclick: () => { S.sheet = { type: 'detail', id: it.id }; render(); } },
      h('td', { class: 'c-date' }, fmtDayShort(it.spent_on)),
      h('th', { scope: 'row' }, h('button', { type: 'button', class: 'row-btn', 'data-keep': `row:${it.id}`, 'aria-current': open ? 'true' : null },
        avatar(memberOf(it.author), `row-av${isTransfer(it) ? ' transfer' : ''}`), h('span', { class: 'visually-hidden' }, `${whoLabel(it)} : `),
        h('span', { class: 'item-main' }, h('span', { class: 'item-title' }, itemTitle(it)), sub ? h('span', { class: 'item-sub' }, sub) : null))),
      h('td', {}, cat),
      kidsCol ? h('td', { class: 'c-more' }, childrenLabel(it.children) || '—') : null,
      h('td', { class: 'num amount' }, formatEuros(it.amount_cents)),
      h('td', { class: 'num c-more muted' }, isTransfer(it) ? '—' : formatEuros(isMine(it) ? it.amount_cents - owed : owed)),
      h('td', {}, rowStatus(it, true)));
  };
  return [
    childHint(d),
    d.q || d.cat ? searchSummary(d) : null,
    d.groups.length ? h('div', { class: 'list table-wrap' }, h('table', { class: 'journal' },
      h('thead', {}, h('tr', {}, cols.map(([l, c]) => h('th', { scope: 'col', class: c || null }, l)))),
      d.groups.map((g) => h('tbody', {},
        h('tr', { class: 'month-row' }, h('th', { scope: 'rowgroup', colspan: cols.length }, h('span', {}, g.label), h('span', {}, countLabel(g.items)))),
        g.items.map(row))))) : journalEmpty(d),
    voidedList(d),
  ].filter(Boolean);
}

// -- ajout / correction
function viewAdd() {
  const d = S.draft || {};
  const v = (name, fallback) => d._vals?.[name] ?? fallback;
  const kind = d.kind || S.ctx.kind || 'expense';
  const shared = kind !== 'settlement';            // dépense ou revenu : description, catégorie, partage
  const income = kind === 'income';
  const o = other();
  const amend = d.supersedes;
  const fromRec = !amend && d.recurrence_id ? (S.recurrences || []).find((r) => r.id === d.recurrence_id) : null;
  // Remboursement par un tiers (mutuelle…) : un revenu rattaché à une dépense.
  const refundFor = income && d.refund_of ? S.view.items.find((x) => x.id === (d.refundHead || d.refund_of)) : null;
  // Accord avant de dépenser : les accords donnés et encore ouverts (plus celui de la dépense corrigée).
  const agreements = kind === 'expense' && S.agreementsAvailable && S.tview
    ? S.tview.list.filter((t) => t.kind === 'agreement' && (agreementState(t) === 'approved' || t.id === d.agreement_id)) : [];
  const agreementFor = d.agreement_id ? agreements.find((t) => t.id === d.agreement_id) : null;
  // Partage convenu pour la catégorie : proposé tant qu'on n'a pas choisi soi-même une part. Une
  // correction, une échéance mensuelle ou une dépense liée à un accord gardent la leur.
  const byRule = kind === 'expense' && d.author_share_pct == null && !!shareRuleAt(S.shareRules);
  const share0 = Number(v('share', d.author_share_pct ?? (byRule ? myAgreedShare(d.category || 'Autre') : 50)));
  const PRESETS = ['0', '30', '50', '70'];
  const presetOf = (n) => (PRESETS.includes(String(n)) ? String(n) : 'autre');
  const preset0 = v('sharep', presetOf(share0));
  // Résultat en direct : ce que l'autre parent devra, une fois qu'il aura validé.
  const resMain = h('span', { class: 'res-main' }, '');
  const resSub = h('span', { class: 'res-sub' }, '');
  const result = h('div', { class: 'add-result', hidden: true }, avatar(o), h('span', { class: 'res-text' }, resMain, resSub));
  // « Plus d'options » : replié par défaut, ouvert pour une correction ; on garde le choix de la personne.
  const more = d._more ?? !!amend;
  const upd = (form) => {
    const cents = parseEuros(form.elements.amount?.value);
    result.hidden = !cents;
    if (!cents) return;
    if (shared) {
      const p = form.querySelector('input[name=sharep]:checked')?.value;
      if (p && p !== 'autre') form.elements.share.value = p;
      const share = Math.min(100, Math.max(0, Number(form.elements.share.value)));
      const owed = otherOwesCents({ kind, amount_cents: cents, author_share_pct: share });
      if (income) {
        resMain.textContent = owed ? `Vous devrez ${formatEuros(-owed)} à ${o.display_name}` : `Vous ne devrez rien à ${o.display_name}`;
        resSub.textContent = `Après sa validation. Vous gardez : ${formatEuros(cents + owed)}`;
      } else {
        resMain.textContent = owed ? `${o.display_name} vous devra ${formatEuros(owed)}` : `${o.display_name} ne vous devra rien`;
        const cat = form.querySelector('input[name=cat]:checked')?.value;
        const agreed = shareRuleAt(S.shareRules) ? myAgreedShare(cat) : 50;
        resSub.textContent = `Après sa validation. Votre part : ${formatEuros(cents - owed)}`
          + (agreed === share ? (agreed === 50 ? '' : ` (${share}\u00a0%, partage convenu pour «\u00a0${cat}\u00a0»)`) : shareRuleAt(S.shareRules) ? ` (${share}\u00a0%, au lieu des ${agreed}\u00a0% convenus pour «\u00a0${cat}\u00a0»)` : '');
      }
    } else {
      resMain.textContent = `${o.display_name} devra confirmer la réception`;
      resSub.textContent = `Vous déclarez lui avoir versé ${formatEuros(cents)}.`;
    }
  };
  const fileLabel = income ? 'Justificatif (facultatif)' : 'Photo du ticket (facultatif)';
  const fileName = h('span', {}, fileLabel);
  const form = h('form', {
    class: 'add-form',
    oninput: (ev) => {
      const own = S.draft?._ownShare || ['share', 'sharep'].includes(ev.target.name);
      if (byRule && !own && ev.target.name === 'cat') {
        const n = myAgreedShare(ev.target.value);
        ev.currentTarget.elements.share.value = n;
        ev.currentTarget.querySelector(`input[name=sharep][value="${presetOf(n)}"]`).checked = true;
      }
      const vals = {};
      for (const [k, x] of new FormData(ev.currentTarget)) if (typeof x === 'string') vals[k] = x;
      vals.child = new FormData(ev.currentTarget).getAll('child');       // plusieurs cases possibles
      S.draft = { ...(S.draft || {}), kind, supersedes: amend, _vals: vals, _ownShare: own };
      upd(ev.currentTarget);
    },
    onchange: (ev) => { if (ev.target.name !== 'receipt') return;
      const file = ev.target.files?.[0];
      fileName.textContent = file?.name || fileLabel; ev.target.parentNode.classList.toggle('picked', !!file); },
    onsubmit: (ev) => {
      ev.preventDefault();
      const fd = new FormData(ev.target);
      const cents = parseEuros(fd.get('amount'));
      if (!cents) return flash('err', 'Montant invalide (ex. 42,50).');
      if (closedThrough() && String(fd.get('date')) <= closedThrough()) return flash('err', `Les comptes sont arrêtés au ${fmtDay(closedThrough())} : choisissez une date ultérieure.`);
      const row = {
        id: uuid(), household_id: S.members[0].household_id, kind, amount_cents: cents,
        spent_on: String(fd.get('date')), supersedes: amend || null,
        note: String(fd.get('note') || '').trim() || null,
      };
      if (shared && d.recurrence_id) row.recurrence_id = d.recurrence_id;   // correction, ou échéance d'un modèle
      if (income && d.refund_of) row.refund_of = d.refund_of;
      if (kind === 'expense') {
        const a = fd.has('agreement') ? String(fd.get('agreement')) : d.agreement_id;
        if (a) row.agreement_id = a;
      }
      if (shared) {
        Object.assign(row, {
          description: String(fd.get('desc')).trim(), category: String(fd.get('cat')),
          author_share_pct: Math.min(100, Math.max(0, Math.round(Number(fd.get('share'))))),
        });
        const kids = childrenOn() ? chosenChildren(ev.target, amend || d.refund_of || fromRec ? d.children ?? null : undefined) : null;
        if (kids) row.children = kids;
      } else row.description = String(fd.get('desc') || '').trim() || null;
      // « Me le reproposer chaque mois » : un modèle, puis l'écriture qui le désigne.
      const rec = shared && !amend && !d.recurrence_id && !d.refund_of && fd.get('repeat') ? {
        id: uuid(), household_id: row.household_id, kind, amount_cents: cents, description: row.description,
        category: row.category, author_share_pct: row.author_share_pct,
        day_of_month: Math.min(28, Number(row.spent_on.slice(8, 10))),
        ...(row.children ? { children: row.children } : {}),
      } : null;
      if (rec) { rec.next_on = nextMonthDay(row.spent_on, rec.day_of_month); row.recurrence_id = rec.id; }
      busy(async () => {
        const file = fd.get('receipt');
        if (shared && file && file.size) {
          if (S.offline) return flash('err', 'Vous êtes hors ligne. Ajoutez la photo plus tard ou enregistrez sans photo.');
          try { row.receipt_path = await uploadReceipt(file, row.household_id); } catch (e) { return flash('err', e.message || errText(e)); }
        } else if (amend && d.receipt_path && shared) row.receipt_path = d.receipt_path;
        if (rec) S.queue.push({ t: 'rec', row: rec });          // envoyé juste avant l'écriture (même file d'attente)
        const sent = await submitRow('entry', row);
        if (sent && fromRec) await advanceRecurrence(fromRec, row.spent_on);
        leaveAdd();
        if (isWide()) { S.tab = 'journal'; S.sheet = sent ? { type: 'detail', id: row.id } : null; }   // la nouvelle ligne, dans le volet
        if (sent) flash('ok', amend ? 'Votre correction est enregistrée. L’autre parent doit maintenant la valider.'
          : `C’est enregistré. L’autre parent doit maintenant valider.${rec ? ` Il vous sera reproposé le ${rec.day_of_month} de chaque mois.` : ''}`);
      });
    },
  },
  h('header', { class: 'add-head' },
    h('button', { type: 'button', class: 'round-btn', onclick: () => { leaveAdd(); render(); } }, icon(isWide() ? 'cross' : 'back', 20), h('span', { class: 'visually-hidden' }, 'Retour')),
    h('h1', {}, amend ? { expense: 'Corriger la dépense', income: 'Corriger le revenu', settlement: 'Corriger le remboursement' }[kind]
      : fromRec ? 'Enregistrer ce mois-ci' : d.refund_of ? 'Remboursement reçu' : agreementFor ? 'Dépense de l’accord' : 'Ajouter')),
  amend ? h('div', { class: 'callout' }, `L’ancienne version restera visible, et ${o.display_name} devra valider la nouvelle.`) : null,
  fromRec ? h('div', { class: 'callout' }, `Opération mensuelle « ${fromRec.description} » : modifiez seulement ce qui change ce mois-ci.`) : null,
  refundFor && !amend ? h('div', { class: 'callout refund-callout' },
    h('p', {}, `Pour « ${refundFor.description} » : ${formatEuros(refundFor.amount_cents)}, payé${isMine(refundFor) ? 's par vous' : `s par ${nameOf(refundFor.author)}`}`
      + `${refundFor.refundedCents ? `, déjà ${formatEuros(refundFor.refundedCents)} remboursés` : ''}.`),
    h('p', { class: 'muted small' }, `Indiquez ce que vous avez reçu vous-même (mutuelle, CAF, comité d’entreprise…). Ce remboursement est partagé comme la dépense : au final, vous ne partagez que le reste à charge.`)) : null,
  agreementFor && !amend ? h('div', { class: 'callout' },
    h('p', {}, `Rattachée à l’accord « ${agreementFor.title} », donné par ${agreementFor.mine ? nameOf(agreementFor.decision.author) : 'vous'} le ${fmtDay(dayKey(agreementFor.decision.created_at))} pour ≈\u00a0${formatEuros(agreementFor.amount_cents)}.`),
    (() => { const sp = agreementSpend(agreementFor, S.view.items); return sp.items.length ? h('p', { class: 'muted small' }, `Déjà rattaché : ${formatEuros(sp.spentCents)}.`) : null; })()) : null,
  h('div', { class: 'seg kind-seg' }, [['expense', 'Dépense'], S.recurrencesAvailable || income ? ['income', 'Revenu'] : null, ['settlement', 'Remboursement']].filter(Boolean).map(([k, l]) =>
    h('button', { type: 'button', class: kind === k ? 'on' : '', disabled: !!amend || !!fromRec || !!d.refund_of, onclick: () => { S.ctx.kind = k; S.draft = null; render(); } }, l))),
  h('section', { class: 'panel add-amount' },
    h('span', { class: 'payer' }, avatar(S.me, 'xs'), { expense: 'Payé par vous', income: 'Reçu par vous', settlement: `Versé par vous à ${o.display_name}` }[kind]),
    h('label', { class: 'lbl', for: 'add-amount' }, 'Montant'),
    h('span', { class: 'amount-in' },
      h('input', { id: 'add-amount', name: 'amount', inputmode: 'decimal', required: true, autocomplete: 'off', placeholder: '0,00', value: v('amount', d.amount_cents ? String(d.amount_cents / 100).replace('.', ',') : '') }),
      h('span', { 'aria-hidden': 'true' }, '€')),
    h('span', { class: 'hint' }, {
      expense: 'Notez seulement ce que vous avez payé vous-même. L’autre parent note ses propres dépenses.',
      income: d.refund_of ? `Le montant que vous avez reçu vous-même. ${o.display_name} en recevra sa part, selon le partage de la dépense.`
        : `Une somme que vous avez reçue pour les enfants, comme une allocation CAF. ${o.display_name} en recevra sa part.`,
      settlement: d.fromBalance ? `C’est ce que vous devez encore. Si vous avez versé une autre somme à ${o.display_name}, corrigez le montant.`
        : `Un remboursement que vous avez fait à ${o.display_name}, par virement, en espèces…`,
    }[kind])),
  result,
  shared || amend ? h('section', { class: 'panel add-fields' },
    shared ? field(income ? 'De quoi s’agit-il ?' : 'Pour quoi ?', h('input', { name: 'desc', required: true, maxlength: 200, value: v('desc', d.description || ''),
      placeholder: income ? 'ex. Allocation de rentrée scolaire' : 'ex. Cantine novembre' })) : null,
    shared ? h('fieldset', { class: 'picks cats-pick' }, h('legend', {}, 'Catégorie'),
      CATEGORIES.map((c) => pick('cat', c, c, v('cat', d.category || 'Autre') === c))) : null,
    shared ? childrenPicks(v('child', d.children || [])) : null,
    shared ? h('div', {},
      h('label', { class: `file-pick${S.busy ? ' disabled' : ''}` }, icon('camera', 18), fileName,
        h('input', { name: 'receipt', type: 'file', accept: 'image/*,application/pdf', class: 'visually-hidden' })),
      h('p', { class: 'hint' }, 'Les photos sont réduites et leur position GPS supprimée avant l’envoi.')) : null,
    agreements.length ? field('Accord (facultatif)', h('select', { name: 'agreement' },
      h('option', { value: '', selected: !v('agreement', d.agreement_id || '') }, 'Aucun'),
      agreements.map((t) => h('option', { value: t.id, selected: v('agreement', d.agreement_id || '') === t.id }, `${t.title} (≈\u00a0${formatEuros(t.amount_cents)})`))),
    'À choisir si vous avez décidé cette dépense ensemble. L’écart avec le montant prévu sera affiché.') : null,
    amend ? field('Motif de la correction (visible par l’autre parent)', h('input', { name: 'note', maxlength: 500, value: v('note', '') })) : null) : null,
  // Le reste a des valeurs par défaut raisonnables (aujourd'hui, moitié-moitié) : replié. La catégorie
  // et la photo restent visibles, sinon elles seraient oubliées.
  h('details', {
    class: 'more', open: more,
    ontoggle: (ev) => { S.draft = { ...(S.draft || {}), kind, supersedes: amend, _more: ev.target.open }; },
  },
  h('summary', {}, 'Plus d’options', h('span', { class: 'hint block' }, shared
    ? `Date, répétition mensuelle, partage (${byRule ? 'celui convenu par catégorie' : 'moitié-moitié par défaut'}), note`
    : 'Date, libellé, note')),
  h('section', { class: 'panel add-fields' },
    shared ? null : field('Libellé (facultatif)', h('input', { name: 'desc', maxlength: 200, value: v('desc', d.description || ''), placeholder: 'ex. Virement du 12/12' })),
    field('Date', h('input', { name: 'date', type: 'date', required: true, value: v('date', d.spent_on || todayLocal()), max: todayLocal() }), 'Par défaut : aujourd’hui.'),
    shared && !amend && !d.recurrence_id && !d.refund_of && S.recurrencesAvailable ? h('label', { class: 'check-row' },
      h('input', { type: 'checkbox', name: 'repeat', value: '1', checked: v('repeat', '') === '1' }),
      h('span', {}, h('strong', {}, 'Me le reproposer chaque mois'),
        h('span', { class: 'hint block' }, 'Vous le retrouverez sur l’accueil le même jour chaque mois (le 28 au plus tard). Il suffira d’un clic pour l’enregistrer ou pour corriger le montant.'))) : null,
    amend ? null : field('Note (facultatif)', h('input', { name: 'note', maxlength: 500, value: v('note', d.note || '') }))),
  shared ? [
    h('fieldset', { class: 'picks share-pick' }, h('legend', {}, income ? 'Part que vous gardez' : 'Votre part'),
      h('div', { class: 'share-row' }, PRESETS.map((p) => pick('sharep', p, `${p} %`, preset0 === p)), pick('sharep', 'autre', 'Autre', preset0 === 'autre')),
      h('label', { class: 'field share-custom' }, h('span', { class: 'lbl' }, income ? 'Part que vous gardez, en %' : 'Votre part, en %'),
        h('input', { name: 'share', type: 'number', min: 0, max: 100, step: 1, required: true, inputmode: 'numeric', value: share0 })),
      h('span', { class: 'hint' }, income ? 'À 50 %, vous partagez moitié-moitié. À 0 %, tout revient à l’autre parent, qui devra valider ce partage.'
        : 'À 50 %, vous partagez moitié-moitié. À 0 %, l’autre parent vous rembourse tout. C’est lui qui validera ce partage.')),
  ] : null),
  h('div', { class: 'add-foot' },
    h('button', { class: 'btn primary', disabled: S.busy }, amend ? 'Enregistrer la correction' : `Enregistrer et envoyer à ${o.display_name}`)));
  // Un champ invalide caché dans « Plus d'options » : on l'ouvre pour que le navigateur puisse le montrer.
  form.addEventListener('invalid', (ev) => { const det = ev.target.closest?.('details'); if (det) det.open = true; }, true);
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
    } catch { throw new Error('Cette image est illisible. Utilisez une photo JPEG ou PNG, ou un PDF.'); }
  }
  if (blob.size > 5 * 1024 * 1024) throw new Error('Ce fichier est trop volumineux (5 Mo maximum).');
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
// -- relevé et sauvegarde
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60e3);
}
const csvText = (names = null) => '\ufeff' + exportCsv({ items: S.view.items, threads: S.threadsAvailable ? S.tview.list : [], nameOf, receiptNames: names });   // BOM : accents corrects dans Excel
const statementCtx = (names, links) => ({
  householdName: S.household?.name, members: S.members, nameOf, me: S.me, digest: S.digest,
  receiptNames: names, links, closedThrough: closedThrough(), endedAt: S.household?.ended_at || null, showChildren: showChildren(),
  pensionMonths: S.pensionAvailable ? pensionMonths(S.pensionTerms, S.view.items, lastDay()).months : [],
});
// Impression : le relevé est placé hors de #app, seul visible à l'impression (releve.css).
const printStatement = (from, to, child) => printDocument(
  statementDocument(statement(S.view.items, S.view.voided, { from, to, child }), statementCtx(receiptNames(S.entries), false)),
  `Relevé ${child ? `${child} ` : ''}${from || 'début'} au ${to}`);
const discussionsDoc = (from, to) => discussionsDocument(threadsBetween(S.tview.list, { from, to }), {
  householdName: S.household?.name, members: S.members, nameOf, me: S.me, digest: S.ddigest, from, to,
  entryOf: (id) => S.view.items.find((i) => i.id === id),
});
function printDocument(node, name) {
  let box = document.getElementById('print-root');
  if (!box) { box = h('div', { id: 'print-root' }); document.body.append(box); }
  box.replaceChildren(node);
  const title = document.title;
  document.title = name;     // nom proposé pour le PDF
  addEventListener('afterprint', () => { document.title = title; }, { once: true });
  window.print();
}
// Sauvegarde complète : CSV + relevé (HTML autonome) + tous les justificatifs.
async function backupZip() {
  if (S.offline) return flash('err', 'Vous êtes hors ligne. Il faut une connexion pour récupérer les justificatifs de la sauvegarde.');
  await busy(async () => {
    const names = receiptNames(S.entries);
    const files = [];
    const missing = [];
    let n = 0;
    for (const [path, name] of names) {
      flash('ok', `Récupération des justificatifs : ${++n} / ${names.size}…`);
      const { data, error } = await S.sb.storage.from('receipts').download(path);
      if (error || !data) { missing.push(name); continue; }
      files.push({ name, data: new Uint8Array(await data.arrayBuffer()) });
    }
    const today = todayLocal();
    let css = '';
    try { css = await (await fetch('releve.css')).text(); } catch { /* relevé sans mise en forme */ }
    const doc = statementDocument(statement(S.view.items, S.view.voided, { from: null, to: today }), statementCtx(names, true));
    const page = (title, node) => `<!doctype html>\n<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">`
      + `<title>${title}</title><style>${css}</style></head><body>${node.outerHTML}</body></html>\n`;
    const talks = S.threadsAvailable && S.tview.list.length > 0;
    const custody = custodyOn() && S.custody.list.length > 0;
    const readme = [
      `Les Bons Comptes : sauvegarde complète du ${today}, faite par ${S.me.display_name}.`, '',
      `- lesbonscomptes-${today}.csv : dépenses, remboursements, questions et réponses (s'ouvre dans un tableur ; se réimporte dans l'application). La colonne « Justificatif » donne le nom du fichier.`,
      `- releve-${today}.html : relevé complet, à ouvrir dans un navigateur (et à imprimer ou enregistrer en PDF au besoin).`,
      ...(talks ? [`- echanges-${today}.html : questions, tâches et demandes d'accord, avec toutes les réponses ; s'ouvre de la même façon.`] : []),
      ...(custody ? [`- garde-${today}.html : agenda de garde, avec toutes les demandes et leurs réponses ; s'ouvre de la même façon.`] : []),
      `- justificatifs/ : ${files.length} fichier(s), toutes versions comprises.`,
      missing.length ? `\nNon récupérés (réessayez plus tard) :\n${missing.map((m) => `- ${m}`).join('\n')}` : '',
      '', `Code de vérification des dépenses à cette date : ${S.digest?.short || '—'}`,
    ].join('\n');
    const zip = makeZip([
      { name: 'LISEZMOI.txt', data: readme.replace(/\n/g, '\r\n') },
      { name: `lesbonscomptes-${today}.csv`, data: csvText(names) },
      { name: `releve-${today}.html`, data: page(`Relevé au ${today}`, doc) },
      ...(talks ? [{ name: `echanges-${today}.html`, data: page(`Échanges au ${today}`, discussionsDoc(null, today)) }] : []),
      ...(custody ? [{ name: `garde-${today}.html`, data: page(`Agenda de garde au ${today}`, custodyDoc()) }] : []),
      ...files,
    ]);
    download(new Blob([zip], { type: 'application/zip' }), `lesbonscomptes-${today}.zip`);
    flash(missing.length ? 'err' : 'ok', missing.length
      ? `Sauvegarde téléchargée, mais ${missing.length} justificatif(s) n’ont pas pu être récupérés (liste dans LISEZMOI.txt).`
      : `Sauvegarde téléchargée (${files.length} justificatif${files.length > 1 ? 's' : ''}).`);
  });
}
// Choix de la période, commun aux documents à imprimer.
function periodFields() {
  const today = todayLocal();
  const y = Number(today.slice(0, 4));
  const pad = (x) => String(x).padStart(2, '0');
  const [ty, tm] = today.split('-').map(Number);
  const lm = tm === 1 ? [ty - 1, 12] : [ty, tm - 1];
  const lmEnd = new Date(lm[0], lm[1], 0).getDate();
  const presets = [
    ['Tout', null, today],
    ['Cette année', `${y}-01-01`, today],
    ['L’année dernière', `${y - 1}-01-01`, `${y - 1}-12-31`],
    ['Le mois dernier', `${lm[0]}-${pad(lm[1])}-01`, `${lm[0]}-${pad(lm[1])}-${pad(lmEnd)}`],
  ];
  const { from = null, to = today } = S.sheet;
  const set = (k) => (ev) => { S.sheet = { ...S.sheet, [k]: ev.target.value || null }; render(); };
  return { from, to, set, fields: [
    h('div', { class: 'chips-row' }, presets.map(([label, f, t]) =>
      h('button', { type: 'button', class: `pill${from === f && to === t ? ' on' : ''}`, onclick: () => { S.sheet = { ...S.sheet, from: f, to: t }; render(); } }, label))),
    h('div', { class: 'two-cols' },
      field('Du (facultatif)', h('input', { name: 'st_from', type: 'date', value: from || '', max: to, onchange: set('from') })),
      field('Au', h('input', { name: 'st_to', type: 'date', value: to, max: today, required: true, onchange: (ev) => { if (ev.target.value) set('to')(ev); } }))),
  ] };
}
const PRINT_HINT = 'Dans la fenêtre d’impression, choisissez « Enregistrer au format PDF » (sur iPhone : Partager → Imprimer, puis Partager à nouveau).';
function discussionsSheet() {
  const { from, to, fields } = periodFields();
  const list = threadsBetween(S.tview.list, { from, to });
  const n = list.reduce((k, t) => k + t.posts.filter((p) => p.body).length, 0);
  return sheetWrap(h('h2', {}, 'Échanges imprimables'),
    h('p', { class: 'muted' }, 'Vos questions, tâches et demandes d’accord, avec toutes les réponses, mot pour mot et datées. Un échange actif pendant la période y figure en entier.'),
    fields,
    h('p', { class: 'callout st-preview' }, list.length ? `${list.length} échange${list.length > 1 ? 's' : ''}, ${n} réponse${n > 1 ? 's' : ''}.` : 'Aucun échange sur cette période.'),
    list.length ? btn('Imprimer ou enregistrer en PDF', () => printDocument(discussionsDoc(from, to), `Échanges ${from || 'début'} au ${to}`)) : null,
    h('p', { class: 'hint' }, PRINT_HINT));
}
function statementSheet() {
  const { from, to, set, fields } = periodFields();
  const kids = allChildren();
  const child = kids.length > 1 && kids.includes(S.sheet.child) ? S.sheet.child : null;
  const st = statement(S.view.items, S.view.voided, { from, to, child });
  const d = child ? null : describeNet(st.closingNet, S.members);
  return sheetWrap(h('h2', {}, 'Relevé imprimable'),
    h('p', { class: 'muted' }, 'Un relevé daté, que vous pouvez montrer à un médiateur ou à un avocat. Il contient une synthèse, les dépenses validées (par qui et quand), celles en attente, les « Pas d’accord » avec leur motif, et le code de vérification.'),
    fields,
    kids.length > 1 ? field('Enfant', h('select', { name: 'st_child', onchange: set('child') },
      h('option', { value: '', selected: !child }, 'Tous'), kids.map((k) => h('option', { value: k, selected: child === k }, k))),
    child ? 'Seulement les dépenses et les revenus qui concernent cet enfant, sans solde ni remboursements entre parents.' : null) : null,
    h('p', { class: 'callout st-preview' }, `${st.accepted.length} validé${st.accepted.length > 1 ? 's' : ''}, ${st.pending.length} en attente, ${st.contested.length} « Pas d’accord ». `
      + (child ? (st.unassigned ? `Sans enfant précisé, donc non repris${st.unassigned > 1 ? 's' : ''} : ${st.unassigned}.` : '')
        : `Solde au ${fmtDay(to)} : ${d.settled ? 'personne ne doit rien' : `${d.debtor.display_name} doit ${formatEuros(d.cents)} à ${d.creditor.display_name}`}.`)),
    btn('Imprimer ou enregistrer en PDF', () => printStatement(from, to, child)),
    h('p', { class: 'hint' }, PRINT_HINT));
}

const PARTS = [['rules', 'Nos règles'], ['docs', 'Documents'], ['account', 'Mon compte']];
function viewSettings() {
  const o = other();
  const csv = () => download(new Blob([csvText()], { type: 'text/csv;charset=utf-8' }), `lesbonscomptes-${todayLocal()}.csv`);
  const pickCsv = async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) return flash('err', 'Ce fichier est trop volumineux (2 Mo maximum).');
    let text;
    try { text = await file.text(); } catch { return flash('err', 'Ce fichier est illisible.'); }
    const result = importCsv(text, {
      closedThrough: closedThrough(),
      myName: S.me.display_name, otherName: o.display_name, today: todayLocal(),
      existing: S.view.items.filter(isMine), myId: S.user.id,
      items: [...S.view.items].reverse(),           // la plus ancienne d'abord en cas de descriptions identiques
      threads: S.threadsAvailable ? S.tview.list : null,
      refundsOn: S.refundsAvailable,
      children: childrenOn() ? childrenList() : null,
    });
    S.sheet = { type: 'import', result, fileName: file.name }; render();
  };
  const rules = () => [childrenPanel(), custodyPanel(), sharesPanel(), rulePanel(), closurePanel(), pensionPanel(), recurrencesPanel()];
  const part = PARTS.some(([k]) => k === S.part) ? S.part : 'rules';
  const view = {
    // Ce qui se décide à deux.
    rules: () => [
      h('section', { class: 'panel' }, h('h2', {}, 'Les deux parents'),
        h('ul', { class: 'plain' }, S.members.map((m) => h('li', {}, h('strong', {}, m.display_name), m.user_id === S.user.id ? ' (vous)' : '', ' · ', m.email,
          m.placeholder ? h('span', { class: 'muted' }, ' · invitation en attente') : null))),
        isInviteePending() && !locked() ? btn(`Inviter ${other().display_name}`, () => { S.sheet = { type: 'invite' }; render(); }, 'btn') : null,
        h('p', { class: 'muted' }, 'Ces adresses ont été vérifiées à la connexion. Si l’une d’elles n’est pas celle de la bonne personne, cessez d’utiliser l’espace et parlez-en ensemble.')),
      // Espace fermé : les règles restent lisibles, sans leurs formulaires (styles.css), inactifs de toute façon.
      ...(suspended() ? [h('p', { class: 'muted small' }, ERR.space_suspended), h('fieldset', { class: 'rules', disabled: true }, rules())]
        : ended() ? [endPanel(), h('fieldset', { class: 'rules', disabled: true }, rules())] : [...rules(), endPanel()]),
    ],
    // Ce qui se garde ou se montre.
    docs: () => [
      h('section', { class: 'panel' }, h('h2', {}, 'Relevé'),
        h('p', { class: 'muted small' }, 'Des documents datés, à montrer à un médiateur ou à un avocat, sur la période de votre choix.'),
        h('div', { class: 'stack' },
          btn('Relevé imprimable (PDF)', () => { S.sheet = { type: 'statement' }; render(); }, 'btn'),
          S.threadsAvailable && S.tview?.list.length ? btn('Échanges imprimables (PDF)', () => { S.sheet = { type: 'discussions' }; render(); }, 'btn') : null,
          custodyOn() && S.custody.list.length ? btn('Agenda de garde imprimable (PDF)', () => printDocument(custodyDoc(), `Agenda de garde au ${todayLocal()}`), 'btn') : null)),
      h('section', { class: 'panel' }, h('h2', {}, 'Sauvegarde'),
        h('p', { class: 'muted small' }, 'Elle contient tout : le CSV (dépenses, remboursements, questions, réponses), le relevé, les échanges et l’agenda de garde complets, et les photos des justificatifs. L’idéal est que chacun en garde une copie chaque mois.'),
        btn('Sauvegarde complète (ZIP, avec les justificatifs)', backupZip, 'btn')),
      h('section', { class: 'panel' }, h('h2', {}, 'Tableur (CSV)'),
        locked() ? null : h('p', { class: 'muted small' }, `L’import relit le même format que l’export. Seul ce que vous avez payé ou écrit est importé : les lignes ${deName(o.display_name)} sont ignorées. Tout reste ensuite « en attente » de sa validation.`),
        h('div', { class: 'stack' },
          btn('Exporter seulement le CSV', csv, 'btn'),
          locked() ? null : h('label', { class: `btn file-btn${S.busy ? ' disabled' : ''}` }, 'Importer un CSV',
            h('input', { type: 'file', accept: '.csv,text/csv,text/plain', class: 'visually-hidden', disabled: S.busy, onchange: pickCsv })))),
      // Pour les plus méfiants : deux codes à comparer de temps en temps entre parents.
      h('details', { class: 'panel verify', open: S.verifyOpen, ontoggle: (ev) => { S.verifyOpen = ev.target.open; } }, h('summary', {}, 'Vérifier que rien n’a été modifié (avancé)'),
        h('p', { class: 'muted' }, `Comparez ces codes avec ${o.display_name} de temps en temps, par exemple à chaque remboursement. S’ils sont identiques, vous avez exactement le même historique. Si quelqu’un modifiait une ancienne saisie, ils seraient différents.`),
        h('h3', {}, 'Dépenses et remboursements'),
        h('p', { class: 'digest' }, S.digest ? S.digest.short : '—'),
        h('p', { class: 'muted small' }, `${S.digest?.count ?? 0} événement${(S.digest?.count ?? 0) > 1 ? 's' : ''} pris en compte.`),
        S.threadsAvailable ? [h('h3', {}, 'Questions et discussions'),
          h('p', { class: 'digest ddigest' }, S.ddigest ? S.ddigest.short : '—'),
          h('p', { class: 'muted small' }, `${S.ddigest?.count ?? 0} message${(S.ddigest?.count ?? 0) > 1 ? 's' : ''} (questions, réponses, changements de statut). Ce code est séparé, pour que les discussions ne modifient pas celui des dépenses.`)] : null),
    ],
    // Ce qui ne concerne que vous.
    account: () => [
      pushPanel(), remindersPanel(), installPanel(),
      h('section', { class: 'panel' }, h('h2', { id: 'theme-h' }, 'Apparence'),
        h('div', { class: 'seg', role: 'group', 'aria-labelledby': 'theme-h' }, THEMES.map(([k, label]) => {
          const on = (document.documentElement.dataset.theme || 'auto') === k;
          return h('button', { type: 'button', class: on ? 'on' : '', 'aria-pressed': String(on), onclick: () => setTheme(k) }, label);
        })),
        h('p', { class: 'muted small' }, '« Automatique » suit le réglage du téléphone ou de l’ordinateur. Ce choix ne s’applique qu’à cet appareil.')),
      h('section', { class: 'panel' }, h('h2', {}, 'Connexion et aide'),
        h('div', { class: 'stack' },
          btn('Recevoir aussi les codes sur un autre téléphone', () => show('mfa-enroll', { returnTo: 'settings' }), 'btn'),
          btn('Revoir la visite guidée', startTour, 'btn'),
          btn('Se déconnecter', () => {
            if (S.queue.length && !confirm(`${S.queue.length > 1 ? `${S.queue.length} ajouts n’ont pas encore été envoyés et seront perdus` : 'Un ajout n’a pas encore été envoyé et sera perdu'}. Voulez-vous vraiment vous déconnecter ?`)) return;
            LS.del('cache'); S.queue = []; saveQueue(); logout();
          }, 'btn danger'))),
      versionPanel(),
      h('p', { class: 'muted small' }, dataLink('Vos données : qui les voit, comment les faire effacer')),
      h('p', { class: 'muted small' }, 'Logiciel libre, sous licence AGPL. ', sourceLink()),
      h('p', { class: 'muted small' }, 'Dernière synchronisation : ' + (S.lastSync ? S.lastSync.toLocaleTimeString('fr-FR') : 'jamais')),
    ],
  }[part];
  return h('div', { class: 'stack settings' }, h('h1', { class: 'page-title' }, 'Réglages'),
    h('div', { class: 'seg set-seg', role: 'group', 'aria-label': 'Parties des réglages' }, PARTS.map(([k, label]) =>
      h('button', { type: 'button', class: k === part ? 'on' : '', 'aria-pressed': String(k === part), onclick: () => { S.part = k; render(); } }, label))),
    view());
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
  const what = [n ? countLabel(r.entries.map((x) => x.entry)) : null, nt ? plural(nt, 'question ou tâche', 'questions ou tâches') : null,
    np ? plural(np, 'réponse', 'réponses') : null].filter(Boolean);
  const listOf = (title, arr, cls) => (arr.length ? h('details', { open: cls === 'bad' }, h('summary', {}, `${title} (${arr.length})`),
    h('ul', { class: `plain small ${cls || ''}` }, arr.slice(0, 50).map((x) => h('li', {}, x.line ? `Ligne ${x.line} : ${x.reason}` : x.reason)),
      arr.length > 50 ? h('li', {}, `… et ${arr.length - 50} autre(s).`) : null)) : null);
  const go = () => busy(async () => {
    const hid = S.members[0].household_id;
    // Ordre d'envoi : écritures, puis questions (qui peuvent viser une écriture), puis réponses.
    const entryIds = r.entries.map(() => uuid());
    const threadIds = r.threads.map(() => uuid());
    r.entries.forEach(({ entry, refundOf, refundIndex }, i) => S.queue.push({ t: 'entry', row: { id: entryIds[i], household_id: hid, supersedes: null, ...entry,
      ...(refundOf || refundIndex != null ? { refund_of: refundOf ?? entryIds[refundIndex] } : {}) } }));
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
    if (n) { S.tab = 'journal'; S.filter = 'mine'; clearSearch(); } else S.tab = 'questions';
    flash('ok', S.queue.length
      ? `L’import est enregistré sur cet appareil. Il sera envoyé dès que la connexion sera rétablie.`
      : `Importé : ${what.join(', ')}.${n ? ` ${o.display_name} doit maintenant les valider.` : ''}`);
  });
  return wrap(h('h2', {}, 'Importer un CSV'),
    h('p', { class: 'muted' }, fileName),
    what.length ? h('p', {}, h('strong', {}, `Prêt à importer : ${what.join(', ')}.`),
      n ? ` ${formatEuros(total)} au total, « en attente » jusqu’à la validation ${deName(o.display_name)}.` : '')
      : h('p', {}, 'Il n’y a rien à importer.'),
    n ? h('ul', { class: 'list' }, r.entries.slice(0, 5).map(({ entry: e }) => h('li', { class: 'item preview' },
      h('div', { class: 'item-main' }, h('span', { class: 'item-title' }, e.kind === 'settlement' ? `Remboursement à ${o.display_name}` : e.description),
        h('span', { class: 'item-sub' }, `${fmtDay(e.spent_on)} · ${e.kind === 'settlement' ? (e.description || 'Remboursement') : `${e.category}${e.children ? ` · ${childrenLabel(e.children)}` : ''} · votre part ${e.author_share_pct} %`}`)),
      h('span', { class: 'amount' }, formatEuros(e.amount_cents))))) : null,
    n > 5 ? h('p', { class: 'muted small' }, `… et ${n - 5} autre(s).`) : null,
    nt ? h('ul', { class: 'list' }, r.threads.slice(0, 5).map(({ thread: t }) => h('li', { class: 'item preview' },
      h('div', { class: 'item-main' }, h('span', { class: 'item-title' }, t.title),
        h('span', { class: 'item-sub' }, t.kind === 'task' ? `Tâche${t.due_on ? ` pour le ${fmtDay(t.due_on)}` : ''}` : 'Question'))))) : null,
    nt > 5 ? h('p', { class: 'muted small' }, `… et ${nt - 5} autre(s) question(s) ou tâche(s).`) : null,
    listOf('Lignes non importées à cause d’une erreur', r.errors, 'bad'),
    listOf('Lignes ignorées', r.skipped),
    listOf('Avertissements', r.warnings),
    what.length ? h('p', { class: 'muted small' }, 'Attention : ce qui est importé ne peut pas être effacé. Une dépense importée par erreur devra être annulée à la main et restera visible dans « Annulées ». Une question pourra être retirée.') : null,
    what.length ? btn('Importer', go) : null);
}

// Fermée à la main : le volet montre alors le résumé, sans rouvrir une fiche d'office.
function closeSheet() { S.sheet = null; S.paneClosed = true; render(); }
function sheetWrap(...kids) {
  const close = closeSheet;
  return h('div', { class: 'overlay', onclick: (e) => { if (e.target === e.currentTarget) close(); } },
    h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true' },
      h('div', { class: 'sheet-top' }, h('button', { type: 'button', class: 'sheet-x', onclick: close }, icon('cross', 20), h('span', { class: 'visually-hidden' }, 'Fermer'))),
      ...kids));
}
// « Tout valider » : récapitulatif puis une validation par écriture (même chemin
// que la validation unitaire, file d'attente hors ligne comprise). On ne valide
// que les écritures montrées au moment d'ouvrir la fenêtre et encore en attente.
function reviewAllSheet() {
  const items = S.sheet.ids.map((id) => S.view.items.find((x) => x.id === id))
    .filter((it) => it && it.status === 'pending' && !isMine(it));
  if (!items.length) { S.sheet = null; return null; }
  const owed = items.reduce((n, it) => n + (it.kind === 'expense' ? (it.valueCents ?? otherOwesCents(it)) : 0), 0);
  return sheetWrap(h('h2', {}, `Tout valider (${items.length})`),
    h('ul', { class: 'plain recap' }, items.map((it) => h('li', {}, h('span', {}, `${fmtDay(it.spent_on)} · ${itemTitle(it)}${childrenSub(it)}`, unusualShare(it) ? h('span', { class: 'hint block' }, unusualShare(it)) : null), h('span', { class: 'amount' }, formatEuros(it.amount_cents))))),
    owed ? h('p', {}, `Votre part de ces dépenses : `, h('strong', {}, formatEuros(owed)), '.') : null,
    h('p', { class: 'hint' }, 'Si une ligne ne vous convient pas, fermez cette fenêtre et répondez d’abord « Pas d’accord » pour cette ligne.'),
    btn(`Valider les ${items.length}`, () => busy(async () => {
      for (const it of items) S.queue.push({ t: 'review', row: { id: uuid(), entry_id: it.id, household_id: it.household_id, decision: 'accepted', comment: null } });
      saveQueue();
      await flushQueue();
      await refreshData();
      S.sheet = null;
      flash('ok', S.queue.length ? 'C’est enregistré sur cet appareil et sera envoyé dès que la connexion sera rétablie.' : `${items.length} validations envoyées.`);
    })));
}

function sheetView() {
  if (S.sheet.type === 'import') return importSheet(sheetWrap);
  if (S.sheet.type === 'statement') return statementSheet();
  if (S.sheet.type === 'discussions') return discussionsSheet();
  if (S.sheet.type === 'balance') return balanceSheet();
  if (S.sheet.type === 'rec-edit') return recurrenceSheet();
  if (S.sheet.type === 'pension-pay') return pensionPaySheet();
  if (S.sheet.type === 'pension-months') return pensionMonthsSheet();
  if (S.sheet.type === 'custody-change') return custodyChangeSheet();
  if (S.sheet.type === 'custody-link') return custodyLinkSheet();
  if (S.sheet.type === 'custody-refuse') return custodyRefuseSheet();
  if (S.sheet.type === 'thread') return threadSheet();
  if (S.sheet.type === 'new-thread') return newThreadSheet();
  if (S.sheet.type === 'review-all') return reviewAllSheet();
  if (S.sheet.type === 'invite') return inviteSheet();
  if (S.sheet.type === 'welcome') return welcomeSheet();
  const it = S.view.items.find((x) => x.id === S.sheet.id) || S.view.voided.find((x) => x.id === S.sheet.id);
  const wrap = sheetWrap;
  if (!it) { S.sheet = null; return null; }
  const live = S.view.items.includes(it);
  // Accords : « dépense » est féminin, « revenu » et « remboursement » masculins.
  const e = it.kind === 'expense' ? 'e' : '';
  const ce = { expense: 'cette dépense', income: 'ce revenu', settlement: 'ce remboursement', pension: 'ce versement' }[it.kind];

  if (S.sheet.type === 'review') {
    const accept = S.sheet.decision === 'accepted';
    return wrap(h('h2', {}, accept ? (isTransfer(it) ? 'Confirmer la réception' : `Valider ${ce}`) : 'Pas d’accord ?'),
      h('p', {}, `${itemTitle(it)} · ${formatEuros(it.amount_cents)}`),
      h('form', {
        class: 'stack',
        onsubmit: (ev) => {
          ev.preventDefault();
          const comment = String(new FormData(ev.target).get('comment')).trim() || null;
          busy(async () => {
            const ok = await submitRow('review', { id: uuid(), entry_id: it.id, household_id: it.household_id, decision: S.sheet.decision, comment });
            S.sheet = null;
            if (ok) flash('ok', accept ? 'Validé.' : `Envoyé à ${nameOf(it.author)}, qui pourra corriger ou annuler.`);
          });
        },
      }, field(accept ? 'Commentaire (facultatif)' : 'Qu’est-ce qui ne va pas ?', h('textarea', { name: 'comment', rows: 3, maxlength: 500, required: !accept, autofocus: !accept })),
      h('button', { class: 'btn primary', disabled: S.busy }, accept ? 'Valider' : 'Envoyer')));
  }
  if (S.sheet.type === 'void') {
    return wrap(h('h2', {}, `Annuler ${ce}`),
      h('p', {}, `${itemTitle(it)} · ${formatEuros(it.amount_cents)}`),
      h('p', { class: 'muted' }, `${e ? 'Elle' : 'Il'} ne sera plus pris${e} en compte, mais restera visible dans « Annulées ».`),
      h('form', {
        class: 'stack',
        onsubmit: (ev) => {
          ev.preventDefault();
          const note = String(new FormData(ev.target).get('note')).trim() || null;
          busy(async () => {
            const ok = await submitRow('entry', { id: uuid(), household_id: it.household_id, kind: 'void', supersedes: it.id, note });
            S.sheet = null;
            if (ok) flash('ok', `Annulé${e}.`);
          });
        },
      }, field('Motif (facultatif)', h('input', { name: 'note', maxlength: 500 })), h('button', { class: 'btn danger', disabled: S.busy }, 'Confirmer l’annulation')));
  }

  // détail : qui a saisi, où en est l'écriture (parcours en étapes), puis les détails.
  const mine = isMine(it);
  const o = other();
  const settle = isTransfer(it);
  const author = mine ? 'vous' : nameOf(it.author);
  const since = (iso) => { const n = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000)); return n === 0 ? 'depuis aujourd’hui' : n === 1 ? 'depuis hier' : `depuis ${n} jours`; };
  const chipText = settle ? (mine ? `Versé par vous à ${o.display_name}` : `${author} vous a versé`)
    : it.kind === 'income' ? (mine ? 'Reçu par vous' : `${author} a reçu`) : (mine ? 'Payé par vous' : `${author} a payé`);
  const steps = [];
  if (live) {
    steps.push({ s: 'done', t: `${it.history?.length ? 'Corrigé' : 'Saisi'}${e} par ${author}`, sub: fmtStamp(it.created_at) });
    for (const r of it.reviews || []) {
      const by = r.reviewer === S.user.id ? 'vous' : nameOf(r.reviewer);
      steps.push(r.decision === 'accepted'
        ? { s: 'done', t: `${settle ? 'Réception confirmée' : `Validé${e}`} par ${by}`, sub: fmtStamp(r.created_at), quote: r.comment }
        : { s: 'bad', t: by === 'vous' ? 'Vous n’étiez pas d’accord' : `${by} n’était pas d’accord`, sub: fmtStamp(r.created_at), quote: r.comment });
    }
    if (it.tacit) {
      steps.push({ s: 'done', t: `Validé${e} d’office`, sub: `${fmtStamp(it.autoAcceptAt)} · pas de réponse dans le délai convenu` });
    }
    if (it.status === 'pending') {
      const auto = it.autoAcceptAt ? ` · validé${e} d’office le ${fmtStamp(it.autoAcceptAt)} sans réponse` : '';
      steps.push(mine ? { s: 'now', t: `Validation par ${o.display_name}`, sub: `En attente ${since(it.created_at)}${auto}` }
        : { s: 'now', t: 'Votre validation', sub: `C’est à vous, ${since(it.created_at)}${auto}` });
    }
    const counted = `Pris${e} en compte`;
    steps.push(it.status === 'accepted' ? { s: 'done', t: counted }
      : it.status === 'contested' ? { s: 'off', t: `Pas ${counted.toLowerCase()} pour l’instant`, sub: mine ? 'À vous de corriger ou d’annuler' : `En attente d’une correction ${deName(author)}` }
        : { s: 'todo', t: counted, sub: settle ? 'Une fois la réception confirmée' : `Une fois validé${e}` });
  }
  const DOT = { done: 'check', bad: 'cross', off: 'cross' };
  const timeline = steps.length ? h('section', { class: 'panel tl' }, h('h3', {}, `Où en est ${ce}`),
    h('ol', { class: 'tl-list' }, steps.map((x) => h('li', { class: `tl-${x.s}` },
      h('span', { class: 'tl-dot', 'aria-hidden': 'true' }, DOT[x.s] ? icon(DOT[x.s], 13) : null),
      h('span', { class: 'tl-text' }, h('span', { class: 'tl-title' }, x.t),
        x.sub ? h('span', { class: 'tl-sub' }, x.sub) : null,
        x.quote ? h('span', { class: 'tl-quote' }, `« ${x.quote} »`) : null))))) : null;
  const pct = it.author_share_pct;
  const lines = [
    ['Date', fmtDay(it.spent_on)],
    it.kind === 'pension' ? ['Mois', monthFr(it.pension_month)] : null,
    settle ? null : ['Catégorie', it.category],
    settle || !(it.children?.length || showChildren()) ? null : [it.children?.length > 1 ? 'Enfants' : 'Enfant', childrenLabel(it.children) || 'Non précisé'],
    settle ? null : ['Partage', mine ? `${pct} % vous · ${100 - pct} % ${o.display_name}` : `${pct} % ${author} · ${100 - pct} % vous`],
    unusualShare(it) ? ['Partage convenu', `${agreedAt(it, S.me.slot)} % vous · ${agreedAt(it, o.slot)} % ${o.display_name}`] : null,
    settle ? null : [mine ? `Part ${deName(o.display_name)}` : 'Votre part', formatEuros(Math.abs(it.valueCents ?? otherOwesCents(it)))],
    it.refundedCents ? ['Remboursé par un tiers', formatEuros(it.refundedCents)] : null,
    it.refundedCents ? ['Reste à charge, à partager', formatEuros(Math.max(0, it.amount_cents - it.refundedCents))] : null,
    it.refundedCents ? [mine ? `Part ${deName(o.display_name)}, après remboursement` : 'Votre part, après remboursement',
      formatEuros(Math.round(Math.max(0, it.amount_cents - it.refundedCents) * (100 - pct) / 100))] : null,
    it.note ? ['Note', it.note] : null,
    live ? null : ['Annulée le', fmtStamp(it.voided_at)],
    !live && it.voided_note ? ['Motif', it.voided_note] : null,
  ].filter(Boolean);
  const receipt = it.receipt_path ? h('button', { type: 'button', class: 'kv-row kv-btn', onclick: async () => {
    const { data, error } = await S.sb.storage.from('receipts').createSignedUrl(it.receipt_path, 120);
    if (error) return flash('err', errText(error));
    window.open(data.signedUrl, '_blank', 'noopener');
  } }, h('span', { class: 'kv-k' }, icon('file', 18), it.kind === 'income' ? 'Justificatif' : 'Ticket ou facture'), h('span', { class: 'kv-v link-like' }, 'Voir')) : null;
  // Accord avant de dépenser : rappel de l'accord, et écart entre ses dépenses et le montant prévu.
  const agreement = it.agreement_id && S.tview ? S.tview.list.find((t) => t.id === it.agreement_id) : null;
  const agreementSp = agreement ? agreementSpend(agreement, S.view.items) : null;
  const agreementRow = agreement ? h('button', { type: 'button', class: 'kv-row kv-btn', onclick: () => { S.sheet = { type: 'thread', id: agreement.id }; render(); } },
    h('span', { class: 'kv-k' }, 'Accord'),
    h('span', { class: 'kv-v' }, h('span', { class: 'link-like' }, `« ${agreement.title} » : ≈\u00a0${formatEuros(agreement.amount_cents)}`),
      agreement.decision?.kind === 'approved' ? h('span', { class: 'block small muted' }, `donné par ${agreement.decision.author === S.user.id ? 'vous' : nameOf(agreement.decision.author)} le ${fmtDay(dayKey(agreement.decision.created_at))}`) : null,
      h('span', { class: `block small ${agreementSp.overCents > 0 ? 'over' : 'within'}` },
        agreementSp.items.length > 1 ? `${agreementGap(agreementSp)}, pour ${agreementSp.items.length} dépenses (${formatEuros(agreementSp.spentCents)})` : agreementGap(agreementSp)))) : null;
  // Remboursement par un tiers : lien entre la dépense et ses remboursements.
  const refundOf = it.refund_of ? S.view.items.find((x) => x.id === it.refundHead) : null;
  const refundLinks = h('div', {},
    refundOf ? h('button', { type: 'button', class: 'kv-row kv-btn', onclick: () => { S.sheet = { type: 'detail', id: refundOf.id }; render(); } },
      h('span', { class: 'kv-k' }, 'Pour la dépense'), h('span', { class: 'kv-v link-like' }, `${refundOf.description} (${formatEuros(refundOf.amount_cents)})`)) : null,
    (it.refunds || []).map((r) => h('button', { type: 'button', class: 'kv-row kv-btn', onclick: () => { S.sheet = { type: 'detail', id: r.id }; render(); } },
      h('span', { class: 'kv-k' }, `Remboursement reçu par ${isMine(r) ? 'vous' : nameOf(r.author)}`),
      h('span', { class: 'kv-v link-like' }, `${formatEuros(r.amount_cents)}${r.status === 'pending' ? ' (à valider)' : r.status === 'contested' ? ' (pas d’accord)' : ''}`))));
  const refundBtn = live && !locked() && it.kind === 'expense' && S.refundsAvailable
    ? h('button', { type: 'button', class: 'ask-row', onclick: () => startRefund(it) },
      icon('undo', 20),
      h('span', { class: 'tl-text' }, h('span', { class: 'tl-title' }, 'Remboursement reçu (mutuelle, CAF…)'),
        h('span', { class: 'tl-sub' }, `Reçu par vous ou par ${o.display_name}. Seul le reste à charge sera partagé.`)))
    : null;
  const actions = !live ? null
    : locked() ? h('p', { class: 'muted small closed-note' }, lockedText())
    : it.closed ? h('p', { class: 'muted small closed-note' }, `Comptes arrêtés au ${fmtDay(closedThrough())} : ${e ? 'elle' : 'il'} ne peut plus être corrigé${e} ni contesté${e}.`)
    : mine
      ? h('div', { class: 'row actions detail-actions' },
        btn('Corriger', () => {
          if (it.kind === 'pension') { S.sheet = { type: 'pension-pay', amend: it.id }; return render(); }
          S.addFrom = S.tab === 'add' ? S.addFrom : S.tab; S.draft = { ...it, kind: it.kind, supersedes: it.id }; S.ctx.kind = it.kind; S.tab = 'add'; S.sheet = null; render();
        }, 'btn'),
        btn('Annuler', () => { S.sheet = { type: 'void', id: it.id }; render(); }, 'btn danger'))
      : h('div', { class: 'row actions detail-actions' },
        it.status === 'accepted' ? null : btn(settle ? 'Confirmer la réception' : 'Valider', () => { if (isWide()) return quickAccept(it); S.sheet = { type: 'review', id: it.id, decision: 'accepted' }; render(); }, 'ok'),
        btn('Pas d’accord', () => { S.sheet = { type: 'review', id: it.id, decision: 'contested' }; render(); }, 'btn'));
  return wrap(
    h('section', { class: 'detail-hero' },
      h('span', { class: 'author-chip' }, avatar(memberOf(it.author), 'xs'), chipText),
      h('h2', {}, itemTitle(it)),
      h('p', { class: 'big-amount' }, formatEuros(it.amount_cents)),
      live ? statusChip(it) : h('span', { class: 'chip' }, 'Annulée')),
    timeline,
    h('section', { class: 'panel kv-card' }, lines.map(([k, v]) => h('div', { class: 'kv-row' }, h('span', { class: 'kv-k' }, k), h('span', { class: 'kv-v' }, v))), agreementRow, receipt, refundLinks),
    refundBtn,
    it.history?.length ? h('details', { class: 'panel history' }, h('summary', {}, `Modifications précédentes (${it.history.length})`),
      h('ul', { class: 'plain' }, it.history.map((p) => h('li', {}, `${fmtStamp(p.created_at)} · ${formatEuros(p.amount_cents)}${p.description ? ` · ${p.description}` : ''}${p.children?.length ? ` · ${childrenLabel(p.children)}` : ''}${p.author_share_pct != null ? ` · part ${p.author_share_pct} %` : ''}${p.note ? ` · ${p.note}` : ''}`)))) : null,
    S.tview?.byEntry.get(it.id)?.length ? h('div', {}, h('h3', {}, `Questions sur ${ce}`),
      h('ul', { class: 'list' }, S.tview.byEntry.get(it.id).map(threadRow))) : null,
    S.threadsAvailable && !locked() ? h('button', { type: 'button', class: 'ask-row', onclick: () => { S.sheet = { type: 'new-thread', entryId: it.id }; render(); } },
      icon('chat', 20),
      h('span', { class: 'tl-text' }, h('span', { class: 'tl-title' }, 'Poser une question'),
        h('span', { class: 'tl-sub' }, !mine && live && it.status === 'pending' ? 'Vous pouvez demander une précision sans refuser : la dépense reste en attente de votre validation.' : `${o.display_name} vous répondra dans la discussion.`))) : null,
    actions);
}

// ---------------------------------------------------------------- questions / tâches
// Règle (imposée par la base) : chacun répond, mais SEUL le parent qui a posé
// la question peut la marquer comme répondue / faite, la retirer ou la rouvrir.
const KIND = { question: { one: 'Question', done: 'Répondue', doneVerb: 'Marquer comme répondue' }, task: { one: 'Tâche', done: 'Faite', doneVerb: 'Marquer comme faite' },
  agreement: { one: 'Demande d’accord', done: 'Terminée', doneVerb: 'Marquer comme terminée' } };
const NOUN = { question: 'question', task: 'tâche', agreement: 'demande' };
// « de Bob », « d’Alice » (élision devant une voyelle ou un h).
const draftOf = (key) => S.compose[key] ?? '';
const keep = (key) => ({ 'data-keep': key, oninput: (e) => { S.compose[key] = e.target.value; } });

function threadChip(t) {
  if (t.kind === 'agreement') {
    const st = agreementState(t);
    if (st === 'approved') return h('span', { class: 'chip ok' }, 'Accord donné');
    if (st === 'done') return h('span', { class: 'chip ok' }, 'Terminée');
    if (st === 'declined') return h('span', { class: 'chip bad' }, 'Pas d’accord');
    if (st === 'withdrawn') return h('span', { class: 'chip' }, 'Retirée');
    if (t.myTurn) return h('span', { class: 'chip wait' }, t.mine ? 'Question à régler' : 'Votre accord ?');
    return h('span', { class: 'chip' }, `En attente ${deName(t.mine ? other().display_name : nameOf(t.author))}`);
  }
  if (t.status === 'resolved') return h('span', { class: 'chip ok' }, KIND[t.kind].done);
  if (t.status === 'withdrawn') return h('span', { class: 'chip' }, 'Retirée');
  if (t.mine) return t.askerTurn ? h('span', { class: 'chip wait' }, 'Réponse à valider') : h('span', { class: 'chip' }, `En attente ${deName(other().display_name)}`);
  return t.myTurn ? h('span', { class: 'chip wait' }, t.kind === 'task' ? 'À faire' : 'À vous de répondre') : h('span', { class: 'chip' }, `En attente ${deName(nameOf(t.author))}`);
}
function linkedEntry(t) {
  return t.entryHead ? (S.view.items.find((x) => x.id === t.entryHead) || S.view.voided.find((x) => x.id === t.entryHead)) : null;
}
// Aperçu du dernier message, comme dans une boîte de réception.
function threadPreview(t) {
  const last = t.posts.at(-1);
  if (!last) return t.body ? `${t.mine ? 'Vous' : nameOf(t.author)} : ${t.body}` : (t.mine ? 'Pas encore de réponse' : `${KIND[t.kind].one} ${deName(nameOf(t.author))}`);
  const who = last.author === S.user.id ? 'Vous' : nameOf(last.author);
  if (last.kind === 'reply') return `${who} : ${last.body}`;
  if (last.kind === 'approved') return who === 'Vous' ? 'Vous avez donné votre accord' : `${who} a donné son accord`;
  if (last.kind === 'declined') return `${who === 'Vous' ? 'Vous n’êtes' : `${who} n’est`} pas d’accord : ${last.body}`;
  if (t.kind === 'agreement') return `${who} ${{ resolved: 'a marqué la demande comme terminée', withdrawn: 'a retiré la demande', reopened: 'a rouvert la demande' }[last.kind]}`;
  return `${who} ${{ resolved: t.kind === 'task' ? 'a marqué la tâche comme faite' : 'a marqué la question comme répondue', withdrawn: 'a retiré la demande', reopened: 'a rouvert la demande' }[last.kind]}`;
}
function threadRow(t, { hideCategory = false } = {}) {
  const e = linkedEntry(t);
  const waiting = t.kind === 'agreement' && agreementState(t) === 'waiting';
  const tags = [t.kind === 'task' ? 'Tâche' : t.kind === 'agreement' ? `Accord · ≈\u00a0${formatEuros(t.amount_cents)}` : 'Question', hideCategory ? null : t.category,
    t.due_on && t.status === 'open' && (t.kind === 'task' || waiting) ? `${waiting ? 'réponse avant le' : 'pour le'} ${fmtDay(t.due_on)}` : null,
    e ? `sur « ${e.kind === 'settlement' ? 'Remboursement' : e.kind === 'pension' ? itemTitle(e) : e.description} »` : null].filter(Boolean).join(' · ');
  return h('li', { class: `item thread ${t.status}${t.myTurn ? ' turn' : ''}${isWide() && S.tab === 'questions' && S.sheet?.type === 'thread' && S.sheet.id === t.id ? ' on' : ''}` },
    h('button', { class: 'item-btn', type: 'button', 'data-keep': `thread:${t.id}`, 'aria-label': `${t.title}${t.myTurn ? ' (à vous)' : ''}`, onclick: () => { S.sheet = { type: 'thread', id: t.id }; render(); } },
      avatar(memberOf(t.author)),
      h('div', { class: 'item-main' },
        h('span', { class: 'item-title' }, t.title),
        h('span', { class: 'preview' }, threadPreview(t)),
        tags ? h('span', { class: 'item-sub' }, tags) : null),
      h('div', { class: 'item-side' },
        h('span', { class: 'when' }, fmtWhen(t.lastActivity)),
        t.myTurn ? h('span', { class: 'turn-dot', title: 'À vous' }) : t.status !== 'open' || t.kind === 'agreement' ? threadChip(t) : null)));
}

const GROUPED = '*groupes';   // valeur du menu Catégorie : toutes, regroupées
function viewQuestions() {
  if (!S.threadsAvailable) {
    return h('section', { class: 'panel' }, h('h2', {}, 'Échanges'),
      h('p', {}, 'Cette fonctionnalité n’est pas encore activée dans la base de données.'),
      h('p', { class: 'muted' }, 'La personne qui administre le projet Supabase doit exécuter une fois le fichier supabase/migrations/002_questions.sql (voir le README).'));
  }
  const tv = S.tview;
  const f = S.qfilter;
  const byStatus = tv.list.filter((t) => (f === 'open' ? t.status === 'open' : t.status !== 'open'));
  // Filtre par catégorie : seules celles présentes, avec le nombre de fils dans l'onglet affiché.
  // « Toutes, par catégorie » : regroupées, dans l'ordre des catégories.
  const present = CATEGORIES.filter((c) => tv.list.some((t) => t.category === c));
  const grouped = S.qcat === GROUPED && present.length > 1;
  const cat = present.includes(S.qcat) ? S.qcat : '';
  const list = cat ? byStatus.filter((t) => t.category === cat) : byStatus;
  const groups = grouped ? present.map((c) => ({ c, items: list.filter((t) => t.category === c) })).filter((g) => g.items.length) : [];
  return h('div', { class: 'stack' },
    h('div', { class: 'page-head' }, isWide() ? h('h1', { class: 'page-title' }, 'Échanges') : null,
      locked() ? h('p', { class: 'muted small' }, lockedText()) : h('div', { class: 'new-kinds' }, [['question', 'chat', 'Poser une question'], ['task', 'task', 'Confier une tâche'],
        S.agreementsAvailable ? ['agreement', 'agree', 'Demander un accord'] : null].filter(Boolean).map(([k, ic, label]) =>
        h('button', { type: 'button', class: 'new-kind', onclick: () => { S.compose['new:kind'] = k; S.sheet = { type: 'new-thread' }; render(); } }, icon(ic, 22), h('span', {}, label))))),
    h('div', { class: 'seg', role: 'tablist' },
      [['open', `En cours (${tv.openCount})`], ['closed', 'Terminés']].map(([k, label]) =>
        h('button', { type: 'button', class: f === k ? 'on' : '', 'aria-pressed': String(f === k), onclick: () => { S.qfilter = k; render(); } }, label))),
    present.length > 1 ? h('label', { class: 'field cat-filter' }, h('span', { class: 'lbl' }, 'Catégorie'),
      h('select', { name: 'qcat', onchange: (ev) => { S.qcat = ev.target.value; LS.set('qcat', S.qcat); render(); } },
        h('option', { value: '', selected: !cat && !grouped }, 'Toutes'),
        h('option', { value: GROUPED, selected: grouped }, 'Toutes, par catégorie'),
        present.map((c) => h('option', { value: c, selected: cat === c }, `${c} (${byStatus.filter((t) => t.category === c).length})`)))) : null,
    !list.length ? null
      : grouped ? groups.map((g) => h('section', { class: 'month-group cat-group' },
        h('h2', { class: 'month-head' }, h('span', {}, g.c), h('span', {}, String(g.items.length))),
        h('ul', { class: 'list' }, g.items.map((t) => threadRow(t, { hideCategory: true })))))
      : h('ul', { class: 'list' }, list.map(threadRow)),
    list.length ? null
      : cat ? h('p', { class: 'muted' }, `Il n’y a rien dans la catégorie « ${cat} ».`)
      : h('p', { class: 'muted' }, f === 'open'
        ? ended() ? 'Aucun échange n’était en cours à la fermeture.' : 'Aucun échange en cours. Vous pouvez par exemple demander : « As-tu pris rendez-vous chez le médecin ? » La personne qui ouvre un échange est la seule à pouvoir le clore.'
        : 'Aucun échange terminé.'));
}

function newThreadSheet() {
  const entry = S.sheet.entryId ? (S.view.items.find((x) => x.id === S.sheet.entryId) || S.view.voided.find((x) => x.id === S.sheet.entryId)) : null;
  const kind = entry && draftOf('new:kind') === 'agreement' ? 'question' : draftOf('new:kind') || 'question';     // pas d'accord sur une dépense déjà faite
  const cat = draftOf('new:cat') || entry?.category || 'Autre';
  const o = other();
  const agree = kind === 'agreement';
  const agreed = () => String(myAgreedShare(draftOf('new:cat') || cat));      // partage convenu pour la catégorie
  // Demande d'accord : parts estimées en direct, d'après le montant prévu et le partage.
  const parts = h('span', { class: 'hint' }, '');
  const upd = (ev) => {     // les champs gardent leur saisie dans S.compose (keep) avant que l'événement remonte au formulaire
    if (!agree) return;
    const cents = parseEuros(draftOf('new:amount'));
    const field = ev?.currentTarget.elements.t_share;
    if (field && !draftOf('new:share') && ev.target !== field) field.value = agreed();
    const share = Math.min(100, Math.max(0, Number(draftOf('new:share') || agreed())));
    parts.textContent = cents ? `Votre part : ≈\u00a0${formatEuros(Math.round(cents * share / 100))}, celle ${deName(o.display_name)} : ≈\u00a0${formatEuros(cents - Math.round(cents * share / 100))}.`
      : '50 % = moitié-moitié.';
  };
  upd();
  const kinds = [['question', 'Question'], ['task', 'Tâche'], S.agreementsAvailable && !entry ? ['agreement', 'Accord'] : null].filter(Boolean);
  return sheetWrap(h('h2', {}, entry ? `Question sur ${{ expense: 'une dépense', income: 'un revenu', settlement: 'un remboursement', pension: 'un versement de pension' }[entry.kind]}`
    : agree ? 'Demande d’accord' : kind === 'task' ? 'Nouvelle tâche' : 'Nouvelle question'),
    entry ? h('div', { class: 'callout' }, `${itemTitle(entry)} · ${formatEuros(entry.amount_cents)} · ${fmtDay(entry.spent_on)}`) : null,
    h('div', { class: 'seg' }, kinds.map(([k, l]) =>
      h('button', { type: 'button', class: kind === k ? 'on' : '', 'aria-pressed': String(kind === k), onclick: () => { S.compose['new:kind'] = k; render(); } }, l))),
    agree ? h('p', { class: 'muted small' }, `À utiliser avant d’engager une dépense exceptionnelle. Le solde ne change pas tant que la dépense réelle n’est pas enregistrée.`) : null,
    h('form', {
      class: 'stack',
      oninput: upd, onchange: upd,
      onsubmit: (ev) => {
        ev.preventDefault();
        const fd = new FormData(ev.target);
        const row = {
          id: uuid(), household_id: S.members[0].household_id, kind,
          title: String(fd.get('t_title')).trim(),
          body: String(fd.get('t_body') || '').trim() || null,
          due_on: kind === 'task' || agree ? (String(fd.get('t_due') || '') || null) : null,
          entry_id: entry ? entry.id : null,
          category: String(fd.get('t_cat') || cat),
        };
        if (!row.title) return flash('err', ERR.threads_title_check);
        if (agree) {
          row.amount_cents = parseEuros(fd.get('t_amount'));
          if (!row.amount_cents) return flash('err', 'Montant prévu invalide (ex. 250 ou 249,90).');
          row.author_share_pct = Math.min(100, Math.max(0, Math.round(Number(fd.get('t_share')))));
        }
        busy(async () => {
          const sent = await submitRow('thread', row);
          for (const k of ['new:kind', 'new:title', 'new:body', 'new:due', 'new:cat', 'new:amount', 'new:share']) delete S.compose[k];
          S.sheet = sent ? { type: 'thread', id: row.id } : null;
          if (sent) flash('ok', `${KIND[kind].one} envoyée à ${o.display_name}.`);
        });
      },
    },
    field(kind === 'task' ? 'Que faut-il faire ?' : agree ? 'Pour quoi ?' : 'Votre question',
      h('input', { name: 't_title', required: true, maxlength: 120, autocomplete: 'off', value: draftOf('new:title'), ...keep('new:title'),
        placeholder: kind === 'task' ? 'ex. Prendre rendez-vous chez le dentiste' : agree ? 'ex. Stage de ski de février'
          : (entry ? 'ex. C’est pour quel enfant ?' : 'ex. As-tu pris rendez-vous chez le médecin ?') })),
    agree ? h('div', { class: 'row' },
      field('Montant prévu (€)', h('input', { name: 't_amount', required: true, inputmode: 'decimal', autocomplete: 'off', placeholder: 'ex. 250', value: draftOf('new:amount'), ...keep('new:amount') })),
      field('Votre part, en %', h('input', { name: 't_share', type: 'number', min: 0, max: 100, step: 1, required: true, inputmode: 'numeric', value: draftOf('new:share') || agreed(), ...keep('new:share') }))) : null,
    agree ? parts : null,
    field(agree ? 'Précisions (facultatif)' : 'Détails (facultatif)', h('textarea', { name: 't_body', rows: 3, maxlength: 2000, value: draftOf('new:body'), ...keep('new:body'),
      placeholder: agree ? 'ex. Avec le club, du 10 au 14 février.' : null })),
    kind === 'task' || agree ? field(agree ? 'Réponse souhaitée avant le (facultatif)' : 'Pour le (facultatif)',
      h('input', { name: 't_due', type: 'date', min: todayLocal(), value: draftOf('new:due'), ...keep('new:due') })) : null,
    h('fieldset', { class: 'picks cats-pick' }, h('legend', {}, 'Catégorie'),
      CATEGORIES.map((c) => pick('t_cat', c, c, cat === c, { onchange: () => { S.compose['new:cat'] = c; } }))),
    h('p', { class: 'hint' }, agree
      ? `${o.display_name} pourra répondre « D’accord », ou « Pas d’accord » en expliquant pourquoi. Une fois l’accord donné, vous pourrez y rattacher une ou plusieurs dépenses, à valider comme les autres.`
      : `${o.display_name} pourra répondre. Ensuite, c’est à vous de la marquer comme ${kind === 'task' ? 'faite' : 'répondue'}, si la réponse vous convient.`),
    h('button', { class: 'btn primary', disabled: S.busy }, agree ? `Demander l’accord ${deName(o.display_name)}` : 'Envoyer')));
}

function threadSheet() {
  const t = S.tview.list.find((x) => x.id === S.sheet.id);
  if (!t) { S.sheet = null; return null; }
  const K = KIND[t.kind];
  const key = `reply:${t.id}`;
  const e = linkedEntry(t);
  const noun = NOUN[t.kind];
  const agree = t.kind === 'agreement';
  const st = agree ? agreementState(t) : null;
  const close = closeSheet;
  const send = (kind, start = '') => {
    const body = [start, draftOf(key).trim()].filter(Boolean).join(' ') || null;      // « C'est fait. » + le message éventuel
    if (kind === 'reply' && !body) return flash('err', ERR.thread_posts_reply_needs_body);
    if (kind === 'declined' && !body) { flash('err', ERR.thread_posts_decline_needs_body); return document.querySelector('textarea[name=reply]')?.focus(); }
    busy(async () => {
      const ok = await submitRow('post', { id: uuid(), thread_id: t.id, household_id: t.household_id, kind, body });
      delete S.compose[key];
      S.sheet = { type: 'thread', id: t.id, toBottom: true };   // revient en bas du fil
      if (ok && kind !== 'reply') flash('ok', { resolved: `${K.one} marquée comme ${K.done.toLowerCase()}.`, withdrawn: `${K.one} retirée.`, reopened: `${K.one} rouverte.`,
        approved: `C’est noté. ${nameOf(t.author)} peut maintenant y rattacher des dépenses.`, declined: `Réponse envoyée à ${nameOf(t.author)}.` }[kind]);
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
      const what = { resolved: `marqué la ${noun} comme ${K.done.toLowerCase()}`, withdrawn: `retiré la ${noun}`, reopened: `rouvert la ${noun}`,
        approved: `donné ${p.author === S.user.id ? 'votre' : 'son'} accord`, declined: 'répondu « Pas d’accord »' }[p.kind];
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
            h('span', { class: 'opening-tag' }, [K.one, t.category, t.due_on ? `${agree ? 'réponse avant le' : 'pour le'} ${fmtDay(t.due_on)}` : null].filter(Boolean).join(' · ')),
            h('strong', { class: 'opening-title' }, t.title),
            agree ? h('span', { class: 'opening-body' }, agreementTerms(t)) : null,
            p.body ? h('span', { class: 'opening-body' }, p.body) : null,
          ] : p.body),
        last ? h('span', { class: 'msg-meta' }, mine ? fmtTime(p.created_at) : `${nameOf(p.author)} · ${fmtTime(p.created_at)}`) : null)));
  });

  const statusBar = agree ? agreementBar(t, st, send) : t.mine
    ? h('div', { class: 'chat-actions' },
      t.status === 'open'
        ? [h('button', { type: 'button', class: `pill${t.askerTurn ? ' on' : ''}`, disabled: S.busy, onclick: () => send('resolved') }, `✓ ${K.doneVerb}`),
          h('button', { type: 'button', class: 'pill', disabled: S.busy, onclick: () => send('withdrawn'), 'aria-label': `Retirer la ${noun}` }, 'Retirer')]
        : h('button', { type: 'button', class: 'pill', disabled: S.busy, onclick: () => send('reopened') }, `Rouvrir la ${noun}`))
    : t.status === 'open' && t.kind === 'task' && t.myTurn ? h('div', { class: 'chat-actions' },
      // Une simple réponse : la personne qui a confié la tâche garde le dernier mot pour la clore.
      h('button', { type: 'button', class: 'pill on', disabled: S.busy, onclick: () => send('reply', 'C’est fait.') }, '✓ C’est fait'),
      h('p', { class: 'chat-note' }, `${nameOf(t.author)} pourra alors la marquer comme faite.`))
    : (t.status === 'open' ? h('p', { class: 'chat-note' }, `C’est à ${nameOf(t.author)} de marquer cette ${t.kind === 'task' ? 'tâche comme faite' : 'question comme répondue'}.`) : null);

  const ta = h('textarea', { name: 'reply', rows: 1, maxlength: 2000, placeholder: 'Message', 'aria-label': t.mine ? 'Votre message' : 'Votre réponse',
    value: draftOf(key), ...keep(key),
    onkeydown: (ev) => {   // Entrée envoie sur ordinateur ; Maj+Entrée = retour à la ligne. Sur mobile, Entrée = retour à la ligne.
      if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && matchMedia('(pointer: fine)').matches) { ev.preventDefault(); send('reply'); }
    } });
  const grow = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 160)}px`; };
  ta.addEventListener('input', grow);
  queueMicrotask(grow);

  return h('div', { class: 'overlay chat-overlay', onclick: (ev) => { if (ev.target === ev.currentTarget) close(); } },
  h('div', { class: 'sheet chat-sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': t.title },
    h('header', { class: 'chat-head' },
      h('button', { type: 'button', class: 'back', 'aria-label': 'Retour', onclick: close }, '‹'),
      h('div', { class: 'chat-head-main' },
        h('span', { class: 'chat-title' }, t.title),
        h('span', { class: 'chat-sub' }, threadChip(t), ` ${K.one} ${t.mine ? 'de vous' : deName(nameOf(t.author))}`)),
      avatar(other())),
    e ? h('button', { type: 'button', class: 'chat-entry', onclick: () => { S.sheet = { type: 'detail', id: e.id }; render(); } },
      h('span', {}, `À propos de : ${itemTitle(e)}`), h('span', { class: 'amount' }, formatEuros(e.amount_cents))) : null,
    agree && (st === 'approved' || st === 'done') ? agreementSpendPanel(t, st) : null,
    h('ul', { class: 'chat', 'aria-live': 'polite' }, nodes),
    locked() ? h('div', { class: 'chat-foot' }, h('p', { class: 'chat-note' }, lockedText())) : h('div', { class: 'chat-foot' },
      statusBar,
      h('form', { class: 'composer', onsubmit: (ev) => { ev.preventDefault(); send('reply'); } },
        ta,
        h('button', { class: 'send', disabled: S.busy, 'aria-label': 'Envoyer' }, '↑')))));
}

// ---------------------------------------------------------------- accord avant de dépenser
// « ≈ 250,00 € · moitié-moitié » (parts du point de vue de l'utilisateur).
function agreementTerms(t) {
  const mineShare = t.mine ? t.author_share_pct : 100 - t.author_share_pct;
  const myPart = Math.round(t.amount_cents * mineShare / 100);
  return `≈\u00a0${formatEuros(t.amount_cents)} prévus · ${mineShare === 50 ? 'moitié-moitié' : `${mineShare} % pour vous`} · votre part ≈\u00a0${formatEuros(myPart)}`;
}
// Écart entre les dépenses rattachées et le montant prévu, en mots.
function agreementGap(sp) {
  if (!sp.items.length) return 'Aucune dépense n’y est rattachée pour l’instant';
  if (sp.overCents > 0) return `${formatEuros(sp.overCents)} au-dessus de l’accord`;
  if (sp.overCents < 0) return `Dans l’accord (${formatEuros(-sp.overCents)} de moins que prévu)`;
  return 'Exactement le montant prévu';
}
function agreementSpendPanel(t, st) {
  const sp = agreementSpend(t, S.view.items);
  return h('section', { class: 'agreement-panel' },
    h('div', { class: 'agreement-sum' },
      h('span', {}, `Dépensé : ${formatEuros(sp.spentCents)} sur ≈\u00a0${formatEuros(t.amount_cents)}`),
      h('span', { class: `chip ${sp.overCents > 0 ? 'wait' : sp.items.length ? 'ok' : ''}` }, sp.overCents > 0 ? `${formatEuros(sp.overCents)} au-dessus` : sp.items.length ? 'Dans l’accord' : 'Rien pour l’instant')),
    sp.items.length ? h('ul', { class: 'plain agreement-items' }, sp.items.map((it) => h('li', {},
      h('button', { type: 'button', class: 'link-like', onclick: () => { S.sheet = { type: 'detail', id: it.id }; render(); } },
        `${fmtDay(it.spent_on)} · ${it.description} · ${formatEuros(it.amount_cents)} (${isMine(it) ? 'vous' : nameOf(it.author)}${it.status === 'pending' ? ', à valider' : it.status === 'contested' ? ', pas d’accord' : ''})`)))) : null,
    st === 'approved' && !locked() ? btn('Saisir une dépense de cet accord', () => startAgreementExpense(t), 'btn primary') : null);
}
// Une dépense pré-remplie et rattachée à l'accord (montant : ce qui reste du prévu).
function startAgreementExpense(t) {
  const left = t.amount_cents - agreementSpend(t, S.view.items).spentCents;
  S.addFrom = S.tab === 'add' ? S.addFrom : S.tab;
  S.draft = { kind: 'expense', description: t.title.slice(0, 200), category: t.category,
    author_share_pct: t.mine ? t.author_share_pct : 100 - t.author_share_pct, agreement_id: t.id,
    amount_cents: left > 0 ? left : null, _more: false };
  S.ctx.kind = 'expense'; S.tab = 'add'; S.sheet = null; render();
}
// Boutons du fil d'une demande d'accord : l'autre répond ; l'auteur termine, retire ou rouvre.
function agreementBar(t, st, send) {
  const pill = (label, kind, on = false) => h('button', { type: 'button', class: `pill${on ? ' on' : ''}`, disabled: S.busy, onclick: () => send(kind) }, label);
  if (!t.mine) {
    if (st === 'waiting' && t.status === 'open') {
      return h('div', {}, h('div', { class: 'chat-actions' }, pill('✓ D’accord', 'approved', true), pill('Pas d’accord', 'declined')),
        h('p', { class: 'chat-note' }, 'Si vous n’êtes pas d’accord, expliquez d’abord pourquoi dans le message. Si vous avez une question, écrivez-la simplement.'));
    }
    return st === 'approved' ? h('p', { class: 'chat-note' }, `Vous avez donné votre accord. Vous et ${nameOf(t.author)} pouvez maintenant y rattacher des dépenses.`) : null;
  }
  if (st === 'waiting') return h('div', { class: 'chat-actions' }, pill('Retirer la demande', 'withdrawn'));
  if (st === 'approved') return h('div', { class: 'chat-actions' }, pill(`✓ ${KIND.agreement.doneVerb}`, 'resolved'), pill('Annuler', 'withdrawn'));
  if (st === 'declined') return h('p', { class: 'chat-note' }, 'Cette demande a été refusée. Vous pourrez toujours en faire une nouvelle si la situation change.');
  return h('div', { class: 'chat-actions' }, pill('Rouvrir la demande', 'reopened'));
}
// Accueil : une demande d'accord qui attend MA réponse, avec le montant et ma part.
function agreementCard(t) {
  return h('li', { class: 'item todo-card agreement-card' },
    h('button', { type: 'button', class: 'item-btn', onclick: () => { S.sheet = { type: 'thread', id: t.id }; render(); } },
      avatar(memberOf(t.author)),
      h('div', { class: 'item-main' },
        h('span', { class: 'item-sub' }, `${nameOf(t.author)} demande votre accord`),
        h('span', { class: 'item-title' }, t.title),
        h('span', { class: 'item-sub' }, [t.category, t.due_on ? `réponse avant le ${fmtDay(t.due_on)}` : null].filter(Boolean).join(' · ')),
        h('span', { class: 'item-sub' }, agreementTerms(t)))),
    h('div', { class: 'todo-actions' },
      btn('D’accord', () => busy(async () => {
        const ok = await submitRow('post', { id: uuid(), thread_id: t.id, household_id: t.household_id, kind: 'approved', body: null });
        if (ok) flash('ok', `C’est noté. ${nameOf(t.author)} peut maintenant y rattacher des dépenses.`);
      }), 'ok'),
      btn('Refuser ou poser une question', () => { S.sheet = { type: 'thread', id: t.id }; render(); }, 'btn')));
}

function viewMain() {
  const todo = suspended() ? 0 : S.view.items.filter((i) => i.status === 'pending' && !isMine(i)).length;
  const tabs = [['home', 'Accueil', todo, 'home'], ['journal', 'Dépenses', 0, 'list'], ['add'], ['questions', 'Échanges', S.tview?.myTurnCount, 'chat'], ['settings', 'Réglages', 0, 'gear']].filter(([k]) => k !== 'add' || !locked());
  const adding = S.tab === 'add';
  const wide = isWide();
  // Sur ordinateur, le menu a la place d'un bouton de plus ; sur téléphone, l'agenda prend celle des Réglages, ouverts par le prénom en haut.
  if (custodyOn()) tabs.splice(tabs.length - 1, wide ? 0 : 1, ['custody', 'Agenda', custodyWaiting().length, 'calendar']);
  // Pendant un ajout, la version large garde les dépenses à côté du formulaire.
  const current = !adding ? S.tab : wide ? 'journal' : S.addFrom || 'journal';
  const VIEWS = { home: viewHome, journal: viewJournal, questions: viewQuestions, add: viewAdd, settings: viewSettings, custody: viewCustody };
  const nav = () => h('nav', { class: `tabbar${locked() ? ' four' : ''}`, 'aria-label': 'Navigation' }, tabs.map(([k, label, n, ic]) => k === 'add'
    ? h('button', { type: 'button', class: 'tab-add', 'aria-label': 'Ajouter une dépense ou un remboursement', onclick: () => openAdd('expense') }, icon('plus', 24), wide ? h('span', {}, 'Ajouter') : null)
    : h('button', { type: 'button', 'data-tab': k, class: current === k ? 'on' : '', 'aria-current': current === k ? 'page' : null, onclick: () => goTab(k) },
      h('span', { class: 'tab-ic' }, icon(ic, 22), n ? h('span', { class: 'badge' }, n) : null), h('span', {}, label))));
  if (wide) {
    const pane = current === 'journal' && S.bilan ? null : PANE_LABEL[current];      // Bilan : toute la largeur
    // Formulaire ouvert : la liste reste lisible mais inactive, pour ne pas perdre la saisie d'un clic.
    return h('div', { class: `shell wide${pane ? ' with-pane' : ''}` },
      h('div', { class: 'rail' }, logoMark(44), nav(), h('span', { class: 'who' }, avatar(S.me), S.me.display_name)),
      h('main', { class: `content tab-${current}`, inert: adding }, current === 'home' ? updateNote() : null, VIEWS[current]()),
      pane ? h('aside', { class: 'pane', 'aria-label': adding ? 'Ajouter' : pane }, adding ? h('div', { class: 'pane-scroll', 'data-key': 'add' }, viewAdd()) : null) : null);
  }
  // L'ajout s'affiche en plein écran : ni en-tête ni barre du bas, le bouton d'envoi est fixé en bas.
  return h('div', { class: `shell${adding ? ' adding' : ''}` },
    adding ? null : h('header', { class: 'top' }, brand(), h('button', { type: 'button', 'data-tab': 'settings', class: `who${current === 'settings' ? ' on' : ''}`, 'aria-label': `Réglages (${S.me.display_name})`, 'aria-current': current === 'settings' ? 'page' : null, onclick: () => goTab('settings') },
      icon('gear', 18), h('span', { class: 'who-name' }, S.me.display_name), avatar(S.me))),
    h('main', { class: 'content' }, S.tab === 'home' ? updateNote() : null, VIEWS[S.tab]()),
    adding ? null : nav());
}
function goTab(k) {
  S.draft = null; S.sheet = null; S.paneClosed = false;
  if (S.tab !== k) { clearSearch(); S.fcat = ''; }
  S.tab = k; S.bilan = false; S.month = ''; render();
}

// ---------------------------------------------------------------- volet de la version large
const PANE_LABEL = { journal: 'Détail', questions: 'Conversation' };
// L'onglet dont le volet accueille cette feuille ; null : elle reste une fenêtre (relevé, import, pension…).
function paneTab(sheet) {
  if (['detail', 'review', 'void'].includes(sheet.type)) return 'journal';
  if (sheet.type === 'thread') return 'questions';
  if (sheet.type === 'new-thread') return sheet.entryId ? 'journal' : 'questions';
  return null;
}
const nextTodo = (list = S.view.items) => list.find((i) => i.status === 'pending' && !isMine(i));
// Avant l'affichage : une fiche demandée depuis l'accueil ouvre Dépenses ; sinon le volet montre
// d'office ce qui vous attend, ou la première ligne.
function settlePane() {
  if (S.screen !== 'main' || !isWide()) return;
  if (S.sheet) {
    const tab = paneTab(S.sheet);
    if (tab) { S.tab = tab; S.bilan = false; S.paneClosed = false; }
    return;
  }
  if (S.paneClosed || S.tour) return;
  if (S.tab === 'journal' && !S.bilan) {
    const { list } = journalData();
    const it = nextTodo(list) || list[0];
    if (it) S.sheet = { type: 'detail', id: it.id, auto: true };
  } else if (S.tab === 'questions' && S.threadsAvailable && S.tview) {
    const list = S.tview.list.filter((t) => (t.status === 'open') === (S.qfilter === 'open') && (!S.tview.list.some((x) => x.category === S.qcat) || t.category === S.qcat));
    const t = list.find((x) => x.myTurn) || list[0];
    if (t) S.sheet = { type: 'thread', id: t.id, auto: true };
  }
}
// Rien d'ouvert : le mois et les catégories pour Dépenses, une invitation à choisir pour Échanges.
function paneDefault() {
  if (S.tab !== 'journal') return h('p', { class: 'muted' }, 'Choisissez un échange pour lire la conversation.');
  const { items, childSuffix, q } = journalData();
  return h('div', { class: 'stack' }, q ? null : monthSummary(items, childSuffix),
    !q && items.some((i) => i.kind === 'expense') ? categoryChart(items, childSuffix) : null,
    h('p', { class: 'muted' }, 'Choisissez une ligne pour voir le détail.'));
}

// ---------------------------------------------------------------- visite guidée
// Quelques bulles qui montrent les vrais éléments de l'écran, une fois par appareil
// (relançable dans Réglages). Pour le second parent, après l'écran de bienvenue.
function tourSteps() {
  const o = other();
  const pending = isInviteePending();
  return [
    { title: `Bienvenue, ${S.me.display_name} !`, text: 'Voici une courte visite de l’application. Vous pouvez la passer et la revoir plus tard dans les Réglages.' },
    { sel: '.balance', title: 'Qui doit combien', text: `Ce montant ne tient compte que de ce que vous avez validé tous les deux. Ce qui est encore à valider est indiqué juste en dessous.` },
    { sel: '.tab-add', title: 'Noter une dépense', text: `Appuyez sur +, puis indiquez le montant et à quoi il correspond. ${o.display_name} n’aura plus qu’à valider. C’est aussi là que vous notez un remboursement.` },
    { sel: '.tabbar [data-tab=journal]', title: 'Les dépenses', text: `Vous retrouvez ici tout ce qui a été noté. Quand ${o.display_name} ajoute quelque chose, c’est à vous de valider ou de répondre « Pas d’accord ». Vous le retrouvez aussi sur l’accueil.` },
    { sel: '.tabbar [data-tab=questions]', title: 'Les échanges', text: 'Vous pouvez demander une précision sans refuser une dépense (« La mutuelle l’a remboursée ? »), confier une tâche (« Peux-tu prendre rendez-vous ? ») ou demander un accord avant une grosse dépense, puis suivre la réponse.' },
    custodyOn() ? { sel: '.tabbar [data-tab=custody]', title: 'L’agenda de garde', text: `${pending ? `Dès que ${o.display_name} vous aura rejoint, fixez` : 'Fixez'} à deux chez qui sont les enfants, vacances comprises. Un changement se demande, et ne compte que si l’autre l’accepte.` } : null,
    { sel: '[data-tab=settings]', title: 'Réglages', text: (isWide() ? '' : 'Votre prénom ouvre les réglages. ') + (pending
      ? `Vous pouvez y télécharger une sauvegarde chaque mois. Pour inviter ou relancer ${o.display_name}, le bouton est sur l’accueil.`
      : 'Vous pouvez y télécharger une sauvegarde chaque mois et revoir cette visite.') },
  ].filter((s) => s && (s.sel !== '.tab-add' || !locked()));
}
// ---------------------------------------------------------------- installation sur l'écran d'accueil
// Chrome, Edge, Samsung Internet (Android et ordinateur) : le navigateur propose l'installation ;
// on garde son invitation pour notre bouton « Installer ». iPhone / iPad, Safari sur Mac et
// Firefox sur Android n'en ont pas : on explique le geste. Rien une fois l'application ouverte
// depuis son icône (display-mode standalone).
let installPrompt = null;
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installPrompt = e; if (S.screen === 'main') render(); });
addEventListener('appinstalled', () => { installPrompt = null; if (S.screen === 'main') render(); });
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
function installPlatform() {
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';   // iPad : se dit « Macintosh »
  if (installPrompt) return 'prompt';
  if (/Android/.test(ua)) return /Firefox/.test(ua) ? 'firefox-android' : 'android';
  if (/Macintosh/.test(ua) && /Safari\//.test(ua) && !/Chrome|Chromium|Edg|Firefox|OPR/.test(ua)) return 'mac-safari';
  return null;      // ordinateur sans invitation : déjà installée, ou navigateur qui ne sait pas (Firefox)
}
async function promptInstall() {
  const e = installPrompt;
  if (!e) return;
  installPrompt = null;                       // une invitation ne sert qu'une fois
  try { await e.prompt(); const { outcome } = await e.userChoice; if (outcome === 'accepted') flash('ok', 'L’application est installée. Ouvrez-la depuis son icône.'); }
  catch { /* refusée par le navigateur */ }
  render();
}
// Le geste à faire, selon l'appareil (null : rien à proposer ici).
function installHow(platform) {
  const relogin = 'La première fois que vous l’ouvrirez depuis l’icône, il faudra vous reconnecter avec le code reçu par e-mail, puis le code de sécurité.';
  switch (platform) {
    case 'prompt': return { lead: 'Votre navigateur peut l’installer directement.', button: true };
    case 'ios': return { lead: 'Sur iPhone ou iPad :', steps: [
      h('span', {}, 'Touchez ', h('span', { class: 'inline-icon' }, icon('share', 16)), ' « Partager » (en bas de Safari, ou dans le menu « … »).'),
      'Choisissez « Sur l’écran d’accueil », puis « Ajouter ».'], note: relogin };
    case 'mac-safari': return { lead: 'Sur Mac, avec Safari :', steps: ['Menu « Fichier », puis « Ajouter au Dock ».'], note: relogin };
    case 'firefox-android': return { lead: 'Avec Firefox :', steps: ['Ouvrez le menu ⋮ (en haut ou en bas à droite).', 'Choisissez « Installer » ou « Ajouter à l’écran d’accueil ».'] };
    case 'android': return { lead: 'Sur Android :', steps: ['Ouvrez le menu ⋮ du navigateur.', 'Choisissez « Installer l’application » ou « Ajouter à l’écran d’accueil ».'] };
    default: return null;
  }
}
function installBody(how) {
  return [
    h('p', {}, how.lead),
    how.button ? btn('Installer', promptInstall, 'primary') : null,
    how.steps ? h('ol', { class: 'steps' }, how.steps.map((x) => h('li', {}, x))) : null,
    how.note ? h('p', { class: 'muted small' }, how.note) : null,
  ];
}
const INSTALL_WHY = 'L’application s’ouvre alors depuis une icône, en plein écran, et reste consultable sans connexion.';
// Accueil : une carte, tant qu'elle n'a pas été masquée sur cet appareil.
function installCard() {
  if (isStandalone() || LS.get('installHidden', false)) return null;
  const how = installHow(installPlatform());
  if (!how) return null;
  // Un conseil de l'application, pas un élément des comptes : style à part, et en bas de l'accueil.
  return h('section', { class: 'install-card', 'aria-labelledby': 'install-h' },
    h('button', { type: 'button', class: 'install-close', 'aria-label': 'Plus tard', title: 'Plus tard',
      onclick: () => { LS.set('installHidden', true); flash('ok', 'C’est noté. Vous retrouverez la marche à suivre dans les Réglages.'); render(); } }, icon('cross', 16)),
    h('p', { class: 'install-tag' }, 'Conseil'),
    h('h2', { id: 'install-h' }, icon('install', 20), 'Gardez l’application à portée de main'),
    h('p', { class: 'small' }, INSTALL_WHY),
    installBody(how));
}
// Réglages : toujours là (sauf dans l'application installée).
function installPanel() {
  if (isStandalone()) return null;
  const how = installHow(installPlatform());
  return h('section', { class: 'panel install-panel' }, h('h2', {}, 'Installer l’application'),
    h('p', { class: 'muted small' }, INSTALL_WHY),
    how ? installBody(how)
      : h('p', {}, 'Sur ordinateur, Chrome et Edge proposent l’installation par une icône dans la barre d’adresse. Si elle n’y est pas, l’application est peut-être déjà installée. Firefox ne permet pas d’installer l’application : ajoutez plutôt la page à vos favoris. Sur téléphone, ouvrez cette page dans le navigateur principal : Safari sur iPhone, Chrome sur Android.'));
}

function startTour() { S.tourPending = false; S.sheet = null; S.tab = 'home'; S.tour = { i: 0 }; scrollTo(0, 0); render(); }
addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape' || ev.isComposing || ev.defaultPrevented) return;
  if (S.tour) endTour();
  else if (root.querySelector(':scope > .overlay')) closeSheet();      // une fenêtre ; le volet, lui, reste
});
function endTour() { S.tour = null; LS.set(`toured:${S.user.id}`, true); render(); }
function tourView() {
  const steps = tourSteps();
  const i = S.tour.i;
  const st = steps[i];
  const last = i === steps.length - 1;
  const target = st.sel ? root.querySelector(st.sel) : null;
  const r = target?.getBoundingClientRect();
  const pad = 6;
  // Positions posées via element.style (la CSP interdit l'attribut style).
  const hole = r ? h('div', { class: 'tour-hole' }) : null;
  if (hole) Object.assign(hole.style, { top: `${r.top - pad}px`, left: `${r.left - pad}px`, width: `${r.width + 2 * pad}px`, height: `${r.height + 2 * pad}px` });
  const bubble = h('div', { class: 'tour-bubble' });
  // Bulle sous la cible si elle est en haut de l'écran, au-dessus sinon.
  if (r && r.top + r.height / 2 < innerHeight / 2) bubble.style.top = `${r.bottom + pad + 12}px`;
  else if (r) bubble.style.bottom = `${innerHeight - r.top + pad + 12}px`;
  if (r && target.closest('.rail')) {           // version large : à droite du menu
    bubble.classList.add('beside');
    Object.assign(bubble.style, { top: `${r.top}px`, bottom: 'auto', left: `${r.right + pad + 14}px` });
  }
  return h('div', { class: `tour${r ? '' : ' no-target'}`, role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': 'tour-t' },
    hole || h('div', { class: 'tour-dim' }),
    withKids(bubble,
      h('p', { class: 'tour-count muted small' }, i ? `${i} / ${steps.length - 1}` : ''),
      h('h2', { id: 'tour-t' }, st.title),
      h('p', {}, st.text),
      h('div', { class: 'row' },
        last ? null : h('button', { type: 'button', class: 'btn link tour-skip', onclick: endTour }, 'Passer'),
        h('button', { type: 'button', class: 'btn primary tour-next', autofocus: true, onclick: () => (last ? endTour() : (S.tour.i += 1, render())) },
          last ? 'C’est parti' : i ? 'Suivant' : 'Commencer'))));
}
const withKids = (node, ...kids) => { node.append(...kids.filter(Boolean)); return node; };
// La position de la bulle dépend de la taille de l'écran.
addEventListener('resize', () => { if (S.tour) render(); });

// ---------------------------------------------------------------- bouton « retour » du téléphone
// Chaque onglet, fiche ou formulaire ouvert ajoute une étape à l'historique du navigateur ; « retour »
// la referme au lieu de quitter l'application. Le détail des étapes reste en mémoire (rien des
// données dans l'historique). Revenir à une étape déjà passée, par un bouton de l'application,
// recule jusqu'à elle : l'historique ne grossit pas, et depuis l'accueil « retour » quitte.
const RUN = uuid();                      // les étapes d'avant un rechargement ne sont plus connues
const trail = { steps: [], at: -1, moving: false };
// Étapes où l'on ne revient pas une fois terminées (formulaires) : la suivante les remplace.
const ONCE = ['review', 'void', 'new-thread', 'rec-edit', 'pension-pay', 'review-all', 'import', 'invite', 'welcome', 'custody-change', 'custody-refuse', 'custody-link'];
function currentStep() {
  if (S.screen === 'mfa-enroll' && S.ctx.returnTo) return { key: 'mfa-enroll', once: true };
  if (S.screen !== 'main') return { key: 'out', out: true };
  const sheet = S.sheet && !(isWide() && paneTab(S.sheet)) ? S.sheet : null;      // le volet n'est pas une étape
  return { key: `${S.tab}${S.tab === 'journal' && S.bilan ? ':bilan' : ''}${sheet ? `|${sheet.type}:${sheet.id ?? sheet.entryId ?? ''}` : ''}`,
    once: S.tab === 'add' || ONCE.includes(sheet?.type), tab: S.tab, bilan: S.bilan, addFrom: S.addFrom, sheet };
}
function syncHistory() {
  if (trail.moving) return;                // un recul est en cours : on reprend à son arrivée (popstate)
  const step = currentStep();
  const cur = trail.steps[trail.at];
  const put = (how, at) => {
    trail.steps.length = at; trail.steps[at] = step; trail.at = at;
    history[how]({ run: RUN, at }, '');
    history.scrollRestoration = step.out ? 'auto' : 'manual';
  };
  if (!cur) return put('replaceState', 0);
  if (cur.key === step.key) { trail.steps[trail.at] = step; return; }
  // Déconnexion : on repart de la première étape.
  const back = step.out ? 0 : trail.steps.findLastIndex((s, i) => i < trail.at && s.key === step.key);
  if (back >= 0 && back < trail.at) { trail.steps[back] = step; return moveTo(back); }
  if (cur.out || step.out || cur.once) return put('replaceState', trail.at);
  put('pushState', trail.at + 1);
}
function moveTo(at) { trail.moving = true; history.go(at - trail.at); }
addEventListener('popstate', (ev) => {
  const st = ev.state;
  if (!st?.run) return;                                     // ancre de page : pas une étape
  if (st.run !== RUN) {                                     // étape d'avant un rechargement : on la passe
    trail.steps = []; syncHistory();                        // (s'il n'y a plus rien avant, elle devient la première)
    return history.back();
  }
  const was = trail.at;
  trail.at = st.at;
  if (trail.moving) { trail.moving = false; return syncHistory(); }
  const step = trail.steps[trail.at];
  if (!step) { trail.steps = []; return syncHistory(); }     // étape oubliée : l'écran actuel en prend la place
  if (step.once || step.out) return was === trail.at ? undefined : moveTo(was);      // « avancer » ne rouvre pas un formulaire
  if (S.screen !== 'main') S.ctx = {};
  Object.assign(S, { screen: 'main', draft: null, tour: null, tab: step.tab, bilan: !!step.bilan, addFrom: step.addFrom, sheet: step.sheet, paneClosed: false, keepScroll: true });
  render();
});

// ---------------------------------------------------------------- rendu
function banner() {
  const kids = [];
  if (S.offline) kids.push(h('div', { class: 'banner warn', role: 'status' }, 'Vous êtes hors ligne. Vous voyez les dernières données reçues, et vos ajouts seront envoyés dès que la connexion sera rétablie.'));
  if (S.queue.length) kids.push(h('div', { class: 'banner', role: 'status' }, `${S.queue.length > 1 ? `${S.queue.length} ajouts en attente d’envoi` : 'Un ajout en attente d’envoi'}.`));
  if (S.flash) kids.push(h('div', { class: `banner ${S.flash.type === 'err' ? 'bad' : 'ok'}`, role: S.flash.type === 'err' ? 'alert' : 'status' }, S.flash.text));
  return h('div', { class: 'banners' }, kids);
}
const SCREENS = {
  config: viewConfig, login: viewLogin, 'mfa-enroll': viewMfaEnroll, 'mfa-challenge': viewMfaChallenge,
  create: viewCreate, join: viewJoin, main: viewMain,
  boot: () => h('main', { class: 'boot' }, brand(), h('p', { class: 'muted' }, 'Chargement…')),
};
// Au doigt, donner le focus à ces champs ouvre leur sélecteur : une liste se rouvrait juste après le choix (iPhone).
const opensPicker = (n) => matchMedia('(pointer: coarse)').matches && n.matches('select, input[type=date], input[type=time], input[type=month]');
function render() {
  const y = window.scrollY;
  root.querySelectorAll('details[data-open]').forEach(noteOpen);
  document.documentElement.dataset.me = S.me?.slot ? String(S.me.slot) : '';
  // Une réponse de l'autre parent peut arriver pendant qu'on écrit : le texte est
  // conservé dans S.compose (champs data-keep), on restaure ici focus et défilement.
  const a = document.activeElement;
  const focusKey = a && root.contains(a) && !opensPicker(a) ? a.getAttribute('data-keep') : null;
  const sel = focusKey ? [a.selectionStart, a.selectionEnd] : null;
  const oldSheet = root.querySelector('.sheet');
  const sheetKey = oldSheet?.dataset.key;
  const oldOverlay = root.querySelector(':scope > .overlay');
  const hadFocus = !!oldOverlay && oldOverlay.contains(a);
  // Bouton qui ouvre la fenêtre : on y revient à la fermeture.
  const from = !oldOverlay && a?.matches?.('button') && root.contains(a) ? { cls: a.className, text: a.textContent } : null;
  const sheetTop = oldSheet?.scrollTop ?? 0;
  const oldPane = root.querySelector('.pane-scroll');
  const paneWas = oldPane ? [oldPane.dataset.key, oldPane.scrollTop] : [];
  settlePane();
  root.replaceChildren(banner(), (SCREENS[S.screen] || SCREENS.boot)());
  if (S.screen === 'main' && S.sheet) {
    const node = sheetView();
    if (node) {
      const sheet = node.querySelector('.sheet');
      const pane = paneTab(S.sheet) ? root.querySelector('.pane') : null;
      if (pane) {                                   // version large : dans le volet, plus une fenêtre
        sheet.removeAttribute('role'); sheet.removeAttribute('aria-modal');
        pane.append(sheet);
      } else root.append(node);
      const key = `${S.sheet.type}:${S.sheet.id ?? S.sheet.entryId ?? ''}`;
      sheet.dataset.key = key;
      if (key === sheetKey) sheet.classList.add('no-anim');   // pas d'animation d'ouverture à chaque rafraîchissement
      if (key === sheetKey && !S.sheet.toBottom) sheet.scrollTop = sheetTop;
      else if (S.sheet.type === 'thread') sheet.scrollTop = sheet.scrollHeight;   // fil : derniers messages
      delete S.sheet.toBottom;
      if (!pane) {
        root.querySelector('.shell').inert = true;            // Tab reste dans la fenêtre
        const title = sheet.querySelector('h2');
        if (title && !sheet.hasAttribute('aria-label')) { title.id = 'sheet-t'; sheet.setAttribute('aria-labelledby', 'sheet-t'); }
        sheet.tabIndex = -1;
        if (!oldOverlay) S.opener = from;
        if (key !== sheetKey) (sheet.querySelector('[autofocus]') || sheet).focus({ preventScroll: true });
        else if (hadFocus && !focusKey) sheet.focus({ preventScroll: true });
      }
    }
  }
  const emptyPane = root.querySelector('.pane:empty');
  if (emptyPane) emptyPane.append(h('div', { class: 'pane-scroll', 'data-key': `default:${S.tab}` }, paneDefault()));
  const paneNow = root.querySelector('.pane-scroll');
  if (paneNow && paneNow.dataset.key === paneWas[0]) paneNow.scrollTop = paneWas[1];
  if (S.screen === 'main' && S.tourPending && !S.sheet && !S.tour && S.tab === 'home') { S.tourPending = false; S.tour = { i: 0 }; }
  if (S.screen === 'main' && S.tour) {
    window.scrollTo(0, 0);
    root.append(tourView());
    root.querySelector('.tour-next')?.focus({ preventScroll: true });
    syncHistory();
    return;
  }
  if (focusKey) {
    const n = [...root.querySelectorAll('[data-keep]')].find((x) => x.getAttribute('data-keep') === focusKey);
    if (n) { n.focus({ preventScroll: true }); try { n.setSelectionRange(...sel); } catch { /* type sans sélection */ } }
  }
  // Fenêtre fermée : le focus revient au bouton qui l'avait ouverte, s'il existe encore.
  if (oldOverlay && !root.querySelector(':scope > .overlay')) {
    const o = S.opener;
    if (o && !focusKey) [...root.querySelectorAll('button')].find((x) => x.className === o.cls && x.textContent === o.text)?.focus({ preventScroll: true });
    S.opener = null;
  }
  // Une autre page s'ouvre en haut ; un retour (« Retour », ajout terminé) retrouve sa position.
  const place = S.screen !== 'main' ? S.screen : S.tab === 'settings' ? `settings:${S.part}` : S.tab === 'journal' && S.bilan ? 'bilan' : S.tab;
  if (S.shown && S.shown !== place) S.scrolls[S.shown] = y;
  window.scrollTo(0, S.shown === place ? y : S.keepScroll ? S.scrolls[place] ?? 0 : 0);
  S.shown = place; S.keepScroll = false;
  syncHistory();
}
// Évite d'effacer un formulaire en cours de saisie quand des données arrivent.
function rerender() { if (S.screen === 'main' && (S.sheet ? ['review', 'void'].includes(S.sheet.type) : S.tab === 'add')) { root.firstChild?.replaceWith(banner()); return; } render(); }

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
