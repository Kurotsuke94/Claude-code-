(function () {
  'use strict';
  const FV = firebase.firestore.FieldValue;

  // ── SLOT INFO ──
  const SLOT_INFO = {
    matin:   { l: 'Matin',   icon: 'fa-sun',       color: '#F59E0B', bg: 'rgba(245,158,11,.10)', time: '06h – 14h' },
    journee: { l: 'Journée', icon: 'fa-cloud-sun',  color: '#3B82F6', bg: 'rgba(59,130,246,.10)', time: '09h – 17h' },
    soir:    { l: 'Soir',    icon: 'fa-moon',       color: '#8B5CF6', bg: 'rgba(139,92,246,.10)', time: '14h – 22h' },
  };

  // ── ITEM TYPES ──
  const ITEM_TYPES = {
    tache:        { l:'Tâche',        icon:'fa-check-circle',        color:'#6B7280', bg:'rgba(107,114,128,.13)' },
    mission:      { l:'Mission',       icon:'fa-briefcase',           color:'#3B82F6', bg:'rgba(59,130,246,.13)'  },
    pmp:          { l:'PMP',          icon:'fa-screwdriver-wrench',   color:'#8B5CF6', bg:'rgba(139,92,246,.13)'  },
    intervention: { l:'Intervention', icon:'fa-triangle-exclamation', color:'#EF4444', bg:'rgba(239,68,68,.13)'   },
    note:         { l:'Note',         icon:'fa-note-sticky',          color:'#F59E0B', bg:'rgba(245,158,11,.13)'  },
    reunion:      { l:'Réunion',      icon:'fa-users',                color:'#06B6D4', bg:'rgba(6,182,212,.13)'   },
    livraison:    { l:'Livraison',    icon:'fa-box-open',             color:'#10B981', bg:'rgba(16,185,129,.13)'  },
    controle:     { l:'Contrôle',     icon:'fa-clipboard-check',      color:'#EC4899', bg:'rgba(236,72,153,.13)'  },
  };

  // ── DEFAULT ORG TASKS ──
  const DEFAULT_ORG_TASKS = [
    { title: 'Contrôle carnets sécurité',          category: 'sécurité',      description: '', type: 'hebdomadaire' },
    { title: 'Vérification registre piscine',       category: 'réglementaire', description: '', type: 'hebdomadaire' },
    { title: 'Contrôle stock EPI',                  category: 'stock',         description: '', type: 'hebdomadaire' },
    { title: 'Contrôle affichages réglementaires',  category: 'réglementaire', description: '', type: 'hebdomadaire' },
    { title: 'Vérification contrats prestataires',  category: 'administratif', description: '', type: 'hebdomadaire' },
    { title: 'Contrôle chambres PMR',               category: 'hébergement',   description: '', type: 'hebdomadaire' },
  ];

  // ── STATE ──
  let _tasks      = [];
  let _unsub      = null;
  let _unsubCfg   = null;
  let _weekKey    = null;
  let _inHistory  = false;
  let _tab        = 'planning'; // 'planning' | 'tasks'
  let _slotConfig = {};         // { dayId: string[] } — active slots per day this week
  let _templates  = [];         // org_templates docs
  let _dayExpanded  = {};       // { dayId: bool }
  let _dragData     = null;     // { taskId, srcDayId, srcSlot }
  let _weekOffset   = 0;        // 0 = current week, -1 = last week, +1 = next week
  let _slotNames    = {};       // { 'dayId_slot': customName } — persisted in org_config
  let _panelDayId   = null;    // dayId whose gear panel is open, or null
  let _cpView       = 'planning'; // 'planning' | 'timeline' | 'simple'
  // Identité pour laquelle _tab / _cpView valent : un autre compte (même sans
  // rechargement, ex. Administrateur → profil PIN) repart du Planning.
  let _viewSessionKey = null;

  // Cross-module aggregation (interventions + PMP)
  let _interventions  = [];
  let _pmpInts        = [];
  let _unsubInts      = null;
  let _unsubPmpInts   = null;

  // Récurrence — tâches "origine" (recurrence:'daily'|'weekly'|'monthly'),
  // valables pour TOUTES les semaines, indépendamment de la semaine affichée.
  let _recurOrigins  = [];
  let _unsubRecur    = null;

  // Priorités personnalisables (org_config/priorities) — config dynamique,
  // jamais de couleur devinée pour une valeur non configurée.
  let _prioLevels    = [];
  let _unsubPrio     = null;

  // Formulaire tâche — sélection techniciens en cours (chips + dropdown)
  let _orPickerTechs = [];

  // ── WEEK HELPERS ──
  function _isoWk(d) {
    const tmp = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
    tmp.setUTCDate(tmp.getUTCDate() + 4 - (tmp.getUTCDay() || 7));
    const ys = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
    return { y: tmp.getUTCFullYear(), n: Math.ceil((((tmp - ys) / 86400000) + 1) / 7) };
  }
  function _getWeekKey(d) {
    const wk = _isoWk(d || new Date());
    return `${wk.y}_W${String(wk.n).padStart(2, '0')}`;
  }
  function _weekKeyToDates(weekKey) {
    const [year, wStr] = weekKey.split('_W');
    const y = parseInt(year), w = parseInt(wStr);
    const jan4 = new Date(y, 0, 4);
    const dayOfWeek = (jan4.getDay() + 6) % 7;
    const monday = new Date(jan4);
    monday.setDate(jan4.getDate() - dayOfWeek + (w - 1) * 7);
    const days = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      days.push(d);
    }
    return days; // [Mon, Tue, Wed, Thu, Fri, Sat, Sun]
  }
  function _weekLabel(weekKey) {
    const parts = weekKey.split('_W');
    const wn = parseInt(parts[1]);
    try {
      const dates = _weekKeyToDates(weekKey);
      const fmt = x => x.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
      return `S.${wn} — ${fmt(dates[0])} au ${fmt(dates[6])} ${parts[0]}`;
    } catch(e) {
      return `Semaine ${wn} — ${parts[0]}`;
    }
  }
  function _offsetWeekKey(baseKey, offset) {
    const dates = _weekKeyToDates(baseKey);
    const ref = new Date(dates[0]);
    ref.setDate(ref.getDate() + offset * 7);
    return _getWeekKey(ref);
  }
  function _todayDayId() {
    const idx = new Date().getDay();
    return MX.DAYS[idx === 0 ? 6 : idx - 1].id;
  }
  function _isCurrentWeek() { return _weekOffset === 0; }
  function _getDateForDay(weekKey, dayId) {
    const dates = _weekKeyToDates(weekKey);
    const idx = MX.DAYS.findIndex(d => d.id === dayId);
    return idx >= 0 ? dates[idx] : null;
  }
  function _fmtDate(d) {
    if (!d) return '';
    return d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
  }
  function _isToday(weekKey, dayId) {
    if (!_isCurrentWeek()) return false;
    return dayId === _todayDayId();
  }

  // ── SLOT CONFIG HELPERS ──
  function _getDefaultSlots(dayId) {
    return MX.getDaySlots(dayId); // hardcoded defaults
  }
  function _getActiveSlots(dayId) {
    if (_slotConfig[dayId]) return _slotConfig[dayId];
    return _getDefaultSlots(dayId);
  }
  function _getSlotName(dayId, slot) {
    return _slotNames[dayId + '_' + slot] || SLOT_INFO[slot]?.l || slot;
  }

  // ── AGGREGATION HELPERS (cross-module, no data duplication) ──
  function _dateToDayId(dateStr) {
    if (!dateStr || !_weekKey) return null;
    const weekDates = _weekKeyToDates(_weekKey);
    const parts     = dateStr.split('-').map(Number);
    const idx       = weekDates.findIndex(wd =>
      wd.getFullYear() === parts[0] && wd.getMonth() === parts[1] - 1 && wd.getDate() === parts[2]
    );
    return idx >= 0 ? MX.DAYS[idx].id : null;
  }

  function _dayIdToDate(dayId) {
    if (!dayId || !_weekKey) return null;
    const dates = _weekKeyToDates(_weekKey);
    const idx   = MX.DAYS.findIndex(d => d.id === dayId);
    if (idx < 0) return null;
    const d = dates[idx];
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  }

  function _normalizeIntervention(doc) {
    const dayId    = doc.cpDayId || _dateToDayId(doc.startDate);
    const slot     = doc.cpSlot  || 'journee';
    const assignee = Array.isArray(doc.assignedTo) ? doc.assignedTo[0] : (doc.assignedTo || null);
    return {
      id:           'int_' + doc.id,
      _source:      'intervention',
      _sourceId:    doc.id,
      itemType:     'intervention',
      title:        doc.title    || '(Sans titre)',
      location:     doc.location || null,
      priority:     doc.priority || 'normale',
      status:       doc.status   || 'planifiee',
      duration:     doc.estimatedDuration || null,
      assignedTo:   assignee,
      dayId:        dayId,
      slot:         slot,
      _unscheduled: !doc.cpSlot,
      done:         doc.status === 'terminee',
    };
  }

  function _normalizePmpInt(doc) {
    const dayId = doc.cpDayId || _dateToDayId(doc.dueDate);
    const slot  = doc.cpSlot  || 'journee';
    return {
      id:           'pmp_' + doc.id,
      _source:      'pmp',
      _sourceId:    doc.id,
      itemType:     'pmp',
      title:        doc.planName || doc.equipmentName || '(Sans titre)',
      location:     doc.zone     || null,
      priority:     doc.criticite || 'normale',
      status:       doc.status   || 'planifiee',
      duration:     doc.estimatedDuration || null,
      assignedTo:   doc.technician || null,
      dayId:        dayId,
      slot:         slot,
      _unscheduled: !doc.cpSlot,
      done:         doc.status === 'terminee',
    };
  }

  function _allPlanItems() {
    // Exceptions ponctuelles (déplacement/édition/suppression d'UNE
    // occurrence) — y compris celles qui portent sur la date d'ancrage du
    // document d'origine lui-même, pour que déplacer/terminer/supprimer
    // cette carte précise ne touche jamais la règle de récurrence globale.
    const excMap = {};
    _tasks.filter(t => t.isException === true).forEach(e => { excMap[e.seriesId + '_' + e.occurrenceDate] = e; });

    const tasks = _tasks
      .filter(t => !t.archivedFromActive && !t.isException && t.dayId)
      .map(t => {
        if (!t.recurrence) return t;
        const anchorDate = _originAnchorDate(t);
        const exc = anchorDate ? excMap[t.id + '_' + anchorDate] : null;
        if (exc && exc.deleted) return null;
        const merged = exc ? Object.assign({}, t, exc, { id: t.id }) : t;
        return Object.assign({}, merged, { _recurOrigin: true });
      })
      .filter(Boolean);
    const virtual = _weekKey ? _virtualOccurrences(_weekKey) : [];
    const ints    = _interventions.map(_normalizeIntervention).filter(t => t.dayId);
    const pmps    = _pmpInts.map(_normalizePmpInt).filter(t => t.dayId);
    return [...tasks, ...virtual, ...ints, ...pmps];
  }

  // ═══════════════════════════════════════════════════════
  //  RÉCURRENCE — génération déterministe des occurrences
  // ═══════════════════════════════════════════════════════
  // Modèle additif, parallèle à l'ancien report hebdomadaire de _seedWeek()
  // (laissé intact pour les anciennes tâches "hebdomadaire" déjà
  // dupliquées semaine après semaine — voir commentaire sur _seedWeek).
  // Une tâche "origine" porte recurrence:'weekly'|'monthly' + ses règles ;
  // les occurrences des AUTRES semaines sont calculées à la volée, jamais
  // écrites en base. Une action utilisateur sur UNE occurrence (déplacer,
  // modifier, terminer) crée un document d'exception à id déterministe
  // (`${seriesId}_occ_${date}`), donc jamais de doublon même si l'action
  // est répétée ou si la semaine est revisitée plusieurs fois.
  const _DAY_JS_INDEX = { dimanche: 0, lundi: 1, mardi: 2, mercredi: 3, jeudi: 4, vendredi: 5, samedi: 6 };

  function _nthWeekdayOfMonth(year, monthIdx, weekdayJs, nth) {
    if (nth === 'last') {
      const last = new Date(year, monthIdx + 1, 0);
      const diff = (last.getDay() - weekdayJs + 7) % 7;
      last.setDate(last.getDate() - diff);
      return last;
    }
    const first = new Date(year, monthIdx, 1);
    const diff  = (weekdayJs - first.getDay() + 7) % 7;
    const date  = 1 + diff + (nth - 1) * 7;
    const d     = new Date(year, monthIdx, date);
    return d.getMonth() === monthIdx ? d : null; // ex: un 5ᵉ lundi qui n'existe pas ce mois-ci
  }

  function _dsOf(d) { return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }

  // Date (YYYY-MM-DD) du document d'origine lui-même, tel qu'affiché sur sa
  // propre semaine de création — utilisée pour l'exclure des occurrences
  // virtuelles (déjà rendue via le vrai document) et pour construire son
  // propre id d'exception ("${origin.id}__occ_${anchorDate}") quand l'usager
  // agit (terminer/supprimer) sur CETTE occurrence précise sans toucher au
  // reste de la série.
  function _originAnchorDate(origin) {
    const originWeekDates = origin.weekKey ? _weekKeyToDates(origin.weekKey) : null;
    const originIdx       = originWeekDates && origin.dayId ? MX.DAYS.findIndex(d => d.id === origin.dayId) : -1;
    return originIdx >= 0 ? _dsOf(originWeekDates[originIdx]) : null;
  }

  function _recurrenceOccurrencesForWeek(origin, weekDates) {
    const anchorDate = _originAnchorDate(origin);
    const start = origin.recurStart || anchorDate;
    const end   = origin.recurEnd || null;
    const out = [];
    weekDates.forEach((d, idx) => {
      const dateStr = _dsOf(d);
      if (dateStr === anchorDate) return; // déjà affichée via le document origine lui-même
      if (start && dateStr < start) return;
      if (end && dateStr > end) return;
      let matches = false;
      if (origin.recurrence === 'daily') {
        matches = true; // tous les jours, seules les bornes recurStart/recurEnd limitent
      } else if (origin.recurrence === 'weekly') {
        const days = Array.isArray(origin.recurDays) && origin.recurDays.length
          ? origin.recurDays : (origin.dayId ? [origin.dayId] : []);
        matches = days.includes(MX.DAYS[idx].id);
      } else if (origin.recurrence === 'monthly') {
        const rule = origin.recurMonthly;
        if (rule && rule.weekday != null && rule.nth != null) {
          const occ = _nthWeekdayOfMonth(d.getFullYear(), d.getMonth(), _DAY_JS_INDEX[rule.weekday], rule.nth);
          matches = !!occ && _dsOf(occ) === dateStr;
        }
      }
      if (matches) out.push({ dayId: MX.DAYS[idx].id, dateStr });
    });
    return out;
  }

  function _virtualOccurrences(weekKey) {
    const weekDates  = _weekKeyToDates(weekKey);
    const exceptions = _tasks.filter(t => t.isException === true);
    const excMap = {};
    exceptions.forEach(e => { excMap[e.seriesId + '_' + e.occurrenceDate] = e; });

    const out = [];
    _recurOrigins.forEach(origin => {
      if (origin.archivedFromActive) return;
      _recurrenceOccurrencesForWeek(origin, weekDates).forEach(({ dayId, dateStr }) => {
        const exc = excMap[origin.id + '_' + dateStr];
        if (exc && exc.deleted) return; // occurrence explicitement supprimée
        const base = {
          id: origin.id + '__occ_' + dateStr,
          title: origin.title, description: origin.description || '',
          priority: origin.priority, assignedTo: origin.assignedTo,
          itemType: origin.itemType || 'tache', category: origin.category,
          location: origin.location || null, duration: origin.duration || null,
          done: false, status: 'todo',
          dayId, weekKey,
          _recurOccurrence: true, _seriesId: origin.id, _occurrenceDate: dateStr,
        };
        out.push(exc ? Object.assign({}, base, exc, { id: base.id, dayId: exc.dayId || dayId }) : base);
      });
    });
    return out;
  }

  // ── USER / DISPLAY HELPERS ──
  function _fmtDT(ts) {
    if (!ts) return '';
    const d = ts.toDate ? ts.toDate() : new Date(ts);
    return d.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit', year: '2-digit' }) +
           ' à ' + d.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  }
  function _initials(name) {
    if (!name) return '?';
    return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
  }
  function _ucolor(name) {
    if (!name) return '#6B7280';
    const cols = ['#3B82F6','#8B5CF6','#EC4899','#10B981','#F59E0B','#EF4444','#06B6D4'];
    let h = 0;
    for (let i = 0; i < name.length; i++) h = ((h << 5) - h) + name.charCodeAt(i);
    return cols[Math.abs(h) % cols.length];
  }
  function _catConfig(cat) {
    const m = {
      'sécurité':      { color: '#EF4444', icon: 'fa-shield-halved' },
      'réglementaire': { color: '#F59E0B', icon: 'fa-scale-balanced' },
      'stock':         { color: '#3B82F6', icon: 'fa-boxes-stacked' },
      'administratif': { color: '#06B6D4', icon: 'fa-file-lines' },
      'hébergement':   { color: '#8B5CF6', icon: 'fa-bed' },
    };
    return m[cat] || { color: '#6B7280', icon: 'fa-tag' };
  }
  // ── PRIORITÉ — niveaux personnalisables par les Responsables/Admins
  // (org_config/priorities), jamais déduits de la couleur affichée.
  // Compatibilité : les anciennes valeurs "urgente" et "critique" (écrites
  // avant l'existence de la config dynamique) retombent sur "haute" À
  // L'AFFICHAGE SEULEMENT — jamais réécrites en base. Une valeur qui ne
  // correspond à AUCUN niveau configuré (et qui n'est pas l'un de ces deux
  // alias historiques) n'est JAMAIS interprétée comme une couleur : elle
  // s'affiche dans un état neutre explicite "Non configuré". Voir
  // _effPriority, seule porte d'entrée à utiliser pour LIRE une priorité. ──
  const DEFAULT_PRIO_LEVELS = [
    { id: 'haute',   label: 'Haute',   color: '#EF4444', description: '', order: 0 },
    { id: 'normale', label: 'Normale', color: '#22C55E', description: '', order: 1 },
    { id: 'basse',   label: 'Basse',   color: '#3B82F6', description: '', order: 2 },
  ];
  const LEGACY_PRIO_ALIAS = { urgente: 'haute', critique: 'haute' };
  const UNCONFIGURED_PRIO = { id: null, label: 'Non configuré', color: '#6B7280', bg: 'rgba(107,114,128,.12)', icon: '⚪' };

  function _prioLevelById(id) { return _prioLevels.find(l => l.id === id); }
  function _sortedPrioLevels() { return [..._prioLevels].sort((a, b) => (a.order ?? 0) - (b.order ?? 0)); }
  function _defaultPrioId() {
    if (_prioLevelById('normale')) return 'normale';
    const sorted = _sortedPrioLevels();
    return sorted.length ? sorted[0].id : null;
  }
  function _prioBg(hex) {
    const h = (hex || '#6B7280').replace('#', '');
    const r = parseInt(h.substring(0, 2), 16) || 0, g = parseInt(h.substring(2, 4), 16) || 0, b = parseInt(h.substring(4, 6), 16) || 0;
    return `rgba(${r},${g},${b},.12)`;
  }
  function _effPriority(t) {
    const raw = (t && typeof t === 'object') ? t.priority : t;
    if (raw == null) return _defaultPrioId(); // nouvelle tâche : pas encore de priorité choisie
    if (_prioLevelById(raw)) return raw;
    const alias = LEGACY_PRIO_ALIAS[raw];
    if (alias && _prioLevelById(alias)) return alias;
    return null; // valeur explicite mais non configurée — jamais interprétée comme une couleur
  }
  function _prioConfig(prioOrTask) {
    const id = _effPriority(prioOrTask);
    if (!id) return UNCONFIGURED_PRIO;
    const lvl = _prioLevelById(id);
    if (!lvl) return UNCONFIGURED_PRIO;
    return { id: lvl.id, label: lvl.label, color: lvl.color, bg: _prioBg(lvl.color), icon: '●' };
  }

  // ═══════════════════════════════════════════════════════
  //  CONFIGURATION DES PRIORITÉS (Responsables/Admins — même accès que le
  //  module) — stockée dans org_config/priorities, jamais écrasée une fois
  //  créée (voir _subscribe). Supprimer un niveau ne touche aucune tâche
  //  existante : elle retombera simplement sur l'état "Non configuré".
  // ═══════════════════════════════════════════════════════
  function openPriorityConfig() {
    MX.showModal({
      title:   'Configurer les priorités',
      sub:     'Visible par les Responsables et Administrateurs',
      body:    _priorityConfigBody(),
      noAutoClose: true,
      actions: [
        { label: 'Fermer', cls: 'cancel', fn: () => MX.closeModal() }
      ]
    });
  }

  function _priorityConfigBody() {
    const sorted = _sortedPrioLevels();
    return `<div class="or-prio-cfg">
      ${!sorted.length ? `<div class="or-prio-cfg-empty">Aucun niveau de priorité configuré. Les tâches existantes s'affichent comme "Non configuré".</div>` : ''}
      <div class="or-prio-cfg-list">
        ${sorted.map(lvl => `
          <div class="or-prio-cfg-row">
            <input type="color" class="or-prio-cfg-color" value="${lvl.color}" onchange="MX.Pages.OrgResp._updatePrioField('${MX.esc(lvl.id)}','color',this.value)" title="Couleur">
            <input type="text" class="fi or-prio-cfg-name" value="${MX.esc(lvl.label)}" placeholder="Nom (ex: Haute priorité)" onchange="MX.Pages.OrgResp._updatePrioField('${MX.esc(lvl.id)}','label',this.value)">
            <input type="text" class="fi or-prio-cfg-desc" value="${MX.esc(lvl.description || '')}" placeholder="Description (optionnel)" onchange="MX.Pages.OrgResp._updatePrioField('${MX.esc(lvl.id)}','description',this.value)">
            <button type="button" class="or-prio-cfg-del" onclick="MX.Pages.OrgResp.openDeletePrioLevel('${MX.esc(lvl.id)}')" title="Supprimer ce niveau">
              <i class="fas fa-trash"></i>
            </button>
          </div>
        `).join('')}
      </div>
      <button type="button" class="or-prio-cfg-add" onclick="MX.Pages.OrgResp._doAddPrioLevel()">
        <i class="fas fa-plus"></i> Ajouter un niveau de priorité
      </button>
    </div>`;
  }

  async function _savePrioLevels(levels) {
    MX.syncStart();
    try {
      await db.collection('org_config').doc('priorities').set({ levels });
      MX.syncEnd();
    } catch(e) { MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }

  function _updatePrioField(id, field, rawValue) {
    const value = field === 'label' || field === 'description' ? rawValue.trim() : rawValue;
    const updated = _prioLevels.map(l => l.id === id ? { ...l, [field]: value } : l);
    _savePrioLevels(updated);
  }

  function _doAddPrioLevel() {
    const existingIds = _prioLevels.map(l => l.id);
    let n = _prioLevels.length + 1, newId = 'niveau' + n;
    while (existingIds.includes(newId)) { n++; newId = 'niveau' + n; }
    const maxOrder = _prioLevels.reduce((m, l) => Math.max(m, l.order ?? 0), -1);
    const updated = [..._prioLevels, { id: newId, label: 'Nouveau niveau', color: '#6B7280', description: '', order: maxOrder + 1 }];
    _savePrioLevels(updated).then(() => openPriorityConfig());
  }

  function openDeletePrioLevel(id) {
    const lvl = _prioLevelById(id);
    MX.showModal({
      title: 'Supprimer ce niveau de priorité',
      sub:   lvl ? MX.esc(lvl.label) : '',
      body:  `<div style="display:flex;align-items:flex-start;gap:12px;padding:4px 0">
        <i class="fas fa-triangle-exclamation" style="color:var(--red);font-size:20px;margin-top:2px;flex-shrink:0"></i>
        <div style="font-size:13px;color:var(--text2);line-height:1.6">
          Les tâches utilisant déjà ce niveau resteront enregistrées telles quelles, mais s'afficheront comme <strong>non configurées</strong> (sans couleur) tant qu'aucun niveau portant le même identifiant n'est recréé.
        </div>
      </div>`,
      actions: [
        { label: 'Supprimer', cls: 'danger-btn', fn: () => _doDeletePrioLevel(id) },
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
  }

  async function _doDeletePrioLevel(id) {
    MX.closeModal();
    const updated = _prioLevels.filter(l => l.id !== id);
    await _savePrioLevels(updated);
    openPriorityConfig();
  }

  // ── TECHNICIENS AFFECTÉS — compat ancienne chaîne unique / nouveau
  // tableau. Ne perd jamais une affectation existante. ──
  function _taskTechs(t) {
    const a = t && t.assignedTo;
    if (Array.isArray(a)) return a.filter(Boolean);
    if (a) return [a];
    return [];
  }
  function _techBubblesHtml(t, max) {
    const names = _taskTechs(t);
    if (!names.length) return '';
    const shown    = max ? names.slice(0, max) : names;
    const overflow = max && names.length > max ? names.length - max : 0;
    return shown.map(n =>
      `<span class="or-av" style="background:${_ucolor(n)}" title="${MX.esc(n)}">${_initials(n)}</span>`
    ).join('') + (overflow ? `<span class="or-av or-av--more" title="${names.slice(max).map(MX.esc).join(', ')}">+${overflow}</span>` : '');
  }

  // ── SÉLECTEUR MULTI-TECHNICIENS (dropdown + chips amovibles) ──
  // Utilise exclusivement MX.state.users (jamais de nom en dur).
  function _techChipsHtml() {
    if (!_orPickerTechs.length) return `<span class="or-tech-chips-empty">Aucun technicien sélectionné</span>`;
    return _orPickerTechs.map(n => {
      const safe = MX.esc(n).replace(/'/g, "\\'");
      return `<span class="or-tech-chip" style="border-color:${_ucolor(n)}">
        <span class="or-av or-av--sm" style="background:${_ucolor(n)}">${_initials(n)}</span>
        ${MX.esc(n)}
        <button type="button" class="or-tech-chip-rm" onclick="MX.Pages.OrgResp._removeTechChip('${safe}')" title="Retirer">&times;</button>
      </span>`;
    }).join('');
  }
  // Grade "Responsable" — réutilise exactement le champ déjà utilisé par
  // MX.Auth.isResponsable()/canSeeAll() (jamais une nouvelle notion de rôle).
  function _isUserResponsable(u) {
    return !!u && (u.rank === 'responsable' || u.role === 'responsable');
  }
  function _techSelectOptionsHtml() {
    const users = (MX.state.users || []).filter(u => u.name && _isUserResponsable(u) && !_orPickerTechs.includes(u.name));
    return users.map(u => `<option value="${MX.esc(u.name)}">${MX.esc(u.name)}</option>`).join('');
  }
  function _techPickerHtml(selected) {
    _orPickerTechs = [...(selected || [])];
    return `<div class="or-tech-picker">
      <div class="or-tech-chips" id="or-f-tech-chips">${_techChipsHtml()}</div>
      <select id="or-f-tech-select" class="fi" onchange="MX.Pages.OrgResp._addTechFromSelect(this)">
        <option value="">+ Ajouter un technicien…</option>
        ${_techSelectOptionsHtml()}
      </select>
    </div>`;
  }
  function _addTechFromSelect(sel) {
    const name = sel.value;
    if (!name) return;
    if (!_orPickerTechs.includes(name)) _orPickerTechs.push(name);
    sel.value = '';
    _refreshTechPicker();
  }
  function _removeTechChip(name) {
    _orPickerTechs = _orPickerTechs.filter(n => n !== name);
    _refreshTechPicker();
  }
  function _refreshTechPicker() {
    const chips = document.getElementById('or-f-tech-chips');
    if (chips) chips.innerHTML = _techChipsHtml();
    const sel = document.getElementById('or-f-tech-select');
    if (sel) sel.innerHTML = `<option value="">+ Ajouter un technicien…</option>${_techSelectOptionsHtml()}`;
  }

  function _currentUserName() {
    const cu = MX.state.currentUser;
    const ad = MX.state.adminUser;
    if (cu) return cu.name;
    if (ad) return (ad.email || 'admin').split('@')[0];
    return 'Inconnu';
  }
  function _getUserOptions(selected) {
    const users = (MX.state.users || []);
    let opts = `<option value="">— Non assigné —</option>`;
    users.forEach(u => {
      const n = u.name || '';
      opts += `<option value="${MX.esc(n)}"${n === selected ? ' selected' : ''}>${MX.esc(n)}</option>`;
    });
    return opts;
  }
  function _typeBadge(type) {
    if (type === 'unique')    return `<span class="or-badge or-badge--type-uni">📌 Unique</span>`;
    if (type === 'mensuelle') return `<span class="or-badge or-badge--type-men">🗓 Mensuelle</span>`;
    return `<span class="or-badge or-badge--type-rec">♻️ Récurrente</span>`;
  }

  // ── ERROR HANDLER ──
  function _onFirestoreError(err, ctx) {
    console.error(`[OrgResp] Firestore (${ctx}):`, err.message || err);
    const mc = document.getElementById('main-content');
    if (!mc) return;
    mc.innerHTML = `<div class="or-page">
      <div class="or-header"><div class="or-header-left"><div class="or-title">Centre de Pilotage</div></div></div>
      <div class="or-empty-state">
        <i class="fas fa-triangle-exclamation" style="font-size:36px;color:var(--red)"></i>
        <div style="font-size:15px;font-weight:700">Erreur de chargement</div>
        <div style="font-size:13px;color:var(--text2)">${MX.esc(err.message || String(err))}</div>
        <button class="or-btn-secondary" onclick="MX.Pages.OrgResp.render()"><i class="fas fa-rotate-right"></i> Réessayer</button>
      </div>
    </div>`;
  }

  // ── INITIALISATION D'UNE SEMAINE (tâches par défaut + report Kanban) ──
  // Une CONSULTATION n'écrit JAMAIS dans Firestore (ouverture du module,
  // flèches, retour à la semaine en cours, rechargement, vue simplifiée).
  // Initialisation uniquement EXPLICITE :
  //   • bouton « Initialiser la semaine » (bandeau affiché quand la semaine
  //     en cours ou une semaine future n'est pas initialisée) ;
  //   • « Lancer une nouvelle semaine » / « Passer à la semaine suivante » :
  //     initialisent la semaine suivante, comme avant.
  // Semaine INITIALISÉE = marqueur org_config/{semaine}.seed OU au moins une
  // tâche par défaut (isDefault : semaines initialisées avant ce correctif).
  // Une semaine préparée à l'avance (tâches manuelles) peut être initialisée :
  // les tâches par défaut et reportées sont AJOUTÉES, jamais substituées :
  //   • identifiants déterministes seed_{semaine}_d{i} / seed_{semaine}_c_{racine},
  //     chacun relu dans la transaction — un document existant n'est jamais
  //     réécrit ;
  //   • une tâche déjà présente est reconnue par son IDENTITÉ (_taskKey), jamais
  //     par son seul titre : une tâche ponctuelle homonyme ne bloque rien ;
  //   • une tâche supprimée (trace org_config/{semaine}.removed) n'est pas recréée ;
  //   • aucune tâche existante n'est modifiée (affectations, validations,
  //     historiques intacts) ; les séries récurrentes ne sont pas touchées.
  // Idempotence : une exécution à la fois par semaine sur l'appareil
  // (_seedRuns) + marqueur lu et écrit dans la MÊME transaction que les tâches.
  // Semaine passée (ou marquée closed / closedAt) : jamais initialisée.
  // Report Kanban : depuis la dernière semaine INITIALISÉE avant la cible, plus
  // les semaines non initialisées traversées (voir _collectCarryOver).
  // Ajout automatique seulement quand il est CERTAIN ; dans le doute (suppression
  // possible par une ancienne version, copie sans identité, contrôle par défaut
  // supprimé), le responsable répond tâche par tâche, sans réponse précochée
  // (_askCarry). Un contrôle par défaut arrêté le reste les semaines suivantes
  // (trace .stopped, bouton « Rétablir »).
  // {racine} = identifiant de la tâche d'ORIGINE de la chaîne (champ seedRoot,
  // recopié à chaque report) : la longueur de l'identifiant reste constante.
  const SEED_VERSION = 2;
  const CARRY_LOOKBACK = 26; // semaines remontées au maximum (au-delà : _askCarry)
  const _seedRuns = {};
  let _weekSeed   = null;   // org_config/{semaine affichée}.seed
  let _weekRemoved = {};    // org_config/{semaine affichée}.removed
  let _tasksReady = false;  // 1er instantané des tâches de la semaine reçu
  let _cfgReady   = false;  // 1er instantané de org_config/{semaine} reçu
  function _isPastWeek(weekKey) { return String(weekKey) < _getWeekKey(new Date()); }
  function _isWeekClosedCfg(cfg) { return !!cfg && (cfg.closed === true || !!cfg.closedAt); }
  function _normTitle(t) { return String(t == null ? '' : t).trim().toLowerCase(); }
  function _isWeekInitialized() { return !!_weekSeed || _tasks.some(t => t.isDefault === true); }
  function _canInitWeek(weekKey) {
    return !!weekKey && !_isPastWeek(weekKey) && _tasksReady && _cfgReady && !_isWeekInitialized();
  }
  function _shouldInitWeek(weekKey, opts) { return !!(opts && opts.initialize === true); }
  function _seedWeek(weekKey, decision) {
    if (!_seedRuns[weekKey]) {
      _seedRuns[weekKey] = _seedWeekOnce(weekKey, decision).finally(() => { delete _seedRuns[weekKey]; });
    }
    return _seedRuns[weekKey];
  }
  // Racine de la chaîne de report ; un ancien identifiant imbriqué
  // (seed_A_c_seed_B_c_x) est ramené à x.
  function _carryRoot(t) { return String(t.seedRoot || t.id).replace(/^(?:seed_\d{4}_W\d{2}_c_)+/, ''); }
  // ── Identité d'une tâche (indépendante de son titre) ──
  // Tâche par défaut : index dans DEFAULT_ORG_TASKS (isDefault, ou defaultKey
  // posé par « Dupliquer la semaine »).
  const _defaultIndex = t => DEFAULT_ORG_TASKS.findIndex(d => _normTitle(d.title) === _normTitle(t.title) && d.category === t.category);
  function _defaultKey(t) {
    if (Number.isInteger(t.defaultKey)) return t.defaultKey;
    if (t.isDefault !== true) return null;
    const m = /^seed_\d{4}_W\d{2}_d(\d+)$/.exec(String(t.id));
    const i = m ? parseInt(m[1]) : _defaultIndex(t);
    return i >= 0 ? i : null;
  }
  function _taskKey(t) { const d = _defaultKey(t); return d === null ? 'c:' + _carryRoot(t) : 'd:' + d; }
  // Racines des tâches hebdomadaires d'UNE semaine (id → racine). Même racine deux
  // fois dans la semaine : deux tâches, la seconde (ordre des identifiants) reçoit
  // une racine propre. Calcul commun à « Initialiser » et « Dupliquer » : deux
  // appareils aboutissent toujours aux mêmes identifiants.
  const _isWeekly = t => (t.type || 'hebdomadaire') === 'hebdomadaire';
  // Même contrôle par défaut présent plusieurs fois : un seul (de préférence sans
  // jour ni affectation) est LE contrôle ; les autres sont des tâches à part
  // entière, avec leur propre racine — jamais fusionnés ni ignorés.
  function _weeklyRoots(docs) {
    const roots = new Map(), used = new Set(), main = new Set();
    const has  = v => ([].concat(v || []).length ? 1 : 0);
    const all  = docs.filter(t => _isWeekly(t) && !t.isException);
    const defs = all.filter(t => _defaultKey(t) !== null)
      .sort((a, b) => has(a.dayId) - has(b.dayId) || has(a.assignedTo) - has(b.assignedTo) || (a.id < b.id ? -1 : 1))
      .filter(t => main.has(_defaultKey(t)) || !main.add(_defaultKey(t)));
    all.filter(t => _defaultKey(t) === null).concat(defs).sort((a, b) => (a.id < b.id ? -1 : 1)).forEach(t => {
      let root = _carryRoot(t);
      if (used.has(root)) root += '__' + t.id;
      used.add(root); roots.set(t.id, root);
    });
    return roots;
  }
  // État d'une semaine dont dépendent les décisions déjà prises : s'il a changé au
  // moment d'écrire (autre appareil), tout est relu et recalculé.
  // copyRev : incrémenté par chaque duplication vers la semaine.
  const _weekStamp = cfg => JSON.stringify([cfg.copyRev || 0, !!cfg.seed, Object.keys(cfg.removed || {}).filter(k => cfg.removed[k]).sort()]);
  const _MAX_RETRY = 20;
  // Réseau muet (ni réponse, ni erreur) : une étape sans réponse après
  // NET_TIMEOUT est abandonnée et l'interface libérée. L'écriture en attente peut
  // encore aboutir plus tard : sans danger, ses lectures ne correspondent plus si
  // l'opération a été relancée (Firestore la refuse) et les identifiants sont les
  // mêmes. alive() interdit toute NOUVELLE écriture d'une opération abandonnée.
  // Le SDK garde sa file ENTIÈRE bloquée (lectures comprises) tant que l'écriture
  // d'une transaction n'a pas de réponse, et n'offre aucun délai : la requête
  // elle-même est donc interrompue. Seules sont suivies les transactions portant
  // sur org_tasks / org_config ; aucune autre requête n'est modifiée.
  const NET_TIMEOUT = 20000;
  const _txRequests = new Set();
  let _txTracked = false;
  function _trackTxRequests() {
    if (_txTracked || typeof XMLHttpRequest === 'undefined') return;
    _txTracked = true;
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function (body) {
      if (typeof body === 'string' && /\/documents\/org_(?:tasks|config)\//.test(body)) {
        _txRequests.add(this);
        this.addEventListener('loadend', () => _txRequests.delete(this));
      }
      return send.apply(this, arguments);
    };
  }
  function _netRun() {
    _trackTxRequests();
    const err = () => new Error('pas de réponse du réseau, résultat non confirmé. Vous pouvez réessayer : rien ne sera ajouté en double');
    let dead = false;
    return {
      alive() { if (dead) throw err(); },
      // ops : nombre d'écritures (délai allongé, réseau lent mais vivant).
      step(promise, ops, ms) {
        let timer;
        const limit = new Promise((_, reject) => { timer = setTimeout(() => {
          dead = true; reject(err());
          Array.from(_txRequests).forEach(x => { try { x.abort(); } catch (e) {} });
        }, ms || NET_TIMEOUT + (ops || 0) * 100); });
        return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
      },
    };
  }
  // Copies des anciennes versions : aucun marqueur d'origine. Leur identité est
  // INCERTAINE : jamais fusionnées ni écartées d'office, la question est posée.
  function _isUnmarked(t) { return t.type === 'hebdomadaire' && !t.seedRoot && _defaultKey(t) === null; }
  // Sosie d'un contrôle par défaut : copie du contrôle, ou tâche distincte ?
  function _lookalike(t) {
    if (t.type !== 'hebdomadaire' || t.dayId || _defaultKey(t) !== null || (t.seedRoot && !t.idUnsure) || String(t.description || '').trim()) return null;
    const i = _defaultIndex(t);
    return i >= 0 ? i : null;
  }
  const _isUnsure  = t => _isUnmarked(t) || _lookalike(t) !== null;
  // Même titre et au moins une des deux sans identité : peut-être la même tâche.
  const _maybeSame = (a, b) => _normTitle(a.title) === _normTitle(b.title) && (a.legacy || b.legacy || _isUnsure(a) || _isUnsure(b));
  // Ce qu'une semaine permet d'affirmer. inUse : semaine préparée ou initialisée,
  // une tâche qui y manque a PU être supprimée sans laisser de trace.
  function _weekFacts(docs, cfg) {
    const keys = new Set(docs.map(_taskKey)), gone = {};
    Object.entries(cfg.removed || {}).forEach(([k, r]) => { if (r && !keys.has(k)) gone[k] = r; });
    const init = !!cfg.seed || docs.some(t => t.isDefault === true);
    return { keys, gone, init, weekly: docs.filter(t => t.type === 'hebdomadaire'),
      inUse: init || docs.some(t => _isUnmarked(t) && !t.dayId) };
  }
  // Trace des suppressions : org_config/{semaine}.removed[identité], écrite dans
  // le MÊME lot que la suppression. Tâches ponctuelles : aucune trace (elles ne
  // sont jamais reportées).
  const _isTraced = t => t.isDefault === true || t.type === 'hebdomadaire' || !!t.seedRoot;
  function _removedOf(tasks) {
    const removed = {};
    tasks.filter(_isTraced).forEach(t => {
      removed[_taskKey(t)] = {
        title: t.title || '', category: t.category || 'autre', description: t.description || '',
        type: t.type || null, dayId: t.dayId || null, assignedTo: t.assignedTo || null, legacy: _isUnsure(t), stopped: false,
      };
    });
    return removed;
  }
  function _traceRemoved(batch, weekKey, tasks) {
    const removed = _removedOf(tasks);
    if (Object.keys(removed).length) batch.set(db.collection('org_config').doc(weekKey), { removed }, { merge: true });
  }

  // ═══════════════════════════════════════════════════════
  //  ÉCRITURES GROUPÉES — petits lots, rejouables
  // ═══════════════════════════════════════════════════════
  // Firestore limite à 20 les lectures faites par les règles pour UN envoi ; une
  // règle vérifiant la session ET le rôle actuel en fait 2 par écriture. Aucun
  // envoi ne dépasse donc LOT_MAX écritures, configuration comprise.
  // Une opération peut ainsi demander plusieurs lots : elle n'est plus « tout ou
  // rien », mais toujours REJOUABLE et jamais destructrice par surprise :
  //   • identifiants déterministes, relus DANS chaque transaction : un lot déjà
  //     enregistré (réponse perdue, relance, autre appareil) n'est pas réécrit ;
  //   • une tâche n'est supprimée, remplacée ou mise à jour que si elle est restée
  //     IDENTIQUE à ce qu'elle était au début (_print) ; sinon elle est conservée
  //     et signalée ;
  //   • « Remplacer » : nouvelles tâches écrites PUIS vérifiées sur le serveur,
  //     et seulement ensuite suppression des anciennes ;
  //   • une destination n'accepte qu'UNE opération à la fois (réservation, plus bas) ;
  //   • après une erreur, l'état réel est relu avant de conclure (_lotsFailure).
  // op : { id, set, same(doc), was }  création ; was : empreinte du document à
  //                                   remplacer (absent : jamais de remplacement)
  //      { id, del: true, was, trace }   suppression (trace éventuelle)
  //      { id, upd, was }                mise à jour
  const LOT_MAX = 9;
  const CLOSED_MID = 'semaine clôturée pendant l\'opération';
  const _busyOps = new Map(); // opérations en cours sur cet appareil : verrou → op
  const _orgDoc = id => db.collection('org_tasks').doc(id);
  async function _readWeek(net, weekKey, ms) {
    const snap = await net.step(db.collection('org_tasks').where('weekKey', '==', weekKey).get({ source: 'server' }), 0, ms);
    return snap.docs.map(d => ({ ...d.data(), id: d.id }));
  }
  // Empreinte du contenu COMPLET d'une tâche (ordre des champs indifférent).
  function _print(t) {
    const norm = v => v && typeof v.toMillis === 'function' ? 'ts:' + (v.seconds !== undefined ? v.seconds + '.' + v.nanoseconds : v.toMillis())
      : Array.isArray(v) ? v.map(norm)
      : v && typeof v === 'object' ? Object.keys(v).sort().map(k => [k, norm(v[k])]) : v === undefined ? null : v;
    const { id, ...rest } = t;
    return JSON.stringify(norm(rest));
  }
  // Résultat déjà en place (écrit par le même geste : réponse perdue, autre
  // appareil) : ni à refaire, ni « modifié ». Auteur, heure et rang ignorés.
  function _alreadyDone(cur, op) {
    if (op.upd) return Object.keys(op.upd).every(k => _print({ v: cur[k] }) === _print({ v: op.upd[k] }));
    const core = ({ createdAt, createdBy, order, ...rest }) => _print(rest);
    return !!op.set && core(cur) === core(op.set);
  }
  // Empreinte courte et de longueur FIXE d'un identifiant (53 bits) : les copies de
  // copies ne s'allongent pas. Une collision serait vue (copiedFrom relu).
  function _shortId(str) {
    let a = 0xdeadbeef, b = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677);
    }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36).padStart(11, '0');
  }

  // ── Réservation d'une destination : org_config/{semaine} ──
  //   busy[clé]    : { token, op, by, tab, at, stopped } ; libre : null, ou
  //                  { token: null, op, by, done } après une fin normale
  //   busyGen[clé] : nombre de réservations déjà prises
  // clé : un jour, ou « * » (toute la semaine) ; « * » chevauche tous les jours.
  // TOUTE opération groupée réserve, même petite. SÛRETÉ — jamais fondée sur une
  // horloge, seulement sur la transaction de chaque lot :
  //   • le jeton est UNIQUE par lancement. Il est posé dans la transaction du
  //     premier lot, puis exigé à l'identique par chaque lot, par l'écriture finale
  //     et par la libération. Jeton absent ou différent : arrêt DÉFINITIF ;
  //   • prendre une réservation efface, dans la même transaction, celles qui la
  //     chevauchent (jour / semaine) : leur ancien auteur ne retrouve plus son jeton ;
  //   • si quelqu'un a réservé entre la lecture initiale et le premier lot
  //     (busyGen), arrêt sans rien modifier : jamais de reprise automatique.
  // Les délais ne règlent que l'attente : quand une réservation silencieuse peut
  // être reprise. MÊME opération : aussitôt depuis le même onglet ou si l'arrêt a été
  // signalé, sinon après SAME_MS ; opération DIFFÉRENTE : après BUSY_MS.
  const BUSY_MS  = 120000;
  const SAME_MS  = 30000;
  const LEASE_MS = 90000; // sans lot réussi depuis : cet appareil renonce de lui-même
  const START_MS = 15000; // entre le clic et le premier lot (mise en veille)
  const _newToken = () => Date.now().toString(36) + '-' + (window.crypto && crypto.getRandomValues
    ? Array.from(crypto.getRandomValues(new Uint32Array(4))).map(n => n.toString(36)).join('') : Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2));
  // Onglet (conservé au rechargement) : relance immédiate de SA propre opération.
  const _tabId = (() => {
    try { const k = 'mx_org_tab'; let v = sessionStorage.getItem(k); if (!v) { v = _newToken(); sessionStorage.setItem(k, v); } return v; } catch (e) { return _newToken(); }
  })();
  let _genSeen = null;      // busyGen de la semaine affichée, vu à l'écran (null : pas encore reçu)
  const _genOwn = {};       // busyGen dû à nos propres opérations : { semaine: { clé: n } }
  const _dayName = k => k === '*' ? 'cette semaine' : ((MX.DAYS.find(d => d.id === k) || {}).l || k);
  const _touches = (k, key) => k === key || k === '*' || key === '*';
  const _gensOf  = (cfg, key) => JSON.stringify(Object.entries(cfg.busyGen || {}).filter(([k]) => _touches(k, key)).sort());
  function _claimOf(weekKey, key, op) {
    return { weekKey, key, op, by: _currentUserName(), token: _newToken(), born: Date.now(), okAt: 0, held: false, lost: false, prev: null, gens: null,
      seen: weekKey === _weekKey && _genSeen ? { ..._genSeen } : null };
  }
  // Arrêt volontaire : message destiné au responsable. soft : simple information.
  function _halt(text, more) { return Object.assign(new Error(text), { halt: true }, more); }
  // Contrôle à faire DANS la transaction, avant toute écriture. Rend null (feu
  // vert) ou l'arrêt à lever.
  function _claimStop(cfg, c) {
    const now = Date.now(), where = '« ' + _dayName(c.key) + ' »';
    if (c.lost) return c.lost;
    const mine = (cfg.busy || {})[c.key];
    // Notre jeton est déjà là : premier lot enregistré, réponse perdue.
    if (!c.held && mine && mine.token === c.token) _claimTaken(c, { [c.key]: (cfg.busyGen || {})[c.key] || 0 }, now);
    if (c.held) {
      if (!mine || mine.token !== c.token) c.lost = _halt('une autre opération' + (mine && mine.by ? ' (' + mine.by + ')' : '') + ' a pris la main sur ' + where + ', cet appareil s\'est arrêté', { lost: true });
      else if (now - c.okAt > LEASE_MS) c.lost = _halt('cet appareil est resté inactif trop longtemps, il s\'est arrêté', { lost: true });
      return c.lost || null;
    }
    if (now - c.born > START_MS) return _halt('cet appareil est resté en attente trop longtemps avant de commencer');
    for (const [k, b] of Object.entries(cfg.busy || {})) {
      if (!b || !b.token || !_touches(k, c.key)) continue;
      const age = b.at && b.at.toMillis ? now - b.at.toMillis() : 0, who = b.by || 'autre appareil';
      if (k === c.key && b.op === c.op) {
        if (b.tab !== _tabId && !b.stopped && age < SAME_MS) return _halt('Cette même opération est déjà en cours sur un autre appareil (' + who + ') : elle n\'a pas été lancée une seconde fois. Si elle a été interrompue, relancez dans 30 secondes', { soft: true });
      } else if (age < BUSY_MS) {
        return _halt('une autre opération est en cours ou a été interrompue sur « ' + _dayName(k) + ' » (' + who + '). Relancez cette autre opération pour la terminer, ou réessayez dans 2 minutes');
      }
    }
    return c.gens !== null && _gensOf(cfg, c.key) !== c.gens ? _claimPassed(cfg, c) : null;
  }
  // Quelqu'un est passé depuis le clic. La MÊME opération, terminée ailleurs : simple
  // information. Toute autre : arrêt.
  function _claimPassed(cfg, c) {
    const last = (cfg.busy || {})[c.key], where = '« ' + _dayName(c.key) + ' »';
    if (last && !last.token && last.op === c.op) return _halt('Cette même opération vient d\'être terminée sur un autre appareil (' + (last.by || 'autre appareil') + ') : elle n\'a pas été lancée une seconde fois. Vérifiez le résultat', { soft: true });
    return _halt('une autre opération vient de modifier ' + where + '. Vérifiez le résultat, puis relancez si besoin');
  }
  // Lecture initiale. Rend true si l'opération reprend un travail interrompu.
  function _claimStart(cfg, c) {
    const stop = _claimStop(cfg, c);
    if (stop) throw stop;
    if (c.gens !== null) return c.resume; // relecture (semaine) : déjà contrôlée ci-dessus
    if (c.seen) {
      // Une opération terminée que l'écran n'avait pas encore montrée au clic.
      const own = _genOwn[c.weekKey] || {};
      const hidden = Object.entries(cfg.busyGen || {}).some(([k, n]) => _touches(k, c.key) && n > Math.max(c.seen[k] || 0, own[k] || 0));
      if (hidden) throw _claimPassed(cfg, c);
    }
    const b = (cfg.busy || {})[c.key];
    c.gens = _gensOf(cfg, c.key);
    c.prev = b && b.token && b.op === c.op ? b.token : null;
    return (c.resume = !!c.prev);
  }
  // Champs à écrire dans org_config AVEC le lot : prise (premier lot) ou maintien.
  function _claimFields(cfg, c) {
    const busy = { [c.key]: { token: c.token, op: c.op, by: c.by, tab: _tabId, at: FV.serverTimestamp(), stopped: false } };
    if (c.held) return { busy };
    Object.keys(cfg.busy || {}).forEach(k => { if (k !== c.key && _touches(k, c.key) && cfg.busy[k]) busy[k] = null; });
    return { busy, busyGen: { [c.key]: ((cfg.busyGen || {})[c.key] || 0) + 1 } };
  }
  function _claimTaken(c, gen, at) {
    c.held = true; c.okAt = at;
    if (gen) _genOwn[c.weekKey] = { ...(_genOwn[c.weekKey] || {}), ...gen };
  }
  // Fin : écriture finale éventuelle (patch) ET libération, dans UNE transaction
  // qui exige le jeton exact. Sans lot écrit, mêmes contrôles qu'un premier lot.
  async function _claimFinish(net, c, patch) {
    if (!c.held && !patch && !c.prev) return;
    const ref = db.collection('org_config').doc(c.weekKey);
    const res = await net.step(db.runTransaction(async tx => {
      net.alive();
      const snap = await tx.get(ref), cfg = snap.exists ? (snap.data() || {}) : {};
      // Déjà terminée par NOTRE jeton (réponse perdue) : rien à refaire.
      if (((cfg.busy || {})[c.key] || {}).done === c.token) return {};
      const stop = _claimStop(cfg, c);
      if (stop) return { stop };
      net.alive();
      const f = c.held ? {} : _claimFields(cfg, c);
      tx.set(ref, { ...(patch || {}), ...f, busy: { ...(f.busy || {}), [c.key]: { token: null, op: c.op, by: c.by, tab: null, at: null, stopped: false, done: c.token } } }, { merge: true });
      return { gen: f.busyGen };
    }));
    if (res.stop) throw res.stop;
    if (res.gen) _claimTaken(c, res.gen, 0);
    c.held = false;
  }
  // Après une erreur : signale l'arrêt (5 s au plus, sans garantie si le réseau est
  // coupé) pour qu'un autre appareil puisse terminer sans attendre. Jeton exigé.
  async function _claimAbandon(c) {
    if (!c || !c.held || c.lost) return;
    const ref = db.collection('org_config').doc(c.weekKey), net = _netRun();
    try {
      await net.step(db.runTransaction(async tx => {
        const snap = await tx.get(ref), cfg = snap.exists ? (snap.data() || {}) : {};
        net.alive();
        if (_claimStop(cfg, c) || _isWeekClosedCfg(cfg)) return;
        tx.set(ref, { busy: { [c.key]: { stopped: true } } }, { merge: true });
      }), 0, 5000);
    } catch (e) { /* réseau coupé : la réservation se libérera d'elle-même */ }
    c.lost = c.lost || _halt('opération arrêtée', { lost: true });
  }

  // o : { net, weekKey, ops, st, claim, rev, cfg0, stop(cfg) }
  //   st    : compteurs RÉELS, tenus à jour lot par lot
  //   claim : réservation prise dans le premier lot, jeton exigé dans les suivants
  //   rev   : la semaine est partagée avec « Initialiser » / « Dupliquer la
  //           semaine » : org_config est relue et incrémentée (copyRev) à chaque
  //           lot ; un changement fait ailleurs rend « stale » (tout relire).
  async function _runLots(o) {
    const { net, weekKey, st, rev, stop, claim } = o;
    const cfgRef = db.collection('org_config').doc(weekKey), queue = o.ops.slice();
    const traced = op => !!op.trace && _isTraced(op.trace);
    while (queue.length) {
      const lot = [];
      let cfgUsed = !!rev || !!claim;
      while (queue.length) {
        const withCfg = cfgUsed || traced(queue[0]);
        if (lot.length + 1 + (withCfg ? 1 : 0) > LOT_MAX) break;
        cfgUsed = withCfg; lot.push(queue.shift());
      }
      const res = await net.step(db.runTransaction(async tx => {
        net.alive();
        // Toutes les lectures AVANT toute écriture.
        const cfgSnap = cfgUsed ? await tx.get(cfgRef) : null;
        const cfg = cfgSnap && cfgSnap.exists ? (cfgSnap.data() || {}) : {};
        const next = {}, began = Date.now();
        if (rev) {
          const halt = stop(cfg);
          if (halt) return { status: halt };
        }
        if (claim) {
          const halt = _claimStop(cfg, claim);
          if (halt) return { status: 'halt', halt };
          Object.assign(next, _claimFields(cfg, claim));
        }
        if (rev && _weekStamp(cfg) !== _weekStamp(o.cfg0)) return { status: 'stale' };
        const snaps = await Promise.all(lot.map(op => tx.get(_orgDoc(op.id))));
        net.alive();
        if (claim) { const halt = _claimStop(cfg, claim); if (halt) return { status: 'halt', halt }; } // veille pendant les lectures
        const out = { status: 'done', began, gen: next.busyGen, written: [], present: 0, kept: [], renamed: [] }, gone = [];
        lot.forEach((op, i) => {
          const cur = snaps[i].exists ? { ...snaps[i].data(), id: op.id } : null, ref = _orgDoc(op.id);
          const intact = cur && op.was !== undefined && _print(cur) === op.was;
          if (op.set) {
            if (!cur || intact) { tx.set(ref, op.set); out.written.push(op); }
            else if (_alreadyDone(cur, op)) out.present++;
            else if (op.was !== undefined) out.kept.push(op); // modifiée entre-temps : jamais écrasée
            else if (op.same(cur)) out.present++;
            else out.renamed.push(op); // identifiant pris par une AUTRE tâche : jamais écrasée
          } else if (!cur) out.present++; // déjà supprimée
          else if (!intact && _alreadyDone(cur, op)) out.present++;
          else if (!intact) out.kept.push(op); // modifiée, validée, commentée ou déplacée
          else {
            if (op.del) { tx.delete(ref); if (traced(op)) gone.push(op.trace); } else tx.update(ref, op.upd);
            out.written.push(op);
          }
        });
        if (rev && out.written.length) next.copyRev = (cfg.copyRev || 0) + 1;
        if (gone.length) next.removed = _removedOf(gone);
        if (Object.keys(next).length) tx.set(cfgRef, next, { merge: true });
        st.sent = true; // à partir d'ici, le lot a PU être enregistré même sans réponse
        out.cfg = { ...cfg, ...next, removed: { ...(cfg.removed || {}), ...(next.removed || {}) } };
        return out;
      }), lot.length);
      if (res.status === 'halt') throw res.halt;
      if (res.status !== 'done') return res;
      if (rev) o.cfg0 = res.cfg;
      if (claim) _claimTaken(claim, res.gen, res.began);
      res.written.forEach(op => { if (op.del) st.deleted++; else st.written++; });
      st.present += res.present; st.kept += res.kept.length;
      res.renamed.forEach(op => queue.push({ ...op, id: op.id + '_b', was: undefined }));
      lot.filter(op => !res.renamed.includes(op)).forEach(op => { st.done.push(op); if (!res.kept.includes(op)) st.sure.add(op.id); });
    }
    return { status: 'done', cfg: o.cfg0 };
  }
  const _newStats = () => ({ written: 0, present: 0, deleted: 0, kept: 0, done: [], sure: new Set(), sent: false });
  // État RÉEL de la semaine sur le serveur (id → tâche). La requête peut partager
  // l'écouteur déjà ouvert sur la semaine et avoir un instant de retard : ce qui
  // contredit un lot enregistré est relu directement, en transaction.
  async function _realWeek(net, weekKey, st, ms) {
    const docs = new Map((await _readWeek(net, weekKey, ms)).map(t => [t.id, t]));
    const odd = st.done.filter(op => st.sure.has(op.id) && (op.del ? docs.has(op.id) : op.set ? !docs.has(op.id) : !_alreadyDone(docs.get(op.id) || {}, op)));
    for (let i = 0; i < odd.length; i += LOT_MAX) {
      const part = odd.slice(i, i + LOT_MAX);
      const now  = await net.step(db.runTransaction(tx => Promise.all(part.map(op => tx.get(_orgDoc(op.id))))
        .then(l => l.map(x => (x.exists ? x.data() : null)))), 0, ms);
      part.forEach((op, k) => { if (now[k]) docs.set(op.id, { ...now[k], id: op.id }); else docs.delete(op.id); });
    }
    return docs;
  }
  // Toutes les créations confirmées sont-elles bien là ? Rend les tâches relues.
  async function _confirmSets(net, weekKey, st) {
    const docs = await _realWeek(net, weekKey, st);
    const lost = st.done.filter(op => op.set && !docs.has(op.id));
    if (lost.length) throw new Error(lost.length + ' tâche(s) introuvable(s) après écriture, aucune ancienne tâche supprimée');
    return Array.from(docs.values());
  }
  // Une erreur ne prouve pas l'échec : l'état réel est relu (5 s au plus) et SEUL ce
  // qui est en base est compté. Rend le texte à afficher.
  async function _lotsFailure(e, weekKey, st, ops) {
    const cause = String(e.message || 'erreur').replace(/\.+$/, '');
    const none = e.halt ? '. Rien n\'a été modifié' : '';
    if (!ops.length || (e.halt && !st.sent)) return cause + none;
    const again = e.lost ? '. Vérifiez la semaine avant de relancer' : '. Relancez la même opération pour la terminer';
    let docs = null;
    try { docs = await _realWeek(_netRun(), weekKey, st, 5000); } catch (x) { /* état illisible : annoncé comme tel */ }
    if (!docs) return 'opération interrompue, état non vérifiable — ' + cause + again;
    const all = Array.from(docs.values());
    if (e.halt && !st.written && !st.deleted) {
      // Arrêt alors qu'un premier lot est parti sans réponse : était-il passé ?
      const me = _currentUserName(), sets = ops.filter(op => op.set);
      if (!sets.length) return cause + '. Aucune modification confirmée par cet appareil : vérifiez le résultat';
      if (!sets.some(op => all.some(c => op.same(c) && c.createdBy === me))) return cause + none;
    }
    const did = op => op.del ? !docs.has(op.id) : op.upd || op.was !== undefined ? docs.has(op.id) && _alreadyDone(docs.get(op.id), op) : all.some(c => op.same(c));
    const total = ops.filter(did).length;
    if (!total) return cause + (e.lost ? again : '');
    if (total === ops.length) return 'toutes les tâches sont traitées, mais la fin de l\'opération n\'est pas enregistrée — ' + cause + (e.lost ? again : '. Relancez pour vérifier');
    const kinds = [['set', 'créée(s)'], ['del', 'supprimée(s)'], ['upd', 'réinitialisée(s)']];
    const detail = kinds.map(([k, l]) => { const mine = ops.filter(op => op[k]); return mine.length ? mine.filter(did).length + ' sur ' + mine.length + ' ' + (k === 'del' && ops.some(op => op.set) ? 'ancienne(s) ' : '') + l : ''; }).filter(Boolean).join(', ');
    return 'opération incomplète, ' + detail + ' — ' + cause + again;
  }
  // Message d'échec, une fois l'arrêt signalé. soft : information, sans erreur.
  async function _failed(e, weekKey, st, ops, claim) {
    if (e.soft && !st.written && !st.deleted) { MX.syncEnd(); return MX.toast(e.message); }
    const [why] = await Promise.all([_lotsFailure(e, weekKey, st, ops), _claimAbandon(claim)]);
    MX.syncFail(); MX.toast('Erreur: ' + why, true);
  }

  // Opération groupée sur la semaine affichée.
  //   key    : destination réservée : un jour, ou « * » (toute la semaine)
  //   op     : identité de l'opération (mêmes choix = même opération)
  //   build(tâches du serveur, semaine, { resume, decision }) rend
  //            { sets, dels, upds, asks } ou lève _halt(message)
  //   after  : champs à écrire dans org_config à la fin, si tout est fait sans réserve
  //   say(st, plan) : message, ou [message, true] pour une réserve
  async function _bulk(o, decision) {
    const weekKey = decision ? decision.weekKey : _weekKey, lock = weekKey + '|' + o.key;
    if (_busyOps.has(lock)) {
      // Double clic sur la même opération : elle est déjà en cours, rien à dire.
      if (_busyOps.get(lock) !== o.op) MX.toast('Opération NON lancée : une autre est en cours sur « ' + _dayName(o.key) + ' ». Réessayez quand elle est terminée', true);
      return;
    }
    _busyOps.set(lock, o.op);
    MX.syncStart();
    const st = _newStats(), claim = _claimOf(weekKey, o.key, o.op);
    let ops = [];
    try {
      const net = _netRun();
      // Réservations lues AVANT les tâches : tout passage intercalé est vu au 1er lot.
      const snap   = await net.step(db.collection('org_config').doc(weekKey).get({ source: 'server' }));
      const resume = _claimStart(snap.exists ? (snap.data() || {}) : {}, claim);
      const plan   = o.build(await _readWeek(net, weekKey), weekKey, { resume, decision });
      if (plan.asks && plan.asks.length) {
        MX.syncEnd();
        return _askTasks({
          title: 'Tâches déjà copiées', sub: o.label || '', okLabel: 'Continuer', items: plan.asks,
          onOk: (shown, keep) => _bulk(o, { weekKey, shown, keep }),
          onCancel: () => MX.toast('Opération annulée : rien n\'a été modifié', true),
        });
      }
      const sets = plan.sets || [], rest = (plan.dels || []).concat(plan.upds || []);
      ops = sets.concat(rest);
      let added = 0;
      if (sets.length) {
        await _runLots({ net, weekKey, ops: sets, st, claim });
        const docs = await _confirmSets(net, weekKey, st);
        if (plan.extra) added = plan.extra(docs);
      }
      if (rest.length) await _runLots({ net, weekKey, ops: rest, st, claim });
      await _claimFinish(net, claim, o.after && !st.kept ? o.after : null);
      MX.syncEnd();
      const said = [].concat(o.say(st, plan, added));
      MX.toast(said[0], !!said[1]);
    } catch(e) {
      await _failed(e, weekKey, st, ops, claim);
    } finally { _busyOps.delete(lock); }
  }
  const _keptText = n => n + ' tâche(s) conservée(s) car modifiée(s) pendant l\'opération';

  // Copies dans un jour ou un créneau de la même semaine.
  //   src : [{ id, data }] ; inDest(tâche) : est à destination ;
  //   opt : { replace, resume, decision, anyTitle }
  // Une copie est reconnue par son ORIGINE (copiedFrom), où qu'elle soit et quel
  // que soit son état : renommée, déplacée ou terminée, elle n'est jamais refaite
  // en silence — question au responsable, ou rien à faire si c'est une reprise.
  // Comme avant, une tâche de même titre déjà à destination n'est pas copiée, sauf
  // si elle est la copie d'une AUTRE tâche de l'opération (homonymes).
  function _copyOps(prefix, weekKey, src, docs, inDest, opt) {
    const { replace, resume, decision, anyTitle } = opt;
    if (replace && !src.length) throw _halt('remplacement refusé : la source ne contient aucune tâche à copier');
    const byId = new Map(docs.map(t => [t.id, t])), srcIds = new Set(src.map(x => x.id));
    const there = docs.filter(inDest);
    const titles = new Set(replace || anyTitle ? [] : there.filter(t => !t.archivedFromActive && !srcIds.has(t.copiedFrom)).map(t => _normTitle(t.title)));
    const out = { sets: [], dels: [], asks: [], skipped: 0, refused: 0, series: 0 }, hold = new Set();
    src.forEach(x => {
      const id = prefix + _shortId(x.id);
      const family = t => t.copiedFrom === x.id && t.id.startsWith(id) && /^(?:_b)*$/.test(t.id.slice(id.length));
      const copies = docs.filter(t => family(t) || (t.copiedFrom === x.id && inDest(t)));
      const asIs   = copies.find(t => inDest(t) && !t.archivedFromActive && _normTitle(t.title) === _normTitle(x.data.title));
      const op = { id, set: { ...x.data, copiedFrom: x.id }, same: c => c.weekKey === weekKey && family(c) };
      if (resume && copies.length) { copies.forEach(t => hold.add(t.id)); out.skipped++; return; }
      if (replace) {
        const here = copies.find(t => family(t) && inDest(t));
        if (here) { hold.add(here.id); out.sets.push({ ...op, id: here.id, was: _print(here) }); return; }
      } else if (asIs) { out.skipped++; return; }
      const moved = copies.filter(t => !(replace && inDest(t)));
      if (moved.length) {
        if (!decision || !decision.shown.includes(x.id)) {
          const t = moved[0], state = [!inDest(t) ? 'déplacée' : '', t.archivedFromActive || t.done ? 'terminée' : '', _normTitle(t.title) !== _normTitle(x.data.title) ? 'renommée « ' + t.title + ' »' : ''].filter(Boolean).join(', ');
          out.asks.push({ key: x.id, t: x.data, why: 'Déjà copiée ici, puis ' + (state || 'modifiée') + '. La copier de nouveau ?' });
          return;
        }
        if (!decision.keep.includes(x.id)) { out.refused++; return; }
      } else if (titles.has(_normTitle(x.data.title))) { out.skipped++; return; }
      let free = id;
      while (byId.has(free)) free += '_b';
      out.sets.push({ ...op, id: free });
    });
    if (replace) {
      // Séries récurrentes et historique de leurs occurrences : jamais supprimés
      // par un remplacement (comme « Dupliquer la semaine »).
      const olds = there.filter(t => !hold.has(t.id));
      out.series = olds.filter(t => t.recurrence).length;
      out.dels = _delOps(olds.filter(t => !t.recurrence && !t.isException));
      const known = new Set(there.map(t => t.id));
      out.extra = now => now.filter(t => inDest(t) && !known.has(t.id) && !out.sets.some(op => op.same(t))).length;
    }
    return out;
  }
  // Fin commune des messages de copie : ce qui n'a pas été fait, et pourquoi.
  function _copyNotes(st, plan, added) {
    return [plan.skipped + st.present ? (plan.skipped + st.present) + ' déjà présente(s)' : '', plan.refused ? plan.refused + ' non recopiée(s) selon votre choix' : '',
      plan.series ? plan.series + ' série(s) récurrente(s) conservée(s)' : '', added ? added + ' ajoutée(s) entre-temps, conservée(s)' : ''].filter(Boolean).join(', ');
  }
  // Suppression : seulement si la tâche est restée identique (_print).
  function _delOps(tasks) {
    return tasks.map(t => ({ id: t.id, del: true, was: _print(t), trace: t }));
  }
  // Tâches hebdomadaires à reporter dans weekKey. Remonte semaine par semaine et
  // s'arrête à la première semaine initialisée (incluse). Une tâche présente OU
  // supprimée dans une semaine plus récente masque ses versions plus anciennes.
  // far : provient d'au-delà d'une semaine non initialisée. twin : tâche de même
  // titre et d'identité incertaine dans une semaine plus récente.
  // defs[i] : dernier état connu du contrôle par défaut i — on (présent), stopped
  // (arrêt confirmé), deleted (supprimé, trace) ou absent (manquant sans trace).
  // limit : aucune semaine initialisée en CARRY_LOOKBACK semaines alors que des
  // tâches plus anciennes existent. Lectures SERVEUR uniquement : hors ligne,
  // l'initialisation échoue au lieu de partir d'un cache incomplet.
  async function _collectCarryOver(weekKey, net) {
    const list = [], seen = new Set(), newer = [], defs = DEFAULT_ORG_TASKS.map(() => null);
    let wk = weekKey;
    for (let i = 0; i < CARRY_LOOKBACK; i++) {
      wk = _offsetWeekKey(wk, -1);
      const [snap, cfgSnap] = await net.step(Promise.all([
        db.collection('org_tasks').where('weekKey', '==', wk).get({ source: 'server' }),
        db.collection('org_config').doc(wk).get({ source: 'server' }),
      ]));
      const docs = snap.docs.map(d => ({ ...d.data(), id: d.id }));
      const f    = _weekFacts(docs, cfgSnap.exists ? (cfgSnap.data() || {}) : {});
      const roots = _weeklyRoots(docs);
      f.weekly.filter(t => roots.has(t.id) && (t.isDefault === false || _defaultKey(t) !== null)).forEach(t => {
        const root = roots.get(t.id), extra = _defaultKey(t) !== null;
        if (seen.has('c:' + _carryRoot(t)) || seen.has('c:' + root)) return;
        list.push({ t, root, key: 'c:' + root, from: wk, far: i > 0, extra, twin: newer.find(n => _maybeSame(n.t, t)) || null });
      });
      defs.forEach((d, k) => {
        if (d) return;
        const r = f.gone['d:' + k];
        const state = f.keys.has('d:' + k) || docs.some(t => _lookalike(t) === k) ? 'on'
          : r ? (r.stopped ? 'stopped' : 'deleted')
          : f.inUse || Object.values(f.gone).some(x => x.legacy && _lookalike(x) === k) ? 'absent' : null;
        if (state) defs[k] = { state, wk };
      });
      f.keys.forEach(k => seen.add(k));
      Object.keys(f.gone).forEach(k => seen.add(k));
      newer.push(...f.weekly.map(t => ({ t, wk })), ...Object.values(f.gone).filter(r => r.legacy).map(t => ({ t, wk, gone: true })));
      if (f.init) return { list, defs, limit: null };
    }
    const older = await net.step(db.collection('org_tasks').where('weekKey', '<', wk).orderBy('weekKey', 'desc').limit(1).get({ source: 'server' }));
    return { list, defs, limit: older.empty ? null : older.docs[0].data().weekKey };
  }
  const _shortWeek = wk => _weekLabel(wk).split('—')[0].trim();
  // decision (réponses du responsable à _askCarry) : { shown, keep, limitOk } —
  // identités demandées, identités à ajouter, limite acceptée. Tant qu'une
  // question reste sans réponse, rien n'est écrit et « confirm » est rendu.
  // Écriture par lots : les reports d'abord ; les contrôles par défaut et le
  // marqueur final « seed » ENSEMBLE, dans la dernière transaction, une fois les
  // reports relus sur le serveur. Coupure : aucun contrôle ni marqueur, la semaine
  // reste « non initialisée » et la relance n'ajoute que ce qui manque.
  async function _seedWeekOnce(weekKey, decision, run) {
    if (!weekKey || _isPastWeek(weekKey)) return { status: 'closed', added: 0 };
    run = run || { st: _newStats(), tries: 0, left: Infinity, ops: [] };
    try {
      const cfgRef = db.collection('org_config').doc(weekKey), net = _netRun();
      // Configuration AVANT les tâches : une duplication intercalée change
      // forcément l'état relu dans la transaction.
      const cfg0Snap = await net.step(cfgRef.get({ source: 'server' }));
      const weekSnap = await net.step(db.collection('org_tasks').where('weekKey', '==', weekKey).get({ source: 'server' }));
      const existing = weekSnap.docs.map(d => ({ ...d.data(), id: d.id }));
      const cfg0     = cfg0Snap.exists ? (cfg0Snap.data() || {}) : {};
      if (_isWeekClosedCfg(cfg0)) return { status: 'closed', added: 0 };
      if (cfg0.seed) return { status: 'already', added: 0 };
      if (existing.some(t => t.isDefault === true)) return { status: 'existing', added: 0 };
      const now   = _weekFacts(existing, cfg0);
      const gone  = Object.values(now.gone);
      const carry = await _collectCarryOver(weekKey, net);
      const dec   = decision || { shown: [], keep: [], limitOk: false };
      const HERE  = 'La semaine à initialiser contient déjà une tâche de même titre, sans identité : la même tâche, ou une autre ?';
      const GONE  = 'Une tâche de même titre a été supprimée de la semaine à initialiser : la même tâche, ou une autre ?';
      const MISS  = 'Absente de la semaine déjà préparée : peut-être supprimée volontairement, l\'application ne peut pas le savoir.';
      const items = [];
      carry.list.filter(c => !now.keys.has(c.key) && !now.gone[c.key]).forEach(c => {
        const like = _lookalike(c.t) !== null;
        const why = c.extra ? `Contrôle par défaut présent plusieurs fois en ${_shortWeek(c.from)} : double à ne pas reprendre, ou tâche distincte à garder en plus ?`
          : now.weekly.some(t => _maybeSame(t, c.t)) ? HERE
          : gone.some(r => _maybeSame(r, c.t)) ? GONE
          : like ? 'Même titre qu\'un contrôle par défaut, sans identité : simple copie du contrôle (ne pas ajouter), ou tâche distincte à garder en plus ?'
          : c.twin ? `Une tâche de même titre ${c.twin.gone ? 'a été supprimée de' : 'existe aussi en'} ${_shortWeek(c.twin.wk)} : la même tâche, ou une autre ?`
          : c.far ? 'Une semaine plus récente n\'a pas été initialisée : tâche simplement non reportée, ou supprimée volontairement ? L\'application ne peut pas le savoir.'
          : now.inUse ? MISS : null;
        items.push({ ...c, why });
      });
      const stopped = [];
      DEFAULT_ORG_TASKS.forEach((t, i) => {
        const key = 'd:' + i, d = carry.defs[i];
        if (now.keys.has(key) || now.gone[key]) return;
        const here = existing.some(x => _lookalike(x) === i);
        if (!here && d && d.state === 'stopped') return stopped.push(i);
        const why = here ? HERE
          : gone.some(r => r.legacy && _lookalike(r) === i) ? GONE
          : d && d.state === 'deleted' ? `Supprimé en ${_shortWeek(d.wk)}. L'ajouter de nouveau, ou l'arrêter aussi pour les semaines suivantes ?`
          : d && d.state === 'absent' ? `Absent de ${_shortWeek(d.wk)}, sans trace de suppression : supprimé avec une ancienne version, ou jamais créé ? L'application ne peut pas le savoir.`
          : now.inUse ? MISS : null;
        items.push({ t, i, key, why, stop: !here });
      });
      const asks = items.filter(x => x.why);
      if (asks.some(x => !dec.shown.includes(x.key)) || (carry.limit && !dec.limitOk)) {
        const sure = items.filter(x => !x.why);
        return { status: 'confirm', added: 0, weekKey, asks, limit: carry.limit,
          near: sure.filter(x => x.root).length, defaults: sure.filter(x => !x.root).length };
      }
      const accepted  = items.filter(x => !dec.shown.includes(x.key) || dec.keep.includes(x.key));
      const recurring = accepted.filter(x => x.root);
      items.filter(x => x.stop && !accepted.includes(x)).forEach(x => stopped.push(x.i));
      const from = recurring.length ? recurring[0].from : _offsetWeekKey(weekKey, -1);
      const name = _currentUserName();
      const plan = [];
      accepted.filter(x => !x.root).forEach(({ i, key }) => {
        plan.push({ kind: 'd', key, id: `seed_${weekKey}_d${i}`, data: _defaultDoc(i, weekKey, name) });
      });
      recurring.forEach(({ t, key, root: seedRoot }, i) => {
        plan.push({ kind: 'c', key, id: `seed_${weekKey}_c_${seedRoot}`, data: {
          title: t.title, description: t.description || '', category: t.category || 'autre',
          type: 'hebdomadaire', weekKey, done: false, status: 'todo',
          doneBy: null, doneAt: null, comment: null,
          assignedTo: t.assignedTo || null, priority: t.priority || 'normale',
          createdBy: t.createdBy || name, createdAt: FV.serverTimestamp(),
          order: DEFAULT_ORG_TASKS.length + i, isDefault: false, seedRoot,
        } });
      });
      const skipped0 = DEFAULT_ORG_TASKS.length + carry.list.length - plan.length;
      const again = () => {
        // Un autre appareil a écrit : tout relire. Abandon seulement si RIEN n'avance.
        run.tries = plan.length < run.left ? 0 : run.tries + 1; run.left = plan.length;
        if (run.tries > _MAX_RETRY) throw new Error('semaine modifiée en même temps par un autre appareil, réessayez');
        return _seedWeekOnce(weekKey, decision, run);
      };
      // Dernière transaction : marqueur + contrôles + reports qui tiennent encore.
      const room  = LOT_MAX - 1 - plan.filter(p => p.kind === 'd').length;
      const early = plan.filter(p => p.kind === 'c').slice(0, Math.max(0, recurring.length - room));
      const last  = plan.filter(p => !early.includes(p));
      let cfgSeen = cfg0;
      run.ops = plan.map(p => ({ id: p.id, set: p.data, same: c => c.weekKey === weekKey && _taskKey(c) === p.key }));
      if (early.length) {
        const o = { net, weekKey, st: run.st, rev: true, cfg0,
          ops: early.map(p => run.ops[plan.indexOf(p)]),
          stop: cfg => _isWeekClosedCfg(cfg) ? 'closed' : cfg.seed ? 'already' : null };
        const r = await _runLots(o);
        if (r.status === 'stale') return await again();
        if (r.status === 'closed' && run.st.written) throw new Error(CLOSED_MID);
        if (r.status !== 'done') return { status: r.status, added: run.st.written };
        await _confirmSets(net, weekKey, run.st);
        cfgSeen = r.cfg;
      }
      const res = await net.step(db.runTransaction(async tx => {
        net.alive();
        // Toutes les lectures AVANT toute écriture.
        const cfgSnap = await tx.get(cfgRef);
        const snaps   = await Promise.all(last.map(p => tx.get(db.collection('org_tasks').doc(p.id))));
        net.alive();
        const cfg = cfgSnap.exists ? (cfgSnap.data() || {}) : {};
        if (_isWeekClosedCfg(cfg)) return { status: 'closed', added: 0 };
        if (cfg.seed) return { status: 'already', added: 0 };
        if (_weekStamp(cfg) !== _weekStamp(cfgSeen)) return { status: 'stale' };
        const todo = last.filter((p, i) => !snaps[i].exists && !(cfg.removed || {})[p.key]);
        const removed = {};
        stopped.forEach(i => { removed['d:' + i] = { title: DEFAULT_ORG_TASKS[i].title, legacy: false, stopped: true, by: name }; });
        tx.set(cfgRef, { seed: {
          v: SEED_VERSION, at: FV.serverTimestamp(), by: name, from,
          defaults: todo.filter(p => p.kind === 'd').length,
          carried:  todo.filter(p => p.kind === 'c').length + run.st.written,
          skipped:  skipped0 + (last.length - todo.length),
          kept:     existing.length,
        }, ...(stopped.length ? { removed } : {}) }, { merge: true });
        todo.forEach(p => tx.set(db.collection('org_tasks').doc(p.id), p.data));
        return { status: 'seeded', added: todo.length + run.st.written, stopped: stopped.length };
      }), last.length);
      if (res.status === 'closed' && run.st.written) throw new Error(CLOSED_MID);
      return res.status === 'stale' ? await again() : res;
    } catch(e) {
      console.warn('[OrgResp] seed:', e.message);
      return { status: 'error', added: run.st.written, error: await _lotsFailure(e, weekKey, run.st, run.ops) };
    }
  }
  function _defaultDoc(i, weekKey, name) {
    return { ...DEFAULT_ORG_TASKS[i], weekKey, done: false, status: 'todo',
      doneBy: null, doneAt: null, comment: null,
      assignedTo: null, priority: 'normale',
      createdBy: name, createdAt: FV.serverTimestamp(), order: i, isDefault: true };
  }
  // « Lancer » / « Passer à la semaine suivante » : affiche la semaine suivante
  // puis annonce le résultat RÉEL de son initialisation (jamais de succès avant
  // la fin de l'écriture, ni en cas d'échec).
  async function _openNextWeek(okMsg) {
    MX.closeModal();
    MX.syncStart();
    _announceSeed(await _nextWeek({ initialize: true }), {
      ok:     () => okMsg,
      closed: () => MX.toast('Semaine passée ou clôturée : affichée sans aucun ajout'),
      error:  r => 'Semaine suivante NON initialisée : ' + (r.error || 'erreur') + ' — réessayez avec « Initialiser la semaine »',
    });
  }
  function _announceSeed(r, msg) {
    if (r.status === 'error') { MX.syncFail(); return MX.toast(msg.error(r), true); }
    MX.syncEnd();
    if (r.status === 'confirm') return _askCarry(r, msg);
    if (r.status === 'closed') return msg.closed();
    MX.toast(msg.ok(r) + (r.stopped ? ` — ${r.stopped} contrôle${r.stopped > 1 ? 's' : ''} arrêté${r.stopped > 1 ? 's' : ''} (voir « Rétablir »)` : ''));
  }
  // Questions tâche par tâche : aucune réponse précochée, validation refusée tant
  // qu'il en manque une. items : { key, t, why, info, no }.
  function _askTasks({ title, sub, head, foot, items, okLabel, onOk, onCancel }) {
    MX.showModal({
      title, sub: MX.esc(sub), noAutoClose: true,
      body: `<div class="or-dup-options" id="or-carry-dlg" style="font-size:13px;color:var(--text2);line-height:1.5">
        ${head || ''}
        ${items.length ? `<p>Pour chaque tâche ci-dessous, choisissez : l'application ne peut pas décider à votre place.</p>` : ''}
        ${items.length > 2 ? `<div style="display:flex;gap:8px;flex-wrap:wrap">${[['1', 'Tout ajouter'], ['0', 'Ne rien ajouter']].map(([v, l]) => `<button type="button" class="or-btn-secondary or-ask-all" onclick="document.querySelectorAll('#or-carry-dlg .or-ask-in[value=&quot;${v}&quot;]').forEach(function(x){x.checked=true})">${l}</button>`).join('')}</div>` : ''}
        ${items.map((x, n) => `<div class="or-carry-item" data-key="${MX.esc(x.key)}" style="border:1px solid var(--border1);border-radius:8px;padding:8px 10px;overflow-wrap:anywhere">
          <strong>${MX.esc(x.t.title)}</strong>${x.t.description ? ' — ' + MX.esc(x.t.description) : ''}${x.info ? ` <small>(${MX.esc(x.info)})</small>` : ''}
          <div style="font-size:12px;margin:2px 0 6px">${MX.esc(x.why)}</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">${[['1', 'Ajouter'], ['0', x.no || 'Ne pas ajouter']].map(([v, l]) => `<label class="or-checkbox"><input type="radio" class="or-ask-in" name="or-ask-${n}" value="${v}"><span>${l}</span></label>`).join('')}</div>
        </div>`).join('')}
        ${foot || ''}
        <p>Rien n'est enregistré tant que vous n'avez pas validé.</p>
      </div>`,
      actions: [
        { label: okLabel, cls: 'primary-btn', fn: () => {
          const rows = Array.from(document.querySelectorAll('#or-carry-dlg .or-carry-item'));
          const ans  = rows.map(el => (el.querySelector('.or-ask-in:checked') || {}).value);
          const left = ans.filter(v => v === undefined).length;
          if (left) {
            rows[ans.indexOf(undefined)].scrollIntoView({ block: 'center' });
            return MX.toast(`Choix manquant pour ${left} tâche${left > 1 ? 's' : ''} : rien n'est enregistré`, true);
          }
          MX.closeModal();
          onOk(items.map(x => x.key), items.filter((x, n) => ans[n] === '1').map(x => x.key));
        } },
        { label: 'Annuler', cls: 'cancel', fn: () => { MX.closeModal(); onCancel(); } }
      ]
    });
  }
  function _askCarry(r, msg) {
    const auto = [r.defaults ? `${r.defaults} contrôle${r.defaults > 1 ? 's' : ''} par défaut` : '', r.near ? `${r.near} tâche${r.near > 1 ? 's' : ''} de la semaine précédente` : ''].filter(Boolean).join(' et ');
    _askTasks({
      title: r.limit ? 'Report incomplet : limite de ' + CARRY_LOOKBACK + ' semaines' : 'Tâches hebdomadaires à confirmer',
      sub:   _weekLabel(r.weekKey),
      head:  r.limit ? `<p id="or-carry-limit" style="color:var(--red)"><strong>Aucune semaine initialisée n'a été trouvée dans les ${CARRY_LOOKBACK} semaines précédentes.</strong> Les tâches hebdomadaires de ${MX.esc(_weekLabel(r.limit))} et des semaines antérieures ne seront PAS reportées. Elles restent consultables dans leur semaine et devront être recréées si besoin.</p>` : '',
      foot:  auto ? `<p id="or-carry-auto">Ajout automatique en plus : ${auto}.</p>` : '',
      items: r.asks.map(x => ({ ...x, info: x.root ? [_shortWeek(x.from)].concat(x.t.assignedTo || []).join(' · ') : 'contrôle par défaut', no: x.stop ? 'Ne pas ajouter et arrêter ce contrôle' : null })),
      okLabel: 'Initialiser',
      onOk: async (shown, keep) => {
        MX.syncStart();
        _announceSeed(await _seedWeek(r.weekKey, { shown, keep, limitOk: !!r.limit }), msg);
      },
      onCancel: () => MX.toast('Semaine NON initialisée : aucune tâche ajoutée', true),
    });
  }
  // Contrôles par défaut arrêtés : toujours signalés, rétablis d'un clic.
  function _stoppedBannerHtml() {
    if (!_tasksReady || !_cfgReady || !_weekKey || _isPastWeek(_weekKey)) return '';
    const off = DEFAULT_ORG_TASKS.map((t, i) => i).filter(i => (_weekRemoved['d:' + i] || {}).stopped && !_tasks.some(t => _defaultKey(t) === i));
    if (!off.length) return '';
    return `<div class="or-init-banner or-stopped-banner">
      <i class="fas fa-circle-pause or-init-ico"></i>
      <div class="or-init-txt"><strong>Contrôles par défaut arrêtés</strong> (non recréés les semaines suivantes) : ${off.map(i => MX.esc(DEFAULT_ORG_TASKS[i].title)).join(', ')}.</div>
      ${off.map(i => `<button type="button" class="or-init-btn" onclick="MX.Pages.OrgResp._restoreDefault(${i},this)">Rétablir${off.length > 1 ? ' « ' + MX.esc(DEFAULT_ORG_TASKS[i].title) + ' »' : ''}</button>`).join('')}
    </div>`;
  }
  async function _restoreDefault(i, btn) {
    const wk = _weekKey, key = 'd:' + i;
    if (!DEFAULT_ORG_TASKS[i] || _isPastWeek(wk)) return MX.toast('Semaine passée : aucune modification possible', true);
    if (btn) btn.disabled = true;
    MX.syncStart();
    try {
      const cfgRef = db.collection('org_config').doc(wk), ref = db.collection('org_tasks').doc(`seed_${wk}_d${i}`), net = _netRun();
      await net.step(db.runTransaction(async tx => {
        const cfgSnap = await tx.get(cfgRef), snap = await tx.get(ref);
        net.alive();
        const cfg = cfgSnap.exists ? (cfgSnap.data() || {}) : {};
        if (_isWeekClosedCfg(cfg)) throw new Error('semaine clôturée');
        if (!((cfg.removed || {})[key] || {}).stopped) return; // déjà rétabli (autre appareil)
        tx.set(snap.exists ? db.collection('org_tasks').doc() : ref, _defaultDoc(i, wk, _currentUserName()));
        tx.set(cfgRef, { removed: { [key]: null } }, { merge: true });
      }));
      MX.syncEnd();
      MX.toast('Contrôle rétabli ✓');
    } catch(e) { if (btn) btn.disabled = false; MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }
  // Bouton « Initialiser la semaine » (semaine affichée).
  async function _initWeek(btn) {
    const wk = _weekKey;
    if (_isPastWeek(wk)) return MX.toast('Semaine passée : aucune modification possible', true);
    if (_isWeekInitialized()) return MX.toast('Semaine déjà initialisée');
    if (btn) btn.disabled = true;
    MX.syncStart();
    const r = await _seedWeek(wk);
    if (btn) btn.disabled = false;
    _announceSeed(r, {
      ok:     x => x.status !== 'seeded' ? 'Semaine déjà initialisée'
        : x.added ? `Semaine initialisée ✓ — ${x.added} tâche${x.added > 1 ? 's' : ''} ajoutée${x.added > 1 ? 's' : ''}`
        : 'Semaine initialisée ✓ — tâches déjà présentes, rien à ajouter',
      closed: () => MX.toast('Semaine passée : aucune modification possible', true),
      error:  x => 'Initialisation impossible : ' + (x.error || 'erreur'),
    });
  }
  function _initBannerHtml() {
    if (!_canInitWeek(_weekKey)) return _stoppedBannerHtml();
    const kept = _tasks.length;
    return `<div class="or-init-banner" data-week="${MX.esc(_weekKey)}">
      <i class="fas fa-circle-info or-init-ico"></i>
      <div class="or-init-txt"><strong>Semaine non initialisée.</strong> Les ${DEFAULT_ORG_TASKS.length} tâches de contrôle hebdomadaires et le report des tâches hebdomadaires de la semaine précédente ne sont pas encore créés.${kept ? ` Les ${kept} tâche${kept > 1 ? 's' : ''} déjà présente${kept > 1 ? 's' : ''} ser${kept > 1 ? 'ont conservées' : 'a conservée'} telle${kept > 1 ? 's' : ''} quelle${kept > 1 ? 's' : ''}.` : ''}</div>
      <button type="button" class="or-init-btn" onclick="MX.Pages.OrgResp._initWeek(this)"><i class="fas fa-wand-magic-sparkles"></i> Initialiser la semaine</button>
    </div>`;
  }

  // ── SUBSCRIPTIONS ──
  function _subscribe(weekKey, opts) {
    _weekSeed = null; _weekRemoved = {}; _genSeen = null; _tasksReady = false; _cfgReady = false;
    if (_unsub)        { _unsub();        _unsub        = null; }
    if (_unsubCfg)     { _unsubCfg();     _unsubCfg     = null; }
    if (_unsubInts)    { _unsubInts();    _unsubInts    = null; }
    if (_unsubPmpInts) { _unsubPmpInts(); _unsubPmpInts = null; }
    if (_unsubRecur)   { _unsubRecur();   _unsubRecur   = null; }
    if (_unsubPrio)    { _unsubPrio();    _unsubPrio    = null; }
    _interventions = [];
    _pmpInts       = [];

    // Listen to tasks
    try {
      _unsub = db.collection('org_tasks')
        .where('weekKey', '==', weekKey)
        .onSnapshot(
          snap => {
            _tasks = snap.docs
              .map(d => ({ id: d.id, ...d.data() }))
              .sort((a, b) => (a.order ?? 999) - (b.order ?? 999));
            _tasksReady = true;
            if (!_inHistory) _doRender();
          },
          err => _onFirestoreError(err, 'subscribe-tasks')
        );
    } catch(e) { _onFirestoreError(e, 'subscribe-tasks-setup'); }

    // Listen to slot config
    try {
      _unsubCfg = db.collection('org_config').doc(weekKey)
        .onSnapshot(
          snap => {
            const cfgData = snap.exists ? snap.data() : {};
            _slotConfig = cfgData.slotConfig || {};
            _slotNames  = cfgData.slotNames  || {};
            _weekSeed   = cfgData.seed || null;
            _weekRemoved = cfgData.removed || {};
            if (!snap.metadata || !snap.metadata.fromCache) _genSeen = cfgData.busyGen || {};
            _cfgReady   = true;
            if (!_inHistory) _doRender();
          },
          err => console.warn('[OrgResp] cfg:', err.message)
        );
    } catch(e) { console.warn('[OrgResp] cfg-setup:', e.message); }

    // Listen to interventions for this week (real-time, bidirectional)
    const weekDates = _weekKeyToDates(weekKey);
    const _toDS     = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
    const weekStart = _toDS(weekDates[0]);
    const weekEnd   = _toDS(weekDates[6]);

    try {
      _unsubInts = db.collection('interventions')
        .where('startDate', '>=', weekStart)
        .where('startDate', '<=', weekEnd)
        .onSnapshot(
          snap => {
            _interventions = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(d => !d.inTrash);
            if (!_inHistory) _doRender();
          },
          err => console.warn('[OrgResp] interventions:', err.message)
        );
    } catch(e) { console.warn('[OrgResp] interventions-setup:', e.message); }

    try {
      _unsubPmpInts = db.collection('pmp_interventions')
        .where('dueDate', '>=', weekStart)
        .where('dueDate', '<=', weekEnd)
        .onSnapshot(
          snap => {
            _pmpInts = snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(d => !d.inTrash);
            if (!_inHistory) _doRender();
          },
          err => console.warn('[OrgResp] pmp-ints:', err.message)
        );
    } catch(e) { console.warn('[OrgResp] pmp-ints-setup:', e.message); }

    // Listen to recurrence "origin" tasks — valables pour TOUTES les semaines,
    // indépendamment de weekKey (une tâche créée semaine N doit générer ses
    // occurrences aux semaines N+1, N+2, ... à la volée, sans jamais écrire
    // de doublon en base — voir _virtualOccurrences).
    try {
      _unsubRecur = db.collection('org_tasks')
        .where('recurrence', 'in', ['daily', 'weekly', 'monthly'])
        .onSnapshot(
          snap => {
            _recurOrigins = snap.docs
              .map(d => ({ id: d.id, ...d.data() }))
              .filter(t => !t.archivedFromActive);
            if (!_inHistory) _doRender();
          },
          err => console.warn('[OrgResp] recur-origins:', err.message)
        );
    } catch(e) { console.warn('[OrgResp] recur-origins-setup:', e.message); }

    // Priorités personnalisables (org_config/priorities) — doc unique,
    // indépendant de weekKey. Seedé une seule fois avec les valeurs par
    // défaut (rouge/vert/bleu) si le document n'existe pas encore du tout ;
    // une config existante, même vidée volontairement par un responsable,
    // n'est jamais réécrasée.
    try {
      _unsubPrio = db.collection('org_config').doc('priorities')
        .onSnapshot(
          snap => {
            if (!snap.exists) {
              _prioLevels = DEFAULT_PRIO_LEVELS;
              db.collection('org_config').doc('priorities')
                .set({ levels: DEFAULT_PRIO_LEVELS }, { merge: true })
                .catch(() => {});
            } else {
              const data = snap.data() || {};
              _prioLevels = Array.isArray(data.levels) ? data.levels : [];
            }
            if (!_inHistory) _doRender();
          },
          err => console.warn('[OrgResp] prio-config:', err.message)
        );
    } catch(e) { console.warn('[OrgResp] prio-config-setup:', e.message); }

    // Load templates once
    db.collection('org_templates').get()
      .then(snap => { _templates = snap.docs.map(d => ({ id: d.id, ...d.data() })); })
      .catch(e => console.warn('[OrgResp] templates:', e.message));

    // Consultation : AUCUNE écriture. Seule une création explicite
    // (opts.initialize, boutons Lancer / Passer) initialise la semaine ; le
    // résultat est rendu à l'appelant, qui l'annonce (_openNextWeek).
    return _shouldInitWeek(weekKey, opts) ? _seedWeek(weekKey) : null;
  }

  // ── ENTRY POINT ──
  function render() {
    if (!MX.Auth.canSeeAll()) {
      const mc = document.getElementById('main-content');
      if (mc) mc.innerHTML = `<div class="or-page"><div class="or-empty-state"><i class="fas fa-lock" style="font-size:32px;color:var(--text3)"></i><div>Accès réservé aux responsables</div></div></div>`;
      return;
    }
    const who = _viewIdentity();
    if (who !== _viewSessionKey) { _resetViewState(); _viewSessionKey = who; }
    _inHistory  = false;
    _weekOffset = 0;
    _weekKey    = _getWeekKey(new Date());
    if (!_tab) _tab = 'planning';
    _subscribe(_weekKey);
  }

  function _doRender() {
    const mc = document.getElementById('main-content');
    if (!mc) return;
    // Les écouteurs restent actifs hors du module : ne JAMAIS réafficher
    // Organisation Responsable par-dessus une autre page.
    if (MX.state && MX.state.currentPage !== 'org-resp') return;
    // Compte changé sans déconnexion (ex. Administrateur → profil PIN) :
    // repasser par render() (contrôle d'accès + état remis à zéro).
    if (_viewIdentity() !== _viewSessionKey) { render(); return; }
    try {
      if (_tab === 'tasks') _renderKanban(mc);
      // Vue simplifiée (À FAIRE / FAIT) : module d'affichage séparé
      // (org-resp-simple.js) alimenté par _allPlanItems() — même source et
      // même ordre que le Planning, qui reste inchangé.
      else if (_cpView === 'simple' && MX.Pages.OrgRespSimple) MX.Pages.OrgRespSimple.render(mc, _simpleApi());
      else _renderPlanning(mc);
    } catch(e) {
      console.error('[OrgResp] render error:', e);
      mc.innerHTML = `<div class="or-page"><div class="or-empty-state"><i class="fas fa-triangle-exclamation"></i><div>Erreur: ${MX.esc(e.message)}</div></div></div>`;
    }
  }

  // ═══════════════════════════════════════════════════════
  //  PLANNING VIEW — PREMIUM GRID V2
  // ═══════════════════════════════════════════════════════
  function _renderPlanning(mc) {
    const weekDates   = _weekKeyToDates(_weekKey);
    const isCurrentWk = _isCurrentWeek();
    const todayDayId  = _todayDayId();

    const planTasks = _allPlanItems();
    const planDone  = planTasks.filter(t => t.done).length;
    const planTotal = planTasks.length;
    const kbTasks   = _tasks.filter(t => !t.archivedFromActive && !t.dayId);
    const kbDone    = kbTasks.filter(t => t.done).length;

    const wParts = _weekKey.split('_W');
    const wNum   = parseInt(wParts[1]);
    const fmt    = x => x.toLocaleDateString('fr-FR', { day: '2-digit', month: '2-digit' });
    const wRange = `${fmt(weekDates[0])} → ${fmt(weekDates[6])} ${wParts[0]}`;

    let h = `<div class="or-cp-wrap">`;

    // ── HEADER ──
    h += `<div class="or-cp-header">
      <div class="or-cp-hdr-left">
        <i class="fas fa-users-gear or-cp-title-ico"></i>
        <div>
          <div class="or-cp-title">Organisation Responsable</div>
          <div class="or-cp-subtitle">Organisation hebdomadaire des équipes techniques</div>
        </div>
      </div>
      <div class="or-cp-hdr-center">
        <button class="or-cp-nav-btn" onclick="MX.Pages.OrgResp._prevWeek()" title="Semaine précédente"><i class="fas fa-chevron-left"></i></button>
        <div class="or-cp-week-badge">
          <div class="or-cp-week-num">Semaine ${wNum} ${isCurrentWk ? '<span class="or-cp-week-cur-tag">● En cours</span>' : ''}</div>
          <div class="or-cp-week-dates">${wRange}</div>
        </div>
        <button class="or-cp-nav-btn" onclick="MX.Pages.OrgResp._nextWeek()" title="Semaine suivante"><i class="fas fa-chevron-right"></i></button>
        ${!isCurrentWk ? `<button class="or-cp-cal-btn" onclick="MX.Pages.OrgResp._goToCurrentWeek()" title="Aujourd'hui"><i class="fas fa-house"></i></button>` : ''}
      </div>
      <div class="or-cp-hdr-right">
        <button class="or-cp-hbtn-icon" onclick="MX.Pages.OrgResp.renderHistory()" title="Historique"><i class="fas fa-clock-rotate-left"></i></button>
      </div>
    </div>`;

    // ── ACTION BAR 1 ──
    h += `<div class="or-cp-actions-bar">
      <button class="or-cp-ab-btn or-cp-ab-btn--primary" onclick="MX.Pages.OrgResp.openAddFromHeader()">
        <i class="fas fa-plus"></i> Nouvelle tâche
      </button>
      <div class="or-cp-ab-sep"></div>
      <button class="or-cp-ab-btn" onclick="MX.Pages.OrgResp.openDuplicateDay('')">
        <i class="fas fa-calendar-day"></i> Copier une journée
      </button>
      <button class="or-cp-ab-btn" onclick="MX.Pages.OrgResp.openDuplicateWeek()">
        <i class="fas fa-calendar-week"></i> Copier une semaine
      </button>
      <div class="or-cp-ab-sep"></div>
      <button class="or-cp-ab-btn" onclick="MX.Pages.OrgResp.openTemplateApply('')">
        <i class="fas fa-book-open"></i> Bibliothèque de modèles
      </button>
      <button class="or-cp-ab-btn" onclick="MX.Pages.OrgResp._openCreateTemplate()">
        <i class="fas fa-bookmark"></i> Créer un modèle
      </button>
    </div>`;

    // Bandeau « Semaine non initialisée » (bouton explicite)
    h += _initBannerHtml();

    // ── ACTION BAR 2 ──
    h += `<div class="or-cp-actions-bar or-cp-actions-bar--2">
      <button class="or-cp-ab-btn or-cp-ab-btn--launch" onclick="MX.Pages.OrgResp._doLaunchWeek()">
        <i class="fas fa-play"></i> Lancer une nouvelle semaine
      </button>
      <button class="or-cp-ab-btn or-cp-ab-btn--close" onclick="MX.Pages.OrgResp._doCloseWeek()">
        <i class="fas fa-forward-step"></i> Passer à la semaine suivante
      </button>
      <button class="or-cp-ab-btn or-cp-ab-btn--reset" onclick="MX.Pages.OrgResp._doResetValidations()">
        <i class="fas fa-rotate-left"></i> Réinitialiser validations
      </button>
      <div style="flex:1"></div>
      <span style="font-size:11px;color:var(--text3)">${planDone}/${planTotal} validées cette semaine</span>
    </div>`;

    // ── LÉGENDE PRIORITÉS + COMPTEUR ──
    h += _cpRenderPrioLegend(planTasks);

    // ── KPI ROW ──
    h += _cpRenderKpiRow(planTasks, planDone, planTotal);

    // ── VIEW TABS ──
    h += `<div class="or-cp-view-tabs">
      <button class="or-tab${_cpView === 'planning' ? ' or-tab--active' : ''}" onclick="MX.Pages.OrgResp._setCpView('planning')">
        <i class="fas fa-calendar-days"></i> Vue Planning
        ${planTotal > 0 ? `<span class="or-tab-cnt">${planDone}/${planTotal}</span>` : ''}
      </button>
      <button class="or-tab${_cpView === 'timeline' ? ' or-tab--active' : ''}" onclick="MX.Pages.OrgResp._setCpView('timeline')">
        <i class="fas fa-timeline"></i> Vue Timeline
      </button>
      <button class="or-tab or-tab--simple" onclick="MX.Pages.OrgResp._setCpView('simple')">
        <i class="fas fa-list-check"></i> Vue simplifiée
      </button>
      <button class="or-tab" onclick="MX.Pages.OrgResp._setTab('tasks')">
        <i class="fas fa-box-archive"></i> Modèles de tâches
        ${kbTasks.length > 0 ? `<span class="or-tab-cnt">${kbTasks.length}</span>` : ''}
      </button>
    </div>`;

    // ── BODY WRAP ──
    h += `<div class="or-cp-body-wrap-v2">`;

    if (_cpView === 'timeline') {
      h += _cpRenderTimeline(weekDates, isCurrentWk, todayDayId);
    } else {
      h += `<div class="or-cp-grid-area"><div class="or-cp-grid">`;
      MX.DAYS.forEach((day, idx) => { h += _cpRenderDayColumn(day, idx, weekDates, isCurrentWk, todayDayId); });
      h += `</div></div>`;
    }

    h += _cpRenderSidebar(planTasks, planDone, planTotal);
    h += `</div>`; // .or-cp-body-wrap-v2
    h += `</div>`; // .or-cp-wrap
    mc.innerHTML = h;
  }

  // ── LÉGENDE PRIORITÉS (personnalisable) + COMPTEUR ── (maquette)
  function _cpRenderPrioLegend(planTasks) {
    const counts = {};
    planTasks.forEach(t => { const id = _effPriority(t); if (id) counts[id] = (counts[id] || 0) + 1; });
    const levels = _sortedPrioLevels();
    return `<div class="or-prio-legend">
      ${levels.map(lvl => {
        const bg = _prioBg(lvl.color);
        return `<div class="or-prio-legend-card" style="--prio-color:${lvl.color};--prio-bg:${bg}">
          <span class="or-prio-legend-dot"></span>
          <span class="or-prio-legend-lbl">${MX.esc(lvl.label)}</span>
          <span class="or-prio-legend-cnt">${counts[lvl.id] || 0}</span>
        </div>`;
      }).join('')}
      <div class="or-prio-legend-card or-prio-legend-card--total">
        <i class="fas fa-list-check"></i>
        <span class="or-prio-legend-lbl">Tâches cette semaine</span>
        <span class="or-prio-legend-cnt">${planTasks.length}</span>
      </div>
      <button type="button" class="or-prio-legend-cfg" onclick="MX.Pages.OrgResp.openPriorityConfig()" title="Configurer les priorités">
        <i class="fas fa-gear"></i>
      </button>
    </div>`;
  }

  // ── KPI ROW ──
  function _cpRenderKpiRow(planTasks, planDone, planTotal) {
    const interventions = planTasks.filter(t => t.itemType === 'intervention').length;
    const pmps          = planTasks.filter(t => t.itemType === 'pmp').length;
    const reunions      = planTasks.filter(t => t.itemType === 'reunion').length;
    const uniqueTechs   = [...new Set(planTasks.filter(t => t.assignedTo).map(t => t.assignedTo))].length;
    const totalDur      = planTasks.reduce((s, t) => s + (t.duration || 0), 0);
    // "Urgences" = tâches dont la priorité est le premier niveau configuré
    // (ordre croissant) — par convention celui de plus haute sévérité.
    const topPrioId     = _sortedPrioLevels()[0] ? _sortedPrioLevels()[0].id : null;
    const urgents       = topPrioId ? planTasks.filter(t => _effPriority(t) === topPrioId && !t.done).length : 0;
    const pct           = planTotal ? Math.round(planDone / planTotal * 100) : 0;
    const pctC          = pct >= 80 ? '#10B981' : pct >= 40 ? '#F59E0B' : '#EF4444';
    const durStr        = totalDur > 0 ? `${Math.floor(totalDur/60)}h${totalDur%60>0?String(totalDur%60).padStart(2,'0'):''}` : '—';
    const matinT        = planTasks.filter(t => t.slot === 'matin');

    const cards = [
      { emoji:'📋', val:planTotal,       lbl:'Feuille de route',  sub:`${planDone} éléments validés`,               c:pctC                          },
      { emoji:'🔴', val:interventions,   lbl:'Interventions',     sub:interventions>0?'à planifier':'aucune',        c:interventions>0?'#EF4444':'#10B981' },
      { emoji:'🔧', val:pmps,            lbl:'PMP',               sub:pmps>0?'planifiés':'aucun',                    c:'#8B5CF6'                     },
      { emoji:'⚡', val:urgents,         lbl:'Urgences',          sub:urgents>0?'à traiter':'aucune urgence',        c:urgents>0?'#EF4444':'#10B981' },
      { emoji:'👷', val:uniqueTechs,     lbl:'Techniciens',       sub:'planifiés cette semaine',                     c:'#F59E0B'                     },
      { emoji:'⏱',  val:durStr,          lbl:'Temps estimé',      sub:'total hebdomadaire',                          c:'#06B6D4'                     },
      { emoji:'🤝', val:reunions,        lbl:'Réunions',          sub:reunions>0?'planifiées':'aucune',              c:'#06B6D4'                     },
      { emoji:'📊', val:`${pct}%`,       lbl:'Avancement',        sub:`${planDone} sur ${planTotal}`,                c:pctC                          },
    ];

    return `<div class="or-cp-kpi-row-v2">${cards.map(c =>
      `<div class="or-cp-kpi-card-v2" style="--kpi-accent:${c.c}">
        <div class="or-cp-kpi-ico-v2">${c.emoji}</div>
        <div class="or-cp-kpi-val-v2">${c.val}</div>
        <div class="or-cp-kpi-lbl-v2">${c.lbl}</div>
        <div class="or-cp-kpi-sub-v2">${c.sub}</div>
      </div>`).join('')}</div>`;
  }

  // ── DAY COLUMN ── (refonte : plus de subdivision par créneau horaire —
  // une tâche s'affiche directement dans la colonne de son jour, empilée.
  // _getActiveSlots/_getDefaultSlots restent disponibles pour la vue
  // Timeline et la config avancée optionnelle, mais ne conditionnent plus
  // l'affichage des tâches ordinaires ici.)
  function _cpRenderDayColumn(day, idx, weekDates, isCurrentWk, todayDayId) {
    const dayId    = day.id;
    const date     = weekDates[idx];
    const dateStr  = _fmtDate(date);
    const isToday  = isCurrentWk && dayId === todayDayId;
    const dayTasks = _allPlanItems().filter(t => t.dayId === dayId);

    let h = `<div class="or-day-col${isToday ? ' or-day-col--today' : ''}">`;

    h += `<div class="or-day-col-hdr">
      <div class="or-day-col-hdr-l">
        <div class="or-day-col-name">${day.l}${isToday ? '<span class="or-day-today-dot" title="Aujourd\'hui"></span>' : ''}</div>
        <div class="or-day-col-date">${dateStr}</div>
      </div>
      <div class="or-day-col-hdr-r">
        ${dayTasks.length ? `<span class="or-day-col-count">${dayTasks.length}</span>` : ''}
        <button class="or-day-gear-btn" onclick="MX.Pages.OrgResp.openDayMenu('${dayId}',this)" title="Actions journée">
          <i class="fas fa-ellipsis-vertical"></i>
        </button>
      </div>
    </div>`;

    h += `<div class="or-day-col-body" id="or-daycol-${dayId}"
      ondragover="event.preventDefault();MX.Pages.OrgResp._onDragOver(event,'${dayId}')"
      ondrop="MX.Pages.OrgResp._onDrop(event,'${dayId}')"
      ondragleave="MX.Pages.OrgResp._onDragLeave(event)">`;
    if (!dayTasks.length) {
      h += `<div class="or-day-col-empty">Aucune tâche</div>`;
    } else {
      dayTasks.forEach(t => { h += _cpMissionCardV2(t, dayId); });
    }
    h += `</div>`;

    h += `<button class="or-day-add-btn" onclick="MX.Pages.OrgResp.openAddDayTask('${dayId}')">
      <i class="fas fa-plus"></i> Ajouter une tâche
    </button>`;

    h += `</div>`; // .or-day-col
    return h;
  }

  // ── TASK CARD ── (couleur dérivée UNIQUEMENT de la priorité métier,
  // jamais l'inverse — voir _prioConfig/_effPriority.)
  function _cpMissionCardV2(t, dayId) {
    const prio      = _prioConfig(t);
    const itype     = ITEM_TYPES[t.itemType] || ITEM_TYPES.tache;
    const isDone    = t.done;
    const isInProg  = !isDone && t.status === 'inprogress';
    const statusLbl = isDone ? 'Validée' : (isInProg ? 'En cours' : 'À faire');
    const statusCls = isDone ? 'or-tc-status--done' : isInProg ? 'or-tc-status--prog' : 'or-tc-status--todo';
    const techHtml  = _techBubblesHtml(t, 3);
    const recurIco  = t._recurOrigin ? `<i class="fas fa-rotate or-tc-recur-ico" title="Tâche récurrente"></i>` : '';
    const locHtml   = t.location ? `<span class="or-tc-loc" title="${MX.esc(t.location)}"><i class="fas fa-location-dot"></i> ${MX.esc(t.location)}</span>` : '';
    const planBadge = t._unscheduled ? `<span class="or-tc-badge"><i class="fas fa-clock"></i> À planifier</span>` : '';
    // Validation rapide en un clic : indisponible pour les éléments agrégés
    // d'un autre module (interventions/PMP), gérés par leur propre module.
    const canQuickValidate = !isDone && !t._source;
    const quickValidateBtn = canQuickValidate
      ? `<button type="button" class="or-tc-validate-btn" onclick="event.stopPropagation();MX.Pages.OrgResp._quickValidate('${t.id}',this)" title="Valider cette tâche">
          <i class="fas fa-check"></i> Valider
        </button>`
      : '';
    return `<div class="or-tc${isDone ? ' or-tc--done' : ''}"
      style="--prio-color:${prio.color};--prio-bg:${prio.bg}"
      data-id="${t.id}" draggable="true"
      ondragstart="MX.Pages.OrgResp._onDragStart(event,'${t.id}','${dayId}')"
      ondragend="MX.Pages.OrgResp._onDragEnd(event)">
      <div class="or-tc-top">
        <i class="fas ${itype.icon} or-tc-ico" style="color:${itype.color}"></i>
        <span class="or-tc-title">${MX.esc(t.title)}</span>
        ${recurIco}
        <button class="or-tc-menu" onclick="event.stopPropagation();MX.Pages.OrgResp._cpMissionMenu('${t.id}',this)" title="Actions">
          <i class="fas fa-ellipsis-vertical"></i>
        </button>
      </div>
      ${t.description ? `<div class="or-tc-desc">${MX.esc(t.description)}</div>` : ''}
      ${locHtml || planBadge ? `<div class="or-tc-meta">${locHtml}${planBadge}</div>` : ''}
      <div class="or-tc-bottom">
        <span class="or-tc-status ${statusCls}">${statusLbl}</span>
        <div class="or-tc-avs">${techHtml}</div>
      </div>
      ${quickValidateBtn}
    </div>`;
  }

  // alias for backward compat
  function _cpMissionCard(t, dayId) { return _cpMissionCardV2(t, dayId); }
  function _planTaskCard(t, dayId)  { return _cpMissionCardV2(t, dayId); }

  // ── ITEM TYPE PICKER ──
  function _itypePicker(selected) {
    const sel = selected || 'tache';
    const pills = Object.entries(ITEM_TYPES).map(([v, cfg]) => {
      const isOn = v === sel;
      return `<button type="button" class="or-itype-pill${isOn ? ' or-itype-pill--on' : ''}"
        data-icolor="${cfg.color}" data-ibg="${cfg.bg}"
        style="${isOn ? `background:${cfg.bg};color:${cfg.color};border-color:${cfg.color}` : ''}"
        onclick="MX.Pages.OrgResp._cpSelectItype(this,'${v}')">
        <i class="fas ${cfg.icon}"></i> ${cfg.l}
      </button>`;
    }).join('');
    return `<input type="hidden" id="or-f-itype" value="${MX.esc(sel)}">
    <div class="or-itype-pills">${pills}</div>`;
  }

  function _cpSelectItype(btn, val) {
    const pills = btn.closest('.or-itype-pills');
    if (!pills) return;
    pills.querySelectorAll('.or-itype-pill').forEach(p => {
      p.classList.remove('or-itype-pill--on');
      p.style.background = ''; p.style.color = ''; p.style.borderColor = '';
    });
    btn.classList.add('or-itype-pill--on');
    btn.style.background  = btn.dataset.ibg;
    btn.style.color       = btn.dataset.icolor;
    btn.style.borderColor = btn.dataset.icolor;
    const inp = btn.closest('.or-form')?.querySelector('#or-f-itype');
    if (inp) inp.value = val;
  }

  // ── EXPAND / COLLAPSE ──
  function _cpToggleExpand(expandId) {
    const el  = document.getElementById(expandId);
    const btn = document.getElementById(expandId + '-btn');
    if (!el) return;
    const isHidden = el.style.display === 'none' || el.style.display === '';
    el.style.display = isHidden ? 'flex' : 'none';
    if (isHidden) { el.style.flexDirection = 'column'; el.style.gap = '3px'; }
    if (btn) {
      const cnt = el.querySelectorAll('.or-cp-mc').length;
      btn.innerHTML = isHidden
        ? `<i class="fas fa-chevron-up"></i>&nbsp;Réduire`
        : `<i class="fas fa-chevron-down"></i>&nbsp;${cnt} autre${cnt!==1?'s':''} mission${cnt!==1?'s':''}`;
    }
  }

  // ── MISSION CONTEXT MENU ──
  function _cpMissionMenu(taskId, btn) {
    _closeDropdowns();

    // Source items — open the origin module, no delete/validate from CP
    if (taskId.startsWith('int_')) {
      const menu = document.createElement('div');
      menu.className = 'or-dropdown-menu';
      menu.innerHTML = `<div class="or-dropdown-item" onclick="MX.navigate&&MX.navigate('interventions');MX.Pages.OrgResp._closeDropdowns()"><i class="fas fa-arrow-up-right-from-square"></i> Module Interventions</div>`;
      _attachDropdown(btn, menu);
      return;
    }
    if (taskId.startsWith('pmp_')) {
      const menu = document.createElement('div');
      menu.className = 'or-dropdown-menu';
      menu.innerHTML = `<div class="or-dropdown-item" onclick="MX.navigate&&MX.navigate('pmp');MX.Pages.OrgResp._closeDropdowns()"><i class="fas fa-arrow-up-right-from-square"></i> Module PMP</div>`;
      _attachDropdown(btn, menu);
      return;
    }

    // Tâche récurrente (document d'origine affiché sur son jour d'ancrage,
    // OU occurrence virtuelle d'une autre semaine) : Terminer/Rouvrir/
    // Supprimer ne doivent agir QUE sur cette occurrence précise — jamais sur
    // le document d'origine, qui piloterait alors toute la série par erreur.
    const isOccurrence = taskId.includes('__occ_');
    const origin = isOccurrence ? null : _recurOrigins.find(o => o.id === taskId);
    if (isOccurrence || origin) {
      const t = _allPlanItems().find(x => x.id === taskId);
      if (!t) return;
      const seriesId = isOccurrence ? taskId.split('__occ_')[0] : taskId;
      const occId    = isOccurrence ? taskId : (seriesId + '__occ_' + _originAnchorDate(origin));
      const menu = document.createElement('div');
      menu.className = 'or-dropdown-menu';
      menu.innerHTML = `
        <div class="or-dropdown-label">Cette occurrence</div>
        ${!t.done
          ? `<div class="or-dropdown-item" onclick="MX.Pages.OrgResp._occDoneToggle('${occId}',true);MX.Pages.OrgResp._closeDropdowns()"><i class="fas fa-check"></i> Terminer</div>`
          : `<div class="or-dropdown-item" onclick="MX.Pages.OrgResp._occDoneToggle('${occId}',false);MX.Pages.OrgResp._closeDropdowns()"><i class="fas fa-rotate-left"></i> Rouvrir</div>`
        }
        <div class="or-dropdown-item" onclick="MX.Pages.OrgResp.openEditOccurrence('${occId}');MX.Pages.OrgResp._closeDropdowns()"><i class="fas fa-pen"></i> Modifier cette occurrence</div>
        <div class="or-dropdown-item or-dropdown-item--warn" onclick="MX.Pages.OrgResp.openDeleteOccurrence('${occId}');MX.Pages.OrgResp._closeDropdowns()"><i class="fas fa-trash"></i> Supprimer cette occurrence</div>
        <div class="or-dropdown-sep"></div>
        <div class="or-dropdown-label">Toute la série</div>
        <div class="or-dropdown-item" onclick="MX.Pages.OrgResp.openEdit('${seriesId}');MX.Pages.OrgResp._closeDropdowns()"><i class="fas fa-rotate"></i> Modifier la série</div>
        <div class="or-dropdown-item or-dropdown-item--warn" onclick="MX.Pages.OrgResp.openDeleteSeries('${seriesId}');MX.Pages.OrgResp._closeDropdowns()"><i class="fas fa-trash-can"></i> Supprimer toute la série</div>
      `;
      _attachDropdown(btn, menu);
      return;
    }

    const t = _tasks.find(x => x.id === taskId);
    if (!t) return;
    const menu = document.createElement('div');
    menu.className = 'or-dropdown-menu';
    menu.innerHTML = `
      ${!t.done
        ? `<div class="or-dropdown-item" onclick="MX.Pages.OrgResp.openValidate('${taskId}');MX.Pages.OrgResp._closeDropdowns()"><i class="fas fa-check"></i> Terminer</div>
           <div class="or-dropdown-item" onclick="MX.Pages.OrgResp.moveToInProgress('${taskId}');MX.Pages.OrgResp._closeDropdowns()"><i class="fas fa-spinner"></i> En cours</div>`
        : `<div class="or-dropdown-item" onclick="MX.Pages.OrgResp.unvalidate('${taskId}');MX.Pages.OrgResp._closeDropdowns()"><i class="fas fa-rotate-left"></i> Rouvrir</div>`
      }
      <div class="or-dropdown-item" onclick="MX.Pages.OrgResp.openEdit('${taskId}');MX.Pages.OrgResp._closeDropdowns()"><i class="fas fa-pen"></i> Modifier</div>
      <div class="or-dropdown-sep"></div>
      <div class="or-dropdown-item or-dropdown-item--warn" onclick="MX.Pages.OrgResp.openDelete('${taskId}');MX.Pages.OrgResp._closeDropdowns()"><i class="fas fa-trash"></i> Supprimer</div>
    `;
    _attachDropdown(btn, menu);
  }

  // ── SIDEBAR ──
  function _cpRenderSidebar(planTasks, planDone, planTotal) {
    const techMap = {};
    planTasks.forEach(t => {
      _taskTechs(t).forEach(name => {
        if (!techMap[name]) techMap[name] = { total:0, done:0, dur:0 };
        techMap[name].total++;
        if (t.done) techMap[name].done++;
        techMap[name].dur += t.duration || 0;
      });
    });
    const techList = Object.entries(techMap).sort((a,b) => b[1].total - a[1].total);
    const maxT     = techList.length ? Math.max(...techList.map(([,v]) => v.total)) : 1;

    const techHtml = techList.length === 0
      ? `<div style="font-size:11px;color:var(--text3)">Aucun technicien planifié</div>`
      : techList.slice(0,8).map(([name, s]) => {
          const col = _ucolor(name);
          return `<div class="or-cp-tech-row-v2">
            <div class="or-cp-tech-av-v2" style="background:${col}">${_initials(name)}</div>
            <div class="or-cp-tech-info-v2">
              <div class="or-cp-tech-name-v2" title="${MX.esc(name)}">${MX.esc(name)}</div>
              <div class="or-cp-tech-bar-v2">
                <div class="or-cp-tech-bar-fill-v2" style="width:${Math.round(s.total/maxT*100)}%;background:${col}"></div>
              </div>
            </div>
            <div class="or-cp-tech-cnt-v2" style="color:${col}">${s.total}</div>
          </div>`;
        }).join('');

    const topPrioId2 = _sortedPrioLevels()[0] ? _sortedPrioLevels()[0].id : null;
    const urgents    = topPrioId2 ? planTasks.filter(t => _effPriority(t) === topPrioId2 && !t.done) : [];
    const unassigned = planTasks.filter(t => !_taskTechs(t).length && !t.done);
    const alerts = [];
    if (urgents.length)    alerts.push({ c:'#EF4444', txt:`${urgents.length} mission${urgents.length>1?'s':''} urgente${urgents.length>1?'s':''}` });
    if (unassigned.length) alerts.push({ c:'#F59E0B', txt:`${unassigned.length} mission${unassigned.length>1?'s':''} sans technicien` });
    const alertHtml = alerts.length === 0
      ? `<div style="font-size:11px;color:var(--text3)">Aucune alerte active</div>`
      : alerts.map(a => `<div class="or-cp-alert-item-v2">
          <div class="or-cp-alert-dot-v2" style="background:${a.c}"></div>
          <div class="or-cp-alert-txt-v2">${a.txt}</div>
        </div>`).join('');

    const pct  = planTotal ? Math.round(planDone/planTotal*100) : 0;
    const pctC = pct>=80?'#10B981':pct>=40?'#F59E0B':'#EF4444';
    const r = 30, cx = 37, circ = 2*Math.PI*r;
    const inProg  = planTasks.filter(t => !t.done && t.status==='inprogress').length;
    const pending = planTotal - planDone - inProg;

    return `<div class="or-cp-sidebar-v2">
      <div class="or-cp-sb-section">
        <div class="or-cp-sb-ttl">Tableau de bord</div>
        <div class="or-cp-sb-mini-grid">
          <div class="or-cp-sb-mini" style="background:var(--bg3);">
            <div style="font-size:9px;color:var(--text3);text-transform:uppercase;letter-spacing:.05em">Total</div>
            <div style="font-size:20px;font-weight:800;font-family:var(--ffm);color:var(--text1);line-height:1.2">${planTotal}</div>
          </div>
          <div class="or-cp-sb-mini" style="background:rgba(16,185,129,.08);border:1px solid rgba(16,185,129,.18);">
            <div style="font-size:9px;color:var(--text3);text-transform:uppercase;letter-spacing:.05em">Validées</div>
            <div style="font-size:20px;font-weight:800;font-family:var(--ffm);color:#10B981;line-height:1.2">${planDone}</div>
          </div>
        </div>
      </div>

      <div class="or-cp-sb-section">
        <div class="or-cp-sb-ttl">Progression <span style="color:${pctC};font-weight:800">${pct}%</span></div>
        <div class="or-cp-ring-wrap-v2">
          <svg width="${cx*2}" height="${cx*2}" viewBox="0 0 ${cx*2} ${cx*2}">
            <circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="var(--bg3)" stroke-width="5"/>
            <circle cx="${cx}" cy="${cx}" r="${r}" fill="none" stroke="${pctC}" stroke-width="5"
              stroke-dasharray="${circ*pct/100} ${circ*(1-pct/100)}"
              stroke-linecap="round" transform="rotate(-90 ${cx} ${cx})"/>
            <text x="${cx}" y="${cx+5}" text-anchor="middle" fill="var(--text1)" font-size="13" font-weight="800" font-family="monospace">${pct}%</text>
          </svg>
          <div class="or-cp-ring-sub-v2">${planDone}/${planTotal} missions</div>
        </div>
        <div class="or-cp-prog-row-v2"><span class="or-cp-prog-dot-v2" style="background:#10B981"></span><span class="or-cp-prog-lbl-v2">Validées</span><span class="or-cp-prog-cnt-v2">${planDone}</span></div>
        <div class="or-cp-prog-row-v2"><span class="or-cp-prog-dot-v2" style="background:#3B82F6"></span><span class="or-cp-prog-lbl-v2">En cours</span><span class="or-cp-prog-cnt-v2">${inProg}</span></div>
        <div class="or-cp-prog-row-v2"><span class="or-cp-prog-dot-v2" style="background:var(--border2)"></span><span class="or-cp-prog-lbl-v2">En attente</span><span class="or-cp-prog-cnt-v2">${pending}</span></div>
      </div>

      <div class="or-cp-sb-section">
        <div class="or-cp-sb-ttl">Techniciens planifiés</div>
        ${techHtml}
      </div>

      <div class="or-cp-sb-section">
        <div class="or-cp-sb-ttl">Alertes ${alerts.length>0?`<span style="background:#EF4444;color:#fff;font-size:9px;padding:1px 5px;border-radius:8px">${alerts.length}</span>`:''}</div>
        ${alertHtml}
      </div>
    </div>`;
  }

  // ── TIMELINE VIEW ──
  function _cpRenderTimeline(weekDates, isCurrentWk, todayDayId) {
    const hours      = [0,2,4,6,8,10,12,14,16,18,20,22,24];
    const slotColors = { matin:'#F59E0B', journee:'#3B82F6', soir:'#F97316' };
    const slotTimes  = { matin:[6,14], journee:[9,17], soir:[14,22] };

    const hdrHtml = hours.map(h => `<div class="or-cp-tl-hour">${h}h</div>`).join('');

    const rowsHtml = MX.DAYS.map((day, idx) => {
      const dayId      = day.id;
      const isToday    = isCurrentWk && dayId === todayDayId;
      const actSlots   = _getActiveSlots(dayId);
      const barsHtml   = actSlots.map(slot => {
        const [start, end] = slotTimes[slot] || [6,22];
        const left   = (start/24*100).toFixed(2);
        const width  = ((end-start)/24*100).toFixed(2);
        const tasks  = _allPlanItems().filter(t => t.dayId===dayId && t.slot===slot);
        const done   = tasks.filter(t => t.done).length;
        const color  = slotColors[slot] || '#6B7280';
        const allDone = tasks.length>0 && done===tasks.length;
        return `<div class="or-cp-tl-bar" style="left:${left}%;width:${width}%;background:${color};opacity:${allDone?'.4':'.8'}"
          title="${_getSlotName(dayId,slot)} — ${tasks.length} tâche${tasks.length!==1?'s':''}, ${done} validée${done!==1?'s':''}"
          onclick="MX.Pages.OrgResp._setCpView('planning')">
          ${tasks.length} mission${tasks.length!==1?'s':''}
        </div>`;
      }).join('');

      const nowHtml = isToday ? (() => {
        const now  = new Date();
        const pct  = ((now.getHours()+now.getMinutes()/60)/24*100).toFixed(2);
        return `<div class="or-cp-tl-now" style="left:${pct}%"></div>`;
      })() : '';

      return `<div class="or-cp-tl-row">
        <div class="or-cp-tl-lbl">
          <div class="or-cp-tl-day-name${isToday?' or-cp-tl-day-name--today':''}">${day.l}</div>
          <div class="or-cp-tl-day-date">${_fmtDate(weekDates[idx])}</div>
        </div>
        <div class="or-cp-tl-track">${barsHtml}${nowHtml}</div>
      </div>`;
    }).join('');

    return `<div class="or-cp-tl-wrap">
      <div style="margin-bottom:12px;display:flex;align-items:center;gap:10px;font-size:11px;color:var(--text3)">
        <span style="display:flex;align-items:center;gap:4px"><span style="width:10px;height:10px;border-radius:2px;background:#F59E0B;display:inline-block"></span> Matin (06h–14h)</span>
        <span style="display:flex;align-items:center;gap:4px"><span style="width:10px;height:10px;border-radius:2px;background:#3B82F6;display:inline-block"></span> Journée (09h–17h)</span>
        <span style="display:flex;align-items:center;gap:4px"><span style="width:10px;height:10px;border-radius:2px;background:#F97316;display:inline-block"></span> Soir (14h–22h)</span>
        <span style="margin-left:auto">Cliquez sur une barre pour revenir en Vue Planning</span>
      </div>
      <div class="or-cp-tl-hdr">${hdrHtml}</div>
      ${rowsHtml}
    </div>`;
  }

  // ── PANEL HELPERS (kept for API compat, now call slot config modal) ──
  function _toggleDayPanel(dayId) { openSlotConfig(dayId); }
  function _closeDayPanel()       { /* no-op — was panel close */ }
  function _panelToggleSlot(lbl, dayId, slot) {
    const cb = lbl.querySelector('input[type="checkbox"]');
    if (cb) { cb.checked = !cb.checked; lbl.classList.toggle('or-cp-psc--on', cb.checked); }
  }
  async function _saveDayPanel(dayId) {
    const panel = document.getElementById('or-cp-panel');
    if (!panel) return;
    const allSlots = ['matin','journee','soir'];
    const newActive = allSlots.filter(slot => {
      for (const lbl of panel.querySelectorAll('label.or-cp-psc')) {
        if ((lbl.getAttribute('onclick')||'').includes(`'${slot}'`)) return lbl.querySelector('input')?.checked;
      }
      return false;
    });
    MX.syncStart();
    try {
      await db.collection('org_config').doc(_weekKey).set({ slotConfig: Object.assign({}, _slotConfig, { [dayId]: newActive }) }, { merge:true });
      MX.syncEnd(); MX.toast('Créneaux enregistrés ✓');
    } catch(e) { MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }
  async function _applyTemplateQuick(tplId, dayId) {
    const tpl = _templates.find(t => t.id === tplId);
    if (!tpl) return MX.toast('Modèle introuvable', true);
    if (!confirm(`Appliquer le modèle "${tpl.name}" à ${dayId} ?`)) return;
    const rows = [];
    (tpl.slots || []).forEach((sl, k) => (sl.tasks || []).forEach((td, i) => rows.push({ sl, k, td, i })));
    if (!rows.length) return MX.toast('Aucune tâche ajoutée : ce modèle ne contient pas de créneaux', true);
    const name = _currentUserName();
    await _bulk({ key: dayId, op: 'tplq|' + dayId + '|' + tplId, label: tpl.name,
      build: (docs, wk, opt) => _copyOps(`tplq_${wk}_${dayId}_`, wk, rows.map(({ sl, k, td, i }) => ({ id: tplId + '_' + k + '_' + i, data: {
        title:td.title||'Tâche modèle', description:td.description||'',
        category:td.category||'autre', type:td.type||'unique',
        weekKey:wk, dayId, slot:sl.slot || null,
        done:false, status:'todo', doneBy:null, doneAt:null, comment:null,
        assignedTo:td.assignedTo||null, priority:td.priority||'normale',
        createdBy:name, createdAt:FV.serverTimestamp(), order:900+i, isDefault:false,
      } })), docs, t => t.dayId === dayId, { ...opt, anyTitle: true }),
      say: (st, plan) => st.written ? `Modèle "${tpl.name}" appliqué ✓` : `Modèle "${tpl.name}" : rien ajouté (${_copyNotes(st, plan) || 'aucune tâche'})` });
  }

  // ── NEW WEEK ACTIONS ──
  function _doLaunchWeek() {
    const nextKey = _offsetWeekKey(_weekKey, 1);
    const nextLabel = _weekLabel(nextKey).split('—')[0].trim();
    const undone = _tasks.filter(t => !t.archivedFromActive && t.dayId && !t.done).length;
    MX.showModal({
      title: 'Lancer une nouvelle semaine',
      sub:   nextLabel,
      body:  `<div style="font-size:13px;color:var(--text2);line-height:1.7">
        ${undone > 0 ? `<div style="display:flex;align-items:center;gap:8px;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.2);border-radius:8px;padding:10px;margin-bottom:12px">
          <i class="fas fa-triangle-exclamation" style="color:#F59E0B"></i>
          <div><strong style="color:var(--text1)">${undone} mission${undone>1?'s':''}</strong> non validée${undone>1?'s':''} cette semaine.</div>
        </div>` : `<div style="background:rgba(16,185,129,.08);border:1px solid rgba(16,185,129,.2);border-radius:8px;padding:10px;margin-bottom:12px;display:flex;align-items:center;gap:8px">
          <i class="fas fa-check-circle" style="color:#10B981"></i> Toutes les missions sont validées !
        </div>`}
        <p>Passer à la semaine suivante et commencer la planification ? Si elle n'est pas encore initialisée, ses tâches par défaut seront ajoutées.</p>
      </div>`,
      actions: [
        { label: 'Lancer', cls: 'primary-btn', fn: () => _openNextWeek('Semaine suivante ouverte ✓') },
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
  }

  function _doCloseWeek() {
    const undone = _tasks.filter(t => !t.archivedFromActive && t.dayId && !t.done).length;
    MX.showModal({
      title: 'Passer à la semaine suivante',
      sub:   _weekLabel(_weekKey).split('—')[0].trim(),
      body:  `<div style="font-size:13px;color:var(--text2);line-height:1.7">
        ${undone > 0 ? `<div style="display:flex;align-items:center;gap:8px;background:rgba(239,68,68,.08);border:1px solid rgba(239,68,68,.2);border-radius:8px;padding:10px;margin-bottom:12px">
          <i class="fas fa-triangle-exclamation" style="color:#EF4444"></i>
          <div><strong style="color:var(--text1)">${undone} mission${undone>1?'s':''}</strong> non validée${undone>1?'s':''} seront ignorées.</div>
        </div>` : `<div style="background:rgba(16,185,129,.08);border:1px solid rgba(16,185,129,.2);border-radius:8px;padding:10px;margin-bottom:12px;display:flex;align-items:center;gap:8px">
          <i class="fas fa-check-circle" style="color:#10B981"></i> Semaine entièrement validée !
        </div>`}
        <p>Passer à la semaine suivante ? Si elle n'est pas encore initialisée, ses tâches par défaut seront ajoutées. Aucune clôture n'est enregistrée : la semaine actuelle reste modifiable.</p>
      </div>`,
      actions: [
        { label: 'Passer', cls: 'primary-btn', fn: () => _openNextWeek('Semaine suivante affichée ✓') },
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
  }

  async function _doResetValidations() {
    const done = _tasks.filter(t => !t.archivedFromActive && t.dayId && t.done);
    if (done.length === 0) { MX.toast('Aucune validation à réinitialiser'); return; }
    MX.showModal({
      title: 'Réinitialiser les validations',
      sub:   `${done.length} mission${done.length>1?'s':''} validée${done.length>1?'s':''}`,
      body:  `<div style="display:flex;align-items:flex-start;gap:12px;padding:4px 0">
        <i class="fas fa-triangle-exclamation" style="color:var(--red);font-size:20px;margin-top:2px;flex-shrink:0"></i>
        <div style="font-size:13px;color:var(--text2);line-height:1.6">
          Cela va remettre <strong style="color:var(--red)">${done.length} mission${done.length>1?'s':''}</strong> en statut "À faire".<br>
          Les informations de validation seront effacées.
        </div>
      </div>`,
      actions: [
        { label: 'Réinitialiser', cls: 'danger-btn', fn: () => {
            MX.closeModal();
            // Seule une tâche restée identique est réinitialisée : une validation ou
            // un commentaire ajouté entre-temps (autre appareil) est conservé.
            const seen = new Set(done.map(t => t.id));
            return _bulk({ key: '*', op: 'resetval',
              build: docs => ({ upds: docs.filter(t => seen.has(t.id) && t.done).map(t => ({ id: t.id, was: _print(t), upd: { done:false, status:'todo', doneBy:null, doneAt:null, comment:null } })) }),
              say: st => st.kept ? [st.written + ' validation(s) réinitialisée(s), ' + _keptText(st.kept), true]
                : st.written ? 'Validations réinitialisées ✓' : 'Aucune validation à réinitialiser' });
          }
        },
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
  }

  function _setCpView(view) { _cpView = view; _doRender(); }

  // Accès en LECTURE pour la vue simplifiée (org-resp-simple.js) : aucune
  // nouvelle requête ni écriture ; la seule action exposée est la validation
  // rapide existante du Planning (_quickValidate, idempotente).
  function _simpleApi() {
    return {
      weekKey:       _weekKey,
      weekLabel:     _weekLabel(_weekKey),
      isCurrentWeek: _isCurrentWeek(),
      allPlanItems:  _allPlanItems,
      prioConfig:    _prioConfig,
      quickValidate: _quickValidate,
      initBanner:    _initBannerHtml,
    };
  }
  function _rerender() { if (!_inHistory) _doRender(); }

  function _openCreateTemplate() {
    MX.showModal({
      title: 'Créer un modèle',
      sub:   'Sauvegardez la configuration d\'une journée type',
      body: `<div class="or-form">
        <div style="font-size:12px;color:var(--text3);margin-bottom:10px;padding:8px 10px;background:var(--bg3);border-radius:8px">
          <i class="fas fa-info-circle"></i> Choisissez d'abord la journée à sauvegarder comme modèle.
        </div>
        <div class="or-form-row">
          <label class="or-form-lbl">Journée source</label>
          <select id="or-ctpl-day" class="fi">
            ${MX.DAYS.map(d => `<option value="${d.id}">${d.l}</option>`).join('')}
          </select>
        </div>
      </div>`,
      actions: [
        { label: 'Continuer', cls: 'primary-btn', fn: () => {
            const dayId = document.getElementById('or-ctpl-day')?.value;
            MX.closeModal();
            if (dayId) openTemplateSave(dayId);
          }
        },
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
  }

  // ── WEEK NAVIGATION ──
  // Écart (en semaines) entre la semaine en cours et weekKey.
  function _weekDiff(weekKey) {
    const a = _weekKeyToDates(_getWeekKey(new Date()))[0], b = _weekKeyToDates(weekKey)[0];
    return Math.round((b - a) / (7 * 86400000));
  }
  // Précédente / suivante = relative à la semaine AFFICHÉE (et non à la date
  // du jour) : « Lancer » initialise toujours la semaine annoncée, même si la
  // page est restée ouverte au passage de minuit le dimanche.
  function _prevWeek() {
    _weekKey = _offsetWeekKey(_weekKey || _getWeekKey(new Date()), -1);
    _weekOffset = _weekDiff(_weekKey);
    _subscribe(_weekKey);
  }
  // opts.initialize : création EXPLICITE (boutons Lancer / Passer à la semaine suivante) ; la
  // flèche « semaine suivante » ne fait que consulter.
  function _nextWeek(opts) {
    _weekKey = _offsetWeekKey(_weekKey || _getWeekKey(new Date()), 1);
    _weekOffset = _weekDiff(_weekKey);
    return _subscribe(_weekKey, { initialize: !!(opts && opts.initialize === true) });
  }
  function _goToCurrentWeek() {
    _weekOffset = 0;
    _weekKey = _getWeekKey(new Date());
    _subscribe(_weekKey);
  }

  // ── TABS ──
  function _setTab(tab) {
    _tab = tab;
    _doRender();
  }

  // ── DAY TOGGLE ──
  function _toggleDay(dayId) {
    _dayExpanded[dayId] = _dayExpanded[dayId] === false ? true : false;
    // Update DOM without full re-render
    const body = document.getElementById('or-day-body-' + dayId);
    const chev = document.getElementById('or-day-chev-' + dayId);
    const card = document.getElementById('or-day-' + dayId);
    if (!body || !chev) { _doRender(); return; }
    const expanded = _dayExpanded[dayId] !== false;
    if (!expanded) {
      body.style.display = 'none';
      chev.className = 'fas fa-chevron-down or-day-chev';
    } else {
      body.style.display = '';
      chev.className = 'fas fa-chevron-up or-day-chev';
    }
  }

  // ═══════════════════════════════════════════════════════
  //  SLOT CONFIGURATION
  // ═══════════════════════════════════════════════════════
  function openSlotConfig(dayId) {
    const day   = MX.DAYS.find(d => d.id === dayId);
    const defSlots = _getDefaultSlots(dayId);
    const actSlots = _getActiveSlots(dayId);
    const allSlots = ['matin', 'journee', 'soir'];

    let checksHtml = allSlots.map(slot => {
      const info     = SLOT_INFO[slot];
      const inDef    = defSlots.includes(slot);
      const isActive = actSlots.includes(slot);
      if (!inDef) return ''; // skip slots not available for this day type
      return `<label class="or-slot-check${isActive ? ' or-slot-check--on' : ''}">
        <input type="checkbox" name="or-slot-chk" value="${slot}" ${isActive ? 'checked' : ''}
          onchange="this.closest('label').classList.toggle('or-slot-check--on', this.checked)">
        <i class="fas ${info.icon} or-slot-check-ico" style="color:${info.color}"></i>
        <span>${info.l}</span>
        <span style="font-size:11px;color:var(--text3);margin-left:auto">${info.time}</span>
      </label>`;
    }).join('');

    MX.showModal({
      title: `Configurer ${day ? day.l : dayId}`,
      sub:   'Activez ou désactivez les créneaux pour cette journée (cette semaine uniquement)',
      body:  `<div class="or-slot-checks">${checksHtml}</div>
        <div style="font-size:12px;color:var(--text3);margin-top:12px;padding:8px 10px;background:var(--bg3);border-radius:8px">
          <i class="fas fa-info-circle"></i> Désactiver un créneau masque ses tâches sans les supprimer.
        </div>`,
      actions: [
        { label: 'Enregistrer', cls: 'primary-btn', fn: () => _doSaveSlotConfig(dayId) },
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
  }

  async function _doSaveSlotConfig(dayId) {
    const checked = [...document.querySelectorAll('input[name="or-slot-chk"]:checked')].map(el => el.value);
    MX.closeModal();
    MX.syncStart();
    try {
      const newCfg = Object.assign({}, _slotConfig, { [dayId]: checked });
      await db.collection('org_config').doc(_weekKey).set({ slotConfig: newCfg }, { merge: true });
      MX.syncEnd();
      MX.toast('Configuration enregistrée ✓');
    } catch(e) { MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }

  async function _reactivateSlot(dayId, slot) {
    MX.syncStart();
    try {
      const current = _getActiveSlots(dayId);
      if (!current.includes(slot)) {
        const updated = [...current, slot];
        const newCfg  = Object.assign({}, _slotConfig, { [dayId]: updated });
        await db.collection('org_config').doc(_weekKey).set({ slotConfig: newCfg }, { merge: true });
      }
      MX.syncEnd();
      MX.toast('Créneau réactivé ✓');
    } catch(e) { MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }

  // ═══════════════════════════════════════════════════════
  //  SLOT MENU (... per slot)
  // ═══════════════════════════════════════════════════════
  function openSlotMenu(dayId, slot, btn) {
    _closeDropdowns();
    const actSlots = _getActiveSlots(dayId);
    const isActive = actSlots.includes(slot);

    const menu = document.createElement('div');
    menu.className = 'or-dropdown-menu';
    menu.innerHTML = `
      <div class="or-dropdown-item" onclick="MX.Pages.OrgResp.openAddDayTask('${dayId}','${slot}');MX.Pages.OrgResp._closeDropdowns()">
        <i class="fas fa-plus"></i> Ajouter une tâche
      </div>
      <div class="or-dropdown-item" onclick="MX.Pages.OrgResp.openRenameSlot('${dayId}','${slot}');MX.Pages.OrgResp._closeDropdowns()">
        <i class="fas fa-pen-to-square"></i> Renommer ce créneau
      </div>
      <div class="or-dropdown-item" onclick="MX.Pages.OrgResp.openDuplicateSlot('${dayId}','${slot}');MX.Pages.OrgResp._closeDropdowns()">
        <i class="fas fa-copy"></i> Dupliquer ce créneau
      </div>
      <div class="or-dropdown-sep"></div>
      ${isActive
        ? `<div class="or-dropdown-item or-dropdown-item--warn" onclick="MX.Pages.OrgResp._disableSlot('${dayId}','${slot}');MX.Pages.OrgResp._closeDropdowns()">
            <i class="fas fa-eye-slash"></i> Désactiver ce créneau
          </div>`
        : `<div class="or-dropdown-item" onclick="MX.Pages.OrgResp._reactivateSlot('${dayId}','${slot}');MX.Pages.OrgResp._closeDropdowns()">
            <i class="fas fa-eye"></i> Réactiver ce créneau
          </div>`
      }
      <div class="or-dropdown-item or-dropdown-item--warn" onclick="MX.Pages.OrgResp._resetSlot('${dayId}','${slot}');MX.Pages.OrgResp._closeDropdowns()">
        <i class="fas fa-rotate-left"></i> Réinitialiser ce créneau
      </div>
      <div class="or-dropdown-item" onclick="MX.Pages.OrgResp._clearSlot('${dayId}','${slot}');MX.Pages.OrgResp._closeDropdowns()">
        <i class="fas fa-broom"></i> Vider ce créneau
      </div>
    `;
    _attachDropdown(btn, menu);
  }

  function openDayMenu(dayId, btn) {
    _closeDropdowns();
    const day = MX.DAYS.find(d => d.id === dayId);
    const menu = document.createElement('div');
    menu.className = 'or-dropdown-menu';
    menu.innerHTML = `
      <div class="or-dropdown-item" onclick="MX.Pages.OrgResp.openSlotConfig('${dayId}');MX.Pages.OrgResp._closeDropdowns()">
        <i class="fas fa-gear"></i> Configurer les créneaux
      </div>
      <div class="or-dropdown-item" onclick="MX.Pages.OrgResp.openDuplicateDay('${dayId}');MX.Pages.OrgResp._closeDropdowns()">
        <i class="fas fa-copy"></i> Dupliquer cette journée
      </div>
      <div class="or-dropdown-sep"></div>
      <div class="or-dropdown-item" onclick="MX.Pages.OrgResp.openTemplateSave('${dayId}');MX.Pages.OrgResp._closeDropdowns()">
        <i class="fas fa-bookmark"></i> Sauvegarder comme modèle
      </div>
      <div class="or-dropdown-item" onclick="MX.Pages.OrgResp.openTemplateApply('${dayId}');MX.Pages.OrgResp._closeDropdowns()">
        <i class="fas fa-wand-magic-sparkles"></i> Appliquer un modèle
      </div>
    `;
    _attachDropdown(btn, menu);
  }

  function _attachDropdown(btn, menu) {
    document.body.appendChild(menu);
    const rect = btn.getBoundingClientRect();
    menu.style.position = 'fixed';
    menu.style.zIndex   = '9999';
    const menuW = 200;
    let left = rect.right - menuW;
    if (left < 8) left = 8;
    menu.style.left = left + 'px';
    menu.style.top  = (rect.bottom + 4) + 'px';
    menu.dataset.orDropdown = '1';
    setTimeout(() => {
      document.addEventListener('click', _closeDropdowns, { once: true });
    }, 10);
  }

  function _closeDropdowns() {
    document.querySelectorAll('[data-or-dropdown]').forEach(el => el.remove());
  }

  async function _disableSlot(dayId, slot) {
    const current = _getActiveSlots(dayId);
    const updated = current.filter(s => s !== slot);
    MX.syncStart();
    try {
      const newCfg = Object.assign({}, _slotConfig, { [dayId]: updated });
      await db.collection('org_config').doc(_weekKey).set({ slotConfig: newCfg }, { merge: true });
      MX.syncEnd();
      MX.toast('Créneau désactivé');
    } catch(e) { MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }

  async function _clearSlot(dayId, slot) {
    const slotTasks = _tasks.filter(t => t.dayId === dayId && t.slot === slot);
    if (slotTasks.length === 0) { MX.toast('Ce créneau est déjà vide'); return; }
    MX.showModal({
      title: 'Vider le créneau',
      sub:   `${SLOT_INFO[slot].l} — ${MX.DAYS.find(d => d.id === dayId)?.l || dayId}`,
      body:  `<div style="color:var(--text2);font-size:13px">Supprimer les <strong>${slotTasks.length}</strong> tâche(s) de ce créneau ?</div>`,
      actions: [
        { label: 'Vider', cls: 'danger-btn', fn: () => {
          const seen = new Set(slotTasks.map(t => t.id)); // tâches annoncées dans la fenêtre
          return _bulk({ key: dayId, op: 'clear|' + dayId + '|' + slot,
            build: docs => ({ dels: _delOps(docs.filter(t => seen.has(t.id) && t.dayId === dayId && t.slot === slot)) }),
            say: st => st.kept ? ['Créneau NON vidé entièrement : ' + st.deleted + ' supprimée(s), ' + _keptText(st.kept), true] : 'Créneau vidé' });
        }},
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
  }

  // ── SLOT RENAME ──
  function openRenameSlot(dayId, slot) {
    const info    = SLOT_INFO[slot];
    const current = _getSlotName(dayId, slot);
    const day     = MX.DAYS.find(d => d.id === dayId);
    MX.showModal({
      title: 'Renommer le créneau',
      sub:   `${day?.l || dayId} — ${info?.l || slot}`,
      body:  `<div class="or-form">
        <div class="or-form-row">
          <label class="or-form-lbl">Nom affiché <span style="color:var(--red)">*</span></label>
          <input id="or-ren-name" class="fi" value="${MX.esc(current)}" placeholder="${MX.esc(info?.l || slot)}" maxlength="60">
        </div>
        <div style="font-size:12px;color:var(--text3);margin-top:8px;padding:8px 10px;background:var(--bg3);border-radius:8px">
          <i class="fas fa-info-circle"></i> Le nom personnalisé s'applique à cette semaine uniquement.
        </div>
      </div>`,
      actions: [
        { label: 'Enregistrer', cls: 'primary-btn', fn: () => _doRenameSlot(dayId, slot) },
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
    setTimeout(() => { const el = document.getElementById('or-ren-name'); if (el) { el.focus(); el.select(); } }, 50);
  }

  async function _doRenameSlot(dayId, slot) {
    const name = (document.getElementById('or-ren-name')?.value || '').trim();
    if (!name) { MX.toast('Le nom ne peut pas être vide', true); return; }
    MX.closeModal();
    MX.syncStart();
    try {
      const key     = dayId + '_' + slot;
      const updated = Object.assign({}, _slotNames, { [key]: name });
      await db.collection('org_config').doc(_weekKey).set({ slotNames: updated }, { merge: true });
      MX.syncEnd();
      MX.toast('Créneau renommé ✓');
    } catch(e) { MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }

  // ── SLOT DUPLICATION ──
  function openDuplicateSlot(srcDayId, srcSlot) {
    const srcName = _getSlotName(srcDayId, srcSlot);
    const srcDay  = MX.DAYS.find(d => d.id === srcDayId);
    const dstOptions = MX.DAYS.flatMap(day => {
      if (day.id === srcDayId) return [];
      return MX.getDaySlots(day.id).map(s =>
        `<option value="${day.id}:${s}">${MX.esc(day.l)} — ${MX.esc(_getSlotName(day.id, s))}</option>`
      );
    }).join('');

    MX.showModal({
      title: 'Dupliquer le créneau',
      sub:   `${srcDay?.l || srcDayId} — ${srcName}`,
      body:  `<div class="or-form">
        <div class="or-form-row">
          <label class="or-form-lbl">Destination</label>
          <select id="or-sdup-dst" class="fi">
            <option value="">— Choisir un créneau —</option>
            ${dstOptions}
          </select>
        </div>
        <label class="or-checkbox or-checkbox--warn" style="margin-top:8px">
          <input type="checkbox" id="or-sdup-replace">
          <span>Remplacer les tâches existantes à la destination</span>
        </label>
      </div>`,
      actions: [
        { label: 'Dupliquer', cls: 'primary-btn', fn: () => _doDuplicateSlot(srcDayId, srcSlot) },
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
  }

  async function _doDuplicateSlot(srcDayId, srcSlot) {
    const val = document.getElementById('or-sdup-dst')?.value;
    if (!val) { MX.toast('Sélectionnez un créneau de destination', true); return; }
    const [dstDayId, dstSlot] = val.split(':');
    const replace = document.getElementById('or-sdup-replace')?.checked;
    MX.closeModal();
    const name = _currentUserName();
    await _bulk({ key: dstDayId, op: ['cpslot', srcDayId, srcSlot, dstDayId, dstSlot, !!replace].join('|'), label: _dayName(dstDayId), build: (docs, wk, opt) => {
      const there = docs.filter(t => t.dayId === dstDayId && t.slot === dstSlot);
      const base  = replace ? 0 : there.filter(t => !t.archivedFromActive).length;
      const src   = _copySources(docs.filter(t => t.dayId === srcDayId && t.slot === srcSlot)).map((t, i) => ({ id: t.id, data: {
        title: t.title || '', description: t.description || '',
        category: t.category || 'autre', type: t.type || 'unique',
        priority: t.priority || 'normale',
        assignedTo: t.assignedTo || null,
        weekKey: wk, dayId: dstDayId, slot: dstSlot,
        done: false, status: 'todo',
        doneBy: null, doneAt: null, comment: null,
        archivedFromActive: false, isDefault: false,
        createdBy: name, createdAt: FV.serverTimestamp(),
        order: base + i,
      } }));
      return _copyOps(`cp_${wk}_${dstDayId}-${dstSlot}_`, wk, src, docs, t => t.dayId === dstDayId && t.slot === dstSlot, { ...opt, replace });
    }, say: (st, plan, added) => {
      const notes = _copyNotes(st, plan, added);
      if (st.kept) return [`${st.written} tâche(s) copiée(s), ${_keptText(st.kept)}${notes ? ', ' + notes : ''}`, true];
      return st.written ? `${st.written} tâche(s) copiée(s)${notes ? ', ' + notes : ''} ✓` : 'Aucune tâche copiée' + (notes ? ' : ' + notes : '');
    } });
  }
  // Tâches copiables, dans l'ordre affiché. L'historique d'une occurrence récurrente
  // (validée ou supprimée : sans titre) n'est pas une tâche.
  function _copySources(docs) {
    return docs.filter(t => !t.archivedFromActive && !(t.isException && (t.deleted || !t.title)))
      .sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || (a.id < b.id ? -1 : 1));
  }

  // ── SLOT RESET ──
  function _resetSlot(dayId, slot) {
    const slotTasks = _tasks.filter(t => t.dayId === dayId && t.slot === slot);
    const day       = MX.DAYS.find(d => d.id === dayId);
    const slotName  = _getSlotName(dayId, slot);
    MX.showModal({
      title: 'Réinitialiser le créneau',
      sub:   `${day?.l || dayId} — ${slotName}`,
      body:  `<div style="display:flex;align-items:flex-start;gap:12px;padding:4px 0">
        <i class="fas fa-triangle-exclamation" style="color:var(--red);font-size:20px;margin-top:2px;flex-shrink:0"></i>
        <div style="font-size:13px;color:var(--text2);line-height:1.6">
          Cela va <strong style="color:var(--red)">supprimer les ${slotTasks.length} tâche(s)</strong> de ce créneau,
          le réactiver et effacer son nom personnalisé.<br>Cette action est irréversible.
        </div>
      </div>`,
      actions: [
        { label: 'Réinitialiser', cls: 'danger-btn', fn: () => _doResetSlot(dayId, slot) },
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
  }

  async function _doResetSlot(dayId, slot) {
    MX.closeModal();
    const seen = new Set(_tasks.filter(t => t.dayId === dayId && t.slot === slot).map(t => t.id));
    // Re-enable slot and clear custom name — écrit une fois le créneau vidé ;
    // calculé ici : la semaine affichée peut changer pendant l'opération.
    const defaultSlots = _getDefaultSlots(dayId);
    const current = _getActiveSlots(dayId);
    const updated = [...new Set([...current, slot])].filter(s => defaultSlots.includes(s));
    const newCfg  = Object.assign({}, _slotConfig, { [dayId]: updated });
    const newNames = Object.assign({}, _slotNames);
    delete newNames[dayId + '_' + slot];
    await _bulk({ key: dayId, op: 'reset|' + dayId + '|' + slot,
      build: docs => ({ dels: _delOps(docs.filter(t => seen.has(t.id) && t.dayId === dayId && t.slot === slot)) }),
      after: { slotConfig: newCfg, slotNames: newNames },
      say: st => st.kept ? ['Créneau NON réinitialisé : ' + st.deleted + ' supprimée(s), ' + _keptText(st.kept), true] : 'Créneau réinitialisé ✓' });
  }

  // ═══════════════════════════════════════════════════════
  //  DAY DUPLICATION
  // ═══════════════════════════════════════════════════════
  function openDuplicateDay(srcDayId) {
    const srcDay    = MX.DAYS.find(d => d.id === srcDayId);
    const noSrc     = !srcDayId;
    const otherDays = noSrc ? MX.DAYS : MX.DAYS.filter(d => d.id !== srcDayId);

    // Source selector (shown when called from header button with no srcDayId)
    const srcHtml = noSrc
      ? `<div class="or-form-row">
          <label class="or-form-lbl">Source</label>
          <select id="or-dup-src" class="fi" onchange="MX.Pages.OrgResp._onDupSrcChange(this.value)">
            <option value="">— Choisir la journée source —</option>
            ${MX.DAYS.map(d => `<option value="${d.id}">${d.l}</option>`).join('')}
          </select>
        </div>`
      : `<div class="or-form-row">
          <label class="or-form-lbl">Source</label>
          <div class="fi" style="background:var(--bg3);opacity:.8">${srcDay ? srcDay.l : srcDayId}</div>
        </div>`;

    const body = `<div>
      <div class="or-form-2col" style="margin-bottom:12px">
        ${srcHtml}
        <div class="or-form-row">
          <label class="or-form-lbl">Destination</label>
          <select id="or-dup-dst" class="fi" onchange="MX.Pages.OrgResp._updateDupPreview(document.getElementById('or-dup-src')?.value||'${srcDayId}',this.value)">
            <option value="">— Choisir un jour —</option>
            ${otherDays.map(d => `<option value="${d.id}">${d.l}</option>`).join('')}
          </select>
        </div>
      </div>
      <div class="or-dup-options" style="margin-bottom:12px">
        <div style="font-size:11px;font-weight:700;color:var(--text3);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Options de copie</div>
        <label class="or-checkbox"><input type="checkbox" id="or-dup-titles" checked><span>Titres et descriptions</span></label>
        <label class="or-checkbox"><input type="checkbox" id="or-dup-assign"><span>Affectations</span></label>
        <label class="or-checkbox"><input type="checkbox" id="or-dup-prio"><span>Priorités</span></label>
        <label class="or-checkbox"><input type="checkbox" id="or-dup-cat"><span>Catégories</span></label>
        <label class="or-checkbox or-checkbox--warn" style="margin-top:8px">
          <input type="checkbox" id="or-dup-replace">
          <span>Remplacer les tâches existantes (sinon : fusionner)</span>
        </label>
        <label class="or-checkbox" id="or-dup-skip-wrap" style="display:none;margin-top:4px">
          <input type="checkbox" id="or-dup-skip-uncovered">
          <span>Ignorer les créneaux non couverts à la destination</span>
        </label>
      </div>
      <div class="or-dup-preview" id="or-dup-preview">
        <div style="font-size:11px;font-weight:700;color:var(--text3);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Aperçu</div>
        <div style="color:var(--text3);font-size:12px">Sélectionnez les jours source et destination</div>
      </div>
    </div>`;

    MX.showModal({
      title:   'Dupliquer une journée',
      sub:     noSrc ? 'Copie les tâches d\'un jour vers un autre' : `Copie les tâches de ${srcDay ? srcDay.l : srcDayId} vers un autre jour`,
      body,
      actions: [
        { label: 'Dupliquer', cls: 'primary-btn', fn: () => {
            const sSrc = noSrc ? (document.getElementById('or-dup-src')?.value || '') : srcDayId;
            _doDuplicateDay(sSrc);
          }
        },
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
  }

  function _onDupSrcChange(newSrc) {
    // When source changes, reset destination options to exclude the new source
    const dst = document.getElementById('or-dup-dst');
    if (!dst) return;
    const curDst = dst.value;
    dst.innerHTML = `<option value="">— Choisir un jour —</option>` +
      MX.DAYS.filter(d => d.id !== newSrc).map(d => `<option value="${d.id}"${d.id===curDst?' selected':''}>${d.l}</option>`).join('');
    // Refresh preview
    if (curDst && curDst !== newSrc) _updateDupPreview(newSrc, curDst);
  }

  async function _updateDupPreview(srcDayId, dstDayId) {
    const preview = document.getElementById('or-dup-preview');
    if (!preview) return;
    const skipWrap = document.getElementById('or-dup-skip-wrap');

    if (!dstDayId) {
      preview.innerHTML = `<div style="font-size:11px;font-weight:700;color:var(--text3);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Aperçu</div>
        <div style="color:var(--text3);font-size:12px">Sélectionnez un jour de destination</div>`;
      if (skipWrap) skipWrap.style.display = 'none';
      return;
    }

    preview.innerHTML = `<div style="text-align:center;padding:12px;color:var(--text3);font-size:12px"><i class="fas fa-spinner fa-spin"></i> Analyse en cours…</div>`;

    const srcTasks = _tasks.filter(t => !t.archivedFromActive && t.dayId === srcDayId);
    const dstTasks = _tasks.filter(t => !t.archivedFromActive && t.dayId === dstDayId);
    const srcDay   = MX.DAYS.find(d => d.id === srcDayId);
    const dstDay   = MX.DAYS.find(d => d.id === dstDayId);

    // Load absences from Firestore
    let absentUsers = [];
    try {
      const date    = _getDateForDay(_weekKey, dstDayId);
      const dateStr = date ? date.toISOString().slice(0, 10) : '';
      if (dateStr) {
        const absSnap = await db.collection('absences').where('to', '>=', dateStr).get();
        absentUsers = absSnap.docs.map(d => d.data())
          .filter(a => (a.from || '').slice(0, 10) <= dateStr)
          .map(a => a.userId || a.name).filter(Boolean);
      }
    } catch(e) { /* non-critical */ }

    // Slot coverage analysis
    const dstActiveSlots  = _getActiveSlots(dstDayId);
    const srcSlots        = [...new Set(srcTasks.map(t => t.slot).filter(Boolean))];
    const uncoveredSlots  = srcSlots.filter(s => !dstActiveSlots.includes(s));
    const uncoveredCount  = srcTasks.filter(t => t.slot && uncoveredSlots.includes(t.slot)).length;

    // Absence conflicts
    const assigned  = srcTasks.map(t => t.assignedTo).filter(Boolean);
    const conflicts = [...new Set(assigned.filter(n => absentUsers.includes(n)))];

    let warnings = '';
    if (conflicts.length > 0) {
      warnings += `<div style="margin-top:8px;padding:8px 10px;background:rgba(239,68,68,.08);border:1px solid rgba(239,68,68,.2);border-radius:8px;font-size:12px;color:#EF4444">
        <i class="fas fa-triangle-exclamation"></i> <strong>${MX.esc(conflicts.join(', '))}</strong> ${conflicts.length > 1 ? 'sont absents' : 'est absent(e)'} ce jour-là.
      </div>`;
    }
    if (uncoveredSlots.length > 0) {
      if (skipWrap) skipWrap.style.display = '';
      warnings += `<div style="margin-top:8px;padding:8px 10px;background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.2);border-radius:8px;font-size:12px;color:#F59E0B">
        <i class="fas fa-triangle-exclamation"></i> ${uncoveredCount} tâche(s) dans des créneaux inactifs à la destination (${uncoveredSlots.map(s => SLOT_INFO[s]?.l || s).join(', ')}).
      </div>`;
    } else {
      if (skipWrap) skipWrap.style.display = 'none';
    }

    preview.innerHTML = `
      <div style="font-size:11px;font-weight:700;color:var(--text3);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Aperçu</div>
      <div class="or-dup-preview-grid">
        <div class="or-dup-preview-col">
          <div class="or-dup-preview-label">${srcDay ? srcDay.l : srcDayId}</div>
          <div class="or-dup-preview-cnt">${srcTasks.length} tâche(s)</div>
        </div>
        <div class="or-dup-preview-arrow"><i class="fas fa-arrow-right"></i></div>
        <div class="or-dup-preview-col">
          <div class="or-dup-preview-label">${dstDay ? dstDay.l : dstDayId}</div>
          <div class="or-dup-preview-cnt">${dstTasks.length} tâche(s) existante(s)</div>
        </div>
      </div>
      ${warnings}`;
  }

  async function _doDuplicateDay(srcDayId) {
    const dstDayId   = document.getElementById('or-dup-dst')?.value;
    if (!dstDayId)   { MX.toast('Sélectionnez un jour de destination', true); return; }
    const copyAssign  = document.getElementById('or-dup-assign')?.checked;
    const copyPrio    = document.getElementById('or-dup-prio')?.checked;
    const copyCat     = document.getElementById('or-dup-cat')?.checked;
    const replace     = document.getElementById('or-dup-replace')?.checked;
    const skipUncov   = document.getElementById('or-dup-skip-uncovered')?.checked;
    MX.closeModal();
    const name = _currentUserName(), dstActiveSlots = _getActiveSlots(dstDayId), shown = _weekKey;
    await _bulk({ key: dstDayId, op: ['cpday', srcDayId, dstDayId, !!copyAssign, !!copyPrio, !!copyCat, !!replace, !!skipUncov].join('|'), label: _dayName(dstDayId), build: (docs, wk, opt) => {
      const there = docs.filter(t => t.dayId === dstDayId);
      const base  = replace ? 0 : there.filter(t => !t.archivedFromActive).length;
      const src   = _copySources(docs.filter(t => t.dayId === srcDayId))
        .filter(t => !skipUncov || !t.slot || dstActiveSlots.includes(t.slot)).map((t, i) => ({ id: t.id, data: {
          title:       t.title || '',
          description: t.description || '',
          category:    copyCat  ? (t.category || 'autre')   : 'autre',
          type:        t.type || 'unique',
          priority:    copyPrio ? (t.priority || 'normale')  : 'normale',
          assignedTo:  copyAssign ? (t.assignedTo || null)   : null,
          weekKey:     wk,
          dayId:       dstDayId,
          slot:        t.slot || null,
          done:        false, status: 'todo',
          doneBy:      null, doneAt: null, comment: null,
          archivedFromActive: false,
          isDefault:   false,
          createdBy:   name, createdAt: FV.serverTimestamp(),
          order:       base + i,
        } }));
      return _copyOps(`cp_${wk}_${dstDayId}_`, wk, src, docs, t => t.dayId === dstDayId, { ...opt, replace });
    }, say: (st, plan, added) => {
      const notes = _copyNotes(st, plan, added);
      db.collection('admin_journal').add({
        action: 'duplicate_day', by: name, at: FV.serverTimestamp(),
        weekKey: shown, from: srcDayId, to: dstDayId, count: st.written,
      }).catch(() => {});
      const srcDay = MX.DAYS.find(d => d.id === srcDayId);
      const dstDay = MX.DAYS.find(d => d.id === dstDayId);
      const head = `${srcDay?.l || srcDayId} → ${dstDay?.l || dstDayId} : ${st.written} tâche(s) copiée(s)`;
      if (st.kept) return [`${head}, ${_keptText(st.kept)}${notes ? ', ' + notes : ''}`, true];
      if (!st.written) return 'Aucune tâche copiée' + (notes ? ' : ' + notes : '');
      return `${head}${notes ? ', ' + notes : ''} ✓`;
    } });
  }

  // ═══════════════════════════════════════════════════════
  //  WEEK DUPLICATION
  // ═══════════════════════════════════════════════════════
  function openDuplicateWeek() {
    const nextKey = _offsetWeekKey(_weekKey, 1);
    const body = `<div>
      <div style="background:var(--bg3);border-radius:10px;padding:12px 14px;margin-bottom:12px">
        <div style="font-size:12px;color:var(--text3);margin-bottom:4px">Source</div>
        <div style="font-size:14px;font-weight:600;color:var(--text1)">${_weekLabel(_weekKey)}</div>
      </div>
      <div style="background:var(--bg3);border-radius:10px;padding:12px 14px;margin-bottom:14px">
        <div style="font-size:12px;color:var(--text3);margin-bottom:4px">Destination</div>
        <div style="font-size:14px;font-weight:600;color:var(--cyan)">${_weekLabel(nextKey)}</div>
      </div>
      <div class="or-dup-options">
        <div style="font-size:11px;font-weight:700;color:var(--text3);text-transform:uppercase;letter-spacing:.05em;margin-bottom:8px">Options</div>
        <label class="or-checkbox"><input type="checkbox" id="or-wdup-tasks" checked><span>Tâches planning (avec jour/créneau)</span></label>
        <label class="or-checkbox"><input type="checkbox" id="or-wdup-kanban" checked><span>Tâches hebdomadaires (Kanban)</span></label>
        <label class="or-checkbox"><input type="checkbox" id="or-wdup-assign"><span>Conserver les affectations</span></label>
        <label class="or-checkbox or-checkbox--warn" style="margin-top:8px">
          <input type="checkbox" id="or-wdup-replace">
          <span>Remplacer les tâches existantes de la semaine suivante</span>
        </label>
      </div>
    </div>`;

    MX.showModal({
      title:   'Dupliquer la semaine',
      sub:     `Copier vers ${_weekLabel(nextKey)}`,
      body,
      actions: [
        { label: 'Dupliquer', cls: 'primary-btn', fn: () => _doDuplicateWeek(nextKey) },
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
  }

  // Une duplication à la fois par semaine de destination sur l'appareil (double
  // clic, _busyOps). La garantie entre appareils vient de _duplicateWeek.
  // decision : { opts, shown, keep } — réponses aux tâches d'identité incertaine.
  async function _doDuplicateWeek(nextKey, decision) {
    const lock = nextKey + '|dupweek';
    const sameRun = _busyOps.get(lock);
    const on   = id => !!document.getElementById(id)?.checked;
    const opts = decision ? decision.opts : { srcKey: _weekKey, copyTasks: on('or-wdup-tasks'), copyKanban: on('or-wdup-kanban'), copyAssign: on('or-wdup-assign'), replace: on('or-wdup-replace') };
    const label = _weekLabel(nextKey), opId = ['week', opts.srcKey, !!opts.copyTasks, !!opts.copyKanban, !!opts.copyAssign, !!opts.replace].join('|');
    if (sameRun) {
      if (sameRun !== opId) MX.toast('Opération NON lancée : une autre duplication est en cours vers ' + label + '. Réessayez quand elle est terminée', true);
      return;
    }
    MX.closeModal();
    _busyOps.set(lock, opId);
    MX.syncStart();
    const run = { st: _newStats(), ops: [], tries: 0, left: Infinity, olds: null, was: null, claim: _claimOf(nextKey, '*', opId), resume: false };
    try {
      const r = await _duplicateWeek(nextKey, opts, decision, run);
      MX.syncEnd();
      if (r.status === 'closed') return MX.toast('Semaine clôturée : aucune tâche copiée vers ' + label, true);
      if (r.status === 'confirm') {
        return _askTasks({
          title: 'Tâches à confirmer avant duplication', sub: label, okLabel: 'Dupliquer',
          items: r.asks.map(x => ({ key: x.t.id, t: x.t, why: x.gone ? 'Supprimée de la semaine de destination. L\'ajouter de nouveau ?'
              : x.twice ? 'Contrôle par défaut présent plusieurs fois, à l\'identique, dans la semaine copiée : double à ne pas reprendre, ou à copier aussi ?'
              : 'Une tâche de même titre existe déjà dans la semaine de destination : la même tâche, ou une autre ?',
            info: [(MX.DAYS.find(d => d.id === x.t.dayId) || {}).l].concat(x.t.assignedTo || []).filter(Boolean).join(' · ') })),
          onOk: (shown, keep) => _doDuplicateWeek(nextKey, { opts, shown, keep }),
          onCancel: () => MX.toast('Duplication annulée : aucune tâche copiée', true),
        });
      }
      const pl     = (n, one, many) => n + ' ' + (n > 1 ? many : one);
      const detail = [r.present ? pl(r.present, 'déjà présente', 'déjà présentes') : '', r.refused ? pl(r.refused, 'non copiée selon votre choix', 'non copiées selon vos choix') : '',
        r.added ? pl(r.added, 'ajoutée entre-temps, conservée', 'ajoutées entre-temps, conservées') : '',
        r.series ? pl(r.series, 'récurrente, déjà générée automatiquement', 'récurrentes, déjà générées automatiquement') : ''].filter(Boolean).join(', ');
      if (!r.copied && !r.deleted) return MX.toast('Aucune tâche ajoutée vers ' + label + ' : ' + (detail || 'aucune tâche à copier'));
      db.collection('admin_journal').add({
        action: 'duplicate_week', by: _currentUserName(), at: FV.serverTimestamp(),
        from: opts.srcKey, to: nextKey, count: r.copied,
      }).catch(() => {});
      if (r.kept) return MX.toast('Semaine dupliquée vers ' + label + ' avec réserve — ' + pl(r.copied, 'tâche copiée', 'tâches copiées') + ', ' + _keptText(r.kept) + (detail ? ' (' + detail + ')' : ''), true);
      MX.toast('Semaine dupliquée vers ' + label + ' ✓ — ' + pl(r.copied, 'tâche copiée', 'tâches copiées') + (detail ? ' (' + detail + ')' : ''));
    } catch(e) {
      await _failed(e, nextKey, run.st, run.ops, run.claim);
    } finally { _busyOps.delete(lock); }
  }
  // Copie par lots (_runLots), idempotente quel que soit le nombre d'appareils :
  //   • identifiants déterministes, communs avec l'initialisation pour les tâches
  //     hebdomadaires (seed_{semaine}_…) ; ponctuelles : dup_{semaine}_{origine} ;
  //   • chaque identifiant est relu DANS la transaction : une tâche présente n'est
  //     jamais réécrite (sauf « Remplacer », demandé explicitement) ;
  //   • la configuration de la semaine est lue ET écrite (copyRev) dans la même
  //     transaction : une duplication ou une initialisation simultanée oblige à
  //     tout relire et recalculer, questions comprises ;
  //   • semaine clôturée : aucune écriture ;
  //   • tâches récurrentes : une occurrence validée, déplacée ou modifiée
  //     (isException) est l'historique d'UNE date, pas une tâche : ni copiée, ni
  //     supprimée par « Remplacer ». Une série qui produit déjà ses occurrences
  //     dans la destination n'y est pas copiée en plus.
  // « Remplacer » : les anciennes tâches (liste figée au départ) ne sont supprimées
  // qu'une fois TOUTES les nouvelles relues sur le serveur.
  async function _duplicateWeek(nextKey, opts, decision, run) {
    const { srcKey, copyTasks, copyKanban, copyAssign, replace } = opts;
    const cfgRef = db.collection('org_config').doc(nextKey);
    const name = _currentUserName(), net = _netRun(), st = run.st, claim = run.claim;
    const nextDates = _weekKeyToDates(nextKey);
    const read = async wk => (await _readWeek(net, wk)).filter(t => !t.isException);
    const stop = cfg => _isWeekClosedCfg(cfg) ? 'closed' : null;
    for (;;) {
      const written = new Set(st.done.filter(op => op.set).map(op => op.from));
      // Configuration AVANT les tâches (voir _seedWeekOnce).
      const cfg0Snap = await net.step(cfgRef.get({ source: 'server' }));
      const cfg0 = cfg0Snap.exists ? (cfg0Snap.data() || {}) : {};
      if (_isWeekClosedCfg(cfg0)) return { status: 'closed' };
      if (!claim.held) run.resume = _claimStart(cfg0, claim); // passage d'une autre opération : arrêt
      const [source, nextExisting] = await Promise.all([read(srcKey), read(nextKey)]);
      source.sort((a, b) => (a.order ?? 999) - (b.order ?? 999) || (a.id < b.id ? -1 : 1));

      const roots  = _weeklyRoots(source);
      const wanted = source.filter(t => !t.archivedFromActive && (t.dayId ? copyTasks : copyKanban));
      const series = wanted.filter(t => t.recurrence && _recurrenceOccurrencesForWeek(t, nextDates).length);
      const plan = wanted.filter(t => !series.includes(t)).map((t, i) => {
        const weekly = _isWeekly(t), root = roots.get(t.id), dk = weekly && !root ? _defaultKey(t) : null;
        const key = dk !== null ? 'd:' + dk : weekly ? 'c:' + root : null;
        const id  = dk !== null ? `seed_${nextKey}_d${dk}` : weekly ? `seed_${nextKey}_c_${root}`
          : `dup_${nextKey}_${String(t.id).replace(/^(?:dup_\d{4}_W\d{2}_)+/, '')}`;
        return { t, i, dk, weekly, root, key, id, extra: weekly && dk === null && _defaultKey(t) !== null };
      });
      const ids = new Set(plan.map(x => x.id));
      if (replace && !plan.length) throw _halt('remplacement refusé : la semaine copiée ne contient aucune tâche à copier');
      // Figés tant que rien n'est écrit : anciennes tâches et leurs empreintes.
      if (!run.olds || !claim.held) {
        run.olds  = replace ? nextExisting.filter(t => !t.recurrence && !ids.has(t.id)) : [];
        run.was   = new Map(replace && !run.resume ? nextExisting.map(t => [t.id, _print(t)]) : []);
        run.known = new Set(nextExisting.map(t => t.id));
      }
      // Double d'un contrôle par défaut strictement identique à un autre : doute.
      const look  = t => JSON.stringify([_defaultKey(t), String(t.description || '').trim(), t.dayId || null, t.slot || null, [].concat(t.assignedTo || []).slice().sort(), t.priority || 'normale']);
      const twice = x => x.extra && plan.some(y => y !== x && y.weekly && look(y.t) === look(x.t));

      // Déjà présente ? Seule une identité CERTAINE évite la copie : même tâche
      // hebdomadaire (key) ou ponctuelle déjà copiée (copiedFrom). Même titre
      // sans identité certaine, ou tâche supprimée de la destination : le
      // responsable décide, rien n'est écarté ni recréé d'office.
      // « Remplacer » repris après une coupure : les copies déjà faites, même
      // modifiées depuis, sont conservées.
      const kept      = replace ? (run.resume ? nextExisting.filter(k => ids.has(k.id)) : []) : nextExisting;
      const gone      = replace ? {} : (cfg0.removed || {});
      const existKeys = new Set(kept.map(_taskKey)), existIds = new Set(kept.map(k => k.id));
      const already   = x => (x.weekly ? existKeys.has(x.key) : existIds.has(x.id)) || kept.some(k => k.copiedFrom === x.t.id);
      // Copie certaine d'une tâche de la source : n'est donc pas « peut-être » une autre.
      const keys = new Set(plan.map(x => x.key)), srcIds = new Set(source.map(t => t.id));
      const others    = kept.filter(k => !srcIds.has(k.copiedFrom) && !(_isWeekly(k) ? keys.has(_taskKey(k)) : ids.has(k.id)));
      const wasGone   = x => x.weekly && !!gone[x.key];
      const unsure    = x => !written.has(x.id) && !already(x) && (wasGone(x) || twice(x) || others.some(k => _isWeekly(k) === x.weekly && (x.weekly ? _maybeSame(k, x.t) : _normTitle(k.title) === _normTitle(x.t.title))));
      const asks      = plan.filter(unsure);
      const dec       = decision || { shown: [], keep: [] };
      if (asks.some(x => !dec.shown.includes(x.t.id))) return { status: 'confirm', asks: asks.map(x => ({ t: x.t, gone: wasGone(x), twice: twice(x) })) };
      const refused = x => dec.shown.includes(x.t.id) && !dec.keep.includes(x.t.id);

      const sets = plan.filter(x => !written.has(x.id) && !already(x) && !refused(x)).map(x => ({ id: x.id, from: x.id, was: run.was.get(x.id),
        same: c => c.weekKey === nextKey && (x.weekly ? _taskKey(c) === x.key : c.copiedFrom === x.t.id || (c.id === x.id && !!c.copiedFrom)),
        set: {
          title: x.t.title || '', description: x.t.description || '',
          category: x.t.category || 'autre', type: x.t.type || 'hebdomadaire',
          priority: x.t.priority || 'normale',
          assignedTo: copyAssign ? (x.t.assignedTo || null) : null,
          weekKey: nextKey,
          dayId:  x.t.dayId || null,
          slot:   x.t.slot  || null,
          done: false, status: 'todo',
          doneBy: null, doneAt: null, comment: null,
          archivedFromActive: false, isDefault: false,
          createdBy: name, createdAt: FV.serverTimestamp(),
          order: (nextExisting.length + x.i), copiedFrom: x.t.id,
          ...(!x.weekly ? {} : x.dk !== null ? { defaultKey: x.dk }
            : { seedRoot: x.root, ...(x.extra || _lookalike(x.t) !== null ? { idUnsure: true } : {}) }),
        } }));
      const here = new Set(nextExisting.map(t => t.id));
      const dels = _delOps(run.olds.filter(t => here.has(t.id) && !ids.has(t.id)))
        .map(op => (keys.has(_taskKey(op.trace)) ? { ...op, trace: null } : op));
      if (!run.ops.length) run.ops = sets.concat(dels);

      const o = { net, weekKey: nextKey, st, rev: true, cfg0, stop, claim, ops: sets };
      let r = await _runLots(o), added = 0;
      if (r.status === 'done') {
        const docs = sets.length || dels.length ? await _confirmSets(net, nextKey, st) : [];
        if (replace) added = docs.filter(t => !t.isException && !t.recurrence && !run.known.has(t.id) && !ids.has(t.id)).length;
        o.ops = dels;
        if (dels.length) r = await _runLots(o);
      }
      if (r.status === 'closed') {
        if (st.written + st.deleted) throw new Error(CLOSED_MID);
        return r;
      }
      if (r.status === 'stale') {
        // Un autre appareil a écrit : tout relire. Abandon seulement si RIEN n'avance.
        const left = sets.length + dels.length;
        run.tries = left < run.left ? 0 : run.tries + 1; run.left = left;
        if (run.tries > _MAX_RETRY) throw new Error('semaine modifiée en même temps par un autre appareil, réessayez');
        continue;
      }
      await _claimFinish(net, claim, null);
      const out = plan.filter(x => !written.has(x.id) && !already(x) && refused(x)).length;
      const safe = st.done.filter(op => op.set).length;
      return { status: 'done', copied: st.written, deleted: st.deleted, refused: out, kept: st.kept, added, present: Math.max(0, plan.length - Math.max(safe - st.present, st.written) - out), series: series.length };
    }
  }

  // ═══════════════════════════════════════════════════════
  //  TEMPLATES
  // ═══════════════════════════════════════════════════════
  function openTemplateSave(dayId) {
    const day      = MX.DAYS.find(d => d.id === dayId);
    const dayTasks = _tasks.filter(t => !t.archivedFromActive && t.dayId === dayId);
    if (dayTasks.length === 0) { MX.toast('Aucune tâche à sauvegarder dans ce modèle', true); return; }

    MX.showModal({
      title: 'Sauvegarder comme modèle',
      sub:   `${dayTasks.length} tâche(s) de ${day?.l || dayId}`,
      body:  `<div class="or-form">
        <div class="or-form-row">
          <label class="or-form-lbl">Nom du modèle <span style="color:var(--red)">*</span></label>
          <input id="or-tpl-name" class="fi" placeholder="ex: Samedi Standard, Jour Férié…" maxlength="80">
        </div>
        <div class="or-form-row">
          <label class="or-form-lbl">Description</label>
          <input id="or-tpl-desc" class="fi" placeholder="Optionnel" maxlength="200">
        </div>
      </div>`,
      actions: [
        { label: 'Sauvegarder', cls: 'primary-btn', fn: () => _doSaveTemplate(dayId) },
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
    setTimeout(() => document.getElementById('or-tpl-name')?.focus(), 50);
  }

  async function _doSaveTemplate(dayId) {
    const name = (document.getElementById('or-tpl-name')?.value || '').trim();
    if (!name) { MX.toast('Le nom du modèle est obligatoire', true); return; }
    const desc  = (document.getElementById('or-tpl-desc')?.value || '').trim();
    const tasks = _tasks.filter(t => !t.archivedFromActive && t.dayId === dayId);
    MX.closeModal();
    MX.syncStart();
    try {
      const user = _currentUserName();
      await db.collection('org_templates').add({
        name, description: desc,
        dayId,
        createdBy: user, createdAt: FV.serverTimestamp(),
        tasks: tasks.map(t => ({
          title: t.title, description: t.description || '',
          category: t.category || 'autre', type: t.type || 'unique',
          priority: t.priority || 'normale', slot: t.slot || null,
          assignedTo: t.assignedTo || null,
        })),
      });
      // Refresh templates
      const snap = await db.collection('org_templates').get();
      _templates = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      MX.syncEnd();
      MX.toast('Modèle "' + name + '" sauvegardé ✓');
    } catch(e) { MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }

  function openTemplateApply(dayId) {
    if (_templates.length === 0) {
      MX.toast('Aucun modèle disponible. Sauvegardez d\'abord une journée comme modèle.', true);
      return;
    }
    const day   = MX.DAYS.find(d => d.id === dayId);
    const noDst = !dayId;

    const dstHtml = noDst
      ? `<div class="or-form-row" style="margin-bottom:10px">
          <label class="or-form-lbl">Appliquer sur</label>
          <select id="or-tpl-dst-day" class="fi">
            <option value="">— Choisir un jour —</option>
            ${MX.DAYS.map(d => `<option value="${d.id}">${d.l}</option>`).join('')}
          </select>
        </div>`
      : '';

    const tplList = _templates.map((tpl, i) => `
      <div class="or-tpl-item" onclick="document.querySelectorAll('.or-tpl-item').forEach(x=>x.classList.remove('or-tpl-item--sel'));this.classList.add('or-tpl-item--sel');document.getElementById('or-tpl-sel').value='${tpl.id}'">
        <div class="or-tpl-name">${MX.esc(tpl.name)}</div>
        <div class="or-tpl-meta">${tpl.tasks ? tpl.tasks.length : 0} tâche(s)${tpl.description ? ' — ' + MX.esc(tpl.description) : ''}</div>
        <button class="or-tpl-del" onclick="event.stopPropagation();MX.Pages.OrgResp._deleteTemplate('${tpl.id}')" title="Supprimer ce modèle"><i class="fas fa-trash"></i></button>
      </div>`).join('');

    MX.showModal({
      title: 'Appliquer un modèle',
      sub:   noDst ? 'Choisissez un modèle et un jour cible' : `Sur ${day?.l || dayId}`,
      body:  `<input type="hidden" id="or-tpl-sel" value="">
        ${dstHtml}
        <div class="or-tpl-list">${tplList}</div>
        <label class="or-checkbox or-checkbox--warn" style="margin-top:10px">
          <input type="checkbox" id="or-tpl-replace">
          <span>Remplacer les tâches existantes</span>
        </label>`,
      actions: [
        { label: 'Appliquer', cls: 'primary-btn', fn: () => {
            const dst = noDst ? (document.getElementById('or-tpl-dst-day')?.value || '') : dayId;
            if (!dst) { MX.toast('Sélectionnez un jour de destination', true); return; }
            _doApplyTemplate(dst);
          }
        },
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
  }

  async function _doApplyTemplate(dayId) {
    const tplId   = document.getElementById('or-tpl-sel')?.value;
    const replace = document.getElementById('or-tpl-replace')?.checked;
    const tpl     = _templates.find(t => t.id === tplId);
    if (!tpl) { MX.toast('Sélectionnez un modèle', true); return; }
    MX.closeModal();
    const name = _currentUserName();
    await _bulk({ key: dayId, op: ['tpl', dayId, tplId, !!replace].join('|'), label: tpl.name, build: (docs, wk, opt) => {
      const there = docs.filter(t => t.dayId === dayId);
      const base  = replace ? 0 : there.filter(t => !t.archivedFromActive).length;
      const src   = (tpl.tasks || []).map((t, i) => ({ id: tplId + '_' + i, data: {
        title: t.title || '', description: t.description || '',
        category: t.category || 'autre', type: t.type || 'unique',
        priority: t.priority || 'normale',
        slot: t.slot || null, assignedTo: t.assignedTo || null,
        weekKey: wk, dayId,
        done: false, status: 'todo',
        doneBy: null, doneAt: null, comment: null,
        archivedFromActive: false, isDefault: false,
        createdBy: name, createdAt: FV.serverTimestamp(),
        order: base + i,
      } }));
      return _copyOps(`tpl_${wk}_${dayId}_`, wk, src, docs, t => t.dayId === dayId, { ...opt, replace });
    }, say: (st, plan, added) => {
      const notes = _copyNotes(st, plan, added), head = 'Modèle "' + tpl.name + '"';
      if (st.kept) return [`${head} : ${st.written} tâche(s) ajoutée(s), ${_keptText(st.kept)}${notes ? ', ' + notes : ''}`, true];
      return st.written || st.deleted ? head + ' appliqué ✓' + (notes ? ' (' + notes + ')' : '') : head + ' : rien ajouté' + (notes ? ' (' + notes + ')' : '');
    } });
  }

  async function _deleteTemplate(tplId) {
    if (!confirm('Supprimer ce modèle ?')) return;
    try {
      await db.collection('org_templates').doc(tplId).delete();
      _templates = _templates.filter(t => t.id !== tplId);
      MX.toast('Modèle supprimé');
      MX.closeModal();
    } catch(e) { MX.toast('Erreur: ' + e.message, true); }
  }

  // ═══════════════════════════════════════════════════════
  //  DRAG AND DROP
  // ═══════════════════════════════════════════════════════
  // ── GLISSER-DÉPOSER — jour à jour uniquement (plus de créneau). Pas de
  // mise à jour optimiste : la carte ne bouge visuellement qu'une fois
  // Firestore confirmé, donc rien à restaurer en cas d'échec — elle reste
  // simplement à sa place, avec un message clair. ──
  function _onDragStart(event, taskId, srcDayId) {
    _dragData = { taskId, srcDayId };
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', taskId);
    const el = event.currentTarget;
    setTimeout(() => el && el.classList.add('or-tc--dragging'), 0);
  }

  function _onDragEnd(event) {
    const el = event.currentTarget;
    if (el) el.classList.remove('or-tc--dragging');
    _dragData = null;
  }

  function _onDragOver(event, dstDayId) {
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    const el = document.getElementById('or-daycol-' + dstDayId);
    if (el) el.classList.add('or-day-col-body--drag-over');
  }

  function _onDragLeave(event) {
    const el = event.currentTarget;
    if (el) el.classList.remove('or-day-col-body--drag-over');
  }

  async function _onDrop(event, dstDayId) {
    event.preventDefault();
    const el = document.getElementById('or-daycol-' + dstDayId);
    if (el) el.classList.remove('or-day-col-body--drag-over');

    if (!_dragData) return;
    const { taskId, srcDayId } = _dragData;
    _dragData = null;

    if (srcDayId === dstDayId) return; // même jour, rien à faire

    MX.syncStart();
    try {
      if (taskId.startsWith('int_')) {
        const srcId   = taskId.slice(4);
        const newDate = _dayIdToDate(dstDayId);
        const upd     = { cpDayId: dstDayId };
        if (newDate) upd.startDate = newDate;
        await db.collection('interventions').doc(srcId).update(upd);
      } else if (taskId.startsWith('pmp_')) {
        const srcId   = taskId.slice(4);
        const newDate = _dayIdToDate(dstDayId);
        const upd     = { cpDayId: dstDayId };
        if (newDate) upd.dueDate = newDate;
        await db.collection('pmp_interventions').doc(srcId).update(upd);
      } else if (taskId.includes('__occ_')) {
        // Occurrence d'une tâche récurrente : le déplacement ne concerne
        // QUE cette occurrence (document d'exception à id déterministe,
        // jamais de duplication) — la règle de récurrence d'origine (et
        // donc toute la série) n'est jamais modifiée par ce geste.
        const [seriesId, occurrenceDate] = taskId.split('__occ_');
        const excId = seriesId + '_occ_' + occurrenceDate;
        await db.collection('org_tasks').doc(excId).set({
          seriesId, occurrenceDate, weekKey: _weekKey, dayId: dstDayId,
          isException: true, deleted: false,
          updatedBy: _currentUserName(), updatedAt: FV.serverTimestamp(),
        }, { merge: true });
      } else if (_recurOrigins.some(o => o.id === taskId)) {
        // Carte du document d'origine lui-même, sur sa semaine d'ancrage :
        // on ne déplace QUE cette occurrence (document d'exception), jamais
        // le document d'origine — un déplacement ne doit pas changer la
        // règle de récurrence de toute la série par erreur.
        const origin = _recurOrigins.find(o => o.id === taskId);
        const anchorDate = _originAnchorDate(origin);
        const excId = taskId + '_occ_' + anchorDate;
        await db.collection('org_tasks').doc(excId).set({
          seriesId: taskId, occurrenceDate: anchorDate, weekKey: _weekKey, dayId: dstDayId,
          isException: true, deleted: false,
          updatedBy: _currentUserName(), updatedAt: FV.serverTimestamp(),
        }, { merge: true });
      } else {
        await db.collection('org_tasks').doc(taskId).update({ dayId: dstDayId });
      }
      MX.syncEnd();
      MX.toast('Tâche déplacée ✓');
    } catch(e) {
      MX.syncFail();
      MX.toast('Déplacement impossible (' + e.message + ') — la tâche reste à sa place.', true);
    }
  }

  // ── SESSION TEARDOWN ──
  // État d'affichage lié à la SESSION (jamais aux données) : onglet, vue
  // Planning / Timeline / simplifiée, et état mémoire de la vue simplifiée.
  function _viewIdentity() {
    const st = MX.state || {};
    if (st.currentUser) return 'u_' + (st.currentUser.id || st.currentUser.name || '');
    if (st.adminUser)   return 'admin_' + (st.adminUser.uid || '');
    return '';
  }
  function _resetViewState() {
    _tab    = 'planning';
    _cpView = 'planning';
    try { MX.Pages.OrgRespSimple && MX.Pages.OrgRespSimple._resetSession && MX.Pages.OrgRespSimple._resetSession(); } catch (e) {}
  }
  function _destroy() {
    _resetViewState();
    _viewSessionKey = null;
    if (_unsub)        { _unsub();        _unsub        = null; }
    if (_unsubCfg)     { _unsubCfg();     _unsubCfg     = null; }
    if (_unsubInts)    { _unsubInts();    _unsubInts    = null; }
    if (_unsubPmpInts) { _unsubPmpInts(); _unsubPmpInts = null; }
    if (_unsubRecur)   { _unsubRecur();   _unsubRecur   = null; }
    if (_unsubPrio)    { _unsubPrio();    _unsubPrio    = null; }
    _tasks         = [];
    _interventions = [];
    _pmpInts       = [];
    _recurOrigins  = [];
    _prioLevels    = [];
    _weekKey       = null;
    _inHistory     = false;
  }

  // ═══════════════════════════════════════════════════════
  //  TASK FORM (Planning-aware)
  // ═══════════════════════════════════════════════════════
  function openAddDayTask(dayId) {
    const day = MX.DAYS.find(d => d.id === dayId);
    MX.showModal({
      title:   'Nouvelle tâche',
      sub:     day?.l || dayId,
      body:    _taskFormBody({ dayId }),
      noAutoClose: true,
      actions: [
        { label: 'Créer', cls: 'primary-btn', fn: () => _doAdd() },
        { label: 'Annuler', cls: 'cancel', fn: () => MX.closeModal() }
      ]
    });
    setTimeout(() => document.getElementById('or-f-title')?.focus(), 50);
  }

  // ── FORMULAIRE TÂCHE ── (création ET édition, origine ET occurrence)
  // Le jour (ou les jours, en récurrence hebdomadaire) est TOUJOURS demandé
  // — jamais de champ caché/absent — pour qu'une tâche ne puisse plus être
  // enregistrée sans jour valide et donc ne plus jamais disparaître
  // silencieusement de la grille (voir _doAdd/_doEdit, qui revalident en
  // profondeur avant écriture).
  function _taskFormBody(defaults) {
    const d     = defaults || {};
    const prio  = _effPriority(d);
    const cats  = ['sécurité','réglementaire','stock','administratif','hébergement','autre'];
    const recur = d.recurrence || '';

    const selectedDays = recur === 'weekly' && Array.isArray(d.recurDays) && d.recurDays.length
      ? d.recurDays : (d.dayId ? [d.dayId] : []);
    const isMultiDay = recur === 'weekly';
    const daypickHtml = `<div class="or-daypick" id="or-f-daypick" data-multi="${isMultiDay}">
      ${MX.DAYS.map(dy => `<button type="button" class="or-daypick-btn${selectedDays.includes(dy.id) ? ' on' : ''}" data-day="${dy.id}" onclick="MX.Pages.OrgResp._toggleDayPick(this)">${dy.s}</button>`).join('')}
    </div>`;

    const prioHtml = `<div class="or-prio-pills">
      ${_sortedPrioLevels().map(lvl => {
        const isOn = lvl.id === prio;
        const bg   = _prioBg(lvl.color);
        return `<label class="or-prio-pill${isOn ? ' or-prio-pill--on' : ''}" style="--prio-color:${lvl.color};--prio-bg:${bg}">
          <input type="radio" name="or-f-prio" value="${MX.esc(lvl.id)}" ${isOn ? 'checked' : ''} style="display:none" onchange="MX.Pages.OrgResp._onPrioChange(this)">
          <span class="or-prio-pill-dot"></span>${MX.esc(lvl.label)}
        </label>`;
      }).join('')}
    </div>`;

    const monthlyDisplay    = recur === 'monthly' ? '' : 'style="display:none"';
    const recurRangeDisplay = recur ? '' : 'style="display:none"';
    const recurHtml = `
      <div class="or-form-row">
        <label class="or-form-lbl">Récurrence</label>
        <div class="or-recur-pills" id="or-f-recur-pills">
          ${[
            { v: '',        l: 'Aucune' },
            { v: 'daily',   l: 'Tous les jours' },
            { v: 'weekly',  l: 'Toutes les semaines' },
            { v: 'monthly', l: 'Tous les mois' },
          ].map(({ v, l }) => `<label class="or-recur-pill${v===recur?' or-recur-pill--on':''}" data-val="${v}">
            <input type="radio" name="or-f-recur" value="${v}" ${v===recur?'checked':''} style="display:none" onchange="MX.Pages.OrgResp._onRecurChange(this)">
            ${l}
          </label>`).join('')}
        </div>
      </div>
      <div class="or-form-row" id="or-f-monthly-rule" ${monthlyDisplay}>
        <label class="or-form-lbl">Règle mensuelle</label>
        <select id="or-f-monthly-nth" class="fi">
          ${[['1','1ère'],['2','2e'],['3','3e'],['4','4e'],['last','Dernière']].map(([v,l]) => `<option value="${v}"${d.recurMonthly && String(d.recurMonthly.nth)===v?' selected':''}>${l}</option>`).join('')}
        </select>
        <div class="or-form-hint">semaine du mois, pour le jour sélectionné ci-dessus</div>
      </div>
      <div class="or-form-2col" id="or-f-recur-range" ${recurRangeDisplay}>
        <div class="or-form-row">
          <label class="or-form-lbl">Début (optionnel)</label>
          <input type="date" id="or-f-recur-start" class="fi" value="${MX.esc(d.recurStart || '')}">
        </div>
        <div class="or-form-row">
          <label class="or-form-lbl">Fin (optionnel)</label>
          <input type="date" id="or-f-recur-end" class="fi" value="${MX.esc(d.recurEnd || '')}">
        </div>
      </div>`;

    return `<div class="or-form">
      <div class="or-form-row">
        <label class="or-form-lbl">Titre <span class="or-req">*</span></label>
        <input id="or-f-title" class="fi" value="${MX.esc(d.title || '')}" placeholder="Nom de la tâche" maxlength="150">
      </div>
      <div class="or-form-row">
        <label class="or-form-lbl">Description</label>
        <input id="or-f-desc" class="fi" value="${MX.esc(d.description || '')}" placeholder="Détails optionnels" maxlength="300">
      </div>
      <div class="or-form-row">
        <label class="or-form-lbl">Priorité</label>
        ${prioHtml}
      </div>
      <div class="or-form-row">
        <label class="or-form-lbl">Techniciens affectés</label>
        ${_techPickerHtml(_taskTechs(d))}
      </div>
      <div class="or-form-row">
        <label class="or-form-lbl">Jour <span class="or-req">*</span></label>
        ${daypickHtml}
      </div>
      ${recurHtml}
      <details class="or-form-advanced">
        <summary class="or-form-advanced-toggle">
          <i class="fas fa-sliders"></i>
          <span>Options avancées</span>
          <i class="fas fa-chevron-right or-form-advanced-chevron"></i>
        </summary>
        <div class="or-form-row">
          <label class="or-form-lbl">Type d'élément</label>
          ${_itypePicker(d.itemType)}
        </div>
        <div class="or-form-2col">
          <div class="or-form-row">
            <label class="or-form-lbl">Catégorie</label>
            <select id="or-f-cat" class="fi">
              ${cats.map(c => `<option value="${c}"${c === (d.category || 'autre') ? ' selected' : ''}>${c.charAt(0).toUpperCase()+c.slice(1)}</option>`).join('')}
            </select>
          </div>
          <div class="or-form-row">
            <label class="or-form-lbl">Local / Zone</label>
            <input id="or-f-location" class="fi" value="${MX.esc(d.location || '')}" placeholder="ex: Hall, Étage 1…" maxlength="100">
          </div>
        </div>
        <div class="or-form-row">
          <label class="or-form-lbl">Durée (min)</label>
          <input id="or-f-duration" type="number" class="fi" value="${d.duration || ''}" placeholder="ex: 30" min="5" max="480">
        </div>
      </details>
    </div>`;
  }

  // ── Interactions du formulaire (jour / priorité / récurrence) ──
  function _toggleDayPick(btn) {
    const container = btn.closest('.or-daypick');
    if (!container) return;
    if (container.dataset.multi === 'true') {
      btn.classList.toggle('on');
    } else {
      container.querySelectorAll('.or-daypick-btn').forEach(b => b.classList.remove('on'));
      btn.classList.add('on');
    }
  }

  function _onPrioChange(radio) {
    const container = radio.closest('.or-prio-pills');
    if (!container) return;
    container.querySelectorAll('.or-prio-pill').forEach(p => p.classList.remove('or-prio-pill--on'));
    radio.closest('.or-prio-pill')?.classList.add('or-prio-pill--on');
  }

  function _onRecurChange(radio) {
    const val = radio.value;
    document.querySelectorAll('#or-f-recur-pills .or-recur-pill').forEach(p => {
      p.classList.toggle('or-recur-pill--on', p.dataset.val === val);
    });
    const daypick = document.getElementById('or-f-daypick');
    if (daypick) {
      const wasMulti = daypick.dataset.multi === 'true';
      daypick.dataset.multi = (val === 'weekly') ? 'true' : 'false';
      if (val !== 'weekly' && wasMulti) {
        // on repasse en sélection unique : on garde seulement le premier jour coché
        const selected = Array.from(daypick.querySelectorAll('.or-daypick-btn.on'));
        selected.forEach((b, i) => { if (i > 0) b.classList.remove('on'); });
      }
    }
    const monthlyRule = document.getElementById('or-f-monthly-rule');
    if (monthlyRule) monthlyRule.style.display = (val === 'monthly') ? '' : 'none';
    const range = document.getElementById('or-f-recur-range');
    if (range) range.style.display = val ? '' : 'none';
  }

  function _readForm() {
    const daypick  = document.getElementById('or-f-daypick');
    const dayBtns  = daypick ? Array.from(daypick.querySelectorAll('.or-daypick-btn.on')).map(b => b.dataset.day) : [];
    const recurEl  = document.querySelector('input[name="or-f-recur"]:checked');
    const recurrence = recurEl ? (recurEl.value || null) : null;
    const dayId    = dayBtns[0] || null;
    const recurDays = recurrence === 'weekly' && dayBtns.length ? dayBtns : null;
    let recurMonthly = null;
    if (recurrence === 'monthly') {
      const nthRaw = document.getElementById('or-f-monthly-nth')?.value;
      recurMonthly = { nth: nthRaw === 'last' ? 'last' : parseInt(nthRaw), weekday: dayId };
    }
    return {
      title:        (document.getElementById('or-f-title')?.value  || '').trim(),
      description:  (document.getElementById('or-f-desc')?.value   || '').trim(),
      assignedTo:   [..._orPickerTechs],
      category:     document.getElementById('or-f-cat')?.value     || 'autre',
      priority:     document.querySelector('input[name="or-f-prio"]:checked')?.value || _defaultPrioId(),
      type:         'unique',
      dayId,
      recurrence:   recurrence || null,
      recurDays,
      recurMonthly,
      recurStart:   document.getElementById('or-f-recur-start')?.value || null,
      recurEnd:     document.getElementById('or-f-recur-end')?.value   || null,
      location:     (document.getElementById('or-f-location')?.value || '').trim() || null,
      duration:     parseInt(document.getElementById('or-f-duration')?.value) || null,
      itemType:     document.getElementById('or-f-itype')?.value   || 'tache',
    };
  }

  // Validation commune à la création et à l'édition : jamais d'écriture sans
  // jour valide, jamais de récurrence incomplète enregistrée silencieusement.
  function _validateFormData(data) {
    if (!data.title) return 'Le titre est obligatoire';
    if (!data.dayId) return 'Choisissez un jour pour cette tâche';
    if (data.recurrence === 'weekly' && !data.recurDays) return 'Choisissez au moins un jour de récurrence';
    if (data.recurrence === 'monthly' && (!data.recurMonthly || !data.recurMonthly.nth || !data.recurMonthly.weekday)) return 'Choisissez la règle de récurrence mensuelle';
    return null;
  }

  // ── ADD ──
  function openAdd() {
    MX.showModal({
      title:   'Nouvelle tâche',
      sub:     _weekLabel(_weekKey),
      body:    _taskFormBody(),
      noAutoClose: true,
      actions: [
        { label: 'Créer', cls: 'primary-btn', fn: () => _doAdd() },
        { label: 'Annuler', cls: 'cancel', fn: () => MX.closeModal() }
      ]
    });
    setTimeout(() => document.getElementById('or-f-title')?.focus(), 50);
  }

  // ── "+ Nouvelle tâche" (bouton d'en-tête du planning) ──
  function openAddFromHeader() {
    MX.showModal({
      title:   'Nouvelle tâche',
      sub:     _weekLabel(_weekKey),
      body:    _taskFormBody(),
      noAutoClose: true,
      actions: [
        { label: 'Créer', cls: 'primary-btn', fn: () => _doAdd() },
        { label: 'Annuler', cls: 'cancel', fn: () => MX.closeModal() }
      ]
    });
    setTimeout(() => document.getElementById('or-f-title')?.focus(), 50);
  }

  async function _doAdd() {
    const data = _readForm();
    const err  = _validateFormData(data);
    if (err) { MX.toast(err, true); return; }
    const name = _currentUserName();
    MX.closeModal();
    MX.syncStart();
    try {
      await db.collection('org_tasks').add({
        title: data.title, description: data.description,
        assignedTo: data.assignedTo, category: data.category,
        priority: data.priority, type: data.type,
        dayId: data.dayId, slot: null,
        recurrence: data.recurrence, recurDays: data.recurDays,
        recurMonthly: data.recurMonthly, recurStart: data.recurStart, recurEnd: data.recurEnd,
        location: data.location, duration: data.duration, itemType: data.itemType,
        weekKey: _weekKey,
        done: false, status: 'todo',
        doneBy: null, doneAt: null, comment: null,
        archivedFromActive: false,
        createdBy: name, createdAt: FV.serverTimestamp(),
        order: _tasks.filter(t => !t.done).length, isDefault: false,
      });
      MX.syncEnd();
      MX.toast('Tâche créée ✓');
    } catch(e) { MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }

  // ── EDIT (série / tâche unique) ──
  function openEdit(taskId) {
    const t = _tasks.find(x => x.id === taskId);
    if (!t) return;
    MX.showModal({
      title:   'Modifier la tâche',
      sub:     MX.esc(t.title),
      body:    _taskFormBody(t),
      noAutoClose: true,
      actions: [
        { label: 'Enregistrer', cls: 'primary-btn', fn: () => _doEdit(taskId) },
        { label: 'Annuler', cls: 'cancel', fn: () => MX.closeModal() }
      ]
    });
    setTimeout(() => document.getElementById('or-f-title')?.focus(), 50);
  }

  async function _doEdit(taskId) {
    const data = _readForm();
    const err  = _validateFormData(data);
    if (err) { MX.toast(err, true); return; }
    MX.closeModal();
    MX.syncStart();
    try {
      const upd = {
        title: data.title, description: data.description,
        assignedTo: data.assignedTo, category: data.category,
        priority: data.priority, type: data.type,
        dayId: data.dayId,
        recurrence: data.recurrence, recurDays: data.recurDays,
        recurMonthly: data.recurMonthly, recurStart: data.recurStart, recurEnd: data.recurEnd,
        location: data.location, duration: data.duration, itemType: data.itemType,
      };
      await db.collection('org_tasks').doc(taskId).update(upd);
      MX.syncEnd();
      MX.toast('Tâche modifiée ✓');
    } catch(e) { MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }

  // ── DELETE (tâche unique, ou série entière) ──
  function openDelete(taskId) {
    const t = _tasks.find(x => x.id === taskId);
    if (!t) return;
    MX.showModal({
      title: 'Supprimer la tâche',
      sub:   MX.esc(t.title),
      body:  `<div style="display:flex;align-items:flex-start;gap:12px;padding:4px 0">
        <i class="fas fa-triangle-exclamation" style="color:var(--red);font-size:20px;margin-top:2px;flex-shrink:0"></i>
        <div style="font-size:13px;color:var(--text2);line-height:1.6">
          Cette tâche sera <strong style="color:var(--red)">définitivement supprimée</strong>.<br>Cette action est irréversible.
        </div>
      </div>`,
      actions: [
        { label: 'Supprimer', cls: 'danger-btn', fn: () => _doDelete(taskId) },
        { label: 'Annuler',   cls: 'cancel' }
      ]
    });
  }

  async function _doDelete(taskId) {
    MX.closeModal();
    MX.syncStart();
    try {
      const task = _tasks.find(x => x.id === taskId), batch = db.batch();
      batch.delete(db.collection('org_tasks').doc(taskId));
      if (task) _traceRemoved(batch, task.weekKey || _weekKey, [task]);
      await batch.commit();
      MX.syncEnd();
      MX.toast('Tâche supprimée');
    } catch(e) { MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }

  // ── OCCURRENCES D'UNE TÂCHE RÉCURRENTE ──
  // Terminer / modifier / supprimer UNE occurrence n'écrit JAMAIS dans le
  // document d'origine (qui pilote toutes les occurrences futures) : ces
  // actions créent ou mettent à jour un document d'exception à id
  // déterministe ("${seriesId}_occ_${date}"), via set(...,{merge:true}), donc
  // jamais de doublon même répété. Seule "Modifier/Supprimer toute la série"
  // touche le document d'origine, en toute connaissance de cause.
  function _occIds(taskId) {
    const [seriesId, occurrenceDate] = taskId.split('__occ_');
    return { seriesId, occurrenceDate, excId: seriesId + '_occ_' + occurrenceDate };
  }

  async function _occDoneToggle(taskId, done) {
    const { seriesId, occurrenceDate, excId } = _occIds(taskId);
    MX.syncStart();
    try {
      // Le jour de CETTE occurrence est déterminé par sa propre date dans la
      // semaine actuellement affichée — jamais par le jour d'ancrage de la
      // tâche d'origine (sans quoi valider une occurrence la ferait sauter
      // visuellement sur le jour de l'origine, un bug réel découvert lors de
      // l'ajout de la validation rapide).
      const occDayId = _dateToDayId(occurrenceDate) || _tasks.concat(_recurOrigins).find(x => x.id === seriesId)?.dayId || null;
      await db.collection('org_tasks').doc(excId).set({
        seriesId, occurrenceDate, weekKey: _weekKey, dayId: occDayId,
        isException: true, deleted: false,
        done, status: done ? 'done' : 'todo',
        doneBy: done ? _currentUserName() : null, doneAt: done ? FV.serverTimestamp() : null,
        updatedAt: FV.serverTimestamp(),
      }, { merge: true });
      MX.syncEnd();
      MX.toast(done ? 'Occurrence terminée ✓' : 'Occurrence rouverte');
    } catch(e) { MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }

  // ── VALIDATION RAPIDE EN UN CLIC (bouton "✓ Valider" sur la carte) ──
  // Jamais de volet/formulaire supplémentaire. Pour une tâche récurrente,
  // seule l'occurrence affichée est validée (document d'exception à id
  // déterministe, comme _occDoneToggle) — jamais toute la série. Idempotent :
  // une occurrence déjà validée n'est pas réécrite une deuxième fois.
  // Contrairement à l'ancien "Terminer" (menu ···, avec commentaire), cette
  // action ne archive JAMAIS la tâche : elle doit rester visible sur son
  // jour, avec son statut visuel mis à jour — cohérent avec le comportement
  // déjà existant des occurrences récurrentes.
  async function _quickValidate(taskId, btn) {
    if (taskId.startsWith('int_') || taskId.startsWith('pmp_')) return; // géré par leur propre module
    if (btn) btn.disabled = true;
    try {
      if (taskId.includes('__occ_')) {
        await _occDoneToggle(taskId, true);
      } else if (_recurOrigins.some(o => o.id === taskId)) {
        const origin = _recurOrigins.find(o => o.id === taskId);
        const anchorDate = _originAnchorDate(origin);
        await _occDoneToggle(taskId + '__occ_' + anchorDate, true);
      } else {
        await _doQuickValidatePlain(taskId);
      }
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function _doQuickValidatePlain(taskId) {
    const task = _tasks.find(x => x.id === taskId);
    if (task && task.done) return; // déjà validée — idempotent, aucune écriture
    const name = _currentUserName();
    MX.syncStart();
    try {
      await db.collection('org_tasks').doc(taskId).update({
        done: true, status: 'done', doneBy: name, doneAt: FV.serverTimestamp(),
      });
      MX.syncEnd();
      MX.toast('Tâche validée ✓');
    } catch(e) { MX.syncFail(); MX.toast('Erreur : la validation a échoué — réessayez (' + e.message + ')', true); }
  }

  function openEditOccurrence(taskId) {
    const t = _allPlanItems().find(x => x.id === taskId);
    if (!t) return;
    MX.showModal({
      title:   'Modifier cette occurrence',
      sub:     MX.esc(t.title),
      body:    _taskFormBody(t),
      noAutoClose: true,
      actions: [
        { label: 'Enregistrer', cls: 'primary-btn', fn: () => _doEditOccurrence(taskId) },
        { label: 'Annuler', cls: 'cancel', fn: () => MX.closeModal() }
      ]
    });
    setTimeout(() => document.getElementById('or-f-title')?.focus(), 50);
  }

  async function _doEditOccurrence(taskId) {
    const data = _readForm();
    if (!data.title) { MX.toast('Le titre est obligatoire', true); return; }
    if (!data.dayId) { MX.toast('Choisissez un jour pour cette tâche', true); return; }
    const { seriesId, occurrenceDate, excId } = _occIds(taskId);
    MX.closeModal();
    MX.syncStart();
    try {
      await db.collection('org_tasks').doc(excId).set({
        seriesId, occurrenceDate, weekKey: _weekKey, isException: true, deleted: false,
        title: data.title, description: data.description,
        assignedTo: data.assignedTo, priority: data.priority,
        dayId: data.dayId, location: data.location, duration: data.duration, itemType: data.itemType,
        updatedAt: FV.serverTimestamp(),
      }, { merge: true });
      MX.syncEnd();
      MX.toast('Occurrence modifiée ✓');
    } catch(e) { MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }

  function openDeleteOccurrence(taskId) {
    MX.showModal({
      title: 'Supprimer cette occurrence',
      sub:   'Tâche récurrente',
      body:  `<div style="font-size:13px;color:var(--text2);line-height:1.6">
        Seule <strong>cette occurrence</strong> sera supprimée. Les autres dates de la série restent inchangées.
      </div>`,
      actions: [
        { label: 'Supprimer', cls: 'danger-btn', fn: () => _doDeleteOccurrence(taskId) },
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
  }

  async function _doDeleteOccurrence(taskId) {
    const { seriesId, occurrenceDate, excId } = _occIds(taskId);
    MX.closeModal();
    MX.syncStart();
    try {
      await db.collection('org_tasks').doc(excId).set({
        seriesId, occurrenceDate, weekKey: _weekKey, isException: true, deleted: true,
        updatedAt: FV.serverTimestamp(),
      }, { merge: true });
      MX.syncEnd();
      MX.toast('Occurrence supprimée');
    } catch(e) { MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }

  function openDeleteSeries(seriesId) {
    const t = _recurOrigins.find(o => o.id === seriesId) || _tasks.find(x => x.id === seriesId);
    MX.showModal({
      title: 'Supprimer toute la série récurrente',
      sub:   t ? MX.esc(t.title) : '',
      body:  `<div style="display:flex;align-items:flex-start;gap:12px;padding:4px 0">
        <i class="fas fa-triangle-exclamation" style="color:var(--red);font-size:20px;margin-top:2px;flex-shrink:0"></i>
        <div style="font-size:13px;color:var(--text2);line-height:1.6">
          <strong style="color:var(--red)">Toutes les occurrences</strong> de cette tâche récurrente seront supprimées, pas seulement celle-ci. Cette action est irréversible.
        </div>
      </div>`,
      actions: [
        { label: 'Supprimer la série', cls: 'danger-btn', fn: () => _doDeleteSeries(seriesId) },
        { label: 'Annuler', cls: 'cancel' }
      ]
    });
  }

  async function _doDeleteSeries(seriesId) {
    MX.closeModal();
    MX.syncStart();
    try {
      const origin = _recurOrigins.concat(_tasks).find(x => x.id === seriesId), batch = db.batch();
      batch.delete(db.collection('org_tasks').doc(seriesId));
      if (origin) _traceRemoved(batch, origin.weekKey || _weekKey, [origin]);
      await batch.commit();
      MX.syncEnd();
      MX.toast('Série supprimée');
    } catch(e) { MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }

  // ── COLUMN MOVES ──
  async function moveToInProgress(taskId) {
    MX.syncStart();
    try {
      await db.collection('org_tasks').doc(taskId).update({ status: 'inprogress', done: false });
      MX.syncEnd();
    } catch(e) { MX.syncFail(); MX.toast('Erreur', true); }
  }

  async function moveToTodo(taskId) {
    MX.syncStart();
    try {
      await db.collection('org_tasks').doc(taskId).update({ status: 'todo', done: false, doneBy: null, doneAt: null, comment: null });
      MX.syncEnd();
    } catch(e) { MX.syncFail(); MX.toast('Erreur', true); }
  }

  // ── VALIDATE ──
  function openValidate(taskId) {
    const t = _tasks.find(x => x.id === taskId);
    if (!t) return;
    const isRec = t.type !== 'unique';
    MX.showModal({
      title: 'Marquer terminée',
      sub:   MX.esc(t.title),
      body:  `<div>
        <label style="font-size:11px;font-weight:600;color:var(--text3);text-transform:uppercase;letter-spacing:.04em;display:block;margin-bottom:6px">Commentaire (optionnel)</label>
        <textarea id="or-val-cmt" class="fi" style="min-height:72px;resize:vertical" placeholder="Tout était OK, rien à signaler…"></textarea>
        <div style="margin-top:10px;display:flex;align-items:center;gap:8px;padding:8px 10px;background:${isRec?'rgba(0,194,209,.07)':'var(--bg3)'};border-radius:8px;font-size:12px;color:var(--text2)">
          <i class="fas ${isRec?'fa-rotate':'fa-archive'}" style="color:${isRec?'var(--cyan)':'var(--text3)'}"></i>
          ${isRec ? 'Tâche récurrente — recréée automatiquement la semaine suivante' : 'Tâche unique — archivée après validation'}
        </div>
      </div>`,
      actions: [
        { label: 'Terminer', cls: 'primary-btn', fn: () => _doValidate(taskId) },
        { label: 'Annuler',  cls: 'cancel' }
      ]
    });
  }

  async function _doValidate(taskId) {
    const task    = _tasks.find(x => x.id === taskId);
    const name    = _currentUserName();
    const comment = (document.getElementById('or-val-cmt')?.value || '').trim() || null;
    MX.closeModal();
    MX.syncStart();
    try {
      const update = { done: true, status: 'done', doneBy: name, doneAt: FV.serverTimestamp(), comment };
      if (task && task.type === 'unique') update.archivedFromActive = true;
      await db.collection('org_tasks').doc(taskId).update(update);
      MX.syncEnd();
      MX.toast('Tâche terminée ✓');
    } catch(e) { MX.syncFail(); MX.toast('Erreur: ' + e.message, true); }
  }

  async function unvalidate(taskId) {
    MX.syncStart();
    try {
      await db.collection('org_tasks').doc(taskId).update({
        done: false, status: 'todo', doneBy: null, doneAt: null, comment: null, archivedFromActive: false,
      });
      MX.syncEnd();
      MX.toast('Validation annulée');
    } catch(e) { MX.syncFail(); MX.toast('Erreur', true); }
  }

  // ═══════════════════════════════════════════════════════
  //  KANBAN TAB (unchanged logic, new header)
  // ═══════════════════════════════════════════════════════
  function _renderKanban(mc) {
    const active = _tasks.filter(t => !t.archivedFromActive && !t.dayId);
    const cols = {
      todo:       active.filter(t => !t.done && t.status !== 'inprogress'),
      inprogress: active.filter(t => !t.done && t.status === 'inprogress'),
      done:       active.filter(t => t.done),
    };
    const total  = active.length;
    const doneCnt = cols.done.length;
    const pct    = total ? Math.round(doneCnt / total * 100) : 0;
    const pctC   = pct >= 80 ? '#10B981' : pct >= 40 ? '#F59E0B' : '#EF4444';

    // Count planning tasks for tab badge
    const planTasks = _tasks.filter(t => !t.archivedFromActive && t.dayId);
    const planDone  = planTasks.filter(t => t.done).length;

    let h = `<div class="or-page">
      <div class="or-header">
        <div class="or-header-left">
          <div class="or-title">Modèles de tâches</div>
          <div class="or-week-label">Bibliothèque — ${_weekLabel(_weekKey)}</div>
        </div>
        <div class="or-header-right">
          <button class="or-btn-secondary" onclick="MX.Pages.OrgResp.renderHistory()">
            <i class="fas fa-clock-rotate-left"></i><span class="or-btn-lbl"> Historique</span>
          </button>
          <button class="or-btn-primary" onclick="MX.Pages.OrgResp.openAdd()">
            <i class="fas fa-plus"></i><span class="or-btn-lbl"> Ajouter</span>
          </button>
        </div>
      </div>

      <!-- Week navigation -->
      <div class="or-week-nav">
        <button class="or-week-nav-btn" onclick="MX.Pages.OrgResp._prevWeek()"><i class="fas fa-chevron-left"></i></button>
        <div class="or-week-nav-info">
          ${_isCurrentWeek() ? '<span class="or-week-cur-badge">Semaine en cours</span>' : `<button class="or-week-nav-today" onclick="MX.Pages.OrgResp._goToCurrentWeek()"><i class="fas fa-house"></i> Aujourd'hui</button>`}
        </div>
        <button class="or-week-nav-btn" onclick="MX.Pages.OrgResp._nextWeek()"><i class="fas fa-chevron-right"></i></button>
      </div>
      ${_initBannerHtml()}

      <!-- Tabs -->
      <div class="or-tabs">
        <button class="or-tab" onclick="MX.Pages.OrgResp._setTab('planning')">
          <i class="fas fa-calendar-days"></i> Planning
          ${planTasks.length > 0 ? `<span class="or-tab-cnt">${planDone}/${planTasks.length}</span>` : ''}
        </button>
        <button class="or-tab or-tab--active" onclick="MX.Pages.OrgResp._setTab('tasks')">
          <i class="fas fa-box-archive"></i> Modèles de tâches
          ${total > 0 ? `<span class="or-tab-cnt">${total}</span>` : ''}
        </button>
      </div>

      <div class="or-progress-bar">
        <div class="or-progress-track"><div class="or-progress-fill" style="width:${pct}%;background:${pctC}"></div></div>
        <span class="or-progress-lbl" style="color:${pctC}">${pct}% — ${doneCnt}/${total} tâches</span>
      </div>

      <div class="or-kanban">`;

    const colDefs = [
      { key: 'todo',       label: 'À faire',   dot: '#6B7280', ico: 'fa-circle-dot' },
      { key: 'inprogress', label: 'En cours',  dot: '#3B82F6', ico: 'fa-circle-play' },
      { key: 'done',       label: 'Terminé',   dot: '#10B981', ico: 'fa-circle-check' },
    ];

    colDefs.forEach(({ key, label, dot, ico }) => {
      const cards = cols[key];
      h += `<div class="or-kcol" data-col="${key}">
        <div class="or-kcol-hdr">
          <span class="or-kcol-dot" style="background:${dot}"></span>
          <span class="or-kcol-label">${label}</span>
          <span class="or-kcol-cnt">${cards.length}</span>
          ${key !== 'done' ? `<button class="or-kcol-add" onclick="MX.Pages.OrgResp.openAdd()" title="Ajouter"><i class="fas fa-plus"></i></button>` : ''}
        </div>
        <div class="or-kcol-body" id="or-kcol-${key}">`;
      if (cards.length === 0) {
        h += `<div class="or-kcol-empty">
          <i class="fas ${ico}" style="font-size:20px;color:${dot};opacity:.3"></i>
          <span>${key === 'done' ? 'Aucune tâche terminée' : 'Aucune tâche'}</span>
        </div>`;
      } else {
        cards.forEach(t => { h += _kanbanCard(t, key); });
      }
      h += `</div></div>`;
    });

    h += `</div></div>`;
    h += `<button class="or-fab" onclick="MX.Pages.OrgResp.openAdd()" title="Ajouter une tâche"><i class="fas fa-plus"></i></button>`;
    mc.innerHTML = h;
  }

  function _kanbanCard(t, col) {
    const esc    = MX.esc;
    const cat    = _catConfig(t.category);
    const prio   = _prioConfig(t.priority);
    const aCol   = _ucolor(t.assignedTo || '');
    const isDone = col === 'done';

    let tags = '';
    if (t.category && t.category !== 'autre') {
      tags += `<span class="or-badge" style="background:${cat.color}18;color:${cat.color}"><i class="fas ${cat.icon}"></i> ${esc(t.category)}</span>`;
    }
    if (prio) tags += `<span class="or-badge or-badge--prio" style="background:${prio.bg};color:${prio.color}">${prio.icon} ${prio.label}</span>`;
    tags += _typeBadge(t.type);

    const assignHtml = t.assignedTo
      ? `<span class="or-av" style="background:${aCol}" title="${esc(t.assignedTo)}">${_initials(t.assignedTo)}</span>
         <span class="or-av-name">${esc(t.assignedTo)}</span>`
      : `<span class="or-av-none"><i class="fas fa-user-slash"></i> Non assigné</span>`;

    let actionsHtml = '';
    if (!isDone) {
      actionsHtml += `<button class="or-icon-btn or-icon-btn--edit" onclick="MX.Pages.OrgResp.openEdit('${t.id}')" title="Modifier"><i class="fas fa-pen"></i></button>`;
      actionsHtml += `<button class="or-icon-btn or-icon-btn--del" onclick="MX.Pages.OrgResp.openDelete('${t.id}')" title="Supprimer"><i class="fas fa-trash"></i></button>`;
      if (col === 'todo') {
        actionsHtml += `<button class="or-icon-btn or-icon-btn--play" onclick="MX.Pages.OrgResp.moveToInProgress('${t.id}')" title="Démarrer"><i class="fas fa-play"></i></button>`;
      } else {
        actionsHtml += `<button class="or-icon-btn" onclick="MX.Pages.OrgResp.moveToTodo('${t.id}')" title="Remettre à faire"><i class="fas fa-rotate-left"></i></button>`;
      }
      actionsHtml += `<button class="or-icon-btn or-icon-btn--ok" onclick="MX.Pages.OrgResp.openValidate('${t.id}')" title="Terminer"><i class="fas fa-check"></i></button>`;
    } else {
      const dt = t.doneAt ? _fmtDT(t.doneAt) : '';
      actionsHtml += `<span class="or-done-meta">${t.doneBy ? esc(t.doneBy) : ''}${dt ? ' · ' + dt : ''}</span>`;
      actionsHtml += `<button class="or-icon-btn" onclick="MX.Pages.OrgResp.unvalidate('${t.id}')" title="Annuler validation"><i class="fas fa-rotate-left"></i></button>`;
    }

    return `<div class="or-kcard${isDone ? ' or-kcard--done' : ''}" data-id="${t.id}">
      <div class="or-kcard-tags">${tags}</div>
      <div class="or-kcard-title">${esc(t.title)}</div>
      ${t.description ? `<div class="or-kcard-desc">${esc(t.description)}</div>` : ''}
      ${t.comment && isDone ? `<div class="or-kcard-comment"><i class="fas fa-quote-left" style="font-size:9px;opacity:.5"></i> ${esc(t.comment)}</div>` : ''}
      <div class="or-kcard-foot">
        <div class="or-kcard-assign">${assignHtml}</div>
        <div class="or-kcard-actions">${actionsHtml}</div>
      </div>
    </div>`;
  }

  // ═══════════════════════════════════════════════════════
  //  HISTORY
  // ═══════════════════════════════════════════════════════
  async function renderHistory() {
    _inHistory = true;
    const mc = document.getElementById('main-content');
    if (!mc) return;
    mc.innerHTML = `<div class="or-page"><div class="or-loading"><i class="fas fa-spinner fa-spin"></i> Chargement…</div></div>`;
    try {
      const weeks = [];
      const now = new Date();
      for (let i = 0; i < 8; i++) {
        const d = new Date(now); d.setDate(d.getDate() - i * 7);
        weeks.push(_getWeekKey(d));
      }
      const snap = await db.collection('org_tasks').where('weekKey', 'in', weeks).get();
      const byWeek = {};
      snap.docs.forEach(d => {
        const data = d.data();
        if (!byWeek[data.weekKey]) byWeek[data.weekKey] = [];
        byWeek[data.weekKey].push({ id: d.id, ...data });
      });

      let h = `<div class="or-page">
        <div class="or-header">
          <div class="or-header-left">
            <div class="or-title">Historique</div>
            <div class="or-week-label">8 dernières semaines</div>
          </div>
          <div class="or-header-right">
            <button class="or-btn-secondary" onclick="MX.Pages.OrgResp.render()"><i class="fas fa-arrow-left"></i><span class="or-btn-lbl"> Retour</span></button>
          </div>
        </div>`;

      let hasAny = false;
      weeks.forEach(wk => {
        const tasks   = (byWeek[wk] || []).sort((a, b) => (a.order || 0) - (b.order || 0));
        const total   = tasks.length;
        const doneCnt = tasks.filter(t => t.done).length;
        if (total === 0) return;
        hasAny = true;
        const pct    = Math.round(doneCnt / total * 100);
        const isCur  = wk === _getWeekKey(new Date());
        const pctCls = pct >= 80 ? 'or-hist-bar-fill--done' : pct >= 40 ? 'or-hist-bar-fill--prog' : '';
        h += `<div class="or-hist-week${isCur?' or-hist-week--current':''}" onclick="MX.Pages.OrgResp._histToggle('${wk}')">
          <div class="or-hist-row">
            <div class="or-hist-wlabel">${_weekLabel(wk)}${isCur?' <span class="or-hist-cur">en cours</span>':''}</div>
            <div class="or-hist-stat">${doneCnt}/${total} — ${pct}%</div>
          </div>
          <div class="or-hist-bar"><div class="or-hist-bar-fill ${pctCls}" style="width:${pct}%"></div></div>
        </div>
        <div class="or-hist-detail" id="or-hd-${wk}" style="display:none">`;
        tasks.forEach(t => {
          const asgn = t.assignedTo ? ` · <span style="color:var(--cyan)">↗ ${MX.esc(t.assignedTo)}</span>` : '';
          const loc  = t.dayId ? ` · <span style="color:var(--text3)">${MX.DAYS.find(d=>d.id===t.dayId)?.l||t.dayId}${t.slot ? ' / '+SLOT_INFO[t.slot]?.l : ''}</span>` : '';
          h += `<div class="or-hist-task${t.done?' or-hist-task--done':''}">
            <i class="fas fa-${t.done?'circle-check':'circle'}" style="color:${t.done?'var(--green)':'var(--text3)'}"></i>
            <div class="or-hist-task-body">
              <div class="or-hist-task-title">${MX.esc(t.title)} ${_typeBadge(t.type)}${asgn}${loc}</div>
              ${t.done&&t.doneBy?`<div class="or-hist-task-meta">Par <strong>${MX.esc(t.doneBy)}</strong>${t.doneAt?` — ${_fmtDT(t.doneAt)}`:''}${t.comment?` — "${MX.esc(t.comment)}"`:''}</div>`:''}
            </div>
          </div>`;
        });
        h += `</div>`;
      });

      if (!hasAny) h += `<div class="or-empty-state"><i class="fas fa-clock-rotate-left"></i><div>Aucun historique disponible</div></div>`;
      h += `</div>`;
      mc.innerHTML = h;
    } catch(e) {
      console.error('[OrgResp] history:', e);
      mc.innerHTML = `<div class="or-page">
        <div class="or-header">
          <div class="or-header-left"><div class="or-title">Historique</div></div>
          <div class="or-header-right"><button class="or-btn-secondary" onclick="MX.Pages.OrgResp.render()"><i class="fas fa-arrow-left"></i> Retour</button></div>
        </div>
        <div class="or-empty-state"><i class="fas fa-triangle-exclamation" style="color:var(--red)"></i><div>Erreur de chargement</div></div>
      </div>`;
    }
  }

  function _histToggle(wk) {
    const el = document.getElementById('or-hd-' + wk);
    if (el) el.style.display = el.style.display === 'none' ? 'block' : 'none';
  }

  // ── EXPORT ──
  window.MX.Pages = window.MX.Pages || {};
  window.MX.Pages.OrgResp = {
    render, renderHistory,
    openAdd, openEdit, openDelete, openValidate,
    _doAdd, _doEdit, _doDelete, _doValidate,
    moveToInProgress, moveToTodo,
    unvalidate, _histToggle,
    // Planning navigation
    _setTab, _toggleDay,
    _prevWeek, _nextWeek, _goToCurrentWeek,
    // Slot config
    openSlotConfig, _reactivateSlot,
    _disableSlot, _clearSlot,
    openSlotMenu, openDayMenu, _closeDropdowns,
    // Slot rename
    openRenameSlot, _doRenameSlot,
    // Slot duplication
    openDuplicateSlot, _doDuplicateSlot,
    // Slot reset
    _resetSlot, _doResetSlot,
    // Task add (planning-aware)
    openAddDayTask,
    // Day duplication
    openDuplicateDay, _updateDupPreview, _onDupSrcChange,
    // Week duplication
    openDuplicateWeek,
    // Templates
    openTemplateSave, openTemplateApply, _deleteTemplate,
    // Drag and drop
    _onDragStart, _onDragEnd, _onDragOver, _onDragLeave, _onDrop,
    // Side panel (new grid layout)
    _toggleDayPanel, _closeDayPanel, _panelToggleSlot, _saveDayPanel, _applyTemplateQuick,
    // V2 week actions & view control
    _doLaunchWeek, _doCloseWeek, _doResetValidations, _setCpView, _openCreateTemplate,
    // V3 planning interactions
    _cpToggleExpand, _cpMissionMenu, _cpSelectItype,
    // Header quick-add
    openAddFromHeader,
    // Formulaire tâche — interactions (jour / priorité / récurrence / techniciens)
    _toggleDayPick, _onPrioChange, _onRecurChange,
    _addTechFromSelect, _removeTechChip,
    // Récurrence — actions par occurrence / par série
    _occDoneToggle, openEditOccurrence, _doEditOccurrence,
    openDeleteOccurrence, _doDeleteOccurrence,
    openDeleteSeries, _doDeleteSeries,
    // Validation rapide en un clic
    _quickValidate,
    // Vue simplifiée (À FAIRE / FAIT) — accès lecture + rafraîchissement
    _simpleApi, _rerender, _initWeek, _restoreDefault,
    // Priorités personnalisables
    openPriorityConfig, _updatePrioField, _doAddPrioLevel,
    openDeletePrioLevel, _doDeletePrioLevel,
    // Session teardown (called by auth._destroyUI on logout)
    _destroy,
  };
})();
