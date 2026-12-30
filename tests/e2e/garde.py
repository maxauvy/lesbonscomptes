"""Agenda de garde : rythme proposé, refusé puis accepté, changement avec échange, historique et document imprimable,
sur l'espace de démo (demo/fake-db.json) avec le faux Supabase. L'horloge est figée au mercredi 30 décembre 2026.
Usage : pip install playwright ; CHROME_PATH=/usr/bin/google-chrome python3 tests/e2e/garde.py
"""
import datetime, os, sys, threading
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from serve import make_server  # noqa: E402

OUT = os.path.join(HERE, 'shots')
os.makedirs(OUT, exist_ok=True)
srv = make_server(0, 'demo')
threading.Thread(target=srv.serve_forever, daemon=True).start()
BASE = f'http://localhost:{srv.server_address[1]}/'
NOW = datetime.datetime(2026, 12, 30, 10, 0, tzinfo=datetime.timezone(datetime.timedelta(hours=1)))
errors = []
norm = lambda s: s.replace('\u202f', ' ').replace('\xa0', ' ')

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME_PATH') or None, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, locale='fr-FR', timezone_id='Europe/Paris', service_workers='block')
    ctx.set_default_timeout(8000)
    g = ctx.new_page(); g.clock.set_fixed_time(NOW)
    g.on('pageerror', lambda e: errors.append(str(e))); g.on('dialog', lambda d: d.accept())
    g.add_init_script('window.print = () => { window.__printed = document.title; };')

    def login(email):
        g.fill('input[name=email]', email); g.click('button:has-text("Recevoir un code")')
        g.fill('input[name=code]', '123456'); g.click('button:has-text("Se connecter")')
        g.wait_for_selector('text=Code de sécurité'); g.fill('input[name=code]', '654321'); g.click('button:has-text("Valider")')
        g.wait_for_selector('nav.tabbar'); g.wait_for_timeout(300)
        if g.locator('.tour').count(): g.keyboard.press('Escape'); g.wait_for_selector('.tour', state='detached')

    def switch(email):
        g.click('[data-tab=settings]'); g.click('.set-seg button:has-text("Mon compte")'); g.click('button:has-text("Se déconnecter")')
        g.wait_for_selector('input[name=email]'); login(email)

    def ok(text): g.wait_for_selector(f'.banner.ok:has-text("{text}")')
    def text(sel): return norm(g.inner_text(sel))
    def day(label): return g.locator(f'.custody-month [aria-label^="{label}"]').get_attribute('aria-label').replace('\xa0', ' ')
    def shot(name, sel=None): (g.locator(sel).first if sel else g).screenshot(path=f'{OUT}/{name}.png', **({} if sel else {'full_page': True}))
    def overflow(): return g.evaluate('document.documentElement.scrollWidth - document.documentElement.clientWidth')

    g.goto(BASE); login('camille@exemple.fr')
    # Sans rythme : l'accueil propose l'agenda, et on peut écarter la carte sans perdre le chemin des Réglages
    assert g.locator('.custody-card').count() == 0 and 'Chez qui sont les enfants' in text('.custody-start'); shot('59-garde-decouverte', '.custody-start')
    g.click('.custody-start button:has-text("Définir le rythme")'); g.wait_for_selector('.custody-rhythm form'); g.click('nav button:has-text("Accueil")')
    assert g.locator('nav [data-tab=custody] .badge').count() == 0; g.click('.custody-start button:has-text("Ne plus proposer")'); ok('C’est noté'); assert g.locator('.custody-start').count() == 0

    # --- Camille propose : semaine alternée, relais le vendredi, puis change un jour à la main
    g.click('[data-tab=settings]'); g.click('button:has-text("Définir le rythme de garde")')
    g.wait_for_selector('.custody-rhythm form'); assert g.locator('.cyc-day').count() == 14
    initials = lambda: ''.join(g.locator('.custody-rhythm .cyc-day').all_inner_texts())
    assert initials() == 'JJJJCCCCCCCJJJ', initials()
    g.select_option('select[name=day]', label='lundi'); assert initials() == 'CCCCCCCJJJJJJJ', initials()
    g.select_option('select[name=day]', label='vendredi')
    g.locator('.pick:has-text("Un week-end sur deux")').click(); assert initials() == 'JJJJCCJJJJJJJJ', initials()
    g.locator('.pick:has-text("Une semaine sur deux")').click()
    g.fill('input[name=from]', '2026-12-30'); g.locator('input[name=from]').blur()  # un mercredi : ramené au lundi
    assert g.input_value('input[name=from]') == '2026-12-28'
    g.locator('.cyc-day').nth(2).click(); assert initials() == 'JJCJCCCCCCCJJJ' and g.locator('select[name=weeks]').count() == 1
    g.locator('.cyc-day').nth(2).click()
    g.fill('input[name=reason]', 'Comme convenu'); shot('60-garde-rythme'); assert overflow() == 0
    g.click('button:has-text("Proposer à Julien")'); ok('Proposition envoyée')
    assert 'Votre demande, en attente' in text('.custody-callout') and g.locator('.cal').count() == 0

    g.click('nav button:has-text("Accueil")'); assert 'attend la réponse de Julien' in text('.custody-start') and g.locator('.custody-start button').count() == 1

    # --- Julien refuse (raison exigée), Camille repropose, Julien accepte
    switch('julien@exemple.fr'); g.wait_for_selector('.custody-callout'); shot('61-garde-demande', '.custody-callout')
    t = text('.custody-callout'); assert 'Camille vous demande' in t and 'lundi 28 décembre 2026' in t and 'Relais à 18 h' in t and 'Comme convenu' in t, t
    g.click('.custody-callout button:has-text("Refuser")'); g.click('.sheet button:has-text("Envoyer le refus")'); assert g.locator('.sheet').count() == 1
    g.fill('.sheet textarea', 'Je commence tôt le vendredi'); g.click('.sheet button:has-text("Envoyer le refus")'); ok('Refus envoyé')
    assert g.locator('.custody-callout').count() == 0
    switch('camille@exemple.fr'); g.click('[data-tab=settings]'); g.click('button:has-text("Définir le rythme de garde")')
    g.click('.custody-history summary'); assert 'Je commence tôt le vendredi' in text('.custody-history')
    g.fill('input[name=from]', '2026-12-28'); g.locator('input[name=from]').blur(); g.click('button:has-text("Proposer à Julien")'); ok('Proposition envoyée')
    switch('julien@exemple.fr'); g.click('.custody-callout button:has-text("Accepter")'); ok('Accepté')
    t = text('.custody-card'); assert 'Les enfants sont chez vous' in t and 'vendredi 1 janvier à 18 h, chez Camille' in t.replace('1er', '1'), t
    shot('62-garde-accueil', '.custody-card'); assert g.locator('.custody-card .cal-day').count() == 7

    # --- Le mois : janvier 2027, une vraie alternance malgré les semaines 53 et 1
    g.click('.custody-card button:has-text("Voir l’agenda")'); g.click('button[aria-label="Mois suivant"]'); assert 'Janvier 2027' in text('.cal-head')
    assert day('vendredi 1 ') == 'vendredi 1 janvier : chez vous, puis chez Camille à 18 h, Jour de l’an, férié. Demander un changement', day('vendredi 1 ')
    assert 'chez Camille.' in day('jeudi 7 ') and 'chez Camille, puis chez vous' in day('vendredi 8 ')
    assert 'Chez vous : 14 soirs' in text('.cal-legend') and 'Chez Camille : 17 soirs' in text('.cal-legend'), text('.cal-legend')
    assert overflow() == 0

    # --- Julien demande un week-end, avec échange : dates incohérentes, sans effet, puis envoi
    g.click('.custody-month [aria-label^="samedi 2 janvier"]'); s = '.sheet '
    assert g.input_value(s + 'input[name=start]') == '2027-01-02' and '1 soir en plus chez vous' in text('.custody-preview')
    send = g.locator(s + 'button.primary')
    g.fill(s + 'input[name=end]', '2027-01-01'); g.locator(s + 'input[name=end]').blur(); assert 'La fin doit être après' in text('.custody-preview') and send.is_disabled()
    g.fill(s + 'input[name=end]', '2027-01-04'); g.locator(s + 'input[name=end]').blur()
    g.locator(s + '.pick:has-text("Chez Camille")').click(); assert 'déjà chez Camille' in text('.custody-preview') and send.is_disabled()
    g.locator(s + '.pick:has-text("Chez vous")').click(); g.check(s + 'input[name=swap]')
    assert g.input_value(s + 'input[name=swapStart]') == '2027-01-09' and g.input_value(s + 'input[name=swapEnd]') == '2027-01-11'
    assert '2 soirs en plus chez vous, 2 soirs en échange chez Camille' in text('.custody-preview'), text('.custody-preview')
    g.fill(s + 'textarea', 'Anniversaire <b>de mamie</b>'); shot('63-garde-changement', '.sheet'); send.click(); ok('Demande envoyée')
    assert 'changement demandé' in day('samedi 2 janvier') and g.locator('.cal-day.asked').count() == 4
    assert 'chez Camille (changement' in day('samedi 2 janvier'), day('samedi 2 janvier')      # rien ne bouge sans réponse
    shot('64-garde-mois')

    # --- Camille accepte ; le mois, l'historique et le document suivent
    switch('camille@exemple.fr'); t = text('.custody-callout'); assert 'Anniversaire <b>de mamie</b>' in t and 'En échange : chez vous' in t, t
    g.click('.custody-callout button:has-text("Accepter")'); ok('Accepté')
    g.click('.custody-card button:has-text("Voir l’agenda")'); g.click('button[aria-label="Mois suivant"]')
    assert 'chez vous, puis chez Julien à 18 h (changement accepté)' in day('samedi 2 janvier'), day('samedi 2 janvier')
    assert g.locator('.custody-history li').count() == 3
    g.click('[data-tab=settings]'); g.click('.set-seg button:has-text("Documents")'); g.click('button:has-text("Agenda de garde imprimable")')
    assert g.evaluate('window.__printed') == 'Agenda de garde au 2026-12-30'
    t = norm(g.evaluate("document.querySelector('#print-root').textContent")); assert 'Toutes les demandes' in t and 'Refusée par Julien' in t and 'décembre 202620' not in t and 'En échange, chez Camille' in t, t

    # --- Retour du navigateur, puis ordinateur : l'agenda a son bouton dans le menu
    g.click('nav button:has-text("Accueil")'); g.click('.custody-card button:has-text("Voir l’agenda")'); g.evaluate('history.back()'); g.wait_for_selector('.custody-card')
    g.set_viewport_size({'width': 1440, 'height': 900}); g.click('.rail button:has-text("Agenda")'); g.wait_for_selector('.custody-cols'); assert overflow() == 0
    g.click('.custody-rhythm summary'); g.wait_for_selector('.custody-rhythm form'); shot('65-garde-ordinateur')
    g.emulate_media(color_scheme='dark'); shot('66-garde-sombre'); g.emulate_media(color_scheme='light'); g.set_viewport_size({'width': 390, 'height': 844})

    # --- Lien d'abonnement : réaffiché et coupé par son auteur seulement ; l'autre sait qu'il existe, sans son nom
    links = '.custody-links '; g.click(links + 'button:has-text("Créer un lien")')
    assert 'Julien verra que ce lien existe' in text('.sheet'); g.fill('.sheet input[name=label]', 'Mamie <i>'); g.click('.sheet button:has-text("Créer le lien")')
    # Un calendrier par parent, chacun sa couleur ; ou un seul
    g.wait_for_selector('.link-box'); urls = g.locator('.link-box').all_inner_texts(); assert [u[-6:] for u in urls] == ['-1.ics', '-2.ics'], urls
    assert g.locator('.link-cal h3').all_inner_texts() == ['Garde · chez Camille', 'Garde · chez Julien'] and g.locator('.link-cal .cal-sw.n2').count() == 1
    assert [a.get_attribute('href') for a in g.locator('.sheet a.primary').all()] == [u.replace('https:', 'webcal:') for u in urls]
    shot('67-garde-lien', '.sheet'); assert overflow() == 0; g.click('.sheet button:has-text("Un seul calendrier")'); assert g.locator('.link-box').count() == 1
    url = g.inner_text('.link-box'); assert url.endswith('/functions/v1/agenda/' + 'a1' * 32 + '.ics') and url.startswith('https://'), url
    assert g.get_attribute('.sheet a.primary', 'href') == url.replace('https:', 'webcal:') and 'calendar.google.com' in g.locator('.sheet a').nth(1).get_attribute('href')
    shot('67-garde-lien-unique', '.sheet'); assert overflow() == 0
    g.keyboard.press('Escape'); g.wait_for_selector('.sheet', state='detached'); assert 'a1a1' not in g.content() and 'a1a1' not in g.evaluate("JSON.stringify({ ...localStorage, fake_db: '' })")
    # On le retrouve, sans avertissement ; un lien d'avant la migration 029 ne se réaffiche pas
    g.click(links + 'button:has-text("Afficher")'); assert g.locator('.link-box').all_inner_texts() == urls and g.locator('.sheet .warn').count() == 0; g.keyboard.press('Escape'); g.wait_for_selector('.sheet', state='detached')
    g.evaluate('window.__OLD_LINK = true'); g.click(links + 'button:has-text("Créer un lien")'); g.fill('.sheet input[name=label]', 'Ancien'); g.click('.sheet button:has-text("Créer le lien")'); g.wait_for_selector('.sheet .warn'); g.keyboard.press('Escape'); g.wait_for_selector('.sheet', state='detached')
    assert g.locator(links + 'button:has-text("Afficher")').count() == 1 and g.locator(links + 'button:has-text("Couper")').count() == 2 and overflow() == 0
    assert 'Mamie <i>' in text('.custody-links') and 'Pas encore utilisé' in text('.custody-links'); shot('68-garde-liens', '.custody-links')
    switch('julien@exemple.fr'); g.click('.custody-card button:has-text("Voir l’agenda")')
    assert text('.custody-links').count('Un lien créé par Camille') == 2 and 'Mamie' not in text('.custody-links') and g.locator(links + 'li button').count() == 0; shot('68-garde-liens-autre', '.custody-links')
    switch('camille@exemple.fr'); g.click('.custody-card button:has-text("Voir l’agenda")'); g.click(links + 'button[aria-label*="Mamie"]:has-text("Couper")'); ok('Lien coupé'); assert 'Mamie' not in text('.custody-links')

    # --- Vacances : Camille propose un partage en zone A, Julien voit les dates et accepte ; le mois suit
    box = '.custody-holidays '; g.click(box + 'summary:has-text("Partager les vacances")'); assert g.locator(box + 'button.primary').count() == 0
    g.select_option(box + 'select[name=zone]', 'A'); assert 'En 2027, qui commence les vacances' in text(box) and 'En 2028, ce sera l’inverse' in text(box)
    # Sans rien toucher : la moitié chacun, Camille d'abord, avec les vraies dates ; aucune « année paire » à comprendre
    t = text(box + '.hol-list'); assert t.index('Hiver 2027') < t.index('Été 2027') < t.index('Noël 2027') and 'Chez vous, du ven. 12 févr. au sam. 20 févr.' in t and 'Chez Julien, du sam. 20 févr. au dim. 28 févr.' in t, t
    assert 'paires' not in text(box); shot('69-garde-vacances', '.custody-holidays'); assert overflow() == 0
    choose = lambda name, label: g.locator(f'{box}label.pick:has(input[name="{name}"]):has-text("{label}")').click()
    choose('first', 'Julien'); assert 'Chez Julien, du ven. 12 févr. au sam. 20 févr.' in text(box); choose('first', 'Vous')
    choose('summer', 'Par quinzaine'); assert text(box + '.hol-list li:has-text("Été 2027")').count('Chez') == 4
    # Des exceptions : l'hiver en entier, le printemps comme d'habitude
    change = lambda name: g.click(f'{box}button[aria-label^="Changer : {name}"]')
    change('Hiver 2027'); choose('mode-hiver', 'En entier'); assert 'Chez vous, du ven. 12 févr. au dim. 28 févr.' in text(box) and 'En 2027, chez qui' in text(box)
    choose('first-hiver', 'Chez Julien'); assert 'Chez Julien, du ven. 12 févr. au dim. 28 févr.' in text(box); choose('first-hiver', 'Chez vous'); shot('69-garde-vacances-exception', '.custody-holidays')
    change('Printemps 2027'); choose('mode-printemps', 'Comme d’habitude'); assert g.locator(box + 'input[name=first-printemps]').count() == 0 and 'selon le rythme' in text(box)
    assert g.locator(box + '.hol-edit').count() == 1 and overflow() == 0
    g.click(box + 'button:has-text("Proposer à Julien")'); ok('Proposition envoyée'); assert 'attend une réponse' in text(box)
    switch('julien@exemple.fr'); t = text('.custody-callout'); assert 'Partage des vacances à partir du vendredi 12 février 2027' in t and 'Zone A' in t and 'Chez Camille, du ven. 12 févr. au dim. 28 févr.' in t, t
    shot('70-garde-vacances-demande', '.custody-callout'); g.click('.custody-callout button:has-text("Accepter")'); ok('Accepté')
    g.click('.custody-card button:has-text("Voir l’agenda")'); g.click('button[aria-label="Mois suivant"]'); g.click('button[aria-label="Mois suivant"]'); assert 'Février 2027' in text('.cal-head')
    assert all('chez Camille' in day(f'{d} février') and 'vacances scolaires' in day(f'{d} février') for d in ('samedi 13', 'mercredi 17', 'samedi 20', 'samedi 27')), day('samedi 20 février')
    assert 'vacances' not in day('vendredi 12 février') and 'Vacances d’hiver : du ven. 12 févr. 2027 après la classe, reprise le lun. 1 mars 2027' in text('.cal-notes').replace('1er', '1'), text('.cal-notes')
    shot('71-garde-mois-vacances', '.custody-month')
    for _ in range(3): g.click('button[aria-label="Mois suivant"]')
    assert 'Ascension, férié' in day('jeudi 6 mai') and 'Lundi de Pentecôte' in text('.cal-notes') and overflow() == 0; shot('72-garde-feries', '.custody-month')

    # --- Téléphone : l'agenda dans la barre, les Réglages derrière le prénom, même sur un petit écran ; ordinateur inchangé
    bar = lambda: [x.split('\n')[-1] for x in g.locator('nav.tabbar button').all_inner_texts()]
    g.set_viewport_size({'width': 390, 'height': 844}); g.click('nav [data-tab=home]'); assert bar() == ['Accueil', 'Dépenses', '', 'Échanges', 'Agenda'], bar()
    shot('73-barre-accueil'); g.click('nav [data-tab=custody]'); assert g.inner_text('h1') == 'Agenda de garde' and g.get_attribute('nav [data-tab=custody]', 'aria-current') == 'page'; shot('74-barre-agenda')
    g.click('header [data-tab=settings]'); assert g.inner_text('h1') == 'Réglages' and g.get_attribute('header [data-tab=settings]', 'aria-current') == 'page' and g.locator('nav .on').count() == 0; shot('75-barre-reglages')
    g.go_back(); g.wait_for_selector('nav [data-tab=custody].on')
    # Aussi avec des lettres larges : les polices changent d'un appareil à l'autre
    wide = "e => { const r = e.getBoundingClientRect(); return r.width && r.right > innerWidth + .5 }"
    for ls in ('normal', '.08em'):
        g.evaluate("(l) => { const s = new CSSStyleSheet(); s.replaceSync(l === 'normal' ? '' : `* { font-family: Verdana, 'DejaVu Sans', sans-serif !important; letter-spacing: ${l} !important }`); document.adoptedStyleSheets = [s]; }", ls)
        for w in (320, 360):
            g.set_viewport_size({'width': w, 'height': 640}); assert overflow() == 0, (w, ls, overflow(), g.evaluate(f"[...document.querySelectorAll('body *')].filter({wide}).map((e) => e.tagName + '.' + e.className + ' ' + e.textContent.slice(0, 40)).slice(-6)"))
            size = g.locator('header [data-tab=settings]').bounding_box(); assert size['height'] >= 44, (w, ls, size)
            if ls == 'normal': shot(f'76-barre-{w}')
    g.evaluate('document.adoptedStyleSheets = []')
    g.set_viewport_size({'width': 1440, 'height': 900}); g.wait_for_selector('.rail'); assert bar() == ['Accueil', 'Dépenses', 'Ajouter', 'Échanges', 'Agenda', 'Réglages'] and g.locator('[data-tab=settings]').count() == 1, bar()
    g.set_viewport_size({'width': 390, 'height': 844})

    # --- Au doigt, une liste ne reprend pas le focus après le choix : l'iPhone la rouvrait. Au clavier, on y reste.
    focused = "document.activeElement?.getAttribute('data-keep')"
    for touch in (False, True):
        t = b.new_context(viewport={'width': 390, 'height': 844}, locale='fr-FR', timezone_id='Europe/Paris', service_workers='block', has_touch=touch, is_mobile=touch, storage_state=ctx.storage_state())
        m = t.new_page(); m.set_default_timeout(8000); m.on('pageerror', lambda e: errors.append(str(e))); m.goto(BASE)
        assert m.evaluate("matchMedia('(pointer: coarse)').matches") == touch
        m.click('.custody-card button:has-text("Voir l’agenda")'); m.click('.custody-holidays summary:has-text("Proposer un autre partage")')
        s = m.locator('.custody-holidays select[name=zone]'); s.focus(); assert m.evaluate(focused) == 'ho-zone'
        s.select_option('B')
        assert s.input_value() == 'B' and m.evaluate(focused) == (None if touch else 'ho-zone'), (touch, m.evaluate(focused)); t.close()
    b.close()

print('ERRORS:', errors if errors else 'none')
if errors: sys.exit(1)
print('Agenda de garde OK')
