// ════════════════════════════════════════════════════════════════════════
// CONFIGURATION DES ALERTES (moteur v2) — logique PURE partagée.
//   • Serveur : functions/alerts-v2.js (tâche planifiée toutes les 5 min,
//     heure de Paris, et simulation sans écriture).
//   • Navigateur : assets/js/utils/alert-rules-core.js — COPIE STRICTEMENT
//     IDENTIQUE de ce fichier (le dossier functions/ n'est jamais publié par
//     Hosting). tests/alert_rules_core_test.js vérifie l'identité des deux.
// Aucun accès Firestore ici : le contexte du jour (planning, checklist,
// relevés, missions…) est chargé par l'appelant puis passé à evaluateRule.
// ════════════════════════════════════════════════════════════════════════
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') { window.MX = window.MX || {}; window.MX.AlertRulesCore = api; }
})(this, function () {
  'use strict';

  var TYPES = {
    checklist_progress:    { label: 'Progression de checklist', short: 'Checklist',   icon: 'fa-list-check' },
    checklist_not_started: { label: 'Checklist non commencée',  short: 'Checklist',   icon: 'fa-hourglass-start' },
    task_missing:          { label: 'Analyse / tâche précise',  short: 'Analyse',     icon: 'fa-flask' },
    reading_missing:       { label: 'Relevé manquant',          short: 'Relevé',      icon: 'fa-gauge-high' },
    mission_late:          { label: 'Mission non terminée',     short: 'Mission',     icon: 'fa-clipboard-check' },
  };
  var LEVELS = { info: 'Info', warning: 'Attention', important: 'Important', critical: 'Critique' };
  var DAY_IDS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
  var DAY_SHORT = { lundi: 'Lun', mardi: 'Mar', mercredi: 'Mer', jeudi: 'Jeu', vendredi: 'Ven', samedi: 'Sam', dimanche: 'Dim' };
  var STATUSES = { nouvelle: 'Nouvelle', vue: 'Vue', en_cours: 'En cours', resolue: 'Résolue', ignoree: 'Ignorée' };
  var OPEN_STATUSES = ['nouvelle', 'vue', 'en_cours'];
  // Codes de planning = personne non disponible ce jour-là (planning.js :
  // RH Repos, CP Congé, RTT, JFL Jour férié).
  var ABSENT_CODES = ['RH', 'CP', 'RTT', 'JFL'];
  var WORK_CODES = ['1', '2', '3', '4'];
  // Une règle dont l'heure de contrôle est dépassée de plus de 60 min sans
  // avoir été évaluée (moteur activé dans l'après-midi, panne prolongée…)
  // est marquée « manquée » pour la journée : jamais d'alerte tardive.
  var LATE_WINDOW_MIN = 60;
  var LEGACY_SLOTS = {
    matin:   { label: 'Matin',   start: '08:00' },
    journee: { label: 'Journée', start: '10:00' },
    soir:    { label: 'Soir',    start: '13:00' },
  };
  var LIMITS = { name: 80, message: 200, slotKeys: 20, tasks: 30, readings: 50, users: 20 };

  // ── Heure de Paris ────────────────────────────────────────────────────
  var _fmt = null;
  function parisParts(date) {
    if (!_fmt) {
      _fmt = new Intl.DateTimeFormat('en-GB', {
        timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23',
      });
    }
    var o = {};
    _fmt.formatToParts(date || new Date()).forEach(function (p) { o[p.type] = p.value; });
    var wd = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }[o.weekday];
    var dateStr = o.year + '-' + o.month + '-' + o.day;
    return { dateStr: dateStr, hhmm: o.hour + ':' + o.minute, dayId: DAY_IDS[wd], weekKey: weekKeyOf(dateStr) };
  }
  // Même clé de semaine que helpers.js:checkWeekOf (calculée en UTC pour ne
  // pas dépendre du fuseau de la machine qui exécute).
  function weekKeyOf(dateStr) {
    var p = String(dateStr).split('-').map(Number);
    var t = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
    var y0 = Date.UTC(t.getUTCFullYear(), 0, 1);
    var wn = Math.ceil(((t.getTime() - y0) / 86400000 + 1) / 7);
    return t.getUTCFullYear() + '_W' + String(wn).padStart(2, '0');
  }
  // Bornes UTC (ISO) d'une journée de Paris — relevés de chauffage dont
  // recordedAt est un ISO UTC.
  function parisDayBoundsIso(dateStr) {
    var p = String(dateStr).split('-').map(Number);
    function offsetMin(utcMs) {
      var x = parisParts(new Date(utcMs));
      var q = x.dateStr.split('-').map(Number), hm = x.hhmm.split(':').map(Number);
      return Math.round((Date.UTC(q[0], q[1] - 1, q[2], hm[0], hm[1]) - utcMs) / 60000);
    }
    var guess = Date.UTC(p[0], p[1] - 1, p[2]);
    var start = guess - offsetMin(guess) * 60000;
    var nextGuess = Date.UTC(p[0], p[1] - 1, p[2] + 1);
    var end = nextGuess - offsetMin(nextGuess) * 60000;
    return { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
  }
  function toMin(hhmm) {
    var m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || ''));
    return m ? (+m[1]) * 60 + (+m[2]) : null;
  }
  function normText(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim();
  }
  // Date d'échéance d'une mission → AAAA-MM-JJ (même lecture que
  // mes-missions.js:_normalizeMissionDate).
  function missionDueDate(m) {
    var pd = (m && m.pmpData) || {};
    var raw = pd.dueDate || (m && m.dueDate) || '';
    if (!raw) return '';
    if (typeof raw === 'object') {
      if (typeof raw.toDate === 'function') return parisParts(raw.toDate()).dateStr;
      if (raw.seconds !== undefined) return parisParts(new Date(raw.seconds * 1000)).dateStr;
      if (raw._seconds !== undefined) return parisParts(new Date(raw._seconds * 1000)).dateStr;
      return '';
    }
    var s = String(raw);
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
    if (/^\d{8}$/.test(s)) return s.slice(0, 4) + '-' + s.slice(4, 6) + '-' + s.slice(6, 8);
    if (s.length > 10 && s[10] === 'T') return s.slice(0, 10);
    return '';
  }

  // ── Règles ────────────────────────────────────────────────────────────
  function _str(v, max) { return String(v == null ? '' : v).trim().slice(0, max); }
  function _strList(v, max, maxLen) {
    return (Array.isArray(v) ? v : []).map(function (x) { return _str(x, maxLen || 120); }).filter(Boolean).slice(0, max);
  }
  // Normalise ET valide une règle (même contrôle à l'enregistrement, dans la
  // simulation et dans la tâche planifiée). Retour { ok, errors, rule }.
  function normalizeRule(raw) {
    raw = raw || {};
    var errors = [];
    var r = {
      name: _str(raw.name, LIMITS.name),
      type: _str(raw.type, 40),
      controlTime: _str(raw.controlTime, 5),
      days: DAY_IDS.filter(function (d) { return (raw.days || []).indexOf(d) >= 0; }),
      level: LEVELS[raw.level] ? raw.level : 'warning',
      active: raw.active !== false,
      slotKeys: _strList(raw.slotKeys, LIMITS.slotKeys, 120),
      tasks: (Array.isArray(raw.tasks) ? raw.tasks : []).slice(0, LIMITS.tasks).map(function (t) {
        return { id: _str(t && t.id, 120), text: _str(t && t.text, 200) };
      }).filter(function (t) { return t.id || t.text; }),
      readings: (Array.isArray(raw.readings) ? raw.readings : []).slice(0, LIMITS.readings).map(function (x) {
        return { kind: ['cso', 'circuit', 'room'].indexOf(x && x.kind) >= 0 ? x.kind : '', id: _str(x && x.id, 120), label: _str(x && x.label, 120) };
      }).filter(function (x) { return x.kind && x.id; }),
      missionScope: raw.missionScope === 'overdue' ? 'overdue' : 'today',
      targetMode: raw.targetMode === 'users' ? 'users' : 'on_duty',
      targetUserIds: _strList(raw.targetUserIds, LIMITS.users, 120),
      notifyTech: raw.notifyTech !== false,
      notifyResp: !!raw.notifyResp,
      notifyUserIds: _strList(raw.notifyUserIds, LIMITS.users, 120),
      message: _str(raw.message, LIMITS.message),
    };
    var thr = parseInt(raw.threshold, 10);
    r.threshold = isNaN(thr) ? null : thr;
    if (!r.name) errors.push('Donnez un nom à la règle.');
    if (!TYPES[r.type]) errors.push('Choisissez un type de contrôle.');
    if (toMin(r.controlTime) === null || toMin(r.controlTime) >= 24 * 60 || !/^\d{2}:\d{2}$/.test(r.controlTime)) errors.push('Heure de contrôle invalide (HH:MM).');
    if (!r.days.length) errors.push('Sélectionnez au moins un jour.');
    if (r.type === 'checklist_progress') {
      if (r.threshold === null || r.threshold < 1 || r.threshold > 100) errors.push('Le seuil doit être compris entre 1 et 100 %.');
    } else {
      r.threshold = null;
    }
    if (r.type === 'task_missing' && !r.tasks.length) errors.push('Sélectionnez au moins une tâche à contrôler.');
    if (r.type === 'reading_missing' && !r.readings.length) errors.push('Sélectionnez au moins un relevé à contrôler.');
    if (r.type === 'reading_missing' && r.targetMode === 'users' && !r.targetUserIds.length) errors.push('Choisissez le ou les techniciens responsables du relevé.');
    if (r.type !== 'reading_missing') { r.targetMode = 'on_duty'; r.targetUserIds = []; }
    if (r.type !== 'mission_late') r.missionScope = 'today';
    if (r.type === 'reading_missing' || r.type === 'mission_late') r.slotKeys = [];
    if (r.type !== 'task_missing') r.tasks = [];
    if (r.type !== 'reading_missing') r.readings = [];
    if (!r.notifyTech && !r.notifyResp && !r.notifyUserIds.length) errors.push('Choisissez au moins un destinataire.');
    return { ok: errors.length === 0, errors: errors, rule: r };
  }

  function daysLabel(days) {
    var d = days || [];
    if (d.length === 7) return 'Tous les jours';
    if (d.length === 5 && DAY_IDS.slice(0, 5).every(function (x) { return d.indexOf(x) >= 0; })) return 'Lun–Ven';
    if (d.length === 2 && d.indexOf('samedi') >= 0 && d.indexOf('dimanche') >= 0) return 'Week-end';
    return DAY_IDS.filter(function (x) { return d.indexOf(x) >= 0; }).map(function (x) { return DAY_SHORT[x]; }).join(', ');
  }
  // « Checklist matin — seuil 30 % — contrôle 10:00 »
  function ruleSummary(rule) {
    var t = TYPES[rule.type] || { short: '?' };
    var parts = [rule.name || t.short];
    if (rule.type === 'checklist_progress' && rule.threshold != null) parts.push('seuil ' + rule.threshold + ' %');
    if (rule.type === 'task_missing') parts.push((rule.tasks || []).length + ' tâche(s)');
    if (rule.type === 'reading_missing') parts.push((rule.readings || []).length + ' relevé(s)');
    if (rule.type === 'mission_late') parts.push(rule.missionScope === 'overdue' ? 'échéance aujourd\'hui ou dépassée' : 'échéance aujourd\'hui');
    parts.push('contrôle ' + rule.controlTime);
    return parts.join(' — ');
  }

  // État de déclenchement d'une règle à l'instant « parts » (heure de Paris).
  //   due  : jour d'application, heure de contrôle atteinte ;
  //   late : heure de contrôle dépassée de plus de LATE_WINDOW_MIN.
  function dueState(rule, parts) {
    if (!rule || rule.active === false) return { due: false, late: false, reason: 'inactive' };
    if ((rule.days || []).indexOf(parts.dayId) < 0) return { due: false, late: false, reason: 'jour non concerné' };
    var c = toMin(rule.controlTime), n = toMin(parts.hhmm);
    if (c === null || n === null || n < c) return { due: false, late: false, reason: 'heure non atteinte' };
    return { due: true, late: (n - c) > LATE_WINDOW_MIN, reason: '' };
  }

  // ── Identifiants ──────────────────────────────────────────────────────
  function safeKey(s) { return String(s || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 300); }
  // UN document par (règle, jour, élément contrôlé) : la création atomique
  // (create) garantit l'absence de doublon, quelle que soit la fréquence
  // des vérifications.
  function alertDocId(ruleId, dateStr, subjectKey) { return safeKey(ruleId) + '__' + dateStr + '__' + safeKey(subjectKey); }
  function runDocId(ruleId, dateStr) { return safeKey(ruleId) + '__' + dateStr; }

  // ── Contexte : personnes ──────────────────────────────────────────────
  // Nom d'une PERSONNE : seuls l'écriture Unicode et les espaces superflus sont
  // ignorés. Accents et majuscules comptent, comme partout ailleurs (droits,
  // affectations) : « Kevin » et « Kévin » sont deux personnes. Jamais normText.
  function nameForm(s) { return String(s || '').normalize('NFC').replace(/\s+/g, ' ').trim(); }
  // Une SEULE fiche possible, sinon null : mieux vaut signaler l'élément comme
  // ignoré que prévenir la mauvaise personne.
  //   • identifiant donné : lui seul compte (fiche supprimée : pas de repli sur un
  //     nom, qui peut désormais être celui de quelqu'un d'autre) ;
  //   • nom : l'écriture exacte d'abord, puis la forme ci-dessus.
  function _matches(users, name) {
    var exact = users.filter(function (u) { return u.name === name; });
    if (exact.length) return exact;
    var n = nameForm(name);
    return n ? users.filter(function (u) { return nameForm(u.name) === n; }) : [];
  }
  function findUser(ctx, ref) {
    var users = ctx.users || [];
    if (!ref) return null;
    if (ref.userId) return users.find(function (u) { return u.id === ref.userId; }) || null;
    var found = ref.userName ? _matches(users, ref.userName) : [];
    return found.length === 1 ? found[0] : null;
  }
  // Motif d'un élément ignoré faute de personne certaine.
  function _unknown(ctx, label, name) {
    return _matches(ctx.users || [], name).length > 1 ? 'nom porté par plusieurs fiches (' + name + ')' : label + ' inconnu (' + name + ')';
  }
  // Personne disponible ce jour ? (planning du jour + absences validées)
  function availability(ctx, user) {
    if (!user) return { ok: false, reason: 'utilisateur inconnu' };
    if (user.active === false || user.archived === true || user.disabled === true) return { ok: false, reason: 'compte désactivé' };
    var code = (ctx.planning || {})[user.id];
    if (code && ABSENT_CODES.indexOf(String(code).toUpperCase()) >= 0) return { ok: false, reason: 'non disponible au planning (' + code + ')' };
    var abs = (ctx.absences || []).find(function (a) {
      return a.validated === true && ((a.userId ? a.userId === user.id : !!a.userName && nameForm(a.userName) === nameForm(user.name)))
        && a.from && a.to && a.from <= ctx.dateStr && ctx.dateStr <= a.to;
    });
    if (abs) return { ok: false, reason: 'absence validée' + (abs.type ? ' (' + abs.type + ')' : '') };
    return { ok: true, reason: '' };
  }
  function isResponsable(u) { return !!u && (u.role === 'responsable' || u.rank === 'responsable'); }

  function instanceSlotKey(inst, source) {
    if (source === 'legacy') return 'legacy:' + inst.id;
    if (inst.templateId) return 'tpl:' + inst.templateId;
    return 'name:' + normText(inst.name);
  }
  function _instances(rule, ctx) {
    var sch = ctx.schedule || { source: 'none', instances: [] };
    return (sch.instances || []).filter(function (inst) {
      if (!rule.slotKeys || !rule.slotKeys.length) return true;
      var k = instanceSlotKey(inst, sch.source);
      if (rule.slotKeys.indexOf(k) >= 0) return true;
      // Un créneau « Matin » choisi côté ancien système correspond aussi à
      // une instance de semaine type nommée « Matin » (passage d'un système
      // à l'autre sans devoir réécrire les règles).
      if (sch.source !== 'legacy') return rule.slotKeys.indexOf('legacy:' + normText(inst.name)) >= 0;
      return false;
    });
  }
  function _holder(ctx, inst) {
    var u = findUser(ctx, { userId: inst.userId, userName: inst.userName });
    if (!u && (inst.userId || inst.userName)) return { user: null, label: inst.userName || inst.userId, unknown: true };
    return { user: u, label: u ? u.name : '' };
  }

  // ── Évaluation ───────────────────────────────────────────────────────
  // Retour :
  //   alerts  : [{ subjectKey, subjectLabel, kind, targetUserIds, targetUserNames, value, message }]
  //   skipped : [{ subjectLabel, reason }]  — éléments volontairement ignorés
  //   ok      : [subjectKey]                — éléments contrôlés et conformes
  function evaluateRule(rule, ctx) {
    var out = { alerts: [], skipped: [], ok: [] };
    var T = rule.type;
    function addAlert(a, user, value, msg) {
      out.alerts.push({
        subjectKey: a.key, subjectLabel: a.label, kind: a.kind,
        targetUserIds: user ? [user.id] : [], targetUserNames: user ? [user.name] : [],
        value: value, message: rule.message ? rule.message + ' — ' + msg : msg,
      });
    }
    if (T === 'checklist_progress' || T === 'checklist_not_started') {
      var insts = _instances(rule, ctx);
      if (!insts.length) out.skipped.push({ subjectLabel: 'Checklist', reason: 'aucun créneau correspondant aujourd\'hui' });
      insts.forEach(function (inst) {
        var subj = { key: 'inst_' + inst.id, label: 'Checklist ' + (inst.name || inst.id), kind: 'checklist' };
        if (!inst.total) { out.skipped.push({ subjectLabel: subj.label, reason: 'aucune tâche planifiée' }); return; }
        var h = _holder(ctx, inst);
        if (!h.user) { out.skipped.push({ subjectLabel: subj.label, reason: h.unknown ? _unknown(ctx, 'titulaire', h.label) : 'créneau sans titulaire' }); return; }
        var av = availability(ctx, h.user);
        if (!av.ok) { out.skipped.push({ subjectLabel: subj.label + ' (' + h.user.name + ')', reason: av.reason }); return; }
        if (inst.start && toMin(inst.start) !== null && toMin(inst.start) > toMin(rule.controlTime)) {
          out.skipped.push({ subjectLabel: subj.label, reason: 'créneau commençant à ' + inst.start + ', après l\'heure de contrôle' }); return;
        }
        var pct = inst.total ? Math.round(inst.done / inst.total * 100) : 0;
        if (T === 'checklist_progress') {
          if (pct < rule.threshold) addAlert(subj, h.user, pct, subj.label + ' : ' + pct + ' % à ' + rule.controlTime + ' (seuil ' + rule.threshold + ' %) — ' + h.user.name);
          else out.ok.push(subj.key);
        } else {
          if (inst.done === 0) addAlert(subj, h.user, 0, subj.label + ' non commencée à ' + rule.controlTime + ' — ' + h.user.name);
          else out.ok.push(subj.key);
        }
      });
      return out;
    }
    if (T === 'task_missing') {
      var insts2 = _instances(rule, ctx);
      (rule.tasks || []).forEach(function (sel) {
        var found = false;
        insts2.forEach(function (inst) {
          (inst.tasks || []).forEach(function (t) {
            var match = (sel.id && t.id === sel.id) || (sel.text && normText(t.text) === normText(sel.text));
            if (!match) return;
            found = true;
            var subj = { key: 'task_' + inst.id + '_' + t.id, label: '« ' + (t.text || sel.text) + ' » (' + (inst.name || inst.id) + ')', kind: 'task' };
            var who = t.assignedTo ? findUser(ctx, { userName: t.assignedTo }) : _holder(ctx, inst).user;
            if (!who) { out.skipped.push({ subjectLabel: subj.label, reason: t.assignedTo ? _unknown(ctx, 'technicien', t.assignedTo) : 'tâche sans technicien affecté' }); return; }
            var av = availability(ctx, who);
            if (!av.ok) { out.skipped.push({ subjectLabel: subj.label + ' (' + who.name + ')', reason: av.reason }); return; }
            if (t.done) { out.ok.push(subj.key); return; }
            addAlert(subj, who, 0, 'Tâche ' + subj.label + ' non réalisée à ' + rule.controlTime + ' — ' + who.name);
          });
        });
        if (!found) out.skipped.push({ subjectLabel: '« ' + (sel.text || sel.id) + ' »', reason: 'tâche non planifiée aujourd\'hui' });
      });
      return out;
    }
    if (T === 'reading_missing') {
      var targets = [], tSkipped = [];
      if (rule.targetMode === 'users') {
        (rule.targetUserIds || []).forEach(function (id) {
          var u = findUser(ctx, { userId: id });
          if (!u) { tSkipped.push({ subjectLabel: id, reason: 'utilisateur inconnu' }); return; }
          var av = availability(ctx, u);
          if (av.ok) targets.push(u); else tSkipped.push({ subjectLabel: u.name, reason: av.reason });
        });
      } else {
        var onDuty = {};
        (ctx.users || []).forEach(function (u) {
          if (isResponsable(u)) return;
          var code = String((ctx.planning || {})[u.id] || '');
          if (WORK_CODES.indexOf(code) >= 0) onDuty[u.id] = u;
        });
        ((ctx.schedule && ctx.schedule.instances) || []).forEach(function (inst) {
          var h = _holder(ctx, inst);
          if (h.user && !isResponsable(h.user)) onDuty[h.user.id] = h.user;
        });
        Object.keys(onDuty).forEach(function (id) {
          var u = onDuty[id], av = availability(ctx, u);
          if (av.ok) targets.push(u); else tSkipped.push({ subjectLabel: u.name, reason: av.reason });
        });
      }
      out.skipped = out.skipped.concat(tSkipped);
      (rule.readings || []).forEach(function (r) {
        var subj = { key: r.kind + '_' + r.id, label: 'Relevé ' + (r.label || r.id), kind: 'reading' };
        var has;
        if (r.kind === 'cso') has = (ctx.csoReadings || []).some(function (x) { return x.meterId === r.id && x.date === ctx.dateStr; });
        else if (r.kind === 'circuit') has = (ctx.heatingReadings || []).some(function (x) { return x.circuitId === r.id; });
        else has = (ctx.heatingReadings || []).some(function (x) { return x.roomId === r.id; });
        if (has) { out.ok.push(subj.key); return; }
        var msg = subj.label + ' non saisi à ' + rule.controlTime + (targets.length ? ' — ' + targets.map(function (u) { return u.name; }).join(', ') : ' — aucun technicien en poste');
        out.alerts.push({
          subjectKey: subj.key, subjectLabel: subj.label, kind: subj.kind,
          targetUserIds: targets.map(function (u) { return u.id; }), targetUserNames: targets.map(function (u) { return u.name; }),
          value: 0, message: rule.message ? rule.message + ' — ' + msg : msg,
        });
      });
      return out;
    }
    if (T === 'mission_late') {
      var list = (ctx.missions || []).filter(function (m) { return !m.done && !m.inTrash && !m.archived; });
      list.forEach(function (m) {
        var due = missionDueDate(m);
        if (!due) return;
        if (rule.missionScope === 'overdue' ? due > ctx.dateStr : due !== ctx.dateStr) return;
        var title = m.title || m.name || m.text || m.label || 'Mission';
        var subj = { key: 'mis_' + m.id, label: 'Mission « ' + title + ' »', kind: 'mission' };
        var assignee = m.assignedTo || m.takenBy;
        if (!assignee) { out.skipped.push({ subjectLabel: subj.label, reason: 'mission non assignée' }); return; }
        var u = findUser(ctx, { userName: assignee });
        if (!u) { out.skipped.push({ subjectLabel: subj.label, reason: _unknown(ctx, 'technicien', assignee) }); return; }
        var av = availability(ctx, u);
        if (!av.ok) { out.skipped.push({ subjectLabel: subj.label + ' (' + u.name + ')', reason: av.reason }); return; }
        addAlert(subj, u, 0, subj.label + ' non terminée à ' + rule.controlTime + (due < ctx.dateStr ? ' (échéance ' + due + ')' : '') + ' — ' + u.name);
      });
      // Missions terminées / hors périmètre : conformes (résolution auto).
      (ctx.missions || []).forEach(function (m) { if (m.done) out.ok.push('mis_' + m.id); });
      return out;
    }
    out.skipped.push({ subjectLabel: rule.name || '?', reason: 'type de contrôle inconnu' });
    return out;
  }

  // Une alerte ouverte est-elle désormais résolue ? (élément conforme lors
  // d'une nouvelle évaluation ; mission terminée, mise à la corbeille ou
  // archivée — le contexte ne charge que les missions non terminées).
  function isSubjectResolved(alert, res, ctx) {
    if ((res.ok || []).indexOf(alert.subjectKey) >= 0) return true;
    if (alert.kind === 'mission') {
      return !(ctx.missions || []).some(function (m) { return 'mis_' + m.id === alert.subjectKey && !m.done && !m.inTrash && !m.archived; });
    }
    return false;
  }

  // Champs utiles au chargement du contexte pour un ensemble de règles.
  function needsOf(rules) {
    var n = { schedule: false, missions: false, cso: false, heating: false };
    (rules || []).forEach(function (r) {
      if (r.type === 'checklist_progress' || r.type === 'checklist_not_started' || r.type === 'task_missing') n.schedule = true;
      if (r.type === 'reading_missing') {
        if (r.targetMode !== 'users') n.schedule = true;
        (r.readings || []).forEach(function (x) { if (x.kind === 'cso') n.cso = true; else n.heating = true; });
      }
      if (r.type === 'mission_late') n.missions = true;
    });
    return n;
  }

  return {
    TYPES: TYPES, LEVELS: LEVELS, DAY_IDS: DAY_IDS, DAY_SHORT: DAY_SHORT, STATUSES: STATUSES, OPEN_STATUSES: OPEN_STATUSES,
    ABSENT_CODES: ABSENT_CODES, WORK_CODES: WORK_CODES, LATE_WINDOW_MIN: LATE_WINDOW_MIN, LEGACY_SLOTS: LEGACY_SLOTS, LIMITS: LIMITS,
    parisParts: parisParts, weekKeyOf: weekKeyOf, parisDayBoundsIso: parisDayBoundsIso, toMin: toMin, normText: normText,
    missionDueDate: missionDueDate, normalizeRule: normalizeRule, daysLabel: daysLabel, ruleSummary: ruleSummary, dueState: dueState,
    safeKey: safeKey, alertDocId: alertDocId, runDocId: runDocId, findUser: findUser, availability: availability,
    isResponsable: isResponsable, instanceSlotKey: instanceSlotKey, evaluateRule: evaluateRule, needsOf: needsOf,
    isSubjectResolved: isSubjectResolved,
  };
});
