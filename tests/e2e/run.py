"""Test de bout en bout de l'interface dans un vrai navigateur, contre un FAUX Supabase
(tests/e2e/fake-supabase.js) : ne teste pas la sécurité (voir db.test.mjs) mais que
l'interface déroule correctement tous les parcours.
Usage : (cd <racine> && python3 -m http.server 8765 &) ; pip install playwright ;
        CHROME_PATH=/usr/bin/google-chrome python3 tests/e2e/run.py
"""
import os, re, sys, json
from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get('APP_URL', 'http://localhost:8765/')
HERE = os.path.dirname(os.path.abspath(__file__))
FAKE = open(os.path.join(HERE, 'fake-supabase.js')).read()
CFG = "export const SUPABASE_URL='https://abcdefgh.supabase.co'; export const SUPABASE_ANON_KEY='sb_publishable_test';"
OUT = os.path.join(HERE, 'shots')
os.makedirs(OUT, exist_ok=True)
errors = []

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME_PATH') or None, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='fr-FR', timezone_id='Europe/Paris')
    ctx.route('**/vendor/supabase.js', lambda r: r.fulfill(body=FAKE, content_type='application/javascript'))
    ctx.route('**/config.js', lambda r: r.fulfill(body=CFG, content_type='application/javascript'))
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(('pageerror', str(e))))
    page.on('console', lambda m: errors.append(('console', m.text)) if m.type == 'error' else None)
    page.on('dialog', lambda d: d.accept())
    shot = lambda n: page.screenshot(path=f'{OUT}/{n}.png')
    txt = lambda: page.inner_text('#app')

    def login(email, first=True):
        page.fill('input[name=email]', email); page.click('button:has-text("Recevoir un code")')
        page.wait_for_selector('input[name=code]'); page.fill('input[name=code]', '123456'); page.click('button:has-text("Se connecter")')

    page.goto(BASE); page.wait_for_selector('input[name=email]'); shot('01-login')
    t = txt(); assert 'Comment ça marche' in t and 'Google Authenticator' in t and 'Questions fréquentes' in t, t
    page.screenshot(path=f'{OUT}/01b-landing-full.png', full_page=True)
    # --- Page publique « À quoi ça ressemble » : depuis l'accueil, sans compte ; toutes les captures se chargent
    page.wait_for_function("[...document.querySelectorAll('.lp-preview img')].every((i) => i.complete && i.naturalWidth > 0)", timeout=5000)   # vignettes chargées
    page.locator('.lp-preview').screenshot(path=f'{OUT}/01d-carte-apercu.png'); page.click('.lp-preview'); page.wait_for_selector('h1:has-text("À quoi ça ressemble")')
    assert page.locator('.ap-step').count() == 8 and page.locator('.ap-step img').count() == 10
    for img in page.locator('.ap-step img').all(): img.scroll_into_view_if_needed()          # images chargées à l'approche
    page.wait_for_function("[...document.querySelectorAll('.ap-step img')].every((i) => i.complete && i.naturalWidth > 0)", timeout=10000)
    assert all(page.locator('.ap-step img').evaluate_all("(l) => l.map((i) => !!i.alt)")), 'texte alternatif manquant'
    page.screenshot(path=f'{OUT}/01c-apercu-full.png', full_page=True)
    page.click('.ap-end a:has-text("Commencer")'); page.wait_for_selector('input[name=email]')
    print('Page « À quoi ça ressemble » OK')
    # --- Grand écran : présentation et connexion côte à côte ; sur téléphone, l'une sous l'autre
    side = lambda: page.evaluate("(() => { const [a, b] = ['.lp-pitch', '.lp-form'].map((s) => document.querySelector(s).getBoundingClientRect()); return b.left >= a.right && b.top < a.bottom; })()")
    phone = page.viewport_size; assert not side()
    for w in (900, 1100, 1440, 1920):
        page.set_viewport_size({'width': w, 'height': 900}); assert side() and page.evaluate('document.documentElement.scrollWidth <= innerWidth'), w
    page.set_viewport_size(phone)
    # --- Page publique « Vos données » : depuis l'accueil, sans compte
    assert 'Application en test, sans garantie' in page.inner_text('.lp-hero')
    assert page.locator('.lp-foot a:has-text("Code source")').get_attribute('href').startswith('https://')
    page.click('.lp-foot a:has-text("Vos données")'); page.wait_for_selector('h1:has-text("Vos données")')
    assert page.locator('a[href^="mailto:"]').count() == 2 and page.evaluate('document.documentElement.scrollWidth <= innerWidth')
    page.screenshot(path=f'{OUT}/01e-donnees.png', full_page=True)
    page.click('.ap-top a:has-text("Retour")'); page.wait_for_selector('input[name=email]')

    # --- Parent A : connexion, MFA, création
    login('a@ex.fr')
    page.wait_for_selector('text=Sécuriser votre compte'); page.wait_for_selector('.qr img'); shot('02-mfa-enroll')
    assert page.locator('a[href^="otpauth://"]').count() == 0  # ordinateur : QR code, pas de lien
    page.fill('input[name=code]', '654321'); page.click('button:has-text("Activer")')
    page.wait_for_selector('text=Créer votre espace partagé'); shot('03-create')
    assert page.locator('.test-notice').count() == 1; page.fill('input[name=me]', 'Alice'); page.fill('input[name=pname]', 'Bob'); page.fill('input[name=partner]', 'b@ex.fr'); page.click('button:has-text("Créer l’espace")')
    # Première arrivée : visite guidée (7 bulles), une seule fois par appareil.
    page.wait_for_selector('.tour'); assert 'Bienvenue, Alice' in page.inner_text('.tour'); shot('04a-tour-start')
    titles = []
    for i in range(7):
        titles.append(page.inner_text('.tour h2'))
        assert (page.locator('.tour-hole').count() == 1) == (i > 0), i
        if i == 2:
            hole, plus = page.locator('.tour-hole').bounding_box(), page.locator('.tab-add').bounding_box()
            assert hole['x'] < plus['x'] and hole['x'] + hole['width'] > plus['x'] + plus['width'] and hole['y'] < plus['y'], (hole, plus)
            shot('04b-tour-add')
        page.click('.tour-next')
    assert titles == ['Bienvenue, Alice !', 'Qui doit combien', 'Noter une dépense', 'Les dépenses', 'Les échanges', 'L’agenda de garde', 'Réglages'], titles
    assert page.locator('.tour').count() == 0
    page.reload(); page.wait_for_selector('nav.tabbar'); page.wait_for_timeout(300); assert page.locator('.tour').count() == 0
    page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Mon compte")'); page.click('button:has-text("Revoir la visite guidée")'); page.wait_for_selector('.tour')
    page.keyboard.press('Escape'); assert page.locator('.tour').count() == 0
    page.click('nav button:has-text("Accueil")')
    # Pour les autres comptes : la visite est passée automatiquement si elle s'affiche.
    page.add_locator_handler(page.locator('.tour-skip'), lambda: page.click('.tour-skip'))
    # Pas d'écran d'attente : Alice arrive dans l'application, avec un encart pour inviter Bob.
    page.wait_for_selector('.invite-callout'); assert 'Bob n’a pas encore rejoint' in txt() and 'Invitation envoyée par e-mail à b@ex.fr' in txt(), txt(); shot('04-start-alone')
    page.click('.invite-callout button:has-text("Relancer Bob")'); page.wait_for_selector('.sheet .invite-msg'); page.wait_for_timeout(300); shot('04c-relancer')
    page.click('.sheet button:has-text("Renvoyer l’e-mail")'); page.wait_for_selector('.banner.ok:has-text("Invitation envoyée à b@ex.fr")')
    page.click('.sheet button:has-text("Renvoyer l’e-mail")'); page.wait_for_selector('.banner.bad:has-text("Attendez un peu")')
    m = page.inner_text('.invite-msg'); assert 'Ouvre ce lien sur ton téléphone' in m and BASE in m and 'b@ex.fr' in m and 'déjà commencé' not in m
    page.click('.sheet button:has-text("Fermer")')
    page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Nos règles")'); assert 'invitation en attente' in txt()
    page.click('.set-seg button:has-text("Mon compte")'); page.click('button:has-text("Se déconnecter")'); page.wait_for_selector('input[name=email]')

    # --- Un inconnu : ne voit aucune invitation
    login('eve@ex.fr'); page.wait_for_selector('text=Sécuriser votre compte')
    page.fill('input[name=code]', '654321'); page.click('button:has-text("Activer")')
    page.wait_for_selector('text=Créer votre espace partagé'); assert 'vous invite' not in txt()
    page.click('button:has-text("Se déconnecter")'); page.wait_for_selector('input[name=email]')

    # --- Parent B : rejoint
    login('b@ex.fr'); page.wait_for_selector('text=Sécuriser votre compte')
    page.fill('input[name=code]', '654321'); page.click('button:has-text("Activer")')
    page.wait_for_selector('text=Rejoindre l’espace'); assert 'a@ex.fr' in txt(); shot('05-join')
    assert page.input_value('input[name=me]') == 'Bob'  # prénom proposé par Alice
    page.click('button:has-text("Rejoindre l’espace")')
    page.wait_for_selector('nav.tabbar'); shot('06-main-empty')
    assert page.locator('.sheet').count() == 0 and page.locator('.invite-callout').count() == 0  # rien saisi avant : pas d'accueil
    assert page.locator('nav.tabbar button').all_inner_texts() == ['Accueil', 'Dépenses', '', 'Échanges', 'Réglages'], page.locator('nav.tabbar button').all_inner_texts()

    # --- B ajoute une dépense
    page.click('nav button:has-text("Dépenses")'); page.click('nav .tab-add'); page.wait_for_selector('input[name=amount]')
    assert page.locator('nav.tabbar').count() == 0  # l'ajout s'affiche en plein écran
    page.click('button:has-text("Retour")'); page.wait_for_selector('.seg button:has-text("Les miennes")')
    page.click('nav .tab-add'); page.wait_for_selector('input[name=amount]')
    page.fill('input[name=amount]', '34,50'); page.fill('input[name=desc]', 'Pharmacie')
    assert page.is_visible('.cats-pick') and page.is_visible('.file-pick') and not page.is_visible('.share-pick')  # catégorie et photo visibles, le reste replié
    page.click('.cats-pick label:has-text("Santé")')
    assert page.evaluate("document.querySelector('.add-result').getBoundingClientRect().bottom < innerHeight - 80")  # ce que l'autre devra : visible sans défiler
    assert 'Alice vous devra 17,25 €' in txt().replace('\u202f', ' ').replace('\xa0', ' '), txt()
    shot('07-add-form')
    page.click('button:has-text("Enregistrer")'); page.wait_for_selector('.seg button:has-text("Les miennes")'); page.wait_for_selector('.item')
    t = txt().replace('\u202f', ' ').replace('\xa0', ' ')
    assert 'En attente (1)' in t and 'À traiter (' not in t and 'Vous 34,50 €' in t, t
    assert page.locator('.month-head').count() == 1 and page.locator('button:has-text("Ajouter une dépense")').count() == 0
    shot('08-depenses-bob')
    # B ne peut pas valider sa propre dépense : le détail ne propose que Corriger / Annuler
    page.click('.item-btn'); page.wait_for_selector('.sheet'); s = page.inner_text('.sheet')
    assert 'Corriger' in s and 'Valider' not in s and 'Pas d’accord' not in s, s
    assert 'Payé par vous' in s and 'Saisie par vous' in s and 'Validation par Alice' in s and 'Part d’Alice' in s, s; page.wait_for_timeout(400); shot('09-detail-own')
    page.click('button:has-text("Fermer")')
    page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Documents")'); page.evaluate("document.querySelector('details.verify').open = true"); page.wait_for_selector('.digest'); shot('10-settings')
    digest_b = page.inner_text('.digest')
    # Apparence : le choix est appliqué tout de suite, conservé au rechargement, et « Automatique » l'efface
    bg = lambda: page.evaluate("getComputedStyle(document.body).backgroundColor")
    page.click('.set-seg button:has-text("Mon compte")'); page.click('.seg button:has-text("Sombre")'); assert page.evaluate("document.documentElement.dataset.theme") == 'dark'
    dark_bg = bg(); shot('10b-settings-dark')
    page.click('.seg button:has-text("Clair")'); assert bg() != dark_bg
    page.click('.seg button:has-text("Sombre")'); page.reload(); page.wait_for_selector('nav.tabbar')
    assert page.evaluate("document.documentElement.dataset.theme") == 'dark' and bg() == dark_bg
    page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Mon compte")'); page.click('.seg button:has-text("Automatique")')
    assert page.evaluate("'theme' in document.documentElement.dataset") is False
    assert page.evaluate("localStorage.getItem('theme')") is None
    page.click('button:has-text("Se déconnecter")'); page.wait_for_selector('input[name=email]')

    # --- A : connexion + second facteur, puis validation
    login('a@ex.fr'); page.wait_for_selector('text=Code de sécurité'); shot('11-mfa-challenge')
    page.fill('input[name=code]', '000000'); page.click('button:has-text("Valider")'); page.wait_for_selector('.banner.bad')
    page.fill('input[name=code]', '654321'); page.click('button:has-text("Valider")')
    page.wait_for_selector('nav.tabbar'); page.wait_for_timeout(300); shot('12-home-alice'); assert 'À vous de valider' in txt() and page.locator('.todo .count').inner_text() == '1'; assert 'Pharmacie' in txt()
    page.click('.item-btn'); page.wait_for_selector('.sheet'); s = page.inner_text('.sheet')
    assert 'Valider' in s and 'Pas d’accord' in s and 'Corriger' not in s
    assert 'Bob a payé' in s and 'Saisie par Bob' in s and 'Votre validation' in s and 'Votre part' in s, s; page.wait_for_timeout(400); shot('13-detail-other')
    page.click('.sheet button:has-text("Fermer")')
    assert page.locator('button:has-text("Tout valider")').count() == 0  # une seule : pas de « Tout valider »
    page.click('.todo-card .todo-actions button:has-text("Valider")')  # validation en un geste, sans fenêtre
    page.wait_for_selector('.banner.ok'); page.wait_for_selector('.balance'); assert 'À vous de valider' not in txt()
    t = txt().replace('\u202f', ' ').replace('\xa0', ' ')
    assert 'Vous devez à Bob' in t and '17,25 €' in t, t; shot('14-balance-confirmed')

    # --- A ajoute, corrige, regarde le journal
    page.click('nav button:has-text("Accueil")'); page.click('nav .tab-add'); page.fill('input[name=amount]', '100'); page.fill('input[name=desc]', 'Cantine')
    page.click('summary:has-text("Plus d’options")'); page.click('.cats-pick label:has-text("Scolarité")')
    page.click('.share-pick label:has-text("30 %")')
    assert 'Bob vous devra 70,00 €' in page.inner_text('.add-result').replace('\u202f', ' ').replace('\xa0', ' '); shot('07b-add-share')
    page.click('button:has-text("Enregistrer")'); page.wait_for_selector('.balance')
    t = txt().replace('\u202f', ' ').replace('\xa0', ' ')
    assert 'En comptant ce qui est encore à valider : Bob vous doit 52,75 €' in t and 'En attente' in t, t
    page.click('nav button:has-text("Dépenses")'); page.click('button:has-text("Tout")'); page.wait_for_selector('.item'); shot('15-journal')
    page.locator('.item-btn', has_text='Cantine').click(); page.click('.sheet button:has-text("Corriger")')
    page.wait_for_selector('text=Corriger la dépense'); assert page.input_value('input[name=desc]') == 'Cantine'
    page.fill('input[name=amount]', '120'); page.fill('input[name=note]', 'Montant corrigé'); shot('16-amend')
    page.click('button:has-text("Enregistrer la correction")'); page.wait_for_selector('.seg button:has-text("Les miennes")')
    page.click('nav button:has-text("Dépenses")'); page.click('button:has-text("Tout")')
    page.locator('.item-btn', has_text='Cantine').click(); page.wait_for_selector('text=Modifications précédentes'); page.wait_for_timeout(400); shot('17-history')
    s = page.inner_text('.sheet'); assert '120,00' in s.replace('\xa0', ' ').replace('\u202f', ' ') and 'Montant corrigé' in s
    # Annulation
    page.click('.sheet button:has-text("Annuler")'); page.fill('.sheet input[name=note]', 'Doublon'); page.click('.sheet form button:has-text("Confirmer l’annulation")')
    page.wait_for_selector('.banner.ok'); page.click('nav button:has-text("Dépenses")'); page.click('summary:has-text("Annulées")'); page.wait_for_selector('.item.voided'); shot('18-voided')
    page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Documents")'); page.evaluate("document.querySelector('details.verify').open = true"); page.wait_for_selector('.digest'); digest_a = page.inner_text('.digest')

    # --- Contestation par B
    page.click('.set-seg button:has-text("Mon compte")'); page.click('button:has-text("Se déconnecter")'); page.wait_for_selector('input[name=email]')
    login('b@ex.fr'); page.wait_for_selector('text=Code de sécurité'); page.fill('input[name=code]', '654321'); page.click('button:has-text("Valider")')
    page.wait_for_selector('nav.tabbar'); page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Documents")'); page.evaluate("document.querySelector('details.verify').open = true"); page.wait_for_selector('.digest')
    assert page.inner_text('.digest') != digest_b  # le journal a évolué
    print('digest A/B:', digest_a, page.inner_text('.digest'))
    shot('19-settings-bob')
    # --- Contenu hostile saisi par l'autre parent : doit rester du texte inerte
    page.click('nav button:has-text("Accueil")'); page.click('nav .tab-add'); page.wait_for_selector('input[name=amount]')
    page.fill('input[name=amount]', '1'); page.fill('input[name=desc]', '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>')
    page.click('button:has-text("Enregistrer")'); page.wait_for_selector('.balance')
    page.click('nav button:has-text("Accueil")'); page.click('nav .tab-add'); page.fill('input[name=amount]', '2'); page.fill('input[name=desc]', '=HYPERLINK("http://evil","x")')
    page.click('button:has-text("Enregistrer")'); page.wait_for_selector('.balance')
    page.click('nav button:has-text("Dépenses")'); page.click('button:has-text("Tout")'); page.wait_for_timeout(300)
    assert page.evaluate('window.__xss') is None
    assert '<img src=x' in txt() and page.locator('#app img').count() == 0
    page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Documents")')
    with page.expect_download() as dl: page.click('button:has-text("Exporter seulement le CSV")')
    csv = open(dl.value.path(), encoding='utf-8-sig').read()
    assert "\"'=HYPERLINK" in csv, csv   # formule neutralisée
    assert csv.splitlines()[0].startswith('"Date";"Type";"Par";"Description"') and 'Part du payeur (%)' in csv.splitlines()[0], csv
    assert csv.count(chr(10)) >= 3
    print('CSV OK, XSS inerte')

    # --- Sauvegarde ZIP (avec un justificatif) et relevé imprimable
    import zipfile, tempfile
    pdf = os.path.join(tempfile.mkdtemp(), 'ticket.pdf'); open(pdf, 'wb').write(b'%PDF-1.4 test')
    page.click('nav button:has-text("Accueil")'); page.click('nav .tab-add'); page.fill('input[name=amount]', '80'); page.fill('input[name=desc]', 'Lunettes : verres/monture')
    page.set_input_files('input[name=receipt]', pdf); assert page.inner_text('.file-pick.picked') == 'ticket.pdf'
    page.click('button:has-text("Enregistrer")'); page.wait_for_selector('.balance')
    page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Documents")')
    with page.expect_download() as dl: page.click('button:has-text("Sauvegarde complète")')
    assert dl.value.suggested_filename.endswith('.zip')
    z = zipfile.ZipFile(dl.value.path()); assert z.testzip() is None
    names = z.namelist()
    assert names[0] == 'LISEZMOI.txt' and any(n.endswith('.csv') for n in names) and any(n.startswith('releve-') for n in names), names
    rec = [n for n in names if n.startswith('justificatifs/')]
    assert len(rec) == 1 and re.match(r'justificatifs/\d{4}-\d\d-\d\d Lunettes verres monture \([0-9a-f-]{8}\)\.pdf$', rec[0]), rec
    assert z.read(rec[0]).startswith(b'fichier:')
    zcsv = z.read([n for n in names if n.endswith('.csv')][0]).decode('utf-8-sig')
    assert rec[0] in zcsv and '"Justificatif"' in zcsv.splitlines()[0], zcsv.splitlines()[0]
    zhtml = z.read([n for n in names if n.startswith('releve-')][0]).decode('utf-8')
    assert '<script' not in zhtml and '&lt;img src=x' in zhtml and f'href="{rec[0]}"' in zhtml and '.releve' in zhtml
    assert re.search(r'>oui · [0-9a-f-]{8}</a>', zhtml), 'lien vers le justificatif'
    assert 'Sauvegarde téléchargée (1 justificatif)' in txt(), txt()
    page.evaluate("() => { window.print = () => { window.__printed = (window.__printed || 0) + 1 } }")
    page.click('button:has-text("Relevé imprimable")'); page.wait_for_selector('.sheet .st-preview')
    page.click('.sheet .pill:has-text("Cette année")'); shot('20b-releve-choix')
    page.click('.sheet button:has-text("Imprimer ou enregistrer en PDF")')
    assert page.evaluate('window.__printed') == 1
    r = page.inner_text('#print-root')
    assert 'Synthèse' in r and 'Dépenses et remboursements validés' in r and 'Code de vérification' in r and 'Lunettes' in r, r
    assert page.locator('#print-root img, #print-root script').count() == 0 and '<img src=x' in r
    page.set_viewport_size({'width': 794, 'height': 1123})                        # largeur d'une page A4
    page.emulate_media(media='print'); assert not page.is_visible('#app') and page.is_visible('#print-root .releve')
    page.screenshot(path=os.path.join(OUT, '20c-releve-impression.png'), full_page=True)
    page.emulate_media(media='screen'); assert not page.is_visible('#print-root')
    page.set_viewport_size({'width': 390, 'height': 844})
    page.click('.sheet button:has-text("Fermer")')
    print('ZIP et relevé OK')
    # --- Questions / tâches : Bob pose une question
    norm = lambda x: x.replace('\u202f', ' ').replace('\xa0', ' ')
    def relogin(email):
        page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Mon compte")'); page.click('button:has-text("Se déconnecter")'); page.wait_for_selector('input[name=email]')
        login(email); page.wait_for_selector('text=Code de sécurité'); page.fill('input[name=code]', '654321'); page.click('button:has-text("Valider")')
        page.wait_for_selector('nav.tabbar')
    page.click('nav button:has-text("Échanges")'); page.wait_for_selector('text=Aucun échange en cours'); shot('21-questions-empty')
    page.click('button:has-text("Poser une question")'); page.wait_for_selector('.sheet input[name=t_title]')
    page.fill('input[name=t_title]', 'As-tu pris rdv chez le médecin ?'); page.fill('textarea[name=t_body]', 'Pour le vaccin de Léa')
    assert page.is_checked('.sheet input[name=t_cat][value="Autre"]')            # par défaut, comme une dépense
    page.click('.sheet .cats-pick label:has-text("Santé")'); shot('22-new-question')
    page.click('.sheet button:has-text("Envoyer")'); page.wait_for_selector('.sheet .bubble.opening')
    s = page.inner_text('.sheet'); assert 'En attente d’Alice' in s and 'Marquer comme répondue' in s and 'Question · Santé' in s, s
    page.click('.sheet button.back'); assert 'Vous : Pour le vaccin de Léa' in txt(), txt()
    assert page.locator('select[name=qcat]').count() == 0                          # une seule catégorie : pas de filtre

    # --- Alice : badge, répond, ne peut pas clore ; pose une question sur une dépense de Bob
    relogin('a@ex.fr')
    assert 'Échanges qui vous attendent (1)' in txt(), txt()
    assert page.locator('nav button:has-text("Échanges") .badge').inner_text() == '1'
    page.click('nav button:has-text("Échanges")'); page.click('.item-btn:has-text("médecin")'); page.wait_for_selector('.sheet textarea[name=reply]')
    s = page.inner_text('.sheet'); assert 'C’est à Bob de marquer' in s and 'Marquer comme' not in s and 'Retirer' not in s, s
    # Un rafraîchissement pendant la saisie ne perd ni le texte ni le focus
    page.fill('textarea[name=reply]', 'Oui, mardi 17h'); page.focus('textarea[name=reply]')
    page.evaluate("document.dispatchEvent(new Event('visibilitychange'))"); page.wait_for_timeout(400)
    assert page.input_value('textarea[name=reply]') == 'Oui, mardi 17h'
    assert page.evaluate("document.activeElement && document.activeElement.name") == 'reply'
    page.click('.sheet button.send'); page.wait_for_selector('.msg.mine .bubble:has-text("mardi 17h")'); shot('23-thread-reply')
    assert page.input_value('textarea[name=reply]') == ''
    page.click('.sheet button.back'); assert 'Vous : Oui, mardi 17h' in txt(), txt()
    page.click('nav button:has-text("Dépenses")'); page.click('button:has-text("Tout")'); page.locator('.item-btn', has_text='Pharmacie').click()
    page.click('.sheet button:has-text("Poser une question")'); page.wait_for_selector('.sheet .callout:has-text("Pharmacie")')
    assert page.is_checked('.sheet input[name=t_cat][value="Santé"]')            # celle de la dépense…
    page.click('.sheet .cats-pick label:has-text("Autre")')                          # … qu'on peut changer
    page.fill('input[name=t_title]', 'Remboursée par la mutuelle ?'); page.click('.sheet button:has-text("Envoyer")')
    page.wait_for_selector('.sheet button:has-text("À propos de : Pharmacie")'); shot('24-thread-on-entry')
    page.click('.sheet button:has-text("À propos de : Pharmacie")'); page.wait_for_selector('text=Questions sur cette dépense')
    page.click('.sheet button:has-text("Fermer")'); assert '1 question en cours' in txt(), txt()

    # --- Bob : valide la réponse (lui seul), répond à Alice
    relogin('b@ex.fr')
    assert 'Échanges qui vous attendent (2)' in txt(), txt()
    page.click('nav button:has-text("Échanges")'); shot('25-questions-bob')
    # Filtre par catégorie : Santé (médecin) et Autre (question sur la pharmacie)
    page.select_option('select[name=qcat]', 'Santé'); page.wait_for_timeout(200)
    titles = page.locator('.list .item-title').all_inner_texts(); assert titles == ['As-tu pris rdv chez le médecin ?'], titles
    page.select_option('select[name=qcat]', '*groupes'); page.wait_for_timeout(200)       # regroupées, dans l'ordre des catégories
    heads = page.locator('.cat-group .month-head').all_inner_texts(); assert [x.split('\n')[0] for x in heads] == ['Santé', 'Autre'], heads
    assert page.locator('.cat-group:has-text("Santé") .item-title').all_inner_texts() == ['As-tu pris rdv chez le médecin ?']; shot('25b-questions-groupees')
    page.select_option('select[name=qcat]', ''); page.wait_for_timeout(200)
    assert page.locator('.list .item-title').count() == 2 and page.locator('.cat-group').count() == 0
    page.click('.item-btn:has-text("médecin")'); page.wait_for_selector('.sheet .chip:has-text("Réponse à valider")')
    page.click('.sheet button:has-text("Marquer comme répondue")'); page.wait_for_selector('.banner.ok')
    page.wait_for_selector('.sheet .event.resolved'); assert 'Rouvrir la question' in page.inner_text('.sheet'); shot('26-resolved')
    page.click('.sheet button.back')
    page.click('.item-btn:has-text("mutuelle")'); page.fill('textarea[name=reply]', 'Oui, 60 % remboursés'); page.click('.sheet button.send')
    page.wait_for_selector('.msg.mine'); s = page.inner_text('.sheet'); assert 'Marquer comme' not in s
    page.click('.sheet button.back'); page.click('.seg button:has-text("Terminés")'); assert 'Répondue' in txt()
    page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Documents")'); page.evaluate("document.querySelector('details.verify').open = true"); page.wait_for_selector('.ddigest'); assert page.inner_text('.ddigest') != '—'; shot('27-settings-digests')
    print('Questions OK')

    # --- Alice : « Tout valider » les trois dépenses de Bob
    relogin('a@ex.fr'); assert page.locator('.todo .count').inner_text() == '3', txt()
    page.click('button:has-text("Tout valider (3)")'); page.wait_for_selector('.sheet .recap'); shot('28-review-all')
    assert page.locator('.sheet .recap li').count() == 3
    page.click('.sheet button:has-text("Valider les 3")'); page.wait_for_selector('.banner.ok')
    assert 'À vous de valider' not in txt(), txt()
    print('Validation rapide OK')

    # --- Revenus et mouvements de chaque mois (Alice)
    import datetime as _dt
    page.click('nav .tab-add'); page.click('.seg button:has-text("Revenu")')
    assert 'Reçu par vous' in txt(), txt()
    page.fill('input[name=amount]', '140'); page.fill('input[name=desc]', 'Allocations familiales')
    page.click('summary:has-text("Plus d’options")'); page.click('label.check-row')
    assert 'Vous devrez 70,00 € à Bob' in norm(page.inner_text('.add-result')), page.inner_text('.add-result'); shot('36-add-revenu')
    page.click('button:has-text("Enregistrer et envoyer")'); page.wait_for_selector('.banner.ok')
    assert 'reproposé le' in txt(), txt()
    assert page.locator('.rec-due').count() == 0                                  # prochain : le mois prochain
    page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Nos règles")'); rp = page.inner_text('.rec-panel')
    assert 'Allocations familiales' in rp and 'de chaque mois' in rp and '140,00 €' in norm(rp), rp
    page.click('.rec-panel .item-btn:has-text("Allocations")'); page.fill('.sheet input[name=amount]', '150')
    page.click('.sheet button:has-text("Enregistrer")'); page.wait_for_selector('.banner.ok')
    assert '150,00 €' in norm(page.inner_text('.rec-panel'))
    # Trois modèles dont l'échéance est arrivée (ce mois-ci, le 1er) : un clic, corriger, ou sauter.
    first = _dt.date.today().replace(day=1).isoformat()
    page.evaluate('''(first) => {
      const db = JSON.parse(localStorage.getItem('fake_db')); const a = db.members.find((m) => m.display_name === 'Alice');
      const mk = (id, description, amount_cents) => ({ id, household_id: a.household_id, author: a.user_id, kind: 'expense', amount_cents, description,
        category: 'Scolarité', author_share_pct: 50, day_of_month: 1, next_on: first, ends_on: null, active: true, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z' });
      db.recurrences = [...(db.recurrences || []), mk('r-cantine', 'Cantine', 7280), mk('r-assur', 'Assurance scolaire', 1200), mk('r-garde', 'Garderie', 4000)];
      localStorage.setItem('fake_db', JSON.stringify(db)); }''', first)
    page.click('nav button:has-text("Accueil")'); page.evaluate("document.dispatchEvent(new Event('visibilitychange'))")
    page.wait_for_selector('.rec-due'); assert page.inner_text('.rec-due .count') == '3'; shot('37-rec-due')
    page.click('.rec-due .todo-card:has-text("Garderie") button:has-text("Enregistrer")'); page.wait_for_selector('.banner.ok')
    assert '« Garderie » enregistré' in txt() and page.inner_text('.rec-due .count') == '2', txt()
    page.click('.rec-due .todo-card:has-text("Assurance") button:has-text("Pas ce mois-ci")'); page.wait_for_selector('.banner.ok')
    assert page.inner_text('.rec-due .count') == '1'
    page.click('.rec-due .item-btn:has-text("Cantine")'); page.wait_for_selector('h1:has-text("Enregistrer ce mois-ci")')
    assert page.input_value('input[name=amount]') == '72,8' and page.input_value('input[name=date]') == first
    page.fill('input[name=amount]', '80'); page.click('button:has-text("Enregistrer et envoyer")'); page.wait_for_selector('.banner.ok')
    page.click('nav button:has-text("Accueil")'); assert page.locator('.rec-due').count() == 0
    db = page.evaluate("JSON.parse(localStorage.getItem('fake_db'))")
    nxt = {r['id']: r['next_on'] for r in db['recurrences']}
    nm = (_dt.date.today().replace(day=28) + _dt.timedelta(days=5)).replace(day=1).isoformat()
    assert nxt['r-cantine'] == nxt['r-assur'] == nxt['r-garde'] == nm, nxt
    got = sorted((e['description'], e['amount_cents'], e.get('recurrence_id')) for e in db['entries'] if e.get('recurrence_id'))
    assert [g[:2] for g in got] == [('Allocations familiales', 14000), ('Cantine', 8000), ('Garderie', 4000)], got
    print('Revenus et mouvements de chaque mois OK')

    # --- Clôture : Alice note une dépense du mois dernier ; tant que Bob n'a pas répondu, impossible d'arrêter les comptes
    import datetime
    t0 = datetime.date.today(); last_end = t0.replace(day=1) - datetime.timedelta(days=1); mid_last = last_end.replace(day=15)
    page.click('nav .tab-add'); page.fill('input[name=amount]', '60'); page.fill('input[name=desc]', 'Cours de piano')
    page.click('summary:has-text("Plus d’options")'); page.fill('input[name=date]', mid_last.isoformat())
    page.click('button:has-text("Enregistrer")'); page.wait_for_selector('.banner.ok')
    page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Nos règles")'); t = page.inner_text('.closure-panel')
    assert 'Les comptes n’ont pas encore été arrêtés' in norm(t) and 'attend encore une réponse' in norm(t), t
    assert page.locator('.closure-form button').is_disabled()
    # Bob valide, puis propose d'arrêter les comptes à la fin du mois dernier
    relogin('b@ex.fr'); page.click('nav button:has-text("Dépenses")'); page.click('.seg button:has-text("À traiter")')
    page.click('.item-btn:has-text("Cours de piano")'); page.click('.sheet .detail-actions button:has-text("Valider")')
    page.click('.sheet form button.primary'); page.wait_for_selector('.banner.ok')
    page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Nos règles")'); assert page.input_value('#closure-through') == last_end.isoformat()
    t = norm(page.inner_text('.closure-panel')); assert 'À cette date, vous devez' in t, t
    page.locator('.closure-panel').screenshot(path=f'{OUT}/35-closure-propose.png')
    page.click('.closure-form button'); page.wait_for_selector('.banner.ok')
    t = norm(page.inner_text('.closure-panel')); assert 'Vous avez proposé d’arrêter les comptes' in t and 'Retirer ma proposition' in t, t
    # Alice accepte depuis l'accueil ; le mois dernier est figé
    relogin('a@ex.fr'); page.wait_for_selector('.closure-callout'); t = norm(page.inner_text('.closure-callout'))
    assert 'Bob propose d’arrêter les comptes' in t and 'Bob vous doit' in t, t
    page.screenshot(path=f'{OUT}/36-closure-card.png')
    page.click('.closure-callout button:has-text("Accepter")'); page.wait_for_selector('.banner.ok:has-text("Comptes arrêtés")')
    assert page.locator('.closure-callout').count() == 0 and 'Comptes arrêtés au' in norm(page.inner_text('.balance'))
    page.click('nav button:has-text("Dépenses")'); page.click('button:has-text("Tout")'); page.locator('.item-btn', has_text='Cours de piano').click()
    t = norm(page.inner_text('.sheet')); assert 'ne peut plus être corrigée' in t and 'Corriger' not in t, t
    page.wait_for_timeout(500); page.locator('.sheet').screenshot(path=f'{OUT}/37-closure-locked.png'); page.click('.sheet button:has-text("Fermer")')
    page.click('nav .tab-add'); page.fill('input[name=amount]', '5'); page.fill('input[name=desc]', 'Oubli')
    page.click('summary:has-text("Plus d’options")'); page.fill('input[name=date]', mid_last.isoformat())
    page.click('button:has-text("Enregistrer")'); page.wait_for_selector('.banner.bad:has-text("arrêtés")')
    page.click('button.round-btn:has-text("Retour")')
    page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Nos règles")'); page.click('.closure-panel summary:has-text("Historique (2)")')
    page.locator('.closure-panel').screenshot(path=f'{OUT}/38-closure-done.png')
    t = norm(page.inner_text('.closure-panel')); assert 'Bob a proposé' in t and 'Vous avez accepté' in t and 'Il n’y a rien à arrêter' in t, t
    print('Clôture OK')

    # --- Pension alimentaire : Alice indique que Bob lui verse 300 € avant le 5, depuis le mois dernier
    prev_m = last_end.replace(day=1); MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre']
    prev_lbl = f'{MOIS[prev_m.month - 1]} {prev_m.year}'
    bal = norm(page.inner_text('.balance')) if page.locator('.balance').count() else None
    page.click('.pension-panel summary:has-text("Indiquer la pension")')
    page.select_option('.pension-panel select[name=payer]', label='Bob'); page.fill('.pension-panel input[name=amount]', '300')
    page.fill('.pension-panel input[name=from]', prev_m.strftime('%Y-%m')); page.fill('.pension-panel input[name=due]', '5')
    page.locator('.pension-panel').screenshot(path=f'{OUT}/40-pension-propose.png')
    page.click('.pension-panel button:has-text("Proposer à Bob")'); page.wait_for_selector('.banner.ok')
    t = norm(page.inner_text('.pension-panel')); assert 'Vous avez proposé' in t and 'Bob vous verse 300,00 € avant le 5 de chaque mois' in t, t
    relogin('b@ex.fr'); page.wait_for_selector('.pension-callout'); t = norm(page.inner_text('.pension-callout'))
    assert 'Alice propose' in t and 'vous versez 300,00 € à Alice avant le 5' in t, t
    page.click('.pension-callout button:has-text("Accepter")'); page.wait_for_selector('.banner.ok:has-text("Pension enregistrée")')
    page.wait_for_selector('.pension-card'); t = norm(page.inner_text('.pension-card'))
    late = 600 if datetime.date.today().day > 5 else 300
    assert f'En retard : {late},00 € à verser' in t, t
    page.locator('.pension-card').screenshot(path=f'{OUT}/41-pension-card.png')
    page.click(f'.pension-card button:has-text("Verser {MOIS[prev_m.month - 1]}")')
    assert page.input_value('.sheet input[name=amount]') == '300'
    page.locator('.sheet').screenshot(path=f'{OUT}/42-pension-pay.png')
    page.click('.sheet button.primary'); page.wait_for_selector('.banner.ok:has-text("Versement enregistré")')
    t = norm(page.inner_text('.pension-card')); assert f'En retard : {late - 300},00 €' in t if late > 300 else 'En retard' not in t, t
    assert 'À confirmer' in t, t
    # Alice confirme la réception ; le solde des frais ne bouge pas (et la période close n'empêche rien).
    relogin('a@ex.fr'); page.wait_for_selector(f'.todo-card:has-text("Pension de {prev_lbl}")')
    page.click(f'.todo-card:has-text("Pension de {prev_lbl}") button:has-text("Bien reçu")'); page.wait_for_selector('.banner.ok')
    assert bal is None or norm(page.inner_text('.balance')) == bal, (bal, page.inner_text('.balance'))
    page.click('.pension-card button:has-text("Tous les mois")'); t = norm(page.inner_text('.sheet'))
    assert prev_lbl.capitalize() in t and 'Reçue' in t and 'Accords successifs' in t, t
    page.wait_for_timeout(300); page.locator('.sheet').screenshot(path=f'{OUT}/43-pension-mois.png'); page.click('.sheet button:has-text("Fermer")')
    page.click('nav button:has-text("Réglages")'); page.click('.set-seg button:has-text("Documents")')
    page.click('button:has-text("Relevé imprimable")'); page.wait_for_selector('.sheet .st-preview')
    page.click('.sheet .pill:text-is("Tout")')
    page.evaluate("() => { window.print = () => {} }")
    page.click('.sheet button:has-text("Imprimer ou enregistrer en PDF")')
    r = norm(page.inner_text('#print-root')); assert 'Pension alimentaire' in r and 'Versements' in r and prev_lbl in r and 'n’entre pas dans le solde' in r, r
    assert 'En retard' in r or late == 300, r
    if page.locator('.sheet').count(): page.click('.sheet button:has-text("Fermer")')
    print('Pension OK')

    # --- Remboursement par un tiers : la mutuelle d'Alice lui rembourse 50 € sur les lunettes payées par Bob (80 €, 50/50)
    page.click('nav button:has-text("Dépenses")'); page.click('.seg button:text-is("Tout")')
    page.locator('.item-btn:has(.item-title:text-is("Lunettes : verres/monture"))').click()
    page.click('.sheet button:has-text("Remboursement reçu (mutuelle")')
    t = norm(page.locator('.refund-callout').inner_text()); assert 'Pour « Lunettes : verres/monture » : 80,00 €, payés par Bob' in t, t
    page.fill('input[name=amount]', '50')
    assert 'Vous devrez 25,00 € à Bob' in norm(page.inner_text('.add-result')), page.inner_text('.add-result'); shot('44-remboursement-tiers')
    page.click('button:has-text("Enregistrer et envoyer")'); page.wait_for_selector('.banner.ok')
    page.click('nav button:has-text("Dépenses")'); page.click('.seg button:text-is("Tout")')
    page.locator('.item-btn:has(.item-title:text-is("Lunettes : verres/monture"))').click()
    page.wait_for_selector('.sheet .detail-hero'); page.wait_for_timeout(300); t = ' '.join(norm(page.inner_text('.sheet')).split())
    assert 'Remboursé par un tiers 50,00 €' in t and 'Reste à charge, à partager 30,00 €' in t and 'Votre part, après remboursement 15,00 €' in t and 'Remboursement reçu par vous' in t, t
    acts = page.locator('.sheet .detail-actions')                                   # déjà validée par Alice : plus de « Valider »
    assert acts.locator('button:has-text("Valider")').count() == 0 and acts.locator('button:has-text("Pas d’accord")').count() == 1
    page.wait_for_timeout(300); page.locator('.sheet').screenshot(path=f'{OUT}/45-depense-remboursee.png'); page.click('.sheet button:has-text("Fermer")')
    relogin('b@ex.fr'); card = page.locator('.todo-card', has_text='Remboursement : Lunettes')
    assert 'votre part 25,00' in norm(card.inner_text()), card.inner_text()
    card.locator('button:has-text("Valider")').click(); page.wait_for_selector('.banner.ok')
    print('Remboursement par un tiers OK')

    # --- Accord avant de dépenser : Bob demande l'accord d'Alice pour un stage (250 €, 50/50), puis rattache la dépense réelle
    page.click('nav button:has-text("Échanges")'); page.click('button:has-text("Poser une question")')
    page.click('.sheet .seg button:has-text("Accord")'); page.wait_for_selector('.sheet input[name=t_amount]')
    page.fill('.sheet input[name=t_title]', 'Stage de ski de février'); page.fill('.sheet input[name=t_amount]', '250')
    page.click('.sheet .cats-pick label:has-text("Loisirs")')
    assert 'Votre part : ≈ 125,00 €, celle d’Alice : ≈ 125,00 €' in norm(page.inner_text('.sheet')), page.inner_text('.sheet')
    page.locator('.sheet').screenshot(path=f'{OUT}/50-accord-demande.png')
    page.click('.sheet button:has-text("Demander l’accord d’Alice")'); page.wait_for_selector('.chat-sheet')
    t = norm(page.inner_text('.chat-sheet')); assert 'En attente d’Alice' in t and '≈ 250,00 € prévus · moitié-moitié' in t and 'Retirer la demande' in t, t
    page.click('.chat-head .back')
    relogin('a@ex.fr'); page.wait_for_selector('.agreement-card'); t = norm(page.inner_text('.agreement-card'))
    assert 'Bob demande votre accord' in t and 'Stage de ski de février' in t and 'votre part ≈ 125,00 €' in t, t
    page.locator('.agreement-card').screenshot(path=f'{OUT}/51-accord-accueil.png')
    page.click('.agreement-card button:has-text("D’accord")'); page.wait_for_selector('.banner.ok:has-text("rattacher")')
    assert page.locator('.agreement-card').count() == 0
    relogin('b@ex.fr'); page.click('nav button:has-text("Échanges")')
    page.locator('.item-btn', has_text='Stage de ski de février').click(); page.wait_for_selector('.agreement-panel')
    t = norm(page.inner_text('.agreement-panel')); assert 'Dépensé : 0,00 € sur ≈ 250,00 €' in t and 'Rien pour l’instant' in t, t
    page.click('.agreement-panel button:has-text("Saisir une dépense de cet accord")')
    assert page.input_value('input[name=amount]') == '250' and page.input_value('input[name=desc]') == 'Stage de ski de février'
    t = norm(page.inner_text('#app')); assert 'Rattachée à l’accord « Stage de ski de février », donné par Alice le ' in t and 'Invalid' not in t, t
    page.fill('input[name=amount]', '238'); shot('52-accord-depense')
    page.click('button:has-text("Enregistrer et envoyer")'); page.wait_for_selector('.banner.ok')
    relogin('a@ex.fr'); page.click('nav button:has-text("Dépenses")'); page.click('.seg button:text-is("Tout")')
    page.locator('.item-btn:has(.item-title:text-is("Stage de ski de février"))').click(); page.wait_for_selector('.sheet .detail-hero')
    page.wait_for_timeout(300); t = ' '.join(norm(page.inner_text('.sheet')).split())
    assert 'Accord « Stage de ski de février » : ≈ 250,00 €' in t and 'donné par vous' in t and 'Dans l’accord (12,00 € de moins que prévu)' in t, t
    page.evaluate("() => { const s = document.querySelector('.sheet'); s.scrollTop = s.scrollHeight; }"); page.wait_for_timeout(200)
    page.locator('.sheet').screenshot(path=f'{OUT}/53-accord-validation.png')
    page.click('.sheet .kv-btn:has-text("Accord")'); page.wait_for_selector('.agreement-panel')
    t = norm(page.inner_text('.agreement-panel')); assert 'Dépensé : 238,00 € sur ≈ 250,00 €' in t and 'Dans l’accord' in t and 'à valider' in t, t
    assert page.locator('.agreement-panel button:has-text("Saisir une dépense")').count() == 1      # l'un ou l'autre peut en rattacher
    page.click('.chat-head .back')
    # Refus : Alice demande ; Bob doit dire pourquoi ; la demande est close.
    page.click('nav button:has-text("Échanges")'); page.click('button:has-text("Poser une question")')
    page.click('.sheet .seg button:has-text("Accord")'); page.fill('.sheet input[name=t_title]', 'Matériel de ski'); page.fill('.sheet input[name=t_amount]', '300')
    page.click('.sheet button:has-text("Demander l’accord de Bob")'); page.wait_for_selector('.chat-sheet'); page.click('.chat-head .back')
    relogin('b@ex.fr'); page.locator('.agreement-card', has_text='Matériel de ski').locator('button:has-text("Refuser ou poser une question")').click()
    page.wait_for_selector('.chat-sheet'); page.click('.chat-actions button:has-text("Pas d’accord")')
    page.wait_for_selector('.banner.bad:has-text("pourquoi")')
    page.fill('textarea[name=reply]', 'On loue sur place, c’est moins cher'); page.click('.chat-actions button:has-text("Pas d’accord")')
    page.wait_for_selector('.banner.ok:has-text("Réponse envoyée")')
    t = norm(page.inner_text('.chat-sheet')); assert 'répondu « Pas d’accord »' in t and 'On loue sur place' in t and 'D’accord' not in t.replace('Pas d’accord', ''), t
    page.wait_for_timeout(300); page.locator('.chat-sheet').screenshot(path=f'{OUT}/54-accord-refus.png'); page.click('.chat-head .back')
    print('Accord avant de dépenser OK')

    # --- Installer l'application (ordinateur, Chrome) : rien sans invitation du navigateur ; avec, un bouton « Installer »
    page.click('nav button:has-text("Accueil")'); page.wait_for_selector('.balance')
    assert page.locator('.install-card').count() == 0
    page.evaluate("""() => { const e = new Event('beforeinstallprompt'); e.prompt = async () => { window.__prompted = true; };
      e.userChoice = Promise.resolve({ outcome: 'accepted' }); dispatchEvent(e); }""")
    page.wait_for_selector('.install-card button:has-text("Installer")'); page.locator('.install-card').screenshot(path=f'{OUT}/55-installer-chrome.png')
    page.click('.install-card button:has-text("Installer")'); page.wait_for_selector('.banner.ok:has-text("L’application est installée")')
    assert page.evaluate('window.__prompted') is True and page.locator('.install-card').count() == 0
    print('Installer (ordinateur) OK')

    # Hors ligne
    ctx.set_offline(True); page.evaluate("window.dispatchEvent(new Event('offline'))")
    page.click('nav button:has-text("Dépenses")'); page.click('nav .tab-add'); page.wait_for_selector('.banner.warn'); shot('20-offline')
    # --- Démarrer seul : Carla utilise l'application avant que Dan ait rejoint
    s2 = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='fr-FR', timezone_id='Europe/Paris')
    s2.route('**/vendor/supabase.js', lambda r: r.fulfill(body=FAKE, content_type='application/javascript'))
    s2.route('**/config.js', lambda r: r.fulfill(body=CFG, content_type='application/javascript'))
    sp = s2.new_page(); sp.on('pageerror', lambda e: errors.append(('pageerror', str(e))))
    sp.add_locator_handler(sp.locator('.tour-skip'), lambda: sp.click('.tour-skip'))
    sp.on('console', lambda m: errors.append(('console', m.text)) if m.type == 'error' else None)
    stxt = lambda: sp.inner_text('#app').replace('\u202f', ' ').replace('\xa0', ' ')
    def slogin(email, first):
        sp.fill('input[name=email]', email); sp.click('button:has-text("Recevoir un code")')
        sp.fill('input[name=code]', '123456'); sp.click('button:has-text("Se connecter")')
        sp.wait_for_selector('text=Sécuriser votre compte' if first else 'text=Code de sécurité')
        sp.fill('input[name=code]', '654321'); sp.click('button:has-text("Activer")' if first else 'button:has-text("Valider")')
    sp.goto(BASE); sp.wait_for_selector('input[name=email]'); slogin('carla@ex.fr', True)
    sp.wait_for_selector('text=Créer votre espace partagé')
    sp.fill('input[name=me]', 'Carla'); sp.fill('input[name=pname]', 'Dan'); sp.fill('input[name=partner]', 'dan@ex.fr'); sp.evaluate('window.__NO_MAIL = true')      # e-mails non configurés
    sp.select_option('select[name=auto]', '15'); sp.click('button:has-text("Créer l’espace")')
    sp.wait_for_selector('.invite-callout')
    for amount, desc in (('60', 'Cantine'), ('30', 'Pharmacie')):
        sp.click('nav .tab-add'); sp.fill('input[name=amount]', amount); sp.fill('input[name=desc]', desc)
        assert f'Dan vous devra {int(amount) // 2},00 €' in stxt(), stxt()
        sp.click('button:has-text("Enregistrer")'); sp.wait_for_selector('.banner.ok')
    sp.click('nav button:has-text("Échanges")'); sp.click('button:has-text("Poser une question")'); sp.fill('input[name=t_title]', 'Qui garde les enfants samedi ?')
    sp.click('.sheet button:has-text("Envoyer")'); sp.wait_for_selector('.sheet .chat'); assert 'En attente de Dan' in sp.inner_text('.sheet'); sp.click('.sheet button.back')
    sp.click('nav button:has-text("Accueil")'); t = stxt()
    assert 'n’est pas partie par e-mail : c’est à vous de l’envoyer à Dan' in t and 'Dan n’a pas encore rejoint' in t and 'En comptant ce qui est encore à valider : Dan vous doit 45,00 €' in t, t
    sp.screenshot(path=f'{OUT}/30-start-alone-home.png')
    sp.click('.invite-callout button:has-text("Inviter Dan")'); assert 'déjà commencé' in sp.inner_text('.invite-msg')
    sp.click('.sheet button:has-text("Envoyer l’invitation par e-mail")'); sp.wait_for_selector('.banner.bad:has-text("n’est pas configuré")')
    # Corriger le prénom provisoire
    sp.click('.sheet summary:has-text("Corriger")'); sp.fill('.sheet input[name=pname]', 'Daniel'); sp.click('.sheet button:has-text("Mettre à jour")')
    sp.wait_for_selector('.sheet h2:has-text("Inviter Daniel")'); sp.click('.sheet button:has-text("Fermer")')
    sp.click('nav button:has-text("Réglages")'); sp.click('.set-seg button:has-text("Mon compte")'); sp.click('button:has-text("Se déconnecter")'); sp.wait_for_selector('input[name=email]')
    # Dan arrive : prénom proposé, puis écran de bienvenue avec le récapitulatif
    slogin('dan@ex.fr', True); sp.wait_for_selector('text=Rejoindre l’espace')
    assert sp.input_value('input[name=me]') == 'Daniel'; sp.fill('input[name=me]', 'Dan'); sp.click('button:has-text("Rejoindre l’espace")')
    sp.wait_for_selector('.sheet h2:has-text("Bienvenue, Dan")'); w = sp.inner_text('.sheet').replace('\u202f', ' ').replace('\xa0', ' ')
    assert '2 dépenses' in w and '90,00 €' in w and 'Votre part de ces dépenses : 45,00 €' in w and '1 question ou tâche qui vous attend' in w, w
    sp.screenshot(path=f'{OUT}/31-welcome.png')
    sp.click('.sheet button:has-text("Tout valider (2)")'); sp.click('.sheet button:has-text("Valider les 2")'); sp.wait_for_selector('.banner.ok')
    t = stxt(); assert 'Vous devez à Carla' in t and '45,00 €' in t and 'À vous de valider' not in t, t
    sp.reload(); sp.wait_for_selector('nav.tabbar'); sp.wait_for_timeout(300); assert sp.locator('.sheet').count() == 0  # une seule fois
    # Validation automatique proposée par Carla à la création : Dan l'accepte depuis l'accueil
    t = stxt(); assert 'Carla propose qu’une dépense restée sans réponse pendant 15 jours soit validée d’office' in t, t
    sp.screenshot(path=f'{OUT}/32-rule-proposal.png')
    sp.click('.rule-callout button:has-text("Accepter")'); sp.wait_for_selector('.banner.ok'); assert '.rule-callout' and sp.locator('.rule-callout').count() == 0
    sp.click('nav button:has-text("Réglages")'); sp.click('.set-seg button:has-text("Nos règles")'); t = stxt()
    assert 'Une dépense est validée d’office après 15 jours sans réponse.' in t, t
    sp.click('.rule-panel summary:has-text("Historique (2)")'); t = sp.inner_text('.rule-panel')
    assert 'Carla a proposé un délai de 15 jours' in t and 'Vous avez accepté un délai de 15 jours' in t, t
    sp.screenshot(path=f'{OUT}/33-rule-settings.png')
    # Rappels par e-mail : activés par défaut, Dan les coupe puis les rétablit
    sp.click('.set-seg button:has-text("Mon compte")'); t = sp.inner_text('.reminders-panel'); assert 'Rappels par e-mail' in t and 'dan@ex.fr' in t, t
    assert sp.get_attribute('.reminders-panel button:text-is("Activés")', 'aria-pressed') == 'true'
    sp.click('.reminders-panel button:text-is("Désactivés")'); sp.wait_for_selector('.banner.ok:has-text("désactivés")')
    assert sp.get_attribute('.reminders-panel button:text-is("Désactivés")', 'aria-pressed') == 'true'
    sp.screenshot(path=f'{OUT}/34-reminders.png')
    sp.click('.reminders-panel button:text-is("Activés")'); sp.wait_for_selector('.banner.ok:has-text("e-mail activés")')
    sp.click('nav button:has-text("Réglages")'); sp.click('.set-seg button:has-text("Mon compte")'); sp.click('button:has-text("Se déconnecter")'); sp.wait_for_selector('input[name=email]')
    slogin('carla@ex.fr', False); sp.wait_for_selector('nav.tabbar'); t = stxt()
    assert 'pas encore rejoint' not in t and 'Dan vous doit' in t, t
    # Une nouvelle dépense affiche sa date de validation d'office ; Carla ne peut pas « accepter » sa propre règle
    sp.click('nav .tab-add'); sp.fill('input[name=amount]', '20'); sp.fill('input[name=desc]', 'Cinéma'); sp.click('button:has-text("Enregistrer")'); sp.wait_for_selector('.banner.ok')
    sp.click('nav button:has-text("Dépenses")'); sp.click('.item-btn:has-text("Cinéma")'); t = sp.inner_text('.sheet')
    assert 'validée d’office le' in t, t
    sp.click('.sheet button:has-text("Fermer")'); sp.click('nav button:has-text("Réglages")'); sp.click('.set-seg button:has-text("Nos règles")')
    sp.select_option('#rule-days', '30'); sp.click('.rule-form button'); sp.wait_for_selector('.banner.ok')
    t = sp.inner_text('.rule-panel'); assert 'Vous avez proposé : 30 jours' in t and 'Accepter' not in t, t
    print('Démarrer seul OK')
    s2.close()

    # --- Enfants : liste à la création, un ou plusieurs par dépense, fiche, filtre, relevé, opération mensuelle
    kc = b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=2, locale='fr-FR', timezone_id='Europe/Paris')
    kc.route('**/vendor/supabase.js', lambda r: r.fulfill(body=FAKE, content_type='application/javascript'))
    kc.route('**/config.js', lambda r: r.fulfill(body=CFG, content_type='application/javascript'))
    kp = kc.new_page(); kp.on('pageerror', lambda e: errors.append(('pageerror', str(e)))); kp.on('dialog', lambda d: d.accept())
    kp.set_default_timeout(8000)
    ktxt = lambda sel='#app': kp.inner_text(sel).replace('\u202f', ' ').replace('\xa0', ' ')
    kentries = lambda: kp.evaluate("JSON.parse(localStorage.fake_db).entries")
    kp.goto(BASE); kp.fill('input[name=email]', 'k@ex.fr'); kp.click('button:has-text("Recevoir un code")')
    kp.fill('input[name=code]', '123456'); kp.click('button:has-text("Se connecter")')
    kp.wait_for_selector('text=Sécuriser votre compte'); kp.fill('input[name=code]', '654321'); kp.click('button:has-text("Activer")')
    kp.wait_for_selector('text=Créer votre espace partagé')
    kp.fill('input[name=me]', 'Karim'); kp.fill('input[name=pname]', 'Lise'); kp.fill('input[name=partner]', 'l@ex.fr'); kp.fill('input[name=kids]', 'Léa')
    kp.click('button:has-text("Créer l’espace")'); kp.wait_for_selector('.tour'); kp.keyboard.press('Escape')
    def kadd(amount, desc, kids=()):
        kp.click('nav .tab-add'); kp.fill('input[name=amount]', amount); kp.fill('input[name=desc]', desc)
        for k in kids: kp.click(f'.kids-pick label:has-text("{k}")')
    def ksave(): kp.click('.add-foot button.primary'); kp.wait_for_selector('nav.tabbar'); kp.wait_for_selector('.banner.ok')
    # Un seul enfant : rien à choisir, le prénom est noté tout seul.
    kadd('10', 'Judo'); assert kp.locator('.kids-pick').count() == 0; ksave()
    assert kentries()[-1]['children'] == ['Léa'], kentries()[-1]
    kp.click('nav button:has-text("Réglages")'); kp.click('.set-seg button:has-text("Nos règles")'); assert 'Léa' in ktxt('.kids-panel')
    kp.fill('.kids-form input', 'a;b'); kp.click('.kids-form button'); kp.wait_for_selector('.banner.bad:has-text("Prénom invalide")')
    kp.fill('.kids-form input', 'Tom'); kp.click('.kids-form button'); kp.wait_for_selector('.kids-list li:has-text("Tom")')
    kp.locator('.kids-panel').screenshot(path=f'{OUT}/60-enfants-reglages.png')
    # Deux enfants : un, deux ou aucun.
    kp.click('nav button:has-text("Dépenses")')
    kadd('60', 'Manteaux', ('Léa', 'Tom')); kp.screenshot(path=f'{OUT}/61-enfants-ajout.png'); ksave()
    assert kentries()[-1]['children'] == ['Léa', 'Tom']
    kadd('25', 'Piscine', ('Tom',)); kp.click('summary:has-text("Plus d’options")'); kp.check('input[name=repeat]', force=True); ksave()
    assert kentries()[-1]['children'] == ['Tom'] and kp.evaluate("JSON.parse(localStorage.fake_db).recurrences")[-1]['children'] == ['Tom']
    kadd('7', 'Essence'); ksave(); assert 'children' not in kentries()[-1]
    kp.click('nav button:has-text("Dépenses")')
    assert 'Léa et Tom' in ktxt('.item:has-text("Manteaux")'), ktxt()
    # Filtre : liste, résumé du mois et bilan.
    kp.select_option('select[name=child]', 'Tom'); t = ktxt()
    assert 'Manteaux' in t and 'Piscine' in t and 'Judo' not in t and 'Essence' not in t and '85,00 €' in ktxt('.month'), t
    kp.click('.view-seg button:has-text("Bilan")'); assert all('Tom' in x for x in kp.locator('.chart h2').all_inner_texts()) and '85,00 €' in ktxt('.chart-total'), ktxt(); kp.click('.view-seg button:has-text("Liste")')
    kp.screenshot(path=f'{OUT}/62-enfants-filtre.png')
    kp.select_option('select[name=child]', label='Non précisé'); t = ktxt(); assert 'Essence' in t and 'Piscine' not in t, t
    kp.select_option('select[name=child]', '')
    # Recherche : au fil de la frappe, sans perdre le champ ; accents ignorés, montant, aucun résultat.
    kp.click('input[name=search]'); kp.evaluate("window.__s = document.querySelector('input[name=search]')"); kp.keyboard.type('lea MANT')
    assert kp.evaluate("document.activeElement === window.__s"); t = ktxt()
    assert kp.locator('.item').count() == 1 and 'Manteaux' in t and '1 dépense · dépensé 60,00 €' in t and kp.locator('.chart, .month').count() == 0, t
    kp.screenshot(path=f'{OUT}/64-recherche.png')
    kp.fill('input[name=search]', '25,00'); assert kp.locator('.item').count() == 1 and 'Piscine' in ktxt('.item')
    kp.fill('input[name=search]', 'zzz'); assert 'Aucun résultat pour « zzz »' in ktxt() and kp.locator('.item').count() == 0
    kp.click('nav button:has-text("Accueil")'); kp.click('nav button:has-text("Dépenses")')
    assert kp.input_value('input[name=search]') == '' and kp.locator('.item').count() == 4 and kp.locator('.month').count() == 1
    # Fiche, puis correction : le choix est repris et modifiable.
    kp.click('.item-btn:has-text("Manteaux")'); assert 'Enfants\nLéa et Tom' in ktxt('.kv-card'), ktxt('.kv-card')
    kp.click('.sheet button:has-text("Corriger")'); kp.wait_for_selector('.kids-pick'); assert kp.locator('.kids-pick input:checked').count() == 2
    kp.click('.kids-pick label:has-text("Tom")'); ksave(); assert kentries()[-1]['children'] == ['Léa'] and kentries()[-1]['supersedes']
    kp.click('nav button:has-text("Dépenses")'); kp.click('.item-btn:has-text("Manteaux")')
    kp.click('.sheet summary:has-text("Modifications précédentes")'); assert 'Léa et Tom' in ktxt('.sheet .history')
    kp.click('.sheet button:has-text("Fermer")')
    # Opération mensuelle : les enfants se modifient aussi.
    kp.click('nav button:has-text("Réglages")'); kp.click('.set-seg button:has-text("Nos règles")'); kp.click('.rec-panel .item-btn:has-text("Piscine")'); kp.wait_for_selector('.sheet .kids-pick')
    kp.click('.sheet .kids-pick label:has-text("Léa")'); kp.click('.sheet button:has-text("Enregistrer")'); kp.wait_for_selector('.banner.ok')
    assert kp.evaluate("JSON.parse(localStorage.fake_db).recurrences")[-1]['children'] == ['Léa', 'Tom']
    # Relevé d'un seul enfant : pas de solde.
    kp.click('.set-seg button:has-text("Documents")'); kp.click('button:has-text("Relevé imprimable (PDF)")'); assert 'Solde au' in ktxt('.st-preview')
    kp.select_option('select[name=st_child]', 'Tom'); t = ktxt('.st-preview'); assert 'Solde' not in t and '1 en attente' in t and ': 1.' in t, t
    kp.evaluate("window.print = () => {}"); kp.click('.sheet button:has-text("Imprimer")'); kp.wait_for_selector('#print-root .releve', state='attached')
    t = kp.evaluate("document.querySelector('#print-root').textContent"); assert 'Dépenses et revenus pour Tom' in t and 'Piscine' in t and 'Judo' not in t and 'Solde au' not in t, t
    kp.emulate_media(media='print'); kp.screenshot(path=f'{OUT}/63-enfants-releve.png', full_page=True); kp.emulate_media(media='screen')
    kp.click('.sheet button:has-text("Fermer")')
    # Retirer un prénom : plus proposé, mais les dépenses passées le gardent (et le filtre aussi).
    kp.click('.set-seg button:has-text("Nos règles")'); kp.click('.kids-list li:has-text("Tom") button'); kp.wait_for_selector('.kids-list li:has-text("Tom")', state='detached')
    kp.click('nav button:has-text("Dépenses")'); assert 'Tom' in ktxt('.item:has-text("Piscine")') and kp.locator('select[name=child] option[value=Tom]').count() == 1
    kc.close()
    print('Enfants et recherche OK')

    # --- Version large (ordinateur) : menu à gauche, tableau, volet à la place des feuilles
    w = b.new_context(viewport={'width': 1440, 'height': 900}, locale='fr-FR', timezone_id='Europe/Paris')
    w.route('**/vendor/supabase.js', lambda r: r.fulfill(body=FAKE, content_type='application/javascript'))
    w.route('**/config.js', lambda r: r.fulfill(body=CFG, content_type='application/javascript'))
    wp = w.new_page(); wp.on('pageerror', lambda e: errors.append(('pageerror', str(e))))
    wp.on('console', lambda m: errors.append(('console', m.text)) if m.type == 'error' else None)
    wp.on('dialog', lambda d: d.accept())
    wtxt = lambda s='#app': wp.inner_text(s).replace('\u202f', ' ').replace('\xa0', ' ')
    wnav = lambda name: wp.click(f'.rail nav button:has-text("{name}")')
    def wlogin(email, mfa):
        wp.goto(BASE); wp.fill('input[name=email]', email); wp.click('button:has-text("Recevoir un code")')
        wp.fill('input[name=code]', '123456'); wp.click('button:has-text("Se connecter")')
        wp.wait_for_selector(f'button:has-text("{mfa}")'); wp.fill('input[name=code]', '654321'); wp.click(f'button:has-text("{mfa}")')
    def wadd(amount, desc):
        wp.click('.tab-add'); wp.wait_for_selector('.pane .add-form'); assert wp.locator('main[inert] table.journal').count() == (1 if wentries() else 0)
        wp.fill('input[name=amount]', amount); wp.fill('input[name=desc]', desc)
    def wsave(desc): wp.click('.pane .add-form button.primary'); wp.wait_for_selector(f'.pane .sheet:has-text("{desc}")')
    wentries = lambda: wp.evaluate("JSON.parse(localStorage.fake_db).entries || []")
    wlogin('w@ex.fr', 'Activer'); wp.fill('input[name=me]', 'Wanda'); wp.fill('input[name=pname]', 'Yann'); wp.fill('input[name=partner]', 'y@ex.fr'); wp.click('button:has-text("Créer l’espace")')
    wp.wait_for_selector('.tour'); wp.click('.tour-next'); wp.click('.tour-next')
    bub, rail = wp.locator('.tour-bubble').bounding_box(), wp.locator('.rail').bounding_box(); assert bub['x'] >= rail['width'] and bub['y'] >= 0, (bub, rail)
    wp.keyboard.press('Escape')
    # Ajout dans le volet ; la nouvelle ligne s'y affiche ensuite. Une saisie en cours survit au changement de largeur.
    wadd('40', 'Cantine'); wp.set_viewport_size({'width': 390, 'height': 844}); wp.wait_for_selector('.shell.adding'); assert wp.input_value('input[name=desc]') == 'Cantine' and wp.locator('.rail').count() == 0
    wp.set_viewport_size({'width': 1440, 'height': 900}); wp.wait_for_selector('.pane .add-form'); assert wp.input_value('input[name=amount]') == '40'
    wsave('Cantine'); wadd('20', 'Judo'); wsave('Judo'); wadd('9', 'Piscine'); wsave('Piscine')
    assert wp.locator('.overlay').count() == 0 and wp.locator('table.journal tr.on').count() == 1 and 'Piscine' in wtxt('table.journal tr.on')
    wp.screenshot(path=f'{OUT}/65-large-depenses.png')
    wnav('Réglages'); wp.click('.set-seg button:has-text("Mon compte")'); wp.click('button:has-text("Se déconnecter")'); wp.wait_for_selector('input[name=email]')
    # L'autre parent : validation sur l'accueil, puis dans le volet, qui passe à la suivante.
    wlogin('y@ex.fr', 'Activer'); wp.wait_for_selector('.rail, .tour, button:has-text("Rejoindre")')
    if wp.locator('button:has-text("Rejoindre")').count(): wp.click('button:has-text("Rejoindre")')
    wp.wait_for_selector('.sheet h2:has-text("Bienvenue")')
    if wp.locator('.tour').count(): wp.keyboard.press('Escape')
    wp.click('.sheet button:has-text("Fermer")'); wp.wait_for_timeout(300)
    if wp.locator('.tour').count(): wp.keyboard.press('Escape')
    wp.screenshot(path=f'{OUT}/66-large-accueil.png')
    wp.click('.todo-card:has-text("Cantine") button:has-text("Valider")'); wp.wait_for_selector('.todo-card:has-text("Cantine")', state='detached'); assert wp.locator('.todo-card').count() == 2
    wnav('Dépenses'); wp.wait_for_selector('.pane .detail-actions'); first = wtxt('tr.on .item-title')
    wp.click('.pane button:has-text("Valider")'); wp.wait_for_function("(t) => { const n = document.querySelector('tr.on .item-title'); return n && n.textContent !== t; }", arg=first)
    # « Pas d'accord » dans le volet : la liste reste là, et le texte survit à la disparition du message.
    wp.click('.pane button:has-text("Pas d’accord")'); wp.fill('.pane textarea[name=comment]', 'Trop cher'); wp.wait_for_timeout(4300)
    assert wp.input_value('.pane textarea[name=comment]') == 'Trop cher' and wp.locator('table.journal').count() == 1
    wp.click('.pane button:has-text("Envoyer")'); wp.wait_for_selector('table.journal tr.contested')
    # Tableau : recherche, clavier, retour à l'affichage du téléphone sans fenêtre ouverte d'office.
    wp.fill('input[name=search]', 'cantine'); assert wp.locator('.row-btn').count() == 1 and '1 dépense' in wtxt('.search-sum')
    wp.focus('.row-btn'); wp.keyboard.press('Enter'); assert 'Cantine' in wtxt('.pane') and wp.evaluate("document.activeElement.className") == 'row-btn'
    wp.fill('input[name=search]', ''); wp.click('.pane button:has-text("Fermer")'); assert 'Dépenses par catégorie' in wtxt('.pane')
    # Question sur une dépense, puis conversation dans le volet.
    wp.click('.row-btn:has-text("Cantine")'); wp.click('.pane button:has-text("Poser une question")'); wp.wait_for_selector('.pane [name=t_title]')
    wp.fill('.pane [name=t_title]', 'Quel mois ?'); wp.click('.pane form button.primary'); wp.wait_for_selector('.rail nav button.on:has-text("Échanges")')
    wp.wait_for_selector('.pane .chat-sheet'); assert wp.locator('.overlay').count() == 0 and wp.locator('.item.thread.on').count() == 1
    wp.screenshot(path=f'{OUT}/67-large-questions.png')
    for width in (1080, 1440):
        wp.set_viewport_size({'width': width, 'height': 800})
        for tab in ('Accueil', 'Dépenses', 'Échanges', 'Réglages'):
            wnav(tab); assert wp.evaluate("document.documentElement.scrollWidth <= innerWidth"), (tab, width)
    wnav('Dépenses'); wp.set_viewport_size({'width': 1079, 'height': 800}); wp.wait_for_selector('.top'); assert wp.locator('.sheet, .rail, table.journal').count() == 0
    w.close()
    print('Version large OK')

    # --- Téléphone : lien vers l'application d'authentification, même facteur après rechargement
    m = b.new_context(**p.devices['iPhone 13'], locale='fr-FR')
    m.route('**/vendor/supabase.js', lambda r: r.fulfill(body=FAKE, content_type='application/javascript'))
    m.route('**/config.js', lambda r: r.fulfill(body=CFG, content_type='application/javascript'))
    mp = m.new_page(); mp.on('pageerror', lambda e: errors.append(('pageerror', str(e))))
    mp.goto(BASE); mp.fill('input[name=email]', 'c@ex.fr'); mp.click('button:has-text("Recevoir un code")')
    mp.fill('input[name=code]', '123456'); mp.click('button:has-text("Se connecter")')
    mp.wait_for_selector('a[href^="otpauth://"]'); assert mp.locator('.qr img').count() == 0
    assert mp.locator('a[href^="https://apps.apple.com/"]').count() == 1
    mp.screenshot(path=f'{OUT}/29-mfa-mobile.png')
    factors = lambda: mp.evaluate("Object.values(JSON.parse(localStorage.fake_db).factors).flat().map(f => f.id)")
    before = factors(); mp.reload(); mp.wait_for_selector('a[href^="otpauth://"]'); mp.wait_for_timeout(300)
    assert factors() == before and len(before) == 1, (before, factors())
    mp.fill('input[name=code]', '654321'); mp.click('button:has-text("Activer")'); mp.wait_for_selector('text=Créer votre espace partagé')
    assert mp.evaluate("sessionStorage.getItem('lbc.pendingFactor')") is None
    print('MFA mobile OK')
    # Installer sur iPhone : le geste expliqué sur l'accueil ; « Plus tard » le range dans Réglages.
    mp.fill('input[name=me]', 'Chloé'); mp.fill('input[name=pname]', 'Paul'); mp.fill('input[name=partner]', 'p@ex.fr'); mp.click('button:has-text("Créer l’espace")')
    mp.wait_for_selector('.tour'); mp.keyboard.press('Escape'); mp.wait_for_selector('.install-card')
    t = mp.inner_text('.install-card').replace('\u202f', ' ').replace('\xa0', ' ')
    assert 'Sur iPhone ou iPad' in t and '« Partager »' in t and 'Sur l’écran d’accueil' in t and 'il faudra vous reconnecter' in t, t
    assert mp.locator('.install-card button:has-text("Installer")').count() == 0
    mp.locator('.install-card').screenshot(path=f'{OUT}/56-installer-iphone.png')
    assert mp.locator('.stack > *').last.get_attribute('class') == 'install-card'  # en bas de l'accueil
    mp.click('.install-card button[aria-label="Plus tard"]'); mp.wait_for_selector('.banner.ok:has-text("Réglages")')
    assert mp.locator('.install-card').count() == 0
    mp.reload(); mp.wait_for_selector('nav.tabbar'); mp.wait_for_timeout(300); assert mp.locator('.install-card').count() == 0
    mp.click('nav button:has-text("Réglages")'); mp.click('.set-seg button:has-text("Mon compte")'); t = mp.inner_text('.install-panel'); assert 'Sur l’écran d’accueil' in t, t
    print('Installer (iPhone) OK')
    # Second téléphone : à la connexion, les codes de l'un ou de l'autre conviennent, un code faux est refusé.
    mp.click('button:has-text("Recevoir aussi les codes sur un autre téléphone")'); mp.wait_for_selector('a[href^="otpauth://"]')
    mp.fill('input[name=code]', '210987'); mp.click('button:has-text("Activer")'); mp.wait_for_selector('.banner.ok:has-text("Nouvel appareil ajouté")')
    mp.on('dialog', lambda d: d.accept())
    for code in ('654321', '210987'):
        mp.click('nav button:has-text("Réglages")'); mp.click('.set-seg button:has-text("Mon compte")'); mp.click('button:has-text("Se déconnecter")')
        mp.fill('input[name=email]', 'c@ex.fr'); mp.click('button:has-text("Recevoir un code")')
        mp.fill('input[name=code]', '123456'); mp.click('button:has-text("Se connecter")'); mp.wait_for_selector('h1:has-text("Code de sécurité")')
        mp.fill('input[name=code]', '000000'); mp.click('button:has-text("Valider")'); mp.wait_for_selector('.banner.bad:has-text("Ce code est incorrect")')
        mp.fill('input[name=code]', code); mp.click('button:has-text("Valider")'); mp.wait_for_selector('nav.tabbar', timeout=5000)
    print('Second téléphone OK')
    b.close()

print('ERRORS:', errors if errors else 'none')
sys.exit(1 if [e for e in errors if 'Failed to load resource' not in e[1]] else 0)
