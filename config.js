// À renseigner une seule fois (Supabase > Project Settings > API).
// Ces deux valeurs sont PUBLIQUES par conception : la sécurité repose sur les
// règles de la base (schema.sql), pas sur le secret de ces valeurs.
// N'utilisez JAMAIS ici la clé "service_role" / "secret".
export const SUPABASE_URL = 'https://zrwgvuxdbtermhkasnfy.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_ltE4Y1YEjpVpueRsozb96Q_Ay1OZrvq';
// Notifications (facultatif) : clé PUBLIQUE affichée par « node supabase/cles-push.mjs »
// (README, étape 7). Vide : l'application ne propose pas les notifications.
export const VAPID_PUBLIC_KEY = 'BFlytkHHS3b1n7SFld2La6sJiE55mdn0lLRHcbZD3IPj8Xn01wBzQX0opRtH4R69Gdb6ahDvrPhkF42UP4VUFCo';
// Lien « Code source » de l'application. Si vous modifiez le code, mettez ici l'adresse
// de VOTRE version : la licence (AGPL) demande de la proposer à ceux qui l'utilisent.
export const SOURCE_URL = 'https://github.com/maxauvy/lesbonscomptes';
