(function () {
  // ══════════════════════════════════════════════════════════════════════
  // STOCK — refonte UX (orders.js). Une seule entrée « Stock » dans le menu
  // latéral ; 3 onglets (+ « Historique » pour les responsables) :
  //   • Stock      : liste, grands boutons ＋ Entrée / − Sortie, filtres ;
  //   • Inventaire : états des lieux (zones, scan QR, reprise) ;
  //   • Commandes  : bon de commande (lignes cochées = le bon), réception ;
  //   • Historique : mouvements de stock (responsables / administrateurs).
  // Les types de mouvement enregistrés (ajout / retrait / correction /
  // inventaire), les collections et les règles Firestore sont INCHANGÉS.
  // ══════════════════════════════════════════════════════════════════════

  // ── Onglet courant (piloté par MX.showOrdersTab et les onglets de page) ──
  let _tab = 'articles';

  // ── Bon de commande (onglet Commandes) ──
  // Lignes proposées = articles à commander (quantité unifiée needQty),
  // cochées par défaut ; _ordExcl = décochées ; _ordExtra = ajoutées à la
  // main ; _ordQty = quantités modifiées.
  let _ordExcl  = new Set();
  let _ordExtra = new Set();
  let _ordQty   = {};
  let _ordSupp  = '';        // filtre fournisseur ('' = tous)
  let _ordFam   = '';        // filtre famille ('' = toutes, '__none__' = Non classé)
  let _ordAddQ  = '';        // recherche « ajouter un article au bon »
  let _ordAddOpen = false;
  let _pdfSupp = '';
  let _pdfNote = '';
  let _pdfBusy = false;
  // Enregistrement d'un bon en échec / en attente : { id, data, state, msg }
  let _pendingSave = null;

  // ── État des lieux en cours (local) ──
  // { id, location, mode:'all'|'location', counts:{productId:string} }
  let _check = null;
  // Fiche article : un seul enregistrement à la fois (double appui = une
  // seule écriture).
  let _prodSaving = false;
  // Verrou local de validation (correctif P1) : un seul appel serveur par
  // validation, quels que soient les appuis répétés.
  let _validating = false;
  // Reprises en cours (par état des lieux) : un seul appel à la fois.
  const _resuming = {};
  let _checkErr = '';
  let _draftTimer = null;

  // ── Scanner QR (BarcodeDetector natif) ──
  let _scan = { active: false, stream: null, raf: null, detector: null, error: '' };

  // ══════════════════════════════════════════════════════════════════════
  // HELPERS
  // ══════════════════════════════════════════════════════════════════════
  function _SC() { return MX.StockCore; }
  function _qty(p)  { return _SC().toQty(p.qty); }
  function _min(p)  { return _SC().toQty(p.minQty); }
  // Maximum effectif — repli Maximum → Recommandé → 2 × Minimum (StockCore,
  // même règle que la fonction serveur des inventaires).
  function _maxQty(p) { return _SC().maxQty(p); }
  // Quantité à commander UNIFIÉE (liste, compteurs, bon PDF) : jamais négative.
  function _needMax(p, counted) { return _SC().needQty(p, counted); }
  function _controlled(p) { return p.lastCheckAt !== undefined && p.lastCheckAt !== null; }
  function _statusMax(p) {
    if (!_controlled(p)) return 'uncontrolled';
    var q = _qty(p), n = _needMax(p, q);
    if (n <= 0) return 'optimal';
    if (q <= _min(p)) return 'order';
    return 'watch';
  }
  var SM = {
    optimal:      { label: 'Stock optimal',   col: 'var(--green)',  dim: 'var(--green-dim)',  brd: 'var(--green-border)' },
    watch:        { label: 'À surveiller',    col: 'var(--orange)', dim: 'var(--orange-dim)', brd: 'var(--orange-border)' },
    order:        { label: 'À commander',     col: 'var(--red)',    dim: 'var(--red-dim)',    brd: 'var(--red-border)' },
    uncontrolled: { label: 'Non contrôlé',    col: 'var(--text3)',  dim: 'var(--bg4)',         brd: 'var(--border2)' },
  };

  function _getSuppliers() {
    var seen = new Set(), out = [];
    (MX.state.products || []).forEach(function (p) { if (p.supplier && !seen.has(p.supplier)) { seen.add(p.supplier); out.push(p.supplier); } });
    (MX.state.orders   || []).forEach(function (o) { if (o.supplier && !seen.has(o.supplier)) { seen.add(o.supplier); out.push(o.supplier); } });
    return out;
  }
  // ── Familles et Zones V1 (référentiels stock_families / stock_zones) ──
  // Zone d'un article = zoneId ; ancien article non migré = son libellé
  // location (clé « loc:<libellé> »), comme avant la V1.
  function _TX() { return MX.StockTaxonomy; }
  function _famMap()  { return _TX().indexById(MX.state.stockFamilies || []); }
  function _zoneMap() { return _TX().indexById(MX.state.stockZones || []); }
  // Zones actives (ordre défini), puis zones archivées / inconnues encore
  // utilisées, puis anciens emplacements non migrés.
  // { key, label, zone, legacy, products }
  // merge : anciens emplacements de même nom qu'une zone active réunis dans
  // cette zone (filtre de la liste) ; sans merge (inventaire), ils restent
  // séparés. ATTENTION : g.products d'un groupe « loc:X » ne contient que
  // les articles NON classés ; le PÉRIMÈTRE d'un inventaire « loc:X » (client
  // inCheckScope comme serveur inScope, inchangés pour ne pas déplacer les
  // anciens inventaires en cours) est « location === X », donc il comprend
  // aussi les articles déjà classés dans une zone nommée X. Pour un nombre
  // d'articles d'inventaire, utiliser _scopeInfo(key) (revue M2).
  function _zoneGroups(merge) {
    var TX = _TX(), zm = _zoneMap(), by = {}, out = [];
    var byName = {}; if (merge) TX.activeRefs(MX.state.stockZones || []).forEach(function (z) { byName[TX.normKey(z.name)] = z.id; });
    (MX.state.products || []).forEach(function (p) { var k = TX.zoneKey(p); if (merge && k.indexOf('loc:') === 0 && byName[TX.normKey(p.location)]) k = byName[TX.normKey(p.location)]; (by[k] = by[k] || []).push(p); });
    TX.activeRefs(MX.state.stockZones || []).forEach(function (z) { out.push({ key: z.id, label: z.name, zone: z, legacy: false, products: by[z.id] || [] }); delete by[z.id]; });
    var rest = Object.keys(by), legacy = [];
    rest.forEach(function (k) {
      if (k.indexOf('loc:') === 0) { legacy.push({ key: k, label: k.slice(4), zone: null, legacy: true, products: by[k] }); return; }
      var z = zm[k];
      out.push({ key: k, label: z ? z.name + ' (archivée)' : (k === TX.ZONE_UNDEF_ID ? TX.ZONE_UNDEF_NAME : (by[k][0].location || k)), zone: z || null, legacy: false, products: by[k] });
    });
    legacy.sort(function (a, b) { return a.label.localeCompare(b.label, 'fr'); });
    return out.concat(legacy);
  }
  function _zoneGroup(key, merge) { return _zoneGroups(merge).find(function (g) { return g.key === key; }) || null; }
  // Familles actives (et archivées encore utilisées), puis « Non classé ».
  function _famGroups() {
    var TX = _TX(), fm = _famMap(), by = {}, out = [];
    (MX.state.products || []).forEach(function (p) { var k = TX.familyKey(p, fm) || '__none__'; (by[k] = by[k] || []).push(p); });
    TX.sortRefs(MX.state.stockFamilies || []).forEach(function (f) {
      if (TX.isActive(f) || by[f.id]) out.push({ key: f.id, label: f.name + (TX.isActive(f) ? '' : ' (archivée)'), fam: f, products: by[f.id] || [] });
    });
    out.push({ key: '__none__', label: TX.NONE_LABEL, fam: null, products: by.__none__ || [] });
    return out;
  }
  function _famDot(f) { return '<span class="stx-dot" style="background:' + MX.esc((f && f.color) || 'var(--text3)') + '"></span>'; }
  // Périmètre RÉEL d'un inventaire démarré depuis une clé de carte :
  // { total, classified } (classified = articles déjà rangés dans une zone,
  // inclus par le périmètre par libellé d'un ancien emplacement).
  function _scopeInfo(key) {
    var list = _productsInCheck(_checkScopeOf(key));
    return { total: list.length, classified: list.filter(function (p) { return _TX().isMigrated(p); }).length };
  }
  function _productsInCheck(chk) { return (MX.state.products || []).filter(function (p) { return _TX().inCheckScope(chk, p); }); }
  function _hasTaxUI() { return !!(MX.Pages && MX.Pages.StockTax); }
  function _prodById(id) { return (MX.state.products || []).find(function (x) { return x.id === id; }) || null; }

  // Attribution utilisateur — même logique que _author() dans consommations.js.
  // MX.state.adminUser est déjà garanti non-anonyme (voir auth.js), donc une
  // session anonyme (bootstrap PIN) n'est jamais confondue avec un Admin ici.
  function _stkUser() {
    var cu = MX.state.currentUser, ad = MX.state.adminUser;
    if (cu) return { userId: cu.id || null, userName: cu.name || 'Utilisateur' };
    if (ad) return { userId: ad.uid || null, userName: _SC().adminDisplayName(ad) };   // jamais d'adresse e-mail
    return { userId: null, userName: 'Anonyme' };
  }

  function _fmtDate(ts) {
    if (!ts) return '—';
    var d;
    if (ts && ts.toDate) d = ts.toDate();
    else if (ts && ts.seconds) d = new Date(ts.seconds * 1000);
    else d = new Date(ts);
    if (isNaN(d)) return '—';
    return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' });
  }
  function _fmtDateTime(ts) {
    if (!ts) return '—';
    var d;
    if (ts && ts.toDate) d = ts.toDate();
    else if (ts && ts.seconds) d = new Date(ts.seconds * 1000);
    else d = new Date(ts);
    if (isNaN(d)) return '—';
    return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) + ' à ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  }

  function _weekLabel() { return (window.MX && MX.mkWeekLabel) ? MX.mkWeekLabel() : ''; }
  function _myInProgressCheck() {
    var list = MX.state.stockChecks || [];
    var found = null;
    list.forEach(function (c) {
      if (c.status === 'in_progress' && (!found || (c.createdAt && found.createdAt && c.createdAt.seconds > found.createdAt.seconds))) found = c;
    });
    return found;
  }

  // ── Bons de commande ouverts (non reçus) contenant un article : remplace
  // l'ancien statut individuel par article (menu ⋮, D5). Limite : seuls les
  // 50 derniers bons sont écoutés (db.js:listenOrders).
  function _openOrderFor(pid) {
    var list = MX.state.orders || [];
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (!o || o.status === 'received') continue;
      if ((o.items || []).some(function (it) { return it && it.id === pid; })) return o;
    }
    return null;
  }

  // ══════════════════════════════════════════════════════════════════════
  // RENDER — routeur principal
  // ══════════════════════════════════════════════════════════════════════
  // Les anciens identifiants d'onglet (menu, Accueil, menu mobile, liens
  // existants, tests) restent acceptés et sont ramenés à la vue
  // correspondante. L'ancienne vue « Gérer » est supprimée : ses écrans
  // (fiches, emplacements, fournisseurs, paramètres) ramènent à « Stock »
  // (fiche article, filtres) ; « Mouvements » → « Historique ».
  var _VIEW_OF = {
    overview: 'articles', articles: 'articles',
    products: 'articles', locations: 'articles', suppliers: 'articles', settings: 'articles', gerer: 'articles',
    check: 'inventaire', scan: 'inventaire', manual: 'inventaire', history: 'inventaire', inventaire: 'inventaire',
    toorder: 'commandes', commandes: 'commandes',
    movements: 'historique', historique: 'historique',
  };
  var _artFilter = 'all';   // all | low | toorder | unctrl
  var _artLoc    = '';      // zone sélectionnée : clé StockTaxonomy.zoneKey ('' = toutes)
  var _artFam    = '';      // famille sélectionnée ('' = toutes, '__none__' = Non classé)
  var _artGroup  = (function () { try { return localStorage.getItem('mx_stk_group') === '1'; } catch (e) { return false; } })();
  var _selMode   = false;   // sélection multiple (déplacement groupé, responsables)
  var _sel       = new Set();
  var _artSearch = '';
  var _movs = null, _movsErr = '';
  var _mv = null;           // mouvement en cours de saisie
  var _pickType = 'ajout', _pickQ = '';
  var _recent = [];         // articles utilisés pendant la session (sélecteur)
  var _rcv = null;          // réception en cours de saisie (fenêtre)

  function _isResp() { return !!(MX.Auth && MX.Auth.canSeeAll && MX.Auth.canSeeAll()); }
  function _view() {
    var v = _VIEW_OF[_tab] || 'articles';
    // D4 : historique des mouvements affiché aux seuls responsables /
    // administrateurs. Restriction d'INTERFACE : les règles Firestore
    // (stock_movements : allow read: if isAppUser()) autorisent toujours la
    // lecture aux autres utilisateurs de l'application.
    if (v === 'historique' && !_isResp()) v = 'articles';
    return v;
  }

  function render() {
    if (window._ordStartTab) { _goTabNoRender(window._ordStartTab); window._ordStartTab = null; }
    var el = document.getElementById('main-content');
    if (!el) return;
    if (_tab !== 'scan' && _scan.active) _scanStop();
    // Conserve le focus/curseur d'un champ de recherche à travers le re-rendu
    // (sinon le clavier mobile se ferme à chaque lettre).
    var ae = document.activeElement, focusId = ae && ae.id && el.contains(ae) ? ae.id : null;
    var selStart = focusId && typeof ae.selectionStart === 'number' ? ae.selectionStart : null;

    var v = _view();
    var h = '<div class="stk2">';
    h += _renderHeader2(v);
    switch (v) {
      case 'inventaire': h += _renderInventaire(); break;
      case 'commandes':  h += _renderCommandes(); break;
      case 'historique': h += _renderMovementsTab(); break;
      default:           h += _renderArticles();
    }
    h += '</div>';
    el.innerHTML = h;
    _wireCheckInputs();
    if (focusId) {
      var f = document.getElementById(focusId);
      if (f) { f.focus(); if (selStart !== null) { try { f.setSelectionRange(selStart, selStart); } catch (e) {} } }
    }
  }

  function _renderHeader2(v) {
    var prods = MX.state.products || [];
    var SC = _SC();
    var nLow = prods.filter(function (p) { return SC.isLow(p); }).length;
    var nOrd = prods.filter(function (p) { return _needMax(p) > 0; }).length;
    var h = '<div class="stk2-hdr">';
    h += '<div class="stk2-hdr-txt"><div class="pg-eye">STOCK</div><div class="stk2-title">Stock</div>';
    h += '<div class="stk2-sub">' + prods.length + ' article' + (prods.length > 1 ? 's' : '') + ' · <span class="stk2-sub-low">' + nLow + ' en stock faible</span> · ' + nOrd + ' à commander</div></div>';
    if (_isResp() && _hasTaxUI()) h += '<button class="stk-btn stk-btn-ghost stx-hdr-btn" onclick="MX.Pages.StockTax.open()" aria-label="Familles et zones"><i class="fas fa-tags"></i><span>Familles et zones</span></button>';
    h += '</div>';
    // Familles et Zones V1 : articles pas encore rattachés à une zone
    // enregistrée → assistant de migration (responsables, aperçu obligatoire).
    if (_isResp() && _hasTaxUI() && v === 'articles') {
      var nPend = prods.filter(function (p) { return !_TX().isMigrated(p); }).length;
      if (nPend) h += '<div class="stx-banner"><i class="fas fa-wand-magic-sparkles"></i><span><b>' + nPend + '</b> article' + (nPend > 1 ? 's' : '') + ' à classer par famille et zone.</span><button class="stk-btn stk-btn-primary" onclick="MX.Pages.StockTax.migrate()">Assistant</button></div>';
    }
    var tabs = [
      { id: 'articles',   l: 'Stock',      i: 'fa-boxes-stacked' },
      { id: 'inventaire', l: 'Inventaire', i: 'fa-clipboard-check' },
      { id: 'commandes',  l: 'Commandes',  i: 'fa-cart-shopping', n: nOrd },
    ];
    if (_isResp()) tabs.push({ id: 'historique', l: 'Historique', i: 'fa-clock-rotate-left' });
    h += '<nav class="stk2-nav" role="tablist">';
    tabs.forEach(function (t) {
      var on = v === t.id;
      h += '<button class="stk2-nav-btn' + (on ? ' on' : '') + '" role="tab" aria-selected="' + on + '" data-view="' + MX.esc(t.id) + '" onclick="MX.Pages.Orders._goTab(\'' + t.id + '\')">';
      h += '<i class="fas ' + t.i + '"></i><span>' + t.l + '</span>' + (t.n ? '<b class="stk2-nav-cnt">' + t.n + '</b>' : '') + '</button>';
    });
    h += '</nav>';
    return h;
  }

  // ══════════════════════════════════════════════════════════════════════
  // VUE : Stock — Entrée / Sortie, recherche, filtres, lignes compactes + / −
  // ══════════════════════════════════════════════════════════════════════
  function _artList() {
    var q = (_artSearch || '').trim().toLowerCase();
    var SC = _SC(), TX = _TX(), fm = _famMap(), zm = _zoneMap();
    var inZone = null;
    if (_artLoc && _artLoc.indexOf('loc:') !== 0) { var zg = _zoneGroup(_artLoc, true); if (zg) { inZone = {}; zg.products.forEach(function (x) { inZone[x.id] = 1; }); } }
    return (MX.state.products || []).filter(function (p) {
      if (_artLoc && TX.zoneKey(p) !== _artLoc && !(inZone && inZone[p.id])) return false;
      if (_artFam && (TX.familyKey(p, fm) || '__none__') !== _artFam) return false;
      if (_artFilter === 'low' && !SC.isLow(p)) return false;
      if (_artFilter === 'toorder' && !(_needMax(p) > 0)) return false;
      if (_artFilter === 'unctrl' && _controlled(p)) return false;
      if (q) {
        var hay = [p.name, p.ref, p.location, p.category, p.supplier, TX.zoneLabel(p, zm), TX.familyOf(p, fm) ? TX.familyLabel(p, fm) : ''].map(function (x) { return String(x || '').toLowerCase(); }).join(' ');
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    }).sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || ''), 'fr'); });
  }

  function _artTone(p) {
    var SC = _SC();
    if (SC.toQty(p.qty) <= 0 || SC.isLow(p)) return 'low';
    if (_needMax(p) > 0) return 'warn';
    return 'ok';
  }

  function _renderArticles() {
    var esc = MX.esc, SC = _SC();
    var prods = MX.state.products || [];
    var resp = _isResp();
    if (!resp && _selMode) { _selMode = false; _sel.clear(); }
    if (_selMode) _pruneSel();
    // Actions principales immédiatement visibles, couleurs distinctes.
    var h = '<div class="stk2-io">';
    h += '<button class="stk2-io-btn stk2-io-btn--in" data-io="ajout" onclick="MX.Pages.Orders._openPicker(\'ajout\')"><i class="fas fa-plus"></i><span>Entrée</span></button>';
    h += '<button class="stk2-io-btn stk2-io-btn--out" data-io="retrait" onclick="MX.Pages.Orders._openPicker(\'retrait\')"><i class="fas fa-minus"></i><span>Sortie</span></button>';
    h += '</div>';
    h += '<div class="stk2-search"><i class="fas fa-magnifying-glass"></i>';
    h += '<input id="stk2-q" type="search" enterkeyhint="search" autocomplete="off" placeholder="Rechercher un article, une référence, une zone, une famille…" value="' + esc(_artSearch) + '" oninput="MX.Pages.Orders._onArtSearch(this.value)" aria-label="Rechercher un article">';
    if (_artSearch) h += '<button class="stk2-search-x" aria-label="Effacer la recherche" onclick="MX.Pages.Orders._onArtSearch(\'\');MX.Pages.Orders._rerender()"><i class="fas fa-xmark"></i></button>';
    h += '</div>';

    function chip(key, label, n, tone) {
      var on = _artFilter === key;
      return '<button class="stk2-chip' + (on ? ' on' : '') + (tone ? ' stk2-chip--' + tone : '') + '" data-filter="' + key + '" onclick="MX.Pages.Orders._setArtFilter(' + MX.jsArg(key) + ')">' + label + ' <b>' + n + '</b></button>';
    }
    // Une seule rangée : états + zone + famille (listes ouvertes à la
    // demande, au lieu d'une puce par valeur).
    h += '<div class="stk2-chips">';
    h += chip('all', 'Tous', prods.length);
    h += chip('low', 'Stock faible', prods.filter(function (p) { return SC.isLow(p); }).length, 'low');
    h += chip('toorder', 'À commander', prods.filter(function (p) { return _needMax(p) > 0; }).length, 'warn');
    var nU = prods.filter(function (p) { return !_controlled(p); }).length;
    if (nU) h += chip('unctrl', 'Non contrôlés', nU);
    if (prods.length) {
      if (_artLoc) {
        var zg = _zoneGroup(_artLoc), zl = zg ? zg.label : _artLoc.replace(/^loc:/, '');
        h += '<button class="stk2-chip stk2-chip--loc on" data-zone-filter="' + esc(_artLoc) + '" onclick="MX.Pages.Orders._setArtLoc(\'\')" aria-label="Retirer le filtre de zone ' + esc(zl) + '"><i class="fas fa-location-dot"></i> ' + esc(zl) + ' <i class="fas fa-xmark"></i></button>';
      } else {
        h += '<button class="stk2-chip stk2-chip--locpick" onclick="MX.Pages.Orders._openLocPicker()"><i class="fas fa-location-dot"></i> Zone <i class="fas fa-chevron-down"></i></button>';
      }
      if (_artFam) {
        var fg = _famGroups().find(function (g) { return g.key === _artFam; });
        var fl = fg ? fg.label : _TX().NONE_LABEL;
        h += '<button class="stk2-chip stk2-chip--loc on" data-fam-filter="' + esc(_artFam) + '" onclick="MX.Pages.Orders._setArtFam(\'\')" aria-label="Retirer le filtre de famille ' + esc(fl) + '">' + (fg && fg.fam ? _famDot(fg.fam) : '<i class="fas fa-tags"></i>') + ' ' + esc(fl) + ' <i class="fas fa-xmark"></i></button>';
      } else {
        h += '<button class="stk2-chip stk2-chip--locpick" onclick="MX.Pages.Orders._openFamPicker()"><i class="fas fa-tags"></i> Famille <i class="fas fa-chevron-down"></i></button>';
      }
      h += '<button class="stk2-chip' + (_artGroup ? ' on' : '') + '" aria-pressed="' + _artGroup + '" onclick="MX.Pages.Orders._toggleGroup()"><i class="fas fa-layer-group"></i> Par famille</button>';
      if (resp && _hasTaxUI()) h += '<button class="stk2-chip' + (_selMode ? ' on' : '') + '" aria-pressed="' + _selMode + '" onclick="MX.Pages.Orders._toggleSelMode()"><i class="fas fa-list-check"></i> Sélectionner</button>';
    }
    h += '</div>';
    h += '<div id="stk2-list" class="stk2-list">' + _renderArtRows() + '</div>';
    if (_selMode) h += '<div class="stx-selspace" aria-hidden="true"></div><div id="stx-selbar" class="stx-selbar" role="toolbar" aria-label="Sélection">' + _selBarHtml() + '</div>';
    else if (resp) h += '<button class="stk2-fab" onclick="MX.Pages.Orders._openProdModal(null)" aria-label="Ajouter un article"><i class="fas fa-plus"></i></button>';
    return h;
  }

  function _rowHtml(p, fm, zm) {
    var esc = MX.esc, SC = _SC(), TX = _TX();
    var q = SC.toQty(p.qty), tone = _artTone(p), id = esc(p.id);
    var meta = [];
    meta.push('<i class="fas fa-location-dot"></i> ' + esc(TX.zoneLabel(p, zm)));
    var f = TX.familyOf(p, fm);
    if (f && !_artGroup) meta.push(_famDot(f) + esc(f.name));
    if (p.ref) meta.push(esc(p.ref));
    var oo = _openOrderFor(p.id);
    var on = _selMode && _sel.has(p.id);
    var h = '<div class="stk2-row stk2-row--' + tone + (on ? ' stx-row-sel' : '') + '" data-pid="' + id + '">';
    if (_selMode) {
      h += '<button class="stk2-row-main" role="checkbox" aria-checked="' + on + '" onclick="MX.Pages.Orders._toggleArtSel(' + MX.jsArg(p.id) + ')" aria-label="Sélectionner ' + esc(p.name || 'l\'article') + '">';
    } else {
      h += '<button class="stk2-row-main" onclick="MX.Pages.Orders._openArticle(' + MX.jsArg(p.id) + ')" aria-label="Détail de ' + esc(p.name || 'l\'article') + '">';
    }
    h += '<span class="stk2-row-name">' + esc(p.name || '—') + (_controlled(p) ? '' : ' <span class="stk2-tag">non contrôlé</span>') + '</span>';
    h += '<span class="stk2-row-meta">' + (meta.join(' · ') || '&nbsp;') + (oo ? ' <span class="stk2-tag stk2-tag--ord">en commande</span>' : '') + '</span></button>';
    h += '<div class="stk2-ctrl">';
    if (_selMode) {
      h += '<span class="stx-cb' + (on ? ' on' : '') + '" aria-hidden="true"><i class="fas fa-check"></i></span>';
      h += '<span class="stk2-qty" data-qty="' + q + '"><b>' + q + '</b><small>min ' + _min(p) + '</small></span>';
    } else {
      h += '<button class="stk2-step stk2-step--minus" data-act="retrait" aria-label="Sortie" onclick="MX.Pages.Orders._openMove(' + MX.jsArg(p.id) + ',\'retrait\')"' + (q <= 0 ? ' disabled' : '') + '><i class="fas fa-minus"></i></button>';
      h += '<span class="stk2-qty" data-qty="' + q + '"><b>' + q + '</b><small>min ' + _min(p) + '</small></span>';
      h += '<button class="stk2-step stk2-step--plus" data-act="ajout" aria-label="Entrée" onclick="MX.Pages.Orders._openMove(' + MX.jsArg(p.id) + ',\'ajout\')"><i class="fas fa-plus"></i></button>';
    }
    h += '</div></div>';
    return h;
  }

  function _renderArtRows() {
    var list = _artList();
    if (!list.length) {
      return '<div class="stk-empty"><i class="fas fa-box-open" style="font-size:26px"></i><span>' + ((MX.state.products || []).length ? 'Aucun article ne correspond' : 'Aucun article en stock') + '</span></div>';
    }
    var fm = _famMap(), zm = _zoneMap(), TX = _TX(), h = '';
    if (!_artGroup) {
      list.forEach(function (p) { h += _rowHtml(p, fm, zm); });
      return h;
    }
    // Regroupement par famille (ordre défini, « Non classé » en dernier).
    _famGroups().forEach(function (g) {
      var items = list.filter(function (p) { return (TX.familyKey(p, fm) || '__none__') === g.key; });
      if (!items.length) return;
      h += '<div class="stx-grp" data-fam="' + MX.esc(g.key) + '">' + (g.fam ? (g.fam.icon ? '<i class="fas fa-' + MX.esc(g.fam.icon) + '" style="color:' + MX.esc(g.fam.color || 'var(--text2)') + '"></i> ' : _famDot(g.fam)) : '<i class="fas fa-tags"></i> ') + MX.esc(g.label) + ' <b>' + items.length + '</b></div>';
      items.forEach(function (p) { h += _rowHtml(p, fm, zm); });
    });
    return h;
  }

  function _onArtSearch(v) {
    _artSearch = String(v || '');
    if (_selMode) { _refreshSel(); return; }
    var list = document.getElementById('stk2-list');
    if (list) list.innerHTML = _renderArtRows(); else render();
  }
  function _setArtFilter(f) { _artFilter = f; render(); }
  // Clé de zone (_zoneGroups) ; un libellé (ancien appel) est accepté et
  // ramené à la zone du même nom, sinon à l'ancien emplacement.
  function _zoneKeyOf(l) {
    var s = String(l || '');
    if (!s || s.indexOf('loc:') === 0 || _zoneGroup(s)) return s;
    var TX = _TX(), k = TX.normKey(s);
    var z = (MX.state.stockZones || []).find(function (x) { return TX.isActive(x) && TX.normKey(x.name) === k; });
    return z ? z.id : 'loc:' + s;
  }
  function _setArtLoc(l) { _artLoc = _zoneKeyOf(l); render(); }
  function _setArtFam(f) { _artFam = f || ''; render(); }
  function _toggleGroup() { _artGroup = !_artGroup; try { localStorage.setItem('mx_stk_group', _artGroup ? '1' : '0'); } catch (e) {} render(); }
  // Ancien appel par libellé d'emplacement : zone du même nom, sinon
  // ancien emplacement non migré.
  function _showLoc(l) {
    var TX = _TX(), k = TX.normKey(l);
    var z = (MX.state.stockZones || []).find(function (x) { return TX.isActive(x) && TX.normKey(x.name) === k; });
    _artLoc = l ? (z ? z.id : _zoneKeyOf(l)) : ''; _artFilter = 'all'; _artSearch = ''; _tab = 'articles'; render();
  }

  // ── Sélection multiple → déplacement groupé (responsables) ──
  // Revue M3 : la sélection ne porte QUE sur les articles affichés. Tout
  // changement de filtre, de recherche ou de données retire de la sélection
  // les articles qui ne sont plus visibles : le compteur et « Déplacer »
  // correspondent toujours à ce que l'on voit (jamais d'article masqué).
  function _pruneSel() {
    if (!_sel.size) return;
    var vis = {}; _artList().forEach(function (p) { vis[p.id] = 1; });
    Array.from(_sel).forEach(function (id) { if (!vis[id]) _sel.delete(id); });
  }
  function _toggleSelMode() {
    if (!_isResp()) return;
    _selMode = !_selMode; _sel.clear(); render();
  }
  function _selBarHtml() {
    var n = _sel.size, vis = _artList().length;
    var h = '<span class="stx-selbar-n"><b>' + n + '</b> sél.</span>';
    h += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._selAll()">' + (vis && _artList().every(function (p) { return _sel.has(p.id); }) ? 'Aucun' : 'Tout (' + vis + ')') + '</button>';
    h += '<button class="stk-btn stk-btn-primary" onclick="MX.Pages.Orders._selMove()"' + (n ? '' : ' disabled') + '><i class="fas fa-right-left"></i> Déplacer</button>';
    h += '<button class="stk-btn stk-btn-ghost" aria-label="Terminer la sélection" onclick="MX.Pages.Orders._toggleSelMode()"><i class="fas fa-xmark"></i></button>';
    return h;
  }
  function _refreshSel() {
    _pruneSel();
    var list = document.getElementById('stk2-list'), bar = document.getElementById('stx-selbar');
    if (list && bar) { list.innerHTML = _renderArtRows(); bar.innerHTML = _selBarHtml(); } else render();
  }
  function _toggleArtSel(id) { if (_sel.has(id)) _sel.delete(id); else _sel.add(id); _refreshSel(); }
  function _selAll() {
    var vis = _artList();
    if (vis.length && vis.every(function (p) { return _sel.has(p.id); })) vis.forEach(function (p) { _sel.delete(p.id); });
    else vis.forEach(function (p) { _sel.add(p.id); });
    _refreshSel();
  }
  function _selMove() {
    _pruneSel();
    if (!_isResp() || !_hasTaxUI() || !_sel.size) return;
    var ids = Array.from(_sel).filter(function (id) { return !!_prodById(id); });
    MX.Pages.StockTax.bulkMove(ids, function (done) {
      MX.closeModal();
      if (done) { _selMode = false; _sel.clear(); }
      render();
    });
  }

  // ── Choix d'une zone / d'une famille (fenêtre, une ligne par valeur) ──
  function _openLocPicker() {
    var esc = MX.esc;
    var body = '<div class="stk2-pick-list">';
    body += '<button class="stk2-pick-row" onclick="MX.closeModal();MX.Pages.Orders._setArtLoc(\'\')"><span><b>Toutes les zones</b></span></button>';
    _zoneGroups(true).forEach(function (g) {
      if (!g.products.length && !g.zone) return;
      body += '<button class="stk2-pick-row" data-loc="' + esc(g.label) + '" data-zone="' + esc(g.key) + '" onclick="MX.closeModal();MX.Pages.Orders._setArtLoc(' + MX.jsArg(g.key) + ')"><span><b>' + esc(g.label) + '</b>' + (g.legacy ? '<small>ancien emplacement, à classer</small>' : '') + '</span><span class="stk2-pick-n">' + g.products.length + ' art.</span></button>';
    });
    body += '</div>';
    MX.showModal({ title: 'Zone', sub: '', body: body, actions: '<button class="modal-btn cancel" onclick="MX.closeModal()">Fermer</button>' });
  }
  function _openFamPicker() {
    var esc = MX.esc;
    var body = '<div class="stk2-pick-list">';
    body += '<button class="stk2-pick-row" onclick="MX.closeModal();MX.Pages.Orders._setArtFam(\'\')"><span><b>Toutes les familles</b></span></button>';
    _famGroups().forEach(function (g) {
      body += '<button class="stk2-pick-row" data-fam="' + esc(g.key) + '" onclick="MX.closeModal();MX.Pages.Orders._setArtFam(' + MX.jsArg(g.key) + ')"><span><b>' + (g.fam ? _famDot(g.fam) : '') + esc(g.label) + '</b></span><span class="stk2-pick-n">' + g.products.length + ' art.</span></button>';
    });
    body += '</div>';
    MX.showModal({ title: 'Famille', sub: '', body: body, actions: '<button class="modal-btn cancel" onclick="MX.closeModal()">Fermer</button>' });
  }

  // ── Sélecteur d'article pour ＋ Entrée / − Sortie ──
  function _pickList() {
    var SC = _SC(), q = (_pickQ || '').trim().toLowerCase();
    var prods = (MX.state.products || []).slice();
    if (q) {
      prods = prods.filter(function (p) {
        var hay = [p.name, p.ref, p.location, p.category, p.supplier].map(function (x) { return String(x || '').toLowerCase(); }).join(' ');
        return hay.indexOf(q) >= 0;
      });
    }
    // Récents de la session d'abord, puis stock faible, puis ordre alphabétique.
    prods.sort(function (a, b) {
      var ra = _recent.indexOf(a.id), rb = _recent.indexOf(b.id);
      if (ra !== rb) { if (ra < 0) return 1; if (rb < 0) return -1; return ra - rb; }
      var la = SC.isLow(a) ? 0 : 1, lb = SC.isLow(b) ? 0 : 1;
      if (la !== lb) return la - lb;
      return String(a.name || '').localeCompare(String(b.name || ''), 'fr');
    });
    return prods.slice(0, 60);
  }
  function _pickRowsHtml() {
    var esc = MX.esc, SC = _SC();
    var list = _pickList();
    if (!list.length) return '<div class="stk2-muted">Aucun article ne correspond.</div>';
    var h = '';
    list.forEach(function (p) {
      var q = SC.toQty(p.qty);
      var dis = _pickType === 'retrait' && q <= 0;
      h += '<button class="stk2-pick-row" data-pid="' + esc(p.id) + '" onclick="MX.Pages.Orders._pickChoose(' + MX.jsArg(p.id) + ')"' + (dis ? ' disabled' : '') + '>';
      h += '<span><b>' + esc(p.name || '—') + '</b><small>' + (p.location ? esc(p.location) : '') + (p.ref ? (p.location ? ' · ' : '') + esc(p.ref) : '') + (_recent.indexOf(p.id) >= 0 ? ' · récent' : '') + '</small></span>';
      h += '<span class="stk2-pick-n' + (SC.isLow(p) ? ' stk2-pick-n--low' : '') + '">' + q + '</span></button>';
    });
    return h;
  }
  function _openPicker(type) {
    _pickType = type === 'retrait' ? 'retrait' : 'ajout';
    _pickQ = '';
    var body = '<div class="stk2-pick stk2-pick--' + _pickType + '">';
    body += '<div class="stk2-search"><i class="fas fa-magnifying-glass"></i><input id="stk2-pick-q" type="search" enterkeyhint="search" autocomplete="off" placeholder="Nom, référence, emplacement…" oninput="MX.Pages.Orders._pickSearch(this.value)" aria-label="Rechercher l\'article"></div>';
    body += '<div id="stk2-pick-list" class="stk2-pick-list">' + _pickRowsHtml() + '</div></div>';
    MX.showModal({ title: _pickType === 'ajout' ? 'Entrée de stock — choisir l\'article' : 'Sortie de stock — choisir l\'article', sub: '', body: body, actions: '<button class="modal-btn cancel" onclick="MX.closeModal()">Annuler</button>' });
    setTimeout(function () { var i = document.getElementById('stk2-pick-q'); if (i) { try { i.focus(); } catch (e) {} } }, 50);
  }
  function _pickSearch(v) {
    _pickQ = String(v || '');
    var box = document.getElementById('stk2-pick-list');
    if (box) box.innerHTML = _pickRowsHtml();
  }
  function _pickChoose(id) { _openMove(id, _pickType); }

  // ── Fiche article (consultation + actions + derniers mouvements) ──
  function _openArticle(id) {
    var esc = MX.esc, SC = _SC();
    var p = _prodById(id);
    if (!p) return;
    var resp = _isResp();
    var oo = _openOrderFor(p.id);
    var rows = [
      ['Stock actuel', '<b class="stk2-big">' + SC.toQty(p.qty) + '</b>'],
      ['Minimum', _min(p)], ['Maximum', _maxQty(p)],
      ['À commander', _needMax(p) > 0 ? '<b style="color:var(--red)">' + _needMax(p) + '</b>' : '—'],
      ['Zone', esc(_TX().zoneLabel(p, _zoneMap())) + (_TX().isMigrated(p) ? '' : ' <span class="stk2-tag">à classer</span>')],
      ['Famille', _TX().familyOf(p, _famMap()) ? _famDot(_TX().familyOf(p, _famMap())) + esc(_TX().familyLabel(p, _famMap())) : esc(_TX().familyDisplay(p, _famMap()))],
      ['Référence', p.ref ? esc(p.ref) : '—'],
      ['Fournisseur', p.supplier ? esc(p.supplier) : '—'], ['Dernier inventaire', _controlled(p) ? _fmtDateTime(p.lastCheckAt) : 'jamais'],
    ];
    if (oo) rows.push(['Commande', '<span class="stk2-tag stk2-tag--ord">en commande · ' + esc(oo.number || '—') + '</span>']);
    var body = '<div class="stk2-info">';
    rows.forEach(function (r) { body += '<div class="stk2-info-row"><span>' + r[0] + '</span><span>' + r[1] + '</span></div>'; });
    body += '</div><div class="stk2-info-acts">';
    body += '<button class="stk-btn stk2-btn-out" onclick="MX.Pages.Orders._openMove(' + MX.jsArg(id) + ',\'retrait\')"' + (SC.toQty(p.qty) <= 0 ? ' disabled' : '') + '><i class="fas fa-minus"></i> Sortie</button>';
    body += '<button class="stk-btn stk2-btn-in" onclick="MX.Pages.Orders._openMove(' + MX.jsArg(id) + ',\'ajout\')"><i class="fas fa-plus"></i> Entrée</button>';
    if (resp) {
      body += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._openMove(' + MX.jsArg(id) + ',\'correction\')"><i class="fas fa-equals"></i> Corriger</button>';
      body += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._openProdModal(' + MX.jsArg(id) + ')"><i class="fas fa-pen"></i> Modifier la fiche</button>';
    }
    body += '</div>';
    // D4 : derniers mouvements réservés aux responsables (interface seulement).
    if (resp) body += '<div class="stk2-sec-ttl">Derniers mouvements</div><div id="stk2-art-movs" class="stk2-movs"><div class="stk2-muted"><i class="fas fa-spinner fa-spin"></i> Chargement…</div></div>';
    MX.showModal({ title: esc(p.name || 'Article'), sub: esc(_TX().familyDisplay(p, _famMap())), body: body, actions: '<button class="modal-btn cancel" onclick="MX.closeModal()">Fermer</button>' });
    if (!resp) return;
    MX.DB.getStockMovements(id, 15).then(function (list) {
      var box = document.getElementById('stk2-art-movs');
      if (box) box.innerHTML = _movsHtml(list, false);
    }).catch(function (e) {
      var box = document.getElementById('stk2-art-movs');
      if (box) box.innerHTML = '<div class="stk2-muted">Historique indisponible (' + esc(e.code || e.message) + ').</div>';
    });
  }

  function _movsHtml(list, withProduct) {
    var esc = MX.esc, SC = _SC();
    if (!list || !list.length) return '<div class="stk2-muted">Aucun mouvement enregistré.</div>';
    var LBL = { ajout: 'Entrée', retrait: 'Sortie', correction: 'Correction', inventaire: 'Inventaire' };
    var h = '';
    list.forEach(function (m) {
      var t = SC.TYPES[m.type] || { label: m.type, sign: '' };
      var d = typeof m.delta === 'number' ? m.delta : 0;
      var cls = d > 0 ? 'plus' : (d < 0 ? 'minus' : 'eq');
      h += '<div class="stk2-mov stk2-mov--' + cls + '">';
      h += '<span class="stk2-mov-delta">' + (d > 0 ? '+' : '') + d + '</span>';
      h += '<span class="stk2-mov-body"><b>' + esc(LBL[m.type] || t.label) + '</b>' + (withProduct ? ' · ' + esc(m.productName || '') : '') + ' · ' + esc(String(m.qtyBefore)) + ' → ' + esc(String(m.qtyAfter));
      h += '<small>' + _fmtDateTime(m.at) + ' · ' + esc(m.byName || '—') + (m.reason ? ' · « ' + esc(m.reason) + ' »' : '') + '</small></span></div>';
    });
    return h;
  }

  // ── Saisie d'un mouvement : article, quantité actuelle → nouvelle ──
  var _MV_LBL   = { ajout: 'Entrée', retrait: 'Sortie', correction: 'Corriger' };
  var _MV_TITLE = { ajout: 'Entrée de stock', retrait: 'Sortie de stock', correction: 'Correction du stock' };
  function _openMove(id, type) {
    var SC = _SC();
    var p = _prodById(id);
    if (!p) return;
    if (!SC.canUse(type, _isResp())) { if (MX.toast) MX.toast('Action réservée aux responsables', true); return; }
    var before = SC.toQty(p.qty);
    _mv = { id: id, type: type, before: before, val: type === 'correction' ? String(before) : '1', reason: '', motif: '', busy: false };
    _renderMove();
  }

  function _renderMove(errMsg) {
    var esc = MX.esc, SC = _SC();
    var p = _prodById(_mv.id);
    if (!p) { MX.closeModal(); return; }
    var types = ['ajout', 'retrait'];
    if (_isResp()) types.push('correction');
    var body = '<div class="stk2-mv stk2-mv--' + _mv.type + '">';
    body += '<div class="stk2-mv-prod"><b>' + esc(p.name || '—') + '</b>' + (p.location ? '<span><i class="fas fa-location-dot"></i> ' + esc(p.location) + '</span>' : '') + '</div>';
    body += '<div class="stk2-seg" role="tablist">';
    types.forEach(function (t) {
      body += '<button class="stk2-seg-btn stk2-seg-btn--' + t + (_mv.type === t ? ' on' : '') + '" data-type="' + t + '" onclick="MX.Pages.Orders._mvType(' + MX.jsArg(t) + ')">' + _MV_LBL[t] + '</button>';
    });
    body += '</div>';
    body += '<div class="stk2-mv-lbl">' + (_mv.type === 'ajout' ? 'Quantité entrée' : _mv.type === 'retrait' ? 'Quantité sortie' : 'Nouvelle quantité constatée') + '</div>';
    body += '<div class="stk2-stepper">';
    body += '<button class="stk2-step" aria-label="Moins" onclick="MX.Pages.Orders._mvStep(-1)"><i class="fas fa-minus"></i></button>';
    body += '<input id="stk2-mv-val" class="stk2-mv-input" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" value="' + esc(_mv.val) + '" oninput="MX.Pages.Orders._mvInput(this.value)" aria-label="Quantité">';
    body += '<button class="stk2-step stk2-step--plus" aria-label="Plus" onclick="MX.Pages.Orders._mvStep(1)"><i class="fas fa-plus"></i></button>';
    body += '</div>';
    body += '<div class="stk2-quick"><button class="stk2-quick-btn" data-step="5" onclick="MX.Pages.Orders._mvStep(5)">+5</button><button class="stk2-quick-btn" data-step="10" onclick="MX.Pages.Orders._mvStep(10)">+10</button></div>';
    body += '<div id="stk2-mv-prev" class="stk2-mv-prev">' + _mvPreviewHtml() + '</div>';
    body += '<div class="stk2-mv-lbl">Motif <small>(facultatif)</small></div><div class="stk2-reasons">';
    SC.REASONS.forEach(function (r) {
      body += '<button class="stk2-reason' + (_mv.motif === r ? ' on' : '') + '" data-reason="' + esc(r) + '" aria-pressed="' + (_mv.motif === r) + '" onclick="MX.Pages.Orders._mvMotif(' + MX.jsArg(r) + ')">' + esc(r) + '</button>';
    });
    body += '</div>';
    body += '<input id="stk2-mv-reason" class="fi stk2-mv-reason" type="text" maxlength="200" placeholder="Commentaire (facultatif)" value="' + esc(_mv.reason) + '" oninput="MX.Pages.Orders._mvReason(this.value)">';
    body += '<div id="stk2-mv-err" class="stk2-err" role="alert">' + (errMsg ? esc(errMsg) : '') + '</div>';
    body += '</div>';
    var m = SC.compute(_mv.type, _mv.before, _mv.val);
    var actions = '<button class="modal-btn cancel" onclick="MX.Pages.Orders._mvCancel()">Annuler</button>'
      + '<button id="stk2-mv-ok" class="modal-btn confirm" onclick="MX.Pages.Orders._mvConfirm()"' + (m.ok ? '' : ' disabled') + '>Valider</button>';
    MX.showModal({ title: _MV_TITLE[_mv.type] || 'Mouvement de stock', sub: '', body: body, actions: actions });
  }

  function _mvPreviewHtml() {
    var SC = _SC();
    var m = SC.compute(_mv.type, _mv.before, _mv.val);
    var h = '<span>Stock actuel <b data-before="' + _mv.before + '">' + _mv.before + '</b></span><i class="fas fa-arrow-right"></i>';
    if (m.ok) h += '<span>Nouveau stock <b class="stk2-mv-after" data-after="' + m.qtyAfter + '">' + m.qtyAfter + '</b></span>';
    else h += '<span class="stk2-mv-bad">' + MX.esc(m.error) + '</span>';
    return h;
  }
  function _mvRefresh() {
    var prev = document.getElementById('stk2-mv-prev');
    if (prev) prev.innerHTML = _mvPreviewHtml();
    var ok = document.getElementById('stk2-mv-ok');
    if (ok) ok.disabled = !_SC().compute(_mv.type, _mv.before, _mv.val).ok || _mv.busy;
    var err = document.getElementById('stk2-mv-err');
    if (err) err.textContent = '';
  }
  function _mvInput(v) { if (!_mv) return; _mv.val = String(v || '').replace(/[^\d]/g, '').slice(0, 7); var inp = document.getElementById('stk2-mv-val'); if (inp && inp.value !== _mv.val) inp.value = _mv.val; _mvRefresh(); }
  function _mvStep(d) {
    if (!_mv) return;
    var n = parseInt(_mv.val, 10); if (isNaN(n)) n = 0;
    n = Math.max(0, n + d);
    _mv.val = String(n);
    var inp = document.getElementById('stk2-mv-val'); if (inp) inp.value = _mv.val;
    _mvRefresh();
  }
  function _mvType(t) {
    if (!_mv || !_SC().canUse(t, _isResp())) return;
    _mv.type = t;
    _mv.val = t === 'correction' ? String(_mv.before) : '1';
    _renderMove();
  }
  function _mvReason(v) { if (_mv) _mv.reason = String(v || '').slice(0, 200); }
  // Motif : un appui le choisit, un second appui le retire.
  function _mvMotif(r) {
    if (!_mv) return;
    _mv.motif = _mv.motif === r ? '' : (_SC().REASONS.indexOf(r) >= 0 ? r : '');
    document.querySelectorAll('.stk2-reason').forEach(function (b) {
      var on = b.getAttribute('data-reason') === _mv.motif;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
    });
  }
  function _mvCancel() { _mv = null; MX.closeModal(); }
  function _mvConfirm() {
    if (!_mv || _mv.busy) return;
    var SC = _SC();
    var m = SC.compute(_mv.type, _mv.before, _mv.val);
    if (!m.ok) { _renderMove(m.error); return; }
    var mv = _mv;
    mv.busy = true;
    var ok = document.getElementById('stk2-mv-ok'); if (ok) { ok.disabled = true; ok.innerHTML = '<i class="fas fa-spinner fa-spin"></i>'; }
    var p = _prodById(mv.id) || {};
    MX.syncStart && MX.syncStart();
    MX.DB.applyStockMovement(mv.id, mv.type, SC.parseInput(mv.val), SC.reasonText(mv.motif, mv.reason), mv.before).then(function (res) {
      MX.syncEnd && MX.syncEnd();
      _mv = null;
      _recent = [mv.id].concat(_recent.filter(function (x) { return x !== mv.id; })).slice(0, 8);
      MX.closeModal();
      if (MX.toast) MX.toast('✓ ' + (p.name || 'Article') + ' : ' + res.qtyBefore + ' → ' + res.qtyAfter);
      render();
    }).catch(function (e) {
      MX.syncFail && MX.syncFail();
      mv.busy = false;
      if (e && e.code === 'stock/changed') { mv.before = e.current; if (mv.type === 'correction') mv.val = String(e.current); }
      var msg = e && (e.code === 'permission-denied' || /permission/i.test(e.message || ''))
        ? 'Action refusée par le serveur (droits insuffisants ou session expirée).'
        : (e && e.message) || 'Erreur inconnue';
      if (_mv === mv) _renderMove(msg);
    });
  }

  // ══════════════════════════════════════════════════════════════════════
  // VUE : Inventaire — zones en cartes, scanner, reprise, derniers inventaires
  // ══════════════════════════════════════════════════════════════════════
  // Dernier inventaire validé d'un groupe de zone : par identifiant (V1),
  // ou par libellé (anciens états des lieux, anciens emplacements).
  function _lastCheckOf(g) {
    var list = (MX.state.stockChecks || []).filter(function (c) {
      if (c.status !== 'done') return false;
      if (c.zoneId) return !!g.zone && c.zoneId === g.key;
      return c.location === (g.legacy ? g.label : (g.zone ? g.zone.name : g.label));
    });
    return list.length ? list[0] : null; // déjà trié desc (listenStockChecks)
  }
  function _renderInventaire() {
    if (_check) return _renderCheckForm();
    var esc = MX.esc;
    var h = _renderInterrupted();
    var resume = _myInProgressCheck();
    if (resume) {
      h += '<div class="stk-resume-banner">';
      h += '<div class="stk-resume-txt">Un état des lieux est <b>en cours</b> — zone « ' + esc(resume.location || '') + ' », commencé par ' + esc(resume.userName || '—') + ' le ' + _fmtDateTime(resume.createdAt) + '.</div>';
      h += '<div style="display:flex;gap:8px;flex-shrink:0">';
      h += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._cancelCheck(' + MX.jsArg(resume.id) + ')">Abandonner</button>';
      h += '<button class="stk-btn stk-btn-primary" onclick="MX.Pages.Orders._resumeCheck(' + MX.jsArg(resume.id) + ')">Reprendre</button>';
      h += '</div></div>';
    }
    if (_tab === 'scan') {
      h += _renderScanTab();
    } else {
      var groups = _zoneGroups().filter(function (g) { return g.products.length > 0; });
      h += '<div class="stk2-card">';
      h += '<div class="stk2-card-ttl">Nouvel inventaire';
      h += '<button class="stk-btn stk-btn-ghost stk2-card-ttl-btn" onclick="MX.Pages.Orders._goTab(\'scan\')"><i class="fas fa-qrcode"></i> Scanner</button></div>';
      h += '<div class="stk2-muted" style="margin-bottom:10px">Touchez une zone et comptez ses articles : les quantités saisies remplacent le stock à la validation.</div>';
      h += '<div class="stk2-zones">';
      groups.forEach(function (g) {
        var last = _lastCheckOf(g);
        // Revue M2 : nombre = périmètre réel de l'inventaire (un ancien
        // emplacement compte aussi les articles déjà classés de même libellé).
        var si = g.legacy ? _scopeInfo(g.key) : { total: g.products.length, classified: 0 };
        var nTxt = si.total + ' art.' + (g.legacy && si.classified ? ' (dont ' + si.classified + ' déjà classé' + (si.classified > 1 ? 's' : '') + ')' : '');
        h += '<button class="stk2-zone' + (g.legacy ? ' stk2-zone--legacy' : '') + '" data-zone="' + esc(g.label) + '" data-zone-key="' + esc(g.key) + '" onclick="MX.Pages.Orders._startCheck(' + MX.jsArg(g.key) + ',\'location\')">';
        h += '<b>' + esc(g.label) + '</b><small>' + nTxt + ' · ' + (last ? 'dernier : ' + _fmtDate(last.updatedAt || last.createdAt) : 'jamais inventorié') + (g.legacy ? ' · à classer' : '') + '</small></button>';
      });
      h += '<button class="stk2-zone stk2-zone--all" data-zone="__all__" onclick="MX.Pages.Orders._startCheck(\'__all__\',\'all\')"><b>Tous les articles</b><small>' + (MX.state.products || []).length + ' art.</small></button>';
      h += '</div></div>';
    }
    var checks = (MX.state.stockChecks || []).filter(function (c) { return c.status === 'done'; });
    h += '<div class="stk2-card"><div class="stk2-card-ttl">Derniers inventaires</div>';
    if (!checks.length) {
      h += '<div class="stk2-muted">Aucun état des lieux validé pour le moment.</div>';
    } else {
      checks.slice(0, 15).forEach(function (c) {
        h += '<button class="stk2-hist" onclick="MX.Pages.Orders._viewCheckDetail(' + MX.jsArg(c.id) + ')">';
        h += '<span><b>' + esc(c.location || '—') + '</b><small>' + _fmtDateTime(c.updatedAt || c.createdAt) + ' · ' + esc(c.userName || '—') + '</small></span>';
        h += '<span class="stk2-hist-n">' + (c.checkedProducts || 0) + ' art.' + (c.productsToOrder > 0 ? ' · <b style="color:var(--red)">' + c.productsToOrder + ' à cmd</b>' : '') + '</span></button>';
      });
    }
    h += '</div>';
    return h;
  }

  // ══════════════════════════════════════════════════════════════════════
  // VUE : Historique (responsables / administrateurs) — mouvements récents
  // ══════════════════════════════════════════════════════════════════════
  function _renderMovementsTab() {
    var h = '<div class="stk2-card"><div class="stk2-card-ttl">Historique des mouvements';
    h += '<button class="stk-btn stk-btn-ghost stk2-card-ttl-btn" onclick="MX.Pages.Orders._loadMovs(true)"><i class="fas fa-rotate"></i> Actualiser</button></div>';
    if (_movsErr) h += '<div class="stk2-err">' + MX.esc(_movsErr) + '</div>';
    if (_movs === null) { h += '<div class="stk2-muted"><i class="fas fa-spinner fa-spin"></i> Chargement…</div>'; _loadMovs(false); }
    else h += '<div class="stk2-movs">' + _movsHtml(_movs, true) + '</div>';
    h += '</div>';
    return h;
  }
  var _movsLoading = false;
  function _loadMovs(force) {
    if (_movsLoading) return;
    if (_movs !== null && !force) return;
    _movsLoading = true;
    MX.DB.getStockMovements(null, 100).then(function (list) {
      _movsLoading = false; _movs = list; _movsErr = ''; render();
    }).catch(function (e) {
      _movsLoading = false; _movs = []; _movsErr = 'Historique indisponible : ' + (e.code || e.message); render();
    });
  }

  function _goTabNoRender(tab) {
    _tab = tab || 'articles';
    if (_tab === 'movements' || _tab === 'historique') _movs = null;
  }

  function _viewCheckDetail(id) {
    var esc = MX.esc;
    var c = (MX.state.stockChecks || []).find(function (x) { return x.id === id; });
    if (!c) return;
    MX.showModal({ title: 'État des lieux — ' + esc(c.location || ''), sub: (c.semaine || '') + ' · ' + _fmtDateTime(c.updatedAt || c.createdAt), body: '<div style="text-align:center;padding:20px;color:var(--text3)"><i class="fas fa-spinner fa-spin"></i> Chargement…</div>', actions: '<button class="modal-btn cancel" onclick="MX.closeModal()">Fermer</button>' });
    MX.DB.getStockCheckItems(id).then(function (items) {
      var body = '<div style="max-height:400px;overflow-y:auto">';
      if (!items.length) {
        body += '<p style="color:var(--text3);font-size:12.5px">Aucune ligne enregistrée.</p>';
      } else {
        body += '<table class="stk-table"><thead><tr><th>Produit</th><th>Constaté</th><th>Min</th><th>Max</th><th>À commander</th></tr></thead><tbody>';
        items.forEach(function (it) {
          body += '<tr><td>' + esc(it.productName || '—') + '</td><td class="stk-num">' + it.countedQty + '</td><td class="stk-num">' + it.minQty + '</td><td class="stk-num">' + it.maxQty + '</td>';
          body += '<td class="stk-num">' + (it.qtyToOrder > 0 ? '<b style="color:var(--red)">' + it.qtyToOrder + '</b>' : '0') + '</td></tr>';
        });
        body += '</tbody></table>';
      }
      body += '</div>';
      MX.showModal({ title: 'État des lieux — ' + esc(c.location || ''), sub: (c.semaine || '') + ' · ' + _fmtDateTime(c.updatedAt || c.createdAt), body: body, actions: '<button class="modal-btn cancel" onclick="MX.closeModal()">Fermer</button>' });
    }).catch(function (e) {
      if (MX.toast) MX.toast('Erreur: ' + e.message, true);
    });
  }

  function _renderScanTab() {
    if (_check) return _renderCheckForm();
    var h = '<div class="stk-list-card"><div class="stk-scan-wrap">';
    if (_scan.active) {
      h += '<video id="stk-scan-video" class="stk-scan-video" playsinline muted autoplay></video>';
      h += '<div class="stk-scan-msg">Visez le QR code de la zone ou de l\'armoire.</div>';
      h += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._scanCancel()">Annuler</button>';
    } else if (_scan.error) {
      var msgs = {
        https:       'Le scanner nécessite une connexion sécurisée (HTTPS). Utilisez la saisie directe.',
        unsupported: 'Votre navigateur ne prend pas en charge le scanner de QR code. Utilisez la saisie directe.',
        denied:      'Accès à la caméra refusé ou indisponible. Utilisez la saisie directe.'
      };
      h += '<div class="stk-scan-err"><i class="fas fa-triangle-exclamation"></i> ' + (msgs[_scan.error] || 'Scanner indisponible.') + '</div>';
      h += '<button class="stk-btn stk-btn-primary" onclick="MX.Pages.Orders._goTab(\'manual\')"><i class="fas fa-keyboard"></i> Utiliser la saisie directe</button>';
    } else {
      h += '<div class="stk-action-ico" style="width:64px;height:64px;font-size:26px;background:var(--cyan);color:#fff"><i class="fas fa-qrcode"></i></div>';
      h += '<div class="stk-scan-msg">Le scan est un raccourci pratique, mais reste optionnel — la saisie directe fonctionne toujours.</div>';
      h += '<button class="stk-btn stk-btn-primary" onclick="MX.Pages.Orders._scanStart()"><i class="fas fa-camera"></i> Activer la caméra</button>';
      h += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._goTab(\'manual\')">Utiliser la saisie directe</button>';
    }
    h += '</div></div>';
    return h;
  }

  function _productsForCheck() {
    if (!_check) return [];
    if (_check.mode === 'all') return MX.state.products || [];
    return _productsInCheck(_check);
  }

  // Périmètre d'un nouvel état des lieux à partir d'une clé de zone
  // (_zoneGroups) : zone enregistrée → zoneId (+ son nom en libellé) ;
  // « loc:<libellé> » ou ancien libellé → périmètre par libellé (inchangé).
  function _checkScopeOf(key) {
    var TX = _TX(), k = String(key || '');
    if (k.indexOf('loc:') === 0) return { location: k.slice(4) };
    var g = _zoneGroup(k);
    if (g && !g.legacy) return { zoneId: k, location: g.zone ? g.zone.name : g.label };
    if (k === TX.ZONE_UNDEF_ID) return { zoneId: k, location: TX.ZONE_UNDEF_NAME };
    return { location: k };
  }

  function _startCheck(key, mode) {
    var sc = mode === 'all' ? { location: 'Tous les produits' } : _checkScopeOf(key);
    var scope = mode === 'all' ? (MX.state.products || []) : _productsInCheck(sc);
    if (!scope.length) {
      if (MX.toast) MX.toast('Aucun produit rattaché à cette zone', true);
      return;
    }
    var u = _stkUser();
    var data = {
      date: new Date().toISOString().slice(0, 10),
      semaine: _weekLabel(),
      userId: u.userId,
      userName: u.userName,
      location: sc.location,
      totalProducts: scope.length,
      checkedProducts: 0,
      productsToOrder: 0
    };
    if (sc.zoneId) data.zoneId = sc.zoneId;
    MX.syncStart && MX.syncStart();
    MX.DB.createStockCheck(data).then(function (id) {
      MX.syncEnd && MX.syncEnd();
      _check = { id: id, location: data.location, zoneId: data.zoneId || '', mode: mode, counts: {} };
      _checkErr = '';
      _tab = 'check';
      render();
    }).catch(function (e) {
      MX.syncFail && MX.syncFail();
      if (MX.toast) MX.toast('Erreur: ' + e.message, true);
    });
  }

  // QR détecté : étiquette V1 « MX-ZONE:<identifiant de zone> », ancienne
  // étiquette « MX-ZONE:<nom> » (zone du même nom) ou texte d'un ancien
  // emplacement non migré (correspondance sans tenir compte de la casse).
  // Revue M1 : si des articles NON classés portent encore un ancien
  // emplacement de même nom (casse / accents / espaces près) que la zone de
  // l'étiquette — ou si plusieurs variantes d'écriture existent — l'appareil
  // ne choisit plus seul : il propose chaque périmètre avec son nombre réel
  // d'articles. Aucun classement n'est modifié (un inventaire ne change que
  // des quantités) ; les périmètres eux-mêmes sont inchangés.
  function _onScanResult(raw) {
    var TX = _TX();
    var r = TX.parseZoneQr(raw, MX.state.stockZones || []);
    if (!r) { if (MX.toast) MX.toast('QR code vide ou illisible', true); return; }
    var z = r.zoneId ? _zoneMap()[r.zoneId] : null;
    var k = TX.normKey(r.zoneId ? (z ? z.name : '') : r.location);
    var legacy = k ? _zoneGroups().filter(function (x) { return x.legacy && TX.normKey(x.label) === k; }) : [];
    var keys = (r.zoneId ? [r.zoneId] : []).concat(legacy.map(function (g) { return g.key; }));
    if (!keys.length) keys = ['loc:' + r.location];
    if (keys.length === 1) { _startCheck(keys[0], 'location'); return; }
    _scanChoice(String(raw || ''), keys);
  }
  function _scanChoice(raw, keys) {
    var esc = MX.esc, zm = _zoneMap();
    var rows = keys.map(function (key) {
      var si = _scopeInfo(key), legacy = key.indexOf('loc:') === 0;
      var label = legacy ? key.slice(4) : (zm[key] ? zm[key].name : key);
      var det = legacy ? (si.total - si.classified) + ' à classer' + (si.classified ? ' + ' + si.classified + ' déjà classé' + (si.classified > 1 ? 's' : '') : '') : 'articles classés dans la zone';
      return '<button class="stk2-zone' + (legacy ? ' stk2-zone--legacy' : '') + '" data-scan-key="' + esc(key) + '" onclick="MX.closeModal();MX.Pages.Orders._startCheck(' + MX.jsArg(key) + ',\'location\')">' +
        '<b>' + (legacy ? 'Ancien emplacement « ' + esc(label) + ' »' : 'Zone « ' + esc(label) + ' »') + '</b><small>' + si.total + ' art. · ' + esc(det) + '</small></button>';
    }).join('');
    MX.showModal({ title: 'Quel inventaire ?', sub: esc(raw.replace(/^MX-ZONE:/i, '').trim()),
      body: '<div class="stx-warn" role="status"><i class="fas fa-triangle-exclamation"></i>Cette étiquette correspond à plusieurs périmètres : des articles portent encore un ancien emplacement non classé. Choisissez ce que vous comptez. Pour un seul inventaire, classez-les d\'abord (Familles et zones → Assistant).</div><div class="stk2-zones" style="margin-top:8px">' + rows + '</div>',
      actions: '<button class="modal-btn cancel" onclick="MX.closeModal()">Annuler</button>' });
  }

  function _resumeCheck(id) {
    var c = (MX.state.stockChecks || []).find(function (x) { return x.id === id; });
    if (!c) return;
    _check = { id: id, location: c.location, zoneId: c.zoneId || '', mode: (c.location === 'Tous les produits' && !c.zoneId) ? 'all' : 'location', counts: (c.draftCounts || {}) };
    _tab = 'check';
    render();
  }

  function _cancelCheck(id) {
    MX.showModal(
      "Abandonner l'état des lieux ?",
      'Aucune quantité ne sera enregistrée. Cette action est irréversible.',
      [
        { label: 'Abandonner', cls: 'danger', fn: function () {
          MX.DB.cancelStockCheck(id).then(function () {
            if (_check && _check.id === id) _check = null;
            if (MX.toast) MX.toast('État des lieux abandonné');
            render();
          }).catch(function (e) { if (MX.toast) MX.toast('Erreur: ' + e.message, true); });
        }},
        { label: 'Annuler', cls: 'cancel' }
      ]
    );
  }

  function _renderCheckForm() {
    var esc = MX.esc;
    var scope = _productsForCheck();
    var counted = Object.keys(_check.counts).filter(function (k) { return _check.counts[k] !== '' && _check.counts[k] !== undefined; }).length;

    var h = '<div class="stk-list-card">';
    h += '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:6px">';
    h += '<div style="font-size:14px;font-weight:700">État des lieux — ' + esc(_check.location) + '</div>';
    h += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._cancelCheck(' + MX.jsArg(_check.id) + ')">Abandonner</button>';
    h += '</div>';
    h += '<div class="stk-check-progress" id="stk-check-progress">' + counted + ' / ' + scope.length + ' produits saisis</div>';

    if (!scope.length) {
      h += '<div class="stk-empty"><i class="fas fa-box-open" style="font-size:26px"></i><span>Aucun produit dans cette zone</span></div>';
    } else {
      scope.forEach(function (p) {
        var val = _check.counts[p.id];
        if (val === undefined) val = '';
        h += '<div class="stk-check-row" data-pid="' + esc(p.id) + '">';
        h += '<div class="stk-check-row-info"><div class="stk-check-row-name">' + esc(p.name || '—') + '</div>';
        h += '<div class="stk-check-row-meta">Min ' + _min(p) + ' · Max ' + _maxQty(p) + (p.ref ? ' · ' + esc(p.ref) : '') + '</div></div>';
        // Même saisie que les mouvements : − / champ numérique / +.
        h += '<div class="stk-check-row-input stk2-cstepper">';
        h += '<button class="stk2-step stk2-cstep" aria-label="Moins" onclick="MX.Pages.Orders._ckStep(' + MX.jsArg(p.id) + ',-1)"><i class="fas fa-minus"></i></button>';
        h += '<input type="number" min="0" inputmode="numeric" class="stk-check-input" data-pid="' + esc(p.id) + '" value="' + esc(String(val)) + '" placeholder="0" aria-label="Quantité comptée — ' + esc(p.name || '') + '">';
        h += '<button class="stk2-step stk2-step--plus stk2-cstep" aria-label="Plus" onclick="MX.Pages.Orders._ckStep(' + MX.jsArg(p.id) + ',1)"><i class="fas fa-plus"></i></button>';
        h += '</div></div>';
      });
    }

    h += '<div class="stk-check-footer">';
    h += '<button id="stk-check-later" class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._checkLater()"' + (_validating ? ' disabled' : '') + '>Terminer plus tard</button>';
    h += '<button id="stk-check-validate" class="stk-btn stk-btn-primary" onclick="MX.Pages.Orders._validateCheck()"' + (_validating ? ' disabled aria-busy="true"' : '') + '>'
      + (_validating ? '<i class="fas fa-spinner fa-spin"></i> Validation en cours…' : 'Valider l\'état des lieux') + '</button>';
    h += '</div></div>';
    return h;
  }

  // Écoute les champs de saisie SANS re-render complet à chaque frappe
  // (évite de perdre le focus) — met à jour l'état local + sauvegarde le
  // brouillon en base (debounce) pour permettre la reprise (règle #5).
  function _wireCheckInputs() {
    if (_tab !== 'check' || !_check) return;
    var el = document.getElementById('main-content');
    if (!el) return;
    var inputs = el.querySelectorAll('.stk-check-input');
    inputs.forEach(function (inp) {
      inp.addEventListener('input', function () {
        var pid = inp.getAttribute('data-pid');
        _check.counts[pid] = inp.value;
        var progressEl = document.getElementById('stk-check-progress');
        if (progressEl) {
          var scope = _productsForCheck();
          var counted = Object.keys(_check.counts).filter(function (k) { return _check.counts[k] !== '' && _check.counts[k] !== undefined; }).length;
          progressEl.textContent = counted + ' / ' + scope.length + ' produits saisis';
        }
        clearTimeout(_draftTimer);
        _draftTimer = setTimeout(function () {
          if (_check) MX.DB.saveStockCheckDraft(_check.id, _check.counts).catch(function () {});
        }, 800);
      });
    });
  }
  // Boutons − / + d'une ligne d'inventaire : passent par l'événement « input »
  // du champ (même chemin que la saisie au clavier : brouillon, progression).
  function _ckStep(pid, d) {
    var el = document.getElementById('main-content');
    if (!el) return;
    var inp = Array.prototype.find.call(el.querySelectorAll('.stk-check-input'), function (x) { return x.getAttribute('data-pid') === pid; });
    if (!inp) return;
    var n = parseInt(inp.value, 10); if (isNaN(n)) n = 0;
    inp.value = String(Math.max(0, n + d));
    inp.dispatchEvent(new Event('input', { bubbles: true }));
  }
  // « Terminer plus tard » : brouillon enregistré tout de suite, retour à la
  // vue Inventaire (bandeau « Reprendre »).
  function _checkLater() {
    if (_validating) return;
    if (_check) {
      clearTimeout(_draftTimer);
      var c = _check;
      MX.DB.saveStockCheckDraft(c.id, c.counts).catch(function () {});
    }
    _check = null;
    _tab = 'inventaire';
    render();
  }

  // Revue I1 : articles comptés qui ne font PLUS partie du périmètre
  // (déplacés ou renommés depuis le comptage) — jamais ignorés en silence.
  function _countedOutOfScope(scope) {
    var inScope = {}; scope.forEach(function (p) { inScope[p.id] = 1; });
    return Object.keys(_check.counts || {}).filter(function (k) {
      var v = _check.counts[k];
      return v !== '' && v !== undefined && !inScope[k] && !!_prodById(k);
    });
  }
  function _validateCheck(ackOut) {
    if (!_check) return;
    var scope = _productsForCheck();
    var out = _countedOutOfScope(scope);
    if (out.length && ackOut !== out.join(',')) {
      var esc = MX.esc, TX = _TX(), zm = _zoneMap();
      var li = out.slice(0, 12).map(function (id) { var p = _prodById(id); return '<li><b>' + esc(p.name || id) + '</b> — maintenant dans « ' + esc(TX.zoneLabel(p, zm)) + ' »</li>'; }).join('');
      MX.showModal({ title: 'Articles sortis de l\'inventaire', sub: esc(_check.location || ''),
        body: '<div class="stk2-err" style="display:block" role="alert">' + out.length + ' article' + (out.length > 1 ? 's comptés ne font' : ' compté ne fait') + ' plus partie de cet inventaire (déplacé' + (out.length > 1 ? 's' : '') + ' ou renommé' + (out.length > 1 ? 's' : '') + ' pendant le comptage). ' + (out.length > 1 ? 'Leurs quantités ne seront pas enregistrées' : 'Sa quantité ne sera pas enregistrée') + ' ici.</div><ul class="stx-out">' + li + (out.length > 12 ? '<li>…</li>' : '') + '</ul>',
        actions: '<button class="modal-btn cancel" onclick="MX.closeModal()">Revenir au comptage</button>' +
                 '<button class="modal-btn confirm" onclick="MX.closeModal();MX.Pages.Orders._validateCheck(' + MX.jsArg(out.join(',')) + ')">Valider sans ' + (out.length > 1 ? 'ces ' + out.length + ' articles' : 'cet article') + '</button>' });
      return;
    }
    var items = [];
    var checkedProducts = 0, productsToOrder = 0;
    scope.forEach(function (p) {
      var raw = _check.counts[p.id];
      if (raw === undefined || raw === '') return;
      var counted = Math.max(0, parseInt(raw, 10) || 0);
      var max = _maxQty(p);
      var need = Math.max(0, max - counted);
      checkedProducts++;
      if (need > 0) productsToOrder++;
      items.push({
        productId: p.id,
        productName: p.name || '',
        reference: p.ref || '',
        location: p.location || '',
        countedQty: counted,
        minQty: _min(p),
        maxQty: max,
        qtyToOrder: need,
        status: need > 0 ? (counted <= 0 ? 'rupture' : 'a_commander') : 'optimal'
      });
    });
    if (!items.length) {
      if (MX.toast) MX.toast('Saisissez au moins une quantité avant de valider', true);
      return;
    }
    // Correctif P1 : premier appui = seul appel ; bouton désactivé avec
    // indicateur ; réactivé UNIQUEMENT si la validation échoue et peut être
    // relancée.
    if (_validating) return;
    _validating = true;
    _setValidateBusy(true);
    var checkId = _check.id;
    MX.syncStart && MX.syncStart();
    MX.DB.commitStockCheck(checkId, items).then(function (res) {
      _validating = false;
      MX.syncEnd && MX.syncEnd();
      var n = res && typeof res.productsToOrder === 'number' ? res.productsToOrder : productsToOrder;
      if (MX.toast) MX.toast('État des lieux validé ✓ (' + n + ' produit(s) à commander)');
      _check = null;
      _tab = 'articles';
      render();
    }).catch(function (e) {
      _validating = false;
      MX.syncFail && MX.syncFail();
      var code = String((e && e.code) || ''), det = (e && e.details) || {};
      // Validé depuis un autre appareil : information, pas d'erreur, rien de réécrit.
      if (/already-exists/.test(code)) {
        _check = null; _tab = 'inventaire'; render();
        if (MX.toast) MX.toast('Cet état des lieux a déjà été validé (autre appareil).');
        return;
      }
      // Grand inventaire : validation déjà en cours / interrompue, ou
      // interrompue par un produit changé de zone → la reprise se fait depuis
      // la vue Inventaire (saisie enregistrée côté serveur).
      if (det.kind === 'committing' || ((det.kind === 'zone' || det.kind === 'missing') && items.length > 150)) {
        _check = null; _tab = 'inventaire'; render();
        if (MX.toast) MX.toast(e.message, true);
        return;
      }
      // Échec relançable (réseau, zone d'un petit inventaire…) : saisie
      // conservée, bouton réactivé.
      _setValidateBusy(false);
      if (MX.toast) MX.toast('Erreur: ' + e.message, true);
    });
  }

  function _setValidateBusy(on) {
    var v = document.getElementById('stk-check-validate'), l = document.getElementById('stk-check-later');
    if (v) {
      v.disabled = !!on;
      if (on) v.setAttribute('aria-busy', 'true'); else v.removeAttribute('aria-busy');
      v.innerHTML = on ? '<i class="fas fa-spinner fa-spin"></i> Validation en cours…' : 'Valider l\'état des lieux';
    }
    if (l) l.disabled = !!on;
  }

  // ── Validations interrompues (grands inventaires) ──
  // Visibles par tout utilisateur autorisé, sur tout appareil, après
  // rechargement : l'état « en validation » vient de Firestore, la saisie
  // est enregistrée côté serveur — rien à ressaisir.
  function _interruptedChecks() {
    return (MX.state.stockChecks || []).filter(function (c) { return c.status === 'committing'; });
  }
  function _renderInterrupted() {
    var esc = MX.esc, list = _interruptedChecks();
    if (!list.length) return '';
    var h = '';
    list.forEach(function (c) {
      var busy = !!_resuming[c.id];
      var leaseLeft = (c.commitLeaseUntil || 0) - Date.now();
      h += '<div class="stk-resume-banner stk2-interrupted" data-check="' + esc(c.id) + '">';
      h += '<div class="stk-resume-txt"><b>Validation interrompue</b> — zone « ' + esc(c.location || '') + ' », créé le ' + _fmtDateTime(c.createdAt) + '.<br>';
      h += '<span class="stk2-int-prog">' + (c.commitProcessed || 0) + ' / ' + (c.commitTotal || 0) + ' produits déjà traités</span>';
      if (c.commitError && c.commitError.message) h += '<br><span class="stk2-err" style="display:inline">' + esc(c.commitError.message) + (c.commitError.kind === 'zone' ? ' Remettez le produit dans sa zone puis reprenez.' : '') + '</span>';
      else if (leaseLeft > 0) h += '<br><span class="stk2-muted">Validation peut-être encore en cours sur un appareil (reprise possible dans ' + Math.ceil(leaseLeft / 1000) + ' s).</span>';
      h += '</div>';
      h += '<button class="stk-btn stk-btn-primary" data-resume="' + esc(c.id) + '" onclick="MX.Pages.Orders._resumeValidation(' + MX.jsArg(c.id) + ')"' + (busy ? ' disabled aria-busy="true"' : '') + '>'
        + (busy ? '<i class="fas fa-spinner fa-spin"></i> Reprise…' : '<i class="fas fa-rotate-right"></i> Reprendre la validation') + '</button>';
      h += '</div>';
    });
    return h;
  }
  function _resumeValidation(id) {
    if (_resuming[id]) return;
    var c = _interruptedChecks().find(function (x) { return x.id === id; });
    if (!c || !c.commitRunId) return;
    _resuming[id] = true;
    render();
    MX.syncStart && MX.syncStart();
    MX.DB.resumeStockCheck(id, c.commitRunId).then(function (res) {
      delete _resuming[id];
      MX.syncEnd && MX.syncEnd();
      if (MX.toast) MX.toast('État des lieux validé ✓ (' + ((res && res.checkedProducts) || 0) + ' produits, ' + ((res && res.productsToOrder) || 0) + ' à commander)');
      render();
    }).catch(function (e) {
      delete _resuming[id];
      MX.syncFail && MX.syncFail();
      if (/already-exists/.test(String((e && e.code) || ''))) { if (MX.toast) MX.toast('Cet état des lieux a déjà été validé.'); render(); return; }
      if (MX.toast) MX.toast(e.message || 'Erreur de reprise', true);
      render();
    });
  }

  // ══════════════════════════════════════════════════════════════════════
  // SCANNER QR — BarcodeDetector natif, HTTPS requis, repli saisie directe
  // ══════════════════════════════════════════════════════════════════════
  function _scanSecure() {
    return window.isSecureContext === true || location.protocol === 'https:' || location.hostname === 'localhost';
  }
  function _scanSupported() { return typeof window !== 'undefined' && 'BarcodeDetector' in window; }

  function _scanStart() {
    _scan.error = '';
    if (!_scanSecure())   { _scan.error = 'https';       render(); return; }
    if (!_scanSupported()) { _scan.error = 'unsupported'; render(); return; }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(function (stream) {
      _scan.stream = stream;
      _scan.active = true;
      render();
      var video = document.getElementById('stk-scan-video');
      if (!video) { _scanStop(); return; }
      video.srcObject = stream;
      video.play().catch(function () {});
      try { _scan.detector = new window.BarcodeDetector({ formats: ['qr_code'] }); }
      catch (e) { _scan.error = 'unsupported'; _scanStop(); render(); return; }
      _scanLoop(video);
    }).catch(function () {
      _scan.error = 'denied';
      render();
    });
  }
  function _scanLoop(video) {
    if (!_scan.active || !_scan.detector) return;
    _scan.detector.detect(video).then(function (codes) {
      if (!_scan.active) return;
      if (codes && codes.length) {
        var raw = codes[0].rawValue || '';
        _scanStop();
        _onScanResult(raw);
      } else {
        _scan.raf = requestAnimationFrame(function () { _scanLoop(video); });
      }
    }).catch(function () {
      if (_scan.active) _scan.raf = requestAnimationFrame(function () { _scanLoop(video); });
    });
  }
  function _scanStop() {
    if (_scan.raf) cancelAnimationFrame(_scan.raf);
    if (_scan.stream) { try { _scan.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {} }
    _scan = { active: false, stream: null, raf: null, detector: null, error: _scan.error };
  }
  function _scanCancel() { _scanStop(); render(); }

  // ══════════════════════════════════════════════════════════════════════
  // VUE : Commandes — le bon = les lignes cochées ; quantité unifiée et
  // modifiable ; ajout manuel ; PDF ; historique des bons et réception.
  // ══════════════════════════════════════════════════════════════════════
  function _ordLines() {
    var prods = MX.state.products || [];
    var fm = _famMap();
    var out = [];
    prods.forEach(function (p) {
      var need = _needMax(p);
      var extra = _ordExtra.has(p.id);
      if (!(need > 0) && !extra) return;
      if (_ordSupp && (p.supplier || '') !== _ordSupp) return;
      if (_ordFam && (_TX().familyKey(p, fm) || '__none__') !== _ordFam) return;
      var raw = _ordQty[p.id];
      var qty = raw !== undefined ? _SC().toQty(raw) : (need > 0 ? need : 1);
      out.push({ p: p, need: need, qty: qty, raw: raw, extra: extra && !(need > 0), checked: !_ordExcl.has(p.id) });
    });
    out.sort(function (a, b) { return (b.need - a.need) || String(a.p.name || '').localeCompare(String(b.p.name || ''), 'fr'); });
    return out;
  }
  // Articles du bon : lignes COCHÉES et visibles, quantité > 0 (correctif :
  // la sélection faite dans la liste est exactement ce qui part dans le PDF).
  function _pdfItems() {
    return _ordLines().filter(function (l) { return l.checked && l.qty > 0; });
  }

  function _renderCommandes() {
    var esc = MX.esc, SC = _SC();
    var lines = _ordLines();
    var items = lines.filter(function (l) { return l.checked && l.qty > 0; });
    var supps = _getSuppliers();
    var h = '';
    if (_pendingSave) h += _renderPendingSave();
    h += '<div class="stk2-card"><div class="stk2-card-ttl">Bon de commande <b class="stk2-nav-cnt">' + items.length + '</b></div>';
    h += '<div class="stk2-muted" style="margin-bottom:8px">Les articles cochés forment le bon. Quantité proposée = Maximum − stock (modifiable).</div>';
    if (supps.length) {
      h += '<select id="stk2-ord-supp" class="fi stk2-ord-supp" onchange="MX.Pages.Orders._setOrdSupp(this.value)" aria-label="Filtrer par fournisseur"><option value="">Tous les fournisseurs</option>';
      supps.forEach(function (s) { h += '<option value="' + esc(s) + '"' + (_ordSupp === s ? ' selected' : '') + '>' + esc(s) + '</option>'; });
      h += '</select>';
    }
    if ((MX.state.stockFamilies || []).length) {
      h += '<select id="stk2-ord-fam" class="fi stk2-ord-supp" onchange="MX.Pages.Orders._setOrdFam(this.value)" aria-label="Filtrer par famille"><option value="">Toutes les familles</option>';
      _famGroups().forEach(function (g) { h += '<option value="' + esc(g.key) + '"' + (_ordFam === g.key ? ' selected' : '') + '>' + esc(g.label) + '</option>'; });
      h += '</select>';
    }
    if (!lines.length) {
      h += '<div class="stk2-muted"><i class="fas fa-circle-check" style="color:var(--green)"></i> Aucun article à commander' + (_ordSupp ? ' chez ce fournisseur' : '') + '.</div>';
    } else {
      lines.forEach(function (l) {
        var p = l.p, oo = _openOrderFor(p.id);
        h += '<div class="stk2-ord' + (l.checked ? '' : ' stk2-ord--off') + '" data-pid="' + esc(p.id) + '">';
        h += '<input type="checkbox" class="stk2-ord-chk"' + (l.checked ? ' checked' : '') + ' onchange="MX.Pages.Orders._toggleSel(' + MX.jsArg(p.id) + ',this.checked)" aria-label="Inclure ' + esc(p.name || '') + ' dans le bon">';
        h += '<span class="stk2-ord-main"><b>' + esc(p.name || '—') + '</b><small>' + (p.location ? esc(p.location) + ' · ' : '') + 'stock ' + SC.toQty(p.qty) + ' / max ' + _maxQty(p) + (p.supplier ? ' · ' + esc(p.supplier) : '') + (l.extra ? ' · ajouté' : '') + '</small>';
        if (oo) h += '<span class="stk2-tag stk2-tag--ord">en commande · ' + esc(oo.number || '—') + '</span>';
        h += '</span>';
        h += '<span class="stk2-ord-need" title="Quantité proposée">+' + l.need + '</span>';
        h += '<input class="stk2-ord-qty" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="7" value="' + esc(l.raw !== undefined ? String(l.raw) : String(l.qty)) + '" oninput="MX.Pages.Orders._setOrdQty(' + MX.jsArg(p.id) + ',this.value)" aria-label="Quantité à commander — ' + esc(p.name || '') + '">';
        h += '</div>';
      });
    }
    // Ajout manuel d'un article qui n'est pas « à commander ».
    h += '<div class="stk2-ord-add">';
    if (!_ordAddOpen) {
      h += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._ordAddToggle(true)"><i class="fas fa-plus"></i> Ajouter un autre article au bon</button>';
    } else {
      h += '<div class="stk2-search"><i class="fas fa-magnifying-glass"></i><input id="stk2-ord-addq" type="search" autocomplete="off" placeholder="Article à ajouter…" value="' + esc(_ordAddQ) + '" oninput="MX.Pages.Orders._ordAddSearch(this.value)" aria-label="Rechercher un article à ajouter"></div>';
      h += '<div id="stk2-ord-addlist" class="stk2-pick-list">' + _ordAddRows() + '</div>';
      h += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._ordAddToggle(false)">Fermer</button>';
    }
    h += '</div>';
    // Fournisseur / commentaire / génération.
    var dlId = 'ord-supp-dl';
    h += '<div class="stk2-ord-form">';
    h += '<label class="ord-panel-lbl" for="stk2-pdf-supp">Fournisseur du bon</label>';
    h += '<input id="stk2-pdf-supp" list="' + dlId + '" class="fi ord-fi" placeholder="Nom du fournisseur" value="' + esc(_pdfSupp) + '" oninput="MX.Pages.Orders._setPdfSupp(this.value)">';
    h += '<datalist id="' + dlId + '">';
    supps.forEach(function (s) { h += '<option value="' + esc(s) + '">'; });
    h += '</datalist>';
    h += '<label class="ord-panel-lbl" for="stk2-pdf-note">Commentaire</label>';
    h += '<textarea id="stk2-pdf-note" class="fi ord-fi" rows="2" placeholder="Remarques…" oninput="MX.Pages.Orders._setPdfNote(this.value)" style="resize:vertical">' + esc(_pdfNote) + '</textarea>';
    h += '</div>';
    h += '<div class="stk2-card-acts">';
    h += '<button id="stk2-pdf-btn" class="ord-pdf-btn"' + (items.length && !_pdfBusy ? '' : ' disabled') + ' onclick="MX.Pages.Orders._generatePDF()"><i class="fas fa-file-pdf"></i> Générer le bon <span class="ord-pdf-cnt">' + items.length + '</span></button>';
    h += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._export()"><i class="fas fa-download"></i> Exporter le stock (CSV)</button>';
    h += '</div></div>';
    h += _renderHistory(MX.state.orders || []);
    return h;
  }

  function _ordAddRows() {
    var esc = MX.esc, q = (_ordAddQ || '').trim().toLowerCase();
    var inBon = new Set(_ordLines().map(function (l) { return l.p.id; }));
    var list = (MX.state.products || []).filter(function (p) {
      if (inBon.has(p.id)) return false;
      if (!q) return true;
      return [p.name, p.ref, p.location, p.supplier].map(function (x) { return String(x || '').toLowerCase(); }).join(' ').indexOf(q) >= 0;
    }).sort(function (a, b) { return String(a.name || '').localeCompare(String(b.name || ''), 'fr'); }).slice(0, 30);
    if (!list.length) return '<div class="stk2-muted">Aucun autre article.</div>';
    return list.map(function (p) {
      return '<button class="stk2-pick-row" data-pid="' + esc(p.id) + '" onclick="MX.Pages.Orders._ordAdd(' + MX.jsArg(p.id) + ')"><span><b>' + esc(p.name || '—') + '</b><small>' + esc(p.location || '') + (p.supplier ? ' · ' + esc(p.supplier) : '') + '</small></span><span class="stk2-pick-n">' + _SC().toQty(p.qty) + '</span></button>';
    }).join('');
  }
  function _ordAddToggle(on) { _ordAddOpen = !!on; _ordAddQ = ''; render(); if (on) setTimeout(function () { var i = document.getElementById('stk2-ord-addq'); if (i) try { i.focus(); } catch (e) {} }, 30); }
  function _ordAddSearch(v) { _ordAddQ = String(v || ''); var b = document.getElementById('stk2-ord-addlist'); if (b) b.innerHTML = _ordAddRows(); }
  function _ordAdd(id) { _ordExtra.add(id); _ordExcl.delete(id); render(); }
  function _setOrdFam(v) { _ordFam = String(v || ''); render(); }
  function _setOrdSupp(v) { _ordSupp = String(v || ''); if (_ordSupp && !_pdfSupp) _pdfSupp = _ordSupp; render(); }
  // Quantité saisie : chiffres seulement ; pas de re-rendu (focus conservé),
  // seul le compteur et le bouton du bon sont mis à jour.
  function _setOrdQty(id, v) {
    var s = String(v || '').replace(/[^\d]/g, '').slice(0, 7);
    _ordQty[id] = s;
    var row = document.querySelector('.stk2-ord[data-pid="' + (window.CSS && CSS.escape ? CSS.escape(id) : id) + '"] .stk2-ord-qty');
    if (row && row.value !== s) row.value = s;
    _refreshPdfBtn();
  }
  function _refreshPdfBtn() {
    var n = _pdfItems().length;
    var b = document.getElementById('stk2-pdf-btn');
    if (b) { b.disabled = !n || _pdfBusy; var c = b.querySelector('.ord-pdf-cnt'); if (c) c.textContent = String(n); }
  }
  function _toggleSel(id, on) { if (on) _ordExcl.delete(id); else _ordExcl.add(id); render(); }

  // ── Génération du bon (PDF imprimable) ──
  // 1. La fenêtre est ouverte PENDANT l'appui (sinon bloquée par le
  //    navigateur) ; bloquée → message clair, RIEN n'est enregistré.
  // 2. Le bon est écrit tout de suite dans la fenêtre (fonctionne hors ligne).
  // 3. Enregistrement avec un identifiant et un numéro calculés à l'avance ;
  //    échec → message persistant + « Réessayer » (même identifiant : aucun
  //    doublon) ; pas de réponse en 10 s → « en attente de connexion ».
  function _generatePDF() {
    if (_pdfBusy) return;
    var lines = _pdfItems();
    if (!lines.length) return;
    var win = window.open('', '_blank');
    if (!win) { _pdfBlocked(); return; }
    var SC = _SC();
    var id = (MX.DB && MX.DB.newOrderId) ? MX.DB.newOrderId() : ('local' + Date.now());
    var cmdNum = SC.orderNumber(new Date(), id) || ('CMD-' + Date.now());
    // PIN : nom de la fiche (exigé par firestore.rules) ; Administrateur : jamais d'adresse e-mail.
    var user = MX.state.currentUser ? MX.state.currentUser.name : (MX.state.adminUser ? SC.adminDisplayName(MX.state.adminUser) : 'Utilisateur');
    var now = new Date();
    var dateStr = now.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
    var timeStr = now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    var supplier = _pdfSupp || '—';
    var comment  = _pdfNote || '';

    var rows = '';
    var total = 0;
    lines.forEach(function (l) {
      var p = l.p;
      total += l.qty;
      rows += '<tr>';
      // D2 V4 (F-17) — document.write (même origine) : chaque champ échappé.
      rows += '<td>' + MX.esc(p.ref || '—') + '</td>';
      rows += '<td><strong>' + MX.esc(p.name || '—') + '</strong></td>';
      rows += '<td>' + MX.esc(p.location || '—') + '</td>';
      rows += '<td style="text-align:center">' + _qty(p) + '</td>';
      rows += '<td style="text-align:center">' + _min(p) + '</td>';
      rows += '<td style="text-align:center">' + _maxQty(p) + '</td>';
      rows += '<td style="text-align:center;color:#DC2626;font-weight:700">' + l.qty + '</td>';
      rows += '</tr>';
    });

    var html = '<!DOCTYPE html><html lang="fr"><head><meta charset="UTF-8"><title>' + cmdNum + '</title><style>';
    html += 'body{font-family:Arial,sans-serif;font-size:13px;color:#111;margin:0;padding:32px;background:#fff}';
    html += '.header{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:32px}';
    html += '.logo{font-size:24px;font-weight:900;color:#8B5CF6;letter-spacing:-0.5px}';
    html += '.logo span{color:#111}';
    html += '.cmd-title{text-align:right}';
    html += '.cmd-title h1{font-size:20px;font-weight:900;margin:0 0 4px;text-transform:uppercase;letter-spacing:2px}';
    html += '.cmd-title p{margin:2px 0;font-size:12px;color:#666}';
    html += '.meta{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:28px;padding:16px;background:#f8f8f8;border-radius:8px;border:1px solid #e5e7eb}';
    html += '.meta-item label{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.1em;color:#999;display:block;margin-bottom:3px}';
    html += '.meta-item span{font-size:13px;font-weight:600;color:#111}';
    html += 'table{width:100%;border-collapse:collapse;margin-bottom:20px}';
    html += 'th{background:#111;color:#fff;padding:10px 12px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:0.06em}';
    html += 'td{padding:9px 12px;border-bottom:1px solid #f0f0f0;font-size:12px}';
    html += 'tr:nth-child(even) td{background:#fafafa}';
    html += '.total-row td{background:#f0fdf4!important;font-weight:700;color:#15803d;border-top:2px solid #22c55e}';
    html += '.comment-box{margin-top:20px;padding:14px;border:1px solid #e5e7eb;border-radius:8px;background:#fffbeb}';
    html += '.comment-box strong{display:block;font-size:11px;text-transform:uppercase;letter-spacing:0.08em;color:#92400e;margin-bottom:6px}';
    html += '.footer{margin-top:40px;padding-top:12px;border-top:1px solid #e5e7eb;font-size:10px;color:#999;display:flex;justify-content:space-between}';
    html += '@media print{body{padding:16px}.footer{position:fixed;bottom:16px;left:16px;right:16px}}';
    html += '</style></head><body>';
    html += '<div class="header">';
    html += '<div class="logo">MAIN<span>TIX</span></div>';
    html += '<div class="cmd-title"><h1>Bon de commande</h1><p>' + cmdNum + '</p><p>' + dateStr + '</p></div>';
    html += '</div>';
    html += '<div class="meta">';
    html += '<div class="meta-item"><label>Numéro</label><span>' + cmdNum + '</span></div>';
    html += '<div class="meta-item"><label>Date</label><span>' + dateStr + '</span></div>';
    html += '<div class="meta-item"><label>Créé par</label><span>' + MX.esc(user) + '</span></div>';
    html += '<div class="meta-item"><label>Fournisseur</label><span>' + MX.esc(supplier) + '</span></div>';
    html += '</div>';
    html += '<table>';
    html += '<thead><tr><th>Référence</th><th>Désignation</th><th>Emplacement</th><th style="text-align:center">Stock actuel</th><th style="text-align:center">Seuil</th><th style="text-align:center">Maximum</th><th style="text-align:center">Qté à commander</th></tr></thead>';
    html += '<tbody>' + rows + '</tbody>';
    html += '<tfoot><tr class="total-row"><td colspan="6"><strong>Total à commander</strong></td><td style="text-align:center"><strong>' + total + '</strong></td></tr></tfoot>';
    html += '</table>';
    if (comment) html += '<div class="comment-box"><strong>Commentaire</strong>' + MX.esc(comment) + '</div>';
    html += '<div class="footer"><span>Généré par Maintix</span><span>' + dateStr + ' à ' + timeStr + '</span></div>';
    html += '</body></html>';

    try {
      win.document.write(html);
      win.document.close();
      setTimeout(function () { try { win.print(); } catch (e) {} }, 400);
    } catch (e) { /* fenêtre fermée entre-temps : le bon reste enregistré ci-dessous */ }

    var orderData = {
      number: cmdNum, user: user, supplier: _pdfSupp || '', comment: _pdfNote || '', status: 'pending',
      items: lines.map(function (l) { var p = l.p; return { id: p.id, name: p.name || '', ref: p.ref || '', location: p.location || '', qty: _qty(p), minQty: _min(p), maxQty: _maxQty(p), need: l.qty }; })
    };
    _saveOrder({ id: id, data: orderData });
  }
  function _pdfBlocked() {
    MX.showModal({
      title: 'Fenêtre bloquée',
      sub: '',
      body: '<div class="stk2-err" style="display:block">Le navigateur a bloqué la fenêtre du bon de commande. <b>Aucun bon n\'a été enregistré.</b></div>'
        + '<p class="stk2-muted" style="margin-top:8px">Autorisez les fenêtres (pop-up) pour Maintix dans votre navigateur, puis réessayez.</p>',
      actions: '<button class="modal-btn cancel" onclick="MX.closeModal()">Fermer</button><button id="stk2-pdf-retry" class="modal-btn confirm" onclick="MX.closeModal();MX.Pages.Orders._generatePDF()">Réessayer</button>'
    });
  }
  function _saveOrder(job) {
    if (!(MX.DB && MX.DB.addOrder)) return;
    _pdfBusy = true;
    _pendingSave = { id: job.id, data: job.data, state: 'saving', msg: '' };
    _refreshPdfBtn();
    var settled = false;
    var timer = setTimeout(function () {
      if (settled) return;
      if (_pendingSave && _pendingSave.id === job.id) { _pendingSave.state = 'waiting'; render(); }
    }, 10000);
    MX.DB.addOrder(job.data, job.id).then(function () {
      settled = true; clearTimeout(timer);
      _pdfBusy = false;
      if (_pendingSave && _pendingSave.id === job.id) _pendingSave = null;
      // Bon enregistré : la sélection repart de zéro (prochain bon).
      _ordExcl = new Set(); _ordExtra = new Set(); _ordQty = {};
      if (MX.toast) MX.toast(job.data.number + ' enregistré ✓');
      render();
    }).catch(function (e) {
      settled = true; clearTimeout(timer);
      _pdfBusy = false;
      var msg = e && (e.code === 'permission-denied' || /permission/i.test(e.message || ''))
        ? 'refusé par le serveur (droits insuffisants ou session expirée)'
        : ((e && e.message) || 'erreur inconnue');
      _pendingSave = { id: job.id, data: job.data, state: 'error', msg: msg };
      if (MX.toast) MX.toast('Bon ' + job.data.number + ' NON enregistré : ' + msg, true);
      render();
    });
  }
  function _renderPendingSave() {
    var esc = MX.esc, ps = _pendingSave;
    var h = '<div class="stk-resume-banner stk2-pending-save" data-state="' + esc(ps.state) + '"><div class="stk-resume-txt">';
    if (ps.state === 'error') h += '<b>Bon ' + esc(ps.data.number) + ' non enregistré</b> : ' + esc(ps.msg) + '. Le bon imprimé n\'est pas encore dans l\'historique.';
    else if (ps.state === 'waiting') h += '<b>Bon ' + esc(ps.data.number) + '</b> : enregistrement en attente de connexion…';
    else h += '<b>Bon ' + esc(ps.data.number) + '</b> : enregistrement en cours…';
    h += '</div>';
    if (ps.state === 'error') h += '<button class="stk-btn stk-btn-primary" id="stk2-save-retry" onclick="MX.Pages.Orders._retrySave()"><i class="fas fa-rotate-right"></i> Réessayer l\'enregistrement</button>';
    h += '</div>';
    return h;
  }
  function _retrySave() { if (_pendingSave && _pendingSave.state === 'error' && !_pdfBusy) _saveOrder({ id: _pendingSave.id, data: _pendingSave.data }); }

  // ── Historique des bons : statut explicite, réception, clôture ──
  function _histStatusStyle(st) {
    if (st === 'pending')   return 'background:#EAB30820;color:#EAB308;border:1px solid #EAB30880';
    if (st === 'ordered')   return 'background:rgba(59,130,246,0.15);color:#3B82F6;border:1px solid rgba(59,130,246,0.4)';
    if (st === 'delivering') return 'background:var(--orange-dim);color:var(--orange);border:1px solid var(--orange-border)';
    if (st === 'received')  return 'background:var(--green-dim);color:var(--green);border:1px solid var(--green-border)';
    return 'background:var(--bg4);color:var(--text2);border:1px solid var(--border)';
  }
  function _histStatusLabel(st, o) {
    if (o && o.receiving) return 'Réception interrompue';
    if (st === 'pending')   return 'En attente';
    if (st === 'ordered')   return 'Commandée';
    if (st === 'delivering') return 'En livraison';
    if (st === 'received')  return (o && o.closedWithoutStock) ? 'Clôturé sans entrée de stock' : 'Reçue';
    return st || '—';
  }
  function _orderRowHtml(o, inModal) {
    var esc = MX.esc, SC = _SC();
    var resp = _isResp();
    var h = '<div class="ord-hist-row" data-order="' + esc(o.id) + '">';
    h += '<div class="ord-hist-line">';
    h += '<span class="ord-hist-num">' + esc(o.number || '—') + '</span>';
    h += '<span class="ord-hist-dt">' + _fmtDate(o.createdAt) + '</span>';
    h += '<span class="ord-hist-user">' + esc(o.user || '—') + '</span>';
    h += '<span class="ord-hist-badge" style="' + esc(_histStatusStyle(o.receiving ? 'delivering' : o.status)) + '">' + esc(_histStatusLabel(o.status, o)) + '</span>';
    h += '</div>';
    var nRc = (o.receipts || []).filter(function (r) { return r && r.kind !== 'administrative'; }).length;
    if (nRc) {
      var rem = SC.remainingByProduct(o), left = Object.keys(rem).reduce(function (s, k) { return s + rem[k]; }, 0);
      h += '<div class="ord-hist-info">' + nRc + ' réception' + (nRc > 1 ? 's' : '') + (left > 0 && o.status !== 'received' ? ' · reste ' + left + ' à recevoir' : '') + '</div>';
    }
    // Statut, réception, suppression : responsables uniquement (même
    // contrôle côté serveur, firestore.rules /orders).
    if (resp) {
      var a = '';
      var hasLines = SC.orderLines(o).length > 0;
      if (o.receiving) {
        a += '<button class="stk-btn stk-btn-primary ord-hist-rcv" onclick="' + (inModal ? 'MX.closeModal();' : '') + 'MX.Pages.Orders._openReceive(' + MX.jsArg(o.id) + ')"><i class="fas fa-rotate-right"></i> Reprendre la réception</button>';
      } else if (o.status !== 'received') {
        if (o.status === 'pending') a += '<button class="stk-btn stk-btn-ghost ord-hist-upd" data-status="ordered" onclick="MX.Pages.Orders._updOrderStatus(' + MX.jsArg(o.id) + ',\'ordered\')">Commandée</button>';
        if (o.status === 'pending' || o.status === 'ordered') a += '<button class="stk-btn stk-btn-ghost ord-hist-upd" data-status="delivering" onclick="MX.Pages.Orders._updOrderStatus(' + MX.jsArg(o.id) + ',\'delivering\')">En livraison</button>';
        if (hasLines) a += '<button class="stk-btn stk-btn-primary ord-hist-rcv" onclick="' + (inModal ? 'MX.closeModal();' : '') + 'MX.Pages.Orders._openReceive(' + MX.jsArg(o.id) + ')"><i class="fas fa-box-open"></i> Réceptionner</button>';
        a += '<button class="stk-btn stk-btn-ghost ord-hist-close" onclick="' + (inModal ? 'MX.closeModal();' : '') + 'MX.Pages.Orders._closeWithoutStock(' + MX.jsArg(o.id) + ')">Clôturer sans entrée de stock</button>';
      }
      a += '<button class="ord-hist-del" title="Supprimer le bon" aria-label="Supprimer le bon ' + esc(o.number || '') + '" onclick="' + (inModal ? 'MX.closeModal();' : '') + 'MX.Pages.Orders._deleteOrder(' + MX.jsArg(o.id) + ')"><i class="fas fa-trash"></i></button>';
      h += '<div class="ord-hist-acts">' + a + '</div>';
    }
    h += '</div>';
    return h;
  }
  function _renderHistory(orders) {
    var h = '<div class="ord-panel" style="margin-top:14px">';
    h += '<div class="ord-panel-ttl"><i class="fas fa-clipboard-list"></i> Bons de commande</div>';
    if (!orders || orders.length === 0) {
      h += '<div style="padding:20px;text-align:center;color:var(--text3);font-size:12px">Aucune commande</div>';
      h += '</div>';
      return h;
    }
    // Réceptions interrompues d'abord (reprise visible).
    var sorted = orders.slice().sort(function (a, b) { return (b.receiving ? 1 : 0) - (a.receiving ? 1 : 0); });
    h += '<div class="ord-hist-list">';
    sorted.slice(0, 5).forEach(function (o) { h += _orderRowHtml(o, false); });
    h += '</div>';
    if (orders.length > 5) {
      h += '<div style="padding:0 12px 12px">';
      h += '<button class="ord-hist-more" onclick="MX.Pages.Orders._showAllHistory()">Voir tous les bons (' + orders.length + ')</button>';
      h += '</div>';
    }
    h += '</div>';
    return h;
  }
  function _showAllHistory() {
    var orders = MX.state.orders || [];
    if (!orders.length) {
      MX.showModal({ title: 'Bons de commande', sub: '', body: '<p style="color:var(--text3);font-size:13px">Aucune commande enregistrée.</p>', actions: '<button class="modal-btn cancel" onclick="MX.closeModal()">Fermer</button>' });
      return;
    }
    var body = '<div class="ord-hist-list" style="max-height:60vh;overflow-y:auto">';
    orders.forEach(function (o) { body += _orderRowHtml(o, true); });
    body += '</div>';
    MX.showModal({ title: 'Bons de commande', sub: orders.length + ' bon' + (orders.length > 1 ? 's' : ''), body: body, actions: '<button class="modal-btn cancel" onclick="MX.closeModal()">Fermer</button>' });
  }
  function _updOrderStatus(id, status) {
    if (!_isResp()) return;
    if (status !== 'ordered' && status !== 'delivering') return;
    if (MX.DB && MX.DB.updateOrderStatus) {
      MX.DB.updateOrderStatus(id, status).then(function () {
        if (MX.toast) MX.toast('Statut : ' + _histStatusLabel(status));
        render();
      }).catch(function (e) { if (MX.toast) MX.toast('Erreur: ' + e.message, true); });
    }
  }

  // ── Réception PHYSIQUE d'un bon (responsables) : quantités réellement
  // reçues, modifiables ; reprise sans doublon (voir db.js:receiveOrder).
  function _orderById(id) { return (MX.state.orders || []).find(function (x) { return x.id === id; }) || null; }
  function _openReceive(orderId) {
    if (!_isResp()) { if (MX.toast) MX.toast('Réception réservée aux responsables', true); return; }
    var o = _orderById(orderId);
    if (!o) return;
    var SC = _SC();
    var resumed = !!(o.receiving && parseInt(o.receiving.n, 10) >= 1);
    var lines = SC.orderLines(o);
    var rem = SC.remainingByProduct(o), got = SC.receivedByProduct(o);
    var vals = {};
    if (resumed) {
      var rl = o.receiving.lines || {};
      Object.keys(rl).forEach(function (pid) { vals[pid] = String(SC.toQty(rl[pid])); });
    } else {
      lines.forEach(function (l) { vals[l.id] = String(rem[l.id] || 0); });
    }
    _rcv = { orderId: orderId, number: o.number || '', resumed: resumed, n: SC.nextReceiptNo(o), lines: lines, vals: vals, got: got, rem: rem, close: true, busy: false, result: null, err: '' };
    _rcv.close = _rcvAllCovered();
    _renderReceive();
  }
  function _rcvAllCovered() {
    if (!_rcv) return false;
    return _rcv.lines.every(function (l) { return _SC().toQty(_rcv.vals[l.id]) >= (_rcv.rem[l.id] || 0); });
  }
  function _renderReceive() {
    var esc = MX.esc, SC = _SC(), r = _rcv;
    if (!r) return;
    var body = '<div class="stk2-rcv">';
    body += '<div class="stk2-muted" style="margin-bottom:8px">' + (r.resumed
      ? '<b>Reprise de la réception n° ' + r.n + '</b> : les quantités enregistrées au démarrage sont rejouées ; les lignes déjà passées ne sont jamais ajoutées deux fois.'
      : 'Réception physique n° ' + r.n + ' : saisissez les quantités <b>réellement reçues</b>. Chaque ligne crée une entrée de stock (motif « Réception ' + esc(r.number) + ' »).') + '</div>';
    body += '<div class="stk2-rcv-list">';
    r.lines.forEach(function (l) {
      var p = _prodById(l.id);
      var res = r.result && r.result.lineState ? r.result.lineState[l.id] : '';
      body += '<div class="stk2-rcv-row' + (p ? '' : ' stk2-rcv-row--missing') + '" data-pid="' + esc(l.id) + '"' + (res ? ' data-state="' + esc(res) + '"' : '') + '>';
      body += '<span class="stk2-rcv-main"><b>' + esc(l.name || (p && p.name) || '—') + '</b><small>commandé ' + l.need + ' · déjà reçu ' + (r.got[l.id] || 0) + (p ? ' · stock ' + SC.toQty(p.qty) : ' · <span style="color:var(--red)">article supprimé</span>') + '</small></span>';
      if (r.resumed) {
        body += '<span class="stk2-rcv-fixed">' + esc(r.vals[l.id] || '0') + '</span>';
      } else {
        body += '<input class="stk2-rcv-qty" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="7" value="' + esc(r.vals[l.id] || '0') + '" oninput="MX.Pages.Orders._rcvInput(' + MX.jsArg(l.id) + ',this.value)"' + (p ? '' : ' disabled') + ' aria-label="Quantité reçue — ' + esc(l.name || '') + '">';
      }
      if (res) body += '<span class="stk2-rcv-state">' + (res === 'ok' ? '✓' : res === 'missing' ? 'ignoré' : '✗') + '</span>';
      body += '</div>';
    });
    body += '</div>';
    body += '<label class="stk2-rcv-close"><input id="stk2-rcv-closechk" type="checkbox"' + (r.close ? ' checked' : '') + ' onchange="MX.Pages.Orders._rcvClose(this.checked)"> Clôturer le bon après cette réception (tout est reçu)</label>';
    body += '<div id="stk2-rcv-prog" class="stk2-muted">' + (r.prog ? esc(r.prog) : '') + '</div>';
    body += '<div id="stk2-rcv-err" class="stk2-err" role="alert">' + (r.err ? esc(r.err) : '') + '</div>';
    body += '</div>';
    var actions = '<button class="modal-btn cancel" onclick="MX.Pages.Orders._rcvCancel()"' + (r.busy ? ' disabled' : '') + '>Fermer</button>'
      + '<button id="stk2-rcv-ok" class="modal-btn confirm" onclick="MX.Pages.Orders._rcvConfirm()"' + (r.busy ? ' disabled aria-busy="true"' : '') + '>'
      + (r.busy ? '<i class="fas fa-spinner fa-spin"></i> Enregistrement…' : (r.resumed || (r.result && !r.result.finished) ? 'Reprendre la réception' : 'Valider la réception')) + '</button>';
    MX.showModal({ title: 'Réception — ' + esc(r.number || 'bon'), sub: '', body: body, actions: actions });
  }
  function _rcvInput(pid, v) {
    if (!_rcv || _rcv.busy || _rcv.resumed) return;
    var s = String(v || '').replace(/[^\d]/g, '').slice(0, 7);
    _rcv.vals[pid] = s;
    var inp = document.querySelector('.stk2-rcv-row[data-pid="' + (window.CSS && CSS.escape ? CSS.escape(pid) : pid) + '"] .stk2-rcv-qty');
    if (inp && inp.value !== s) inp.value = s;
    // « Clôturer le bon » suit les quantités : coché seulement si tout le
    // reste à recevoir est couvert (modifiable ensuite par l'utilisateur).
    _rcv.close = _rcvAllCovered();
    var chk = document.getElementById('stk2-rcv-closechk'); if (chk) chk.checked = _rcv.close;
  }
  function _rcvClose(on) { if (_rcv) _rcv.close = !!on; }
  function _rcvCancel() { if (_rcv && _rcv.busy) return; _rcv = null; MX.closeModal(); render(); }
  function _rcvConfirm() {
    var r = _rcv;
    if (!r || r.busy) return;
    var SC = _SC();
    // Reprise (réception déjà démarrée, ici ou ailleurs) : lines = null →
    // les quantités enregistrées dans le bon font foi.
    var again = r.resumed || (r.result && !r.result.finished);
    var lines = null;
    if (!again) {
      lines = {};
      r.lines.forEach(function (l) { var q = SC.toQty(r.vals[l.id]); if (q > 0 && _prodById(l.id)) lines[l.id] = q; });
      if (!Object.keys(lines).length) { r.err = 'Saisissez au moins une quantité reçue.'; _renderReceive(); return; }
    }
    r.busy = true; r.err = ''; r.prog = 'Démarrage…';
    _renderReceive();
    MX.syncStart && MX.syncStart();
    var lineState = (r.result && r.result.lineState) || {};
    MX.DB.receiveOrder(r.orderId, lines, r.close, r.number, function (i, total, pid, state) {
      lineState[pid] = state;
      var pr = document.getElementById('stk2-rcv-prog'); if (pr) pr.textContent = i + ' / ' + total + ' ligne(s) traitée(s)';
    }).then(function (res) {
      MX.syncEnd && MX.syncEnd();
      r.busy = false;
      res.lineState = lineState;
      r.result = res; r.n = res.n;
      if (res.finished) {
        var nOk = Object.keys(res.done || {}).length;
        _rcv = null;
        MX.closeModal();
        if (MX.toast) MX.toast(res.already
          ? 'Réception n° ' + res.n + ' déjà terminée (autre appareil) ✓'
          : 'Réception n° ' + res.n + ' enregistrée ✓ (' + nOk + ' article' + (nOk > 1 ? 's' : '') + (res.skipped && res.skipped.length ? ', ' + res.skipped.length + ' supprimé(s) ignoré(s)' : '') + ')');
        render();
        return;
      }
      r.resumed = true;
      // Les quantités rejouées sont celles enregistrées au démarrage.
      var o = _orderById(r.orderId);
      if (o && o.receiving && o.receiving.lines) { r.vals = {}; Object.keys(o.receiving.lines).forEach(function (k) { r.vals[k] = String(SC.toQty(o.receiving.lines[k])); }); }
      r.prog = '';
      r.err = 'Réception interrompue : ' + res.failed.length + ' ligne(s) non enregistrée(s) (' + res.failed.map(function (f) { return f.message; }).slice(0, 2).join(' ; ') + '). Les lignes déjà passées sont conservées ; reprenez pour terminer (aucun doublon).';
      _renderReceive();
      render();
    }).catch(function (e) {
      MX.syncFail && MX.syncFail();
      r.busy = false; r.prog = '';
      r.err = e && (e.code === 'permission-denied' || /permission/i.test(e.message || ''))
        ? 'Refusé par le serveur (droits insuffisants ou session expirée). Rien n\'a été ajouté au stock par cette tentative.'
        : ((e && e.message) || 'Erreur inconnue');
      // Démarrée ailleurs entre-temps : bascule en reprise.
      var o = _orderById(r.orderId);
      if (o && o.receiving) r.resumed = true;
      _renderReceive();
    });
  }

  // ── Clôture ADMINISTRATIVE (ancien bon) : aucun mouvement de stock.
  // Confirmation explicite obligatoire (case à cocher + bouton dédié).
  function _closeWithoutStock(orderId) {
    if (!_isResp()) return;
    var o = _orderById(orderId);
    if (!o) return;
    var esc = MX.esc;
    var body = '<div class="stk2-err" style="display:block"><b>Aucune quantité ne sera ajoutée au stock.</b></div>'
      + '<p style="font-size:13px;line-height:1.5;margin:10px 0">Cette clôture marque le bon <b>' + esc(o.number || '') + '</b> comme reçu <b>sans réception physique</b>. À utiliser uniquement pour un ancien bon dont les articles ont déjà été saisis à la main. Pour une livraison réelle, utilisez « Réceptionner ».</p>'
      + '<label class="stk2-rcv-close"><input id="stk2-close-ack" type="checkbox" onchange="document.getElementById(\'stk2-close-ok\').disabled=!this.checked"> Je confirme : aucune entrée de stock ne doit être créée.</label>';
    var actions = '<button class="modal-btn cancel" onclick="MX.closeModal()">Annuler</button>'
      + '<button id="stk2-close-ok" class="modal-btn danger" disabled onclick="MX.Pages.Orders._closeWithoutStockConfirm(' + MX.jsArg(orderId) + ')">Clôturer sans entrée de stock</button>';
    MX.showModal({ title: 'Clôturer sans entrée de stock ?', sub: '', body: body, actions: actions });
  }
  function _closeWithoutStockConfirm(orderId) {
    var ack = document.getElementById('stk2-close-ack');
    if (!ack || !ack.checked) return;
    var b = document.getElementById('stk2-close-ok'); if (b) b.disabled = true;
    MX.DB.closeOrderWithoutStock(orderId).then(function (res) {
      MX.closeModal();
      if (MX.toast) MX.toast(res && res.already ? 'Ce bon était déjà clôturé.' : 'Bon clôturé sans entrée de stock');
      render();
    }).catch(function (e) {
      if (b) b.disabled = false;
      if (MX.toast) MX.toast('Erreur: ' + (e && e.message), true);
    });
  }

  // ══════════════════════════════════════════════════════════════════════
  // CRUD Produit (responsables) — champs essentiels + « Plus d'options »
  // ══════════════════════════════════════════════════════════════════════
  // ── Formulaire article : zone et famille ──
  // Revue I2 / I3 : le menu affiche TOUJOURS le classement actuel de
  // l'article — zone / famille non chargée ou inconnue comprise, ancien
  // libellé non classé (« à classer ») compris. Un menu laissé tel quel
  // n'écrit RIEN (voir _saveProd) : aucun classement modifié en silence.
  var KEEP = '__keep__';
  function _formZoneOf(p) {
    var TX = _TX(), zm = _zoneMap();
    if (p && p.zoneId) return p.zoneId;
    if (p) return KEEP;
    if (!p && _artLoc && zm[_artLoc] && TX.isActive(zm[_artLoc])) return _artLoc;
    return TX.ZONE_UNDEF_ID;
  }
  function _formFamOf(p) {
    var TX = _TX(), fm = _famMap();
    if (p && p.familyId) return p.familyId;
    if (p && String(p.category || '').trim()) return KEEP;
    if (!p && _artFam && fm[_artFam] && TX.isActive(fm[_artFam])) return _artFam;
    return '';
  }
  function _zoneOptionsHtml(sel, p) {
    var TX = _TX(), esc = MX.esc, zm = _zoneMap(), act = TX.activeRefs(MX.state.stockZones || []), o = '';
    if (sel === KEEP) o += '<option value="' + KEEP + '" selected>' + esc(String((p && p.location) || '').trim() || TX.ZONE_UNDEF_NAME) + ' (actuel, à classer)</option>';
    else if (sel && sel !== TX.ZONE_UNDEF_ID && !zm[sel]) o += '<option value="' + esc(sel) + '" selected>' + esc(String((p && p.location) || sel)) + ' (actuelle)</option>';
    // Ancien emplacement sans zone du même nom : peut devenir une zone.
    var lk = p && !p.zoneId && TX.normKey(p.location);
    if (lk && !(MX.state.stockZones || []).some(function (z) { return TX.normKey(z.name) === lk; })) o += '<option value="__legacy__">+ Créer la zone « ' + esc(TX.cleanName(p.location)) + ' »</option>';
    if (!act.some(function (z) { return z.id === TX.ZONE_UNDEF_ID; })) o += '<option value="' + TX.ZONE_UNDEF_ID + '"' + (sel === TX.ZONE_UNDEF_ID ? ' selected' : '') + '>' + esc(TX.ZONE_UNDEF_NAME) + '</option>';
    act.forEach(function (z) { o += '<option value="' + esc(z.id) + '"' + (sel === z.id ? ' selected' : '') + '>' + esc(z.name) + '</option>'; });
    if (sel && zm[sel] && !TX.isActive(zm[sel])) o += '<option value="' + esc(sel) + '" selected>' + esc(zm[sel].name) + ' (archivée)</option>';
    if (_isResp()) o += '<option value="__new__">+ Nouvelle zone…</option>';
    return o;
  }
  function _famOptionsHtml(sel, p) {
    var TX = _TX(), esc = MX.esc, fm = _famMap(), o = '';
    if (sel === KEEP) o += '<option value="' + KEEP + '" selected>' + esc(String(p.category).trim()) + ' (actuelle, à classer)</option>';
    else if (sel && !fm[sel]) o += '<option value="' + esc(sel) + '" selected>' + esc(String((p && p.category) || sel)) + ' (actuelle)</option>';
    o += '<option value=""' + (sel ? '' : ' selected') + '>' + esc(TX.NONE_LABEL) + '</option>';
    TX.activeRefs(MX.state.stockFamilies || []).forEach(function (f) { o += '<option value="' + esc(f.id) + '"' + (sel === f.id ? ' selected' : '') + '>' + esc(f.name) + '</option>'; });
    if (sel && fm[sel] && !TX.isActive(fm[sel])) o += '<option value="' + esc(sel) + '" selected>' + esc(fm[sel].name) + ' (archivée)</option>';
    if (_isResp()) o += '<option value="__new__">+ Nouvelle famille…</option>';
    return o;
  }
  function _formNew(which, v) {
    var inp = document.getElementById(which === 'zone' ? 'prod-zone-new' : 'prod-fam-new');
    if (!inp) return;
    inp.style.display = v === '__new__' ? '' : 'none';
    if (v === '__new__') inp.focus();
  }

  function _openProdModal(id) {
    var esc = MX.esc;
    var prods = MX.state.products || [];
    var p = id ? prods.find(function (x) { return x.id === id; }) : null;
    var suppliers = _getSuppliers();
    var L = 'style="font-size:11px;font-weight:600;color:var(--text2);display:block;margin-bottom:5px"';

    var title = p ? 'Modifier l\'article' : 'Nouvel article';
    var sub   = p ? ('Réf. ' + esc(p.ref || '—')) : 'Ajouter un article au stock';

    var f = '<div class="stk2-form">';
    f += '<div class="stk2-form-full"><label ' + L + ' for="prod-name">Désignation</label>';
    f += '<input id="prod-name" class="fi" type="text" placeholder="Nom de l\'article" value="' + esc(p ? p.name || '' : '') + '"></div>';

    // Familles et Zones V1 : zone principale obligatoire (« À définir » par
    // défaut), famille facultative (« Non classé »). Un ancien article non
    // migré est proposé dans la zone / la famille de même nom.
    var TX = _TX(), zSel = _formZoneOf(p), fSel = _formFamOf(p);
    f += '<div><label ' + L + ' for="prod-zone">Zone</label>';
    f += '<select id="prod-zone" class="fi" data-init="' + esc(zSel) + '" onchange="MX.Pages.Orders._formNew(\'zone\',this.value)">' + _zoneOptionsHtml(zSel, p) + '</select>';
    f += '<input id="prod-zone-new" class="fi stx-new" type="text" maxlength="' + TX.NAME_MAX + '" placeholder="Nom de la nouvelle zone" style="display:none"></div>';
    f += '<div><label ' + L + ' for="prod-fam">Famille</label>';
    f += '<select id="prod-fam" class="fi" data-init="' + esc(fSel) + '" onchange="MX.Pages.Orders._formNew(\'fam\',this.value)">' + _famOptionsHtml(fSel, p) + '</select>';
    f += '<input id="prod-fam-new" class="fi stx-new" type="text" maxlength="' + TX.NAME_MAX + '" placeholder="Nom de la nouvelle famille" style="display:none"></div>';
    if (p && !TX.isMigrated(p) && p.location) f += '<div class="stk2-form-full stx-opt">Ancien emplacement : « ' + esc(p.location) + ' » (conservé dans l\'historique de l\'article).</div>';


    f += '<div><label ' + L + ' for="prod-qty">Stock actuel</label>';
    // Article existant : quantité en lecture seule — toute modification passe
    // par « Corriger » (mouvement historisé dans stock_movements).
    if (p) {
      f += '<input id="prod-qty" class="fi" type="number" value="' + _qty(p) + '" disabled aria-describedby="prod-qty-help">';
      f += '<div id="prod-qty-help" style="font-size:10.5px;color:var(--text3);margin-top:4px"><a href="#" onclick="event.preventDefault();MX.Pages.Orders._openMove(' + MX.jsArg(id) + ',\'correction\')">Corriger le stock</a> (historisé).</div></div>';
    } else {
      f += '<input id="prod-qty" class="fi" type="number" min="0" inputmode="numeric" placeholder="0" value=""></div>';
    }
    f += '<div><label ' + L + ' for="prod-minqty">Minimum</label>';
    f += '<input id="prod-minqty" class="fi" type="number" min="0" inputmode="numeric" placeholder="0" value="' + (p ? _min(p) : '') + '"></div>';
    f += '<div><label ' + L + ' for="prod-maxqty">Maximum <span style="font-weight:400;color:var(--text3)">(objectif)</span></label>';
    f += '<input id="prod-maxqty" class="fi" type="number" min="0" inputmode="numeric" placeholder="' + (p ? 'Actuel : ' + _maxQty(p) : 'Ex: 20') + '" value="' + (p && p.maxQty !== undefined && p.maxQty !== null && p.maxQty !== '' ? parseInt(p.maxQty, 10) : '') + '"></div>';
    f += '</div>';

    f += '<details class="stk2-more"' + (p && (p.ref || p.supplier) ? '' : '') + '><summary>Plus d\'options</summary><div class="stk2-form">';
    f += '<div><label ' + L + ' for="prod-ref">Référence</label>';
    f += '<input id="prod-ref" class="fi" type="text" placeholder="Référence" value="' + esc(p ? p.ref || '' : '') + '"></div>';
    f += '<div class="stk2-form-full"><label ' + L + ' for="prod-supplier">Fournisseur</label>';
    f += '<input id="prod-supplier" class="fi" type="text" placeholder="Fournisseur" list="prod-supp-dl" value="' + esc(p ? p.supplier || '' : '') + '">';
    f += '<datalist id="prod-supp-dl">' + suppliers.map(function (s) { return '<option value="' + esc(s) + '">'; }).join('') + '</datalist></div>';
    // Ancien « Stock recommandé » : conservé (données), utilisé seulement si
    // le Maximum est vide (repli Maximum → Recommandé → 2 × Minimum).
    f += '<div class="stk2-form-full"><label ' + L + ' for="prod-recqty">Ancien stock recommandé <span style="font-weight:400;color:var(--text3)">(utilisé si Maximum vide)</span></label>';
    f += '<input id="prod-recqty" class="fi" type="number" min="0" inputmode="numeric" placeholder="—" value="' + (p && p.recQty ? parseInt(p.recQty, 10) : '') + '"></div>';
    f += '</div></details>';

    var actions = '';
    if (p) actions += '<button class="modal-btn danger" onclick="MX.Pages.Orders._delProd(' + MX.jsArg(id) + ')">Supprimer</button>';
    actions += '<button class="modal-btn cancel" onclick="MX.closeModal()">Annuler</button>';
    actions += '<button id="prod-save" class="modal-btn confirm" onclick="MX.Pages.Orders._saveProd(' + (id ? MX.jsArg(id) : 'null') + ')">' + (p ? 'Enregistrer' : 'Ajouter') + '</button>';

    MX.showModal({ title: title, sub: sub, body: f, actions: actions });
  }

  function _saveProd(id) {
    if (_prodSaving) return;
    var val = function (k) { var e = document.getElementById(k); return e ? e.value : ''; };
    var p = id ? _prodById(id) : null;
    var TX = _TX();
    var name = val('prod-name'), ref = val('prod-ref'), supplier = val('prod-supplier');
    var qty      = parseInt(val('prod-qty') || '0', 10);
    var minQty   = parseInt(val('prod-minqty') || '0', 10);
    var maxRaw   = val('prod-maxqty');
    var recRaw   = val('prod-recqty');

    if (!name.trim()) { if (MX.toast) MX.toast('Le nom est obligatoire', true); return; }
    if (isNaN(qty) || qty < 0) qty = 0;
    if (isNaN(minQty) || minQty < 0) minQty = 0;

    // Zone (obligatoire) et famille (facultative), éventuellement créées ici.
    // Revue I2 / I3 : un menu laissé tel quel n'écrit AUCUN champ de
    // classement (article existant) ; seul un choix explicite le modifie.
    var zones = MX.state.stockZones || [], fams = MX.state.stockFamilies || [];
    var loaded = Array.isArray(MX.state.stockZones) && Array.isArray(MX.state.stockFamilies);
    var taken = TX.indexById(zones.concat(fams));
    var init = function (k) { var e = document.getElementById(k); return e ? String(e.getAttribute('data-init') || '') : ''; };
    var zoneSel = val('prod-zone') || TX.ZONE_UNDEF_ID, famSel = val('prod-fam') || '';
    var zoneTouched = !p || zoneSel !== init('prod-zone'), famTouched = !p || famSel !== init('prod-fam');
    if (zoneSel === KEEP) zoneTouched = false;
    if (famSel === KEEP) famTouched = false;
    if ((zoneTouched && (zoneSel === '__new__' || zoneSel === '__legacy__')) || (famTouched && famSel === '__new__')) {
      if (!loaded) { if (MX.toast) MX.toast('Familles et zones pas encore chargées : réessayez dans un instant.', true); return; }
    }
    var pre = [], zoneId = zoneSel, famId = famSel, zoneName, famName;
    var data = { name: name.trim(), ref: ref.trim(), minQty: minQty, supplier: supplier.trim() };
    if (zoneTouched) {
      if (zoneId === '__new__' || zoneId === '__legacy__') {
        var zn = zoneId === '__legacy__' ? String((p && p.location) || '') : val('prod-zone-new'), ze = TX.validateName(zn, zones, null, 'zone');
        if (ze) { if (MX.toast) MX.toast('Zone : ' + ze, true); return; }
        zoneName = TX.cleanName(zn); zoneId = TX.newId('zone', zn, taken); taken[zoneId] = 1;
        pre.push(function () { return MX.DB.createStockRef('zone', zoneId, { name: zoneName, order: TX.nextOrder(zones), active: true }); });
      } else {
        var z = _zoneMap()[zoneId];
        if (!z && zoneId !== TX.ZONE_UNDEF_ID) { if (MX.toast) MX.toast('Zone introuvable : rechargez la page.', true); return; }
        zoneName = z ? z.name : TX.ZONE_UNDEF_NAME;
        if (zoneId === TX.ZONE_UNDEF_ID && !z) pre.push(function () { return MX.DB.ensureUndefZone(); });
      }
      data.zoneId = zoneId; data.location = zoneName;
      // Ancien emplacement : conservé tel quel, une seule fois.
      var oldLoc = p && !p.zoneId && !p.legacyLocation ? TX.legacyLabel(p.location) : '';
      if (oldLoc) data.legacyLocation = oldLoc;
    }
    if (famTouched) {
      if (famId === '__new__') {
        var fnm = val('prod-fam-new'), fe = TX.validateName(fnm, fams, null, 'family');
        if (fe) { if (MX.toast) MX.toast('Famille : ' + fe, true); return; }
        famName = TX.cleanName(fnm); famId = TX.newId('fam', fnm, taken);
        pre.push(function () { return MX.DB.createStockRef('family', famId, { name: famName, order: TX.nextOrder(fams), active: true, color: TX.COLORS[fams.length % TX.COLORS.length], icon: 'tag' }); });
      } else if (famId) {
        var fm = _famMap()[famId];
        if (!fm) { if (MX.toast) MX.toast('Famille introuvable : rechargez la page.', true); return; }
        famName = fm.name;
      } else famName = '';
      data.familyId = famId; data.category = famName;
      var oldCat = p && !p.familyId && !p.legacyCategory ? TX.legacyLabel(p.category) : '';
      if (oldCat) data.legacyCategory = oldCat;
    }
    data.maxQty = (maxRaw !== undefined && maxRaw !== null && maxRaw !== '') ? Math.max(0, parseInt(maxRaw, 10) || 0) : null;
    // recQty : écrit seulement s'il est saisi, ou s'il existait (donnée
    // historique jamais ajoutée ni effacée sans action explicite).
    if (recRaw !== '' || (p && p.recQty !== undefined)) {
      var rq = parseInt(recRaw || '0', 10);
      data.recQty = isNaN(rq) || rq < 0 ? 0 : rq;
    }

    // Verrou posé APRÈS toutes les validations synchrones (un refus de
    // saisie laisse le bouton actif) et AVANT la première opération
    // asynchrone : contrôle d'inventaire, fiches, puis une seule écriture.
    _prodSaving = true;
    var btn = document.getElementById('prod-save'); if (btn) btn.disabled = true;
    var release = function () { _prodSaving = false; var b = document.getElementById('prod-save'); if (b) b.disabled = false; };
    var done = function () { release(); MX.closeModal(); if (MX.toast) MX.toast(id ? 'Article mis à jour ✓' : 'Article ajouté ✓'); render(); };
    var fail = function (e) { release(); if (MX.toast) MX.toast('Erreur: ' + e.message, true); };
    // Modification : la quantité n'est JAMAIS écrite ici (voir « Corriger »).
    // Revue I1 : zone / libellé changé pendant un inventaire en cours qui
    // compte cet article → refusé avant toute écriture.
    var guard = (id && ('zoneId' in data) && MX.DB.checkTaxConflicts)
      ? Promise.resolve().then(function () { return MX.DB.checkTaxConflicts([{ id: id, set: { zoneId: data.zoneId, location: data.location } }]).then(function (conf) { if (conf.length) throw new Error(TX.checkConflictMessage(conf)); }); })
      : Promise.resolve();
    // Fiches à créer (zone / famille) : seulement APRÈS ce contrôle.
    guard.then(function () { return pre.reduce(function (acc, fn) { return acc.then(fn); }, Promise.resolve()); }).then(function () { return id ? MX.DB.updateProduct(id, data) : MX.DB.createProductWithStock(data, qty); }).then(done).catch(fail);
  }

  function _delProd(id) {
    var p = _prodById(id);
    var name = p ? p.name : id;
    if (!confirm('Supprimer "' + name + '" ? Cette action est irréversible.')) return;
    MX.DB.deleteProduct(id).then(function () {
      MX.closeModal();
      _ordExcl.delete(id); _ordExtra.delete(id); delete _ordQty[id];
      if (MX.toast) MX.toast('Article supprimé');
      render();
    }).catch(function (e) { if (MX.toast) MX.toast('Erreur: ' + e.message, true); });
  }

  function _deleteOrder(id) {
    var orders = MX.state.orders || [];
    var o = orders.find(function (x) { return x.id === id; });
    var label = o ? (o.number || 'cette commande') : 'cette commande';
    MX.showModal(
      'Supprimer ' + label + ' ?',
      'La commande sera définitivement supprimée. Cette action est irréversible.',
      [
        { label: 'Supprimer', cls: 'danger', fn: function () {
          if (MX.DB && MX.DB.deleteOrder) {
            MX.DB.deleteOrder(id).then(function () {
              if (MX.toast) MX.toast(label + ' supprimée');
              render();
            }).catch(function (e) { if (MX.toast) MX.toast('Erreur: ' + e.message, true); });
          }
        }},
        { label: 'Annuler', cls: 'cancel' }
      ]
    );
  }

  function _export() {
    var prods = MX.state.products || [];
    var TX = _TX(), fm = _famMap(), zm = _zoneMap();
    var rows = [['ID', 'Nom', 'Référence', 'Famille', 'Zone', 'Stock', 'Min', 'Max', 'À commander', 'Statut', 'Fournisseur', 'Statut commande', 'Ancienne catégorie', 'Ancien emplacement']];
    prods.forEach(function (p) {
      // Ancien article pas encore classé : catégorie / emplacement d'origine
      // exportés (colonnes Famille / Zone marquées « à classer » et colonnes
      // « Ancienne … ») — rien ne disparaît avant la migration.
      var zl = TX.zoneLabel(p, zm) + (!TX.isMigrated(p) && String(p.location || '').trim() ? ' (à classer)' : '');
      rows.push([p.id || '', p.name || '', p.ref || '', TX.familyDisplay(p, fm), zl, _qty(p), _min(p), _maxQty(p), _needMax(p), SM[_statusMax(p)].label, p.supplier || '', p.orderStatus || '', TX.legacyCategoryOf(p), TX.legacyLocationOf(p)]);
    });
    // Cellules neutralisées contre l'injection de formules (StockCore.csvCell).
    var cell = _SC().csvCell;
    var csv = rows.map(function (r) { return r.map(cell).join(','); }).join('\r\n');
    var blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'stock-' + new Date().toISOString().slice(0, 10) + '.csv';
    a.click();
    URL.revokeObjectURL(url);
    if (MX.toast) MX.toast('Export CSV téléchargé ✓');
  }

  function updateQty(id, val) {
    var qty = parseInt(val, 10);
    if (isNaN(qty)) return;
    // API publique conservée (aucun appelant actuel) : passe désormais par
    // une correction historisée au lieu d'une écriture directe non tracée.
    if (MX.DB && MX.DB.applyStockMovement) {
      MX.syncStart && MX.syncStart();
      MX.DB.applyStockMovement(id, 'correction', qty, '').then(function () { MX.syncEnd && MX.syncEnd(); }).catch(function (e) { MX.syncFail && MX.syncFail(); console.error(e); });
    }
  }

  // ══════════════════════════════════════════════════════════════════════
  function _goTab(tab) {
    if (_tab === 'scan' && tab !== 'scan') _scanStop();
    // Quitter l'inventaire en cours ne le perd pas : le brouillon est en base
    // et reste proposé en reprise (bandeau « Reprendre »).
    if (tab !== 'check' && tab !== 'scan' && tab !== 'manual' && tab !== 'inventaire') _check = null;
    _goTabNoRender(tab);
    render();
  }

  window.MX = window.MX || {};
  window.MX.Pages = window.MX.Pages || {};
  window.MX.Pages.Orders = {
    render: render,
    updateQty: updateQty,
    _goTab: _goTab,
    _toggleSel: _toggleSel,
    _setPdfSupp: function (v) { _pdfSupp = String(v == null ? '' : v); },
    _setPdfNote: function (v) { _pdfNote = String(v == null ? '' : v); },
    _setOrdSupp: _setOrdSupp,
    _setOrdQty: _setOrdQty,
    _ordAddToggle: _ordAddToggle,
    _ordAddSearch: _ordAddSearch,
    _ordAdd: _ordAdd,
    _generatePDF: _generatePDF,
    _retrySave: _retrySave,
    _openProdModal: _openProdModal,
    _saveProd: _saveProd,
    _delProd: _delProd,
    _updOrderStatus: _updOrderStatus,
    _deleteOrder: _deleteOrder,
    _showAllHistory: _showAllHistory,
    _openReceive: _openReceive,
    _rcvInput: _rcvInput,
    _rcvClose: _rcvClose,
    _rcvCancel: _rcvCancel,
    _rcvConfirm: _rcvConfirm,
    _closeWithoutStock: _closeWithoutStock,
    _closeWithoutStockConfirm: _closeWithoutStockConfirm,
    _export: _export,
    _startCheck: _startCheck,
    _resumeCheck: _resumeCheck,
    _cancelCheck: _cancelCheck,
    _validateCheck: _validateCheck,
    _resumeValidation: _resumeValidation,
    _viewCheckDetail: _viewCheckDetail,
    _ckStep: _ckStep,
    _checkLater: _checkLater,
    _scanStart: _scanStart,
    _scanCancel: _scanCancel,
    _onScanResult: _onScanResult,
    _scopeInfo: _scopeInfo,
    _rerender: render,
    _onArtSearch: _onArtSearch,
    _setArtFilter: _setArtFilter,
    _setArtLoc: _setArtLoc,
    _showLoc: _showLoc,
    _openLocPicker: _openLocPicker,
    _openFamPicker: _openFamPicker,
    _setArtFam: _setArtFam,
    _toggleGroup: _toggleGroup,
    _toggleSelMode: _toggleSelMode,
    _toggleArtSel: _toggleArtSel,
    _selAll: _selAll,
    _selMove: _selMove,
    _formNew: _formNew,
    _setOrdFam: _setOrdFam,
    _openPicker: _openPicker,
    _pickSearch: _pickSearch,
    _pickChoose: _pickChoose,
    _openArticle: _openArticle,
    _openMove: _openMove,
    _mvInput: _mvInput,
    _mvStep: _mvStep,
    _mvType: _mvType,
    _mvReason: _mvReason,
    _mvMotif: _mvMotif,
    _mvCancel: _mvCancel,
    _mvConfirm: _mvConfirm,
    _loadMovs: _loadMovs,
    // Exposée pour réutilisation par l'Accueil (cockpit) : mêmes règles que
    // celles affichées ici (_statusMax), aucune formule dupliquée. Un produit
    // doit avoir été contrôlé au moins une fois (lastCheckAt) pour être
    // considéré fiable.
    getCriticalProducts: function () {
      return (MX.state.products || []).filter(function (p) { return _controlled(p) && _statusMax(p) === 'order'; });
    },
  };
})();
