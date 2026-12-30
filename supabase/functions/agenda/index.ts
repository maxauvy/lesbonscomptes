// Supabase Edge Function « agenda » : voir handler.js et le README (« Le lien vers un calendrier »).
import { handle, serverKey } from './handler.js';

Deno.serve((req: Request) => handle(req, {
  url: Deno.env.get('SUPABASE_URL'),
  key: serverKey((k: string) => Deno.env.get(k)),
}));
