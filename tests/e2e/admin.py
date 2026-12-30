"""Espace administrateur : connexion (session à part), refus, consultation, recherche, ordinateur et téléphone.
Usage : pip install playwright ; CHROME_PATH=/usr/bin/google-chrome python3 tests/e2e/admin.py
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
BASE = f'http://localhost:{srv.server_address[1]}/admin.html'
errors = []

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME_PATH') or None, args=['--no-sandbox'])

    def start(email, w=1200, scheme='light'):
        g = b.new_context(viewport={'width': w, 'height': 900}, color_scheme=scheme, locale='fr-FR', timezone_id='Europe/Paris', service_workers='block').new_page()
        g.on('pageerror', lambda e: errors.append(str(e))); g.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
        g.goto(BASE); g.fill('input[type=email]', email); g.click('button:has-text("Recevoir un code")')
        g.fill('input[name=v]', '000000'); g.click('button:has-text("Se connecter")'); g.wait_for_selector('.adm-err')      # code faux
        g.fill('input[name=v]', '123456'); g.click('button:has-text("Se connecter")')
        g.wait_for_selector('.qr img'); g.fill('input[name=v]', '654321'); g.click('button:has-text("Activer")')
        return g

    # Un compte ordinaire, même avec ses deux codes, ne voit rien.
    g = start('curieux@exemple.fr'); g.wait_for_selector('h1:has-text("Accès refusé")')
    assert g.locator('table').count() == 0 and 'exemple.fr' in g.inner_text('main')
    g.click('button:has-text("Se déconnecter")'); g.wait_for_selector('input[type=email]'); g.context.close(); print('Refus OK')

    for w, scheme in ((1200, 'light'), (390, 'dark')):
        g = start('admin@exemple.fr', w, scheme); g.wait_for_selector('.adm-tiles')
        t = g.inner_text('main').replace('\u202f', ' ').replace('\xa0', ' ')
        for x in ('Espaces (3)', 'camille@exemple.fr', 'invitation envoyée le', '1,3 Mo', 'Invitation, 29 déc., 10:00 : refusé (401)', 'Comptes sans espace (1)', 'agenda de garde', '3 liens de calendrier, dont 2 lus sur 7 jours', '<b>pas-du-html@exemple.fr'):
            assert x in t, (x, t)
        assert g.evaluate('document.documentElement.scrollWidth <= innerWidth'), w
        g.screenshot(path=f'{OUT}/110-admin-{w}.png', full_page=True)
        g.fill('input[type=search]', 'CAMILLE'); g.click('button:has-text("Rechercher")'); g.wait_for_selector('h2:has-text("Espaces (1)")')
        assert g.input_value('input[type=search]') == 'CAMILLE'
        g.fill('input[type=search]', 'personne'); g.click('button:has-text("Rechercher")'); g.wait_for_selector('text=Aucun espace pour cette adresse')
        g.context.close()

    # --- Sauvegarde : date, demande suivie jusqu'au bout sans perdre une saisie, retard, refus, rien de configuré
    g = start('admin@exemple.fr', 390); g.wait_for_selector('#sauvegarde:has-text("Dernière sauvegarde réussie")'); box = lambda: g.inner_text('#sauvegarde').replace('\xa0', ' ').replace('\u202f', ' ')
    assert 'Base : 35 ko. Justificatifs : 14, dont 0 nouveau.' in box() and '36 heures' not in box(), box()
    g.clock.install(); g.click('button:has-text("Sauvegarder maintenant")'); g.wait_for_selector('.adm-ok:has-text("Sauvegarde demandée")'); assert 'une à deux minutes' in box() and g.locator('button:has-text("Sauvegarder maintenant")').count() == 0
    g.fill('input[type=search]', 'saisie'); g.evaluate('window.__BACKUP_DONE = 1'); g.clock.run_for(11000); g.wait_for_selector('#sauvegarde:has-text("dont 1 nouveau")')
    assert g.input_value('input[type=search]') == 'saisie' and g.locator('button:has-text("Sauvegarder maintenant")').count() == 1; g.fill('input[type=search]', '')
    again = lambda js: (g.evaluate(js), g.click('button:has-text("Actualiser")'), g.wait_for_selector('button:has-text("Actualiser"):not([disabled])'))
    g.evaluate('window.__BACKUP_DONE = 0'); g.click('button:has-text("Sauvegarder maintenant")'); g.wait_for_selector('#sauvegarde:has-text("une à deux minutes")')
    again('window.__REFUSED = 1'); assert 'GitHub a refusé la demande' in box() and '(401)' in box(), box()
    again('window.__REFUSED = 0'); g.clock.run_for(21 * 60000); again('window.__OLD_BACKUP = 1'); assert 'n’a pas abouti' in box() and '36 heures' in box(), box()
    g.screenshot(path=f'{OUT}/114-admin-sauvegarde.png', full_page=True)
    again('window.__NO_TOKEN = 1'); assert 'il manque un jeton' in box() and g.locator('button:has-text("Sauvegarder maintenant")').count() == 0
    assert 'plus de dates' not in g.inner_text('main'); again('window.__OLD_DATES = 1'); assert 'n’a plus de dates après le 31 janv. 2027' in g.inner_text('main').replace('\xa0', ' ')
    again('window.__NO_CUSTODY = 1'); assert 'agenda de garde' not in g.inner_text('.adm-tiles')
    again('window.__NO_BACKUP = 1'); assert 'migration 023' in box() and g.locator('.adm-tiles').count() == 1
    g.context.close(); print('Sauvegarde OK')

    # --- Agir : suspendre, programmer, annuler, dépanner, effacer
    g = start('admin@exemple.fr', 390); g.wait_for_selector('.adm-tiles')
    manage = lambda who: g.click(f'button[aria-label^="Gérer l’espace de {who}"]')
    manage('camille'); g.wait_for_selector('h1:has-text("camille@exemple.fr et julien@exemple.fr")'); g.screenshot(path=f'{OUT}/111-admin-espace.png', full_page=True)
    assert 'Rythme en place, vacances partagées, 7 demandes dont 1 en attente, 3 liens de calendrier actifs (dernière lecture le' in g.inner_text('.adm-dl').replace('\xa0', ' '), g.inner_text('.adm-dl')
    g.click('button:has-text("Suspendre (lecture seule)")'); g.wait_for_selector('.adm-ok:has-text("Espace suspendu")'); g.click('button:has-text("Rétablir l’espace")'); g.wait_for_selector('.adm-ok:has-text("rétabli")')
    g.click('button:has-text("Programmer l’effacement")'); g.click('.adm-ask button:has-text("Programmer")'); g.wait_for_selector('.adm-ok:has-text("Les parents sont prévenus")')
    assert g.locator('button:has-text("Effacer définitivement")').count() == 0 and 'Rien ne s’efface tout seul' in g.inner_text('main')
    g.click('button:has-text("Annuler l’effacement")'); g.wait_for_selector('.adm-ok:has-text("annulé")')
    g.click('button:has-text("réinitialiser le code de julien")'); g.fill('input[name=code]', '000000'); g.click('.adm-ask button:has-text("Réinitialiser")'); g.wait_for_selector('.adm-err:has-text("pas le bon")')
    g.fill('input[name=code]', '654321'); g.click('.adm-ask button:has-text("Réinitialiser")'); g.wait_for_selector('.adm-ok:has-text("Code réinitialisé")')
    g.click('.adm-back'); manage('sasha'); g.click('button:has-text("Renvoyer l’invitation à alex")'); g.wait_for_selector('.adm-ok:has-text("renvoyée")')
    # Effacer : la mauvaise adresse ne suspend même pas l'espace, la bonne efface fichiers puis espace.
    g.click('button:has-text("Effacer tout de suite")'); g.fill('input[name=email]', 'camille@exemple.fr'); g.fill('input[name=code]', '654321'); g.screenshot(path=f'{OUT}/112-admin-effacer.png', full_page=True)
    g.click('.adm-ask button:has-text("Effacer définitivement")'); g.wait_for_selector('.adm-err:has-text("pas celle d’un parent")'); assert 'Suspendu' not in g.inner_text('.adm-dl')
    g.fill('input[name=email]', 'sasha.dupont-lemaire@exemple.fr'); g.fill('input[name=code]', '654321'); g.click('.adm-ask button:has-text("Effacer définitivement")')
    g.wait_for_selector('.adm-ok:has-text("Espace effacé")'); g.wait_for_selector('h2:has-text("Espaces (2)")')
    g.click('button[aria-label^="Effacer le compte"]'); g.fill('input[name=code]', '654321'); g.click('.adm-ask button:has-text("Effacer ce compte")'); g.wait_for_selector('h2:has-text("Comptes sans espace (0)")')
    assert g.evaluate('document.documentElement.scrollWidth <= innerWidth'); g.context.close(); print('Actions OK')

    # --- Côté parent : espace suspendu, puis effacement programmé
    for w in (390, 1200):
        g = b.new_context(viewport={'width': w, 'height': 844}, locale='fr-FR', timezone_id='Europe/Paris', service_workers='block').new_page()
        g.on('pageerror', lambda e: errors.append(str(e))); g.goto(BASE.replace('admin.html', ''))
        g.fill('input[name=email]', 'camille@exemple.fr'); g.click('button:has-text("Recevoir un code")'); g.fill('input[name=code]', '123456'); g.click('button:has-text("Se connecter")')
        g.wait_for_selector('text=Code de sécurité'); g.fill('input[name=code]', '654321'); g.click('button:has-text("Valider")'); g.wait_for_selector('nav.tabbar')
        g.evaluate('''() => { const d = JSON.parse(localStorage.fake_db); const id = d.members[0].household_id; let r = d.households.find((x) => x.id === id);
          if (!r) d.households.push(r = { id }); Object.assign(r, { suspended_at: '2026-12-29T10:00:00Z', erase_after: '2027-01-05T10:00:00Z' });
          d.members.forEach((m) => { localStorage['toured:' + m.user_id] = 'true'; }); localStorage.fake_db = JSON.stringify(d); }''')
        g.reload(); g.wait_for_selector('.suspended-card:has-text("sera effacé définitivement à partir du")'); g.wait_for_timeout(300); g.screenshot(path=f'{OUT}/113-suspendu-{w}.png')
        assert g.locator('.tab-add, section.todo').count() == 0 and g.locator('button:text-is("Valider"), button:has-text("Tout valider"), button:has-text("Noter un remboursement")').count() == 0, g.inner_text('#app')
        g.click('nav button:has-text("Dépenses")'); w < 1080 and g.locator('.item-btn').first.click(); g.wait_for_selector('.closed-note:has-text("suspendu")'); g.keyboard.press('Escape')
        g.click('nav button:has-text("Échanges")'); assert g.locator('button:has-text("Poser une question")').count() == 0 and 'suspendu' in g.inner_text('#app')
        g.click('nav button:has-text("Réglages")'); g.click('.set-seg button:has-text("Nos règles")'); assert g.locator('fieldset.rules[disabled]').count() == 1
        g.click('.set-seg button:has-text("Documents")'); assert g.locator('button:has-text("Sauvegarde")').count() > 0 and g.locator('text=Importer un CSV').count() == 0
        g.context.close()
    print('Espace suspendu OK')
    assert not errors, errors
    print('Consultation OK\nERRORS: none'); b.close()
