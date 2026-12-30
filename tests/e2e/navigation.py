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
    def tab(g): return 'Réglages' if g.locator('[data-tab=settings].on').count() else g.inner_text('nav button.on').split('\n')[-1]
    def sheets(g): return g.locator('.sheet').count()
    def go(g, name): g.click('[data-tab=settings]' if name == 'Réglages' else f'nav button:has-text("{name}")')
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
        go(g, 'Échanges'); g.wait_for_timeout(150); go(g, 'Accueil'); g.wait_for_timeout(150)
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
    go(g, 'Échanges'); back(g); assert tab(g) == 'Accueil' and sheets(g) == 0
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
    go(g, 'Échanges'); g.locator('.item-btn').first.click(); assert sheets(g) == 1; g.keyboard.press('Escape'); assert sheets(g) == 0
    go(g, 'Réglages'); part(g, 'Documents'); g.click('button:has-text("Relevé imprimable")'); g.wait_for_timeout(400); g.screenshot(path=f'{OUT}/72-releve-croix.png')
    g.keyboard.press('Escape'); assert sheets(g) == 0
    print('Fenêtres OK')

    # --- Échanges : trois entrées, chacune ouvre le bon formulaire ; « C'est fait » passe la main sans clore
    go(g, 'Échanges'); g.evaluate('scrollTo(0, 0)'); g.screenshot(path=f'{OUT}/82-echanges.png')
    for label, title in (('Poser une question', 'Nouvelle question'), ('Confier une tâche', 'Nouvelle tâche'), ('Demander un accord', 'Demande d’accord')):
        g.click(f'.new-kind:has-text("{label}")'); assert g.inner_text('.sheet h2') == title; g.keyboard.press('Escape')
    go(g, 'Dépenses'); g.locator('.item-btn').first.click(); g.click('.sheet button:has-text("Poser une question")')      # après « accord » : reste une question
    assert 'Question sur' in g.inner_text('.sheet h2') and g.locator('[name=t_amount]').count() == 0; g.keyboard.press('Escape'); go(g, 'Échanges')
    task = g.locator('.item.thread', has_text='dentiste'); assert 'Tâche' in task.inner_text(); task.locator('button').click()
    # Camille a déjà répondu : pas de bouton. Julien relance, le bouton revient.
    assert g.locator('.pill:has-text("C’est fait")').count() == 0
    g.keyboard.press('Escape')
    g.evaluate("""() => { const db = JSON.parse(localStorage.fake_db); const t = db.threads.find((x) => /dentiste/.test(x.title));
      const last = db.thread_posts.filter((p) => p.thread_id === t.id).at(-1);
      db.thread_posts.push({ ...last, id: crypto.randomUUID(), author: t.author, kind: 'reply', body: 'Alors ?', created_at: new Date(Date.parse(last.created_at) + 1).toISOString() });
      localStorage.fake_db = JSON.stringify(db); }""")
    g.reload(); g.wait_for_selector('nav.tabbar'); go(g, 'Échanges'); g.locator('.item.thread.turn', has_text='dentiste').locator('button').click()
    g.fill('textarea[name=reply]', 'Mardi à 17 h.'); g.wait_for_timeout(350); g.screenshot(path=f'{OUT}/83-cest-fait.png')
    g.click('.pill:has-text("C’est fait")'); g.wait_for_selector('.msg.mine .bubble:has-text("C’est fait. Mardi à 17 h.")')
    assert g.locator('.pill:has-text("C’est fait")').count() == 0 and g.input_value('textarea[name=reply]') == '' and 'C’est à Julien de marquer' in g.inner_text('.sheet')
    g.keyboard.press('Escape'); assert g.locator('.item.thread.open', has_text='dentiste').count() == 1
    for width in (320, 1080, 1440):
        g.set_viewport_size({'width': width, 'height': 844}); g.wait_for_timeout(150); g.screenshot(path=f'{OUT}/84-echanges-{width}.png')
        assert g.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
        assert g.evaluate("[...document.querySelectorAll('.new-kind')].every((b) => b.getBoundingClientRect().right <= document.querySelector('main').getBoundingClientRect().right && b.scrollWidth <= b.clientWidth)"), width
    g.set_viewport_size({'width': 390, 'height': 844}); g.keyboard.press('Escape')
    print('Échanges OK')

    # --- Listes : seul ce qui sort de l'ordinaire porte une pastille ; ajout : tient sans déborder
    go(g, 'Dépenses'); g.click('.seg button:text-is("Tout")')
    assert g.locator('.month-group .item.accepted').count() > 20 and g.locator('.month-group .item.accepted .chip').count() == 0
    assert all('Validé' in t or 'Reçu' in t for t in g.locator('.month-group .item.accepted').all_text_contents())     # toujours lu par les lecteurs d'écran
    waiting = g.locator('.month-group .item.pending, .month-group .item.contested').count(); assert waiting and g.locator('.month-group .item .chip').count() == waiting
    g.evaluate('scrollTo(0, 900)'); g.screenshot(path=f'{OUT}/85-liste-calme.png'); g.click('nav .tab-add'); g.screenshot(path=f'{OUT}/86-ajout.png')
    # Les polices varient d'un appareil à l'autre : aussi avec une police large, « Plus d'options » ouvert.
    g.set_viewport_size({'width': 320, 'height': 640}); g.click('summary:has-text("Plus d’options")')
    for font in ('', 'Verdana, "DejaVu Sans"'):
        g.evaluate('(f) => { document.body.style.fontFamily = f; }', font); g.wait_for_timeout(100)
        out = g.evaluate("[...document.querySelectorAll('.add-form *')].filter((e) => !e.closest('.visually-hidden') && e.getBoundingClientRect().right > innerWidth + .5).map((e) => `${e.tagName}.${e.className} ${e.textContent.slice(0, 30)}`)")
        assert not out and g.evaluate('document.documentElement.scrollWidth <= innerWidth'), (font, out)
    g.screenshot(path=f'{OUT}/88-ajout-320-large.png', full_page=True); g.evaluate("document.body.style.fontFamily = ''")
    g.click('summary:has-text("Plus d’options")')
    g.screenshot(path=f'{OUT}/87-ajout-320.png', full_page=True); g.set_viewport_size({'width': 390, 'height': 844})
    g.click('.seg button:has-text("Remboursement")'); assert g.locator('.cats-pick, .file-pick').count() == 0; g.click('button.round-btn')
    print('Listes et ajout OK')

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
    g.evaluate('scrollTo(0, 1500)'); go(g, 'Agenda'); assert top(g) == 0, top(g)
    back(g); assert tab(g) == 'Dépenses' and top(g) == 1500, top(g)
    g.click('nav .tab-add'); assert top(g) == 0; g.click('button:has-text("Retour")'); assert top(g) == 1500, top(g)
    g.wait_for_timeout(250); g.locator('.item-btn').nth(18).click(); y = top(g); g.keyboard.press('Escape'); assert top(g) == y
    print('Défilement OK')

    # --- Bilan : par mois et par catégorie ; « retour » revient à la liste
    m = start(390, 844)
    # Un an d'historique, pour voir douze colonnes
    m.evaluate("""() => { const db = JSON.parse(localStorage.fake_db); const base = db.entries.find((e) => e.kind === 'expense' && !e.supersedes && !e.voided_at);
      ['2025-10', '2025-12', '2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06', '2026-08'].forEach((k, i) =>
        db.entries.push({ ...base, id: crypto.randomUUID(), spent_on: `${k}-12`, amount_cents: 9000 + i * 2100, author: db.members[i % 2].user_id, description: `Ancienne ${k}` }));
      localStorage.fake_db = JSON.stringify(db); }""")
    m.reload(); m.wait_for_selector('nav.tabbar'); go(m, 'Dépenses'); assert m.locator('.chart').count() == 0
    m.click('text=Voir le bilan'); m.mouse.move(5, 5); m.wait_for_timeout(150)      # sinon la souris peut survoler un mois, selon la police
    assert m.locator('.chart').count() == 2 and tab(m) == 'Dépenses' and 'En moyenne' in m.inner_text('.mc-read')
    cols = m.locator('.mc-col'); assert cols.count() == 12, cols.count()
    m.screenshot(path=f'{OUT}/89-bilan.png', full_page=True)
    # Graduations en face des lignes, et rien ne bouge quand on choisit un mois
    mids = m.evaluate("(() => { const p = document.querySelector('.mc-stack').getBoundingClientRect(); return [...document.querySelectorAll('.mc-axis span')].map((s, i) => { const r = s.getBoundingClientRect(); return Math.abs((r.top + r.bottom) / 2 - (p.top + p.height * i / 2)); }); })()")
    assert max(mids) < 1.5, mids
    plot_y = m.evaluate("document.querySelector('.mc-plot').getBoundingClientRect().top + scrollY")
    nov = m.locator('.mc-col[aria-label^="Novembre"]'); nov.click(); assert abs(m.evaluate("document.querySelector('.mc-plot').getBoundingClientRect().top + scrollY") - plot_y) < 1; assert nov.get_attribute('aria-pressed') == 'true'
    amount = m.inner_text('.mc-read strong').split(' : ')[1]
    assert m.inner_text('.chart-month').startswith('Novembre') and amount == m.inner_text('.chart-total .amount'), amount      # les deux graphiques disent la même chose
    m.mouse.move(5, 5); m.screenshot(path=f'{OUT}/90-bilan-mois.png', full_page=True)
    m.click('.small-seg button:has-text("Tout")'); assert m.locator('.chart-month, .mc-col.on').count() == 0
    back(m); assert m.locator('.chart').count() == 0 and tab(m) == 'Dépenses'; back(m); assert tab(m) == 'Accueil'
    go(m, 'Dépenses'); m.click('.view-seg button:has-text("Bilan")'); go(m, 'Dépenses'); assert m.locator('.item').count() > 20      # l'onglet ramène à la liste
    m.click('.view-seg button:has-text("Bilan")')
    for s in m.locator('.table-view summary').all(): s.click()
    for width in (320, 1080, 1440):
        m.set_viewport_size({'width': width, 'height': 844}); m.wait_for_timeout(150)
        for font in ('', 'Verdana, "DejaVu Sans"'):
            m.evaluate('(f) => { document.body.style.fontFamily = f; }', font); m.wait_for_timeout(80)
            out = m.evaluate("[...document.querySelectorAll('main *')].filter((e) => (!e.closest('table') && e.getBoundingClientRect().right > innerWidth + .5) || (e.matches('.mc-label') && e.getBoundingClientRect().width > e.parentNode.getBoundingClientRect().width + 1)).map((e) => `${e.className} ${e.textContent.slice(0, 20)}`)")
            assert not out and m.evaluate('document.documentElement.scrollWidth <= innerWidth'), (width, font, out)
        m.evaluate("document.body.style.fontFamily = ''; scrollTo(0, 0)"); m.screenshot(path=f'{OUT}/91-bilan-{width}.png')
    assert m.locator('.pane').count() == 0; m.emulate_media(color_scheme='dark'); m.wait_for_timeout(300); m.screenshot(path=f'{OUT}/92-bilan-sombre.png')
    m.locator('.cat summary').first.click(); m.click('.cat-go'); assert m.locator('table.journal').count() == 1 and m.locator('.pane .sheet').count() == 1
    m.context.close(); print('Bilan OK')

    # --- Partage par catégorie : Camille propose, Julien accepte, la saisie est préremplie des deux côtés
    m = start(390, 844)
    norm = lambda t: t.replace('\u202f', ' ').replace('\xa0', ' ')
    def relog(email):
        go(m, 'Réglages'); part(m, 'Mon compte'); m.click('button:has-text("Se déconnecter")'); m.wait_for_selector('input[name=email]'); login(m, email); m.wait_for_timeout(300)
        if m.locator('.tour').count(): m.keyboard.press('Escape'); m.wait_for_selector('.tour', state='detached')
    go(m, 'Réglages'); pan = m.locator('.shares-panel'); assert 'moitié-moitié par défaut' in pan.inner_text()
    pan.locator('summary').click(); m.fill('.share-line:has-text("Santé") input', '70'); m.fill('.share-line:has-text("Garde") input', '0')
    assert 'Julien : 30 %' in norm(m.inner_text('.share-line:has-text("Santé")'))
    m.evaluate("document.dispatchEvent(new Event('visibilitychange'))"); m.wait_for_timeout(300); assert m.is_visible('.share-line') and m.input_value('.share-line:has-text("Santé") input') == '70'      # rafraîchissement
    pan.scroll_into_view_if_needed(); m.screenshot(path=f'{OUT}/93-partage-propose.png', full_page=True)
    for width in (320, 1080):
        m.set_viewport_size({'width': width, 'height': 844}); m.evaluate("document.body.style.fontFamily = 'Verdana, \"DejaVu Sans\"'"); m.wait_for_timeout(120)
        out = m.evaluate("[...document.querySelectorAll('.shares-panel *')].filter((e) => e.getBoundingClientRect().right > document.querySelector('.shares-panel').getBoundingClientRect().right + .5).map((e) => e.className + e.textContent.slice(0, 30))")
        assert not out and m.evaluate('document.documentElement.scrollWidth <= innerWidth'), (width, out)
    m.evaluate("document.body.style.fontFamily = ''"); m.set_viewport_size({'width': 390, 'height': 844})
    m.click('button:has-text("Proposer à Julien")'); m.wait_for_selector('.banner.ok:has-text("Proposition envoyée")')
    assert 'En attente de la réponse de Julien' in pan.inner_text() and pan.locator('button:has-text("Accepter")').count() == 0
    m.click('nav .tab-add'); m.click('.cats-pick label:has-text("Santé")'); assert m.input_value('input[name=share]') == '50'; m.click('button:has-text("Retour")')      # pas encore acceptée
    relog('julien@exemple.fr'); t = norm(m.inner_text('.shares-callout'))
    assert 'Santé : vous 30 %, Camille 70 % (aujourd’hui : moitié-moitié)' in t and 'Garde : vous 100 %, Camille 0 %' in t and 'Loisirs' not in t, t
    m.locator('.shares-callout').scroll_into_view_if_needed(); m.screenshot(path=f'{OUT}/94-partage-accueil.png')
    m.click('.shares-callout button:has-text("Accepter")'); m.wait_for_selector('.banner.ok:has-text("Partage enregistré")'); assert m.locator('.shares-callout').count() == 0
    # Saisie : la catégorie choisit la part, sauf si on en a choisi une soi-même
    def amount(v): m.fill('input[name=amount]', v)
    m.click('nav .tab-add'); amount('100'); m.click('.cats-pick label:has-text("Santé")'); r = norm(m.inner_text('.add-result'))
    assert 'Camille vous devra 70,00 €' in r and '30 %, partage convenu pour « Santé »' in r, r
    m.click('.cats-pick label:has-text("Garde")'); assert m.evaluate("document.querySelector('[name=sharep]:checked').value") == 'autre' and m.input_value('input[name=share]') == '100'
    m.click('.cats-pick label:has-text("Loisirs")'); assert 'Camille vous devra 50,00 €' in norm(m.inner_text('.add-result')) and 'convenu' not in m.inner_text('.add-result')
    m.click('.cats-pick label:has-text("Santé")'); m.click('summary:has-text("Plus d’options")'); m.click('.share-pick label:has-text("50 %")')
    m.click('.cats-pick label:has-text("Garde")'); m.click('.cats-pick label:has-text("Santé")'); r = norm(m.inner_text('.add-result'))
    assert '50,00 €' in r and '50 %, au lieu des 30 % convenus' in r, r
    m.screenshot(path=f'{OUT}/95-partage-ajout.png'); m.fill('input[name=desc]', 'Lunettes'); m.click('.add-foot button'); m.wait_for_selector('.item:has-text("Lunettes")')
    # Une demande d'accord suit la même règle
    go(m, 'Échanges'); m.click('.new-kind:has-text("Demander un accord")'); assert m.input_value('[name=t_share]') == '50'
    m.click('.sheet .cats-pick label:has-text("Santé")'); assert m.input_value('[name=t_share]') == '30'
    m.fill('[name=t_share]', '40'); m.click('.sheet .cats-pick label:has-text("Garde")'); assert m.input_value('[name=t_share]') == '40'; m.keyboard.press('Escape')
    # Camille voit l'écart avant de valider ; les dépenses d'avant l'accord n'ont pas d'avertissement
    relog('camille@exemple.fr'); note = m.locator('.todo-card', has_text='Lunettes').locator('.share-note')
    assert 'Votre part est de 50 %, au lieu des 70 % convenus pour « Santé »' in norm(note.inner_text()) and m.locator('.share-note').count() == 1
    note.scroll_into_view_if_needed(); m.screenshot(path=f'{OUT}/96-partage-ecart.png')
    m.locator('.todo-card', has_text='Lunettes').locator('.item-btn').click(); assert '70 % vous · 30 % Julien' in norm(m.inner_text('.sheet')); m.click('.sheet button:has-text("Fermer")')
    go(m, 'Réglages'); t = norm(m.inner_text('.shares-panel')); assert 'Santé : vous 70 %, Julien 30 %' in t and 'Accords passés (1)' in t, t
    m.context.close(); print('Partage par catégorie OK')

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

    # --- Échanges imprimables : aperçu, période, texte mot pour mot, impression, sauvegarde
    import zipfile
    m = start(390, 844); go(m, 'Réglages'); part(m, 'Documents'); m.evaluate("window.print = () => { window.__p = document.title }")
    titles = m.evaluate("JSON.parse(localStorage.fake_db).threads.map((t) => t.title)"); body = m.evaluate("JSON.parse(localStorage.fake_db).thread_posts.find((p) => p.kind === 'reply').body")
    m.click('button:has-text("Échanges imprimables")'); assert m.inner_text('.st-preview').startswith(f'{len(titles)} échanges'), m.inner_text('.st-preview')
    m.wait_for_timeout(300); m.screenshot(path=f'{OUT}/99-echanges-choix.png')
    m.fill('input[name=st_from]', '2020-01-01'); m.fill('input[name=st_to]', '2020-01-31'); m.press('input[name=st_to]', 'Tab')
    m.wait_for_selector('.st-preview:has-text("Aucun échange")'); assert m.locator('.sheet button:has-text("Imprimer")').count() == 0
    m.click('.sheet .pill:has-text("Tout")'); m.click('.sheet button:has-text("Imprimer")')
    r = m.evaluate("document.querySelector('#print-root').textContent"); assert all(t in r for t in titles) and body in r and r.count('Code de vérification des discussions') == 1 and r.count('· échanges') == 1 and 'undefined' not in r and 'null' not in r
    assert m.evaluate('window.__p').startswith('Échanges début au')
    m.set_viewport_size({'width': 794, 'height': 1123}); m.emulate_media(media='print'); assert not m.is_visible('#app')
    assert m.evaluate('document.documentElement.scrollWidth') <= 794
    m.pdf(path=f'{OUT}/99-echanges.pdf', prefer_css_page_size=True); m.emulate_media(media='screen'); m.set_viewport_size({'width': 390, 'height': 844})
    m.keyboard.press('Escape')
    with m.expect_download() as dl: m.click('button:has-text("Sauvegarde complète")')
    z = zipfile.ZipFile(dl.value.path()); f = [n for n in z.namelist() if n.startswith('echanges-')]; x = z.read(f[0]).decode()
    assert len(f) == 1 and '<script' not in x and titles[0] in x and f[0] in z.read('LISEZMOI.txt').decode()
    m.context.close(); print('Échanges imprimables OK')

    # --- Fermer l'espace : rien en attente, proposé, accepté par l'autre, lecture seule partout, puis rouvert
    m = start(390, 844)
    def relog(email):
        go(m, 'Réglages'); part(m, 'Mon compte'); m.click('button:has-text("Se déconnecter")'); login(m, email); m.wait_for_timeout(300)
        if m.locator('.tour').count(): m.keyboard.press('Escape'); m.wait_for_selector('.tour', state='detached')
    def rules(): go(m, 'Réglages'); part(m, 'Nos règles')
    def fits(): assert m.evaluate('document.documentElement.scrollWidth <= innerWidth')
    def spaced():      # aucun encart collé au précédent
        gaps = m.evaluate("(() => { const p = [...document.querySelectorAll('.settings .panel')].map((x) => x.getBoundingClientRect()); return p.slice(1).map((r, i) => Math.round(r.top - p[i].bottom)); })()"); assert min(gaps) >= 8, gaps
    rules(); spaced()
    assert 'encore une réponse' in m.inner_text('.end-panel') and m.locator('.end-panel button:has-text("Proposer")').count() == 0
    m.evaluate('''() => { const d = JSON.parse(localStorage.fake_db); const done = new Set([...d.reviews.map((r) => r.entry_id), ...d.entries.map((e) => e.supersedes)]);
      for (const e of d.entries) if (e.kind !== 'void' && !done.has(e.id)) d.reviews.push({ id: crypto.randomUUID(), entry_id: e.id, household_id: e.household_id, decision: 'accepted', comment: null, created_at: '2026-12-19T10:00:00Z',
        reviewer: d.members.find((x) => x.user_id !== e.author).user_id }); localStorage.fake_db = JSON.stringify(d); }''')
    m.reload(); m.wait_for_selector('nav.tabbar'); rules(); m.click('.end-panel summary:has-text("Préparer")'); m.wait_for_timeout(200)
    t = m.inner_text('.end-panel'); assert 'solde sera figé' in t and 'échanges en cours resteront sans suite' in t, t
    m.locator('.end-panel').screenshot(path=f'{OUT}/100-fermer.png'); m.click('.end-panel button:has-text("Proposer à Julien")'); m.wait_for_selector('.end-panel:has-text("En attente de la réponse de Julien")')
    relog('julien@exemple.fr'); assert 'Camille propose de fermer' in m.inner_text('.end-callout'); m.evaluate('scrollTo(0, 0)'); m.screenshot(path=f'{OUT}/101-fermer-proposition.png'); fits()
    m.click('.end-callout button:has-text("Accepter et fermer")'); m.wait_for_selector('.ended-card'); m.wait_for_timeout(200); m.screenshot(path=f'{OUT}/102-ferme-accueil.png')
    # Plus aucun bouton d'écriture, nulle part
    assert m.locator('.tab-add').count() == 0 and m.locator('nav.tabbar button').count() == 4 and m.locator('.badge').count() == 0
    WRITE = ('Noter un remboursement', 'Verser', 'Valider', 'Pas d’accord', 'Corriger', 'Annuler', 'Poser une question', 'Confier une tâche', 'Demander un accord', 'Importer un CSV', 'Remboursement reçu')
    def no_write(where):
        got = [x for x in m.locator('button:enabled, label.btn').all_inner_texts() if any(w in x for w in WRITE)]; assert not got, (where, got)
        fits()
    no_write('accueil'); go(m, 'Dépenses'); m.click('.status-seg button:has-text("Tout")') if m.locator('.status-seg button:has-text("Tout")').count() else None
    m.locator('.item-btn').first.click(); assert 'Cet espace est fermé' in m.inner_text('.sheet'); no_write('fiche'); m.keyboard.press('Escape')
    go(m, 'Échanges'); no_write('échanges'); m.locator('.item-btn').first.click(); assert m.locator('textarea[name=reply]').count() == 0 and 'Cet espace est fermé' in m.inner_text('.chat-foot'); m.keyboard.press('Escape')
    rules(); assert m.locator('.rules button:enabled, .rules input:enabled, .rules select:enabled').count() == 0 and m.locator('.rules .panel').count() == 7; no_write('règles')
    assert m.locator('.rules button:visible, .rules form:visible').count() == 0; spaced()
    m.evaluate('scrollTo(0, 0)'); m.screenshot(path=f'{OUT}/103-ferme-reglages.png', full_page=True)
    part(m, 'Documents'); no_write('documents'); m.evaluate("window.print = () => {}"); m.click('button:has-text("Relevé imprimable")'); m.click('.sheet button:has-text("Imprimer")')
    assert 'Espace fermé d’un commun accord le' in m.evaluate("document.querySelector('#print-root').textContent"); m.keyboard.press('Escape')
    with m.expect_download(): m.click('button:has-text("Sauvegarde complète")')
    m.set_viewport_size({'width': 1440, 'height': 900}); rules(); m.evaluate('scrollTo(0, 0)'); m.screenshot(path=f'{OUT}/105-ferme-regles-large.png', full_page=True); go(m, 'Accueil'); m.wait_for_timeout(200); fits(); assert m.locator('.tab-add').count() == 0; m.screenshot(path=f'{OUT}/104-ferme-large.png'); m.set_viewport_size({'width': 320, 'height': 700})
    for x in ('Accueil', 'Dépenses', 'Échanges'): go(m, x); fits()
    # Rouvrir : proposé par l'un, accepté par l'autre
    rules(); fits(); m.click('.end-panel button:has-text("Proposer de rouvrir")'); m.wait_for_selector('.end-panel:has-text("En attente de la réponse de Camille")')
    m.set_viewport_size({'width': 390, 'height': 844}); relog('camille@exemple.fr'); m.click('.end-callout button:has-text("Rouvrir")'); m.wait_for_selector('.tab-add'); assert m.locator('.ended-card').count() == 0
    rules(); m.click('.end-panel summary:has-text("Étapes (4)")'); assert 'Vous avez accepté la réouverture' in m.inner_text('.end-panel')
    m.context.close(); print('Fermer et rouvrir OK')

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
