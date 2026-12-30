// ═══════════════════════════════════════════════════════════════════════
//  ORGANISATION RESPONSABLE — VUE SIMPLIFIÉE (À FAIRE / FAIT) — Phase 1
// ═══════════════════════════════════════════════════════════════════════
// Couche d'AFFICHAGE uniquement, branchée sur org-resp.js via
// MX.Pages.OrgResp._simpleApi() :
//   • les tâches affichées sont EXACTEMENT celles du Planning, dans le même
//     ordre (même source : _allPlanItems(), parcourue jour par jour selon
//     MX.DAYS, sans aucun tri supplémentaire) ;
//   • aucune requête Firestore propre, aucune écriture propre : la seule
//     action proposée (« Valider ») réutilise la validation rapide existante
//     du Planning (_quickValidate, idempotente) ;
//   • aucune donnée n'est réinterprétée ni migrée : le responsable affiché
//     est uniquement un responsable EXPLICITE (champ responsable /
//     responsableId, prévu pour la phase suivante) ; les anciennes tâches
//     sans responsable distinct affichent « Non défini » et conservent leurs
//     affectations telles quelles ;
//   • les préférences d'affichage (informations visibles, filtre) sont
//     stockées localement (localStorage, par utilisateur), jamais dans les
//     tâches.
// La bibliothèque des modèles, la Timeline et le système de priorités ne
// sont pas touchés par ce fichier.
(function (root) {
  'use strict';

  // ─────────────────────────────────────────────────────────────────────
  //  CŒUR PUR (sans DOM, testable sous Node — tests/org_resp_simple_core_test.js)
  // ─────────────────────────────────────────────────────────────────────

  // Informations affichables sur les cartes. « creator » n'est pas dans la
  // liste demandée mais matérialise la 3ᵉ notion (créateur) : désactivé par
  // défaut.
  var FIELDS = [
    { id: 'title',       label: 'Nom de la tâche',      def: true  },
    { id: 'description', label: 'Description',          def: true  },
    { id: 'day',         label: 'Jour',                 def: true  },
    { id: 'responsable', label: 'Responsable',          def: true  },
    { id: 'priority',    label: 'Priorité',             def: true  },
    { id: 'techs',       label: 'Techniciens affectés', def: true  },
    { id: 'status',      label: 'Statut',               def: true  },
    { id: 'creator',     label: 'Créateur',             def: false }
  ];
  var FIELD_IDS = FIELDS.map(function (f) { return f.id; });
  var PREFS_VERSION = 1;
  var PREFS_PREFIX = 'mx_orgresp_simple_v' + PREFS_VERSION + '_';

  // Grade « Responsable » — MÊME prédicat que le module (org-resp.js
  // _isUserResponsable) et que MX.Auth.isResponsable() : champ d'accès
  // `role` ou `rank` = 'responsable'. Le métier (roleId, ex. « Responsable
  // Technique ») n'est volontairement PAS la seule source : une fiche
  // responsable sans métier renseigné doit rester responsable. Un
  // technicien, un peintre (métier) ou l'administrateur (compte Firebase
  // Auth, absent de `users`) n'est jamais responsable par ce prédicat.
  function isResponsableUser(u) {
    return !!u && !!u.name && (u.role === 'responsable' || u.rank === 'responsable');
  }

  // Liste des responsables, dérivée des fiches utilisateurs à chaque rendu :
  // un nouveau responsable apparaît sans modification de code. Tri par nom
  // (concerne la liste des FILTRES, jamais l'ordre des tâches).
  function responsablesFrom(users) {
    var seen = {};
    return (users || []).filter(function (u) {
      if (!isResponsableUser(u) || seen[u.name]) return false;
      seen[u.name] = true; return true;
    }).map(function (u) { return { id: u.id || null, name: u.name }; })
      .sort(function (a, b) { return a.name.localeCompare(b.name, 'fr'); });
  }

  // Affectations telles que stockées (chaîne historique OU tableau) — jamais
  // filtrées ni réinterprétées : un responsable présent dans ce champ reste
  // affiché ici.
  function taskAssignees(t) {
    var a = t && t.assignedTo;
    if (Array.isArray(a)) return a.filter(Boolean);
    if (a) return [a];
    return [];
  }

  // Responsable EXPLICITE uniquement (contrat de données prévu pour la
  // phase suivante) : `responsableId` (id de fiche users) prioritaire, sinon
  // `responsable` (nom). Aucune déduction depuis assignedTo / createdBy.
  function explicitResponsable(t, users) {
    if (!t) return null;
    if (t.responsableId) {
      var u = (users || []).find(function (x) { return x.id === t.responsableId; });
      if (u && u.name) return u.name;
      if (t.responsable) return String(t.responsable);
      return null; // id inconnu : jamais de correspondance devinée
    }
    if (t.responsable) return String(t.responsable);
    return null;
  }

  // Filtre « par responsable » :
  //   • tâche AVEC responsable explicite → correspond seulement à ce
  //     responsable ;
  //   • ancienne tâche SANS responsable distinct → correspond si le nom
  //     figure dans ses affectations historiques (« ancien format »),
  //     signalé à l'écran, sans jamais attribuer de responsable ni écrire.
  // Retourne false | 'explicit' | 'legacy'.
  function filterMatch(t, name, users) {
    if (!name) return 'explicit';
    var r = explicitResponsable(t, users);
    if (r) return r === name ? 'explicit' : false;
    return taskAssignees(t).indexOf(name) !== -1 ? 'legacy' : false;
  }

  // Ordre EXACT du Planning : jours dans l'ordre de `days` (MX.DAYS), puis
  // tâches dans l'ordre de `items` (_allPlanItems) — filtre stable, aucun
  // tri. Les éléments sans jour de la semaine (absents de la grille) sont
  // exclus, comme dans le Planning.
  function orderedByDay(items, days) {
    var out = [];
    (days || []).forEach(function (d) {
      (items || []).forEach(function (t) { if (t && t.dayId === d.id) out.push(t); });
    });
    return out;
  }

  function isDone(t) { return !!(t && t.done); }

  // Colonnes À FAIRE / FAIT — l'ordre relatif de chaque colonne est celui du
  // Planning. « En cours » reste dans À FAIRE (pas de 3ᵉ colonne).
  function splitColumns(ordered) {
    var todo = [], done = [];
    (ordered || []).forEach(function (t) { (isDone(t) ? done : todo).push(t); });
    return { todo: todo, done: done };
  }

  function statusOf(t) {
    if (isDone(t)) return { id: 'done', label: 'Validée' };
    if (t && t.status === 'inprogress') return { id: 'inprogress', label: 'En cours' };
    return { id: 'todo', label: 'À faire' };
  }

  function defaultPrefs() {
    var fields = {};
    FIELDS.forEach(function (f) { fields[f.id] = f.def; });
    return { v: PREFS_VERSION, fields: fields, filter: '' };
  }

  // Normalise des préférences lues (inconnues, partielles ou corrompues) :
  // jamais d'exception, jamais de champ inconnu conservé.
  function normalizePrefs(raw) {
    var p = defaultPrefs();
    if (!raw || typeof raw !== 'object') return p;
    if (raw.fields && typeof raw.fields === 'object') {
      FIELD_IDS.forEach(function (id) { if (typeof raw.fields[id] === 'boolean') p.fields[id] = raw.fields[id]; });
    }
    if (typeof raw.filter === 'string') p.filter = raw.filter;
    return p;
  }

  function prefsKey(userKey) { return PREFS_PREFIX + String(userKey || 'anonyme'); }

  var Core = {
    FIELDS: FIELDS, PREFS_PREFIX: PREFS_PREFIX,
    isResponsableUser: isResponsableUser, responsablesFrom: responsablesFrom,
    taskAssignees: taskAssignees, explicitResponsable: explicitResponsable,
    filterMatch: filterMatch, orderedByDay: orderedByDay, splitColumns: splitColumns,
    statusOf: statusOf, defaultPrefs: defaultPrefs, normalizePrefs: normalizePrefs, prefsKey: prefsKey
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
  if (!root || !root.MX) return; // Node : cœur seul

  // ─────────────────────────────────────────────────────────────────────
  //  AFFICHAGE (navigateur)
  // ─────────────────────────────────────────────────────────────────────
  var MX = root.MX;
  // ÉTAT DE SESSION (mémoire seulement) : remis à zéro à la déconnexion
  // (_resetSession, appelé par OrgResp._destroy) et dès que l'identité
  // connectée change (garde dans render) — un 2ᵉ utilisateur ne retrouve
  // jamais le filtre, le panneau ouvert ni la colonne mobile du précédent.
  // Seules les cases « Informations affichées » sont PERSISTANTES, isolées
  // par utilisateur (clé mx_orgresp_simple_v1_<utilisateur>).
  var _fieldsOpen = false;   // panneau « Informations affichées » ouvert
  var _mobileCol  = 'todo';  // colonne visible sur petit écran
  var _filter     = '';      // filtre responsable ('' = Tous)
  var _lastApi    = null;
  var _sessionKey = null;    // identité pour laquelle l'état ci-dessus vaut

  function _resetSession() {
    _fieldsOpen = false; _mobileCol = 'todo'; _filter = ''; _lastApi = null; _sessionKey = null;
  }

  function esc(s) { return MX.esc ? MX.esc(s == null ? '' : String(s)) : String(s == null ? '' : s); }
  // Argument d'un onclick="…" : littéral JavaScript complet, guillemets inclus
  // (ne pas en ajouter autour). Aucun échappement propre à ce fichier.
  function jsArg(v) { return MX.jsArg(v); }

  function userKey() {
    var st = MX.state || {};
    if (st.currentUser) return 'u_' + (st.currentUser.id || st.currentUser.name || '');
    if (st.adminUser) return 'admin_' + (st.adminUser.uid || '');
    return 'anonyme';
  }
  // Le filtre n'est jamais lu ni écrit dans le stockage : il vient de _filter.
  function loadPrefs() {
    var p;
    try { p = normalizePrefs(JSON.parse(root.localStorage.getItem(prefsKey(userKey())) || 'null')); }
    catch (e) { p = defaultPrefs(); }
    p.filter = _filter;
    return p;
  }
  function savePrefs(p) {
    try { root.localStorage.setItem(prefsKey(userKey()), JSON.stringify({ fields: normalizePrefs(p).fields })); } catch (e) { /* stockage indisponible : préférences de session seulement */ }
  }

  function dayLabel(dayId) {
    var d = (MX.DAYS || []).find(function (x) { return x.id === dayId; });
    return d ? d.l : (dayId || '');
  }

  function cardHtml(t, prefs, api, users, match) {
    var f = prefs.fields;
    var anyField = FIELD_IDS.some(function (id) { return f[id] && id !== 'day'; });
    var showTitle = f.title || !anyField; // jamais de carte vide
    var prio = api.prioConfig(t);
    var st = statusOf(t);
    var resp = explicitResponsable(t, users);
    var techs = taskAssignees(t);
    var canValidate = !isDone(t) && !t._source;
    var h = '<div class="ors-card' + (isDone(t) ? ' ors-card--done' : '') + '" data-id="' + esc(t.id) + '" data-day="' + esc(t.dayId) + '" style="--ors-prio:' + esc(prio.color) + '">';
    if (showTitle) h += '<div class="ors-card-title">' + esc(t.title || '(Sans titre)') + '</div>';
    if (f.description && t.description) h += '<div class="ors-card-desc">' + esc(t.description) + '</div>';
    var meta = '';
    if (f.priority) meta += '<span class="ors-chip ors-chip--prio" data-f="priority"><span class="ors-dot"></span>' + esc(prio.label) + '</span>';
    if (f.status) meta += '<span class="ors-chip ors-chip--st-' + st.id + '" data-f="status">' + esc(st.label) + '</span>';
    if (meta) h += '<div class="ors-card-meta">' + meta + '</div>';
    var rows = '';
    if (f.responsable) rows += '<div class="ors-row" data-f="responsable"><span class="ors-k">Responsable</span><span class="ors-v' + (resp ? '' : ' ors-v--none') + '">' + (resp ? esc(resp) : 'Non défini') + '</span></div>';
    if (f.techs) rows += '<div class="ors-row" data-f="techs"><span class="ors-k">Techniciens affectés</span><span class="ors-v' + (techs.length ? '' : ' ors-v--none') + '">' + (techs.length ? techs.map(esc).join(', ') : 'Aucun') + '</span></div>';
    if (f.creator) rows += '<div class="ors-row" data-f="creator"><span class="ors-k">Créateur</span><span class="ors-v' + (t.createdBy ? '' : ' ors-v--none') + '">' + (t.createdBy ? esc(t.createdBy) : 'Inconnu') + '</span></div>';
    if (rows) h += '<div class="ors-card-rows">' + rows + '</div>';
    if (match === 'legacy') h += '<div class="ors-legacy" title="Aucun responsable distinct n\'est enregistré pour cette tâche : elle apparaît dans ce filtre car la personne figure dans ses affectations historiques.">Ancien format — sans responsable distinct</div>';
    if (canValidate) h += '<button type="button" class="ors-validate" onclick="MX.Pages.OrgRespSimple.validate(' + jsArg(t.id) + ',this)"><i class="fas fa-check"></i> Valider</button>';
    h += '</div>';
    return h;
  }

  function columnHtml(key, label, list, prefs, api, users, matches) {
    var h = '<section class="ors-col ors-col--' + key + (_mobileCol === key ? ' ors-col--on' : '') + '" data-col="' + key + '">';
    h += '<div class="ors-col-hdr"><span class="ors-col-ttl">' + label + '</span><span class="ors-col-cnt">' + list.length + '</span></div>';
    h += '<div class="ors-col-body">';
    if (!list.length) h += '<div class="ors-empty">' + (key === 'done' ? 'Aucune tâche faite' : 'Aucune tâche à faire') + '</div>';
    var lastDay = null;
    list.forEach(function (t) {
      if (prefs.fields.day && t.dayId !== lastDay) {
        lastDay = t.dayId;
        h += '<div class="ors-day" data-day="' + esc(t.dayId) + '">' + esc(dayLabel(t.dayId)) + '</div>';
      }
      h += cardHtml(t, prefs, api, users, matches[t.id]);
    });
    h += '</div></section>';
    return h;
  }

  function render(mc, api) {
    var who = userKey();
    if (who !== _sessionKey) { _resetSession(); _sessionKey = who; }
    _lastApi = api;
    var prefs = loadPrefs();
    var users = (MX.state && MX.state.users) || [];
    var resps = responsablesFrom(users);
    // Filtre mémorisé mais responsable disparu (grade retiré) : retour à « Tous ».
    if (prefs.filter && !resps.some(function (r) { return r.name === prefs.filter; })) prefs.filter = _filter = '';

    var ordered = orderedByDay(api.allPlanItems(), MX.DAYS || []);
    var matches = {}, legacyCount = 0;
    var visible = ordered.filter(function (t) {
      var m = filterMatch(t, prefs.filter, users);
      if (m) { matches[t.id] = m; if (m === 'legacy') legacyCount++; }
      return !!m;
    });
    var cols = splitColumns(visible);
    var countFor = function (name) { return ordered.filter(function (t) { return !!filterMatch(t, name, users); }).length; };

    var h = '<div class="ors-wrap" data-week="' + esc(api.weekKey) + '">';
    h += '<div class="ors-hdr">'
      + '<div class="ors-hdr-l"><i class="fas fa-list-check ors-hdr-ico"></i><div><div class="ors-ttl">Vue simplifiée</div><div class="ors-sub">Organisation Responsable — tâches planifiées de la semaine</div></div></div>'
      + '<div class="ors-nav">'
      + '<button type="button" class="ors-nav-btn" onclick="MX.Pages.OrgResp._prevWeek()" title="Semaine précédente" aria-label="Semaine précédente"><i class="fas fa-chevron-left"></i></button>'
      + '<div class="ors-week">' + esc(api.weekLabel) + (api.isCurrentWeek ? ' <span class="ors-week-cur">● En cours</span>' : '') + '</div>'
      + '<button type="button" class="ors-nav-btn" onclick="MX.Pages.OrgResp._nextWeek()" title="Semaine suivante" aria-label="Semaine suivante"><i class="fas fa-chevron-right"></i></button>'
      + (api.isCurrentWeek ? '' : '<button type="button" class="ors-nav-btn" onclick="MX.Pages.OrgResp._goToCurrentWeek()" title="Semaine en cours" aria-label="Semaine en cours"><i class="fas fa-house"></i></button>')
      + '</div>'
      + '<button type="button" class="ors-back" onclick="MX.Pages.OrgResp._setCpView(\'planning\')"><i class="fas fa-calendar-days"></i> Retour au Planning</button>'
      + '</div>';

    // Bandeau « Semaine non initialisée » (bouton explicite, aucun automatisme)
    if (api.initBanner) h += api.initBanner();

    // Filtres responsables
    h += '<div class="ors-filters" role="group" aria-label="Filtrer par responsable">';
    h += '<button type="button" class="ors-filter' + (!prefs.filter ? ' ors-filter--on' : '') + '" data-filter="" onclick="MX.Pages.OrgRespSimple.setFilter(\'\')">Tous les responsables <span class="ors-filter-cnt">' + ordered.length + '</span></button>';
    resps.forEach(function (r) {
      h += '<button type="button" class="ors-filter' + (prefs.filter === r.name ? ' ors-filter--on' : '') + '" data-filter="' + esc(r.name) + '" onclick="MX.Pages.OrgRespSimple.setFilter(' + jsArg(r.name) + ')">' + esc(r.name) + ' <span class="ors-filter-cnt">' + countFor(r.name) + '</span></button>';
    });
    h += '<button type="button" class="ors-fields-btn' + (_fieldsOpen ? ' ors-fields-btn--on' : '') + '" onclick="MX.Pages.OrgRespSimple.toggleFields()" aria-expanded="' + _fieldsOpen + '"><i class="fas fa-sliders"></i> Informations affichées</button>';
    h += '</div>';
    if (prefs.filter && legacyCount) {
      h += '<div class="ors-note"><i class="fas fa-circle-info"></i> ' + legacyCount + ' tâche' + (legacyCount > 1 ? 's' : '') + ' sans responsable distinct ' + (legacyCount > 1 ? 'sont incluses' : 'est incluse') + ' parce que ' + esc(prefs.filter) + ' figure dans leurs affectations (ancien format). Aucune donnée n\'est modifiée.</div>';
    }

    if (_fieldsOpen) {
      h += '<div class="ors-fields" role="group" aria-label="Informations affichées sur les cartes">';
      FIELDS.forEach(function (fd) {
        h += '<label class="ors-field"><input type="checkbox" data-field="' + fd.id + '"' + (prefs.fields[fd.id] ? ' checked' : '') + ' onchange="MX.Pages.OrgRespSimple.setField(\'' + fd.id + '\',this.checked)"> ' + esc(fd.label) + '</label>';
      });
      h += '<button type="button" class="ors-fields-reset" onclick="MX.Pages.OrgRespSimple.resetFields()">Réinitialiser</button>';
      h += '<div class="ors-fields-hint">Préférence enregistrée sur cet appareil pour votre compte uniquement — aucune tâche n\'est modifiée.</div>';
      h += '</div>';
    }

    // Sélecteur de colonne (petits écrans uniquement, voir CSS)
    h += '<div class="ors-seg" role="tablist">'
      + '<button type="button" role="tab" class="ors-seg-btn' + (_mobileCol === 'todo' ? ' ors-seg-btn--on' : '') + '" data-col="todo" aria-selected="' + (_mobileCol === 'todo') + '" onclick="MX.Pages.OrgRespSimple.showCol(\'todo\')">À FAIRE <span>' + cols.todo.length + '</span></button>'
      + '<button type="button" role="tab" class="ors-seg-btn' + (_mobileCol === 'done' ? ' ors-seg-btn--on' : '') + '" data-col="done" aria-selected="' + (_mobileCol === 'done') + '" onclick="MX.Pages.OrgRespSimple.showCol(\'done\')">FAIT <span>' + cols.done.length + '</span></button>'
      + '</div>';

    h += '<div class="ors-cols">'
      + columnHtml('todo', 'À FAIRE', cols.todo, prefs, api, users, matches)
      + columnHtml('done', 'FAIT', cols.done, prefs, api, users, matches)
      + '</div></div>';
    mc.innerHTML = h;
  }

  function rerender() {
    if (MX.Pages && MX.Pages.OrgResp && MX.Pages.OrgResp._rerender) MX.Pages.OrgResp._rerender();
  }
  function setFilter(name) { _filter = String(name || ''); rerender(); }
  function setField(id, on) { if (FIELD_IDS.indexOf(id) === -1) return; var p = loadPrefs(); p.fields[id] = !!on; savePrefs(p); rerender(); }
  function resetFields() { var p = loadPrefs(); p.fields = defaultPrefs().fields; savePrefs(p); rerender(); }
  function toggleFields() { _fieldsOpen = !_fieldsOpen; rerender(); }
  function showCol(key) { _mobileCol = key === 'done' ? 'done' : 'todo'; rerender(); }
  function validate(taskId, btn) {
    if (!_lastApi || !_lastApi.quickValidate) return;
    return _lastApi.quickValidate(taskId, btn);
  }

  MX.Pages = MX.Pages || {};
  MX.Pages.OrgRespSimple = Object.assign({ render: render, setFilter: setFilter, setField: setField, resetFields: resetFields, toggleFields: toggleFields, showCol: showCol, validate: validate, _resetSession: _resetSession, _core: Core }, {});
})(typeof window !== 'undefined' ? window : this);
