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
    'missing-missions': 'Sera complété',
    'holiday': 'Jour férié — Soir week/JFL uniquement',
    'legacy-not-completed': 'Préparé avant la V2 — non complété',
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
  function _isV2(t) { return !!(MX.DB.isWeekTemplateV2 && MX.DB.isWeekTemplateV2(t)); }
  function _cellStats(tpl) {
    let cells = 0, active = 0, missions = 0;
    if (_isV2(tpl)) {
      // V2 : postes standards du lundi au vendredi + Soir week/JFL (liste commune
      // comptée UNE fois) les samedis et dimanches.
      (_days() || []).forEach(d => (tpl.columns || []).forEach(c => {
        const cell = (tpl.days && tpl.days[d.id] && tpl.days[d.id][c.key]) || {};
        const weekend = d.we === true;
        if (c.role === 'custom') {
          // Horaire personnalisé : jours choisis, week-end compris ; archivé : ignoré.
          if (c.archived || !cell.active) return;
          cells++; active++; missions += (cell.missions || []).length;
          return;
        }
        if (c.role === 'jfl' ? !weekend : weekend) return;
        cells++;
        if (cell.active) { active++; if (c.role !== 'jfl') missions += (cell.missions || []).length; }
      }));
      const jfl = (tpl.columns || []).find(c => c.role === 'jfl');
      missions += ((jfl && jfl.missions) || []).length;
      return { cells, active, missions };
    }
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
    _v2Gen++;
    Object.keys(_v2Stores).forEach(k => { delete _v2Stores[k]; });
    Object.assign(_v2, { id: null, pending: {}, error: '', editing: null, adding: null, drag: null, stale: false });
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
    if (_view === 'edit2' && _v2.id) return _renderEditor2();
    if (_view === 'apply' && _ap) return _renderApply();
    if (_view === 'detail' && _detailId) return _renderDetail();
    return _renderList();
  }
  function _paint() { const r = _root(); if (r) r.innerHTML = html(); }
  function refresh() {
    const r = _root();
    if (!r) return;
    if (_view === 'edit') { _paintRemoteBanner(); return; }
    // Éditeur V2 : mise à jour en direct (autre responsable), SAUF pendant une
    // saisie — elle est reportée à la fin de la saisie (texte et focus préservés).
    if (_view === 'edit2') { if (_v2Busy()) { _v2.stale = true; return; } _repaint2(); return; }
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
    // V2 : noms/couleurs/horaires PROPRES à la semaine type (écart voulu avec les
    // modèles de créneaux) — pas d'avertissement d'écart.
    const drift = _isV2(t) ? [] : MX.DB.diffWeekTemplateColumns(t, _shiftTpls()).filter(d => d.status !== 'ok');
    const pill = st === 'archived' ? '<span class="wt-pill is-archived">Archivée</span>'
      : st === 'inactive' ? '<span class="wt-pill is-inactive">Désactivée</span>'
      : '<span class="wt-pill is-active">Active</span>';
    const id = esc(t.id);
    let h = '<article class="wt-card is-' + st + '" data-tpl="' + id + '"' + (_isV2(t) ? ' data-v2="1"' : '') + '>';
    h += '<div class="wt-card-hd"><div class="wt-card-name">' + esc(t.name || 'Sans nom') + '</div>' + (_isV2(t) ? '<span class="wt-pill wt-pill--v2" title="Semaine type par jour et par poste">V2</span>' : '') + pill + '</div>';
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
    if (_isV2(t)) {
      // V2 : même grille que l'éditeur, en lecture seule.
      let clean;
      try { clean = MX.DB.normalizeWeekTemplate(_clone(t)); } catch (e) { return h + '<div class="wt-alert is-error"><i class="fas fa-circle-exclamation"></i><div>' + esc(e.message) + '</div></div></div>'; }
      return h + _renderGrid2(clean, true) + '</div>';
    }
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
    // UN SEUL MODÈLE ACTIF : activer un modèle alors que d'autres sont actifs
    // demande une confirmation claire ; les autres sont DÉSACTIVÉS (jamais
    // archivés ni supprimés, réactivables à tout moment).
    if (active) {
      const others = _list.filter(x => x.id !== id && x.archived !== true && x.active !== false);
      if (others.length) {
        const exp = {}; [t].concat(others).forEach(x => { exp[x.id] = typeof x.version === 'number' ? x.version : 0; });
        MX.showModal('Changer de semaine type active ?',
          'Une seule semaine type peut être active. Activer « ' + (t.name || '') + ' » désactivera : ' + others.map(x => '« ' + (x.name || 'Sans nom') + ' »').join(', ')
          + '. Rien n\'est supprimé : les modèles désactivés restent consultables et réactivables. Les semaines déjà préparées ne sont pas modifiées.',
          [{ label: '<i class="fas fa-toggle-on"></i> Activer', cls: 'confirm', fn: async () => {
            try {
              const r = await MX.DB.activateWeekTemplateExclusive(id, _actor(), exp);
              MX.toast('Semaine type activée' + (r.deactivated.length ? ' — ' + r.deactivated.length + ' autre' + (r.deactivated.length > 1 ? 's' : '') + ' désactivée' + (r.deactivated.length > 1 ? 's' : '') : ''));
            } catch (e) { _showError(e); }
          } }, { label: 'Annuler', cls: 'cancel' }]);
        return;
      }
    }
    try {
      await MX.DB.setWeekTemplateActive(id, !!active, t.version, _actor());
      MX.toast(active ? 'Semaine type activée' : 'Semaine type désactivée');
    } catch (e) { _showError(e); }
  }
  // UN SEUL MODÈLE ACTIF (audit) : autres modèles actifs non archivés.
  function _othersActive(id) { return _list.filter(x => x.id !== id && x.archived !== true && x.active !== false); }
  function archive(id, archived) {
    if (!_can()) return _deny();
    const t = _byId(id); if (!t) return;
    const run = async () => {
      try {
        const v = await MX.DB.archiveWeekTemplate(id, !!archived, t.version, _actor(), { deactivate: true });
        if (!archived && t.active !== false && _othersActive(id).length) {
          await MX.DB.setWeekTemplateActive(id, false, v, _actor());
          MX.toast('Semaine type réactivée (désactivée : une seule semaine type peut être active)');
        } else {
          MX.toast(archived ? 'Semaine type archivée' : 'Semaine type réactivée');
        }
      } catch (e) { _showError(e); }
    };
    if (!archived) return run();
    MX.showModal('Archiver « ' + (t.name || '') + ' » ?',
      'Elle ne pourra plus être modifiée ni appliquée, mais restera consultable, duplicable et réactivable. Les semaines déjà préparées ne sont pas modifiées.',
      [{ label: '<i class="fas fa-box-archive"></i> Archiver', cls: 'confirm', fn: run }, { label: 'Annuler', cls: 'cancel' }]);
  }
  async function duplicate(id) {
    if (!_can()) return _deny();
    try {
      const inactive = _list.some(x => x.archived !== true && x.active !== false);
      await MX.DB.duplicateWeekTemplate(id, _actor(), { inactive });
      MX.toast(inactive ? 'Copie créée (désactivée : une seule semaine type peut être active)' : 'Copie créée');
    }
    catch (e) { _showError(e); }
  }
  function _showError(e) {
    const msg = (e && e.message) || 'Erreur inattendue';
    MX.showModal('Action impossible', msg, [{ label: 'Fermer', cls: 'cancel' }]);
  }

  // ── Éditeur ──────────────────────────────────────────────────────────────
  function newTemplate() {
    if (!_can()) return _deny();
    // Une semaine type V2 existe : la nouvelle reprend SES postes (aucun modèle
    // de créneau créé ni modifié), sans missions.
    const ref = _v2Reference();
    if (ref) return _newTemplateV2(ref);
    const cols = MX.DB.buildWeekTemplateColumns(_shiftTpls());
    _draft = { id: null, version: 0, name: '', description: '', active: true, columns: cols, days: MX.DB.emptyWeekTemplateDays(cols) };
    _openEditor();
  }
  function editTemplate(id) {
    if (!_can()) return _deny();
    const t = _byId(id); if (!t) return;
    if (t.archived === true) { MX.toast('Réactivez cette semaine type avant de la modifier', true); return; }
    if (_isV2(t)) return _openEditor2(id);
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
  function _hasUnsaved() {
    if (MX.state.currentPage !== 'gestion-semaine-tech') return false;
    return (_view === 'edit' && _dirty) || (_view === 'edit2' && _v2HasUnsaved());
  }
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
      // Fermeture de l'onglet du navigateur : un enregistrement V2 encore en
      // cours (même éditeur fermé) serait interrompu — avertissement natif.
      if (!_hasUnsaved() && !_v2AnySaving()) return;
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
      // UN SEUL MODÈLE ACTIF : si la case « active » demanderait un deuxième modèle
      // actif, l'enregistrement se fait SANS l'activer ; l'activation passe ensuite
      // par la confirmation habituelle (les autres seront désactivés).
      const editedId = _draft.id;
      const wasActive = editedId ? (_byId(editedId) || {}).active !== false : false;
      const wantsActive = clean.active !== false && !wasActive && _othersActive(editedId).length > 0;
      if (wantsActive) clean.active = false;
      let newId = editedId;
      if (!editedId) {
        newId = await MX.DB.addWeekTemplate(clean, _actor());
        MX.toast(wantsActive ? 'Semaine type créée (désactivée : une seule semaine type peut être active)' : 'Semaine type créée');
      } else {
        await MX.DB.updateWeekTemplate(editedId, Object.assign({}, clean, { version: _draft.version }), _actor());
        MX.toast('Semaine type enregistrée');
      }
      _saving = false; _dirty = false; _draft = null; _view = 'list'; _paint(); _scrollTop();
      if (wantsActive) setTimeout(() => { if (_byId(newId)) setActive(newId, true); }, 400);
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
    if (_view === 'edit2') {
      // V2 : tout est enregistré immédiatement. Un enregistrement EN COURS n'est
      // jamais annulé : il se termine en arrière-plan (R2). Seul un échec déjà
      // affiché mérite une confirmation (jamais d'abandon silencieux).
      if (!_v2HasErrors()) {
        const bg = _v2HasUnsaved();
        _closeEditor2(); proceed();
        if (bg) MX.toast('Enregistrement en cours : il se termine en arrière-plan. Vous serez prévenu en cas d\'échec.');
        return true;
      }
      MX.showModal('Quitter malgré tout ?', 'Une modification n\'a pas pu être enregistrée. Si vous quittez, elle sera abandonnée (non enregistrée). Les enregistrements encore en cours, eux, se poursuivent.',
        [{ label: 'Quitter', cls: 'confirm', fn: () => { _closeEditor2(); proceed(); } }, { label: 'Rester', cls: 'cancel' }]);
      return false;
    }
    if (_view !== 'edit' || !_dirty) { proceed(); return true; }
    MX.showModal('Abandonner les modifications ?', 'Les changements non enregistrés de cette semaine type seront perdus.',
      [{ label: 'Abandonner', cls: 'confirm', fn: () => { _dirty = false; _draft = null; _view = 'list'; proceed(); } }, { label: 'Continuer l\'édition', cls: 'cancel' }]);
    return false;
  }

  // ══ ÉDITEUR SEMAINE TYPE V2 — grille 7 jours, comme le Planning semaine ══
  // Chaque action (ajouter, modifier, supprimer, déplacer, réordonner, activer
  // un poste, régler un poste) est ENREGISTRÉE IMMÉDIATEMENT par
  // MX.DB.updateWeekTemplateMission (transaction qui relit la dernière version :
  // deux responsables sur deux postes différents ne perdent rien). Une action en
  // cours est affichée « Enregistrement… » ; un échec est affiché clairement
  // (bandeau rouge + « Réessayer ») et la modification n'est JAMAIS présentée
  // comme enregistrée. Le Planning semaine réel (gestion-semaine-tech.js) n'est
  // ni modifié ni appelé : seul son style visuel est repris.
  // Soir week/JFL : UNE liste commune, affichée sur la carte du samedi ET du
  // dimanche (et servie les jours fériés) — modifier l'une modifie l'autre.
  const _v2 = { id: null, pending: {}, error: '', editing: null, adding: null, drag: null, stale: false, seq: 0 };
  const ROLE_ORDER = ['matin', 'journee', 'soir'];

  function _v2Reference() {
    // Semaine type V2 de référence : active d'abord, puis la plus récente non archivée.
    const v2 = _list.filter(t => t.archived !== true && _isV2(t));
    return v2.find(t => t.active !== false) || v2[0] || null;
  }
  function _v2Tpl() {
    const raw = _byId(_v2.id);
    if (!raw) return null;
    try { return MX.DB.normalizeWeekTemplate(_clone(raw)); } catch (e) { return { __error: e.message }; }
  }
  // R2 — Les opérations en cours sont suivies PAR SEMAINE TYPE (_v2Stores), pas
  // par ouverture de l'éditeur : quitter l'éditeur n'annule ni n'efface un
  // enregistrement en cours ; il se termine en arrière-plan (succès silencieux,
  // échec RÉEL notifié et conservé pour « Réessayer » au retour dans l'éditeur).
  // _v2Gen invalide les réponses d'une session close (aucune fuite d'état).
  let _v2Gen = 0;
  const _v2Stores = {};
  function _v2StoreFor(id) { return id ? (_v2Stores[id] || (_v2Stores[id] = {})) : {}; }
  function _v2AnySaving() { return Object.keys(_v2Stores).some(id => Object.values(_v2Stores[id]).some(p => p.status === 'saving')); }
  function _v2ErrorText(store) {
    const e = Object.values(store || {}).find(p => p.status === 'error');
    return e ? 'Échec de l\'enregistrement : ' + (e.msg || 'Erreur inattendue.') + ' La modification n\'a PAS été enregistrée.' : '';
  }
  function _v2Refresh(store) {
    if (_view !== 'edit2' || _v2.pending !== store) return;   // éditeur fermé ou autre semaine type : rien à redessiner
    if (_v2Busy()) _v2.stale = true; else _repaint2();
  }
  function _v2FindM(t, id) {
    if (!t || t.__error || !id) return null;
    for (const c of (t.columns || [])) { const m = c.role === 'jfl' && (c.missions || []).find(x => x.id === id); if (m) return m; }
    for (const d of Object.keys(t.days || {})) for (const k of Object.keys(t.days[d] || {})) { const m = ((t.days[d][k] || {}).missions || []).find(x => x.id === id); if (m) return m; }
    return null;
  }
  // Libellé lisible d'une opération (liste des échecs).
  function _v2OpLabel(op) {
    const o = op || {};
    const m = o.missionId ? _v2FindM(_v2Tpl(), o.missionId) : null;
    const txt = o.text || (m && m.text) || '';
    const q = txt ? ' de « ' + txt + ' »' : ' d\'une tâche';
    switch (o.type) {
      case 'add': return 'Ajout' + q;
      case 'edit': return 'Modification' + q;
      case 'remove': return txt ? 'Suppression' + q : '';
      case 'move': return txt ? 'Déplacement' + q : '';
      case 'toggle': return 'Activation / désactivation d\'un poste';
      case 'meta': return 'Nom ou description de la semaine type';
      case 'column': return 'Réglage d\'un poste';
      case 'addColumn': return 'Création de l\'horaire « ' + (o.name || '') + ' »';
      case 'archiveColumn': return o.archived === false ? 'Réactivation d\'un horaire' : 'Archivage d\'un horaire';
      case 'deleteColumn': return 'Suppression d\'un horaire';
    }
    return '';
  }
  function _v2HasUnsaved() { return Object.values(_v2.pending).some(p => p.status === 'saving' || p.status === 'error'); }
  function _v2HasErrors() { return Object.values(_v2.pending).some(p => p.status === 'error'); }
  // Saisie ou glisser en cours : aucun redessin (il serait perdu / interromprait
  // le glisser) — reporté à la fin de l'action (_v2.stale).
  function _v2Busy() { return _v2InputActive() || !!_v2.drag; }
  function _v2InputActive() {
    const a = document.activeElement;
    return !!(a && a.closest && a.closest('#wt2-root') && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA'));
  }
  function _openEditor2(id) {
    // Retour dans l'éditeur : on retrouve les enregistrements encore en cours et
    // les échecs survenus après la fermeture (avec « Réessayer »).
    const store = _v2StoreFor(id);
    Object.assign(_v2, { id, pending: store, error: _v2ErrorText(store), editing: null, adding: null, drag: null, stale: false });
    _view = 'edit2';
    _paint(); _scrollTop();
  }
  function _closeEditor2() {
    // Échecs déjà affichés : abandonnés à la sortie (confirmé par l'utilisateur).
    // Enregistrements EN COURS : conservés, ils se terminent en arrière-plan.
    const id = _v2.id, store = _v2.pending;
    Object.keys(store).forEach(k => { if (store[k].status === 'error') delete store[k]; });
    if (id && _v2Stores[id] === store && !Object.keys(store).length) delete _v2Stores[id];
    Object.assign(_v2, { id: null, pending: {}, error: '', editing: null, adding: null, drag: null, stale: false });
    _view = 'list';
  }
  function closeEditor2() { confirmLeave(() => { _paint(); _scrollTop(); }); }
  function _repaint2(focusSel) {
    const mc = document.getElementById('main-content');
    const st = mc ? mc.scrollTop : 0;
    _v2.stale = false;
    _paint();
    if (mc) mc.scrollTop = st;
    if (focusSel) { const f = document.querySelector(focusSel); if (f) { f.focus(); if (f.select && f.value) f.select(); } }
  }
  function _v2Msg(e) {
    const code = (e && e.code) || '';
    if (code === 'unavailable' || /offline|network|réseau|fetch/i.test((e && e.message) || '')) return 'Connexion impossible avec le serveur.';
    if (code === 'permission-denied') return 'Action refusée : droits insuffisants ou session expirée.';
    return (e && e.message) || 'Erreur inattendue.';
  }

  // Exécute UNE opération et suit son état (key = identifiant de l'état affiché).
  // R2 : la semaine type, son suivi (store) et la session sont capturés au
  // lancement — la réponse est rangée au bon endroit même si l'éditeur a été
  // fermé, rouvert ou remplacé entre-temps (jamais de faux échec, jamais d'erreur JS).
  async function _v2Run(key, op) {
    if (!_can()) return _deny();
    const tplId = _v2.id, store = _v2.pending, gen = _v2Gen;
    if (!tplId) return false;
    const prev = store[key];
    const entry = { status: 'saving', op, retry: !!(prev && prev.status === 'error'), label: _v2OpLabel(op) || (prev && prev.label) || '' };
    store[key] = entry;
    _v2.error = _v2ErrorText(store);
    if (_view === 'edit2') _repaint2();   // affichage immédiat de « Enregistrement… » (comportement d'origine)
    let res = null, err = null;
    try { res = await MX.DB.updateWeekTemplateMission(tplId, op, _actor()); } catch (e) { err = e; }
    if (gen !== _v2Gen) return !err;   // session changée : rien à afficher pour le nouvel utilisateur
    if (!err) {
      entry.status = 'saved';
      // R3 : nouvel essai d'une opération qui avait en fait DÉJÀ abouti (réponse
      // perdue) — rien n'est écrit une seconde fois, et on le dit clairement.
      if (entry.retry && res && res.unchanged) { entry.already = true; MX.toast('Déjà enregistrée : la modification avait bien été prise en compte'); }
      // L'état « enregistré » disparaît peu après (la mise à jour en direct
      // affiche alors la donnée enregistrée).
      setTimeout(() => { if (gen === _v2Gen && store[key] === entry) { delete store[key]; _v2Refresh(store); } }, 1200);
    } else {
      entry.status = 'error'; entry.msg = _v2Msg(err);
      const visible = _view === 'edit2' && _v2.pending === store;
      if (!visible && store[key] === entry && !_v2Stores[tplId]) _v2Stores[tplId] = store; // conservé pour « Réessayer » au retour
      const t = _byId(tplId);
      MX.toast(visible ? 'Modification NON enregistrée' : 'Modification NON enregistrée' + (t && t.name ? ' (semaine type « ' + t.name + ' »)' : '') + ' — rouvrez la semaine type pour réessayer', true);
    }
    if (_v2.pending === store) _v2.error = _v2ErrorText(store);
    _v2Refresh(store);
    return !err;
  }
  // R3 : « Réessayer » ne relance QUE une opération en échec — un second clic
  // (opération déjà relancée, état « Enregistrement… ») est ignoré. L'opération
  // est rejouée telle quelle : ajout par identifiant (jamais en double),
  // suppression et déplacement idempotents (jamais exécutés deux fois).
  function _v2Retry(key) { const p = _v2.pending[key]; if (!p || p.status !== 'error') return; _v2Run(key, p.op); }
  function _v2Dismiss(key) { const p = _v2.pending[key]; if (!p || p.status !== 'error') return; delete _v2.pending[key]; _v2.error = _v2ErrorText(_v2.pending); _repaint2(); }

  // ── Rendu ──
  function _renderEditor2() {
    const t = _v2Tpl();
    if (!t) return '<div class="wt-wrap"><div class="wt-empty">' + (_loaded ? '<i class="fas fa-spinner fa-spin"></i> Chargement de la semaine type…' : 'Chargement…') + '</div><div class="wt-hd-actions"><button type="button" class="wt-btn" onclick="MX.Pages.WeekTpl.closeEditor2()"><i class="fas fa-arrow-left"></i> Retour</button></div></div>';
    if (t.__error) return '<div class="wt-wrap"><div class="wt-alert is-error"><i class="fas fa-circle-exclamation"></i><div>' + esc(t.__error) + '</div></div></div>';
    const raw = _byId(_v2.id);
    const st = _status(raw);
    const s = _cellStats(t);
    let h = '<div class="wt-wrap wt2" id="wt2-root" data-tpl="' + esc(_v2.id) + '">';
    h += '<div class="wt-ed-top"><button type="button" class="wt-btn wt-btn--ghost" onclick="MX.Pages.WeekTpl.closeEditor2()"><i class="fas fa-arrow-left"></i> Retour</button>'
      + '<div class="wt-ttl"><i class="fas fa-calendar-week"></i> Semaine type</div>'
      + '<span class="wt2-saved" id="wt2-state">' + (_v2HasUnsaved() ? '<i class="fas fa-spinner fa-spin"></i> Enregistrement…' : '<i class="fas fa-check"></i> Enregistrement automatique') + '</span></div>';
    if (_v2.error) {
      // R3 — échecs SANS ligne visible pour « Réessayer » (réglage, nom, ou tâche
      // qui n'apparaît plus : ex. suppression dont seule la réponse a été perdue) :
      // listés ici, chacun avec « Réessayer » / « Abandonner ».
      const orphans = Object.keys(_v2.pending).filter(k => {
        const p = _v2.pending[k];
        if (p.status !== 'error') return false;
        const o = p.op || {};
        if (o.type === 'add') return !!_v2FindM(t, o.missionId);          // la ligne « Non enregistrée » n'est plus affichée
        if (k.indexOf('m:') === 0) return !_v2FindM(t, o.missionId);      // la tâche n'est plus affichée
        return true;
      });
      h += '<div class="wt-alert is-error" id="wt2-error" role="alert"><i class="fas fa-triangle-exclamation"></i><div>' + esc(_v2.error)
        + (orphans.length ? '<div class="wt2-err-list">' + orphans.map(k => {
          const p = _v2.pending[k];
          return '<div class="wt2-err-item" data-pending="' + esc(k) + '"><span>' + esc(p.label || 'Modification') + '</span>'
            + '<button type="button" class="wt-btn wt-btn--sm" onclick="this.disabled=true;MX.Pages.WeekTpl._v2Retry(\'' + esc(k) + '\')">Réessayer</button>'
            + '<button type="button" class="wt-icon-btn" title="Abandonner" onclick="MX.Pages.WeekTpl._v2Dismiss(\'' + esc(k) + '\')"><i class="fas fa-xmark"></i></button></div>';
        }).join('') + '</div>' : '')
        + '</div></div>';
    }
    h += '<div class="wt2-meta">'
      + '<label class="wt-lbl" for="wt2-name">Nom</label><input id="wt2-name" class="fi" maxlength="80" value="' + esc(t.name) + '" onchange="MX.Pages.WeekTpl._v2Meta(\'name\',this.value)">'
      + '<label class="wt-lbl" for="wt2-desc">Description <span>(facultatif)</span></label><input id="wt2-desc" class="fi" maxlength="300" value="' + esc(t.description || '') + '" onchange="MX.Pages.WeekTpl._v2Meta(\'description\',this.value)">'
      + '<div class="wt2-meta-line"><span class="wt-pill ' + (st === 'active' ? 'is-active">Active' : st === 'inactive' ? 'is-inactive">Désactivée' : 'is-archived">Archivée') + '</span>'
      + '<span><b>' + s.missions + '</b> missions</span>'
      + '<span class="wt2-legend"><i class="fas fa-link"></i> Soir week/JFL : liste commune aux samedis, dimanches et jours fériés</span></div>'
      + '</div>';
    const full = t.columns.length >= _v2MaxCols();
    h += '<div class="wt2-hr-bar"><button type="button" class="wt-btn wt-btn--primary" id="wt2-add-hr"' + (full ? ' disabled title="Nombre maximal de postes atteint"' : '') + ' onclick="MX.Pages.WeekTpl._v2AddColOpen()"><i class="fas fa-plus"></i> Ajouter un horaire</button>'
      + '<span class="wt-sec-help">' + (full ? 'Limite atteinte : ' + _v2MaxCols() + ' postes par semaine type (archivés compris). Supprimez un horaire inutilisé pour en créer un autre.' : 'Horaires personnalisés : nom, heures, couleur et jours au choix (' + (_v2MaxCols() - t.columns.length) + ' encore possible(s)).') + '</span></div>';
    h += _renderOverlaps2(t);
    h += _renderPostSettings2(t);
    h += _renderGrid2(t, false);
    h += '</div>';
    return h;
  }
  const DAY_SHORT = { lundi: 'L', mardi: 'Ma', mercredi: 'Me', jeudi: 'J', vendredi: 'V', samedi: 'S', dimanche: 'D' };
  const V2_PALETTE = PALETTE.concat(['#9CA3AF', '#F9A8D4', '#14B8A6', '#8B5CF6']).filter((p, i, a) => a.indexOf(p) === i);
  function _v2MaxCols() { return (MX.DB.weekTemplateMaxColumns && MX.DB.weekTemplateMaxColumns()) || 12; }
  function _v2Palette(sel, onPick) {
    const cur = String(sel || '').toLowerCase();
    return '<div class="wt-palette" role="radiogroup" aria-label="Couleur">' + V2_PALETTE.map(p =>
      '<button type="button" role="radio" aria-checked="' + (p.toLowerCase() === cur) + '" class="wt-swatch' + (p.toLowerCase() === cur ? ' is-sel' : '') + '" style="background:' + p + '" title="' + p + '" data-color="' + p + '" onclick="' + onPick(p) + '"></button>').join('') + '</div>';
  }
  function _renderPostSettings2(t) {
    const std = t.columns.filter(c => c.role !== 'custom');
    const cust = t.columns.filter(c => c.role === 'custom' && !c.archived);
    const arch = t.columns.filter(c => c.role === 'custom' && c.archived);
    let h = '<details class="wt2-settings"' + (_v2.settingsOpen ? ' open' : '') + ' ontoggle="MX.Pages.WeekTpl._v2SettingsToggle(this.open)"><summary><i class="fas fa-sliders"></i> Horaires et postes (nom, heures, couleur, jours)</summary><div class="wt2-settings-body">';
    std.forEach(c => {
      const k = esc(c.key);
      h += '<div class="wt2-set-row" style="--wt-col:' + _safeColor(c.color) + '" data-col="' + k + '">'
        + '<input class="fi fi-sm" maxlength="60" value="' + esc(c.name) + '" aria-label="Nom du poste" onchange="MX.Pages.WeekTpl._v2Col(\'' + k + '\',\'name\',this.value)">'
        + '<input type="time" class="fi fi-sm" value="' + esc(c.start) + '" aria-label="Début" onchange="MX.Pages.WeekTpl._v2Col(\'' + k + '\',\'start\',this.value)">'
        + '<input type="time" class="fi fi-sm" value="' + esc(c.end) + '" aria-label="Fin" onchange="MX.Pages.WeekTpl._v2Col(\'' + k + '\',\'end\',this.value)">'
        + _v2Palette(c.color, p => 'MX.Pages.WeekTpl._v2Col(\'' + k + '\',\'color\',\'' + p + '\')')
        + '</div>';
    });
    if (cust.length) h += '<div class="wt2-set-sub">Horaires personnalisés</div>';
    cust.forEach(c => {
      const k = esc(c.key);
      h += '<div class="wt2-set-row is-custom" style="--wt-col:' + _safeColor(c.color) + '" data-col="' + k + '">'
        + '<input class="fi fi-sm" maxlength="60" value="' + esc(c.name) + '" aria-label="Nom de l\'horaire" onchange="MX.Pages.WeekTpl._v2Col(\'' + k + '\',\'name\',this.value)">'
        + '<input type="time" class="fi fi-sm" value="' + esc(c.start) + '" aria-label="Début" onchange="MX.Pages.WeekTpl._v2Col(\'' + k + '\',\'start\',this.value)">'
        + '<input type="time" class="fi fi-sm" value="' + esc(c.end) + '" aria-label="Fin" onchange="MX.Pages.WeekTpl._v2Col(\'' + k + '\',\'end\',this.value)">'
        + _v2Palette(c.color, p => 'MX.Pages.WeekTpl._v2Col(\'' + k + '\',\'color\',\'' + p + '\')')
        + '<input type="color" class="wt2-color-free" value="' + esc(_safeColor(c.color).toLowerCase()) + '" aria-label="Couleur personnalisée" title="Couleur personnalisée" onchange="MX.Pages.WeekTpl._v2Col(\'' + k + '\',\'color\',this.value.toUpperCase())">'
        + '<div class="wt2-days" role="group" aria-label="Jours de l\'horaire">' + _days().map(d => {
          const on = !!(t.days[d.id] && t.days[d.id][c.key] && t.days[d.id][c.key].active);
          return '<label class="wt2-chip' + (on ? ' is-on' : '') + '" title="' + esc(d.l) + '"><input type="checkbox" data-day="' + esc(d.id) + '"' + (on ? ' checked' : '') + ' onchange="MX.Pages.WeekTpl._v2Toggle(\'' + esc(d.id) + '\',\'' + k + '\',this.checked)"><span>' + DAY_SHORT[d.id] + '</span></label>';
        }).join('') + '</div>'
        + '<label class="wt2-hol"><input type="checkbox"' + (c.holidays ? ' checked' : '') + ' onchange="MX.Pages.WeekTpl._v2Col(\'' + k + '\',\'holidays\',this.checked)"> Aussi les jours fériés</label>'
        + '<span class="wt2-col-acts">'
        + '<button type="button" class="wt-btn wt-btn--sm" title="Archiver : l\'horaire n\'est plus appliqué, rien n\'est supprimé" onclick="MX.Pages.WeekTpl._v2ArchiveCol(\'' + k + '\',true)"><i class="fas fa-box-archive"></i> Archiver</button>'
        + '<button type="button" class="wt-btn wt-btn--sm wt-btn--danger" title="Supprimer" onclick="MX.Pages.WeekTpl._v2DeleteCol(\'' + k + '\')"><i class="fas fa-trash"></i></button>'
        + '</span></div>';
    });
    if (arch.length) {
      h += '<div class="wt2-set-sub">Horaires archivés <span>(conservés, jamais appliqués)</span></div>';
      arch.forEach(c => {
        const k = esc(c.key);
        h += '<div class="wt2-set-row is-archived" style="--wt-col:' + _safeColor(c.color) + '" data-col="' + k + '"><span class="wt2-arch-name"><span class="wt2-dot"></span>' + esc(c.name) + ' · ' + esc(_hours(c)) + '</span>'
          + '<span class="wt2-col-acts"><button type="button" class="wt-btn wt-btn--sm" onclick="MX.Pages.WeekTpl._v2ArchiveCol(\'' + k + '\',false)"><i class="fas fa-rotate-left"></i> Réactiver</button>'
          + '<button type="button" class="wt-btn wt-btn--sm wt-btn--danger" title="Supprimer" onclick="MX.Pages.WeekTpl._v2DeleteCol(\'' + k + '\')"><i class="fas fa-trash"></i></button></span></div>';
      });
    }
    return h + '<div class="wt-sec-help">Ces réglages sont propres à la semaine type : les modèles de créneaux ne sont pas modifiés. Les semaines déjà préparées gardent leurs horaires.</div></div></details>';
  }
  // Chevauchements : SIGNALÉS, jamais bloqués (cas volontaires possibles).
  function _renderOverlaps2(t) {
    const ov = (MX.DB.weekTemplateOverlaps && MX.DB.weekTemplateOverlaps(t)) || [];
    if (!ov.length) return '';
    const dl = id => (_days().find(d => d.id === id) || { l: id }).l.toLowerCase();
    // Regroupé par paire d'horaires : une ligne par paire, avec ses jours.
    const pairs = [];
    ov.forEach(o => {
      let p = pairs.find(x => x.a.key === o.a.key && x.b.key === o.b.key);
      if (!p) pairs.push(p = { a: o.a, b: o.b, days: [] });
      p.days.push(dl(o.dayId));
    });
    return '<div class="wt-alert is-warn" id="wt2-overlaps" role="status"><i class="fas fa-triangle-exclamation"></i><div><b>Horaires qui se chevauchent</b> (simple signalement, rien n\'est bloqué) :<ul>'
      + pairs.map(p => '<li>' + esc(p.a.name) + ' (' + esc(p.a.start) + '–' + esc(p.a.end) + ') et ' + esc(p.b.name) + ' (' + esc(p.b.start) + '–' + esc(p.b.end) + ') : ' + esc(p.days.join(', ')) + '</li>').join('')
      + '</ul></div></div>';
  }
  function _renderGrid2(t, readOnly) {
    const colsByRole = {};
    t.columns.forEach(c => { colsByRole[c.role] = c; });
    let h = '<div class="wt2-grid' + (readOnly ? ' is-ro' : '') + '">';
    _days().forEach(d => {
      h += '<section class="wt2-day" data-day="' + esc(d.id) + '"><div class="wt2-day-hd">' + esc(d.l) + (d.we ? '<span class="wt2-we">Week-end</span>' : '') + '</div>';
      if (d.we) {
        if (colsByRole.jfl) h += _renderCard2(t, d.id, colsByRole.jfl, readOnly);
      } else {
        ROLE_ORDER.forEach(r => { if (colsByRole[r]) h += _renderCard2(t, d.id, colsByRole[r], readOnly); });
      }
      // Horaires personnalisés : seulement les jours où ils sont prévus (triés par
      // heure de début) ; les jours se règlent dans « Horaires et postes ».
      _v2CustomFor(t, d.id).forEach(c => { h += _renderCard2(t, d.id, c, readOnly); });
      h += '</section>';
    });
    return h + '</div>';
  }
  function _renderCard2(t, dayId, col, readOnly) {
    const shared = col.role === 'jfl';
    const cell = (t.days[dayId] && t.days[dayId][col.key]) || { active: false, missions: [] };
    const list = shared ? (col.missions || []) : (cell.missions || []);
    const active = cell.active === true;
    const k = esc(col.key), dd = esc(dayId);
    const custom = col.role === 'custom';
    let h = '<div class="wt2-card' + (active ? '' : ' is-off') + (shared ? ' is-shared' : '') + (custom ? ' is-custom' : '') + '" style="--wt-col:' + _safeColor(col.color) + '" data-day="' + dd + '" data-col="' + k + '" data-role="' + esc(col.role) + '"'
      + (readOnly ? '' : ' ondragover="MX.Pages.WeekTpl._v2DragOver(event)" ondragleave="MX.Pages.WeekTpl._v2DragLeave(event)" ondrop="MX.Pages.WeekTpl._v2Drop(event,\'' + dd + '\',\'' + k + '\',-1)"') + '>';
    h += '<div class="wt2-card-hd' + (!shared && !readOnly ? ' has-switch' : '') + '"><span class="wt2-ico">' + (custom && !col.icon ? '<span class="wt2-dot"></span>' : esc(col.icon || '')) + '</span><span class="wt2-name">' + esc(col.name) + '</span>'
      + (!shared && !readOnly ? '<label class="wt-switch wt-switch--sm" title="' + (custom ? 'Décocher pour retirer cet horaire de ce jour (sa définition et ses autres jours sont conservés)' : 'Poste actif ce jour-là') + '"><input type="checkbox" ' + (active ? 'checked' : '') + ' aria-label="' + esc(col.name) + ' actif le ' + dd + '" onchange="MX.Pages.WeekTpl._v2Toggle(\'' + dd + '\',\'' + k + '\',this.checked)"><span></span></label>' : '')
      + '</div>';
    const ov = custom ? _v2OverlapNames(t, dayId, col.key) : [];
    h += '<div class="wt2-hours">' + esc(_hours(col)) + (custom ? (col.holidays ? ' · aussi les jours fériés' : '') : '')
      + (ov.length ? ' <span class="wt2-ov" title="Chevauche : ' + esc(ov.join(', ')) + '"><i class="fas fa-triangle-exclamation"></i> chevauche ' + esc(ov.join(', ')) + '</span>' : '') + '</div>';
    if (shared) h += '<div class="wt2-shared" title="Même liste le samedi, le dimanche et les jours fériés"><i class="fas fa-link"></i> Liste commune · samedi, dimanche, jours fériés</div>';
    if (!active && !shared) h += '<div class="wt2-off">Poste inactif ce jour : il ne sera pas créé.</div>';
    h += '<div class="wt2-tasks">';
    if (!list.length && !readOnly) h += '<div class="wt2-none">Aucune tâche</div>';
    if (!list.length && readOnly) h += '<div class="wt2-none">Aucune tâche</div>';
    list.forEach((m, i) => { h += _renderTask2(m, i, dayId, col, readOnly, shared); });
    // Ajouts en cours / en échec (pas encore présents dans les données enregistrées).
    Object.keys(_v2.pending).forEach(key => {
      const p = _v2.pending[key];
      if (!p.op || p.op.type !== 'add' || p.op.colKey !== col.key || (!shared && p.op.dayId !== dayId)) return;
      if (list.some(m => m.id === p.op.missionId)) return;   // déjà visible dans les données enregistrées
      h += '<div class="wt2-task is-' + p.status + '" data-pending="' + esc(key) + '"><span class="wt2-text">' + esc(p.op.text) + '</span>'
        + (p.status === 'saved' ? '<span class="wt2-badge is-ok"><i class="fas fa-check"></i>' + (p.already ? ' Déjà enregistrée' : '') + '</span>'
          : p.status === 'saving' ? '<span class="wt2-badge"><i class="fas fa-spinner fa-spin"></i> Enregistrement…</span>'
          : '<span class="wt2-badge is-err" role="alert"><i class="fas fa-triangle-exclamation"></i> Non enregistrée</span>'
          + '<button type="button" class="wt-btn wt-btn--sm" onclick="this.disabled=true;MX.Pages.WeekTpl._v2Retry(\'' + esc(key) + '\')">Réessayer</button>'
          + '<button type="button" class="wt-icon-btn" title="Abandonner" onclick="MX.Pages.WeekTpl._v2Dismiss(\'' + esc(key) + '\')"><i class="fas fa-xmark"></i></button>')
        + '</div>';
    });
    h += '</div>';
    if (!readOnly) {
      const isAdding = _v2.adding && _v2.adding.colKey === col.key && _v2.adding.dayId === dayId;
      if (isAdding) {
        h += '<div class="wt2-add"><input id="wt2-add-input" class="fi fi-sm" maxlength="200" placeholder="Nom de la tâche…" aria-label="Nouvelle tâche"'
          + ' onkeydown="if(event.key===\'Enter\'){event.preventDefault();MX.Pages.WeekTpl._v2AddCommit()}else if(event.key===\'Escape\'){event.preventDefault();MX.Pages.WeekTpl._v2AddCancel()}">'
          + '<button type="button" class="wt-btn wt-btn--primary wt-btn--sm" onclick="MX.Pages.WeekTpl._v2AddCommit()"><i class="fas fa-check"></i></button>'
          + '<button type="button" class="wt-icon-btn" title="Fermer" onclick="MX.Pages.WeekTpl._v2AddCancel()"><i class="fas fa-xmark"></i></button></div>';
      } else {
        h += '<button type="button" class="wt2-add-btn" onclick="MX.Pages.WeekTpl._v2AddOpen(\'' + dd + '\',\'' + k + '\')"><i class="fas fa-plus"></i> Ajouter une tâche</button>';
      }
    }
    return h + '</div>';
  }
  function _renderTask2(m, i, dayId, col, readOnly, shared) {
    const mid = esc(m.id);
    const p = _v2.pending['m:' + m.id];
    if (readOnly) return '<div class="wt2-task"><span class="wt2-text">' + esc(m.text) + '</span></div>';
    if (_v2.editing === m.id) {
      return '<div class="wt2-task is-editing"><input id="wt2-edit-input" class="fi fi-sm" maxlength="200" value="' + esc(m.text) + '" aria-label="Modifier la tâche"'
        + ' onkeydown="if(event.key===\'Enter\'){event.preventDefault();MX.Pages.WeekTpl._v2EditCommit(\'' + mid + '\')}else if(event.key===\'Escape\'){event.preventDefault();MX.Pages.WeekTpl._v2EditCancel()}">'
        + '<button type="button" class="wt-btn wt-btn--primary wt-btn--sm" title="Enregistrer" onclick="MX.Pages.WeekTpl._v2EditCommit(\'' + mid + '\')"><i class="fas fa-check"></i></button>'
        + '<button type="button" class="wt-icon-btn" title="Annuler" onclick="MX.Pages.WeekTpl._v2EditCancel()"><i class="fas fa-xmark"></i></button></div>';
    }
    const shown = p && p.op && p.op.type === 'edit' && p.status !== 'saved' ? p.op.text : m.text;
    const cls = p ? ' is-' + p.status : '';
    // Glisser-déposer PAR LA POIGNÉE uniquement (aucun glisser accidentel en
    // cliquant sur le texte ou un bouton) ; toute la ligne reste une cible de dépôt.
    let h = '<div class="wt2-task' + cls + '" data-mid="' + mid + '" data-index="' + i + '"'
      + ' ondragover="MX.Pages.WeekTpl._v2DragOver(event)" ondrop="event.stopPropagation();MX.Pages.WeekTpl._v2Drop(event,\'' + esc(dayId) + '\',\'' + esc(col.key) + '\',' + i + ')">'
      + '<span class="wt2-grip" draggable="true" title="Glisser pour réordonner ou déplacer" aria-hidden="true"'
      + ' ondragstart="MX.Pages.WeekTpl._v2DragStart(event,\'' + mid + '\',' + (shared ? 'true' : 'false') + ')" ondragend="MX.Pages.WeekTpl._v2DragEnd()"><i class="fas fa-grip-vertical"></i></span>'
      + '<span class="wt2-text">' + esc(shown) + '</span>';
    // Nouvel essai en cours : état « Enregistrement… » explicite (le bouton
    // « Réessayer » disparaît, aucun second lancement possible).
    if (p && p.status === 'saving') h += '<span class="wt2-badge" title="Enregistrement…"><i class="fas fa-spinner fa-spin"></i>' + (p.retry ? ' Enregistrement…' : '') + '</span>';
    if (p && p.status === 'saved' && p.already) h += '<span class="wt2-badge is-ok"><i class="fas fa-check"></i> Déjà enregistrée</span>';
    if (p && p.status === 'error') {
      h += '<span class="wt2-badge is-err" role="alert" title="' + esc(p.msg || '') + '"><i class="fas fa-triangle-exclamation"></i> Non enregistré</span>'
        + '<button type="button" class="wt-btn wt-btn--sm" onclick="this.disabled=true;MX.Pages.WeekTpl._v2Retry(\'m:' + mid + '\')">Réessayer</button>'
        + '<button type="button" class="wt-icon-btn" title="Abandonner" onclick="MX.Pages.WeekTpl._v2Dismiss(\'m:' + mid + '\')"><i class="fas fa-xmark"></i></button>';
    } else {
      // Ordinateur : bouton « ⋯ » ouvrant le menu d'actions (aucune place prise dans
      // les colonnes étroites). Téléphone : actions toujours visibles (CSS).
      h += '<button type="button" class="wt-icon-btn wt2-more" title="Actions" aria-label="Actions sur la tâche" aria-haspopup="true" onclick="MX.Pages.WeekTpl._v2Menu(event,\'' + mid + '\')"><i class="fas fa-ellipsis"></i></button>'
        + '<span class="wt2-acts">'
        + '<button type="button" class="wt-icon-btn" title="Modifier" aria-label="Modifier la tâche" onclick="MX.Pages.WeekTpl._v2EditOpen(\'' + mid + '\')"><i class="fas fa-pen"></i></button>'
        + '<button type="button" class="wt-icon-btn" title="Déplacer vers…" aria-label="Déplacer la tâche" onclick="MX.Pages.WeekTpl._v2MoveMenu(\'' + mid + '\')"><i class="fas fa-arrows-up-down-left-right"></i></button>'
        + '<button type="button" class="wt-icon-btn" title="Supprimer" aria-label="Supprimer la tâche" onclick="MX.Pages.WeekTpl._v2Remove(\'' + mid + '\')"><i class="fas fa-trash"></i></button>'
        + '</span>';
    }
    return h + '</div>';
  }

  // ── Actions ──
  function _v2Find(missionId) {
    const t = _v2Tpl(); if (!t || t.__error) return null;
    for (const c of t.columns) {
      if (c.role === 'jfl') { const i = (c.missions || []).findIndex(m => m.id === missionId); if (i !== -1) return { t, col: c, dayId: null, index: i, mission: c.missions[i], shared: true }; }
    }
    for (const d of _days()) for (const c of t.columns) {
      const cell = t.days[d.id] && t.days[d.id][c.key];
      const i = cell ? (cell.missions || []).findIndex(m => m.id === missionId) : -1;
      if (i !== -1) return { t, col: c, dayId: d.id, index: i, mission: cell.missions[i], shared: false };
    }
    return null;
  }
  // Menu « ⋯ » d'une tâche (ordinateur) : un seul ouvert à la fois ; fermé par
  // un clic ailleurs ou Échap.
  function _v2Menu(ev, missionId) {
    if (ev) ev.stopPropagation();
    const row = document.querySelector('.wt2-task[data-mid="' + missionId + '"]');
    const open = row && !row.classList.contains('is-open');
    document.querySelectorAll('.wt2-task.is-open').forEach(r => r.classList.remove('is-open'));
    if (open) row.classList.add('is-open');
  }
  document.addEventListener('click', (e) => { if (!(e.target.closest && e.target.closest('.wt2-more'))) document.querySelectorAll('.wt2-task.is-open').forEach(r => r.classList.remove('is-open')); }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.querySelectorAll('.wt2-task.is-open').forEach(r => r.classList.remove('is-open')); });
  function _v2AddOpen(dayId, colKey) { _v2.adding = { dayId, colKey }; _v2.editing = null; _repaint2('#wt2-add-input'); }
  function _v2AddCancel() { _v2.adding = null; _repaint2(); }
  function _v2AddCommit() {
    const inp = document.getElementById('wt2-add-input');
    const text = inp ? inp.value.trim() : '';
    if (!text || !_v2.adding) { if (inp) inp.focus(); return; }
    const missionId = MX.uuid();
    const a = _v2.adding;
    if (inp) inp.value = '';
    // La saisie reste ouverte pour enchaîner plusieurs tâches ; l'ajout est
    // affiché « Enregistrement… » jusqu'à confirmation du serveur.
    _v2Run('add:' + missionId, { type: 'add', dayId: a.dayId, colKey: a.colKey, text, missionId }).then(() => {
      const f = document.getElementById('wt2-add-input'); if (f) f.focus();
    });
    setTimeout(() => { const f = document.getElementById('wt2-add-input'); if (f) f.focus(); }, 0);
  }
  function _v2EditOpen(missionId) { _v2.editing = missionId; _v2.adding = null; _repaint2('#wt2-edit-input'); }
  function _v2EditCancel() { _v2.editing = null; _repaint2(); }
  function _v2EditCommit(missionId) {
    const inp = document.getElementById('wt2-edit-input');
    const text = inp ? inp.value.trim() : '';
    const f = _v2Find(missionId);
    _v2.editing = null;
    if (!f || !text || text === f.mission.text) { if (!text) MX.toast('Le texte de la tâche est obligatoire', true); _repaint2(); return; }
    _v2Run('m:' + missionId, { type: 'edit', missionId, text });
  }
  function _v2Remove(missionId) {
    const f = _v2Find(missionId); if (!f) return;
    const where = f.shared ? 'de la liste commune Soir week/JFL (samedi, dimanche et jours fériés)' : 'du ' + f.dayId + ' · ' + f.col.name;
    MX.showModal('Supprimer cette tâche ?', '« ' + f.mission.text + ' » sera retirée ' + where + ' de la semaine type. Les semaines déjà préparées ne sont pas modifiées.',
      [{ label: '<i class="fas fa-trash"></i> Supprimer', cls: 'confirm', fn: () => _v2Run('m:' + missionId, { type: 'remove', missionId }) }, { label: 'Annuler', cls: 'cancel' }]);
  }
  function _v2Toggle(dayId, colKey, on) { _v2Run('t:' + dayId + ':' + colKey, { type: 'toggle', dayId, colKey, active: !!on }); }
  function _v2Meta(field, value) { _v2Run('meta:' + field, { type: 'meta', [field]: value }); }
  function _v2Col(colKey, field, value) { _v2Run('col:' + colKey + ':' + field, Object.assign({ type: 'column', colKey }, { [field]: value })); }

  // ── Horaires personnalisés ──
  // Définition (nom, heures, couleur, jours fériés) UNE fois ; activée jour par
  // jour. Retirer d'un jour = désactiver ce jour (définition conservée).
  function _v2CustomFor(t, dayId) {
    return t.columns.filter(c => c.role === 'custom' && !c.archived && t.days[dayId] && t.days[dayId][c.key] && t.days[dayId][c.key].active)
      .slice().sort((a, b) => String(a.start).localeCompare(String(b.start)) || String(a.name).localeCompare(String(b.name)));
  }
  function _v2OverlapNames(t, dayId, colKey) {
    const ov = (MX.DB.weekTemplateOverlaps && MX.DB.weekTemplateOverlaps(t)) || [];
    return ov.filter(o => o.dayId === dayId && (o.a.key === colKey || o.b.key === colKey)).map(o => o.a.key === colKey ? o.b.name : o.a.name);
  }
  function _v2SettingsToggle(open) { _v2.settingsOpen = !!open; }
  function _v2AddColOpen() {
    const t = _v2Tpl(); if (!t || t.__error) return;
    if (t.columns.length >= _v2MaxCols()) { MX.toast('Nombre maximal de postes atteint (' + _v2MaxCols() + ')', true); return; }
    const v = _v2.newCol || { name: '', start: '', end: '', color: '#EC4899', days: ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi'], holidays: false };
    _v2.newCol = v;
    MX.showModal({
      title: 'Ajouter un horaire',
      sub: 'Nouvel horaire de la semaine type : vous pourrez ensuite y ajouter ses missions, jour par jour.',
      noAutoClose: true,
      body: '<div class="wt2-newcol" id="wt2-newcol">'
        + '<label class="wt-lbl" for="wt2-nc-name">Nom</label><input id="wt2-nc-name" class="fi" maxlength="60" placeholder="ex. Rose" value="' + esc(v.name) + '">'
        + '<div class="wt2-nc-times"><div><label class="wt-lbl" for="wt2-nc-start">Début</label><input id="wt2-nc-start" type="time" class="fi" value="' + esc(v.start) + '"></div>'
        + '<div><label class="wt-lbl" for="wt2-nc-end">Fin</label><input id="wt2-nc-end" type="time" class="fi" value="' + esc(v.end) + '"></div></div>'
        + '<label class="wt-lbl">Couleur</label><input type="hidden" id="wt2-nc-color" value="' + esc(v.color) + '">'
        + '<div class="wt2-nc-colors">' + _v2Palette(v.color, p => 'MX.Pages.WeekTpl._v2PickNewColor(\'' + p + '\')')
        + '<input type="color" id="wt2-nc-free" class="wt2-color-free" value="' + esc(_safeColor(v.color).toLowerCase()) + '" aria-label="Couleur personnalisée" title="Couleur personnalisée" oninput="MX.Pages.WeekTpl._v2PickNewColor(this.value.toUpperCase(),true)"></div>'
        + '<label class="wt-lbl">Jours</label><div class="wt2-days" role="group" aria-label="Jours">' + _days().map(d =>
          '<label class="wt2-chip' + (v.days.indexOf(d.id) !== -1 ? ' is-on' : '') + '" title="' + esc(d.l) + '"><input type="checkbox" class="wt2-nc-day" value="' + esc(d.id) + '"' + (v.days.indexOf(d.id) !== -1 ? ' checked' : '') + ' onchange="this.parentNode.classList.toggle(\'is-on\',this.checked)"><span>' + DAY_SHORT[d.id] + '</span></label>').join('') + '</div>'
        + '<label class="wt2-hol"><input type="checkbox" id="wt2-nc-hol"' + (v.holidays ? ' checked' : '') + '> Aussi les jours fériés <span>(sinon, l\'horaire n\'est pas créé un jour férié)</span></label>'
        + '<div class="wt-alert is-error" id="wt2-nc-err" hidden></div>'
        + '</div>',
      actions: [
        { label: '<i class="fas fa-plus"></i> Créer l\'horaire', cls: 'confirm', id: 'wt2-nc-ok', fn: _v2AddColCommit },
        { label: 'Annuler', cls: 'cancel', fn: () => { _v2.newCol = null; MX.closeModal(); } },
      ],
    });
    setTimeout(() => { const f = document.getElementById('wt2-nc-name'); if (f) f.focus(); }, 0);
  }
  function _v2PickNewColor(c, fromFree) {
    const h = document.getElementById('wt2-nc-color'); if (h) h.value = c;
    document.querySelectorAll('#wt2-newcol .wt-swatch').forEach(b => { const on = String(b.dataset.color).toLowerCase() === String(c).toLowerCase(); b.classList.toggle('is-sel', on); b.setAttribute('aria-checked', on); });
    if (!fromFree) { const f = document.getElementById('wt2-nc-free'); if (f) f.value = String(c).toLowerCase(); }
  }
  function _v2AddColCommit() {
    const val = id => ((document.getElementById(id) || {}).value || '').trim();
    const v = {
      name: val('wt2-nc-name'), start: val('wt2-nc-start'), end: val('wt2-nc-end'), color: val('wt2-nc-color') || '#EC4899',
      days: Array.from(document.querySelectorAll('#wt2-newcol .wt2-nc-day')).filter(x => x.checked).map(x => x.value),
      holidays: !!(document.getElementById('wt2-nc-hol') || {}).checked,
    };
    _v2.newCol = v;
    const err = !v.name ? 'Donnez un nom à l\'horaire.' : (!v.start || !v.end) ? 'Indiquez l\'heure de début et l\'heure de fin.' : !/^#[0-9A-Fa-f]{6}$/.test(v.color) ? 'Couleur invalide.' : '';
    const box = document.getElementById('wt2-nc-err');
    if (err) { if (box) { box.textContent = err; box.hidden = false; } return; }
    MX.closeModal();
    _v2.newCol = null;
    _v2.settingsOpen = true;
    const colKey = MX.uuid();
    if (!v.days.length) MX.toast('Horaire créé sans jour : cochez ses jours dans « Horaires et postes »');
    _v2Run('addcol:' + colKey, { type: 'addColumn', colKey, name: v.name, start: v.start, end: v.end, color: v.color.toUpperCase(), days: v.days, holidays: v.holidays });
  }
  function _v2ArchiveCol(colKey, archived) {
    const t = _v2Tpl(); const c = t && !t.__error && t.columns.find(x => x.key === colKey); if (!c) return;
    const run = () => _v2Run('arch:' + colKey, { type: 'archiveColumn', colKey, archived: archived !== false });
    if (archived === false) return run();
    MX.showModal('Archiver l\'horaire « ' + c.name + ' » ?', 'Il ne sera plus créé dans les semaines à venir. Sa définition, ses jours et ses missions sont conservés (réactivation possible). Les semaines déjà préparées ne sont pas modifiées.',
      [{ label: '<i class="fas fa-box-archive"></i> Archiver', cls: 'confirm', fn: run }, { label: 'Annuler', cls: 'cancel' }]);
  }
  // Suppression : seulement si l'horaire n'a JAMAIS servi dans une semaine réelle
  // (sinon : archivage proposé). Le contrôle est refait à l'enregistrement.
  async function _v2DeleteCol(colKey) {
    if (!_can()) return _deny();
    const t = _v2Tpl(); const c = t && !t.__error && t.columns.find(x => x.key === colKey); if (!c) return;
    let usage;
    try { usage = await MX.DB.weekTemplateColumnUsage(colKey); }
    catch (e) { MX.toast('Vérification impossible : ' + _v2Msg(e), true); return; }
    if (usage.weeks.length) {
      MX.showModal('Horaire déjà utilisé',
        '« ' + c.name + ' » est utilisé dans ' + usage.posts + ' poste(s) de ' + usage.weeks.length + ' semaine(s) (' + usage.weeks.map(w => 'S' + w.slice(-2)).join(', ') + '). Il ne peut pas être supprimé : ' + (c.archived ? 'il reste archivé.' : 'archivez-le (il ne sera plus créé, rien n\'est perdu).'),
        c.archived ? [{ label: 'Fermer', cls: 'cancel' }] : [{ label: '<i class="fas fa-box-archive"></i> Archiver', cls: 'confirm', fn: () => _v2Run('arch:' + colKey, { type: 'archiveColumn', colKey, archived: true }) }, { label: 'Annuler', cls: 'cancel' }]);
      return;
    }
    const n = _days().reduce((s, d) => s + ((t.days[d.id] && t.days[d.id][colKey] && t.days[d.id][colKey].missions) || []).length, 0);
    MX.showModal('Supprimer l\'horaire « ' + c.name + ' » ?', 'Il n\'a jamais été utilisé dans une semaine. Sa définition' + (n ? ' et ses ' + n + ' mission(s)' : '') + ' seront supprimées de la semaine type. Cette action est définitive.',
      [{ label: '<i class="fas fa-trash"></i> Supprimer', cls: 'confirm', fn: () => _v2Run('delcol:' + colKey, { type: 'deleteColumn', colKey }) }, { label: 'Annuler', cls: 'cancel' }]);
  }

  // Déplacement (glisser-déposer et menu) : confirmation explicite si la tâche
  // QUITTE la liste commune Soir week/JFL (retirée du samedi, du dimanche et des
  // jours fériés).
  function _v2DoMove(missionId, toDayId, toColKey, toIndex) {
    const f = _v2Find(missionId); if (!f) return;
    const t = f.t;
    const target = t.columns.find(c => c.key === toColKey);
    if (!target) return;
    const sameList = (f.shared && target.role === 'jfl') || (!f.shared && f.col.key === toColKey && f.dayId === toDayId);
    const op = { type: 'move', missionId, toDayId, toColKey };
    if (sameList) {
      // Position FINALE après retrait de la tâche de sa place actuelle.
      const len = _v2ListLen(t, toDayId, target);
      const fin = toIndex < 0 ? len - 1 : (toIndex > f.index ? toIndex - 1 : toIndex);
      if (fin === f.index) return;                          // aucun changement
      op.toIndex = fin;
    } else if (toIndex >= 0) {
      op.toIndex = toIndex;
    }
    const run = () => _v2Run('m:' + missionId, op);
    if (f.shared && target.role !== 'jfl') {
      MX.showModal('Retirer de la liste commune Soir week/JFL ?',
        '« ' + f.mission.text + ' » sera RETIRÉE de toute la configuration commune Soir week/JFL : elle ne sera plus prévue ni le samedi, ni le dimanche, ni les jours fériés. Elle sera placée dans ' + toDayId + ' · ' + target.name + '.',
        [{ label: 'Déplacer', cls: 'confirm', fn: run }, { label: 'Annuler', cls: 'cancel' }]);
      return;
    }
    run();
  }
  function _v2ListLen(t, dayId, col) { return col.role === 'jfl' ? (col.missions || []).length : ((t.days[dayId] && t.days[dayId][col.key] && t.days[dayId][col.key].missions) || []).length; }
  // Sécurité : si le navigateur ne signale jamais la fin d'un glisser (pointeur
  // sorti de la fenêtre…), l'éditeur est libéré après 5 s sans mouvement de
  // glisser — il ne reste jamais bloqué sans mise à jour.
  let _v2DragWatch = null;
  document.addEventListener('dragover', () => { if (_v2.drag) _v2.drag.lastOver = Date.now(); }, true);
  function _v2DragStart(ev, missionId, shared) {
    _v2.drag = { missionId, shared, lastOver: Date.now() };
    clearInterval(_v2DragWatch);
    _v2DragWatch = setInterval(() => {
      if (!_v2.drag) { clearInterval(_v2DragWatch); return; }
      if (Date.now() - _v2.drag.lastOver > 5000) { clearInterval(_v2DragWatch); _v2DragEnd(); }
    }, 1000);
    try { ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', missionId); } catch (e) { /* navigateurs anciens */ }
    const root = document.getElementById('wt2-root'); if (root) root.classList.add('is-dragging');
  }
  // Fin du glisser (événement émis par la poignée d'origine, APRÈS le dépôt) :
  // le déplacement mémorisé au dépôt n'est exécuté qu'ici — la grille n'est
  // jamais redessinée pendant que le navigateur termine son glisser.
  function _v2DragEnd() {
    const d = _v2.drag;
    _v2.drag = null;
    document.querySelectorAll('.wt2-card.is-over').forEach(el => el.classList.remove('is-over'));
    const root = document.getElementById('wt2-root'); if (root) root.classList.remove('is-dragging');
    if (d && d.drop) { _v2DoMove(d.missionId, d.drop.dayId, d.drop.colKey, d.drop.index); return; }
    // Glisser abandonné (lâché hors cible) : appliquer le redessin reporté.
    if (d && _v2.stale) setTimeout(() => { if (_view === 'edit2' && !_v2Busy() && _v2.stale) _repaint2(); }, 0);
  }
  function _v2DragOver(ev) {
    if (!_v2.drag) return;
    ev.preventDefault();
    const card = ev.target && ev.target.closest && ev.target.closest('.wt2-card');
    if (card) card.classList.add('is-over');
  }
  function _v2DragLeave(ev) {
    const card = ev.currentTarget;
    if (card && (!ev.relatedTarget || !card.contains(ev.relatedTarget))) card.classList.remove('is-over');
  }
  function _v2Drop(ev, dayId, colKey, index) {
    if (!_v2.drag) return;
    ev.preventDefault();
    // Destination mémorisée ; le déplacement est exécuté à la fin du glisser
    // (_v2DragEnd). Sécurité : si la fin n'est jamais signalée, on termine ici.
    const drag = _v2.drag;
    drag.drop = { dayId, colKey, index: typeof index === 'number' ? index : -1 };
    setTimeout(() => { if (_v2.drag === drag) _v2DragEnd(); }, 400);
  }
  // Menu « Déplacer vers… » (seule méthode au doigt sur téléphone/tablette).
  function _v2MoveMenu(missionId) {
    const f = _v2Find(missionId); if (!f) return;
    const t = f.t;
    const opts = [];
    _days().forEach(d => {
      if (!d.we) t.columns.filter(c => c.role !== 'jfl' && c.role !== 'custom').sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role))
        .forEach(c => opts.push({ v: d.id + '|' + c.key, l: d.l + ' · ' + c.name }));
      // Horaires personnalisés prévus ce jour (week-end compris).
      _v2CustomFor(t, d.id).forEach(c => opts.push({ v: d.id + '|' + c.key, l: d.l + ' · ' + c.name + ' (' + _hours(c) + ')' }));
    });
    const jfl = t.columns.find(c => c.role === 'jfl');
    if (jfl) opts.push({ v: 'samedi|' + jfl.key, l: jfl.name + ' — liste commune (samedi, dimanche, jours fériés)' });
    const cur = f.shared ? 'samedi|' + f.col.key : f.dayId + '|' + f.col.key;
    MX.showModal({
      title: 'Déplacer vers…',
      sub: '« ' + esc(f.mission.text) + ' »',
      body: '<label class="wt-lbl" for="wt2-move-dest">Jour et poste</label><select id="wt2-move-dest" class="fi">'
        + opts.map(o => '<option value="' + esc(o.v) + '"' + (o.v === cur ? ' selected' : '') + '>' + esc(o.l) + '</option>').join('') + '</select>'
        + '<label class="wt-lbl" for="wt2-move-pos">Position</label><select id="wt2-move-pos" class="fi"><option value="end">À la fin de la liste</option><option value="start">En tête de liste</option></select>',
      actions: [
        { label: '<i class="fas fa-arrows-up-down-left-right"></i> Déplacer', cls: 'confirm', fn: () => {
          const dest = (document.getElementById('wt2-move-dest') || {}).value || '';
          const pos = (document.getElementById('wt2-move-pos') || {}).value;
          const [dayId, colKey] = dest.split('|');
          if (dayId && colKey) _v2DoMove(missionId, dayId, colKey, pos === 'start' ? 0 : -1);
        } },
        { label: 'Annuler', cls: 'cancel' },
      ],
    });
  }
  // Nouvelle semaine type V2 : reprend les postes de la semaine type de
  // référence, sans missions ; créée immédiatement, puis ouverte.
  function _newTemplateV2(ref) {
    MX.showModal({
      title: 'Nouvelle semaine type',
      sub: 'Elle reprend les postes de « ' + esc(ref.name) + ' » (noms, horaires, couleurs), sans tâches.',
      body: '<label class="wt-lbl" for="wt2-new-name">Nom</label><input id="wt2-new-name" class="fi" maxlength="80" placeholder="Ex. Semaine été">',
      actions: [
        { label: '<i class="fas fa-plus"></i> Créer', cls: 'confirm', fn: async () => {
          const name = ((document.getElementById('wt2-new-name') || {}).value || '').trim() || 'Nouvelle semaine type';
          try {
            const tpl = MX.DB.blankWeekTemplateV2From(MX.DB.normalizeWeekTemplate(_clone(ref)), { name, active: false });
            const id = await MX.DB.addWeekTemplate(tpl, _actor());
            MX.toast('Semaine type créée (désactivée)');
            _openEditor2(id);
          } catch (e) { _showError({ message: 'Création impossible : ' + _v2Msg(e) }); }
        } },
        { label: 'Annuler', cls: 'cancel' },
      ],
    });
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
      _ap.drift = _isV2(t) ? [] : MX.DB.diffWeekTemplateColumns(t, _shiftTpls()).filter(x => x.status !== 'ok');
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
    const apTpl = a.tplId ? _byId(a.tplId) : null;
    h += (apTpl && _isV2(apTpl))
      // R1 — texte STRICTEMENT conforme au comportement réel (voir _wtPreviewV2).
      ? '<div class="wt-mode"><i class="fas fa-shield-halved"></i><div><b>Mode « Compléter »</b> : les postes absents sont créés. '
        + 'Un poste créé par une semaine type V2 reçoit <b>uniquement les nouvelles missions du modèle</b> : une mission qu\'il a déjà reçue puis qui a été supprimée ou déplacée à la main n\'est jamais réajoutée. '
        + 'Un poste préparé avant la V2 (ou créé à la main) <b>ne reçoit aucune mission</b> : les missions du modèle qui lui manquent sont seulement signalées, car on ne peut pas savoir si elles ont été retirées volontairement. '
        + 'Aucune mission existante n\'est modifiée, décochée ni supprimée ; les techniciens affectés, notes, photos et transferts sont conservés. Les jours passés ne sont jamais modifiés.</div></div>'
      : '<div class="wt-mode"><i class="fas fa-shield-halved"></i><div><b>Mode « Compléter »</b> : seuls les créneaux absents sont ajoutés. Aucun créneau existant n\'est remplacé ni supprimé ; '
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
    // V2 : postes existants complétés des seules missions jamais reçues.
    const completeItems = p.items.filter(i => i.action === 'complete');
    const missions = p.v2 ? (p.counts.missionsAdded || 0) : addItems.reduce((s, i) => s + (i.missionsCount || 0), 0);
    const removedInfo = p.items.reduce((s, i) => s + ((i.removedFromModel || []).length), 0);
    const renamedInfo = p.items.reduce((s, i) => s + ((i.renamedInModel || []).length), 0);
    const prot = p.items.filter(i => i.action === 'skip' && ['started', 'completed', 'customized', 'has-activity', 'activity-unknown'].indexOf(i.reason) !== -1).length;
    const kept = _days().reduce((s, d) => s + (days[d.id] || []).length, 0);
    let h = '';
    if (_ap.drift && _ap.drift.length) {
      h += '<div class="wt-warn"><i class="fas fa-circle-info"></i> Les horaires/couleurs utilisés sont ceux figés dans la semaine type (' + _ap.drift.length + ' créneau' + (_ap.drift.length > 1 ? 'x diffèrent' : ' diffère') + ' du modèle de créneau actuel).</div>';
    }
    h += '<div class="wt-sum">'
      + '<div class="wt-sum-k is-add"><b>' + addItems.length + '</b><span>créneau' + (addItems.length > 1 ? 'x' : '') + ' à créer</span></div>'
      + (p.v2 ? '<div class="wt-sum-k is-add"><b>' + completeItems.length + '</b><span>poste' + (completeItems.length > 1 ? 's' : '') + ' complété' + (completeItems.length > 1 ? 's' : '') + '</span></div>' : '')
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
        const isComplete = it.action === 'complete';
        const lbl = isAdd ? 'Sera créé' : isComplete ? '+' + it.missionIds.length + ' mission' + (it.missionIds.length > 1 ? 's' : '') : (it.reason === 'holiday' && it.role === 'custom' ? 'Jour férié — horaire non prévu les jours fériés' : (SKIP_LABELS[it.reason] || 'Ignoré'));
        const cls = (isAdd || isComplete) ? 'is-add' : (['started', 'completed', 'customized', 'has-activity', 'activity-unknown'].indexOf(it.reason) !== -1 ? 'is-prot' : 'is-skip');
        const ex = it.existingInstanceId ? existing.find(i => i.id === it.existingInstanceId) : null;
        h += '<div class="wt-pv-row ' + cls + '" data-action="' + it.action + '" data-reason="' + esc(it.reason) + '" style="--wt-col:' + _safeColor(col.color) + '">'
          + '<span class="wt-pv-name">' + (col.icon ? esc(col.icon) + ' ' : '') + esc(it.columnName) + '</span>'
          + '<span class="wt-pv-meta">' + (isAdd ? it.missionsCount + ' mission' + (it.missionsCount > 1 ? 's' : '') + ' · non attribué'
            : isComplete ? esc(it.missionsToAdd.join(' · ')) + (ex ? ' — ' + _instMeta(ex) + ' (conservé)' : '')
            : (ex ? _instMeta(ex) : '')) + '</span>'
          + '<span class="wt-pv-badge">' + esc(lbl) + '</span></div>';
        if ((it.removedFromModel || []).length) {
          h += '<div class="wt-pv-info"><i class="fas fa-circle-info"></i> Retirée' + (it.removedFromModel.length > 1 ? 's' : '') + ' du modèle mais conservée' + (it.removedFromModel.length > 1 ? 's' : '') + ' dans cette semaine : ' + esc(it.removedFromModel.join(' · ')) + '</div>';
        }
        if ((it.renamedInModel || []).length) {
          h += '<div class="wt-pv-info"><i class="fas fa-circle-info"></i> Intitulé modifié dans le modèle, <b>non réécrit</b> dans cette semaine : '
            + esc(it.renamedInModel.map(x => '« ' + x.current + ' » (modèle : « ' + x.model + ' »)').join(' · ')) + '</div>';
        }
        // R1 — poste sans provenance : rien n'est ajouté, on dit quoi et pourquoi.
        if (it.reason === 'legacy-not-completed' && (it.notAdded || []).length) {
          h += '<div class="wt-pv-info" data-info="legacy"><i class="fas fa-circle-info"></i> <b>Non ajoutée' + (it.notAdded.length > 1 ? 's' : '') + '</b> (poste préparé avant la V2 : impossible de savoir si ' + (it.notAdded.length > 1 ? 'elles ont été retirées' : 'elle a été retirée') + ' volontairement) : '
            + esc(it.notAdded.join(' · ')) + '. Ajoutez-' + (it.notAdded.length > 1 ? 'les' : 'la') + ' depuis le Planning semaine si nécessaire.</div>';
        }
        // R5 — poste terminé qui reçoit une mission non cochée.
        if (isComplete && it.wasCompleted) {
          h += '<div class="wt-pv-info is-warn" data-info="reopened"><i class="fas fa-rotate-left"></i> <b>Poste terminé : il repassera « en cours »</b> (nouvelle mission à faire). Les missions déjà cochées restent cochées ; le technicien affecté ne change pas.</div>';
        }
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
    if (renamedInfo) h += '<div class="wt-alert" data-info="renamed"><i class="fas fa-circle-info"></i><div>' + renamedInfo + ' intitulé' + (renamedInfo > 1 ? 's' : '') + ' modifié' + (renamedInfo > 1 ? 's' : '') + ' dans le modèle : les tâches déjà présentes dans cette semaine gardent leur intitulé actuel (« Appliquer » ne réécrit jamais une tâche existante).</div></div>';
    const legacyItems = p.items.filter(i => i.reason === 'legacy-not-completed');
    const legacyMissions = legacyItems.reduce((s, i) => s + (i.notAdded || []).length, 0);
    const reopened = completeItems.filter(i => i.wasCompleted).length;
    if (legacyItems.length) h += '<div class="wt-alert is-warn" data-info="legacy"><i class="fas fa-circle-info"></i><div>' + legacyItems.length + ' poste' + (legacyItems.length > 1 ? 's' : '') + ' préparé' + (legacyItems.length > 1 ? 's' : '') + ' avant la V2 : ' + legacyMissions + ' mission' + (legacyMissions > 1 ? 's' : '') + ' du modèle ' + (legacyMissions > 1 ? 'n\'y seront PAS ajoutées' : 'n\'y sera PAS ajoutée') + ' (une mission supprimée à la main ne peut pas y être distinguée d\'une mission jamais reçue). Elles sont listées ci-dessus ; ajoutez-les depuis le Planning semaine si nécessaire.</div></div>';
    if (reopened) h += '<div class="wt-alert is-warn" data-info="reopened"><i class="fas fa-rotate-left"></i><div>' + reopened + ' poste' + (reopened > 1 ? 's' : '') + ' terminé' + (reopened > 1 ? 's' : '') + ' ' + (reopened > 1 ? 'repasseront' : 'repassera') + ' « en cours » car ' + (reopened > 1 ? 'ils reçoivent' : 'il reçoit') + ' une nouvelle mission non cochée. Les missions déjà cochées restent cochées.</div></div>';
    if (removedInfo) h += '<div class="wt-alert" data-info="removed"><i class="fas fa-circle-info"></i><div>' + removedInfo + ' mission' + (removedInfo > 1 ? 's' : '') + ' retirée' + (removedInfo > 1 ? 's' : '') + ' du modèle ' + (removedInfo > 1 ? 'restent' : 'reste') + ' dans cette semaine : « Appliquer » ne supprime jamais rien.</div></div>';
    if (!addItems.length && !completeItems.length) {
      h += '<div class="wt-alert is-warn"><i class="fas fa-circle-info"></i><div>' + (p.v2 ? 'Rien à créer ni à compléter pour cette semaine : tout est déjà présent, protégé ou passé.' : 'Aucun créneau à créer pour cette semaine : tout est déjà présent, protégé ou passé.') + '</div></div>';
    } else {
      const what = p.v2
        ? (addItems.length ? 'créer ' + addItems.length + ' poste' + (addItems.length > 1 ? 's' : '') : '') + (addItems.length && completeItems.length ? ' et ' : '') + (completeItems.length ? 'compléter ' + completeItems.length + ' poste' + (completeItems.length > 1 ? 's' : '') : '') + ' (' + missions + ' mission' + (missions > 1 ? 's' : '') + ')'
        : 'ajouter ' + addItems.length + ' créneau' + (addItems.length > 1 ? 'x' : '');
      h += '<div class="wt-confirm">'
        + '<label class="wt-check"><input type="checkbox" id="wt-ap-ok" ' + (_ap.confirmed ? 'checked' : '') + ' onchange="MX.Pages.WeekTpl._setConfirmed(this.checked)"> J\'ai vérifié l\'aperçu : ' + what + ' dans cette semaine.</label>'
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
      + (r.v2 ? r.counts.complete + ' poste' + (r.counts.complete > 1 ? 's' : '') + ' complété' + (r.counts.complete > 1 ? 's' : '') + ' (' + r.counts.missionsAdded + ' mission' + (r.counts.missionsAdded > 1 ? 's' : '') + '), ' : '')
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
    isEditing: () => _view === 'edit' || _view === 'edit2',
    closeEditor2, _v2Menu, _v2AddOpen, _v2AddCancel, _v2AddCommit, _v2EditOpen, _v2EditCancel, _v2EditCommit, _v2Remove, _v2Toggle, _v2Meta, _v2Col,
    _v2AddColOpen, _v2PickNewColor, _v2ArchiveCol, _v2DeleteCol, _v2SettingsToggle,
    _v2Retry, _v2Dismiss, _v2DragStart, _v2DragEnd, _v2DragOver, _v2DragLeave, _v2Drop, _v2MoveMenu,
    _v2State: () => ({ id: _v2.id, pending: Object.keys(_v2.pending).map(k => k + ':' + _v2.pending[k].status), error: _v2.error, stale: _v2.stale, background: _v2AnySaving(), stores: Object.keys(_v2Stores).map(id => id + ':' + Object.keys(_v2Stores[id]).map(k => _v2Stores[id][k].status).join(',')) }),
    // État de l'écouteur (tests et diagnostic) : aucune donnée des modèles.
    _state: () => ({ listening: !!_unsub, loaded: _loaded, count: _list.length, view: _view }),
    _setFilter, _setField, _setCol, _setDay, _toggleCell, _setMission, _addMission, _removeMission, _moveMission, _openCat, _closeCat,
    _removeColumn, _addColumn, _refreshColumn, _openCopyDay, _copyDay, _reloadDraft, _saveAsCopy,
    _chooseTpl, _shiftWeek, _loadPreview, _setConfirmed, _apply, _goToWeek, _setIncludeToday,
  };
})();
