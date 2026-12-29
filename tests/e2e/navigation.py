"""Bouton « retour », fenêtres (Échap, focus, croix), filtres de Dépenses, défilement et solde (calcul, remboursement),
sur l'espace de démo (demo/fake-db.json) avec le faux Supabase.
Usage : pip install playwright ; CHROME_PATH=/usr/bin/google-chrome python3 tests/e2e/navigation.py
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

    def start(width, height, email='camille@exemple.fr'):
        ctx = b.new_context(viewport={'width': width, 'height': height}, locale='fr-FR', timezone_id='Europe/Paris', service_workers='block')
        ctx.set_default_timeout(8000); g = ctx.new_page(); g.on('pageerror', lambda e: errors.append(str(e))); g.on('dialog', lambda d: d.accept())
        g.goto('about:blank'); g.goto(BASE)
        login(g, email); g.wait_for_selector('.tour'); g.keyboard.press('Escape'); g.wait_for_selector('.tour', state='detached')
        return g

    def login(g, email='camille@exemple.fr'):
        g.fill('input[name=email]', email); g.click('button:has-text("Recevoir un code")')
        g.fill('input[name=code]', '123456'); g.click('button:has-text("Se connecter")')
        g.wait_for_selector('text=Code de sécurité'); g.fill('input[name=code]', '654321'); g.click('button:has-text("Valider")')
        g.wait_for_selector('nav.tabbar')

    def back(g, n=-1): g.evaluate(f'history.go({n})'); g.wait_for_timeout(250)
    def tab(g): return g.inner_text('nav button.on').split('\n')[-1]
    def sheets(g): return g.locator('.sheet').count()
    def go(g, name): g.click(f'nav button:has-text("{name}")')
    def part(g, name): g.click(f'.set-seg button:has-text("{name}")')
    def top(g): return g.evaluate('scrollY')

    g = start(390, 844)

    # --- Retour : ferme la fiche, puis revient à l'onglet précédent, puis quitte
    go(g, 'Dépenses'); g.locator('.item-btn').first.click(); assert sheets(g) == 1
    back(g); assert sheets(g) == 0 and tab(g) == 'Dépenses'
    back(g); assert tab(g) == 'Accueil'
    back(g, 1); assert tab(g) == 'Dépenses' and sheets(g) == 0                 # « avancer »
    g.locator('.item-btn').first.click(); g.click('.sheet button:has-text("Fermer")'); g.wait_for_timeout(250)
    back(g); assert tab(g) == 'Accueil', 'une fiche fermée à la main ne laisse pas d’étape'
    # Aller et venir entre onglets n'allonge pas l'historique
    for _ in range(3):
        go(g, 'Questions'); g.wait_for_timeout(150); go(g, 'Accueil'); g.wait_for_timeout(150)
    go(g, 'Réglages'); back(g); assert tab(g) == 'Accueil'
    # Fiche, puis « Pas d'accord » : retour à la fiche, puis à la liste
    go(g, 'Dépenses'); g.locator('.item-btn').first.click(); g.click('.sheet button:has-text("Pas d’accord")'); g.wait_for_selector('textarea[name=comment]')
    assert g.evaluate("document.activeElement.name") == 'comment'
    back(g); assert g.locator('.detail-hero').count() == 1; back(g); assert sheets(g) == 0
    # « Pas d'accord » envoyé : le formulaire n'est plus une étape
    g.locator('.item-btn').first.click(); g.click('.sheet button:has-text("Pas d’accord")'); g.fill('textarea[name=comment]', 'Déjà payé')
    g.click('.sheet form button.primary'); g.wait_for_selector('.sheet', state='detached'); g.wait_for_timeout(250)
    back(g); assert tab(g) == 'Accueil' and sheets(g) == 0
    # Ajout : retour l'abandonne ; une fois enregistré, retour ne le rouvre pas, « avancer » non plus
    g.click('nav .tab-add'); g.wait_for_selector('.add-form'); back(g); assert g.locator('.add-form').count() == 0 and tab(g) == 'Accueil'
    back(g, 1); assert g.locator('.add-form').count() == 0 and tab(g) == 'Accueil'
    go(g, 'Dépenses'); g.click('nav .tab-add'); g.fill('input[name=amount]', '12'); g.fill('input[name=desc]', 'Gourde')
    g.click('.add-form button.primary'); g.wait_for_selector('.banner.ok'); g.wait_for_timeout(250); assert tab(g) == 'Dépenses'
    back(g); assert tab(g) == 'Accueil' and g.locator('.add-form').count() == 0
    # Second téléphone : retour ramène aux Réglages
    go(g, 'Réglages'); part(g, 'Mon compte'); g.click('button:has-text("sur un autre téléphone")'); g.wait_for_selector('.qr img')
    back(g); assert tab(g) == 'Réglages' and g.inner_text('.set-seg .on') == 'Mon compte'
    # Après un rechargement, retour ne reste pas bloqué sur les anciennes étapes
    go(g, 'Accueil'); g.wait_for_timeout(200); go(g, 'Dépenses'); g.locator('.item-btn').first.click()
    g.reload(); g.wait_for_selector('nav.tabbar'); g.wait_for_timeout(300); assert tab(g) == 'Accueil'
    go(g, 'Questions'); back(g); assert tab(g) == 'Accueil' and sheets(g) == 0
    back(g); g.wait_for_timeout(400); assert g.url == 'about:blank', g.url      # depuis l'accueil : quitte
    g.goto(BASE); g.wait_for_selector('nav.tabbar'); g.wait_for_timeout(300)
    print('Retour OK')

    # --- Fenêtres : Échap, croix toujours visible, focus dedans puis rendu, page derrière inactive
    go(g, 'Dépenses'); row = g.locator('.item-btn').nth(2); title = row.locator('.item-title').inner_text(); row.focus(); g.keyboard.press('Enter')
    assert g.evaluate("document.activeElement.classList.contains('sheet')") and g.evaluate("document.querySelector('.shell').inert")
    assert g.evaluate("document.getElementById(document.querySelector('.sheet').getAttribute('aria-labelledby')).textContent") == title
    for _ in range(12):
        g.keyboard.press('Tab'); assert g.evaluate("document.activeElement === document.body || !!document.activeElement.closest('.sheet')")
    g.wait_for_timeout(400); g.screenshot(path=f'{OUT}/70-fiche-croix.png')
    g.evaluate("document.querySelector('.sheet').scrollTop = 9999"); x = g.locator('.sheet-x').bounding_box(); s = g.locator('.sheet').bounding_box()
    assert s['y'] <= x['y'] < s['y'] + 60, (x, s)
    g.screenshot(path=f'{OUT}/71-fiche-croix-bas.png')
    g.keyboard.press('Escape'); assert sheets(g) == 0 and not g.evaluate("document.querySelector('.shell').inert")
    assert title in g.evaluate("document.activeElement.textContent")
    go(g, 'Questions'); g.locator('.item-btn').first.click(); assert sheets(g) == 1; g.keyboard.press('Escape'); assert sheets(g) == 0
    go(g, 'Réglages'); part(g, 'Documents'); g.click('button:has-text("Relevé imprimable")'); g.wait_for_timeout(400); g.screenshot(path=f'{OUT}/72-releve-croix.png')
    g.keyboard.press('Escape'); assert sheets(g) == 0
    print('Fenêtres OK')

    # --- Filtres : « À traiter » = à moi, « En attente » = à l'autre
    go(g, 'Dépenses'); g.click('.seg button:has-text("À traiter")')
    n = g.locator('.month-group .item').count(); assert f'À traiter ({n})' in g.inner_text('.status-seg')
    assert n and g.locator('.month-group .item-sub:has-text("Vous ·")').count() == 0
    g.click('.seg button:has-text("En attente")'); w = g.locator('.month-group .item').count(); assert f'En attente ({w})' in g.inner_text('.status-seg')
    # les siennes, plus celle à laquelle Camille a répondu « Pas d'accord » (à Thomas de corriger)
    assert g.locator('.month-group .item.pending .item-sub:has-text("Vous ·")').count() == w - 1 and g.locator('.month-group .item.contested').count() == 1
    g.evaluate('scrollTo(0, 0)'); g.screenshot(path=f'{OUT}/73-filtres.png')
    for width in (320, 390, 1080, 1440):
        g.set_viewport_size({'width': width, 'height': 844}); g.wait_for_timeout(100)
        assert g.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
        print('  filtres', width, g.evaluate("(e => [e.scrollWidth, e.clientWidth])(document.querySelector('.status-seg'))"))
    g.set_viewport_size({'width': 390, 'height': 844}); g.click('.seg button:text-is("Tout")')
    print('Filtres OK')

    # --- Défilement : un autre onglet s'ouvre en haut, un retour retrouve sa position
    g.evaluate('scrollTo(0, 1500)'); go(g, 'Réglages'); assert top(g) == 0, top(g)
    back(g); assert tab(g) == 'Dépenses' and top(g) == 1500, top(g)
    g.click('nav .tab-add'); assert top(g) == 0; g.click('button:has-text("Retour")'); assert top(g) == 1500, top(g)
    g.wait_for_timeout(250); g.locator('.item-btn').nth(18).click(); y = top(g); g.keyboard.press('Escape'); assert top(g) == y
    print('Défilement OK')

    # --- Réglages : trois parties, chacune ouverte en haut, retrouvée après un détour, sans étape de retour
    go(g, 'Réglages'); part(g, 'Nos règles'); heads = {}
    for name in ('Nos règles', 'Documents', 'Mon compte'):
        g.evaluate('scrollTo(0, 9999)'); g.evaluate("(n) => [...document.querySelectorAll('.set-seg button')].find((b) => b.textContent === n).click()", name)
        assert name == 'Nos règles' or top(g) == 0, (name, top(g))
        heads[name] = g.locator('.settings h2, .settings .verify summary').all_inner_texts(); g.screenshot(path=f'{OUT}/80-reglages-{len(heads)}.png', full_page=True)
        assert g.evaluate('document.documentElement.scrollWidth <= innerWidth'), name
    print(' ', heads)
    assert heads['Documents'] == ['Relevé', 'Sauvegarde', 'Tableur (CSV)', 'Vérifier que rien n’a été modifié (avancé)']
    go(g, 'Accueil'); g.wait_for_timeout(250); go(g, 'Réglages'); assert g.inner_text('.set-seg .on') == 'Mon compte'
    back(g); assert tab(g) == 'Accueil'
    print('Réglages OK')

    # Déconnexion : retour ne rouvre rien
    go(g, 'Réglages'); part(g, 'Mon compte'); g.click('button:has-text("Se déconnecter")'); g.wait_for_selector('input[name=email]'); g.wait_for_timeout(300)
    assert g.locator('nav.tabbar').count() == 0
    login(g); go(g, 'Dépenses'); back(g); assert tab(g) == 'Accueil'

    # --- Version large : le volet n'est pas une étape, et Échap ne le ferme pas
    d = start(1440, 900); go(d, 'Dépenses'); d.locator('.row-btn').nth(1).click(); d.locator('.row-btn').nth(3).click()
    d.keyboard.press('Escape'); assert d.locator('.pane .sheet').count() == 1
    d.wait_for_timeout(300); d.screenshot(path=f'{OUT}/74-large-volet-croix.png')
    back(d); assert tab(d) == 'Accueil'
    go(d, 'Réglages')
    for i, name in enumerate(('Nos règles', 'Documents', 'Mon compte')): part(d, name); d.wait_for_timeout(200); d.screenshot(path=f'{OUT}/81-reglages-large-{i + 1}.png')
    print('Version large OK')

    # --- Solde : celui à qui on doit voit le calcul ; celui qui doit peut aussi noter son remboursement
    norm = lambda t: t.replace('\u202f', ' ').replace('\xa0', ' ')
    go(d, 'Accueil'); assert d.locator('.bal-pay').count() == 0
    d.click('.bal-calc'); d.wait_for_timeout(300); d.screenshot(path=f'{OUT}/75-calcul-large.png'); d.keyboard.press('Escape')
    j = start(390, 844, 'julien@exemple.fr'); due = norm(j.inner_text('.bal-amount'))
    j.screenshot(path=f'{OUT}/76-solde-du.png')
    j.click('.bal-calc'); j.wait_for_selector('.bd'); assert due in norm(j.inner_text('.bd-total')) and 'Vous devez à Camille' in j.inner_text('.bd-total')
    cents = lambda t: int(norm(t).replace('−', '-').replace('+', '').replace('€', '').replace(' ', '').replace(',', ''))
    lines = [cents(t) for t in j.locator('.bd summary .amount').all_inner_texts()]; assert sum(lines) == -cents(due), (lines, due)
    for i, det in enumerate(j.locator('.bd details').all()):
        det.locator('summary').click(); rows = [cents(t) for t in det.locator('.bd-row .amount').all_inner_texts()]; assert sum(rows) == lines[i], (rows, lines[i])
        det.locator('summary').click()
    j.locator('.bd summary').first.click(); j.wait_for_timeout(300); j.screenshot(path=f'{OUT}/77-calcul.png')
    j.locator('.bd-row').first.click(); assert j.locator('.detail-hero').count() == 1
    back(j); assert j.locator('.bd details[open]').count() == 1; back(j); assert sheets(j) == 0
    j.click('.bal-pay'); assert j.input_value('input[name=amount]') + ' €' == due and 'Versé par vous à Camille' in j.inner_text('.add-form')
    j.screenshot(path=f'{OUT}/78-noter-remboursement.png')
    j.fill('input[name=amount]', '50'); j.click('.add-form button.primary'); j.wait_for_selector('.banner.ok')
    assert 'Camille doit encore confirmer avoir reçu 50,00 €' in norm(j.inner_text('.balance'))
    j.click('.bal-pay'); rest = j.input_value('input[name=amount]'); assert cents(rest + ' €' if ',' in rest else rest + ',00') == cents(due) - 5000, rest
    j.click('.add-form button.primary'); j.wait_for_selector('.balance'); j.wait_for_timeout(200)
    assert j.locator('.bal-pay').count() == 0 and due in norm(j.inner_text('.bal-amount'))      # tout est versé, à confirmer
    j.screenshot(path=f'{OUT}/79-solde-verse.png')
    for width in (320, 1080):
        j.set_viewport_size({'width': width, 'height': 844}); j.click('.bal-calc'); assert j.evaluate('document.documentElement.scrollWidth <= innerWidth && document.querySelector(".sheet").scrollWidth <= document.querySelector(".sheet").clientWidth'), width
        j.keyboard.press('Escape')
    print('Solde OK')
    b.close()

print('ERRORS:', errors or 'none')
sys.exit(1 if errors else 0)
