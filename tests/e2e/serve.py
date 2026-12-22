"""Serveur local pour essayer l'application sur l'ordinateur, sans toucher la vraie base.

Par défaut, il remplace Supabase par le faux client de tests/e2e/fake-supabase.js
(données gardées dans le localStorage du navigateur) :
  - connexion avec n'importe quelle adresse, code e-mail 123456 ;
  - second facteur (TOTP) : 654321.

Usage (depuis la racine du dépôt) :
  python3 tests/e2e/serve.py            # espace vide : on crée tout soi-même
  python3 tests/e2e/serve.py --demo     # espace de démo Camille / Julien déjà rempli
  python3 tests/e2e/serve.py --real     # sert les fichiers tels quels (vraie base Supabase !)
  options : --port 8765

Avec --demo, se connecter avec camille@exemple.fr ou julien@exemple.fr.
Les données vivent dans le localStorage du navigateur : pour repartir de zéro (ou passer
d'un espace vide à l'espace de démo), ouvrir /reset.
"""
import argparse, functools, http.server, json, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
HERE = os.path.dirname(os.path.abspath(__file__))
SEED = os.path.join(ROOT, 'demo', 'fake-db.json')
FAKE_CONFIG = b"export const SUPABASE_URL='https://abcdefgh.supabase.co'; export const SUPABASE_ANON_KEY='sb_publishable_test';\n"
RESET_PAGE = b"""<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>R\xc3\xa9initialiser</title><body style="font:16px system-ui;padding:2rem">
<p>Efface les donn\xc3\xa9es du faux Supabase gard\xc3\xa9es dans ce navigateur.</p>
<button id="b" style="font-size:1rem;padding:.6rem 1rem">R\xc3\xa9initialiser</button>
<script src="/__reset.js"></script>"""
RESET_JS = b"document.getElementById('b').onclick=()=>{localStorage.clear();location.href='/';};"


def fake_client(demo):
    js = open(os.path.join(HERE, 'fake-supabase.js'), 'rb').read()
    if not demo:
        return js
    seed = json.load(open(SEED, encoding='utf-8'))
    return b'window.__FAKE_SEED = ' + json.dumps(seed, ensure_ascii=False).encode() + b';\n' + js


class Handler(http.server.SimpleHTTPRequestHandler):
    mode = 'fake'

    def send_bytes(self, body, ctype):
        self.send_response(200)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split('?', 1)[0]
        if self.mode != 'real':
            if path == '/vendor/supabase.js':
                return self.send_bytes(fake_client(self.mode == 'demo'), 'application/javascript')
            if path == '/config.js':
                return self.send_bytes(FAKE_CONFIG, 'application/javascript')
            if path == '/reset':
                return self.send_bytes(RESET_PAGE, 'text/html; charset=utf-8')
            if path == '/__reset.js':
                return self.send_bytes(RESET_JS, 'application/javascript')
        return super().do_GET()

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')  # toujours la dernière version des fichiers
        super().end_headers()

    def log_message(self, fmt, *args):
        if os.environ.get('VERBOSE'):
            super().log_message(fmt, *args)


def make_server(port=8765, mode='fake'):
    handler = type('H', (Handler,), {'mode': mode})
    return http.server.ThreadingHTTPServer(('127.0.0.1', port), functools.partial(handler, directory=ROOT))


if __name__ == '__main__':
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--port', type=int, default=int(os.environ.get('PORT', 8765)))
    g = ap.add_mutually_exclusive_group()
    g.add_argument('--demo', action='store_true', help='faux Supabase pré-rempli avec l’espace de démo')
    g.add_argument('--real', action='store_true', help='vraie base Supabase (config.js du dépôt)')
    a = ap.parse_args()
    mode = 'real' if a.real else 'demo' if a.demo else 'fake'
    if mode == 'demo' and not os.path.exists(SEED):
        sys.exit(f'{SEED} introuvable : lancer d’abord tests/e2e/demo_shots.py')
    srv = make_server(a.port, mode)
    url = f'http://localhost:{a.port}/'
    print({'fake': f'Faux Supabase, espace vide : {url}',
           'demo': f'Faux Supabase, espace de démo (camille@exemple.fr / julien@exemple.fr) : {url}',
           'real': f'ATTENTION : vraie base Supabase : {url}'}[mode])
    if mode != 'real':
        print('Code e-mail : 123456 · second facteur : 654321 · tout effacer : ' + url + 'reset')
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
