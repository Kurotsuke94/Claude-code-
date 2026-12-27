// ════════════════════════════════════════════════════════════════════════
// STOCK — logique PURE des mouvements de stock (aucun accès DOM/Firestore).
// Partagée par l'interface (orders.js), la couche données (db.js) et les
// tests Node (tests/stock_core_test.js). UMD : window.MX.StockCore ou
// module.exports.
//
// Types de mouvement (collection stock_movements, ajout seul) :
//   • ajout      : +N   — technicien, responsable, administrateur ;
//   • retrait    : −N   — idem, jamais en dessous de 0 ;
//   • correction : =N   — responsable / administrateur uniquement ;
//   • inventaire : =N   — validation d'un état des lieux (tout utilisateur
//                         autorisé à faire un état des lieux).
// Les MÊMES contraintes sont réappliquées côté serveur par firestore.rules
// (stock_movements / products) — l'interface n'est jamais la seule barrière.
// ════════════════════════════════════════════════════════════════════════
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') { window.MX = window.MX || {}; window.MX.StockCore = api; }
})(this, function () {
  var MAX_QTY = 1000000;
  var TYPES = {
    ajout:      { label: 'Ajout',      sign: '+', respOnly: false },
    retrait:    { label: 'Retrait',    sign: '−', respOnly: false },
    correction: { label: 'Correction', sign: '=', respOnly: true  },
    inventaire: { label: 'Inventaire', sign: '=', respOnly: false },
  };

  // Quantité stockée → entier ≥ 0. Les anciens produits peuvent porter une
  // chaîne ("8") ou rien : même lecture que orders.js:_qty (parseInt).
  function toQty(v) {
    var n = parseInt(v, 10);
    return isNaN(n) || n < 0 ? 0 : n;
  }

  // Valeur saisie : entier strict (pas de décimale, pas de texte), ≥ 0.
  function parseInput(v) {
    if (typeof v === 'number') return Number.isInteger(v) && v >= 0 && v <= MAX_QTY ? v : null;
    var s = String(v == null ? '' : v).trim();
    if (!/^\d{1,7}$/.test(s)) return null;
    var n = parseInt(s, 10);
    return n <= MAX_QTY ? n : null;
  }

  function canUse(type, isResp) {
    var t = TYPES[type];
    if (!t) return false;
    return !t.respOnly || !!isResp;
  }

  // Calcule un mouvement. value : quantité saisie (ajout/retrait : nombre
  // d'unités ; correction/inventaire : nouvelle quantité absolue).
  // Retour : { ok, error, type, qtyBefore, qtyAfter, delta }.
  function compute(type, before, value) {
    var b = toQty(before);
    var v = parseInput(value);
    if (!TYPES[type]) return { ok: false, error: 'Type de mouvement inconnu.' };
    if (v === null) return { ok: false, error: 'Saisissez un nombre entier positif.' };
    var after;
    if (type === 'ajout') {
      if (v === 0) return { ok: false, error: 'La quantité à ajouter doit être au moins 1.' };
      after = b + v;
    } else if (type === 'retrait') {
      if (v === 0) return { ok: false, error: 'La quantité à retirer doit être au moins 1.' };
      if (v > b) return { ok: false, error: 'Impossible de retirer ' + v + ' : stock actuel ' + b + '.' };
      after = b - v;
    } else {
      after = v;
    }
    if (after > MAX_QTY) return { ok: false, error: 'Quantité trop élevée.' };
    if ((type === 'correction') && after === b) return { ok: false, error: 'La nouvelle quantité est identique à la quantité actuelle.' };
    return { ok: true, error: '', type: type, qtyBefore: b, qtyAfter: after, delta: after - b };
  }

  // Document stock_movements (sans les horodatages serveur, ajoutés par db.js).
  function movementDoc(product, m, actor, extra) {
    var d = {
      productId: product.id,
      productName: String(product.name || ''),
      location: String(product.location || ''),
      type: m.type,
      qtyBefore: m.qtyBefore,
      qtyAfter: m.qtyAfter,
      delta: m.delta,
      reason: String((extra && extra.reason) || '').slice(0, 200),
      byName: String((actor && actor.name) || ''),
      byUserId: String((actor && actor.userId) || ''),
    };
    if (extra && extra.checkId) d.checkId = String(extra.checkId);
    // Familles et Zones V1 : zone de l'article au moment du mouvement.
    if (product.zoneId) d.zoneId = String(product.zoneId);
    return d;
  }

  // Statut d'un article pour l'affichage (même logique que orders.js :
  // _statusMax — max/recommandé/2×min, "non contrôlé" sans état des lieux).
  function maxQty(p) {
    if (p.maxQty !== undefined && p.maxQty !== null && p.maxQty !== '') return toQty(p.maxQty);
    if (p.recQty) return toQty(p.recQty);
    return toQty(p.minQty) * 2;
  }
  function isLow(p) {
    var min = toQty(p.minQty);
    return min > 0 && toQty(p.qty) <= min;
  }

  // ── Quantité à commander UNIFIÉE (liste, compteurs, bon de commande PDF,
  // réception) : Maximum − stock, avec le repli Maximum → Recommandé →
  // 2 × Minimum de maxQty() — la MÊME règle que functions/stock-check.js
  // (maxQtyOf) pour les inventaires validés côté serveur. Jamais négative.
  function needQty(p, counted) {
    var c = (counted === undefined || counted === null) ? toQty(p && p.qty) : toQty(counted);
    return Math.max(0, maxQty(p || {}) - c);
  }

  // ── Motifs proposés pour un mouvement (D6) + commentaire libre facultatif.
  // Un seul champ « reason » (≤ 200 caractères, règle stock_movements) :
  // « Motif — commentaire », « Motif », ou le commentaire seul.
  var REASONS = ['Intervention', 'Réception', 'Retour', 'Casse ou perte', 'Autre'];
  function reasonText(reason, comment) {
    var r = REASONS.indexOf(reason) >= 0 ? reason : '';
    var c = String(comment == null ? '' : comment).replace(/\s+/g, ' ').trim();
    var s = r && c ? r + ' — ' + c : (r || c);
    return s.slice(0, 200);
  }

  // ── Numéro de bon de commande : CMD-AAMMJJ-XXXX, XXXX = 4 derniers
  // caractères alphanumériques de l'identifiant (unique) du document.
  // Remplace « CMD-<nombre de bons chargés + 1> », qui se répétait au-delà
  // de 50 bons (écoute limitée) ou après une suppression. Les anciens
  // numéros (CMD-001…) restent affichés tels quels.
  function orderNumber(date, id) {
    var d = date instanceof Date && !isNaN(date) ? date : new Date();
    var p2 = function (n) { return (n < 10 ? '0' : '') + n; };
    var suffix = String(id || '').replace(/[^A-Za-z0-9]/g, '').slice(-4).toUpperCase();
    if (suffix.length < 4) return null;
    return 'CMD-' + p2(d.getFullYear() % 100) + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' + suffix;
  }

  // ── Identifiant STABLE d'un mouvement de réception : un par (bon,
  // réception n°, article). Créé une seule fois (stock_movements : ajout
  // seul — une seconde création du même identifiant est refusée par les
  // règles et sautée par db.js) → une reprise ne crée jamais de doublon.
  // Doit respecter docIdOk (firestore.rules) : ^[A-Za-z0-9_.:-]{1,200}$.
  var ID_RE = /^[A-Za-z0-9_.:-]{1,200}$/;
  function receiptMovementId(orderId, n, productId) {
    var k = parseInt(n, 10);
    if (!(k >= 1)) return null;
    var id = 'rcv-' + String(orderId || '') + '-' + k + '-' + String(productId || '');
    if (!orderId || !productId || !ID_RE.test(String(orderId)) || !ID_RE.test(String(productId)) || !ID_RE.test(id)) return null;
    return id;
  }

  // ── Lignes d'un bon de commande (anciens ET nouveaux formats) :
  // { id, name, need } — « need » = quantité commandée (ancien format :
  // calculée à la génération ; jamais réécrite). Doublons d'article fusionnés.
  function orderLines(order) {
    var out = [], seen = {};
    ((order && order.items) || []).forEach(function (it) {
      if (!it || !it.id) return;
      var id = String(it.id);
      if (seen[id]) { seen[id].need += toQty(it.need); return; }
      var l = { id: id, name: String(it.name || ''), ref: String(it.ref || ''), location: String(it.location || ''), need: toQty(it.need) };
      seen[id] = l; out.push(l);
    });
    return out;
  }
  // Quantités déjà reçues, par article, sur l'ensemble des réceptions
  // PHYSIQUES enregistrées (receipts[].lines). Les clôtures administratives
  // n'ajoutent rien.
  function receivedByProduct(order) {
    var r = {};
    ((order && order.receipts) || []).forEach(function (rc) {
      if (!rc || rc.kind === 'administrative') return;
      var lines = rc.lines || {};
      Object.keys(lines).forEach(function (pid) { r[pid] = (r[pid] || 0) + toQty(lines[pid]); });
    });
    return r;
  }
  // Reste à recevoir par article (≥ 0) = commandé − déjà reçu.
  function remainingByProduct(order) {
    var rec = receivedByProduct(order), out = {};
    orderLines(order).forEach(function (l) { out[l.id] = Math.max(0, l.need - (rec[l.id] || 0)); });
    return out;
  }
  // Prochain numéro de réception : 1 + nombre de réceptions déjà
  // enregistrées (une réception en cours garde son numéro).
  function nextReceiptNo(order) {
    if (order && order.receiving && parseInt(order.receiving.n, 10) >= 1) return parseInt(order.receiving.n, 10);
    var max = 0;
    ((order && order.receipts) || []).forEach(function (rc) { var n = parseInt(rc && rc.n, 10); if (n > max) max = n; });
    return max + 1;
  }

  // Nom d'auteur ENREGISTRÉ pour une session Administrateur (mouvements,
  // réceptions, commandes, états des lieux) : jamais d'adresse e-mail — ces
  // documents sont lisibles par toute session (commandes : par tous).
  // displayName Firebase s'il est renseigné et ne ressemble pas à une adresse
  // e-mail ; sinon « Administrateur ».
  function adminDisplayName(adminUser) {
    var d = String((adminUser && adminUser.displayName) || '').trim();
    return (d && !/@/.test(d) ? d : 'Administrateur').slice(0, 120);
  }
  // Cellule CSV : guillemets doublés, cellule entre guillemets (séparateurs
  // et retours à la ligne conservés) ; texte pouvant être interprété comme
  // une FORMULE par un tableur (=, +, -, @, tabulation, retour chariot, y
  // compris précédés d'espaces ou de caractères de contrôle) préfixé d'une
  // apostrophe. Nombres (et texte purement numérique) inchangés. Idempotent :
  // une valeur déjà préfixée commence par « ' » et n'est plus dangereuse.
  var CSV_DANGER = /^[\s\u0000-\u001f\u007f\u00a0\u2000-\u200b\u3000\ufeff]*[=+\-@\uff1d\uff0b\uff0d\uff20]|^[\t\r\n]/;
  var CSV_NUMBER = /^[+-]?\d+(?:[.,]\d+)?$/;
  function csvSafeText(v) {
    if (typeof v === 'number') return String(v);
    var s = String(v == null ? '' : v);
    return CSV_DANGER.test(s) && !CSV_NUMBER.test(s.trim()) ? "'" + s : s;
  }
  function csvCell(v) { return '"' + csvSafeText(v).replace(/"/g, '""') + '"'; }

  return { adminDisplayName: adminDisplayName, csvSafeText: csvSafeText, csvCell: csvCell, TYPES: TYPES, MAX_QTY: MAX_QTY, toQty: toQty, parseInput: parseInput, canUse: canUse, compute: compute, movementDoc: movementDoc, maxQty: maxQty, isLow: isLow,
           needQty: needQty, REASONS: REASONS, reasonText: reasonText, orderNumber: orderNumber, receiptMovementId: receiptMovementId,
           orderLines: orderLines, receivedByProduct: receivedByProduct, remainingByProduct: remainingByProduct, nextReceiptNo: nextReceiptNo };
});
