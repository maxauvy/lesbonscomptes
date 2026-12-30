// Faux client Supabase (en mémoire + localStorage) pour piloter l'UI réelle.
(() => {
  const KEY = 'fake_db';
  const load = () => {
    const db = JSON.parse(localStorage.getItem(KEY) || 'null') || (window.__FAKE_SEED && structuredClone(window.__FAKE_SEED)) || { users: {}, session: null, factors: {}, members: [], invitations: [], entries: [], reviews: [], seq: 0 };
    db.threads ||= []; db.thread_posts ||= []; db.households ||= []; db.household_events ||= []; db.closure_events ||= []; db.pension_terms ||= []; db.share_rules ||= []; db.push_subscriptions ||= []; db.household_end_events ||= []; db.custody_requests ||= []; db.custody_answers ||= []; db.custody_links ||= [];
    return db;
  };
  const save = (db) => localStorage.setItem(KEY, JSON.stringify(db));
  const uid = () => crypto.randomUUID();
  const err = (message, code) => ({ data: null, error: { message, code } });
  const ok = (data) => ({ data, error: null });
  const cbs = [];
  const nowIso = (db) => new Date(Date.UTC(2026, 11, 18, 10, 0, 0) + (++db.seq) * 1000).toISOString().replace('Z', '000+00:00');
  window.supabase = { createClient() {
    const sess = () => { const db = load(); return db.session && { user: { id: db.session.uid, email: db.session.email } }; };
    const myHh = (db) => db.members.find((m) => m.user_id === db.session?.uid)?.household_id;
    const aal2 = (db) => db.session?.aal === 'aal2';
    const hhRow = (db, hid) => {
      let row = db.households.find((x) => x.id === hid);
      if (!row) {
        row = { id: hid, name: db.invitations.find((i) => i.household_id === hid)?.name || 'Famille', auto_accept_days: null, auto_accept_since: null, auto_accept_proposed_days: null, auto_accept_proposed_by: null, closed_through: null, closed_net: null, closure_proposed_through: null, closure_proposed_net: null, closure_proposed_by: null, pension_proposed_by: null, pension_proposed_payer: null, pension_proposed_amount: null, pension_proposed_from: null, pension_proposed_due_day: null, children: [], shares_proposed_by: null, shares_proposed: null };
        db.households.push(row);
      }
      if (!('ended_at' in row)) Object.assign(row, { ended_at: null, ended_net: null, end_proposed_by: null, end_proposed_net: null });
      return row;
    };
    // Clôture : version simplifiée de private.closure_totals (sans validation d'office par délai).
    const closureTotals = (db, hid, through) => {
      const h = hhRow(db, hid);
      const slot = (u) => db.members.find((m) => m.user_id === u)?.slot;
      let pending = 0, net = 0;
      for (const e of db.entries) {
        if (e.household_id !== hid || e.kind === 'void' || e.kind === 'pension' || e.spent_on > through) continue;
        if (db.entries.some((n) => n.supersedes === e.id)) continue;
        const last = db.reviews.filter((r) => r.entry_id === e.id).sort((a, b) => (a.created_at < b.created_at ? -1 : 1)).at(-1);
        const status = last ? last.decision : h.closed_through && e.spent_on <= h.closed_through ? 'accepted' : 'pending';
        if (status === 'pending') pending++;
        if (status === 'accepted') {
          const v = e.kind === 'expense' ? Math.round(e.amount_cents * (100 - e.author_share_pct) / 100) : e.kind === 'income' ? -Math.round(e.amount_cents * (100 - e.author_share_pct) / 100) : e.amount_cents;
          net += slot(e.author) === 1 ? v : -v;
        }
      }
      return { pending, net };
    };
    const childrenOk = (l) => l.length >= 1 && l.length <= 12 && l.every((n) => n && n === n.trim() && n.length <= 40 && !/[,;\n]/.test(n)) && new Set(l.map((n) => n.toLowerCase())).size === l.length;
    const isClosed = (db, hid, day) => { const c = hhRow(db, hid).closed_through; return !!c && !!day && day <= c; };
    const auth = {
      async getSession() { return { data: { session: sess() } }; },
      onAuthStateChange(cb) { cbs.push(cb); return { data: { subscription: {} } }; },
      async signInWithOtp({ email }) { const db = load(); db.pending = email; save(db); return ok({}); },
      async verifyOtp({ email, token }) {
        if (token !== '123456') return err('Token has expired or is invalid');
        const db = load();
        if (!db.users[email]) db.users[email] = { id: uid() };
        db.session = { uid: db.users[email].id, email, aal: 'aal1' }; save(db); return ok({});
      },
      async signOut() { const db = load(); db.session = null; save(db); cbs.forEach((c) => c('SIGNED_OUT')); return ok({}); },
      mfa: {
        async getAuthenticatorAssuranceLevel() {
          const db = load(); const f = (db.factors[db.session.uid] || []).some((x) => x.status === 'verified');
          return ok({ currentLevel: db.session.aal, nextLevel: f ? 'aal2' : 'aal1' });
        },
        async listFactors() { const db = load(); const all = db.factors[db.session.uid] || []; return ok({ all, totp: all.filter((x) => x.factorType === 'totp') }); },
        async enroll() {
          const db = load(); const id = uid();
          const mine = (db.factors[db.session.uid] ||= []);
          // Comme en vrai, chaque téléphone a ses propres codes : 654321 pour le premier, 210987 pour les suivants.
          mine.push({ id, status: 'unverified', factorType: 'totp', code: mine.length ? '210987' : '654321' }); save(db);
          const svg = "<svg xmlns='http://www.w3.org/2000/svg' width='200' height='200'><rect width='200' height='200' fill='white'/><path d='M10 10h60v60H10zM130 10h60v60h-60zM10 130h60v60H10z M90 90h20v20H90z' fill='black'/></svg>";
          return ok({ id, totp: { qr_code: 'data:image/svg+xml;utf8,' + encodeURIComponent(svg), secret: 'JBSWY3DPEHPK3PXP', uri: 'otpauth://totp/LesBonsComptes:test?secret=JBSWY3DPEHPK3PXP&issuer=LesBonsComptes' } });
        },
        async unenroll({ factorId }) { const db = load(); db.factors[db.session.uid] = (db.factors[db.session.uid] || []).filter((x) => x.id !== factorId); save(db); return ok({}); },
        async challengeAndVerify({ factorId, code }) {
          const db = load(); const x = (db.factors[db.session.uid] || []).find((y) => y.id === factorId);
          if (!x || code !== (x.code || '654321')) return err('Invalid TOTP code entered', 'mfa_verification_failed');
          x.status = 'verified'; db.session.totpAt = Date.now();
          db.session.aal = 'aal2'; save(db); return ok({});
        },
      },
    };
    const table = (name) => {
      const q = { name, op: 'select', rows: null, single: false, lo: 0, hi: 1e9, eq: null, patch: null };
      const run = () => {
        const db = load();
        db.recurrences ||= [];
        if (!aal2(db)) return name === 'entries' || name === 'reviews' || name === 'members' ? ok([]) : ok([]);
        const hh = myHh(db);
        if (q.op === 'update' && name === 'recurrences') {           // seul l'auteur modifie son modèle
          const r = db.recurrences.find((x) => x[q.eq[0]] === q.eq[1] && x.household_id === hh && x.author === db.session.uid);
          if (r) Object.assign(r, q.patch, { updated_at: nowIso(db) });
          save(db); return ok(null);
        }
        if (q.op === 'insert') {
          const row = { ...q.rows };
          if (hh && hhRow(db, hh).ended_at) return err('space_ended', '42501');
          if (name === 'recurrences') {
            if (!hh || row.household_id !== hh) return err('new row violates row-level security policy', '42501');
            if (db.recurrences.some((r) => r.id === row.id)) return err('duplicate', '23505');
            Object.assign(row, { author: db.session.uid, active: true, ends_on: row.ends_on ?? null, created_at: nowIso(db), updated_at: nowIso(db) });
            db.recurrences.push(row);
            save(db); return ok(null);
          }
          if (name === 'entries') {
            if (row.children && !((row.kind === 'expense' || row.kind === 'income') && childrenOk(row.children))) return err('entries_children_ok', '23514');
            if (row.recurrence_id && !db.recurrences.some((r) => r.id === row.recurrence_id && r.author === db.session.uid && r.kind === row.kind)) return err('bad_recurrence', '22023');
            if (!hh || row.household_id !== hh) return err('new row violates row-level security policy', '42501');
            if (db.entries.some((e) => e.id === row.id)) return err('duplicate', '23505');
            if (db.entries.some((e) => e.supersedes && e.supersedes === row.supersedes)) return err('entries_one_successor', '23505');
            if (row.supersedes && db.entries.find((e) => e.id === row.supersedes)?.author !== db.session.uid) return err('only_author_can_amend', '42501');
            if (row.refund_of && !db.entries.some((e) => e.id === row.refund_of && e.household_id === hh && e.kind === 'expense')) return err('bad_refund', '22023');
            if (row.agreement_id && row.kind !== 'expense') return err('entries_agreement_ok', '23514');
            if (row.agreement_id && !db.threads.some((t) => t.id === row.agreement_id && t.household_id === hh && t.kind === 'agreement'
              && db.thread_posts.some((x) => x.thread_id === t.id && x.kind === 'approved'))) return err('bad_agreement', '22023');
            if (row.kind === 'pension') {
              const t = db.pension_terms.filter((x) => x.household_id === hh && x.from_month <= row.pension_month).sort((a, b) => (a.from_month < b.from_month ? 1 : -1))[0];
              if (!t || !t.amount_cents) return err('no_pension', '22023');
              if (t.payer !== db.session.uid) return err('not_the_payer', '42501');
            }
            const prevKind = row.supersedes && db.entries.find((e) => e.id === row.supersedes)?.kind;
            if (row.kind !== 'pension' && prevKind !== 'pension' && (row.kind !== 'void' && isClosed(db, hh, row.spent_on)) || (row.supersedes && isClosed(db, hh, db.entries.find((e) => e.id === row.supersedes)?.spent_on))) return err('period_closed', '42501');
            Object.assign(row, { author: db.session.uid, created_at: nowIso(db) });
            db.entries.push(row);
          } else if (name === 'threads') {
            if (!hh || row.household_id !== hh) return err('new row violates row-level security policy', '42501');
            if (db.threads.some((t) => t.id === row.id)) return err('duplicate', '23505');
            if (!String(row.title || '').trim()) return err('threads_title_check', '23514');
            if (row.kind === 'agreement' && !(row.amount_cents >= 1 && row.author_share_pct >= 0 && row.author_share_pct <= 100)) return err('threads_agreement_ok', '23514');
            Object.assign(row, { author: db.session.uid, created_at: nowIso(db) });
            db.threads.push(row);
          } else if (name === 'thread_posts') {
            const t = db.threads.find((x) => x.id === row.thread_id);
            if (!t || t.household_id !== hh) return err('not_a_member', '42501');
            if (db.thread_posts.some((x) => x.id === row.id)) return err('duplicate', '23505');
            if (row.kind === 'reply' && !String(row.body || '').trim()) return err('thread_posts_reply_needs_body', '23514');
            if (row.kind === 'declined' && !String(row.body || '').trim()) return err('thread_posts_decline_needs_body', '23514');
            const last = db.thread_posts.filter((x) => x.thread_id === t.id && x.kind !== 'reply' && x.kind !== 'approved').at(-1);
            const open = !last || last.kind === 'reopened';
            if (row.kind === 'approved' || row.kind === 'declined') {
              if (t.kind !== 'agreement') return err('not_an_agreement', '22023');
              if (t.author === db.session.uid) return err('cannot_answer_own_request', '42501');
              if (db.thread_posts.some((x) => x.thread_id === t.id && (x.kind === 'approved' || x.kind === 'declined'))) return err('agreement_already_answered', '22023');
              if (!open) return err('thread_already_closed', '22023');
            } else if (row.kind !== 'reply') {
              if (t.author !== db.session.uid) return err('only_asker_can_change_status', '42501');
              if (t.kind === 'agreement' && row.kind === 'resolved' && !db.thread_posts.some((x) => x.thread_id === t.id && x.kind === 'approved')) return err('agreement_not_approved', '22023');
              if (t.kind === 'agreement' && row.kind === 'reopened' && last?.kind === 'declined') return err('agreement_declined', '22023');
              if (row.kind === 'reopened' && open) return err('thread_not_closed', '22023');
              if (row.kind !== 'reopened' && !open) return err('thread_already_closed', '22023');
            }
            Object.assign(row, { author: db.session.uid, household_id: t.household_id, created_at: nowIso(db) });
            db.thread_posts.push(row);
          } else {
            const e = db.entries.find((x) => x.id === row.entry_id);
            if (!e || e.household_id !== hh) return err('not_a_member', '42501');
            if (e.author === db.session.uid) return err('cannot_review_own_entry', '42501');
            Object.assign(row, { reviewer: db.session.uid, household_id: e.household_id, created_at: nowIso(db) });
            db.reviews.push(row);
          }
          save(db); return ok(null);
        }
        if (name === 'households') {
          if (!hh) return ok(q.single ? null : []);
          const row = hhRow(db, hh); save(db);
          return ok(q.single ? row : [row]);
        }
        if (name === 'push_subscriptions') return ok(db.push_subscriptions.filter((r) => aal2(db) && r.user_id === db.session.uid));
        const src = { custody_requests: db.custody_requests, custody_answers: db.custody_answers, household_end_events: db.household_end_events, share_rules: db.share_rules, pension_terms: db.pension_terms, recurrences: db.recurrences, members: db.members, household_events: db.household_events, closure_events: db.closure_events, entries: db.entries, reviews: db.reviews, invitations: db.invitations, threads: db.threads, thread_posts: db.thread_posts }[name].filter((r) => r.household_id === hh);
        const rows = src.slice().sort((a, b) => (name === 'members' ? a.slot - b.slot : a.created_at < b.created_at ? -1 : 1)).slice(q.lo, q.hi + 1);
        return q.single ? ok(rows[0] || null) : ok(rows);
      };
      const api = {
        select() { return api; }, order() { return api; }, limit(n) { q.hi = n - 1; return api; }, range(a, b) { q.lo = a; q.hi = b; return api; }, maybeSingle() { q.single = true; return api; },
        insert(r) { q.op = 'insert'; q.rows = r; return api; },
        update(p) { q.op = 'update'; q.patch = p; return api; }, eq(c, v) { q.eq = [c, v]; return api; },
        then(res, rej) { return Promise.resolve().then(run).then(res, rej); },
      };
      return api;
    };
    const rpc = async (fn, a) => {
      const db = load(); const me = db.session; if (!me) return err('not_authenticated');
      if (!aal2(db)) return err('mfa_required');
      if (fn === 'create_household') {
        const hid = uid();
        db.members.push({ household_id: hid, user_id: me.uid, slot: 1, display_name: a.p_my_name, email: me.email, joined_at: nowIso(db), email_reminders: true });
        db.invitations.push({ household_id: hid, email: a.p_partner_email.toLowerCase(), invited_by: me.uid, expires_at: new Date(Date.now() + 7 * 864e5).toISOString(), name: a.p_household_name, partner_name: (a.p_partner_name || '').trim() || null, emailed_at: window.__NO_MAIL ? null : nowIso(db) });
        save(db); return ok(hid);
      }
      if (fn === 'my_pending_invitations') {
        return ok(db.invitations.filter((i) => i.email === me.email && !i.used_at).map((i) => {
          const inv = db.members.find((m) => m.household_id === i.household_id && m.slot === 1);
          return { household_id: i.household_id, household_name: i.name, inviter_name: inv.display_name, inviter_email: inv.email, expires_at: i.expires_at, suggested_name: i.partner_name || null };
        }));
      }
      if (fn === 'accept_invitation') {
        const i = db.invitations.find((x) => x.household_id === a.p_household && x.email === me.email && !x.used_at);
        if (!i) return err('no_invitation');
        i.used_at = new Date().toISOString();
        db.members.push({ household_id: a.p_household, user_id: me.uid, slot: 2, display_name: a.p_my_name, email: me.email, joined_at: nowIso(db), email_reminders: true }); save(db); return ok(a.p_household);
      }
      if (fn === 'propose_auto_accept' || fn === 'answer_auto_accept') {
        const hid = myHh(db); if (!hid) return err('not_a_member');
        const h = hhRow(db, hid);
        const ev = (kind, days) => db.household_events.push({ id: uid(), household_id: hid, actor: me.uid, kind, days, seq: db.household_events.length + 1, created_at: nowIso(db) });
        if (fn === 'propose_auto_accept') {
          if (a.p_days === (h.auto_accept_days || 0)) return err('no_change');
          Object.assign(h, { auto_accept_proposed_days: a.p_days, auto_accept_proposed_by: me.uid }); ev('auto_accept_proposed', a.p_days);
        } else {
          if (!h.auto_accept_proposed_by) return err('no_proposal');
          const d = h.auto_accept_proposed_days, mine = h.auto_accept_proposed_by === me.uid;
          if (a.p_accept && mine) return err('cannot_accept_own_proposal');
          if (a.p_accept) Object.assign(h, { auto_accept_days: d || null, auto_accept_since: d ? nowIso(db) : null });
          Object.assign(h, { auto_accept_proposed_days: null, auto_accept_proposed_by: null });
          ev(a.p_accept ? 'auto_accept_accepted' : mine ? 'auto_accept_withdrawn' : 'auto_accept_refused', d);
        }
        save(db); return ok(null);
      }
      if (fn === 'propose_end' || fn === 'answer_end') {
        const hid = myHh(db); if (!hid) return err('not_a_member');
        const h = hhRow(db, hid), t = closureTotals(db, hid, '9999-12-31');
        if (a.p_reopen !== !!h.ended_at) return err('end_state');
        const ev = (step, net) => db.household_end_events.push({ id: uid(), household_id: hid, actor: me.uid, reopen: a.p_reopen, step, net_cents: net, seq: db.household_end_events.length + 1, created_at: nowIso(db) });
        if (fn === 'propose_end') {
          if (db.members.filter((m) => m.household_id === hid).length !== 2) return err('partner_missing');
          if (h.end_proposed_by) return err('end_already_proposed');
          if (!a.p_reopen && t.pending) return err('end_pending');
          Object.assign(h, { end_proposed_by: me.uid, end_proposed_net: t.net }); ev('proposed', t.net);
        } else {
          if (!h.end_proposed_by) return err('no_proposal');
          const mine = h.end_proposed_by === me.uid, net = h.end_proposed_net;
          if (a.p_accept && mine) return err('cannot_accept_own_proposal');
          if (a.p_accept && !a.p_reopen && t.pending) return err('end_pending');
          if (a.p_accept && !a.p_reopen && t.net !== net) return err('end_changed');
          if (a.p_accept) Object.assign(h, a.p_reopen ? { ended_at: null, ended_net: null } : { ended_at: nowIso(db), ended_net: net });
          Object.assign(h, { end_proposed_by: null, end_proposed_net: null }); ev(a.p_accept ? 'accepted' : mine ? 'withdrawn' : 'refused', net);
        }
        save(db); return ok(null);
      }
      if (fn === 'propose_closure' || fn === 'answer_closure') {
        const hid = myHh(db); if (!hid) return err('not_a_member');
        const h = hhRow(db, hid);
        const ev = (kind, through, net) => db.closure_events.push({ id: uid(), household_id: hid, actor: me.uid, kind, through, net_cents: net, seq: db.closure_events.length + 1, created_at: nowIso(db) });
        if (fn === 'propose_closure') {
          if (db.members.filter((m) => m.household_id === hid).length !== 2) return err('partner_missing');
          if (h.closed_through && a.p_through <= h.closed_through) return err('already_closed');
          const t = closureTotals(db, hid, a.p_through);
          if (t.pending) return err('pending_items');
          Object.assign(h, { closure_proposed_through: a.p_through, closure_proposed_net: t.net, closure_proposed_by: me.uid }); ev('closure_proposed', a.p_through, t.net);
        } else {
          if (!h.closure_proposed_by) return err('no_proposal');
          const mine = h.closure_proposed_by === me.uid, through = h.closure_proposed_through, net = h.closure_proposed_net;
          if (a.p_accept && mine) return err('cannot_accept_own_proposal');
          if (a.p_accept && closureTotals(db, hid, through).net !== net) return err('closure_changed');
          if (a.p_accept) Object.assign(h, { closed_through: through, closed_net: net });
          Object.assign(h, { closure_proposed_through: null, closure_proposed_net: null, closure_proposed_by: null });
          ev(a.p_accept ? 'closure_accepted' : mine ? 'closure_withdrawn' : 'closure_refused', through, net);
        }
        save(db); return ok(null);
      }
      if (fn === 'propose_pension' || fn === 'answer_pension') {
        const hid = myHh(db); if (!hid) return err('not_a_member');
        const h = hhRow(db, hid);
        if (fn === 'propose_pension') {
          if (db.members.filter((m) => m.household_id === hid).length !== 2) return err('partner_missing');
          if (!db.members.some((m) => m.household_id === hid && m.user_id === a.p_payer)) return err('bad_payer');
          if (!(a.p_amount >= 0) || !/-01$/.test(a.p_from) || !(a.p_due_day >= 1 && a.p_due_day <= 28)) return err('bad_pension');
          Object.assign(h, { pension_proposed_by: me.uid, pension_proposed_payer: a.p_payer, pension_proposed_amount: a.p_amount, pension_proposed_from: a.p_from, pension_proposed_due_day: a.p_due_day });
        } else {
          if (!h.pension_proposed_by) return err('no_proposal');
          if (a.p_accept && h.pension_proposed_by === me.uid) return err('cannot_accept_own_proposal');
          if (a.p_accept) db.pension_terms.push({ id: uid(), household_id: hid, payer: h.pension_proposed_payer, amount_cents: h.pension_proposed_amount, from_month: h.pension_proposed_from, due_day: h.pension_proposed_due_day, proposed_by: h.pension_proposed_by, accepted_by: me.uid, created_at: nowIso(db) });
          Object.assign(h, { pension_proposed_by: null, pension_proposed_payer: null, pension_proposed_amount: null, pension_proposed_from: null, pension_proposed_due_day: null });
        }
        save(db); return ok(null);
      }
      if (fn === 'custody_links') {
        if (window.__NO_LINKS) return { data: null, error: { code: 'PGRST202', message: 'introuvable' } };
        return ok(db.custody_links.filter((l) => l.household_id === myHh(db) && !l.revoked).map(({ id, author, label, created_at, last_used_at, token }) => (author === me.uid ? { id, author, label, created_at, last_used_at, token } : { id, author, label: null, created_at, last_used_at: null, token: null })));
      }
      if (fn === 'create_custody_link') {
        if (!a.p_label?.trim()) return err('bad_link_label');
        db.custody_links.push({ id: uid(), household_id: myHh(db), author: me.uid, label: a.p_label.trim(), created_at: nowIso(db), last_used_at: null, token: window.__OLD_LINK ? null : 'a1'.repeat(32) }); save(db); return ok((window.__OLD_LINK ? 'b2' : 'a1').repeat(32));
      }
      if (fn === 'revoke_custody_link') {
        const l = db.custody_links.find((x) => x.id === a.p_link && x.author === me.uid && !x.revoked); if (!l) return err('unknown_custody_link');
        l.revoked = true; save(db); return ok(null);
      }
      // Agenda de garde : version simplifiée ; le vrai contrôle est testé sur Postgres (tests/db.test.mjs).
      // Les vraies dates, lues dans la dernière définition de private.school_holidays().
      const holidays = () => window.__holidays ||= (async () => {
        const sql = await (await fetch('/supabase/schema.sql')).text();
        const def = sql.slice(sql.lastIndexOf('create or replace function private.school_holidays()')).split('$$;')[0];
        return [...def.matchAll(/\('(\w+)', '(\w+)', date '([\d-]+)', date '([\d-]+)'\)/g)].map(([, zone, kind, first_on, back_on]) => ({ zone, kind, first_on, back_on }));
      })();
      if (fn === 'school_holidays') return window.__NO_HOLIDAYS ? { data: null, error: { code: 'PGRST202', message: 'introuvable' } } : ok(await holidays());
      if (['propose_custody', 'propose_holidays', 'request_custody_change', 'answer_custody'].includes(fn)) {
        const hid = myHh(db); if (!hid) return err('not_a_member');
        if (db.members.filter((m) => m.household_id === hid).length !== 2) return err('partner_missing');
        const A = await import('/agenda.js');
        const [reqs, ans] = [db.custody_requests.filter((r) => r.household_id === hid), db.custody_answers.filter((r) => r.household_id === hid)];
        const c = A.buildCustody(reqs, ans, await holidays());
        const row = { id: uid(), seq: db.seq + 1, household_id: hid, author: me.uid, created_at: nowIso(db) };
        if (fn === 'propose_custody') {
          if (A.weekday(a.p_from) !== 0 || !/^([12]{7}){1,4}$/.test(a.p_pattern) || !a.p_time) return err('bad_custody');
          if (c.pending.some((r) => r.kind === 'rhythm')) return err('custody_already_proposed');
          db.custody_requests.push({ ...row, kind: 'rhythm', start_on: a.p_from, pattern: a.p_pattern, handover_time: `${a.p_time}:00`, reason: a.p_reason });
        } else if (fn === 'propose_holidays') {
          if (!c.periods.some((p) => p.zone === a.p_zone && p.first_on === a.p_from)) return err('bad_holidays');
          if (c.pending.some((r) => r.kind === 'holidays')) return err('holidays_already_proposed');
          db.custody_requests.push({ ...row, kind: 'holidays', start_on: a.p_from, zone: a.p_zone, holidays: a.p_rules, reason: a.p_reason });
        } else if (fn === 'request_custody_change') {
          if (a.p_end <= a.p_start) return err('bad_custody');
          const nights_before = A.nightsText(c, a.p_start, a.p_end) + (a.p_swap_start ? A.nightsText(c, a.p_swap_start, a.p_swap_end) : '');
          if (nights_before.includes('-')) return err('no_custody');
          db.custody_requests.push({ ...row, kind: 'change', start_on: a.p_start, end_on: a.p_end, to_slot: a.p_to, swap_start: a.p_swap_start, swap_end: a.p_swap_end, nights_before, reason: a.p_reason });
        } else {
          const r = c.list.find((x) => x.id === a.p_request);
          if (!r) return err('unknown_custody_request');
          if (r.answer) return err('custody_already_answered');
          if ((r.author === me.uid) !== (a.p_decision === 'withdrawn')) return err('custody_not_yours_to_answer');
          if (a.p_decision === 'refused' && !a.p_comment) return err('custody_refusal_needs_comment');
          if (a.p_decision === 'accepted' && A.isStale(c, r)) return err('custody_changed');
          db.custody_answers.push({ ...row, request_id: r.id, decision: a.p_decision, comment: a.p_comment });
        }
        save(db); return ok(null);
      }
      if (fn === 'save_push' || fn === 'delete_push') {
        db.push_subscriptions = db.push_subscriptions.filter((r) => r.endpoint !== a.p_endpoint || (fn === 'delete_push' && r.user_id !== me.uid));
        if (fn === 'save_push') db.push_subscriptions.push({ id: uid(), user_id: me.uid, endpoint: a.p_endpoint, p256dh: a.p_p256dh, auth: a.p_auth, created_at: nowIso(db) });
        save(db); return ok(null);
      }
      if (fn === 'test_push') {
        const r = db.push_subscriptions.find((x) => x.endpoint === a.p_endpoint && x.user_id === me.uid);
        if (!r) return err('push_unknown');
        if (r.tested) return err('push_too_soon');
        r.tested = true; save(db); return ok(null);
      }
      if (fn === 'propose_shares' || fn === 'answer_shares') {
        const hid = myHh(db); if (!hid) return err('not_a_member');
        const h = hhRow(db, hid);
        const same = (x, y) => JSON.stringify(Object.entries(x || {}).sort()) === JSON.stringify(Object.entries(y || {}).sort());
        if (fn === 'propose_shares') {
          if (db.members.filter((m) => m.household_id === hid).length !== 2) return err('partner_missing');
          if (Object.values(a.p_shares).some((n) => !Number.isInteger(n) || n < 0 || n > 100)) return err('bad_shares');
          if (same(a.p_shares, db.share_rules.filter((r) => r.household_id === hid).at(-1)?.shares)) return err('no_change');
          Object.assign(h, { shares_proposed_by: me.uid, shares_proposed: a.p_shares });
        } else {
          if (!h.shares_proposed_by) return err('no_proposal');
          if (a.p_accept && h.shares_proposed_by === me.uid) return err('cannot_accept_own_proposal');
          if (a.p_accept && !same(a.p_shares, h.shares_proposed)) return err('shares_changed');
          if (a.p_accept) db.share_rules.push({ id: uid(), household_id: hid, shares: h.shares_proposed, proposed_by: h.shares_proposed_by, accepted_by: me.uid, created_at: nowIso(db) });
          Object.assign(h, { shares_proposed_by: null, shares_proposed: null });
        }
        save(db); return ok(null);
      }
      if (fn === 'add_child' || fn === 'remove_child') {
        const hid = myHh(db); if (!hid) return err('not_a_member');
        const h = hhRow(db, hid); h.children ||= [];
        const name = String(a.p_name || '').trim();
        if (fn === 'remove_child') h.children = h.children.filter((n) => n !== a.p_name);
        else if (!childrenOk([name])) return err('bad_child');
        else if (!h.children.some((n) => n.toLowerCase() === name.toLowerCase())) {
          if (h.children.length >= 12) return err('too_many_children');
          h.children.push(name);
        }
        save(db); return ok(null);
      }
      if (fn === 'set_email_reminders') {
        const m = db.members.find((x) => x.user_id === me.uid); if (!m) return err('not_a_member');
        m.email_reminders = !!a.p_on; save(db); return ok(null);
      }
      if (fn === 'resend_invitation') {
        const i = db.invitations.find((x) => x.household_id === myHh(db));
        if (window.__NO_MAIL) return err('invite_not_configured');
        if (i.resent === i.email) return err('invite_too_soon');
        i.resent = i.email; i.emailed_at = nowIso(db); save(db); return ok(null);
      }
      if (fn === 'renew_invitation') { const hh = myHh(db); const i = db.invitations.find((x) => x.household_id === hh); if (i.email !== a.p_partner_email) i.emailed_at = window.__NO_MAIL ? null : nowIso(db); i.email = a.p_partner_email; i.partner_name = (a.p_partner_name || '').trim() || i.partner_name; i.expires_at = new Date(Date.now() + 7 * 864e5).toISOString(); save(db); return ok(null); }
      if (fn.startsWith('admin_')) {                  // données fixes : la page n'a rien d'autre à montrer
        if (me.email !== 'admin@exemple.fr') return err('not_admin');
        const d = (m, j, hh = 10) => new Date(Date.UTC(2026, m - 1, j, hh - 1)).toISOString();
        if (fn === 'admin_overview') return ok({ accounts: 6, spaces: 3, waiting: 1, pairs: 1, ended: 1, active: 2, files: 14, bytes: 1310000, invitations: 3, reminders: 9, pushes: 41,
          weeks: [['2026-11-09', 0], ['2026-11-16', 1], ['2026-11-23', 0], ['2026-11-30', 0], ['2026-12-07', 1], ['2026-12-14', 0], ['2026-12-21', 0], ['2026-12-28', 1]].map(([start, n]) => ({ start, n })),
          journal: [{ at: d(12, 29), action: 'consultation' }], failures: [{ kind: 'invitation', at: d(12, 29), status: 401 }] });
        if (fn === 'admin_custody') return window.__NO_CUSTODY ? { data: null, error: { code: 'PGRST202', message: 'introuvable' } }
          : ok({ active: 1, links: 3, read: 2, holidays_until: window.__OLD_DATES ? '2027-01-31' : '2099-04-26', spaces: { a: { active: true, holidays: true, requests: 7, pending: 1, links: 3, last_read: d(12, 29) } } });
        if (fn === 'admin_backup') {
          if (window.__NO_BACKUP) return { data: null, error: { code: 'PGRST202', message: 'introuvable' } };
          const r = db.admin?.backup; const ago = (min) => new Date(Date.now() - min * 6e4).toISOString();
          if (r && !r.done && window.__BACKUP_DONE) { r.done = true; r.at = nowIso(db); save(db); }
          return ok({ last: { at: r?.done ? new Date(Date.parse(r.requested_at) + 6e4).toISOString() : ago(window.__OLD_BACKUP ? 3000 : 300), bytes: 35000, files: 14, sent: r?.done ? 1 : 0 }, can_request: !window.__NO_TOKEN, requested_at: r?.requested_at ?? null, status: window.__REFUSED ? 401 : null });
        }
        if (fn === 'admin_request_backup') { (db.admin ||= {}).backup = { requested_at: new Date().toISOString() }; save(db); return ok(null); }
        if (fn === 'admin_lone_accounts') return ok(db.admin?.lone ? { total: 0, rows: [] } : { total: 1, rows: [{ email: '<b>pas-du-html@exemple.fr', created_at: d(12, 20), last_sign_in_at: null }] });
        const all = [
          { id: 'a', parents: ['camille@exemple.fr', 'julien@exemple.fr'], invited: null, invited_at: null, created_at: d(11, 18), ended_at: null, last_activity: d(12, 29), entries: 64, threads: 9, files: 12, bytes: 1200000 },
          { id: 'b', parents: ['sasha.dupont-lemaire@exemple.fr'], invited: 'alex.martin@exemple.fr', invited_at: d(12, 28), created_at: d(12, 28), ended_at: null, last_activity: d(12, 28), entries: 2, threads: 0, files: 2, bytes: 110000 },
          { id: 'c', parents: ['noa@exemple.fr', 'lou@exemple.fr'], invited: null, invited_at: null, created_at: d(12, 8), ended_at: d(12, 12), last_activity: d(12, 12), entries: 5, threads: 1, files: 0, bytes: 0 },
        ];
        const st = (db.admin ||= {}); const sp = all.find((r) => r.id === a.p_household);
        if (sp && st[sp.id]?.gone) return err('space_unknown');
        const t = sp && (st[sp.id] ||= {}); const keep = (x) => { save(db); return ok(x); };
        const fresh = db.session.totpAt > Date.now() - 3e5;
        if (fn === 'admin_suspend') { t.suspended_at = a.p_suspend ? d(12, 29) : null; return keep(null); }
        if (fn === 'admin_schedule_erase') { t.suspended_at = d(12, 29); t.erase_after = a.p_now ? d(12, 29) : '2099-01-05T10:00:00Z'; return keep(a.p_now ? 0 : sp.parents.length); }
        if (fn === 'admin_cancel_erase') { t.suspended_at = t.erase_after = null; return keep(sp.parents.length); }
        if (fn === 'admin_confirm_erase') { if (!fresh) return err('fresh_code'); if (!sp.parents.includes(a.p_email)) return err('email_mismatch'); t.files = Array.from({ length: sp.files }, (_, i) => `${sp.id}/${i}.jpg`); return keep(t.files); }
        if (fn === 'admin_erase') { if (!t.files) return err('not_confirmed'); if (t.files.length) return err(`il reste ${t.files.length} justificatif(s)`); t.gone = true; return keep(null); }
        if (fn === 'admin_reset_mfa') return fresh ? ok(true) : err('fresh_code');
        if (fn === 'admin_erase_account') { if (!fresh) return err('fresh_code'); st.lone = true; return keep(null); }
        if (fn === 'admin_resend_invitation') return ok(null);
        const rows = all.filter((r) => !st[r.id]?.gone).map((r) => ({ ...r, suspended_at: null, erase_after: null, ...st[r.id] })).filter((r) => [...r.parents, r.invited].some((x) => x?.includes((a.p_search || '').toLowerCase())));
        return ok({ total: rows.length, rows });
      }
      return err('unknown rpc');
    };
    return {
      auth, from: table, rpc,
      channel() { const c = { on() { return c; }, subscribe() { return c; } }; return c; }, removeChannel() {},
      storage: { from: () => ({ async upload() { return ok({}); },
        async remove(l) { const db = load(); for (const t of Object.values(db.admin || {})) if (t.files) t.files = t.files.filter((f) => !l.includes(f)); save(db); return ok([]); }, async createSignedUrl() { return ok({ signedUrl: 'https://example.supabase.co/x' }); },
        async download(path) { return ok(new Blob([`fichier:${path}`], { type: 'application/pdf' })); } }) },
    };
  } };
})();
