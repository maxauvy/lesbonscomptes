// Supabase Edge Function « sauvegarde » : voir handler.js et sauvegarde/README.md.
import { handle, serverKey } from './handler.js';

Deno.serve((req: Request) => handle(req, {
  secret: Deno.env.get('BACKUP_SECRET'),
  url: Deno.env.get('SUPABASE_URL'),
  key: serverKey((k: string) => Deno.env.get(k)),
}));
