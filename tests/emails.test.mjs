// Modèles d'e-mails de Supabase Auth (supabase/emails) : variables connues
// seulement, logo servi par l'application, pas de code ni de lien d'action
// dans les alertes de sécurité (un e-mail d'alerte ne doit rien faire cliquer
// d'autre que l'application elle-même).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const dir = new URL('../supabase/emails/', import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith('.html'));

test('e-mails Supabase : variables connues, logo, alertes sans code ni lien d’action', () => {
  assert.ok(files.includes('securite-facteur-ajoute.html') && files.includes('securite-facteur-supprime.html') && files.includes('securite-email-modifie.html'));
  for (const f of files) {
    const html = readFileSync(new URL(f, dir), 'utf8');
    const vars = new Set([...html.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((m) => m[1]));
    for (const v of vars) assert.ok(['.SiteURL', '.Email', '.Token'].includes(v), `${f} : variable inconnue ${v}`);
    assert.ok(html.includes('src="{{ .SiteURL }}icons/icon-192.png"'), `${f} : logo`);
    assert.match(html, /<html lang="fr">/);
    if (f.startsWith('securite-')) {
      assert.ok(!vars.has('.Token') && !html.includes('ConfirmationURL'), `${f} : pas de code ni de lien d’action`);
      const links = [...html.matchAll(/href="([^"]*)"/g)].map((m) => m[1]);
      assert.deepEqual([...new Set(links)], ['{{ .SiteURL }}'], `${f} : seul lien, l’application`);
      assert.match(html, /Ce n’était pas vous/);
    }
  }
});
