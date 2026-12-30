"""Version affichée, bandeau de mise à jour, et le vrai sw.js : fichiers toujours à jour, ouverture hors ligne.
Usage : pip install playwright ; CHROME_PATH=/usr/bin/google-chrome python3 tests/e2e/version.py
"""
import os, sys, threading
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from serve import make_server  # noqa: E402

OUT = os.path.join(HERE, 'shots')
os.makedirs(OUT, exist_ok=True)
srv = make_server(0, 'demo')
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f'http://localhost:{srv.server_address[1]}/'
errors = []

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME_PATH') or None, args=['--no-sandbox'])

    def start(**o):
        ctx = b.new_context(viewport={'width': 390, 'height': 844}, locale='fr-FR', timezone_id='Europe/Paris', **o); ctx.set_default_timeout(8000)
        g = ctx.new_page(); g.on('pageerror', lambda e: errors.append(str(e))); return ctx, g

    def login(g):
        g.goto(BASE); g.fill('input[name=email]', 'camille@exemple.fr'); g.click('button:has-text("Recevoir un code")')
        g.fill('input[name=code]', '123456'); g.click('button:has-text("Se connecter")')
        g.wait_for_selector('text=Code de sécurité'); g.fill('input[name=code]', '654321'); g.click('button:has-text("Valider")')
        g.wait_for_selector('nav.tabbar'); g.wait_for_timeout(300)
        if g.locator('.tour').count(): g.keyboard.press('Escape'); g.wait_for_selector('.tour', state='detached')

    tab = lambda g, name: g.click('[data-tab=settings]' if name == 'Réglages' else f'nav button:has-text("{name}")')
    def account(g): tab(g, 'Réglages'); g.click('.set-seg button:has-text("Mon compte")')
    back = lambda g: g.evaluate("document.dispatchEvent(new Event('visibilitychange'))")

    # --- À jour, puis une version plus récente en ligne
    ctx, g = start(service_workers='block'); dialogs = []
    g.clock.install(); login(g); account(g); g.wait_for_selector('.version-panel:has-text("à jour")')
    n = int(g.inner_text('.version-panel strong').split()[1]); tab(g, 'Accueil'); assert g.locator('.update-note').count() == 0
    asked = []; newer = lambda r: (asked.append(1), r.fulfill(body=f"const CACHE = 'lesbonscomptes-v{n + 1}';", content_type='application/javascript'))
    ctx.route('**/sw.js', newer)
    back(g); g.wait_for_timeout(200); assert not asked                               # pas plus d'une fois toutes les 10 minutes
    g.clock.run_for(11 * 60000); back(g); g.wait_for_selector('.update-note:has-text("Une nouvelle version est prête")'); g.screenshot(path=f'{OUT}/120-version-bandeau.png')
    g.click('nav .tab-add'); assert g.locator('.update-note').count() == 0           # jamais pendant une saisie
    g.click('button:has-text("Retour")'); account(g); assert f'la version {n + 1} est prête' in g.inner_text('.version-panel'); g.locator('.version-panel').screenshot(path=f'{OUT}/121-version-reglages.png')

    # Une proposition commencée : on demande avant de la perdre. Refuser ne recharge pas.
    g.evaluate('window.__avant = 1'); g.click('.set-seg button:has-text("Nos règles")'); g.click('button:has-text("Définir le rythme de garde")'); g.wait_for_selector('.custody-rhythm form'); tab(g, 'Accueil')
    g.once('dialog', lambda d: (dialogs.append(d.message), d.dismiss())); g.click('.update-note button'); g.wait_for_timeout(300)
    assert len(dialogs) == 1 and 'sera perdu' in dialogs[0] and g.evaluate('window.__avant') == 1
    ctx.unroute('**/sw.js', newer); g.once('dialog', lambda d: d.accept())
    with g.expect_navigation(): g.click('.update-note button')
    g.wait_for_selector('nav.tabbar'); assert g.evaluate('window.__avant') is None; account(g); g.wait_for_selector('.version-panel:has-text("à jour")')

    # Sans réseau : on ne prétend pas que tout est à jour.
    ctx.route('**/sw.js', lambda r: r.abort()); g.click('.version-panel button:has-text("Vérifier")'); g.wait_for_selector('.version-panel:has-text("impossible de vérifier")')
    ctx.close(); print('Version et bandeau OK')

    # --- Le vrai sw.js
    ctx, g = start(); login(g)
    g.evaluate("navigator.serviceWorker.register('./sw.js').then(() => navigator.serviceWorker.ready).then(() => {})"); g.reload(); g.wait_for_selector('nav.tabbar')
    assert g.evaluate('!!navigator.serviceWorker.controller')
    account(g); g.click('.version-panel button:has-text("Vérifier")'); g.wait_for_selector('.version-panel:has-text("à jour")')
    keys = g.evaluate("caches.keys().then(async (ks) => [ks, (await (await caches.open(ks[0])).keys()).map((r) => new URL(r.url).pathname)])")
    assert keys[0] == [f'lesbonscomptes-v{n}'] and '/app.js' in keys[1] and '/sw.js' not in keys[1], keys
    srv.shutdown(); srv.server_close(); g.goto(BASE); g.wait_for_selector('nav.tabbar, input[name=email]')     # serveur éteint : l'application s'ouvre
    ctx.close(); print('Service worker OK')
    b.close()

print('ERRORS:', errors or 'none')
if errors: sys.exit(1)
