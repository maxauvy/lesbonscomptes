// À renseigner une seule fois (Supabase > Project Settings > API).
// Ces deux valeurs sont PUBLIQUES par conception : la sécurité repose sur les
// règles de la base (schema.sql), pas sur le secret de ces valeurs.
// N'utilisez JAMAIS ici la clé "service_role" / "secret".
export const SUPABASE_URL = 'https://VOTRE-PROJET.supabase.co';
export const SUPABASE_ANON_KEY = 'VOTRE-CLE-PUBLIQUE (anon ou publishable)';
