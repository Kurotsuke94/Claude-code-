(function () {
  const NAV = [
    { id: "home",          icon: "fa-house",          l: "Accueil" },
    { id: "msgs",          icon: "fa-book-open",      l: "Journal",         badge: true },
    null,
    { id: "today-cl",      icon: "fa-list-check",     l: "Aujourd'hui",     todayShortcut: true },
    { id: "lundi",         icon: "fa-1",              l: "Lundi",           day: true },
    { id: "mardi",         icon: "fa-2",              l: "Mardi",           day: true },
    { id: "mercredi",      icon: "fa-3",              l: "Mercredi",        day: true },
    { id: "jeudi",         icon: "fa-4",              l: "Jeudi",           day: true },
    { id: "vendredi",      icon: "fa-5",              l: "Vendredi",        day: true },
    { id: "samedi",        icon: "fa-6",              l: "Sam",             day: true },
    { id: "dimanche",      icon: "fa-7",              l: "Dim",             day: true },
    null,
    { id: "orders",        icon: "fa-box",            l: "Stock" },
    { id: "fournisseurs",  icon: "fa-truck",          l: "Fournisseurs",    noBot: true },
    { id: "documents",     icon: "fa-book",           l: "Bible Maintix",   noBot: true },
    null,
    { id: "utilisateurs",  icon: "fa-users",          l: "Admin" },
    { id: "parametres",    icon: "fa-gear",           l: "Paramètres",      noBot: true },
    { id: "badges",        icon: "fa-medal",          l: "Badges",          noBot: true },
    { id: "notifs",        icon: "fa-bell",            l: "Notifications", noBot: true },
    { id: "planning",      icon: "fa-calendar-days",  l: "Planning" },
    { id: "org-resp",      icon: "fa-users",          l: "Organisation Responsable", respOnly: true },
    { id: "cta-vc",        icon: "fa-fire-flame-curved", l: "CTA / VC",          respOnly: true },
  ];

  const BIBLE_CATS = [
    { id:"electricite", icon:"fa-bolt",               l:"Électricité" },
    { id:"mecanique",   icon:"fa-gears",              l:"Mécanique" },
    { id:"automatisme", icon:"fa-robot",              l:"Automatisme" },
    { id:"hydraulique", icon:"fa-droplet",            l:"Hydraulique" },
    { id:"pneumatique", icon:"fa-wind",               l:"Pneumatique" },
    { id:"procedures",  icon:"fa-clipboard-list",     l:"Procédures" },
    { id:"depannages",  icon:"fa-screwdriver-wrench", l:"Dépannages" },
    { id:"tutoriels",   icon:"fa-film",               l:"Tutoriels" },
    { id:"ressources",  icon:"fa-globe",              l:"Ressources Ext." },
  ];

  // ── UNREAD MESSAGES TRACKING ──
  function _getMsgsSeen() {
    return parseInt(localStorage.getItem("mx_msgs_seen") || "0", 10);
  }
  function _markMsgsSeen() {
    localStorage.setItem("mx_msgs_seen", Date.now());
  }
  function _tsMs(ts) {
    if (!ts) return 0;
    if (ts.toMillis) return ts.toMillis();
    if (ts.seconds)  return ts.seconds * 1000;
    return 0;
  }

  // ── PAGE ROUTING ──
  window.MX.showPage = function (id) {
    const _prevPage = MX.state.currentPage;
    MX.state.currentPage = id;
    document.body.dataset.page = id; // ciblage CSS par page (ex. #dx-panel sur l'Accueil) — aucun effet fonctionnel
    if (_prevPage === 'documents' && id !== 'documents') {
      MX.Pages.Bible && MX.Pages.Bible._destroy && MX.Pages.Bible._destroy();
    }
    if (_prevPage === 'planning' && id !== 'planning') {
      MX.Pages.Planning && MX.Pages.Planning._destroy && MX.Pages.Planning._destroy();
    }
    if (_prevPage === 'cta-vc' && id !== 'cta-vc') {
      MX.Pages.CtaVc && MX.Pages.CtaVc._destroy && MX.Pages.CtaVc._destroy();
    }
    if (_prevPage === 'heating-config' && id !== 'heating-config') {
      MX.Pages.HeatingConfig && MX.Pages.HeatingConfig._destroy && MX.Pages.HeatingConfig._destroy();
    }
    if (id === "msgs") { _markMsgsSeen(); updateNavProgress(); }
    const navItem = NAV.find(n => n && n.id === id);
    const navInfo = NAV_INFO[id] || {};
    const title   = id === "today-cl"
      ? (MX.DAYS.find(d => d.id === MX.todayId())?.l || "Aujourd'hui")
      : id === "mes-missions" ? "Mes missions"
      : (navItem?.l || navInfo.l || "Maintix");
    document.getElementById("topbar-title").textContent = title;
    document.querySelectorAll(".sx-item[data-page],.bn[data-page]").forEach(el => el.classList.toggle("active", el.dataset.page === id));
    _applyCtavcAutoOpen(id);
    MX.closeSidebar();
    renderPage(id);
    buildDxPanel();
  };

  function renderPage(id) {
    const { Pages, DAYS } = MX;
    if (id === "home")         return Pages.Home.render();
    if (id === "msgs")         return Pages.Messages.render();
    if (id === "orders")       return Pages.Orders.render();
    if (id === "utilisateurs") return Pages.Admin.render();
    if (id === "parametres")   return Pages.Settings ? Pages.Settings.render() : null;
    if (id === "admin")        return Pages.Admin.render();
    if (id === "badges")       return Pages.Badges ? Pages.Badges.render() : null;
    if (id === "planning")      return Pages.Planning ? Pages.Planning.render() : null;
    if (id === "gestion-semaine-tech") return Pages.GestSemaine ? Pages.GestSemaine.render() : null;
    // RVI Techniciens (phase 2) : la page vérifie elle-même l'accès (responsables / admin).
    if (id === "rvi")          return Pages.Rvi ? Pages.Rvi.render() : _renderStub("RVI Techniciens", "fa-award", "Chargement…");
    if (id === "consommations") return Pages.Conso ? Pages.Conso.render() : _renderStub("Consommations", "fa-droplet", "Chargement…");
    if (id === "interventions") return Pages.Int  ? Pages.Int.render()  : _renderStub("Interventions", "fa-wrench", "Chargement…");
    if (id === "pmp")          return Pages.PMP  ? Pages.PMP.render()  : _renderStub("Maintenance PMP", "fa-screwdriver-wrench", "Chargement…");
    if (id === "org-resp")      return Pages.OrgResp ? Pages.OrgResp.render() : null;
    if (id === "cta-vc")        return Pages.CtaVc ? Pages.CtaVc.render() : null;
    // SÉCURISATION (passe de finalisation) : plus de redirection ici — la
    // page elle-même est désormais ouverte à tout rôle authentifié en
    // consultation + relevés de zone thermique (voir heating-config.js:render()),
    // même principe que "cta-vc" juste au-dessus. La configuration
    // structurelle (bâtiments/installations/zones thermiques/courbes) reste
    // réservée Responsable/Admin, protégée individuellement dans heating-config.js
    // ET côté serveur (firestore.rules.draft-claims-migration).
    if (id === "heating-config") return Pages.HeatingConfig ? Pages.HeatingConfig.render() : null;
    if (id === "mes-missions")  return Pages.MesMissions ? Pages.MesMissions.render() : (Pages.Checklist.renderForRole ? Pages.Checklist.renderForRole() : null);
    if (id === "today-cl")     return Pages.Checklist.renderForRole ? Pages.Checklist.renderForRole() : Pages.Checklist.render(MX.todayId());
    if (id === "notifs")       return Pages.Notifications ? Pages.Notifications.render() : _renderStub("Notifications", "fa-bell", "Chargement…");
    if (id === "fournisseurs") return _renderStub("Fournisseurs", "fa-truck", "La gestion des fournisseurs sera disponible prochainement.");
    if (id === "documents")    return Pages.Bible ? Pages.Bible.render() : _renderStub("Bible Maintix", "fa-book", "Chargement…");
    if (id === "corbeille")    return Pages.Corbeille ? Pages.Corbeille.render() : _renderStub("Corbeille", "fa-trash-can", "Chargement…");
    if (id === "mx-doc")       return Pages.MxDoc      ? Pages.MxDoc.render()      : _renderStub("MX Doc",             "fa-file-contract", "Chargement…");
    if (id === "mx-room-list") return Pages.MxRoomList ? Pages.MxRoomList.render() : _renderStub("Liste de chambres", "fa-hotel",         "Chargement…");
    if (id === "nav-visibility") return Pages.NavVisibility ? Pages.NavVisibility.render() : null;
    if (id === "alert-config") return Pages.AlertConfig ? Pages.AlertConfig.render() : _renderStub("Configuration des alertes", "fa-bell", "Chargement…");
    if (id === "ios-diag") {
      if (!MX.Auth || !MX.Auth.isAdmin || !MX.Auth.isAdmin()) { MX.showPage("home"); return; }
      return Pages.IosDiag ? Pages.IosDiag.render() : _renderStub("Diagnostic Push", "fa-stethoscope", "Chargement…");
    }
    if (DAYS.find(d => d.id === id)) return Pages.Checklist.render(id);
  }

  function _renderStub(title, icon, msg) {
    const mc = document.getElementById("main-content");
    if (!mc) return;
    mc.innerHTML = `<div style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100%;gap:16px;color:var(--text3);padding:40px">
      <i class="fas ${MX.esc(icon)}" style="font-size:48px;opacity:0.3"></i>
      <div style="font-size:18px;font-weight:700;color:var(--text2)">${MX.esc(title)}</div>
      <div style="font-size:13px;text-align:center;max-width:300px">${MX.esc(msg)}</div>
    </div>`;
  }

  // ── SIDEBAR ──
  window.MX.toggleSidebar = function () {
    document.getElementById("sidebar").classList.toggle("open");
    document.getElementById("sidebar-overlay").classList.toggle("show");
  };
  window.MX.closeSidebar = function () {
    document.getElementById("sidebar").classList.remove("open");
    document.getElementById("sidebar-overlay").classList.remove("show");
  };

  // ── NAV ACCORDION STATE ──
  let _plngOpen   = localStorage.getItem("mx_sx_plng")   !== "0";
  let _maintOpen  = localStorage.getItem("mx_sx_maint")  !== "0";
  let _gestOpen   = localStorage.getItem("mx_sx_gest")   === "1";
  let _stockOpen  = localStorage.getItem("mx_sx_stock")  === "1";
  let _anlyOpen   = localStorage.getItem("mx_sx_anly")   === "1";
  let _adminOpen  = localStorage.getItem("mx_sx_adm")    === "1";
  let _mxdocOpen  = localStorage.getItem("mx_sx_mxdoc")  === "1";
  let _ctavcOpen  = localStorage.getItem("mx_sx_ctavc")  === "1";
  let _compact    = localStorage.getItem("mx_sx_compact") === "1";

  function _sx(k, v) { localStorage.setItem(k, v ? "1" : "0"); }

  function _applyGroupStates() {
    var nav = document.getElementById('sidebar-nav');
    if (!nav) return;
    var _map = {
      plng:  _plngOpen,
      maint: _maintOpen,
      gest:  _gestOpen,
      stock: _stockOpen,
      anly:  _anlyOpen,
      adm:   _adminOpen,
      mxdoc: _mxdocOpen,
      ctavc: _ctavcOpen,
    };
    Object.keys(_map).forEach(function(key) {
      var grp  = nav.querySelector('[data-group="' + key + '"]');
      if (!grp) return;
      var hdr  = grp.querySelector('.sx-group-hdr');
      var body = grp.querySelector('.sx-group-body');
      var open = _map[key];
      if (hdr)  hdr.classList.toggle('sx-group-hdr--open', open);
      if (body) body.classList.toggle('collapsed', !open);
    });
  }

  // Dépliage automatique du groupe "CTA / VC" sur la sidebar DESKTOP quand
  // la page active lui appartient — appelé depuis showPage() ci-dessous,
  // car showPage() ne reconstruit PAS toute la nav à chaque navigation
  // (seules les classes "active" des items existants sont patchées) :
  // sans cet appel dédié, le dépliage automatique calculé dans buildNav()
  // ne s'appliquerait qu'au tout premier rendu de la sidebar, jamais aux
  // navigations suivantes. Patch en place (comme _applyGroupStates() ci-
  // dessus), jamais de reconstruction complète, et jamais d'écriture dans
  // localStorage : la préférence mémorisée (_ctavcOpen) n'est jamais
  // modifiée par ce forçage, seul l'affichage l'est.
  function _applyCtavcAutoOpen(cur) {
    var nav = document.getElementById('sidebar-nav');
    if (!nav) return;
    var grp = nav.querySelector('[data-group="ctavc"]');
    if (!grp) return;
    var hdr  = grp.querySelector('.sx-group-hdr');
    var body = grp.querySelector('.sx-group-body');
    var open = _ctavcOpen || (cur === 'cta-vc' || cur === 'heating-config');
    if (hdr)  hdr.classList.toggle('sx-group-hdr--open', open);
    if (body) body.classList.toggle('collapsed', !open);
  }

  function _toggleSec(which) {
    const mob = window.innerWidth <= 900;
    if (mob) {
      const wasPlng = _plngOpen, wasMaint = _maintOpen, wasGest = _gestOpen, wasStock = _stockOpen,
            wasAnly = _anlyOpen, wasAdm = _adminOpen, wasMxdoc = _mxdocOpen, wasCtavc = _ctavcOpen;
      _plngOpen = false; _maintOpen = false; _gestOpen = false; _stockOpen = false;
      _anlyOpen = false; _adminOpen = false; _mxdocOpen = false; _ctavcOpen = false;
      if (which === "plng")  _plngOpen  = !wasPlng;
      if (which === "maint") _maintOpen = !wasMaint;
      if (which === "gest")  _gestOpen  = !wasGest;
      if (which === "stock") _stockOpen = !wasStock;
      if (which === "anly")  _anlyOpen  = !wasAnly;
      if (which === "adm")   _adminOpen = !wasAdm;
      if (which === "mxdoc") _mxdocOpen = !wasMxdoc;
      if (which === "ctavc") _ctavcOpen = !wasCtavc;
    } else {
      if (which === "plng")  _plngOpen  = !_plngOpen;
      if (which === "maint") _maintOpen = !_maintOpen;
      if (which === "gest")  _gestOpen  = !_gestOpen;
      if (which === "stock") _stockOpen = !_stockOpen;
      if (which === "anly")  _anlyOpen  = !_anlyOpen;
      if (which === "adm")   _adminOpen = !_adminOpen;
      if (which === "mxdoc") _mxdocOpen = !_mxdocOpen;
      if (which === "ctavc") _ctavcOpen = !_ctavcOpen;
    }
    _sx("mx_sx_plng",  _plngOpen);
    _sx("mx_sx_maint", _maintOpen);
    _sx("mx_sx_gest",  _gestOpen);
    _sx("mx_sx_stock", _stockOpen);
    _sx("mx_sx_anly",  _anlyOpen);
    _sx("mx_sx_adm",   _adminOpen);
    _sx("mx_sx_mxdoc", _mxdocOpen);
    _sx("mx_sx_ctavc", _ctavcOpen);
    _applyGroupStates();
  }

  window.MX.toggleNavPlng   = function() { _toggleSec("plng"); };
  window.MX.toggleNavMaint  = function() { _toggleSec("maint"); };
  window.MX.toggleNavGest   = function() { _toggleSec("gest"); };
  window.MX.toggleNavStock  = function() { _toggleSec("stock"); };
  window.MX.toggleNavAnly   = function() { _toggleSec("anly"); };
  window.MX.toggleNavAdmin  = function() { _toggleSec("adm"); };
  window.MX.toggleNavMxDoc  = function() { _toggleSec("mxdoc"); };
  window.MX.toggleNavCtavc  = function() { _toggleSec("ctavc"); };
  window.MX.showCsoTab      = function(tab) { window._csoStartTab  = tab; MX.showPage('consommations'); };
  window.MX.showCtaVcTab    = function(tab) { window._ctavcStartTab = tab; MX.showPage('cta-vc'); };
  window.MX.showHeatingConfigTab = function(tab) { window._heatingConfigStartTab = tab; MX.showPage('heating-config'); };
  window.MX.showOrdersTab   = function(tab) { window._ordStartTab  = tab; MX.showPage('orders'); };
  window.MX.showIntTab      = function(tab) { window._intStartTab  = tab; MX.showPage('interventions'); };
  window.MX.showPmpTab      = function(tab) { window._pmpStartTab  = tab; MX.showPage('pmp'); };
  window.MX.showMxDocTab    = function(tab) { window._mxdocStartTab = tab; MX.showPage('mx-doc'); };

  window.MX.toggleCompact = function() {
    if (window.innerWidth <= 900) {
      MX.closeSidebar();
      return;
    }
    _compact = !_compact;
    _sx("mx_sx_compact", _compact);
    const sb = document.getElementById("sidebar");
    if (sb) sb.classList.toggle("sx-compact", _compact);
    buildNav();
  };

  // ── FAVORITES (Accès Rapide) ──
  const NAV_INFO = {
    'home':          { icon: 'fa-house',           l: 'Accueil' },
    'msgs':          { icon: 'fa-book-open',        l: 'Journal' },
    'planning':      { icon: 'fa-calendar-days',   l: 'Planning' },
    'gestion-semaine-tech': { icon: 'fa-user-clock', l: 'Gestion semaine tech' },
    'rvi':           { icon: 'fa-award',           l: 'RVI Techniciens' },
    'today-cl':      { icon: 'fa-list-check',      l: 'Checklists' },
    'mes-missions':  { icon: 'fa-list-check',      l: 'Mes missions' },
    'org-resp':      { icon: 'fa-users-gear',      l: 'Organisation' },
    'cta-vc':        { icon: 'fa-fire-flame-curved', l: 'CTA / VC' },
    'orders':        { icon: 'fa-box',             l: 'Stock' },
    'documents':     { icon: 'fa-book',            l: 'Bibliothèque' },
    'consommations': { icon: 'fa-gauge-high',       l: 'Compteurs' },
    'interventions': { icon: 'fa-wrench',          l: 'Interventions' },
    'pmp':           { icon: 'fa-screwdriver-wrench', l: 'Maintenance PMP' },
    'utilisateurs':  { icon: 'fa-users',           l: 'Utilisateurs' },
    'badges':        { icon: 'fa-medal',           l: 'Badges' },
    'corbeille':     { icon: 'fa-trash-can',       l: 'Corbeille' },
    'mx-doc':        { icon: 'fa-file-contract',   l: 'MX Doc' },
    'nav-visibility':{ icon: 'fa-eye',             l: 'Visibilité des modules' },
    'alert-config':  { icon: 'fa-bell',            l: 'Configuration des alertes' },
  };

  let _favsCache = null;

  function _userId() {
    const cu = MX.state.currentUser;
    const ad = MX.state.adminUser;
    if (cu) return (cu.name || cu.id || 'user').replace(/[^a-z0-9]/gi, '_').toLowerCase();
    if (ad) return (ad.email || 'admin').split('@')[0].replace(/[^a-z0-9]/gi, '_').toLowerCase();
    return null;
  }
  function _favLsKey() { return 'mx_favs_' + (_userId() || 'default'); }
  function _getFavsLocal() {
    try { return JSON.parse(localStorage.getItem(_favLsKey()) || '[]'); } catch(e) { return []; }
  }
  function _getFavs() {
    return _favsCache !== null ? _favsCache : _getFavsLocal();
  }
  async function _loadFavsFromFirestore() {
    const uid = _userId();
    if (!uid) { _favsCache = _getFavsLocal(); return; }
    try {
      const doc = await db.collection('user_prefs').doc(uid).get();
      const data = doc.exists ? doc.data() : null;
      _favsCache = (data && Array.isArray(data.favs)) ? data.favs : _getFavsLocal();
    } catch(e) {
      console.warn('[Favs] load:', e.message);
      _favsCache = _getFavsLocal();
    }
  }
  async function _saveFavsToFirestore(arr) {
    localStorage.setItem(_favLsKey(), JSON.stringify(arr));
    const uid = _userId();
    if (!uid) return;
    try {
      await db.collection('user_prefs').doc(uid).set({ favs: arr }, { merge: true });
    } catch(e) { console.warn('[Favs] save:', e.message); }
  }

  window.MX.toggleFav = function(pageId, label) {
    const favs = _getFavs().slice();
    const idx  = favs.findIndex(f => f.id === pageId);
    if (idx >= 0) {
      favs.splice(idx, 1);
    } else {
      if (favs.length >= 4) { MX.toast('Maximum 4 favoris atteint'); return; }
      favs.push({ id: pageId, label });
    }
    _favsCache = favs;
    buildNav();
    _saveFavsToFirestore(favs);
  };

  window.MX.reloadFavs = async function() {
    _favsCache = null;
    await _loadFavsFromFirestore();
    buildNav();
  };

  // ── PLANNING VIEW NAVIGATION ──
  window.MX.showPlanningView = function(view, filter) {
    if (MX.Pages.Planning && MX.Pages.Planning._setViewExternal) {
      MX.Pages.Planning._setViewExternal(view, filter || '');
    }
    MX.showPage('planning');
  };

  window.MX.showBibleCat = function(catId) {
    MX.state._bibleStartCat = catId;
    MX.showPage("documents");
  };
  window.MX.showAdminTab = function(tabId) {
    if (tabId === 'alerts' || tabId === 'alertes-config') { MX.showPage('alert-config'); return; }
    localStorage.setItem("mx_admin_tab", tabId);
    MX.showPage("utilisateurs");
  };

  // ── BUILD NAVIGATION ──
  function buildNav() {
    const sideNav = document.getElementById("sidebar-nav");
    const botNav  = document.getElementById("bottom-nav");
    if (!sideNav) return;
    const { DAYS, state } = MX;
    const cur    = state.currentPage || "";
    const canAll = MX.Auth.canSeeAll();

    // Admin / Responsable : tous les groupes ouverts par défaut
    // (conserver l'état localStorage uniquement si l'utilisateur a explicitement fermé = "0")
    if (canAll) {
      if (localStorage.getItem("mx_sx_gest")  !== "0") _gestOpen  = true;
      if (localStorage.getItem("mx_sx_stock") !== "0") _stockOpen = true;
      if (localStorage.getItem("mx_sx_anly")  !== "0") _anlyOpen  = true;
      if (localStorage.getItem("mx_sx_adm")   !== "0") _adminOpen = true;
      if (localStorage.getItem("mx_sx_mxdoc") !== "0") _mxdocOpen = true;
    }

    // ── SIDEBAR MODE (indépendant de currentUser pour les admins) ──
    const _isAdminFb    = MX.Auth.isAdmin();
    const _cuNav        = state.currentUser;
    const _isResponsable = !_isAdminFb && !!_cuNav && (_cuNav.role === 'responsable' || _cuNav.rank === 'responsable');

    let _sidebarMode;
    if (_isAdminFb) {
      _sidebarMode = 'ADMIN FIREBASE';
    } else if (_isResponsable) {
      _sidebarMode = 'RESPONSABLE';
    } else if (_cuNav) {
      _sidebarMode = 'TECHNICIEN';
    } else {
      _sidebarMode = 'AUCUN';
    }

    console.log(
      '%c[Maintix] 🧭 Sidebar Mode : ' + _sidebarMode,
      'color:#A78BFA;font-weight:700',
      '| canAll:', canAll,
      '| adminUser:', MX.state.adminUser ? MX.state.adminUser.email : 'null',
      '| currentUser:', _cuNav ? _cuNav.name + ' (' + _cuNav.role + ')' : 'null',
      '| Modules:', canAll ? 'TOUS' : (_cuNav && _cuNav.roleId ? 'filtrés par rôle' : 'défaut')
    );

    // La visibilité des modules NE dépend PAS de currentUser quand canSeeAll() est vrai.
    // _see n'utilise currentUser que pour les techniciens avec un rôle personnalisé.
    const _see = canAll
      ? () => true
      : (_cuNav && _cuNav.roleId)
        ? (mod) => MX.Auth.can(mod, 'view')
        : () => true;

    // ── DEBUG TRACKER ──
    const _dbg = [];
    const _dbgAdd = function(label) { _dbg.push(label); };

    function _item(id, icon, label, opts) {
      const o   = opts || {};
      const act = cur === id || (o.matchPages && o.matchPages.includes(cur));
      const cls = ["sx-item", o.sub ? "sx-sub" : "", act ? "active" : ""].filter(Boolean).join(" ");
      const fn  = o.fn || `MX.showPage('${id}')`;
      let r = "";
      if (o.badge)    r += `<span class="sx-badge" id="sxb_${id}"></span>`;
      if (o.dynBadge) r += `<span class="sx-dyn-badge" id="sxdb_${o.dynBadge}"></span>`;
      let star = '';
      if (o.favable && id) {
        const isFav = _getFavs().some(f => f.id === id);
        star = `<span class="sx-fav-star${isFav ? ' sx-fav-star--on' : ''}" onclick="event.stopPropagation();MX.toggleFav('${id}','${label}')" title="${isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}"><i class="fas fa-star"></i></span>`;
      }
      return `<button class="${cls}"${id ? ` data-page="${id}"` : ""} onclick="${fn}" title="${label}"><i class="fas ${icon} sx-ico${act ? " sx-ico--on" : ""}"></i><span class="sx-lbl">${label}</span>${r}${star}</button>`;
    }
    function _group(icon, icoCls, label, key, toggleFn, open, items, favId, favLabel) {
      let star = '';
      if (favId) {
        const isFav = _getFavs().some(f => f.id === favId);
        star = `<span class="sx-fav-star${isFav ? ' sx-fav-star--on' : ''}" onclick="event.stopPropagation();MX.toggleFav('${favId}','${favLabel || favId}')" title="${isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}"><i class="fas fa-star"></i></span>`;
      }
      // label may carry inline HTML (e.g. an alert-count badge) for the visible
      // <span>, but an HTML attribute like title="" must never receive raw markup —
      // its own quotes would break out of the attribute and leak as visible text.
      const titleLabel = String(label).replace(/<[^>]*>/g, '');
      return `<div class="sx-group" data-group="${key}">
    <button class="sx-group-hdr${open ? ' sx-group-hdr--open' : ''}" onclick="MX.${toggleFn}()" title="${titleLabel}">
      <i class="fas fa-chevron-right sx-group-chev"></i>
      <span class="sx-group-ico ${icoCls}"><i class="fas ${icon}"></i></span>
      <span class="sx-group-lbl">${label}</span>
      ${star}
    </button>
    <div class="sx-group-body${open ? '' : ' collapsed'}">${items}</div>
  </div>`;
    }

    let h = "";

    // ── Compact toggle ──
    h += `<button class="sx-compact-btn" onclick="MX.toggleCompact()" title="${_compact ? "Étendre" : "Réduire"}">
      <i class="fas fa-${_compact ? "angles-right" : "angles-left"}"></i><span class="sx-lbl">${_compact ? "" : "Réduire"}</span>
    </button>`;

    // ── 🏠 Accueil ──
    h += `<div class="sx-top">`;
    h += _item("home", "fa-house", "Accueil", { favable: true });
    h += `</div>`;

    // ── ⭐ Accès Rapide (favorites) ──
    const favs = _getFavs();
    h += `<div class="sx-quick">`;
    h += `<div class="sx-quick-hdr"><i class="fas fa-star sx-quick-star"></i><span class="sx-lbl">Accès Rapide</span>${favs.length > 0 ? `<span class="sx-quick-cnt">${favs.length}/4</span>` : ''}</div>`;
    if (favs.length > 0) {
      favs.forEach(f => {
        const fInfo = NAV_INFO[f.id] || {};
        const fAct  = cur === f.id;
        h += `<div class="sx-fav-row">
          <button class="sx-item sx-sub${fAct ? " active" : ""}" data-page="${f.id}" onclick="MX.showPage('${f.id}')" title="${f.label}" style="flex:1;min-width:0">
            <i class="fas ${fInfo.icon || "fa-circle"} sx-ico${fAct ? " sx-ico--on" : ""}"></i>
            <span class="sx-lbl">${f.label}</span>
          </button>
          <span class="sx-fav-rm" onclick="MX.toggleFav('${f.id}','${f.label}')" title="Retirer des favoris"><i class="fas fa-times"></i></span>
        </div>`;
      });
    } else {
      h += `<div class="sx-quick-empty"><span class="sx-lbl">Cliquez ⭐ sur un module pour l'épingler</span></div>`;
    }
    h += `</div>`;

    // ── 📋 PRIMARY MODULES (flat nav, no accordion) ──
    const clPages = ["today-cl", "mes-missions", ...DAYS.map(d => d.id)];
    h += `<div class="sx-modules">`;
    h += `<div class="sx-mod-sep"><span class="sx-lbl">Modules</span></div>`;
    const _nv = MX.NavVisibility ? MX.NavVisibility.shouldShow : () => true;
    const _nvAlertConfig = (MX.NavVisibility && MX.NavVisibility.shouldShowAlertConfig) ? MX.NavVisibility.shouldShowAlertConfig : () => true;
    if (_see('checklist')    && _nv('mes-missions'))  { h += _item("mes-missions",  "fa-list-check",    "Missions",      { favable: true, matchPages: clPages }); _dbgAdd("Missions"); }
    if (_see('counters')     && _nv('consommations')) { h += _item("consommations", "fa-gauge-high",    "Compteurs",     { favable: true, fn: "MX.showCsoTab('compteurs')" }); _dbgAdd("Compteurs"); }
    if (_see('interventions')&& _nv('interventions')) { h += _item("interventions", "fa-wrench",        "Interventions", { favable: true, dynBadge: "int" }); _dbgAdd("Interventions"); }
    if (_see('planning')     && _nv('planning'))      { h += _item("planning",      "fa-calendar-days", "Planning",      { favable: true }); _dbgAdd("Planning"); }
    h += `</div>`;

    // ── DIVIDER ──
    h += `<div class="sx-divider" aria-hidden="true"></div>`;

    // ── 📦 Gestion ──
    let gestItems = "";
    if (_see('resources') && _nv('documents')) { gestItems += _item("documents", "fa-book",     "Ressources",  { sub: true, favable: true }); _dbgAdd("Gestion > Ressources"); }
    if (_see('messages')  && _nv('msgs'))      { gestItems += _item("msgs",      "fa-book-open", "Journal",    { sub: true, badge: true, favable: true }); _dbgAdd("Gestion > Journal"); }
    if (gestItems) {
      h += _group("fa-cube", "sx-group-ico--cyan", "Gestion", "gest", "toggleNavGest", _gestOpen, gestItems, "documents", "Ressources");
      _dbgAdd("[Groupe] Gestion");
    }

    // ── 📦 Stock ──
    if (_see('stock') && _nv('stock')) {
      // Refonte Stock (UX) : UNE seule entrée « Stock » ; les onglets (Stock,
      // Inventaire, Commandes, Historique) sont dans la page. Mêmes règles de
      // visibilité, même favori « orders ». Les anciens identifiants d'onglet
      // restent acceptés par MX.showOrdersTab (voir orders.js:_VIEW_OF).
      // L'état d'ouverture de l'ancien groupe (_stockOpen, toggleNavStock,
      // mx_sx_stock) est laissé en place, sans effet (logique commune des
      // groupes non modifiée).
      h += _item("orders", "fa-box", "Stock", { favable: true, fn: "MX.showOrdersTab('articles')" });
      _dbgAdd("Stock");
    }

    // ── 🔥 CTA / VC (groupe accordéon, regroupe aussi Configuration
    // thermique) ── Remplace les deux entrées plates précédentes. Visible
    // par TOUS les rôles désormais (technicien inclus, pour les relevés de
    // température nécessaires au calcul des DJU) — _see('cta-vc')/
    // _see('heating-config') suivent le même mécanisme que les autres
    // modules ouverts aux techniciens (ex. 'planning', 'counters'), y
    // compris le système de rôles personnalisés (voir
    // assets/js/pages/admin.js:PERM_MODULES et assets/js/auth.js:can()).
    // MX.NavVisibility (_nv) reste le réglage Super Admin par profil
    // (tech/responsable), inchangé, et les deux modules restent deux
    // familles indépendantes dans nav-visibility.js : chaque section (les 5
    // onglets CTA/VC, puis les 4 onglets Configuration thermique) n'est
    // affichée que si SON module précis est visible, le groupe parent
    // s'affichant dès que l'un des deux l'est. La gestion des circuits/
    // configuration et les décisions sur les recommandations restent
    // réservées à canSeeAll() — voir MX.Pages.CtaVc._canManage() dans
    // cta-vc.js, qui protège chaque action, pas seulement l'affichage du
    // menu ; même principe pour la configuration structurelle des
    // bâtiments/installations/zones thermiques/courbes, protégée dans
    // heating-config.js lui-même et côté serveur.
    const _ctaVcSee  = _see('cta-vc')          && _nv('cta-vc');
    const _heatSee   = _see('heating-config')  && _nv('heating-config');
    if (_ctaVcSee || _heatSee) {
      let ctavcItems = "";
      if (_ctaVcSee) {
        [
          { tab: 'overview',        icon: 'fa-gauge-high',      l: "Vue d'ensemble" },
          { tab: 'circuits',        icon: 'fa-diagram-project', l: 'Circuits' },
          { tab: 'recommendations', icon: 'fa-lightbulb',       l: 'Recommandations' },
          { tab: 'history',         icon: 'fa-chart-line',      l: 'Historique & analyse' },
        ].forEach(t => {
          ctavcItems += `<button class="sx-item sx-sub" onclick="MX.showCtaVcTab('${t.tab}')" title="${t.l}"><i class="fas ${t.icon} sx-ico"></i><span class="sx-lbl">${t.l}</span></button>`;
        });
        // Onglet "Configuration CTA / VC" = gestion des circuits + réglages,
        // réservé au pilotage — même condition que cta-vc.js:_tabsHtml()
        // (_canManage() === MX.Auth.canSeeAll()), pour ne jamais proposer
        // dans la sidebar un onglet qui se replierait de toute façon sur
        // "Vue d'ensemble" une fois ouvert.
        if (canAll) {
          ctavcItems += `<button class="sx-item sx-sub" onclick="MX.showCtaVcTab('config')" title="Configuration CTA / VC"><i class="fas fa-sliders sx-ico"></i><span class="sx-lbl">Configuration CTA / VC</span></button>`;
        }
      }
      if (_heatSee) {
        ctavcItems += `<div class="sx-sec-sep"><span>CONFIGURATION THERMIQUE</span></div>`;
        [
          { tab: 'batiments',     icon: 'fa-building',                l: 'Bâtiments' },
          { tab: 'installations', icon: 'fa-temperature-three-quarters', l: 'Installations' },
          { tab: 'pieces',        icon: 'fa-door-open',               l: 'Zones thermiques' },
        ].forEach(t => {
          ctavcItems += `<button class="sx-item sx-sub" onclick="MX.showHeatingConfigTab('${t.tab}')" title="${t.l}"><i class="fas ${t.icon} sx-ico"></i><span class="sx-lbl">${t.l}</span></button>`;
        });
      }
      // Dépliage automatique quand une page du groupe est active, sans
      // jamais modifier la préférence mémorisée (localStorage) — l'état
      // manuel de l'utilisateur est restauré dès qu'il quitte ces pages.
      const _ctavcForceOpen = (cur === 'cta-vc' || cur === 'heating-config');
      h += _group("fa-fire-flame-curved", "sx-group-ico--violet", "CTA / VC", "ctavc", "toggleNavCtavc", _ctavcOpen || _ctavcForceOpen, ctavcItems);
      _dbgAdd("[Groupe] CTA / VC");
    }

    // ── 📊 Analyses ──
    if ((_see('counters') || _see('consumption')) && _nv('anly')) {
      let anlyItems = "";
      [
        { tab: "dashboard",   icon: "fa-gauge",          l: "Accueil" },
        { tab: "compteurs",   icon: "fa-camera",         l: "Relevés" },
        { tab: "analyses",    icon: "fa-percent",        l: "Analyses" },
        { tab: "alertes",     icon: "fa-bell",           l: "Alertes" },
        { tab: "exports",     icon: "fa-file-export",    l: "Exportations" },
      ].forEach(t => {
        anlyItems += `<button class="sx-item sx-sub" onclick="MX.showCsoTab('${t.tab}')" title="${t.l}"><i class="fas ${t.icon} sx-ico"></i><span class="sx-lbl">${t.l}</span></button>`;
      });
      h += _group("fa-chart-bar", "sx-group-ico--green", "Analyses", "anly", "toggleNavAnly", _anlyOpen, anlyItems, "consommations", "Analyses");
      _dbgAdd("[Groupe] Analyses");
    }

    // ── 🛠️ Maintenance PMP (respOnly) ──
    if (canAll && _nv('maint')) {
      var pmpItems = '';
      pmpItems += '<button class="sx-item sx-sub" onclick="MX.showPmpTab(\'dashboard\')" title="Tableau de bord PMP"><i class="fas fa-gauge sx-ico"></i><span class="sx-lbl">Tableau de bord</span></button>';
      pmpItems += '<button class="sx-item sx-sub" onclick="MX.showPmpTab(\'equipements\')" title="Équipements PMP"><i class="fas fa-wrench sx-ico"></i><span class="sx-lbl">Équipements</span></button>';
      pmpItems += '<button class="sx-item sx-sub" onclick="MX.showPmpTab(\'calendrier\')" title="Calendrier PMP"><i class="fas fa-calendar-days sx-ico"></i><span class="sx-lbl">Calendrier</span></button>';
      pmpItems += '<button class="sx-item sx-sub" onclick="MX.showPmpTab(\'interventions\')" title="Interventions PMP"><i class="fas fa-clipboard-list sx-ico"></i><span class="sx-lbl">Interventions</span></button>';
      pmpItems += '<button class="sx-item sx-sub" onclick="MX.showPmpTab(\'file\')" title="File d\'attente PMP"><i class="fas fa-inbox sx-ico"></i><span class="sx-lbl">File d\'attente</span></button>';
      pmpItems += '<button class="sx-item sx-sub" onclick="MX.showPmpTab(\'retards\')" title="Retards PMP"><i class="fas fa-triangle-exclamation sx-ico"></i><span class="sx-lbl">Retards</span></button>';
      pmpItems += '<button class="sx-item sx-sub" onclick="MX.showPmpTab(\'modeles\')" title="Modèles PMP"><i class="fas fa-layer-group sx-ico"></i><span class="sx-lbl">Modèles</span></button>';
      pmpItems += '<button class="sx-item sx-sub" onclick="MX.showPmpTab(\'import\')" title="Import CSV"><i class="fas fa-file-import sx-ico"></i><span class="sx-lbl">Import CSV</span></button>';
      pmpItems += '<button class="sx-item sx-sub" onclick="MX.showPmpTab(\'historique\')" title="Historique PMP"><i class="fas fa-clock-rotate-left sx-ico"></i><span class="sx-lbl">Historique</span></button>';
      h += _group("fa-screwdriver-wrench", "sx-group-ico--orange", "Maintenance PMP", "maint", "toggleNavMaint", _maintOpen, pmpItems, "pmp", "PMP");
      _dbgAdd("[Groupe] Maintenance PMP");
    }

    // ── 📄 MX Doc (respOnly) ──
    if (canAll && _nv('mxdoc')) {
      var mxdItems = '';
      mxdItems += '<button class="sx-item sx-sub" onclick="MX.showMxDocTab(\'modeles\')"    title="Mes modèles MX Doc"><i class="fas fa-layer-group sx-ico"></i><span class="sx-lbl">Mes modèles</span></button>';
      mxdItems += '<button class="sx-item sx-sub" onclick="MX.showMxDocTab(\'historique\')" title="Historique MX Doc"><i class="fas fa-clock-rotate-left sx-ico"></i><span class="sx-lbl">Historique</span></button>';
      mxdItems += '<button class="sx-item sx-sub" onclick="MX.showMxDocTab(\'parametres\')" title="Paramètres MX Doc"><i class="fas fa-sliders sx-ico"></i><span class="sx-lbl">Paramètres</span></button>';
      mxdItems += '<button class="sx-item sx-sub" onclick="MX.showPage(\'mx-room-list\')" title="Liste de chambres"><i class="fas fa-hotel sx-ico"></i><span class="sx-lbl">Liste de chambres</span></button>';
      h += _group("fa-file-contract", "sx-group-ico--cyan", "MX Doc", "mxdoc", "toggleNavMxDoc", _mxdocOpen, mxdItems, "mx-doc", "MX Doc");
      _dbgAdd("[Groupe] MX Doc");
    }

    // ── 🎯 Centre de Pilotage (respOnly) ──
    if (canAll) {
      const isAdmin = MX.Auth.isAdmin();
      function _tabBtn(tabId, icon, label) {
        return `<button class="sx-item sx-sub" onclick="MX.showAdminTab('${tabId}')" title="${label}"><i class="fas ${icon} sx-ico"></i><span class="sx-lbl">${label}</span></button>`;
      }
      function _pageBtn(pageId, icon, label) {
        return `<button class="sx-item sx-sub" onclick="MX.showPage('${pageId}')" title="${label}"><i class="fas ${icon} sx-ico"></i><span class="sx-lbl">${label}</span></button>`;
      }
      function _sec(label) {
        return `<div class="sx-sec-sep"><span>${label}</span></div>`;
      }
      let aItems = "";

      // Sous-sections dont chaque élément est soumis à la config de
      // visibilité (Super Admin) EN PLUS des conditions existantes — jamais
      // à leur place. Titre de sous-section masqué si tous ses éléments le
      // sont (aucune famille vide affichée, voir MX.NavVisibility).
      let secPilotage = "";
      if (_nv('org-resp'))             secPilotage += _pageBtn("org-resp",      "fa-clipboard-list",   "Organisation Responsable");
      if (_nv('gestion-semaine-tech')) secPilotage += _pageBtn("gestion-semaine-tech", "fa-user-clock", "Gestion semaine tech");
      if (_nv('rvi'))                  secPilotage += _pageBtn("rvi", "fa-award", "RVI Techniciens");
      // Archive hebdomadaire des checklists (ex-« Historique » de
      // SUPERVISION, onglet admin 'history' inchangé, données conservées) —
      // déplacée hors de Supervision (refonte Configuration des alertes).
      if (_nv('history'))              secPilotage += _tabBtn("history", "fa-box-archive", "Archive checklists");
      // CONFIGURATION THERMIQUE déplacée hors de PILOTAGE (passe de
      // finalisation) — voir plus bas, désormais visible aux techniciens
      // aussi (_see('heating-config') au lieu de canAll), même principe que
      // CTA / VC ci-dessous : consultation + relevés de zone thermique ouverts à
      // tous, la configuration structurelle (bâtiments/installations/
      // zones thermiques/courbes) reste protégée dans heating-config.js lui-même.
      // CTA / VC déplacé hors de PILOTAGE vers la navigation principale,
      // juste au-dessus du groupe "Analyses" — voir plus bas, désormais
      // visible aux techniciens aussi (_see('cta-vc') au lieu de canAll) :
      // les actions de pilotage restent protégées dans cta-vc.js lui-même.
      if (secPilotage) aItems += _sec("PILOTAGE") + secPilotage;

      // ÉQUIPE : jamais configurable (menus purement administratifs, restent
      // protégés par les rôles existants uniquement — voir audit §13).
      aItems += _sec("ÉQUIPE");
      aItems += _tabBtn("users",          "fa-users",            "Utilisateurs");
      aItems += _tabBtn("roles",          "fa-shield-halved",    "Rôles");

      let secSupervision = "";
      // « Alertes » + « Config Alertes » remplacés par un module unique.
      // Visibilité : nouvelle clé 'alert-config' ; tant que le Super Admin ne
      // l'a pas réglée, elle hérite des anciennes clés (visible si l'une des
      // deux l'était) — voir MX.NavVisibility.
      if (_nvAlertConfig())      secSupervision += _pageBtn("alert-config", "fa-bell",           "Configuration des alertes");
      if (_nv('logs'))           secSupervision += _tabBtn("logs",           "fa-chart-line",       "Activité");
      if (secSupervision) aItems += _sec("SUPERVISION") + secSupervision;

      // "Maintenance PMP" pointe vers la même page ('pmp') que le groupe
      // dédié ci-dessus — même clé de visibilité ('maint') pour les deux.
      let secMaintenance = "";
      if (_nv('maint')) secMaintenance += _pageBtn("pmp", "fa-screwdriver-wrench", "Maintenance PMP");
      if (secMaintenance) aItems += _sec("MAINTENANCE") + secMaintenance;

      let secConnaissances = "";
      if (_nv('bible-admin'))  secConnaissances += _tabBtn("bible-admin",  "fa-book-open", "Validation Bible");
      if (_nv('badges-admin')) secConnaissances += _tabBtn("badges-admin", "fa-medal",     "Badges");
      if (secConnaissances) aItems += _sec("CONNAISSANCES") + secConnaissances;

      let secDonnees = "";
      if (_nv('corbeille')) secDonnees += _pageBtn("corbeille", "fa-trash-can", "Corbeille & Archives");
      if (secDonnees) aItems += _sec("DONNÉES") + secDonnees;

      if (isAdmin) {
        aItems += `<div class="sx-admin-sep"><span>Super Admin</span></div>`;
        aItems += _tabBtn("superadmin",   "fa-hotel",           "Hôtels & Config");
        aItems += _tabBtn("pin",          "fa-key",             "Codes PIN & Accès");
        aItems += `<button class="sx-item sx-sub" onclick="MX.PwaDebug && MX.PwaDebug.open()" title="Diagnostic PWA"><i class="fas fa-wrench sx-ico"></i><span class="sx-lbl">Diagnostic PWA</span><span class="sx-count">DEBUG</span></button>`;
        // "Visibilité des modules" : réservé au VRAI Super Admin, jamais à
        // un admin Firebase quelconque — isAdmin() seul ne suffit pas ici.
        if (MX.Auth.isSuperAdmin && MX.Auth.isSuperAdmin()) {
          aItems += _pageBtn("nav-visibility", "fa-eye", "Visibilité des modules");
        }
      }
      const _alertCnt = window.MX.Alerts ? MX.Alerts.activeCount() : (MX.state.triggeredAlerts || []).filter(a => !a.acknowledged).length;
      const _alertBadge = _alertCnt ? `<span class="sx-dyn-badge" id="sxdb_alert-badge" style="display:inline-flex">${_alertCnt}</span>` : `<span class="sx-dyn-badge" id="sxdb_alert-badge" style="display:none"></span>`;
      h += _group("fa-crosshairs", "sx-group-ico--cyan", "Centre de Pilotage" + _alertBadge, "adm", "toggleNavAdmin", _adminOpen, aItems, "utilisateurs", "Centre de Pilotage");
      _dbgAdd("[Groupe] Centre de Pilotage");
    }

    // ── Paramètres (standalone) ──
    h += `<div class="sx-params">`;
    h += _item("parametres", "fa-gear", "Paramètres");
    _dbgAdd("Paramètres");
    h += `</div>`;

    // ── ÉTAT ACCORDÉONS (pré-render) ──
    console.group('%c[Maintix] 🗂️ État accordéons (pré-render)', 'color:#60A5FA;font-weight:700');
    console.log('Gestion          (_gestOpen)  :', _gestOpen,  '| localStorage "mx_sx_gest"  :', localStorage.getItem("mx_sx_gest"));
    console.log('Stock            (_stockOpen) :', _stockOpen, '| localStorage "mx_sx_stock" :', localStorage.getItem("mx_sx_stock"));
    console.log('Analyses         (_anlyOpen)  :', _anlyOpen,  '| localStorage "mx_sx_anly"  :', localStorage.getItem("mx_sx_anly"));
    console.log('Maintenance PMP  (_maintOpen) :', _maintOpen, '| localStorage "mx_sx_maint" :', localStorage.getItem("mx_sx_maint"));
    console.log('MX Doc           (_mxdocOpen) :', _mxdocOpen, '| localStorage "mx_sx_mxdoc" :', localStorage.getItem("mx_sx_mxdoc"));
    console.log('Centre Pilotage  (_adminOpen) :', _adminOpen, '| localStorage "mx_sx_adm"   :', localStorage.getItem("mx_sx_adm"));
    console.log('CTA / VC         (_ctavcOpen) :', _ctavcOpen, '| localStorage "mx_sx_ctavc" :', localStorage.getItem("mx_sx_ctavc"));
    console.warn('⚠️ _group() n\'injecte les enfants QUE si open === true. Groupes fermés = 0 enfants dans le DOM.');
    console.groupEnd();

    console.group('%c[Maintix] 📋 Modules générés par buildNav()', 'color:#4ADE80;font-weight:700');
    console.log('Total :', _dbg.length, 'entrées');
    _dbg.forEach(function(l, i) { console.log('  ' + (i + 1) + '.', l); });
    console.groupEnd();

    sideNav.innerHTML = h;

    // ── DOM AUDIT (post-render) ──
    setTimeout(function() {
      var _postGroups  = sideNav.querySelectorAll('.sx-group');
      var _postItems   = sideNav.querySelectorAll('.sx-item');
      var _postVisible = Array.from(_postGroups).filter(function(el) {
        var s = window.getComputedStyle(el);
        return s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity) > 0;
      });
      var groupLabels = Array.from(_postGroups).map(function(el) {
        var lbl = el.querySelector('.sx-group-lbl');
        return lbl ? lbl.textContent.trim() : '?';
      });
      var _sb = document.getElementById('sidebar');
      var _sbStyle = _sb ? window.getComputedStyle(_sb) : null;
      var _navStyle = window.getComputedStyle(sideNav);
      var _suspClasses = ['hidden', 'collapsed', 'mx-hidden', 'd-none'];
      var _sbSusp = _sb ? _suspClasses.filter(function(c) { return _sb.classList.contains(c); }) : [];
      var _navSusp = _suspClasses.filter(function(c) { return sideNav.classList.contains(c); });

      console.group('%c[Maintix] 🔍 Sidebar finale — DOM Audit (300ms)', 'color:#F59E0B;font-weight:700');
      console.log('Sections (.sx-group) :', _postGroups.length);
      console.log('Modules  (.sx-item)  :', _postItems.length);
      console.log('Groupes visibles     :', _postVisible.length);
      console.log('Groupes présents     :', groupLabels.join(', ') || '(aucun)');
      console.log('innerHTML vide       :', !sideNav.innerHTML.trim());
      console.log('sidebar display      :', _sbStyle ? _sbStyle.display : 'N/A');
      console.log('sidebar visibility   :', _sbStyle ? _sbStyle.visibility : 'N/A');
      console.log('sidebar opacity      :', _sbStyle ? _sbStyle.opacity : 'N/A');
      console.log('sidebar-nav display  :', _navStyle.display);
      console.log('sidebar-nav visibility:', _navStyle.visibility);
      if (_sbSusp.length)  console.warn('⚠️ Classes suspectes sur #sidebar    :', _sbSusp);
      if (_navSusp.length) console.warn('⚠️ Classes suspectes sur #sidebar-nav:', _navSusp);
      if (_postGroups.length === 0 && _dbg.length > 0) {
        console.error('❌ DOM vide mais modules générés — probable innerHTML overwrite après buildNav()');
      }

      // ── AUDIT ENFANTS PAR GROUPE ──
      console.group('%c[Maintix] 👶 Audit enfants par groupe', 'color:#C084FC;font-weight:700');
      _postGroups.forEach(function(grp) {
        var lblEl   = grp.querySelector('.sx-group-lbl');
        var bodyEl  = grp.querySelector('.sx-group-body');
        var hdrEl   = grp.querySelector('.sx-group-hdr');
        var nomGroupe = lblEl ? lblEl.textContent.replace(/\d+$/, '').trim() : '(inconnu)';
        var isOpen  = hdrEl ? hdrEl.classList.contains('sx-group-hdr--open') : false;
        var children = bodyEl ? bodyEl.querySelectorAll('.sx-item') : [];
        var childNames = Array.from(children).map(function(c) {
          var lbl = c.querySelector('.sx-lbl');
          return lbl ? lbl.textContent.trim() : '?';
        });
        if (children.length === 0) {
          console.error('❌ ERREUR : Le groupe "' + nomGroupe + '" est vide.',
            isOpen ? '(ouvert mais sans enfants — bug HTML)' : '(fermé — enfants non rendus car open === false)');
        } else {
          console.group(nomGroupe + ' — ' + children.length + ' enfant(s) | ouvert : ' + isOpen);
          childNames.forEach(function(n, i) { console.log('  ' + (i + 1) + '.', n); });
          console.groupEnd();
        }
      });
      console.groupEnd();

      console.groupEnd();
    }, 300);

    // Apply compact class — never on mobile (no compact mode on mobile)
    const sidebar = document.getElementById("sidebar");
    const isMob = window.innerWidth <= 900;
    if (sidebar) sidebar.classList.toggle("sx-compact", _compact && !isMob);

    // ── Bottom nav (mobile) — native bar: Accueil | Missions | ➕ | Compteurs | Planning ──
    const dayIds = DAYS.map(d => d.id);
    const allCl  = ["today-cl", "mes-missions", ...dayIds];
    let bot = `<div class="mbn-bar">`;
    bot += `<button class="mbn-btn${cur==="home"?" mbn-act":""}" onclick="MX.showPage('home')"><i class="fas fa-house"></i><span>Accueil</span></button>`;
    if (_see('checklist') && _nv('mes-missions')) bot += `<button class="mbn-btn${allCl.includes(cur)?" mbn-act":""}" onclick="MX.showPage('mes-missions')"><i class="fas fa-list-check"></i><span>Missions</span></button>`;
    bot += `<button class="mbn-fab" id="mbn-fab-btn" onclick="MX.openFabMenu()"><i class="fas fa-plus"></i></button>`;
    if (_see('counters') && _nv('consommations')) bot += `<button class="mbn-btn${cur==="consommations"?" mbn-act":""}" onclick="MX.showCsoTab('compteurs')"><i class="fas fa-gauge-high"></i><span>Compteurs</span></button>`;
    if (_see('planning') && _nv('planning')) bot += `<button class="mbn-btn${cur==="planning"?" mbn-act":""}" onclick="MX.showPage('planning')"><i class="fas fa-calendar-days"></i><span>Planning</span></button>`;
    bot += `</div>`;
    botNav.innerHTML = bot;

    _updBadges();
    MX.Auth.updateSidebarFooter && MX.Auth.updateSidebarFooter();
    buildDeskHeader();
  }

  // ── DESK HEADER ──
  function buildDeskHeader() {
    const el = document.getElementById("desk-header");
    if (!el) return;
    const { state } = MX;
    const cu    = state.currentUser;
    const admin = state.adminUser;

    let userHtml = '';
    if (admin) {
      const email    = admin.email || '';
      const initials = email.substring(0, 2).toUpperCase();
      userHtml = `<div class="dh-user" onclick="MX.Auth.logout()">
        <div class="dh-avatar" style="background:var(--cyan-dim);color:var(--cyan)">${MX.esc(initials)}</div>
        <span style="font-size:12px;max-width:120px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${MX.esc(email.split('@')[0])}</span>
        <i class="fas fa-sign-out-alt" style="font-size:11px;color:var(--red);margin-left:2px"></i>
      </div>`;
    } else if (cu) {
      const nc  = MX.userColors(cu.name);
      const bg  = cu.color || nc.bg;
      const fg  = cu.color ? MX._contrastColor(cu.color) : nc.fg;
      const _cuRoleDef = (MX.state.roles || []).find(r => r.id === cu.roleId);
      const lbl = _cuRoleDef ? (_cuRoleDef.emoji ? _cuRoleDef.emoji + ' ' + _cuRoleDef.name : _cuRoleDef.name) : (cu.role === 'responsable' ? 'Responsable' : 'Technicien');
      const _dhBorder = MX.badgeBorder ? MX.badgeBorder(cu.name) : null;
      userHtml = `<div class="dh-user" onclick="MX.Auth.clearCurrentUser()">
        <div class="dh-avatar" style="background:${bg};color:${fg}${_dhBorder?';border:2px solid '+_dhBorder:''}">${MX.esc(cu.name.substring(0,2).toUpperCase())}</div>
        <div>
          <div style="font-size:12px;font-weight:600;line-height:1.2">${MX.badgeTag ? MX.badgeTag(cu.name) : ''}${MX.esc(cu.name)}</div>
          <div style="font-size:10px;color:var(--text3);line-height:1.2">${lbl}</div>
        </div>
      </div>`;
    } else {
      userHtml = `<div class="dh-user" onclick="MX.Auth.showUserPicker()">
        <div class="dh-avatar" style="background:var(--bg4);color:var(--text3)"><i class="fas fa-user" style="font-size:10px"></i></div>
        <span style="font-size:12px;color:var(--text3)">Connexion</span>
      </div>`;
    }

    const seen      = _getMsgsSeen();
    const unread    = (state.announcements || []).filter(a => _tsMs(a.createdAt) > seen).length;
    const _hasNewVer = localStorage.getItem('mx_last_ver') !== _CHANGELOG_VER;

    el.innerHTML = `
      <div class="dh-search-wrap" onclick="document.getElementById('dh-search-inp') && document.getElementById('dh-search-inp').focus()" title="Rechercher une page">
        <i class="fas fa-search dh-search-ico"></i>
        <input id="dh-search-inp" class="dh-search-input" type="text" placeholder="Rechercher…" autocomplete="off"
          oninput="MX._dhSearch && MX._dhSearch(this.value)"
          onblur="setTimeout(function(){var d=document.getElementById('dh-search-drop');if(d)d.style.display='none'},180)"
          onfocus="MX._dhSearch && MX._dhSearch(this.value)">
      </div>
      <div class="dh-spacer"></div>
      <div class="dh-week" id="dh-week-label">
        <i class="fas fa-calendar-week" style="font-size:10px"></i>
        ${MX.esc(state.weekLabel || MX.mkWeekLabel())}
      </div>
      <div class="dh-spacer"></div>
      ${_hasNewVer ? `<button class="dh-btn dh-ver-btn" id="dh-ver-badge" onclick="MX.Updates.showModal()" title="Nouvelle version disponible">
        <i class="fas fa-rocket"></i>
        <span class="nav-badge show" style="background:var(--cyan);color:#fff;font-size:9px;font-weight:800">NEW</span>
      </button>` : ''}
      <button class="dh-btn" id="notif-bell-btn" onclick="MX.Notifs.toggleDrop()" title="Notifications">
        <i class="fas fa-bell"></i>
        <span class="nav-badge" id="notif-bell-badge"></span>
      </button>
      <button class="dh-btn" onclick="MX.showPage('msgs')" title="Journal">
        <i class="fas fa-book-open"></i>
        <span class="nav-badge${unread ? ' show' : ''}" id="dh-bell-badge">${unread > 9 ? '9+' : unread || ''}</span>
      </button>
      ${userHtml}
    `;
  }

  // ── DESKTOP RIGHT PANEL ──
  function buildDxPanel() {
    const el = document.getElementById('dx-panel');
    if (!el || window.innerWidth < 1280) return;

    const state   = MX.state;
    const e       = MX.esc;
    const todayId = MX.todayId ? MX.todayId() : '';

    // ── Programmation effective du jour — source UNIQUE pour "Résumé
    // journée" et "Planning" ci-dessous, pour qu'ils ne puissent plus jamais
    // se contredire (priorité week_slots/legacy déjà tranchée par
    // getEffectiveDaySchedule, voir audit Phase 3). ──
    const todaySchedule = MX.getEffectiveDaySchedule(todayId);
    const todayInstances = todaySchedule.instances;
    let total = 0, done = 0;
    todayInstances.forEach(function(inst) { total += inst.total; done += inst.done; });
    const pct    = total ? Math.round(done / total * 100) : 0;
    const pctCol = pct >= 80 ? '#22c55e' : pct >= 50 ? '#f97316' : '#3b82f6';

    // ── Missions (interventions + PMP from admin view) ──
    const missions  = state.missions || [];
    const ints      = missions.filter(m => !(m.isPmp || m.missionType === 'pmp') && !m.done);
    const pmps      = missions.filter(m => m.isPmp || m.missionType === 'pmp');
    const pmpsActive = pmps.filter(m => !m.done);
    const pmpsDone  = pmps.length - pmpsActive.length;

    // ── Stock critique ──
    // Correctif : le stock utilise qty / minQty (et non quantity / minStock,
    // jamais renseignés — la carte ne s'affichait donc jamais). Même règle
    // que la notification « Stock faible » : minQty > 0 et qty <= minQty.
    const critStock = (state.products || []).filter(p =>
      MX.StockCore ? MX.StockCore.isLow(p) : (parseInt(p.minQty, 10) > 0 && parseInt(p.qty || 0, 10) <= parseInt(p.minQty, 10))
    );

    let h = '';

    // ── Résumé journée ──
    h += '<div class="dxp-section">'
      + '<div class="dxp-hd"><i class="fas fa-sun dxp-ico"></i><span>Journée du jour</span></div>'
      + '<div class="dxp-prog-wrap">'
      + '<div class="dxp-prog-track"><div class="dxp-prog-fill" style="width:' + pct + '%;background:' + pctCol + '"></div></div>'
      + '<span class="dxp-prog-pct" style="color:' + pctCol + '">' + pct + '%</span>'
      + '</div>'
      + '<div class="dxp-jour-stats">'
      + '<div class="dxp-js"><strong>' + done + '</strong><span>Terminées</span></div>'
      + '<div class="dxp-js"><strong>' + (total - done) + '</strong><span>Restantes</span></div>'
      + '<div class="dxp-js"><strong>' + total + '</strong><span>Total</span></div>'
      + '</div>'
      + '</div>';

    // ── Planning — mêmes instances que "Résumé journée" ci-dessus, jamais
    // une source différente (c'est exactement l'incohérence corrigée). ──
    h += '<div class="dxp-section">'
      + '<div class="dxp-hd"><i class="fas fa-calendar-days dxp-ico"></i><span>Planning</span></div>';
    if (!todayInstances.length) {
      h += '<div style="font-size:11px;color:var(--text3);padding:2px 0">Aucun créneau aujourd\'hui</div>';
    }
    todayInstances.forEach(function(inst) {
      h += '<div class="dxp-slot-row">'
        + '<span class="dxp-slot-ico">' + e(inst.icon || '') + '</span>'
        + '<span class="dxp-slot-lbl">' + e(inst.name) + '</span>'
        + '<span class="dxp-slot-user">' + (inst.userName ? e(inst.userName) : '<span style="color:var(--text3)">—</span>') + '</span>'
        + '</div>';
    });
    h += '</div>';

    // ── Interventions ──
    h += '<div class="dxp-section">'
      + '<div class="dxp-hd"><i class="fas fa-wrench dxp-ico" style="color:#3b82f6"></i>'
      + '<span>Interventions</span>'
      + (ints.length ? '<span class="dxp-badge dxp-badge--blue">' + ints.length + '</span>' : '<span class="dxp-badge">0</span>')
      + '</div>';
    if (ints.length === 0) {
      h += '<div class="dxp-empty">Aucune intervention active</div>';
    } else {
      h += '<div class="dxp-list">';
      ints.slice(0, 4).forEach(function(m) {
        h += '<div class="dxp-item">'
          + '<div class="dxp-item-dot" style="background:#3b82f6"></div>'
          + '<div class="dxp-item-info">'
          + '<div class="dxp-item-ttl">' + e(m.text || '—') + '</div>'
          + (m.zone ? '<div class="dxp-item-sub">' + e(m.zone) + '</div>' : '')
          + '</div></div>';
      });
      if (ints.length > 4) h += '<div class="dxp-more">+' + (ints.length - 4) + ' de plus</div>';
      h += '</div>';
    }
    h += '</div>';

    // ── PMP ──
    var pmpStats = (MX.Pages.PMP && typeof MX.Pages.PMP.getStats === 'function') ? MX.Pages.PMP.getStats() : null;
    var totalPmpPlanned = pmpStats ? (pmpStats.thisMonthCount || 0) : 0;
    var pmpEnRetard     = pmpStats ? (pmpStats.enRetard || 0) : 0;
    var pmpTotal        = pmps.length || totalPmpPlanned;
    h += '<div class="dxp-section">'
      + '<div class="dxp-hd"><i class="fas fa-screwdriver-wrench dxp-ico" style="color:#a855f7"></i>'
      + '<span>Maintenance PMP</span>'
      + '<span class="dxp-badge' + (pmpsActive.length || pmpEnRetard ? ' dxp-badge--purple' : '') + '">'
      + (pmps.length ? pmpsDone + '/' + pmps.length : (totalPmpPlanned ? totalPmpPlanned + ' ce mois' : '0'))
      + '</span>'
      + '</div>';
    if (pmpsActive.length === 0) {
      if (pmps.length > 0) {
        h += '<div class="dxp-empty" style="color:var(--green)"><i class="fas fa-circle-check"></i> Tous les PMP terminés ✓</div>';
      } else if (pmpEnRetard > 0) {
        h += '<div class="dxp-empty" style="color:#ef4444"><i class="fas fa-triangle-exclamation"></i> ' + pmpEnRetard + ' PMP en retard</div>';
      } else if (totalPmpPlanned > 0) {
        h += '<div class="dxp-empty" style="color:#a855f7"><i class="fas fa-calendar-check"></i> ' + totalPmpPlanned + ' maintenances planifiées ce mois</div>';
      } else {
        h += '<div class="dxp-empty">Aucun PMP planifié ce mois</div>';
      }
    } else {
      h += '<div class="dxp-list">';
      pmpsActive.slice(0, 3).forEach(function(m) {
        var pd = m.pmpData || {};
        h += '<div class="dxp-item">'
          + '<div class="dxp-item-dot" style="background:#a855f7"></div>'
          + '<div class="dxp-item-info">'
          + '<div class="dxp-item-ttl">' + e(pd.equipmentName || m.text || '—') + '</div>'
          + (pd.zone ? '<div class="dxp-item-sub">' + e(pd.zone) + '</div>' : '')
          + '</div></div>';
      });
      if (pmpsActive.length > 3) h += '<div class="dxp-more">+' + (pmpsActive.length - 3) + ' de plus</div>';
      h += '</div>';
    }
    h += '</div>';

    // ── Alertes — voir alerts-ui.js pour le détail/normalisation ──
    if (window.MX.Alerts) h += MX.Alerts.renderDashboardSection();

    // ── Stock critique ──
    if (critStock.length > 0) {
      h += '<div class="dxp-section">'
        + '<div class="dxp-hd"><i class="fas fa-box-open dxp-ico" style="color:#f97316"></i>'
        + '<span>Stock critique</span>'
        + '<span class="dxp-badge dxp-badge--orange">' + critStock.length + '</span>'
        + '</div><div class="dxp-list">';
      critStock.slice(0, 4).forEach(function(p) {
        h += '<div class="dxp-item">'
          + '<div class="dxp-item-dot" style="background:#f97316"></div>'
          + '<div class="dxp-item-info">'
          + '<div class="dxp-item-ttl">' + e(p.name || '—') + '</div>'
          + '<div class="dxp-item-sub">Qté: ' + (parseInt(p.qty, 10) || 0) + ' · Min: ' + (parseInt(p.minQty, 10) || 0) + '</div>'
          + '</div></div>';
      });
      if (critStock.length > 4) h += '<div class="dxp-more">+' + (critStock.length - 4) + ' de plus</div>';
      h += '</div></div>';
    }

    el.innerHTML = h;
  }
  window.MX._refreshDxPanel = buildDxPanel;

  window.MX.updAlertBadge = function () { _updAlertBadge(); };
  function _updAlertBadge() {
    const alerts = MX.state.triggeredAlerts || [];
    const cnt    = window.MX.Alerts ? MX.Alerts.activeCount() : alerts.filter(a => !a.acknowledged).length;
    const el     = document.getElementById('sxdb_alert-badge');
    if (el) { el.textContent = cnt || ''; el.style.display = cnt ? '' : 'none'; }
    MX.Notifs && MX.Notifs.checkNewAlerts && MX.Notifs.checkNewAlerts(alerts);
  }

  function _updBadges() {
    const seen   = _getMsgsSeen();
    const unread = (MX.state.announcements || []).filter(a => _tsMs(a.createdAt) > seen).length;
    const val    = unread > 9 ? "9+" : (unread || "");
    const sxb = document.getElementById("sxb_msgs");
    if (sxb) { sxb.textContent = val; sxb.style.display = unread ? "" : "none"; }
    const bnb = document.getElementById("bnb_msgs");
    if (bnb) { bnb.textContent = val; bnb.className = "nav-badge" + (unread ? " show" : ""); }
    const dhb = document.getElementById("dh-bell-badge");
    if (dhb) { dhb.textContent = val; dhb.className = "nav-badge" + (unread ? " show" : ""); }
  }

  let _navRaf = null;
  function updateNavProgress() {
    if (_navRaf) return;
    _navRaf = requestAnimationFrame(() => { _navRaf = null; _doUpdateNavProgress(); });
  }
  function _doUpdateNavProgress() {
    _lastSyncTime = new Date();
    renderStatusBar();
    const { DAYS, state, getDaySlots } = MX;

    function _upd(id, pct) {
      const c  = pct >= 80 ? "done" : pct >= 40 ? "warn" : "low";
      const pf = document.getElementById("sxpf_" + id);
      const pp = document.getElementById("sxpp_" + id);
      if (pf) { pf.style.width = pct + "%"; pf.className = "sx-fill sx-fill--" + c; }
      if (pp) { pp.textContent = pct + "%";  pp.className = "sx-pct sx-pct--" + c; }
    }

    const todayId = MX.todayId ? MX.todayId() : "lundi";
    DAYS.forEach(day => {
      let t = 0, d = 0;
      getDaySlots(day.id).forEach(sl => {
        (state.tasks[`${day.id}_${sl}`] || []).forEach(task => {
          t++;
          if (state.checks[MX.checkKey(day.id, sl, task.id, MX.checkOwnerId(day.id, sl, task))]) d++;
        });
      });
      const pct = t ? Math.round(d / t * 100) : 0;
      _upd(day.id, pct);
      if (day.id === todayId) _upd("today-cl", pct);
    });

    _updBadges();
    buildDxPanel();
  }

  // ── CHANGELOG ──
  window.MX.CHANGELOG = [
    {
      ver: '1.1.08', date: '2026-09-03', emoji: '🔒',
      title: 'Check-lists personnelles & fiabilité des mises à jour mobile',
      changes: [
        'Check-lists : chaque technicien a désormais ses propres validations (plus de cases pré-cochées par un collègue ou une semaine précédente)',
        'Sélectionner un créneau ne valide plus aucune tâche automatiquement',
        'Correctif de la cause principale empêchant les téléphones de récupérer les nouveaux fichiers après une mise à jour',
        'Bandeau de mise à jour reformulé pour être plus clair',
      ]
    },
    {
      ver: '1.1.07', date: '2026-07-07', emoji: '🗓️',
      title: 'Redesign Planning & correctifs PMP',
      changes: [
        'Redesign complet de la page Planning : architecture plnx-, cartes techniciens premium, colonnes jours avec stats, tooltips CSS-only',
        'Correctifs PMP : stabilité et cohérence des données',
        'Améliorations de stabilité globale',
        'Mise à jour PWA — cache maintix-1.1.07, invalidation anciens assets',
      ]
    },
    {
      ver: '1.1.06', date: '2026-07-05', emoji: '📱',
      title: 'Bottom Navigation — reconstruction native iOS/Android',
      changes: [
        'SUPPRESSION — ancienne barre flottante (pill glassmorphism, left/right:12px, bottom:max(12px,...)) remplacée par barre pleine largeur',
        'Conteneur #bottom-nav : position:fixed bottom:0 left:0 right:0 — collé au bord physique, background étend la safe area',
        'Hauteur : calc(62px + env(safe-area-inset-bottom)) — 62px de contenu visible + safe area sous (iPhone encoche/Dynamic Island/Android)',
        '.mbn-bar : display:flex pleine largeur, hauteur var(--bottomnav-h) — plus de position:absolute ni de marges latérales',
        'FAB : translateY(-10px) — élévation réduite et cohérente, sans décaler les boutons adjacents',
        'Zone tactile : min-height:48px sur chaque .mbn-btn (standard iOS/Android)',
        'Indicateur actif : top:0 (trait en haut du bouton) — visible sur fond opaque',
        '.mbn-fmenu-panel : repositionné via var(--bottomnav-h) + safe-area — plus de valeur hardcodée 100px',
        'Nettoyage — supprimés : .bn, .bn-bar, .bottom-nav-inner (code mort), hacks !important, max(12px,...)',
        'Thème clair : #bottom-nav fond et bordure propres, .mbn-btn inactifs en gris neutre #6B7280',
        'Variable --bottomnav-h : 62px (mobile) — valeur unique dans la media query, eliminée la double déclaration',
      ]
    },
    {
      ver: '1.1.05', date: '2026-07-05', emoji: '🗂️',
      title: 'Refonte classement PMP — aucune mission invisible',
      changes: [
        '_normalizeMissionDate() : convertit Timestamp Firestore, YYYYMMDD, ISO, datetime → YYYY-MM-DD uniforme',
        '_isPmpRunning / _isPmpLate / _isPmpToday / _isPmpFuture : 4 fonctions, 1 responsabilité chacune',
        '_getPmpCategory() : classement déterministe avec fallback "Aujourd\'hui" + console.warn si aucune règle',
        'Classification : priorité En cours > Urgent > Aujourd\'hui > À venir — chaque mission dans exactement 1 catégorie',
        'À venir : toutes les missions futures incluses (plus de filtre range qui excluait les PMP au-delà de 7j)',
        'Filtre range 7/15/30 j devient filtre d\'affichage uniquement — bouton "Tout" ajouté',
        'Missions hors range affichées sous un séparateur "X PMP au-delà de N jours"',
        'Debug bloc : tableau par mission (id, dueDate normalisé, raw, today/future/running/late, catégorie finale)',
        'Badge "Diagnostic" sur les missions fallback pour identification immédiate',
      ]
    },
    {
      ver: '1.1.04', date: '2026-07-05', emoji: '🐛',
      title: 'Bouton "Prendre" — cause racine : serverTimestamp interdit dans arrayUnion',
      changes: [
        'BUG ROOT CAUSE — FV.serverTimestamp() à l\'intérieur de FV.arrayUnion() est interdit par Firestore : lève une exception synchrone non catchée → bouton inopérant sans aucun message',
        'FIX — logEntry.ts remplacé par un timestamp plain string ISO (jamais de sentinel dans arrayUnion)',
        'FIX — try/catch synchrone autour de toute la fonction pour capturer les exceptions SDK',
        'Diagnostic — console.log("[PMP] CLICK") en première ligne, log missionId + _allMissions + docRef.path',
        'Diagnostic — getDoc() immédiat après update pour vérifier les valeurs réelles dans Firestore',
        'Diagnostic — log Listener 1 + Listener 2 avec docChanges() complets',
      ]
    },
    {
      ver: '1.1.03', date: '2026-07-05', emoji: '🔧',
      title: 'Bouton "Prendre" PMP — diagnostic et correction complète',
      changes: [
        'FIX — _takePmpMission met à jour assignedTo=cu.name (+ takenBy) : la mission quitte Listener 2 et entre dans Listener 1 proprement',
        'Logs console complets sur toute la chaîne : clic → Firestore → listeners → re-render',
        'Carte "En cours" : boutons [Rendre] + [Valider] directement sur la carte (plus besoin d\'ouvrir le détail)',
        'CSS : .mm-v3-act-main--release (orange) + .mm-v3-act-sec (secondaire gris)',
      ]
    },
    {
      ver: '1.1.02', date: '2026-07-05', emoji: '🔍',
      title: 'Audit PMP — cause racine du filtre dayId identifiée et corrigée',
      changes: [
        'ROOT CAUSE — _getAllTasks() filtre if(dayId > todayId) supprimait toutes les missions PMP à échéance future',
        'FIX — Les missions PMP contournent le filtre date : seules les missions checklist/intervention futures sont filtrées',
        'Logs console ajoutés sur les 2 listeners Firestore, _mergeAllMissions et le flux PMP tab',
        'Bloc debug visuel "🔍 Debug flux PMP" dans l\'onglet PMP (collapsible) : compte les missions à chaque étape du filtre',
      ]
    },
    {
      ver: '1.1.01', date: '2026-07-05', emoji: '🔧',
      title: 'Correctifs workflow PMP — popup, visibilité, doublons',
      changes: [
        'BUG 1 — Popup "Créer maintenant" : HTML rendu correctement via object-style showModal',
        'BUG 2/3 — Mission créée avec assignedTo=null → visible par TOUS les techniciens',
        'BUG 3 — Double listener Firestore : missions assignées + PMP disponibles sans affectation',
        'BUG 4 — Protection doublons : bloque la création si une mission active existe déjà pour ce plan',
        "Onglet Aujourd'hui : n'affiche plus les missions déjà prises par le tech connecté",
        'missionType="pmp" ajouté systématiquement sur tous les docs missions PMP créés',
      ]
    },
    {
      ver: '1.1.00', date: '2026-07-05', emoji: '🛠️',
      title: 'Refonte module PMP — vue technicien par sous-onglets + activation anticipée',
      changes: [
        'Vue technicien PMP : 4 sous-onglets Aujourd\'hui / À venir / En cours / Urgent',
        'Onglet À venir : sélecteur de plage 7/15/30 jours avec liste de préparation',
        'Onglet En cours : uniquement les missions prises par le technicien connecté, avec progression',
        'Onglet Urgent : retards + haute/critique avec badge coloré',
        'Bloc "Aide à l\'intervention" par carte : durée, criticité, tâches, notes techniques',
        'Responsable PMP : bouton "Créer maintenant" pour activation anticipée d\'un plan',
        'Volet de droite : affiche les stats réelles du module PMP (getStats) même sans mission assignée',
        'Correction : "Aucun PMP planifié" ne s\'affiche plus si des maintenances existent',
      ]
    },
    {
      ver: '1.0.41', date: '2026-07-05', emoji: '⚙️',
      title: 'Correctif workflow PMP — bouton Prendre sur la carte + suppression en cascade',
      changes: [
        'Bouton "Prendre" visible sur la carte PMP tant que la mission n\'est pas attribuée',
        '"Ouvrir" n\'apparaît que lorsque la mission est prise par le technicien connecté',
        'Si une mission est déjà prise par quelqu\'un d\'autre : affichage du nom, aucun bouton',
        'Prise de mission enregistre un log automatique dans le journal : "X a pris cette maintenance\nJJ/MM/AAAA - HH:MM"',
        'Suppression d\'un équipement PMP supprime désormais aussi les missions Firestore associées (cascade complète)',
        'Correction : deux techniciens ne peuvent plus ouvrir la même maintenance simultanément',
      ]
    },
    {
      ver: '1.0.40', date: '2026-07-04', emoji: '🔧',
      title: 'Correction critique — Validation des missions PMP toujours accessible',
      changes: [
        'Fix comparaison de noms normalisée (trim + lowercase) — plus de blocage si casse ou espaces différents',
        'Rétrocompatibilité : missions assignées sans takenBy peuvent désormais être validées directement',
        'Bouton "Terminer directement" si la mission est assignée au technicien mais pas encore prise',
        'Responsable peut toujours valider n\'importe quelle mission PMP (canSeeAll)',
        'Diagnostics console détaillés à chaque ouverture de panneau PMP (_diagPmpValidation)',
        'Mise à jour dynamique du footer sans fermer/rouvrir le panneau (prise, rendu)',
        'Checklist activée/désactivée en temps réel après prise ou rendu de mission',
        'Dialogue de confirmation : champs optionnels affichés en ⚠ orange (jamais ✗ rouge)',
        'Seule condition obligatoire pour valider : Mission prise ✔',
        'Checklist, journal, photos, pièces : indicateurs informatifs uniquement, jamais bloquants',
      ]
    },
    {
      ver: '1.0.39', date: '2026-07-04', emoji: '🔄',
      title: 'Refonte du panneau mission PMP — workflow simplifié sans chrono',
      changes: [
        'Suppression complète du chrono dans les missions PMP et interventions',
        'Nouveau cycle de vie en 3 états : Disponible 🟣 → En cours 🟠 → Terminée 🟢',
        'Bouton "Prendre la mission" pour s\'attribuer une mission disponible',
        'Bouton "Rendre" pour libérer une mission prise (repassage en Disponible)',
        'Dialogue de confirmation avant validation : résumé journal, photos, checklist, pièces',
        'Bloc Informations équipement : référence, local, fréquence, dernière maintenance, dernier tech',
        'Bloc Historique : nb interventions, nb anomalies, date dernière panne',
        'Consignes techniques remontées en tête du panneau (priorité technicien)',
        'Journal technique avec avatars colorés (initiales), auteur et horodatage',
        'Galerie photos en 5 catégories : Avant, Pendant, Après, Plaque signalétique, Schéma électrique',
        'Photos multiples par catégorie — stockage en tableau Firestore (pmpPhotos)',
        'Visionneuse photo en lightbox au clic sur une miniature',
        'Sélecteur de pièces amélioré avec mise à jour temps réel de la liste',
        'Assistant Maintix intégré dans le panneau : retard, anomalies, composants récurrents',
        'Chaque recommandation IA explique son raisonnement (Pourquoi : …)',
      ]
    },
    {
      ver: '1.0.38', date: '2026-07-04', emoji: '🤖',
      title: 'Assistant IA Maintix — analyse intelligente du parc',
      changes: [
        'Panneau Assistant IA affiché en permanence sur chaque fiche équipement',
        'Analyse automatique : retard, taux de complétion checklist, anomalies',
        'Détection des composants récurrents dans les observations techniciens',
        'Estimation intelligente de la durée d\'intervention (basée sur l\'historique)',
        'Suggestions de pièces adaptées à la famille d\'équipement',
        'Statistiques temps réel : interventions réalisées, taux de retard, checklist',
        'Chaque recommandation explique pourquoi elle est faite (transparence IA)',
        'Layout deux colonnes sur desktop : fiche + IA côte à côte',
        'Adaptation mobile : panneau IA sous la fiche équipement',
        'Données 100 % locales — analyse des données Maintix, pas d\'IA externe',
      ]
    },
    {
      ver: '1.0.37', date: '2026-07-04', emoji: '🏭',
      title: 'PMP : plusieurs plans de maintenance par équipement',
      changes: [
        'Refonte du système PMP : 1 équipement → ∞ plans de maintenance indépendants',
        'Nouveau formulaire de plan : fréquence, durée, technicien, checklist, consignes',
        'Vue détail équipement : liste de tous les plans avec statut, échéances, historique',
        'Migration automatique des équipements existants vers le nouveau système',
        'Calendrier : affichage du nom du plan dans les événements',
        'Création d\'intervention directement depuis la fiche plan',
        'Génération automatique adaptée aux plans (planId/planName dans chaque intervention)',
        'Formulaire équipement simplifié : informations identitaires uniquement',
        'Suppression d\'un équipement : supprime aussi tous ses plans associés',
        'Collection Firestore pmp_plans : architecture multi-plans industrielle',
      ]
    },
    {
      ver: '1.0.36', date: '2026-07-04', emoji: '⚡',
      title: 'Moteur de recalcul intelligent des compteurs',
      changes: [
        'Modification d\'un relevé : correction de l\'index avec motif obligatoire',
        'Recalcul automatique chronologique de toutes les consommations du compteur',
        'Batch Firestore optimisé (500 opérations/lot) pour les grands historiques',
        'Journal d\'audit enrichi : ancienne valeur, nouvelle valeur, motif, auteur',
        'Overlay animé pendant le recalcul (Recalcul des analyses… ███████)',
        'Protection anti-concurrence : un seul recalcul à la fois par session',
        'Bouton "Modifier" sur chaque relevé (accès réservé au Responsable)',
        'Mise à jour automatique du lastIndex du compteur après recalcul',
      ]
    },
    {
      ver: '1.0.35', date: '2026-07-04', emoji: '🛠️',
      title: 'Refonte module Maintenance Préventive',
      changes: [
        '44 familles d\'équipements organisées en optgroups (Fluides & Eau, CVC, Électricité, Froid, Sécurité…)',
        'Fiche équipement en page complète avec 5 sections structurées',
        'Confirmation visuelle avant enregistrement (carte récapitulative)',
        'Validation des champs obligatoires : nom, famille, zone, fréquence',
        'Nouvelles durées : 15 min → 1 mois + champ libre "Autre"',
        'Correctif critique : la recherche ne perd plus le focus à chaque frappe',
        'Recherche étendue à tous les champs : famille, zone, technicien, criticité, notes…',
        'Section Documents réservée (PDF, Notice, Schéma, Photo, Vidéo, Manuel)',
        'Consignes techniques : zone de texte agrandie (min 180 px, redimensionnable)',
        'Commentaires : champ dédié par équipement',
      ]
    },
    {
      ver: '1.0.34', date: '2026-07-04', emoji: '🚀',
      title: 'Espace de travail Mission & Déploiement automatique',
      changes: [
        'Espace de travail quotidien : vue 25%/75% avec panneau latéral de tâches',
        'Sélection de tâche avec consigne, note et boutons de validation',
        'Mise à jour obligatoire et transparente : écran de déploiement automatique',
        'Mode Maintenance : blocage des techniciens pendant les déploiements',
        'Historique de déploiement enregistré dans Firestore',
        'Section "Maintenance" dans Paramètres (admin uniquement)',
        'Numéro de build affiché dans la barre de statut et À propos',
        '"Bienvenue" affiché une seule fois au premier lancement de la nouvelle version',
      ]
    },
    {
      ver: '1.0.33', date: '2026-06-26', emoji: '🔔',
      title: 'Centre de notifications unifié',
      changes: [
        'Icône 🔔 avec compteur dans la barre supérieure',
        'Panneau rapide : 10 dernières notifications par catégorie',
        'Page complète avec filtres : Messages, Interventions, Stock, Badges, Mises à jour, Système',
        'Notifications automatiques : nouveau message, stock faible, badge obtenu, version',
        'Actions : marquer lu, tout marquer lu, archiver, supprimer',
        'Activité récente de l\'accueil synchronisée avec le centre',
      ]
    },
    {
      ver: '1.0.32', date: '2026-06-26', emoji: '🔧',
      title: 'Corrections Sprint 1 & 2',
      changes: [
        'KPI missions cockpit corrigés (schéma admin vs interventions)',
        'Toasts admin corrigés (format boolean)',
        'Optimisation _autoRetard() — batch Firestore + early return',
        'Libération listener Firestore Bible à la navigation',
        'Nom hôtel et utilisateur corrects dans l\'accueil',
      ]
    },
    {
      ver: '1.0.31', date: '2026-06-26', emoji: '🚀',
      title: 'Système de gestion des versions',
      changes: [
        'Notification automatique lors d\'une nouvelle version',
        'Section "Nouveautés" dans Paramètres avec historique complet',
        'Badge "Nouvelle version" dans la barre supérieure',
        'Bannière PWA de mise à jour améliorée',
        'Gestion des versions dans Super Admin (Firestore)',
      ]
    },
    {
      ver: '1.0.30', date: '2026-06-20', emoji: '📊',
      title: 'Dashboard ultrawide & cockpit redesign',
      changes: [
        'Grille cockpit responsive (mobile → 2560px+)',
        'Fil d\'activité enrichi avec missions et messages',
        'Indicateurs d\'évolution des consommations (▲/▼)',
        'KPIs adaptés aux écrans 2560px et 3200px+',
        'Suppression des limitations de largeur ultrawide',
      ]
    },
    {
      ver: '1.0.29', date: '2026-06-10', emoji: '🏨',
      title: 'Configuration hôtel & maintenance BDD',
      changes: [
        'Panel Super Admin avec fiche hôtel complète (14 champs)',
        'Sélecteurs de couleur pour l\'identité visuelle',
        'Outils de maintenance Base de Données (5 opérations)',
        'Suppression du fond industriel/blueprint',
        'Fonctions getHotelConfig / saveHotelConfig en Firestore',
      ]
    },
    {
      ver: '1.0.28', date: '2026-05-15', emoji: '⭐',
      title: 'Badges professionnels & présence temps réel',
      changes: [
        'Système de badges professionnels assignables',
        'Indicateur de présence en temps réel',
        'Heartbeat de présence toutes les 2 minutes',
        'Affichage des badges dans le header utilisateur',
      ]
    },
  ];
  window.MX.appVer = window.MX_VERSION || "1.1.08";

  // ── STATUS BAR ──
  const _APP_VER   = window.MX_VERSION || "1.1.08";
  const _APP_BUILD = window.MX_BUILD   || 208;
  // Version "release" du système Bienvenue/Nouveautés — DÉCOUPLÉE de
  // _APP_VER (build technique généré automatiquement à chaque déploiement,
  // voir scripts/generate-version.sh). Basée sur CHANGELOG[0].ver, éditée à
  // la main uniquement lors d'une vraie nouveauté : le popup et le badge
  // "Nouvelle version" ne doivent réagir qu'à ces moments-là, jamais à
  // chaque déploiement technique.
  const _CHANGELOG_VER = (window.MX.CHANGELOG && window.MX.CHANGELOG[0] && window.MX.CHANGELOG[0].ver) || _APP_VER;
  let _lastSyncTime = null;
  let _presenceCount = 0;
  let _pendingSaves  = 0;
  let _isOffline     = !navigator.onLine;

  // Diagnostic counters (dev panel)
  window.MX._dbReads  = 0;
  window.MX._dbWrites = 0;
  window.MX._avgSyncMs = 0;
  let _syncSamples = 0;
  let _syncStart   = 0;

  window.addEventListener('online',  () => { _isOffline = false; renderStatusBar(); MX.toast('🟢 Connexion rétablie — données synchronisées'); });
  window.addEventListener('offline', () => { _isOffline = true;  renderStatusBar(); MX.toast('⚠️ Mode hors ligne', true); });

  // ── VIEWPORT HEIGHT — corrige le bug iOS Safari au premier lancement ──
  // iOS Safari: window.innerHeight est exact (exclut les barres du navigateur).
  // 100dvh peut être mal évalué avant le premier layout sur certains appareils.
  // Solution: --vh calculé en JS, mis à jour sur tous les événements de redimensionnement.
  function updateViewportHeight() {
    document.documentElement.style.setProperty('--vh', (window.innerHeight * 0.01) + 'px');
  }
  window.MX.updateViewportHeight = updateViewportHeight;

  // Appel immédiat — avant le premier paint
  updateViewportHeight();

  // On resize between mobile and desktop: close sidebar + clear overlay to avoid stuck state
  window.addEventListener('resize', (function() {
    var _lastMob = window.innerWidth <= 900;
    var _lastDesk = window.innerWidth >= 1280;
    return function() {
      updateViewportHeight();
      var mob  = window.innerWidth <= 900;
      var desk = window.innerWidth >= 1280;
      if (mob !== _lastMob) {
        _lastMob = mob;
        MX.closeSidebar();
        buildNav();
      }
      if (desk !== _lastDesk) {
        _lastDesk = desk;
        buildDxPanel();
      }
    };
  })());

  // Recalcul après rotation (iOS a besoin d'un délai pour mettre à jour innerHeight)
  window.addEventListener('orientationchange', () => {
    setTimeout(updateViewportHeight, 150);
    setTimeout(updateViewportHeight, 400); // deuxième passe — certains iOS sont lents
  });

  // visualViewport: API précise pour les claviers virtuels et les barres du navigateur
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', updateViewportHeight);
  }

  // Retour au premier plan (depuis une autre app)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') updateViewportHeight();
  });

  window.MX.syncStart = function () {
    _pendingSaves++;
    if (_pendingSaves === 1) _syncStart = performance.now();
    window.MX._dbWrites++;
    renderStatusBar();
  };
  window.MX.syncEnd   = function () {
    _pendingSaves = Math.max(0, _pendingSaves - 1);
    _lastSyncTime = new Date();
    MX.state._lastSync = _lastSyncTime.getTime();
    if (_pendingSaves === 0 && _syncStart > 0) {
      const elapsed = performance.now() - _syncStart;
      _syncSamples++;
      window.MX._avgSyncMs = window.MX._avgSyncMs + (elapsed - window.MX._avgSyncMs) / _syncSamples;
      _syncStart = 0;
    }
    renderStatusBar();
  };
  window.MX.syncFail  = function (retryFn) {
    _pendingSaves = Math.max(0, _pendingSaves - 1);
    _syncStart = 0;
    renderStatusBar();
    if (retryFn) {
      MX.toast('🔴 Échec de synchronisation', true);
    }
  };
  window.MX.snapshotReceived = function () {
    window.MX._dbReads++;
    _lastSyncTime = new Date();
    MX.state._lastSync = _lastSyncTime.getTime();
    renderStatusBar();
  };

  function _fmtTime(d) {
    if (!d) return "--:--";
    return d.getHours().toString().padStart(2, "0") + ":" + d.getMinutes().toString().padStart(2, "0");
  }

  function renderStatusBar() {
    const el = document.getElementById("status-bar");
    const t = _fmtTime(_lastSyncTime);
    const n = _presenceCount;
    const usersLabel = n + " utilisateur" + (n !== 1 ? "s" : "") + " connecté" + (n !== 1 ? "s" : "");

    let syncItem;
    if (_isOffline) {
      syncItem = `<span class="sb-item sb-offline"><i class="fas fa-wifi-slash"></i> Hors ligne</span>`;
    } else if (_pendingSaves > 0) {
      syncItem = `<span class="sb-item sb-syncing"><i class="fas fa-rotate fa-spin"></i> Synchronisation…</span>`;
    } else {
      syncItem = `<span class="sb-item"><i class="fas fa-cloud-arrow-up" style="color:var(--green)"></i> Synchronisé à ${t}</span>`;
    }

    if (el) {
      el.innerHTML =
        `<span class="sb-item"><span class="sb-dot${_isOffline ? ' sb-dot-red' : ''}"></span>${_isOffline ? 'Hors ligne' : 'Serveur opérationnel'}</span>` +
        `<span class="sb-sep">│</span>` +
        syncItem +
        `<span class="sb-sep">│</span>` +
        `<span class="sb-item" id="sb-users"><i class="fas fa-users"></i> ${usersLabel}</span>` +
        `<span class="sb-sep">│</span>` +
        `<span class="sb-item sb-ver"><i class="fas fa-rocket"></i> Maintix v${_APP_VER}</span>` +
        `<span class="sb-sep">│</span>` +
        `<span class="sb-item sb-ver" style="color:var(--text3)">Build ${_APP_BUILD}</span>`;
    }

    // Mobile topbar sync dot
    const dot = document.getElementById("topbar-sync-dot");
    if (dot) {
      if (_isOffline) {
        dot.className = "topbar-sync-dot topbar-sync-offline";
        dot.title = "Hors ligne";
      } else if (_pendingSaves > 0) {
        dot.className = "topbar-sync-dot topbar-sync-pending";
        dot.title = "Synchronisation en cours…";
      } else {
        dot.className = "topbar-sync-dot topbar-sync-ok";
        dot.title = "Synchronisé à " + t;
      }
    }
  }

  // ── ANN BANNER ──
  let _bannerIdx = 0;
  const _bannerDismissed = new Set(
    JSON.parse(sessionStorage.getItem("mx_ann_dismissed") || "[]")
  );

  function _getBannerAnns() {
    const cu = MX.state.currentUser || MX.state.adminUser;
    const userName = cu
      ? (cu.name || (cu.email ? cu.email.split("@")[0] : null))
      : null;
    return (MX.state.announcements || [])
      .filter(a => a.pinned || a.type === "urgent" || a.type === "important")
      .filter(a => !_bannerDismissed.has(a.id))
      .filter(a => !userName || !(a.readBy || []).includes(userName))
      .sort((a, b) => {
        const w = x => x.type === "urgent" ? 3 : x.pinned ? 2 : 1;
        return w(b) - w(a);
      });
  }

  function updateAnnBanner() {
    const el = document.getElementById("ann-banner");
    if (!el) return;
    const list = _getBannerAnns();
    if (!list.length) { el.classList.add("hidden"); return; }
    if (_bannerIdx >= list.length) _bannerIdx = 0;
    const ann   = list[_bannerIdx];
    const total = list.length;
    const LABELS = { urgent: "MESSAGE URGENT", important: "MESSAGE IMPORTANT", info: "INFORMATION", suggestion: "SUGGESTION", technique: "TECHNIQUE" };
    const COLORS = { urgent: "var(--red)", important: "var(--orange)", info: "var(--cyan)", suggestion: "var(--jour)", technique: "var(--green)" };
    const label = LABELS[ann.type] || "MESSAGE";
    const color = COLORS[ann.type] || "var(--cyan)";
    el.style.setProperty("--banner-color", color);
    el.innerHTML = `
      <div class="ann-banner-inner">
        <span class="ann-banner-icon" style="color:${color}"><i class="fas fa-megaphone"></i></span>
        <div class="ann-banner-body">
          <span class="ann-banner-label" style="color:${color}">${label}</span>
          <span class="ann-banner-text">${MX.esc(ann.content)}</span>
          ${ann.authorName ? `<span class="ann-banner-author">— ${MX.esc(ann.authorName)}</span>` : ""}
        </div>
        ${total > 1 ? `
          <div class="ann-banner-nav">
            <button onclick="MX.bannerPrev()" class="ann-banner-nav-btn"><i class="fas fa-chevron-left"></i></button>
            <span class="ann-banner-counter">${_bannerIdx + 1}/${total}</span>
            <button onclick="MX.bannerNext()" class="ann-banner-nav-btn"><i class="fas fa-chevron-right"></i></button>
          </div>
        ` : ""}
        <div class="ann-banner-actions">
          <button onclick="MX.bannerMarkRead('${ann.id}')" class="ann-banner-read" style="border-color:${color};color:${color}"><i class="fas fa-check"></i> <span>Marquer comme lu</span></button>
          <button onclick="MX.bannerClose('${ann.id}')" class="ann-banner-close" title="Fermer"><i class="fas fa-times"></i></button>
        </div>
      </div>
    `;
    el.classList.remove("hidden");
  }

  window.MX.bannerNext = function () {
    const list = _getBannerAnns();
    if (!list.length) return;
    _bannerIdx = (_bannerIdx + 1) % list.length;
    updateAnnBanner();
  };
  window.MX.bannerPrev = function () {
    const list = _getBannerAnns();
    if (!list.length) return;
    _bannerIdx = (_bannerIdx - 1 + list.length) % list.length;
    updateAnnBanner();
  };
  window.MX.bannerClose = function (id) {
    _bannerDismissed.add(id);
    sessionStorage.setItem("mx_ann_dismissed", JSON.stringify([..._bannerDismissed]));
    _bannerIdx = 0;
    updateAnnBanner();
  };
  window.MX.bannerMarkRead = async function (id) {
    const cu = MX.state.currentUser || MX.state.adminUser;
    const userName = cu
      ? (cu.name || (cu.email ? cu.email.split("@")[0] : "Admin"))
      : null;
    if (userName) await MX.DB.markReadAnnouncement(id, userName);
    MX.bannerClose(id);
  };

  // ── MISSION NOTIFICATIONS ──
  const _notifiedMissions = new Set();
  function _notifyNewMissions(prev, next) {
    const cu = MX.state.currentUser;
    if (!cu) return;
    const prevIds = new Set(prev.map(m => m.id));
    next.forEach(m => {
      if (!prevIds.has(m.id) && m.assignedTo === cu.name && !m.done && !_notifiedMissions.has(m.id)) {
        _notifiedMissions.add(m.id);
        if (window.MX && window.MX.Notifs && window.MX.Notifs.push) {
          window.MX.Notifs.push({
            title:       'Nouvelle intervention',
            description: m.text + (m.createdBy ? ' — de ' + m.createdBy : ''),
            type:        'mission',
            level:       'important',
            url:         '/?page=missions',
          });
        } else if ("Notification" in window && Notification.permission === "granted") {
          try { new Notification("Nouvelle intervention", { body: m.text + (m.createdBy ? " — de " + m.createdBy : ""), icon: "/assets/icons/icon-192.png" }); } catch(_) {}
        }
      }
    });
  }

  // ── FIRESTORE LISTENERS ──
  // Suivi par COORDONNÉES (pas un simple booléen) : voir _ensureDailyDjuPersisted
  // ci-dessous — permet de relancer la persistance quand la localisation est
  // modifiée en cours de session, pas seulement lors de la 1ère config.
  let _djuPersistState = { coordsKey: null, inFlight: false };

  // ── CYCLE DE VIE DES ÉCOUTEURS (LOT 0) ──
  // Les écouteurs globaux sont ouverts dès le démarrage (session anonyme).
  // Firestore réévalue les règles à chaque changement de session : un écouteur
  // refusé est définitivement coupé, et un écouteur resté ouvert garde le
  // filtrage côté client de l'ancien utilisateur (ex. notifications). Ils sont
  // donc ARRÊTÉS puis RELANCÉS à chaque changement de session (connexion PIN,
  // déconnexion, connexion Administrateur, fin de session après changement de
  // rôle) — jamais en double : setupListeners() arrête toujours les précédents.
  // Les données déjà en mémoire (MX.state) sont conservées jusqu'à l'arrivée des
  // nouvelles : rien ne disparaît de l'écran pendant la relance.
  let _appUnsubs = [];
  let _listenersStarted = false;
  let _listenersKey = null; // identité + droits sous lesquels les écouteurs ont été ouverts
  function _currentUid() { return (typeof auth !== 'undefined' && auth.currentUser && auth.currentUser.uid) || null; }
  function _stopAppListeners() {
    const list = _appUnsubs;
    _appUnsubs = [];
    list.forEach(off => { try { off(); } catch (e) { console.warn('[Écouteurs] arrêt impossible :', e); } });
  }
  // MX.DB vu par setupListeners : chaque désabonnement renvoyé par un listen*
  // est mémorisé pour pouvoir être arrêté au prochain changement de session.
  function _trackedDB(DB) {
    return new Proxy(DB, {
      get(target, key) {
        const v = target[key];
        if (typeof v !== 'function') return v;
        if (typeof key === 'string' && key.indexOf('listen') === 0) {
          return function () { const off = v.apply(target, arguments); if (typeof off === 'function') _appUnsubs.push(off); return off; };
        }
        return v.bind(target);
      }
    });
  }

  // ── INITIALISATIONS DU PREMIER LANCEMENT, TOLÉRANTES (LOT 0) ──
  // Une écriture refusée (règles Firestore, session anonyme) ne doit plus
  // empêcher le démarrage : l'échec est journalisé avec son nom et son code,
  // l'application démarre, et une nouvelle tentative a lieu au prochain
  // changement de session (droits éventuellement suffisants). Les fonctions
  // d'initialisation n'écrivent que les documents ABSENTS : aucune donnée
  // existante n'est jamais écrasée.
  const _INITS = ['initDefaults', 'initDefaultBadges', 'initShiftTemplateDefaults'];
  const _initFailed = new Set();
  async function _runInit(name) {
    try {
      await MX.DB[name]();
      if (_initFailed.delete(name)) console.info('[Initialisation] ' + name + ' : réussie après une nouvelle tentative.');
    } catch (e) {
      _initFailed.add(name);
      console.error('[Initialisation] ' + name + ' a échoué (' + ((e && e.code) || 'erreur') + ') — démarrage poursuivi, nouvelle tentative au prochain changement de session :', e);
    }
  }
  function _retryFailedInits() { return Promise.all(Array.from(_initFailed).map(_runInit)); }
  window.MX._initStatus = () => ({ failed: Array.from(_initFailed) });

  // Changement de session : relance des écouteurs, nouvelle tentative des
  // initialisations en échec, puis événement « mx:session-changed » pour les
  // modules qui gèrent leurs propres écouteurs (ex. Semaines types). Les
  // transitions rapprochées (déconnexion → session anonyme → connexion PIN)
  // sont regroupées : une seule relance, pour la session finale.
  // IDENTITÉ + DROITS de la session : UID, claim « role » (session PIN) et claim
  // « mxAdmin » (Administrateur). onIdTokenChanged prévient aussi d'un nouveau
  // jeton portant le MÊME UID mais d'autres droits (ex. rôle changé par le
  // serveur) ; un renouvellement normal du jeton (même clé) ne relance rien.
  let _sessionTimer = null;
  let _sessionSeq = 0;
  async function _sessionKey() {
    const u = (typeof auth !== 'undefined') ? auth.currentUser : null;
    if (!u) return { key: 'aucune', claims: {} };
    let claims = {};
    try { claims = ((await u.getIdTokenResult()) || {}).claims || {}; }
    catch (e) { console.warn('[Écouteurs] lecture des droits du jeton impossible :', e); }
    const role = typeof claims.role === 'string' ? claims.role : '';
    return { key: u.uid + '|' + role + '|' + (claims.mxAdmin === true ? 'mxAdmin' : ''), claims };
  }
  function _watchSession() {
    if (_watchSession.on || typeof auth === 'undefined' || !auth.onAuthStateChanged) return;
    _watchSession.on = true;
    const schedule = () => { clearTimeout(_sessionTimer); _sessionTimer = setTimeout(_onSessionChanged, 350); };
    auth.onAuthStateChanged(schedule);
    if (typeof auth.onIdTokenChanged === 'function') auth.onIdTokenChanged(schedule);
  }
  // Rôle prouvé par le serveur (jeton PIN de l'utilisateur affiché) : il fait
  // foi pour l'interface — le profil local n'affiche jamais un ancien rôle.
  function _syncCurrentUserRole(claims) {
    const cu = MX.state.currentUser;
    if (!cu || !claims || !claims.userId || claims.userId !== cu.id || typeof claims.role !== 'string') return;
    if (cu.role === claims.role && (cu.roleId || null) === (claims.roleId || null)) return;
    MX.Auth.setCurrentUser(Object.assign({}, cu, { role: claims.role, rank: claims.role === 'responsable' ? 'responsable' : 'utilisateur', roleId: claims.roleId || null }));
  }
  // Administrateur dont le claim mxAdmin a été retiré pendant la session : même
  // traitement qu'un compte e-mail sans droit à la connexion (auth.js) — la
  // session est fermée ; la déconnexion déclenche ensuite la relance normale.
  function _adminClaimLost(claims) {
    const prov = claims && claims.firebase && claims.firebase.sign_in_provider;
    return !!(MX.state.adminUser && prov === 'password' && claims.mxAdmin !== true);
  }
  async function _onSessionChanged() {
    if (!_listenersStarted) return;
    const seq = ++_sessionSeq;
    const s = await _sessionKey();
    if (seq !== _sessionSeq) return;          // un changement plus récent est déjà en cours de traitement
    if (s.key === _listenersKey) return;       // même identité, mêmes droits (ex. renouvellement du jeton)
    if (_adminClaimLost(s.claims)) {
      console.warn('[Écouteurs] Droit Administrateur retiré — fermeture de la session.');
      try { await auth.signOut(); } catch (e) { console.warn('[Écouteurs] déconnexion :', e); }
      return;
    }
    _listenersKey = s.key;
    console.info('[Écouteurs] Changement de session ou de droits — relance des écouteurs Firestore.');
    _syncCurrentUserRole(s.claims);
    setupListeners();
    _retryFailedInits();
    try { window.dispatchEvent(new CustomEvent('mx:session-changed', { detail: { uid: _currentUid() } })); }
    catch (e) { console.warn('[Écouteurs] événement de session :', e); }
    try { buildNav(); } catch (e) { console.warn('[Écouteurs] menu :', e); }
    _resetPagesForSession();
  }
  // Pages : leurs écouteurs propres appartiennent à l'ancienne session (ils
  // peuvent être coupés par un refus, ou montrer les données/droits de
  // l'utilisateur précédent) — ils sont fermés, puis la page affichée est
  // redessinée pour la nouvelle session (contrôles d'accès de la page compris :
  // une page réservée renvoie vers l'accueil ou affiche « Accès réservé »).
  // Phase D2-A : 'Conso' ajoutée (cso_* exige désormais une session PIN valide).
  const _SESSION_PAGES = ['OrgResp', 'MesMissions', 'Bible', 'Planning', 'Equipe', 'MxDoc', 'CtaVc', 'HeatingConfig', 'GestSemaine', 'Conso', 'PMP'];
  function _resetPagesForSession() {
    const P = MX.Pages || {};
    _SESSION_PAGES.forEach(k => {
      try { if (P[k] && typeof P[k]._destroy === 'function') P[k]._destroy(); }
      catch (e) { console.warn('[Écouteurs] fermeture des écouteurs de la page ' + k + ' :', e); }
    });
    const cp = MX.state.currentPage;
    if (cp) {
      try { renderPage(cp); }
      catch (e) { console.warn('[Écouteurs] réaffichage de la page ' + cp + ' :', e); }
    }
  }

  function setupListeners() {
    _stopAppListeners();
    _listenersStarted = true;
    const { state, Pages } = MX;
    const DB = _trackedDB(MX.DB);

    DB.listenWeek(data => {
      state.weekLabel = data.label || "";
      state.weekNum   = data.num   || 1;
      const dhWeek = document.getElementById("dh-week-label");
      if (dhWeek) dhWeek.innerHTML = `<i class="fas fa-calendar-week" style="font-size:10px"></i> ${MX.esc(state.weekLabel)}`;
      if (state.currentPage === "home") MX.Pages.Home.render();
    });

    DB.listenTeams(data => {
      state.teams = data;
    });

    DB.listenAlerts(data => {
      state.alerts = data;
    });

    DB.listenAssignments(data => {
      state.assignments = data;
      if (MX.DAYS.find(d => d.id === state.currentPage)) {
        MX.Pages.Checklist.render(state.currentPage);
      }
    });

    DB.listenChecks(data => {
      state.checks = data;
      updateNavProgress();
      if (MX.DAYS.find(d => d.id === state.currentPage)) MX.Pages.Checklist.render(state.currentPage);
      if (state.currentPage === "mes-missions") Pages.MesMissions && Pages.MesMissions.render();
      if (state.currentPage === "home")      MX.Pages.Home.render();
      if (state.currentPage === "orders")    MX.Pages.Orders.render();
    });

    DB.listenAllTasks((dayId, sl, items) => {
      state.tasks[`${dayId}_${sl}`] = items;
      updateNavProgress();
      if (state.currentPage === dayId)             MX.Pages.Checklist.render(dayId);
      if (state.currentPage === "mes-missions")    Pages.MesMissions && Pages.MesMissions.render();
      if (state.currentPage === "home")            MX.Pages.Home.render();
      if (state.currentPage === "admin")           MX.Pages.Admin.render();
    });

    DB.listenProducts(list => {
      MX.Notifs._checkStock(list);
      state.products = list;
      updateNavProgress();
      if (state.currentPage === "orders") MX.Pages.Orders.render();
      if (state.currentPage === "home")   MX.Pages.Home.render();
      if (state.currentPage === "admin")  MX.Pages.Admin.render();
    });

    DB.listenStockChecks(list => {
      state.stockChecks = list;
      if (state.currentPage === "orders") MX.Pages.Orders.render();
    });

    // Stock — Familles et Zones V1 (référentiels, lecture libre).
    if (DB.listenStockFamilies) DB.listenStockFamilies(list => {
      state.stockFamilies = list;
      if (state.currentPage === "orders") MX.Pages.Orders.render();
    });
    if (DB.listenStockZones) DB.listenStockZones(list => {
      state.stockZones = list;
      if (state.currentPage === "orders") MX.Pages.Orders.render();
    });

    DB.listenMessages(list => {
      state.messages = list;
      if (state.currentPage === "msgs") _markMsgsSeen();
      updateNavProgress();
      if (state.currentPage === "msgs")  MX.Pages.Messages.render();
      if (state.currentPage === "home")  MX.Pages.Home.render();
      if (state.currentPage === "admin") MX.Pages.Admin.render();
    });

    DB.listenUsers(list => {
      state.users = list;
      // Auto-restore session from localStorage after PC restart
      // Note: on restore même si adminUser est défini — currentUser est utilisé pour
      // l'affichage du nom/avatar dans la home et les pages métier, indépendamment des droits.
      if (!state.currentUser) {
        try {
          const saved = localStorage.getItem("mx_user");
          if (saved) {
            const u = JSON.parse(saved);
            const found = list.find(lu => lu.id === u.id);
            if (found) MX.Auth.setCurrentUser(found);
          }
        } catch(e) {}
      } else {
        // Nom de SA fiche corrigé par l'Administrateur : la session ouverte le
        // reprend aussitôt (profil local compris). Sinon les pages continueraient
        // à chercher les tâches, et à signer, sous l'ancien nom.
        const mine = list.find(lu => lu.id === state.currentUser.id);
        if (mine && mine.name && mine.name !== state.currentUser.name) {
          MX.Auth.setCurrentUser(mine);
          _resetPagesForSession();
        }
      }
      if (state.currentPage === "admin")    MX.Pages.Admin.render();
      if (state.currentPage === "planning" && window.MX.Pages.Planning && MX.Pages.Planning._onUsersUpdate) MX.Pages.Planning._onUsersUpdate();
    });

    DB.listenRoles(list => {
      state.roles = list;
      buildNav();
    });

    // Visibilité des modules (Super Admin) — écoute temps réel : erreur/
    // absence de document => cb(null), donc state.navVisibility reste
    // undefined et MX.NavVisibility.shouldShow() retombe sur "tout visible"
    // (valeurs par défaut, voir assets/js/pages/nav-visibility.js).
    DB.listenNavVisibility(cfg => {
      state.navVisibility = cfg || null;
      buildNav();
      if (state.currentPage === 'nav-visibility' && MX.Pages.NavVisibility) MX.Pages.NavVisibility.render();
    });

    DB.listenAlertRules(list => {
      console.log('[App] listenAlertRules callback:', list.length, 'alert rule(s) loaded into state');
      state.alertRules = list;
      if (state.currentPage === 'alert-config' && MX.Pages.AlertConfig) MX.Pages.AlertConfig.refresh();
      if (MX.AlertsEngine && !MX.AlertsEngine._started) {
        MX.AlertsEngine._started = true;
        MX.AlertsEngine.start();
      }
      if (state.currentPage === 'utilisateurs' || state.currentPage === 'admin') {
        MX.Pages.Admin && MX.Pages.Admin.render();
      }
    });

    // Alertes du moteur v2 (supervision_alerts) : responsable = toutes,
    // technicien = les siennes (règles Firestore) — badge et tableau de bord.
    try { MX.Pages.AlertConfig && MX.Pages.AlertConfig.ensureSubs(); } catch (e) { console.warn('[App] AlertConfig.ensureSubs', e); }

    // Date LOCALE, cohérente avec alerts-engine.js:_todayStr (correctif UTC) ;
    // state.todayDateStr (daily_claims, planning) volontairement inchangé.
    const _trigDate = (function () { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })();
    DB.listenTriggeredAlerts(_trigDate, list => {
      state.triggeredAlerts = list;
      if (state.currentPage === 'alert-config' && MX.Pages.AlertConfig) MX.Pages.AlertConfig.refresh();
      _updAlertBadge();
      buildDxPanel();
      if (state.currentPage === 'utilisateurs' || state.currentPage === 'admin') {
        MX.Pages.Admin && MX.Pages.Admin.render();
      }
    });

    // CSO meter-overconsumption alerts — loaded globally so the dashboard and
    // "toutes les alertes" view show them even without visiting Compteurs & Relevés.
    DB.listenCsoAlerts(list => {
      state.csoAlerts = list;
      _updAlertBadge();
      buildDxPanel();
    });

    DB.listenLogs(list => {
      state.logs = list;
      if (state.currentPage === "admin") MX.Pages.Admin.render();
    });

    DB.listenTransfers(list => {
      state.transfers = list;
      updateNavProgress();
      if (MX.DAYS.find(d => d.id === state.currentPage)) MX.Pages.Checklist.render(state.currentPage);
      if (state.currentPage === "mes-missions") Pages.MesMissions && Pages.MesMissions.render();
    });

    DB.listenMissions(list => {
      _notifyNewMissions(MX.state.missions || [], list);
      state.missions = list;
      updateNavProgress();
      if (MX.DAYS.find(d => d.id === state.currentPage)) MX.Pages.Checklist.render(state.currentPage);
      if (state.currentPage === "admin") MX.Pages.Admin.render();
    });

    DB.listenAnnouncements(list => {
      MX.Notifs._checkAnnouncements(list);
      state.announcements = list;
      if (state.currentPage === "msgs") _markMsgsSeen();
      updateNavProgress();
      updateAnnBanner();
      if (state.currentPage === "msgs") MX.Pages.Messages.render();
      if (state.currentPage === "home") MX.Pages.Home.render();
    });

    DB.listenAbsences(list => {
      state.absences = list;
      if (state.currentPage === 'utilisateurs') MX.Pages.Admin.render();
    });

    DB.listenPlanningShifts(list => {
      state.planningShifts = list;
      if (state.currentPage === 'planning' && Pages.Planning) Pages.Planning.render();
    });

    DB.listenBadges(list => {
      state.badges = list;
      if (state.currentPage === 'badges') Pages.Badges && Pages.Badges.render();
      if (state.currentPage === 'utilisateurs') Pages.Admin.render();
    });
    DB.listenUserBadges(map => {
      MX.Notifs._checkUserBadges(map);
      state.userBadges = map;
      buildNav();
      buildDeskHeader();
      MX.Auth.updateSidebarFooter && MX.Auth.updateSidebarFooter();
      const cp = state.currentPage;
      if (cp === 'badges')       { Pages.Badges  && Pages.Badges.render(); }
      else if (cp === 'msgs')    { Pages.Messages && Pages.Messages.render(); }
      else if (cp === 'missions'){ Pages.Missions && Pages.Missions.render(); }
      else if (cp === 'bible')   { Pages.Bible    && Pages.Bible.render(); }
      else if (cp === 'home')    { Pages.Home     && Pages.Home.render(); }
      else if (cp === 'planning'){ Pages.Planning && Pages.Planning.render(); }
      else if (cp === 'utilisateurs') { Pages.Admin && Pages.Admin.render(); }
      else if (cp === 'consommations') { Pages.Conso && Pages.Conso.render(); }
      else if (MX.DAYS && MX.DAYS.find(d => d.id === cp)) { Pages.Checklist && Pages.Checklist.render(cp); }
    });

    DB.listenPresence(count => {
      _presenceCount = count;
      renderStatusBar();
    });

    DB.listenPlanning(url => {
      state.planningUrl = url;
      if (state.currentPage === "home") MX.Pages.Home.render();
    });

    DB.listenNotes(data => {
      state.notes = data;
      if (MX.DAYS.find(d => d.id === state.currentPage)) MX.Pages.Checklist.render(state.currentPage);
    });

    DB.listenHistory(list => {
      state.history = list;
      if (state.currentPage === "admin") MX.Pages.Admin.render();
    });

    DB.listenOrders(list => {
      state.orders = list;
      if (state.currentPage === "orders") MX.Pages.Orders.render();
    });

    // ── Daily claims listener (today only) — legacy, gardé pour compatibilité
    // avec les semaines non encore préparées via Gestion semaine tech ──
    DB.listenDailyClaims(state.todayDateStr, data => {
      state.dailyClaims = data;
      const tid = MX.todayId ? MX.todayId() : null;
      if (tid && (state.currentPage === "today-cl" || state.currentPage === tid)) {
        MX.Pages.Checklist.render(tid);
      }
      if (state.currentPage === "mes-missions") Pages.MesMissions && Pages.MesMissions.render();
    });

    // ── Gestion semaine tech : affectations de la semaine en cours ──
    // Source d'affectation prioritaire (voir mes-missions.js) — si aucune
    // semaine n'a été préparée par le responsable, state.weekSlots reste
    // null et l'ancien mécanisme (dailyClaims ci-dessus) prend le relais.
    DB.listenWeekSlots(MX.weekKeyOf(new Date()), data => {
      state.weekSlots = data;
      const cp = state.currentPage;
      if (cp === "mes-missions") Pages.MesMissions && Pages.MesMissions.render();
      if (cp === "home") Pages.Home && Pages.Home.render();
      if (cp === "gestion-semaine-tech") Pages.GestSemaine && Pages.GestSemaine.render();
      if (cp === "rewards") Pages.Rewards && Pages.Rewards.render && Pages.Rewards.render();
      if (cp === "today-cl") Pages.Checklist.renderForRole ? Pages.Checklist.renderForRole() : Pages.Checklist.render(MX.todayId());
      if (MX.DAYS.find(d => d.id === cp)) Pages.Checklist.render(cp);
      buildDxPanel();
    });

    // ── Planning suggestions for today ──
    const _SHIFT_TO_SLOT = { '1': 'matin', '2': 'journee', '3': 'journee', '4': 'soir' };
    DB.loadPlanningMonth(new Date().getFullYear(), new Date().getMonth()).then(entries => {
      const sugg = {};
      Object.values(entries).forEach(e => {
        if (e.date === state.todayDateStr && _SHIFT_TO_SLOT[e.shiftCode]) {
          if (!sugg[e.userName]) sugg[e.userName] = _SHIFT_TO_SLOT[e.shiftCode];
        }
      });
      state.todayPlanSuggestions = sugg;
    }).catch(() => {});

    // ── Notifications listener (single global, filter client-side by user) ──
    DB.listenNotifications(list => {
      MX.Notifs.onUpdate(list);
    });

    // ── Hotel config (nom, couleurs, localisation météo) ──
    DB.getHotelConfig().then(cfg => {
      if (cfg) state.hotelConfig = cfg;
      if (state.currentPage === 'home' && MX.Pages.Home) MX.Pages.Home.render();
      _ensureDailyDjuPersisted(); // indépendant de la page affichée — voir plus bas
    }).catch(() => {});

    // ── CTA/VC — persistance quotidienne des DJU observés (weather_daily) ──
    // Appelée au démarrage puis à chaque fois que la localisation change en
    // cours de session (voir settings.js:_sttSaveEtablissement) — PAS depuis
    // assets/js/pages/home.js, pour ne plus dépendre de l'ouverture de
    // l'Accueil. Reste un palliatif client : si personne ne se connecte un
    // jour donné, ce jour reste vide — voir functions/index.js:
    // computeDailyWeatherDju (préparée, non déployée) pour la solution
    // serveur qui ne dépend d'aucune session utilisateur.
    // Idempotent (merge Firestore) — peut donc être appelée à chaque boot ou
    // changement de localisation sans risque de doublon. Le suivi se fait par
    // COUPLE DE COORDONNÉES (_djuPersistState.coordsKey), pas un simple
    // booléen "déjà tenté" : reconfigurer la MÊME localisation ne refait rien
    // (évite un fetch/write inutile), mais changer de localisation relance
    // bien un fetch + une écriture avec les NOUVELLES coordonnées — chaque
    // jour persisté est tagué `lat`/`lon` (coordonnées effectives au moment
    // de l'écriture) pour que l'historique weather_daily ne mélange jamais
    // silencieusement, sous une même date, les DJU observés d'une ancienne
    // localisation avec ceux d'une nouvelle (voir aussi functions/index.js,
    // même logique de tag côté fonction planifiée).
    // _inFlight protège uniquement contre un double appel concurrent pour LA
    // MÊME localisation pendant que la requête réseau est en cours — en cas
    // d'échec réseau, coordsKey n'est PAS mis à jour, donc le prochain appel
    // (reconfiguration, ou prochain boot) retente normalement.
    // Définie ICI (à l'intérieur de setupListeners, pas en sibling) pour
    // capturer `state` par fermeture — une version précédente définie à
    // l'extérieur levait "state is not defined" à chaque appel, erreur
    // silencieusement avalée par le .catch() ci-dessus (promesse rejetée,
    // jamais une exception non interceptée) : aucune donnée n'était alors
    // jamais écrite, sans aucune erreur visible en console.
    function _ensureDailyDjuPersisted() {
      if (!MX.Weather || !MX.Weather.getDaily || !MX.Dju || !MX.DB || !MX.DB.saveWeatherDailyBatch) return;
      const cfg = state.hotelConfig;
      const lat = cfg && typeof cfg.lat === 'number' ? cfg.lat : null;
      const lon = cfg && typeof cfg.lon === 'number' ? cfg.lon : null;
      if (lat === null || lon === null) return;
      const coordsKey = lat + ',' + lon;
      if (_djuPersistState.inFlight) return;
      if (_djuPersistState.coordsKey === coordsKey) return; // déjà persisté pour cette localisation
      _djuPersistState.inFlight = true;
      // Europe/Paris explicite (MX.Dju.parisDateStr), PAS le fuseau local de
      // l'appareil — voir assets/js/utils/dju.js pour le détail du bug
      // corrigé : un appareil réglé sur un autre fuseau pouvait soit ne
      // jamais persister un jour pourtant déjà observé à Paris (trou
      // d'historique), soit persister un jour pas encore terminé comme
      // "observed" définitif (donnée figée, plus jamais recalculée).
      const todayStr = MX.Dju.parisDateStr();
      MX.Weather.getDaily(lat, lon).then(raw => {
        _djuPersistState.inFlight = false;
        if (!raw) return; // échec réseau : coordsKey pas mis à jour, on retentera au prochain appel
        _djuPersistState.coordsKey = coordsKey;
        const series = MX.Dju.buildDailySeries(raw.daily, todayStr);
        const observed = series.filter(d => d.kind === 'observed' && d.dju19 !== null);
        if (!observed.length) return;
        const days = observed.map(d => ({ date: d.date, tMin: d.tMin, tMax: d.tMax, tMean: d.tMean, meanMethod: d.meanMethod, dju19: d.dju19, kind: 'observed', source: 'client-session-boot', lat: lat, lon: lon }));
        return MX.DB.saveWeatherDailyBatch(days);
      }).catch(err => {
        _djuPersistState.inFlight = false;
        console.warn('[CTA/VC] Échec enregistrement weather_daily (permission-denied attendu tant que les règles ne sont pas déployées) :', err);
      });
    }
    // Exposée pour settings.js : appelée à chaque sauvegarde de la
    // localisation (1ère config OU modification) — voir _sttSaveEtablissement
    // dans settings.js.
    window.MX.ensureDailyDjuPersisted = _ensureDailyDjuPersisted;
  }

  // ── INIT ──
  const _splashStart = performance.now();

  // Logs de version au démarrage
  console.log(
    '%c Maintix v' + _APP_VER + ' %c build ' + (window.MX_BUILD || '—'),
    'background:#8B5CF6;color:#fff;padding:3px 8px;border-radius:4px 0 0 4px;font-weight:700',
    'background:#1e1b4b;color:#a78bfa;padding:3px 8px;border-radius:0 4px 4px 0'
  );
  caches.keys().then(keys => {
    const swCache = keys.find(k => k.startsWith('maintix-')) || '—';
    console.log('[Maintix] Version app     :', _APP_VER);
    console.log('[Maintix] Cache SW actif  :', swCache);
    if (navigator.serviceWorker && navigator.serviceWorker.controller) {
      console.log('[Maintix] SW scriptURL    :', navigator.serviceWorker.controller.scriptURL);
    }
  }).catch(() => {});

  async function init() {
    MX.ThemeManager && MX.ThemeManager.init();
    const loadingTimeout = setTimeout(hideLoading, 4500);

    document.getElementById("modal-bg").addEventListener("click", e => {
      if (e.target === e.currentTarget) MX.closeModal();
    });

    MX.Auth.onLogin(() => {
      buildDeskHeader();
      MX.reloadFavs();
      if (MX.state.currentPage === "admin") MX.Pages.Admin.render();
      if (MX.state.currentPage === "home")  MX.Pages.Home.render();
      setTimeout(() => MX.showNotifOnboarding && MX.showNotifOnboarding(), 1500);
    });
    MX.Auth.onLogout(() => {
      _favsCache = null;
      // Guarantee modal + body are clean (may already be done by _destroyUI in auth.js)
      MX.closeModal();
      const _mbody = document.getElementById('m-body');
      if (_mbody) _mbody.innerHTML = '';
      buildDeskHeader();
      if (MX.state.currentPage === "admin") MX.Pages.Admin.render();
      if (MX.state.currentPage === "home")  MX.Pages.Home.render();
    });

    window.addEventListener("beforeinstallprompt", e => {
      e.preventDefault();
      MX._installPrompt = e;
      MX._canInstall = true;
    });
    window.addEventListener("appinstalled", () => { MX._canInstall = false; MX._installPrompt = null; });

    try {
      // Les 3 vérifications de données par défaut touchent des collections
      // indépendantes (config/week+teams+alerts+assignments+checks+tasks+
      // products+messages / badges / shift_templates) et n'utilisent jamais
      // le résultat l'une de l'autre — lancées en parallèle plutôt qu'en
      // chaîne (perf V1), sans changement de leur logique interne.
      // LOT 0 : chacune est tolérante (_runInit) — un refus n'empêche plus
      // setupListeners() ni le reste du démarrage.
      await Promise.all(_INITS.map(_runInit));
      setupListeners();
      // Clé de la session sous laquelle les écouteurs viennent d'être ouverts :
      // seul un changement d'identité ou de droits les relancera.
      _listenersKey = (await _sessionKey()).key;
      _watchSession();
      const _elapsed = performance.now() - _splashStart;
      await new Promise(r => setTimeout(r, Math.max(0, 2400 - _elapsed)));
    } catch (e) {
      console.error("Firebase init error:", e);
    }

    clearTimeout(loadingTimeout);
    hideLoading();
    updateViewportHeight(); // recalcul après login (picker utilisateur peut décaler le viewport)

    _lastSyncTime = new Date();
    renderStatusBar();
    buildNav();
    const _urlPage = new URLSearchParams(window.location.search).get("page");
    const _extraPages = new Set(["mes-missions","consommations","interventions","org-resp","cta-vc","heating-config","rvi"]);
    MX.showPage(_urlPage && (NAV.some(n => n && n.id === _urlPage) || _extraPages.has(_urlPage)) ? _urlPage : "home");

    // Favoris — hors du chemin critique du premier rendu (V1 perf) : la nav
    // s'affiche d'abord avec la dernière valeur connue (_getFavs() retombe
    // déjà sur _getFavsLocal() tant que _favsCache est null), puis se
    // reconstruit dès que Firestore confirme la liste réelle. Chargement,
    // stockage et comportement de _loadFavsFromFirestore() inchangés.
    _loadFavsFromFirestore().then(() => buildNav()).catch(() => {});

    // Presence heartbeat every 2 minutes
    setInterval(() => {
      const cu = MX.state.currentUser;
      const ad = MX.state.adminUser;
      const name = cu ? cu.name : (ad ? (ad.email || "admin").split("@")[0] : null);
      if (name) MX.DB.updatePresence(name);
    }, 120000);

    setTimeout(() => { MX.Auth.promptLogin && MX.Auth.promptLogin(); }, 600);

    MX.UpdateManager.init();

    MX.Notifs.init();
    MX.Updates.init();
    var _isAdmin = !!(MX.state.adminUser) || MX.Auth.canSeeAll();
    MX.Maintenance.init(_isAdmin);
  }

  function hideLoading() {
    const loading = document.getElementById("app-loading");
    const shell   = document.getElementById("app-shell");
    if (!loading || loading.classList.contains("fade-out")) return;
    loading.classList.add("fade-out");
    shell.classList.remove("hidden");
    // Recalcul du viewport après que le shell est visible (iOS recompute safe-area ici)
    updateViewportHeight();
    setTimeout(() => {
      loading.style.display = "none";
      updateViewportHeight(); // deuxième passe après la transition de fade
      // Logs diagnostic viewport (comparaison premier lancement vs après rotation)
      if (window.visualViewport) {
        console.log('[Maintix Viewport] innerHeight:', window.innerHeight,
          '| visualViewport.height:', window.visualViewport.height,
          '| outerHeight:', window.outerHeight,
          '| --vh:', (window.innerHeight * 0.01).toFixed(2) + 'px');
      }
    }, 420);
  }

  window.MX.tryInstall = function() {
    if (MX._installPrompt) {
      MX._installPrompt.prompt();
      MX._installPrompt.userChoice.then(() => { MX._installPrompt = null; MX._canInstall = false; });
    }
  };

  window.MX.enableNotifications = async function() {
    if (!("Notification" in window)) {
      MX.toast("Notifications non supportées sur ce navigateur", true); return;
    }
    const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const isStandalone = window.navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
    if (isIos && !isStandalone) {
      MX.showModal(
        "Installer l'app d'abord",
        "Sur iPhone/iPad, les notifications nécessitent que l'app soit installée. Appuyez sur 📤 puis « Sur l'écran d'accueil ».",
        [{ label: "OK", cls: "cancel" }]
      );
      return;
    }
    const perm = await Notification.requestPermission();
    if (perm === "granted") {
      MX.toast("Notifications activées ✓");
      const cu = MX.state.currentUser;
      const ad = MX.state.adminUser;
      if (cu) MX.Auth.setCurrentUser(cu);
      else if (ad) { /* FCM register triggered by auth state */ }
    } else {
      MX.toast("Notifications refusées — vérifiez les réglages", true);
    }
    MX.Auth.updateSidebarFooter && MX.Auth.updateSidebarFooter();
  };

  // ── NOTIFICATION ONBOARDING ──
  window.MX.showNotifOnboarding = function() {
    if (localStorage.getItem("mx_notif_prompted")) return;
    if (!("Notification" in window)) return;
    if (Notification.permission !== "default") {
      localStorage.setItem("mx_notif_prompted", "1");
      return;
    }
    localStorage.setItem("mx_notif_prompted", "1");

    const isIos        = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const isStandalone = window.navigator.standalone === true ||
                         window.matchMedia("(display-mode: standalone)").matches;

    const existing = document.getElementById("notif-onboard");
    if (existing) existing.remove();

    const overlay = document.createElement("div");
    overlay.id = "notif-onboard";
    overlay.style.cssText = "position:fixed;inset:0;background:rgba(8,11,20,0.85);z-index:600;display:flex;align-items:flex-end;justify-content:center;backdrop-filter:blur(8px)";

    overlay.innerHTML = (isIos && !isStandalone)
      ? `<div class="nof-sheet">
          <div class="nof-handle"></div>
          <div style="text-align:center;margin-bottom:20px">
            <div class="nof-icon" style="background:var(--bg4);border:1px solid var(--border3);color:var(--text2)">
              <i class="fas fa-mobile-screen"></i>
            </div>
            <div style="font-size:19px;font-weight:700;margin-bottom:8px">Installer Maintix</div>
            <div style="font-size:13px;color:var(--text2);line-height:1.6">
              Sur iPhone/iPad, les notifications nécessitent que l'app soit installée sur votre écran d'accueil.
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:20px">
            <div class="nof-step"><div class="nof-step-n">1</div><div>Appuyez sur <i class="fas fa-arrow-up-from-bracket" style="color:var(--cyan)"></i> <strong>Partager</strong> en bas de Safari</div></div>
            <div class="nof-step"><div class="nof-step-n">2</div><div>Choisissez <strong>"Sur l'écran d'accueil"</strong></div></div>
            <div class="nof-step"><div class="nof-step-n">3</div><div>Ouvrez Maintix depuis l'icône installée</div></div>
          </div>
          <button class="nof-btn-cancel" onclick="MX._closeNotifOnboard()">
            <i class="fas fa-check"></i> Compris, j'installe !
          </button>
        </div>`
      : `<div class="nof-sheet">
          <div class="nof-handle"></div>
          <div style="text-align:center;margin-bottom:24px">
            <div class="nof-icon" style="background:var(--cyan-dim);border:1px solid var(--cyan-border);color:var(--cyan)">
              <i class="fas fa-bell"></i>
            </div>
            <div style="font-size:19px;font-weight:700;margin-bottom:8px">Activer les notifications</div>
            <div style="font-size:13px;color:var(--text2);line-height:1.6;max-width:320px;margin:0 auto">
              Soyez alerté en temps réel des nouvelles interventions et tâches qui vous sont assignées.
            </div>
          </div>
          <div style="display:flex;flex-direction:column;gap:10px">
            <button class="nof-btn-primary" onclick="MX._doNotifPermission()">
              <i class="fas fa-bell"></i> Activer les notifications
            </button>
            <button class="nof-btn-cancel" onclick="MX._closeNotifOnboard()">Plus tard</button>
          </div>
        </div>`;

    overlay.addEventListener("click", e => { if (e.target === overlay) MX._closeNotifOnboard(); });
    document.body.appendChild(overlay);
  };

  window.MX._closeNotifOnboard = function() {
    const el = document.getElementById("notif-onboard");
    if (!el) return;
    el.style.transition = "opacity 0.2s";
    el.style.opacity = "0";
    setTimeout(() => el.remove(), 200);
  };

  window.MX._doNotifPermission = async function() {
    MX._closeNotifOnboard();
    await MX.enableNotifications();
  };

  function _primaryBadge(userName) {
    if (!userName) return null;
    const userBadges = MX.state.userBadges || {};
    const badges     = MX.state.badges || [];
    const ub = userBadges[userName] || [];
    if (!ub.length) return null;
    const badgeIds = ub.map(b => b.badgeId);
    return badges
      .filter(b => b.active && badgeIds.includes(b.id))
      .sort((a, b) => a.priority - b.priority)[0] || null;
  }

  window.MX.primaryBadge = _primaryBadge;

  // ── NOTIFICATIONS MODULE ──
  window.MX.Notifs = (function() {
    let _dropOpen = false;
    let _prevAnnIds = new Set();
    let _prevMsgIds = new Set();
    let _prevStockLow = new Set();
    let _prevUserBadgeIds = new Set();
    let _initialized = false;

    function _catColor(type) {
      const m = {
        message:      '#06B6D4',
        mission:      '#EF4444',
        checklist:    '#F97316',
        counter:      '#EAB308',
        intervention: '#F97316',
        absence:      '#8B5CF6',
        planning:     '#3B82F6',
        alert:        '#EF4444',
        stock:        '#EAB308',
        badge:        '#22C55E',
        update:       '#8B5CF6',
        system:       '#64748b',
      };
      return m[type] || '#06B6D4';
    }

    function _catIcon(type) {
      const m = {
        message:      '📩',
        mission:      '🔧',
        checklist:    '✅',
        counter:      '📊',
        intervention: '🛠️',
        absence:      '🗓️',
        planning:     '📅',
        alert:        '🚨',
        stock:        '📦',
        badge:        '🏆',
        update:       '🚀',
        system:       '⚙️',
      };
      return m[type] || '🔔';
    }

    function _fmtDate(ts) {
      if (!ts) return '';
      const d = ts.toDate ? ts.toDate() : new Date(ts);
      const now = new Date();
      const diff = now - d;
      if (diff < 60000) return 'À l\'instant';
      if (diff < 3600000) return Math.floor(diff / 60000) + ' min';
      if (diff < 86400000) return Math.floor(diff / 3600000) + 'h';
      return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' }) +
             ' · ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
    }

    function updateBell(notifications) {
      const unread = (notifications || []).filter(n => !n.read).length;
      const badge = document.getElementById('notif-bell-badge');
      if (!badge) return;
      badge.textContent = unread > 99 ? '99+' : (unread || '');
      badge.className = 'nav-badge' + (unread ? ' show' : '');
    }

    function _renderItemHtml(n, compact) {
      const color = _catColor(n.type);
      const icon  = n.icon || _catIcon(n.type);
      const time  = _fmtDate(n.createdAt);
      return `<div class="notif-item${n.read ? '' : ' notif-item--unread'}"
        onclick="MX.Notifs.onItemClick('${MX.esc(n.id)}')" data-id="${MX.esc(n.id)}">
        <div class="notif-item-icon" style="color:${color};background:${color}22">${icon}</div>
        <div class="notif-item-body">
          <div class="notif-item-title">${MX.esc(n.title)}</div>
          ${!compact && n.description ? `<div class="notif-item-desc">${MX.esc(n.description)}</div>` : ''}
          <div class="notif-item-meta">
            <span style="color:${color};font-size:10px;font-weight:600">${_catIcon(n.type)} ${n.type}</span>
            ${n.author ? `<span class="notif-meta-sep">·</span><span>${MX.esc(n.author)}</span>` : ''}
            ${time ? `<span class="notif-meta-sep">·</span><span>${time}</span>` : ''}
          </div>
        </div>
        ${!n.read ? '<div class="notif-dot"></div>' : ''}
      </div>`;
    }

    function _renderDropHtml(notifs, unread) {
      const items = notifs.length
        ? notifs.map(n => _renderItemHtml(n, true)).join('')
        : '<div class="notif-empty"><i class="fas fa-bell-slash"></i><div>Aucune notification</div></div>';
      return `<div class="notif-drop-header">
          <span class="notif-drop-title">Notifications${unread ? `<span class="notif-count">${unread}</span>` : ''}</span>
          ${unread ? `<button class="notif-mark-all" onclick="MX.Notifs.markAllRead()">Tout lire</button>` : ''}
        </div>
        <div class="notif-drop-list">${items}</div>
        <div class="notif-drop-footer">
          <button class="notif-see-all" onclick="MX.Notifs._closeDrop();MX.showPage('notifs')">
            Voir toutes les notifications
          </button>
        </div>`;
    }

    function toggleDrop() {
      if (_dropOpen) _closeDrop();
      else _openDrop();
    }

    function _openDrop() {
      _closeDrop();
      const notifs = (MX.state.notifications || []).slice(0, 10);
      const unread = notifs.filter(n => !n.read).length;
      const drop = document.createElement('div');
      drop.id = 'notif-drop';
      drop.className = 'notif-drop';
      drop.innerHTML = _renderDropHtml(notifs, unread);
      document.body.appendChild(drop);
      const bell = document.getElementById('notif-bell-btn');
      if (bell) {
        const rect = bell.getBoundingClientRect();
        drop.style.top  = (rect.bottom + 8) + 'px';
        drop.style.right = (window.innerWidth - rect.right) + 'px';
      }
      _dropOpen = true;
      setTimeout(() => { document.addEventListener('click', _outsideClick); }, 0);
    }

    function _closeDrop() {
      const el = document.getElementById('notif-drop');
      if (el) el.remove();
      _dropOpen = false;
      document.removeEventListener('click', _outsideClick);
    }

    function _outsideClick(e) {
      const drop = document.getElementById('notif-drop');
      const bell = document.getElementById('notif-bell-btn');
      if (drop && !drop.contains(e.target) && bell && !bell.contains(e.target)) {
        _closeDrop();
      }
    }

    // Destinataire des notifications personnelles de la session : nom du
    // technicien / responsable, ou préfixe de l'e-mail de l'Administrateur.
    // UNIQUE source pour le filtre (onUpdate) et « Tout marquer comme lu ».
    function _notifOwner() {
      const cu = MX.state.currentUser;
      const ad = MX.state.adminUser;
      return cu ? cu.name : (ad ? (ad.email || 'admin').split('@')[0] : null);
    }

    // Écriture refusée (règles Firestore) ou impossible (connexion) : message
    // compréhensible ; l'écouteur rétablit ensuite l'état réel à l'écran.
    function actionError(e, what) {
      console.warn('[Notifs] ' + (what || 'action') + ' :', e);
      const code = (e && e.code) || '';
      const part = (e && e.failed && e.total > 1) ? (e.failed + ' notification(s) sur ' + e.total + ' : ') : '';
      let msg;
      if (code === 'permission-denied') msg = 'Action refusée : cette notification ne vous appartient pas ou votre session a expiré.';
      else if (code === 'unavailable' || code === 'deadline-exceeded' || (typeof navigator !== 'undefined' && navigator.onLine === false)) msg = 'Connexion impossible : l\'action n\'a pas été enregistrée. Réessayez.';
      else msg = 'L\'action n\'a pas pu être enregistrée. Réessayez.';
      MX.toast && MX.toast((what ? what + ' — ' : '') + part + msg, true);
    }

    function onItemClick(id) {
      const n = (MX.state.notifications || []).find(x => x.id === id);
      MX.DB.markNotificationRead(id, n).catch(function(e) { actionError(e, 'Lecture'); });
      if (n) n.read = true;
      updateBell(MX.state.notifications || []);
      if (_dropOpen) {
        const items = (MX.state.notifications || []).slice(0, 10);
        const unread = items.filter(n => !n.read).length;
        const drop = document.getElementById('notif-drop');
        if (drop) drop.innerHTML = _renderDropHtml(items, unread);
      }
    }

    function markAllRead() {
      MX.DB.markAllNotificationsRead(_notifOwner()).catch(function(e) { actionError(e, 'Tout marquer comme lu'); });
      (MX.state.notifications || []).forEach(n => { n.read = true; });
      updateBell(MX.state.notifications || []);
      _closeDrop();
      if (MX.state.currentPage === 'notifs' && MX.Pages.Notifications) {
        MX.Pages.Notifications.render();
      }
    }

    function onUpdate(allNotifications) {
      // Filter by current user (or 'all' for broadcasts)
      const uid = _notifOwner();
      // Notification « pour tous » : état lu / archivé PERSONNEL (readBy /
      // archivedBy — sécurisation phase A, voir db.js:notifStateFor).
      const rk = MX.DB.notifReaderKey ? MX.DB.notifReaderKey() : null;
      const notifications = allNotifications
        .filter(n => n.userId === 'all' || (uid && n.userId === uid))
        .map(n => {
          if (n.userId !== 'all' || !MX.DB.notifStateFor) return n;
          const s = MX.DB.notifStateFor(n, rk);
          return s.archived ? null : Object.assign({}, n, { read: s.read });
        })
        .filter(Boolean);
      MX.state.notifications = notifications;
      updateBell(notifications);
      if (MX.state.currentPage === 'notifs' && MX.Pages.Notifications) {
        MX.Pages.Notifications.render();
      }
      if (_dropOpen) {
        const items = notifications.slice(0, 10);
        const unread = items.filter(n => !n.read).length;
        const drop = document.getElementById('notif-drop');
        if (drop) drop.innerHTML = _renderDropHtml(items, unread);
      }
    }

    // Called from setupListeners to detect new announcements
    function _checkAnnouncements(list) {
      if (!_initialized) { _prevAnnIds = new Set(list.map(a => a.id)); return; }
      list.forEach(a => {
        if (!_prevAnnIds.has(a.id)) {
          _prevAnnIds.add(a.id);
          MX.DB.createNotification({
            key: `ann_${a.id}`,
            type: 'message',
            title: '📩 Nouveau message',
            description: a.content ? a.content.slice(0, 80) : '',
            icon: '📩',
            author: a.authorName || '',
            userId: 'all',
          }).catch(function(e) { console.warn('[Notifs] createNotification (ann) error:', e); });
        }
      });
    }

    // Called from setupListeners to detect low-stock products
    function _checkStock(list) {
      const lowNow = new Set();
      list.forEach(p => {
        if (p.minQty > 0 && p.qty <= p.minQty) {
          lowNow.add(p.id);
          if (!_prevStockLow.has(p.id)) {
            MX.DB.createNotification({
              key: `stock_${p.id}`,
              type: 'stock',
              title: '📦 Stock faible',
              description: `${p.name} — Stock restant : ${p.qty}`,
              icon: '📦',
              author: '',
              userId: 'all',
            }).catch(function(e) { console.warn('[Notifs] createNotification (stock) error:', e); });
          }
        }
      });
      _prevStockLow = lowNow;
    }

    // Called from setupListeners to detect new badges for current user
    function _checkUserBadges(map) {
      const cu = MX.state.currentUser;
      if (!cu) return;
      const myBadges = map[cu.name] || [];
      if (!_initialized) {
        _prevUserBadgeIds = new Set(myBadges.map(b => b.id));
        return;
      }
      myBadges.forEach(b => {
        if (!_prevUserBadgeIds.has(b.id)) {
          _prevUserBadgeIds.add(b.id);
          MX.DB.createNotification({
            key: `badge_${b.id}`,
            type: 'badge',
            title: '🏆 Badge obtenu',
            description: b.badgeName || 'Nouveau badge',
            icon: '🏆',
            author: b.assignedBy || '',
            userId: cu.name,
          }).catch(function(e) { console.warn('[Notifs] createNotification (badge) error:', e); });
        }
      });
    }

    // Create version update notification
    function createVersionNotif(version) {
      MX.DB.createNotification({
        key: `update_${version}`,
        type: 'update',
        title: `🚀 Maintix v${version}`,
        description: 'Nouvelle version disponible.',
        icon: '🚀',
        author: 'Système',
        userId: 'all',
      }).catch(function(e) { console.warn('[Notifs] createNotification (update) error:', e); });
    }

    // Create system notification
    function createSystemNotif(key, title, description) {
      MX.DB.createNotification({
        key: `system_${key}`,
        type: 'system',
        title,
        description,
        icon: '⚙️',
        author: 'Système',
        userId: 'all',
      }).catch(function(e) { console.warn('[Notifs] createNotification (system) error:', e); });
    }

    function init() {
      // Mark current user's notifications listener as started
      setTimeout(() => { _initialized = true; }, 3000);
    }

    // ── Sound engine (Web Audio API) ──
    let _audioCtx = null;
    const _SND_KEY = 'mx_notif_sounds';

    function _getCtx() {
      try {
        if (!_audioCtx || _audioCtx.state === 'closed') {
          _audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        }
        if (_audioCtx.state === 'suspended') _audioCtx.resume();
        return _audioCtx;
      } catch(_e) { return null; }
    }

    function _beep(freqs, dur, wave, vol) {
      const ctx = _getCtx(); if (!ctx) return;
      try {
        const master = ctx.createGain();
        master.gain.setValueAtTime(vol || 0.3, ctx.currentTime);
        master.connect(ctx.destination);
        freqs.forEach(function(f, i) {
          const osc = ctx.createOscillator(), gn = ctx.createGain();
          osc.connect(gn); gn.connect(master);
          osc.type = wave || 'sine';
          osc.frequency.setValueAtTime(f, ctx.currentTime + i * dur);
          gn.gain.setValueAtTime(1, ctx.currentTime + i * dur);
          gn.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + i * dur + dur * 0.88);
          osc.start(ctx.currentTime + i * dur);
          osc.stop(ctx.currentTime + i * dur + dur + 0.05);
        });
      } catch(_e) {}
    }

    const _SND = {
      critical:  function() { _beep([880, 660, 880], 0.14, 'square',   0.50); },
      important: function() { _beep([660, 550],       0.20, 'sawtooth', 0.36); },
      warning:   function() { _beep([523, 493],       0.24, 'triangle', 0.28); },
      info:      function() { _beep([523, 659],       0.18, 'sine',     0.22); },
      success:   function() { _beep([523, 659, 784],  0.12, 'sine',     0.28); },
    };

    const _TYPE_SND = {
      mission:'critical', checklist:'important', counter:'warning', intervention:'info',
      absence:'important', planning:'info', alert:'warning', message:'info',
      stock:'warning', badge:'success', update:'info', system:'info',
    };

    function getSoundPrefs() {
      try { return JSON.parse(localStorage.getItem(_SND_KEY) || '{"enabled":true}'); }
      catch(_e) { return { enabled: true }; }
    }
    function saveSoundPrefs(p) { localStorage.setItem(_SND_KEY, JSON.stringify(p)); }

    function playSound(key) {
      const p = getSoundPrefs(); if (!p.enabled) return;
      const sndKey = _TYPE_SND[key] || key;
      if (p[sndKey] === false) return;
      const fn = _SND[sndKey]; if (fn) fn();
    }

    // ── Floating toasts ──
    const _FLOAT_DUR = 5200;
    let _floatIds = new Set(), _floatQ = [];
    const _MAX_FLT = 4;

    // Per-type toast ID tracking for batching
    const _typeToastId = {};
    const _typeToastTitle = {};

    const _LVL = {
      critical:  { color:'#EF4444', icon:'fa-circle-exclamation',  lbl:'CRITIQUE'  },
      important: { color:'#F97316', icon:'fa-triangle-exclamation', lbl:'IMPORTANT' },
      warning:   { color:'#EAB308', icon:'fa-bell',                 lbl:'ATTENTION' },
      info:      { color:'#06B6D4', icon:'fa-circle-info',          lbl:'INFO'      },
      success:   { color:'#22C55E', icon:'fa-circle-check',         lbl:'SUCCÈS'    },
    };

    const _FA_CAT = {
      mission:'fa-list-check', checklist:'fa-square-check', counter:'fa-gauge-high',
      intervention:'fa-wrench', absence:'fa-user-clock', planning:'fa-calendar-days',
      alert:'fa-bell', message:'fa-comments', stock:'fa-box', badge:'fa-medal', system:'fa-gear',
    };

    function _fmtFloatTime() {
      const now = new Date();
      return String(now.getHours()).padStart(2,'0') + ':' + String(now.getMinutes()).padStart(2,'0');
    }

    function showFloat(n) {
      if (_floatIds.size >= _MAX_FLT) { _floatQ.push(n); return null; }
      const container = document.getElementById('float-notifs');
      if (!container) return null;
      const lv  = _LVL[n.level] || _LVL.info;
      const ico = _FA_CAT[n.type] || lv.icon;
      const persistent = n.persistent === true;
      const dur = persistent ? 0 : ((n.duration != null) ? n.duration : _FLOAT_DUR);
      const id  = 'flt_' + Date.now() + '_' + (Math.random() * 999 | 0);
      const el  = document.createElement('div');
      el.className = 'fn-toast' + (persistent ? ' fn-toast--persist' : '');
      el.id = id;
      const esc = MX.esc || function(s) {
        return String(s).replace(/[&<>"']/g, function(c) {
          return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
        });
      };
      const typeLabel = n.type && n.type !== 'system' ? n.type.toUpperCase() : '';
      el.innerHTML = '<div class="fn-accent" style="background:' + lv.color + '"></div>'
        + '<div class="fn-ico" style="color:' + lv.color + ';background:' + lv.color + '1A"><i class="fas ' + ico + '"></i></div>'
        + '<div class="fn-body">'
        + '<div class="fn-meta-row">'
        + '<span class="fn-lbl" style="color:' + lv.color + '">' + lv.lbl + (typeLabel ? ' · ' + typeLabel : '') + '</span>'
        + '<span class="fn-time">' + _fmtFloatTime() + '</span>'
        + '</div>'
        + '<div class="fn-ttl">' + esc(n.title || '') + '</div>'
        + (n.subtitle ? '<div class="fn-sub">' + esc(n.subtitle) + '</div>' : '')
        + (n.description ? '<div class="fn-dsc">' + esc(n.description) + '</div>' : '')
        + (n.actionPage
          ? '<div class="fn-actions"><button class="fn-action-btn" onclick="MX.Notifs.closeFloat(\'' + id + '\');MX.showPage(\'' + esc(n.actionPage) + '\')">Voir <i class="fas fa-chevron-right"></i></button></div>'
          : '')
        + '</div>'
        + '<button class="fn-cls" onclick="MX.Notifs.closeFloat(\'' + id + '\')" aria-label="Fermer"><i class="fas fa-times"></i></button>'
        + (dur > 0 ? '<div class="fn-bar" style="background:' + lv.color + ';animation-duration:' + dur + 'ms"></div>' : '');
      container.appendChild(el);
      _floatIds.add(id);
      requestAnimationFrame(function() { el.classList.add('fn-toast--in'); });
      if (dur > 0) setTimeout(function() { closeFloat(id); }, dur);
      return id;
    }

    function closeFloat(id) {
      const el = document.getElementById(id);
      if (el) {
        el.classList.add('fn-toast--out');
        setTimeout(function() { el.remove(); _floatIds.delete(id); _nextFloat(); }, 320);
      } else { _floatIds.delete(id); _nextFloat(); }
    }
    function _nextFloat() { if (_floatQ.length && _floatIds.size < _MAX_FLT) showFloat(_floatQ.shift()); }

    // ── Vibration profiles ──
    function _vibrate(level) {
      if (!navigator.vibrate) return;
      const p = getSoundPrefs();
      if (p.vibration === false) return;
      const profiles = {
        critical:  [400, 100, 400, 100, 400],
        important: [200, 100, 200],
        warning:   [150],
        info:      [100],
        success:   [80, 60, 80],
      };
      try { navigator.vibrate(profiles[level] || [100]); } catch(_e) {}
    }

    // ── Fullscreen critical alert ──
    let _vibTimer = null;

    function _startCriticalVibration() {
      _stopCriticalVibration();
      function _pulse() {
        try { navigator.vibrate && navigator.vibrate([400, 200, 400]); } catch(_e) {}
        _vibTimer = setTimeout(_pulse, 1500);
      }
      _pulse();
    }

    function _stopCriticalVibration() {
      if (_vibTimer) { clearTimeout(_vibTimer); _vibTimer = null; }
      try { navigator.vibrate && navigator.vibrate(0); } catch(_e) {}
    }

    function showFullscreenAlert(n) {
      const existing = document.getElementById('mx-fsa');
      if (existing) existing.remove();
      const esc = MX.esc || function(s) {
        return String(s).replace(/[&<>"']/g, function(c) {
          return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];
        });
      };
      const el = document.createElement('div');
      el.id = 'mx-fsa';
      el.className = 'mx-fsa';
      el.innerHTML = '<div class="mx-fsa-bg"></div>'
        + '<div class="mx-fsa-inner">'
        + '<div class="mx-fsa-icon-ring"><div class="mx-fsa-icon">' + (n.icon || '⚠️') + '</div></div>'
        + '<div class="mx-fsa-lbl">ALERTE CRITIQUE</div>'
        + '<div class="mx-fsa-title">' + esc(n.title || 'Attention') + '</div>'
        + (n.description ? '<div class="mx-fsa-desc">' + esc(n.description) + '</div>' : '')
        + '<button class="mx-fsa-btn" onclick="MX.Notifs.closeFullscreenAlert(' + (n.id ? '\'' + esc(n.id) + '\'' : '') + ')">'
        + '<i class="fas fa-check"></i> Acquitter</button>'
        + '</div>';
      document.body.appendChild(el);
      requestAnimationFrame(function() { el.classList.add('mx-fsa--in'); });
      _startCriticalVibration();
      if (_SND.critical) _SND.critical();
    }

    function closeFullscreenAlert(id) {
      const el = document.getElementById('mx-fsa');
      if (el) {
        el.classList.add('mx-fsa--out');
        setTimeout(function() { el.remove(); }, 400);
      }
      _stopCriticalVibration();
      if (id) MX.DB && MX.DB.markNotificationRead && MX.DB.markNotificationRead(id).catch(function(e) { actionError(e, 'Lecture'); });
    }

    // ── DND check ──
    function _isDND() {
      const p = getSoundPrefs();
      if (!p.dnd_enabled) return false;
      const now = new Date();
      const hhmm = String(now.getHours()).padStart(2,'0') + ':' + String(now.getMinutes()).padStart(2,'0');
      const from = p.dnd_from || '22:00';
      const to   = p.dnd_to   || '07:00';
      if (from <= to) return hhmm >= from && hhmm < to;
      return hhmm >= from || hhmm < to; // crosses midnight
    }

    // ── Bell flash ──
    function flashBell() {
      const badge = document.getElementById('notif-bell-badge');
      if (badge && badge.classList.contains('show')) {
        badge.classList.remove('nb-pop'); void badge.offsetWidth; badge.classList.add('nb-pop');
        setTimeout(function() { badge.classList.remove('nb-pop'); }, 600);
      }
      const btn = document.getElementById('notif-bell-btn');
      if (btn) {
        btn.classList.remove('bell-shake'); void btn.offsetWidth; btn.classList.add('bell-shake');
        setTimeout(function() { btn.classList.remove('bell-shake'); }, 700);
      }
    }

    // ── Main push API ──
    let _prevAlertIds = new Set();

    function _lvlForType(t) {
      const m = { mission:'critical', checklist:'important', counter:'warning', intervention:'info',
                  absence:'important', planning:'info', alert:'warning', message:'info',
                  stock:'warning', badge:'success', update:'info', system:'info' };
      return m[t] || 'info';
    }

    function push(n) {
      const level = n.level || _lvlForType(n.type);
      const dnd   = _isDND();

      if (!n.silent && !dnd) playSound(n.type || level);
      if (!n.silent && !dnd) _vibrate(level);
      flashBell();

      // Smart batching: if same type toast still visible, upgrade to group toast
      if (!n.noFloat) {
        const tkey = n.type || 'system';
        const prevId = _typeToastId[tkey];
        if (prevId && document.getElementById(prevId)) {
          // A same-type toast is already showing — batch it
          closeFloat(prevId);
          const prevTitle = _typeToastTitle[tkey] || '';
          const batchN = Object.assign({}, n, {
            level: level,
            title: '🗂 Plusieurs ' + tkey + 's',
            description: prevTitle ? prevTitle + (n.title ? ' • ' + n.title : '') : (n.description || ''),
            subtitle: null,
          });
          const newId = showFloat(batchN);
          _typeToastId[tkey] = newId;
          _typeToastTitle[tkey] = batchN.title;
        } else {
          const floatN = Object.assign({}, n, { level: level });
          const newId = showFloat(floatN);
          _typeToastId[tkey] = newId;
          _typeToastTitle[tkey] = n.title || '';
          // Clear the tracking after float expires so next one is fresh
          const clearDelay = (floatN.duration != null ? floatN.duration : _FLOAT_DUR) + 500;
          if (clearDelay > 0) setTimeout(function() { if (_typeToastId[tkey] === newId) { delete _typeToastId[tkey]; delete _typeToastTitle[tkey]; } }, clearDelay);
        }
      }

      // Fullscreen overlay for critical with explicit fullscreen flag
      if (level === 'critical' && n.fullscreen) showFullscreenAlert(n);

      if (MX.DB && MX.DB.createNotification) {
        MX.DB.createNotification({
          key: n.key || null, type: n.type || 'system', level: level,
          title: n.title || '', description: n.description || '',
          icon: n.icon || null, author: n.author || '',
          userId: n.userId || 'all', data: n.data || {},
        }).catch(function(e) { console.warn('[Notifs] createNotification (push) error:', e); });
      }
    }

    function checkNewAlerts(alertList) {
      if (!_initialized) { _prevAlertIds = new Set(alertList.map(function(a) { return a.id; })); return; }
      const lvlMap = { info:'info', warning:'warning', important:'important', critical:'critical' };
      alertList.forEach(function(a) {
        if (!_prevAlertIds.has(a.id) && !a.acknowledged) {
          _prevAlertIds.add(a.id);
          push({
            title: a.ruleName || 'Alerte', description: a.message || '',
            type: 'alert', level: lvlMap[a.level] || 'warning',
            userId: 'all', key: 'alert_' + a.id,
          });
        }
      });
      _prevAlertIds = new Set(alertList.map(function(a) { return a.id; }));
    }

    return {
      init, onUpdate, updateBell, toggleDrop, _closeDrop, onItemClick, markAllRead,
      _checkAnnouncements, _checkStock, _checkUserBadges,
      createVersionNotif, createSystemNotif,
      _catColor, _catIcon, _fmtDate,
      push, showFloat, closeFloat, flashBell, playSound,
      getSoundPrefs, saveSoundPrefs, checkNewAlerts,
      showFullscreenAlert, closeFullscreenAlert, actionError,
    };
  })();

  // ── UPDATE MANAGER ──
  window.MX.UpdateManager = (function() {
    var _reg          = null;
    var _hadController = false;
    var _waitingSW    = null;
    var _overlayEl    = null; // overlay de mise à jour obligatoire (remplace l'ancienne bannière "Plus tard")
    var _lastCheck    = 0;
    var _serverVer    = null;
    var _serverBuild  = 0;
    var PENDING_KEY   = 'mx_pending_update_build';
    var ATTEMPTS_KEY  = 'mx_update_attempts';
    var MAX_ATTEMPTS  = 3;

    function init() {
      if (!('serviceWorker' in navigator)) {
        console.log('[PWA] Service workers not supported');
        return;
      }
      _hadController = !!navigator.serviceWorker.controller;
      console.log('[PWA] Init — local v' + (window.MX_VERSION || '?') + ' build ' + (window.MX_BUILD || '?') + ' | hadController:', _hadController);

      // Vérifie AVANT toute autre chose si on revient d'un reload déclenché
      // par une mise à jour obligatoire : le nouveau code est-il réellement
      // celui attendu ? (voir _verifyPostReload — garantit qu'on ne débloque
      // jamais l'app sur la foi du seul rechargement, et coupe court à une
      // boucle si l'activation a échoué au-delà de MAX_ATTEMPTS tentatives)
      _verifyPostReload();

      navigator.serviceWorker.register('/sw.js')
        .then(function(reg) {
          _reg = reg;
          console.log('[PWA] SW registered — active:', reg.active ? reg.active.state : 'none', '| waiting:', !!reg.waiting, '| installing:', !!reg.installing);

          // Waiting SW from a previous update cycle — mise à jour obligatoire immédiate
          if (reg.waiting && _hadController) {
            console.log('[PWA] Existing waiting SW found on startup — mise à jour obligatoire');
            _waitingSW = reg.waiting;
            _fetchServerVer(function(ver) { _showForcedUpdate(window.MX_VERSION, ver); });
          }

          // Track newly installing SWs
          reg.addEventListener('updatefound', function() {
            var sw = reg.installing;
            if (!sw) return;
            console.log('[PWA] updatefound — new SW installing…');
            sw.addEventListener('statechange', function() {
              console.log('[PWA] SW state →', sw.state);
              if (sw.state === 'installed') {
                if (!reg.active) {
                  // First ever install — activate silently, no banner
                  console.log('[PWA] First install complete — SW activated silently');
                  return;
                }
                // New version installed and waiting for user approval
                console.log('[PWA] New SW installed and waiting — mise à jour obligatoire');
                _waitingSW = sw;
                _fetchServerVer(function(ver) { _showForcedUpdate(window.MX_VERSION, ver); });
              }
            });
          });

          // Periodic checks every 5 minutes
          setInterval(function() {
            console.log('[PWA] Periodic update check');
            reg.update().catch(function(){});
            checkVersion();
          }, 5 * 60 * 1000);

          // Check server version 3s after boot (non-blocking)
          setTimeout(checkVersion, 3000);
        })
        .catch(function(err) { console.warn('[PWA] SW registration failed:', err); });

      // New SW took control → reload page to apply new assets
      navigator.serviceWorker.addEventListener('controllerchange', function() {
        console.log('[PWA] controllerchange — new SW is controller | hadController:', _hadController);
        if (_hadController) {
          console.log('[PWA] Controller changed — reloading for new assets');
          _setOverlayStep('Redémarrage de Maintix…');
          window.location.reload(true);
        } else {
          _hadController = true;
          console.log('[PWA] First controller assigned');
        }
      });

      // SW_UPDATED message from activate handler (logging only)
      navigator.serviceWorker.addEventListener('message', function(e) {
        if (e.data && e.data.type === 'SW_UPDATED') {
          console.log('[PWA] SW_UPDATED — v' + e.data.version + ' build ' + e.data.build);
        }
      });

      // Retour au premier plan — déclencheur central, réutilisé par
      // visibilitychange ET pageshow (voir plus bas pourquoi les deux).
      function _onResume(source) {
        console.log('[PWA] Resume (' + source + ') — triggering update check');
        if (_reg) _reg.update().catch(function(){});
        if (Date.now() - _lastCheck > 60000) checkVersion();
      }

      // Tab visible → trigger update check (couvre onglet classique + PWA
      // standalone ravivée sur desktop/Android).
      document.addEventListener('visibilitychange', function() {
        if (document.visibilityState === 'visible') _onResume('visibilitychange');
      });

      // pageshow — complément indispensable sur iOS Safari/PWA : après une
      // longue mise en arrière-plan, iOS peut restaurer la page depuis le
      // bfcache (event.persisted===true) sans redéclencher visibilitychange
      // de façon fiable, voire relancer complètement le contexte JS. Dans
      // les deux cas, un contrôle de version au retour est nécessaire.
      window.addEventListener('pageshow', function(e) {
        if (e.persisted) _onResume('pageshow/bfcache');
      });

      // Back online → check for updates immediately
      window.addEventListener('online', function() {
        console.log('[PWA] Back online — checking for updates');
        checkVersion();
      });
    }

    function checkVersion() {
      if (!navigator.onLine) return;
      _lastCheck = Date.now();
      try { localStorage.setItem('mx_pwa_last_check', String(_lastCheck)); } catch(ex) {}
      fetch('/version.js?_=' + Date.now(), { cache: 'no-store' })
        .then(function(r) { return r.text(); })
        .then(function(text) {
          var m  = text.match(/MX_VERSION\s*=\s*"([^"]+)"/);
          var mb = text.match(/MX_BUILD\s*=\s*(\d+)/);
          _serverVer   = m  ? m[1]               : null;
          _serverBuild = mb ? parseInt(mb[1], 10) : 0;
          var localBuild = parseInt(window.MX_BUILD, 10) || 0;
          console.log('[PWA] Version check: local v' + window.MX_VERSION + ' (build ' + localBuild + ') → server v' + _serverVer + ' (build ' + _serverBuild + ')');
          if (_serverBuild > localBuild) {
            console.log('[PWA] New version detected on server — triggering SW update');
            if (_reg) _reg.update().catch(function(){});
          }
          _refreshInfosIfOpen();
        })
        .catch(function() {});
    }

    function _fetchServerVer(cb) {
      fetch('/version.js?_=' + Date.now(), { cache: 'no-store' })
        .then(function(r) { return r.text(); })
        .then(function(text) {
          var m  = text.match(/MX_VERSION\s*=\s*"([^"]+)"/);
          var mb = text.match(/MX_BUILD\s*=\s*(\d+)/);
          _serverVer   = m  ? m[1]               : '?';
          _serverBuild = mb ? parseInt(mb[1], 10) : 0;
          cb(_serverVer);
        })
        .catch(function() { cb('?'); });
    }

    // ── Overlay de mise à jour OBLIGATOIRE ──────────────────────────────────
    // Remplace l'ancienne bannière dismissible : plein écran, aucun bouton
    // "Plus tard", aucune exemption de rôle (ni admin ni super-admin — ce
    // module ne fait d'ailleurs aucune vérification de rôle, contrairement
    // à MX.Maintenance qui exempte volontairement les admins pour un usage
    // différent). Tant que cet overlay est affiché, il capture tous les
    // clics (position:fixed + inset:0 + z-index au-dessus de tout le reste
    // de l'app) : aucune page ni action métier n'est accessible derrière.
    function _showForcedUpdate(currentVer, newVer) {
      if (_overlayEl) { _refreshForcedUpdateVersions(currentVer, newVer); return; }
      console.log('[PWA] Mise à jour obligatoire : v' + currentVer + ' → v' + newVer);
      try { localStorage.setItem('mx_pwa_last_update', String(Date.now())); } catch(ex) {}
      var el = document.createElement('div');
      el.id = 'mx-forced-update-overlay';
      el.className = 'mx-forced-update-overlay';
      el.innerHTML =
        '<div class="mx-fupd-modal">' +
          '<div class="mx-fupd-icon">🔄</div>' +
          '<div class="mx-fupd-title">Mise à jour obligatoire</div>' +
          '<div class="mx-fupd-sub">Une nouvelle version de Maintix est disponible.</div>' +
          '<div class="mx-fupd-sub2">Vous devez mettre à jour Maintix pour continuer.</div>' +
          '<div class="mx-fupd-versions">' +
            '<div class="mx-fupd-ver-row"><i class="fas fa-circle" style="font-size:5px;color:var(--text3)"></i> Version actuelle : <b>' + MX.esc(String(currentVer || '?')) + '</b></div>' +
            '<div class="mx-fupd-ver-row"><i class="fas fa-circle" style="font-size:5px;color:var(--cyan)"></i> Nouvelle version : <b class="new">' + MX.esc(String(newVer || '?')) + '</b></div>' +
          '</div>' +
          '<button class="mx-fupd-btn" id="mx-fupd-btn" onclick="MX.UpdateManager.applyUpdate()">' +
            '<i class="fas fa-rotate"></i> Mettre à jour maintenant' +
          '</button>' +
        '</div>';
      document.body.appendChild(el);
      _overlayEl = el;
      requestAnimationFrame(function() {
        requestAnimationFrame(function() { el.classList.add('mx-forced-update-overlay--visible'); });
      });
    }

    function _refreshForcedUpdateVersions(currentVer, newVer) {
      if (!_overlayEl) return;
      var rows = _overlayEl.querySelectorAll('.mx-fupd-ver-row b');
      if (rows[0]) rows[0].textContent = String(currentVer || '?');
      if (rows[1]) rows[1].textContent = String(newVer || '?');
    }

    // Fait progresser l'overlay vers un état "étape en cours" (texte +
    // spinner, boutons masqués) — utilisé pendant l'installation puis le
    // redémarrage, pour que l'utilisateur voie clairement que ça avance.
    function _setOverlayStep(text) {
      if (!_overlayEl) return;
      var sub = _overlayEl.querySelector('.mx-fupd-sub');
      if (sub) sub.textContent = text;
      var sub2 = _overlayEl.querySelector('.mx-fupd-sub2');
      if (sub2) sub2.style.display = 'none';
      var vers = _overlayEl.querySelector('.mx-fupd-versions');
      if (vers) vers.style.display = 'none';
      var btn = document.getElementById('mx-fupd-btn');
      if (btn) btn.style.display = 'none';
      if (!_overlayEl.querySelector('.mx-fupd-spinner')) {
        var modal = _overlayEl.querySelector('.mx-fupd-modal');
        if (modal) {
          var spinner = document.createElement('div');
          spinner.className = 'mx-fupd-spinner';
          spinner.innerHTML = '<i class="fas fa-circle-notch fa-spin"></i>';
          modal.appendChild(spinner);
        }
      }
    }

    // État d'erreur terminal — affiché seulement après MAX_ATTEMPTS échecs
    // de vérification post-reload (voir _verifyPostReload). Propose un
    // rétablissement complet (forceUpdate : vide les caches + réenregistre
    // le SW) plutôt que de reboucler indéfiniment tout seul.
    function _showUpdateError() {
      if (!_overlayEl) _showForcedUpdate(window.MX_VERSION, _serverVer);
      var sub = _overlayEl.querySelector('.mx-fupd-sub');
      if (sub) sub.textContent = "La mise à jour n'a pas pu être finalisée automatiquement.";
      var sub2 = _overlayEl.querySelector('.mx-fupd-sub2');
      if (sub2) { sub2.textContent = 'Cliquez ci-dessous pour réessayer.'; sub2.style.display = ''; }
      var vers = _overlayEl.querySelector('.mx-fupd-versions');
      if (vers) vers.style.display = 'none';
      var spinner = _overlayEl.querySelector('.mx-fupd-spinner');
      if (spinner) spinner.remove();
      var btn = document.getElementById('mx-fupd-btn');
      if (btn) {
        btn.style.display = '';
        btn.innerHTML = '<i class="fas fa-rotate"></i> Réessayer';
        btn.onclick = function() { forceUpdate(); };
      }
    }

    function applyUpdate() {
      console.log('[PWA] Apply update — waitingSW:', !!_waitingSW);
      _setOverlayStep('Installation de la mise à jour…');
      // Mémorise le build attendu AVANT le reload : _verifyPostReload() s'en
      // sert au prochain boot pour confirmer que le nouveau code est
      // RÉELLEMENT actif (pas seulement que la page a rechargé).
      try { sessionStorage.setItem(PENDING_KEY, String(_serverBuild || 0)); } catch(ex) {}
      if (_waitingSW) {
        // Send SKIP_WAITING to the waiting SW → triggers controllerchange → page reloads
        _waitingSW.postMessage({ type: 'SKIP_WAITING' });
      } else {
        // No waiting SW (edge case) — just reload
        window.location.reload(true);
      }
    }

    // Appelée tout au début de init(), avant toute autre chose : vérifie si
    // ce boot fait suite à un reload de mise à jour obligatoire et, si oui,
    // confirme que le build réellement chargé correspond à ce qui était
    // attendu. Sans ça, on ne ferait que croire le reload sur parole.
    function _verifyPostReload() {
      var pendingRaw;
      try { pendingRaw = sessionStorage.getItem(PENDING_KEY); } catch(ex) { pendingRaw = null; }
      if (!pendingRaw) return; // pas de mise à jour en cours — boot normal
      var pendingBuild = parseInt(pendingRaw, 10) || 0;
      var localBuild   = parseInt(window.MX_BUILD, 10) || 0;
      if (localBuild >= pendingBuild) {
        console.log('[PWA] Mise à jour vérifiée après reload — build ' + localBuild + ' actif (attendu ≥ ' + pendingBuild + ')');
        try { sessionStorage.removeItem(PENDING_KEY); sessionStorage.removeItem(ATTEMPTS_KEY); } catch(ex) {}
        return;
      }
      var attempts = 0;
      try {
        attempts = (parseInt(sessionStorage.getItem(ATTEMPTS_KEY) || '0', 10)) + 1;
        sessionStorage.setItem(ATTEMPTS_KEY, String(attempts));
      } catch(ex) {}
      console.warn('[PWA] Mise à jour NON vérifiée après reload — build local ' + localBuild + ' < attendu ' + pendingBuild + ' (tentative ' + attempts + '/' + MAX_ATTEMPTS + ')');
      if (attempts >= MAX_ATTEMPTS) {
        try { sessionStorage.removeItem(PENDING_KEY); } catch(ex) {}
        // Laisse le boot se terminer (register/checkVersion) puis affiche
        // l'état d'erreur — pas de nouveau reload automatique : on coupe
        // la boucle ici.
        setTimeout(_showUpdateError, 500);
      }
      // Sinon (tentative < MAX) : pas d'action immédiate ici — le cycle
      // normal (checkVersion à 3s, updatefound) va re-détecter l'écart et
      // ré-afficher l'overlay obligatoire de lui-même.
    }

    function forceUpdate() {
      console.log('[PWA] Force update: clearing all caches + unregistering SW…');
      var p = [];
      if ('caches' in window) {
        p.push(caches.keys().then(function(keys) {
          console.log('[PWA] Force update: deleting caches:', keys);
          return Promise.all(keys.map(function(k) { return caches.delete(k); }));
        }));
      }
      if ('serviceWorker' in navigator) {
        p.push(navigator.serviceWorker.getRegistrations().then(function(regs) {
          console.log('[PWA] Force update: unregistering', regs.length, 'SW(s)');
          return Promise.all(regs.map(function(r) { return r.unregister(); }));
        }));
      }
      Promise.all(p).then(function() {
        console.log('[PWA] Force update complete — reloading');
        window.location.reload(true);
      }).catch(function() { window.location.reload(true); });
    }

    function getStatus() {
      var swCtrl     = navigator.serviceWorker && navigator.serviceWorker.controller;
      var localBuild = parseInt(window.MX_BUILD, 10) || 0;
      return {
        localVersion:  window.MX_VERSION || '?',
        localBuild:    localBuild,
        serverVersion: _serverVer,
        serverBuild:   _serverBuild,
        swState:       swCtrl ? swCtrl.state : 'none',
        hasWaiting:    !!(_reg && _reg.waiting),
        upToDate:      _serverBuild > 0 && _serverBuild <= localBuild,
        lastCheck:     localStorage.getItem('mx_pwa_last_check'),
        lastUpdate:    localStorage.getItem('mx_pwa_last_update'),
      };
    }

    function _refreshInfosIfOpen() {
      var serverVerEl = document.getElementById('pwa-server-ver');
      if (!serverVerEl) return;
      var localBuild = parseInt(window.MX_BUILD, 10) || 0;
      var newer = _serverBuild > localBuild;
      serverVerEl.innerHTML = 'v' + MX.esc(String(_serverVer || '?')) + ' (build ' + _serverBuild + ')'
        + (newer ? ' <span class="pwa-new-badge">Nouvelle version</span>' : '');
      var statusEl = document.getElementById('pwa-upd-status');
      if (statusEl) {
        statusEl.innerHTML = newer
          ? '<i class="fas fa-triangle-exclamation" style="color:var(--orange)"></i> <span style="color:var(--orange);font-weight:600">Mise à jour disponible</span>'
          : '<i class="fas fa-check-circle" style="color:var(--green)"></i> <span style="color:var(--green);font-weight:600">À jour</span>';
      }
      var checkEl = document.getElementById('pwa-last-check');
      if (checkEl) checkEl.textContent = new Date().toLocaleTimeString('fr-FR');
    }

    return { init, checkVersion, applyUpdate, forceUpdate, getStatus };
  })();
  window.MX._forceUpdate = function() { MX.UpdateManager.forceUpdate(); };

  // ── VERSION UPDATES MODULE ──
  window.MX.Updates = (function() {
    function init() {
      if (localStorage.getItem('mx_last_ver') !== _CHANGELOG_VER) {
        buildDeskHeader();
        setTimeout(showWelcome, 2500);
        MX.Notifs.createVersionNotif(_CHANGELOG_VER);
      }
    }

    function showWelcome() {
      if (document.getElementById('ver-modal-overlay')) return;
      var cl = window.MX.CHANGELOG || [];
      var latest = cl[0] || {};
      var changesList = (latest.changes || []).map(function(c) {
        return '<li class="vcl-change-item"><i class="fas fa-check" style="color:var(--cyan);font-size:10px;margin-right:8px"></i>' + MX.esc(c) + '</li>';
      }).join('');

      var overlay = document.createElement('div');
      overlay.id = 'ver-modal-overlay';
      overlay.className = 'ver-modal-overlay';
      overlay.innerHTML =
        '<div class="ver-modal">' +
          '<div style="text-align:center;margin-bottom:22px">' +
            '<div style="font-size:32px;margin-bottom:10px">🎉</div>' +
            '<div style="font-size:20px;font-weight:800;letter-spacing:-0.5px;line-height:1.2">Bienvenue sur Maintix ' + _CHANGELOG_VER + '</div>' +
            '<div style="font-size:12px;color:var(--text3);margin-top:6px">Application mise à jour avec succès</div>' +
          '</div>' +
          (latest.title ? '<div style="font-size:13px;font-weight:600;margin-bottom:10px;color:var(--text2)">' + MX.esc(latest.title) + '</div>' : '') +
          (changesList ? '<ul class="vcl-changes-list">' + changesList + '</ul>' : '') +
          '<div class="ver-modal-actions">' +
            '<button class="primary-btn" style="width:100%" onclick="MX.Updates._goNouveautes()">' +
              '<i class="fas fa-scroll"></i> Voir toutes les nouveautés' +
            '</button>' +
            '<button class="ver-modal-later" onclick="MX.Updates.dismiss()">Continuer</button>' +
          '</div>' +
        '</div>';
      document.body.appendChild(overlay);
    }

    function markSeen() {
      localStorage.setItem('mx_last_ver', _CHANGELOG_VER);
      var badge = document.getElementById('dh-ver-badge');
      if (badge) badge.remove();
    }

    function dismiss() {
      markSeen();
      var el = document.getElementById('ver-modal-overlay');
      if (el) { el.style.opacity = '0'; setTimeout(function() { el.remove(); }, 200); }
    }

    function _goNouveautes() {
      dismiss();
      window._settingsTab = 'nouveautes';
      MX.showPage('settings');
    }

    return { init, showModal: showWelcome, markSeen, dismiss, _goNouveautes };
  })();

  // ── MAINTENANCE MODULE ──
  window.MX.Maintenance = (function() {
    var _isAdmin = false;
    var _unsub = null;
    var _overlayEl = null;
    var _recheckTimer = null;

    function init(isAdmin) {
      _isAdmin = !!isAdmin;
      _unsub = MX.DB.listenMaintenance(function(data) {
        _onData(data);
      });
    }

    function _onData(data) {
      if (!data || !data.active) {
        _hide();
        return;
      }
      // Recompute admin each time (auth may settle after init)
      if (_isAdmin || MX.Auth.canSeeAll()) return;
      _show(data);
    }

    function _show(data) {
      if (_overlayEl) {
        // update content
        var msg = _overlayEl.querySelector('.mx-maint-sub');
        if (msg) msg.textContent = data.message || 'Maintenance en cours. Merci de patienter.';
        var mins = _overlayEl.querySelector('.mx-maint-timer');
        if (mins && data.estimatedMinutes) mins.textContent = 'Durée estimée : ' + data.estimatedMinutes + ' min';
        var nv = _overlayEl.querySelector('.mx-maint-badge');
        if (nv && data.nextVersion) nv.textContent = 'Prochaine version : v' + data.nextVersion;
        return;
      }
      var el = document.createElement('div');
      el.id = 'mx-maint-overlay';
      el.className = 'mx-maint-overlay';
      el.innerHTML =
        '<div class="mx-maint-body">' +
          '<div class="mx-maint-icon"><i class="fas fa-wrench"></i></div>' +
          '<div class="mx-maint-title">Maintenance en cours</div>' +
          '<div class="mx-maint-sub">' + MX.esc(data.message || 'Maintenance en cours. Merci de patienter.') + '</div>' +
          (data.estimatedMinutes ? '<div class="mx-maint-timer">Durée estimée : ' + data.estimatedMinutes + ' min</div>' : '') +
          (data.nextVersion ? '<div class="mx-maint-badge">Prochaine version : v' + MX.esc(data.nextVersion) + '</div>' : '') +
          '<div class="mx-maint-hint">L\'application redémarrera automatiquement.</div>' +
        '</div>';
      document.body.appendChild(el);
      _overlayEl = el;
      // Auto-reload once maintenance lifts — recheckTimer polls every 15s
      _recheckTimer = setInterval(function() {
        // listener handles it — this is just a safety net
      }, 15000);
    }

    function _hide() {
      if (_recheckTimer) { clearInterval(_recheckTimer); _recheckTimer = null; }
      if (!_overlayEl) return;
      _overlayEl.classList.add('mx-maint-fade');
      var el = _overlayEl;
      _overlayEl = null;
      setTimeout(function() {
        if (el && el.parentNode) el.parentNode.removeChild(el);
        window.location.reload(true);
      }, 800);
    }

    function destroy() {
      if (_unsub) { _unsub(); _unsub = null; }
      _hide();
    }

    return { init, destroy };
  })();

  window.MX.badgeBorder = function(userName) {
    const b = _primaryBadge(userName);
    return b ? (b.border || b.color || null) : null;
  };

  // ── MOBILE DRAWER ──
  // Groupe "CTA / VC" repliable (partage l'état avec le groupe accordéon
  // desktop équivalent — même variable _ctavcOpen, même clé localStorage
  // mx_sx_ctavc, voir buildNav() plus haut) : patché en place dans le DOM
  // (comme _applyGroupStates() pour le desktop), JAMAIS en reconstruisant
  // tout le tiroir — un rebuild complet rejouerait l'animation d'ouverture
  // du tiroir à chaque tap, ce qui serait désagréable.
  function _applyMobileCtavcState() {
    const drw = document.getElementById('mob-drw');
    if (!drw) return;
    const body = drw.querySelector('.mob-drw-ctavc-body');
    const tile = drw.querySelector('.mob-drw-item--ctavc');
    if (body) body.classList.toggle('collapsed', !_ctavcOpen);
    if (tile) tile.classList.toggle('mob-drw-item--ctavc-open', _ctavcOpen);
  }
  window.MX.toggleMobileCtavc = function() {
    _ctavcOpen = !_ctavcOpen;
    _sx('mx_sx_ctavc', _ctavcOpen);
    _applyMobileCtavcState();
  };

  function openMobileDrawer() {
    closeMobileDrawer();
    const { state } = MX;
    const cu    = state.currentUser;
    const admin = state.adminUser;
    const canAll = MX.Auth.canSeeAll();
    const cur   = state.currentPage || "";
    const name  = cu ? (cu.name || cu.id || '') : (admin ? (admin.email || 'Admin') : '');
    const role  = cu ? (cu.role || '') : (admin ? 'Admin' : '');
    const initials = name.split(' ').filter(Boolean).map(w => w[0]).join('').slice(0, 2).toUpperCase() || '?';

    const favs = _getFavs();
    let favsHtml = '';
    if (favs.length > 0) {
      favsHtml = `<div class="mob-drw-favs">`;
      favs.forEach(function(f) {
        const fInfo = NAV_INFO[f.id] || {};
        favsHtml += `<button class="mob-drw-fav" onclick="MX.closeMobileDrawer();MX.showPage('${f.id}')"><i class="fas ${fInfo.icon || 'fa-circle'}"></i><span>${f.label}</span></button>`;
      });
      favsHtml += `</div>`;
    } else {
      favsHtml = `<div class="mob-drw-fav-empty">Épinglez des modules avec ⭐ dans le menu principal</div>`;
    }

    const navItems = [
      { id: 'planning',     icon: 'fa-calendar-days',  label: 'Planning',      fn: "MX.closeMobileDrawer();MX.showPage('planning')" },
      { id: 'msgs',         icon: 'fa-book-open',      label: 'Journal',       fn: "MX.closeMobileDrawer();MX.showPage('msgs')" },
      { id: 'orders',       icon: 'fa-box',            label: 'Stock',         fn: "MX.closeMobileDrawer();MX.showOrdersTab('overview')" },
      { id: 'documents',    icon: 'fa-book',           label: 'Ressources',    fn: "MX.closeMobileDrawer();MX.showPage('documents')" },
      { id: 'parametres',   icon: 'fa-gear',           label: 'Paramètres',    fn: "MX.closeMobileDrawer();MX.showPage('parametres')" },
    ];
    // CTA / VC + Configuration thermique : même gate que buildNav()
    // (_see('cta-vc')/_see('heating-config') && _nv(...)), recalculée ici
    // car openMobileDrawer() ne partage pas les closures de buildNav().
    // Visibles aux techniciens désormais — la gestion des circuits/
    // installations et les décisions de pilotage restent protégées dans
    // cta-vc.js/heating-config.js eux-mêmes. Regroupées en UN seul groupe
    // repliable (même principe que le groupe accordéon "CTA / VC" du
    // desktop) : la tuile ne navigue plus nulle part, elle ne fait que
    // déplier/replier la liste de ses 9 sous-entrées (voir
    // _applyMobileCtavcState ci-dessus et toggleMobileCtavc).
    const _ctaVcVisible = (canAll || !cu || !cu.roleId || MX.Auth.can('cta-vc', 'view'))
      && (!MX.NavVisibility || MX.NavVisibility.shouldShow('cta-vc'));
    const _heatingConfigVisible = (canAll || !cu || !cu.roleId || MX.Auth.can('heating-config', 'view'))
      && (!MX.NavVisibility || MX.NavVisibility.shouldShow('heating-config'));
    const _ctavcGroupVisible = _ctaVcVisible || _heatingConfigVisible;
    if (_ctavcGroupVisible) {
      // Dépliage automatique si une page du groupe est active — sans
      // jamais écraser la préférence mémorisée (identique au principe du
      // groupe desktop, voir buildNav()).
      const _ctavcForceOpen = (cur === 'cta-vc' || cur === 'heating-config');
      const _mobCtavcOpen = _ctavcOpen || _ctavcForceOpen;

      let ctavcSubHtml = '';
      if (_ctaVcVisible) {
        [
          { tab: 'overview',        icon: 'fa-gauge-high',      l: "Vue d'ensemble" },
          { tab: 'circuits',        icon: 'fa-diagram-project', l: 'Circuits' },
          { tab: 'recommendations', icon: 'fa-lightbulb',       l: 'Recommandations' },
          { tab: 'history',         icon: 'fa-chart-line',      l: 'Historique & analyse' },
        ].forEach(t => {
          ctavcSubHtml += `<button class="mob-drw-fav" onclick="MX.closeMobileDrawer();MX.showCtaVcTab('${t.tab}')"><i class="fas ${t.icon}"></i><span>${t.l}</span></button>`;
        });
        if (canAll) {
          ctavcSubHtml += `<button class="mob-drw-fav" onclick="MX.closeMobileDrawer();MX.showCtaVcTab('config')"><i class="fas fa-sliders"></i><span>Configuration CTA / VC</span></button>`;
        }
      }
      if (_heatingConfigVisible) {
        ctavcSubHtml += `<div class="mob-drw-ctavc-sep">Configuration thermique</div>`;
        [
          { tab: 'batiments',     icon: 'fa-building',                  l: 'Bâtiments' },
          { tab: 'installations', icon: 'fa-temperature-three-quarters', l: 'Installations' },
          { tab: 'pieces',        icon: 'fa-door-open',                 l: 'Zones thermiques' },
        ].forEach(t => {
          ctavcSubHtml += `<button class="mob-drw-fav" onclick="MX.closeMobileDrawer();MX.showHeatingConfigTab('${t.tab}')"><i class="fas ${t.icon}"></i><span>${t.l}</span></button>`;
        });
      }

      // raw : rendu tel quel par gridHtml ci-dessous, PAS comme un <button>
      // standard — la tuile (bouton, ne navigue jamais, bascule seulement)
      // et son volet de sous-entrées sont deux éléments SIBLINGS, tous deux
      // enfants directs de .mob-drw-grid : le volet utilise
      // grid-column:1/-1 (voir components.css) pour s'étendre sur toute la
      // largeur et retomber sous la tuile, ce qui n'aurait aucun effet s'il
      // était imbriqué DANS le bouton — et imbriquer des <button> (chaque
      // sous-entrée) À L'INTÉRIEUR d'un autre <button> serait de toute
      // façon un HTML invalide (contenu interactif imbriqué).
      const tileCls = 'mob-drw-item mob-drw-item--ctavc' + (_mobCtavcOpen ? ' mob-drw-item--ctavc-open' : '');
      const raw = `<button class="${tileCls}" onclick="MX.toggleMobileCtavc()"><i class="fas fa-fire-flame-curved"></i><span>CTA / VC</span><i class="fas fa-chevron-right mob-drw-chev"></i></button>` +
        `<div class="mob-drw-ctavc-body${_mobCtavcOpen ? '' : ' collapsed'}">${ctavcSubHtml}</div>`;
      navItems.splice(2, 0, { id: 'cta-vc', raw: raw });
    }
    if (canAll) {
      navItems.splice((_ctavcGroupVisible ? 1 : 0) + 2, 0,
        { id: 'org-resp',     icon: 'fa-users-gear',    label: 'Organisation',   fn: "MX.closeMobileDrawer();MX.showPage('org-resp')" },
        { id: 'utilisateurs', icon: 'fa-crosshairs', label: 'Centre de Pilotage', fn: "MX.closeMobileDrawer();MX.showPage('utilisateurs')" }
      );
    }
    const gridHtml = navItems.map(function(item) {
      if (item.raw) return item.raw;
      return `<button class="mob-drw-item" onclick="${item.fn}"><i class="fas ${item.icon}"></i><span>${item.label}</span></button>`;
    }).join('');

    const html = `<div class="mob-drw" id="mob-drw">
      <div class="mob-drw-overlay" onclick="MX.closeMobileDrawer()"></div>
      <div class="mob-drw-panel">
        <div class="mob-drw-handle"></div>
        <div class="mob-drw-profile">
          <div class="mob-drw-avatar">${initials}</div>
          <div class="mob-drw-userinfo">
            <div class="mob-drw-username">${name || 'Utilisateur'}</div>
            ${role ? `<div class="mob-drw-userrole">${role}</div>` : ''}
          </div>
        </div>
        <div class="mob-drw-section">
          <div class="mob-drw-section-title"><i class="fas fa-star"></i>Accès Rapide</div>
          ${favsHtml}
        </div>
        <div class="mob-drw-section">
          <div class="mob-drw-section-title"><i class="fas fa-grip" style="color:var(--text3)"></i>Navigation</div>
          <div class="mob-drw-grid">${gridHtml}</div>
        </div>
      </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);
    requestAnimationFrame(function() {
      const drw = document.getElementById('mob-drw');
      if (drw) drw.classList.add('mob-drw--open');
    });
  }

  function closeMobileDrawer() {
    const drw = document.getElementById('mob-drw');
    if (!drw) return;
    drw.classList.remove('mob-drw--open');
    setTimeout(function() { if (drw.parentNode) drw.parentNode.removeChild(drw); }, 310);
  }

  function openFabMenu() {
    closeFabMenu();
    const html = '<div class="mbn-fmenu" id="mbn-fmenu">' +
      '<div class="mbn-fmenu-ov" onclick="MX.closeFabMenu()"></div>' +
      '<div class="mbn-fmenu-panel">' +
        '<button class="mbn-fitem" onclick="MX.closeFabMenu();MX.showPage(\'mes-missions\')"><i class="fas fa-list-check"></i><span>Nouvelle mission</span></button>' +
        '<button class="mbn-fitem" onclick="MX.closeFabMenu();MX.showCsoTab(\'compteurs\')"><i class="fas fa-gauge-high"></i><span>Nouveau relevé</span></button>' +
        '<button class="mbn-fitem" onclick="MX.closeFabMenu();MX.showPage(\'interventions\')"><i class="fas fa-wrench"></i><span>Nouvelle intervention</span></button>' +
        '<button class="mbn-fitem" onclick="MX.closeFabMenu();MX.showPage(\'documents\')"><i class="fas fa-book"></i><span>Nouvelle fiche Bible</span></button>' +
      '</div>' +
    '</div>';
    document.body.insertAdjacentHTML('beforeend', html);
    const fab = document.getElementById('mbn-fab-btn');
    if (fab) fab.classList.add('open');
    requestAnimationFrame(function() {
      const el = document.getElementById('mbn-fmenu');
      if (el) el.classList.add('mbn-fmenu--open');
    });
  }

  function closeFabMenu() {
    const el = document.getElementById('mbn-fmenu');
    if (el) {
      el.classList.remove('mbn-fmenu--open');
      setTimeout(function() { if (el.parentNode) el.parentNode.removeChild(el); }, 250);
    }
    const fab = document.getElementById('mbn-fab-btn');
    if (fab) fab.classList.remove('open');
  }

  function openPilotageMenu() {
    closePilotageMenu();
    const canAll = MX.Auth.canSeeAll();
    let items = '';
    items += '<div class="mbn-pmenu-sec">PILOTAGE</div>';
    items += '<button class="mbn-pitem" onclick="MX.closePilotageMenu();MX.showPage(\'org-resp\')"><i class="fas fa-clipboard-list"></i><span>Organisation Responsable</span></button>';
    // CTA / VC retiré d'ici : déplacé vers la navigation principale (voir le
    // tiroir mobile "Navigation", où il reste accessible — même entrée,
    // nouvel emplacement, mêmes droits d'accès canAll).
    if (canAll) items += '<button class="mbn-pitem" onclick="MX.closePilotageMenu();MX.showPage(\'rvi\')"><i class="fas fa-award"></i><span>RVI Techniciens</span></button>';
    if (canAll) {
      items += '<div class="mbn-pmenu-sec">ÉQUIPE</div>';
      items += '<button class="mbn-pitem" onclick="MX.closePilotageMenu();MX.showAdminTab(\'users\')"><i class="fas fa-users"></i><span>Utilisateurs</span></button>';
      items += '<button class="mbn-pitem" onclick="MX.closePilotageMenu();MX.showAdminTab(\'roles\')"><i class="fas fa-shield-halved"></i><span>Rôles</span></button>';
      items += '<div class="mbn-pmenu-sec">SUPERVISION</div>';
      items += '<button class="mbn-pitem" onclick="MX.closePilotageMenu();MX.showPage(\'alert-config\')"><i class="fas fa-bell"></i><span>Configuration des alertes</span></button>';
      items += '<button class="mbn-pitem" onclick="MX.closePilotageMenu();MX.showAdminTab(\'logs\')"><i class="fas fa-chart-line"></i><span>Activité</span></button>';
      items += '<div class="mbn-pmenu-sec">CHECKLISTS</div>';
      items += '<button class="mbn-pitem" onclick="MX.closePilotageMenu();MX.showAdminTab(\'history\')"><i class="fas fa-box-archive"></i><span>Archive checklists</span></button>';
      items += '<div class="mbn-pmenu-sec">CONNAISSANCES</div>';
      items += '<button class="mbn-pitem" onclick="MX.closePilotageMenu();MX.showAdminTab(\'bible-admin\')"><i class="fas fa-book-open"></i><span>Validation Bible</span></button>';
      items += '<button class="mbn-pitem" onclick="MX.closePilotageMenu();MX.showAdminTab(\'badges-admin\')"><i class="fas fa-medal"></i><span>Badges</span></button>';
    }
    const html = '<div class="mbn-pmenu" id="mbn-pmenu">' +
      '<div class="mbn-pmenu-ov" onclick="MX.closePilotageMenu()"></div>' +
      '<div class="mbn-pmenu-panel">' +
        '<div class="mbn-pmenu-handle"></div>' +
        '<div class="mbn-pmenu-title"><i class="fas fa-crosshairs"></i>Centre de Pilotage</div>' +
        items +
      '</div>' +
    '</div>';
    document.body.insertAdjacentHTML('beforeend', html);
    requestAnimationFrame(function() {
      const el = document.getElementById('mbn-pmenu');
      if (el) el.classList.add('mbn-pmenu--open');
    });
  }

  function closePilotageMenu() {
    const el = document.getElementById('mbn-pmenu');
    if (!el) return;
    el.classList.remove('mbn-pmenu--open');
    setTimeout(function() { if (el.parentNode) el.parentNode.removeChild(el); }, 310);
  }

  window.MX.buildNav           = buildNav;
  window.MX.buildDeskHeader    = buildDeskHeader;
  window.MX.updateNavProgress  = updateNavProgress;
  window.MX.updateAnnBanner    = updateAnnBanner;
  window.MX.renderStatusBar    = renderStatusBar;
  window.MX.openMobileDrawer   = openMobileDrawer;
  window.MX.closeMobileDrawer  = closeMobileDrawer;
  window.MX.openFabMenu        = openFabMenu;
  window.MX.closeFabMenu       = closeFabMenu;
  window.MX.openPilotageMenu   = openPilotageMenu;
  window.MX.closePilotageMenu  = closePilotageMenu;

  // ── DESK HEADER SEARCH ──
  (function() {
    const _NAV_LABELS = [
      { id: 'home',          label: 'Tableau de bord', icon: 'fa-house' },
      { id: 'checklist',     label: 'Missions',         icon: 'fa-list-check' },
      { id: 'planning',      label: 'Planning',         icon: 'fa-calendar' },
      { id: 'pmp',           label: 'Maintenance PMP',  icon: 'fa-screwdriver-wrench' },
      { id: 'counters',      label: 'Compteurs',        icon: 'fa-gauge' },
      { id: 'interventions', label: 'Interventions',    icon: 'fa-bolt' },
      { id: 'resources',     label: 'Ressources',       icon: 'fa-book' },
      { id: 'documents',     label: 'Documents',        icon: 'fa-book' },
      { id: 'msgs',          label: 'Journal',          icon: 'fa-book-open' },
      { id: 'badges',        label: 'Badges',           icon: 'fa-trophy' },
      { id: 'admin',         label: 'Administration',   icon: 'fa-shield' },
      { id: 'utilisateurs',  label: 'Utilisateurs',     icon: 'fa-users' },
      { id: 'consumption',   label: 'Consommations',    icon: 'fa-chart-bar' },
    ];
    window.MX._dhSearch = function(q) {
      const wrap = document.getElementById('dh-search-inp');
      if (!wrap) return;
      let drop = document.getElementById('dh-search-drop');
      if (!q || !q.trim()) { if (drop) drop.style.display = 'none'; return; }
      const lq = q.toLowerCase();
      const matches = _NAV_LABELS.filter(n => n.label.toLowerCase().includes(lq)).slice(0, 6);
      if (!drop) {
        drop = document.createElement('div');
        drop.id = 'dh-search-drop';
        drop.style.cssText = 'position:absolute;top:calc(100% + 6px);left:0;min-width:200px;background:var(--bg3);border:1px solid var(--border2);border-radius:10px;box-shadow:var(--shadow-hover);z-index:5000;overflow:hidden;font-family:var(--ffs)';
        const searchWrap = document.querySelector('.dh-search-wrap');
        if (searchWrap) { searchWrap.style.position = 'relative'; searchWrap.appendChild(drop); }
      }
      if (!matches.length) { drop.style.display = 'none'; return; }
      drop.innerHTML = matches.map(m =>
        `<button onclick="MX.showPage('${MX.esc(m.id)}');document.getElementById('dh-search-inp').value='';document.getElementById('dh-search-drop').style.display='none'"
          style="display:flex;align-items:center;gap:9px;width:100%;padding:9px 14px;background:transparent;border:none;color:var(--text1);font-size:13px;cursor:pointer;text-align:left;font-family:var(--ffs);transition:background .12s"
          onmouseover="this.style.background='var(--bg4)'" onmouseout="this.style.background='transparent'">
          <i class="fas ${MX.esc(m.icon)}" style="font-size:12px;color:var(--cyan);width:16px;text-align:center;flex-shrink:0"></i>
          ${MX.esc(m.label)}
        </button>`
      ).join('');
      drop.style.display = 'block';
    };
  })();

  document.addEventListener("DOMContentLoaded", init);

  // ── DEBUG SIDEBAR (?debugSidebar=1) ──────────────────────────────────────
  (function() {
    if (!/[?&]debugSidebar=1/.test(location.search)) return;

    // Contours colorés pour voir les conteneurs
    var _dbgStyle = document.createElement('style');
    _dbgStyle.id = 'mx-dbg-style';
    _dbgStyle.textContent = [
      '.sidebar       { outline: 4px solid red   !important; }',
      '.sidebar-scroll{ outline: 4px solid #0f0  !important; }',
      '.sidebar-footer{ outline: 4px solid #00f  !important; }'
    ].join('\n');
    document.head.appendChild(_dbgStyle);

    // Création de l'overlay de mesures
    function _mkOverlay() {
      var o = document.getElementById('mx-dbg-overlay');
      if (!o) {
        o = document.createElement('div');
        o.id = 'mx-dbg-overlay';
        o.style.cssText = [
          'position:fixed;top:70px;right:6px;z-index:2147483647',
          'background:rgba(0,0,0,.88);color:#fff',
          'font:10px/1.7 monospace;padding:10px 13px',
          'border-radius:10px;border:1px solid #444',
          'max-width:272px;min-width:220px',
          'pointer-events:none;white-space:pre'
        ].join(';');
        document.body.appendChild(o);
      }
      return o;
    }

    // Mesure et affichage
    function _update() {
      var sidebar   = document.querySelector('.sidebar');
      var scroll    = document.querySelector('.sidebar-scroll');
      var footer    = document.querySelector('.sidebar-footer');
      var nav       = document.querySelector('.sidebar-nav');
      if (!sidebar || !scroll || !footer) { return; }

      var sR = sidebar.getBoundingClientRect();
      var scR= scroll.getBoundingClientRect();
      var fR = footer.getBoundingClientRect();
      var nR = nav    ? nav.getBoundingClientRect() : null;
      var vvp = window.visualViewport;
      var maxScroll = scroll.scrollHeight - scroll.clientHeight;
      var fVisible  = fR.bottom > 0 && fR.top < window.innerHeight;

      var lines = [
        '🟥 .sidebar',
        '  height:         ' + sR.height.toFixed(0) + 'px',
        '',
        '🟩 .sidebar-scroll',
        '  rect.height:    ' + scR.height.toFixed(0) + 'px',
        '  scrollHeight:   ' + scroll.scrollHeight  + 'px',
        '  clientHeight:   ' + scroll.clientHeight  + 'px',
        '  scrollTop:      ' + scroll.scrollTop.toFixed(0) + 'px',
        '  maxScrollTop:   ' + maxScroll + 'px',
        '',
        '🟦 .sidebar-footer',
        '  offsetTop:      ' + footer.offsetTop  + 'px',
        '  offsetHeight:   ' + footer.offsetHeight + 'px',
        '  rect.top:       ' + fR.top.toFixed(0)    + 'px',
        '  rect.bottom:    ' + fR.bottom.toFixed(0) + 'px',
        '  VISIBLE:        ' + (fVisible ? '✅ oui' : '❌ non'),
        '',
        nR ? ('📋 .sidebar-nav bottom: ' + nR.bottom.toFixed(0) + 'px') : '',
        '',
        '📐 VIEWPORT',
        '  innerHeight:    ' + window.innerHeight + 'px',
        '  vvp.height:     ' + (vvp ? vvp.height.toFixed(0) + 'px' : 'N/A')
      ].join('\n');

      _mkOverlay().textContent = lines;

      // Console table (throttled)
      if (!_update._last || Date.now() - _update._last > 2000) {
        _update._last = Date.now();
        console.table({
          sidebar: { top: sR.top.toFixed(0), bottom: sR.bottom.toFixed(0), height: sR.height.toFixed(0) },
          scroll:  { top: scR.top.toFixed(0), bottom: scR.bottom.toFixed(0), height: scR.height.toFixed(0),
                     scrollHeight: scroll.scrollHeight, clientHeight: scroll.clientHeight,
                     scrollTop: scroll.scrollTop.toFixed(0), maxScrollTop: maxScroll },
          footer:  { top: fR.top.toFixed(0), bottom: fR.bottom.toFixed(0), height: fR.height.toFixed(0),
                     offsetTop: footer.offsetTop, VISIBLE: fVisible ? 'OUI' : 'NON' }
        });
      }
    }

    // Mise à jour sur scroll du scroll-body
    document.addEventListener('scroll', _update, true);

    // Mise à jour lors de l'ouverture de la sidebar
    var _origToggle = window.MX && window.MX.toggleSidebar;
    if (_origToggle) {
      window.MX.toggleSidebar = function() {
        _origToggle.apply(this, arguments);
        setTimeout(_update, 120);
      };
    }

    // Mise à jour régulière (1s) pour attraper les changements dynamiques
    setInterval(_update, 1000);
    setTimeout(_update, 600);

    console.warn('[MX Debug Sidebar] actif — mesures toutes les 1 s.\n' +
      'console.table à jour toutes les 2 s.\n' +
      'Ouvrez la sidebar pour voir les valeurs en temps réel.');
  })();
  // ── FIN DEBUG SIDEBAR ────────────────────────────────────────────────────

})();
