(function () {
  'use strict';

  // ── GESTION SEMAINE TECH — ONGLET « SEMAINES TYPES » (Lot 2) ─────────────
  // Interface responsable des modèles de semaine (collection week_templates).
  // RÉUTILISE EXCLUSIVEMENT la couche de données du Lot 1 (assets/js/db.js) :
  // normalizeWeekTemplate, addWeekTemplate, updateWeekTemplate,
  // setWeekTemplateActive, archiveWeekTemplate, duplicateWeekTemplate,
  // buildWeekTemplateColumns, emptyWeekTemplateDays, addWeekTemplateColumn,
  // refreshWeekTemplateColumn, diffWeekTemplateColumns,
  // previewWeekTemplateApplication, applyWeekTemplateToWeek. Aucune écriture
  // Firestore directe ici, aucun nouveau champ.
  //
  // Mode d'application : « Compléter » UNIQUEMENT (l'option « Remplacer » du
  // Lot 1-bis n'est volontairement pas exposée). L'application passe la
  // version lue à l'aperçu (expectedVersion) : si le modèle a changé entre
  // l'aperçu et la confirmation, elle est refusée.
  //
  // SÉCURITÉ : affiché dans Gestion semaine tech (déjà réservée à
  // MX.Auth.canSeeAll()), et CHAQUE action d'écriture revérifie
  // canSeeAll() — un appel depuis la console par un technicien est refusé.
  // Protection côté client ; la règle serveur de week_templates (session
  // requise + validation du format) est dans firestore.rules.

  const PALETTE = ['#FDE047', '#3B82F6', '#EF4444', '#F97316', '#22C55E', '#A78BFA', '#EC4899', '#6B7280', '#06B6D4', '#F43F5E'];
  const HEX_RE = /^#[0-9A-Fa-f]{6}$/;
  const SKIP_LABELS = {
    'past-week': 'Semaine passée',
    'past-day': 'Jour passé',
    'slot-ended': 'Créneau déjà terminé aujourd\'hui',
    'today-no-schedule': 'Horaire inconnu (aujourd\'hui)',
    'already-present': 'Déjà présent — conservé tel quel',
    'today-no-replace': 'Déjà présent — conservé tel quel',
    'started': 'Commencé — protégé',
    'completed': 'Terminé — protégé',
    'customized': 'Personnalisé — protégé',
    'has-activity': 'Notes / photos / transferts — protégé',
    'activity-unknown': 'Protégé',
    'today-excluded': 'Aujourd\'hui — non modifié',
    'holiday': 'Jour férié — Soir week/JFL uniquement',
  };

  let _list = [];            // tous les modèles (archivés compris)
  let _loaded = false;
  let _unsub = null;
  let _view = 'list';        // 'list' | 'edit' | 'apply' | 'detail'
  let _detailId = null;      // modèle consulté (vue « Détails », lecture seule)
  let _filter = 'current';   // 'current' (actifs + désactivés) | 'archived'
  let _draft = null;         // { id|null, version, name, description, active, columns, days }
  let _dirty = false;
  let _saving = false;
  let _edDay = null;         // jour affiché dans l'éditeur
  let _edError = '';
  let _conflict = null;      // { message } après un refus de version à l'enregistrement
  let _ap = null;            // état de l'application (voir _openApply)

  const esc = (s) => MX.esc(s);
  function _can() { return !!(window.MX && MX.Auth && MX.Auth.canSeeAll && MX.Auth.canSeeAll()); }
  function _actor() {
    const cu = MX.state.currentUser;
    if (cu && cu.name) return cu.name;
    const au = MX.state.adminUser;
    return (au && (au.email || au.displayName)) || 'Responsable';
  }
  function _deny() { MX.toast('Action réservée aux responsables', true); return false; }
  function _root() { return document.getElementById('wt-root'); }
  function _shiftTpls() { return (MX.state.shiftTemplates || []).filter(t => t && t.id); }
  function _byId(id) { return _list.find(t => t.id === id) || null; }
  function _status(t) { return t.archived === true ? 'archived' : (t.active === false ? 'inactive' : 'active'); }
  function _days() { return MX.DAYS; }
  function _safeColor(c) { return HEX_RE.test(c || '') ? c : '#6B7280'; }
  function _clone(v) { return JSON.parse(JSON.stringify(v)); }
  function _fmtDate(dateStr) {
    const p = String(dateStr || '').split('-');
    const M = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
    return p.length === 3 ? parseInt(p[2], 10) + ' ' + (M[parseInt(p[1], 10) - 1] || '') : '';
  }
  function _hours(c) { return (c.start || c.end) ? (c.start || '?') + ' – ' + (c.end || '?') : 'Horaire libre'; }
  function _cellStats(tpl) {
    let cells = 0, active = 0, missions = 0;
    (_days() || []).forEach(d => (tpl.columns || []).forEach(c => {
      const cell = (tpl.days && tpl.days[d.id] && tpl.days[d.id][c.key]) || {};
      cells++;
      if (cell.active) { active++; missions += (cell.missions || []).length; }
    }));
    return { cells, active, missions };
  }

  // ── Données ──────────────────────────────────────────────────────────────
  // Un seul écouteur à la fois (_unsub). S'il est coupé par un refus (session
  // changée, droits retirés), il est oublié et rouvert au prochain affichage.
  // _gen invalide les réponses d'un écouteur appartenant à une session close.
  let _gen = 0;
  function _ensureLoaded() {
    if (_unsub) return;
    const gen = ++_gen;
    _loaded = false;
    _unsub = MX.DB.listenWeekTemplates(list => {
      if (gen !== _gen) return;
      _list = (list || []).slice();
      _loaded = true;
      refresh();
    }, () => {
      if (gen !== _gen) return;
      _unsub = null;
      _loaded = false;
    });
  }
  // Changement de session (app.js : « mx:session-changed ») : l'écouteur de
  // l'ancienne session est fermé et TOUT l'état local est effacé (liste,
  // brouillon, application en cours, détail) — aucun modèle ni brouillon d'un
  // responsable ne reste en mémoire pour l'utilisateur suivant. Si l'onglet est
  // affiché et que le nouvel utilisateur y a droit, la liste est rechargée.
  function _resetSession() {
    _gen++;
    if (_unsub) { try { _unsub(); } catch (e) { /* écouteur déjà coupé */ } }
    _unsub = null;
    _loaded = false;
    _list = [];
    _view = 'list'; _draft = null; _dirty = false; _saving = false; _edError = ''; _conflict = null;
    _ap = null; _detailId = null;
    _catOpen.clear();
    if (MX.state && MX.state.currentPage === 'gestion-semaine-tech' && _root()) _paint();
  }
  window.addEventListener('mx:session-changed', _resetSession);

  // ── Rendu ────────────────────────────────────────────────────────────────
  // html() : contenu initial de l'onglet (appelé par gestion-semaine-tech.js).
  // refresh() : mise à jour en place — l'éditeur n'est JAMAIS re-rendu par
  // une mise à jour externe (saisie et focus préservés).
  function html() {
    if (!_can()) return '<div class="wt-empty">Accès réservé aux responsables.</div>';
    _ensureLoaded();
    _installGuards();
    if (_view === 'edit' && _draft) { setTimeout(_placeBar, 0); return _renderEditor(); }
    if (_view === 'apply' && _ap) return _renderApply();
    if (_view === 'detail' && _detailId) return _renderDetail();
    return _renderList();
  }
  function _paint() { const r = _root(); if (r) r.innerHTML = html(); }
  function refresh() {
    const r = _root();
    if (!r) return;
    if (_view === 'edit') { _paintRemoteBanner(); return; }
    if (_view === 'apply') { _paintApplyStale(); return; }
    r.innerHTML = html();
  }

  // ── Liste ────────────────────────────────────────────────────────────────
  function _renderList() {
    const cur = _list.filter(t => t.archived !== true);
    const arch = _list.filter(t => t.archived === true);
    const shown = _filter === 'archived' ? arch : cur;
    let h = '<div class="wt-wrap">';
    h += '<div class="wt-hd"><div><div class="wt-ttl"><i class="fas fa-calendar-week"></i> Semaines types</div>'
      + '<div class="wt-sub">Modèles réutilisables de créneaux et de missions, appliqués à une semaine de planning en mode « Compléter ».</div></div>'
      + '<div class="wt-hd-actions">'
      + '<button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl.openApply(null)"><i class="fas fa-wand-magic-sparkles"></i> Appliquer</button>'
      + '<button type="button" class="wt-btn wt-btn--primary" onclick="MX.Pages.WeekTpl.newTemplate()"><i class="fas fa-plus"></i> Nouvelle semaine type</button>'
      + '</div></div>';
    h += '<div class="wt-filters" role="tablist">'
      + '<button type="button" class="wt-chip' + (_filter === 'current' ? ' is-active' : '') + '" onclick="MX.Pages.WeekTpl._setFilter(\'current\')">En service <span>' + cur.length + '</span></button>'
      + '<button type="button" class="wt-chip' + (_filter === 'archived' ? ' is-active' : '') + '" onclick="MX.Pages.WeekTpl._setFilter(\'archived\')">Archivées <span>' + arch.length + '</span></button>'
      + '</div>';
    if (!shown.length) {
      h += '<div class="wt-empty"><i class="fas fa-calendar-plus"></i><div>'
        + (_filter === 'archived' ? 'Aucune semaine type archivée.' : 'Aucune semaine type pour le moment.<br><span>Créez-en une pour préparer vos semaines en un clic.</span>')
        + '</div></div>';
    } else {
      h += '<div class="wt-grid">';
      shown.forEach(t => { h += _card(t); });
      h += '</div>';
    }
    h += '</div>';
    return h;
  }

  function _card(t) {
    const st = _status(t);
    const s = _cellStats(t);
    const drift = MX.DB.diffWeekTemplateColumns(t, _shiftTpls()).filter(d => d.status !== 'ok');
    const pill = st === 'archived' ? '<span class="wt-pill is-archived">Archivée</span>'
      : st === 'inactive' ? '<span class="wt-pill is-inactive">Désactivée</span>'
      : '<span class="wt-pill is-active">Active</span>';
    const id = esc(t.id);
    let h = '<article class="wt-card is-' + st + '" data-tpl="' + id + '">';
    h += '<div class="wt-card-hd"><div class="wt-card-name">' + esc(t.name || 'Sans nom') + '</div>' + pill + '</div>';
    if (t.description) h += '<div class="wt-card-desc">' + esc(t.description) + '</div>';
    h += '<div class="wt-cols">' + (t.columns || []).map(c =>
      '<span class="wt-col-chip" style="--wt-col:' + _safeColor(c.color) + '">' + (c.icon ? esc(c.icon) + ' ' : '') + esc(c.name) + '</span>').join('') + '</div>';
    h += '<div class="wt-card-stats"><span><b>' + s.active + '</b>/' + s.cells + ' créneaux actifs</span><span><b>' + s.missions + '</b> missions</span>'
      + (t.updatedBy ? '<span>Modifiée par ' + esc(t.updatedBy) + '</span>' : '') + '</div>';
    if (drift.length) {
      h += '<div class="wt-warn"><i class="fas fa-triangle-exclamation"></i> ' + drift.length + ' créneau' + (drift.length > 1 ? 'x' : '')
        + ' différent' + (drift.length > 1 ? 's' : '') + ' du modèle de créneau actuel (horaires/couleurs figés à la création).</div>';
    }
    h += '<div class="wt-card-actions">';
    h += '<button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl.viewTemplate(\'' + id + '\')"><i class="fas fa-eye"></i> Détails</button>';
    if (st === 'active') h += '<button type="button" class="wt-btn wt-btn--primary" onclick="MX.Pages.WeekTpl.openApply(\'' + id + '\')"><i class="fas fa-wand-magic-sparkles"></i> Appliquer</button>';
    if (st !== 'archived') h += '<button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl.editTemplate(\'' + id + '\')"><i class="fas fa-pen"></i> Modifier</button>';
    h += '<button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl.duplicate(\'' + id + '\')"><i class="fas fa-copy"></i> Dupliquer</button>';
    if (st === 'active') h += '<button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl.setActive(\'' + id + '\',false)"><i class="fas fa-toggle-off"></i> Désactiver</button>';
    if (st === 'inactive') h += '<button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl.setActive(\'' + id + '\',true)"><i class="fas fa-toggle-on"></i> Activer</button>';
    if (st !== 'archived') h += '<button type="button" class="wt-btn wt-btn--ghost" onclick="MX.Pages.WeekTpl.archive(\'' + id + '\',true)"><i class="fas fa-box-archive"></i> Archiver</button>';
    else h += '<button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl.archive(\'' + id + '\',false)"><i class="fas fa-box-open"></i> Réactiver</button>';
    h += '</div></article>';
    return h;
  }

  function _setFilter(f) { _filter = f === 'archived' ? 'archived' : 'current'; _paint(); }

  // ── Détails (lecture seule) ──────────────────────────────────────────────
  // Consultation complète d'un modèle, archivé compris : créneaux (horaires
  // figés), puis, jour par jour, les créneaux actifs et leurs missions.
  // Aucune écriture ; mise à jour en direct si le modèle change.
  function viewTemplate(id) {
    if (!_can()) return _deny();
    if (!_byId(id)) return;
    _detailId = id; _view = 'detail';
    _paint(); _scrollTop();
  }
  function closeDetail() { _detailId = null; _view = 'list'; _paint(); _scrollTop(); }
  function _renderDetail() {
    const t = _byId(_detailId);
    if (!t) return '<div class="wt-wrap"><div class="wt-empty">Cette semaine type n\'existe plus.</div>'
      + '<div class="wt-hd-actions"><button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl.closeDetail()"><i class="fas fa-arrow-left"></i> Retour</button></div></div>';
    const st = _status(t);
    const s = _cellStats(t);
    const id = esc(t.id);
    const pill = st === 'archived' ? '<span class="wt-pill is-archived">Archivée</span>'
      : st === 'inactive' ? '<span class="wt-pill is-inactive">Désactivée</span>'
      : '<span class="wt-pill is-active">Active</span>';
    let h = '<div class="wt-wrap wt-detail" data-detail="' + id + '">';
    h += '<div class="wt-hd"><div><div class="wt-ttl"><i class="fas fa-eye"></i> ' + esc(t.name || 'Sans nom') + ' ' + pill + '</div>'
      + (t.description ? '<div class="wt-sub">' + esc(t.description) + '</div>' : '')
      + '<div class="wt-sub">Version ' + esc(String(typeof t.version === 'number' ? t.version : '—'))
      + (t.createdBy ? ' · créée par ' + esc(t.createdBy) : '') + (t.updatedBy ? ' · modifiée par ' + esc(t.updatedBy) : '')
      + ' · <b>' + s.active + '</b>/' + s.cells + ' créneaux actifs · <b>' + s.missions + '</b> missions</div></div>'
      + '<div class="wt-hd-actions">'
      + '<button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl.closeDetail()"><i class="fas fa-arrow-left"></i> Retour</button>'
      + (st === 'active' ? '<button type="button" class="wt-btn wt-btn--primary" onclick="MX.Pages.WeekTpl.openApply(\'' + id + '\')"><i class="fas fa-wand-magic-sparkles"></i> Appliquer</button>' : '')
      + (st !== 'archived' ? '<button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl.editTemplate(\'' + id + '\')"><i class="fas fa-pen"></i> Modifier</button>' : '')
      + '<button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl.duplicate(\'' + id + '\')"><i class="fas fa-copy"></i> Dupliquer</button>'
      + '</div></div>';
    h += '<div class="wt-cols">' + (t.columns || []).map(c =>
      '<span class="wt-col-chip" style="--wt-col:' + _safeColor(c.color) + '">' + (c.icon ? esc(c.icon) + ' ' : '') + esc(c.name) + ' · ' + esc(_hours(c)) + '</span>').join('') + '</div>';
    h += '<div class="wt-detail-days">';
    (_days() || []).forEach(d => {
      const cells = (t.columns || []).map(c => ({ c, cell: (t.days && t.days[d.id] && t.days[d.id][c.key]) || {} })).filter(x => x.cell.active);
      h += '<section class="wt-detail-day" data-day="' + esc(d.id) + '"><div class="wt-detail-day-hd">' + esc(d.l || d.id) + '</div>';
      if (!cells.length) h += '<div class="wt-detail-none">Aucun créneau</div>';
      cells.forEach(x => {
        const ms = x.cell.missions || [];
        h += '<div class="wt-detail-slot" style="--wt-col:' + _safeColor(x.c.color) + '"><div class="wt-detail-slot-hd">' + (x.c.icon ? esc(x.c.icon) + ' ' : '') + esc(x.c.name)
          + ' <span>' + esc(_hours(x.c)) + '</span></div>';
        h += ms.length ? '<ul class="wt-detail-missions">' + ms.map(m => '<li>' + esc(m.text) + (m.category ? ' <span class="wt-detail-cat">' + esc(m.category) + '</span>' : '') + '</li>').join('') + '</ul>'
          : '<div class="wt-detail-none">Aucune mission</div>';
        h += '</div>';
      });
      h += '</section>';
    });
    h += '</div></div>';
    return h;
  }

  async function setActive(id, active) {
    if (!_can()) return _deny();
    const t = _byId(id); if (!t) return;
    try {
      await MX.DB.setWeekTemplateActive(id, !!active, t.version, _actor());
      MX.toast(active ? 'Semaine type activée' : 'Semaine type désactivée');
    } catch (e) { _showError(e); }
  }
  function archive(id, archived) {
    if (!_can()) return _deny();
    const t = _byId(id); if (!t) return;
    const run = async () => {
      try {
        await MX.DB.archiveWeekTemplate(id, !!archived, t.version, _actor());
        MX.toast(archived ? 'Semaine type archivée' : 'Semaine type réactivée');
      } catch (e) { _showError(e); }
    };
    if (!archived) return run();
    MX.showModal('Archiver « ' + (t.name || '') + ' » ?',
      'Elle ne pourra plus être modifiée ni appliquée, mais restera consultable, duplicable et réactivable. Les semaines déjà préparées ne sont pas modifiées.',
      [{ label: '<i class="fas fa-box-archive"></i> Archiver', cls: 'confirm', fn: run }, { label: 'Annuler', cls: 'cancel' }]);
  }
  async function duplicate(id) {
    if (!_can()) return _deny();
    try { await MX.DB.duplicateWeekTemplate(id, _actor()); MX.toast('Copie créée'); }
    catch (e) { _showError(e); }
  }
  function _showError(e) {
    const msg = (e && e.message) || 'Erreur inattendue';
    MX.showModal('Action impossible', msg, [{ label: 'Fermer', cls: 'cancel' }]);
  }

  // ── Éditeur ──────────────────────────────────────────────────────────────
  function newTemplate() {
    if (!_can()) return _deny();
    const cols = MX.DB.buildWeekTemplateColumns(_shiftTpls());
    _draft = { id: null, version: 0, name: '', description: '', active: true, columns: cols, days: MX.DB.emptyWeekTemplateDays(cols) };
    _openEditor();
  }
  function editTemplate(id) {
    if (!_can()) return _deny();
    const t = _byId(id); if (!t) return;
    if (t.archived === true) { MX.toast('Réactivez cette semaine type avant de la modifier', true); return; }
    let clean;
    try { clean = MX.DB.normalizeWeekTemplate(_clone(t)); }
    catch (e) { _showError(e); return; }
    _draft = Object.assign({ id: t.id, version: typeof t.version === 'number' ? t.version : 0 }, clean);
    _openEditor();
  }
  function _openEditor() {
    _view = 'edit'; _dirty = false; _edError = ''; _conflict = null; _saving = false; _catOpen.clear();
    _edDay = _edDay || MX.todayId();
    _paint(); _scrollTop();
  }
  function _scrollTop() { const mc = document.getElementById('main-content'); if (mc) mc.scrollTop = 0; }
  function _touch() {
    _dirty = true;
    const el = document.getElementById('wt-dirty');
    if (el) { el.textContent = 'Modifications non enregistrées'; el.classList.add('is-dirty'); }
  }

  // ── Protection du brouillon hors de l'onglet ─────────────────────────────
  // Toute navigation de l'application passe par MX.showPage (menu latéral,
  // barre du bas, recherche, accueil…). On l'enveloppe UNE fois, sans toucher
  // à app.js : si une semaine type est en cours d'édition avec des
  // changements non enregistrés, la même confirmation que pour un changement
  // d'onglet est demandée avant de quitter la page. Fermeture / rechargement
  // de l'onglet du navigateur : avertissement natif (beforeunload).
  // Raccourci Ctrl/Cmd+S : enregistrer pendant l'édition.
  let _guardsInstalled = false;
  function _hasUnsaved() { return _view === 'edit' && _dirty && MX.state.currentPage === 'gestion-semaine-tech'; }
  function _installGuards() {
    if (_guardsInstalled || typeof MX.showPage !== 'function') return;
    _guardsInstalled = true;
    const origShowPage = MX.showPage;
    MX.showPage = function (id) {
      const self = this, args = arguments;
      if (id !== MX.state.currentPage && _hasUnsaved()) {
        confirmLeave(function () { origShowPage.apply(self, args); });
        return;
      }
      return origShowPage.apply(this, args);
    };
    window.addEventListener('beforeunload', function (e) {
      if (!_hasUnsaved()) return;
      e.preventDefault();
      e.returnValue = '';
    });
    document.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S') && _view === 'edit' && MX.state.currentPage === 'gestion-semaine-tech' && document.getElementById('wt-root')) {
        e.preventDefault();
        save();
      }
    });
    window.addEventListener('resize', function () { _placeBar(); });
  }
  // Barre Enregistrer : FIXE, calée sur la colonne de contenu (#main-content)
  // et au-dessus de la navigation du bas sur mobile — ordinateur et mobile.
  function _placeBar() {
    const bar = document.getElementById('wt-ed-foot');
    const mc = document.getElementById('main-content');
    if (!bar || !mc) return;
    const r = mc.getBoundingClientRect();
    const nav = document.getElementById('bottom-nav');
    let limit = r.bottom;
    if (nav && getComputedStyle(nav).display !== 'none') limit = Math.min(limit, nav.getBoundingClientRect().top);
    bar.style.left = Math.round(r.left) + 'px';
    bar.style.width = Math.round(r.width) + 'px';
    bar.style.right = 'auto';
    bar.style.bottom = Math.max(0, Math.round(window.innerHeight - limit)) + 'px';
  }

  function _renderEditor() {
    const d = _draft;
    const isNew = !d.id;
    const total = _cellStats(d).missions;
    let h = '<div class="wt-wrap wt-ed">';
    h += '<div class="wt-ed-top">'
      + '<button type="button" class="wt-btn wt-btn--ghost" onclick="MX.Pages.WeekTpl.cancelEdit()"><i class="fas fa-arrow-left"></i> Retour</button>'
      + '<div class="wt-ttl">' + (isNew ? 'Nouvelle semaine type' : 'Modifier la semaine type') + '</div>'
      + '</div>';
    h += '<div id="wt-remote"></div>';
    if (_conflict) {
      h += '<div class="wt-alert is-error"><i class="fas fa-code-branch"></i><div><b>Conflit de version.</b> ' + esc(_conflict) + '<div class="wt-alert-actions">'
        + '<button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl._reloadDraft()"><i class="fas fa-rotate"></i> Recharger le modèle (abandonner mes changements)</button>'
        + '<button type="button" class="wt-btn wt-btn--primary" onclick="MX.Pages.WeekTpl._saveAsCopy()"><i class="fas fa-copy"></i> Enregistrer mes changements comme nouvelle semaine type</button>'
        + '</div></div></div>';
    }
    if (_edError) h += '<div class="wt-alert is-error" id="wt-ed-error"><i class="fas fa-circle-exclamation"></i><div>' + esc(_edError) + '</div></div>';

    // Informations
    h += '<section class="wt-sec"><div class="wt-sec-ttl">Informations</div>'
      + '<label class="wt-lbl" for="wt-name">Nom</label>'
      + '<input id="wt-name" class="fi" maxlength="80" placeholder="Ex. Semaine standard" value="' + esc(d.name) + '" oninput="MX.Pages.WeekTpl._setField(\'name\',this.value)">'
      + '<label class="wt-lbl" for="wt-desc">Description <span>(facultatif)</span></label>'
      + '<textarea id="wt-desc" class="fi wt-textarea" maxlength="300" rows="2" placeholder="Usage, saison…" oninput="MX.Pages.WeekTpl._setField(\'description\',this.value)">' + esc(d.description) + '</textarea>'
      + '<label class="wt-switch"><input type="checkbox" ' + (d.active !== false ? 'checked' : '') + ' onchange="MX.Pages.WeekTpl._setField(\'active\',this.checked)"><span></span> Semaine type active (applicable)</label>'
      + '</section>';

    // Créneaux (colonnes communes à la semaine)
    h += '<section class="wt-sec"><div class="wt-sec-ttl">Créneaux de la semaine <span class="wt-sec-help">Horaires et couleur communs à tous les jours</span></div>';
    if (!d.columns.length) h += '<div class="wt-empty wt-empty--sm">Aucun créneau. Ajoutez au moins un créneau.</div>';
    const drift = {};
    MX.DB.diffWeekTemplateColumns(d, _shiftTpls()).forEach(x => { drift[x.key] = x; });
    h += '<div class="wt-colset">';
    d.columns.forEach((c, i) => {
      const dr = drift[c.key] || { status: 'ok' };
      h += '<div class="wt-colrow" style="--wt-col:' + _safeColor(c.color) + '">'
        + '<div class="wt-colrow-hd"><span class="wt-colrow-name">' + (c.icon ? esc(c.icon) + ' ' : '') + esc(c.name) + '</span>'
        + '<button type="button" class="wt-icon-btn" title="Retirer ce créneau de la semaine type" aria-label="Retirer le créneau ' + esc(c.name) + '" onclick="MX.Pages.WeekTpl._removeColumn(' + i + ')"><i class="fas fa-trash"></i></button></div>'
        + '<div class="wt-colrow-fields">'
        + '<label class="wt-time"><span>Début</span><input type="time" class="fi fi-sm" value="' + esc(c.start) + '" onchange="MX.Pages.WeekTpl._setCol(' + i + ',\'start\',this.value)"></label>'
        + '<label class="wt-time"><span>Fin</span><input type="time" class="fi fi-sm" value="' + esc(c.end) + '" onchange="MX.Pages.WeekTpl._setCol(' + i + ',\'end\',this.value)"></label>'
        + '<div class="wt-palette" role="radiogroup" aria-label="Couleur">' + PALETTE.map(p =>
          '<button type="button" role="radio" aria-checked="' + (p.toLowerCase() === String(c.color).toLowerCase()) + '" class="wt-swatch' + (p.toLowerCase() === String(c.color).toLowerCase() ? ' is-sel' : '') + '" style="background:' + p + '" title="' + p + '" onclick="MX.Pages.WeekTpl._setCol(' + i + ',\'color\',\'' + p + '\')"></button>').join('') + '</div>'
        + '</div>';
      if (dr.status === 'changed') {
        h += '<div class="wt-warn wt-warn--sm"><i class="fas fa-circle-info"></i> Le modèle de créneau d\'origine a changé (' + Object.keys(dr.changes).join(', ') + ').'
          + ' <button type="button" class="wt-link" onclick="MX.Pages.WeekTpl._refreshColumn(' + i + ')">Reprendre ses valeurs</button></div>';
      } else if (dr.status === 'source-missing') {
        h += '<div class="wt-warn wt-warn--sm"><i class="fas fa-triangle-exclamation"></i> Modèle de créneau d\'origine supprimé : la copie figée reste utilisée.</div>';
      } else if (dr.status === 'source-inactive') {
        h += '<div class="wt-warn wt-warn--sm"><i class="fas fa-circle-info"></i> Modèle de créneau d\'origine désactivé : la copie figée reste utilisée.</div>';
      }
      h += '</div>';
    });
    h += '</div>';
    const used = new Set(d.columns.map(c => c.sourceShiftTemplateId));
    const avail = _shiftTpls().filter(t => t.active !== false && !used.has(t.id));
    if (avail.length) {
      h += '<div class="wt-addcol"><select id="wt-addcol-sel" class="fi fi-sm" aria-label="Modèle de créneau à ajouter">'
        + avail.map(t => '<option value="' + esc(t.id) + '">' + esc((t.icon ? t.icon + ' ' : '') + t.name) + '</option>').join('')
        + '</select><button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl._addColumn()"><i class="fas fa-plus"></i> Ajouter le créneau</button></div>';
    } else if (!_shiftTpls().length) {
      h += '<div class="wt-warn wt-warn--sm"><i class="fas fa-circle-info"></i> Aucun modèle de créneau : créez-en dans l\'onglet « Modèles de créneaux ».</div>';
    }
    h += '</section>';

    // Missions par jour
    h += '<section class="wt-sec"><div class="wt-sec-ttl">Missions par jour <span class="wt-sec-help">' + total + ' / 600 missions</span></div>';
    h += '<div class="wt-days" role="tablist" aria-label="Jour">';
    _days().forEach(day => {
      const cnt = d.columns.reduce((a, c) => { const cell = d.days[day.id][c.key]; return a + (cell && cell.active ? 1 : 0); }, 0);
      h += '<button type="button" role="tab" aria-selected="' + (day.id === _edDay) + '" class="wt-day' + (day.id === _edDay ? ' is-active' : '') + (day.we ? ' is-we' : '') + '" data-day="' + day.id + '" onclick="MX.Pages.WeekTpl._setDay(\'' + day.id + '\')">'
        + '<span>' + esc(day.s) + '</span><b>' + cnt + '</b></button>';
    });
    h += '</div>';
    const dayObj = _days().find(x => x.id === _edDay) || _days()[0];
    h += '<div class="wt-daybar"><b>' + esc(dayObj.l) + '</b>'
      + '<button type="button" class="wt-btn wt-btn--ghost" onclick="MX.Pages.WeekTpl._openCopyDay()"><i class="fas fa-clone"></i> Copier ce jour vers…</button></div>';
    h += '<div class="wt-cells">';
    d.columns.forEach(c => { h += _renderCell(dayObj.id, c); });
    h += '</div></section>';

    h += '<div class="wt-ed-foot" id="wt-ed-foot" role="toolbar" aria-label="Enregistrement">'
      + '<div class="wt-ed-foot-info"><span id="wt-dirty" class="wt-dirty' + (_dirty ? ' is-dirty' : '') + '">' + (_dirty ? 'Modifications non enregistrées' : 'Aucune modification') + '</span>'
      + '<span class="wt-ed-foot-meta">' + esc(d.name || 'Sans nom') + ' · ' + total + ' missions<span class="wt-kbd"> · Ctrl+S</span></span></div>'
      + '<button type="button" class="wt-btn wt-btn--ghost" onclick="MX.Pages.WeekTpl.cancelEdit()">Annuler</button>'
      + '<button type="button" class="wt-btn wt-btn--primary" id="wt-save" ' + (_saving ? 'disabled' : '') + ' onclick="MX.Pages.WeekTpl.save()"><i class="fas fa-' + (_saving ? 'spinner fa-spin' : 'check') + '"></i> Enregistrer</button>'
      + '</div>';
    h += '</div>';
    return h;
  }

  function _renderCell(dayId, c) {
    const cell = _draft.days[dayId][c.key] || { active: false, missions: [] };
    const k = dayId + '__' + c.key;
    let h = '<div class="wt-cell' + (cell.active ? ' is-on' : '') + '" style="--wt-col:' + _safeColor(c.color) + '" data-cell="' + esc(k) + '">';
    h += '<div class="wt-cell-hd"><div class="wt-cell-name">' + (c.icon ? esc(c.icon) + ' ' : '') + esc(c.name) + '<span>' + esc(_hours(c)) + '</span></div>'
      + '<label class="wt-switch wt-switch--sm" title="Activer ce créneau ce jour-là"><input type="checkbox" ' + (cell.active ? 'checked' : '') + ' aria-label="Créneau ' + esc(c.name) + ' actif" onchange="MX.Pages.WeekTpl._toggleCell(\'' + dayId + '\',\'' + esc(c.key) + '\',this.checked)"><span></span></label></div>';
    if (!cell.active) h += '<div class="wt-cell-off">Créneau désactivé ce jour : il ne sera pas créé.</div>';
    h += '<ol class="wt-missions">';
    (cell.missions || []).forEach((m, i) => {
      h += '<li class="wt-mission">'
        + '<input class="fi fi-sm wt-m-text" maxlength="200" value="' + esc(m.text) + '" aria-label="Mission ' + (i + 1) + '" oninput="MX.Pages.WeekTpl._setMission(\'' + dayId + '\',\'' + esc(c.key) + '\',' + i + ',\'text\',this.value)">'
        + _renderCat(dayId, c.key, i, m)
        + '<div class="wt-m-btns">'
        + (!m.category && !_catOpen.has(m.id) ? _tagBtn(dayId, c.key, i) : '')
        + '<button type="button" class="wt-icon-btn" title="Monter" aria-label="Monter" ' + (i === 0 ? 'disabled' : '') + ' onclick="MX.Pages.WeekTpl._moveMission(\'' + dayId + '\',\'' + esc(c.key) + '\',' + i + ',-1)"><i class="fas fa-arrow-up"></i></button>'
        + '<button type="button" class="wt-icon-btn" title="Supprimer" aria-label="Supprimer la mission" onclick="MX.Pages.WeekTpl._removeMission(\'' + dayId + '\',\'' + esc(c.key) + '\',' + i + ')"><i class="fas fa-xmark"></i></button>'
        + '</div></li>';
    });
    h += '</ol>';
    h += '<div class="wt-addm"><input id="wt-add-' + esc(k) + '" class="fi fi-sm" maxlength="200" placeholder="Nouvelle mission…" aria-label="Nouvelle mission pour ' + esc(c.name) + '" onkeydown="if(event.key===\'Enter\'){event.preventDefault();MX.Pages.WeekTpl._addMission(\'' + dayId + '\',\'' + esc(c.key) + '\')}">'
      + '<button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl._addMission(\'' + dayId + '\',\'' + esc(c.key) + '\')"><i class="fas fa-plus"></i><span class="wt-hide-xs"> Ajouter</span></button></div>';
    h += '</div>';
    return h;
  }

  // Catégorie facultative, compacte : rien si vide (bouton étiquette dans la
  // rangée), une puce cliquable si renseignée, un champ seulement à la demande.
  const _catOpen = new Set(); // identifiants de missions dont la catégorie est en cours de saisie
  function _renderCat(dayId, key, i, m) {
    const a = '\'' + dayId + '\',\'' + esc(key) + '\',' + i;
    if (_catOpen.has(m.id)) {
      return '<input class="fi fi-sm wt-m-cat" id="wt-cat-' + esc(m.id) + '" maxlength="40" value="' + esc(m.category || '') + '" placeholder="Catégorie (ex. Sécurité)" aria-label="Catégorie (facultatif)"'
        + ' oninput="MX.Pages.WeekTpl._setMission(' + a + ',\'category\',this.value)"'
        + ' onkeydown="if(event.key===\'Enter\'||event.key===\'Escape\'){event.preventDefault();this.blur()}"'
        + ' onblur="MX.Pages.WeekTpl._closeCat(' + a + ')">';
    }
    if (m.category) {
      return '<button type="button" class="wt-cat-chip" title="Modifier la catégorie" onclick="MX.Pages.WeekTpl._openCat(' + a + ')"><i class="fas fa-tag"></i> ' + esc(m.category) + '</button>';
    }
    return '';
  }
  function _openCat(dayId, key, i) {
    const m = _draft.days[dayId][key].missions[i]; if (!m) return;
    if (!m.id) m.id = MX.uuid();
    _catOpen.add(m.id);
    _repaintEditor('wt-cat-' + m.id);
  }
  function _tagBtn(dayId, key, i) {
    return '<button type="button" class="wt-icon-btn" title="Ajouter une catégorie" aria-label="Ajouter une catégorie" onclick="MX.Pages.WeekTpl._openCat(\'' + dayId + '\',\'' + esc(key) + '\',' + i + ')"><i class="fas fa-tag"></i></button>';
  }
  // Fermeture EN PLACE (aucun repaint global) : un clic en cours sur un autre
  // bouton — qui a provoqué la perte de focus — n'est jamais perdu.
  function _closeCat(dayId, key, i) {
    const m = _draft.days[dayId][key].missions[i]; if (!m) return;
    if (!_catOpen.has(m.id)) return;
    _catOpen.delete(m.id);
    if (m.category !== undefined) { m.category = String(m.category).trim(); if (!m.category) delete m.category; }
    const inp = document.getElementById('wt-cat-' + m.id);
    if (!inp) return;
    const li = inp.closest('.wt-mission');
    inp.outerHTML = _renderCat(dayId, key, i, m);
    const btns = li && li.querySelector('.wt-m-btns');
    if (btns && !m.category && !btns.querySelector('.fa-tag')) btns.insertAdjacentHTML('afterbegin', _tagBtn(dayId, key, i));
  }

  // Bandeau « modifié ailleurs » (mise à jour en place, l'éditeur reste intact).
  function _paintRemoteBanner() {
    const el = document.getElementById('wt-remote');
    if (!el || !_draft || !_draft.id) return;
    const t = _byId(_draft.id);
    let h = '';
    if (!t) h = '<div class="wt-alert is-error"><i class="fas fa-circle-exclamation"></i><div>Cette semaine type n\'existe plus.</div></div>';
    else if ((t.version || 0) !== _draft.version) {
      h = '<div class="wt-alert is-warn"><i class="fas fa-users"></i><div>Cette semaine type a été modifiée' + (t.updatedBy ? ' par <b>' + esc(t.updatedBy) + '</b>' : '')
        + ' depuis son ouverture. L\'enregistrement sera refusé pour ne pas écraser ses changements.</div></div>';
    }
    el.innerHTML = h;
  }

  function _setField(f, v) { if (!_draft) return; _draft[f] = v; _touch(); }
  function _setCol(i, f, v) {
    if (!_draft || !_draft.columns[i]) return;
    _draft.columns[i][f] = v; _touch();
    if (f === 'color') _repaintEditor();
  }
  function _setDay(dayId) { _edDay = dayId; _repaintEditor(); }
  function _toggleCell(dayId, key, on) { _draft.days[dayId][key].active = !!on; _touch(); _repaintEditor(); }
  function _setMission(dayId, key, i, f, v) {
    const m = _draft.days[dayId][key].missions[i]; if (!m) return;
    if (f === 'category' && !v) delete m.category; else m[f] = v;
    _touch();
  }
  function _addMission(dayId, key) {
    const k = dayId + '__' + key;
    const inp = document.getElementById('wt-add-' + k);
    const text = inp ? inp.value.trim() : '';
    if (!text) { if (inp) inp.focus(); return; }
    const cell = _draft.days[dayId][key];
    cell.missions.push({ id: MX.uuid(), text: text.slice(0, 200), order: cell.missions.length });
    if (!cell.active) cell.active = true; // ajouter une mission active le créneau ce jour-là
    _touch(); _repaintEditor('wt-add-' + k);
  }
  function _removeMission(dayId, key, i) { _draft.days[dayId][key].missions.splice(i, 1); _touch(); _repaintEditor(); }
  function _moveMission(dayId, key, i, dir) {
    const l = _draft.days[dayId][key].missions, j = i + dir;
    if (j < 0 || j >= l.length) return;
    const t = l[i]; l[i] = l[j]; l[j] = t; _touch(); _repaintEditor();
  }
  function _removeColumn(i) {
    const c = _draft.columns[i]; if (!c) return;
    const n = _days().reduce((a, d) => a + ((_draft.days[d.id][c.key] || {}).missions || []).length, 0);
    const run = () => {
      _draft.columns.splice(i, 1);
      _days().forEach(d => { delete _draft.days[d.id][c.key]; });
      _touch(); _repaintEditor();
    };
    if (!n) return run();
    MX.showModal('Retirer le créneau « ' + c.name + ' » ?', 'Ses ' + n + ' mission' + (n > 1 ? 's' : '') + ' (tous jours confondus) seront retirées de cette semaine type. Les semaines déjà préparées ne sont pas modifiées.',
      [{ label: 'Retirer', cls: 'confirm', fn: run }, { label: 'Annuler', cls: 'cancel' }]);
  }
  function _addColumn() {
    const sel = document.getElementById('wt-addcol-sel'); if (!sel) return;
    const st = _shiftTpls().find(t => t.id === sel.value); if (!st) return;
    try { _draft = Object.assign({ id: _draft.id, version: _draft.version }, MX.DB.addWeekTemplateColumn(_draft, st)); _touch(); _repaintEditor(); }
    catch (e) { _edError = e.message; _repaintEditor(); }
  }
  function _refreshColumn(i) {
    const c = _draft.columns[i]; if (!c) return;
    const st = _shiftTpls().find(t => t.id === c.sourceShiftTemplateId); if (!st) return;
    try { _draft = Object.assign({ id: _draft.id, version: _draft.version }, MX.DB.refreshWeekTemplateColumn(_draft, c.key, st)); _touch(); _repaintEditor(); }
    catch (e) { _edError = e.message; _repaintEditor(); }
  }
  // Copie d'un jour vers d'autres jours : activations + missions (nouvelles
  // identités — aucune mission partagée entre deux jours).
  function _openCopyDay() {
    const src = _days().find(d => d.id === _edDay);
    const boxes = _days().filter(d => d.id !== _edDay).map(d =>
      '<label class="wt-copy-opt"><input type="checkbox" value="' + d.id + '" class="wt-copy-cb"> ' + esc(d.l) + '</label>').join('');
    MX.showModal({
      title: 'Copier ' + src.l + ' vers…',
      sub: 'Les créneaux actifs et les missions de ' + src.l + ' remplaceront ceux des jours choisis (dans cette semaine type uniquement).',
      body: '<div class="wt-copy-list">' + boxes + '</div>',
      actions: [
        { label: '<i class="fas fa-clone"></i> Copier', cls: 'confirm', fn: () => {
          const targets = Array.from(document.querySelectorAll('.wt-copy-cb:checked')).map(x => x.value);
          _copyDay(_edDay, targets);
        } },
        { label: 'Annuler', cls: 'cancel' },
      ],
    });
  }
  function _copyDay(fromDay, targets) {
    if (!targets || !targets.length) return;
    targets.forEach(td => {
      _draft.columns.forEach(c => {
        const s = _draft.days[fromDay][c.key];
        _draft.days[td][c.key] = { active: !!s.active, missions: s.missions.map((m, i) => {
          const o = { id: MX.uuid(), text: m.text, order: i }; if (m.category) o.category = m.category; return o;
        }) };
      });
    });
    _touch(); _repaintEditor();
    MX.toast('Copié vers ' + targets.length + ' jour' + (targets.length > 1 ? 's' : ''));
  }
  function _repaintEditor(focusId) {
    const mc = document.getElementById('main-content');
    const st = mc ? mc.scrollTop : 0;
    _paint();
    _paintRemoteBanner();
    if (mc) mc.scrollTop = st;
    if (focusId) { const f = document.getElementById(focusId); if (f) f.focus(); }
  }

  async function save() {
    if (!_can()) return _deny();
    if (!_draft || _saving) return;
    _edError = '';
    let clean;
    try { clean = MX.DB.normalizeWeekTemplate(_draft); }
    catch (e) { _edError = e.message; _repaintEditor(); _scrollTop(); return; }
    _saving = true; _repaintEditor();
    try {
      if (!_draft.id) {
        await MX.DB.addWeekTemplate(clean, _actor());
        MX.toast('Semaine type créée');
      } else {
        await MX.DB.updateWeekTemplate(_draft.id, Object.assign({}, clean, { version: _draft.version }), _actor());
        MX.toast('Semaine type enregistrée');
      }
      _saving = false; _dirty = false; _draft = null; _view = 'list'; _paint(); _scrollTop();
    } catch (e) {
      _saving = false;
      if (e && e.code === 'version-conflict') _conflict = e.message;
      else _edError = (e && e.message) || 'Enregistrement impossible.';
      _repaintEditor(); _scrollTop();
    }
  }
  function _reloadDraft() { if (_draft && _draft.id) { const id = _draft.id; _draft = null; editTemplate(id); } }
  async function _saveAsCopy() {
    if (!_can()) return _deny();
    let clean;
    try { clean = MX.DB.normalizeWeekTemplate(Object.assign({}, _draft, { name: ((_draft.name || 'Semaine type') + ' (copie)').slice(0, 80) })); }
    catch (e) { _edError = e.message; _repaintEditor(); return; }
    try {
      await MX.DB.addWeekTemplate(clean, _actor());
      MX.toast('Enregistrée comme nouvelle semaine type');
      _dirty = false; _draft = null; _conflict = null; _view = 'list'; _paint(); _scrollTop();
    } catch (e) { _edError = e.message; _repaintEditor(); }
  }
  function cancelEdit() { confirmLeave(() => { _draft = null; _view = 'list'; _paint(); _scrollTop(); }); }
  // Garde-fou modifications non enregistrées (aussi appelé au changement d'onglet).
  function confirmLeave(proceed) {
    if (_view !== 'edit' || !_dirty) { proceed(); return true; }
    MX.showModal('Abandonner les modifications ?', 'Les changements non enregistrés de cette semaine type seront perdus.',
      [{ label: 'Abandonner', cls: 'confirm', fn: () => { _dirty = false; _draft = null; _view = 'list'; proceed(); } }, { label: 'Continuer l\'édition', cls: 'cancel' }]);
    return false;
  }

  // ── Application (aperçu + confirmation explicite) ───────────────────────
  function openApply(tplId, weekKey) {
    if (!_can()) return _deny();
    const nowWk = MX.weekKeyOf(new Date());
    const wk = (weekKey && weekKey >= nowWk) ? weekKey : nowWk;
    const t = tplId ? _byId(tplId) : null;
    _ap = { tplId: t && _status(t) === 'active' ? t.id : null, weekKey: wk, loading: false, error: '', wkDoc: null, preview: null, tplVersion: null, confirmed: false, result: null, applying: false, includeToday: false, verify: null };
    _view = 'apply';
    _paint(); _scrollTop();
    if (_ap.tplId) _loadPreview();
  }
  function _chooseTpl(id) { if (!_ap) return; _ap.tplId = id; _ap.result = null; _loadPreview(); }
  function _shiftWeek(delta) {
    if (!_ap) return;
    const mon = MX.mondayOfWeekKey(_ap.weekKey); mon.setDate(mon.getDate() + 7 * delta);
    const wk = MX.weekKeyOf(mon);
    if (wk < MX.weekKeyOf(new Date())) return;
    _ap.weekKey = wk; _ap.result = null; _ap.preview = null;
    if (_ap.tplId) _loadPreview(); else _paint();
  }
  async function _loadPreview() {
    if (!_ap || !_ap.tplId) return;
    const t = _byId(_ap.tplId);
    _ap.loading = true; _ap.error = ''; _ap.confirmed = false; _ap.preview = null; _paint();
    try {
      if (!t) throw new Error('Semaine type introuvable.');
      const tpl = MX.DB.normalizeWeekTemplate(_clone(t));
      const wkDoc = await MX.DB.getWeekSlots(_ap.weekKey);
      _ap.wkDoc = wkDoc;
      _ap.preview = MX.DB.previewWeekTemplateApplication(wkDoc, tpl, _ap.weekKey, { skipToday: !_ap.includeToday });
      _ap.tplVersion = typeof t.version === 'number' ? t.version : 0;
      _ap.tplName = t.name;
      _ap.drift = MX.DB.diffWeekTemplateColumns(t, _shiftTpls()).filter(x => x.status !== 'ok');
    } catch (e) { _ap.error = (e && e.message) || 'Aperçu impossible.'; }
    _ap.loading = false;
    if (_view === 'apply') _paint();
  }

  function _renderApply() {
    const a = _ap;
    const usable = _list.filter(t => _status(t) === 'active');
    const nowWk = MX.weekKeyOf(new Date());
    let h = '<div class="wt-wrap wt-ap">';
    h += '<div class="wt-ed-top"><button type="button" class="wt-btn wt-btn--ghost" onclick="MX.Pages.WeekTpl.closeApply()"><i class="fas fa-arrow-left"></i> Retour</button>'
      + '<div class="wt-ttl">Appliquer une semaine type</div></div>';
    h += '<div class="wt-mode"><i class="fas fa-shield-halved"></i><div><b>Mode « Compléter »</b> : seuls les créneaux absents sont ajoutés. Aucun créneau existant n\'est remplacé ni supprimé ; '
      + 'les techniciens affectés, les coches, notes, photos et transferts sont conservés. Les jours passés ne sont jamais modifiés.</div></div>';

    // 1. Semaine type
    h += '<section class="wt-sec"><div class="wt-sec-ttl">1. Semaine type</div>';
    if (!usable.length) h += '<div class="wt-empty wt-empty--sm">Aucune semaine type active.</div>';
    h += '<div class="wt-pick">';
    usable.forEach(t => {
      const s = _cellStats(t);
      h += '<button type="button" class="wt-pick-opt' + (a.tplId === t.id ? ' is-sel' : '') + '" data-tpl="' + esc(t.id) + '" onclick="MX.Pages.WeekTpl._chooseTpl(\'' + esc(t.id) + '\')">'
        + '<i class="fas ' + (a.tplId === t.id ? 'fa-circle-dot' : 'fa-circle') + '"></i><span><b>' + esc(t.name) + '</b><small>' + s.active + ' créneaux actifs · ' + s.missions + ' missions</small></span></button>';
    });
    h += '</div></section>';

    // 2. Semaine cible
    h += '<section class="wt-sec"><div class="wt-sec-ttl">2. Semaine de planning</div>'
      + '<div class="wt-weeknav"><button type="button" class="wt-icon-btn" aria-label="Semaine précédente" ' + (a.weekKey <= nowWk ? 'disabled' : '') + ' onclick="MX.Pages.WeekTpl._shiftWeek(-1)"><i class="fas fa-chevron-left"></i></button>'
      + '<div class="wt-weeknav-lbl" id="wt-ap-week">' + esc(MX.weekLabelOf(a.weekKey)) + (a.weekKey === nowWk ? ' <span class="wt-pill is-active">En cours</span>' : '') + '</div>'
      + '<button type="button" class="wt-icon-btn" aria-label="Semaine suivante" onclick="MX.Pages.WeekTpl._shiftWeek(1)"><i class="fas fa-chevron-right"></i></button></div>'
      + (a.weekKey === nowWk
        ? '<label class="wt-check wt-check--sm"><input type="checkbox" id="wt-ap-today" ' + (a.includeToday ? 'checked' : '') + ' onchange="MX.Pages.WeekTpl._setIncludeToday(this.checked)"> Inclure aujourd\'hui (créneaux non terminés)</label>'
          + '<div class="wt-confirm-note">Par défaut, la journée en cours n\'est pas modifiée : les techniciens y cochent leurs missions en direct, parfois hors ligne.</div>'
        : '')
      + '</section>';

    // 3. Aperçu
    h += '<section class="wt-sec"><div class="wt-sec-ttl">3. Aperçu</div><div id="wt-ap-stale"></div>';
    if (!a.tplId) h += '<div class="wt-empty wt-empty--sm">Choisissez une semaine type.</div>';
    else if (a.loading) h += '<div class="wt-empty wt-empty--sm"><i class="fas fa-spinner fa-spin"></i> Calcul de l\'aperçu…</div>';
    else if (a.error) h += '<div class="wt-alert is-error"><i class="fas fa-circle-exclamation"></i><div>' + esc(a.error) + '</div></div>';
    else if (a.result) h += _renderResult(a.result);
    else if (a.preview) h += _renderPreview(a.preview, a.wkDoc);
    h += '</section>';
    h += '</div>';
    return h;
  }

  function _renderPreview(p, wkDoc) {
    const days = (wkDoc && wkDoc.days) || {};
    const addItems = p.items.filter(i => i.action === 'add');
    const missions = addItems.reduce((s, i) => s + (i.missionsCount || 0), 0);
    const prot = p.items.filter(i => i.action === 'skip' && ['started', 'completed', 'customized', 'has-activity', 'activity-unknown'].indexOf(i.reason) !== -1).length;
    const kept = _days().reduce((s, d) => s + (days[d.id] || []).length, 0);
    let h = '';
    if (_ap.drift && _ap.drift.length) {
      h += '<div class="wt-warn"><i class="fas fa-circle-info"></i> Les horaires/couleurs utilisés sont ceux figés dans la semaine type (' + _ap.drift.length + ' créneau' + (_ap.drift.length > 1 ? 'x diffèrent' : ' diffère') + ' du modèle de créneau actuel).</div>';
    }
    h += '<div class="wt-sum">'
      + '<div class="wt-sum-k is-add"><b>' + addItems.length + '</b><span>créneau' + (addItems.length > 1 ? 'x' : '') + ' à créer</span></div>'
      + '<div class="wt-sum-k"><b>' + missions + '</b><span>missions ajoutées</span></div>'
      + '<div class="wt-sum-k is-keep"><b>' + kept + '</b><span>créneau' + (kept > 1 ? 'x' : '') + ' existant' + (kept > 1 ? 's' : '') + ' conservé' + (kept > 1 ? 's' : '') + '</span></div>'
      + '<div class="wt-sum-k is-prot"><b>' + prot + '</b><span>protégé' + (prot > 1 ? 's' : '') + ' (commencés, terminés…)</span></div>'
      + '</div>';
    h += '<div class="wt-pv">';
    _days().forEach(d => {
      const its = p.items.filter(i => i.dayId === d.id);
      const existing = days[d.id] || [];
      const dateStr = MX.dateForWeekDay(_ap.weekKey, d.id);
      if (!its.length && !existing.length) {
        h += '<div class="wt-pv-day is-empty"><div class="wt-pv-day-hd"><span>' + esc(d.l) + ' ' + esc(_fmtDate(dateStr)) + '</span>' + (d.we ? '<span class="wt-tag">Week-end</span>' : '') + '<span class="wt-pv-none">Rien à faire</span></div></div>';
        return;
      }
      h += '<div class="wt-pv-day" data-day="' + d.id + '"><div class="wt-pv-day-hd"><span>' + esc(d.l) + ' ' + esc(_fmtDate(dateStr)) + '</span>' + (d.we ? '<span class="wt-tag">Week-end</span>' : '') + '</div>';
      its.forEach(it => {
        const col = (_byId(_ap.tplId) || { columns: [] }).columns.find(c => c.key === it.columnKey) || {};
        const isAdd = it.action === 'add';
        const lbl = isAdd ? 'Sera créé' : (SKIP_LABELS[it.reason] || 'Ignoré');
        const cls = isAdd ? 'is-add' : (['started', 'completed', 'customized', 'has-activity', 'activity-unknown'].indexOf(it.reason) !== -1 ? 'is-prot' : 'is-skip');
        const ex = it.existingInstanceId ? existing.find(i => i.id === it.existingInstanceId) : null;
        h += '<div class="wt-pv-row ' + cls + '" data-action="' + it.action + '" data-reason="' + esc(it.reason) + '" style="--wt-col:' + _safeColor(col.color) + '">'
          + '<span class="wt-pv-name">' + (col.icon ? esc(col.icon) + ' ' : '') + esc(it.columnName) + '</span>'
          + '<span class="wt-pv-meta">' + (isAdd ? it.missionsCount + ' mission' + (it.missionsCount > 1 ? 's' : '') + ' · non attribué' : (ex ? _instMeta(ex) : '')) + '</span>'
          + '<span class="wt-pv-badge">' + esc(lbl) + '</span></div>';
      });
      const touched = new Set(its.map(i => i.existingInstanceId).filter(Boolean));
      existing.filter(i => !touched.has(i.id)).forEach(i => {
        h += '<div class="wt-pv-row is-keep" data-action="keep" style="--wt-col:' + _safeColor(i.color) + '">'
          + '<span class="wt-pv-name">' + (i.icon ? esc(i.icon) + ' ' : '') + esc(i.name || 'Créneau') + '</span>'
          + '<span class="wt-pv-meta">' + _instMeta(i) + '</span><span class="wt-pv-badge">Existant — conservé</span></div>';
      });
      h += '</div>';
    });
    h += '</div>';
    if (!addItems.length) {
      h += '<div class="wt-alert is-warn"><i class="fas fa-circle-info"></i><div>Aucun créneau à créer pour cette semaine : tout est déjà présent, protégé ou passé.</div></div>';
    } else {
      h += '<div class="wt-confirm">'
        + '<label class="wt-check"><input type="checkbox" id="wt-ap-ok" ' + (_ap.confirmed ? 'checked' : '') + ' onchange="MX.Pages.WeekTpl._setConfirmed(this.checked)"> J\'ai vérifié l\'aperçu : ajouter ' + addItems.length + ' créneau' + (addItems.length > 1 ? 'x' : '') + ' à cette semaine.</label>'
        + '<button type="button" class="wt-btn wt-btn--primary" id="wt-ap-go" ' + (_ap.confirmed && !_ap.applying ? '' : 'disabled') + ' onclick="MX.Pages.WeekTpl._apply()"><i class="fas fa-' + (_ap.applying ? 'spinner fa-spin' : 'wand-magic-sparkles') + '"></i> Appliquer à la semaine</button>'
        + '<div class="wt-confirm-note">L\'aperçu est recalculé au moment de l\'application : un créneau commencé entre-temps reste protégé.</div>'
        + '</div>';
    }
    return h;
  }
  function _instMeta(i) {
    const tasks = i.tasks || [];
    const done = tasks.filter(t => t.done).length;
    return esc(i.userName || 'Non attribué') + ' · ' + done + '/' + tasks.length;
  }
  function _renderResult(r) {
    let h = '<div class="wt-alert is-ok"><i class="fas fa-circle-check"></i><div><b>Semaine type appliquée.</b> '
      + r.counts.add + ' créneau' + (r.counts.add > 1 ? 'x' : '') + ' ajouté' + (r.counts.add > 1 ? 's' : '') + ', '
      + r.counts.skip + ' ignoré' + (r.counts.skip > 1 ? 's' : '') + ' ou protégé' + (r.counts.skip > 1 ? 's' : '') + '. Les nouveaux créneaux sont à attribuer dans le planning.</div></div>';
    const v = _ap && _ap.verify;
    if (v) {
      if (v.status === 'pending') h += '<div class="wt-alert" id="wt-ap-verify"><i class="fas fa-spinner fa-spin"></i><div>Vérification que les créneaux ajoutés sont bien présents…</div></div>';
      else if (v.status === 'ok') h += '<div class="wt-alert is-ok" id="wt-ap-verify"><i class="fas fa-shield-halved"></i><div>Vérification : tous les créneaux ajoutés sont bien présents.</div></div>';
      else if (v.status === 'repaired') h += '<div class="wt-alert is-warn" id="wt-ap-verify"><i class="fas fa-rotate"></i><div>Vérification : ' + v.count + ' créneau' + (v.count > 1 ? 'x avaient été effacés' : ' avait été effacé') + ' par une modification simultanée de la semaine ; ' + (v.count > 1 ? 'ils ont été ré-ajoutés' : 'il a été ré-ajouté') + ' (mode « Compléter », sans toucher au reste).</div></div>';
      else h += '<div class="wt-alert is-error" id="wt-ap-verify"><i class="fas fa-triangle-exclamation"></i><div>Vérification : ' + v.count + ' créneau' + (v.count > 1 ? 'x ajoutés sont' : ' ajouté est') + ' absent' + (v.count > 1 ? 's' : '') + ' après une modification simultanée' + (v.message ? ' (' + esc(v.message) + ')' : '') + '. Relancez l\'application de la semaine type : seuls les créneaux manquants seront ajoutés.</div></div>';
    }
    h += '<div class="wt-alert-actions"><button type="button" class="wt-btn wt-btn--primary" onclick="MX.Pages.WeekTpl._goToWeek()"><i class="fas fa-user-clock"></i> Voir et attribuer dans le planning</button>'
      + '<button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl.closeApply()">Terminer</button></div>';
    return h;
  }
  function _setConfirmed(v) {
    if (!_ap) return; _ap.confirmed = !!v;
    const b = document.getElementById('wt-ap-go'); if (b) b.disabled = !_ap.confirmed;
  }
  function _paintApplyStale() {
    const el = document.getElementById('wt-ap-stale');
    if (!el || !_ap || !_ap.tplId || !_ap.preview || _ap.result) return;
    const t = _byId(_ap.tplId);
    let msg = '';
    if (!t || _status(t) !== 'active') msg = 'Cette semaine type n\'est plus active : application impossible.';
    else if ((t.version || 0) !== _ap.tplVersion) msg = 'La semaine type a été modifiée' + (t.updatedBy ? ' par ' + esc(t.updatedBy) : '') + ' depuis l\'aperçu.';
    if (msg) {
      el.innerHTML = '<div class="wt-alert is-warn"><i class="fas fa-rotate"></i><div>' + msg + ' <button type="button" class="wt-link" onclick="MX.Pages.WeekTpl._loadPreview()">Recalculer l\'aperçu</button></div></div>';
      _ap.confirmed = false;
      const b = document.getElementById('wt-ap-go'); if (b) b.disabled = true;
      const cb = document.getElementById('wt-ap-ok'); if (cb) { cb.checked = false; cb.disabled = true; }
    }
  }
  async function _apply() {
    if (!_can()) return _deny();
    if (!_ap || !_ap.tplId || !_ap.preview || !_ap.confirmed || _ap.applying) return;
    _ap.applying = true; _paint();
    try {
      const opts = { expectedVersion: _ap.tplVersion, skipToday: !_ap.includeToday };
      const r = await MX.DB.applyWeekTemplateToWeek(_ap.weekKey, MX.weekLabelOf(_ap.weekKey), _ap.tplId, opts, _actor());
      _ap.result = r;
      MX.toast(r.written ? 'Semaine type appliquée' : 'Aucun créneau ajouté');
      if (r.written) _verifyApplied(_ap, r, opts);
    } catch (e) {
      _ap.error = (e && e.code === 'version-conflict')
        ? e.message + ' Aucune modification n\'a été faite.'
        : ((e && e.message) || 'Application impossible.') + ' Aucune modification n\'a été faite.';
      _ap.preview = null;
    }
    _ap.applying = false;
    if (_view === 'apply') _paint();
  }
  // ── Vérification après application (concurrence) ───────────────────────
  // La transaction d'application ne perd jamais les écritures des autres. En
  // revanche, les écritures EXISTANTES de week_slots (cocher, affecter,
  // déplacer…) relisent puis réécrivent la liste d'un jour sans transaction :
  // si l'une d'elles a lu la semaine AVANT l'application et écrit APRÈS, elle
  // efface les créneaux tout juste ajoutés ce jour-là. Après un court délai,
  // on relit donc la semaine et, s'il manque un créneau ajouté, on relance
  // l'application — en mode « Compléter » elle est idempotente : seuls les
  // créneaux absents sont recréés, rien d'existant n'est touché. 2 tentatives.
  const VERIFY_DELAY_MS = 1500;
  function _missingAfterApply(wkDoc, items) {
    const days = (wkDoc && wkDoc.days) || {};
    return items.filter(it => !(days[it.dayId] || []).some(i => i.templateId === it.sourceShiftTemplateId));
  }
  async function _verifyApplied(ap, r, opts) {
    const added = (r.items || []).filter(it => it.action === 'add');
    if (!added.length) return;
    ap.verify = { status: 'pending' };
    let repaired = 0;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        await new Promise(res => setTimeout(res, VERIFY_DELAY_MS));
        const missing = _missingAfterApply(await MX.DB.getWeekSlots(ap.weekKey), added);
        if (!missing.length) { ap.verify = repaired ? { status: 'repaired', count: repaired } : { status: 'ok' }; break; }
        if (attempt === 2) { ap.verify = { status: 'failed', count: missing.length }; break; }
        const again = await MX.DB.applyWeekTemplateToWeek(ap.weekKey, MX.weekLabelOf(ap.weekKey), ap.tplId, opts, _actor());
        repaired += (again.items || []).filter(it => it.action === 'add').length;
      }
    } catch (e) {
      const missing = _missingAfterApply(await MX.DB.getWeekSlots(ap.weekKey).catch(() => null), added);
      ap.verify = missing.length ? { status: 'failed', count: missing.length, message: (e && e.message) || '' } : { status: 'ok' };
    }
    if (_ap === ap && _view === 'apply') _paint();
  }
  function _setIncludeToday(v) { if (!_ap) return; _ap.includeToday = !!v; _ap.result = null; _loadPreview(); }

  function _goToWeek() {
    const wk = _ap && _ap.weekKey;
    _ap = null; _view = 'list';
    if (wk && MX.Pages.GestSemaine && MX.Pages.GestSemaine._openWeek) MX.Pages.GestSemaine._openWeek(wk);
  }
  function closeApply() { _ap = null; _view = 'list'; _paint(); _scrollTop(); }

  window.MX = window.MX || {};
  window.MX.Pages = window.MX.Pages || {};
  window.MX.Pages.WeekTpl = {
    html, refresh, confirmLeave,
    newTemplate, editTemplate, save, cancelEdit, duplicate, setActive, archive,
    openApply, closeApply, viewTemplate, closeDetail,
    isEditing: () => _view === 'edit',
    // État de l'écouteur (tests et diagnostic) : aucune donnée des modèles.
    _state: () => ({ listening: !!_unsub, loaded: _loaded, count: _list.length, view: _view }),
    _setFilter, _setField, _setCol, _setDay, _toggleCell, _setMission, _addMission, _removeMission, _moveMission, _openCat, _closeCat,
    _removeColumn, _addColumn, _refreshColumn, _openCopyDay, _copyDay, _reloadDraft, _saveAsCopy,
    _chooseTpl, _shiftWeek, _loadPreview, _setConfirmed, _apply, _goToWeek, _setIncludeToday,
  };
})();
