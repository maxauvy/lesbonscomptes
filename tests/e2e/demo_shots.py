"""Captures de démo en format mobile, avec le faux Supabase et les CSV de demo/.

Crée l'espace partagé de Camille et Julien, importe demo/demo-parent-1.csv et demo-parent-2.csv
dans l'ordre du README, valide la plupart des écritures (il en reste quelques-unes
« à valider » de chaque côté), puis prend les captures côté Camille.

Usage (depuis la racine du dépôt) :
  pip install playwright   (Chrome installé, ou bien : python3 -m playwright install chromium)
  python3 tests/e2e/demo_shots.py

  --out DOSSIER     où écrire les PNG (par défaut demo/captures-mobile, ignoré par git)
  --no-seed         ne pas réécrire demo/fake-db.json (l'espace servi par serve.py --demo)
  CHROME_PATH=...   navigateur à utiliser (sinon Google Chrome s'il est installé, sinon le Chromium de Playwright)

Les captures font 390×844 points à l'échelle 3 (1170×2532 px, un iPhone récent).
"""
import argparse, json, os, socket, sys, threading
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from serve import ROOT, SEED, make_server  # noqa: E402

A, B = 'camille@exemple.fr', 'julien@exemple.fr'
CSV1, CSV2 = os.path.join(ROOT, 'demo/demo-parent-1.csv'), os.path.join(ROOT, 'demo/demo-parent-2.csv')
KEEP_PENDING = 3  # écritures laissées « à valider » pour chaque parent
MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'


def free_port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0)); return s.getsockname()[1]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--out', default=os.path.join(ROOT, 'demo', 'captures-mobile'))
    ap.add_argument('--no-seed', action='store_true')
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)

    port = free_port()
    srv = make_server(port, 'fake')
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    base = f'http://localhost:{port}/'
    chrome = os.environ.get('CHROME_PATH') or (MAC_CHROME if os.path.exists(MAC_CHROME) else None)
    errors = []

    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=chrome, args=['--no-sandbox'])
        ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=3, locale='fr-FR',
                            timezone_id='Europe/Paris', is_mobile=True, has_touch=True, color_scheme='light',
                            service_workers='block')
        page = ctx.new_page()
        page.add_locator_handler(page.locator('.tour-skip'), lambda: page.click('.tour-skip'))   # visite guidée : passée
        page.on('pageerror', lambda e: errors.append(str(e)))
        page.on('dialog', lambda d: d.accept())

        def shot(n):
            page.wait_for_timeout(450); page.screenshot(path=os.path.join(a.out, f'{n}.png')); print('capture', n)

        def login(email, first):
            page.fill('input[name=email]', email); page.click('button:has-text("Recevoir un code")')
            page.wait_for_selector('input[name=code]'); page.fill('input[name=code]', '123456'); page.click('button:has-text("Se connecter")')
            page.wait_for_selector('text=Sécuriser votre compte' if first else 'text=Code de sécurité')
            page.fill('input[name=code]', '654321'); page.click('button:has-text("Activer")' if first else 'button:has-text("Valider")')

        def logout():
            page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Mon compte")'); page.click('button:has-text("Se déconnecter")'); page.wait_for_selector('input[name=email]')

        def relogin(email):
            logout(); login(email, False); page.wait_for_selector('nav.tabbar')

        def import_csv(path):
            page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Documents")'); page.evaluate("document.querySelector('details.verify').open = true"); page.wait_for_selector('.digest')
            page.set_input_files('input[type=file][accept*=csv]', path)
            page.wait_for_selector('.sheet'); page.click('.sheet button:has-text("Importer")')
            page.wait_for_selector('.banner.ok'); page.wait_for_timeout(300)

        def validate_others(keep):
            # valide les plus anciennes d'abord : les plus récentes restent « à valider »
            while True:
                page.click('nav button:has-text("Accueil")'); page.wait_for_timeout(250)
                cnt = page.locator('.todo .count')
                if (int(cnt.inner_text()) if cnt.count() else 0) <= keep: return
                page.click('nav button:has-text("Dépenses")'); page.click('.seg button:has-text("À traiter")'); page.wait_for_selector('.item-btn')
                page.locator('.item-btn').filter(has_not_text='Vous ·').last.click(); page.wait_for_selector('.sheet .detail-actions')
                page.locator('.sheet .detail-actions button').first.click(); page.wait_for_selector('.sheet form')
                page.click('.sheet form button.primary'); page.wait_for_selector('.banner.ok')
                page.wait_for_timeout(150)

        page.goto(base); page.wait_for_selector('input[name=email]'); shot('01-connexion')

        # Camille crée l'espace, Julien le rejoint
        login(A, True); page.wait_for_selector('text=Créer votre espace partagé')
        page.fill('input[name=me]', 'Camille'); page.fill('input[name=pname]', 'Julien'); page.fill('input[name=partner]', B); page.fill('input[name=kids]', 'Léa, Tom'); page.click('button:has-text("Créer l’espace")')
        page.wait_for_selector('.invite-callout')
        logout()
        login(B, True); page.wait_for_selector('text=Rejoindre l’espace')
        page.fill('input[name=me]', 'Julien'); page.click('button:has-text("Rejoindre l’espace")'); page.wait_for_selector('nav.tabbar')
        logout()

        # Imports dans l'ordre du README
        login(A, False); page.wait_for_selector('nav.tabbar'); import_csv(CSV1)
        relogin(B); import_csv(CSV2); validate_others(KEEP_PENDING)
        relogin(A); import_csv(CSV1); validate_others(KEEP_PENDING)

        if not a.no_seed:  # espace servi par serve.py --demo (déconnecté : on se reconnecte soi-même)
            db = json.loads(page.evaluate("localStorage.getItem('fake_db')")); db['session'] = None; db.pop('pending', None)
            with open(SEED, 'w', encoding='utf-8') as f: json.dump(db, f, ensure_ascii=False, indent=1); f.write('\n')
            print('espace de démo écrit dans', os.path.relpath(SEED, ROOT))

        # --- Captures côté Camille (rechargement : plus de bandeau « Validé. »)
        page.reload(); page.wait_for_selector('nav.tabbar'); page.wait_for_timeout(300)
        page.click('nav button:has-text("Accueil")'); page.wait_for_selector('.balance'); shot('02-accueil')
        page.click('nav button:has-text("Dépenses")'); page.click('button:has-text("Tout")'); page.wait_for_selector('.item'); shot('03-depenses')
        page.click('nav button:has-text("Accueil")'); page.locator('.todo .item-btn').first.click(); page.wait_for_selector('.sheet'); shot('04-fiche-ecriture')
        page.click('.sheet button:has-text("Fermer")')
        page.click('nav .tab-add'); page.wait_for_selector('input[name=amount]')
        page.fill('input[name=amount]', '42,80'); page.fill('input[name=desc]', 'Pharmacie (sirop + pansements)')
        page.evaluate('document.activeElement.blur()'); shot('05-ajout')  # options repliées : la saisie courante
        page.click('button:has-text("Retour")')
        page.click('nav button:has-text("Questions")'); page.wait_for_selector('.item-btn'); shot('06-questions')
        page.locator('.item-btn').first.click(); page.wait_for_selector('.sheet .bubble'); shot('07-discussion')
        page.click('.sheet button.back')
        page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Documents")'); page.evaluate("document.querySelector('details.verify').open = true"); page.wait_for_selector('.digest'); shot('08-reglages')
        page.click('.set-seg button:has-text("Mon compte")'); page.click('.seg button:has-text("Sombre")')
        page.click('nav button:has-text("Accueil")'); page.wait_for_selector('.balance'); shot('09-accueil-sombre')
        page.click('nav button:has-text("Dépenses")'); page.click('button:has-text("Tout")'); shot('10-depenses-sombre')
        b.close()

    srv.shutdown()
    print('captures dans', a.out)
    if errors:
        print('ERREURS JS :', errors); sys.exit(1)


if __name__ == '__main__':
    main()
