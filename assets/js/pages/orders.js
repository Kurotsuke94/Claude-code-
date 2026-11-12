(function () {
  // ── Onglet courant (piloté par MX.showOrdersTab depuis la sidebar) ──
  let _tab = 'articles';

  // ── Filtres / recherche (onglets Produits / À commander) ──
  let _filter  = 'all';
  let _search  = '';
  let _sel     = new Set();
  let _pdfInc  = { rupture: true, seuil: true, sous_rec: false, manual: false };
  let _pdfSupp = '';
  let _pdfNote = '';

  // ── État des lieux en cours (local) ──
  // { id, location, mode:'all'|'category'|'location', counts:{productId:string} }
  let _check = null;
  // Verrou local de validation (correctif P1) : un seul appel serveur par
  // validation, quels que soient les appuis répétés.
  let _validating = false;
  // Reprises en cours (par état des lieux) : un seul appel à la fois.
  const _resuming = {};
  let _checkErr = '';
  let _draftTimer = null;

  // ── Scanner QR (BarcodeDetector natif) ──
  let _scan = { active: false, stream: null, raf: null, detector: null, error: '' };

  const _CATEGORIES = ['Éclairage', 'Électrique', 'Mécanique', 'Filtration', 'Lubrifiants', 'Plomberie', 'Consommables', 'Autre'];

  // ══════════════════════════════════════════════════════════════════════
  // HELPERS — logique produit existante (conservée pour la commande fournisseur)
  // ══════════════════════════════════════════════════════════════════════
  function _qty(p)  { return parseInt(p.qty    || 0, 10); }
  function _min(p)  { return parseInt(p.minQty || 0, 10); }
  function _rec(p)  { return p.recQty ? parseInt(p.recQty, 10) : _min(p) * 2; }
  function _need(p) { return Math.max(0, _rec(p) - _qty(p)); }
  function _status(p) {
    var q = _qty(p), m = _min(p), r = _rec(p);
    if (q <= 0)  return 'rupture';
    if (q <= m)  return 'seuil';
    if (q < r)   return 'sous_rec';
    return 'ok';
  }
  var SC = {
    rupture:  { label: 'Rupture',           col: 'var(--red)',    dim: 'var(--red-dim)',    brd: 'var(--red-border)' },
    seuil:    { label: 'Sous le seuil',     col: 'var(--red)',    dim: 'var(--red-dim)',    brd: 'var(--red-border)' },
    sous_rec: { label: 'Sous recommandé',   col: 'var(--orange)', dim: 'var(--orange-dim)', brd: 'var(--orange-border)' },
    ok:       { label: 'Stock optimal',     col: 'var(--green)',  dim: 'var(--green-dim)',  brd: 'var(--green-border)' },
  };

  // ── NOUVEAU : stock maximum + calcul "à commander" (mockup Stock v2) ──
  // maxQty est un champ additif optionnel. Repli sur l'existant pour les
  // anciens produits qui ne l'ont jamais renseigné — aucune migration requise.
  function _maxQty(p) {
    if (p.maxQty !== undefined && p.maxQty !== null && p.maxQty !== '') return parseInt(p.maxQty, 10);
    if (p.recQty) return parseInt(p.recQty, 10);
    return _min(p) * 2;
  }
  function _needMax(p, counted) {
    var c = (counted === undefined || counted === null) ? _qty(p) : counted;
    return Math.max(0, _maxQty(p) - c);
  }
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

  function _filtered() {
    var prods = (MX.state.products || []);
    var s = _search.trim().toLowerCase();
    return prods.filter(function (p) {
      if (s) {
        var hay = [p.name, p.ref, p.location, p.category, p.supplier].map(function (x) { return (x || '').toLowerCase(); }).join(' ');
        if (hay.indexOf(s) === -1) return false;
      }
      if (_filter === 'all')           return true;
      if (_filter === 'toorder')       return _needMax(p) > 0;
      if (_filter === 'low')           return _controlled(p) && _qty(p) <= _min(p);
      if (_filter === 'uncontrolled')  return !_controlled(p);
      return true;
    });
  }

  function _pdfItems() {
    var prods = (MX.state.products || []);
    var out = [];
    prods.forEach(function (p) {
      var st = _status(p);
      if (_pdfInc.rupture  && st === 'rupture')   { out.push(p); return; }
      if (_pdfInc.seuil    && st === 'seuil')     { out.push(p); return; }
      if (_pdfInc.sous_rec && st === 'sous_rec')  { out.push(p); return; }
      if (_pdfInc.manual   && _sel.has(p.id))     { out.push(p); return; }
    });
    var seen = new Set();
    return out.filter(function (p) { if (seen.has(p.id)) return false; seen.add(p.id); return true; });
  }

  function _countByStatus(st) { return (MX.state.products || []).filter(function (p) { return _status(p) === st; }).length; }
  function _countOrdered()  { return (MX.state.products || []).filter(function (p) { return p.orderStatus === 'ordered' || p.orderStatus === 'delivering'; }).length; }
  function _countReceived() { return (MX.state.products || []).filter(function (p) { return p.orderStatus === 'received'; }).length; }

  function _getSuppliers() {
    var seen = new Set(), out = [];
    (MX.state.products || []).forEach(function (p) { if (p.supplier && !seen.has(p.supplier)) { seen.add(p.supplier); out.push(p.supplier); } });
    (MX.state.orders   || []).forEach(function (o) { if (o.supplier && !seen.has(o.supplier)) { seen.add(o.supplier); out.push(o.supplier); } });
    return out;
  }
  function _getLocations() {
    var seen = new Set(), out = [];
    (MX.state.products || []).forEach(function (p) { if (p.location && !seen.has(p.location)) { seen.add(p.location); out.push(p.location); } });
    return out.sort(function (a, b) { return a.localeCompare(b); });
  }
  function _productsAt(loc) { return (MX.state.products || []).filter(function (p) { return p.location === loc; }); }
  function _productsByCategory(cat) { return (MX.state.products || []).filter(function (p) { return p.category === cat; }); }

  // Attribution utilisateur — même logique que _author() dans consommations.js.
  // MX.state.adminUser est déjà garanti non-anonyme (voir auth.js), donc une
  // session anonyme (bootstrap PIN) n'est jamais confondue avec un Admin ici.
  function _stkUser() {
    var cu = MX.state.currentUser, ad = MX.state.adminUser;
    if (cu) return { userId: cu.id || null, userName: cu.name || 'Utilisateur' };
    if (ad) return { userId: ad.uid || null, userName: (ad.email || 'Admin').split('@')[0] };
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

  // ══════════════════════════════════════════════════════════════════════
  // ÉTAT DES LIEUX — semaine en cours, zones, progression (Vue d'ensemble)
  // ══════════════════════════════════════════════════════════════════════
  function _weekLabel() { return (window.MX && MX.mkWeekLabel) ? MX.mkWeekLabel() : ''; }

  function _weekChecks() {
    var w = _weekLabel();
    return (MX.state.stockChecks || []).filter(function (c) { return c.semaine === w; });
  }
  function _myInProgressCheck() {
    var list = MX.state.stockChecks || [];
    var found = null;
    list.forEach(function (c) {
      if (c.status === 'in_progress' && (!found || (c.createdAt && found.createdAt && c.createdAt.seconds > found.createdAt.seconds))) found = c;
    });
    return found;
  }
  function _lastDoneCheck() {
    var list = (MX.state.stockChecks || []).filter(function (c) { return c.status === 'done'; });
    if (!list.length) return null;
    return list[0]; // déjà trié desc par createdAt (listenStockChecks)
  }
  function _weekStats() {
    var locations = _getLocations();
    var totalZones = locations.length;
    var wChecks = _weekChecks().filter(function (c) { return c.status === 'done'; });
    var doneLocs = new Set(wChecks.map(function (c) { return c.location; }));
    var checkedProducts = wChecks.reduce(function (s, c) { return s + (c.checkedProducts || 0); }, 0);
    var productsToOrder = (MX.state.products || []).filter(function (p) { return _needMax(p) > 0; }).length;
    return {
      totalZones: totalZones,
      checkedZones: doneLocs.size,
      pendingZones: Math.max(0, totalZones - doneLocs.size),
      checkedProducts: checkedProducts,
      productsToOrder: productsToOrder,
      totalProducts: (MX.state.products || []).length,
      pct: totalZones ? Math.round((doneLocs.size / totalZones) * 100) : 0
    };
  }

  // ══════════════════════════════════════════════════════════════════════
  // RENDER — routeur principal
  // ══════════════════════════════════════════════════════════════════════
  // ── Vues (refonte Stock v2) : 3 vues + « Gérer » (responsables) ──
  // Les anciens identifiants d'onglet (sidebar, liens existants, tests)
  // restent acceptés et sont ramenés à la vue correspondante.
  var _VIEW_OF = {
    overview: 'articles', articles: 'articles',
    check: 'inventaire', scan: 'inventaire', manual: 'inventaire', history: 'inventaire', inventaire: 'inventaire',
    toorder: 'commandes', commandes: 'commandes',
    products: 'gerer', locations: 'gerer', suppliers: 'gerer', settings: 'gerer', movements: 'gerer', gerer: 'gerer',
  };
  var _GER_OF = { products: 'products', locations: 'locations', suppliers: 'suppliers', settings: 'settings', movements: 'movements' };
  var _gerSub   = 'products';
  var _artFilter = 'all';   // all | low | toorder | unctrl
  var _artLoc    = '';      // emplacement sélectionné ('' = tous)
  var _artSearch = '';
  var _movs = null, _movsErr = '';
  var _mv = null;           // mouvement en cours de saisie { id, type, val, before }

  function _SC() { return MX.StockCore; }
  function _isResp() { return !!(MX.Auth && MX.Auth.canSeeAll && MX.Auth.canSeeAll()); }
  function _view() {
    var v = _VIEW_OF[_tab] || 'articles';
    if (v === 'gerer' && !_isResp()) v = 'articles';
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
      case 'gerer':      h += _renderGerer(); break;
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
    h += '</div>';
    var tabs = [
      { id: 'articles',   l: 'Articles',   i: 'fa-boxes-stacked' },
      { id: 'inventaire', l: 'Inventaire', i: 'fa-clipboard-check' },
      { id: 'commandes',  l: 'Commandes',  i: 'fa-cart-shopping', n: nOrd },
    ];
    if (_isResp()) tabs.push({ id: 'gerer', l: 'Gérer', i: 'fa-gear' });
    h += '<nav class="stk2-nav" role="tablist">';
    tabs.forEach(function (t) {
      var on = v === t.id;
      h += '<button class="stk2-nav-btn' + (on ? ' on' : '') + '" role="tab" aria-selected="' + on + '" data-view="' + t.id + '" onclick="MX.Pages.Orders._goTab(\'' + t.id + '\')">';
      h += '<i class="fas ' + t.i + '"></i><span>' + t.l + '</span>' + (t.n ? '<b class="stk2-nav-cnt">' + t.n + '</b>' : '') + '</button>';
    });
    h += '</nav>';
    return h;
  }

  // ══════════════════════════════════════════════════════════════════════
  // VUE : Articles — recherche, filtres en puces, lignes compactes + / −
  // ══════════════════════════════════════════════════════════════════════
  function _artList() {
    var q = (_artSearch || '').trim().toLowerCase();
    var SC = _SC();
    return (MX.state.products || []).filter(function (p) {
      if (_artLoc && (p.location || '') !== _artLoc) return false;
      if (_artFilter === 'low' && !SC.isLow(p)) return false;
      if (_artFilter === 'toorder' && !(_needMax(p) > 0)) return false;
      if (_artFilter === 'unctrl' && _controlled(p)) return false;
      if (q) {
        var hay = [p.name, p.ref, p.location, p.category, p.supplier].map(function (x) { return String(x || '').toLowerCase(); }).join(' ');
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
    var h = '<div class="stk2-search"><i class="fas fa-magnifying-glass"></i>';
    h += '<input id="stk2-q" type="search" enterkeyhint="search" autocomplete="off" placeholder="Rechercher un article, une référence, un emplacement…" value="' + esc(_artSearch) + '" oninput="MX.Pages.Orders._onArtSearch(this.value)" aria-label="Rechercher un article">';
    if (_artSearch) h += '<button class="stk2-search-x" aria-label="Effacer la recherche" onclick="MX.Pages.Orders._onArtSearch(\'\');MX.Pages.Orders._rerender()"><i class="fas fa-xmark"></i></button>';
    h += '</div>';

    function chip(key, label, n, tone) {
      var on = _artFilter === key;
      return '<button class="stk2-chip' + (on ? ' on' : '') + (tone ? ' stk2-chip--' + tone : '') + '" data-filter="' + key + '" onclick="MX.Pages.Orders._setArtFilter(\'' + key + '\')">' + label + ' <b>' + n + '</b></button>';
    }
    h += '<div class="stk2-chips">';
    h += chip('all', 'Tous', prods.length);
    h += chip('low', 'Stock faible', prods.filter(function (p) { return SC.isLow(p); }).length, 'low');
    h += chip('toorder', 'À commander', prods.filter(function (p) { return _needMax(p) > 0; }).length, 'warn');
    var nU = prods.filter(function (p) { return !_controlled(p); }).length;
    if (nU) h += chip('unctrl', 'Non contrôlés', nU);
    h += '</div>';

    var locs = _getLocations();
    if (locs.length) {
      h += '<div class="stk2-chips stk2-chips--loc" aria-label="Emplacements">';
      h += '<button class="stk2-chip stk2-chip--loc' + (!_artLoc ? ' on' : '') + '" onclick="MX.Pages.Orders._setArtLoc(\'\')"><i class="fas fa-location-dot"></i> Tous les emplacements</button>';
      locs.forEach(function (l) {
        h += '<button class="stk2-chip stk2-chip--loc' + (_artLoc === l ? ' on' : '') + '" onclick="MX.Pages.Orders._setArtLoc(' + esc(JSON.stringify(l)) + ')">' + esc(l) + '</button>';
      });
      h += '</div>';
    }
    h += '<div id="stk2-list" class="stk2-list">' + _renderArtRows() + '</div>';
    if (_isResp()) h += '<button class="stk2-fab" onclick="MX.Pages.Orders._openProdModal(null)" aria-label="Ajouter un article"><i class="fas fa-plus"></i></button>';
    return h;
  }

  function _renderArtRows() {
    var esc = MX.esc, SC = _SC();
    var list = _artList();
    if (!list.length) {
      return '<div class="stk-empty"><i class="fas fa-box-open" style="font-size:26px"></i><span>' + ((MX.state.products || []).length ? 'Aucun article ne correspond' : 'Aucun article en stock') + '</span></div>';
    }
    var h = '';
    list.forEach(function (p) {
      var q = SC.toQty(p.qty), tone = _artTone(p), id = esc(p.id);
      var meta = [];
      if (p.location) meta.push('<i class="fas fa-location-dot"></i> ' + esc(p.location));
      if (p.ref) meta.push(esc(p.ref));
      h += '<div class="stk2-row stk2-row--' + tone + '" data-pid="' + id + '">';
      h += '<button class="stk2-row-main" onclick="MX.Pages.Orders._openArticle(\'' + id + '\')" aria-label="Détail de ' + esc(p.name || 'l\'article') + '">';
      h += '<span class="stk2-row-name">' + esc(p.name || '—') + (_controlled(p) ? '' : ' <span class="stk2-tag">non contrôlé</span>') + '</span>';
      h += '<span class="stk2-row-meta">' + (meta.join(' · ') || '&nbsp;') + '</span></button>';
      h += '<div class="stk2-ctrl">';
      h += '<button class="stk2-step" data-act="retrait" aria-label="Retirer" onclick="MX.Pages.Orders._openMove(\'' + id + '\',\'retrait\')"' + (q <= 0 ? ' disabled' : '') + '><i class="fas fa-minus"></i></button>';
      h += '<span class="stk2-qty" data-qty="' + q + '"><b>' + q + '</b><small>min ' + _min(p) + '</small></span>';
      h += '<button class="stk2-step stk2-step--plus" data-act="ajout" aria-label="Ajouter" onclick="MX.Pages.Orders._openMove(\'' + id + '\',\'ajout\')"><i class="fas fa-plus"></i></button>';
      h += '</div></div>';
    });
    return h;
  }

  function _onArtSearch(v) {
    _artSearch = String(v || '');
    var list = document.getElementById('stk2-list');
    if (list) list.innerHTML = _renderArtRows(); else render();
  }
  function _setArtFilter(f) { _artFilter = f; render(); }
  function _setArtLoc(l) { _artLoc = l || ''; render(); }
  function _showLoc(l) { _artLoc = l || ''; _artFilter = 'all'; _artSearch = ''; _tab = 'articles'; render(); }

  // ── Fiche article (consultation + actions + derniers mouvements) ──
  function _openArticle(id) {
    var esc = MX.esc, SC = _SC();
    var p = (MX.state.products || []).find(function (x) { return x.id === id; });
    if (!p) return;
    var resp = _isResp();
    var rows = [
      ['Stock actuel', '<b class="stk2-big">' + SC.toQty(p.qty) + '</b>'],
      ['Minimum', _min(p)], ['Maximum', _maxQty(p)],
      ['À commander', _needMax(p) > 0 ? '<b style="color:var(--red)">' + _needMax(p) + '</b>' : '—'],
      ['Emplacement', p.location ? esc(p.location) : '—'], ['Référence', p.ref ? esc(p.ref) : '—'],
      ['Fournisseur', p.supplier ? esc(p.supplier) : '—'], ['Dernier inventaire', _controlled(p) ? _fmtDateTime(p.lastCheckAt) : 'jamais'],
    ];
    var body = '<div class="stk2-info">';
    rows.forEach(function (r) { body += '<div class="stk2-info-row"><span>' + r[0] + '</span><span>' + r[1] + '</span></div>'; });
    body += '</div><div class="stk2-info-acts">';
    body += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._openMove(\'' + esc(id) + '\',\'retrait\')"' + (SC.toQty(p.qty) <= 0 ? ' disabled' : '') + '><i class="fas fa-minus"></i> Retirer</button>';
    body += '<button class="stk-btn stk-btn-primary" onclick="MX.Pages.Orders._openMove(\'' + esc(id) + '\',\'ajout\')"><i class="fas fa-plus"></i> Ajouter</button>';
    if (resp) {
      body += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._openMove(\'' + esc(id) + '\',\'correction\')"><i class="fas fa-equals"></i> Corriger</button>';
      body += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._openProdModal(\'' + esc(id) + '\')"><i class="fas fa-pen"></i> Modifier la fiche</button>';
    }
    body += '</div><div class="stk2-sec-ttl">Derniers mouvements</div><div id="stk2-art-movs" class="stk2-movs"><div class="stk2-muted"><i class="fas fa-spinner fa-spin"></i> Chargement…</div></div>';
    MX.showModal({ title: esc(p.name || 'Article'), sub: p.category ? esc(p.category) : '', body: body, actions: '<button class="modal-btn cancel" onclick="MX.closeModal()">Fermer</button>' });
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
    var h = '';
    list.forEach(function (m) {
      var t = SC.TYPES[m.type] || { label: m.type, sign: '' };
      var d = typeof m.delta === 'number' ? m.delta : 0;
      var cls = d > 0 ? 'plus' : (d < 0 ? 'minus' : 'eq');
      h += '<div class="stk2-mov stk2-mov--' + cls + '">';
      h += '<span class="stk2-mov-delta">' + (d > 0 ? '+' : '') + d + '</span>';
      h += '<span class="stk2-mov-body"><b>' + esc(t.label) + '</b>' + (withProduct ? ' · ' + esc(m.productName || '') : '') + ' · ' + m.qtyBefore + ' → ' + m.qtyAfter;
      h += '<small>' + _fmtDateTime(m.at) + ' · ' + esc(m.byName || '—') + (m.reason ? ' · « ' + esc(m.reason) + ' »' : '') + '</small></span></div>';
    });
    return h;
  }

  // ── Saisie d'un mouvement : article, quantité actuelle → nouvelle ──
  function _openMove(id, type) {
    var SC = _SC();
    var p = (MX.state.products || []).find(function (x) { return x.id === id; });
    if (!p) return;
    if (!SC.canUse(type, _isResp())) { if (MX.toast) MX.toast('Action réservée aux responsables', true); return; }
    var before = SC.toQty(p.qty);
    _mv = { id: id, type: type, before: before, val: type === 'correction' ? String(before) : '1', reason: '', busy: false };
    _renderMove();
  }

  function _renderMove(errMsg) {
    var esc = MX.esc, SC = _SC();
    var p = (MX.state.products || []).find(function (x) { return x.id === _mv.id; });
    if (!p) { MX.closeModal(); return; }
    var types = ['ajout', 'retrait'];
    if (_isResp()) types.push('correction');
    var LBL = { ajout: 'Ajouter', retrait: 'Retirer', correction: 'Corriger' };
    var body = '<div class="stk2-mv">';
    body += '<div class="stk2-mv-prod"><b>' + esc(p.name || '—') + '</b>' + (p.location ? '<span><i class="fas fa-location-dot"></i> ' + esc(p.location) + '</span>' : '') + '</div>';
    body += '<div class="stk2-seg" role="tablist">';
    types.forEach(function (t) {
      body += '<button class="stk2-seg-btn' + (_mv.type === t ? ' on' : '') + '" data-type="' + t + '" onclick="MX.Pages.Orders._mvType(\'' + t + '\')">' + LBL[t] + '</button>';
    });
    body += '</div>';
    body += '<div class="stk2-mv-lbl">' + (_mv.type === 'ajout' ? 'Quantité à ajouter' : _mv.type === 'retrait' ? 'Quantité à retirer' : 'Nouvelle quantité constatée') + '</div>';
    body += '<div class="stk2-stepper">';
    body += '<button class="stk2-step" aria-label="Moins" onclick="MX.Pages.Orders._mvStep(-1)"><i class="fas fa-minus"></i></button>';
    body += '<input id="stk2-mv-val" class="stk2-mv-input" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" value="' + esc(_mv.val) + '" oninput="MX.Pages.Orders._mvInput(this.value)" aria-label="Quantité">';
    body += '<button class="stk2-step stk2-step--plus" aria-label="Plus" onclick="MX.Pages.Orders._mvStep(1)"><i class="fas fa-plus"></i></button>';
    body += '</div>';
    body += '<div id="stk2-mv-prev" class="stk2-mv-prev">' + _mvPreviewHtml() + '</div>';
    body += '<input id="stk2-mv-reason" class="fi stk2-mv-reason" type="text" maxlength="200" placeholder="Motif (facultatif)" value="' + esc(_mv.reason) + '" oninput="MX.Pages.Orders._mvReason(this.value)">';
    body += '<div id="stk2-mv-err" class="stk2-err" role="alert">' + (errMsg ? esc(errMsg) : '') + '</div>';
    body += '</div>';
    var m = SC.compute(_mv.type, _mv.before, _mv.val);
    var actions = '<button class="modal-btn cancel" onclick="MX.Pages.Orders._mvCancel()">Annuler</button>'
      + '<button id="stk2-mv-ok" class="modal-btn confirm" onclick="MX.Pages.Orders._mvConfirm()"' + (m.ok ? '' : ' disabled') + '>Confirmer</button>';
    MX.showModal({ title: 'Mouvement de stock', sub: '', body: body, actions: actions });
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
  function _mvCancel() { _mv = null; MX.closeModal(); }
  function _mvConfirm() {
    if (!_mv || _mv.busy) return;
    var SC = _SC();
    var m = SC.compute(_mv.type, _mv.before, _mv.val);
    if (!m.ok) { _renderMove(m.error); return; }
    var mv = _mv;
    mv.busy = true;
    var ok = document.getElementById('stk2-mv-ok'); if (ok) { ok.disabled = true; ok.innerHTML = '<i class="fas fa-spinner fa-spin"></i>'; }
    var p = (MX.state.products || []).find(function (x) { return x.id === mv.id; }) || {};
    MX.syncStart && MX.syncStart();
    MX.DB.applyStockMovement(mv.id, mv.type, SC.parseInput(mv.val), mv.reason, mv.before).then(function (res) {
      MX.syncEnd && MX.syncEnd();
      _mv = null;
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
  // VUE : Inventaire — états des lieux existants (scanner, saisie, reprise)
  // ══════════════════════════════════════════════════════════════════════
  function _renderInventaire() {
    if (_check) return _renderCheckForm();
    var esc = MX.esc;
    var h = _renderInterrupted();
    var resume = _myInProgressCheck();
    if (resume) {
      h += '<div class="stk-resume-banner">';
      h += '<div class="stk-resume-txt">Un état des lieux est <b>en cours</b> — zone « ' + esc(resume.location || '') + ' », commencé par ' + esc(resume.userName || '—') + ' le ' + _fmtDateTime(resume.createdAt) + '.</div>';
      h += '<div style="display:flex;gap:8px;flex-shrink:0">';
      h += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._cancelCheck(\'' + esc(resume.id) + '\')">Abandonner</button>';
      h += '<button class="stk-btn stk-btn-primary" onclick="MX.Pages.Orders._resumeCheck(\'' + esc(resume.id) + '\')">Reprendre</button>';
      h += '</div></div>';
    }
    if (_tab === 'scan') {
      h += _renderScanTab();
    } else {
      var locs = _getLocations();
      h += '<div class="stk2-card">';
      h += '<div class="stk2-card-ttl">Nouvel inventaire</div>';
      h += '<div class="stk2-muted" style="margin-bottom:10px">Comptez les articles d\'une zone : les quantités saisies remplacent le stock à la validation.</div>';
      h += '<label class="stk-check-label" for="stk-manual-loc">Zone / emplacement</label>';
      h += '<select id="stk-manual-loc" class="fi"><option value="__all__">— Tous les articles —</option>';
      locs.forEach(function (l) { h += '<option value="' + esc(l) + '">' + esc(l) + '</option>'; });
      h += '</select>';
      h += '<div class="stk2-card-acts">';
      h += '<button class="stk-btn stk-btn-primary" onclick="MX.Pages.Orders._startCheckFromSelect()"><i class="fas fa-play"></i> Commencer</button>';
      h += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._goTab(\'scan\')"><i class="fas fa-qrcode"></i> Scanner le QR d\'une zone</button>';
      h += '</div></div>';
    }
    var checks = (MX.state.stockChecks || []).filter(function (c) { return c.status === 'done'; });
    h += '<div class="stk2-card"><div class="stk2-card-ttl">Derniers inventaires</div>';
    if (!checks.length) {
      h += '<div class="stk2-muted">Aucun état des lieux validé pour le moment.</div>';
    } else {
      checks.slice(0, 15).forEach(function (c) {
        h += '<button class="stk2-hist" onclick="MX.Pages.Orders._viewCheckDetail(\'' + esc(c.id) + '\')">';
        h += '<span><b>' + esc(c.location || '—') + '</b><small>' + _fmtDateTime(c.updatedAt || c.createdAt) + ' · ' + esc(c.userName || '—') + '</small></span>';
        h += '<span class="stk2-hist-n">' + (c.checkedProducts || 0) + ' art.' + (c.productsToOrder > 0 ? ' · <b style="color:var(--red)">' + c.productsToOrder + ' à cmd</b>' : '') + '</span></button>';
      });
    }
    h += '</div>';
    return h;
  }

  // ══════════════════════════════════════════════════════════════════════
  // VUE : Commandes — articles à commander, bon de commande PDF, historique
  // ══════════════════════════════════════════════════════════════════════
  function _renderCommandes() {
    var esc = MX.esc, SC = _SC();
    var list = (MX.state.products || []).filter(function (p) { return _needMax(p) > 0; })
      .sort(function (a, b) { return _needMax(b) - _needMax(a); });
    var h = '<div class="stk2-card"><div class="stk2-card-ttl">À commander <b class="stk2-nav-cnt">' + list.length + '</b></div>';
    if (!list.length) {
      h += '<div class="stk2-muted"><i class="fas fa-circle-check" style="color:var(--green)"></i> Aucun article à commander.</div>';
    } else {
      list.forEach(function (p) {
        var sel = _sel.has(p.id);
        h += '<label class="stk2-ord">';
        h += '<input type="checkbox"' + (sel ? ' checked' : '') + ' onchange="MX.Pages.Orders._toggleSel(\'' + esc(p.id) + '\',this.checked)" aria-label="Sélectionner pour le bon de commande">';
        h += '<span class="stk2-ord-main"><b>' + esc(p.name || '—') + '</b><small>' + (p.location ? esc(p.location) + ' · ' : '') + 'stock ' + SC.toQty(p.qty) + ' / max ' + _maxQty(p) + (p.supplier ? ' · ' + esc(p.supplier) : '') + '</small></span>';
        h += '<span class="stk2-ord-need">+' + _needMax(p) + '</span></label>';
      });
    }
    h += '<div class="stk2-card-acts"><button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._export()"><i class="fas fa-download"></i> Exporter en CSV</button></div>';
    h += '</div>';
    h += _renderPanel(_pdfItems());
    h += _renderHistory(MX.state.orders || []);
    return h;
  }

  // ══════════════════════════════════════════════════════════════════════
  // VUE : Gérer (responsables) — fiches, emplacements, fournisseurs,
  // mouvements, paramètres. Réutilise les écrans existants.
  // ══════════════════════════════════════════════════════════════════════
  function _renderGerer() {
    var subs = [
      { id: 'products', l: 'Fiches articles' }, { id: 'movements', l: 'Mouvements' },
      { id: 'locations', l: 'Emplacements' }, { id: 'suppliers', l: 'Fournisseurs' }, { id: 'settings', l: 'Paramètres' },
    ];
    var h = '<div class="stk2-chips">';
    subs.forEach(function (s) {
      h += '<button class="stk2-chip' + (_gerSub === s.id ? ' on' : '') + '" onclick="MX.Pages.Orders._goTab(\'' + s.id + '\')">' + s.l + '</button>';
    });
    h += '</div>';
    if (_gerSub === 'locations') h += _renderLocationsTab();
    else if (_gerSub === 'suppliers') h += _renderSuppliersTab();
    else if (_gerSub === 'settings') h += _renderSettingsTab();
    else if (_gerSub === 'movements') h += _renderMovementsTab();
    else h += _renderProductsTab('all');
    return h;
  }

  function _renderMovementsTab() {
    var h = '<div class="stk2-card"><div class="stk2-card-ttl">Mouvements récents';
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
    if (_GER_OF[_tab]) _gerSub = _GER_OF[_tab];
    if (_tab === 'movements') _movs = null;
  }

  // ══════════════════════════════════════════════════════════════════════
  // ONGLETS : Produits / À commander (table + filtres + CRUD conservé)
  // ══════════════════════════════════════════════════════════════════════
  function _renderProductsTab(mode, embedded) {
    var esc = MX.esc;
    var canEdit = MX.Auth && MX.Auth.canSeeAll ? MX.Auth.canSeeAll() : true;
    var prods = MX.state.products || [];
    if (mode === 'toorder' && _filter === 'all') _filter = 'toorder';
    var vis = _filtered();

    var nToOrder = prods.filter(function (p) { return _needMax(p) > 0; }).length;
    var nLow     = prods.filter(function (p) { return _controlled(p) && _qty(p) <= _min(p); }).length;
    var nUnctrl  = prods.filter(function (p) { return !_controlled(p); }).length;

    var h = '<div class="stk-list-card">';
    h += '<div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px">';
    h += '<div style="font-size:14px;font-weight:700;color:var(--text1)">' + (mode === 'toorder' ? 'Produits à commander' : 'Produits') + '</div>';
    h += '<div style="display:flex;gap:8px;align-items:center">';
    h += '<input id="stk-prod-q" class="fi" type="text" placeholder="Rechercher…" value="' + esc(_search) + '" oninput="MX.Pages.Orders._onSearch(this.value)" style="width:180px">';
    if (canEdit) h += '<button class="stk-btn stk-btn-primary" onclick="MX.Pages.Orders._openProdModal(null)">+ Produit</button>';
    h += '</div></div>';

    if (!embedded) {
      h += '<div class="stk-list-tabs">';
      function fb(key, label, cnt) {
        var on = _filter === key ? ' stk-list-tab-on' : '';
        return '<button class="stk-list-tab' + on + '" onclick="MX.Pages.Orders._setFilter(\'' + key + '\')">' + label + '<span class="stk-list-tab-cnt">' + cnt + '</span></button>';
      }
      h += fb('toorder', 'Produits à commander', nToOrder);
      h += fb('low', 'Stocks faibles', nLow);
      h += fb('all', 'Toutes les zones', prods.length);
      h += fb('uncontrolled', 'Produits non contrôlés', nUnctrl);
      h += '</div>';
    }

    h += _renderTable(vis, canEdit);

    if (!embedded) {
      h += '<div class="stk-actbar">';
      h += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._export()"><i class="fas fa-download"></i> Exporter en CSV</button>';
      h += '</div>';
      if (mode === 'toorder') h += _renderPanel(_pdfItems());
    }
    h += '</div>';
    return h;
  }

  function _renderTable(vis, canEdit) {
    var esc = MX.esc;
    var h = '<div class="stk-table-wrap"><table class="stk-table"><thead><tr>';
    h += '<th style="width:26px"><input type="checkbox" onchange="MX.Pages.Orders._selAllVis(this.checked)"></th>';
    h += '<th>Produit</th><th>Référence</th><th>Emplacement</th><th>Stock constaté</th><th>Min.</th><th>Max.</th><th>À commander</th><th>Fournisseur</th><th>Statut</th>';
    if (canEdit) h += '<th style="text-align:right">Action</th>';
    h += '</tr></thead><tbody>';

    if (!vis.length) {
      h += '<tr><td colspan="' + (canEdit ? 11 : 10) + '"><div class="stk-empty"><i class="fas fa-box-open" style="font-size:26px"></i><span>Aucun produit trouvé</span></div></td></tr>';
    } else {
      vis.forEach(function (p) {
        var sm = SM[_statusMax(p)];
        var need = _needMax(p);
        var sel = _sel.has(p.id);
        h += '<tr>';
        h += '<td><input type="checkbox"' + (sel ? ' checked' : '') + ' onchange="MX.Pages.Orders._toggleSel(\'' + esc(p.id) + '\',this.checked)"></td>';
        h += '<td><div style="font-weight:600">' + esc(p.name || '—') + '</div>' + (p.category ? '<div style="font-size:10px;color:var(--text3)">' + esc(p.category) + '</div>' : '') + '</td>';
        h += '<td>' + (p.ref ? esc(p.ref) : '—') + '</td>';
        h += '<td>' + (p.location ? esc(p.location) : '—') + '</td>';
        h += '<td class="stk-num">' + _qty(p) + '</td>';
        h += '<td class="stk-num">' + _min(p) + '</td>';
        h += '<td class="stk-num">' + _maxQty(p) + '</td>';
        h += '<td class="stk-num">' + (need > 0 ? '<b style="color:var(--red)">' + need + '</b>' : '<span style="color:var(--green)">&#10003;</span>') + '</td>';
        h += '<td>' + (p.supplier ? esc(p.supplier) : '—') + '</td>';
        h += '<td><span class="stk-badge" style="color:' + sm.col + ';background:' + sm.dim + ';border-color:' + sm.brd + '">' + sm.label + '</span></td>';
        if (canEdit) {
          h += '<td style="text-align:right;white-space:nowrap">';
          h += '<button class="stk-btn-ghost" style="padding:5px 9px;border-radius:8px" title="Modifier" onclick="MX.Pages.Orders._openProdModal(\'' + esc(p.id) + '\')"><i class="fas fa-pen"></i></button> ';
          h += '<button class="stk-btn-ghost" style="padding:5px 9px;border-radius:8px" title="Actions commande" onclick="MX.Pages.Orders._prodMenu(event,\'' + esc(p.id) + '\')"><i class="fas fa-ellipsis-v"></i></button>';
          h += '</td>';
        }
        h += '</tr>';
      });
    }
    h += '</tbody></table></div>';

    h += '<div class="stk-mobile-cards">';
    if (!vis.length) {
      h += '<div class="stk-empty"><i class="fas fa-box-open" style="font-size:26px"></i><span>Aucun produit trouvé</span></div>';
    } else {
      vis.forEach(function (p) {
        var sm = SM[_statusMax(p)];
        var need = _needMax(p);
        h += '<div class="stk-mcard">';
        h += '<div class="stk-mcard-r1"><span class="stk-mcard-name">' + esc(p.name || '—') + '</span>';
        h += '<span class="stk-badge" style="color:' + sm.col + ';background:' + sm.dim + ';border-color:' + sm.brd + '">' + sm.label + '</span></div>';
        var metas = [];
        if (p.ref) metas.push(esc(p.ref));
        if (p.location) metas.push('📍 ' + esc(p.location));
        if (metas.length) h += '<div class="stk-mcard-r2">' + metas.join(' • ') + '</div>';
        h += '<div class="stk-mcard-r3"><span>Stock <b>' + _qty(p) + '</b></span><span>Min <b>' + _min(p) + '</b></span><span>Max <b>' + _maxQty(p) + '</b></span>';
        if (need > 0) h += '<span>À cmd <b style="color:var(--red)">' + need + '</b></span>';
        h += '</div>';
        if (canEdit) h += '<div style="margin-top:8px"><button class="stk-btn stk-btn-ghost" style="width:100%" onclick="MX.Pages.Orders._openProdModal(\'' + esc(p.id) + '\')"><i class="fas fa-pen"></i> Modifier</button></div>';
        h += '</div>';
      });
    }
    h += '</div>';
    return h;
  }

  // ══════════════════════════════════════════════════════════════════════
  // ONGLET : Emplacements / Fournisseurs (vues dérivées, sans nouvelle
  // collection Firestore — limite assumée, voir rapport final)
  // ══════════════════════════════════════════════════════════════════════
  function _renderLocationsTab() {
    var esc = MX.esc;
    var locs = _getLocations();
    var h = '<div class="stk-list-card"><div style="font-size:14px;font-weight:700;margin-bottom:12px">Emplacements</div>';
    if (!locs.length) {
      h += '<div class="stk-empty"><i class="fas fa-location-dot" style="font-size:26px"></i><span>Aucun emplacement renseigné sur les produits</span></div>';
    } else {
      h += '<div class="stk-table-wrap"><table class="stk-table"><thead><tr><th>Emplacement</th><th>Produits</th><th></th></tr></thead><tbody>';
      locs.forEach(function (loc) {
        var n = _productsAt(loc).length;
        h += '<tr><td><b>' + esc(loc) + '</b></td><td class="stk-num">' + n + '</td>';
        h += '<td style="text-align:right"><button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._showLoc(' + esc(JSON.stringify(loc)) + ')">Voir les articles</button> ';
        h += '<button class="stk-btn stk-btn-primary" onclick="MX.Pages.Orders._startCheck(' + esc(JSON.stringify(loc)) + ',\'location\')">Démarrer un état des lieux</button></td></tr>';
      });
      h += '</tbody></table></div>';
    }
    h += '</div>';
    return h;
  }

  function _renderSuppliersTab() {
    var esc = MX.esc;
    var supps = _getSuppliers();
    var h = '<div class="stk-list-card"><div style="font-size:14px;font-weight:700;margin-bottom:12px">Fournisseurs</div>';
    if (!supps.length) {
      h += '<div class="stk-empty"><i class="fas fa-truck" style="font-size:26px"></i><span>Aucun fournisseur renseigné sur les produits</span></div>';
    } else {
      h += '<div class="stk-table-wrap"><table class="stk-table"><thead><tr><th>Fournisseur</th><th>Produits</th><th></th></tr></thead><tbody>';
      supps.forEach(function (s) {
        var n = (MX.state.products || []).filter(function (p) { return p.supplier === s; }).length;
        h += '<tr><td><b>' + esc(s) + '</b></td><td class="stk-num">' + n + '</td>';
        h += '<td style="text-align:right"><button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._onArtSearch(' + esc(JSON.stringify(s)) + ');MX.Pages.Orders._goTab(\'articles\')">Voir les articles</button></td></tr>';
      });
      h += '</tbody></table></div>';
    }
    h += '</div>';
    return h;
  }

  function _renderSettingsTab() {
    var h = '<div class="stk-list-card">';
    h += '<div style="font-size:14px;font-weight:700;margin-bottom:10px">Paramètres du module Stock</div>';
    h += '<div style="font-size:12.5px;color:var(--text2);line-height:1.6;margin-bottom:14px">Catégories de produits disponibles à la création :</div>';
    h += '<div style="display:flex;flex-wrap:wrap;gap:8px">';
    _CATEGORIES.forEach(function (c) { h += '<span class="stk-badge" style="color:var(--text2);background:var(--bg4);border-color:var(--border)">' + MX.esc(c) + '</span>'; });
    h += '</div>';
    h += '<div style="margin-top:18px;font-size:12px;color:var(--text3)">Les seuils de stock minimum et maximum se règlent directement sur chaque produit (onglet Produits).</div>';
    h += '</div>';
    return h;
  }

  // ══════════════════════════════════════════════════════════════════════
  // ONGLET : Historique (commandes fournisseur conservées + états des lieux)
  // ══════════════════════════════════════════════════════════════════════
  function _renderHistoryTab() {
    var esc = MX.esc;
    var checks = (MX.state.stockChecks || []).filter(function (c) { return c.status === 'done'; });
    var h = '<div class="stk-list-card"><div style="font-size:14px;font-weight:700;margin-bottom:12px">Historique des états des lieux</div>';
    if (!checks.length) {
      h += '<div class="stk-empty"><i class="fas fa-clipboard-list" style="font-size:26px"></i><span>Aucun état des lieux validé pour le moment</span></div>';
    } else {
      h += '<div class="stk-table-wrap"><table class="stk-table"><thead><tr><th>Zone</th><th>Semaine</th><th>Date</th><th>Utilisateur</th><th>Produits contrôlés</th><th>À commander</th><th></th></tr></thead><tbody>';
      checks.slice(0, 30).forEach(function (c) {
        h += '<tr><td><b>' + esc(c.location || '—') + '</b></td><td>' + esc(c.semaine || '—') + '</td><td>' + _fmtDateTime(c.updatedAt || c.createdAt) + '</td>';
        h += '<td>' + esc(c.userName || '—') + '</td><td class="stk-num">' + (c.checkedProducts || 0) + '</td>';
        h += '<td class="stk-num">' + (c.productsToOrder > 0 ? '<b style="color:var(--red)">' + c.productsToOrder + '</b>' : '0') + '</td>';
        h += '<td style="text-align:right"><button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._viewCheckDetail(\'' + esc(c.id) + '\')">Voir le détail</button></td></tr>';
      });
      h += '</tbody></table></div>';
    }
    h += '</div>';

    var orders = MX.state.orders || [];
    h += _renderHistory(orders);
    return h;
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

  // ══════════════════════════════════════════════════════════════════════
  // ONGLET : État des lieux — démarrage / reprise / formulaire de saisie
  // ══════════════════════════════════════════════════════════════════════
  function _renderCheckTab() {
    if (_check) return _renderCheckForm();
    var resume = _myInProgressCheck();
    var h = '';
    if (resume) {
      h += '<div class="stk-resume-banner">';
      h += '<div class="stk-resume-txt">Un état des lieux est <b>en cours</b> — zone « ' + MX.esc(resume.location || '') + ' », commencé par ' + MX.esc(resume.userName || '—') + ' le ' + _fmtDateTime(resume.createdAt) + '.</div>';
      h += '<div style="display:flex;gap:8px;flex-shrink:0">';
      h += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._cancelCheck(\'' + MX.esc(resume.id) + '\')">Abandonner</button>';
      h += '<button class="stk-btn stk-btn-primary" onclick="MX.Pages.Orders._resumeCheck(\'' + MX.esc(resume.id) + '\')">Reprendre</button>';
      h += '</div></div>';
    }
    h += '<div class="stk-check-start">';
    h += '<div class="stk-action stk-action--violet" onclick="MX.Pages.Orders._goTab(\'scan\')"><div class="stk-action-ico"><i class="fas fa-qrcode"></i></div><div class="stk-action-ttl">Scanner un QR code</div><div class="stk-action-sub">Identifiez une zone ou une armoire en un instant</div></div>';
    h += '<div class="stk-action stk-action--blue" onclick="MX.Pages.Orders._goTab(\'manual\')"><div class="stk-action-ico"><i class="fas fa-keyboard"></i></div><div class="stk-action-ttl">Saisie directe</div><div class="stk-action-sub">Choisissez une zone manuellement, sans scanner</div></div>';
    h += '</div>';
    return h;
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

  function _renderManualTab() {
    if (_check) return _renderCheckForm();
    var esc = MX.esc;
    var locs = _getLocations();
    var h = '<div class="stk-list-card">';
    h += '<div style="font-size:14px;font-weight:700;margin-bottom:14px">Saisie directe</div>';
    h += '<div class="stk-check-field"><label class="stk-check-label">Zone / emplacement</label>';
    h += '<select id="stk-manual-loc" class="fi">';
    h += '<option value="__all__">— Tous les produits —</option>';
    locs.forEach(function (l) { h += '<option value="' + esc(l) + '">' + esc(l) + '</option>'; });
    h += '</select></div>';
    h += '<button class="stk-btn stk-btn-primary" onclick="MX.Pages.Orders._startCheckFromSelect()">Commencer l\'état des lieux</button>';
    h += '</div>';
    return h;
  }

  function _startCheckFromSelect() {
    var sel = document.getElementById('stk-manual-loc');
    var val = sel ? sel.value : '__all__';
    _startCheck(val, val === '__all__' ? 'all' : 'location');
  }

  function _productsForCheck() {
    if (!_check) return [];
    if (_check.mode === 'all') return MX.state.products || [];
    return _productsAt(_check.location);
  }

  function _startCheck(location, mode) {
    var scope = mode === 'all' ? (MX.state.products || []) : _productsAt(location);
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
      location: mode === 'all' ? 'Tous les produits' : location,
      totalProducts: scope.length,
      checkedProducts: 0,
      productsToOrder: 0
    };
    MX.syncStart && MX.syncStart();
    MX.DB.createStockCheck(data).then(function (id) {
      MX.syncEnd && MX.syncEnd();
      _check = { id: id, location: data.location, mode: mode, counts: {} };
      _checkErr = '';
      _tab = 'check';
      render();
    }).catch(function (e) {
      MX.syncFail && MX.syncFail();
      if (MX.toast) MX.toast('Erreur: ' + e.message, true);
    });
  }

  // QR détecté : on tente de faire correspondre le texte à une zone connue
  // (préfixe optionnel "MX-ZONE:", sinon correspondance directe/partielle).
  function _onScanResult(raw) {
    var text = (raw || '').replace(/^MX-ZONE:/i, '').trim();
    if (!text) { if (MX.toast) MX.toast('QR code vide ou illisible', true); return; }
    var locs = _getLocations();
    var exact = locs.find(function (l) { return l.toLowerCase() === text.toLowerCase(); });
    var loc = exact || text;
    _startCheck(loc, 'location');
  }

  function _resumeCheck(id) {
    var c = (MX.state.stockChecks || []).find(function (x) { return x.id === id; });
    if (!c) return;
    _check = { id: id, location: c.location, mode: c.location === 'Tous les produits' ? 'all' : 'location', counts: (c.draftCounts || {}) };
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
    h += '<button class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._cancelCheck(\'' + esc(_check.id) + '\')">Abandonner</button>';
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
        h += '<div class="stk-check-row-input"><input type="number" min="0" inputmode="numeric" class="stk-check-input" data-pid="' + esc(p.id) + '" value="' + esc(String(val)) + '" placeholder="0"></div>';
        h += '</div>';
      });
    }

    h += '<div class="stk-check-footer">';
    h += '<button id="stk-check-later" class="stk-btn stk-btn-ghost" onclick="MX.Pages.Orders._goTab(\'overview\')"' + (_validating ? ' disabled' : '') + '>Terminer plus tard</button>';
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

  function _validateCheck() {
    if (!_check) return;
    var scope = _productsForCheck();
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
      h += '<button class="stk-btn stk-btn-primary" data-resume="' + esc(c.id) + '" onclick="MX.Pages.Orders._resumeValidation(\'' + esc(c.id) + '\')"' + (busy ? ' disabled aria-busy="true"' : '') + '>'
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
  // Panneau PDF commande fournisseur — CONSERVÉ à l'identique (logique
  // recQty/rec inchangée). Génère un bon de commande séparé, jamais lors
  // de la validation d'un état des lieux (règle #3).
  // ══════════════════════════════════════════════════════════════════════
  function _renderPanel(items) {
    var esc = MX.esc;
    var nR  = (MX.state.products || []).filter(function (p) { return _status(p) === 'rupture'; }).length;
    var nS  = (MX.state.products || []).filter(function (p) { return _status(p) === 'seuil'; }).length;
    var nSR = (MX.state.products || []).filter(function (p) { return _status(p) === 'sous_rec'; }).length;
    var nM  = _sel.size;
    var suppliers = _getSuppliers();
    var dlId = 'ord-supp-dl-' + Date.now();

    var h = '<div class="ord-panel" style="margin-top:14px">';
    h += '<div class="ord-panel-ttl">&#128196; Générer commande fournisseur</div>';
    h += '<div class="ord-panel-body">';
    h += '<div class="ord-panel-lbl">Inclure dans le PDF</div>';

    h += '<div class="ord-panel-chk">';
    h += '<input type="checkbox" id="pdf-inc-rupture"' + (_pdfInc.rupture ? ' checked' : '') + ' onchange="MX.Pages.Orders._setPdfInc(\'rupture\',this.checked)">';
    h += '<label for="pdf-inc-rupture">Rupture</label>';
    h += '<span class="ord-panel-cnt" style="background:var(--red-dim);color:var(--red)">' + nR + '</span>';
    h += '</div>';

    h += '<div class="ord-panel-chk">';
    h += '<input type="checkbox" id="pdf-inc-seuil"' + (_pdfInc.seuil ? ' checked' : '') + ' onchange="MX.Pages.Orders._setPdfInc(\'seuil\',this.checked)">';
    h += '<label for="pdf-inc-seuil">Sous le seuil</label>';
    h += '<span class="ord-panel-cnt" style="background:var(--orange-dim);color:var(--orange)">' + nS + '</span>';
    h += '</div>';

    h += '<div class="ord-panel-chk">';
    h += '<input type="checkbox" id="pdf-inc-sous-rec"' + (_pdfInc.sous_rec ? ' checked' : '') + ' onchange="MX.Pages.Orders._setPdfInc(\'sous_rec\',this.checked)">';
    h += '<label for="pdf-inc-sous-rec">Sous recommandé</label>';
    h += '<span class="ord-panel-cnt" style="background:var(--orange-dim);color:var(--orange)">' + nSR + '</span>';
    h += '</div>';

    h += '<div class="ord-panel-chk">';
    h += '<input type="checkbox" id="pdf-inc-manual"' + (_pdfInc.manual ? ' checked' : '') + ' onchange="MX.Pages.Orders._setPdfInc(\'manual\',this.checked)">';
    h += '<label for="pdf-inc-manual">Sélection manuelle</label>';
    h += '<span class="ord-panel-cnt">' + nM + '</span>';
    h += '</div>';

    h += '<div class="ord-panel-lbl" style="margin-top:12px">Fournisseur</div>';
    h += '<input list="' + dlId + '" class="fi ord-fi" placeholder="Nom du fournisseur" value="' + esc(_pdfSupp) + '" oninput="MX.Pages.Orders._setPdfSupp(this.value)">';
    h += '<datalist id="' + dlId + '">';
    suppliers.forEach(function (s) { h += '<option value="' + esc(s) + '">'; });
    h += '</datalist>';

    h += '<div class="ord-panel-lbl" style="margin-top:10px">Commentaire</div>';
    h += '<textarea class="fi ord-fi" rows="3" placeholder="Remarques…" oninput="MX.Pages.Orders._setPdfNote(this.value)" style="resize:vertical">' + esc(_pdfNote) + '</textarea>';

    var disabled = items.length === 0 ? ' disabled' : '';
    h += '<button class="ord-pdf-btn"' + disabled + ' onclick="MX.Pages.Orders._generatePDF()">';
    h += '&#128196; Générer le PDF <span class="ord-pdf-cnt">' + items.length + '</span>';
    h += '</button>';
    h += '</div></div>';
    return h;
  }

  function _histStatusStyle(st) {
    if (st === 'pending')   return 'background:#EAB30820;color:#EAB308;border:1px solid #EAB30880';
    if (st === 'ordered')   return 'background:rgba(59,130,246,0.15);color:#3B82F6;border:1px solid rgba(59,130,246,0.4)';
    if (st === 'delivering') return 'background:var(--orange-dim);color:var(--orange);border:1px solid var(--orange-border)';
    if (st === 'received')  return 'background:var(--green-dim);color:var(--green);border:1px solid var(--green-border)';
    return 'background:var(--bg4);color:var(--text2);border:1px solid var(--border)';
  }
  function _histStatusLabel(st) {
    if (st === 'pending')   return 'En attente';
    if (st === 'ordered')   return 'Commandée';
    if (st === 'delivering') return 'En livraison';
    if (st === 'received')  return 'Reçue';
    return st || '—';
  }

  function _renderHistory(orders) {
    var esc = MX.esc;
    var h = '<div class="ord-panel" style="margin-top:14px">';
    h += '<div class="ord-panel-ttl">&#128203; Historique des commandes fournisseur</div>';
    if (!orders || orders.length === 0) {
      h += '<div style="padding:20px;text-align:center;color:var(--text3);font-size:12px">Aucune commande</div>';
      h += '</div>';
      return h;
    }
    var shown = orders.slice(0, 5);
    h += '<div class="ord-hist-list">';
    shown.forEach(function (o) {
      h += '<div class="ord-hist-row">';
      h += '<span class="ord-hist-num">' + esc(o.number || '—') + '</span>';
      h += '<span class="ord-hist-dt">' + _fmtDate(o.createdAt) + '</span>';
      h += '<span class="ord-hist-user">' + esc(o.user || '—') + '</span>';
      h += '<span class="ord-hist-badge" style="' + _histStatusStyle(o.status) + '">' + _histStatusLabel(o.status) + '</span>';
      // Statut et suppression : responsables uniquement (même contrôle côté
      // serveur, firestore.rules /orders).
      if (_isResp()) {
        h += '<button class="ord-hist-upd" title="Changer le statut" onclick="MX.Pages.Orders._cycleOrderStatus(\'' + esc(o.id) + '\',\'' + esc(o.status) + '\')">&#8635;</button>';
        h += '<button class="ord-hist-del" title="Supprimer la commande" onclick="MX.Pages.Orders._deleteOrder(\'' + esc(o.id) + '\')">&#10005;</button>';
      }
      h += '</div>';
    });
    h += '</div>';
    if (orders.length > 5) {
      h += '<div style="padding:0 12px 12px">';
      h += '<button class="ord-hist-more" onclick="MX.Pages.Orders._showAllHistory()">Voir tout l\'historique (' + orders.length + ')</button>';
      h += '</div>';
    }
    h += '</div>';
    return h;
  }

  function _generatePDF() {
    var items = _pdfItems();
    if (!items.length) return;
    var orders = MX.state.orders || [];
    var cmdNum = 'CMD-' + String(orders.length + 1).padStart(3, '0');
    var user = MX.state.currentUser ? MX.state.currentUser.name : (MX.state.adminUser ? (MX.state.adminUser.email || 'Admin').split('@')[0] : 'Utilisateur');
    var now = new Date();
    var dateStr = now.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' });
    var timeStr = now.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    var supplier = _pdfSupp || '—';
    var comment  = _pdfNote || '';

    var rows = '';
    var total = 0;
    items.forEach(function (p) {
      var need = _need(p);
      total += need;
      rows += '<tr>';
      rows += '<td>' + (p.ref || '—') + '</td>';
      rows += '<td><strong>' + (p.name || '—') + '</strong></td>';
      rows += '<td>' + (p.location || '—') + '</td>';
      rows += '<td style="text-align:center">' + _qty(p) + '</td>';
      rows += '<td style="text-align:center">' + _min(p) + '</td>';
      rows += '<td style="text-align:center">' + _rec(p) + '</td>';
      rows += '<td style="text-align:center;color:#DC2626;font-weight:700">' + need + '</td>';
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
    html += '<div class="meta-item"><label>Créé par</label><span>' + user + '</span></div>';
    html += '<div class="meta-item"><label>Fournisseur</label><span>' + supplier + '</span></div>';
    html += '</div>';
    html += '<table>';
    html += '<thead><tr><th>Référence</th><th>Désignation</th><th>Emplacement</th><th style="text-align:center">Stock actuel</th><th style="text-align:center">Seuil</th><th style="text-align:center">Recommandé</th><th style="text-align:center">Qté à commander</th></tr></thead>';
    html += '<tbody>' + rows + '</tbody>';
    html += '<tfoot><tr class="total-row"><td colspan="6"><strong>Total à commander</strong></td><td style="text-align:center"><strong>' + total + '</strong></td></tr></tfoot>';
    html += '</table>';
    if (comment) html += '<div class="comment-box"><strong>Commentaire</strong>' + comment + '</div>';
    html += '<div class="footer"><span>Généré par Maintix</span><span>' + dateStr + ' à ' + timeStr + '</span></div>';
    html += '</body></html>';

    var win = window.open('', '_blank');
    if (win) {
      win.document.write(html);
      win.document.close();
      setTimeout(function () { win.print(); }, 400);
    }

    var orderData = {
      number: cmdNum, user: user, supplier: _pdfSupp || '', comment: _pdfNote || '', status: 'pending', createdAt: new Date(),
      items: items.map(function (p) { return { id: p.id, name: p.name, ref: p.ref || '', location: p.location || '', qty: _qty(p), minQty: _min(p), recQty: _rec(p), need: _need(p) }; })
    };
    if (MX.DB && MX.DB.addOrder) MX.DB.addOrder(orderData).catch(function (e) { console.error('addOrder error', e); });
    if (MX.toast) MX.toast(cmdNum + ' généré ✓');
  }

  // ══════════════════════════════════════════════════════════════════════
  // CRUD Produit — CONSERVÉ (ajout du champ maxQty)
  // ══════════════════════════════════════════════════════════════════════
  function _openProdModal(id) {
    var esc = MX.esc;
    var prods = MX.state.products || [];
    var p = id ? prods.find(function (x) { return x.id === id; }) : null;
    var catDlId = 'prod-cat-dl';
    var suppDlId = 'prod-supp-dl';
    var suppliers = _getSuppliers();

    var title = p ? 'Modifier le produit' : 'Nouveau produit';
    var sub   = p ? ('Réf. ' + (p.ref || '—')) : 'Ajouter un produit au stock';

    var fields = '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">';
    fields += '<div style="grid-column:1/-1"><label style="font-size:11px;font-weight:600;color:var(--text2);display:block;margin-bottom:5px">Désignation</label>';
    fields += '<input id="prod-name" class="fi" type="text" placeholder="Nom du produit" value="' + esc(p ? p.name || '' : '') + '"></div>';

    fields += '<div><label style="font-size:11px;font-weight:600;color:var(--text2);display:block;margin-bottom:5px">Référence</label>';
    fields += '<input id="prod-ref" class="fi" type="text" placeholder="Référence" value="' + esc(p ? p.ref || '' : '') + '"></div>';

    fields += '<div><label style="font-size:11px;font-weight:600;color:var(--text2);display:block;margin-bottom:5px">Catégorie</label>';
    fields += '<input id="prod-cat" class="fi" type="text" placeholder="Catégorie" list="' + catDlId + '" value="' + esc(p ? p.category || '' : '') + '">';
    fields += '<datalist id="' + catDlId + '">' + _CATEGORIES.map(function (c) { return '<option value="' + esc(c) + '">'; }).join('') + '</datalist></div>';

    fields += '<div><label style="font-size:11px;font-weight:600;color:var(--text2);display:block;margin-bottom:5px">Emplacement</label>';
    fields += '<input id="prod-loc" class="fi" type="text" placeholder="Ex: Armoire A3, Hall B" value="' + esc(p ? p.location || '' : '') + '"></div>';

    fields += '<div><label style="font-size:11px;font-weight:600;color:var(--text2);display:block;margin-bottom:5px">📊 Stock constaté</label>';
    // Article existant : quantité en lecture seule — toute modification passe
    // par « Corriger » (mouvement historisé dans stock_movements).
    if (p) {
      fields += '<input id="prod-qty" class="fi" type="number" value="' + _qty(p) + '" disabled aria-describedby="prod-qty-help">';
      fields += '<div id="prod-qty-help" style="font-size:10.5px;color:var(--text3);margin-top:4px">Pour changer la quantité : <a href="#" onclick="event.preventDefault();MX.Pages.Orders._openMove(\'' + esc(id) + '\',\'correction\')">Corriger le stock</a> (historisé).</div></div>';
    } else {
      fields += '<input id="prod-qty" class="fi" type="number" min="0" inputmode="numeric" placeholder="0" value=""></div>';
    }

    fields += '<div><label style="font-size:11px;font-weight:600;color:var(--red);display:block;margin-bottom:5px">📉 Stock minimum</label>';
    fields += '<input id="prod-minqty" class="fi" type="number" min="0" placeholder="0" value="' + (p ? _min(p) : '') + '"></div>';

    fields += '<div><label style="font-size:11px;font-weight:600;color:var(--green);display:block;margin-bottom:5px">📦 Stock maximum <span style="font-size:10px;font-weight:400;color:var(--text3)">(objectif de réassort)</span></label>';
    fields += '<input id="prod-maxqty" class="fi" type="number" min="0" placeholder="Ex: 20" value="' + (p && p.maxQty !== undefined && p.maxQty !== null && p.maxQty !== '' ? parseInt(p.maxQty, 10) : '') + '"></div>';

    fields += '<div><label style="font-size:11px;font-weight:600;color:var(--cyan);display:block;margin-bottom:5px">Stock recommandé <span style="font-size:10px;font-weight:400;color:var(--text3)">(bon de commande, optionnel)</span></label>';
    fields += '<input id="prod-recqty" class="fi" type="number" min="0" placeholder="Ex: 20" value="' + (p && p.recQty ? parseInt(p.recQty, 10) : '') + '"></div>';

    fields += '<div style="grid-column:1/-1"><label style="font-size:11px;font-weight:600;color:var(--text2);display:block;margin-bottom:5px">Fournisseur</label>';
    fields += '<input id="prod-supplier" class="fi" type="text" placeholder="Fournisseur" list="' + suppDlId + '" value="' + esc(p ? p.supplier || '' : '') + '">';
    fields += '<datalist id="' + suppDlId + '">' + suppliers.map(function (s) { return '<option value="' + esc(s) + '">'; }).join('') + '</datalist></div>';
    fields += '</div>';

    var actions = '';
    if (p) actions += '<button class="modal-btn danger" onclick="MX.Pages.Orders._delProd(\'' + esc(id) + '\')">Supprimer</button>';
    actions += '<button class="modal-btn cancel" onclick="MX.closeModal()">Annuler</button>';
    actions += '<button class="modal-btn confirm" onclick="MX.Pages.Orders._saveProd(' + (id ? '\'' + esc(id) + '\'' : 'null') + ')">' + (p ? 'Enregistrer' : 'Ajouter') + '</button>';

    MX.showModal({ title: title, sub: sub, body: fields, actions: actions });
  }

  function _saveProd(id) {
    var name     = (document.getElementById('prod-name')     || {}).value || '';
    var ref      = (document.getElementById('prod-ref')      || {}).value || '';
    var cat      = (document.getElementById('prod-cat')      || {}).value || '';
    var loc      = (document.getElementById('prod-loc')      || {}).value || '';
    var qty      = parseInt((document.getElementById('prod-qty')    || {}).value || '0', 10);
    var minQty   = parseInt((document.getElementById('prod-minqty') || {}).value || '0', 10);
    var maxRaw   = (document.getElementById('prod-maxqty') || {}).value;
    var supplier = (document.getElementById('prod-supplier') || {}).value || '';
    var recQty   = parseInt((document.getElementById('prod-recqty') || {}).value || '0', 10);

    if (!name.trim()) { if (MX.toast) MX.toast('Le nom est obligatoire', true); return; }
    if (isNaN(qty) || qty < 0) qty = 0;
    if (isNaN(minQty) || minQty < 0) minQty = 0;
    if (isNaN(recQty) || recQty < 0) recQty = 0;
    var data = { name: name.trim(), ref: ref.trim(), category: cat.trim(), location: loc.trim(), minQty: minQty, recQty: recQty, supplier: supplier.trim() };
    data.maxQty = (maxRaw !== undefined && maxRaw !== null && maxRaw !== '') ? Math.max(0, parseInt(maxRaw, 10) || 0) : null;

    var done = function () { MX.closeModal(); if (MX.toast) MX.toast(id ? 'Produit mis à jour ✓' : 'Produit ajouté ✓'); render(); };
    var fail = function (e) { if (MX.toast) MX.toast('Erreur: ' + e.message, true); };
    // Modification : la quantité n'est JAMAIS écrite ici (voir « Corriger »).
    if (id) MX.DB.updateProduct(id, data).then(done).catch(fail);
    else    MX.DB.createProductWithStock(data, qty).then(done).catch(fail);
  }

  function _delProd(id) {
    var prods = MX.state.products || [];
    var p = prods.find(function (x) { return x.id === id; });
    var name = p ? p.name : id;
    if (!confirm('Supprimer "' + name + '" ? Cette action est irréversible.')) return;
    MX.DB.deleteProduct(id).then(function () {
      MX.closeModal();
      _sel.delete(id);
      if (MX.toast) MX.toast('Produit supprimé');
      render();
    }).catch(function (e) { if (MX.toast) MX.toast('Erreur: ' + e.message, true); });
  }

  function _prodMenu(e, id) {
    e.stopPropagation();
    var esc = MX.esc;
    var prods = MX.state.products || [];
    var p = prods.find(function (x) { return x.id === id; });
    if (!p) return;
    var name = p.name || id;
    var body = '<div style="display:flex;flex-direction:column;gap:8px">';
    body += '<button class="modal-btn confirm" onclick="MX.closeModal();MX.Pages.Orders._openProdModal(\'' + esc(id) + '\')">&#9998; Modifier</button>';
    body += '<button class="modal-btn cancel" onclick="MX.closeModal();MX.Pages.Orders._setOrderStatus(\'' + esc(id) + '\',\'ordered\')">&#128230; Marquer commandée</button>';
    body += '<button class="modal-btn cancel" onclick="MX.closeModal();MX.Pages.Orders._setOrderStatus(\'' + esc(id) + '\',\'delivering\')">&#128666; En livraison</button>';
    body += '<button class="modal-btn cancel" onclick="MX.closeModal();MX.Pages.Orders._setOrderStatus(\'' + esc(id) + '\',\'received\')">&#9989; Réceptionné</button>';
    body += '<button class="modal-btn cancel" onclick="MX.closeModal();MX.Pages.Orders._setOrderStatus(\'' + esc(id) + '\',\'\')">&#8635; Réinitialiser</button>';
    body += '</div>';
    MX.showModal({ title: 'Actions — ' + esc(name), sub: '', body: body, actions: '' });
  }

  function _setOrderStatus(id, status) {
    if (MX.DB && MX.DB.updateProduct) {
      MX.DB.updateProduct(id, { orderStatus: status }).then(function () {
        if (MX.toast) MX.toast('Statut mis à jour ✓');
        render();
      }).catch(function (e) { if (MX.toast) MX.toast('Erreur: ' + e.message, true); });
    }
  }

  function _cycleOrderStatus(id, current) {
    var cycle = ['pending', 'ordered', 'delivering', 'received'];
    var idx  = cycle.indexOf(current);
    var next = cycle[(idx + 1) % cycle.length];
    if (MX.DB && MX.DB.updateOrderStatus) {
      MX.DB.updateOrderStatus(id, next).then(function () {
        if (MX.toast) MX.toast('Statut: ' + _histStatusLabel(next));
        render();
      }).catch(function (e) { if (MX.toast) MX.toast('Erreur: ' + e.message, true); });
    }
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

  function _showAllHistory() {
    var esc = MX.esc;
    var orders = MX.state.orders || [];
    if (!orders.length) {
      MX.showModal({ title: 'Historique', sub: '', body: '<p style="color:var(--text3);font-size:13px">Aucune commande enregistrée.</p>', actions: '<button class="modal-btn cancel" onclick="MX.closeModal()">Fermer</button>' });
      return;
    }
    var body = '<div style="display:flex;flex-direction:column;gap:6px;max-height:400px;overflow-y:auto">';
    orders.forEach(function (o) {
      body += '<div style="display:flex;align-items:center;gap:8px;padding:8px 10px;background:var(--bg2);border:1px solid var(--border);border-radius:8px">';
      body += '<span style="font-size:12px;font-weight:700;font-family:var(--ffm);color:var(--text1);flex-shrink:0">' + esc(o.number || '—') + '</span>';
      body += '<span style="font-size:10px;color:var(--text3);flex-shrink:0">' + _fmtDate(o.createdAt) + '</span>';
      body += '<span style="font-size:11px;color:var(--text2);flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(o.user || '—') + '</span>';
      body += '<span style="font-size:10px;font-weight:600;padding:2px 7px;border-radius:20px;white-space:nowrap;' + _histStatusStyle(o.status) + '">' + _histStatusLabel(o.status) + '</span>';
      if (_isResp()) {
        body += '<button class="ord-hist-upd" onclick="MX.Pages.Orders._cycleOrderStatus(\'' + esc(o.id) + '\',\'' + esc(o.status) + '\')">&#8635;</button>';
        body += '<button class="ord-hist-del" title="Supprimer" onclick="MX.closeModal();MX.Pages.Orders._deleteOrder(\'' + esc(o.id) + '\')">&#10005;</button>';
      }
      body += '</div>';
    });
    body += '</div>';
    MX.showModal({ title: 'Historique des commandes', sub: orders.length + ' commande' + (orders.length > 1 ? 's' : ''), body: body, actions: '<button class="modal-btn cancel" onclick="MX.closeModal()">Fermer</button>' });
  }

  function _export() {
    var prods = MX.state.products || [];
    var rows = [['ID', 'Nom', 'Référence', 'Catégorie', 'Emplacement', 'Stock', 'Min', 'Max', 'À commander', 'Statut', 'Fournisseur', 'Statut commande']];
    prods.forEach(function (p) {
      rows.push([p.id || '', p.name || '', p.ref || '', p.category || '', p.location || '', _qty(p), _min(p), _maxQty(p), _needMax(p), SM[_statusMax(p)].label, p.supplier || '', p.orderStatus || '']);
    });
    var csv = rows.map(function (r) { return r.map(function (c) { return '"' + String(c).replace(/"/g, '""') + '"'; }).join(','); }).join('\r\n');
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
  function _setFilter(f) { _filter = f; render(); }
  function _onSearch(v) { _search = v; render(); }
  function _toggleSel(id, on) { if (on) _sel.add(id); else _sel.delete(id); render(); }
  function _selAllVis(on) {
    var vis = _filtered();
    vis.forEach(function (p) { if (on) _sel.add(p.id); else _sel.delete(p.id); });
    render();
  }

  window.MX = window.MX || {};
  window.MX.Pages = window.MX.Pages || {};
  window.MX.Pages.Orders = {
    render: render,
    updateQty: updateQty,
    _goTab: _goTab,
    _setFilter: _setFilter,
    _onSearch: _onSearch,
    _toggleSel: _toggleSel,
    _selAllVis: _selAllVis,
    _setPdfSupp: function (v) { _pdfSupp = v; },
    _setPdfNote: function (v) { _pdfNote = v; },
    _setPdfInc: function (k, v) { _pdfInc[k] = !!v; render(); },
    _openProdModal: _openProdModal,
    _saveProd: _saveProd,
    _delProd: _delProd,
    _generatePDF: _generatePDF,
    _prodMenu: _prodMenu,
    _setOrderStatus: _setOrderStatus,
    _cycleOrderStatus: _cycleOrderStatus,
    _deleteOrder: _deleteOrder,
    _showAllHistory: _showAllHistory,
    _export: _export,
    _startCheck: _startCheck,
    _startCheckFromSelect: _startCheckFromSelect,
    _resumeCheck: _resumeCheck,
    _cancelCheck: _cancelCheck,
    _validateCheck: _validateCheck,
    _resumeValidation: _resumeValidation,
    _viewCheckDetail: _viewCheckDetail,
    _scanStart: _scanStart,
    _scanCancel: _scanCancel,
    _rerender: render,
    _onArtSearch: _onArtSearch,
    _setArtFilter: _setArtFilter,
    _setArtLoc: _setArtLoc,
    _showLoc: _showLoc,
    _openArticle: _openArticle,
    _openMove: _openMove,
    _mvInput: _mvInput,
    _mvStep: _mvStep,
    _mvType: _mvType,
    _mvReason: _mvReason,
    _mvCancel: _mvCancel,
    _mvConfirm: _mvConfirm,
    _loadMovs: _loadMovs,
    // Exposée pour réutilisation par l'Accueil (cockpit) : mêmes règles que
    // celles affichées ici (badge "Sous le seuil" v2, _statusMax), aucune
    // formule dupliquée. Un produit doit avoir été contrôlé au moins une
    // fois (lastCheckAt) pour être considéré fiable.
    getCriticalProducts: function () {
      return (MX.state.products || []).filter(function (p) { return _controlled(p) && _statusMax(p) === 'order'; });
    },
  };
})();
