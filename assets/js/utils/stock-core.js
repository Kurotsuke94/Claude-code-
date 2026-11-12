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

  return { TYPES: TYPES, MAX_QTY: MAX_QTY, toQty: toQty, parseInput: parseInput, canUse: canUse, compute: compute, movementDoc: movementDoc, maxQty: maxQty, isLow: isLow };
});
