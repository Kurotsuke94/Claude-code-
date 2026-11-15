// ── PMP — GÉNÉRATION AUTOMATIQUE CÔTÉ SERVEUR — Phase D2-B1 ─────────────────
// Remplace pmp.js:_checkAndGenerate et pmp.js:_migrateLegacyEquipments, qui
// s'exécutaient dans le navigateur de N'IMPORTE QUEL utilisateur (technicien,
// voire session anonyme avant la connexion PIN). Les règles Firestore
// réservent désormais la création d'interventions et de plans aux
// responsables : la génération ne peut plus dépendre d'un navigateur.
//
// ALGORITHME IDENTIQUE au navigateur (pmp.js avant D2-B1) :
//   • plans retenus : non supprimés (inTrash), status ≠ 'inactif', nextDue
//     renseigné et ≤ aujourd'hui (date UTC, comme _today() du navigateur) ;
//   • équipement lié 'inactif' → aucune génération (équipement absent : on
//     génère quand même, avec des valeurs par défaut) ;
//   • déjà couvert si une intervention NON supprimée du plan, à la même
//     échéance (dueDate == plan.nextDue), est planifiée, en cours ou en retard ;
//   • intervention créée : mêmes champs, mêmes valeurs par défaut, liste de
//     contrôle copiée du modèle, statut 'en_retard' si l'échéance est passée,
//     'planifiee' sinon, source 'auto'.
//
// IDEMPOTENCE (aucun doublon, même en cas d'exécutions simultanées ou
// répétées) : identifiant DÉTERMINISTE auto_<planId>_<échéance>, créé dans une
// transaction (create échoue si le document existe). Une échéance déjà
// générée par le serveur n'est jamais recréée, quel que soit son statut
// (terminée, annulée, déplacée à une autre date, en corbeille).
//
// ÉCHÉANCE RÉALISÉE (correctif de doublon) : la validation par un technicien
// (mes-missions.js) clôture l'intervention mais ne fait pas avancer
// plan.nextDue — seule la validation d'un responsable (pmp.js:_markDone) le
// faisait. Le navigateur régénérait alors une intervention à la MÊME échéance
// à chaque ouverture de l'application. Ici, si l'échéance courante du plan a
// une intervention TERMINÉE, le plan avance comme dans _markDone :
// lastDone = date de réalisation, nextDue = réalisation + fréquence du plan
// (30 jours par défaut). Puis l'échéance suivante est examinée normalement.
//
// ÉQUIPEMENT DE L'INTERVENTION TERMINÉE (onInterventionCompleted) : les
// techniciens n'ont plus aucun droit d'écriture sur pmp_equipments. Quand une
// intervention passe à 'terminee', le serveur met à jour lastDone / nextDue
// de SON équipement (equipmentId du document), d'après la date de
// réalisation validée par les règles — jamais un équipement choisi par le
// navigateur. Idempotent (rejouable sans effet), jamais de recul de date.
//
// MIGRATION des équipements v1.0.36 (fréquence portée par l'équipement, sans
// plan) : même création de plan que le navigateur, identifiant déterministe
// legacy_<équipement>, et UNIQUEMENT si aucun plan (même en corbeille) ne
// référence l'équipement — un plan supprimé n'est jamais recréé. Aucun
// document existant n'est jamais modifié par la migration.
'use strict';

const ACTIVE = ['planifiee', 'en_cours', 'en_retard'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_STEPS = 4;
// Délai de grâce : une échéance terminée il y a moins de 15 minutes (champ
// updatedAt posé par le serveur lors de la validation) n'est pas encore
// traitée par le planificateur. La validation d'un responsable
// (pmp.js:_markDone) écrit successivement l'intervention, le plan, puis
// l'intervention suivante : le planificateur ne doit pas s'intercaler entre
// ces écritures (sinon : deux interventions pour l'échéance suivante en cas
// de validation antidatée). Reprise automatique à l'exécution suivante.
const GRACE_MS = 15 * 60 * 1000;

function isDate(s) { return typeof s === 'string' && DATE_RE.test(s); }
function todayUtc(now) { return (now || new Date()).toISOString().slice(0, 10); }
function addDays(ds, n) {
  const d = new Date(ds + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function freqOf(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 30;
}
function autoId(planId, due) { return 'auto_' + planId + '_' + due; }
function legacyPlanId(eqId) { return 'legacy_' + eqId; }

// Plan concerné par la génération à la date `today` (mêmes filtres que
// _checkAndGenerate : _pmpPlans exclut la corbeille, puis status/nextDue).
function planDue(plan, today) {
  return !!plan && plan.inTrash !== true && plan.status !== 'inactif'
      && isDate(plan.nextDue) && plan.nextDue <= today;
}

// Interventions (non supprimées) de l'échéance courante du plan.
function occurrenceDocs(plan, ints) {
  const aid = autoId(plan.id, plan.nextDue);
  return (ints || []).filter(x => x && x.inTrash !== true && x.planId === plan.id
                               && (x.id === aid || x.dueDate === plan.nextDue));
}

// Couverture « navigateur » : intervention active du plan à la même échéance.
function coveredByActive(plan, ints) {
  return (ints || []).some(x => x && x.inTrash !== true && x.planId === plan.id
                             && x.dueDate === plan.nextDue && ACTIVE.indexOf(x.status) !== -1);
}

function tsMsOf(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (ts._seconds != null) return ts._seconds * 1000;
  if (ts.seconds != null) return ts.seconds * 1000;
  return 0;
}

// Échéance courante réalisée → nouvelles valeurs du plan, { defer: true }
// (réalisation trop récente : délai de grâce), ou null.
function completionAdvance(plan, ints, today, nowMs) {
  const done = occurrenceDocs(plan, ints).filter(x => x.status === 'terminee');
  if (!done.length) return null;
  const now = nowMs == null ? Date.now() : nowMs;
  if (done.some(x => now - tsMsOf(x.updatedAt) < GRACE_MS)) return { defer: true };
  const doneDate = done.map(x => (isDate(x.doneDate) ? x.doneDate : today)).sort().pop();
  const nextDue = addDays(doneDate, freqOf(plan.frequency));
  if (nextDue === plan.nextDue) return null;
  return { lastDone: doneDate, nextDue };
}

// Équipement de l'intervention qui VIENT d'être terminée (transition vers
// 'terminee'). Le lien intervention → équipement vient du document serveur
// (equipmentId : non modifiable par un technicien) ; le titulaire et la
// validation ont été vérifiés par les règles au moment de la clôture
// (doneBy = sa fiche, date bornée). Même calcul que le navigateur
// (mes-missions.js:_validatePmp*) : lastDone = date de réalisation, nextDue =
// lastDone + fréquence de l'équipement (30 jours par défaut). Jamais de
// recul : un équipement déjà réalisé plus tard (validation hors ligne
// synchronisée en retard) n'est pas modifié.
function equipmentUpdateFor(before, after, eq, today) {
  if (!after || after.status !== 'terminee' || after.inTrash === true) return null;
  // Transition d'un document EXISTANT uniquement : une création (before
  // absent), même déjà 'terminee', n'a aucun effet.
  if (!before || before.status === 'terminee') return null;
  if (!eq) return null;
  let doneDate = isDate(after.doneDate) ? after.doneDate : today;
  if (doneDate > addDays(today, 1)) doneDate = today;
  if (isDate(eq.lastDone) && eq.lastDone > doneDate) return null;
  const nextDue = addDays(doneDate, freqOf(eq.frequency));
  if (eq.lastDone === doneDate && eq.nextDue === nextDue) return null;
  return { lastDone: doneDate, nextDue };
}

async function onInterventionCompleted(db, FieldValue, before, after, now) {
  if (!before || !after || after.status !== 'terminee' || before.status === 'terminee' || after.inTrash === true) return { action: 'none' };
  const eqId = after.equipmentId;
  if (typeof eqId !== 'string' || !eqId || eqId.indexOf('/') !== -1) return { action: 'none', reason: 'sans-equipement' };
  const today = todayUtc(now);
  return db.runTransaction(async tx => {
    const ref = db.collection('pmp_equipments').doc(eqId);
    const s = await tx.get(ref);
    if (!s.exists) return { action: 'none', reason: 'equipement-absent' };
    const upd = equipmentUpdateFor(before, after, s.data(), today);
    if (!upd) return { action: 'none', reason: 'deja-a-jour' };
    tx.update(ref, { lastDone: upd.lastDone, nextDue: upd.nextDue, updatedAt: FieldValue.serverTimestamp() });
    return Object.assign({ action: 'updated', equipmentId: eqId }, upd);
  });
}

// Intervention générée : champs et valeurs par défaut de _checkAndGenerate.
function buildIntervention(plan, eq, tpl, today) {
  let checklistItems = [];
  if (plan.templateId && tpl && tpl.items) {
    checklistItems = tpl.items.map(it => ({ text: (it && it.text) || it, done: false }));
  }
  return {
    equipmentId:       plan.equipmentId,
    equipmentName:     plan.equipmentName || (eq && eq.name) || '',
    planId:            plan.id,
    planName:          plan.name,
    type:              (eq && eq.type)    || 'divers',
    zone:              (eq && eq.zone)    || '',
    subZone:           (eq && eq.subZone) || '',
    ref:               (eq && eq.ref)     || '',
    dueDate:           plan.nextDue,
    frequency:         plan.frequency || 30,
    technician:        plan.technician || '',
    criticite:         (eq && eq.criticite) || 'normale',
    status:            plan.nextDue < today ? 'en_retard' : 'planifiee',
    source:            'auto',
    checklistItems:    checklistItems,
    estimatedDuration: plan.duration || '',
    technicalNotes:    plan.technicalNotes || '',
    templateId:        plan.templateId || '',
  };
}

// Plan créé par la migration : champs de _migrateLegacyEquipments.
function buildLegacyPlan(eq) {
  return {
    equipmentId:    eq.id,
    equipmentName:  eq.name || '',
    name:           'Plan de maintenance — ' + (eq.name || ''),
    frequency:      eq.frequency || 30,
    duration:       eq.duration || '',
    technician:     eq.technician || '',
    templateId:     eq.templateId || '',
    technicalNotes: eq.technicalNotes || '',
    lastDone:       eq.lastDone || '',
    nextDue:        eq.nextDue || '',
    status:         'actif',
    createdBy:      'Migration automatique v1.0.37',
  };
}

const clean = o => { const r = {}; Object.keys(o).forEach(k => { if (o[k] !== undefined) r[k] = o[k]; }); return r; };
const withId = s => Object.assign({ id: s.id }, s.data());

// UNE étape transactionnelle pour un plan : avance l'échéance réalisée, OU
// crée l'intervention manquante, OU ne fait rien. Toutes les lectures avant
// toute écriture ; relue et rejouée par Firestore en cas de conflit.
async function stepPlan(db, FieldValue, planId, today, nowMs) {
  return db.runTransaction(async tx => {
    const pRef = db.collection('pmp_plans').doc(planId);
    const pSnap = await tx.get(pRef);
    if (!pSnap.exists) return { action: 'none', reason: 'plan-absent' };
    const plan = withId(pSnap);
    if (plan.inTrash === true || plan.status === 'inactif' || !isDate(plan.nextDue)) return { action: 'none', reason: 'plan-inactif' };
    const ints = db.collection('pmp_interventions');
    const aRef = ints.doc(autoId(planId, plan.nextDue));
    const [qSnap, aSnap] = await Promise.all([
      tx.get(ints.where('planId', '==', planId).where('dueDate', '==', plan.nextDue)),
      tx.get(aRef),
    ]);
    const docs = qSnap.docs.map(withId);
    if (aSnap.exists && !docs.some(d => d.id === aSnap.id)) docs.push(withId(aSnap));

    const adv = completionAdvance(plan, docs, today, nowMs);
    if (adv && adv.defer) return { action: 'none', reason: 'realisation-recente' };
    if (adv) {
      tx.update(pRef, { lastDone: adv.lastDone, nextDue: adv.nextDue, updatedAt: FieldValue.serverTimestamp() });
      return { action: 'advanced', from: plan.nextDue, to: adv.nextDue };
    }
    if (plan.nextDue > today) return { action: 'none', reason: 'pas-encore-du' };
    if (aSnap.exists) return { action: 'none', reason: 'deja-genere' };
    if (coveredByActive(plan, docs)) return { action: 'none', reason: 'deja-couvert' };

    const eqSnap = plan.equipmentId ? await tx.get(db.collection('pmp_equipments').doc(String(plan.equipmentId))) : null;
    const eq = eqSnap && eqSnap.exists ? eqSnap.data() : null;
    if (eq && eq.status === 'inactif') return { action: 'none', reason: 'equipement-inactif' };
    const tSnap = plan.templateId ? await tx.get(db.collection('pmp_templates').doc(String(plan.templateId))) : null;
    const tpl = tSnap && tSnap.exists ? tSnap.data() : null;

    tx.create(aRef, Object.assign(clean(buildIntervention(plan, eq, tpl, today)), { createdAt: FieldValue.serverTimestamp() }));
    return { action: 'created', id: aRef.id, dueDate: plan.nextDue };
  });
}

// Génération complète. Un plan en erreur n'empêche pas les autres ; l'erreur
// est relancée à la fin pour que le planificateur retente (idempotent).
async function runAutoGeneration(db, FieldValue, now) {
  const today = todayUtc(now);
  const snap = await db.collection('pmp_plans').where('nextDue', '<=', today).get();
  const res = { today, examined: 0, created: [], advanced: [], errors: [] };
  for (const d of snap.docs) {
    if (!planDue(withId(d), today)) continue;
    res.examined++;
    try {
      for (let i = 0; i < MAX_STEPS; i++) {
        const r = await stepPlan(db, FieldValue, d.id, today, (now || new Date()).getTime());
        if (r.action === 'created') res.created.push(r.id);
        if (r.action !== 'advanced') break;
        res.advanced.push({ planId: d.id, from: r.from, to: r.to });
      }
    } catch (e) {
      res.errors.push({ planId: d.id, message: String((e && e.message) || e) });
    }
  }
  return res;
}

async function migrateLegacyEquipments(db, FieldValue) {
  const [eqSnap, planSnap] = await Promise.all([db.collection('pmp_equipments').get(), db.collection('pmp_plans').get()]);
  const withPlan = new Set(planSnap.docs.map(d => d.get('equipmentId')).filter(Boolean));
  const res = { created: [], errors: [] };
  for (const d of eqSnap.docs) {
    const eq = withId(d);
    if (!eq.frequency || withPlan.has(eq.id)) continue;
    try {
      const created = await db.runTransaction(async tx => {
        const ref = db.collection('pmp_plans').doc(legacyPlanId(eq.id));
        const [q, s] = await Promise.all([tx.get(db.collection('pmp_plans').where('equipmentId', '==', eq.id).limit(1)), tx.get(ref)]);
        if (!q.empty || s.exists) return null;
        tx.create(ref, Object.assign(clean(buildLegacyPlan(eq)), { createdAt: FieldValue.serverTimestamp() }));
        return ref.id;
      });
      if (created) res.created.push(created);
    } catch (e) {
      res.errors.push({ equipmentId: eq.id, message: String((e && e.message) || e) });
    }
  }
  return res;
}

module.exports = {
  ACTIVE, GRACE_MS, isDate, todayUtc, addDays, freqOf, autoId, legacyPlanId, planDue,
  occurrenceDocs, coveredByActive, completionAdvance, equipmentUpdateFor, buildIntervention, buildLegacyPlan,
  stepPlan, runAutoGeneration, migrateLegacyEquipments, onInterventionCompleted,
};
