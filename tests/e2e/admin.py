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
        for x in ('Espaces (3)', 'camille@exemple.fr', 'invitation envoyée le', '1,3 Mo', 'Invitation, 29 déc., 10:00 : refusé (401)', 'Comptes sans espace (1)', '<b>pas-du-html@exemple.fr'):
            assert x in t, (x, t)
        assert g.evaluate('document.documentElement.scrollWidth <= innerWidth'), w
        g.screenshot(path=f'{OUT}/110-admin-{w}.png', full_page=True)
        g.fill('input[type=search]', 'CAMILLE'); g.click('button:has-text("Rechercher")'); g.wait_for_selector('h2:has-text("Espaces (1)")')
        assert g.input_value('input[type=search]') == 'CAMILLE'
        g.fill('input[type=search]', 'personne'); g.click('button:has-text("Rechercher")'); g.wait_for_selector('text=Aucun espace pour cette adresse')
        g.context.close()
    assert not errors, errors
    print('Consultation OK\nERRORS: none'); b.close()
