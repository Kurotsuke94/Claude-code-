// ── MAINTIX — MASQUAGE AUTOMATIQUE DES INTERVENTIONS TERMINÉES ──
//
// Module PUR (aucun accès Firestore, aucun DOM, aucun état) : chargé par
// index.html avant interventions.js (window.MX.IntAutoHide) et exécutable
// tel quel sous Node pour les tests (module.exports).
//
// RÈGLE — une intervention est MASQUÉE de la liste principale de l'onglet
// Interventions si et seulement si, simultanément :
//   1. son statut brut est 'terminee' ;
//   2. completedAt est un horodatage valide (date réelle de validation) ;
//   3. maintenant ≥ completedAt + délai configuré (config/interventions_display).
// Dans TOUS les autres cas elle reste visible : statut non terminé (y compris
// annulée), completedAt absent (anciennes interventions), nul (écriture
// serverTimestamp() pas encore confirmée par le serveur) ou invalide.
//
// GARANTIES :
//   • Calcul d'AFFICHAGE uniquement — rien n'est jamais écrit en base, aucun
//     document n'est supprimé, déplacé, archivé ni modifié.
//   • Aucune date de remplacement : createdAt, updatedAt et doneDate ne sont
//     JAMAIS utilisés à la place de completedAt.
//   • Le délai est une durée RÉELLEMENT ÉCOULÉE (millisecondes), donc
//     indépendante du fuseau horaire et des changements d'heure ;
//     Europe/Paris ne sert qu'à l'affichage de l'heure de masquage.
//   • Le résultat ne dépend que des données Firestore et de l'heure courante :
//     identique après déconnexion, redémarrage ou changement d'appareil.
//   • Le RVI n'utilise PAS ce module : changer le délai ne peut pas modifier
//     ses résultats (voir tests/int_autohide_rvi_test.js).
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) { root.MX = root.MX || {}; root.MX.IntAutoHide = api; }
})(typeof self !== 'undefined' ? self : (typeof window !== 'undefined' ? window : null), function () {
  'use strict';

  var HOUR_MS = 3600 * 1000;
  var DEFAULT_HOURS = 6;
  // Bornes acceptées par firestore.rules (config/interventions_display).
  var MIN_HOURS = 1;
  var MAX_HOURS = 720;
  // Durées proposées dans Paramètres › Interventions (validées : 1 h → 7 jours).
  var CHOICES = [1, 2, 4, 6, 12, 24, 48, 72, 168];

  // Horodatage → millisecondes. Accepte un Timestamp Firestore (toMillis /
  // seconds / toDate), une Date, ou un nombre de ms. Toute autre valeur (y
  // compris une chaîne "AAAA-MM-JJ" sans heure, comme doneDate) → null :
  // on ne déduit JAMAIS une heure de validation d'une simple date.
  function tsMs(v) {
    if (v === null || v === undefined) return null;
    var ms = null;
    if (typeof v === 'number') ms = v;
    else if (v instanceof Date) ms = v.getTime();
    else if (typeof v === 'object') {
      if (typeof v.toMillis === 'function') ms = v.toMillis();
      else if (typeof v.seconds === 'number') ms = v.seconds * 1000 + (typeof v.nanoseconds === 'number' ? Math.floor(v.nanoseconds / 1e6) : 0);
      else if (typeof v.toDate === 'function') { var d = v.toDate(); ms = d instanceof Date ? d.getTime() : null; }
    }
    return (typeof ms === 'number' && isFinite(ms) && ms > 0) ? ms : null;
  }

  // Délai effectif en heures : entier dans [MIN_HOURS, MAX_HOURS], sinon la
  // valeur par défaut (document absent, champ manquant, valeur corrompue).
  function normalizeHours(v) {
    return (typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= MIN_HOURS && v <= MAX_HOURS) ? v : DEFAULT_HOURS;
  }
  function hoursFromConfig(cfg) {
    return normalizeHours(cfg && typeof cfg === 'object' ? cfg.hideCompletedAfterHours : undefined);
  }

  function isCompleted(iv) { return !!iv && iv.status === 'terminee'; }

  // Terminée MAIS sans date de validation exploitable (anciennes interventions
  // ou clôture en attente de confirmation serveur) → jamais masquée.
  function hasValidationDate(iv) { return isCompleted(iv) && tsMs(iv.completedAt) !== null; }

  // Instant (ms) à partir duquel l'intervention est masquée, ou null si la
  // règle ne s'applique pas à elle.
  function hiddenAtMs(iv, hours) {
    if (!isCompleted(iv)) return null;
    var c = tsMs(iv.completedAt);
    if (c === null) return null;
    return c + normalizeHours(hours) * HOUR_MS;
  }

  function isAutoHidden(iv, nowMs, hours) {
    var at = hiddenAtMs(iv, hours);
    return at !== null && typeof nowMs === 'number' && nowMs >= at;
  }

  // Champs de validation à ajouter lors d'un changement de statut (chemin
  // « Modifier ») : uniquement sur une VRAIE transition vers 'terminee'.
  //   autre → terminee     : nouvelle date de validation (y compris après
  //                          réouverture, comme le bouton « Terminer »)
  //   terminee → terminee  : rien (simple modification, date conservée)
  //   terminee → autre     : rien (completedAt conservé, jamais effacé)
  function completionFields(prevStatus, nextStatus, serverTs, author) {
    if (nextStatus !== 'terminee' || prevStatus === 'terminee') return {};
    return { completedAt: serverTs, completedBy: author || '' };
  }

  // "12/11/2026 16:00" à l'heure de Paris.
  function formatParis(ms) {
    if (typeof ms !== 'number' || !isFinite(ms)) return '';
    try {
      return new Intl.DateTimeFormat('fr-FR', {
        timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', hour12: false,
      }).format(new Date(ms)).replace(',', '');
    } catch (e) { return new Date(ms).toISOString(); }
  }

  function hoursLabel(h) {
    h = normalizeHours(h);
    if (h % 24 === 0 && h >= 24) { var d = h / 24; return d === 7 ? '7 jours' : (d + ' jour' + (d > 1 ? 's' : '')); }
    return h + ' heure' + (h > 1 ? 's' : '');
  }

  return {
    HOUR_MS: HOUR_MS, DEFAULT_HOURS: DEFAULT_HOURS, MIN_HOURS: MIN_HOURS, MAX_HOURS: MAX_HOURS, CHOICES: CHOICES.slice(),
    tsMs: tsMs, normalizeHours: normalizeHours, hoursFromConfig: hoursFromConfig,
    isCompleted: isCompleted, hasValidationDate: hasValidationDate,
    hiddenAtMs: hiddenAtMs, isAutoHidden: isAutoHidden,
    completionFields: completionFields, formatParis: formatParis, hoursLabel: hoursLabel,
  };
});
