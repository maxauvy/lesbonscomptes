"""Captures de la page publique « À quoi ça ressemble » (apercu.html), écrites dans apercu/.

Un mois raconté avec Camille et Julien, dans un vrai navigateur, contre le FAUX Supabase
des tests (aucune donnée réelle) : une dépense notée puis validée, une question et une tâche,
le solde, un accord avant une grosse dépense, la dépense comparée à l'accord, l'agenda de garde et un changement demandé, le relevé.

Usage (depuis la racine du dépôt) :
  pip install playwright   (Chrome installé, ou bien : python3 -m playwright install chromium)
  npm run apercu:captures  (ou : python3 docs/captures_apercu.py)

Les images sont encodées en WebP par le navigateur lui-même (aucun outil à installer).
À relancer quand un de ces écrans change.
"""
import base64, os, socket, sys, threading
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tests', 'e2e'))
from serve import make_server  # noqa: E402  (sert l'application avec le faux Supabase)

OUT = os.path.join(ROOT, 'apercu')
MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
QUALITY = 0.8

with socket.socket() as so:
    so.bind(('127.0.0.1', 0)); port = so.getsockname()[1]
srv = make_server(port, 'fake')
threading.Thread(target=srv.serve_forever, daemon=True).start()
os.makedirs(OUT, exist_ok=True)

with sync_playwright() as p:
    chrome = os.environ.get('CHROME_PATH') or (MAC_CHROME if os.path.exists(MAC_CHROME) else None)
    b = p.chromium.launch(executable_path=chrome, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='fr-FR',
                        timezone_id='Europe/Paris', color_scheme='light', service_workers='block')
    # Le faux Supabase horodate au 18/12/2026 : le navigateur vit à la même date, pour des dates cohérentes.
    ctx.clock.set_fixed_time('2026-12-18T11:30:00+01:00')
    page = ctx.new_page()
    page.add_locator_handler(page.locator('.tour-skip'), lambda: page.click('.tour-skip'))
    enc = b.new_page()   # encodeur WebP : une page vierge, son <canvas>

    def save(name, png, width=None):
        url = enc.evaluate("""async ([b64, q, w]) => {
            const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
            const k = w ? Math.min(1, w / img.width) : 1;
            const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
            const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, c.width, c.height);
            return c.toDataURL('image/webp', q); }""", [base64.b64encode(png).decode(), QUALITY, width])
        assert url.startswith('data:image/webp'), 'encodage WebP indisponible dans ce navigateur'
        open(os.path.join(OUT, f'{name}.webp'), 'wb').write(base64.b64decode(url.split(',', 1)[1]))
        print('capture', name)

    MINI = {'1-noter', '2-valider', '4-solde'}   # vignettes de la carte « Voir à quoi ça ressemble » (page d'accueil)

    def shot(name):
        page.evaluate("document.querySelectorAll('.banner').forEach((e) => e.remove())")   # confirmations passagères
        page.wait_for_timeout(450); png = page.screenshot(); save(name, png)
        if name in MINI: save(f'mini-{name}', png, width=160)

    def login(email, first):
        page.fill('input[name=email]', email); page.click('button:has-text("Recevoir un code")')
        page.fill('input[name=code]', '123456'); page.click('button:has-text("Se connecter")')
        page.wait_for_selector('text=Sécuriser votre compte' if first else 'text=Code de sécurité')
        page.fill('input[name=code]', '654321'); page.click('button:has-text("Activer")' if first else 'button:has-text("Valider")')
        if not first: page.wait_for_selector('nav.tabbar')

    def logout():
        page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Mon compte")'); page.click('button:has-text("Se déconnecter")'); page.wait_for_selector('input[name=email]')

    def add(amount, desc, cat, save_it=True):
        page.click('nav .tab-add'); page.fill('input[name=amount]', amount); page.fill('input[name=desc]', desc)
        page.click(f'.cats-pick label:has-text("{cat}")')
        if save_it:
            page.click('button:has-text("Enregistrer")'); page.wait_for_selector('.banner.ok')

    def ask(kind, title, amount=None, due=None, cat=None):
        page.click('nav button:has-text("Échanges")'); page.click('button:has-text("Poser une question")')
        page.click(f'.sheet .seg button:has-text("{kind}")'); page.fill('.sheet input[name=t_title]', title)
        if amount: page.fill('.sheet input[name=t_amount]', amount)
        if due: page.fill('.sheet input[name=t_due]', due)
        if cat: page.click(f'.sheet .cats-pick label:has-text("{cat}")')

    page.goto(f'http://localhost:{port}/'); page.wait_for_selector('input[name=email]')
    page.evaluate("localStorage.setItem('installHidden', 'true'); localStorage.setItem('custodyHidden', 'true')")     # pas d'encart « Installer » sur les captures

    # 1. Camille crée l'espace et note la cantine
    login('camille@ex.fr', True); page.wait_for_selector('text=Créer votre espace partagé')
    page.fill('input[name=me]', 'Camille'); page.fill('input[name=pname]', 'Julien'); page.fill('input[name=partner]', 'julien@ex.fr')
    page.click('button:has-text("Créer l’espace")'); page.wait_for_selector('nav.tabbar')
    add('45', 'Licence de judo', 'Activités')
    add('62,40', 'Cantine de décembre', 'Scolarité', save_it=False); page.evaluate('scrollTo(0, 0)'); shot('1-noter')
    page.click('button:has-text("Enregistrer")'); page.wait_for_selector('.banner.ok')
    logout()

    # 2. Julien rejoint et trouve ce qu'il a à valider ; il valide la cantine, pose une question sur le judo
    login('julien@ex.fr', True); page.wait_for_selector('text=Rejoindre l’espace'); page.click('button:has-text("Rejoindre l’espace")')
    page.wait_for_selector('nav.tabbar')
    if page.locator('.sheet').count(): page.click('.sheet button:has-text("Fermer")')
    page.click('nav button:has-text("Accueil")'); page.wait_for_selector('.todo-card'); page.evaluate('scrollTo(0, 0)'); shot('2-valider')
    page.locator('.todo-card', has_text='Cantine de décembre').locator('button:has-text("Valider")').click(); page.wait_for_selector('.banner.ok')
    page.click('nav button:has-text("Dépenses")'); page.click('.seg button:text-is("Tout")'); page.locator('.item-btn', has_text='Licence de judo').click()
    page.click('.sheet button:has-text("Poser une question")'); page.wait_for_selector('.sheet input[name=t_title]')
    page.fill('.sheet input[name=t_title]', 'La licence couvre toute l’année ?'); page.click('.sheet button:has-text("Envoyer")')
    page.wait_for_selector('.sheet .bubble.opening'); page.click('.sheet button.back')
    logout()

    # 3. Camille répond, et confie une tâche à Julien
    login('camille@ex.fr', False); page.click('nav button:has-text("Échanges")')
    page.click('.item-btn:has-text("licence")'); page.fill('textarea[name=reply]', 'Oui, jusqu’en juin, assurance comprise.')
    page.click('.sheet button.send'); page.wait_for_selector('.msg.mine'); page.click('.sheet button.back')
    ask('Tâche', 'Peux-tu prendre rendez-vous chez le dentiste ?', due=page.evaluate(
        "(() => { const d = new Date(); d.setDate(d.getDate() + 20); return d.toISOString().slice(0, 10); })()"), cat='Santé')
    page.click('.sheet button:has-text("Envoyer")'); page.wait_for_selector('.sheet .bubble.opening'); page.click('.sheet button.back')
    logout()

    # Julien : sa liste, la réponse ; il la marque répondue et valide le judo
    login('julien@ex.fr', False); page.click('nav button:has-text("Échanges")'); page.evaluate('scrollTo(0, 0)'); shot('3a-questions')
    page.click('.item-btn:has-text("licence")'); page.wait_for_selector('.msg'); shot('3b-reponse')
    page.click('.sheet button:has-text("Marquer comme répondue")'); page.wait_for_selector('.banner.ok'); page.click('.sheet button.back')
    page.click('nav button:has-text("Accueil")')
    page.locator('.todo-card', has_text='Licence de judo').locator('button:has-text("Valider")').click(); page.wait_for_selector('.banner.ok')
    logout()

    # 4. Le solde, côté Camille
    login('camille@ex.fr', False); page.wait_for_selector('.balance'); page.evaluate('scrollTo(0, 0)'); shot('4-solde')
    logout()

    # 5. Julien demande un accord pour le stage de ski
    login('julien@ex.fr', False)
    ask('Accord', 'Stage de ski de février', amount='250', cat='Loisirs')
    page.evaluate("() => { document.querySelector('.sheet').scrollTop = 0; }"); shot('5-accord')
    page.click('.sheet button:has-text("Demander l’accord")'); page.wait_for_selector('.chat-sheet'); page.click('.chat-head .back')
    logout()

    # Camille donne son accord ; Julien saisit la vraie dépense (238 €)
    login('camille@ex.fr', False); page.wait_for_selector('.agreement-card')
    page.click('.agreement-card button:has-text("D’accord")'); page.wait_for_selector('.banner.ok')
    logout()
    login('julien@ex.fr', False); page.click('nav button:has-text("Échanges")')
    page.locator('.item-btn', has_text='Stage de ski de février').click(); page.wait_for_selector('.agreement-panel')
    page.click('.agreement-panel button:has-text("Saisir une dépense de cet accord")'); page.fill('input[name=amount]', '238')
    page.click('button:has-text("Enregistrer et envoyer")'); page.wait_for_selector('.banner.ok')
    logout()

    # 6. Camille voit l'écart avec l'accord avant de valider
    login('camille@ex.fr', False); page.click('nav button:has-text("Dépenses")'); page.click('.seg button:text-is("Tout")')
    page.locator('.item-btn:has(.item-title:text-is("Stage de ski de février"))').click(); page.wait_for_selector('.sheet .detail-hero')
    page.evaluate("""() => { const r = [...document.querySelectorAll('.sheet .kv-btn')].find((e) => e.textContent.includes('Stage de ski'));
                             r.scrollIntoView({ block: 'center' }); }"""); shot('6-ecart')
    page.click('.sheet .detail-actions button:has-text("Valider")')
    if page.locator('.sheet form button.primary').count(): page.click('.sheet form button.primary')
    page.wait_for_selector('.banner.ok')

    logout()

    # 7. L'agenda : Camille propose le rythme, Julien l'accepte, puis prépare l'échange d'un week-end
    login('camille@ex.fr', False); page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Nos règles")'); page.click('button:has-text("Définir le rythme de garde")')
    page.wait_for_selector('.custody-rhythm form')
    page.fill('input[name=from]', '2026-12-14'); page.locator('input[name=from]').blur(); page.click('button:has-text("Proposer à Julien")'); page.wait_for_selector('.banner.ok')
    logout()
    login('julien@ex.fr', False); page.click('.custody-callout button:has-text("Accepter")'); page.wait_for_selector('.custody-card')
    page.click('.custody-card button:has-text("Voir l’agenda")'); page.click('button[aria-label="Mois suivant"]')
    page.evaluate("() => scrollTo(0, document.querySelector('.custody-month').getBoundingClientRect().top + scrollY - 12)"); shot('7a-agenda')
    page.locator('.custody-month button[aria-label^="samedi"][aria-label*="chez Camille"]').nth(1).click(); start = page.input_value('.sheet input[name=start]')
    page.fill('.sheet input[name=end]', start[:8] + f'{int(start[8:]) + 2:02d}'); page.locator('.sheet input[name=end]').blur()
    page.check('.sheet input[name=swap]'); page.evaluate("() => { document.querySelector('.sheet').scrollTop = 0; document.activeElement.blur(); }"); shot('7b-changement')
    page.keyboard.press('Escape'); logout(); login('camille@ex.fr', False)
    page.wait_for_selector('.custody-card'); page.evaluate('scrollTo(0, 0)'); shot('accueil')      # solde et agenda : pour docs/visuels.py

    # 8. Le relevé imprimable, tel qu'il sort à l'impression
    page.evaluate("() => { window.print = () => {}; }")
    page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Documents")'); page.click('button:has-text("Relevé imprimable")'); page.wait_for_selector('.sheet .st-preview')
    page.click('.sheet .pill:has-text("Cette année")'); page.click('.sheet button:has-text("Imprimer ou enregistrer en PDF")')
    page.set_viewport_size({'width': 794, 'height': 1123}); page.emulate_media(media='print'); page.wait_for_timeout(400)
    h = min(1123, page.evaluate("Math.ceil(document.querySelector('#print-root').getBoundingClientRect().height)") + 8)
    save('8-releve', page.screenshot(clip={'x': 0, 'y': 0, 'width': 794, 'height': h}), width=1000)
    b.close()
print('Captures écrites dans', OUT)
