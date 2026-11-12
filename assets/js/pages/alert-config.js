// ════════════════════════════════════════════════════════════════════════
// CONFIGURATION DES ALERTES (page 'alert-config') — remplace dans la
// navigation les anciens onglets « Alertes » et « Config Alertes » du
// Centre de Pilotage. Les anciennes données (alert_rules, triggered_alerts,
// config/alerts) sont CONSERVÉES et restent consultables (vue « Ancien
// système ») ; l'ancien moteur du navigateur continue de tourner tant que la
// bascule vers le moteur serveur v2 n'est pas validée.
//
//   Responsable / administrateur : Règles · Alertes · Rappels par poste ·
//                                  Ancien système
//   Technicien                   : « Mes alertes » (uniquement les siennes,
//                                  imposé par firestore.rules)
// ════════════════════════════════════════════════════════════════════════
(function () {
  'use strict';
  function C() { return MX.AlertRulesCore; }
  function esc(s) { return MX.esc(s); }

  var _view = 'regles';                 // regles | alertes | rappels | anciennes
  var _rules = null, _rulesErr = '';
  var _alerts = null, _alertsErr = '';
  var _cfg = { enabled: false };
  var _audit = null;
  var _alertFilter = 'open';
  var _subKey = '', _unsubs = [];
  var _edit = null;                     // { id, draft, errors, sim, simBusy, saving, fromLegacyId }
  var _sources = null, _sourcesBusy = false;
  var _taskSearch = '';

  function _isResp() { return !!(MX.Auth && MX.Auth.canSeeAll && MX.Auth.canSeeAll()); }
  function _me() { return (MX.state && MX.state.currentUser) || null; }
  function _visible() { return MX.state && MX.state.currentPage === 'alert-config'; }

  // ── Abonnements (selon le rôle) ──────────────────────────────────────
  function _stopSubs() { _unsubs.forEach(function (u) { try { u && u(); } catch (e) {} }); _unsubs = []; }
  function _ensureSubs() {
    var me = _me();
    var key = _isResp() ? 'resp' : (me && me.id ? 'tech:' + me.id : 'none');
    if (key === _subKey) return;
    _stopSubs(); _subKey = key;
    _rules = null; _alerts = null; _audit = null; _rulesErr = ''; _alertsErr = '';
    if (key === 'none') return;
    if (key === 'resp') {
      _unsubs.push(MX.DB.listenAlertRulesV2(function (l) { _rules = l; _rulesErr = ''; _soft(); }, function (e) { _rules = []; _rulesErr = _errMsg(e); _soft(); }));
      _unsubs.push(MX.DB.listenAlertsV2Config(function (c) { _cfg = c || { enabled: false }; _soft(); }));
      _unsubs.push(MX.DB.listenAlertRulesAudit(function (l) { _audit = l; _soft(); }));
      _unsubs.push(MX.DB.listenSupervisionAlerts(function (l) { _alerts = l; _alertsErr = ''; _publish(); _soft(); }, { onError: function (e) { _alerts = []; _alertsErr = _errMsg(e); _soft(); } }));
    } else {
      _unsubs.push(MX.DB.listenSupervisionAlerts(function (l) { _alerts = l; _alertsErr = ''; _publish(); _soft(); }, { userId: me.id, onError: function (e) { _alerts = []; _alertsErr = _errMsg(e); _soft(); } }));
    }
  }
  // Partage avec le tableau de bord (alerts-ui.js) et le badge du menu.
  function _publish() { MX.state.supAlerts = _alerts || []; if (MX.updAlertBadge) MX.updAlertBadge(); }
  // Rendu « doux » : jamais pendant l'édition d'une règle (pas de perte de saisie).
  function _soft() { if (_visible() && !_edit) render(); }
  function _errMsg(e) {
    var c = e && e.code ? String(e.code) : '';
    if (/permission/.test(c)) return 'Accès refusé par le serveur (droits insuffisants ou session à renouveler).';
    if (/failed-precondition/.test(c)) return 'Index Firestore manquant (déploiement des index requis).';
    return (e && e.message) || 'Erreur inconnue';
  }

  // ══════════════════════════════════════════════════════════════════════
  function render() {
    var el = document.getElementById('main-content');
    if (!el) return;
    _ensureSubs();
    if (!_isResp()) { el.innerHTML = _renderTech(); return; }
    if (_edit) { el.innerHTML = _renderEditor(); return; }
    var h = '<div class="acv2">';
    h += '<div class="acv2-hdr"><div class="pg-eye">SUPERVISION</div><div class="acv2-title">Configuration des alertes</div>';
    h += '<div class="acv2-sub">Règles de contrôle vérifiées par le serveur, à l\'heure de Paris, même si aucun écran Maintix n\'est ouvert.</div></div>';
    var openCnt = (_alerts || []).filter(function (a) { return C().OPEN_STATUSES.indexOf(a.status) >= 0; }).length;
    var tabs = [
      { id: 'regles', l: 'Règles', i: 'fa-sliders', n: (_rules || []).length },
      { id: 'alertes', l: 'Alertes', i: 'fa-bell', n: openCnt, hot: openCnt > 0 },
      { id: 'rappels', l: 'Rappels par poste', i: 'fa-clock' },
      { id: 'anciennes', l: 'Ancien système', i: 'fa-box-archive' },
    ];
    h += '<nav class="acv2-nav" role="tablist">';
    tabs.forEach(function (t) {
      var on = _view === t.id;
      h += '<button class="acv2-nav-btn' + (on ? ' on' : '') + '" role="tab" aria-selected="' + on + '" data-view="' + t.id + '" onclick="MX.Pages.AlertConfig._setView(\'' + t.id + '\')"><i class="fas ' + t.i + '"></i><span>' + t.l + '</span>'
        + (t.n ? '<b class="acv2-cnt' + (t.hot ? ' hot' : '') + '">' + t.n + '</b>' : '') + '</button>';
    });
    h += '</nav>';
    if (_view === 'alertes') h += _renderAlerts(true);
    else if (_view === 'rappels') h += _renderReminders();
    else if (_view === 'anciennes') h += _renderLegacy();
    else h += _renderRules();
    h += '</div>';
    el.innerHTML = h;
  }
  function _setView(v) { _view = v; render(); }

  // ── Vue Règles ───────────────────────────────────────────────────────
  function _renderEngineCard() {
    var on = _cfg && _cfg.enabled === true;
    var h = '<div class="acv2-engine' + (on ? ' on' : '') + '">';
    h += '<div class="acv2-engine-ico"><i class="fas ' + (on ? 'fa-circle-check' : 'fa-power-off') + '"></i></div>';
    h += '<div class="acv2-engine-txt"><b>Moteur serveur : ' + (on ? 'activé' : 'désactivé') + '</b>';
    h += '<span>' + (on
      ? 'Les règles actives sont contrôlées toutes les 5 minutes par le serveur.'
      : 'Les règles peuvent être préparées et simulées. Aucune alerte n\'est créée tant que le moteur n\'est pas activé — l\'ancien système reste en service.') + '</span></div>';
    h += '<button class="acv2-btn ' + (on ? 'ghost' : 'primary') + '" onclick="MX.Pages.AlertConfig._toggleEngine(' + (!on) + ')">' + (on ? 'Désactiver' : 'Activer') + '</button>';
    h += '</div>';
    return h;
  }

  function _renderRules() {
    var h = _renderEngineCard();
    h += '<div class="acv2-bar"><button class="acv2-btn primary" onclick="MX.Pages.AlertConfig._newRule()"><i class="fas fa-plus"></i> Nouvelle règle</button></div>';
    if (_rulesErr) h += '<div class="acv2-err">' + esc(_rulesErr) + '</div>';
    if (_rules === null) return h + '<div class="acv2-muted"><i class="fas fa-spinner fa-spin"></i> Chargement…</div>';
    if (!_rules.length) {
      h += '<div class="acv2-empty"><i class="fas fa-bell-slash"></i><b>Aucune règle pour le moment</b><span>Exemples : « Checklist matin — seuil 30 % — contrôle 10 h », « Relevé température — contrôle 11 h », « Analyse cuisine — contrôle 14 h ».</span></div>';
    } else {
      var list = _rules.slice().sort(function (a, b) { return String(a.controlTime || '').localeCompare(String(b.controlTime || '')) || String(a.name || '').localeCompare(String(b.name || ''), 'fr'); });
      h += '<div class="acv2-rules">';
      list.forEach(function (r) { h += _ruleCard(r); });
      h += '</div>';
    }
    h += _renderAudit();
    return h;
  }

  function _ruleCard(r) {
    var Co = C(), t = Co.TYPES[r.type] || { label: r.type, icon: 'fa-bell' };
    var dest = [];
    if (r.notifyTech !== false) dest.push('technicien concerné');
    if (r.notifyResp) dest.push('responsables');
    if ((r.notifyUserIds || []).length) dest.push((r.notifyUserIds || []).length + ' personne(s)');
    var off = r.active === false;
    var h = '<div class="acv2-rule lvl-' + esc(r.level || 'warning') + (off ? ' off' : '') + '" data-rule="' + esc(r.id) + '">';
    h += '<div class="acv2-rule-ico"><i class="fas ' + t.icon + '"></i></div>';
    h += '<div class="acv2-rule-body"><div class="acv2-rule-ttl">' + esc(Co.ruleSummary(r)) + '</div>';
    h += '<div class="acv2-rule-meta">' + esc(t.label) + ' · ' + esc(Co.daysLabel(r.days)) + ' · ' + esc(Co.LEVELS[r.level] || '') + ' · → ' + esc(dest.join(', ') || '—') + '</div></div>';
    h += '<div class="acv2-rule-acts">';
    h += '<button class="tog ' + (off ? 'off' : 'on') + '" aria-label="' + (off ? 'Activer' : 'Désactiver') + ' la règle" onclick="MX.Pages.AlertConfig._toggleRule(\'' + esc(r.id) + '\',' + off + ')"></button>';
    h += '<button class="acv2-icon" title="Simuler" aria-label="Simuler" onclick="MX.Pages.AlertConfig._simulateRule(\'' + esc(r.id) + '\')"><i class="fas fa-flask-vial"></i></button>';
    h += '<button class="acv2-icon" title="Modifier" aria-label="Modifier" onclick="MX.Pages.AlertConfig._editRule(\'' + esc(r.id) + '\')"><i class="fas fa-pen"></i></button>';
    h += '<button class="acv2-icon danger" title="Supprimer" aria-label="Supprimer" onclick="MX.Pages.AlertConfig._deleteRule(\'' + esc(r.id) + '\')"><i class="fas fa-trash"></i></button>';
    h += '</div></div>';
    return h;
  }

  function _renderAudit() {
    var LBL = { create: 'Création', update: 'Modification', delete: 'Suppression', activate: 'Activation', deactivate: 'Désactivation', engine_on: 'Moteur activé', engine_off: 'Moteur désactivé' };
    var h = '<details class="acv2-audit"><summary><i class="fas fa-clock-rotate-left"></i> Historique des modifications</summary>';
    if (!_audit) h += '<div class="acv2-muted">Chargement…</div>';
    else if (!_audit.length) h += '<div class="acv2-muted">Aucune modification enregistrée.</div>';
    else _audit.forEach(function (a) {
      var ch = a.changes && typeof a.changes === 'object' ? Object.keys(a.changes) : [];
      h += '<div class="acv2-audit-row"><b>' + esc(LBL[a.action] || a.action) + '</b> · ' + esc(a.ruleName || '') + (ch.length ? ' <small>(' + esc(ch.join(', ')) + ')</small>' : '')
        + '<span>' + _fmtTs(a.at) + ' · ' + esc(a.byName || '—') + '</span></div>';
    });
    h += '</details>';
    return h;
  }

  function _fmtTs(ts) {
    var ms = ts && ts.toMillis ? ts.toMillis() : (ts && ts.seconds ? ts.seconds * 1000 : (typeof ts === 'number' ? ts : null));
    if (!ms) return '—';
    try { return new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(ms)); }
    catch (e) { return new Date(ms).toLocaleString('fr-FR'); }
  }

  // ── Activation / suppression ─────────────────────────────────────────
  function _toggleEngine(on) {
    var body = on
      ? '<p class="acv2-p">Le serveur contrôlera les règles <b>actives</b> toutes les 5 minutes (heure de Paris) et créera les alertes correspondantes, avec notifications Maintix et push.</p>'
        + '<p class="acv2-p">Prérequis : fonctions serveur <code>alertsV2Tick</code> et <code>simulateAlertRule</code> déployées. Pensez à désactiver les anciennes règles équivalentes (vue « Ancien système ») pour éviter des alertes en double.</p>'
      : '<p class="acv2-p">Plus aucune nouvelle alerte ne sera créée par le serveur. Les règles et l\'historique des alertes sont conservés.</p>';
    MX.showModal({ title: on ? 'Activer le moteur serveur ?' : 'Désactiver le moteur serveur ?', sub: '', body: body, actions: [
      { label: 'Annuler', cls: 'cancel' },
      { label: on ? 'Activer' : 'Désactiver', cls: on ? 'confirm' : 'danger', fn: function () {
        MX.DB.setAlertsV2Enabled(on).then(function () { MX.toast(on ? 'Moteur serveur activé' : 'Moteur serveur désactivé'); })
          .catch(function (e) { MX.toast(_errMsg(e), true); });
      } },
    ] });
  }
  function _findRule(id) { return (_rules || []).find(function (r) { return r.id === id; }); }
  function _toggleRule(id, active) {
    var r = _findRule(id); if (!r) return;
    MX.DB.setAlertRuleV2Active(id, r.name, active).catch(function (e) { MX.toast(_errMsg(e), true); });
  }
  function _deleteRule(id) {
    var r = _findRule(id); if (!r) return;
    MX.showModal({ title: 'Supprimer la règle ?', sub: esc(r.name || ''), body: '<p class="acv2-p">La règle ne sera plus contrôlée. Les alertes déjà créées et l\'historique des modifications sont conservés.</p>', actions: [
      { label: 'Annuler', cls: 'cancel' },
      { label: 'Supprimer', cls: 'danger', fn: function () {
        MX.DB.deleteAlertRuleV2(id, r.name).then(function () { MX.toast('Règle supprimée'); }).catch(function (e) { MX.toast(_errMsg(e), true); });
      } },
    ] });
  }

  // ── Simulation (aucune écriture, aucune notification réelle) ────────
  function _simHtml(res) {
    if (!res) return '';
    if (res.error) return '<div class="acv2-err">' + esc(res.error) + '</div>';
    if (res.ok === false) return '<div class="acv2-err">' + esc((res.errors || []).join(' ')) + '</div>';
    var h = '<div class="acv2-sim">';
    h += '<div class="acv2-sim-head"><i class="fas fa-flask-vial"></i> Simulation au ' + esc(res.at ? res.at.dateStr.split('-').reverse().join('/') + ' à ' + res.at.hhmm : '') + ' — aucune alerte réelle envoyée</div>';
    var notes = [];
    if (!res.appliesToday) notes.push('La règle ne s\'applique pas aujourd\'hui (jour non sélectionné).');
    if (!res.controlReached) notes.push('L\'heure de contrôle n\'est pas encore atteinte : résultat « si le contrôle avait lieu maintenant ».');
    if (!res.engineEnabled) notes.push('Le moteur serveur est désactivé : aucune alerte ne serait créée pour l\'instant.');
    notes.forEach(function (n) { h += '<div class="acv2-sim-note">' + esc(n) + '</div>'; });
    if (!res.alerts || !res.alerts.length) h += '<div class="acv2-sim-ok"><i class="fas fa-circle-check"></i> Aucune alerte ne serait déclenchée (' + (res.okCount || 0) + ' élément(s) conforme(s)).</div>';
    else {
      h += '<div class="acv2-sim-cnt">' + res.alerts.length + ' alerte(s) seraient créées :</div>';
      res.alerts.forEach(function (a) {
        h += '<div class="acv2-sim-alert"><b>' + esc(a.message) + '</b><span>Destinataires : ' + esc((a.recipients || []).join(', ') || 'aucun') + '</span></div>';
      });
    }
    if (res.skipped && res.skipped.length) {
      h += '<details class="acv2-sim-skip"><summary>' + res.skipped.length + ' élément(s) non contrôlé(s)</summary>';
      res.skipped.forEach(function (s) { h += '<div>' + esc(s.subjectLabel) + ' — ' + esc(s.reason) + '</div>'; });
      h += '</details>';
    }
    h += '</div>';
    return h;
  }
  function _simulateRule(id) {
    var r = _findRule(id); if (!r) return;
    MX.showModal({ title: 'Simulation', sub: esc(r.name || ''), body: '<div class="acv2-muted"><i class="fas fa-spinner fa-spin"></i> Évaluation en cours sur les données du jour…</div>', actions: [{ label: 'Fermer', cls: 'cancel' }] });
    MX.DB.simulateAlertRule(Object.assign({ id: r.id }, C().normalizeRule(r).rule)).then(function (res) {
      MX.showModal({ title: 'Simulation', sub: esc(r.name || ''), body: _simHtml(res), actions: [{ label: 'Fermer', cls: 'cancel' }] });
    }).catch(function (e) {
      MX.showModal({ title: 'Simulation', sub: esc(r.name || ''), body: _simHtml({ error: _simErr(e) }), actions: [{ label: 'Fermer', cls: 'cancel' }] });
    });
  }
  function _simErr(e) {
    var c = String((e && e.code) || '');
    if (/not-found|unavailable|internal/.test(c)) return 'Simulation indisponible : la fonction serveur simulateAlertRule n\'est pas (encore) déployée ou injoignable.';
    if (/permission|unauthenticated/.test(c)) return 'Simulation refusée : réservée aux responsables et administrateurs (session à renouveler ?).';
    return (e && e.message) || 'Erreur inconnue';
  }

  // ══════════════════════════════════════════════════════════════════════
  // ÉDITEUR DE RÈGLE (plein écran, mobile d'abord)
  // ══════════════════════════════════════════════════════════════════════
  var DEFAULT = { name: '', type: 'checklist_progress', controlTime: '10:00', days: ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'],
    level: 'warning', active: true, slotKeys: [], threshold: 30, tasks: [], readings: [], missionScope: 'today', targetMode: 'on_duty',
    targetUserIds: [], notifyTech: true, notifyResp: false, notifyUserIds: [], message: '' };
  function _clone(o) { return JSON.parse(JSON.stringify(o)); }
  function _openEditor(id, draft, fromLegacyId) {
    _edit = { id: id || null, draft: draft, errors: [], sim: null, simBusy: false, saving: false, fromLegacyId: fromLegacyId || null, orig: id ? _clone(draft) : null };
    _taskSearch = '';
    _loadSources();
    render();
    window.scrollTo && window.scrollTo(0, 0);
  }
  function _newRule() { _openEditor(null, _clone(DEFAULT)); }
  function _editRule(id) {
    var r = _findRule(id); if (!r) return;
    var d = _clone(DEFAULT);
    Object.keys(d).forEach(function (k) { if (r[k] !== undefined && r[k] !== null) d[k] = _clone(r[k]); });
    if (r.threshold === null || r.threshold === undefined) d.threshold = 30;
    _openEditor(id, d);
  }
  function _loadSources() {
    if (_sources || _sourcesBusy) return;
    _sourcesBusy = true;
    MX.DB.getAlertRuleSources().then(function (s) { _sources = s; _sourcesBusy = false; if (_edit && _visible()) render(); })
      .catch(function () { _sources = { templates: [], meters: [], circuits: [], rooms: [] }; _sourcesBusy = false; if (_edit && _visible()) render(); });
  }
  function _cancelEdit() { _edit = null; render(); }

  function _slotOptions() {
    var out = [{ key: 'legacy:matin', label: 'Matin' }, { key: 'legacy:journee', label: 'Journée' }, { key: 'legacy:soir', label: 'Soir' }];
    ((_sources && _sources.templates) || []).forEach(function (t) { out.push({ key: 'tpl:' + t.id, label: t.name || 'Créneau', tpl: true }); });
    return out;
  }
  // Tâches connues : modèles de créneaux + checklist de la semaine (ancien
  // système), dédoublonnées par libellé.
  function _taskOptions() {
    var seen = {}, out = [];
    function add(id, text, where) {
      var k = C().normText(text); if (!k || seen[k]) { if (seen[k] && where && seen[k].where.indexOf(where) < 0) seen[k].where.push(where); return; }
      seen[k] = { id: id, text: text, where: where ? [where] : [] }; out.push(seen[k]);
    }
    ((_sources && _sources.templates) || []).forEach(function (t) { (t.tasks || []).forEach(function (x) { add(x.id, x.text, t.name); }); });
    var tasks = (MX.state && MX.state.tasks) || {};
    Object.keys(tasks).forEach(function (k) { (tasks[k] || []).forEach(function (x) { add(x.id, x.text, (k.split('_')[1] || '')); }); });
    return out.sort(function (a, b) { return a.text.localeCompare(b.text, 'fr'); });
  }
  function _techs() {
    return ((MX.state && MX.state.users) || []).filter(function (u) { return u && u.name && u.archived !== true; })
      .sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'fr'); });
  }

  function _chip(on, label, onclick, extra) {
    return '<button type="button" class="acv2-chip' + (on ? ' on' : '') + '" aria-pressed="' + on + '" onclick="' + onclick + '"' + (extra || '') + '>' + label + '</button>';
  }

  function _renderEditor() {
    var Co = C(), d = _edit.draft, A = 'MX.Pages.AlertConfig.';
    var h = '<div class="acv2 acv2-ed">';
    h += '<div class="acv2-ed-top"><button class="acv2-icon" aria-label="Retour" onclick="' + A + '_cancelEdit()"><i class="fas fa-arrow-left"></i></button>';
    h += '<div class="acv2-title">' + (_edit.id ? 'Modifier la règle' : 'Nouvelle règle') + '</div></div>';
    if (_edit.fromLegacyId) h += '<div class="acv2-info"><i class="fas fa-circle-info"></i> Conversion d\'une ancienne règle : vérifiez les éléments surveillés. La nouvelle règle est créée <b>inactive</b> ; l\'ancienne n\'est pas modifiée.</div>';

    h += '<div class="acv2-field"><label for="acv2-name">Nom de la règle</label><input id="acv2-name" class="fi" maxlength="80" placeholder="Ex : Checklist matin" value="' + esc(d.name) + '" oninput="' + A + '_set(\'name\',this.value)"></div>';

    h += '<div class="acv2-field"><label>Type de contrôle</label><div class="acv2-types">';
    Object.keys(Co.TYPES).forEach(function (k) {
      var t = Co.TYPES[k];
      h += '<button type="button" class="acv2-type' + (d.type === k ? ' on' : '') + '" data-type="' + k + '" aria-pressed="' + (d.type === k) + '" onclick="' + A + '_setType(\'' + k + '\')"><i class="fas ' + t.icon + '"></i><span>' + esc(t.label) + '</span></button>';
    });
    h += '</div></div>';

    h += '<div class="acv2-row2"><div class="acv2-field"><label for="acv2-time">Heure de contrôle</label><input id="acv2-time" class="fi" type="time" value="' + esc(d.controlTime) + '" onchange="' + A + '_set(\'controlTime\',this.value)"></div>';
    h += '<div class="acv2-field"><label>Niveau</label><div class="acv2-chips">';
    Object.keys(Co.LEVELS).forEach(function (l) { h += _chip(d.level === l, esc(Co.LEVELS[l]), A + '_setRender(\'level\',\'' + l + '\')', ' data-level="' + l + '"'); });
    h += '</div></div></div>';

    h += '<div class="acv2-field"><label>Jours d\'application</label><div class="acv2-chips">';
    Co.DAY_IDS.forEach(function (dd) { h += _chip(d.days.indexOf(dd) >= 0, Co.DAY_SHORT[dd], A + '_toggleList(\'days\',\'' + dd + '\')', ' data-day="' + dd + '"'); });
    h += '<span class="acv2-sep"></span>' + _chip(false, 'Tous', A + '_setDays(\'all\')') + _chip(false, 'Lun–Ven', A + '_setDays(\'week\')') + _chip(false, 'Week-end', A + '_setDays(\'we\')');
    h += '</div></div>';

    // ── Paramètres propres au type ──
    if (d.type === 'checklist_progress') {
      h += '<div class="acv2-field"><label for="acv2-thr">Seuil de progression attendu à l\'heure de contrôle</label><div class="acv2-thr">';
      h += '<input id="acv2-thr-range" type="range" min="1" max="100" value="' + esc(d.threshold) + '" oninput="' + A + '_setThr(this.value)" aria-label="Seuil">';
      h += '<input id="acv2-thr" class="fi" type="number" min="1" max="100" inputmode="numeric" value="' + esc(d.threshold) + '" oninput="' + A + '_setThr(this.value)"><span>%</span></div>';
      h += '<div class="acv2-help">Exemple : technicien en poste à 8 h, contrôle à 10 h, seuil 30 % : une progression de 20 % déclenche une alerte.</div></div>';
    }
    if (d.type === 'checklist_progress' || d.type === 'checklist_not_started' || d.type === 'task_missing') {
      h += '<div class="acv2-field"><label>Créneaux concernés</label><div class="acv2-chips">';
      h += _chip(!d.slotKeys.length, 'Tous les créneaux', A + '_clearList(\'slotKeys\')');
      _slotOptions().forEach(function (o) { h += _chip(d.slotKeys.indexOf(o.key) >= 0, esc(o.label) + (o.tpl ? ' <small>modèle</small>' : ''), A + '_toggleList(\'slotKeys\',' + esc(JSON.stringify(o.key)) + ')'); });
      h += '</div>' + (_sourcesBusy ? '<div class="acv2-help"><i class="fas fa-spinner fa-spin"></i> Chargement des modèles…</div>' : '') + '</div>';
    }
    if (d.type === 'task_missing') {
      var opts = _taskOptions(), q = C().normText(_taskSearch);
      h += '<div class="acv2-field"><label>Tâches à contrôler (analyses…)</label>';
      if (d.tasks.length) {
        h += '<div class="acv2-chips">';
        d.tasks.forEach(function (t, i) { h += '<span class="acv2-chip on">' + esc(t.text || t.id) + ' <button type="button" class="acv2-x" aria-label="Retirer" onclick="' + A + '_removeTask(' + i + ')">×</button></span>'; });
        h += '</div>';
      }
      h += '<input id="acv2-tq" class="fi" placeholder="Rechercher une tâche (ex : analyse)…" value="' + esc(_taskSearch) + '" oninput="' + A + '_taskSearch(this.value)">';
      h += '<div id="acv2-tlist" class="acv2-tlist">' + _taskListHtml(opts, q) + '</div></div>';
    }
    if (d.type === 'reading_missing') {
      var s = _sources || { meters: [], circuits: [], rooms: [] };
      function group(kind, title, list) {
        var g = '<div class="acv2-sub-ttl">' + title + '</div><div class="acv2-chips">';
        if (!list.length) g += '<span class="acv2-muted">' + (_sources ? 'Aucun élément' : 'Chargement…') + '</span>';
        list.forEach(function (x) {
          var on = d.readings.some(function (r) { return r.kind === kind && r.id === x.id; });
          g += _chip(on, esc(x.name || x.label || x.id), A + '_toggleReading(\'' + kind + '\',' + esc(JSON.stringify(x.id)) + ',' + esc(JSON.stringify(String(x.name || x.label || x.id))) + ')');
        });
        return g + '</div>';
      }
      h += '<div class="acv2-field"><label>Relevés à contrôler</label>';
      h += group('cso', 'Compteurs', s.meters || []) + group('circuit', 'Installations (CTA / VC…)', s.circuits || []) + group('room', 'Zones thermiques', s.rooms || []);
      h += '<div class="acv2-help">Une alerte est créée pour chaque relevé non saisi dans la journée à l\'heure de contrôle.</div></div>';
      h += '<div class="acv2-field"><label>Technicien responsable du relevé</label><div class="acv2-chips">';
      h += _chip(d.targetMode === 'on_duty', 'Techniciens en poste ce jour-là', A + '_setRender(\'targetMode\',\'on_duty\')');
      h += _chip(d.targetMode === 'users', 'Techniciens désignés', A + '_setRender(\'targetMode\',\'users\')');
      h += '</div>';
      if (d.targetMode === 'users') {
        h += '<div class="acv2-chips">';
        _techs().filter(function (u) { return !C().isResponsable(u); }).forEach(function (u) { h += _chip(d.targetUserIds.indexOf(u.id) >= 0, esc(u.name), A + '_toggleList(\'targetUserIds\',' + esc(JSON.stringify(u.id)) + ')'); });
        h += '</div>';
      }
      h += '</div>';
    }
    if (d.type === 'mission_late') {
      h += '<div class="acv2-field"><label>Missions contrôlées</label><div class="acv2-chips">';
      h += _chip(d.missionScope === 'today', 'Échéance aujourd\'hui', A + '_setRender(\'missionScope\',\'today\')');
      h += _chip(d.missionScope === 'overdue', 'Échéance aujourd\'hui ou dépassée', A + '_setRender(\'missionScope\',\'overdue\')');
      h += '</div><div class="acv2-help">Missions assignées, non terminées à l\'heure de contrôle. Les dates limites des missions ne sont pas modifiées.</div></div>';
    }

    h += '<div class="acv2-field"><label>Destinataires</label><div class="acv2-chips">';
    h += _chip(d.notifyTech, '<i class="fas fa-user-gear"></i> Technicien concerné', A + '_toggleBool(\'notifyTech\')');
    h += _chip(d.notifyResp, '<i class="fas fa-user-tie"></i> Responsables', A + '_toggleBool(\'notifyResp\')');
    h += '</div><details class="acv2-more"' + (d.notifyUserIds.length ? ' open' : '') + '><summary>Autres personnes (' + d.notifyUserIds.length + ')</summary><div class="acv2-chips">';
    _techs().forEach(function (u) { h += _chip(d.notifyUserIds.indexOf(u.id) >= 0, esc(u.name), A + '_toggleList(\'notifyUserIds\',' + esc(JSON.stringify(u.id)) + ')'); });
    h += '</div></details></div>';

    h += '<div class="acv2-field"><label for="acv2-msg">Message complémentaire <small>(facultatif)</small></label><input id="acv2-msg" class="fi" maxlength="200" value="' + esc(d.message) + '" oninput="' + A + '_set(\'message\',this.value)"></div>';
    h += '<div class="acv2-field acv2-activerow"><label>Règle active</label><button class="tog ' + (d.active ? 'on' : 'off') + '" aria-label="Activer / désactiver" onclick="' + A + '_toggleBool(\'active\')"></button></div>';

    h += '<div class="acv2-preview"><i class="fas fa-eye"></i> ' + esc(C().ruleSummary(C().normalizeRule(d).rule)) + '</div>';
    if (_edit.errors.length) h += '<div class="acv2-err" role="alert">' + _edit.errors.map(esc).join('<br>') + '</div>';
    h += '<div id="acv2-sim-box">' + (_edit.simBusy ? '<div class="acv2-muted"><i class="fas fa-spinner fa-spin"></i> Simulation…</div>' : _simHtml(_edit.sim)) + '</div>';

    h += '<div class="acv2-ed-acts">';
    h += '<button class="acv2-btn ghost" onclick="' + A + '_cancelEdit()">Annuler</button>';
    h += '<button class="acv2-btn ghost" onclick="' + A + '_simulateDraft()"' + (_edit.simBusy ? ' disabled' : '') + '><i class="fas fa-flask-vial"></i> Simuler</button>';
    h += '<button class="acv2-btn primary" id="acv2-save" onclick="' + A + '_save()"' + (_edit.saving ? ' disabled' : '') + '><i class="fas fa-check"></i> Enregistrer</button>';
    h += '</div></div>';
    return h;
  }

  function _taskListHtml(opts, q) {
    var d = _edit.draft, A = 'MX.Pages.AlertConfig.';
    var list = opts.filter(function (o) { return !q || C().normText(o.text).indexOf(q) >= 0; }).slice(0, 40);
    if (!list.length) return '<div class="acv2-muted">' + (opts.length ? 'Aucune tâche ne correspond.' : 'Aucune tâche connue (modèles de créneaux / checklist).') + '</div>';
    var h = '';
    list.forEach(function (o) {
      var on = d.tasks.some(function (t) { return C().normText(t.text) === C().normText(o.text); });
      h += '<button type="button" class="acv2-topt' + (on ? ' on' : '') + '" onclick="' + A + '_toggleTask(' + esc(JSON.stringify(o.id || '')) + ',' + esc(JSON.stringify(o.text)) + ')"><i class="fas ' + (on ? 'fa-square-check' : 'fa-square') + '"></i><span>' + esc(o.text) + (o.where.length ? '<small>' + esc(o.where.join(', ')) + '</small>' : '') + '</span></button>';
    });
    return h;
  }

  // ── Modifications du brouillon ───────────────────────────────────────
  function _set(k, v) { if (_edit) { _edit.draft[k] = v; _edit.errors = []; _refreshPreview(); } }
  function _refreshPreview() {
    var p = document.querySelector('.acv2-preview');
    if (p) p.innerHTML = '<i class="fas fa-eye"></i> ' + esc(C().ruleSummary(C().normalizeRule(_edit.draft).rule));
  }
  function _setRender(k, v) { if (_edit) { _edit.draft[k] = v; _edit.errors = []; _edit.sim = null; render(); } }
  function _setType(t) {
    if (!_edit) return;
    _edit.draft.type = t; _edit.errors = []; _edit.sim = null;
    if (t === 'checklist_progress' && !(_edit.draft.threshold >= 1)) _edit.draft.threshold = 30;
    render();
  }
  function _setThr(v) {
    if (!_edit) return;
    var n = parseInt(v, 10);
    _edit.draft.threshold = isNaN(n) ? '' : Math.max(1, Math.min(100, n));
    var a = document.getElementById('acv2-thr'), b = document.getElementById('acv2-thr-range');
    if (a && document.activeElement !== a) a.value = _edit.draft.threshold;
    if (b && document.activeElement !== b) b.value = _edit.draft.threshold;
    _refreshPreview();
  }
  function _toggleList(k, v) {
    if (!_edit) return;
    var l = _edit.draft[k] || [], i = l.indexOf(v);
    if (i >= 0) l.splice(i, 1); else l.push(v);
    _edit.draft[k] = l; _edit.errors = []; _edit.sim = null; render();
  }
  function _clearList(k) { if (_edit) { _edit.draft[k] = []; _edit.sim = null; render(); } }
  function _setDays(m) {
    if (!_edit) return;
    var D = C().DAY_IDS;
    _edit.draft.days = m === 'all' ? D.slice() : m === 'week' ? D.slice(0, 5) : D.slice(5);
    _edit.sim = null; render();
  }
  function _toggleBool(k) { if (_edit) { _edit.draft[k] = !_edit.draft[k]; _edit.errors = []; render(); } }
  function _toggleReading(kind, id, label) {
    if (!_edit) return;
    var l = _edit.draft.readings, i = l.findIndex(function (r) { return r.kind === kind && r.id === id; });
    if (i >= 0) l.splice(i, 1); else l.push({ kind: kind, id: id, label: label });
    _edit.errors = []; _edit.sim = null; render();
  }
  function _toggleTask(id, text) {
    if (!_edit) return;
    var l = _edit.draft.tasks, i = l.findIndex(function (t) { return C().normText(t.text) === C().normText(text); });
    if (i >= 0) l.splice(i, 1); else l.push({ id: id, text: text });
    _edit.errors = []; _edit.sim = null; render();
  }
  function _removeTask(i) { if (_edit) { _edit.draft.tasks.splice(i, 1); _edit.sim = null; render(); } }
  function _taskSearchFn(v) {
    _taskSearch = String(v || '');
    var box = document.getElementById('acv2-tlist');
    if (box) box.innerHTML = _taskListHtml(_taskOptions(), C().normText(_taskSearch));
  }

  function _simulateDraft() {
    if (!_edit) return;
    var n = C().normalizeRule(_edit.draft);
    if (!n.ok) { _edit.errors = n.errors; render(); return; }
    _edit.simBusy = true; _edit.sim = null; render();
    var ed = _edit;
    MX.DB.simulateAlertRule(Object.assign({ id: ed.id || 'brouillon' }, n.rule)).then(function (res) {
      ed.simBusy = false; ed.sim = res; if (_edit === ed) render();
    }).catch(function (e) {
      ed.simBusy = false; ed.sim = { error: _simErr(e) }; if (_edit === ed) render();
    });
  }

  function _diff(a, b) {
    var out = {};
    Object.keys(b).forEach(function (k) {
      var x = JSON.stringify(a ? a[k] : undefined), y = JSON.stringify(b[k]);
      if (x !== y) out[k] = [String(x === undefined ? '' : x).slice(0, 100), String(y).slice(0, 100)];
    });
    return out;
  }
  function _save() {
    if (!_edit || _edit.saving) return;
    var n = C().normalizeRule(_edit.draft);
    if (!n.ok) { _edit.errors = n.errors; render(); return; }
    var rule = n.rule;
    if (_edit.fromLegacyId && !_edit.id) rule.active = false;
    var ed = _edit;
    ed.saving = true; render();
    var orig = ed.orig ? C().normalizeRule(ed.orig).rule : null;
    MX.DB.saveAlertRuleV2(ed.id, rule, _diff(orig, rule), ed.fromLegacyId).then(function () {
      MX.toast(ed.id ? 'Règle mise à jour ✓' : (rule.active ? 'Règle créée ✓' : 'Règle créée (inactive) ✓'));
      if (_edit === ed) { _edit = null; _view = 'regles'; render(); }
    }).catch(function (e) {
      ed.saving = false; ed.errors = [_errMsg(e)]; if (_edit === ed) render();
    });
  }

  // ══════════════════════════════════════════════════════════════════════
  // ALERTES (responsable : toutes ; technicien : les siennes)
  // ══════════════════════════════════════════════════════════════════════
  function _renderAlerts(resp) {
    var Co = C();
    var h = '';
    if (_alertsErr) h += '<div class="acv2-err">' + esc(_alertsErr) + '</div>';
    if (_alerts === null) return h + '<div class="acv2-muted"><i class="fas fa-spinner fa-spin"></i> Chargement…</div>';
    var all = _alerts;
    var F = {
      open: function (a) { return Co.OPEN_STATUSES.indexOf(a.status) >= 0; },
      resolue: function (a) { return a.status === 'resolue'; },
      ignoree: function (a) { return a.status === 'ignoree'; },
      all: function () { return true; },
    };
    var LBL = { open: 'À traiter', resolue: 'Résolues', ignoree: 'Ignorées', all: 'Toutes' };
    h += '<div class="acv2-chips acv2-filters">';
    Object.keys(F).forEach(function (k) {
      if (k === 'ignoree' && !resp && !all.some(F.ignoree)) return;
      h += _chip(_alertFilter === k, LBL[k] + ' <b>' + all.filter(F[k]).length + '</b>', 'MX.Pages.AlertConfig._setFilter(\'' + k + '\')', ' data-filter="' + k + '"');
    });
    h += '</div>';
    var list = all.filter(F[_alertFilter] || F.open);
    if (!list.length) {
      return h + '<div class="acv2-empty"><i class="fas fa-circle-check" style="color:var(--green)"></i><b>' + (_alertFilter === 'open' ? 'Aucune alerte à traiter' : 'Aucune alerte') + '</b></div>';
    }
    h += '<div class="acv2-alerts">';
    list.forEach(function (a) { h += _alertCard(a, resp); });
    h += '</div>';
    return h;
  }

  function _alertCard(a, resp) {
    var Co = C(), A = 'MX.Pages.AlertConfig.';
    var st = a.status || 'nouvelle';
    var h = '<div class="acv2-alert lvl-' + esc(a.level || 'warning') + ' st-' + esc(st) + '" data-alert="' + esc(a.id) + '">';
    h += '<div class="acv2-alert-top"><span class="acv2-st st-' + esc(st) + '">' + esc(Co.STATUSES[st] || st) + '</span>';
    h += '<span class="acv2-alert-when">' + esc((a.dateStr || '').split('-').reverse().join('/')) + ' · contrôle ' + esc(a.controlTime || '') + '</span></div>';
    h += '<div class="acv2-alert-ttl">' + esc(a.ruleName || 'Alerte') + '</div>';
    h += '<div class="acv2-alert-msg">' + esc(a.message || '') + '</div>';
    if (resp) h += '<div class="acv2-alert-who"><i class="fas fa-user"></i> ' + esc((a.targetUserNames || []).join(', ') || 'aucun technicien ciblé') + '</div>';
    if (a.resolutionNote) h += '<div class="acv2-alert-note">« ' + esc(a.resolutionNote) + ' »</div>';
    var acts = [];
    if (Co.OPEN_STATUSES.indexOf(st) >= 0) {
      if (st === 'nouvelle') acts.push(['vue', 'fa-eye', 'Vue']);
      if (st !== 'en_cours') acts.push(['en_cours', 'fa-person-running', 'En cours']);
      acts.push(['resolue', 'fa-check', 'Résolue']);
      if (resp) acts.push(['ignoree', 'fa-ban', 'Ignorer']);
    } else if (resp && st === 'ignoree') {
      acts.push(['en_cours', 'fa-rotate-left', 'Rouvrir']);
    }
    if (acts.length) {
      h += '<div class="acv2-alert-acts">';
      acts.forEach(function (x) { h += '<button class="acv2-btn sm ' + (x[0] === 'resolue' ? 'primary' : 'ghost') + '" data-act="' + x[0] + '" onclick="' + A + '_setStatus(\'' + esc(a.id) + '\',\'' + x[0] + '\')"><i class="fas ' + x[1] + '"></i> ' + x[2] + '</button>'; });
      h += '</div>';
    }
    var ev = a.events || [];
    if (ev.length) {
      h += '<details class="acv2-ev"><summary>Historique (' + ev.length + ')</summary>';
      ev.forEach(function (e) { h += '<div>' + esc(Co.STATUSES[e.status] || e.status) + ' · ' + esc(e.by || '') + ' · ' + _fmtTs(e.atMs) + (e.note ? ' — ' + esc(e.note) : '') + '</div>'; });
      h += '</details>';
    }
    h += '</div>';
    return h;
  }
  function _setFilter(f) { _alertFilter = f; render(); }
  function _setStatus(id, status) {
    function go(note) {
      MX.DB.setSupervisionAlertStatus(id, status, note).then(function () {
        MX.toast('Alerte : ' + (C().STATUSES[status] || status));
      }).catch(function (e) { MX.toast(_errMsg(e), true); });
    }
    if (status === 'resolue' || status === 'ignoree') {
      MX.showModal({ title: status === 'resolue' ? 'Marquer comme résolue' : 'Ignorer l\'alerte', sub: '',
        body: '<label class="acv2-lbl" for="acv2-note">Commentaire (facultatif)</label><input id="acv2-note" class="fi" maxlength="200" placeholder="' + (status === 'resolue' ? 'Ex : relevé saisi, tâche faite…' : 'Motif') + '">',
        actions: [{ label: 'Annuler', cls: 'cancel' }, { label: 'Confirmer', cls: status === 'resolue' ? 'confirm' : 'danger', fn: function () {
          var inp = document.getElementById('acv2-note'); go(inp ? inp.value : '');
        } }] });
      return;
    }
    go('');
  }

  // ── Technicien : « Mes alertes » ─────────────────────────────────────
  function _renderTech() {
    var h = '<div class="acv2">';
    h += '<div class="acv2-hdr"><div class="pg-eye">ALERTES</div><div class="acv2-title">Mes alertes</div>';
    h += '<div class="acv2-sub">Alertes créées par les règles de supervision et qui vous concernent.</div></div>';
    if (!_me()) h += '<div class="acv2-muted">Connectez-vous pour voir vos alertes.</div>';
    else h += _renderAlerts(false);
    return h + '</div>';
  }

  // ══════════════════════════════════════════════════════════════════════
  // RAPPELS PAR POSTE (config/alerts, fonction serveur slotReminders —
  // inchangés : simplement déplacés depuis l'ancien onglet « Alertes »)
  // ══════════════════════════════════════════════════════════════════════
  function _renderReminders() {
    var S = MX.SLOTS || {};
    var cfgAll = (MX.state && MX.state.alerts) || {};
    var h = '<div class="acv2-card"><div class="acv2-card-ttl">Rappels push par poste</div>';
    h += '<div class="acv2-help" style="margin-bottom:10px">Notification envoyée aux techniciens du poste à l\'heure choisie s\'il reste des tâches (fonctionnement inchangé).</div>';
    ['matin', 'journee', 'soir'].forEach(function (sl) {
      var s = S[sl] || { l: sl, e: '' }, cfg = cfgAll[sl] || {};
      h += '<div class="acv2-rem" data-slot="' + sl + '"><div class="acv2-rem-l"><b>' + esc(s.e || '') + ' ' + esc(s.l) + '</b><span>' + (cfg.active ? 'Rappel actif' : 'Désactivé') + '</span></div>';
      h += '<input class="fi acv2-rem-time" type="time" aria-label="Heure du rappel ' + esc(s.l) + '" value="' + esc(cfg.deadline || '') + '" onchange="MX.Pages.AlertConfig._remSet(\'' + sl + '\',\'deadline\',this.value)">';
      h += '<button class="tog ' + (cfg.active ? 'on' : 'off') + '" aria-label="Activer le rappel ' + esc(s.l) + '" onclick="MX.Pages.AlertConfig._remSet(\'' + sl + '\',\'active\',' + (!cfg.active) + ')"></button></div>';
    });
    return h + '</div>';
  }
  function _remSet(sl, k, v) {
    if (!MX.state.alerts) MX.state.alerts = {};
    var prev = JSON.parse(JSON.stringify(MX.state.alerts));
    if (!MX.state.alerts[sl]) MX.state.alerts[sl] = {};
    MX.state.alerts[sl][k] = v;
    render();
    MX.DB.saveAlerts(MX.state.alerts).then(function () { MX.toast('Rappel enregistré ✓'); }).catch(function (e) {
      MX.state.alerts = prev; render();
      MX.toast(/permission/.test(String(e && e.code)) ? 'Enregistrement refusé : réglage réservé à l\'administrateur.' : 'Erreur d\'enregistrement', true);
    });
  }

  // ══════════════════════════════════════════════════════════════════════
  // ANCIEN SYSTÈME (consultation, désactivation, conversion — rien supprimé)
  // ══════════════════════════════════════════════════════════════════════
  var _LEG_CONV = { pct10: 10, pct20: 20, pct30: 30, pct50: 50 };
  function _legacyToDraft(r) {
    var w = r.wizardMeta || {}, d = _clone(DEFAULT);
    d.name = String(r.name || 'Règle convertie').slice(0, 80);
    d.level = C().LEVELS[r.level] ? r.level : 'warning';
    var tc = (r.conditions || []).find(function (c) { return c.type === 'time_after'; });
    if (tc && /^\d{2}:\d{2}$/.test(tc.value || '')) d.controlTime = tc.value;
    var recs = w.recs || [];
    d.notifyTech = recs.indexOf('tech') >= 0;
    d.notifyResp = recs.indexOf('resp') >= 0 || recs.indexOf('team') >= 0;
    if (!d.notifyTech && !d.notifyResp) d.notifyResp = true;
    if (w.type === 'checklist' && _LEG_CONV[w.cond]) { d.type = 'checklist_progress'; d.threshold = _LEG_CONV[w.cond]; }
    else if (w.type === 'checklist' && w.cond === 'idle') d.type = 'checklist_not_started';
    else if (w.type === 'compteur' && w.cond === 'no_reading') d.type = 'reading_missing';
    else if (w.type === 'mission' && (w.cond === 'urgent_late' || w.cond === 'not_started')) { d.type = 'mission_late'; d.missionScope = 'overdue'; }
    else return null;
    if (w.slot && (d.type === 'checklist_progress' || d.type === 'checklist_not_started')) d.slotKeys = ['legacy:' + w.slot];
    d.active = false;
    return d;
  }
  function _convert(id) {
    var r = ((MX.state && MX.state.alertRules) || []).find(function (x) { return x.id === id; });
    if (!r) return;
    var d = _legacyToDraft(r);
    if (!d) { MX.toast('Pas d\'équivalent automatique : créez la règle manuellement.', true); return; }
    _openEditor(null, d, id);
  }
  function _legacyToggle(id, active) {
    MX.DB.updateAlertRule(id, { active: active }).catch(function (e) { MX.toast(_errMsg(e), true); });
  }
  function _legacyAck(id) { MX.DB.acknowledgeAlert(id).catch(function (e) { MX.toast(_errMsg(e), true); }); }

  function _renderLegacy() {
    var rules = (MX.state && MX.state.alertRules) || [];
    var trig = ((MX.state && MX.state.triggeredAlerts) || []).slice().sort(function (a, b) { return ((b.ts && b.ts.seconds) || 0) - ((a.ts && a.ts.seconds) || 0); });
    var conv = {};
    (_rules || []).forEach(function (r) { if (r.fromLegacyId) conv[r.fromLegacyId] = r; });
    var h = '<div class="acv2-info"><i class="fas fa-circle-info"></i> Ancien moteur : calculé dans les navigateurs ouverts. Il reste actif jusqu\'à la bascule. Rien n\'est supprimé : désactivez une ancienne règle une fois sa remplaçante validée.</div>';
    h += '<div class="acv2-card"><div class="acv2-card-ttl">Anciennes règles (' + rules.length + ')</div>';
    if (!rules.length) h += '<div class="acv2-muted">Aucune ancienne règle.</div>';
    rules.forEach(function (r) {
      var off = r.active === false, c = conv[r.id], can = !!_legacyToDraft(r);
      h += '<div class="acv2-leg' + (off ? ' off' : '') + '" data-legacy="' + esc(r.id) + '"><div class="acv2-leg-l"><b>' + esc(r.name || 'Sans nom') + '</b>';
      h += '<span>' + (c ? '<i class="fas fa-link"></i> Convertie : ' + esc(c.name) : (can ? 'Convertible' : 'Pas d\'équivalent automatique')) + '</span></div>';
      if (!c && can) h += '<button class="acv2-btn sm ghost" onclick="MX.Pages.AlertConfig._convert(\'' + esc(r.id) + '\')"><i class="fas fa-arrow-right-arrow-left"></i> Convertir</button>';
      h += '<button class="tog ' + (off ? 'off' : 'on') + '" aria-label="' + (off ? 'Activer' : 'Désactiver') + ' l\'ancienne règle" onclick="MX.Pages.AlertConfig._legacyToggle(\'' + esc(r.id) + '\',' + off + ')"></button></div>';
    });
    h += '</div>';
    h += '<div class="acv2-card"><div class="acv2-card-ttl">Alertes de l\'ancien système — aujourd\'hui (' + trig.length + ')</div>';
    if (!trig.length) h += '<div class="acv2-muted">Aucune alerte aujourd\'hui.</div>';
    trig.forEach(function (a) {
      h += '<div class="acv2-leg' + (a.acknowledged ? ' off' : '') + '"><div class="acv2-leg-l"><b>' + esc(a.ruleName || '') + '</b><span>' + esc(a.message || '') + ' · ' + _fmtTs(a.ts) + (a.status === 'resolved' ? ' · résolue' : '') + '</span></div>';
      if (!a.acknowledged) h += '<button class="acv2-btn sm ghost" onclick="MX.Pages.AlertConfig._legacyAck(\'' + esc(a.id) + '\')"><i class="fas fa-check"></i> Lu</button>';
      h += '</div>';
    });
    return h + '</div>';
  }

  window.MX = window.MX || {};
  window.MX.Pages = window.MX.Pages || {};
  window.MX.Pages.AlertConfig = {
    render: render, _setView: _setView, _toggleEngine: _toggleEngine, _toggleRule: _toggleRule, _deleteRule: _deleteRule,
    _simulateRule: _simulateRule, _newRule: _newRule, _editRule: _editRule, _cancelEdit: _cancelEdit, _set: _set,
    _setRender: _setRender, _setType: _setType, _setThr: _setThr, _toggleList: _toggleList, _clearList: _clearList,
    _setDays: _setDays, _toggleBool: _toggleBool, _toggleReading: _toggleReading, _toggleTask: _toggleTask,
    _removeTask: _removeTask, _taskSearch: _taskSearchFn, _simulateDraft: _simulateDraft, _save: _save,
    _setFilter: _setFilter, _setStatus: _setStatus, _remSet: _remSet, _convert: _convert, _legacyToggle: _legacyToggle,
    _legacyAck: _legacyAck, ensureSubs: _ensureSubs, refresh: _soft,
    // Déconnexion (auth.js) : coupe les écoutes et oublie l'état du rôle précédent.
    stop: function () { _stopSubs(); _subKey = ''; _edit = null; _rules = null; _alerts = null; _audit = null; if (MX.state) MX.state.supAlerts = []; },
    _legacyToDraft: _legacyToDraft,
  };
})();
