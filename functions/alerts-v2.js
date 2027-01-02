// ════════════════════════════════════════════════════════════════════════
// CONFIGURATION DES ALERTES — moteur v2 CÔTÉ SERVEUR.
//
// • tick(db, now)      : appelée toutes les 5 minutes (heure de Paris) par
//   la fonction planifiée alertsV2Tick (index.js). Ne fait RIEN tant que
//   config/alerts_v2.enabled n'est pas vrai (bascule validée par un
//   responsable) — l'ancien moteur (alerts-engine.js, navigateur) reste en
//   place pendant la préparation.
// • simulate(db, rule) : évaluation identique, SANS aucune écriture ni
//   notification (bouton « Simuler » de l'interface).
//
// Garanties :
//   • une règle est évaluée UNE fois par jour, à son heure de contrôle
//     (marqueur alert_rule_runs/{règle}__{date} créé atomiquement) ;
//   • une alerte = un document supervision_alerts/{règle}__{date}__{élément}
//     créé par create() : jamais de doublon, même si deux exécutions se
//     chevauchent ;
//   • élément terminé avant le contrôle → aucune alerte ; terminé après →
//     alerte résolue automatiquement (« Résolue — automatique ») ;
//   • planning du jour, affectations, repos (RH/CP/RTT/JFL) et absences
//     validées respectés (voir alert-rules-core.js:availability).
// ════════════════════════════════════════════════════════════════════════
const { FieldValue } = require("firebase-admin/firestore");
const Core = require("./alert-rules-core");

const C = {
  rules: "alert_rules_v2",
  alerts: "supervision_alerts",
  runs: "alert_rule_runs",
};
const LEVEL_ICON = { info: "ℹ️", warning: "⚠️", important: "🟠", critical: "🚨" };

function _docs(snap) { return snap.docs.map(d => Object.assign({ id: d.id }, d.data())); }

// ── Programmation du jour (même priorité que helpers.js:getEffectiveDaySchedule)
async function loadSchedule(db, parts, users) {
  const [ws, wsc] = await Promise.all([
    db.collection("week_slots").doc(parts.weekKey).get(),
    // Phase C3 : coches des créneaux superposées (week_slot_checks), même
    // valeur effective que db.js:_wsApplyChecks.
    db.collection("week_slot_checks").doc(parts.weekKey).get(),
  ]);
  const ck = wsc.exists ? (wsc.data() || {}) : {};
  const effDone = t => (ck[t.id] && typeof ck[t.id] === "object" && typeof ck[t.id].done === "boolean") ? ck[t.id].done : !!t.done;
  const days = ws.exists ? ((ws.data().days || {})[parts.dayId] || null) : null;
  if (Array.isArray(days) && days.length) {
    return {
      source: "week_slots",
      instances: days.map(inst => {
        const tasks = (inst.tasks || []).map(t => ({ id: t.id, text: t.text || "", done: effDone(t), assignedTo: null }));
        return {
          id: inst.id, templateId: inst.templateId || null, name: inst.name || "", start: inst.start || "", end: inst.end || "",
          userId: inst.userId || null, userName: inst.userName || "",
          tasks, total: tasks.length, done: tasks.filter(t => t.done).length,
        };
      }),
    };
  }
  // Repli : ancien système à 3 créneaux fixes (coches dans config/checks,
  // clé propriétaire_semaine_date_créneau_tâche — helpers.js:checkKey).
  const slots = (parts.dayId === "samedi" || parts.dayId === "dimanche") ? ["soir"] : ["matin", "journee", "soir"];
  const [checksDoc, asnDoc, claimsDoc, ...taskDocs] = await Promise.all([
    db.collection("config").doc("checks").get(),
    db.collection("config").doc("assignments").get(),
    db.collection("daily_claims").doc(parts.dateStr).get(),
    ...slots.map(sl => db.collection("tasks").doc(parts.dayId + "_" + sl).get()),
  ]);
  const checks = checksDoc.exists ? checksDoc.data() : {};
  const asn = asnDoc.exists ? asnDoc.data() : {};
  const claims = claimsDoc.exists ? claimsDoc.data() : {};
  const byName = name => users.find(u => u.name === name);
  return {
    source: "legacy",
    instances: slots.map((sl, i) => {
      const items = taskDocs[i].exists ? (taskDocs[i].data().items || []) : [];
      const holder = (claims[sl] && claims[sl].name) || asn[parts.dayId + "_" + sl] || "";
      const tasks = items.map(t => {
        const ownerName = t.assignedTo || holder;
        const owner = ownerName ? (byName(ownerName) ? byName(ownerName).id : "name:" + ownerName) : "unassigned";
        const key = owner + "_" + parts.weekKey + "_" + parts.dateStr + "_" + sl + "_" + t.id;
        return { id: t.id, text: t.text || "", done: !!checks[key], assignedTo: t.assignedTo || null };
      });
      const u = holder ? Core.findUser({ users }, { userName: holder }) : null;
      return {
        id: sl, templateId: null, name: Core.LEGACY_SLOTS[sl].label, start: Core.LEGACY_SLOTS[sl].start, end: "",
        userId: u ? u.id : null, userName: holder, tasks, total: tasks.length, done: tasks.filter(t => t.done).length,
      };
    }),
  };
}

// Contexte du jour, chargé selon les besoins réels des règles à évaluer.
async function loadContext(db, parts, needs) {
  const ctx = {
    dateStr: parts.dateStr, dayId: parts.dayId, weekKey: parts.weekKey, hhmm: parts.hhmm,
    users: [], planning: {}, absences: [], schedule: { source: "none", instances: [] },
    missions: [], csoReadings: [], heatingReadings: [],
  };
  const [usersSnap, planSnap, absSnap] = await Promise.all([
    db.collection("users").get(),
    db.collection("planning_entries").where("date", "==", parts.dateStr).get(),
    db.collection("absences").where("to", ">=", parts.dateStr).get(),
  ]);
  ctx.users = _docs(usersSnap).map(u => ({ id: u.id, name: u.name || "", role: u.role || "", rank: u.rank || "", active: u.active, archived: u.archived, disabled: u.disabled }));
  planSnap.docs.forEach(d => { const x = d.data(); if (x.userId) ctx.planning[x.userId] = x.shiftCode || ""; });
  ctx.absences = _docs(absSnap).filter(a => a.from && a.from <= parts.dateStr);
  const jobs = [];
  if (needs.schedule) jobs.push(loadSchedule(db, parts, ctx.users).then(s => { ctx.schedule = s; }));
  if (needs.missions) jobs.push(db.collection("missions").where("done", "==", false).get().then(s => { ctx.missions = _docs(s); }));
  if (needs.cso) jobs.push(db.collection("cso_readings").where("date", "==", parts.dateStr).get().then(s => { ctx.csoReadings = _docs(s).map(r => ({ meterId: r.meterId, date: r.date })); }));
  if (needs.heating) {
    const b = Core.parisDayBoundsIso(parts.dateStr);
    jobs.push(db.collection("heating_readings").where("recordedAt", ">=", b.start).where("recordedAt", "<", b.end).get()
      .then(s => { ctx.heatingReadings = _docs(s).map(r => ({ circuitId: r.circuitId || null, roomId: r.roomId || null, recordedAt: r.recordedAt })); }));
  }
  await Promise.all(jobs);
  return ctx;
}

// Destinataires (noms) d'une alerte : technicien(s) visé(s), responsables,
// utilisateurs choisis. Notifications et jetons push sont adressés par NOM : un nom
// porté par plusieurs fiches atteindrait aussi l'autre personne, il est écarté
// (l'alerte reste visible dans la page des alertes).
function recipientsOf(rule, alert, ctx) {
  const names = new Set();
  if (rule.notifyTech) (alert.targetUserNames || []).forEach(n => names.add(n));
  if (rule.notifyResp) ctx.users.filter(Core.isResponsable).forEach(u => names.add(u.name));
  (rule.notifyUserIds || []).forEach(id => { const u = ctx.users.find(x => x.id === id); if (u) names.add(u.name); });
  return Array.from(names).filter(n => {
    const sure = !!n && ctx.users.filter(u => u.name === n).length === 1;
    if (n && !sure) console.warn("[alertsV2] destinataire écarté : nom porté par plusieurs fiches.");
    return sure;
  });
}

// Notifications Maintix (collection notifications, filtrée par nom côté
// application — app.js:onUpdate) + push via les jetons existants
// (fcmTokens, comme slotReminders). Identifiant de notification fixe :
// jamais deux fois la même notification pour une alerte.
async function notify(db, messaging, alertId, alert, rule, names) {
  if (!names.length) return { notified: 0, pushed: 0 };
  const title = (LEVEL_ICON[rule.level] || "⚠️") + " " + (rule.name || "Alerte");
  const batch = db.batch();
  names.forEach(n => {
    batch.set(db.collection("notifications").doc(Core.safeKey("supal_" + alertId + "_" + n)), {
      userId: n, type: "alert", level: rule.level, title, description: alert.message, icon: LEVEL_ICON[rule.level] || "⚠️",
      author: "Maintix", data: { alertId }, read: false, archived: false, createdAt: FieldValue.serverTimestamp(),
    }, { merge: false });
  });
  await batch.commit();
  let pushed = 0;
  if (messaging) {
    const snap = await db.collection("fcmTokens").where("userName", "in", names.slice(0, 30)).get();
    const tokens = Array.from(new Set(snap.docs.map(d => d.data().token).filter(Boolean)));
    if (tokens.length) {
      try {
        const res = await messaging.sendEachForMulticast({
          tokens,
          notification: { title, body: alert.message },
          webpush: { notification: { icon: "/assets/icons/icon-192.png", badge: "/assets/icons/icon-192.png" }, fcm_options: { link: "/" } },
        });
        pushed = res.successCount || 0;
      } catch (e) { console.warn("[alertsV2] push non envoyé :", e.message); }
    }
  }
  return { notified: names.length, pushed };
}

function _event(status, by, note) {
  return { status, by: String(by || ""), atMs: Date.now(), note: String(note || "").slice(0, 200) };
}

// ── Exécution planifiée ──────────────────────────────────────────────────
// opts : { messaging } (absent dans les tests → pas de push).
async function tick(db, now, opts) {
  opts = opts || {};
  const parts = Core.parisParts(now || new Date());
  const cfg = await db.collection("config").doc("alerts_v2").get();
  if (!cfg.exists || cfg.data().enabled !== true) return { enabled: false, parts };

  const rulesSnap = await db.collection(C.rules).where("active", "==", true).get();
  const rules = [];
  rulesSnap.docs.forEach(d => {
    const n = Core.normalizeRule(d.data());
    if (n.ok) rules.push(Object.assign({ id: d.id }, n.rule));
    else console.warn("[alertsV2] règle ignorée (invalide) :", d.id, n.errors.join(" "));
  });

  // Règles à évaluer maintenant (heure atteinte, pas encore évaluées).
  const due = [];
  for (const r of rules) {
    const st = Core.dueState(r, parts);
    if (!st.due) continue;
    const runRef = db.collection(C.runs).doc(Core.runDocId(r.id, parts.dateStr));
    // Marqueur créé atomiquement : une seule exécution évalue la règle.
    try {
      await runRef.create({ ruleId: r.id, dateStr: parts.dateStr, controlTime: r.controlTime, status: st.late ? "missed" : "running", at: FieldValue.serverTimestamp() });
    } catch (e) {
      if (e.code === 6 || /already exists/i.test(e.message)) continue;
      throw e;
    }
    if (st.late) continue;
    due.push({ rule: r, runRef });
  }

  // Alertes ouvertes du jour : résolution automatique quand l'élément est
  // désormais conforme (tâche cochée, relevé saisi, mission terminée…).
  const openSnap = await db.collection(C.alerts).where("dateStr", "==", parts.dateStr).get();
  const open = _docs(openSnap).filter(a => Core.OPEN_STATUSES.indexOf(a.status) >= 0);
  const openRules = rules.filter(r => open.some(a => a.ruleId === r.id));

  const report = { enabled: true, parts, evaluated: [], created: 0, duplicates: 0, autoResolved: 0, notified: 0, pushed: 0 };
  if (!due.length && !openRules.length) return report;

  const ctx = await loadContext(db, parts, Core.needsOf(due.map(x => x.rule).concat(openRules)));

  for (const { rule, runRef } of due) {
    try {
      await _runRule(db, opts, parts, ctx, rule, runRef, report);
    } catch (e) {
      // Une règle en erreur n'empêche pas les autres ; le marqueur garde la
      // trace de l'échec (visible dans alert_rule_runs).
      console.error("[alertsV2] règle en erreur :", rule.id, e);
      await runRef.update({ status: "error", error: String(e.message || e).slice(0, 300), finishedAt: FieldValue.serverTimestamp() }).catch(() => {});
    }
  }
  return _autoResolve(db, ctx, open, openRules, report);
}

async function _runRule(db, opts, parts, ctx, rule, runRef, report) {
  {
    const res = Core.evaluateRule(rule, ctx);
    let created = 0;
    for (const a of res.alerts) {
      const id = Core.alertDocId(rule.id, parts.dateStr, a.subjectKey);
      const doc = {
        ruleId: rule.id, ruleName: rule.name, ruleType: rule.type, level: rule.level,
        dateStr: parts.dateStr, controlTime: rule.controlTime,
        subjectKey: a.subjectKey, subjectLabel: a.subjectLabel, kind: a.kind,
        targetUserIds: a.targetUserIds, targetUserNames: a.targetUserNames,
        value: a.value, threshold: rule.threshold, message: a.message,
        status: "nouvelle", events: [_event("nouvelle", "Maintix", "Alerte créée")],
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp(), updatedBy: "Maintix",
      };
      try {
        await db.collection(C.alerts).doc(id).create(doc);
      } catch (e) {
        if (e.code === 6 || /already exists/i.test(e.message)) { report.duplicates++; continue; }
        throw e;
      }
      created++;
      try {
        const n = await notify(db, opts.messaging, id, a, rule, recipientsOf(rule, a, ctx));
        report.notified += n.notified; report.pushed += n.pushed;
      } catch (e) { console.warn("[alertsV2] notification non envoyée :", id, e.message); }
    }
    report.created += created;
    report.evaluated.push({ ruleId: rule.id, alerts: res.alerts.length, created, skipped: res.skipped.length });
    await runRef.update({ status: "done", alerts: res.alerts.length, created, skipped: res.skipped.slice(0, 50), finishedAt: FieldValue.serverTimestamp() });
  }
}

async function _autoResolve(db, ctx, open, openRules, report) {
  for (const r of openRules) {
    const res = Core.evaluateRule(r, ctx);
    for (const a of open.filter(x => x.ruleId === r.id)) {
      if (!Core.isSubjectResolved(a, res, ctx)) continue;
      const ref = db.collection(C.alerts).doc(a.id);
      await db.runTransaction(async tx => {
        const s = await tx.get(ref);
        if (!s.exists || Core.OPEN_STATUSES.indexOf(s.data().status) < 0) return;
        tx.update(ref, {
          status: "resolue", resolvedAt: FieldValue.serverTimestamp(), resolvedBy: "Automatique",
          resolutionNote: "Élément réalisé après le contrôle", updatedAt: FieldValue.serverTimestamp(), updatedBy: "Maintix",
          events: FieldValue.arrayUnion(_event("resolue", "Automatique", "Élément réalisé après le contrôle")),
        });
        report.autoResolved++;
      });
    }
  }
  return report;
}

// ── Simulation (aucune écriture, aucune notification) ───────────────────
async function simulate(db, rawRule, now) {
  const n = Core.normalizeRule(rawRule);
  if (!n.ok) return { ok: false, errors: n.errors };
  const rule = Object.assign({ id: String((rawRule && rawRule.id) || "simulation") }, n.rule);
  const parts = Core.parisParts(now || new Date());
  const ctx = await loadContext(db, parts, Core.needsOf([rule]));
  const res = Core.evaluateRule(rule, ctx);
  const st = Core.dueState(Object.assign({}, rule, { active: true }), parts);
  const cfg = await db.collection("config").doc("alerts_v2").get();
  return {
    ok: true,
    at: parts,
    engineEnabled: cfg.exists && cfg.data().enabled === true,
    appliesToday: rule.days.indexOf(parts.dayId) >= 0,
    controlReached: st.due,
    scheduleSource: ctx.schedule.source,
    alerts: res.alerts.map(a => ({ subjectLabel: a.subjectLabel, targetUserNames: a.targetUserNames, message: a.message, recipients: recipientsOf(rule, a, ctx) })),
    skipped: res.skipped,
    okCount: res.ok.length,
  };
}

module.exports = { tick, simulate, loadContext, loadSchedule, recipientsOf, COLLECTIONS: C };
