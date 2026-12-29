// Supabase Edge Function « push » : voir handler.js et le README (étape 7).
import { handle } from './handler.js';

Deno.serve((req: Request) => handle(req, {
  secret: Deno.env.get('PUSH_SECRET'),
  jwk: Deno.env.get('VAPID_JWK'),
  subject: Deno.env.get('VAPID_SUBJECT'),
}));
