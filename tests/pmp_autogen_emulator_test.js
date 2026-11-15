// Tests de la génération automatique PMP SERVEUR — PHASE D2-B1, sur
// l'ÉMULATEUR Firestore avec l'Admin SDK (exactement ce qu'exécutent les
// Cloud Functions pmpAutoGenerate / pmpMigrateLegacy). Aucune session PIN,
// aucun navigateur, aucune règle : la génération ne dépend d'aucune connexion.
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/pmp_autogen_emulator_test.js"
// Données FICTIVES uniquement.
'use strict';
const path = require('path');
const FUNCTIONS_DIR = path.join(__dirname, '..', 'functions');
const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
const G = require(path.join(FUNCTIONS_DIR, 'pmp-autogen.js'));
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }

(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) { console.error('FIRESTORE_EMULATOR_HOST absent : émulateur requis'); process.exit(2); }
  const PROJECT = process.env.GCLOUD_PROJECT || 'demo-maintix-rules';
  admin.initializeApp({ projectId: PROJECT });
  const db = admin.firestore();
  const FV = admin.firestore.FieldValue;
  const TS = admin.firestore.Timestamp;
  const NOW = new Date('2026-11-14T09:00:00Z');
  const TODAY = '2026-11-14';
  const all = async (c) => (await db.collection(c).get()).docs.map(d => Object.assign({ id: d.id }, d.data()));
  const get = async (c, id) => { const s = await db.collection(c).doc(id).get(); return s.exists ? s.data() : null; };
  const ser = (o) => JSON.stringify(o, (k, v) => (v && typeof v.toMillis === 'function') ? 'ts:' + v.toMillis() : v);
  // Nettoyage de la base de l'émulateur (projet de démonstration).
  for (const c of ['pmp_plans', 'pmp_interventions', 'pmp_equipments', 'pmp_templates']) {
    const s = await db.collection(c).get(); for (const d of s.docs) await d.ref.delete();
  }
  const set = (c, id, d) => db.collection(c).doc(id).set(d);
  await set('pmp_equipments', 'e1', { name: 'CTA 1', type: 'cta', zone: 'Toit', subZone: 'Nord', ref: 'R1', criticite: 'haute', status: 'actif', lastDone: '2026-10-10', nextDue: '2026-11-09' });
  await set('pmp_equipments', 'e2', { name: 'Pompe', type: 'pompe', zone: 'Sous-sol', status: 'inactif' });
  await set('pmp_equipments', 'e3', { name: 'Chaudière', zone: 'Chaufferie' });
  await set('pmp_templates', 't1', { name: 'CTA', items: [{ text: 'Filtres' }, { text: 'Courroie' }] });
  await set('pmp_plans', 'p1', { equipmentId: 'e1', equipmentName: 'CTA 1', name: 'Plan CTA', nextDue: '2026-11-10', frequency: 30, technician: 'Jordan', templateId: 't1', duration: '1h', technicalNotes: 'Couper', status: 'actif' });
  await set('pmp_plans', 'p2', { equipmentId: 'e2', name: 'Plan pompe', nextDue: '2026-11-01', status: 'actif' });
  await set('pmp_plans', 'p3', { equipmentId: 'e3', name: 'Plan chaudière', nextDue: TODAY, status: 'actif', technician: 'Lucas' });
  await set('pmp_plans', 'p4', { equipmentId: 'e1', name: 'Plan futur', nextDue: '2026-12-01', status: 'actif' });
  await set('pmp_plans', 'p5', { equipmentId: 'e1', name: 'Plan inactif', nextDue: '2026-11-01', status: 'inactif' });
  await set('pmp_plans', 'p6', { equipmentId: 'e1', name: 'Plan corbeille', nextDue: '2026-11-01', status: 'actif', inTrash: true });
  await set('pmp_plans', 'p9', { equipmentId: 'e3', name: 'Plan couvert', nextDue: '2026-11-05', status: 'actif' });
  // p10 : échéance déjà réalisée par un technicien (mes-missions.js) — plan non avancé.
  await set('pmp_plans', 'p10', { equipmentId: 'e3', name: 'Plan réalisé', nextDue: '2026-11-08', frequency: 3, status: 'actif' });
  // Historique (ne doit JAMAIS être modifié).
  const hist = {
    h1: { planId: 'p1', equipmentId: 'e1', dueDate: '2026-10-10', status: 'terminee', doneDate: '2026-10-10', doneBy: 'Jordan', interventionHistory: [{ date: '2026-10-10', by: 'Jordan' }], createdAt: TS.fromMillis(1760000000000) },
    h2: { planId: 'p9', equipmentId: 'e3', dueDate: '2026-11-05', status: 'en_cours', takenBy: 'Lucas', source: 'auto' },
    h3: { planId: 'p10', equipmentId: 'e3', dueDate: '2026-11-08', status: 'terminee', doneDate: '2026-11-09', doneBy: 'Lucas', source: 'auto' },
  };
  for (const [id, d] of Object.entries(hist)) await set('pmp_interventions', id, d);
  const before = {};
  for (const id of Object.keys(hist)) before[id] = ser(await get('pmp_interventions', id));
  const eqBefore = ser(await all('pmp_equipments')), tplBefore = ser(await all('pmp_templates'));

  console.log('\n--- 1. Première exécution ---');
  const r1 = await G.runAutoGeneration(db, FV, NOW);
  ok('1.1 Aucune erreur', r1.errors.length === 0, r1.errors);
  const ints1 = await all('pmp_interventions');
  const gen = (pid) => ints1.filter(x => x.planId === pid && !hist[x.id]);
  ok('1.2 p1 (échu le 10/11) : UNE intervention, en retard, identifiant déterministe', gen('p1').length === 1 && gen('p1')[0].id === 'auto_p1_2026-11-10' && gen('p1')[0].status === 'en_retard', gen('p1'));
  const a1 = gen('p1')[0] || {};
  ok('1.3 Champs préservés : équipement, zone, affectation, liste de contrôle du modèle, durée, consignes, heure serveur',
    a1.equipmentId === 'e1' && a1.equipmentName === 'CTA 1' && a1.zone === 'Toit' && a1.subZone === 'Nord' && a1.ref === 'R1' && a1.type === 'cta' && a1.criticite === 'haute'
    && a1.technician === 'Jordan' && a1.dueDate === '2026-11-10' && a1.frequency === 30 && a1.source === 'auto' && a1.estimatedDuration === '1h' && a1.technicalNotes === 'Couper'
    && a1.templateId === 't1' && ser(a1.checklistItems) === ser([{ text: 'Filtres', done: false }, { text: 'Courroie', done: false }]) && a1.createdAt && typeof a1.createdAt.toMillis === 'function', a1);
  ok('1.4 p3 (dû aujourd\'hui) : planifiee, affectée à Lucas', gen('p3').length === 1 && gen('p3')[0].status === 'planifiee' && gen('p3')[0].technician === 'Lucas');
  ok('1.5 Équipement inactif (p2), plan futur (p4), inactif (p5), en corbeille (p6), couvert (p9) : rien', ['p2', 'p4', 'p5', 'p6', 'p9'].every(p => gen(p).length === 0));
  const p10 = await get('pmp_plans', 'p10');
  ok('1.6 p10 réalisé par un technicien : plan AVANCÉ (lastDone 09/11, nextDue 12/11), sans régénérer l\'échéance réalisée',
    p10.lastDone === '2026-11-09' && p10.nextDue === '2026-11-12' && !ints1.some(x => x.planId === 'p10' && x.dueDate === '2026-11-08' && x.id !== 'h3'), p10);
  ok('1.7 p10 : échéance suivante (12/11, déjà passée) générée dans la même exécution', gen('p10').length === 1 && gen('p10')[0].dueDate === '2026-11-12' && gen('p10')[0].status === 'en_retard', gen('p10'));

  console.log('\n--- 2. Exécutions répétées et simultanées ---');
  const count1 = ints1.length;
  const r2 = await G.runAutoGeneration(db, FV, NOW);
  ok('2.1 Deuxième exécution : AUCUNE création, aucune avance', r2.created.length === 0 && r2.advanced.length === 0 && (await all('pmp_interventions')).length === count1, r2);
  const rs = await Promise.all([G.runAutoGeneration(db, FV, NOW), G.runAutoGeneration(db, FV, NOW), G.runAutoGeneration(db, FV, NOW)]);
  ok('2.2 Trois exécutions SIMULTANÉES : aucune duplication', rs.every(r => r.created.length === 0) && (await all('pmp_interventions')).length === count1);
  // Nouveau plan échu, puis exécutions simultanées : une seule création.
  await set('pmp_plans', 'p11', { equipmentId: 'e3', name: 'Plan concurrent', nextDue: '2026-11-13', status: 'actif' });
  const rc = await Promise.all([G.runAutoGeneration(db, FV, NOW), G.runAutoGeneration(db, FV, NOW), G.runAutoGeneration(db, FV, NOW), G.runAutoGeneration(db, FV, NOW)]);
  const p11 = (await all('pmp_interventions')).filter(x => x.planId === 'p11');
  ok('2.3 Plan échu traité par 4 exécutions simultanées : UNE seule intervention', p11.length === 1 && rc.reduce((n, r) => n + r.created.length, 0) === 1 && rc.every(r => r.errors.length === 0), { p11: p11.map(x => x.id), errs: rc.map(r => r.errors) });

  console.log('\n--- 3. Cycle de vie ---');
  // Intervention générée par le serveur, déplacée (org-resp.js) puis
  // supprimée en corbeille : jamais régénérée à la même échéance.
  await db.collection('pmp_interventions').doc('auto_p3_' + TODAY).update({ dueDate: '2026-11-20', cpDayId: 'x' });
  await db.collection('pmp_interventions').doc('auto_p1_2026-11-10').update({ inTrash: true });
  const r3 = await G.runAutoGeneration(db, FV, NOW);
  ok('3.1 Intervention déplacée ou mise en corbeille : pas de régénération', r3.created.length === 0, r3);
  await db.collection('pmp_interventions').doc('auto_p1_2026-11-10').update({ inTrash: false });
  // Validation technicien de p1 (mes-missions.js : status terminee, plan non avancé).
  await db.collection('pmp_interventions').doc('auto_p1_2026-11-10').update({ status: 'terminee', doneDate: '2026-11-14', doneBy: 'Jordan' });
  const r4 = await G.runAutoGeneration(db, FV, NOW);
  const p1 = await get('pmp_plans', 'p1');
  ok('3.2 Validation par le technicien → plan avancé (14/11 + 30 j = 14/12), rien de régénéré', p1.lastDone === '2026-11-14' && p1.nextDue === '2026-12-14' && r4.created.length === 0, { p1, r4 });
  // Le jour de la nouvelle échéance : génération normale.
  const r5 = await G.runAutoGeneration(db, FV, new Date('2026-12-14T08:00:00Z'));
  ok('3.3 À la nouvelle échéance (14/12) : intervention générée, planifiee', r5.created.includes('auto_p1_2026-12-14') && (await get('pmp_interventions', 'auto_p1_2026-12-14')).status === 'planifiee', r5);
  // Échéance couverte par une intervention créée par un responsable (pmp.js,
  // identifiant aléatoire) : pas de doublon.
  await set('pmp_plans', 'p12', { equipmentId: 'e3', name: 'Plan manuel', nextDue: '2026-11-11', status: 'actif' });
  await db.collection('pmp_interventions').add({ planId: 'p12', dueDate: '2026-11-11', status: 'planifiee', source: 'manuel' });
  const r6 = await G.runAutoGeneration(db, FV, NOW);
  ok('3.4 Intervention active créée par un responsable à la même échéance : aucun doublon', !r6.created.some(id => id.indexOf('p12') !== -1));

  console.log('\n--- 4. Préservation des données historiques ---');
  let intact = true;
  for (const id of Object.keys(hist)) if (ser(await get('pmp_interventions', id)) !== before[id]) intact = false;
  ok('4.1 Interventions historiques (terminées, en cours) strictement inchangées', intact);
  ok('4.2 Équipements et modèles jamais modifiés par la génération', ser(await all('pmp_equipments')) === eqBefore && ser(await all('pmp_templates')) === tplBefore);
  const plans = await all('pmp_plans');
  ok('4.3 Plans non réalisés jamais modifiés (seuls p1 et p10 ont avancé)', plans.filter(p => p.updatedAt).map(p => p.id).sort().join() === 'p1,p10', plans.filter(p => p.updatedAt).map(p => p.id));

  console.log('\n--- 5. Migration des anciens équipements ---');
  await set('pmp_equipments', 'eL1', { name: 'Ancien 1', frequency: 60, lastDone: '2026-09-01', nextDue: '2026-10-31', technician: 'Lucas' });
  await set('pmp_equipments', 'eL2', { name: 'Ancien 2', frequency: 90 });
  await set('pmp_plans', 'pL2', { equipmentId: 'eL2', name: 'Plan supprimé', status: 'actif', inTrash: true });
  const m1 = await G.migrateLegacyEquipments(db, FV);
  const lp = await get('pmp_plans', 'legacy_eL1');
  ok('5.1 Équipement à fréquence sans plan : plan créé (mêmes champs), identifiant déterministe', m1.created.join() === 'legacy_eL1' && lp && lp.frequency === 60 && lp.nextDue === '2026-10-31' && lp.technician === 'Lucas' && lp.createdBy === 'Migration automatique v1.0.37' && lp.createdAt, m1);
  ok('5.2 Plan existant EN CORBEILLE : jamais recréé', !(await get('pmp_plans', 'legacy_eL2')));
  ok('5.3 Équipements sans fréquence (nouveaux) : ignorés', !(await get('pmp_plans', 'legacy_e1')) && !(await get('pmp_plans', 'legacy_e3')));
  const m2 = await Promise.all([G.migrateLegacyEquipments(db, FV), G.migrateLegacyEquipments(db, FV)]);
  ok('5.4 Migration rejouée / simultanée : aucun doublon', m2.every(r => r.created.length === 0 && r.errors.length === 0) && (await all('pmp_plans')).filter(p => p.equipmentId === 'eL1').length === 1);
  ok('5.5 Équipement migré non modifié', ser(await get('pmp_equipments', 'eL1')) === ser({ name: 'Ancien 1', frequency: 60, lastDone: '2026-09-01', nextDue: '2026-10-31', technician: 'Lucas' }));

  console.log('\n--- 6. Équipement de l\'intervention terminée (pmpOnInterventionCompleted) ---');
  await set('pmp_equipments', 'eA', { name: 'Équipement A', frequency: 30, lastDone: '2026-10-01', nextDue: '2026-10-31' });
  await set('pmp_equipments', 'eB', { name: 'Équipement B', frequency: 60, lastDone: '2026-09-01', nextDue: '2026-10-31' });
  const eBBefore = ser(await get('pmp_equipments', 'eB'));
  const ivA = { equipmentId: 'eA', planId: 'pA', technician: 'Jordan', status: 'en_cours' };
  const doneA = Object.assign({}, ivA, { status: 'terminee', doneDate: '2026-11-13', doneBy: 'Jordan' });
  const c1 = await G.onInterventionCompleted(db, FV, ivA, doneA, NOW);
  const eA1 = await get('pmp_equipments', 'eA');
  ok('6.1 Clôture : équipement DE L\'INTERVENTION mis à jour (lastDone = réalisation, nextDue = +30 j, heure serveur)', c1.action === 'updated' && eA1.lastDone === '2026-11-13' && eA1.nextDue === '2026-12-13' && eA1.updatedAt && eA1.name === 'Équipement A', { c1, eA1 });
  ok('6.2 Équipement d\'une AUTRE intervention jamais modifié', ser(await get('pmp_equipments', 'eB')) === eBBefore);
  const c2 = await G.onInterventionCompleted(db, FV, ivA, doneA, NOW);
  ok('6.3 Événement rejoué (nouvelle tentative) : aucune écriture', c2.action === 'none' && ser(await get('pmp_equipments', 'eA')) === ser(eA1), c2);
  ok('6.4 Pas une clôture (déjà terminée, en cours, création déjà terminée, suppression, en corbeille) : rien', (await G.onInterventionCompleted(db, FV, doneA, Object.assign({}, doneA, { pmpComments: [1] }), NOW)).action === 'none'
    && (await G.onInterventionCompleted(db, FV, null, ivA, NOW)).action === 'none'
    && (await G.onInterventionCompleted(db, FV, null, doneA, NOW)).action === 'none'
    && (await G.onInterventionCompleted(db, FV, doneA, null, NOW)).action === 'none'
    && (await G.onInterventionCompleted(db, FV, Object.assign({}, ivA, { inTrash: true }), Object.assign({}, doneA, { inTrash: true }), NOW)).action === 'none'
    && (await G.onInterventionCompleted(db, FV, ivA, Object.assign({}, doneA, { inTrash: true }), NOW)).action === 'none');
  const late = await G.onInterventionCompleted(db, FV, ivA, Object.assign({}, doneA, { doneDate: '2026-11-02' }), NOW);
  ok('6.5 Validation hors ligne synchronisée en retard (réalisation antérieure) : aucun recul de date', late.action === 'none' && (await get('pmp_equipments', 'eA')).lastDone === '2026-11-13', late);
  const fut = await G.onInterventionCompleted(db, FV, { equipmentId: 'eB', status: 'planifiee' }, { equipmentId: 'eB', status: 'terminee', doneDate: '2030-01-01' }, NOW);
  ok('6.6 Date de réalisation future : ramenée à aujourd\'hui (jamais projetée dans le futur)', fut.action === 'updated' && fut.lastDone === TODAY && fut.nextDue === '2027-01-13', fut);
  ok('6.7 Équipement absent ou identifiant invalide : rien', (await G.onInterventionCompleted(db, FV, ivA, Object.assign({}, doneA, { equipmentId: 'eAbsent' }), NOW)).action === 'none'
    && (await G.onInterventionCompleted(db, FV, ivA, Object.assign({}, doneA, { equipmentId: 'a/b' }), NOW)).action === 'none'
    && (await G.onInterventionCompleted(db, FV, ivA, Object.assign({}, doneA, { equipmentId: '' }), NOW)).action === 'none');

  console.log('\n--- 7. Délai de grâce et validation antidatée concurrente ---');
  // Validation d'un responsable (_markDone) ANTIDATÉE (réalisation il y a 40
  // jours, fréquence 7 j) : le planificateur s'exécute entre l'écriture de
  // l'intervention et celle du plan par le navigateur.
  await set('pmp_plans', 'pR', { equipmentId: 'e3', name: 'Plan antidaté', nextDue: '2026-10-01', frequency: 7, status: 'actif' });
  await set('pmp_interventions', 'iR', { planId: 'pR', equipmentId: 'e3', dueDate: '2026-10-01', status: 'terminee', doneDate: '2026-10-05', doneBy: 'Kevin', updatedAt: TS.fromMillis(NOW.getTime() - 60 * 1000) });
  const g1 = await G.runAutoGeneration(db, FV, NOW);
  ok('7.1 Réalisation de moins de 15 min : planificateur en attente (plan non avancé, rien créé)', (await get('pmp_plans', 'pR')).nextDue === '2026-10-01' && !g1.created.some(id => id.indexOf('pR') !== -1) && g1.errors.length === 0, g1);
  // Le navigateur du responsable termine sa validation : plan + intervention suivante.
  await db.collection('pmp_plans').doc('pR').update({ lastDone: '2026-10-05', nextDue: '2026-10-11' });
  await db.collection('pmp_interventions').add({ planId: 'pR', equipmentId: 'e3', dueDate: '2026-10-11', status: 'planifiee', source: 'auto' });
  const g2 = await G.runAutoGeneration(db, FV, new Date(NOW.getTime() + 20 * 60 * 1000));
  const pRints = (await all('pmp_interventions')).filter(x => x.planId === 'pR');
  ok('7.2 Après la grâce : AUCUN doublon pour l\'échéance suivante (une seule intervention au 11/10)', pRints.filter(x => x.dueDate === '2026-10-11').length === 1 && !g2.created.some(id => id.indexOf('pR') !== -1), pRints.map(x => x.id + ':' + x.dueDate));
  // Validation technicien récente (updatedAt serveur) : avancée APRÈS la grâce.
  await set('pmp_plans', 'pT', { equipmentId: 'e3', name: 'Plan technicien', nextDue: '2026-11-12', frequency: 30, status: 'actif' });
  await set('pmp_interventions', 'auto_pT_2026-11-12', { planId: 'pT', equipmentId: 'e3', dueDate: '2026-11-12', status: 'terminee', doneDate: '2026-11-14', doneBy: 'Jordan', updatedAt: TS.fromMillis(NOW.getTime() - 5 * 60 * 1000) });
  await G.runAutoGeneration(db, FV, NOW);
  const pT1 = await get('pmp_plans', 'pT');
  await G.runAutoGeneration(db, FV, new Date(NOW.getTime() + 20 * 60 * 1000));
  const pT2 = await get('pmp_plans', 'pT');
  ok('7.3 Validation technicien : plan avancé à l\'exécution suivant la grâce (14/11 + 30 j), jamais régénéré', pT1.nextDue === '2026-11-12' && pT2.nextDue === '2026-12-14' && (await all('pmp_interventions')).filter(x => x.planId === 'pT').length === 1, { pT1, pT2 });

  console.log('\n--- 8. Nouvelle tentative après erreur ---');
  await set('pmp_plans', 'pE1', { equipmentId: 'e3', name: 'Plan erreur', nextDue: '2026-11-13', status: 'actif' });
  await set('pmp_plans', 'pE2', { equipmentId: 'e3', name: 'Plan voisin', nextDue: '2026-11-13', status: 'actif' });
  let failOnce = true;
  const flaky = new Proxy(db, { get(t, k) {
    if (k === 'runTransaction') return async (fn) => t.runTransaction(async (tx) => {
      const pg = tx.get.bind(tx);
      const wrapped = new Proxy(tx, { get(tt, kk) { return kk === 'get' ? async (ref) => { if (failOnce && ref && ref.path === 'pmp_plans/pE1') { failOnce = false; throw new Error('erreur transitoire simulée'); } return pg(ref); } : (typeof tt[kk] === 'function' ? tt[kk].bind(tt) : tt[kk]); } });
      return fn(wrapped);
    });
    const v = t[k]; return typeof v === 'function' ? v.bind(t) : v;
  } });
  const e1 = await G.runAutoGeneration(flaky, FV, NOW);
  ok('8.1 Erreur sur un plan : signalée (le planificateur relancera), les autres plans traités', e1.errors.length === 1 && e1.errors[0].planId === 'pE1' && e1.created.includes('auto_pE2_2026-11-13') && !(await get('pmp_interventions', 'auto_pE1_2026-11-13')), e1);
  const e2 = await G.runAutoGeneration(db, FV, NOW);
  ok('8.2 Nouvelle tentative : le plan en erreur est traité, aucun doublon', e2.errors.length === 0 && e2.created.join() === 'auto_pE1_2026-11-13' && (await all('pmp_interventions')).filter(x => x.planId === 'pE2').length === 1, e2);

  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
