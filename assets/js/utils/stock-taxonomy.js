// ════════════════════════════════════════════════════════════════════════
// STOCK — FAMILLES ET ZONES : logique PURE (aucun accès DOM/Firestore).
// Partagée par l'interface (orders.js), la couche données (db.js) et les
// tests Node (tests/stock_taxonomy_test.js). UMD : window.MX.StockTaxonomy
// ou module.exports.
//
// Référentiels (identifiants STABLES, jamais réutilisés) :
//   • stock_families/{id} { name, color, icon, order, active }
//   • stock_zones/{id}    { name, description, order, active, system }
// Article (products) : familyId (facultatif → « Non classé ») et zoneId
// (zone principale, obligatoire ; zone système « À définir » par défaut).
// Les libellés category / location restent écrits sur l'article (copie du
// nom) : historique, bons de commande, PDF, export, recherche et anciens
// états des lieux continuent de fonctionner sans changement.
// Aucune fonction de ce module ne produit d'écriture de quantité.
// ════════════════════════════════════════════════════════════════════════
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') { window.MX = window.MX || {}; window.MX.StockTaxonomy = api; }
})(this, function () {
  var ZONE_UNDEF_ID = 'zone-a-definir';
  var ZONE_UNDEF_NAME = 'À définir';
  var NONE_LABEL = 'Non classé';
  var ALL_LOCATIONS = 'Tous les produits';   // = functions/stock-check.js
  var NAME_MAX = 60;
  // Anciens libellés (legacyCategory / legacyLocation) : conservés TELS
  // QUELS (ni nettoyés ni raccourcis à NAME_MAX) ; plafond = règles.
  var LEGACY_MAX = 500;
  // Inventaires dont le périmètre ne doit pas bouger (règles stock_checks,
  // fonction commitStockCheck).
  var ACTIVE_CHECK_STATUSES = ['in_progress', 'committing'];
  var DESC_MAX = 200;
  // Identifiant compatible avec firestore.rules (docIdOk) ET la fonction
  // serveur (ID_RE : ni point ni deux-points).
  var ID_RE = /^[A-Za-z0-9_-]{1,120}$/;
  var COLOR_RE = /^#[0-9A-Fa-f]{6}$/;
  var ICON_RE = /^[a-z0-9-]{1,40}$/;
  // Seuls champs d'article qu'une opération de classement peut écrire.
  var PRODUCT_TAX_FIELDS = ['familyId', 'category', 'legacyCategory', 'zoneId', 'location', 'legacyLocation'];

  var COLORS = ['#F59E0B', '#3B82F6', '#EF4444', '#06B6D4', '#64748B', '#A855F7', '#22C55E', '#EAB308', '#94A3B8', '#EC4899', '#14B8A6', '#F97316'];
  var ICONS = ['bolt', 'plug', 'lightbulb', 'faucet-drip', 'fire', 'temperature-half', 'fan', 'snowflake', 'wind', 'screwdriver',
               'screwdriver-wrench', 'wrench', 'toolbox', 'hammer', 'box-open', 'cubes', 'spray-can', 'broom', 'filter', 'oil-can',
               'helmet-safety', 'shield-halved', 'gear', 'tag'];

  var DEFAULT_FAMILIES = [
    { id: 'fam-electricite',               name: 'Électricité',                 color: '#F59E0B', icon: 'bolt' },
    { id: 'fam-plomberie',                 name: 'Plomberie',                   color: '#3B82F6', icon: 'faucet-drip' },
    { id: 'fam-chauffage',                 name: 'Chauffage',                   color: '#EF4444', icon: 'fire' },
    { id: 'fam-climatisation-ventilation', name: 'Climatisation / Ventilation', color: '#06B6D4', icon: 'fan' },
    { id: 'fam-quincaillerie',             name: 'Quincaillerie',               color: '#64748B', icon: 'screwdriver' },
    { id: 'fam-outillage',                 name: 'Outillage',                   color: '#A855F7', icon: 'toolbox' },
    { id: 'fam-consommables',              name: 'Consommables',                color: '#22C55E', icon: 'box-open' },
    { id: 'fam-epi',                       name: 'EPI',                         color: '#EAB308', icon: 'helmet-safety' },
    { id: 'fam-autre',                     name: 'Autre',                       color: '#94A3B8', icon: 'tag' },
  ];
  // Suggestions de l'assistant pour les anciennes catégories (clé normalisée
  // → famille par défaut). Ce ne sont que des propositions : l'aperçu permet
  // de choisir une autre famille avant toute écriture.
  var LEGACY_CATEGORY_MAP = {
    'eclairage': 'fam-electricite', 'electrique': 'fam-electricite', 'electricite': 'fam-electricite',
    'plomberie': 'fam-plomberie', 'sanitaire': 'fam-plomberie',
    'chauffage': 'fam-chauffage',
    'climatisation': 'fam-climatisation-ventilation', 'ventilation': 'fam-climatisation-ventilation', 'cvc': 'fam-climatisation-ventilation',
    'climatisation ventilation': 'fam-climatisation-ventilation', 'filtration': 'fam-climatisation-ventilation', 'filtres': 'fam-climatisation-ventilation',
    'quincaillerie': 'fam-quincaillerie', 'mecanique': 'fam-quincaillerie', 'visserie': 'fam-quincaillerie',
    'outillage': 'fam-outillage', 'outils': 'fam-outillage',
    'consommables': 'fam-consommables', 'consommable': 'fam-consommables', 'lubrifiants': 'fam-consommables', 'entretien': 'fam-consommables',
    'epi': 'fam-epi', 'protection': 'fam-epi',
    'autre': 'fam-autre', 'autres': 'fam-autre', 'divers': 'fam-autre',
  };

  // ── Normalisation ──────────────────────────────────────────────────────
  // Clé de comparaison : sans accents, minuscules, ponctuation et espaces
  // réduits (« Armoire  A3 », « armoire a3 » et « ARMOIRE-A3 » → même clé).
  function normKey(s) {
    return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }
  // Ancien libellé conservé à l'identique ('' si vide ou blanc).
  function legacyLabel(s) { var t = String(s == null ? '' : s); return t.trim() ? t.slice(0, LEGACY_MAX) : ''; }
  function cleanName(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, NAME_MAX); }
  function slug(s) { return (normKey(s).replace(/ /g, '-').slice(0, 48).replace(/-+$/, '')) || 'x'; }

  // Identifiant stable et lisible : <préfixe>-<nom>, suffixé -2, -3… s'il
  // est déjà pris (référentiels existants + créations du même plan).
  function newId(prefix, name, taken) {
    var has = function (id) {
      if (!taken) return false;
      if (typeof taken.has === 'function') return taken.has(id);
      if (Array.isArray(taken)) return taken.indexOf(id) >= 0;
      return Object.prototype.hasOwnProperty.call(taken, id);
    };
    var base = prefix + '-' + slug(name), id = base, i = 2;
    while (has(id)) { id = base + '-' + i; i++; }
    return id;
  }
  function idOk(id) { return typeof id === 'string' && ID_RE.test(id); }

  function indexById(list) {
    var m = {};
    (list || []).forEach(function (r) { if (r && r.id) m[r.id] = r; });
    return m;
  }
  function isActive(r) { return !!r && r.active !== false; }
  function sortRefs(list) {
    return (list || []).slice().sort(function (a, b) {
      var oa = typeof a.order === 'number' ? a.order : 1e9, ob = typeof b.order === 'number' ? b.order : 1e9;
      if (oa !== ob) return oa - ob;
      return String(a.name || '').localeCompare(String(b.name || ''), 'fr');
    });
  }
  function activeRefs(list) { return sortRefs((list || []).filter(isActive)); }
  function nextOrder(list) {
    var max = 0;
    (list || []).forEach(function (r) { if (typeof r.order === 'number' && r.order > max) max = r.order; });
    return max + 10;
  }

  // Nom proposé pour une famille / zone : '' si valide, sinon le message.
  // Doublon = même clé normalisée qu'une autre fiche (même archivée).
  function validateName(name, list, exceptId, kind) {
    var n = cleanName(name);
    var what = kind === 'zone' ? 'zone' : 'famille';
    if (!n) return 'Le nom est obligatoire.';
    if (String(name).trim().length > NAME_MAX) return 'Nom trop long (' + NAME_MAX + ' caractères au plus).';
    if (kind !== 'zone' && normKey(n) === normKey(NONE_LABEL)) return '« ' + NONE_LABEL + ' » est réservé.';
    if (kind === 'zone' && normKey(n) === normKey(ALL_LOCATIONS)) return '« ' + ALL_LOCATIONS + ' » est réservé (inventaire de tout le stock).';
    var k = normKey(n);
    var dup = (list || []).find(function (r) { return r && r.id !== exceptId && normKey(r.name) === k; });
    if (dup) return 'Une ' + what + ' « ' + dup.name + ' » existe déjà' + (isActive(dup) ? '.' : ' (archivée : réactivez-la).');
    return '';
  }

  // Document de référentiel nettoyé (sans horodatages, ajoutés par db.js).
  function familyDoc(f) {
    var d = { name: cleanName(f.name), order: typeof f.order === 'number' ? Math.max(0, Math.min(100000, Math.round(f.order))) : 0, active: f.active !== false };
    if (f.color && COLOR_RE.test(f.color)) d.color = f.color;
    if (f.icon && ICON_RE.test(f.icon)) d.icon = f.icon;
    return d;
  }
  function zoneDoc(z, id) {
    var d = { name: cleanName(z.name), order: typeof z.order === 'number' ? Math.max(0, Math.min(100000, Math.round(z.order))) : 0, active: z.active !== false };
    var desc = String(z.description == null ? '' : z.description).replace(/\s+/g, ' ').trim().slice(0, DESC_MAX);
    if (desc) d.description = desc;
    if (id === ZONE_UNDEF_ID) { d.system = true; d.active = true; }
    return d;
  }
  function undefZone() { return { id: ZONE_UNDEF_ID, name: ZONE_UNDEF_NAME, order: 0, active: true, system: true }; }

  // ── Lecture d'un article ───────────────────────────────────────────────
  function familyOf(p, famMap) { return (p && p.familyId && famMap && famMap[p.familyId]) || null; }
  function familyKey(p, famMap) { var f = familyOf(p, famMap); return f ? f.id : ''; }
  function familyLabel(p, famMap) { var f = familyOf(p, famMap); return f ? String(f.name || '') : NONE_LABEL; }
  // Affichage / export : un ancien article pas encore classé garde sa
  // catégorie d'origine visible (« Mécanique (à classer) ») — jamais
  // remplacée par « Non classé » avant la migration (revue I7).
  var TO_CLASSIFY = ' (à classer)';
  function familyDisplay(p, famMap) {
    if (familyOf(p, famMap)) return familyLabel(p, famMap);
    var c = !(p && p.familyId) && p && String(p.category || '').trim();
    return c ? String(p.category).trim() + TO_CLASSIFY : NONE_LABEL;
  }
  // Anciens libellés pour l'export : sauvegardés, sinon libellé d'origine
  // d'un article pas encore classé.
  function legacyCategoryOf(p) { return String((p && (p.legacyCategory || (!p.familyId ? p.category : ''))) || ''); }
  function legacyLocationOf(p) { return String((p && (p.legacyLocation || (!p.zoneId ? p.location : ''))) || ''); }

  // Zone EFFECTIVE d'un article pour le périmètre d'un inventaire — MÊME
  // règle que functions/stock-check.js (inScope) :
  //   zoneId renseigné → cette zone ; sinon, sans emplacement → « À
  //   définir » ; sinon (ancien article non migré) → aucune (périmètre par
  //   libellé, comme avant).
  function effectiveZoneId(p) {
    if (p && typeof p.zoneId === 'string' && p.zoneId) return p.zoneId;
    return String((p && p.location) || '').trim() ? null : ZONE_UNDEF_ID;
  }
  // Clé de regroupement (filtres, cartes d'inventaire) : l'identifiant de la
  // zone, ou « loc:<libellé> » pour un ancien article non migré.
  function zoneKey(p) {
    var z = effectiveZoneId(p);
    return z || ('loc:' + String(p.location));
  }
  function zoneLabel(p, zoneMap) {
    var z = p && p.zoneId && zoneMap ? zoneMap[p.zoneId] : null;
    if (z) return String(z.name || '');
    var l = String((p && p.location) || '').trim();
    return l || ZONE_UNDEF_NAME;
  }
  function isMigrated(p) { return !!(p && typeof p.zoneId === 'string' && p.zoneId); }

  // Périmètre d'un état des lieux (stock_checks) : zoneId (nouveaux) ou
  // libellé location (anciens, et « Tous les produits »).
  function inCheckScope(check, p) {
    if (!check || !p) return false;
    if (check.location === ALL_LOCATIONS && !check.zoneId) return true;
    if (typeof check.zoneId === 'string' && check.zoneId) return effectiveZoneId(p) === check.zoneId;
    return String(p.location || '') === String(check.location || '');
  }

  // ── Assistant de migration ─────────────────────────────────────────────
  // analyze : regroupe les anciennes valeurs texte (catégorie, emplacement)
  // des articles pas encore classés, variantes d'écriture fusionnées par clé
  // normalisée, avec une proposition par groupe.
  function _groups(products, field, skip) {
    var g = {}, order = [];
    (products || []).forEach(function (p) {
      if (!p || !p.id || skip(p)) return;
      var raw = String(p[field] == null ? '' : p[field]);
      var key = normKey(raw);
      if (!g[key]) { g[key] = { key: key, variants: {}, productIds: [] }; order.push(key); }
      var label = cleanName(raw);
      g[key].variants[label] = (g[key].variants[label] || 0) + 1;
      g[key].productIds.push(p.id);
    });
    return order.map(function (k) {
      var x = g[k], best = '', n = -1;
      // Variante la plus fréquente ; à égalité, la première rencontrée.
      Object.keys(x.variants).forEach(function (v) { if (x.variants[v] > n) { best = v; n = x.variants[v]; } });
      x.label = best;
      x.count = x.productIds.length;
      x.variantList = Object.keys(x.variants).sort();
      return x;
    }).sort(function (a, b) { return b.count - a.count || a.label.localeCompare(b.label, 'fr'); });
  }
  function _byKey(list) {
    var m = {};
    sortRefs(list || []).forEach(function (r) { var k = normKey(r.name); if (k && (!m[k] || (!isActive(m[k]) && isActive(r)))) m[k] = r; });
    return m;
  }
  // Proposition vers une fiche existante ; archivée → réactivation
  // EXPLICITE (affichée dans les choix et dans l'aperçu).
  function _sugg(r) { return isActive(r) ? { action: 'existing', id: r.id } : { action: 'existing', id: r.id, reactivate: true }; }
  function analyze(products, families, zones) {
    var famMap = indexById(families), zoneMap = indexById(zones);
    var famByKey = _byKey(families), zoneByKey = _byKey(zones);
    var defaultsById = indexById(DEFAULT_FAMILIES);
    var famGroups = _groups(products, 'category', function (p) { return !!familyOf(p, famMap); });
    famGroups.forEach(function (g) {
      if (!g.key) { g.suggestion = { action: 'none' }; return; }
      var ex = famByKey[g.key];
      if (ex) { g.suggestion = _sugg(ex); return; }
      var defId = LEGACY_CATEGORY_MAP[g.key];
      if (defId && famMap[defId]) { g.suggestion = _sugg(famMap[defId]); return; }
      if (defId && defaultsById[defId]) { g.suggestion = { action: 'existing', id: defId }; return; }
      g.suggestion = { action: 'create', name: g.label };
    });
    var zoneGroups = _groups(products, 'location', function (p) { return isMigrated(p); });
    zoneGroups.forEach(function (g) {
      if (!g.key) { g.suggestion = { action: 'existing', id: ZONE_UNDEF_ID }; return; }
      var ex = zoneByKey[g.key];
      g.suggestion = ex ? _sugg(ex) : { action: 'create', name: g.label };
    });
    var missingDefaults = DEFAULT_FAMILIES.filter(function (d) { return !famMap[d.id] && !famByKey[normKey(d.name)]; });
    return {
      families: famGroups, zones: zoneGroups,
      missingDefaultFamilies: missingDefaults.map(function (d) { return d.id; }),
      needUndefZone: !zoneMap[ZONE_UNDEF_ID],
      counts: {
        products: (products || []).length,
        toClassify: famGroups.reduce(function (s, g) { return s + (g.key ? g.count : 0); }, 0),
        unclassified: famGroups.reduce(function (s, g) { return s + (g.key ? 0 : g.count); }, 0),
        toLocate: zoneGroups.reduce(function (s, g) { return s + g.count; }, 0),
      },
    };
  }
  function defaultChoices(analysis) {
    var c = { seedDefaults: true, families: {}, zones: {} };
    (analysis.families || []).forEach(function (g) { c.families[g.key] = Object.assign({}, g.suggestion); });
    (analysis.zones || []).forEach(function (g) { c.zones[g.key] = Object.assign({}, g.suggestion); });
    return c;
  }

  // buildPlan : plan d'écritures COMPLET, affiché dans l'aperçu avant toute
  // validation. Ne touche que les articles pas encore classés (relancer
  // l'assistant après une interruption ne refait rien deux fois), n'écrit
  // que les champs PRODUCT_TAX_FIELDS (jamais une quantité) et conserve
  // l'ancien libellé dans legacyCategory / legacyLocation.
  function buildPlan(analysis, choices, families, zones, products) {
    var errors = [];
    var famAll = (families || []).slice(), zoneAll = (zones || []).slice();
    var taken = {};
    famAll.concat(zoneAll).forEach(function (r) { taken[r.id] = 1; });
    var createFamilies = [], createZones = [], reactivate = [], reactSeen = {};
    var famMap = indexById(famAll), zoneMap = indexById(zoneAll);
    // Fiche archivée choisie (ou retrouvée par son nom) : réactivée par le
    // plan, jamais utilisée en silence.
    function useRef(kind, r) {
      if (r && !isActive(r) && !reactSeen[kind + ':' + r.id]) { reactSeen[kind + ':' + r.id] = 1; reactivate.push({ kind: kind, id: r.id, name: String(r.name || '') }); }
      return r;
    }
    var famOrder = nextOrder(famAll), zoneOrder = nextOrder(zoneAll);

    if (choices && choices.seedDefaults) {
      (analysis.missingDefaultFamilies || []).forEach(function (id) {
        var d = DEFAULT_FAMILIES.find(function (x) { return x.id === id; });
        if (!d || famMap[id]) return;
        var f = Object.assign({ id: d.id }, familyDoc(Object.assign({}, d, { order: famOrder })));
        famOrder += 10; createFamilies.push(f); famAll.push(f); famMap[f.id] = f; taken[f.id] = 1;
      });
    }
    if (!zoneMap[ZONE_UNDEF_ID]) {
      var u = undefZone(); createZones.push(u); zoneAll.push(u); zoneMap[u.id] = u; taken[u.id] = 1;
    }
    // Même nom : la fiche active d'abord, sinon l'archivée.
    function _pref(list, k) {
      var same = list.filter(function (r) { return normKey(r.name) === k; });
      return same.find(isActive) || same[0] || null;
    }
    function ensureFamily(name) {
      var n = cleanName(name);
      if (!n) return null;
      var k = normKey(n);
      var ex = _pref(famAll, k);
      if (ex) return useRef('family', ex);
      var defMeta = DEFAULT_FAMILIES.find(function (d) { return normKey(d.name) === k; }) || {};
      var f = Object.assign({ id: newId('fam', n, taken) }, familyDoc({ name: n, order: famOrder, color: defMeta.color || COLORS[createFamilies.length % COLORS.length], icon: defMeta.icon || 'tag' }));
      famOrder += 10; createFamilies.push(f); famAll.push(f); famMap[f.id] = f; taken[f.id] = 1;
      return f;
    }
    function ensureZone(name) {
      var n = cleanName(name);
      if (!n) return zoneMap[ZONE_UNDEF_ID];
      var k = normKey(n);
      var ex = _pref(zoneAll, k);
      if (ex) return useRef('zone', ex);
      var z = Object.assign({ id: newId('zone', n, taken) }, zoneDoc({ name: n, order: zoneOrder }));
      zoneOrder += 10; createZones.push(z); zoneAll.push(z); zoneMap[z.id] = z; taken[z.id] = 1;
      return z;
    }

    var updates = {}, order = [];
    var prodMap = indexById(products);
    function upd(pid) {
      if (!updates[pid]) { var p = prodMap[pid] || {}; updates[pid] = { id: pid, name: String(p.name || ''), set: {}, before: { category: String(p.category || ''), location: String(p.location || '') } }; order.push(pid); }
      return updates[pid];
    }
    var stats = { classified: 0, unclassified: 0, located: 0 };

    (analysis.families || []).forEach(function (g) {
      var ch = (choices && choices.families && choices.families[g.key]) || g.suggestion || { action: 'none' };
      var fam = null;
      if (ch.action === 'existing') {
        fam = famMap[ch.id] ? useRef('family', famMap[ch.id]) : null;
        if (!fam) {
          var d = DEFAULT_FAMILIES.find(function (x) { return x.id === ch.id; });
          fam = d ? ensureFamily(d.name) : null;
        }
        if (!fam) errors.push('Famille inconnue pour « ' + (g.label || NONE_LABEL) + ' ».');
      } else if (ch.action === 'create') {
        fam = ensureFamily(ch.name || g.label);
        if (!fam) errors.push('Nom de famille vide pour « ' + (g.label || NONE_LABEL) + ' ».');
      }
      if (!fam) { stats.unclassified += g.count; return; }
      g.productIds.forEach(function (pid) {
        var p = prodMap[pid]; if (!p) return;
        var u = upd(pid);
        u.set.familyId = fam.id;
        u.set.category = fam.name;
        var old = legacyLabel(p.category);
        if (old && !p.legacyCategory) u.set.legacyCategory = old;
        stats.classified++;
      });
    });
    (analysis.zones || []).forEach(function (g) {
      var ch = (choices && choices.zones && choices.zones[g.key]) || g.suggestion;
      var zone = null;
      if (ch && ch.action === 'create') zone = ensureZone(ch.name || g.label);
      else if (ch && ch.action === 'existing') zone = zoneMap[ch.id] ? useRef('zone', zoneMap[ch.id]) : null;
      if (!zone) { errors.push('Zone inconnue pour « ' + (g.label || ZONE_UNDEF_NAME) + ' ».'); return; }
      g.productIds.forEach(function (pid) {
        var p = prodMap[pid]; if (!p) return;
        var u = upd(pid);
        u.set.zoneId = zone.id;
        u.set.location = zone.name;
        var old = legacyLabel(p.location);
        if (old && !p.legacyLocation) u.set.legacyLocation = old;
        stats.located++;
      });
    });
    return {
      ok: errors.length === 0, errors: errors,
      createFamilies: createFamilies, createZones: createZones, reactivate: reactivate,
      updates: order.map(function (id) { return updates[id]; }),
      summary: { familiesCreated: createFamilies.length, zonesCreated: createZones.length, productsUpdated: order.length,
                 familiesReactivated: reactivate.filter(function (r) { return r.kind === 'family'; }).length,
                 zonesReactivated: reactivate.filter(function (r) { return r.kind === 'zone'; }).length,
                 classified: stats.classified, unclassified: stats.unclassified, located: stats.located },
    };
  }

  // ── Déplacement groupé ────────────────────────────────────────────────
  // target.familyId : identifiant de famille, '' = « Non classé », absent =
  // inchangé ; target.zoneId : zone (active) ou absent = inchangée.
  function bulkMoveUpdates(products, ids, target, famMap, zoneMap) {
    var t = target || {};
    var hasFam = Object.prototype.hasOwnProperty.call(t, 'familyId') && t.familyId !== undefined && t.familyId !== null;
    var hasZone = Object.prototype.hasOwnProperty.call(t, 'zoneId') && t.zoneId !== undefined && t.zoneId !== null;
    if (!hasFam && !hasZone) return { ok: false, error: 'Choisissez une famille ou une zone.', updates: [] };
    var fam = null, zone = null;
    if (hasFam && t.familyId !== '') {
      fam = famMap && famMap[t.familyId];
      if (!fam || !isActive(fam)) return { ok: false, error: 'Famille introuvable ou archivée.', updates: [] };
    }
    if (hasZone) {
      zone = zoneMap && zoneMap[t.zoneId];
      if (!zone || !isActive(zone)) return { ok: false, error: 'Zone introuvable ou archivée.', updates: [] };
    }
    var want = {}; (ids || []).forEach(function (id) { want[id] = 1; });
    var out = [];
    (products || []).forEach(function (p) {
      if (!p || !want[p.id]) return;
      var set = {};
      if (hasFam) {
        var fid = fam ? fam.id : '', fname = fam ? String(fam.name) : '';
        if ((p.familyId || '') !== fid || String(p.category || '') !== fname) {
          set.familyId = fid; set.category = fname;
          var oc = legacyLabel(p.category);
          if (oc && !p.familyId && !p.legacyCategory) set.legacyCategory = oc;
        }
      }
      if (hasZone) {
        if ((p.zoneId || '') !== zone.id || String(p.location || '') !== String(zone.name)) {
          set.zoneId = zone.id; set.location = String(zone.name);
          var ol = legacyLabel(p.location);
          if (ol && !p.zoneId && !p.legacyLocation) set.legacyLocation = ol;
        }
      }
      if (Object.keys(set).length) out.push({ id: p.id, set: set });
    });
    return { ok: true, error: '', updates: out };
  }

  // Renommage : copie du nouveau nom sur les articles rattachés (libellé
  // affiché par l'historique, les bons et l'export).
  function renameUpdates(products, kind, id, newName) {
    var idField = kind === 'zone' ? 'zoneId' : 'familyId', label = kind === 'zone' ? 'location' : 'category';
    var n = cleanName(newName), out = [];
    (products || []).forEach(function (p) {
      if (p && p[idField] === id && String(p[label] || '') !== n) { var s = {}; s[label] = n; out.push({ id: p.id, set: s }); }
    });
    return out;
  }
  // Inventaires en cours dont le PÉRIMÈTRE changerait si les mises à jour
  // [{ id, set }] étaient appliquées (article qui entre ou sort de la
  // zone / du libellé compté). Migration, renommage et déplacement sont
  // refusés tant qu'un tel inventaire n'est pas validé ou abandonné.
  // Retour : [{ check, productIds }] (vide = aucun conflit).
  function checkConflicts(checks, products, updates) {
    var act = (checks || []).filter(function (c) { return c && ACTIVE_CHECK_STATUSES.indexOf(c.status) >= 0; });
    if (!act.length || !(updates || []).length) return [];
    var pm = indexById(products), out = [];
    act.forEach(function (c) {
      var ids = [];
      updates.forEach(function (u) {
        var p = pm[u.id]; if (!p) return;
        var after = Object.assign({}, p, u.set || {});
        if (inCheckScope(c, p) !== inCheckScope(c, after)) ids.push(u.id);
      });
      if (ids.length) out.push({ check: c, productIds: ids });
    });
    return out;
  }
  function checkConflictMessage(conf) {
    if (!conf || !conf.length) return '';
    var names = conf.map(function (x) {
      var c = x.check || {};
      return '« ' + String(c.location || (c.zoneId || '')) + ' »' + (c.userName ? ' (' + c.userName + ')' : '');
    });
    var n = conf.reduce(function (s, x) { return s + x.productIds.length; }, 0);
    return 'Inventaire' + (conf.length > 1 ? 's' : '') + ' en cours : ' + names.join(', ') + '. ' + n + ' article' + (n > 1 ? 's' : '') +
      ' changerai' + (n > 1 ? 'ent' : 't') + ' de périmètre. Validez ou abandonnez ' + (conf.length > 1 ? 'ces inventaires' : 'cet inventaire') + ' avant de continuer.';
  }
  function countBy(products, kind) {
    var c = {};
    (products || []).forEach(function (p) {
      var k = kind === 'zone' ? (p && p.zoneId) : (p && p.familyId);
      if (k) c[k] = (c[k] || 0) + 1;
    });
    return c;
  }
  function chunk(arr, n) {
    var out = [], size = Math.max(1, n | 0);
    for (var i = 0; i < (arr || []).length; i += size) out.push(arr.slice(i, i + size));
    return out;
  }
  // Contenu du QR code d'une zone (identifiant stable : un renommage ne
  // rend jamais une étiquette imprimée inutilisable).
  function zoneQrText(zone) { return 'MX-ZONE:' + (zone && zone.id ? zone.id : ''); }
  // Texte lu sur un QR code → { zoneId } (nouvelles étiquettes, identifiant
  // connu) ou { location } (anciennes étiquettes « MX-ZONE:<nom> » ou texte).
  function parseZoneQr(raw, zones) {
    var text = String(raw == null ? '' : raw).replace(/^MX-ZONE:/i, '').trim();
    if (!text) return null;
    var zm = indexById(zones);
    if (zm[text]) return { zoneId: text };
    var k = normKey(text);
    var byName = (zones || []).find(function (z) { return isActive(z) && normKey(z.name) === k; });
    if (byName) return { zoneId: byName.id };
    return { location: text };
  }

  return {
    ZONE_UNDEF_ID: ZONE_UNDEF_ID, ZONE_UNDEF_NAME: ZONE_UNDEF_NAME, NONE_LABEL: NONE_LABEL, ALL_LOCATIONS: ALL_LOCATIONS,
    NAME_MAX: NAME_MAX, DESC_MAX: DESC_MAX, LEGACY_MAX: LEGACY_MAX, ACTIVE_CHECK_STATUSES: ACTIVE_CHECK_STATUSES, COLORS: COLORS, ICONS: ICONS, DEFAULT_FAMILIES: DEFAULT_FAMILIES,
    LEGACY_CATEGORY_MAP: LEGACY_CATEGORY_MAP, PRODUCT_TAX_FIELDS: PRODUCT_TAX_FIELDS, ID_RE: ID_RE,
    normKey: normKey, cleanName: cleanName, legacyLabel: legacyLabel, slug: slug, newId: newId, idOk: idOk, indexById: indexById, isActive: isActive,
    sortRefs: sortRefs, activeRefs: activeRefs, nextOrder: nextOrder, validateName: validateName,
    familyDoc: familyDoc, zoneDoc: zoneDoc, undefZone: undefZone,
    familyOf: familyOf, familyKey: familyKey, familyLabel: familyLabel, familyDisplay: familyDisplay, legacyCategoryOf: legacyCategoryOf, legacyLocationOf: legacyLocationOf,
    effectiveZoneId: effectiveZoneId, zoneKey: zoneKey, zoneLabel: zoneLabel, isMigrated: isMigrated, inCheckScope: inCheckScope,
    analyze: analyze, defaultChoices: defaultChoices, buildPlan: buildPlan,
    bulkMoveUpdates: bulkMoveUpdates, renameUpdates: renameUpdates, checkConflicts: checkConflicts, checkConflictMessage: checkConflictMessage, countBy: countBy, chunk: chunk,
    zoneQrText: zoneQrText, parseZoneQr: parseZoneQr,
  };
});
