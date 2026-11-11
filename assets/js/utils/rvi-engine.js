(function () {
  'use strict';

  // ══════════════════════════════════════════════════════════════════════
  // RVI TECHNICIENS — MOTEUR DE CALCUL (phase 1)
  // Module PUR et autonome : aucune lecture ni écriture Firestore, aucune
  // dépendance à db.js ni au DOM. Il reçoit des données DÉJÀ LUES (semaines
  // week_slots, interventions, utilisateurs, registre des bénéficiaires,
  // participants du mois, décisions des responsables) et renvoie un résultat
  // entièrement EXPLICABLE : chaque mission et chaque intervention examinée
  // figure dans le résultat avec son état et la raison de sa prise en compte
  // ou de son exclusion.
  //
  // Phase 1 : ce fichier n'est chargé par AUCUNE page (ni index.html, ni le
  // service worker) — il est testé seul (tests/rvi_engine_test.js).
  //
  // RÈGLES (version ALGO_VERSION) :
  //  • Taux = réussites / éléments éligibles × 100, sur les SEULES sources
  //    activées ; deux sources : total des réussites / total des éligibles
  //    (jamais la moyenne de deux pourcentages).
  //  • Aucune source activée : « Configuration incomplète ».
  //    Aucun élément éligible : « Données insuffisantes » (jamais 0 %).
  //  • Objectif comparé sur la valeur EXACTE (aucun arrondi).
  //  • Seuls les PARTICIPANTS du mois sont calculés (liste du mois, par
  //    userId) ; un élément hors de leur période de participation n'est pas
  //    compté. Aucun utilisateur n'est jamais ajouté automatiquement.
  //  • Identité : userId stable ; un nom (interventions, attribution par
  //    tâche, poste sans userId) est relié à un userId par les noms actuels
  //    ET les anciens noms connus du registre ; nom inconnu ou porté par
  //    plusieurs personnes : élément NON attribué, signalé « à rattacher ».
  //  • Mission = clé complète semaine|jour|poste|tâche (les identifiants de
  //    tâche sont réutilisés d'une semaine à l'autre) ; une clé vue deux fois
  //    n'est comptée qu'une fois. Mission d'un poste sans titulaire : exclue.
  //  • Décision du responsable (dernière décision non annulée) prioritaire
  //    sur la coche : confirmée réalisée → réussie ; déclarée non réalisée
  //    (motif obligatoire) → non réussie ; neutralisée (motif obligatoire) →
  //    non éligible. Sans décision : la coche compte, marquée NON VÉRIFIÉE.
  //    Une décision sans motif (quand il est requis) est ignorée et signalée.
  //  • Mission du jour ou à venir : pas encore due (non comptée) sauf à la
  //    clôture (tout le mois est alors dû).
  //  • Intervention : mois = échéance (endDate) si elle existe, sinon date de
  //    VALIDATION effective (completedAt, heure de Paris) — jamais la date de
  //    création (décision 2 : créée en novembre, validée en décembre → décembre) ;
  //    ouverte sans échéance, ou terminée sans date de validation : rattachée à
  //    AUCUN mois, listée à examiner ; à la corbeille ou annulée : exclue ;
  //    réussie = terminée (sauf décision « non conforme ») ; ouverte à échéance
  //    future : pas encore due (sauf à la clôture).
  //  • Plusieurs techniciens (décision 1) : chaque technicien selon SA validation
  //    (décision qui lui est propre, sinon décision globale) ; dans le total de
  //    l'équipe, l'intervention compte UNE SEULE FOIS, réussie selon sa
  //    validation GLOBALE (terminée, sans « non conforme » global).
  // ══════════════════════════════════════════════════════════════════════

  // rvi-2 : décision 1 (validation globale des interventions partagées dans le total
  // de l'équipe). rvi-1 : version initiale (phase 1).
  var ALGO_VERSION = 'rvi-2';
  var DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
  var MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
  var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  var WEEK_RE = /^(\d{4})_W(\d{2})$/;

  // États d'une mission (vérification responsable).
  var MISSION_STATE = {
    CHECKED_UNVERIFIED: 'cochee-non-verifiee',
    UNCHECKED_UNVERIFIED: 'non-cochee-non-verifiee',
    CONFIRMED_DONE: 'confirmee-realisee',
    DECLARED_NOT_DONE: 'declaree-non-realisee',
    NEUTRALIZED: 'neutralisee',
  };
  // Décisions du responsable (missions et interventions).
  var DECISION = { CONFIRMED: 'confirmed', NOT_DONE: 'not_done', NEUTRALIZED: 'neutralized', NON_CONFORME: 'non_conforme' };
  // Statuts de résultat.
  var STATUS = { REACHED: 'atteint', NOT_REACHED: 'non-atteint', INSUFFICIENT: 'donnees-insuffisantes', CONFIG_INCOMPLETE: 'configuration-incomplete', NO_BENEFICIARY: 'aucun-beneficiaire' };
  var STATUS_LABEL = {
    'atteint': 'RVI atteint', 'non-atteint': 'Non atteint', 'donnees-insuffisantes': 'Données insuffisantes',
    'configuration-incomplete': 'Configuration incomplète', 'aucun-beneficiaire': 'Aucun bénéficiaire',
  };
  // Motifs d'exclusion (élément examiné mais non compté).
  var EXCLUDED = {
    UNASSIGNED: 'non-attribuee', IDENTITY_UNKNOWN: 'identite-inconnue', IDENTITY_AMBIGUOUS: 'identite-ambigue',
    OUT_OF_SCHEME: 'hors-dispositif', OUT_OF_PERIOD: 'hors-periode', NOT_YET_DUE: 'pas-encore-due',
    NEUTRALIZED: 'neutralisee', CANCELLED: 'annulee', TRASH: 'corbeille', NO_MONTH: 'mois-indeterminable', DUPLICATE: 'doublon',
  };

  // ── Dates ──
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); }
  // Lundi de la semaine ISO (AAAA_Wnn), en UTC (aucun effet de fuseau).
  function mondayOfWeek(weekKey) {
    var m = WEEK_RE.exec(String(weekKey || ''));
    if (!m) return null;
    var y = parseInt(m[1], 10), w = parseInt(m[2], 10);
    var jan4 = new Date(Date.UTC(y, 0, 4));
    var dow = jan4.getUTCDay() || 7;
    return new Date(Date.UTC(y, 0, 4 - dow + 1 + (w - 1) * 7));
  }
  function dateForWeekDay(weekKey, dayId) {
    var mon = mondayOfWeek(weekKey), i = DAYS.indexOf(dayId);
    if (!mon || i === -1) return null;
    return ymd(new Date(mon.getTime() + i * 86400000));
  }
  // Semaines ISO qui contiennent au moins un jour du mois.
  function weeksOfMonth(month) {
    if (!MONTH_RE.test(month)) return [];
    var y = +month.slice(0, 4), mo = +month.slice(5, 7);
    var out = [], d = new Date(Date.UTC(y, mo - 1, 1));
    while (d.getUTCMonth() === mo - 1) {
      var t = new Date(d.getTime()); var dow = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - dow);
      var yStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
      var wk = t.getUTCFullYear() + '_W' + pad(Math.ceil(((t - yStart) / 86400000 + 1) / 7));
      if (out.indexOf(wk) === -1) out.push(wk);
      d.setUTCDate(d.getUTCDate() + 1);
    }
    return out;
  }
  function prevMonth(month) { var y = +month.slice(0, 4), m = +month.slice(5, 7) - 1; if (m === 0) { y--; m = 12; } return y + '-' + pad(m); }
  // Date (AAAA-MM-JJ) en heure de Paris d'un horodatage (Date, ISO, {__ts},
  // Timestamp Firestore {toDate}|{seconds}).
  function parisDate(v) {
    if (v === null || v === undefined || v === '') return null;
    var d = null;
    if (typeof v === 'string') d = DATE_RE.test(v) ? null : new Date(v);
    else if (v instanceof Date) d = v;
    else if (v && typeof v.toDate === 'function') d = v.toDate();
    else if (v && typeof v.seconds === 'number') d = new Date(v.seconds * 1000);
    else if (v && v.__ts) d = new Date(v.__ts);
    if (typeof v === 'string' && DATE_RE.test(v)) return v;
    if (!d || isNaN(d.getTime())) return null;
    return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
  }

  // ── Identité ──
  function normName(s) { return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase(); }
  // Index nom → userIds : noms ACTUELS des utilisateurs + noms affichés et
  // anciens noms du registre des bénéficiaires.
  function buildIdentity(users, registry) {
    var byId = {}, byName = {};
    function add(name, id) { var n = normName(name); if (!n || !id) return; byName[n] = byName[n] || []; if (byName[n].indexOf(id) === -1) byName[n].push(id); }
    (users || []).forEach(function (u) { if (!u || !u.id) return; byId[u.id] = { id: u.id, name: u.name || '', role: u.role || '' }; add(u.name, u.id); });
    (registry || []).forEach(function (r) {
      if (!r || !r.userId) return;
      if (!byId[r.userId]) byId[r.userId] = { id: r.userId, name: r.displayName || '', role: '' };
      add(r.displayName, r.userId);
      (r.knownNames || []).forEach(function (n) { add(n, r.userId); });
    });
    return {
      byId: byId,
      resolveName: function (name) {
        var ids = byName[normName(name)] || [];
        if (!normName(name)) return { status: 'none' };
        if (!ids.length) return { status: 'unknown', name: name };
        if (ids.length > 1) return { status: 'ambiguous', name: name, userIds: ids.slice().sort() };
        return { status: 'ok', userId: ids[0] };
      },
      nameOf: function (id) { return (byId[id] && byId[id].name) || id; },
    };
  }

  // ── Bénéficiaires ──
  function periodCovers(p, month) { return !!(p && p.from && p.from <= month && (!p.to || p.to >= month)); }
  function registryActive(entry, month) { return (entry && entry.periods || []).some(function (p) { return periodCovers(p, month); }); }
  // Proposition de liste pour un nouveau mois (pré-remplissage) : participants
  // du mois précédent encore actifs au registre + personnes du registre dont
  // la participation couvre ce mois. JAMAIS un utilisateur absent du registre.
  function proposeParticipants(month, registry, prevParticipants) {
    var out = [], seen = {};
    var reg = {}; (registry || []).forEach(function (r) { if (r && r.userId) reg[r.userId] = r; });
    (prevParticipants || []).forEach(function (p) {
      var r = reg[p.userId];
      if (r && registryActive(r, month) && !seen[p.userId]) { seen[p.userId] = 1; out.push(participantFromRegistry(r, month, 'mois-precedent')); }
    });
    (registry || []).forEach(function (r) {
      if (r && r.userId && !seen[r.userId] && registryActive(r, month)) { seen[r.userId] = 1; out.push(participantFromRegistry(r, month, 'registre')); }
    });
    return out;
  }
  function participantFromRegistry(r, month, origin) {
    var p = (r.periods || []).filter(function (x) { return periodCovers(x, month); })[0] || {};
    var o = { userId: r.userId, name: r.displayName || '', origin: origin };
    if (p.from === month && p.fromDate) o.fromDate = p.fromDate;
    if (p.to === month && p.toDate) o.toDate = p.toDate;
    return o;
  }
  // Utilisateurs Maintix absents du registre : à PROPOSER, jamais ajoutés.
  // Responsables et administrateurs : décochés par défaut, comme tout le monde.
  function detectNewUsers(users, registry) {
    var known = {}; (registry || []).forEach(function (r) { if (r && r.userId) known[r.userId] = 1; });
    return (users || []).filter(function (u) { return u && u.id && !known[u.id] && !u.hidden; })
      .map(function (u) { return { userId: u.id, name: u.name || '', role: u.role || '', selectedByDefault: false }; });
  }
  // Renommage : même bénéficiaire (userId), nom affiché mis à jour, ancien nom
  // conservé dans knownNames. Renvoie un NOUVEAU registre (pur).
  function refreshRegistryNames(registry, users) {
    var cur = {}; (users || []).forEach(function (u) { if (u && u.id) cur[u.id] = u.name || ''; });
    return (registry || []).map(function (r) {
      var o = JSON.parse(JSON.stringify(r));
      var now = cur[o.userId];
      o.knownNames = (o.knownNames || []).slice();
      if (o.displayName && o.knownNames.indexOf(o.displayName) === -1) o.knownNames.push(o.displayName);
      if (now && now !== o.displayName) { o.renamedFrom = o.displayName; o.displayName = now; }
      if (o.displayName && o.knownNames.indexOf(o.displayName) === -1) o.knownNames.push(o.displayName);
      return o;
    });
  }

  // ── Décisions (historisées : la dernière NON annulée l'emporte) ──
  function atOf(d) { var x = d && d.at; if (!x) return ''; if (typeof x === 'string') return x; if (x.__ts) return x.__ts; if (typeof x.toDate === 'function') return x.toDate().toISOString(); if (x instanceof Date) return x.toISOString(); return String(x); }
  function latestDecisions(list, keyFn, anomalies, kind) {
    var by = {};
    (list || []).forEach(function (d, i) {
      if (!d || d.revoked || d.revokedAt) return;
      var needReason = d.decision === DECISION.NOT_DONE || d.decision === DECISION.NEUTRALIZED || d.decision === DECISION.NON_CONFORME;
      if (needReason && !String(d.reason || '').trim()) { anomalies.push({ type: 'decision-sans-motif', kind: kind, key: keyFn(d), decision: d.decision }); return; }
      var k = keyFn(d);
      var cur = by[k];
      if (!cur || atOf(d) > atOf(cur.d) || (atOf(d) === atOf(cur.d) && i > cur.i)) by[k] = { d: d, i: i };
    });
    var out = {}; Object.keys(by).forEach(function (k) { out[k] = by[k].d; });
    return out;
  }

  // ── Calcul ──
  function emptySource() { return { success: 0, eligible: 0, items: [] }; }
  function rate(success, eligible) { return eligible ? success * 100 / eligible : null; }
  function reached(success, eligible, target) { return success * 100 >= Number(target) * eligible - 1e-9; }

  // input : { month, config:{target, sources:{checklist, interventions}}, users,
  //   registry, participants:[{userId, fromDate?, toDate?}], weeks:[{weekKey, days}],
  //   missionDecisions:[{key, decision, reason, by, at, doneSeen, revoked?}],
  //   interventions:[{id, title, status, assignedTo, endDate, completedAt, inTrash}],
  //   interventionDecisions:[{interventionId, userId?, decision, reason, at}],
  //   today:'AAAA-MM-JJ' (Paris), closing: bool }
  function computeMonth(input) {
    var I = input || {};
    var month = I.month;
    if (!MONTH_RE.test(month || '')) throw new Error('Mois invalide : ' + month);
    var cfg = I.config || {};
    var src = cfg.sources || {};
    var useC = src.checklist === true, useI = src.interventions === true;
    var target = Number(cfg.target);
    var today = I.today || '9999-12-31';
    var closing = I.closing === true;
    var due = function (date) { return closing || date < today; };
    var anomalies = [];
    var ident = buildIdentity(I.users, I.registry);
    var parts = {}; (I.participants || []).forEach(function (p) { if (p && p.userId) parts[p.userId] = p; });
    var inPeriod = function (p, date) { return (!p.fromDate || date >= p.fromDate) && (!p.toDate || date <= p.toDate); };
    var per = {};
    Object.keys(parts).forEach(function (id) { per[id] = { userId: id, name: ident.nameOf(id) !== id ? ident.nameOf(id) : (parts[id].name || id), fromDate: parts[id].fromDate || null, toDate: parts[id].toDate || null, checklist: emptySource(), interventions: emptySource() }; });
    var excluded = [];
    var exclude = function (o, reason) { excluded.push(Object.assign({}, o, { excluded: reason })); };

    // ═══ Missions (Checklist) ═══
    var mDec = latestDecisions(I.missionDecisions, function (d) { return d.key; }, anomalies, 'mission');
    var seenKeys = {};
    if (useC) (I.weeks || []).forEach(function (w) {
      var wk = w && w.weekKey;
      if (!WEEK_RE.test(wk || '')) { anomalies.push({ type: 'semaine-invalide', weekKey: wk }); return; }
      DAYS.forEach(function (day) {
        var date = dateForWeekDay(wk, day);
        if (!date || date.slice(0, 7) !== month) return;
        ((w.days || {})[day] || []).forEach(function (inst) {
          (inst.tasks || []).forEach(function (t) {
            var key = wk + '|' + day + '|' + inst.id + '|' + t.id;
            var base = { source: 'checklist', key: key, weekKey: wk, dayId: day, date: date, instanceId: inst.id, taskId: t.id, poste: inst.name || '', text: t.text || '', done: !!t.done };
            if (seenKeys[key]) { exclude(base, EXCLUDED.DUPLICATE); anomalies.push({ type: 'mission-en-double', key: key }); return; }
            seenKeys[key] = 1;
            // Titulaire : attribution par tâche (nom) > userId du poste > nom du poste.
            var owner = null;
            if (t.assignedTo) owner = ident.resolveName(t.assignedTo);
            else if (inst.userId) {
              owner = { status: 'ok', userId: inst.userId };
              var byName = inst.userName ? ident.resolveName(inst.userName) : null;
              if (byName && byName.status === 'ok' && byName.userId !== inst.userId) anomalies.push({ type: 'nom-et-userId-differents', key: key, userId: inst.userId, nom: inst.userName });
            } else if (inst.userName) owner = ident.resolveName(inst.userName);
            if (!owner || owner.status === 'none') return exclude(base, EXCLUDED.UNASSIGNED);
            if (owner.status === 'unknown') return exclude(Object.assign(base, { ownerName: owner.name }), EXCLUDED.IDENTITY_UNKNOWN);
            if (owner.status === 'ambiguous') return exclude(Object.assign(base, { ownerName: owner.name, candidates: owner.userIds }), EXCLUDED.IDENTITY_AMBIGUOUS);
            base.userId = owner.userId;
            var p = parts[owner.userId];
            if (!p) return exclude(base, EXCLUDED.OUT_OF_SCHEME);
            if (!inPeriod(p, date)) return exclude(base, EXCLUDED.OUT_OF_PERIOD);
            var dec = mDec[key];
            if (dec && dec.decision === DECISION.NEUTRALIZED) return exclude(Object.assign(base, { state: MISSION_STATE.NEUTRALIZED, reason: dec.reason, decidedBy: dec.by || '', decidedAt: atOf(dec) }), EXCLUDED.NEUTRALIZED);
            if (!due(date)) return exclude(base, EXCLUDED.NOT_YET_DUE);
            var state, ok, verified = false;
            if (dec && dec.decision === DECISION.CONFIRMED) { state = MISSION_STATE.CONFIRMED_DONE; ok = true; verified = true; }
            else if (dec && dec.decision === DECISION.NOT_DONE) { state = MISSION_STATE.DECLARED_NOT_DONE; ok = false; verified = true; }
            else { state = t.done ? MISSION_STATE.CHECKED_UNVERIFIED : MISSION_STATE.UNCHECKED_UNVERIFIED; ok = !!t.done; }
            var item = Object.assign(base, { state: state, success: ok, verified: verified });
            if (dec) { item.reason = dec.reason || ''; item.decidedBy = dec.by || ''; item.decidedAt = atOf(dec); if (typeof dec.doneSeen === 'boolean' && dec.doneSeen !== !!t.done) item.tickChangedAfterDecision = true; }
            var s = per[owner.userId].checklist;
            s.items.push(item); s.eligible++; if (ok) s.success++;
          });
        });
      });
    });

    // ═══ Interventions ═══
    var iDec = latestDecisions(I.interventionDecisions, function (d) { return d.interventionId + '|' + (d.userId || '*'); }, anomalies, 'intervention');
    var team = { ids: {} };
    if (useI) (I.interventions || []).forEach(function (iv) {
      if (!iv || !iv.id) return;
      // assignees : noms tels qu'enregistrés (information, aucun effet sur le calcul) —
      // permet d'afficher dans le détail d'un technicien ses interventions annulées
      // ou sans date, exclues avant l'attribution par personne.
      var base = { source: 'interventions', interventionId: iv.id, title: iv.title || '', status: iv.status || '', assignees: (Array.isArray(iv.assignedTo) ? iv.assignedTo : (iv.assignedTo ? [iv.assignedTo] : [])).slice() };
      var monthOf = null, dateRef = null;
      if (iv.endDate) { dateRef = String(iv.endDate).slice(0, 10); monthOf = dateRef.slice(0, 7); base.basis = 'echeance'; }
      else if (iv.status === 'terminee' && parisDate(iv.completedAt)) { dateRef = parisDate(iv.completedAt); monthOf = dateRef.slice(0, 7); base.basis = 'cloture'; }
      base.date = dateRef;
      if (iv.inTrash) { if (monthOf === month) exclude(base, EXCLUDED.TRASH); return; }
      if (!monthOf) { if (iv.status !== 'annulee') exclude(base, EXCLUDED.NO_MONTH); return; }   // listée pour information (non rattachable)
      if (monthOf !== month) return;
      if (iv.status === 'annulee') return exclude(base, EXCLUDED.CANCELLED);
      var names = Array.isArray(iv.assignedTo) ? iv.assignedTo : (iv.assignedTo ? [iv.assignedTo] : []);
      if (!names.length) return exclude(base, EXCLUDED.UNASSIGNED);
      var seenU = {};
      // Décision 1 (validée) : VALIDATION GLOBALE de l'intervention, pour le total
      // de l'équipe (où elle ne compte qu'UNE fois) — terminée et sans décision
      // globale « non conforme ». Une neutralisation globale la retire du total.
      // Les décisions propres à un technicien n'agissent que sur SON résultat.
      var gDec = iDec[iv.id + '|*'];
      var globalOk = iv.status === 'terminee' && !(gDec && gDec.decision === DECISION.NON_CONFORME);
      var globalOut = !!(gDec && gDec.decision === DECISION.NEUTRALIZED);
      names.forEach(function (n) {
        var r = ident.resolveName(n);
        var b = Object.assign({}, base, { assigneeName: n });
        if (r.status === 'unknown' || r.status === 'none') return exclude(b, EXCLUDED.IDENTITY_UNKNOWN);
        if (r.status === 'ambiguous') return exclude(Object.assign(b, { candidates: r.userIds }), EXCLUDED.IDENTITY_AMBIGUOUS);
        if (seenU[r.userId]) return;          // même personne inscrite deux fois : comptée une fois
        seenU[r.userId] = 1;
        b.userId = r.userId;
        var p = parts[r.userId];
        if (!p) return exclude(b, EXCLUDED.OUT_OF_SCHEME);
        if (!inPeriod(p, dateRef)) return exclude(b, EXCLUDED.OUT_OF_PERIOD);
        var dec = iDec[iv.id + '|' + r.userId] || iDec[iv.id + '|*'];
        if (dec && dec.decision === DECISION.NEUTRALIZED) return exclude(Object.assign(b, { reason: dec.reason, decidedBy: dec.by || '' }), EXCLUDED.NEUTRALIZED);
        var done = iv.status === 'terminee';
        if (!done && !due(dateRef)) return exclude(b, EXCLUDED.NOT_YET_DUE);
        var ok = done && !(dec && dec.decision === DECISION.NON_CONFORME);
        var item = Object.assign(b, { success: ok, completedOn: parisDate(iv.completedAt), multi: names.length > 1, teamSuccess: globalOk });
        if (dec) { item.decision = dec.decision; item.reason = dec.reason || ''; item.decidedBy = dec.by || ''; item.decisionScope = dec.userId ? 'technicien' : 'globale'; }
        var s = per[r.userId].interventions;
        s.items.push(item); s.eligible++; if (ok) s.success++;
        // Total de l'équipe : UNE entrée par intervention (dès qu'un participant y
        // est éligible), réussie selon la validation GLOBALE.
        if (!globalOut && !team.ids[iv.id]) team.ids[iv.id] = { success: globalOk };
      });
    });

    // ═══ Résultats ═══
    var cfgOk = useC || useI;
    var results = Object.keys(per).sort(function (a, b) { return per[a].name.localeCompare(per[b].name, 'fr'); }).map(function (id) {
      var r = per[id];
      var success = (useC ? r.checklist.success : 0) + (useI ? r.interventions.success : 0);
      var eligible = (useC ? r.checklist.eligible : 0) + (useI ? r.interventions.eligible : 0);
      var status = !cfgOk ? STATUS.CONFIG_INCOMPLETE : !eligible ? STATUS.INSUFFICIENT : (reached(success, eligible, target) ? STATUS.REACHED : STATUS.NOT_REACHED);
      var verifiedC = r.checklist.items.filter(function (x) { return x.verified; }).length;
      return {
        userId: id, name: r.name, fromDate: r.fromDate, toDate: r.toDate,
        success: success, eligible: eligible, rate: cfgOk ? rate(success, eligible) : null, target: target,
        status: status, statusLabel: STATUS_LABEL[status],
        checklist: { enabled: useC, success: r.checklist.success, eligible: r.checklist.eligible, rate: rate(r.checklist.success, r.checklist.eligible), verified: verifiedC, unverified: r.checklist.eligible - verifiedC, items: r.checklist.items },
        interventions: { enabled: useI, success: r.interventions.success, eligible: r.interventions.eligible, rate: rate(r.interventions.success, r.interventions.eligible), items: r.interventions.items },
      };
    });
    var tc = { success: 0, eligible: 0, verified: 0 };
    results.forEach(function (r) { tc.success += r.checklist.success; tc.eligible += r.checklist.eligible; tc.verified += r.checklist.verified; });
    var tiIds = Object.keys(team.ids);
    var ti = { success: tiIds.filter(function (k) { return team.ids[k].success; }).length, eligible: tiIds.length };
    var tSuccess = (useC ? tc.success : 0) + (useI ? ti.success : 0), tElig = (useC ? tc.eligible : 0) + (useI ? ti.eligible : 0);
    var scored = results.filter(function (r) { return r.status === STATUS.REACHED || r.status === STATUS.NOT_REACHED; });
    var teamStatus = !Object.keys(parts).length ? STATUS.NO_BENEFICIARY : !cfgOk ? STATUS.CONFIG_INCOMPLETE : !tElig ? STATUS.INSUFFICIENT : null;
    return {
      algoVersion: ALGO_VERSION, month: month, closing: closing, today: today,
      config: { target: target, sources: { checklist: useC, interventions: useI } },
      status: teamStatus, statusLabel: teamStatus ? STATUS_LABEL[teamStatus] : null,
      participants: results,
      team: {
        participants: results.length,
        reached: results.filter(function (r) { return r.status === STATUS.REACHED; }).length,
        scored: scored.length,
        insufficient: results.filter(function (r) { return r.status === STATUS.INSUFFICIENT; }).length,
        checklist: { success: tc.success, eligible: tc.eligible, verified: tc.verified, unverified: tc.eligible - tc.verified },
        interventions: { success: ti.success, eligible: ti.eligible },   // interventions UNIQUES
        success: tSuccess, eligible: tElig, rate: cfgOk ? rate(tSuccess, tElig) : null,
      },
      excluded: excluded,
      anomalies: anomalies,
    };
  }

  // Préparation de la clôture : toutes les semaines du mois vérifiées ?
  // weekVerifications : [{ weekKey, verified:bool, at?, late?:bool }]
  function closureReadiness(month, weekVerifications) {
    var weeks = weeksOfMonth(month);
    var v = {}; (weekVerifications || []).forEach(function (w) { if (w && w.verified) v[w.weekKey] = w; });
    var missing = weeks.filter(function (w) { return !v[w]; });
    return { month: month, weeks: weeks, verified: weeks.filter(function (w) { return !!v[w]; }), late: weeks.filter(function (w) { return v[w] && v[w].late; }), missing: missing, canClose: missing.length === 0 };
  }

  // Évolution par rapport au mois précédent (points), par userId.
  function compareWithPrevious(current, previous) {
    var prev = {}; ((previous && previous.participants) || []).forEach(function (r) { prev[r.userId] = r; });
    return ((current && current.participants) || []).map(function (r) {
      var p = prev[r.userId];
      var ok = function (x) { return x && (x.status === STATUS.REACHED || x.status === STATUS.NOT_REACHED) && typeof x.rate === 'number'; };
      return { userId: r.userId, name: r.name, delta: ok(r) && ok(p) ? r.rate - p.rate : null };
    });
  }

  // Formatage d'un taux : entier, sauf à moins d'un point de l'objectif
  // (une décimale) — jamais « 70 % » affiché pour 69,6 % non atteint.
  function formatRate(rateValue, target) {
    if (typeof rateValue !== 'number') return '—';
    // À moins d'un point de l'objectif : une décimale TRONQUÉE (69,96 → 69,9,
    // jamais 70,0) ; sinon un entier (l'écart d'au moins 1 point empêche tout
    // affichage trompeur).
    var near = typeof target === 'number' && Math.abs(rateValue - target) < 1;
    var s = near ? (Math.floor(rateValue * 10 + 1e-9) / 10).toFixed(1) : String(Math.round(rateValue));
    return s.replace('.', ',') + ' %';
  }

  // ══════════════════════════════════════════════════════════════════════
  // PHASE 2 — MODÈLE DES DONNÉES (pur) : registre des bénéficiaires et
  // configuration mensuelle. Validation stricte + opérations qui renvoient un
  // NOUVEL objet (jamais de modification en place). L'écriture Firestore
  // (transaction versionnée + journal rvi_audit) est faite par db.js.
  // ══════════════════════════════════════════════════════════════════════
  var LIMITS = { name: 80, reason: 300, knownNames: 20, periods: 50, participants: 100 };
  function bad(msg) { var e = new Error(msg); e.code = 'invalid-rvi'; return e; }
  function str(v) { return v === undefined || v === null ? '' : String(v); }
  function monthOfDate(d) { return str(d).slice(0, 7); }
  function lastDayOfMonth(month) { var y = +month.slice(0, 4), m = +month.slice(5, 7); return month + '-' + pad(new Date(Date.UTC(y, m, 0)).getUTCDate()); }
  function validDate(d) { if (!DATE_RE.test(str(d))) return false; var x = new Date(d + 'T00:00:00Z'); return !isNaN(x.getTime()) && ymd(x) === d; }

  // Période : { from:'AAAA-MM', fromDate?, to?:'AAAA-MM', toDate?, addedBy, addedAt, closedBy?, closedAt?, reason? }
  function normPeriod(p, i) {
    var w = 'période ' + (i + 1);
    if (!p || typeof p !== 'object') throw bad('Période invalide (' + w + ').');
    var o = { from: str(p.from), fromDate: p.fromDate ? str(p.fromDate) : null, to: p.to ? str(p.to) : null, toDate: p.toDate ? str(p.toDate) : null, addedBy: str(p.addedBy).slice(0, LIMITS.name), addedAt: str(p.addedAt) };
    if (!MONTH_RE.test(o.from)) throw bad('Mois de début invalide (' + w + ').');
    if (o.fromDate && (!validDate(o.fromDate) || monthOfDate(o.fromDate) !== o.from)) throw bad('La date de début doit être un jour de ' + o.from + ' (' + w + ').');
    if (o.to && !MONTH_RE.test(o.to)) throw bad('Mois de fin invalide (' + w + ').');
    if (o.to && o.to < o.from) throw bad('La fin précède le début (' + w + ').');
    if (o.toDate && (!o.to || !validDate(o.toDate) || monthOfDate(o.toDate) !== o.to)) throw bad('La date de fin doit être un jour de ' + o.to + ' (' + w + ').');
    if (o.fromDate && o.toDate && o.toDate < o.fromDate) throw bad('La date de fin précède la date de début (' + w + ').');
    if (o.to) { o.closedBy = str(p.closedBy).slice(0, LIMITS.name); o.closedAt = str(p.closedAt); o.reason = str(p.reason).trim().slice(0, LIMITS.reason); }
    return o;
  }
  function periodEnd(p) { return p.toDate || (p.to ? lastDayOfMonth(p.to) : '9999-12-31'); }
  function periodStart(p) { return p.fromDate || (p.from + '-01'); }
  // Registre : { userId, displayName, knownNames[], periods[] } — périodes
  // triées, sans chevauchement, au plus UNE période ouverte (la dernière).
  function normalizeBeneficiary(doc) {
    var d = doc || {};
    var userId = str(d.userId).trim();
    if (!userId || userId.length > 128 || userId.indexOf('/') !== -1) throw bad('Identifiant utilisateur invalide.');
    var name = str(d.displayName).trim();
    if (!name || name.length > LIMITS.name) throw bad('Nom affiché obligatoire (80 caractères maximum).');
    var known = [];
    (Array.isArray(d.knownNames) ? d.knownNames : []).concat([name]).forEach(function (n) { n = str(n).trim(); if (n && n.length <= LIMITS.name && known.indexOf(n) === -1) known.push(n); });
    if (known.length > LIMITS.knownNames) throw bad('Trop d\'anciens noms (' + LIMITS.knownNames + ' maximum).');
    var periods = (Array.isArray(d.periods) ? d.periods : []).map(normPeriod).sort(function (a, b) { return periodStart(a) < periodStart(b) ? -1 : 1; });
    if (!periods.length) throw bad('Au moins une période de participation est requise.');
    if (periods.length > LIMITS.periods) throw bad('Trop de périodes (' + LIMITS.periods + ' maximum).');
    for (var i = 1; i < periods.length; i++) if (periodStart(periods[i]) <= periodEnd(periods[i - 1])) throw bad('Deux périodes de participation se chevauchent.');
    if (periods.slice(0, -1).some(function (p) { return !p.to; })) throw bad('Seule la dernière période peut rester ouverte.');
    return { userId: userId, displayName: name, knownNames: known, periods: periods };
  }
  // Opérations sur le registre (pures). op.type :
  //   create      { userId, name, from, fromDate? }
  //   addPeriod   { from, fromDate? }        — nouvelle participation (après une fin)
  //   closePeriod { to, toDate?, reason }    — retrait : la période est FERMÉE, jamais effacée
  //   rename      { name }                   — nom actuel ; l'ancien reste dans knownNames
  // ctx : { by, at } (auteur, horodatage ISO)
  function applyBeneficiaryOp(doc, op, ctx) {
    var o = op || {}, c = ctx || {};
    var by = str(c.by).slice(0, LIMITS.name), at = str(c.at);
    if (o.type === 'create') {
      if (doc) throw bad('Cette personne est déjà inscrite au registre RVI.');
      return normalizeBeneficiary({ userId: o.userId, displayName: o.name, knownNames: [o.name], periods: [{ from: o.from, fromDate: o.fromDate || null, addedBy: by, addedAt: at }] });
    }
    if (!doc) throw bad('Personne absente du registre RVI.');
    var d = normalizeBeneficiary(JSON.parse(JSON.stringify(doc)));
    var last = d.periods[d.periods.length - 1];
    if (o.type === 'addPeriod') {
      if (!last.to) throw bad('Une participation est déjà en cours (depuis ' + last.from + ').');
      d.periods.push({ from: str(o.from), fromDate: o.fromDate || null, addedBy: by, addedAt: at });
    } else if (o.type === 'closePeriod') {
      if (last.to) throw bad('Aucune participation en cours.');
      if (!str(o.reason).trim()) throw bad('Le motif du retrait est obligatoire.');
      last.to = str(o.to); last.toDate = o.toDate || null; last.closedBy = by; last.closedAt = at; last.reason = str(o.reason).trim();
    } else if (o.type === 'rename') {
      var n = str(o.name).trim();
      if (!n) throw bad('Nom obligatoire.');
      if (n !== d.displayName) { if (d.knownNames.indexOf(d.displayName) === -1) d.knownNames.push(d.displayName); d.displayName = n; }
    } else throw bad('Opération inconnue : ' + o.type);
    return normalizeBeneficiary(d);
  }
  // Historique lisible des participations.
  function participationHistory(doc) {
    return ((doc && doc.periods) || []).map(function (p) {
      return { from: p.from, fromDate: p.fromDate || null, to: p.to || null, toDate: p.toDate || null, open: !p.to, reason: p.reason || '', addedBy: p.addedBy || '', closedBy: p.closedBy || '' };
    });
  }

  // Configuration mensuelle : { month, target, sources:{checklist, interventions},
  //   participants:[{userId, name, fromDate?, toDate?}], status:'open'|'closed' }
  function normalizeConfig(cfg) {
    var c = cfg || {};
    var month = str(c.month);
    if (!MONTH_RE.test(month)) throw bad('Mois invalide.');
    var target = Number(c.target);
    if (c.target === '' || c.target === null || c.target === undefined || !isFinite(target) || target < 0 || target > 100) throw bad('L\'objectif doit être un pourcentage entre 0 et 100.');
    if (Math.round(target * 10) !== target * 10) throw bad('L\'objectif accepte au plus une décimale.');
    var s = c.sources || {};
    var sources = { checklist: s.checklist === true, interventions: s.interventions === true };
    var seen = {};
    var participants = (Array.isArray(c.participants) ? c.participants : []).map(function (p) {
      var userId = str(p && p.userId).trim();
      if (!userId) throw bad('Participant sans identifiant.');
      if (seen[userId]) throw bad('Participant en double : ' + (p.name || userId) + '.');
      seen[userId] = 1;
      var o = { userId: userId, name: str(p.name).trim().slice(0, LIMITS.name) };
      if (p.fromDate) { if (!validDate(p.fromDate) || monthOfDate(p.fromDate) !== month) throw bad('Date de début hors du mois pour ' + (o.name || userId) + '.'); o.fromDate = p.fromDate; }
      if (p.toDate) { if (!validDate(p.toDate) || monthOfDate(p.toDate) !== month) throw bad('Date de fin hors du mois pour ' + (o.name || userId) + '.'); o.toDate = p.toDate; }
      if (o.fromDate && o.toDate && o.toDate < o.fromDate) throw bad('Date de fin avant la date de début pour ' + (o.name || userId) + '.');
      return o;
    }).sort(function (a, b) { return a.name.localeCompare(b.name, 'fr'); });
    if (participants.length > LIMITS.participants) throw bad('Trop de participants (' + LIMITS.participants + ' maximum).');
    var status = c.status === 'closed' ? 'closed' : 'open';
    return { month: month, target: target, sources: sources, participants: participants, status: status };
  }
  // Proposition de configuration pour un mois sans configuration : objectif et
  // sources du mois précédent (s'il existe), participants proposés à partir du
  // registre (proposeParticipants). Toujours MODIFIABLE avant enregistrement.
  function draftConfig(month, registry, prevConfig) {
    var prev = prevConfig || null;
    return {
      month: month,
      target: prev && typeof prev.target === 'number' ? prev.target : null,
      sources: prev && prev.sources ? { checklist: prev.sources.checklist === true, interventions: prev.sources.interventions === true } : { checklist: false, interventions: false },
      participants: proposeParticipants(month, registry, prev ? prev.participants : []).map(function (p) { var o = { userId: p.userId, name: p.name }; if (p.fromDate) o.fromDate = p.fromDate; if (p.toDate) o.toDate = p.toDate; return o; }),
      status: 'open', prefilledFrom: prev ? prev.month : null,
    };
  }
  // Écart lisible entre deux configurations (journal rvi_audit).
  function configDiff(before, after) {
    var out = [];
    var b = before || {}, a = after || {};
    if (b.target !== a.target) out.push('objectif ' + (b.target === undefined || b.target === null ? '—' : b.target + ' %') + ' → ' + a.target + ' %');
    ['checklist', 'interventions'].forEach(function (k) { var x = !!(b.sources && b.sources[k]), y = !!(a.sources && a.sources[k]); if (x !== y) out.push((k === 'checklist' ? 'Checklist' : 'Interventions') + (y ? ' activée' : ' désactivée')); });
    var bp = {}; (b.participants || []).forEach(function (p) { bp[p.userId] = p; });
    var ap = {}; (a.participants || []).forEach(function (p) { ap[p.userId] = p; });
    Object.keys(ap).forEach(function (id) { if (!bp[id]) out.push('+ ' + (ap[id].name || id)); else if ((bp[id].fromDate || '') !== (ap[id].fromDate || '') || (bp[id].toDate || '') !== (ap[id].toDate || '')) out.push('dates de ' + (ap[id].name || id) + ' : ' + (ap[id].fromDate || 'début du mois') + ' → ' + (ap[id].toDate || 'fin du mois')); });
    Object.keys(bp).forEach(function (id) { if (!ap[id]) out.push('− ' + (bp[id].name || id)); });
    return out;
  }

  window.MX = window.MX || {};
  window.MX.Rvi = {
    LIMITS: LIMITS, normalizeBeneficiary: normalizeBeneficiary, applyBeneficiaryOp: applyBeneficiaryOp, participationHistory: participationHistory,
    normalizeConfig: normalizeConfig, draftConfig: draftConfig, configDiff: configDiff,
    ALGO_VERSION: ALGO_VERSION, MISSION_STATE: MISSION_STATE, DECISION: DECISION, STATUS: STATUS, STATUS_LABEL: STATUS_LABEL, EXCLUDED: EXCLUDED,
    computeMonth: computeMonth, closureReadiness: closureReadiness, compareWithPrevious: compareWithPrevious, formatRate: formatRate,
    buildIdentity: buildIdentity, proposeParticipants: proposeParticipants, detectNewUsers: detectNewUsers, refreshRegistryNames: refreshRegistryNames,
    dateForWeekDay: dateForWeekDay, weeksOfMonth: weeksOfMonth, prevMonth: prevMonth, parisDate: parisDate, registryActive: registryActive,
  };
})();
