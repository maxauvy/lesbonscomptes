// Applique le thème choisi (Réglages → Apparence) AVANT le premier affichage,
// pour éviter un éclair de la mauvaise couleur au démarrage. Script bloquant
// minuscule : la CSP interdit les scripts en ligne, d'où ce fichier séparé.
// Sans choix enregistré (« auto »), la feuille de style suit le système.
try {
  const t = JSON.parse(localStorage.getItem('theme'));
  if (t === 'light' || t === 'dark') document.documentElement.dataset.theme = t;
} catch { /* mode privé ou valeur illisible : auto */ }
