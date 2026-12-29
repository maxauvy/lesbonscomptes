"""Notifications : panneau de Mon compte (activer, tester, désactiver, se déconnecter, cas impossibles),
puis le vrai sw.js, à qui le navigateur remet de vrais messages (outils de développement de Chromium).
Usage : pip install playwright ; CHROME_PATH=/usr/bin/google-chrome python3 tests/e2e/notifications.py
"""
import json, os, sys, threading
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from serve import make_server, FAKE_CONFIG  # noqa: E402

OUT = os.path.join(HERE, 'shots')
os.makedirs(OUT, exist_ok=True)
srv = make_server(0, 'demo')
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f'http://localhost:{srv.server_address[1]}/'
CONFIG = FAKE_CONFIG.decode() + "export const VAPID_PUBLIC_KEY='" + 'B' + 'A' * 86 + "';"
IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
# Service de notification du navigateur : imité (le vrai demanderait Internet et un compte Google).
PUSH = """(() => {
  const st = window.__push = { sub: JSON.parse(localStorage.__sub || 'null'), n: 0 };
  const keep = () => { localStorage.__sub = JSON.stringify(st.sub); };
  const wrap = (s) => s && ({ endpoint: s, toJSON: () => ({ keys: { p256dh: 'B' + 'x'.repeat(86), auth: 'a'.repeat(22) } }), unsubscribe: async () => { st.sub = null; keep(); return true; } });
  const pushManager = { getSubscription: async () => wrap(st.sub),
    subscribe: async (o) => { if (!o.userVisibleOnly || o.applicationServerKey.length !== 65) throw new Error('options'); st.sub = 'https://web.push.apple.com/' + crypto.randomUUID(); keep(); return wrap(st.sub); } };
  const sw = new EventTarget(); sw.ready = Promise.resolve({ pushManager }); sw.register = async () => {};
  Object.defineProperty(navigator, 'serviceWorker', { value: sw });
  window.PushManager = class {};
  let permission = localStorage.__perm || 'default';
  window.Notification = class { static get permission() { return permission; } static async requestPermission() { permission = localStorage.__answer || 'granted'; localStorage.__perm = permission; return permission; } };
})();"""
errors = []

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME_PATH') or None, args=['--no-sandbox'])

    def login(g, email='camille@exemple.fr'):
        g.fill('input[name=email]', email); g.click('button:has-text("Recevoir un code")')
        g.fill('input[name=code]', '123456'); g.click('button:has-text("Se connecter")')
        g.wait_for_selector('text=Code de sécurité'); g.fill('input[name=code]', '654321'); g.click('button:has-text("Valider")')
        g.wait_for_selector('nav.tabbar'); g.wait_for_timeout(300)
        if g.locator('.tour').count(): g.keyboard.press('Escape'); g.wait_for_selector('.tour', state='detached')

    def start(init=PUSH, config=CONFIG, workers='block', path='', **opts):
        ctx = b.new_context(viewport={'width': 390, 'height': 844}, locale='fr-FR', timezone_id='Europe/Paris', service_workers=workers, **opts)
        ctx.set_default_timeout(8000); ctx.route('**/config.js', lambda r: r.fulfill(body=config, content_type='application/javascript'))
        if init: ctx.add_init_script(init)
        g = ctx.new_page(); g.on('pageerror', lambda e: errors.append(str(e))); g.on('dialog', lambda d: d.accept())
        g.goto(BASE + path); login(g)
        return g

    def account(g): g.click('nav button:has-text("Réglages")'); g.click('.set-seg button:has-text("Mon compte")')
    def subs(g): return g.evaluate("(JSON.parse(localStorage.fake_db).push_subscriptions || []).map((s) => [s.user_id, s.endpoint])")
    def current(g): return g.evaluate('window.__push.sub')

    # --- Activer, tester, garder après un rechargement, désactiver
    g = start(); account(g); pan = g.locator('.push-panel')
    assert 'environ 5 minutes après la dernière saisie de Julien' in pan.inner_text() and subs(g) == []
    pan.screenshot(path=f'{OUT}/97-notifications.png'); g.click('.push-panel button:has-text("Activer sur cet appareil")')
    g.wait_for_selector('.push-panel:has-text("Activées sur cet appareil")')
    camille = subs(g)[0][0]; assert subs(g) == [[camille, current(g)]]
    pan.screenshot(path=f'{OUT}/98-notifications-actives.png')
    g.click('.push-panel button:has-text("Envoyer un test")'); g.wait_for_selector('.banner.ok:has-text("Test envoyé")')
    g.click('.push-panel button:has-text("Envoyer un test")'); g.wait_for_selector('.banner.bad:has-text("Attendez une minute")')
    g.reload(); g.wait_for_selector('nav.tabbar'); account(g); g.wait_for_selector('.push-panel:has-text("Activées")')
    # Adresse renouvelée par le navigateur : enregistrée à l'ouverture
    g.evaluate("localStorage.__sub = JSON.stringify('https://web.push.apple.com/neuve')"); g.reload(); g.wait_for_selector('nav.tabbar')
    g.wait_for_function("JSON.parse(localStorage.fake_db).push_subscriptions.some((s) => s.endpoint.endsWith('neuve'))")
    account(g); g.click('.push-panel button:has-text("Désactiver")'); g.wait_for_selector('.push-panel button:has-text("Activer")')
    assert current(g) is None and not any(e.endswith('neuve') for _, e in subs(g))
    # Se déconnecter désabonne ; l'autre compte ne reçoit jamais les notifications du premier
    g.click('.push-panel button:has-text("Activer")'); g.wait_for_selector('.push-panel:has-text("Activées")'); mine = current(g)
    g.click('button:has-text("Se déconnecter")'); g.wait_for_selector('input[name=email]')
    assert current(g) is None and mine not in [e for _, e in subs(g)]
    g.evaluate(f"localStorage.push = JSON.stringify('{camille}'); localStorage.__sub = JSON.stringify('https://web.push.apple.com/reste')"); g.reload(); g.wait_for_selector('input[name=email]')
    login(g, 'julien@exemple.fr'); g.wait_for_function('window.__push.sub === null')        # session expirée sans déconnexion
    assert not any(e.endswith('reste') for _, e in subs(g))
    # Refus
    g.evaluate("localStorage.__answer = 'denied'"); account(g); g.click('.push-panel button:has-text("Activer")'); g.wait_for_selector('.banner.bad:has-text("ne sont pas autorisées")')
    assert 'sont bloquées' in pan.inner_text() and pan.locator('button').count() == 0
    g.context.close(); print('Panneau OK')

    # --- En attendant l'autre parent : proposer d'être prévenu de son arrivée
    g = start(); g.evaluate('''() => { const d = JSON.parse(localStorage.fake_db); const [a] = d.members; d.members = [a];
      d.invitations = [{ household_id: a.household_id, email: 'julien@exemple.fr', invited_by: a.user_id, expires_at: '2099-01-01T00:00:00Z', partner_name: 'Julien', emailed_at: '2026-12-18T10:00:00Z' }]; localStorage.fake_db = JSON.stringify(d); }''')
    g.reload(); g.wait_for_selector('.invite-callout button:has-text("Recevoir une notification")'); g.wait_for_timeout(300); g.screenshot(path=f'{OUT}/106-invitation-envoyee.png')
    g.click('.invite-callout button:has-text("Recevoir une notification")'); g.click('.push-panel button:has-text("Activer")'); g.wait_for_selector('.push-panel:has-text("Activées")')
    g.click('nav button:has-text("Accueil")'); assert g.locator('.invite-callout button').count() == 1; g.context.close(); print('Arrivée OK')

    # --- Cas impossibles
    g = start(init='', user_agent=IPHONE); account(g); g.wait_for_selector('.push-panel:has-text("installez d’abord")'); assert g.locator('.push-panel button').count() == 0; g.context.close()
    g = start(init='delete window.PushManager;'); account(g); g.wait_for_selector('.push-panel:has-text("ne permet pas les notifications")'); g.context.close()
    g = start(config=FAKE_CONFIG.decode()); account(g); g.wait_for_timeout(300); assert g.locator('.push-panel').count() == 0; g.context.close()      # pas de clé
    print('Cas impossibles OK')

    # --- Ouverture depuis une notification, connexion comprise ; valeur inconnue ignorée
    g = start(path='#voir=depenses'); assert g.inner_text('nav button.on').split('\n')[-1] == 'Dépenses' and 'À traiter' in g.inner_text('.status-seg .on') and '#' not in g.url
    g.context.close()
    g = start(path='#voir=constructor'); assert g.inner_text('nav button.on').split('\n')[-1] == 'Accueil'; g.context.close()
    print('Ouverture OK')

    # --- Le vrai service worker
    g = start(init='', workers='allow', permissions=['notifications'])
    g.evaluate("navigator.serviceWorker.register('./sw.js').then(() => navigator.serviceWorker.ready).then(() => {})")
    cdp = g.context.new_cdp_session(g); regs = []
    cdp.on('ServiceWorker.workerRegistrationUpdated', lambda e: regs.extend(e['registrations'])); cdp.send('ServiceWorker.enable'); g.wait_for_timeout(300)
    # Le Chromium sans fenêtre de Playwright refuse toujours d'afficher : on note ce que sw.js demande, sans l'afficher.
    worker = g.context.service_workers[0]
    worker.evaluate("""() => { self.__shown = [];
      ServiceWorkerRegistration.prototype.showNotification = async (title, o) => { self.__shown.push([title, o.body, o.data.to]); }; }""")
    def deliver(data):
        n = worker.evaluate('self.__shown.length')
        cdp.send('ServiceWorker.deliverPushMessage', {'origin': BASE.rstrip('/'), 'registrationId': regs[0]['registrationId'], 'data': data})
        for _ in range(60):
            if worker.evaluate('self.__shown.length') > n: return worker.evaluate('self.__shown.at(-1)')
            g.wait_for_timeout(50)
        raise AssertionError('notification non affichée')
    got = deliver(json.dumps({'title': 'Échange en attente', 'body': 'Julien attend votre réponse.', 'to': 'echanges'}))
    assert got == ['Échange en attente', 'Julien attend votre réponse.', 'echanges'], got
    for bad in ('pas du json', 'null', '{}'): got = deliver(bad); assert got == ['À voir', 'Quelque chose attend votre réponse.', 'accueil'], got      # toujours afficher quelque chose
    # Toucher : événement simulé (la remise au premier plan, elle, demande un vrai geste)
    click = """async (to) => { const e = new Event('notificationclick'); let closed = false; const waits = [];
      Object.defineProperties(e, { notification: { value: { close() { closed = true; }, data: { to } } }, waitUntil: { value: (p) => waits.push(p) } });
      self.dispatchEvent(e); await Promise.allSettled(waits); return closed; }"""
    assert worker.evaluate(click, 'echanges'); g.wait_for_selector('nav button.on:has-text("Échanges")')
    # Une saisie en cours n'est pas interrompue
    g.click('nav .tab-add'); g.fill('input[name=amount]', '12'); worker.evaluate(click, 'accueil'); g.wait_for_timeout(400); assert g.input_value('input[name=amount]') == '12'
    g.context.close(); print('Service worker OK')
    b.close()
print('ERRORS:', errors or 'none')
if errors: sys.exit(1)
