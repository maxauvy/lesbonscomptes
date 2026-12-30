"""Image d'en-tête du README (docs/apercu.png) : trois écrans de l'application, pris
dans un vrai navigateur contre le FAUX Supabase des tests (aucune donnée réelle).

Usage (depuis la racine du dépôt) :
  pip install playwright   (Chrome installé, ou bien : python3 -m playwright install chromium)
  npm run readme:image     (ou : python3 docs/apercu.py)
"""
import os, sys, base64, socket, threading
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tests', 'e2e'))
from serve import make_server  # noqa: E402  (sert l'application avec le faux Supabase)

OUT = os.path.join(ROOT, 'docs', 'apercu.png')
MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

with socket.socket() as so:
    so.bind(('127.0.0.1', 0)); port = so.getsockname()[1]
srv = make_server(port, 'fake')
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f'http://localhost:{port}/'

with sync_playwright() as p:
    chrome = os.environ.get('CHROME_PATH') or (MAC_CHROME if os.path.exists(MAC_CHROME) else None)
    b = p.chromium.launch(executable_path=chrome, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='fr-FR',
                        timezone_id='Europe/Paris', color_scheme='light', service_workers='block')
    page = ctx.new_page()
    page.add_locator_handler(page.locator('.tour-skip'), lambda: page.click('.tour-skip'))

    def login(email, first):
        page.fill('input[name=email]', email); page.click('button:has-text("Recevoir un code")')
        page.fill('input[name=code]', '123456'); page.click('button:has-text("Se connecter")')
        page.wait_for_selector('text=Sécuriser votre compte' if first else 'text=Code de sécurité')
        page.fill('input[name=code]', '654321'); page.click('button:has-text("Activer")' if first else 'button:has-text("Valider")')

    def logout():
        page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Mon compte")'); page.click('button:has-text("Se déconnecter")'); page.wait_for_selector('input[name=email]')

    def add(amount, desc, cat):
        page.click('nav .tab-add'); page.fill('input[name=amount]', amount); page.fill('input[name=desc]', desc)
        page.click(f'.cats-pick label:has-text("{cat}")')
        page.click('button:has-text("Enregistrer")'); page.wait_for_selector('.banner.ok')

    def phone(name):
        page.wait_for_timeout(400)
        return base64.b64encode(page.screenshot()).decode()

    page.goto(BASE); page.wait_for_selector('input[name=email]')
    page.evaluate("localStorage.setItem('installHidden', 'true')")      # pas de carte « Installer » sur les captures
    # Camille crée l'espace et note ses dépenses
    login('camille@ex.fr', True); page.wait_for_selector('text=Créer votre espace partagé')
    page.fill('input[name=me]', 'Camille'); page.fill('input[name=pname]', 'Julien'); page.fill('input[name=partner]', 'julien@ex.fr')
    page.click('button:has-text("Créer l’espace")'); page.wait_for_selector('nav.tabbar')
    add('62,40', 'Cantine de décembre', 'Scolarité'); add('45', 'Licence de judo', 'Activités'); add('18,90', 'Pharmacie', 'Santé')
    logout()
    # Julien rejoint, valide deux dépenses, note les siennes et demande un accord
    login('julien@ex.fr', True); page.wait_for_selector('text=Rejoindre l’espace'); page.click('button:has-text("Rejoindre l’espace")')
    page.wait_for_selector('nav.tabbar')
    if page.locator('.sheet').count(): page.click('.sheet button:has-text("Fermer")')
    for d in ['Cantine de décembre', 'Licence de judo']:
        page.click('nav button:has-text("Accueil")')
        page.locator('.todo-card', has_text=d).locator('button:has-text("Valider")').click(); page.wait_for_selector('.banner.ok')
    add('54', 'Chaussures d’hiver', 'Vêtements')
    page.click('nav button:has-text("Échanges")'); page.click('button:has-text("Poser une question")')
    page.click('.sheet .seg button:has-text("Accord")'); page.fill('.sheet input[name=t_title]', 'Stage de ski de février')
    page.fill('.sheet input[name=t_amount]', '250'); page.click('.sheet .cats-pick label:has-text("Loisirs")')
    page.click('.sheet button:has-text("Demander l’accord")'); page.wait_for_selector('.chat-sheet'); page.click('.chat-head .back')
    logout()
    # Le rythme de garde : Camille le propose, Julien l'accepte
    login('camille@ex.fr', False); page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Nos règles")'); page.click('button:has-text("Définir le rythme de garde")')
    page.fill('input[name=from]', page.evaluate("new Date().toLocaleDateString('sv')")); page.locator('input[name=from]').blur()     # ramené au lundi de cette semaine
    page.click('.custody-rhythm button:has-text("Proposer à Julien")'); page.wait_for_selector('.banner.ok'); logout()
    login('julien@ex.fr', False); page.click('.custody-callout button:has-text("Accepter")'); page.wait_for_selector('.custody-card'); logout()
    # Camille : l'accueil, une dépense en cours de saisie, l'agenda de garde du mois prochain
    login('camille@ex.fr', False); page.wait_for_selector('.agreement-card'); page.evaluate('scrollTo(0, 0)')
    shots = [phone('accueil')]
    page.click('nav .tab-add'); page.fill('input[name=amount]', '34,50'); page.click('.cats-pick label:has-text("Scolarité")'); page.fill('input[name=desc]', 'Fournitures scolaires')
    shots.append(phone('ajout'))
    page.click('button.round-btn:has-text("Retour")'); page.click('nav button:has-text("Accueil")'); page.click('.custody-card button:has-text("Voir l’agenda")')
    page.click('button[aria-label="Mois suivant"]'); page.evaluate("() => scrollTo(0, document.querySelector('.custody-month').getBoundingClientRect().top + scrollY - 12)")
    shots.append(phone('agenda'))

    # Composition : fond aux couleurs de l'application, logo, phrase, trois téléphones.
    logo = base64.b64encode(open(os.path.join(ROOT, 'icons', 'icon-192.png'), 'rb').read()).decode()
    html = f"""<!doctype html><html lang="fr"><head><meta charset="utf-8"><style>
      body {{ margin: 0; }}
      .b {{ width: 1600px; height: 860px; box-sizing: border-box; padding: 64px 72px; display: flex; align-items: center; gap: 56px;
            font-family: -apple-system, 'Segoe UI', Roboto, sans-serif; color: #1f2a30;
            background: linear-gradient(135deg, #dcefee 0%, #faf7f1 45%, #fbefd3 100%); }}
      .t {{ flex: 0 0 440px; }}
      .t img {{ width: 92px; height: 92px; border-radius: 22px; display: block; margin-bottom: 28px; }}
      h1 {{ font-family: ui-rounded, 'SF Pro Rounded', Nunito, system-ui, sans-serif; font-size: 56px; line-height: 1.05; margin: 0 0 22px; letter-spacing: -.01em; }}
      p {{ font-size: 25px; line-height: 1.45; margin: 0; color: #3c4850; }}
      .phones {{ flex: 1; display: flex; gap: 26px; justify-content: center; align-items: flex-start; }}
      .ph {{ width: 276px; flex: none; padding: 8px; background: #1f2a30; border-radius: 46px; box-shadow: 0 30px 60px -24px rgba(31,42,48,.45); }}
      .ph img {{ width: 100%; display: block; border-radius: 38px; }}
      .ph:nth-child(2) {{ margin-top: 56px; }}
    </style></head><body><div class="b">
      <div class="t"><img src="data:image/png;base64,{logo}" alt=""><h1>Les Bons Comptes</h1>
        <p>Les frais et la garde des enfants, validés à deux. Chacun note ce qu’il a payé, l’autre valide. L’agenda suit la même règle.</p></div>
      <div class="phones">{''.join(f'<div class="ph"><img src="data:image/png;base64,{s}" alt=""></div>' for s in shots)}</div>
    </div></body></html>"""
    comp = b.new_page(viewport={'width': 1600, 'height': 860}, device_scale_factor=1)
    comp.set_content(html); comp.wait_for_timeout(300)
    comp.screenshot(path=OUT)
    b.close()
    print('Image écrite :', OUT)
