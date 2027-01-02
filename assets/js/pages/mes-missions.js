(function () {
  'use strict';

  var FV = firebase.firestore.FieldValue;

  // ── UI state ──
  var _activeTab      = 'tout'; // 'checklist' | 'intervention' | 'pmp' | 'tout'
  var _curFilter      = 'all';
  var _pendingPhKey   = null;
  var _pendingSignal  = null;
  var _activeFilter   = 'all';    // 'all' | 'urgent' | 'retard' | 'done' | 'todo'
  var _searchQuery    = '';
  var _filtersOpen    = false;    // affichage/masquage du panneau de filtres (REFONTE)
  var _pmpSubTab      = 'today';  // 'today' | 'upcoming' | 'inprogress' | 'urgent'
  var _upcomingRange  = 7;        // 7 | 15 | 30
  var _lastConfettiAt = 0;

  // ── Supervision équipe (responsables uniquement, lecture seule) ──
  var _mmView  = 'mine';  // 'mine' | 'team'
  var _supDay  = null;    // null = aujourd'hui | 'week' | dayId
  var _supTech = null;    // nom du technicien affiché en détail

  // ── Mission state (dual Firestore listener) ──
  var _allMissions         = []; // merged result
  var _assignedMissions    = []; // where assignedTo == cu.name
  var _unassignedPmpMissions = []; // where assignedTo == null AND isPmp
  var _missionsLoaded      = false;
  var _missionsUnsub       = null;
  var _pmpMissionsUnsub    = null;

  // ── Multi-source state (Centre de Pilotage + modules) ──
  var _orgTasks      = [];   // fusion des deux écoutes ci-dessous (_mergeOrgTasks)
  var _orgByName     = [];   // assignedTo = nom (anciennes tâches, affectation en texte)
  var _orgByList     = [];   // assignedTo = liste contenant le nom (tâches partagées ou non)
  var _intDocs       = [];
  var _pmpDocs       = [];
  var _orgTasksUnsub = null;
  var _orgListUnsub  = null;
  var _intUnsub      = null;
  var _pmpUnsub      = null;

  // ── Préchauffage (perf V1) — même principe que MX.Pages.Int/Conso/PMP :
  // _ready ne devient vrai qu'une fois que les 5 listeners de _loadMissions()
  // ont chacun reçu au moins une réponse (même vide) ; ensureLoaded()/
  // isReady() exposés en API publique pour que home.js puisse démarrer ces
  // listeners dès l'Accueil, sans dupliquer la logique métier ni les
  // requêtes existantes (_missionsLoaded reste l'unique garde anti-doublon).
  var _ready          = false;
  var _readyCbs        = [];
  var _got1            = false; // missions assignedTo == cu.name
  var _got2            = false; // missions assignedTo == null (PMP dispo)
  var _gotOrg          = false; // org_tasks, affectation en texte
  var _gotOrgList      = false; // org_tasks, affectation en liste
  var _gotInt          = false; // interventions
  var _gotPmp          = false; // pmp_interventions
  function _checkReady() {
    if (_ready || !_got1 || !_got2 || !_gotOrg || !_gotOrgList || !_gotInt || !_gotPmp) return;
    _ready = true;
    var cbs = _readyCbs; _readyCbs = [];
    cbs.forEach(function (cb) { try { cb(); } catch (e) {} });
  }

  // ── TOUT workspace state ──
  var _expandedCardId  = null;   // card currently expanded
  var _toutCardMap     = {};     // cardId → normalized task (populated on each render)
  var _timerState      = null;   // { cardId, startMs, elapsed }
  var _timerInterval   = null;   // setInterval handle
  var _pendingPhCardId = null;   // pending card for TOUT photo

  // ── Photo state ──
  var _pendingPmpPh       = null;
  var _pendingPmpDirectPh = null; // { pmpId, cat } for direct pmp_interventions photos

  // ── PMP direct detail timer ──
  var _pmpDetailTimerInterval = null;

  // ── PMP panel state ──
  var _pmpScrollSaved = 0;
  var _pmpHistPushed  = false;

  // ── Notification tracking ──
  var _seenIds = null;

  // ── Type colors ──
  var TC = {
    checklist:    '#22c55e',
    intervention: '#3b82f6',
    pmp:          '#a855f7',
    urgence:      '#ef4444',
  };

  // REFONTE VUE TECHNICIEN : libellés d'horaires alignés sur ceux affichés
  // côté admin/responsable (checklist.js, _slotTimes) pour cohérence visuelle
  // — uniquement l'affichage (`sub`) ; `MX.SLOTS`/`getDaySlots` (logique
  // métier réelle des créneaux) ne sont pas touchés.
  var SLOT_INFO = {
    matin:   { l: 'Matin',       sub: '08h00 – 16h30', icon: '☀️',  time: '08:00', order: 1 },
    journee: { l: 'Après-midi',  sub: '10h00 – 18h30', icon: '🌤',  time: '13:00', order: 2 },
    soir:    { l: 'Soir',        sub: '13h00 – 21h30', icon: '🌙',  time: '18:00', order: 3 },
  };

  // ══════════════════════════════════════════════
  // NOTIFICATION SYSTEM (localStorage)
  // ══════════════════════════════════════════════

  function _seenKey() {
    var cu = MX.state.currentUser;
    return 'mm_seen_' + (cu ? cu.name.replace(/\s/g, '_') : 'guest');
  }

  function _loadSeenIds() {
    if (_seenIds) return;
    try {
      var raw = localStorage.getItem(_seenKey());
      _seenIds = new Set(raw ? JSON.parse(raw) : []);
    } catch (e) { _seenIds = new Set(); }
  }

  function _saveSeenIds() {
    try { localStorage.setItem(_seenKey(), JSON.stringify(Array.from(_seenIds))); } catch (e) {}
  }

  function _markTabSeen(type) {
    _loadSeenIds();
    _allMissions.forEach(function (m) {
      if (type === 'all' || type === 'tout') { _seenIds.add(m.id); return; }
      var mt = m.isPmp ? 'pmp' : (m.missionType || 'intervention');
      if (mt === type) _seenIds.add(m.id);
    });
    _saveSeenIds();
  }

  function _isNew(id) {
    _loadSeenIds();
    return !_seenIds.has(id);
  }

  // ══════════════════════════════════════════════
  // FIRESTORE LISTENER (single, unified)
  // ══════════════════════════════════════════════

  function _mergeAllMissions() {
    var seen = {};
    var result = [];
    _assignedMissions.forEach(function (m) { seen[m.id] = true; result.push(m); });
    _unassignedPmpMissions.forEach(function (m) { if (!seen[m.id]) { seen[m.id] = true; result.push(m); } });
    _allMissions = result;
    console.log('[MM] _mergeAllMissions → assigned:', _assignedMissions.length, '| unassigned PMP:', _unassignedPmpMissions.length, '| total:', _allMissions.length);
  }

  function _rerenderIfActive() {
    // Même critère que render() : le cockpit est actif dès qu'il y a un
    // currentUser (technicien OU responsable), pas seulement quand
    // !canSeeAll() — sinon les listeners Firestore ne rafraîchissent
    // jamais le cockpit d'un responsable après son premier rendu.
    // Perf V1 — depuis que MesMissions peut être PRÉCHARGÉE depuis
    // l'Accueil (voir ensureLoaded()), ces 5 listeners peuvent désormais
    // recevoir une donnée alors que l'utilisateur est sur une AUTRE page :
    // sans le contrôle currentPage ci-dessous, ce re-rendu écraserait
    // #main-content par-dessus la page réellement affichée.
    if (MX.state.currentUser && MX.state.currentPage === 'mes-missions') {
      var el = document.getElementById('main-content');
      if (el && !document.getElementById('pmp-detail-ov') && !document.getElementById('mm-detail-ov')) {
        var prevSt = el.scrollTop;
        el.innerHTML = _renderPage();
        _supAfterRender(el);
        if (prevSt > 0) el.scrollTop = prevSt;
      }
    }
  }

  function _loadMissions() {
    if (_missionsLoaded) return;
    var cu = MX.state.currentUser;
    if (!cu || !cu.name) return;
    _missionsLoaded = true;

    // Listener 1: missions explicitly assigned to this tech
    console.log('[MM] Listener 1: missions where assignedTo ==', cu.name);
    _missionsUnsub = db.collection('missions')
      .where('assignedTo', '==', cu.name)
      .onSnapshot(function (snap) {
        _assignedMissions = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); }).filter(function (m) { return !m.inTrash; });
        console.log('[PMP] Listener 1 reçu →', _assignedMissions.length, 'missions assignedTo =', cu.name,
          _assignedMissions.map(function(m){ return {id:m.id, type:m.missionType||m.category, assignedTo:m.assignedTo, takenBy:m.takenBy, done:m.done}; }));
        _got1 = true; _checkReady();
        _mergeAllMissions();
        _rerenderIfActive();
      }, function (err) { console.warn('[MM] missions listener:', err.message); _got1 = true; _checkReady(); });

    // Listener 2: unassigned PMP missions visible to all techs
    console.log('[MM] Listener 2: missions where assignedTo == null (PMP disponibles)');
    _pmpMissionsUnsub = db.collection('missions')
      .where('assignedTo', '==', null)
      .onSnapshot(function (snap) {
        var raw = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); });
        _unassignedPmpMissions = raw.filter(function (m) {
          return !m.inTrash && !m.done && (m.isPmp || m.missionType === 'pmp' || m.category === 'pmp');
        });
        console.log('[PMP] Listener 2 reçu → status:', snap.docChanges().map(function(c){ return {type:c.type, id:c.doc.id, assignedTo:c.doc.data().assignedTo, takenBy:c.doc.data().takenBy}; }),
          '| raw total:', raw.length, '| PMP non-assignés:', _unassignedPmpMissions.length);
        _got2 = true; _checkReady();
        _mergeAllMissions();
        _rerenderIfActive();
      }, function (err) { console.warn('[MM] unassigned-pmp listener:', err.message); _got2 = true; _checkReady(); });

    // Listener 3: org_tasks from Centre de Pilotage (current week, assigned to this tech).
    // assignedTo est une LISTE de noms (formulaire actuel) ou un nom seul (anciennes
    // tâches) : aucune requête ne couvre les deux, et les règles Firestore refusent
    // toute requête plus large. Deux écoutes indépendantes, fusionnées sans doublon.
    var orgWeek = _mmWeekKey();
    var orgDocs = function (snap) { return snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data()); }); };
    _orgTasksUnsub = db.collection('org_tasks')
      .where('assignedTo', '==', cu.name)
      .where('weekKey', '==', orgWeek)
      .onSnapshot(function (snap) {
        _orgByName = orgDocs(snap); _mergeOrgTasks();
        _gotOrg = true; _checkReady();
        _rerenderIfActive();
      }, function (err) { console.warn('[MM] org_tasks listener:', err.message); _gotOrg = true; _checkReady(); });
    _orgListUnsub = db.collection('org_tasks')
      .where('assignedTo', 'array-contains', cu.name)
      .where('weekKey', '==', orgWeek)
      .onSnapshot(function (snap) {
        _orgByList = orgDocs(snap); _mergeOrgTasks();
        _gotOrgList = true; _checkReady();
        _rerenderIfActive();
      }, function (err) { console.warn('[MM] org_tasks (liste) listener:', err.message); _gotOrgList = true; _checkReady(); });

    // Listener 4: interventions collection (array-contains for multi-tech assignments)
    _intUnsub = db.collection('interventions')
      .where('assignedTo', 'array-contains', cu.name)
      .onSnapshot(function (snap) {
        _intDocs = snap.docs
          .map(function (d) { return Object.assign({ id: d.id }, d.data()); })
          .filter(function (d) { return !d.inTrash; });
        _gotInt = true; _checkReady();
        _rerenderIfActive();
      }, function (err) { console.warn('[MM] interventions listener:', err.message); _gotInt = true; _checkReady(); });

    // Listener 5: pmp_interventions collection (single technician field)
    _pmpUnsub = db.collection('pmp_interventions')
      .where('technician', '==', cu.name)
      .onSnapshot(function (snap) {
        _pmpDocs = snap.docs
          .map(function (d) { return Object.assign({ id: d.id }, d.data()); })
          .filter(function (d) { return !d.inTrash; });
        _gotPmp = true; _checkReady();
        _rerenderIfActive();
      }, function (err) { console.warn('[MM] pmp_interventions listener:', err.message); _gotPmp = true; _checkReady(); });
  }

  // ══════════════════════════════════════════════
  // TASK BUILDING
  // ══════════════════════════════════════════════

  // Résout l'affectation du jour pour le technicien connecté :
  //  1. Gestion semaine tech (state.weekSlots) — source PRIORITAIRE, seule
  //     source autoritaire pour toute semaine préparée par un responsable.
  //  2. Repli LECTURE SEULE sur l'ancien mécanisme (state.dailyClaims) —
  //     uniquement pour ne pas faire disparaître un créneau déjà pris par
  //     ce technicien AVANT le déploiement de ce nouveau système, sur une
  //     semaine jamais préparée via Gestion semaine tech. Aucune écriture
  //     n'est plus jamais possible par ce chemin (claimSlot/unclaimSlot/
  //     assignToday ont été retirés de checklist.js).
  // Ne retourne JAMAIS de créneau "disponible" — un technicien n'a plus
  // aucun moyen de voir ni de prendre un créneau qui n'est pas le sien.
  function _getTodayAssignment() {
    var state = MX.state, cu = state.currentUser;
    if (!cu) return null;
    var todayId = MX.todayId();
    var wk = state.weekSlots;
    if (wk && wk.days && wk.days[todayId]) {
      var inst = wk.days[todayId].filter(function (i) { return i.userName === cu.name; })[0];
      if (inst) return { source: 'week_slots', instance: inst };
    }
    var claims = state.dailyClaims || {};
    var legacySlot = null;
    (MX.getDaySlots(todayId) || ['matin', 'journee', 'soir']).forEach(function (sl) {
      if (!legacySlot && claims[sl] && claims[sl].name === cu.name) legacySlot = sl;
    });
    if (legacySlot) return { source: 'legacy', slot: legacySlot };
    return null;
  }

  function _getChecklistTasks() {
    var state   = MX.state;
    var todayId = MX.todayId();
    var cu      = state.currentUser;
    if (!cu) return [];
    var result = [];

    // Source unique pour CE jour — déjà tranchée par getEffectiveDaySchedule
    // (priorité week_slots/legacy, jamais les deux mélangées pour un même
    // jour, voir audit Phase 3 / correctif Mes missions). Dès qu'une semaine
    // est préparée pour ce jour, TOUTES les instances de ce technicien (pas
    // seulement la première) fournissent les cartes, à partir de leur
    // tasks[] figé — jamais un recalcul depuis shift_templates, jamais un
    // mélange avec les tâches legacy (state.tasks/assignedTo/dailyClaims).
    var schedule = MX.getEffectiveDaySchedule(todayId);
    if (schedule.source === 'week_slots') {
      var myInstances = MX.myInstancesFromSchedule(schedule, cu.name);
      // Nom du créneau d'origine pour l'affichage "⚡ Déplacée depuis {origine}"
      // (mission.movedFrom = id de l'instance source, voir moveWeekSlotTask) —
      // résolu contre TOUTES les instances du jour (schedule.instances), pas
      // seulement celles du technicien courant, car la source peut appartenir
      // à un autre technicien.
      var instNameById = {};
      (schedule.instances || []).forEach(function (i) { instNameById[i.id] = i.name || ''; });
      myInstances.forEach(function (inst) {
        (inst.tasks || []).forEach(function (task) {
          result.push({
            id: task.id, text: task.text || '', desc: '', priority: 'normale',
            slot: inst.id, dayId: todayId, checkKey: todayId + '_' + inst.id + '_' + task.id,
            done: !!task.done, note: '', fromUser: null,
            mine: true, unassigned: false, missionType: 'checklist', accepted: true,
            zone: '', subZone: '', estimatedDuration: '', dueDate: todayId, sortOrder: 0,
            movedFrom: task.movedFrom || null,
            movedFromName: task.movedFrom ? (instNameById[task.movedFrom] || '') : '',
            sync: task.sync || null,
          });
        });
      });
    } else {
      // Repli legacy — UNIQUEMENT pour un jour jamais préparé via Gestion
      // semaine tech (schedule.source !== 'week_slots'). Comportement
      // inchangé : créneau réclamé (dailyClaims, via _getTodayAssignment)
      // + tâches individuellement assignées à ce technicien, quel que soit
      // le créneau — jamais combiné avec des données week_slots puisqu'on
      // n'entre dans cette branche que si aucune n'existe pour ce jour.
      var asg = _getTodayAssignment();
      (MX.getDaySlots(todayId) || ['matin', 'journee', 'soir']).forEach(function (slot) {
        var key   = todayId + '_' + slot;
        var tasks = state.tasks[key] || [];
        var legacyMine = !!(asg && asg.source === 'legacy' && asg.slot === slot);
        var si = SLOT_INFO[slot] || { order: 9 };
        tasks.forEach(function (task) {
          var mine = task.assignedTo === cu.name || (legacyMine && !task.assignedTo);
          if (!mine) return;
          var ck = key + '_' + task.id;
          if (result.some(function (t) { return t.checkKey === ck; })) return;
          result.push({
            id:          task.id,
            text:        task.text || '',
            desc:        task.description || '',
            priority:    task.priority || 'normale',
            slot:        slot,
            dayId:       todayId,
            checkKey:    ck,
            done:        !!(state.checks[MX.checkKey(todayId, slot, task.id, MX.checkOwnerId(todayId, slot, task))]),
            note:        (state.notes && state.notes[ck]) || '',
            fromUser:    null,
            mine:        true,
            unassigned:  false,
            missionType: 'checklist',
            accepted:    true,
            zone:        task.zone || '',
            subZone:     task.subZone || '',
            estimatedDuration: task.estimatedDuration || '',
            dueDate:     todayId,
            sortOrder:   si.order,
          });
        });
      });
    }

    (state.transfers || []).forEach(function (tr) {
      if (tr.toUser !== cu.name || tr.status !== 'accepted' || tr.dayId !== todayId) return;
      var ck = tr.dayId + '_' + tr.slot + '_' + tr.taskId;
      if (result.some(function (t) { return t.checkKey === ck; })) return;
      var si = SLOT_INFO[tr.slot] || { order: 9 };
      result.push({
        id: tr.taskId, text: tr.taskText || '', desc: '', priority: 'normale',
        slot: tr.slot, dayId: tr.dayId, checkKey: ck, transferId: tr.id,
        done: !!(state.checks[MX.checkKey(tr.dayId, tr.slot, tr.taskId, cu.id)]), note: '', fromUser: tr.fromUser,
        mine: true, unassigned: false,
        missionType: 'checklist', accepted: true,
        dueDate: tr.dayId, sortOrder: si.order,
      });
    });

    return result;
  }

  function _getAllTasks(checklistTasks) {
    var todayId  = MX.todayId();
    var todayISO = new Date().toISOString().slice(0, 10); // YYYY-MM-DD, for reliable comparison
    var firestoreTasks = _allMissions
      .filter(function (m) {
        var isPmp = m.isPmp || m.missionType === 'pmp' || m.category === 'pmp';
        // PMP missions always shown (may have future dueDate by design)
        // Non-PMP: only exclude genuinely future missions — normalize date first to avoid YYYYMMDD vs YYYY-MM-DD mismatch
        if (!isPmp) {
          var dayNorm = _normalizeMissionDate({ dueDate: m.dueDate || m.dayId });
          // A past or today mission must NEVER be removed — only exclude future
          if (dayNorm && dayNorm > todayISO) return false;
        }
        return true;
      })
      .map(function (m) {
        var isPmp = m.isPmp || m.missionType === 'pmp' || m.category === 'pmp';
        var type  = isPmp ? 'pmp' : (m.missionType || 'intervention');
        var pd    = m.pmpData || {};
        // Normalize dueDate to YYYY-MM-DD for all missions so comparisons are reliable
        var normalizedDueDate = _normalizeMissionDate(isPmp ? m : { dueDate: m.dueDate, dayId: m.dayId }) || '';
        return {
          id:               m.id,
          firestoreId:      m.id,
          text:             m.text || (isPmp ? (pd.equipmentName || '') : ''),
          desc:             m.description || '',
          priority:         m.priority || 'normale',
          slot:             type,
          dayId:            m.dayId || todayId,
          checkKey:         type + '_' + m.id,
          done:             !!m.done,
          note:             '',
          mine:             true,
          unassigned:       false,
          fromUser:         null,
          missionType:      type,
          accepted:         m.accepted !== undefined ? m.accepted : true,
          zone:             (isPmp ? pd.zone : m.zone) || '',
          subZone:          (isPmp ? pd.subZone : m.subZone) || '',
          estimatedDuration: (isPmp ? pd.estimatedDuration : m.estimatedDuration) || '',
          dueDate:          normalizedDueDate,
          sortOrder:        10,
          // PMP fields
          isPmp:            isPmp,
          missionId:        m.id,
          pmpData:          pd,
          pmpIntId:         m.pmpIntId || '',
          completedChecklist: m.completedChecklist || {},
          takenBy:          m.takenBy || null,
          takenAt:          m.takenAt || null,
          observations:     m.observations || '',
          photoAvant:       m.photoAvant || null,
          photoPendant:     m.photoPendant || null,
          photoApres:       m.photoApres || null,
          pmpComments:      m.pmpComments || [],
          // Intervention fields
          usedParts:               m.usedParts || [],
          interventionComments:    m.interventionComments || [],
          interventionHistory:     m.interventionHistory || [],
          _source: 'missions',
        };
      });

    // Additional sources: Centre de Pilotage (org_tasks), interventions module, pmp module
    var orgItems = _orgTasks.map(_normalizeOrgTask).filter(Boolean);
    var intItems = _intDocs.map(_normalizeIntDoc).filter(Boolean);
    var pmpItems = _pmpDocs.map(_normalizePmpDoc).filter(Boolean);

    return checklistTasks.concat(firestoreTasks, orgItems, intItems, pmpItems);
  }

  // ══════════════════════════════════════════════
  // HELPERS
  // ══════════════════════════════════════════════

  function _todayISO() {
    var t = new Date();
    return t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0');
  }

  function _mmWeekKey() {
    var d   = new Date();
    var utc = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    utc.setUTCDate(utc.getUTCDate() + 4 - (utc.getUTCDay() || 7));
    var y1 = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
    var wn = Math.ceil((((utc - y1) / 86400000) + 1) / 7);
    return utc.getUTCFullYear() + '_W' + String(wn).padStart(2, '0');
  }

  // Fusion des deux écoutes org_tasks : chaque document une seule fois (il passe de
  // l'une à l'autre quand un responsable enregistre à nouveau la tâche), sans les
  // tâches archivées ni les occurrences supprimées. Occurrence modifiée d'une série
  // (document isException, daté) : elle REMPLACE la tâche d'origine le même jour,
  // comme dans Organisation Responsable — jamais les deux.
  function _mergeOrgTasks() {
    var byId = {}, replaced = {};
    _orgByName.concat(_orgByList).forEach(function (t) { byId[t.id] = t; });
    var all = Object.keys(byId).map(function (id) { return byId[id]; });
    all.forEach(function (t) {
      if (!t.isException || !t.seriesId || !t.occurrenceDate) return;
      var p = String(t.occurrenceDate).split('-');
      replaced[t.seriesId + '_' + new Date(+p[0], +p[1] - 1, +p[2]).getDay()] = true;
    });
    _orgTasks = all.filter(function (t) {
      if (t.archivedFromActive || t.deleted) return false;
      return !(t.recurrence && !t.isException && replaced[t.id + '_' + _ORG_DAY_JS[t.dayId]]);
    });
  }
  var _ORG_DAY_JS = { dimanche: 0, lundi: 1, mardi: 2, mercredi: 3, jeudi: 4, vendredi: 5, samedi: 6 };

  // Normalize org_tasks doc (Centre de Pilotage) to unified allTasks shape
  function _normalizeOrgTask(t) {
    var todayId = MX.todayId();
    if (t.dayId !== todayId) return null;
    var itype = t.itemType || 'tache';
    var mt    = itype === 'intervention' ? 'intervention' : itype === 'pmp' ? 'pmp' : 'checklist';
    return {
      id: 'ot_' + t.id, text: t.title || t.text || '', desc: t.description || '',
      priority: t.priority || 'normale', slot: t.slot || 'journee',
      dayId: todayId, checkKey: 'ot_' + t.id, done: !!t.done,
      note: '', mine: true, unassigned: false, fromUser: null,
      missionType: mt, accepted: true,
      zone: t.location || '', subZone: '', estimatedDuration: t.duration ? t.duration + ' min' : '',
      dueDate: '', sortOrder: 10,
      _source: 'org_tasks', _orgTaskId: t.id, itemType: itype,
      isPmp: itype === 'pmp', pmpData: {}, pmpIntId: '', missionId: '',
      completedChecklist: {}, takenBy: null, takenAt: null, observations: '',
      photoAvant: null, photoPendant: null, photoApres: null, pmpComments: [],
      usedParts: [], interventionComments: [], interventionHistory: [],
    };
  }

  // Normalize interventions doc to unified allTasks shape
  function _normalizeIntDoc(t) {
    var todayISO = _todayISO();
    if (t.startDate && t.startDate > todayISO) return null;
    return {
      id: 'int_' + t.id, text: t.title || '(Intervention)', desc: t.description || '',
      priority: t.priority || 'normale', slot: t.cpSlot || 'journee',
      dayId: t.cpDayId || MX.todayId(), checkKey: 'int_' + t.id,
      done: t.status === 'terminee', note: '', mine: true, unassigned: false, fromUser: null,
      missionType: 'intervention', accepted: true,
      zone: t.location || '', subZone: '', estimatedDuration: t.estimatedDuration || '',
      dueDate: t.startDate || todayISO, sortOrder: 10,
      _source: 'interventions', _intId: t.id, itemType: 'intervention',
      isPmp: false, pmpData: {}, pmpIntId: '', missionId: '',
      completedChecklist: {}, takenBy: null, takenAt: null, observations: t.observations || '',
      photoAvant: null, photoPendant: null, photoApres: null, pmpComments: [],
      usedParts: t.usedParts || [], interventionComments: t.interventionComments || [],
      interventionHistory: t.interventionHistory || [], status: t.status || 'planifiee',
    };
  }

  // Normalize pmp_interventions doc — only those without a missionId (avoid duplication with missions listener)
  function _normalizePmpDoc(t) {
    if (t.missionId) return null;
    var eqName = t.equipmentName || t.planName || '(PMP)';
    return {
      id: 'pmpd_' + t.id, text: eqName, desc: t.technicalNotes || '',
      priority: t.criticite || 'normale', slot: t.cpSlot || 'journee',
      dayId: t.cpDayId || MX.todayId(), checkKey: 'pmpd_' + t.id,
      done: t.status === 'terminee', note: '', mine: true, unassigned: false, fromUser: null,
      missionType: 'pmp', accepted: true,
      zone: t.zone || '', subZone: t.subZone || '',
      estimatedDuration: t.estimatedDuration ? String(t.estimatedDuration) + ' min' : '',
      dueDate: t.dueDate || '', sortOrder: 10,
      _source: 'pmp_interventions', _pmpId: t.id, itemType: 'pmp',
      isPmp: true, pmpIntId: t.id, missionId: '',
      pmpData: {
        equipmentId: t.equipmentId || '', equipmentName: eqName,
        type: t.type || '', zone: t.zone || '', subZone: t.subZone || '',
        ref: t.ref || '', dueDate: t.dueDate || '', criticite: t.criticite || '',
        estimatedDuration: t.estimatedDuration || '', technicalNotes: t.technicalNotes || '',
        checklistItems: t.checklistItems || [],
      },
      completedChecklist: t.completedChecklist || {},
      takenBy: t.takenBy || null, takenAt: t.takenAt || null, observations: t.observations || '',
      photoAvant: null, photoPendant: null, photoApres: null, pmpComments: t.pmpComments || [],
      usedParts: [], interventionComments: [], interventionHistory: [],
    };
  }

  function _addDaysMM(ds, n) {
    var d = new Date(ds + 'T00:00:00');
    d.setDate(d.getDate() + n);
    return d.toISOString().slice(0, 10);
  }

  function _fmtDur(sec) {
    var h = Math.floor(sec / 3600);
    var m = Math.floor((sec % 3600) / 60);
    var s = sec % 60;
    return (h ? h + 'h' : '') + String(m).padStart(2, '0') + 'min' + String(s).padStart(2, '0') + 's';
  }

  function _fmtDate(ds) {
    if (!ds) return '';
    var p = ds.split('-');
    return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : ds;
  }

  // ══════════════════════════════════════════════
  // PMP CLASSIFICATION HELPERS (v1.1.05)
  // ══════════════════════════════════════════════

  // Converts any date representation to YYYY-MM-DD string.
  // Handles: Firestore Timestamp, ISO string, dayId (YYYYMMDD), ISO datetime.
  function _normalizeMissionDate(t) {
    var raw = '';
    var pd = t.pmpData || {};
    if (pd.dueDate) raw = pd.dueDate;
    else if (t.dueDate) raw = t.dueDate;
    else if (t.dayId)   raw = t.dayId;
    if (!raw) return '';
    // Firestore Timestamp object ({seconds, nanoseconds} or .toDate())
    if (typeof raw === 'object') {
      if (typeof raw.toDate === 'function') return raw.toDate().toISOString().slice(0, 10);
      if (raw.seconds !== undefined) return new Date(raw.seconds * 1000).toISOString().slice(0, 10);
      return '';
    }
    var s = String(raw);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;              // YYYY-MM-DD
    if (/^\d{8}$/.test(s)) return s.slice(0,4)+'-'+s.slice(4,6)+'-'+s.slice(6,8); // YYYYMMDD
    if (s.length > 10 && s[10] === 'T') return s.slice(0, 10); // ISO datetime
    return s;
  }

  // En cours — takenBy == me, indépendant de la date
  function _isPmpRunning(t, curName) {
    if (t.done) return false;
    return t.takenBy === curName;
  }
  // Urgent — dueDate < today, pas terminée, pas prise par moi
  function _isPmpLate(t, todayISO, curName) {
    if (t.done || _isPmpRunning(t, curName)) return false;
    var d = _normalizeMissionDate(t);
    return d !== '' && d < todayISO;
  }
  // Aujourd'hui — dueDate == today OU pas de date, pas terminée, pas prise par moi
  function _isPmpToday(t, todayISO, curName) {
    if (t.done || _isPmpRunning(t, curName)) return false;
    var d = _normalizeMissionDate(t);
    return d === todayISO || d === '';
  }
  // À venir — dueDate > today, pas terminée, pas prise par moi
  function _isPmpFuture(t, todayISO, curName) {
    if (t.done || _isPmpRunning(t, curName)) return false;
    var d = _normalizeMissionDate(t);
    return d !== '' && d > todayISO;
  }
  // Renvoie la catégorie finale ; fallback 'today' si aucune règle ne correspond
  function _getPmpCategory(t, todayISO, curName) {
    if (_isPmpRunning(t, curName)) return 'inprogress';
    if (_isPmpLate(t, todayISO, curName))   return 'urgent';
    if (_isPmpToday(t, todayISO, curName))  return 'today';
    if (_isPmpFuture(t, todayISO, curName)) return 'upcoming';
    // Fallback : une mission ne doit jamais être invisible
    console.warn('[PMP] Mission non classée — fallback vers "Aujourd\'hui"', {
      id: t.id, text: t.text, dueDate: _normalizeMissionDate(t),
      takenBy: t.takenBy, done: t.done
    });
    return 'today';
  }

  // ══════════════════════════════════════════════
  // UNIFIED STATUS HELPER (requested by bug-fix spec)
  // Returns: 'done' | 'progress' | 'late' | 'today' | 'future'
  // ══════════════════════════════════════════════
  function getMissionStatus(mission) {
    var todayISO = new Date().toISOString().slice(0, 10);
    var cu = MX.state.currentUser;
    var curName = cu ? cu.name : '';
    if (mission.done) return 'done';
    var isRunning = mission.takenBy === curName || (!!(mission.assignedTo) && !!mission.started);
    if (isRunning) return 'progress';
    var nd = _normalizeMissionDate({ dueDate: mission.dueDate, dayId: mission.dayId, pmpData: mission.pmpData });
    if (!nd || nd === todayISO) return 'today';
    if (nd < todayISO) return 'late';
    return 'future';
  }

  // ══════════════════════════════════════════════
  // RENDER — TECHNICIAN VIEW
  // ══════════════════════════════════════════════

  function _applyFilters(tasks, todayISO) {
    var filtered = tasks;
    if (_searchQuery) {
      var q = _searchQuery.toLowerCase();
      filtered = filtered.filter(function (t) {
        return (t.text || '').toLowerCase().indexOf(q) !== -1
          || (t.desc || '').toLowerCase().indexOf(q) !== -1
          || (t.zone || '').toLowerCase().indexOf(q) !== -1;
      });
    }
    if (_activeFilter === 'urgent') {
      filtered = filtered.filter(function (t) { return t.priority === 'haute' || t.priority === 'critique'; });
    } else if (_activeFilter === 'retard') {
      filtered = filtered.filter(function (t) {
        // Normalize to YYYY-MM-DD before comparing — t.dueDate may be YYYYMMDD (checklist) or YYYY-MM-DD (intervention)
        var nd = _normalizeMissionDate({ dueDate: t.dueDate, dayId: t.dayId, pmpData: t.pmpData });
        return nd && nd < todayISO && !t.done;
      });
    } else if (_activeFilter === 'done') {
      filtered = filtered.filter(function (t) { return t.done; });
    } else if (_activeFilter === 'todo') {
      filtered = filtered.filter(function (t) { return !t.done; });
    }
    return filtered;
  }

  function _confetti() {
    var now = Date.now();
    if (now - _lastConfettiAt < 5000) return;
    _lastConfettiAt = now;
    var canvas = document.getElementById('mm-confetti-canvas');
    if (!canvas) return;
    canvas.style.display = 'block';
    var ctx = canvas.getContext('2d');
    canvas.width  = window.innerWidth;
    canvas.height = window.innerHeight;
    var particles = [];
    var colors    = ['#8B5CF6','#22c55e','#f97316','#3b82f6','#ec4899','#fbbf24'];
    for (var i = 0; i < 120; i++) {
      particles.push({
        x: Math.random() * canvas.width,
        y: Math.random() * canvas.height - canvas.height,
        r: Math.random() * 6 + 4,
        d: Math.random() * 120 + 60,
        color: colors[Math.floor(Math.random() * colors.length)],
        tilt: Math.floor(Math.random() * 10) - 10,
        tiltInc: 0.07 * (Math.random() - 0.5),
      });
    }
    var angle = 0, frame = 0;
    function draw() {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      angle += 0.01;
      frame++;
      particles.forEach(function (p) {
        p.tilt += p.tiltInc;
        p.y += (Math.cos(angle + p.d) + 1.5) * 2;
        p.x += Math.sin(angle) * 0.8;
        ctx.beginPath();
        ctx.lineWidth = p.r / 2;
        ctx.strokeStyle = p.color;
        ctx.moveTo(p.x + p.tilt + p.r / 4, p.y);
        ctx.lineTo(p.x + p.tilt, p.y + p.tilt + p.r / 4);
        ctx.stroke();
      });
      particles = particles.filter(function (p) { return p.y < canvas.height + 20; });
      if (particles.length > 0 && frame < 300) {
        requestAnimationFrame(draw);
      } else {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        canvas.style.display = 'none';
      }
    }
    draw();
  }

  function _renderTech() {
    var e       = MX.esc;
    var cu      = MX.state.currentUser;
    var today   = new Date();
    var JOURS   = ['Dimanche','Lundi','Mardi','Mercredi','Jeudi','Vendredi','Samedi'];
    var MOIS    = ['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'];
    var dateStr = JOURS[today.getDay()] + ' ' + today.getDate() + ' ' + MOIS[today.getMonth()];
    var todayISO = today.toISOString().slice(0, 10);

    _loadSeenIds();
    var checklistTasks = _getChecklistTasks();
    var allTasks       = _getAllTasks(checklistTasks);

    // Partition
    var myMissions     = allTasks.filter(function (t) { return t.mine && t.accepted !== false && !t.unassigned; });
    var newMissions    = allTasks.filter(function (t) { return t.mine && t.accepted === false && !t.done; });

    // Stats
    var totalCount  = myMissions.length;
    var doneCount   = myMissions.filter(function (t) { return t.done; }).length;
    var todoCount   = myMissions.filter(function (t) { return !t.done; }).length;
    var newCount    = newMissions.length;
    var pct         = totalCount ? Math.round(doneCount / totalCount * 100) : 0;
    var pctCol      = pct >= 80 ? TC.checklist : pct >= 40 ? '#f97316' : TC.intervention;

    // Tab counts (alimentent la barre de filtres segmentée)
    var clCount   = myMissions.filter(function (t) { return t.missionType === 'checklist';    }).length;
    var intCount  = myMissions.filter(function (t) { return t.missionType === 'intervention'; }).length;
    var pmpCount  = myMissions.filter(function (t) { return t.missionType === 'pmp' && !t.done; }).length;
    var toutCount = myMissions.filter(function (t) { return !t.done; }).length;

    // ── Colonne latérale "Créneaux" — les VRAIS créneaux de la journée pour
    // ce technicien (0, 1 ou plusieurs), jamais 3 lignes fixes matin/
    // journée/soir. Source unique : getEffectiveDaySchedule() (priorité
    // week_slots/legacy déjà tranchée, jamais les deux mélangées). ──
    var sideSlots = MX.myInstancesFromSchedule(MX.getEffectiveDaySchedule(MX.todayId()), cu ? cu.name : null);
    var sideUrgentPmp = myMissions.filter(function (t) {
      return t.missionType === 'pmp' && !t.done && getMissionStatus(t) === 'late';
    }).length;
    var sideUrgentInt = myMissions.filter(function (t) {
      return t.missionType === 'intervention' && !t.done && (t.priority === 'haute' || t.priority === 'critique');
    }).length;

    // Hero info
    var nc    = MX.userColors ? MX.userColors(cu.name) : { bg: 'var(--cyan)', fg: '#fff' };
    var avBg  = cu.color || nc.bg;
    var avFg  = cu.color ? (MX._contrastColor ? MX._contrastColor(cu.color) : '#fff') : nc.fg;
    var inits = cu.name.substring(0, 2).toUpperCase();
    var fname = cu.name.split(' ')[0];
    var hour  = today.getHours();
    var greet = hour < 12 ? 'Bonjour' : hour < 18 ? 'Bon après-midi' : 'Bonsoir';
    var ru    = (MX.state.rewardsUsers || {})[cu.name] || {};

    var h = '<div class="mm-v3-wrap">';

    // ── Confetti canvas ─────────────────────────
    h += '<canvas id="mm-confetti-canvas" style="position:fixed;top:0;left:0;width:100%;height:100%;pointer-events:none;z-index:9999;display:none"></canvas>';

    // ── Hero ──────────────────────────────────────
    h += '<div class="mm-v3-hero mtv-hero">'
      + '<div class="mm-v3-hero-av" style="background:' + avBg + ';color:' + avFg + '">' + e(inits) + '</div>'
      + '<div class="mm-v3-hero-txt">'
      + '<div class="mm-v3-hero-greet">' + e(greet) + ', <strong>' + e(fname) + '</strong> 👋</div>'
      + '<div class="mm-v3-hero-date">Voici vos missions du ' + e(dateStr.charAt(0).toLowerCase() + dateStr.slice(1)) + '.</div>'
      + '</div>';
    if (ru.points !== undefined || ru.streak) {
      h += '<div class="mm-v3-hero-xp">';
      if (ru.rank)   h += '<div class="mm-v3-xp-rank">' + e(ru.rank) + '</div>';
      if (ru.points !== undefined) h += '<div class="mm-v3-xp-pts"><span class="mm-v3-xp-val">' + (ru.points || 0) + '</span><span class="mm-v3-xp-lbl">XP</span></div>';
      if (ru.streak) h += '<div class="mm-v3-xp-streak"><span>🔥</span><span class="mm-v3-xp-val">' + ru.streak + '</span><span class="mm-v3-xp-lbl">j</span></div>';
      h += '</div>';
    }
    h += '<button class="mtv-today-btn" onclick="MX.MM.render()"><i class="fas fa-calendar-day"></i> Aujourd\'hui</button>';
    h += '</div>';

    // LOADING ≠ EMPTY (perf V1) : indicateur discret tant que les 5 sources
    // Firestore (missions×2, org_tasks, interventions, pmp_interventions)
    // n'ont pas toutes répondu — n'affecte aucun calcul, purement visuel.
    if (!_ready) {
      h += '<div class="mm-sync-banner"><i class="fas fa-spinner fa-spin"></i> Synchronisation de vos missions…</div>';
    }

    // ── Progression de la journée + 3 KPI — remplace l'ancienne rangée de
    // 4 cartes mis-kpi ; mêmes données déjà calculées ci-dessus (todoCount/
    // doneCount/totalCount/pct), aucun nouveau calcul de statut. ──
    h += '<div class="mm-cp-progress">'
      + '<div class="mm-cp-progress-hd"><span>Progression de la journée</span><strong style="color:' + pctCol + '">' + pct + '%</strong></div>'
      + '<div class="mtv-side-prog-track mm-cp-progress-track"><div class="mtv-side-prog-fill" style="width:' + pct + '%;background:' + pctCol + '"></div></div>'
      + '<div class="mm-cp-progress-sub">' + doneCount + ' / ' + totalCount + ' mission' + (totalCount > 1 ? 's' : '') + ' terminée' + (totalCount > 1 ? 's' : '') + '</div>'
      + '</div>';
    h += '<div class="mm-cp-kpis">'
      + '<div class="mm-cp-kpi"><i class="fas fa-check" style="color:' + TC.checklist + '"></i><strong>' + doneCount + '</strong><span>Terminées</span></div>'
      + '<div class="mm-cp-kpi"><i class="fas fa-list-check" style="color:' + TC.urgence + '"></i><strong>' + todoCount + '</strong><span>Restantes</span></div>'
      + '<div class="mm-cp-kpi"><i class="fas fa-layer-group" style="color:var(--text2)"></i><strong>' + totalCount + '</strong><span>Total</span></div>'
      + '</div>';

    // ── Nouvelles missions ────────────────────────
    if (newCount) {
      h += '<div class="mm-v3-new-zone">'
        + '<div class="mm-v3-new-hd"><i class="fas fa-bell"></i> '
        + newCount + ' nouvelle' + (newCount > 1 ? 's' : '') + ' mission' + (newCount > 1 ? 's' : '') + ' assignée' + (newCount > 1 ? 's' : '')
        + '</div><div class="mm-v3-new-list">';
      newMissions.forEach(function (m) { h += _newMissionCard(m); });
      h += '</div></div>';
    }

    // Bravo + confetti quand plus aucune mission du jour n'est à faire
    // (réutilise todoCount/totalCount déjà calculés, aucun nouveau calcul).
    if (totalCount > 0 && todoCount === 0) {
      h += '<div class="mm-v3-congrats">'
        + '<div class="mm-v3-congrats-ico">🏆</div>'
        + '<div class="mm-v3-congrats-ttl">Toutes les missions terminées !</div>'
        + '<div class="mm-v3-congrats-sub">Félicitations ' + e(fname) + ' !</div>'
        + '</div>';
      setTimeout(function () { if (typeof _confetti === 'function') _confetti(); }, 200);
    }

    // ══════════════════════════════════════════════
    // COCKPIT 3 COLONNES — CE QUE JE DOIS FAIRE / CE QUE JE FAIS / MA JOURNÉE
    // Les 4 anciens onglets (Tout/Missions/PMP/Interventions) deviennent 4
    // FILTRES sur UNE seule liste + UN seul panneau central (validé) —
    // _activeTab porte toujours la même valeur qu'avant ('tout'|'checklist'|
    // 'intervention'|'pmp'), seule sa représentation visuelle change.
    // ══════════════════════════════════════════════
    h += '<div class="mtv-layout mm-cp-layout">';

    // ── Colonne gauche : CE QUE JE DOIS FAIRE ──
    h += '<div class="mm-cp-left">'
      + '<div class="mm-cp-col-ttl"><i class="fas fa-list-check"></i> Ce que je dois faire</div>';

    var CP_FILTERS = [
      { id: 'tout',         l: 'Tout',          count: toutCount },
      { id: 'checklist',    l: 'Checklist',     count: clCount   },
      { id: 'intervention', l: 'Interventions', count: intCount  },
      { id: 'pmp',          l: 'PMP',           count: pmpCount  },
    ];
    h += '<div class="mm-cp-filterbar">';
    CP_FILTERS.forEach(function (f) {
      var active = _activeTab === f.id;
      h += '<button class="mm-cp-filter-btn' + (active ? ' mm-cp-filter-btn--active' : '') + '" data-tab="' + f.id + '" onclick="MX.MM._cpSetFilter(\'' + f.id + '\')">'
        + e(f.l) + (f.count > 0 ? ' <span class="mm-cp-filter-ct">' + f.count + '</span>' : '')
        + '</button>';
    });
    h += '</div>';

    // ── Toolbar: search + Filtres + filter pills ──
    h += '<div class="mm-v3-toolbar mm-cp-toolbar">'
      + '<div class="mtv-toolbar-row">'
      + '<div class="mm-v3-search-wrap">'
      + '<i class="fas fa-magnifying-glass mm-v3-search-ico"></i>'
      + '<input class="mm-v3-search-inp" type="text" placeholder="Rechercher une mission…" value="' + e(_searchQuery) + '" oninput="MX.MM._doMmSearch(this.value)">'
      + (_searchQuery ? '<button class="mm-v3-search-clr" onclick="MX.MM._doMmSearch(\'\')" title="Effacer"><i class="fas fa-times"></i></button>' : '')
      + '</div>'
      + '<button class="mtv-filters-btn' + (_filtersOpen || _activeFilter !== 'all' ? ' mtv-filters-btn--active' : '') + '" onclick="MX.MM.toggleFilters()">'
      + '<i class="fas fa-sliders"></i> Filtres' + (_activeFilter !== 'all' ? ' <span class="mtv-filters-dot"></span>' : '') + '</button>'
      + '</div>';
    if (_filtersOpen) {
      var FILTERS = [
        { id: 'all',    l: 'Toutes'    },
        { id: 'urgent', l: 'Urgent'    },
        { id: 'retard', l: 'En retard' },
        { id: 'todo',   l: 'À faire'   },
        { id: 'done',   l: 'Terminées' },
      ];
      h += '<div class="mm-v3-filter-pills">';
      FILTERS.forEach(function (f) {
        var act = _activeFilter === f.id;
        h += '<button class="mm-v3-fp' + (act ? ' mm-v3-fp--active' : '') + '" onclick="MX.MM.setMmFilter(\'' + f.id + '\')">' + e(f.l) + '</button>';
      });
      h += '</div>';
    }
    h += '</div>';

    h += '<div class="mm-cp-list" id="mm-cp-list">' + _renderCockpitList(myMissions, todayISO) + '</div>';
    h += '</div>'; // mm-cp-left

    // ── Colonne centrale : CE QUE JE FAIS ──
    h += '<div class="mm-cp-center">'
      + '<div id="mm-cp-detail">' + _renderCpDetail(_selectedCardId) + '</div>'
      + '</div>';

    // ── Colonne droite : MA JOURNÉE ──
    h += '<aside class="mm-cp-right">' + _renderCpRight(sideSlots, doneCount, todoCount, totalCount, pct, pctCol, sideUrgentPmp, sideUrgentInt) + '</aside>';
    h += '</div>'; // mm-cp-layout

    // ── Bandeau motivant ──
    h += '<div class="mtv-banner">'
      + '<i class="fas fa-screwdriver-wrench"></i>'
      + '<span>Un site bien entretenu, c\'est un environnement plus sûr pour tous.</span>'
      + '<button class="mtv-banner-btn" onclick="MX.MM.render()"><i class="fas fa-sun"></i> Bonne journée !</button>'
      + '</div>';

    // Hidden file inputs
    h += '<input type="file" id="mm-ph-in" accept="image/*" capture="environment" style="display:none" onchange="MX.MM._onPh(this)">';
    h += '<input type="file" id="pmp-ph-in" accept="image/*" capture="environment" style="display:none" onchange="MX.MM._onPmpPh(this)">';
    h += '<input type="file" id="mm-tout-ph-in" accept="image/*" capture="environment" style="display:none" onchange="MX.MM._onToutPh(this)">';
    h += '<input type="file" id="pmp-direct-ph-in" accept="image/*" capture="environment" style="display:none" onchange="MX.MM._onPmpDirectPh(this)">';

    h += '</div>'; // mm-v3-wrap
    return h;
  }

  // ══════════════════════════════════════════════
  // COCKPIT — data layer (groupement par créneau, liste, sélection)
  // Réutilise myMissions/_getChecklistTasks/_getAllTasks/_applyFilters/
  // getMissionStatus/_toutCardMap/_quickValidate/_quickComment/_quickSignal/
  // _openModuleForCard/_signalerAnomalie tels quels — aucune nouvelle
  // logique métier, uniquement de la présentation.
  // ══════════════════════════════════════════════

  var _selectedCardId = null; // cardId actuellement affiché dans le panneau central

  function _cpBuildGroups() {
    var cu = MX.state.currentUser;
    var mmSchedule = MX.getEffectiveDaySchedule(MX.todayId());
    var groups = [];
    if (mmSchedule.source === 'week_slots') {
      MX.myInstancesFromSchedule(mmSchedule, cu ? cu.name : null).forEach(function (inst) {
        groups.push({ key: inst.id, name: inst.name, icon: inst.icon || '', start: inst.start || '', end: inst.end || '', color: inst.color || '' });
      });
    } else {
      var asg = _getTodayAssignment();
      if (asg) {
        var si = SLOT_INFO[asg.slot] || { l: asg.slot, icon: '' };
        groups.push({ key: asg.slot, name: si.l, icon: si.icon || '', start: '', end: '', color: '' });
      }
    }
    return groups;
  }

  function _cpGroupBlock(g, items) {
    var e = MX.esc;
    var total  = items.length;
    var done   = items.filter(function (t) { return t.done; }).length;
    var pct    = total ? Math.round(done / total * 100) : 0;
    var barCol = pct === 100 ? TC.checklist : pct >= 50 ? '#f97316' : TC.intervention;
    var accent = g.color || barCol;
    var h = '<div class="mm-v3-slot-group mm-cp-group" id="mm-cp-grp-' + e(g.key) + '">'
      + '<div class="mm-v3-slot-hd mm-cp-group-hd" style="--grp-accent:' + accent + '">'
      + (g.icon ? '<span class="mm-v3-slot-icon">' + e(g.icon) + '</span>' : '')
      + '<span class="mm-v3-slot-name">' + e(g.name) + '</span>'
      + (g.start || g.end ? '<span class="mm-v3-slot-sub">' + e(g.start) + (g.start || g.end ? ' – ' : '') + e(g.end) + '</span>' : '')
      + '<div class="mm-v3-slot-prog-wrap"><div class="mm-v3-slot-prog-fill" style="width:' + pct + '%;background:' + barCol + '"></div></div>'
      + '<span class="mm-v3-slot-ct" style="color:' + barCol + '">' + done + '/' + total + '</span>'
      + '</div>'
      + '<div class="mm-cp-rows">';
    items.forEach(function (t) { h += _cpRow(t, accent); });
    h += '</div></div>';
    return h;
  }

  // getMissionStatus() compare _normalizeMissionDate() (attend une date ISO
  // ou un Timestamp) à la date du jour — jamais exercé jusqu'ici pour les
  // missions checklist, dont le dueDate vaut MX.todayId() (un identifiant de
  // jour type "jeudi", pas une date ISO), ce qui le ferait toujours retomber
  // sur 'future'. Une mission checklist n'existe QUE pour le jour courant
  // (_getChecklistTasks ne lit jamais un autre jour) : son statut réel est
  // donc toujours 'today' (ou 'done'), sans appeler _normalizeMissionDate.
  function _cpStatus(t) {
    if (t.missionType === 'checklist') return t.done ? 'done' : 'today';
    return getMissionStatus(t);
  }

  function _cpRow(t, accent) {
    var e      = MX.esc;
    var status = _cpStatus(t);
    var moved  = !!t.movedFrom;
    var sel    = _selectedCardId === t.id;
    var typeInfo = TOUT_TYPE_INFO[t.missionType] || TOUT_TYPE_INFO.tache;
    var metaBits = [];
    if (moved) {
      metaBits.push('<i class="fas fa-bolt"></i> Déplacée depuis ' + e(t.movedFromName || '…'));
    } else {
      metaBits.push(e(typeInfo.l) + (t.zone ? ' · ' + e(t.zone) : ''));
    }
    if (t.done) metaBits.push('Terminé');
    var cls = 'mm-cp-row'
      + (t.done ? ' mm-cp-row--done' : '')
      + (moved ? ' mm-cp-row--moved' : '')
      + (!t.done && status === 'late' ? ' mm-cp-row--late' : '')
      + (sel ? ' mm-cp-row--sel' : '');
    return '<div class="' + cls + '" id="tc-' + e(t.id) + '" data-id="' + e(t.id) + '" style="--row-accent:' + (accent || '#94a3b8') + '" onclick="MX.MM._cpSelectCard(\'' + e(t.id) + '\')">'
      + '<button class="mm-cp-check mm-tc-quick-v' + (t.done ? ' mm-tc-quick-v--done' : '') + '"' + (t.done ? ' disabled' : '') + ' onclick="event.stopPropagation();MX.MM._quickValidate(\'' + e(t.id) + '\')" title="' + (t.done ? 'Validé' : 'Valider') + '" aria-label="Valider">'
      + '<i class="fas fa-square mm-cp-check-off"></i><i class="fas fa-square-check mm-cp-check-on"></i>'
      + '</button>'
      + '<div class="mm-cp-row-body">'
      + '<div class="mm-cp-row-title">' + e(t.text || '(sans titre)') + (t.sync && MX.DB.wsSyncBadge ? MX.DB.wsSyncBadge(t.sync) : '') + '</div>'
      + '<div class="mm-cp-row-meta">' + metaBits.join(' · ') + '</div>'
      + '</div>'
      + (!t.done && status === 'late' ? '<span class="mm-cp-row-flag" title="En retard"></span>' : '')
      + '</div>';
  }

  function _renderCockpitList(myMissions, todayISO) {
    var groups  = _cpBuildGroups();
    var visible = _applyFilters(myMissions.filter(function (t) { return _activeTab === 'tout' || t.missionType === _activeTab; }), todayISO);
    _buildToutCardMap(myMissions);
    var h = '', any = false;
    groups.forEach(function (g) {
      var items = visible.filter(function (t) { return t.missionType === 'checklist' && t.slot === g.key; });
      if (items.length) { any = true; h += _cpGroupBlock(g, items); }
    });
    var intItems = visible.filter(function (t) { return t.missionType === 'intervention'; });
    if (intItems.length) { any = true; h += _cpGroupBlock({ key: '__intervention', name: 'Interventions', icon: '🔧', color: TC.intervention }, intItems); }
    var pmpItems = visible.filter(function (t) { return t.missionType === 'pmp'; });
    if (pmpItems.length) { any = true; h += _cpGroupBlock({ key: '__pmp', name: 'Maintenances PMP', icon: '🛠', color: TC.pmp }, pmpItems); }
    if (!any) {
      // LOADING ≠ EMPTY (perf V1) : tant que les 5 sources Firestore
      // n'ont pas toutes répondu au moins une fois, "0 mission" ne veut
      // rien dire — on ne l'affiche comme un véritable état vide qu'une
      // fois _ready confirmé (voir _checkReady()).
      var stillLoading = !_ready && myMissions.length === 0;
      h += '<div class="mm-v3-empty"><div class="mm-v3-empty-ico">' + (stillLoading ? '⏳' : '📋') + '</div>'
        + '<div class="mm-v3-empty-ttl">' + (stillLoading ? 'Synchronisation de vos missions…' : (myMissions.length === 0 ? 'Aucune mission' : 'Rien à afficher')) + '</div>'
        + '<div class="mm-v3-empty-sub">' + (stillLoading ? 'Récupération des données en cours…' : (myMissions.length === 0 ? 'Aucun élément planifié pour aujourd\'hui.' : 'Ajustez le filtre ou les critères de recherche.')) + '</div></div>';
    }
    return h;
  }

  function _renderCpDetail(cardId) {
    var e = MX.esc;
    var t = cardId ? _toutCardMap[cardId] : null;
    if (!t) {
      return '<button class="mm-cp-d-close mm-cp-d-close--mobile" onclick="MX.MM._cpCloseSheet()"><i class="fas fa-chevron-left"></i> Retour à la liste</button>'
        + '<div class="mm-cp-detail-empty">'
        + '<div class="mm-cp-detail-empty-ico">📋</div>'
        + '<div class="mm-cp-detail-empty-ttl">Sélectionnez une mission</div>'
        + '<div class="mm-cp-detail-empty-sub">Cliquez sur une mission à gauche pour afficher son détail ici.</div>'
        + '</div>';
    }
    var typeInfo   = TOUT_TYPE_INFO[t.missionType] || TOUT_TYPE_INFO.tache;
    var status     = _cpStatus(t);
    var STATUS_MAP = {
      done:     { l: 'Terminé',   col: TC.checklist },
      late:     { l: 'En retard', col: TC.urgence   },
      progress: { l: 'En cours',  col: '#f97316'    },
      today:    { l: 'À faire',   col: '#3b82f6'    },
      future:   { l: 'À venir',   col: '#94a3b8'    },
    };
    var statusInfo = STATUS_MAP[status] || STATUS_MAP.today;
    var pd = t.pmpData || {};
    var techName = t.takenBy || t.assignedTo || (MX.state.currentUser ? MX.state.currentUser.name : '');
    if (Array.isArray(techName)) techName = techName.join(', ');

    var h = '<button class="mm-cp-d-close mm-cp-d-close--mobile" onclick="MX.MM._cpCloseSheet()"><i class="fas fa-chevron-left"></i> Retour à la liste</button>';

    // Titre et badge dans des lignes indépendantes (jamais dans la même ligne
    // flex) : un titre long doit pouvoir passer sur plusieurs lignes sans
    // jamais chevaucher le badge de statut.
    h += '<div class="mm-cp-d-hd">'
      + '<div class="mm-cp-d-hd-top">'
      + '<div class="mm-cp-d-hd-ico" style="background:' + typeInfo.color + '22;color:' + typeInfo.color + '"><i class="fas ' + typeInfo.icon + '"></i></div>'
      + '<div class="mm-cp-d-title">' + e(pd.equipmentName || t.text || '(sans titre)') + '</div>'
      + '</div>'
      + '<div class="mm-cp-d-hd-bottom">'
      + '<div class="mm-cp-d-sub">'
      + (t.slot && SLOT_INFO[t.slot] ? e(SLOT_INFO[t.slot].l) + ' · ' : '')
      + ((t.start || t.end) ? e(t.start || '') + (t.start || t.end ? '–' : '') + e(t.end || '') + ' · ' : '')
      + e(techName || '')
      + '</div>'
      + '<span class="mm-cp-d-badge" style="background:' + statusInfo.col + '22;color:' + statusInfo.col + '">' + e(statusInfo.l) + '</span>'
      + '</div>'
      + '</div>';

    if (t.movedFrom) {
      h += '<div class="mm-cp-d-moved"><i class="fas fa-bolt"></i> Déplacée depuis ' + e(t.movedFromName || '—') + '</div>';
    }

    var desc = t.description || t.desc || pd.description || '';
    if (desc && String(desc).trim()) {
      h += '<div class="mm-cp-d-section"><div class="mm-cp-d-section-hd">Description</div>'
        + '<div class="mm-cp-d-desc">' + e(desc) + '</div></div>';
    }

    var items = pd.checklistItems || [];
    if (items.length) {
      var completed = t.completedChecklist || {};
      var canEdit   = !t.done;
      var toggleFn  = t._source === 'pmp_interventions' ? '_toggleCheckDirect' : '_toggleCheck';
      h += '<div class="mm-cp-d-section"><div class="mm-cp-d-section-hd">Checklist</div><div class="mm-cp-d-checklist">';
      items.forEach(function (it, idx) {
        var ck = completed[String(idx)] || completed[idx];
        h += '<label class="mm-cp-ck-item' + (ck ? ' mm-cp-ck-item--done' : '') + '">'
          + '<input type="checkbox"' + (ck ? ' checked' : '') + (canEdit ? '' : ' disabled')
          + ' onchange="MX.MM.' + toggleFn + '(\'' + e(t.id) + '\',' + idx + ',this.checked)">'
          + '<span>' + e(it.text || it) + '</span></label>';
      });
      h += '</div></div>';
    }

    var infoRows = [];
    // Une mission checklist a dueDate = MX.todayId() (identifiant de jour,
    // ex. "jeudi"), pas une date ISO — elle n'existe de toute façon que pour
    // aujourd'hui (_getChecklistTasks), donc _todayISO() est la vraie date.
    infoRows.push(['Date', _fmtDate(t.missionType === 'checklist' ? _todayISO() : (t.dueDate || _todayISO()))]);
    if (t.slot && SLOT_INFO[t.slot]) infoRows.push(['Créneau', SLOT_INFO[t.slot].l]);
    infoRows.push(['Catégorie', typeInfo.l]);
    var site = pd.zone || t.zone || '';
    if (site) infoRows.push(['Site', site + ((pd.subZone || t.subZone) ? ' · ' + (pd.subZone || t.subZone) : '')]);
    if (t.priority && t.priority !== 'normale') infoRows.push(['Priorité', t.priority]);
    if (t.estimatedDuration) infoRows.push(['Durée estimée', t.estimatedDuration]);
    h += '<div class="mm-cp-d-section"><div class="mm-cp-d-section-hd">Informations</div><div class="mm-cp-d-info-grid">';
    infoRows.forEach(function (r) {
      h += '<div class="mm-cp-d-info-row"><span>' + e(r[0]) + '</span><strong>' + e(r[1]) + '</strong></div>';
    });
    h += '</div></div>';

    h += '<div class="mm-cp-d-actions">';
    if (!t.done) {
      h += '<button class="mm-cp-act mm-cp-act--main" onclick="MX.MM._quickValidate(\'' + e(t.id) + '\')"><i class="fas fa-check"></i> Terminer</button>';
    }
    h += '<button class="mm-cp-act" onclick="MX.MM._quickComment(\'' + e(t.id) + '\')"><i class="fas fa-note-sticky"></i> Ajouter une note</button>';
    if (t.missionType === 'pmp' && t._source === 'pmp_interventions') {
      h += '<button class="mm-cp-act mm-cp-act--warn" onclick="MX.MM._signalerAnomalie(\'' + e(t._pmpId) + '\',\'' + e(pd.equipmentName || '') + '\',\'' + e(pd.zone || '') + '\')"><i class="fas fa-triangle-exclamation"></i> Signaler un problème</button>';
    } else {
      h += '<button class="mm-cp-act mm-cp-act--warn" onclick="MX.MM._quickSignal(\'' + e(t.id) + '\')"><i class="fas fa-triangle-exclamation"></i> Signaler un problème</button>';
    }
    if (t.missionType === 'intervention' || t.missionType === 'pmp') {
      h += '<button class="mm-cp-act mm-cp-act--ghost" onclick="MX.MM._openModuleForCard(\'' + e(t.id) + '\')"><i class="fas fa-up-right-and-down-left-from-center"></i> Détails complets</button>';
    }
    h += '</div>';

    return h;
  }

  function _renderCpRight(sideSlots, doneCount, todoCount, totalCount, pct, pctCol, sideUrgentPmp, sideUrgentInt) {
    var e = MX.esc;
    var h = '<div class="mm-cp-right-section">'
      + '<div class="mtv-side-hd"><i class="fas fa-calendar-day"></i><span>Ma journée</span></div>';
    if (!sideSlots.length) {
      h += '<div class="mm-cp-right-empty">Aucun créneau aujourd\'hui</div>';
    }
    sideSlots.forEach(function (s) {
      var timeLbl = s.start || s.end ? (e(s.start) + (s.start || s.end ? ' – ' : '') + e(s.end)) : '';
      h += '<div class="mtv-side-slot" onclick="MX.MM._cpGoToSlot(\'' + e(s.id) + '\')">'
        + '<span class="mtv-side-slot-ico">' + e(s.icon || '') + '</span>'
        + '<div class="mtv-side-slot-info"><span class="mtv-side-slot-lbl">' + e(s.name) + '</span><span class="mtv-side-slot-time">' + timeLbl + '</span></div>'
        + '<span class="mtv-side-slot-ct">' + s.done + '/' + s.total + '</span>'
        + '<i class="fas fa-chevron-right mtv-side-slot-chev"></i>'
        + '</div>';
    });
    h += '</div>';

    h += '<div class="mm-cp-right-section">'
      + '<div class="mtv-side-hd"><i class="fas fa-chart-simple"></i><span>Statistiques</span></div>'
      + '<div class="mtv-side-prog-track"><div class="mtv-side-prog-fill" style="width:' + pct + '%;background:' + pctCol + '"></div></div>'
      + '<div class="mtv-side-stats">'
      + '<div class="mtv-side-stat"><strong style="color:' + TC.checklist + '">' + doneCount + '</strong><span>Terminées</span></div>'
      + '<div class="mtv-side-stat"><strong style="color:' + TC.urgence + '">' + todoCount + '</strong><span>Restantes</span></div>'
      + '<div class="mtv-side-stat"><strong>' + totalCount + '</strong><span>Total</span></div>'
      + '</div></div>';

    if (sideUrgentInt > 0 || sideUrgentPmp > 0) {
      h += '<div class="mm-cp-right-section">'
        + '<div class="mtv-side-hd"><i class="fas fa-triangle-exclamation" style="color:' + TC.urgence + '"></i><span>À traiter en priorité</span></div>';
      if (sideUrgentPmp > 0) {
        h += '<div class="mtv-side-alert" onclick="MX.MM._cpSetFilter(\'pmp\')">'
          + '<span class="mtv-side-alert-n" style="background:' + TC.urgence + '">' + sideUrgentPmp + '</span>'
          + '<span>PMP en retard</span><i class="fas fa-chevron-right"></i></div>';
      }
      if (sideUrgentInt > 0) {
        h += '<div class="mtv-side-alert" onclick="MX.MM._cpSetFilter(\'intervention\')">'
          + '<span class="mtv-side-alert-n" style="background:' + TC.urgence + '">' + sideUrgentInt + '</span>'
          + '<span>Intervention' + (sideUrgentInt > 1 ? 's' : '') + ' urgente' + (sideUrgentInt > 1 ? 's' : '') + '</span><i class="fas fa-chevron-right"></i></div>';
      }
      h += '</div>';
    }
    return h;
  }

  // ── Filtre : rerend UNIQUEMENT la liste de gauche (#mm-cp-list), jamais
  // toute la page — le panneau central garde son contenu (_toutCardMap
  // couvre toujours myMissions en entier, quel que soit le filtre actif). ──
  function _cpSetFilter(tab) {
    if (_activeTab === tab) return;
    _activeTab = tab;
    _markTabSeen(tab);
    var todayISO       = _todayISO();
    var checklistTasks = _getChecklistTasks();
    var allTasks       = _getAllTasks(checklistTasks);
    var myMissions      = allTasks.filter(function (t) { return t.mine && t.accepted !== false && !t.unassigned; });
    var listEl = document.getElementById('mm-cp-list');
    if (listEl) listEl.innerHTML = _renderCockpitList(myMissions, todayISO);
    document.querySelectorAll('.mm-cp-filter-btn').forEach(function (b) {
      b.classList.toggle('mm-cp-filter-btn--active', b.getAttribute('data-tab') === tab);
    });
  }

  // ── Sélection : rerend UNIQUEMENT le panneau central (#mm-cp-detail),
  // jamais toute la page. ──
  function _cpSelectCard(cardId) {
    if (_selectedCardId === cardId) return;
    var prevId = _selectedCardId;
    _selectedCardId = cardId;
    if (prevId) {
      var prevEl = document.getElementById('tc-' + prevId);
      if (prevEl) prevEl.classList.remove('mm-cp-row--sel');
    }
    var newEl = document.getElementById('tc-' + cardId);
    if (newEl) newEl.classList.add('mm-cp-row--sel');
    var panel = document.getElementById('mm-cp-detail');
    if (panel) panel.innerHTML = _renderCpDetail(cardId);
    if (window.innerWidth < 860) document.body.classList.add('mm-cp-sheet-open');
  }

  function _cpCloseSheet() {
    document.body.classList.remove('mm-cp-sheet-open');
  }

  // ── Clic sur un créneau de "Ma journée" → montre ce créneau à gauche
  // (change le filtre si besoin, puis scrolle/pulse le groupe correspondant),
  // sans jamais ouvrir de nouvel onglet ni recharger la page. ──
  function _cpGoToSlot(slotKey) {
    var needsFilterSwitch = _activeTab === 'intervention' || _activeTab === 'pmp';
    if (needsFilterSwitch) _cpSetFilter('tout');
    setTimeout(function () {
      var el = document.getElementById('mm-cp-grp-' + slotKey);
      if (!el) return;
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      el.classList.add('mm-cp-group--pulse');
      setTimeout(function () { el.classList.remove('mm-cp-group--pulse'); }, 900);
    }, needsFilterSwitch ? 60 : 0);
  }

  // ══════════════════════════════════════════════
  // PMP TECH SUB-TABS (v1.1.00)
  // ══════════════════════════════════════════════

  function _pmpSubTabBar(counts) {
    var tabs = [
      { id: 'today',      l: "Aujourd'hui",  icon: 'fas fa-sun',                   ct: counts.today,      red: false },
      { id: 'upcoming',   l: 'À venir',      icon: 'fas fa-calendar-days',         ct: counts.upcoming,   red: false },
      { id: 'inprogress', l: 'En cours',     icon: 'fas fa-spinner',               ct: counts.inprogress, red: false },
      { id: 'urgent',     l: 'Urgent',       icon: 'fas fa-triangle-exclamation',  ct: counts.urgent,     red: true  },
    ];
    var h = '<div class="pmp-tech-subtabs">';
    tabs.forEach(function (tab) {
      var active = _pmpSubTab === tab.id;
      h += '<button class="pmp-tech-subtab' + (active ? ' pmp-tech-subtab--active' : '') + (tab.red ? ' pmp-tech-subtab--urgent' : '') + '"'
        + ' onclick="MX.MM.setPmpSubTab(\'' + tab.id + '\')">'
        + '<i class="' + tab.icon + '"></i><span>' + tab.l + '</span>'
        + (tab.ct > 0 ? '<span class="pmp-tech-subtab-ct' + (tab.red && tab.ct > 0 ? ' pmp-tech-subtab-ct--red' : '') + '">' + tab.ct + '</span>' : '')
        + '</button>';
    });
    h += '</div>';
    return h;
  }

  function _pmpAiBlock(t) {
    var pd    = t.pmpData || {};
    var notes = pd.technicalNotes || pd.observations || '';
    var items = pd.checklistItems || [];
    var dur   = pd.estimatedDuration || '';
    var prio  = t.priority || pd.criticite || '';
    if (!notes && !items.length && !dur && !prio) return '';
    var e = MX.esc;
    var h = '<div class="pmp-ai-block">'
      + '<div class="pmp-ai-block-hdr"><i class="fas fa-robot"></i> Aide à l\'intervention</div>';
    if (dur) {
      h += '<div class="pmp-ai-block-section"><span class="pmp-ai-block-lbl"><i class="fas fa-clock"></i> Durée estimée</span>'
        + '<span class="pmp-ai-block-item">' + e(dur) + '</span></div>';
    }
    if (prio === 'haute' || prio === 'critique') {
      var prioCol = prio === 'critique' ? '#ef4444' : '#f97316';
      h += '<div class="pmp-ai-block-section"><span class="pmp-ai-block-lbl"><i class="fas fa-gauge-high" style="color:' + prioCol + '"></i> Criticité</span>'
        + '<span class="pmp-ai-block-item" style="color:' + prioCol + '">' + e(prio.charAt(0).toUpperCase() + prio.slice(1)) + '</span></div>';
    }
    if (items.length) {
      h += '<div class="pmp-ai-block-section"><span class="pmp-ai-block-lbl"><i class="fas fa-list-check"></i> Tâches (' + items.length + ')</span>';
      items.slice(0, 3).forEach(function (it) {
        h += '<div class="pmp-ai-block-item">' + e(typeof it === 'string' ? it : (it.label || it.text || '')) + '</div>';
      });
      if (items.length > 3) h += '<div class="pmp-ai-block-more">+' + (items.length - 3) + ' de plus</div>';
      h += '</div>';
    }
    if (notes) {
      var shortNotes = notes.length > 120 ? notes.substring(0, 120) + '…' : notes;
      h += '<div class="pmp-ai-block-section"><span class="pmp-ai-block-lbl"><i class="fas fa-note-sticky"></i> Notes techniques</span>'
        + '<div class="pmp-ai-block-notes">' + e(shortNotes) + '</div></div>';
    }
    h += '</div>';
    return h;
  }

  function _pmpCardToday(t, fallbackIds) {
    var e         = MX.esc;
    var pd        = t.pmpData || {};
    var today     = new Date().toISOString().slice(0, 10);
    var isLate    = pd.dueDate && pd.dueDate < today;
    var isFallback = fallbackIds && fallbackIds.indexOf(t.id) !== -1;
    var cu        = MX.state.currentUser;
    var curName   = cu ? cu.name : '';
    var mid       = e(t.missionId || t.id);
    var h = '<div class="pmp-tech-card' + (isLate ? ' pmp-tech-card--late' : '') + '">'
      + '<div class="pmp-tech-card-bar"></div>'
      + '<div class="pmp-tech-card-inner">'
      + '<div class="pmp-tech-card-head">'
      + '<div><div class="pmp-tech-card-title">' + e(pd.equipmentName || t.text) + '</div>'
      + (pd.family || pd.eqType ? '<div class="pmp-tech-card-family">' + e(pd.family || pd.eqType) + '</div>' : '')
      + '</div>';
    if (isFallback) h += '<span class="pmp-tech-card-badge" style="background:rgba(234,179,8,.15);color:#ca8a04;border:1px solid rgba(234,179,8,.3)">Diagnostic</span>';
    else if (t.priority === 'critique') h += '<span class="pmp-tech-card-badge pmp-tech-card-badge--crit">CRITIQUE</span>';
    else if (t.priority === 'haute') h += '<span class="pmp-tech-card-badge pmp-tech-card-badge--urg">URGENT</span>';
    h += '</div>';
    h += '<div class="mm-v3-card-meta">';
    if (pd.zone) h += '<span class="mm-v3-meta-it"><i class="fas fa-location-dot"></i>' + e(pd.zone) + (pd.subZone ? ' · ' + e(pd.subZone) : '') + '</span>';
    if (pd.estimatedDuration) h += '<span class="mm-v3-meta-it"><i class="fas fa-clock"></i>' + e(pd.estimatedDuration) + '</span>';
    h += '</div>';
    h += _pmpAiBlock(t);
    h += '<div class="mm-v3-card-actions">';
    if (!t.takenBy) {
      h += '<button class="mm-v3-act-main mm-v3-act-main--take" onclick="MX.MM._takePmpMission(\'' + mid + '\')">'
        + '<i class="fas fa-right-to-bracket"></i><span>📥 Prendre</span></button>';
    } else if (t.takenBy === curName) {
      h += '<button class="mm-v3-act-main mm-v3-act-main--open" onclick="MX.MM._openPmpDetail(\'' + mid + '\')">'
        + '<i class="fas fa-folder-open"></i><span>Ouvrir</span></button>';
    } else {
      h += '<span class="mm-v3-card-taken-info"><i class="fas fa-user-gear"></i> ' + e(t.takenBy) + '</span>';
    }
    h += '</div></div></div>';
    return h;
  }

  function _pmpCardUpcoming(t, todayISO) {
    var e   = MX.esc;
    var pd  = t.pmpData || {};
    var due = pd.dueDate || '';
    var daysUntil = 0;
    if (due && due > todayISO) {
      daysUntil = Math.round((new Date(due + 'T00:00:00') - new Date(todayISO + 'T00:00:00')) / 86400000);
    }
    var items = pd.checklistItems || [];
    var h = '<div class="pmp-tech-card pmp-tech-card--upcoming">'
      + '<div class="pmp-tech-card-bar"></div>'
      + '<div class="pmp-tech-card-inner">'
      + '<div class="pmp-tech-card-head">'
      + '<div><div class="pmp-tech-card-title">' + e(pd.equipmentName || t.text) + '</div>'
      + (pd.family || pd.eqType ? '<div class="pmp-tech-card-family">' + e(pd.family || pd.eqType) + '</div>' : '')
      + '</div>'
      + (daysUntil > 0 ? '<div class="pmp-tech-card-days">J-' + daysUntil + '</div>' : '')
      + '</div>';
    h += '<div class="mm-v3-card-meta">';
    if (pd.zone) h += '<span class="mm-v3-meta-it"><i class="fas fa-location-dot"></i>' + e(pd.zone) + (pd.subZone ? ' · ' + e(pd.subZone) : '') + '</span>';
    if (due) h += '<span class="mm-v3-meta-it"><i class="fas fa-calendar"></i>' + _fmtDate(due) + '</span>';
    if (pd.estimatedDuration) h += '<span class="mm-v3-meta-it"><i class="fas fa-clock"></i>' + e(pd.estimatedDuration) + '</span>';
    h += '</div>';
    if (items.length) {
      h += '<div class="pmp-tech-upcoming-prep"><div class="pmp-tech-prep-lbl"><i class="fas fa-clipboard-list"></i> Préparer</div>';
      items.slice(0, 3).forEach(function (it) {
        h += '<div class="pmp-tech-prep-item"><i class="fas fa-circle-dot"></i> ' + e(typeof it === 'string' ? it : (it.label || it.text || '')) + '</div>';
      });
      if (items.length > 3) h += '<div class="pmp-tech-prep-more">+' + (items.length - 3) + ' tâches supplémentaires</div>';
      h += '</div>';
    }
    if (pd.technicalNotes) {
      var sn = pd.technicalNotes.length > 80 ? pd.technicalNotes.substring(0, 80) + '…' : pd.technicalNotes;
      h += '<div class="pmp-tech-upcoming-notes"><i class="fas fa-note-sticky"></i> ' + e(sn) + '</div>';
    }
    h += '</div></div>';
    return h;
  }

  function _pmpCardInProgress(t) {
    var e      = MX.esc;
    var pd     = t.pmpData || {};
    var items  = pd.checklistItems || [];
    var doneC  = Object.keys(t.completedChecklist || {}).filter(function (k) { return t.completedChecklist[k]; }).length;
    var mid    = e(t.missionId || t.id);
    var h = '<div class="pmp-tech-card pmp-tech-card--inprogress">'
      + '<div class="pmp-tech-card-bar"></div>'
      + '<div class="pmp-tech-card-inner">'
      + '<div class="pmp-tech-card-head">'
      + '<div><div class="pmp-tech-card-title">' + e(pd.equipmentName || t.text) + '</div>'
      + (pd.family || pd.eqType ? '<div class="pmp-tech-card-family">' + e(pd.family || pd.eqType) + '</div>' : '')
      + '</div>'
      + '<span class="pmp-tech-card-badge pmp-tech-card-badge--inprog">En cours</span>'
      + '</div>';
    h += '<div class="mm-v3-card-meta">';
    if (pd.zone) h += '<span class="mm-v3-meta-it"><i class="fas fa-location-dot"></i>' + e(pd.zone) + (pd.subZone ? ' · ' + e(pd.subZone) : '') + '</span>';
    if (pd.estimatedDuration) h += '<span class="mm-v3-meta-it"><i class="fas fa-clock"></i>' + e(pd.estimatedDuration) + '</span>';
    h += '</div>';
    if (items.length) {
      var pmpPct = Math.round(doneC / items.length * 100);
      h += '<div class="mm-v3-pmp-prog">'
        + '<div class="mm-v3-pmp-prog-track"><div class="mm-v3-pmp-prog-fill" style="width:' + pmpPct + '%;background:' + TC.pmp + '"></div></div>'
        + '<span class="mm-v3-pmp-prog-lbl">' + doneC + '/' + items.length + ' tâches — ' + pmpPct + '%</span></div>';
    }
    h += '<div class="mm-v3-card-actions">'
      + '<button class="mm-v3-act-sec" onclick="MX.MM._openPmpDetail(\'' + mid + '\')" title="Détail">'
      + '<i class="fas fa-folder-open"></i><span>Détail</span></button>'
      + '<button class="mm-v3-act-main mm-v3-act-main--release" onclick="MX.MM._releasePmpMission(\'' + mid + '\')">'
      + '<i class="fas fa-arrow-rotate-left"></i><span>Rendre</span></button>'
      + '<button class="mm-v3-act-main mm-v3-act-main--validate" onclick="MX.MM._confirmTerminePmp(\'' + mid + '\')">'
      + '<i class="fas fa-circle-check"></i><span>Valider</span></button>'
      + '</div></div></div>';
    return h;
  }

  function _pmpCardUrgent(t, todayISO) {
    var e       = MX.esc;
    var pd      = t.pmpData || {};
    var isLate  = pd.dueDate && pd.dueDate < todayISO;
    var cu      = MX.state.currentUser;
    var curName = cu ? cu.name : '';
    var mid     = e(t.missionId || t.id);
    var h = '<div class="pmp-tech-card pmp-tech-card--urgent">'
      + '<div class="pmp-tech-card-bar"></div>'
      + '<div class="pmp-tech-card-inner">'
      + '<div class="pmp-tech-card-head">'
      + '<div><div class="pmp-tech-card-title">' + e(pd.equipmentName || t.text) + '</div>'
      + (pd.family || pd.eqType ? '<div class="pmp-tech-card-family">' + e(pd.family || pd.eqType) + '</div>' : '')
      + '</div>';
    if (isLate) h += '<span class="pmp-tech-card-badge pmp-tech-card-badge--crit">RETARD</span>';
    else if (t.priority === 'critique') h += '<span class="pmp-tech-card-badge pmp-tech-card-badge--crit">CRITIQUE</span>';
    else if (t.priority === 'haute') h += '<span class="pmp-tech-card-badge pmp-tech-card-badge--urg">URGENT</span>';
    h += '</div>';
    h += '<div class="mm-v3-card-meta">';
    if (pd.zone) h += '<span class="mm-v3-meta-it"><i class="fas fa-location-dot"></i>' + e(pd.zone) + (pd.subZone ? ' · ' + e(pd.subZone) : '') + '</span>';
    if (pd.dueDate) {
      h += '<span class="mm-v3-meta-it"><i class="fas fa-calendar' + (isLate ? '' : '-days') + '"></i>' + _fmtDate(pd.dueDate);
      if (isLate) h += ' <span style="color:#ef4444;font-weight:600">(RETARD)</span>';
      h += '</span>';
    }
    if (pd.estimatedDuration) h += '<span class="mm-v3-meta-it"><i class="fas fa-clock"></i>' + e(pd.estimatedDuration) + '</span>';
    h += '</div>';
    h += _pmpAiBlock(t);
    h += '<div class="mm-v3-card-actions">';
    if (!t.takenBy) {
      h += '<button class="mm-v3-act-main mm-v3-act-main--take" onclick="MX.MM._takePmpMission(\'' + mid + '\')">'
        + '<i class="fas fa-right-to-bracket"></i><span>📥 Prendre</span></button>';
    } else if (t.takenBy === curName) {
      h += '<button class="mm-v3-act-main mm-v3-act-main--open" onclick="MX.MM._openPmpDetail(\'' + mid + '\')">'
        + '<i class="fas fa-folder-open"></i><span>Ouvrir</span></button>';
    } else {
      h += '<span class="mm-v3-card-taken-info"><i class="fas fa-user-gear"></i> ' + e(t.takenBy) + '</span>';
    }
    h += '</div></div></div>';
    return h;
  }

  // ══════════════════════════════════════════════
  // TOUT WORKSPACE — helpers, timer, actions
  // ══════════════════════════════════════════════

  function _parseDuration(str) {
    if (!str) return 0;
    var s = String(str).toLowerCase().trim();
    var mh = s.match(/(\d+)\s*h\s*(\d+)?/);
    if (mh) return parseInt(mh[1], 10) * 60 + parseInt(mh[2] || 0, 10);
    var mm = s.match(/(\d+)/);
    return mm ? parseInt(mm[1], 10) : 0;
  }

  function _fmtMinutes(n) {
    if (!n) return '';
    var h2 = Math.floor(n / 60), m2 = n % 60;
    return h2 ? h2 + 'h' + (m2 ? String(m2).padStart(2, '0') : '') : m2 + ' min';
  }

  function _fmtElapsed(ms) {
    var s  = Math.floor(ms / 1000);
    var hh = Math.floor(s / 3600);
    var mm = Math.floor((s % 3600) / 60);
    var ss = s % 60;
    return (hh ? String(hh).padStart(2, '0') + ':' : '')
         + String(mm).padStart(2, '0') + ':' + String(ss).padStart(2, '0');
  }

  function _buildToutCardMap(tasks) {
    _toutCardMap = {};
    tasks.forEach(function (t) { _toutCardMap[t.id] = t; });
  }

  function _toggleCard(cardId) {
    var el = document.getElementById('tc-' + cardId);
    if (!el) return;
    var isExp = el.classList.contains('mm-tc--expanded');
    // Collapse any previously expanded card
    if (_expandedCardId && _expandedCardId !== cardId) {
      var prev = document.getElementById('tc-' + _expandedCardId);
      if (prev) prev.classList.remove('mm-tc--expanded');
    }
    if (isExp) {
      el.classList.remove('mm-tc--expanded');
      _expandedCardId = null;
    } else {
      el.classList.add('mm-tc--expanded');
      _expandedCardId = cardId;
    }
  }

  function _startTimer(cardId) {
    if (_timerState && _timerState.cardId !== cardId) {
      _pauseTimer();
    }
    if (!_timerState || _timerState.cardId !== cardId) {
      _timerState = { cardId: cardId, startMs: Date.now(), elapsed: 0 };
    } else {
      _timerState.startMs = Date.now();
    }
    if (_timerInterval) clearInterval(_timerInterval);
    _timerInterval = setInterval(function () {
      if (!_timerState) return;
      var total = _timerState.elapsed + (Date.now() - _timerState.startMs);
      var el    = document.getElementById('tc-timer-' + _timerState.cardId);
      if (el) el.textContent = _fmtElapsed(total);
    }, 1000);
    var sb = document.getElementById('tc-timer-start-' + cardId);
    var pb = document.getElementById('tc-timer-pause-' + cardId);
    if (sb) sb.style.display = 'none';
    if (pb) pb.style.display = '';
  }

  function _pauseTimer() {
    if (!_timerState) return;
    _timerState.elapsed += Date.now() - _timerState.startMs;
    if (_timerInterval) { clearInterval(_timerInterval); _timerInterval = null; }
    var sb = document.getElementById('tc-timer-start-' + _timerState.cardId);
    var pb = document.getElementById('tc-timer-pause-' + _timerState.cardId);
    if (sb) sb.style.display = '';
    if (pb) pb.style.display = 'none';
  }

  function _animateCardDone(cardId) {
    var el = document.getElementById('tc-' + cardId);
    if (!el) return;
    el.classList.add('mm-tc--done');
    var qv = el.querySelector('.mm-tc-quick-v');
    if (qv) qv.classList.add('mm-tc-quick-v--done');
  }

  function _quickValidate(cardId) {
    var t = _toutCardMap[cardId];
    if (!t) return;
    if (t.done) { MX.toast('Déjà terminé ✓'); return; }
    var cu  = MX.state.currentUser;
    var src = t._source;
    var mt  = t.missionType;

    if (src === 'org_tasks') {
      MX.syncStart && MX.syncStart();
      db.collection('org_tasks').doc(t._orgTaskId).update({ done: true, doneBy: cu ? cu.name : '', doneAt: FV.serverTimestamp() })
        .then(function () { MX.syncEnd && MX.syncEnd(); MX.toast('Tâche validée ✓'); _animateCardDone(cardId); })
        .catch(function (err) { MX.syncFail && MX.syncFail(); MX.toast('Erreur: ' + err.message, true); });

    } else if (src === 'interventions') {
      MX.syncStart && MX.syncStart();
      // completedAt (horodatage serveur) = date RÉELLE de validation, comme le
      // bouton « Terminer » de l'onglet Interventions : utilisée par le RVI et
      // par le masquage automatique des terminées. doneDate/doneBy conservés.
      db.collection('interventions').doc(t._intId).update({ status: 'terminee', doneDate: _todayISO(), doneBy: cu ? cu.name : '', completedAt: FV.serverTimestamp(), completedBy: cu ? cu.name : '' })
        .then(function () { MX.syncEnd && MX.syncEnd(); MX.toast('Intervention terminée ✓'); _animateCardDone(cardId); })
        .catch(function (err) { MX.syncFail && MX.syncFail(); MX.toast('Erreur: ' + err.message, true); });

    } else if (src === 'pmp_interventions') {
      MX.syncStart && MX.syncStart();
      db.collection('pmp_interventions').doc(t._pmpId).update({ status: 'terminee', doneDate: _todayISO(), doneBy: cu ? cu.name : '' })
        .then(function () { MX.syncEnd && MX.syncEnd(); MX.toast('PMP terminé ✓'); _animateCardDone(cardId); })
        .catch(function (err) { MX.syncFail && MX.syncFail(); MX.toast('Erreur: ' + err.message, true); });

    } else if (mt === 'pmp') {
      _confirmTerminePmp(t.id);

    } else if (mt === 'intervention') {
      _validateIntMission(t.id);

    } else {
      // Checklist task (no _source) — toggle via Checklist module.
      // A transferred task must be validated under the *receiving* technician's
      // own key (toggleTransferred), never the original assignee's (toggle).
      if (t.fromUser) {
        MX.Pages.Checklist.toggleTransferred(t.dayId, t.slot, t.id, t.transferId);
      } else {
        var ck = t.checkKey || '';
        var parts = ck.split('_');
        if (parts.length >= 3) {
          MX.Pages.Checklist.toggle(parts[0], parts[1], parts.slice(2).join('_'));
        } else {
          MX.Pages.Checklist.toggle(t.dayId, t.slot, t.id);
        }
      }
      _animateCardDone(cardId);
    }
  }

  function _quickPhoto(cardId) {
    _pendingPhCardId = cardId;
    var inp = document.getElementById('mm-tout-ph-in');
    if (inp) inp.click();
  }

  function _onToutPh(input) {
    var cardId = _pendingPhCardId;
    if (!cardId || !input.files || !input.files[0]) return;
    var t    = _toutCardMap[cardId];
    var file = input.files[0];
    var reader = new FileReader();
    reader.onload = function (ev) {
      var img = new Image();
      img.onload = function () {
        var canvas = document.createElement('canvas');
        var maxW   = 800;
        var scale  = img.width > maxW ? maxW / img.width : 1;
        canvas.width  = Math.round(img.width  * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        var dataUrl = canvas.toDataURL('image/jpeg', 0.7);
        var cu = MX.state.currentUser;
        var docKey = t ? (t._source || 'task') + '_' + (t._orgTaskId || t._intId || t._pmpId || t.id) : cardId;
        MX.syncStart && MX.syncStart();
        db.collection('task_photos').doc(docKey).set(
          { photos: FV.arrayUnion({ data: dataUrl, by: cu ? cu.name : '?', ts: FV.serverTimestamp() }) },
          { merge: true }
        ).then(function () { MX.syncEnd && MX.syncEnd(); MX.toast('Photo jointe ✓'); })
         .catch(function (err) { MX.syncFail && MX.syncFail(); MX.toast('Erreur photo: ' + err.message, true); });
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
    input.value = '';
  }

  function _quickComment(cardId) {
    var t = _toutCardMap[cardId];
    if (!t) return;
    var e = MX.esc;
    document.getElementById('m-title').textContent = 'Ajouter une note';
    document.getElementById('m-sub').innerHTML =
      '<div style="font-size:12px;color:var(--text2);margin-bottom:8px">' + e(t.text) + '</div>'
      + '<textarea id="tc-cmt-ta" placeholder="Votre commentaire…" '
      + 'style="width:100%;min-height:80px;padding:9px;border:1px solid var(--border2);border-radius:8px;'
      + 'background:var(--bg3);color:var(--text);font-family:var(--ffs);font-size:13px;resize:vertical;box-sizing:border-box"></textarea>';
    document.getElementById('m-actions').innerHTML =
      '<button class="modal-btn confirm" onclick="MX.MM._doQuickComment(\'' + e(cardId) + '\')">'
      + '<i class="fas fa-paper-plane"></i> Envoyer</button>'
      + '<button class="modal-btn cancel" onclick="MX.closeModal()">Annuler</button>';
    document.getElementById('modal-bg').classList.add('show');
    setTimeout(function () { var ta = document.getElementById('tc-cmt-ta'); if (ta) ta.focus(); }, 60);
  }

  function _doQuickComment(cardId) {
    var t   = _toutCardMap[cardId];
    var ta  = document.getElementById('tc-cmt-ta');
    var msg = ta ? ta.value.trim() : '';
    if (!msg) { MX.toast('Veuillez saisir un commentaire', true); return; }
    var cu  = MX.state.currentUser;
    var src = t ? t._source : '';
    // Limite des règles Firestore (org_tasks) : le texte saisi reste à l'écran.
    if (src === 'org_tasks' && msg.length > 2000) { MX.toast('Commentaire trop long : ' + msg.length + ' caractères (2000 au maximum)', true); return; }
    MX.closeModal();
    var entry = { text: msg, by: cu ? cu.name : '?', ts: new Date().toISOString() };
    if (src === 'org_tasks') {
      db.collection('org_tasks').doc(t._orgTaskId).update({ comments: FV.arrayUnion(entry) })
        .then(function () { MX.toast('Note ajoutée ✓'); }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
    } else if (src === 'interventions') {
      db.collection('interventions').doc(t._intId).update({ interventionComments: FV.arrayUnion(entry) })
        .then(function () { MX.toast('Note ajoutée ✓'); }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
    } else if (src === 'pmp_interventions') {
      db.collection('pmp_interventions').doc(t._pmpId).update({ pmpComments: FV.arrayUnion(entry) })
        .then(function () { MX.toast('Note ajoutée ✓'); }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
    } else {
      db.collection('task_comments').doc(t ? (t.checkKey || t.id) : cardId).set(
        { comments: FV.arrayUnion(entry) }, { merge: true }
      ).then(function () { MX.toast('Note ajoutée ✓'); }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
    }
  }

  function _quickSignal(cardId) {
    var t = _toutCardMap[cardId];
    if (!t) return;
    var e = MX.esc;
    var cats = ['Panne', 'Accès impossible', 'Matériel manquant', 'Danger', 'Autre'];
    document.getElementById('m-title').textContent = 'Signaler un problème';
    document.getElementById('m-sub').innerHTML =
      '<div style="font-size:12px;color:var(--orange);font-weight:600;margin-bottom:10px">'
      + '<i class="fas fa-triangle-exclamation"></i> ' + e(t.text) + '</div>'
      + '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px">'
      + cats.map(function (c) {
          return '<button class="mm-sig-cat" onclick="MX.MM._selectSigCat(this)">' + e(c) + '</button>';
        }).join('')
      + '</div>'
      + '<textarea id="tc-sig-ta" placeholder="Décrivez le problème…" '
      + 'style="width:100%;min-height:70px;padding:9px;border:1px solid var(--border2);border-radius:8px;'
      + 'background:var(--bg3);color:var(--text);font-family:var(--ffs);font-size:13px;resize:vertical;box-sizing:border-box"></textarea>';
    document.getElementById('m-actions').innerHTML =
      '<button class="modal-btn confirm" style="background:var(--orange);border-color:var(--orange)" onclick="MX.MM._doQuickSignal(\'' + e(cardId) + '\')">'
      + '<i class="fas fa-paper-plane"></i> Envoyer</button>'
      + '<button class="modal-btn cancel" onclick="MX.closeModal()">Annuler</button>';
    document.getElementById('modal-bg').classList.add('show');
    setTimeout(function () { var ta = document.getElementById('tc-sig-ta'); if (ta) ta.focus(); }, 60);
  }

  function _selectSigCat(btn) {
    var btns = document.querySelectorAll('.mm-sig-cat');
    btns.forEach(function (b) { b.style.background = ''; b.style.color = ''; b.style.fontWeight = ''; });
    btn.style.background = 'var(--orange)';
    btn.style.color      = '#fff';
    btn.style.fontWeight = '700';
  }

  function _doQuickSignal(cardId) {
    var t   = _toutCardMap[cardId];
    var ta  = document.getElementById('tc-sig-ta');
    var msg = ta ? ta.value.trim() : '';
    var activeCat = document.querySelector('.mm-sig-cat[style*="background"]');
    var cat = activeCat ? activeCat.textContent : '';
    if (!msg && !cat) { MX.toast('Veuillez décrire le problème', true); return; }
    MX.closeModal();
    var cu = MX.state.currentUser;
    db.collection('logs').add({
      workerName: cu ? cu.name : '?',
      action: 'report', taskText: t ? t.text : '', cardId: cardId,
      issue: (cat ? '[' + cat + '] ' : '') + msg,
      ts: FV.serverTimestamp()
    }).then(function () { MX.toast('Signalement envoyé ✓'); })
      .catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
  }

  function _quickPostpone(cardId) {
    var t = _toutCardMap[cardId];
    if (!t) return;
    var e    = MX.esc;
    var OPTS = [
      { slot: 'journee', l: 'Après-midi', icon: '🌤'  },
      { slot: 'soir',    l: 'Soir',       icon: '🌙'  },
      { slot: 'demain',  l: 'Demain',     icon: '📅'  },
    ];
    var h = '<div style="font-size:12px;color:var(--text2);margin-bottom:12px">' + e(t.text) + '</div>'
           + '<div style="display:flex;flex-direction:column;gap:8px">'
           + OPTS.map(function (opt) {
               return '<button class="mm-postpone-opt" onclick="MX.MM._doPostpone(\'' + e(cardId) + '\',\'' + opt.slot + '\')">'
                    + opt.icon + ' ' + e(opt.l) + '</button>';
             }).join('')
           + '</div>';
    document.getElementById('m-title').textContent = 'Reporter cette tâche';
    document.getElementById('m-sub').innerHTML     = h;
    document.getElementById('m-actions').innerHTML = '<button class="modal-btn cancel" onclick="MX.closeModal()">Annuler</button>';
    document.getElementById('modal-bg').classList.add('show');
  }

  function _doPostpone(cardId, newSlot) {
    var t = _toutCardMap[cardId];
    MX.closeModal();
    if (newSlot === 'demain') { MX.toast('Reporté à demain — pensez à le replanifier'); return; }
    if (!t) return;
    var src = t._source;
    if (src === 'org_tasks') {
      if (t.done) { MX.toast('Tâche déjà terminée : elle ne peut plus être reportée', true); return; }
      db.collection('org_tasks').doc(t._orgTaskId).update({ slot: newSlot })
        .then(function () { MX.toast('Reporté ✓'); }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
    } else if (src === 'interventions') {
      db.collection('interventions').doc(t._intId).update({ cpSlot: newSlot })
        .then(function () { MX.toast('Reporté ✓'); }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
    } else if (src === 'pmp_interventions') {
      db.collection('pmp_interventions').doc(t._pmpId).update({ cpSlot: newSlot })
        .then(function () { MX.toast('Reporté ✓'); }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
    } else {
      MX.toast('Reporter non disponible pour ce type de tâche', true);
    }
  }

  function _openModuleForCard(cardId) {
    var t = _toutCardMap[cardId];
    if (!t) return;
    var mt = t.missionType || t.itemType || '';
    if (mt === 'pmp') {
      if (t._source === 'pmp_interventions') {
        _openPmpDirectDetail(t._pmpId);
      } else {
        _openPmpDetail(t.id);
      }
    } else if (mt === 'intervention') {
      _openInterventionDetail(t.id);
    } else {
      MX.toast('Ouvrir depuis l\'onglet correspondant', false);
    }
  }

  // ══════════════════════════════════════════════
  // TOUT TAB — unified daily view card
  // ══════════════════════════════════════════════

  var TOUT_TYPE_INFO = {
    tache:        { icon: 'fa-check-circle',        color: '#6B7280', l: 'Tâche'        },
    checklist:    { icon: 'fa-clipboard-check',      color: '#22C55E', l: 'Mission'      },
    mission:      { icon: 'fa-briefcase',            color: '#3B82F6', l: 'Mission'      },
    intervention: { icon: 'fa-triangle-exclamation', color: '#EF4444', l: 'Intervention' },
    pmp:          { icon: 'fa-screwdriver-wrench',   color: '#8B5CF6', l: 'PMP'          },
    note:         { icon: 'fa-note-sticky',          color: '#F59E0B', l: 'Note'         },
    reunion:      { icon: 'fa-users',                color: '#06B6D4', l: 'Réunion'      },
    livraison:    { icon: 'fa-box-open',             color: '#10B981', l: 'Livraison'    },
    controle:     { icon: 'fa-clipboard-check',      color: '#EC4899', l: 'Contrôle'     },
  };

  function _toutCard(t) {
    var e     = MX.esc;
    var cid   = t.id;
    var ikey  = t.itemType || t.missionType || 'tache';
    var ti    = TOUT_TYPE_INFO[ikey] || TOUT_TYPE_INFO.tache;
    var pri   = t.priority;
    var isExp = (_expandedCardId === cid);

    // Timer state for this card (survives re-renders)
    var timerRunning = _timerState && _timerState.cardId === cid && _timerInterval;
    var timerElapsed = _timerState && _timerState.cardId === cid
      ? (_timerState.elapsed + (timerRunning ? (Date.now() - _timerState.startMs) : 0))
      : 0;

    var h = '<div id="tc-' + e(cid) + '" class="mm-tc'
      + (t.done ? ' mm-tc--done' : '')
      + (isExp  ? ' mm-tc--expanded' : '') + '">';

    // ── Header (always visible, click to expand) ──
    h += '<div class="mm-tc-hd" onclick="MX.MM._toggleCard(\'' + e(cid) + '\')">'
      + '<div class="mm-tc-side" style="background:' + ti.color + '"></div>'
      + '<div class="mm-tc-icon" style="color:' + ti.color + '"><i class="fas ' + ti.icon + '"></i></div>'
      + '<div class="mm-tc-hd-main">'
      + '<div class="mm-tc-meta-row">'
      + '<span class="mm-tc-lbl" style="color:' + ti.color + '">' + e(ti.l) + '</span>';

    if (t.done) {
      h += '<span class="mm-tc-badge mm-tc-badge--done"><i class="fas fa-check"></i> Terminé</span>';
    } else if (pri === 'critique') {
      h += '<span class="mm-tc-badge mm-tc-badge--crit">CRITIQUE</span>';
    } else if (pri === 'urgente' || pri === 'haute') {
      h += '<span class="mm-tc-badge mm-tc-badge--urg">URGENT</span>';
    }

    h += '</div>'
      + '<div class="mm-tc-title">' + e(t.text || '(Sans titre)') + (t.sync && MX.DB.wsSyncBadge ? MX.DB.wsSyncBadge(t.sync) : '') + '</div>'
      + '</div>'
      + '<button class="mm-tc-quick-v' + (t.done ? ' mm-tc-quick-v--done' : '') + '"'
      + ' onclick="event.stopPropagation();MX.MM._quickValidate(\'' + e(cid) + '\')" title="' + (t.done ? 'Validé' : 'Valider') + '">'
      + '<i class="fas fa-circle-check"></i></button>'
      + '<div class="mm-tc-chevron"><i class="fas fa-chevron-right"></i></div>'
      + '</div>';

    // ── Body (visible when expanded) ──
    h += '<div class="mm-tc-body">';

    // Details block
    var hasDetail = t.desc || t.zone || t.estimatedDuration;
    if (hasDetail) {
      h += '<div class="mm-tc-details">';
      if (t.desc) h += '<div class="mm-tc-desc">' + e(t.desc) + '</div>';
      if (t.zone || t.estimatedDuration) {
        h += '<div class="mm-tc-detail-row">';
        if (t.zone)              h += '<span class="mm-tc-detail-it"><i class="fas fa-location-dot"></i> ' + e(t.zone) + (t.subZone ? ' · ' + e(t.subZone) : '') + '</span>';
        if (t.estimatedDuration) h += '<span class="mm-tc-detail-it"><i class="fas fa-clock"></i> ' + e(t.estimatedDuration) + '</span>';
        h += '</div>';
      }
      h += '</div>';
    }

    // Timer row
    h += '<div class="mm-tc-timer-row">'
      + '<span class="mm-tc-timer-lbl"><i class="fas fa-stopwatch"></i> Chrono</span>'
      + '<span class="mm-tc-timer-disp" id="tc-timer-' + e(cid) + '">' + _fmtElapsed(timerElapsed) + '</span>'
      + '<button id="tc-timer-start-' + e(cid) + '" class="mm-tc-timer-btn" title="Démarrer"'
      + ' onclick="MX.MM._startTimer(\'' + e(cid) + '\')"' + (timerRunning ? ' style="display:none"' : '') + '>'
      + '<i class="fas fa-play"></i></button>'
      + '<button id="tc-timer-pause-' + e(cid) + '" class="mm-tc-timer-btn mm-tc-timer-btn--pause" title="Pause"'
      + ' onclick="MX.MM._pauseTimer()"' + (!timerRunning ? ' style="display:none"' : '') + '>'
      + '<i class="fas fa-pause"></i></button>'
      + '</div>';

    // Action bar
    h += '<div class="mm-tc-actions">'
      + '<button class="mm-tc-act mm-tc-act--validate" onclick="MX.MM._quickValidate(\'' + e(cid) + '\')">'
      + '<i class="fas fa-check-circle"></i><span>Valider</span></button>'
      + '<button class="mm-tc-act" onclick="MX.MM._openModuleForCard(\'' + e(cid) + '\')">'
      + '<i class="fas fa-arrow-up-right-from-square"></i><span>Module</span></button>'
      + '<button class="mm-tc-act" onclick="MX.MM._quickPhoto(\'' + e(cid) + '\')">'
      + '<i class="fas fa-camera"></i><span>Photo</span></button>'
      + '<button class="mm-tc-act" onclick="MX.MM._quickComment(\'' + e(cid) + '\')">'
      + '<i class="fas fa-comment-dots"></i><span>Note</span></button>'
      + '<button class="mm-tc-act mm-tc-act--signal" onclick="MX.MM._quickSignal(\'' + e(cid) + '\')">'
      + '<i class="fas fa-triangle-exclamation"></i><span>Signaler</span></button>'
      + '<button class="mm-tc-act" onclick="MX.MM._quickPostpone(\'' + e(cid) + '\')">'
      + '<i class="fas fa-clock-rotate-left"></i><span>Reporter</span></button>'
      + '</div>';

    h += '</div></div>';
    return h;
  }

  // ══════════════════════════════════════════════
  // MISSION CARDS
  // ══════════════════════════════════════════════

  function _missionCard(t) {
    if (t.missionType === 'pmp')          return _pmpCard(t);
    if (t.missionType === 'intervention') return _interventionCard(t);
    return _checklistCard(t);
  }

  function _checklistCard(t) {
    var e     = MX.esc;
    var isUrg = t.priority === 'haute' || t.priority === 'critique';
    var lc    = isUrg ? TC.urgence : TC.checklist;
    var dayE  = e(t.dayId), slotE = e(t.slot), idE = e(t.id);

    var h = '<div class="mm-v3-card' + (t.done ? ' mm-v3-card--done' : '') + (isUrg ? ' mm-v3-card--urgent' : '') + '">'
      + '<div class="mm-v3-card-bar" style="background:' + lc + '"></div>'
      + '<div class="mm-v3-card-body">'
      + '<div class="mm-v3-card-tags">';
    if (t.priority === 'critique') h += '<span class="mm-v3-tag mm-v3-tag--crit">CRITIQUE</span>';
    else if (t.priority === 'haute') h += '<span class="mm-v3-tag mm-v3-tag--urg">URGENT</span>';
    if (t.fromUser) h += '<span class="mm-v3-tag mm-v3-tag--xfer">Transféré</span>';
    if (t.done)     h += '<span class="mm-v3-tag mm-v3-tag--done"><i class="fas fa-check"></i> Validé</span>';
    h += '</div>';

    h += '<div class="mm-v3-card-title">' + e(t.text) + '</div>';
    if (t.desc) h += '<div class="mm-v3-card-desc">' + e(t.desc) + '</div>';

    h += '<div class="mm-v3-card-meta">';
    if (t.zone) h += '<span class="mm-v3-meta-it"><i class="fas fa-location-dot"></i>' + e(t.zone) + (t.subZone ? ' · ' + e(t.subZone) : '') + '</span>';
    if (t.estimatedDuration) h += '<span class="mm-v3-meta-it"><i class="fas fa-clock"></i>' + e(t.estimatedDuration) + '</span>';
    if (t.note) h += '<span class="mm-v3-meta-it"><i class="fas fa-note-sticky"></i>' + e(t.note) + '</span>';
    h += '</div>';

    h += '<div class="mm-v3-card-actions">'
      + '<button class="mm-v3-act-icon" onclick="MX.MM.photo(\'' + e(t.checkKey) + '\')" title="Photo"><i class="fas fa-camera"></i></button>'
      + '<button class="mm-v3-act-icon" onclick="MX.MM.signal(\'' + e(t.checkKey) + '\')" title="Signaler"><i class="fas fa-triangle-exclamation"></i></button>';
    if (t.done) {
      h += '<button class="mm-v3-act-main mm-v3-act-main--done" onclick="MX.MM.toggle(\'' + dayE + '\',\'' + slotE + '\',\'' + idE + '\')">'
        + '<i class="fas fa-circle-check"></i><span>Validée</span></button>';
    } else {
      h += '<button class="mm-v3-act-main mm-v3-act-main--validate" onclick="MX.MM.toggle(\'' + dayE + '\',\'' + slotE + '\',\'' + idE + '\')">'
        + '<i class="fas fa-circle-check"></i><span>Valider</span></button>';
    }
    h += '</div></div></div>';
    return h;
  }

  function _interventionCard(t) {
    var e     = MX.esc;
    var isUrg = t.priority === 'haute' || t.priority === 'critique';
    var today = new Date().toISOString().slice(0, 10);
    var isLate = t.dueDate && t.dueDate < today && !t.done;
    var lc    = isLate ? TC.urgence : isUrg ? TC.urgence : TC.intervention;

    var h = '<div class="mm-v3-card' + (t.done ? ' mm-v3-card--done' : '') + (isLate || isUrg ? ' mm-v3-card--urgent' : '') + '">'
      + '<div class="mm-v3-card-bar" style="background:' + lc + '"></div>'
      + '<div class="mm-v3-card-body">'
      + '<div class="mm-v3-card-tags">';
    if (isLate) h += '<span class="mm-v3-tag mm-v3-tag--crit">RETARD</span>';
    else if (t.priority === 'critique') h += '<span class="mm-v3-tag mm-v3-tag--crit">CRITIQUE</span>';
    else if (t.priority === 'haute') h += '<span class="mm-v3-tag mm-v3-tag--urg">URGENT</span>';
    if (t.dueDate) h += '<span class="mm-v3-tag mm-v3-tag--date' + (isLate ? ' mm-v3-tag--date-late' : '') + '"><i class="fas fa-calendar"></i>' + _fmtDate(t.dueDate) + '</span>';
    if (t.done) h += '<span class="mm-v3-tag mm-v3-tag--done"><i class="fas fa-check"></i> Terminé</span>';
    h += '</div>';

    h += '<div class="mm-v3-card-title">' + e(t.text) + '</div>';
    if (t.desc) h += '<div class="mm-v3-card-desc">' + e(t.desc) + '</div>';

    h += '<div class="mm-v3-card-meta">';
    if (t.zone) h += '<span class="mm-v3-meta-it"><i class="fas fa-location-dot"></i>' + e(t.zone) + (t.subZone ? ' · ' + e(t.subZone) : '') + '</span>';
    if (t.estimatedDuration) h += '<span class="mm-v3-meta-it"><i class="fas fa-clock"></i>' + e(t.estimatedDuration) + '</span>';
    h += '</div>';

    h += '<div class="mm-v3-card-actions">'
      + '<button class="mm-v3-act-main mm-v3-act-main--open" onclick="MX.MM._openInterventionDetail(\'' + e(t.firestoreId || t.id) + '\')">'
      + '<i class="fas fa-folder-open"></i><span>Ouvrir</span></button>'
      + '</div></div></div>';
    return h;
  }

  function _pmpCard(t) {
    var e      = MX.esc;
    var pd     = t.pmpData || {};
    var isUrg  = t.priority === 'haute' || t.priority === 'critique';
    var today  = new Date().toISOString().slice(0, 10);
    var isLate = pd.dueDate && pd.dueDate < today && !t.done;
    var lc     = isLate ? TC.urgence : isUrg ? TC.urgence : TC.pmp;
    var items  = pd.checklistItems || [];
    var doneC  = Object.keys(t.completedChecklist || {}).filter(function (k) { return t.completedChecklist[k]; }).length;

    var h = '<div class="mm-v3-card' + (isLate ? ' mm-v3-card--urgent' : '') + '">'
      + '<div class="mm-v3-card-bar" style="background:' + lc + '"></div>'
      + '<div class="mm-v3-card-body">'
      + '<div class="mm-v3-card-tags">';
    if (isLate) h += '<span class="mm-v3-tag mm-v3-tag--crit">RETARD</span>';
    else if (t.priority === 'critique') h += '<span class="mm-v3-tag mm-v3-tag--crit">CRITIQUE</span>';
    else if (t.priority === 'haute') h += '<span class="mm-v3-tag mm-v3-tag--urg">URGENT</span>';
    if (pd.dueDate) h += '<span class="mm-v3-tag mm-v3-tag--date' + (isLate ? ' mm-v3-tag--date-late' : '') + '"><i class="fas fa-calendar"></i>' + _fmtDate(pd.dueDate) + '</span>';
    h += '</div>';

    h += '<div class="mm-v3-card-title">' + e(pd.equipmentName || t.text) + '</div>';

    h += '<div class="mm-v3-card-meta">';
    if (pd.zone) h += '<span class="mm-v3-meta-it"><i class="fas fa-location-dot"></i>' + e(pd.zone) + (pd.subZone ? ' · ' + e(pd.subZone) : '') + '</span>';
    if (pd.estimatedDuration) h += '<span class="mm-v3-meta-it"><i class="fas fa-clock"></i>' + e(pd.estimatedDuration) + '</span>';
    h += '</div>';

    if (items.length) {
      var pmpPct = Math.round(doneC / items.length * 100);
      h += '<div class="mm-v3-pmp-prog">'
        + '<div class="mm-v3-pmp-prog-track"><div class="mm-v3-pmp-prog-fill" style="width:' + pmpPct + '%;background:' + TC.pmp + '"></div></div>'
        + '<span class="mm-v3-pmp-prog-lbl">' + doneC + '/' + items.length + ' tâches</span></div>';
    }

    var cu       = MX.state.currentUser;
    var curName  = cu ? cu.name : '';
    var isDirect = t._source === 'pmp_interventions';
    var mid      = isDirect ? e(t._pmpId) : e(t.missionId || t.id);
    h += '<div class="mm-v3-card-actions">';
    if (t.done) {
      h += '<button class="mm-v3-act-main mm-v3-act-main--done" disabled>'
        + '<i class="fas fa-circle-check"></i><span>Terminée</span></button>';
    } else if (!t.takenBy) {
      var takeFn = isDirect ? '_takePmpDirectMission' : '_takePmpMission';
      h += '<button class="mm-v3-act-main mm-v3-act-main--take" onclick="MX.MM.' + takeFn + '(\'' + mid + '\')">'
        + '<i class="fas fa-right-to-bracket"></i><span>Prendre</span></button>';
    } else if (t.takenBy === curName) {
      var openFn = isDirect ? '_openPmpDirectDetail' : '_openPmpDetail';
      h += '<button class="mm-v3-act-main mm-v3-act-main--open" onclick="MX.MM.' + openFn + '(\'' + mid + '\')">'
        + '<i class="fas fa-folder-open"></i><span>Ouvrir</span></button>';
    } else {
      h += '<span class="mm-v3-card-taken-info"><i class="fas fa-user-gear"></i> ' + e(t.takenBy) + '</span>';
    }
    h += '</div></div></div>';
    return h;
  }

  function _newMissionCard(m) {
    var e   = MX.esc;
    var tc  = m.missionType === 'pmp' ? TC.pmp : m.missionType === 'intervention' ? TC.intervention : TC.checklist;
    var lbl = m.missionType === 'pmp' ? '🛠️ Préventif' : m.missionType === 'intervention' ? '🔧 Intervention' : '✅ Checklist';
    var fid = e(m.firestoreId || m.id);
    return '<div class="mm-v3-new-card">'
      + '<div class="mm-v3-new-card-bar" style="background:' + tc + '"></div>'
      + '<div class="mm-v3-new-card-body">'
      + '<div class="mm-v3-tag" style="color:' + tc + ';border-color:' + tc + '40;background:' + tc + '18">' + lbl + '</div>'
      + '<div class="mm-v3-card-title">' + e(m.text) + '</div>'
      + '<div class="mm-v3-card-meta">'
      + (m.zone ? '<span class="mm-v3-meta-it"><i class="fas fa-location-dot"></i>' + e(m.zone) + '</span>' : '')
      + (m.estimatedDuration ? '<span class="mm-v3-meta-it"><i class="fas fa-clock"></i>' + e(m.estimatedDuration) + '</span>' : '')
      + '</div>'
      + '<button class="mm-v3-act-main mm-v3-act-main--accept" onclick="MX.MM._acceptMission(\'' + fid + '\')">'
      + '<i class="fas fa-circle-plus"></i><span>Accepter</span></button>'
      + '</div></div>';
  }

  function _availableCard(t) {
    var e  = MX.esc;
    var si = SLOT_INFO[t.slot] || { l: t.slot, icon: '' };
    return '<div class="mm-v3-card mm-v3-card--avail">'
      + '<div class="mm-v3-card-bar" style="background:var(--text3)"></div>'
      + '<div class="mm-v3-card-body">'
      + '<div class="mm-v3-card-tags">'
      + '<span class="mm-v3-tag">' + (si.icon || '') + ' ' + e(si.l) + '</span>'
      + '<span class="mm-v3-tag mm-v3-tag--avail">Non assigné</span>'
      + '</div>'
      + '<div class="mm-v3-card-title">' + e(t.text) + '</div>'
      + '<div class="mm-v3-card-actions">'
      + '<button class="mm-v3-act-main mm-v3-act-main--take" onclick="MX.MM.prendre(\'' + e(t.dayId) + '\',\'' + e(t.slot) + '\',\'' + e(t.id) + '\')">'
      + '<i class="fas fa-hand-pointer"></i><span>Prendre</span></button>'
      + '</div></div></div>';
  }

  // ══════════════════════════════════════════════
  // ACCEPT MISSION
  // ══════════════════════════════════════════════

  function _acceptMission(missionId) {
    db.collection('missions').doc(missionId).update({ accepted: true })
      .then(function () { MX.toast('Mission acceptée ✓'); })
      .catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
  }

  // ══════════════════════════════════════════════
  // PHOTO CELL HELPER (shared)
  // ══════════════════════════════════════════════

  function _photoCell(missionId, cat, dataUrl, label) {
    return '<div class="pmp-photo-cell" data-cat="' + cat + '" onclick="MX.MM._triggerPmpPhoto(\'' + missionId + '\',\'' + cat + '\')">'
      + (dataUrl
        ? '<img src="' + dataUrl + '" class="pmp-photo-thumb">'
        : '<div class="pmp-photo-empty"><i class="fas fa-camera"></i><span>' + label + '</span></div>')
      + '</div>';
  }

  // ══════════════════════════════════════════════
  // INTERVENTION DETAIL PANEL
  // ══════════════════════════════════════════════

  function _openInterventionDetail(missionId) {
    var m = _allMissions.find(function (x) { return x.id === missionId; });
    if (!m) return;
    var e = MX.esc;
    var comments = m.interventionComments || [];
    var parts    = m.usedParts || [];

    var h = '<div class="pmp-detail-overlay" id="mm-detail-ov">'
      + '<div class="pmp-detail-modal">'
      + '<div class="pmp-detail-header">'
      + '<div class="pmp-detail-header-l">'
      + '<div class="pmp-detail-badge" style="background:rgba(59,130,246,.15);color:#3b82f6">🔧 Intervention</div>'
      + '<div class="pmp-detail-ttl">' + e(m.text || 'Intervention') + '</div>'
      + (m.zone ? '<div class="pmp-detail-sub"><i class="fas fa-location-dot" style="font-size:9px"></i> ' + e(m.zone) + (m.subZone ? ' · ' + e(m.subZone) : '') + '</div>' : '')
      + '</div>'
      + '<button class="pmp-detail-close" onclick="MX.MM._closeInterventionDetail()"><i class="fas fa-times"></i></button>'
      + '</div>'
      + '<div class="pmp-detail-body">';

    // Description
    if (m.description) {
      h += '<div class="pmp-detail-section">'
        + '<div class="pmp-detail-section-ttl"><i class="fas fa-file-alt"></i> Description</div>'
        + '<div class="pmp-detail-notes">' + e(m.description) + '</div></div>';
    }

    // Info grid
    var infoItems = [];
    if (m.priority && m.priority !== 'normale') infoItems.push({ l: 'Priorité', v: m.priority });
    if (m.dueDate) infoItems.push({ l: 'Échéance', v: _fmtDate(m.dueDate) });
    if (m.estimatedDuration) infoItems.push({ l: 'Durée estimée', v: m.estimatedDuration });
    if (m.assignedTo) infoItems.push({ l: 'Technicien', v: m.assignedTo });
    if (infoItems.length) {
      h += '<div class="pmp-detail-section"><div class="pmp-detail-section-ttl"><i class="fas fa-info-circle"></i> Informations</div>'
        + '<div class="pmp-detail-info-grid">'
        + infoItems.map(function (it) {
            return '<div class="pmp-detail-info-item"><span class="pmp-detail-info-lbl">' + e(it.l) + '</span><span>' + e(it.v) + '</span></div>';
          }).join('')
        + '</div></div>';
    }

    // Comments
    h += '<div class="pmp-detail-section"><div class="pmp-detail-section-ttl"><i class="fas fa-comment"></i> Commentaires</div>';
    if (comments.length) {
      h += '<div class="int-comments-list">';
      comments.forEach(function (c) {
        h += '<div class="int-comment"><div class="int-comment-meta"><span class="int-comment-by">' + e(c.by || '') + '</span>'
          + '<span class="int-comment-ts">' + (c.ts ? new Date(c.ts).toLocaleString('fr-FR') : '') + '</span></div>'
          + '<div class="int-comment-text">' + e(c.text || '') + '</div></div>';
      });
      h += '</div>';
    }
    h += '<div class="int-comment-add">'
      + '<textarea class="fi" id="int-cmt-' + missionId + '" rows="2" placeholder="Ajouter un commentaire…" style="resize:vertical;width:100%;box-sizing:border-box;margin-bottom:5px"></textarea>'
      + '<button class="pmp-chrono-btn pmp-chrono-btn--start" style="width:100%" onclick="MX.MM._addIntComment(\'' + missionId + '\')">'
      + '<i class="fas fa-paper-plane"></i> Envoyer</button>'
      + '</div></div>';

    // Photos
    h += '<div class="pmp-detail-section"><div class="pmp-detail-section-ttl"><i class="fas fa-camera"></i> Photos</div>'
      + '<div class="pmp-photo-row">'
      + _photoCell(missionId, 'avant',   m.photoAvant   || null, 'Avant')
      + _photoCell(missionId, 'pendant', m.photoPendant || null, 'Pendant')
      + _photoCell(missionId, 'apres',   m.photoApres   || null, 'Après')
      + '</div></div>';

    // Pièces utilisées
    h += '<div class="pmp-detail-section"><div class="pmp-detail-section-ttl"><i class="fas fa-tools"></i> Pièces utilisées</div>';
    if (parts.length) {
      h += '<div class="int-parts-list">';
      parts.forEach(function (p) {
        h += '<div class="int-part-item"><span class="int-part-name">' + e(p.name || '') + '</span>'
          + '<span class="int-part-qty">× ' + (p.qty || 1) + '</span>'
          + (p.cost ? '<span class="int-part-cost">' + p.cost + ' €</span>' : '') + '</div>';
      });
      h += '</div>';
    }
    h += '<div class="int-part-add">'
      + '<input class="fi" id="int-p-name-' + missionId + '" placeholder="Pièce" style="flex:1;min-width:0">'
      + '<input class="fi" id="int-p-qty-'  + missionId + '" placeholder="Qté" type="number" min="1" style="width:64px">'
      + '<button class="pmp-chrono-btn pmp-chrono-btn--start" onclick="MX.MM._addIntPart(\'' + missionId + '\')" style="flex-shrink:0"><i class="fas fa-plus"></i></button>'
      + '</div></div>';

    // Validate footer
    h += '<div class="pmp-detail-footer">'
      + '<button class="pmp-validate-btn' + (m.done ? ' pmp-validate-btn--done' : '') + '" onclick="MX.MM._validateIntMission(\'' + missionId + '\')">'
      + (m.done ? '<i class="fas fa-circle-check"></i> Mission validée' : '<i class="fas fa-check"></i> Valider l\'intervention')
      + '</button></div>';

    h += '</div></div></div>';
    document.body.insertAdjacentHTML('beforeend', h);
  }

  function _closeInterventionDetail() {
    var ov = document.getElementById('mm-detail-ov');
    if (ov) ov.remove();
  }

  function _resumeIntChronoUI(missionId, start, prevElapsed) {
    // kept as no-op for any remaining callers
  }

  function _addIntComment(missionId) {
    var ta = document.getElementById('int-cmt-' + missionId);
    if (!ta) return;
    var text = ta.value.trim();
    if (!text) return;
    var cu = MX.state.currentUser;
    var comment = { text: text, by: cu ? cu.name : '?', ts: Date.now() };
    db.collection('missions').doc(missionId).update({ interventionComments: FV.arrayUnion(comment) })
      .then(function () {
        ta.value = '';
        MX.toast('Commentaire ajouté ✓');
        var m = _allMissions.find(function (x) { return x.id === missionId; });
        if (m) { if (!m.interventionComments) m.interventionComments = []; m.interventionComments.push(comment); }
        var listEl = document.querySelector('#mm-detail-ov .int-comments-list');
        if (!listEl) {
          var addEl = document.querySelector('#mm-detail-ov .int-comment-add');
          if (addEl) { var nl = document.createElement('div'); nl.className = 'int-comments-list'; addEl.parentNode.insertBefore(nl, addEl); listEl = nl; }
        }
        if (listEl) {
          var e = MX.esc;
          listEl.insertAdjacentHTML('beforeend',
            '<div class="int-comment"><div class="int-comment-meta"><span class="int-comment-by">' + e(comment.by) + '</span>'
            + '<span class="int-comment-ts">' + new Date(comment.ts).toLocaleString('fr-FR') + '</span></div>'
            + '<div class="int-comment-text">' + e(comment.text) + '</div></div>');
        }
      }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
  }

  function _addIntPart(missionId) {
    var nameEl = document.getElementById('int-p-name-' + missionId);
    var qtyEl  = document.getElementById('int-p-qty-'  + missionId);
    if (!nameEl) return;
    var name = nameEl.value.trim();
    if (!name) { MX.toast('Saisissez le nom de la pièce', true); return; }
    var qty = parseInt(qtyEl ? qtyEl.value : '1') || 1;
    var part = { name: name, qty: qty };
    db.collection('missions').doc(missionId).update({ usedParts: FV.arrayUnion(part) })
      .then(function () {
        nameEl.value = ''; if (qtyEl) qtyEl.value = '';
        MX.toast('Pièce ajoutée ✓');
        var m = _allMissions.find(function (x) { return x.id === missionId; });
        if (m) { if (!m.usedParts) m.usedParts = []; m.usedParts.push(part); }
        var listEl = document.querySelector('#mm-detail-ov .int-parts-list');
        if (listEl) {
          var e = MX.esc;
          listEl.insertAdjacentHTML('beforeend',
            '<div class="int-part-item"><span class="int-part-name">' + e(part.name) + '</span><span class="int-part-qty">× ' + part.qty + '</span></div>');
        }
      }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
  }

  async function _validateIntMission(missionId) {
    var m = _allMissions.find(function (x) { return x.id === missionId; });
    if (!m || m.done) return;
    var cu = MX.state.currentUser;
    try {
      await db.collection('missions').doc(missionId).update({
        done: true, status: 'terminee',
        completedAt: FV.serverTimestamp(),
        completedBy: cu ? cu.name : (m.assignedTo || ''),
      });
      MX.toast('Intervention validée ✓');
      _closeInterventionDetail();
    } catch (err) {
      MX.toast('Erreur validation: ' + err.message, true);
    }
  }

  // ══════════════════════════════════════════════
  // PMP DETAIL PANEL
  // ══════════════════════════════════════════════

  function _avatarColor(name) {
    var colors = ['#6366f1','#ec4899','#f59e0b','#10b981','#3b82f6','#8b5cf6','#ef4444','#06b6d4'];
    var hash = 0;
    for (var i = 0; i < (name || '').length; i++) hash = (hash * 31 + name.charCodeAt(i)) & 0xffff;
    return colors[hash % colors.length];
  }

  function _avatarInitials(name) {
    var parts = (name || '?').trim().split(/\s+/);
    return parts.length >= 2 ? (parts[0][0] + parts[1][0]).toUpperCase() : (name || '?').slice(0, 2).toUpperCase();
  }

  function _pmpMiniInsights(m, history) {
    var insights = [];
    if (!history.length) return insights;
    var ANOM_KW = ['panne','anomalie','défaut','cassé','cassée','fuite','rouillé','bloqué','bloquée','dysfonctionnement','problème','bruit'];
    var PARTS_KW = ['filtre','courroie','roulement','joint','fusible','relais','sonde','pompe','vanne','condensateur','moteur','courroie'];
    var anomCount = 0;
    var partCounts = {};
    history.forEach(function (hx) {
      var obs = (hx.observations || '').toLowerCase();
      if (ANOM_KW.some(function (kw) { return obs.indexOf(kw) !== -1; })) anomCount++;
      PARTS_KW.forEach(function (kw) { if (obs.indexOf(kw) !== -1) partCounts[kw] = (partCounts[kw] || 0) + 1; });
    });
    var pd = m.pmpData || {};
    var dueDate = pd.dueDate;
    if (dueDate) {
      var today = new Date().toISOString().slice(0, 10);
      if (dueDate < today) {
        var diff = Math.round((new Date(today) - new Date(dueDate)) / 86400000);
        insights.push({ level: 'high', icon: '⚠️', text: 'Intervention en retard de ' + diff + ' jour' + (diff > 1 ? 's' : ''), why: 'car la date prévue (' + _fmtDate(dueDate) + ') est dépassée.' });
      }
    }
    if (history.length >= 3) {
      var rate = Math.round(anomCount / history.length * 100);
      if (rate >= 50) insights.push({ level: 'high', icon: '🔴', text: 'Taux d\'anomalies élevé : ' + rate + '%', why: 'car ' + anomCount + ' interventions sur ' + history.length + ' mentionnent une anomalie.' });
    }
    var recurring = Object.keys(partCounts).filter(function (k) { return partCounts[k] >= 2; });
    if (recurring.length) insights.push({ level: 'medium', icon: '🔧', text: 'Composant récurrent : ' + recurring[0], why: 'car "' + recurring[0] + '" apparaît dans ' + partCounts[recurring[0]] + ' rapports d\'intervention.' });
    if (!insights.length && history.length >= 2) insights.push({ level: 'ok', icon: '✅', text: 'Maintenance bien assurée (' + history.length + ' interventions)', why: 'car l\'historique ne signale aucune anomalie récurrente.' });
    return insights;
  }

  function _openPmpDetail(missionId) {
    var m = _allMissions.find(function (x) { return x.id === missionId; });
    if (!m) return;
    var e  = MX.esc;
    var pd = m.pmpData || {};
    var items       = pd.checklistItems || [];
    var completed   = m.completedChecklist || {};
    var doneCnt     = Object.keys(completed).filter(function (k) { return completed[k]; }).length;
    var pmpComments = m.pmpComments || [];
    var parts       = m.usedParts || [];
    var history     = m.interventionHistory || [];
    // Lifecycle state
    var lifecycle = m.done ? 'terminee' : (m.takenBy ? 'en_cours' : 'disponible');
    var lcLabel   = lifecycle === 'terminee' ? 'Terminée 🟢' : (lifecycle === 'en_cours' ? 'En cours 🟠' : 'Disponible 🟣');
    var lcColor   = lifecycle === 'terminee' ? '#22c55e' : (lifecycle === 'en_cours' ? '#f97316' : '#a855f7');

    // ── Panel state: open or replace ──
    var replacing = !!document.getElementById('pmp-detail-ov');
    if (replacing) {
      document.getElementById('pmp-detail-ov').remove();
    } else {
      var mc = document.getElementById('main-content');
      _pmpScrollSaved = mc ? mc.scrollTop : 0;
      try {
        window.history.pushState({ pmpDetail: missionId }, '', location.pathname + location.search);
        _pmpHistPushed = true;
      } catch (err) { _pmpHistPushed = false; }
    }
    window.MX.currentPmpMission = missionId;
    window.MX.isPmpPanelOpen    = true;

    // Checklist (toujours éditable sauf si mission terminée)
    var canEdit = !m.done;
    var checklist = items.map(function (it, idx) {
      var ck = completed[String(idx)] || completed[idx];
      return '<label class="pmp-ck-item' + (ck ? ' pmp-ck-item--done' : '') + '">'
        + '<input type="checkbox"' + (ck ? ' checked' : '') + (canEdit ? '' : ' disabled')
        + ' onchange="MX.MM._toggleCheck(\'' + missionId + '\',' + idx + ',this.checked)">'
        + '<span>' + e(it.text || it) + '</span></label>';
    }).join('');

    // Header — navigation native (← Retour)
    var techName = m.takenBy || m.assignedTo || '';
    var dueStr   = pd.dueDate ? _fmtDate(pd.dueDate) : '';
    var h = '<div class="pmp-detail-overlay" id="pmp-detail-ov">'
      + '<div class="pmp-detail-modal">'
      + '<div class="pmp-detail-header pmp-detail-header--nav">'
      + '<button class="pmp-detail-back" onclick="MX.MM._closePmpDetail()">'
      + '<i class="fas fa-chevron-left"></i> Retour'
      + '</button>'
      + '<div class="pmp-detail-header-info">'
      + '<div class="pmp-detail-ttl">' + e(pd.equipmentName || '—') + '</div>'
      + '<div class="pmp-detail-header-meta">'
      + '<span class="pmp-hm-badge" style="background:' + lcColor + '22;color:' + lcColor + ';border:1px solid ' + lcColor + '55">' + lcLabel + '</span>'
      + (pd.zone ? '<span><i class="fas fa-location-dot"></i> ' + e(pd.zone) + (pd.subZone ? ' · ' + e(pd.subZone) : '') + '</span>' : '')
      + (techName ? '<span><i class="fas fa-user-wrench"></i> ' + e(techName) + '</span>' : '')
      + (dueStr   ? '<span><i class="fas fa-calendar-days"></i> ' + e(dueStr) + '</span>' : '')
      + '</div>'
      + '</div>'
      + '</div>'
      + '<div class="pmp-detail-body">';

    // ── 1. Informations équipement ──
    var lastTech = history.length ? history[history.length - 1].by : (m.assignedTo || null);
    var lastDate = history.length ? history[history.length - 1].date : pd.lastDone;
    h += '<div class="pmp-eq-info-block"><div class="pmp-eq-info-grid">'
      + (pd.ref ? '<div class="pmp-eq-info-item"><span class="pmp-eq-info-lbl">Référence</span><span>' + e(pd.ref) + '</span></div>' : '')
      + (pd.zone ? '<div class="pmp-eq-info-item"><span class="pmp-eq-info-lbl">Local</span><span>' + e(pd.zone) + (pd.subZone ? ' / ' + e(pd.subZone) : '') + '</span></div>' : '')
      + (pd.frequency ? '<div class="pmp-eq-info-item"><span class="pmp-eq-info-lbl">Fréquence</span><span>' + e(String(pd.frequency)) + ' jours</span></div>' : '')
      + (lastDate ? '<div class="pmp-eq-info-item"><span class="pmp-eq-info-lbl">Dernière maintenance</span><span>' + e(_fmtDate(lastDate)) + '</span></div>' : '')
      + (lastTech ? '<div class="pmp-eq-info-item"><span class="pmp-eq-info-lbl">Dernier technicien</span><span>' + e(lastTech) + '</span></div>' : '')
      + (pd.estimatedDuration ? '<div class="pmp-eq-info-item"><span class="pmp-eq-info-lbl">Durée estimée</span><span>' + e(pd.estimatedDuration) + '</span></div>' : '')
      + '</div></div>';

    // ── 2. Historique stats ──
    if (history.length) {
      var ANOM_KW2 = ['panne','anomalie','défaut','cassé','cassée','fuite','rouillé','bloqué','dysfonctionnement','problème'];
      var anomCount2 = 0;
      var dernierePanne = '—';
      history.forEach(function (hx) {
        var obs = (hx.observations || '').toLowerCase();
        if (ANOM_KW2.some(function (kw) { return obs.indexOf(kw) !== -1; })) anomCount2++;
      });
      for (var hi = history.length - 1; hi >= 0; hi--) {
        var obs2 = (history[hi].observations || '').toLowerCase();
        if (ANOM_KW2.some(function (kw) { return obs2.indexOf(kw) !== -1; })) {
          dernierePanne = _fmtDate(history[hi].date) || history[hi].date || '—';
          break;
        }
      }
      h += '<div class="pmp-history-stats">'
        + '<div class="pmp-hist-stat"><span class="pmp-hist-val">' + history.length + '</span><span class="pmp-hist-lbl">interventions</span></div>'
        + '<div class="pmp-hist-stat"><span class="pmp-hist-val' + (anomCount2 > 0 ? ' pmp-hist-val--warn' : '') + '">' + anomCount2 + '</span><span class="pmp-hist-lbl">anomalies</span></div>'
        + '<div class="pmp-hist-stat"><span class="pmp-hist-val" style="font-size:12px">' + e(dernierePanne) + '</span><span class="pmp-hist-lbl">dernière panne</span></div>'
        + '</div>';
    }

    // ── 3. Consignes techniques ──
    if (pd.technicalNotes) {
      h += '<div class="pmp-detail-section"><div class="pmp-detail-section-ttl"><i class="fas fa-note-sticky"></i> Consignes techniques</div>'
        + '<div class="pmp-detail-notes pmp-detail-notes--alert">' + e(pd.technicalNotes) + '</div></div>';
    }

    // ── 4. Checklist ──
    if (items.length) {
      h += '<div class="pmp-detail-section"><div class="pmp-detail-section-ttl"><i class="fas fa-list-check"></i> Checklist (' + doneCnt + '/' + items.length + ')</div>'
        + '<div class="pmp-ck-list">' + checklist + '</div></div>';
    }

    // ── 5. Journal technique ──
    h += '<div class="pmp-detail-section"><div class="pmp-detail-section-ttl"><i class="fas fa-book-open"></i> Journal technique</div>';
    h += '<div class="pmp-journal-list" id="pmp-journal-' + missionId + '">';
    pmpComments.forEach(function (c) {
      var initials = _avatarInitials(c.by || '?');
      var color    = _avatarColor(c.by || '?');
      var d        = c.ts ? new Date(c.ts) : null;
      var dateStr  = d ? d.toLocaleDateString('fr-FR') : '';
      var timeStr  = d ? d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
      h += '<div class="pmp-journal-entry">'
        + '<div class="pmp-journal-avatar" style="background:' + color + '">' + initials + '</div>'
        + '<div class="pmp-journal-content">'
        + '<div class="pmp-journal-meta"><span class="pmp-journal-author">' + e(c.by || '?') + '</span>'
        + '<span class="pmp-journal-date">' + dateStr + (timeStr ? ' · ' + timeStr : '') + '</span></div>'
        + '<div class="pmp-journal-text">' + e(c.text || '') + '</div>'
        + '</div></div>';
    });
    h += '</div>';
    h += '<div class="pmp-journal-add">'
      + '<textarea class="fi" id="pmp-obs-' + missionId + '" rows="2" placeholder="Observations, anomalies, travaux effectués…" style="resize:vertical;width:100%;box-sizing:border-box;margin-bottom:5px"></textarea>'
      + '<button class="pmp-chrono-btn pmp-chrono-btn--start" style="width:100%" onclick="MX.MM._addPmpComment(\'' + missionId + '\')">'
      + '<i class="fas fa-paper-plane"></i> Ajouter au journal</button>'
      + '</div></div>';

    // ── 6. Photos (5 catégories) ──
    var pmpPhotos = m.pmpPhotos || {};
    var photoCats = [
      { key: 'avant',   label: 'Avant',              icon: 'fa-circle-arrow-right' },
      { key: 'pendant', label: 'Pendant',             icon: 'fa-spinner' },
      { key: 'apres',   label: 'Après',               icon: 'fa-circle-check' },
      { key: 'plaque',  label: 'Plaque signalétique', icon: 'fa-id-badge' },
      { key: 'schema',  label: 'Schéma électrique',   icon: 'fa-bolt' },
    ];
    h += '<div class="pmp-detail-section"><div class="pmp-detail-section-ttl"><i class="fas fa-camera"></i> Photos</div>';
    h += '<div class="pmp-photo-cats">';
    photoCats.forEach(function (cat) {
      var photos = (pmpPhotos[cat.key] || []).slice();
      if (!photos.length && cat.key === 'avant'   && m.photoAvant)   photos = [m.photoAvant];
      if (!photos.length && cat.key === 'pendant' && m.photoPendant) photos = [m.photoPendant];
      if (!photos.length && cat.key === 'apres'   && m.photoApres)   photos = [m.photoApres];
      h += '<div class="pmp-photo-cat">'
        + '<div class="pmp-photo-cat-hdr"><i class="fas ' + cat.icon + '"></i> ' + cat.label + '</div>'
        + '<div class="pmp-photo-cat-imgs" id="pmp-phcat-' + missionId + '-' + cat.key + '">';
      photos.forEach(function (url) {
        h += '<img src="' + url + '" class="pmp-photo-thumb" onclick="MX.MM._viewPhoto(this.src)">';
      });
      h += '</div>'
        + '<button class="pmp-photo-add-btn" onclick="MX.MM._triggerPmpPhoto(\'' + missionId + '\',\'' + cat.key + '\')">'
        + '<i class="fas fa-plus"></i> Ajouter</button>'
        + '</div>';
    });
    h += '</div></div>';

    // ── 7. Pièces utilisées ──
    h += '<div class="pmp-detail-section"><div class="pmp-detail-section-ttl"><i class="fas fa-tools"></i> Pièces utilisées</div>';
    h += '<div class="int-parts-list" id="pmp-parts-' + missionId + '">';
    parts.forEach(function (p) {
      h += '<div class="int-part-item"><span class="int-part-name">' + e(p.name || '') + '</span>'
        + '<span class="int-part-qty">× ' + (p.qty || 1) + '</span></div>';
    });
    h += '</div>';
    h += '<div class="int-part-add">'
      + '<input class="fi" id="pmp-p-name-' + missionId + '" placeholder="Nom de la pièce…" style="flex:1;min-width:0">'
      + '<input class="fi" id="pmp-p-qty-'  + missionId + '" placeholder="Qté" type="number" min="1" value="1" style="width:64px">'
      + '<button class="pmp-chrono-btn pmp-chrono-btn--start" onclick="MX.MM._addPmpPart(\'' + missionId + '\')" style="flex-shrink:0"><i class="fas fa-plus"></i></button>'
      + '</div></div>';

    // ── 8. Assistant Maintix ──
    var insights = _pmpMiniInsights(m, history);
    h += '<div class="pmp-ai-mini">'
      + '<div class="pmp-ai-mini-hdr"><span class="ai-icon-pulse">🤖</span> Assistant Maintix</div>';
    if (insights.length) {
      insights.forEach(function (ins) {
        h += '<div class="pmp-ai-mini-row pmp-ai-mini-row--' + ins.level + '">'
          + ins.icon + ' ' + e(ins.text)
          + '<div class="pmp-ai-mini-why">Pourquoi : ' + e(ins.why) + '</div>'
          + '</div>';
      });
    } else {
      h += '<div class="pmp-ai-mini-row pmp-ai-mini-row--info">💡 Aucun historique disponible pour ' + e(pd.equipmentName || 'cet équipement') + '.'
        + '<div class="pmp-ai-mini-why">Pourquoi : car c\'est la première intervention enregistrée sur cet équipement.</div></div>';
    }
    h += '</div>';

    // ── Footer ──
    h += '<div class="pmp-detail-footer" id="pmp-detail-footer-' + missionId + '">'
      + _buildPmpFooter(m, missionId)
      + '</div>';

    h += '</div></div></div>';
    document.body.insertAdjacentHTML('beforeend', h);
  }

  function _closePmpDetail() {
    if (_pmpHistPushed) {
      window.history.back();
      // popstate handler calls _doClosePmpDetail()
    } else {
      _doClosePmpDetail();
    }
  }

  function _doClosePmpDetail() {
    _pmpHistPushed = false;
    window.MX.isPmpPanelOpen    = false;
    window.MX.currentPmpMission = null;
    _stopPmpDetailTimer();
    var ov = document.getElementById('pmp-detail-ov');
    if (!ov) return;
    ov.classList.add('pmp-detail--closing');
    var mc      = document.getElementById('main-content');
    var savedSt = _pmpScrollSaved;
    setTimeout(function () {
      if (ov.parentNode) ov.remove();
      if (mc && savedSt > 0) {
        requestAnimationFrame(function () { mc.scrollTop = savedSt; });
      }
    }, 215);
  }

  function _addPmpComment(missionId) {
    var ta = document.getElementById('pmp-obs-' + missionId);
    if (!ta) return;
    var text = ta.value.trim();
    if (!text) return;
    var cu = MX.state.currentUser;
    var comment = { text: text, by: cu ? cu.name : '?', ts: Date.now() };
    db.collection('missions').doc(missionId).update({
      pmpComments: FV.arrayUnion(comment),
    }).then(function () {
      ta.value = '';
      MX.toast('Commentaire ajouté ✓');
      var m = _allMissions.find(function (x) { return x.id === missionId; });
      if (m) { if (!m.pmpComments) m.pmpComments = []; m.pmpComments.push(comment); }
      var listEl = document.getElementById('pmp-journal-' + missionId);
      if (listEl) {
        var e2 = MX.esc;
        var initials = _avatarInitials(comment.by);
        var color    = _avatarColor(comment.by);
        var d        = new Date(comment.ts);
        var dateStr  = d.toLocaleDateString('fr-FR');
        var timeStr  = d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
        listEl.insertAdjacentHTML('beforeend',
          '<div class="pmp-journal-entry">'
          + '<div class="pmp-journal-avatar" style="background:' + color + '">' + initials + '</div>'
          + '<div class="pmp-journal-content">'
          + '<div class="pmp-journal-meta"><span class="pmp-journal-author">' + e2(comment.by) + '</span>'
          + '<span class="pmp-journal-date">' + dateStr + ' · ' + timeStr + '</span></div>'
          + '<div class="pmp-journal-text">' + e2(comment.text) + '</div>'
          + '</div></div>');
      }
    }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
  }

  function _addPmpPart(missionId) {
    var nameEl = document.getElementById('pmp-p-name-' + missionId);
    var qtyEl  = document.getElementById('pmp-p-qty-'  + missionId);
    if (!nameEl) return;
    var name = nameEl.value.trim();
    if (!name) { MX.toast('Saisissez le nom de la pièce', true); return; }
    var qty = parseInt(qtyEl ? qtyEl.value : '1') || 1;
    var part = { name: name, qty: qty };
    db.collection('missions').doc(missionId).update({ usedParts: FV.arrayUnion(part) })
      .then(function () {
        nameEl.value = ''; if (qtyEl) qtyEl.value = '1';
        MX.toast('Pièce ajoutée ✓');
        var m = _allMissions.find(function (x) { return x.id === missionId; });
        if (m) { if (!m.usedParts) m.usedParts = []; m.usedParts.push(part); }
        var listEl = document.getElementById('pmp-parts-' + missionId);
        if (listEl) {
          var e = MX.esc;
          listEl.insertAdjacentHTML('beforeend', '<div class="int-part-item"><span class="int-part-name">' + e(part.name) + '</span><span class="int-part-qty">× ' + part.qty + '</span></div>');
        }
      }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
  }

  // ══════════════════════════════════════════════
  // PHOTO (shared between PMP + intervention)
  // ══════════════════════════════════════════════

  function _triggerPmpPhoto(missionId, category) {
    _pendingPmpPh = { missionId: missionId, category: category };
    var inp = document.getElementById('pmp-ph-in');
    if (inp) inp.click();
  }

  function _onPmpPh(input) {
    var ph = _pendingPmpPh;
    if (!ph || !input.files || !input.files[0]) return;
    var file = input.files[0];
    var reader = new FileReader();
    reader.onload = function (ev) {
      var img = new Image();
      img.onload = function () {
        var canvas = document.createElement('canvas');
        var maxW   = 800;
        var scale  = img.width > maxW ? maxW / img.width : 1;
        canvas.width  = Math.round(img.width  * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        var dataUrl = canvas.toDataURL('image/jpeg', 0.7);
        var upd = {};
        upd['pmpPhotos.' + ph.category] = FV.arrayUnion(dataUrl);
        db.collection('missions').doc(ph.missionId).update(upd).then(function () {
          var container = document.getElementById('pmp-phcat-' + ph.missionId + '-' + ph.category);
          if (container) {
            var imgEl = document.createElement('img');
            imgEl.src = dataUrl;
            imgEl.className = 'pmp-photo-thumb';
            imgEl.onclick = function () { MX.MM._viewPhoto(dataUrl); };
            container.appendChild(imgEl);
          }
          MX.toast('Photo jointe ✓');
        }).catch(function (err) { MX.toast('Erreur photo: ' + err.message, true); });
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
    input.value = '';
  }

  function _viewPhoto(src) {
    var ov = document.createElement('div');
    ov.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.9);z-index:9999;display:flex;align-items:center;justify-content:center;cursor:zoom-out';
    ov.onclick = function () { ov.remove(); };
    var img = document.createElement('img');
    img.src = src;
    img.style.cssText = 'max-width:90vw;max-height:90vh;border-radius:8px;object-fit:contain';
    ov.appendChild(img);
    document.body.appendChild(ov);
  }

  // ══════════════════════════════════════════════
  // LIFECYCLE HELPERS v1.0.40
  // ══════════════════════════════════════════════

  function _buildPmpFooter(m, missionId) {
    if (m.done) return '';
    return '<button class="pmp-validate-btn" onclick="MX.MM._confirmTerminePmp(\'' + missionId + '\')">'
      + '<i class="fas fa-circle-check"></i> Valider la maintenance</button>'
      + '<button class="pmp-release-btn" onclick="MX.MM._releasePmpMission(\'' + missionId + '\')">'
      + '<i class="fas fa-arrow-rotate-left"></i> Rendre la maintenance</button>';
  }

  function _updatePmpFooter(missionId) {
    var footerEl = document.getElementById('pmp-detail-footer-' + missionId);
    if (!footerEl) return;
    var m = _allMissions.find(function (x) { return x.id === missionId; });
    if (!m) return;
    footerEl.innerHTML = _buildPmpFooter(m, missionId);
  }

  // ══════════════════════════════════════════════
  // CHECKLIST TOGGLE (PMP)
  // ══════════════════════════════════════════════

  function _toggleCheck(missionId, idx, checked) {
    var upd = {};
    upd['completedChecklist.' + idx] = checked;
    db.collection('missions').doc(missionId).update(upd)
      .catch(function (err) { console.warn('[MM] toggleCheck:', err.message); });
    var m = _allMissions.find(function (x) { return x.id === missionId; });
    if (m) { if (!m.completedChecklist) m.completedChecklist = {}; m.completedChecklist[String(idx)] = checked; }
    var sec = document.querySelector('.pmp-detail-section-ttl i.fa-list-check');
    if (sec && m) {
      var items   = (m.pmpData && m.pmpData.checklistItems) || [];
      var cnt     = Object.keys(m.completedChecklist || {}).filter(function (k) { return m.completedChecklist[k]; }).length;
      var ttl     = sec.closest('.pmp-detail-section-ttl');
      if (ttl) ttl.innerHTML = '<i class="fas fa-list-check"></i> Checklist (' + cnt + '/' + items.length + ')';
    }
  }

  // ══════════════════════════════════════════════
  // LIFECYCLE — RELEASE / CONFIRM / VALIDATE
  // ══════════════════════════════════════════════

  function _takePmpMission(missionId) {
    console.log('[PMP] CLICK'); // point 1 : confirmer que le clic atteint la fonction
    try {
      var cu = MX.state.currentUser;
      console.log('[PMP] missionId reçu:', JSON.stringify(missionId));
      console.log('[PMP] currentUser:', cu ? { name: cu.name, uid: cu.uid || cu.id || '?' } : 'NULL');
      console.log('[PMP] _allMissions count:', _allMissions.length,
        '| PMP ids:', _allMissions.filter(function(x){ return x.isPmp || x.missionType==='pmp'; }).map(function(x){ return x.id; }));

      if (!cu) { console.error('[PMP] Erreur: currentUser null'); MX.toast('Non connecté', true); return; }

      var m = _allMissions.find(function (x) { return x.id === missionId; });
      console.log('[PMP] Mission dans _allMissions:', m
        ? { id: m.id, assignedTo: m.assignedTo, takenBy: m.takenBy, done: m.done, missionType: m.missionType, isPmp: m.isPmp }
        : 'INTROUVABLE — vérifier que missionId (' + missionId + ') est bien un id présent dans _allMissions');

      if (!m) { MX.toast('Mission introuvable', true); return; }
      if (m.takenBy) {
        console.warn('[PMP] Bloqué : mission déjà prise par', m.takenBy);
        MX.toast('Mission déjà prise par ' + m.takenBy, true);
        return;
      }

      var now  = new Date();
      var dd   = String(now.getDate()).padStart(2, '0');
      var mo   = String(now.getMonth() + 1).padStart(2, '0');
      var yyyy = now.getFullYear();
      var hh   = String(now.getHours()).padStart(2, '0');
      var min  = String(now.getMinutes()).padStart(2, '0');
      var tsStr = dd + '/' + mo + '/' + yyyy + ' - ' + hh + ':' + min;
      var logText = cu.name + ' a pris cette maintenance\n' + tsStr;
      // FV.serverTimestamp() NE PEUT PAS être utilisé à l'intérieur d'un arrayUnion :
      // → lève une exception synchrone → aucun effet, aucun toast, aucun log
      // → FIX : timestamp ISO plain string dans logEntry
      var logEntry = { text: logText, by: cu.name, ts: tsStr, isSystemLog: true };

      var collection = 'missions';
      var docRef = db.collection(collection).doc(missionId);
      console.log('[PMP] Firestore — collection:', collection, '| docId:', missionId, '| path:', docRef.path);

      docRef.update({
        assignedTo:  cu.name,
        takenBy:     cu.name,
        takenAt:     FV.serverTimestamp(),
        pmpComments: FV.arrayUnion(logEntry),
      }).then(function () {
        console.log('[PMP] Update Firestore OK — assignedTo + takenBy =', cu.name);
        // Relecture immédiate pour vérifier ce que Firestore contient réellement
        return docRef.get();
      }).then(function (snap) {
        if (snap && snap.exists) {
          var d = snap.data();
          console.log('[PMP] Vérification getDoc → assignedTo:', d.assignedTo,
            '| takenBy:', d.takenBy, '| done:', d.done, '| status:', d.status || '(non défini)');
        } else {
          console.error('[PMP] getDoc : document inexistant après update !');
        }
        MX.toast('Maintenance prise ✓');
      }).catch(function (err) {
        console.error('[PMP] Erreur Firestore update/getDoc:', err.code, err.message, err);
        MX.toast('Erreur: ' + (err.message || err.code || 'inconnue'), true);
      });

    } catch (syncErr) {
      // Capture les exceptions synchrones (ex: serverTimestamp dans arrayUnion)
      console.error('[PMP] Exception synchrone dans _takePmpMission:', syncErr.message, syncErr);
      MX.toast('Erreur interne: ' + syncErr.message, true);
    }
  }

  function _releasePmpMission(missionId) {
    document.getElementById('m-title').textContent = 'Rendre la maintenance';
    document.getElementById('m-sub').innerHTML = '<p style="margin:0;color:var(--text2)">La maintenance sera remise disponible pour un autre technicien.<br>Vos commentaires, photos et pièces sont conservés.</p>';
    document.getElementById('m-actions').innerHTML =
      '<button class="modal-btn confirm" style="background:var(--orange);border-color:var(--orange)" onclick="MX.MM._doReleasePmp(\'' + missionId + '\')">'
      + '<i class="fas fa-arrow-rotate-left"></i> Rendre</button>'
      + '<button class="modal-btn cancel" onclick="MX.closeModal()">Annuler</button>';
    document.getElementById('modal-bg').classList.add('show');
  }

  function _doReleasePmp(missionId) {
    MX.closeModal();
    db.collection('missions').doc(missionId).update({ takenBy: null, takenAt: null })
      .then(function () {
        var m = _allMissions.find(function (x) { return x.id === missionId; });
        if (m) { m.takenBy = null; m.takenAt = null; }
        MX.toast('Maintenance rendue ✓');
        _closePmpDetail();
      }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
  }

  function _confirmTerminePmp(missionId) {
    document.getElementById('m-title').textContent = 'Valider cette maintenance ?';
    document.getElementById('m-sub').innerHTML =
      '<p style="margin:0 0 12px;color:var(--text2);font-size:13px">Cette action :</p>'
      + '<div class="pmp-confirm-checks">'
      + '<div class="pmp-confirm-row ok">✓ clôture le PMP</div>'
      + '<div class="pmp-confirm-row ok">✓ programme automatiquement la prochaine maintenance</div>'
      + '<div class="pmp-confirm-row ok">✓ archive cette intervention</div>'
      + '</div>';
    document.getElementById('m-actions').innerHTML =
      '<button class="modal-btn confirm" onclick="MX.MM._validatePmpMission(\'' + missionId + '\');MX.closeModal()">'
      + '<i class="fas fa-check"></i> Valider</button>'
      + '<button class="modal-btn cancel" onclick="MX.closeModal()">Annuler</button>';
    document.getElementById('modal-bg').classList.add('show');
  }

  async function _validatePmpMission(missionId) {
    var m = _allMissions.find(function (x) { return x.id === missionId; });
    if (!m || m.done) return;
    var cu          = MX.state.currentUser;
    var completedBy = cu ? cu.name : (m.takenBy || m.assignedTo || '');
    var today       = new Date().toISOString().slice(0, 10);
    var lastObs     = (m.pmpComments && m.pmpComments.length)
      ? m.pmpComments[m.pmpComments.length - 1].text
      : (m.observations || '');
    var nextDue = null;
    try {
      await db.collection('missions').doc(missionId).update({
        done: true,
        takenBy: m.takenBy || completedBy,
        completedAt: FV.serverTimestamp(),
        completedBy: completedBy,
      });
      if (m.pmpIntId) {
        var histEntry = {
          date: today,
          by: completedBy,
          observations: lastObs,
          completedChecklist: m.completedChecklist || {},
        };
        await db.collection('pmp_interventions').doc(m.pmpIntId).update({
          status: 'terminee', doneDate: today, observations: lastObs,
          doneBy: completedBy,
          completedChecklist: m.completedChecklist || {},
          interventionHistory: FV.arrayUnion(histEntry),
          updatedAt: FV.serverTimestamp(),
        });
        var intSnap = await db.collection('pmp_interventions').doc(m.pmpIntId).get();
        var intData = intSnap.exists ? intSnap.data() : null;
        if (intData && intData.equipmentId) {
          var eqSnap = await db.collection('pmp_equipments').doc(intData.equipmentId).get();
          var eqData = eqSnap.exists ? eqSnap.data() : null;
          if (eqData) {
            var freq = eqData.frequency || 30;
            nextDue  = _addDaysMM(today, freq);
            // Phase D2-B1 : plus d'écriture de l'équipement par le navigateur
            // (refusée par les règles) — lastDone / nextDue sont posés par la
            // Cloud Function pmpOnInterventionCompleted à partir de
            // l'intervention terminée. Lecture conservée pour l'affichage.
          }
        }
      }
      var toastMsg = '✅ Maintenance terminée'
        + (nextDue ? ' — Prochaine : ' + _fmtDate(nextDue) : ' ✓');
      MX.toast(toastMsg);
      _closePmpDetail();
    } catch (err) {
      MX.toast('Erreur validation : ' + err.message, true);
    }
  }

  // ══════════════════════════════════════════════
  // PMP DIRECT DETAIL — pmp_interventions items
  // ══════════════════════════════════════════════

  function _takenAtMs(takenAt) {
    if (!takenAt) return null;
    if (typeof takenAt.toMillis === 'function') return takenAt.toMillis();
    if (takenAt instanceof Date) return takenAt.getTime();
    if (takenAt.seconds) return takenAt.seconds * 1000 + ((takenAt.nanoseconds || 0) / 1e6);
    if (typeof takenAt === 'number') return takenAt;
    return null;
  }

  function _startPmpDetailTimer(elementId, startMs) {
    _stopPmpDetailTimer();
    function tick() {
      var el = document.getElementById(elementId);
      if (!el) { _stopPmpDetailTimer(); return; }
      el.textContent = _fmtElapsed(Date.now() - startMs);
    }
    tick();
    _pmpDetailTimerInterval = setInterval(tick, 1000);
  }

  function _stopPmpDetailTimer() {
    if (_pmpDetailTimerInterval) { clearInterval(_pmpDetailTimerInterval); _pmpDetailTimerInterval = null; }
  }

  function _openPmpDirectDetail(pmpId) {
    var raw = _pmpDocs.find(function (d) { return d.id === pmpId; });
    if (!raw) { MX.toast('Fiche introuvable', true); return; }
    _stopPmpDetailTimer();
    var e       = MX.esc;
    var cu      = MX.state.currentUser;
    var curName = cu ? cu.name : '';

    var eqName    = raw.equipmentName || raw.planName || '(PMP)';
    var lifecycle = (raw.status === 'terminee') ? 'terminee' : (raw.takenBy ? 'en_cours' : 'disponible');
    var lcLabel   = lifecycle === 'terminee' ? 'Terminée 🟢' : (lifecycle === 'en_cours' ? 'En cours 🟠' : 'Disponible 🟣');
    var lcColor   = lifecycle === 'terminee' ? '#22c55e' : (lifecycle === 'en_cours' ? '#f97316' : '#a855f7');
    var canEdit   = (lifecycle === 'en_cours') && (raw.takenBy === curName);

    var items       = raw.checklistItems || [];
    var completed   = raw.completedChecklist || {};
    var doneCnt     = Object.keys(completed).filter(function (k) { return completed[k]; }).length;
    var pmpComments = raw.pmpComments || [];
    var history     = raw.interventionHistory || [];
    var pmpPhotos   = raw.pmpPhotos || {};
    var dueStr      = raw.dueDate ? _fmtDate(raw.dueDate) : '';

    // Panel state
    var replacing = !!document.getElementById('pmp-detail-ov');
    if (replacing) {
      document.getElementById('pmp-detail-ov').remove();
    } else {
      var mc = document.getElementById('main-content');
      _pmpScrollSaved = mc ? mc.scrollTop : 0;
      try {
        window.history.pushState({ pmpDetail: 'dir_' + pmpId }, '', location.pathname + location.search);
        _pmpHistPushed = true;
      } catch (err) { _pmpHistPushed = false; }
    }
    window.MX.currentPmpMission = pmpId;
    window.MX.isPmpPanelOpen    = true;

    var h = '<div class="pmp-detail-overlay" id="pmp-detail-ov">'
      + '<div class="pmp-detail-modal">'
      + '<div class="pmp-detail-header pmp-detail-header--nav">'
      + '<button class="pmp-detail-back" onclick="MX.MM._closePmpDetail()">'
      + '<i class="fas fa-chevron-left"></i> Retour</button>'
      + '<div class="pmp-detail-header-info">'
      + '<div class="pmp-detail-ttl">' + e(eqName) + '</div>'
      + '<div class="pmp-detail-header-meta">'
      + '<span class="pmp-hm-badge" style="background:' + lcColor + '22;color:' + lcColor + ';border:1px solid ' + lcColor + '55">' + lcLabel + '</span>'
      + (raw.zone ? '<span><i class="fas fa-location-dot"></i> ' + e(raw.zone) + (raw.subZone ? ' · ' + e(raw.subZone) : '') + '</span>' : '')
      + (raw.takenBy ? '<span><i class="fas fa-user-wrench"></i> ' + e(raw.takenBy) + '</span>' : '')
      + (dueStr ? '<span><i class="fas fa-calendar-days"></i> ' + dueStr + '</span>' : '')
      + '</div></div></div>'
      + '<div class="pmp-detail-body">';

    // ── 1. Info équipement ──
    var lastHistory  = history.length ? history[history.length - 1] : null;
    var lastDoneDate = lastHistory ? lastHistory.date : (raw.lastDone || null);
    var lastDoneTech = lastHistory ? lastHistory.by : '';
    h += '<div class="pmp-eq-info-block"><div class="pmp-eq-info-grid">'
      + (raw.ref ? '<div class="pmp-eq-info-item"><span class="pmp-eq-info-lbl">Référence</span><span>' + e(raw.ref) + '</span></div>' : '')
      + (raw.zone ? '<div class="pmp-eq-info-item"><span class="pmp-eq-info-lbl">Zone / Local</span><span>' + e(raw.zone) + (raw.subZone ? ' / ' + e(raw.subZone) : '') + '</span></div>' : '')
      + (raw.type ? '<div class="pmp-eq-info-item"><span class="pmp-eq-info-lbl">Type</span><span>' + e(raw.type) + '</span></div>' : '')
      + (raw.criticite ? '<div class="pmp-eq-info-item"><span class="pmp-eq-info-lbl">Priorité</span><span>' + e(raw.criticite) + '</span></div>' : '')
      + (raw.estimatedDuration ? '<div class="pmp-eq-info-item"><span class="pmp-eq-info-lbl">Durée estimée</span><span>' + e(String(raw.estimatedDuration)) + ' min</span></div>' : '')
      + (lastDoneDate ? '<div class="pmp-eq-info-item"><span class="pmp-eq-info-lbl">Dernière maintenance</span><span>' + e(_fmtDate(lastDoneDate)) + (lastDoneTech ? ' — ' + e(lastDoneTech) : '') + '</span></div>' : '')
      + (raw.nextDue ? '<div class="pmp-eq-info-item"><span class="pmp-eq-info-lbl">Prochaine maintenance</span><span>' + e(_fmtDate(raw.nextDue)) + '</span></div>' : '')
      + '</div></div>';

    // ── 2. Chronomètre (si en_cours) ──
    if (lifecycle === 'en_cours') {
      var estMin = parseInt(raw.estimatedDuration || 0, 10);
      h += '<div class="pmpd-chrono-block">'
        + '<div class="pmpd-chrono-row">'
        + '<div class="pmpd-chrono-label"><i class="fas fa-stopwatch"></i> Temps écoulé</div>'
        + '<div class="pmpd-chrono-time" id="pmpd-chrono-elapsed-' + e(pmpId) + '">00:00</div>'
        + '</div>'
        + (estMin ? '<div class="pmpd-chrono-row pmpd-chrono-row--est"><span class="pmpd-chrono-est-lbl"><i class="fas fa-clock"></i> Estimé : ' + e(String(estMin)) + ' min</span></div>' : '')
        + '</div>';
    }

    // ── 3. Consignes techniques ──
    if (raw.technicalNotes) {
      h += '<div class="pmp-detail-section"><div class="pmp-detail-section-ttl"><i class="fas fa-note-sticky"></i> Consignes techniques</div>'
        + '<div class="pmp-detail-notes pmp-detail-notes--alert">' + e(raw.technicalNotes) + '</div></div>';
    }

    // ── 4. Checklist ──
    if (items.length) {
      var checklistHtml = items.map(function (it, idx) {
        var ck = completed[String(idx)] || completed[idx];
        return '<label class="pmp-ck-item' + (ck ? ' pmp-ck-item--done' : '') + '">'
          + '<input type="checkbox"' + (ck ? ' checked' : '') + (canEdit ? '' : ' disabled')
          + ' onchange="MX.MM._toggleCheckDirect(\'' + e(pmpId) + '\',' + idx + ',this.checked)">'
          + '<span>' + e(it.text || it) + '</span></label>';
      }).join('');
      h += '<div class="pmp-detail-section"><div class="pmp-detail-section-ttl" id="pmpd-ck-ttl-' + e(pmpId) + '"><i class="fas fa-list-check"></i> Checklist (' + doneCnt + '/' + items.length + ')</div>'
        + '<div class="pmp-ck-list">' + checklistHtml + '</div></div>';
    }

    // ── 5. Journal technique ──
    h += '<div class="pmp-detail-section"><div class="pmp-detail-section-ttl"><i class="fas fa-book-open"></i> Journal technique</div>';
    h += '<div class="pmp-journal-list" id="pmpd-journal-' + e(pmpId) + '">';
    pmpComments.forEach(function (c) {
      var initials = _avatarInitials(c.by || '?');
      var color    = _avatarColor(c.by || '?');
      var tsVal    = c.ts;
      var d        = tsVal ? new Date(typeof tsVal === 'number' ? tsVal : (tsVal.toMillis ? tsVal.toMillis() : tsVal)) : null;
      var dateStr  = d && !isNaN(d) ? d.toLocaleDateString('fr-FR') : '';
      var timeStr  = d && !isNaN(d) ? d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '';
      h += '<div class="pmp-journal-entry">'
        + '<div class="pmp-journal-avatar" style="background:' + color + '">' + initials + '</div>'
        + '<div class="pmp-journal-content">'
        + '<div class="pmp-journal-meta"><span class="pmp-journal-author">' + e(c.by || '?') + '</span>'
        + '<span class="pmp-journal-date">' + dateStr + (timeStr ? ' · ' + timeStr : '') + '</span></div>'
        + '<div class="pmp-journal-text">' + e(c.text || '') + '</div>'
        + '</div></div>';
    });
    h += '</div>';
    if (canEdit) {
      h += '<div class="pmp-journal-add">'
        + '<textarea class="fi" id="pmpd-obs-' + e(pmpId) + '" rows="2" placeholder="Observations, anomalies, travaux effectués…" style="resize:vertical;width:100%;box-sizing:border-box;margin-bottom:5px"></textarea>'
        + '<button class="pmp-chrono-btn pmp-chrono-btn--start" style="width:100%" onclick="MX.MM._addPmpDirectComment(\'' + e(pmpId) + '\')">'
        + '<i class="fas fa-paper-plane"></i> Ajouter au journal</button>'
        + '</div>';
    }
    h += '</div>';

    // ── 6. Photos ──
    var photoCats = [
      { key: 'avant',   label: 'Avant',   icon: 'fa-circle-arrow-right' },
      { key: 'pendant', label: 'Pendant', icon: 'fa-spinner' },
      { key: 'apres',   label: 'Après',   icon: 'fa-circle-check' },
    ];
    h += '<div class="pmp-detail-section"><div class="pmp-detail-section-ttl"><i class="fas fa-camera"></i> Photos</div>';
    h += '<div class="pmp-photo-cats">';
    photoCats.forEach(function (cat) {
      var photos = (pmpPhotos[cat.key] || []).slice();
      h += '<div class="pmp-photo-cat">'
        + '<div class="pmp-photo-cat-hdr"><i class="fas ' + cat.icon + '"></i> ' + cat.label + '</div>'
        + '<div class="pmp-photo-cat-imgs" id="pmpd-phcat-' + e(pmpId) + '-' + cat.key + '">';
      photos.forEach(function (url) {
        h += '<img src="' + url + '" class="pmp-photo-thumb" onclick="MX.MM._viewPhoto(this.src)">';
      });
      h += '</div>';
      if (canEdit) {
        h += '<button class="pmp-photo-add-btn" onclick="MX.MM._triggerPmpDirectPhoto(\'' + e(pmpId) + '\',\'' + cat.key + '\')">'
          + '<i class="fas fa-plus"></i> Ajouter</button>';
      }
      h += '</div>';
    });
    h += '</div></div>';

    // ── 7. Historique des interventions ──
    if (history.length) {
      var sorted = history.slice().sort(function (a, b) {
        var da = a.date || '', db2 = b.date || '';
        return db2 > da ? 1 : db2 < da ? -1 : 0;
      });
      h += '<div class="pmp-detail-section"><div class="pmp-detail-section-ttl"><i class="fas fa-clock-rotate-left"></i> Historique des interventions</div>';
      h += '<div class="pmpd-hist-timeline">';
      sorted.slice(0, 5).forEach(function (hx) {
        var ckItems = hx.completedChecklist ? Object.keys(hx.completedChecklist).filter(function (k) { return hx.completedChecklist[k]; }).length : 0;
        var ckTotal = items.length;
        h += '<div class="pmpd-hist-entry">'
          + '<div class="pmpd-hist-dot"></div>'
          + '<div class="pmpd-hist-body">'
          + '<div class="pmpd-hist-date-tech">'
          + '<span class="pmpd-hist-date">' + (hx.date ? _fmtDate(hx.date) : '—') + '</span>'
          + (hx.by ? '<span class="pmpd-hist-tech"><i class="fas fa-user-wrench"></i> ' + e(hx.by) + '</span>' : '')
          + (ckTotal ? '<span class="pmpd-hist-ck">' + ckItems + '/' + ckTotal + '</span>' : '')
          + '</div>'
          + (hx.observations ? '<div class="pmpd-hist-obs">' + e(hx.observations) + '</div>' : '')
          + '</div></div>';
      });
      h += '</div></div>';
    }

    // ── 8. Signaler anomalie ──
    if (lifecycle !== 'terminee') {
      h += '<div class="pmp-detail-section">'
        + '<button class="pmp-signal-anomaly-btn" onclick="MX.MM._signalerAnomalie(\'' + e(pmpId) + '\',\'' + e(eqName) + '\',\'' + e(raw.zone || '') + '\')">'
        + '<i class="fas fa-triangle-exclamation"></i> Signaler une anomalie</button>'
        + '</div>';
    }

    // ── Footer ──
    h += '<div class="pmp-detail-footer" id="pmpd-footer-' + e(pmpId) + '">'
      + _buildPmpDirectFooter(raw, pmpId, curName, lifecycle)
      + '</div>';

    h += '</div></div></div>'; // body, modal, overlay
    document.body.insertAdjacentHTML('beforeend', h);

    // Start live timer if en_cours
    if (lifecycle === 'en_cours') {
      var startMs = _takenAtMs(raw.takenAt);
      if (startMs) _startPmpDetailTimer('pmpd-chrono-elapsed-' + pmpId, startMs);
    }
  }

  function _buildPmpDirectFooter(raw, pmpId, curName, lifecycle) {
    var e = MX.esc;
    if (lifecycle === 'terminee') {
      return '<div class="pmp-done-badge"><i class="fas fa-circle-check"></i> Maintenance terminée</div>';
    }
    if (lifecycle === 'en_cours' && raw.takenBy === curName) {
      return '<button class="pmp-validate-btn" onclick="MX.MM._confirmTerminePmpDirect(\'' + e(pmpId) + '\')">'
        + '<i class="fas fa-circle-check"></i> Terminer la maintenance</button>'
        + '<button class="pmp-release-btn" onclick="MX.MM._releasePmpDirectMission(\'' + e(pmpId) + '\')">'
        + '<i class="fas fa-arrow-rotate-left"></i> Rendre la maintenance</button>';
    }
    if (lifecycle === 'en_cours') {
      return '<div class="pmp-taken-info"><i class="fas fa-user-gear"></i> En cours par ' + e(raw.takenBy || '?') + '</div>';
    }
    return '<button class="pmp-take-btn" onclick="MX.MM._takePmpDirectMission(\'' + e(pmpId) + '\')">'
      + '<i class="fas fa-right-to-bracket"></i> Prendre cette maintenance</button>';
  }

  // ── Checklist toggle (pmp_interventions) ──
  function _toggleCheckDirect(pmpId, idx, checked) {
    var upd = {};
    upd['completedChecklist.' + idx] = checked;
    db.collection('pmp_interventions').doc(pmpId).update(upd)
      .catch(function (err) { console.warn('[MM] toggleCheckDirect:', err.message); });
    var raw = _pmpDocs.find(function (d) { return d.id === pmpId; });
    if (raw) {
      if (!raw.completedChecklist) raw.completedChecklist = {};
      raw.completedChecklist[String(idx)] = checked;
      var items   = raw.checklistItems || [];
      var cnt     = Object.keys(raw.completedChecklist).filter(function (k) { return raw.completedChecklist[k]; }).length;
      var ttlEl   = document.getElementById('pmpd-ck-ttl-' + pmpId);
      if (ttlEl) ttlEl.innerHTML = '<i class="fas fa-list-check"></i> Checklist (' + cnt + '/' + items.length + ')';
    }
  }

  // ── Journal (pmp_interventions) ──
  function _addPmpDirectComment(pmpId) {
    var ta = document.getElementById('pmpd-obs-' + pmpId);
    if (!ta) return;
    var text = ta.value.trim();
    if (!text) return;
    var cu = MX.state.currentUser;
    var comment = { text: text, by: cu ? cu.name : '?', ts: Date.now() };
    db.collection('pmp_interventions').doc(pmpId).update({
      pmpComments: FV.arrayUnion(comment),
    }).then(function () {
      ta.value = '';
      MX.toast('Commentaire ajouté ✓');
      var raw = _pmpDocs.find(function (d) { return d.id === pmpId; });
      if (raw) { if (!raw.pmpComments) raw.pmpComments = []; raw.pmpComments.push(comment); }
      var listEl = document.getElementById('pmpd-journal-' + pmpId);
      if (listEl) {
        var e2 = MX.esc;
        var initials = _avatarInitials(comment.by);
        var color    = _avatarColor(comment.by);
        var d        = new Date(comment.ts);
        listEl.insertAdjacentHTML('beforeend',
          '<div class="pmp-journal-entry">'
          + '<div class="pmp-journal-avatar" style="background:' + color + '">' + initials + '</div>'
          + '<div class="pmp-journal-content">'
          + '<div class="pmp-journal-meta"><span class="pmp-journal-author">' + e2(comment.by) + '</span>'
          + '<span class="pmp-journal-date">' + d.toLocaleDateString('fr-FR') + ' · ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) + '</span></div>'
          + '<div class="pmp-journal-text">' + e2(comment.text) + '</div>'
          + '</div></div>');
      }
    }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
  }

  // ── Photos (pmp_interventions) ──
  function _triggerPmpDirectPhoto(pmpId, cat) {
    _pendingPmpDirectPh = { pmpId: pmpId, cat: cat };
    var inp = document.getElementById('pmp-direct-ph-in');
    if (inp) inp.click();
  }

  function _onPmpDirectPh(input) {
    var ph = _pendingPmpDirectPh;
    if (!ph || !input.files || !input.files[0]) return;
    var file = input.files[0];
    var reader = new FileReader();
    reader.onload = function (ev) {
      var img = new Image();
      img.onload = function () {
        var canvas = document.createElement('canvas');
        var maxW   = 800;
        var scale  = img.width > maxW ? maxW / img.width : 1;
        canvas.width  = Math.round(img.width  * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        var dataUrl = canvas.toDataURL('image/jpeg', 0.7);
        var upd = {};
        upd['pmpPhotos.' + ph.cat] = FV.arrayUnion(dataUrl);
        db.collection('pmp_interventions').doc(ph.pmpId).update(upd).then(function () {
          var container = document.getElementById('pmpd-phcat-' + ph.pmpId + '-' + ph.cat);
          if (container) {
            var imgEl = document.createElement('img');
            imgEl.src = dataUrl;
            imgEl.className = 'pmp-photo-thumb';
            imgEl.onclick = function () { MX.MM._viewPhoto(dataUrl); };
            container.appendChild(imgEl);
          }
          var raw = _pmpDocs.find(function (d) { return d.id === ph.pmpId; });
          if (raw) {
            if (!raw.pmpPhotos) raw.pmpPhotos = {};
            if (!raw.pmpPhotos[ph.cat]) raw.pmpPhotos[ph.cat] = [];
            raw.pmpPhotos[ph.cat].push(dataUrl);
          }
          MX.toast('Photo jointe ✓');
        }).catch(function (err) { MX.toast('Erreur photo: ' + err.message, true); });
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
    input.value = '';
  }

  // ── Lifecycle direct (pmp_interventions) ──
  function _takePmpDirectMission(pmpId) {
    var cu = MX.state.currentUser;
    if (!cu) { MX.toast('Non connecté', true); return; }
    var raw = _pmpDocs.find(function (d) { return d.id === pmpId; });
    if (!raw) { MX.toast('Fiche introuvable', true); return; }
    if (raw.takenBy) { MX.toast('Déjà prise par ' + raw.takenBy, true); return; }

    var now    = new Date();
    var tsStr  = String(now.getDate()).padStart(2, '0') + '/' + String(now.getMonth() + 1).padStart(2, '0') + '/' + now.getFullYear()
      + ' - ' + String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    var logEntry = { text: cu.name + ' a pris cette maintenance\n' + tsStr, by: cu.name, ts: tsStr, isSystemLog: true };

    db.collection('pmp_interventions').doc(pmpId).update({
      takenBy:     cu.name,
      takenAt:     FV.serverTimestamp(),
      status:      'en_cours',
      pmpComments: FV.arrayUnion(logEntry),
    }).then(function () {
      raw.takenBy = cu.name;
      raw.takenAt = { toMillis: function () { return Date.now(); } };
      raw.status  = 'en_cours';
      if (!raw.pmpComments) raw.pmpComments = [];
      raw.pmpComments.push(logEntry);
      MX.toast('Maintenance prise ✓');
      _openPmpDirectDetail(pmpId);
    }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
  }

  function _releasePmpDirectMission(pmpId) {
    document.getElementById('m-title').textContent = 'Rendre la maintenance';
    document.getElementById('m-sub').innerHTML = '<p style="margin:0;color:var(--text2)">La maintenance sera remise disponible pour un autre technicien.<br>Vos commentaires et photos sont conservés.</p>';
    document.getElementById('m-actions').innerHTML =
      '<button class="modal-btn confirm" style="background:var(--orange);border-color:var(--orange)" onclick="MX.MM._doReleasePmpDirect(\'' + pmpId + '\')">'
      + '<i class="fas fa-arrow-rotate-left"></i> Rendre</button>'
      + '<button class="modal-btn cancel" onclick="MX.closeModal()">Annuler</button>';
    document.getElementById('modal-bg').classList.add('show');
  }

  function _doReleasePmpDirect(pmpId) {
    MX.closeModal();
    db.collection('pmp_interventions').doc(pmpId).update({ takenBy: null, takenAt: null, status: 'planifiee' })
      .then(function () {
        var raw = _pmpDocs.find(function (d) { return d.id === pmpId; });
        if (raw) { raw.takenBy = null; raw.takenAt = null; raw.status = 'planifiee'; }
        MX.toast('Maintenance rendue ✓');
        _closePmpDetail();
      }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
  }

  function _confirmTerminePmpDirect(pmpId) {
    var raw       = _pmpDocs.find(function (d) { return d.id === pmpId; });
    var items     = raw ? (raw.checklistItems || []) : [];
    var completed = raw ? (raw.completedChecklist || {}) : {};
    var doneCnt   = Object.keys(completed).filter(function (k) { return completed[k]; }).length;
    var total     = items.length;
    var incomplete = total > 0 && doneCnt < total;

    document.getElementById('m-title').textContent = 'Valider cette maintenance ?';
    document.getElementById('m-sub').innerHTML =
      '<p style="margin:0 0 12px;color:var(--text2);font-size:13px">Cette action :</p>'
      + '<div class="pmp-confirm-checks">'
      + '<div class="pmp-confirm-row ok">✓ clôture le PMP</div>'
      + '<div class="pmp-confirm-row ok">✓ programme la prochaine maintenance</div>'
      + '<div class="pmp-confirm-row ok">✓ archive cette intervention</div>'
      + (incomplete ? '<div class="pmp-confirm-row warn">⚠ Checklist incomplète (' + doneCnt + '/' + total + ' tâches)</div>' : '')
      + '</div>';
    document.getElementById('m-actions').innerHTML =
      '<button class="modal-btn confirm" onclick="MX.MM._validatePmpDirectMission(\'' + pmpId + '\');MX.closeModal()">'
      + '<i class="fas fa-check"></i> Valider</button>'
      + '<button class="modal-btn cancel" onclick="MX.closeModal()">Annuler</button>';
    document.getElementById('modal-bg').classList.add('show');
  }

  async function _validatePmpDirectMission(pmpId) {
    var raw = _pmpDocs.find(function (d) { return d.id === pmpId; });
    if (!raw || raw.status === 'terminee') return;
    var cu          = MX.state.currentUser;
    var completedBy = cu ? cu.name : (raw.takenBy || '');
    var today       = new Date().toISOString().slice(0, 10);
    var lastObs     = (raw.pmpComments && raw.pmpComments.length)
      ? raw.pmpComments[raw.pmpComments.length - 1].text
      : (raw.observations || '');
    var histEntry = {
      date: today, by: completedBy, observations: lastObs,
      completedChecklist: raw.completedChecklist || {},
    };
    var nextDue = null;
    try {
      await db.collection('pmp_interventions').doc(pmpId).update({
        status:      'terminee',
        doneDate:    today,
        doneBy:      completedBy,
        observations: lastObs,
        completedChecklist: raw.completedChecklist || {},
        interventionHistory: FV.arrayUnion(histEntry),
        updatedAt:   FV.serverTimestamp(),
      });
      if (raw.equipmentId) {
        var eqSnap = await db.collection('pmp_equipments').doc(raw.equipmentId).get();
        var eqData = eqSnap.exists ? eqSnap.data() : null;
        if (eqData) {
          var freq = eqData.frequency || 30;
          nextDue  = _addDaysMM(today, freq);
          // Phase D2-B1 : plus d'écriture de l'équipement par le navigateur
          // (refusée par les règles) — lastDone / nextDue sont posés par la
          // Cloud Function pmpOnInterventionCompleted à partir de
          // l'intervention terminée. Lecture conservée pour l'affichage.
        }
      }
      raw.status   = 'terminee';
      raw.doneDate = today;
      raw.doneBy   = completedBy;
      var toastMsg = '✅ Maintenance terminée' + (nextDue ? ' — Prochaine : ' + _fmtDate(nextDue) : ' ✓');
      MX.toast(toastMsg);
      _closePmpDetail();
    } catch (err) {
      MX.toast('Erreur validation : ' + err.message, true);
    }
  }

  // ── Signaler anomalie ──
  function _signalerAnomalie(pmpId, eqName, zone) {
    var e = MX.esc;
    document.getElementById('m-title').textContent = 'Signaler une anomalie';
    document.getElementById('m-sub').innerHTML =
      '<div style="color:var(--orange);font-weight:600;font-size:12px;margin-bottom:10px">'
      + '<i class="fas fa-triangle-exclamation"></i> ' + e(eqName) + (zone ? ' — ' + e(zone) : '') + '</div>'
      + '<input class="fi" id="anom-titre" placeholder="Titre de l\'anomalie…" style="width:100%;margin-bottom:8px;box-sizing:border-box">'
      + '<textarea id="anom-desc" class="fi" rows="3" placeholder="Description…" '
      + 'style="width:100%;resize:vertical;box-sizing:border-box;margin-bottom:8px"></textarea>'
      + '<select id="anom-pri" class="fi" style="width:100%;box-sizing:border-box">'
      + '<option value="normale">Priorité : Normale</option>'
      + '<option value="haute">Priorité : Haute</option>'
      + '<option value="critique">Priorité : Critique</option>'
      + '</select>';
    document.getElementById('m-actions').innerHTML =
      '<button class="modal-btn confirm" style="background:var(--orange);border-color:var(--orange)" onclick="MX.MM._doSignalerAnomalie(\'' + e(pmpId) + '\',\'' + e(zone) + '\',\'' + e(eqName) + '\')">'
      + '<i class="fas fa-paper-plane"></i> Envoyer</button>'
      + '<button class="modal-btn cancel" onclick="MX.closeModal()">Annuler</button>';
    document.getElementById('modal-bg').classList.add('show');
    setTimeout(function () {
      var inp = document.getElementById('anom-titre');
      if (inp) inp.focus();
    }, 60);
  }

  function _doSignalerAnomalie(pmpId, zone, eqName) {
    var titreEl = document.getElementById('anom-titre');
    var descEl  = document.getElementById('anom-desc');
    var priEl   = document.getElementById('anom-pri');
    var titre   = titreEl ? titreEl.value.trim() : '';
    var desc    = descEl  ? descEl.value.trim()  : '';
    var pri     = priEl   ? priEl.value          : 'normale';
    if (!titre) { MX.toast('Veuillez saisir un titre', true); return; }
    var cu = MX.state.currentUser;
    MX.closeModal();
    db.collection('interventions').add({
      text:         titre,
      description:  desc,
      priority:     pri,
      zone:         zone,
      assignedTo:   cu ? [cu.name] : [],
      status:       'ouverte',
      source:       'pmp_anomalie',
      sourcePmpId:  pmpId,
      sourceEqName: eqName,
      createdBy:    cu ? cu.name : '?',
      createdAt:    FV.serverTimestamp(),
      // Sécurisation phase C (C1) : signalement d'un technicien — à valider
      // par un responsable avant d'être pris en compte dans le RVI.
      techReport:       true,
      validationStatus: 'en_attente',
    }).then(function () {
      MX.toast('Anomalie signalée — intervention créée ✓');
      var logEntry = { text: 'Anomalie signalée : ' + titre, by: cu ? cu.name : '?', ts: Date.now(), isSystemLog: true };
      db.collection('pmp_interventions').doc(pmpId).update({ pmpComments: FV.arrayUnion(logEntry) })
        .catch(function (err) { console.warn('[MM] signalerAnomalie log:', err.message); });
      var listEl = document.getElementById('pmpd-journal-' + pmpId);
      if (listEl) {
        var e2 = MX.esc;
        var initials = _avatarInitials(logEntry.by);
        var color    = _avatarColor(logEntry.by);
        var d2       = new Date(logEntry.ts);
        listEl.insertAdjacentHTML('beforeend',
          '<div class="pmp-journal-entry">'
          + '<div class="pmp-journal-avatar" style="background:' + color + '">' + initials + '</div>'
          + '<div class="pmp-journal-content">'
          + '<div class="pmp-journal-meta"><span class="pmp-journal-author">' + e2(logEntry.by) + '</span>'
          + '<span class="pmp-journal-date">' + d2.toLocaleDateString('fr-FR') + ' · ' + d2.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) + '</span></div>'
          + '<div class="pmp-journal-text">' + e2(logEntry.text) + '</div>'
          + '</div></div>');
      }
    }).catch(function (err) { MX.toast('Erreur: ' + err.message, true); });
  }

  // ══════════════════════════════════════════════
  // SESSION TEARDOWN
  // ══════════════════════════════════════════════

  function _destroy() {
    if (_missionsUnsub)    { _missionsUnsub();    _missionsUnsub    = null; }
    if (_pmpMissionsUnsub) { _pmpMissionsUnsub(); _pmpMissionsUnsub = null; }
    if (_orgTasksUnsub)    { _orgTasksUnsub();    _orgTasksUnsub    = null; }
    if (_orgListUnsub)     { _orgListUnsub();     _orgListUnsub     = null; }
    if (_intUnsub)         { _intUnsub();          _intUnsub         = null; }
    if (_pmpUnsub)         { _pmpUnsub();          _pmpUnsub         = null; }
    if (_timerInterval)    { clearInterval(_timerInterval); _timerInterval = null; }
    _stopPmpDetailTimer();
    _missionsLoaded = false;
    _allMissions = []; _assignedMissions = []; _unassignedPmpMissions = [];
    _orgTasks = []; _orgByName = []; _orgByList = []; _intDocs = []; _pmpDocs = [];
    _timerState = null; _expandedCardId = null; _toutCardMap = {};
    _selectedCardId = null;
    _mmView = 'mine'; _supDay = null; _supTech = null; _supTechNames = [];
    _ready = false; _readyCbs = [];
    _got1 = _got2 = _gotOrg = _gotOrgList = _gotInt = _gotPmp = false;
    try { document.body.classList.remove('mm-cp-sheet-open'); } catch (e) {}
  }

  // ══════════════════════════════════════════════
  // SUPERVISION ÉQUIPE (responsables) — VUE STRICTEMENT EN LECTURE SEULE
  // Accès : MX.Auth.canSeeAll() (Admin OU currentUser.role === 'responsable'),
  // exactement le critère déjà utilisé partout dans l'app — aucun rôle n'est
  // modifié ni déduit. Un technicien ne voit JAMAIS le sélecteur, et même
  // un appel manuel à setView('team') retombe sur sa vue personnelle
  // (voir _renderPage).
  // Données : uniquement MX.getEffectiveDaySchedule()/myInstancesFromSchedule()
  // — la MÊME lecture que la checklist technicien (week_slots de la semaine
  // en cours via le listener global d'app.js, repli legacy pour un jour non
  // préparé). Aucune nouvelle requête, aucune collection, aucune écriture :
  // aucun élément de cette vue n'appelle MX.DB, et aucune case n'y est
  // cliquable. Le temps réel vient des listeners existants (week_slots,
  // checks, tasks) qui rappellent déjà MesMissions.render().
  // ══════════════════════════════════════════════

  var SV_STATUS = {
    done:     { l: 'Terminé',        ico: 'fa-circle-check' },
    progress: { l: 'En cours',       ico: 'fa-circle-half-stroke' },
    todo:     { l: 'Non commencé',   ico: 'fa-circle' },
    empty:    { l: 'Aucune mission', ico: 'fa-minus' },
  };
  var SV_HEX_RE = /^#[0-9A-Fa-f]{6}$/;
  var _supTechNames = []; // index -> nom, pour les onclick (jamais de nom brut dans un attribut)

  function _isSupervisor() {
    return !!(MX.state.currentUser && MX.Auth && typeof MX.Auth.canSeeAll === 'function' && MX.Auth.canSeeAll());
  }

  // Point d'entrée unique du rendu de la page (render + _rerenderIfActive).
  // Technicien : renvoie EXACTEMENT _renderTech(), comme avant.
  function _renderPage() {
    if (!_isSupervisor()) return _renderTech();
    return _renderViewSwitch() + (_mmView === 'team' ? _renderSupervision() : _renderTech());
  }

  function _renderViewSwitch() {
    var mine = _mmView !== 'team';
    return '<div class="mm-sv-switch" role="tablist" aria-label="Vue Missions">'
      + '<button type="button" role="tab" aria-selected="' + mine + '" class="mm-sv-switch-btn' + (mine ? ' is-active' : '') + '" onclick="MX.MM.setView(\'mine\')"><i class="fas fa-user"></i> Mes missions</button>'
      + '<button type="button" role="tab" aria-selected="' + !mine + '" class="mm-sv-switch-btn' + (!mine ? ' is-active' : '') + '" onclick="MX.MM.setView(\'team\')"><i class="fas fa-users"></i> Supervision équipe</button>'
      // RVI Techniciens (tableau de bord mensuel, lecture seule) : page dédiée,
      // même accès que cette vue (responsables), visible dans Supervision équipe.
      + (!mine && MX.Pages && MX.Pages.Rvi ? '<button type="button" class="mm-sv-switch-btn mm-sv-switch-rvi" onclick="MX.showPage(\'rvi\')"><i class="fas fa-award"></i> RVI Techniciens</button>' : '')
      + '</div>';
  }

  function _supStatus(done, total) {
    if (!total) return 'empty';
    if (done >= total) return 'done';
    if (done > 0) return 'progress';
    return 'todo';
  }
  function _supPct(done, total) { return total ? Math.round(done / total * 100) : 0; }

  // Modèle de la semaine en cours, calculé à chaque rendu à partir de l'état
  // déjà synchronisé (aucune mise en cache : le temps réel reste exact).
  //
  // Trois catégories, jamais mélangées :
  //  1. Missions PRÉPARÉES : jour programmé dans Gestion semaine tech
  //     (week_slots) — comptées ; une instance sans titulaire est un
  //     « créneau non attribué » réel.
  //  2. Ancien système AVEC titulaire (config/assignments, revendication du
  //     jour, tâche affectée individuellement) — comptées, signalées
  //     « Ancien système » : ce sont les tâches que le technicien voit.
  //  3. Ancien système SANS titulaire : tâches par défaut / récurrentes d'un
  //     jour non préparé — JAMAIS comptées comme missions ni comme créneaux
  //     non attribués, affichées à part (« Planning non préparé »). Étiquette
  //     « Tâches par défaut » si les textes sont ceux générés par l'app
  //     (MX.DEFT), sinon « Ancien système ». Aucune donnée n'est modifiée.
  function _supIsDefaultSet(slotId, tasks) {
    var def = (MX.DEFT || {})[slotId];
    if (!def || !tasks.length) return false;
    return tasks.every(function (t) { return def.indexOf(t.text) !== -1; });
  }

  function _supBuildModel() {
    var weekKey = MX.weekKeyOf(new Date());
    var todayId = MX.todayId();
    var users = (MX.state.users || []).filter(function (u) { return u && u.name && !u.hidden && u.role !== 'admin'; });
    var userByName = {};
    users.forEach(function (u) { userByName[u.name] = u; });

    var techs = {};
    function techOf(name) {
      if (!techs[name]) techs[name] = { name: name, user: userByName[name] || null, days: {} };
      return techs[name];
    }
    // Les techniciens apparaissent toujours, même sans créneau ; les
    // responsables uniquement s'ils ont des missions (voir le rendu).
    users.forEach(function (u) { if (u.role !== 'responsable') techOf(u.name); });

    var days = MX.DAYS.map(function (d) {
      var sched = MX.getEffectiveDaySchedule(d.id) || { source: 'none', instances: [] };
      var insts = sched.instances || [];
      var prepared = sched.source === 'week_slots';
      var names = {};
      insts.forEach(function (i) {
        if (i.userName) names[i.userName] = true;
        (i.tasks || []).forEach(function (t) { if (t.assignedTo) names[t.assignedTo] = true; });
      });
      Object.keys(names).forEach(function (n) {
        var mine = MX.myInstancesFromSchedule(sched, n);
        if (mine.length) techOf(n).days[d.id] = mine.map(function (i) { return prepared ? i : Object.assign({}, i, { legacy: true }); });
      });
      var total = 0, done = 0, unassigned = [], defaults = [], defaultTasks = 0;
      insts.forEach(function (i) {
        var tasks = i.tasks || [];
        if (prepared) {
          total += i.total || 0; done += i.done || 0;
          if (!i.userName) unassigned.push(i);
          return;
        }
        var owned = tasks.filter(function (t) { return i.userName || t.assignedTo; });
        total += owned.length;
        done += owned.filter(function (t) { return t.done; }).length;
        var free = i.userName ? [] : tasks.filter(function (t) { return !t.assignedTo; });
        if (free.length) {
          defaultTasks += free.length;
          defaults.push(Object.assign({}, i, { tasks: free, total: free.length, isDefault: _supIsDefaultSet(i.id, free) }));
        }
      });
      return {
        id: d.id, l: d.l, s: d.s, we: !!d.we, isToday: d.id === todayId,
        dateStr: sched.dateStr || MX.dateForWeekDay(weekKey, d.id),
        source: sched.source, prepared: prepared, hasPlan: prepared || total > 0,
        total: total, done: done, unassigned: unassigned, defaults: defaults, defaultTasks: defaultTasks,
      };
    });

    var list = Object.keys(techs).map(function (k) { return techs[k]; });
    return { weekKey: weekKey, todayId: todayId, days: days, techs: list };
  }

  function _supTechTotals(tech, dayIds) {
    var total = 0, done = 0, slots = 0;
    dayIds.forEach(function (id) {
      (tech.days[id] || []).forEach(function (i) { total += i.total || 0; done += i.done || 0; slots++; });
    });
    return { total: total, done: done, todo: total - done, slots: slots, pct: _supPct(done, total), status: _supStatus(done, total) };
  }

  function _supFmtDate(dateStr, withYear) {
    if (!dateStr) return '';
    var p = String(dateStr).split('-');
    var MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
    var m = parseInt(p[1], 10) - 1;
    return parseInt(p[2], 10) + ' ' + (MOIS[m] || '') + (withYear ? ' ' + p[0] : '');
  }

  function _supAvatar(name, user, size) {
    var e = MX.esc;
    var c = MX.userColors ? MX.userColors(name) : { bg: 'var(--bg4)', fg: 'var(--text1)' };
    var bg = (user && user.color && SV_HEX_RE.test(user.color)) ? user.color : c.bg;
    var fg = (user && user.color && SV_HEX_RE.test(user.color) && MX._contrastColor) ? MX._contrastColor(user.color) : c.fg;
    return '<span class="mm-sv-av' + (size === 'lg' ? ' mm-sv-av--lg' : '') + '" style="background:' + e(bg) + ';color:' + e(fg) + '">'
      + e(String(name || '?').substring(0, 2).toUpperCase()) + '</span>';
  }

  function _supPill(status) {
    var s = SV_STATUS[status] || SV_STATUS.empty;
    return '<span class="mm-sv-pill is-' + status + '"><i class="' + (status === 'todo' ? 'far' : 'fas') + ' ' + s.ico + '"></i> ' + s.l + '</span>';
  }

  function _supBar(pct, status) {
    return '<div class="mm-sv-bar"><div class="mm-sv-bar-fill is-' + status + '" style="width:' + pct + '%"></div></div>';
  }

  function _supSlotHours(i) {
    if (!i.start && !i.end) return '';
    return (i.start || '?') + ' – ' + (i.end || '?');
  }

  function _supSlotChip(i) {
    var e = MX.esc;
    var col = SV_HEX_RE.test(i.color || '') ? i.color : '#6B7280';
    var st = _supStatus(i.done || 0, i.total || 0);
    return '<span class="mm-sv-chip is-' + st + (i.legacy ? ' is-legacy' : '') + '" style="--sv-col:' + col + '"' + (i.legacy ? ' title="Ancien système (planning non préparé)"' : '') + '>'
      + (i.icon ? '<span class="mm-sv-chip-ico">' + e(i.icon) + '</span>' : '')
      + e(i.name || 'Créneau')
      + '<span class="mm-sv-chip-ct">' + (i.done || 0) + '/' + (i.total || 0) + '</span>'
      + '</span>';
  }

  function _renderSupervision() {
    var e = MX.esc;
    var model = _supBuildModel();
    var isWeek = _supDay === 'week';
    var dayId = isWeek ? null : (MX.DAYS.some(function (d) { return d.id === _supDay; }) ? _supDay : model.todayId);
    var scopeIds = isWeek ? model.days.map(function (d) { return d.id; }) : [dayId];
    var dayById = {};
    model.days.forEach(function (d) { dayById[d.id] = d; });

    // Techniciens triés : avec missions d'abord (non terminés en tête),
    // puis par nom ; responsables sans mission dans la période masqués.
    var rank = { progress: 0, todo: 1, done: 2, empty: 3 };
    var rows = model.techs.map(function (t) { return { t: t, tot: _supTechTotals(t, scopeIds) }; })
      .filter(function (r) { return r.tot.total > 0 || r.tot.slots > 0 || !(r.t.user && r.t.user.role === 'responsable'); })
      .sort(function (a, b) {
        var d = rank[a.tot.status] - rank[b.tot.status];
        return d !== 0 ? d : a.t.name.localeCompare(b.t.name, 'fr');
      });
    _supTechNames = rows.map(function (r) { return r.t.name; });
    if (_supTech && _supTechNames.indexOf(_supTech) === -1) _supTech = null;

    var tTotal = 0, tDone = 0, unas = [], defs = [], defTasks = 0, unprepDays = 0;
    scopeIds.forEach(function (id) {
      var d = dayById[id];
      tTotal += d.total; tDone += d.done;
      d.unassigned.forEach(function (i) { unas.push({ day: d, inst: i }); });
      d.defaults.forEach(function (i) { defs.push({ day: d, inst: i }); });
      defTasks += d.defaultTasks;
      if (!d.prepared) unprepDays++;
    });
    var tPct = _supPct(tDone, tTotal), tStatus = _supStatus(tDone, tTotal);
    var active = rows.filter(function (r) { return r.tot.total > 0; }).length;

    var h = '<div class="mm-sv-wrap" data-sv-scope="' + (isWeek ? 'week' : e(dayId)) + '">';

    // ── En-tête ──
    h += '<div class="mm-sv-hd">'
      + '<div class="mm-sv-hd-txt">'
      + '<div class="mm-sv-ttl"><i class="fas fa-users"></i> Supervision équipe</div>'
      + '<div class="mm-sv-sub">' + e(MX.weekLabelOf ? MX.weekLabelOf(model.weekKey) : model.weekKey)
      + ' · <span class="mm-sv-live"><span class="mm-sv-live-dot"></span>Temps réel</span></div>'
      + '</div>'
      + '<span class="mm-sv-ro" title="Consultation uniquement : les missions se cochent par le technicien"><i class="fas fa-eye"></i> Lecture seule</span>'
      + '</div>';

    // ── Navigation par jour ──
    h += '<div class="mm-sv-days" role="tablist" aria-label="Jour">';
    h += '<button type="button" class="mm-sv-day mm-sv-day--week' + (isWeek ? ' is-active' : '') + '" onclick="MX.MM._supSetDay(\'week\')">'
      + '<span class="mm-sv-day-l">Semaine</span><span class="mm-sv-day-n"><i class="fas fa-calendar-week"></i></span>'
      + '<span class="mm-sv-day-pct">' + _supPct(model.days.reduce(function (a, d) { return a + d.done; }, 0), model.days.reduce(function (a, d) { return a + d.total; }, 0)) + '%</span></button>';
    model.days.forEach(function (d) {
      var st = d.hasPlan ? _supStatus(d.done, d.total) : 'empty';
      h += '<button type="button" class="mm-sv-day is-' + st + (d.id === dayId ? ' is-active' : '') + (d.we ? ' is-we' : '') + (d.isToday ? ' is-today' : '') + (d.prepared ? '' : ' is-unprep') + '"'
        + ' data-day="' + d.id + '" onclick="MX.MM._supSetDay(\'' + d.id + '\')" title="' + e(d.l + ' ' + _supFmtDate(d.dateStr) + (d.prepared ? '' : ' · Planning non préparé')) + '">'
        + '<span class="mm-sv-day-l">' + e(d.s) + '</span>'
        + '<span class="mm-sv-day-n">' + e(String(parseInt(String(d.dateStr).split('-')[2], 10) || '')) + '</span>'
        + '<span class="mm-sv-day-pct">' + (d.hasPlan ? _supPct(d.done, d.total) + '%' : '<span class="mm-sv-day-np">Non prép.</span>') + '</span>'
        + '</button>';
    });
    h += '</div>';

    // ── Indicateurs de l'équipe ──
    var scopeLbl = isWeek ? 'de la semaine' : (dayById[dayId].isToday ? 'du jour' : 'du ' + dayById[dayId].l.toLowerCase());
    h += '<div class="mm-sv-overview">'
      + '<div class="mm-sv-ov-main">'
      + '<div class="mm-sv-ov-hd"><span>Avancement ' + e(scopeLbl) + '</span><strong class="is-' + tStatus + '">' + tPct + '%</strong></div>'
      + _supBar(tPct, tStatus)
      + '</div>'
      + '<div class="mm-sv-kpis">'
      + '<div class="mm-sv-kpi is-done"><strong>' + tDone + '</strong><span>Terminées</span></div>'
      + '<div class="mm-sv-kpi is-todo"><strong>' + (tTotal - tDone) + '</strong><span>Restantes</span></div>'
      + '<div class="mm-sv-kpi"><strong>' + active + '</strong><span>Techniciens</span></div>'
      + '<div class="mm-sv-kpi' + (unas.length ? ' is-warn' : '') + '"><strong>' + unas.length + '</strong><span>Non attribués</span></div>'
      + '</div>'
      + (isWeek && unprepDays
        ? '<div class="mm-sv-ov-foot"><i class="fas fa-calendar-xmark"></i> ' + unprepDays + ' jour' + (unprepDays > 1 ? 's' : '') + ' sans planning préparé'
          + (defTasks ? ' · ' + defTasks + ' tâche' + (defTasks > 1 ? 's' : '') + ' par défaut non comptée' + (defTasks > 1 ? 's' : '') : '') + '</div>'
        : '')
      + '</div>';

    if (!isWeek) {
      var dd = dayById[dayId];
      var ddLbl = e(dd.l.toLowerCase()) + ' ' + e(_supFmtDate(dd.dateStr));
      if (!dd.prepared) {
        h += '<div class="mm-sv-note is-unprep"><i class="fas fa-calendar-xmark"></i><div>'
          + '<b>Planning non préparé</b> pour ' + ddLbl + ' dans Gestion semaine tech'
          + (dd.source === 'legacy' && (dd.total || dd.defaultTasks) ? ' (ancien système de créneaux)' : '') + '.'
          + (dd.defaultTasks ? '<span class="mm-sv-note-sub">' + dd.defaultTasks + ' tâche' + (dd.defaultTasks > 1 ? 's' : '') + ' par défaut sans titulaire, non comptée' + (dd.defaultTasks > 1 ? 's' : '') + ' comme missions.</span>' : '')
          + (dd.total ? '<span class="mm-sv-note-sub">Les créneaux attribués dans l\'ancien système restent comptés.</span>' : '')
          + '</div></div>';
      }
    }

    // ── Équipe + détail ──
    h += '<div class="mm-sv-layout' + (_supTech ? ' has-sel' : '') + '">';
    h += '<section class="mm-sv-team" aria-label="Équipe">';
    h += '<div class="mm-sv-sec-ttl"><i class="fas fa-user-gear"></i> Équipe <span class="mm-sv-ct">' + rows.length + '</span></div>';
    if (!rows.length) h += '<div class="mm-sv-empty">Aucun technicien.</div>';
    rows.forEach(function (r, idx) {
      var t = r.t, tot = r.tot;
      h += '<button type="button" class="mm-sv-tech is-' + tot.status + (_supTech === t.name ? ' is-sel' : '') + '" data-tech="' + e(t.name) + '" onclick="MX.MM._supSelectTech(' + idx + ')">'
        + '<div class="mm-sv-tech-top">'
        + _supAvatar(t.name, t.user)
        + '<div class="mm-sv-tech-id"><div class="mm-sv-tech-name">' + e(t.name) + '</div>'
        + '<div class="mm-sv-tech-meta">' + (tot.total
          ? '<b>' + tot.done + '</b>/' + tot.total + ' terminée' + (tot.done > 1 ? 's' : '') + ' · <b>' + tot.todo + '</b> restante' + (tot.todo > 1 ? 's' : '')
          : (isWeek ? 'Aucun créneau cette semaine' : 'Aucun créneau ce jour')) + '</div></div>'
        + '<div class="mm-sv-tech-pct is-' + tot.status + '">' + (tot.total ? tot.pct + '%' : '—') + '</div>'
        + '</div>';
      if (tot.total) h += _supBar(tot.pct, tot.status);
      if (isWeek) {
        h += '<div class="mm-sv-week">';
        model.days.forEach(function (d) {
          var dt = _supTechTotals(t, [d.id]);
          h += '<span class="mm-sv-wd is-' + dt.status + (d.we ? ' is-we' : '') + '" title="' + e(d.l + (dt.total ? ' : ' + dt.done + '/' + dt.total : ' : aucun créneau')) + '">' + e(d.s.charAt(0)) + '</span>';
        });
        h += '</div>';
      } else if ((t.days[dayId] || []).length) {
        h += '<div class="mm-sv-chips">' + (t.days[dayId] || []).map(_supSlotChip).join('') + '</div>';
      }
      h += '</button>';
    });

    // ── Créneaux non attribués ──
    h += '<div class="mm-sv-sec-ttl mm-sv-sec-ttl--unas"><i class="fas fa-user-slash"></i> Créneaux non attribués <span class="mm-sv-ct' + (unas.length ? ' is-warn' : '') + '">' + unas.length + '</span></div>';
    if (!unas.length) {
      h += '<div class="mm-sv-empty">' + (!isWeek && !dayById[dayId].prepared ? 'Aucun créneau préparé ce jour.' : 'Tous les créneaux préparés sont attribués.') + '</div>';
    } else {
      h += '<div class="mm-sv-unas">';
      unas.forEach(function (u) {
        var i = u.inst, col = SV_HEX_RE.test(i.color || '') ? i.color : '#6B7280';
        h += '<div class="mm-sv-unas-row" style="--sv-col:' + col + '">'
          + (isWeek ? '<span class="mm-sv-unas-day' + (u.day.we ? ' is-we' : '') + '">' + e(u.day.s) + '</span>' : '')
          + '<span class="mm-sv-unas-name">' + (i.icon ? e(i.icon) + ' ' : '') + e(i.name || 'Créneau') + '</span>'
          + '<span class="mm-sv-unas-h">' + e(_supSlotHours(i)) + '</span>'
          + '<span class="mm-sv-unas-ct">' + (i.total || 0) + ' mission' + ((i.total || 0) > 1 ? 's' : '') + '</span>'
          + '</div>';
      });
      h += '</div>';
    }

    // ── Planning non préparé : tâches par défaut / ancien système sans titulaire ──
    // Présentées à part, repliées, jamais comme des missions attribuées.
    if (defs.length) {
      h += '<details class="mm-sv-defs">'
        + '<summary class="mm-sv-defs-sum"><i class="fas fa-calendar-xmark"></i><span class="mm-sv-defs-ttl">Planning non préparé</span>'
        + '<span class="mm-sv-defs-ct">' + defTasks + ' tâche' + (defTasks > 1 ? 's' : '') + ' non comptée' + (defTasks > 1 ? 's' : '') + '</span><i class="fas fa-chevron-down mm-sv-defs-chev"></i></summary>'
        + '<div class="mm-sv-defs-help">Jours non préparés dans Gestion semaine tech : ces tâches de l\'ancien système n\'ont aucun titulaire. Elles ne sont ni des missions planifiées ni des créneaux à attribuer.</div>'
        + '<div class="mm-sv-defs-list">';
      defs.forEach(function (u) {
        var i = u.inst;
        h += '<div class="mm-sv-defs-row">'
          + (isWeek ? '<span class="mm-sv-unas-day' + (u.day.we ? ' is-we' : '') + '">' + e(u.day.s) + '</span>' : '')
          + '<span class="mm-sv-defs-name">' + (i.icon ? e(i.icon) + ' ' : '') + e(i.name || 'Créneau') + '</span>'
          + '<span class="mm-sv-defs-tag' + (i.isDefault ? '' : ' is-legacy') + '">' + (i.isDefault ? 'Tâches par défaut' : 'Ancien système') + '</span>'
          + '<span class="mm-sv-unas-ct">' + i.total + ' tâche' + (i.total > 1 ? 's' : '') + '</span>'
          + '</div>';
      });
      h += '</div></details>';
    }
    h += '</section>';

    h += '<section class="mm-sv-detail" aria-label="Détail technicien">';
    if (_supTech) {
      var sel = rows.filter(function (r) { return r.t.name === _supTech; })[0];
      h += _renderSupDetail(sel.t, sel.tot, model, scopeIds, isWeek);
    } else {
      h += '<div class="mm-sv-placeholder"><i class="fas fa-hand-pointer"></i><span>Sélectionnez un technicien pour voir le détail de sa checklist.</span></div>';
    }
    h += '</section>';
    h += '</div>'; // mm-sv-layout
    h += '</div>'; // mm-sv-wrap
    return h;
  }

  function _renderSupDetail(tech, tot, model, scopeIds, isWeek) {
    var e = MX.esc;
    var h = '<div class="mm-sv-dt" data-tech="' + e(tech.name) + '">';
    h += '<div class="mm-sv-dt-hd">'
      + '<button type="button" class="mm-sv-back" onclick="MX.MM._supSelectTech(-1)" aria-label="Retour à l\'équipe"><i class="fas fa-arrow-left"></i><span>Équipe</span></button>'
      + _supAvatar(tech.name, tech.user, 'lg')
      + '<div class="mm-sv-dt-id"><div class="mm-sv-dt-name">' + e(tech.name) + '</div>' + _supPill(tot.status) + '</div>'
      + '<div class="mm-sv-dt-pct is-' + tot.status + '">' + (tot.total ? tot.pct + '%' : '—') + '</div>'
      + '</div>';
    h += '<div class="mm-sv-dt-sum"><span><b>' + tot.done + '</b> terminée' + (tot.done > 1 ? 's' : '') + '</span><span><b>' + tot.todo + '</b> restante' + (tot.todo > 1 ? 's' : '') + '</span><span><b>' + tot.total + '</b> au total</span></div>';
    if (tot.total) h += _supBar(tot.pct, tot.status);

    var dayById = {};
    model.days.forEach(function (d) { dayById[d.id] = d; });
    var shown = 0;
    scopeIds.forEach(function (id) {
      var d = dayById[id], insts = tech.days[id] || [];
      if (!insts.length) {
        if (isWeek) {
          h += '<div class="mm-sv-dt-day is-off"><div class="mm-sv-dt-day-hd"><span>' + e(d.l) + ' ' + e(_supFmtDate(d.dateStr)) + '</span>'
            + (d.we ? '<span class="mm-sv-we">Week-end</span>' : '') + '<span class="mm-sv-dt-day-off">Aucun créneau</span></div></div>';
        }
        return;
      }
      shown++;
      var dTot = _supTechTotals(tech, [id]);
      h += '<div class="mm-sv-dt-day">'
        + '<div class="mm-sv-dt-day-hd"><span>' + e(d.l) + ' ' + e(_supFmtDate(d.dateStr)) + '</span>'
        + (d.isToday ? '<span class="mm-sv-today">Aujourd\'hui</span>' : '')
        + (d.we ? '<span class="mm-sv-we">Week-end</span>' : '')
        + '<span class="mm-sv-dt-day-ct">' + dTot.done + '/' + dTot.total + '</span></div>';
      insts.forEach(function (i) {
        var col = SV_HEX_RE.test(i.color || '') ? i.color : '#6B7280';
        var st = _supStatus(i.done || 0, i.total || 0);
        var hrs = _supSlotHours(i);
        h += '<div class="mm-sv-slot is-' + st + '" style="--sv-col:' + col + '">'
          + '<div class="mm-sv-slot-hd">'
          + '<span class="mm-sv-slot-name">' + (i.icon ? e(i.icon) + ' ' : '') + e(i.name || 'Créneau') + '</span>'
          + (hrs ? '<span class="mm-sv-slot-h">' + e(hrs) + '</span>' : '')
          + (i.partial ? '<span class="mm-sv-slot-part" title="Tâches affectées individuellement dans ce créneau">Partiel</span>' : '')
          + (i.legacy ? '<span class="mm-sv-slot-legacy" title="Jour non préparé dans Gestion semaine tech">Ancien système</span>' : '')
          + _supPill(st)
          + '</div>'
          + _supBar(_supPct(i.done || 0, i.total || 0), st);
        if (!(i.tasks || []).length) {
          h += '<div class="mm-sv-empty">Aucune mission dans ce créneau.</div>';
        } else {
          h += '<ul class="mm-sv-tasks">';
          (i.tasks || []).forEach(function (t) {
            h += '<li class="mm-sv-task' + (t.done ? ' is-done' : '') + '">'
              + '<i class="' + (t.done ? 'fas fa-circle-check' : 'far fa-circle') + '" aria-hidden="true"></i>'
              + '<span class="mm-sv-task-txt">' + e(t.text || '') + '</span>'
              + (t.movedFrom ? '<span class="mm-sv-moved" title="Mission déplacée depuis un autre créneau"><i class="fas fa-bolt"></i> Déplacée</span>' : '')
              + '<span class="mm-sv-sr">' + (t.done ? 'Terminée' : 'À faire') + '</span>'
              + '</li>';
          });
          h += '</ul>';
        }
        h += '</div>';
      });
      h += '</div>';
    });
    if (!isWeek && !shown) h += '<div class="mm-sv-empty">Aucun créneau pour ce jour.</div>';
    h += '</div>';
    return h;
  }

  // Ruban des jours (mobile) : garde le jour sélectionné visible, y compris
  // après un rafraîchissement temps réel qui recrée le ruban.
  function _supAfterRender(el) {
    if (_mmView !== 'team' || !el || !_isSupervisor()) return;
    var strip = el.querySelector('.mm-sv-days');
    var a = strip && strip.querySelector('.mm-sv-day.is-active');
    if (!a || strip.scrollWidth <= strip.clientWidth) return;
    strip.scrollLeft = Math.max(0, a.offsetLeft - (strip.clientWidth - a.offsetWidth) / 2);
  }

  function setView(v) {
    _mmView = (v === 'team' && _isSupervisor()) ? 'team' : 'mine';
    render();
    var el = document.getElementById('main-content');
    if (el) el.scrollTop = 0;
  }
  function _supSetDay(d) {
    _supDay = d === 'week' ? 'week' : (MX.DAYS.some(function (x) { return x.id === d; }) ? d : null);
    render();
  }
  function _supSelectTech(idx) {
    var n = (typeof idx === 'number' && idx >= 0) ? _supTechNames[idx] : null;
    _supTech = n || null;
    render();
    var el = document.getElementById('main-content');
    if (el && window.matchMedia && window.matchMedia('(max-width: 900px)').matches) el.scrollTop = 0;
  }

  // ══════════════════════════════════════════════
  // PUBLIC API
  // ══════════════════════════════════════════════

  function render() {
    var el = document.getElementById('main-content');
    if (!el) return;
    // Le cockpit est une vue PERSONNELLE ("mes missions") — il s'affiche dès
    // qu'il y a un currentUser (profil PIN) à qui la résoudre, technicien
    // OU responsable : le rôle ne détermine plus l'UI, seulement les
    // permissions/actions à l'intérieur de cette UI (canSeeAll()/isAdmin()/
    // isResponsable() restent utilisés tels quels par les fonctions d'action
    // existantes). Seule une session Admin Firebase sans profil PIN
    // (currentUser absent) n'a pas d'identité personnelle à résoudre et
    // garde la vue globale existante.
    if (!MX.state.currentUser) {
      return MX.Auth.canSeeAll()
        ? (MX.Pages.Checklist.renderForRole ? MX.Pages.Checklist.renderForRole() : MX.Pages.Checklist.render(MX.todayId()))
        : MX.Pages.Checklist.render(MX.todayId());
    }
    _loadMissions();
    el.innerHTML = _renderPage();
    _supAfterRender(el);
  }

  function setFilter(f) { _curFilter = f; render(); }

  function setMmFilter(f) { _activeFilter = f; render(); }

  function toggleFilters() { _filtersOpen = !_filtersOpen; render(); }

  function _doMmSearch(q) { _searchQuery = q || ''; render(); }

  function setTab(tab) {
    _activeTab = tab;
    _activeFilter = 'all';
    _searchQuery  = '';
    _markTabSeen(tab);
    render();
  }

  function setPmpSubTab(tab) {
    _pmpSubTab = tab;
    render();
  }

  function setUpcomingRange(n) {
    _upcomingRange = n;
    render();
  }

  function toggle(dayId, slot, taskId) {
    // Gestion semaine tech : "slot" est en réalité l'id d'une instance de
    // créneau de week_slots (voir _getChecklistTasks) — la coche vit
    // directement sur la tâche de cette instance, jamais dans
    // config/checks (chaque instance a un seul technicien, pas besoin de
    // résolution de propriétaire).
    var wk = MX.state.weekSlots;
    var dayInstances = wk && wk.days && wk.days[dayId];
    var inst = dayInstances && dayInstances.filter(function (i) { return i.id === slot; })[0];
    if (inst) {
      var task = (inst.tasks || []).filter(function (t) { return t.id === taskId; })[0];
      var newDone = !(task && task.done);
      var actor = MX.state.currentUser ? MX.state.currentUser.name : 'inconnu';
      // Phase C3 : refus / conflit signalés précisément (et sur la tâche).
      MX.DB.setWeekSlotTaskDone(MX.weekKeyOf(new Date()), dayId, slot, taskId, newDone, actor)
        .catch(function (e) {
          MX.toast((e && e.mxMessage) ? ((e.code === 'ws-conflict' ? 'Conflit à résoudre : ' : 'Coche refusée : ') + e.mxMessage) : 'Erreur validation', true);
        });
      return;
    }
    MX.Pages.Checklist.toggle(dayId, slot, taskId);
  }

  function prendre(dayId, slot, taskId) {
    var cu = MX.state.currentUser;
    if (!cu) return MX.toast('Connectez-vous pour prendre une mission', true);
    MX.Pages.Checklist.assignTask(dayId, slot, taskId, cu.name);
    MX.toast('Mission prise ✓');
  }

  function photo(checkKey) {
    _pendingPhKey = checkKey;
    var inp = document.getElementById('mm-ph-in');
    if (inp) inp.click();
  }

  function _onPh(input) {
    var key = _pendingPhKey;
    if (!key || !input.files || !input.files[0]) return;
    var file = input.files[0];
    var reader = new FileReader();
    reader.onload = function (ev) {
      var img = new Image();
      img.onload = function () {
        var canvas = document.createElement('canvas');
        var maxW   = 800;
        var scale  = img.width > maxW ? maxW / img.width : 1;
        canvas.width  = Math.round(img.width  * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        var dataUrl = canvas.toDataURL('image/jpeg', 0.7);
        var cu = MX.state.currentUser;
        MX.syncStart && MX.syncStart();
        db.collection('task_photos').doc(key).set(
          { photos: FV.arrayUnion({ data: dataUrl, by: cu ? cu.name : '?', ts: FV.serverTimestamp() }) },
          { merge: true }
        ).then(function () {
          MX.syncEnd && MX.syncEnd();
          MX.toast('Photo jointe ✓');
        }).catch(function (err) {
          MX.syncFail && MX.syncFail();
          MX.toast('Erreur photo: ' + err.message, true);
        });
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
    input.value = '';
  }

  function signal(checkKey) {
    var parts  = checkKey.split('_');
    var dayId  = parts[0];
    var slot   = parts[1];
    var taskId = parts.slice(2).join('_');
    var tasks  = MX.state.tasks[dayId + '_' + slot] || [];
    var task   = tasks.find(function (t) { return t.id === taskId; });
    var text   = task ? task.text : 'Mission';
    _pendingSignal = { dayId: dayId, slot: slot, taskId: taskId, taskText: text };
    document.getElementById('m-title').textContent = 'Signaler un problème';
    document.getElementById('m-sub').innerHTML
      = '<div style="font-size:12px;color:var(--orange);font-weight:600;margin-bottom:10px">'
      + '<i class="fas fa-triangle-exclamation"></i> ' + MX.esc(text)
      + '</div>'
      + '<textarea id="mm-sig-ta" placeholder="Décrivez le problème rencontré…" '
      + 'style="width:100%;min-height:80px;padding:9px;border:1px solid var(--border2);border-radius:8px;'
      + 'background:var(--bg3);color:var(--text);font-family:var(--ffs);font-size:13px;resize:vertical;box-sizing:border-box"></textarea>';
    document.getElementById('m-actions').innerHTML
      = '<button class="modal-btn confirm" style="background:var(--orange);border-color:var(--orange)" onclick="MX.MM._doSignal()">'
      + '<i class="fas fa-paper-plane"></i> Envoyer</button>'
      + '<button class="modal-btn cancel" onclick="MX.closeModal()">Annuler</button>';
    document.getElementById('modal-bg').classList.add('show');
    setTimeout(function () { var ta = document.getElementById('mm-sig-ta'); if (ta) ta.focus(); }, 60);
  }

  function _doSignal() {
    if (!_pendingSignal) return;
    var ta  = document.getElementById('mm-sig-ta');
    var msg = ta ? ta.value.trim() : '';
    if (!msg) { MX.toast('Veuillez décrire le problème', true); return; }
    var s = _pendingSignal;
    _pendingSignal = null;
    MX.closeModal();
    MX.syncStart && MX.syncStart();
    db.collection('logs').add({
      workerName: MX.state.currentUser ? MX.state.currentUser.name : '?',
      action: 'report', taskText: s.taskText, issue: msg,
      dayId: s.dayId, slot: s.slot, taskId: s.taskId,
      ts: FV.serverTimestamp()
    }).then(function () {
      MX.syncEnd && MX.syncEnd();
      MX.toast('Signalement envoyé ✓');
    }).catch(function (err) {
      MX.syncFail && MX.syncFail();
      MX.toast('Erreur: ' + err.message, true);
    });
  }

  // ── iOS swipe-back + Android back button ──
  window.addEventListener('popstate', function () {
    if (window.MX && window.MX.isPmpPanelOpen) {
      _pmpHistPushed = false;
      _doClosePmpDetail();
    }
  });

  window.MX = window.MX || {};
  window.MX.isPmpPanelOpen    = false;
  window.MX.currentPmpMission = null;
  window.MX.Pages = window.MX.Pages || {};
  window.MX.Pages.MesMissions = {
    render: render, setFilter: setFilter, setTab: setTab,
    setPmpSubTab: setPmpSubTab, setUpcomingRange: setUpcomingRange,
    setMmFilter: setMmFilter, _doMmSearch: _doMmSearch, toggleFilters: toggleFilters,
    toggle: toggle, prendre: prendre,
    photo: photo, _onPh: _onPh, signal: signal, _doSignal: _doSignal,
    _acceptMission: _acceptMission,
    _openPmpDetail: _openPmpDetail, _closePmpDetail: _closePmpDetail,
    _openInterventionDetail: _openInterventionDetail, _closeInterventionDetail: _closeInterventionDetail,
    _triggerPmpPhoto: _triggerPmpPhoto, _onPmpPh: _onPmpPh, _viewPhoto: _viewPhoto,
    _toggleCheck: _toggleCheck,
    _takePmpMission: _takePmpMission,
    _releasePmpMission: _releasePmpMission,
    _doReleasePmp: _doReleasePmp, _confirmTerminePmp: _confirmTerminePmp,
    _addPmpComment: _addPmpComment, _addIntComment: _addIntComment,
    _addPmpPart: _addPmpPart, _addIntPart: _addIntPart,
    _validatePmpMission: _validatePmpMission, _validateIntMission: _validateIntMission,
    getMissionStatus: getMissionStatus,
    // TOUT workspace
    _toggleCard: _toggleCard,
    _startTimer: _startTimer, _pauseTimer: _pauseTimer,
    _quickValidate: _quickValidate,
    _quickPhoto: _quickPhoto, _onToutPh: _onToutPh,
    _quickComment: _quickComment, _doQuickComment: _doQuickComment,
    _quickSignal: _quickSignal, _selectSigCat: _selectSigCat, _doQuickSignal: _doQuickSignal,
    _quickPostpone: _quickPostpone, _doPostpone: _doPostpone,
    _openModuleForCard: _openModuleForCard,
    // PMP direct (pmp_interventions)
    _openPmpDirectDetail: _openPmpDirectDetail,
    _takePmpDirectMission: _takePmpDirectMission,
    _releasePmpDirectMission: _releasePmpDirectMission, _doReleasePmpDirect: _doReleasePmpDirect,
    _confirmTerminePmpDirect: _confirmTerminePmpDirect, _validatePmpDirectMission: _validatePmpDirectMission,
    _toggleCheckDirect: _toggleCheckDirect,
    _addPmpDirectComment: _addPmpDirectComment,
    _triggerPmpDirectPhoto: _triggerPmpDirectPhoto, _onPmpDirectPh: _onPmpDirectPh,
    _signalerAnomalie: _signalerAnomalie, _doSignalerAnomalie: _doSignalerAnomalie,
    _destroy: _destroy,
    // Cockpit (refonte UX)
    _cpSetFilter: _cpSetFilter, _cpSelectCard: _cpSelectCard,
    _cpCloseSheet: _cpCloseSheet, _cpGoToSlot: _cpGoToSlot,
    // Supervision équipe (lecture seule)
    setView: setView, _supSetDay: _supSetDay, _supSelectTech: _supSelectTech,
    // Préchauffage (perf V1) — même principe que MX.Pages.Int/Conso/PMP.
    // Déclenche _loadMissions() (déjà gardée par _missionsLoaded, donc
    // jamais un second jeu de listeners) et prévient l'appelant une fois
    // les 5 sources chargées.
    ensureLoaded: function (cb) {
      _loadMissions();
      if (_ready) { if (cb) cb(); return; }
      if (!MX.state.currentUser) { if (cb) cb(); return; } // rien à précharger sans profil PIN
      if (cb) _readyCbs.push(cb);
    },
    isReady: function () { return _ready; },
  };
  window.MX.MM = window.MX.Pages.MesMissions;
})();
