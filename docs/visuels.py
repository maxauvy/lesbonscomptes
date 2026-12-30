"""Visuels pour les réseaux et l'aperçu des liens (visuels/, sauf le logo et la photo de profil) :
le carrousel en six images, le post carré, la story, la bannière et l'image affichée quand on partage le lien.

Usage (depuis la racine du dépôt) :
  npm run apercu:captures  (les écrans viennent de apercu/ : à refaire d'abord si l'application a changé)
  npm run visuels          (ou : python3 docs/visuels.py)
"""
import base64, os
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'visuels')
MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
CREAM, TEAL, GOLD, INK = '#faf7f1', '#13777a', '#e2a21f', '#1f2a30'


def data(path, mime):
    return f'data:{mime};base64,' + base64.b64encode(open(os.path.join(ROOT, path), 'rb').read()).decode()


def logo(kind, x, y, h):
    return f'<img src="{data(f"visuels/logo/horizontal-{kind}.svg", "image/svg+xml")}" style="left:{x}px;top:{y}px;height:{h}px">'


def text(html, x, y, size, color=INK, weight=800, lh=1.09, extra=''):
    spacing = '-.045em' if weight > 600 else '-.015em'
    return f'<div style="left:{x}px;top:{y}px;font-size:{size}px;color:{color};font-weight:{weight};line-height:{lh};letter-spacing:{spacing};white-space:nowrap;{extra}">{html}</div>'


def phone(name, x, y, w):
    """Un écran de apercu/ dans un cadre de téléphone ; ce qui dépasse de l'image est coupé."""
    pad = round(w * .03)
    return (f'<div style="left:{x}px;top:{y}px;width:{w - 2 * pad}px;padding:{pad}px;background:{INK};border-radius:{w * .145:.0f}px">'
            f'<img src="{data(f"apercu/{name}.webp", "image/webp")}" style="position:static;display:block;width:100%;border-radius:{w * .115:.0f}px"></div>')


def circles(cx, cy, r, teal=TEAL, gold=GOLD, lens=INK, check=None):
    """Le symbole du logo, agrandi : deux cercles, leur intersection, et la coche si on la demande."""
    k = r / 18
    tick = f'<path d="M27.2 32.4 L30.6 35.8 L36.9 28.6" fill="none" stroke="{check}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>' if check else ''
    return (f'<svg viewBox="0 0 64 64" style="left:{cx - 32 * k}px;top:{cy - 32 * k}px;width:{64 * k}px;height:{64 * k}px">'
            f'<circle cx="24" cy="32" r="18" fill="{teal}"/><circle cx="40" cy="32" r="18" fill="{gold}"/>'
            f'<path d="M32 15.9 A18 18 0 0 1 32 48.1 A18 18 0 0 1 32 15.9 Z" fill="{lens}"/>{tick}</svg>')


SOFT = '#4a555c'
center = 'width:1080px;text-align:center;'


def slide(title, sub, screen, bg, kind, color, soft):
    return (1080, 1350, bg, logo(kind, 68, 62, 50) + text(title, 72, 178, 88, color) + text(sub, 72, 300, 37, soft, 400) + phone(screen, 288, 460, 505))


VISUELS = {
    'carrousel/1-accroche': (1080, 1350, CREAM, logo('couleur', 68, 62, 50) + text('Qui a payé<br>la cantine, déjà ?', 70, 203, 122)
                             + text('Les frais et la garde des enfants, validés à deux.', 72, 512, 41, SOFT, 400) + circles(540, 1018, 290, check=CREAM)),
    'carrousel/2-noter': slide('Camille note la cantine.', 'L’application calcule aussitôt la part de chacun.', '1-noter', TEAL, 'blanc', '#fff', '#fff'),
    'carrousel/3-valider': slide('Julien valide.', 'S’il n’est pas d’accord, il explique pourquoi.', '2-valider', GOLD, 'noir', INK, INK),
    'carrousel/4-solde': (1080, 1350, CREAM, circles(540, 1043, 459) + logo('couleur', 68, 62, 50) + text('Le même solde<br>pour les deux.', 72, 182, 86)
                          + text('Seules les dépenses validées comptent.', 72, 392, 37, SOFT, 400) + phone('4-solde', 327, 560, 427)),
    'carrousel/5-agenda': slide('Chez qui, ce week-end ?', 'L’agenda de garde se décide aussi à deux.', '7a-agenda', TEAL, 'blanc', '#fff', '#fff'),
    'carrousel/6-fin': (1080, 1350, INK, circles(540, 454, 181, '#3bb5b0', '#f0b941', '#e8eeeb', '#10181c')
                        + text('Les bons comptes,<br>à deux.', 0, 748, 94, '#fff', extra=center)
                        + text('Gratuit, sans publicité, à installer sur votre téléphone.', 0, 984, 38, '#d5dbd9', 400, extra=center)
                        + logo('fond-sombre', 292, 1202, 62)),
    'post-carre-1080x1080': (1080, 1080, CREAM, circles(541, 851, 351) + logo('couleur', 69, 64, 46)
                             + text('Les frais et la garde<br>des enfants, validés à deux.', 72, 168, 76) + phone('accueil', 377, 437, 327)),
    'story-1080x1920': (1080, 1920, CREAM, circles(538, 1295, 486) + logo('couleur', 90, 256, 56)
                        + text('Les frais et la garde<br>des enfants,<br>validés à deux.', 93, 400, 90) + phone('accueil', 317, 797, 447)),
    'banniere-1500x500': (1500, 500, CREAM, circles(1320, 250, 290) + logo('couleur', 326, 140, 62)
                          + text('Les frais et la garde<br>des enfants, validés à deux.', 326, 242, 35, SOFT, 400, 1.3)),
    'partage-lien-1200x630': (1200, 630, CREAM, circles(910, 330, 269) + logo('couleur', 60, 56, 40)
                              + text('Les frais et<br>la garde<br>des enfants,<br>validés à deux.', 64, 206, 57) + phone('accueil', 784, 45, 252)),
}

with sync_playwright() as p:
    chrome = os.environ.get('CHROME_PATH') or (MAC_CHROME if os.path.exists(MAC_CHROME) else None)
    b = p.chromium.launch(executable_path=chrome, args=['--no-sandbox'])
    for name, (w, h, bg, body) in VISUELS.items():
        page = b.new_page(viewport={'width': w, 'height': h}, device_scale_factor=1)
        page.set_content(f'<!doctype html><meta charset="utf-8"><style>body{{margin:0;background:{bg};overflow:hidden;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}}'
                         f'body>*{{position:absolute}}</style>{body}')
        page.wait_for_timeout(200); page.screenshot(path=os.path.join(OUT, f'{name}.png')); page.close(); print('visuel', name)
    b.close()
