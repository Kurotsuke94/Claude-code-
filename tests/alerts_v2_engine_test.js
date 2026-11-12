// Moteur d'alertes v2 (functions/alerts-v2.js) exécuté contre l'ÉMULATEUR
// Firestore (jamais la production), avec l'Admin SDK du dossier functions :
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/alerts_v2_engine_test.js"
// Couvre : moteur désactivé = aucune écriture ; déclenchement à l'heure de
// contrôle (heure de Paris) ; une seule évaluation par jour ; aucun doublon
// (exécutions répétées ou simultanées) ; élément terminé avant le contrôle ;
// repos/congés du planning et absences validées ; créneau non commencé ;
// règle manquée (> 60 min de retard) ; résolution automatique ;
// notifications Maintix ; ancien système de checklist (config/checks) ;
// simulation sans aucune écriture.
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8090';
const path = require('path');
const admin = require(path.join(__dirname, '..', 'functions', 'node_modules', 'firebase-admin'));
const engine = require(path.join(__dirname, '..', 'functions', 'alerts-v2.js'));
const Core = require(path.join(__dirname, '..', 'functions', 'alert-rules-core.js'));

let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }

admin.initializeApp({ projectId: 'demo-maintix-rules' });
const db = admin.firestore();

// Jeudi 12/11/2026 — Paris = UTC+1 en novembre.
const at = (hhmm) => new Date('2026-11-12T' + hhmm + ':00+01:00');
const DATE = '2026-11-12';
const WK = Core.weekKeyOf(DATE);
const ALL_DAYS = Core.DAY_IDS.slice();

async function clear() {
  const cols = ['users', 'planning_entries', 'absences', 'week_slots', 'missions', 'cso_readings', 'heating_readings', 'alert_rules_v2',
    'supervision_alerts', 'alert_rule_runs', 'notifications', 'config', 'tasks', 'daily_claims', 'fcmTokens'];
  for (const c of cols) {
    const s = await db.collection(c).get();
    const b = db.batch(); s.docs.forEach(d => b.delete(d.ref)); if (s.size) await b.commit();
  }
}
const count = async (c) => (await db.collection(c).get()).size;
const rule = (id, over) => db.collection('alert_rules_v2').doc(id).set(Object.assign({
  name: id, type: 'checklist_progress', controlTime: '10:00', days: ALL_DAYS, level: 'warning', active: true,
  slotKeys: [], threshold: 30, notifyTech: true, notifyResp: false, notifyUserIds: [],
}, over));
const tasks = (n, done, extra) => Array.from({ length: n }, (_, i) => ({ id: 't' + i, text: (extra && extra[i]) || ('Tâche ' + i), done: i < done }));

(async () => {
  await clear();
  ok('0.1 Clé de semaine identique à helpers.js:checkWeekOf (2026-11-12 → 2026_W46)', WK === '2026_W46', WK);
  const p = Core.parisParts(at('10:05'));
  ok('0.2 Heure de Paris : jeudi 10:05', p.dayId === 'jeudi' && p.hhmm === '10:05' && p.dateStr === DATE, p);
  const pSummer = Core.parisParts(new Date('2026-07-01T08:00:00Z'));
  ok('0.3 Heure d\'été : 08:00 UTC = 10:00 à Paris', pSummer.hhmm === '10:00', pSummer);
  const pNight = Core.parisParts(new Date('2026-11-12T23:30:00Z'));
  ok('0.4 23:30 UTC = vendredi 00:30 à Paris (pas de décalage de date)', pNight.dateStr === '2026-11-13' && pNight.dayId === 'vendredi', pNight);

  // ── Données ──
  const users = {
    kevin: { name: 'Kevin', role: 'responsable', rank: 'responsable' },
    jordan: { name: 'Jordan', role: 'technicien' }, dorian: { name: 'Dorian', role: 'technicien' },
    alban: { name: 'Alban', role: 'technicien' }, sophie: { name: 'Sophie', role: 'technicien' },
  };
  for (const [id, u] of Object.entries(users)) await db.collection('users').doc(id).set(u);
  await db.collection('planning_entries').doc('jordan_' + DATE).set({ userId: 'jordan', date: DATE, ym: '2026-11', shiftCode: '1' });
  await db.collection('planning_entries').doc('dorian_' + DATE).set({ userId: 'dorian', date: DATE, ym: '2026-11', shiftCode: '4' });
  await db.collection('planning_entries').doc('alban_' + DATE).set({ userId: 'alban', date: DATE, ym: '2026-11', shiftCode: 'CP' });
  await db.collection('planning_entries').doc('sophie_' + DATE).set({ userId: 'sophie', date: DATE, ym: '2026-11', shiftCode: '2' });
  await db.collection('absences').doc('a1').set({ userId: 'sophie', userName: 'Sophie', type: 'maladie', from: '2026-11-10', to: '2026-11-13', validated: true });
  await db.collection('absences').doc('a2').set({ userId: 'dorian', userName: 'Dorian', type: 'cp', from: '2026-11-12', to: '2026-11-12', validated: false });
  await db.collection('week_slots').doc(WK).set({ weekKey: WK, days: { jeudi: [
    { id: 'i1', templateId: 'tplMatin', name: 'Matin', start: '08:00', end: '16:33', userId: 'jordan', userName: 'Jordan', tasks: tasks(5, 1, ['Contrôle sécurité', 'Analyse cuisine']) },
    { id: 'i2', templateId: 'tplSoir', name: 'Soir', start: '13:00', end: '21:33', userId: 'dorian', userName: 'Dorian', tasks: tasks(4, 0) },
    { id: 'i3', templateId: 'tplJour', name: 'Journée', start: '09:00', end: '17:33', userId: 'alban', userName: 'Alban', tasks: tasks(3, 0) },
    { id: 'i4', templateId: 'tplAstr', name: 'Astreinte', start: '07:00', end: '12:00', userId: null, userName: '', tasks: tasks(2, 0) },
  ] } });
  await db.collection('missions').doc('mis1').set({ title: 'Fuite chambre 12', assignedTo: 'Jordan', done: false, dueDate: DATE });
  await db.collection('missions').doc('mis2').set({ title: 'Ampoule hall', assignedTo: 'Jordan', done: true, dueDate: DATE });
  await db.collection('missions').doc('mis3').set({ title: 'Peinture', assignedTo: 'Jordan', done: false, dueDate: '2026-11-11' });
  await db.collection('missions').doc('mis4').set({ title: 'Filtre CTA', assignedTo: 'Sophie', done: false, dueDate: DATE });
  await db.collection('missions').doc('mis5').set({ title: 'Corbeille', assignedTo: 'Jordan', done: false, dueDate: DATE, inTrash: true });
  await db.collection('cso_readings').doc('r1').set({ meterId: 'm1', date: DATE, index: 10 });
  await db.collection('heating_readings').doc('h1').set({ circuitId: 'c2', recordedAt: '2026-11-12T07:30:00.000Z' });
  await db.collection('heating_readings').doc('h2').set({ circuitId: 'c1', recordedAt: '2026-11-11T22:30:00.000Z' }); // 11/11 23:30 Paris : la veille
  await db.collection('fcmTokens').doc('tok1').set({ token: 'fake-token', userName: 'Jordan' });

  await rule('R1_matin30', { slotKeys: ['tpl:tplMatin'], threshold: 30 });                          // 20 % < 30 % → alerte Jordan
  await rule('R2_matin10', { slotKeys: ['tpl:tplMatin'], threshold: 10 });                          // 20 % ≥ 10 % → rien
  await rule('R3_nonCommencee', { type: 'checklist_not_started', threshold: null });               // i1 commencé, i2 13:00, i3 CP, i4 sans titulaire
  await rule('R4_analyse', { type: 'task_missing', threshold: null, tasks: [{ text: 'Analyse cuisine' }, { text: 'Contrôle sécurité' }, { text: 'Inexistante' }] });
  await rule('R5_releves', { type: 'reading_missing', threshold: null, readings: [{ kind: 'cso', id: 'm1', label: 'Eau' }, { kind: 'circuit', id: 'c1', label: 'CTA 1' }, { kind: 'circuit', id: 'c2', label: 'CTA 2' }], notifyResp: true });
  await rule('R6_missions', { type: 'mission_late', threshold: null, missionScope: 'today' });
  await rule('R7_11h', { controlTime: '11:00' });
  await rule('R8_retard', { controlTime: '08:30' });
  await rule('R9_weekend', { days: ['samedi', 'dimanche'] });
  await rule('R10_inactive', { active: false });
  await rule('R11_invalide', { threshold: 500 });

  console.log('\n--- 1. Moteur désactivé (avant bascule) ---');
  let r = await engine.tick(db, at('10:05'));
  ok('1.1 Désactivé par défaut : aucune évaluation', r.enabled === false);
  ok('1.2 Aucune alerte, aucun marqueur', (await count('supervision_alerts')) === 0 && (await count('alert_rule_runs')) === 0);
  await db.collection('config').doc('alerts_v2').set({ enabled: false });
  r = await engine.tick(db, at('10:05'));
  ok('1.3 enabled:false explicite : aucune évaluation', r.enabled === false && (await count('supervision_alerts')) === 0);

  console.log('\n--- 2. Simulation (aucune écriture, aucune notification) ---');
  const before = { a: await count('supervision_alerts'), n: await count('notifications'), r: await count('alert_rule_runs') };
  const sim = await engine.simulate(db, { id: 'R1_matin30', name: 'Checklist matin', type: 'checklist_progress', controlTime: '10:00', days: ALL_DAYS, slotKeys: ['tpl:tplMatin'], threshold: 30, notifyTech: true, notifyResp: true }, at('10:05'));
  ok('2.1 Simulation : 1 alerte prévue pour Jordan (20 % < 30 %)', sim.ok && sim.alerts.length === 1 && sim.alerts[0].targetUserNames[0] === 'Jordan' && /20 %/.test(sim.alerts[0].message), sim);
  ok('2.2 Simulation : destinataires = Jordan + responsables', sim.alerts[0].recipients.indexOf('Kevin') >= 0 && sim.alerts[0].recipients.indexOf('Jordan') >= 0);
  ok('2.3 Simulation : moteur signalé comme désactivé', sim.engineEnabled === false);
  const after = { a: await count('supervision_alerts'), n: await count('notifications'), r: await count('alert_rule_runs') };
  ok('2.4 Simulation : AUCUNE écriture (alertes, notifications, marqueurs)', JSON.stringify(before) === JSON.stringify(after), after);
  const simBad = await engine.simulate(db, { name: '', type: 'x' }, at('10:05'));
  ok('2.5 Simulation d\'une règle invalide : erreurs explicites', simBad.ok === false && simBad.errors.length >= 2);

  console.log('\n--- 3. Bascule validée : contrôle de 10:05 ---');
  await db.collection('config').doc('alerts_v2').set({ enabled: true });
  r = await engine.tick(db, at('09:55'));
  ok('3.0 09:55 : aucune règle à l\'heure (contrôle 10:00)', r.evaluated.length === 0 && (await count('supervision_alerts')) === 0);
  r = await engine.tick(db, at('10:05'));
  const alerts = (await db.collection('supervision_alerts').get()).docs.map(d => Object.assign({ id: d.id }, d.data()));
  const by = (ruleId) => alerts.filter(a => a.ruleId === ruleId);
  ok('3.1 R1 : une alerte checklist pour Jordan, valeur 20 %', by('R1_matin30').length === 1 && by('R1_matin30')[0].targetUserIds[0] === 'jordan' && by('R1_matin30')[0].value === 20, by('R1_matin30'));
  ok('3.2 R1 : état « nouvelle », trace de création', by('R1_matin30')[0].status === 'nouvelle' && by('R1_matin30')[0].events.length === 1);
  ok('3.3 R2 : seuil 10 % atteint → aucune alerte', by('R2_matin10').length === 0);
  ok('3.4 R3 : aucune alerte (commencé / créneau 13:00 / congé CP / sans titulaire)', by('R3_nonCommencee').length === 0, by('R3_nonCommencee'));
  const run3 = (await db.collection('alert_rule_runs').doc(Core.runDocId('R3_nonCommencee', DATE)).get()).data();
  const reasons = (run3.skipped || []).map(s => s.reason).join(' | ');
  ok('3.5 R3 : motifs d\'exclusion tracés (planning CP, 13:00, sans titulaire)', /CP/.test(reasons) && /13:00/.test(reasons) && /sans titulaire/.test(reasons), reasons);
  ok('3.6 R4 : « Analyse cuisine » non faite → alerte ; « Contrôle sécurité » faite → rien', by('R4_analyse').length === 1 && /Analyse cuisine/.test(by('R4_analyse')[0].message), by('R4_analyse'));
  ok('3.7 R5 : relevé CTA 1 manquant (relevé de la veille ignoré), eau et CTA 2 saisis', by('R5_releves').length === 1 && by('R5_releves')[0].subjectKey === 'circuit_c1', by('R5_releves'));
  const t5 = (by('R5_releves')[0] || {}).targetUserIds || [];
  ok('3.8 R5 : techniciens en poste = Jordan + Dorian (absence non validée ignorée), sans Alban (CP), Sophie (absence validée), Kevin (responsable)',
    t5.length === 2 && t5.indexOf('jordan') >= 0 && t5.indexOf('dorian') >= 0, t5);
  ok('3.9 R6 : mission du jour non terminée (Jordan) → 1 alerte ; terminée / veille / corbeille / technicien absent → aucune', by('R6_missions').length === 1 && by('R6_missions')[0].subjectKey === 'mis_mis1', by('R6_missions'));
  ok('3.10 R7 (11:00) pas encore évaluée ; R9 (week-end) et R10 (inactive) ignorées', by('R7_11h').length === 0 && by('R9_weekend').length === 0 && by('R10_inactive').length === 0);
  const run8 = await db.collection('alert_rule_runs').doc(Core.runDocId('R8_retard', DATE)).get();
  ok('3.11 R8 (08:30, > 60 min de retard) : marquée « manquée », aucune alerte tardive', run8.exists && run8.data().status === 'missed' && by('R8_retard').length === 0);
  ok('3.12 R11 (seuil 500 %) : règle invalide ignorée', by('R11_invalide').length === 0 && !(await db.collection('alert_rule_runs').doc(Core.runDocId('R11_invalide', DATE)).get()).exists);
  ok('3.13 Total : 4 alertes créées', r.created === 4 && alerts.length === 4, r);
  const notifs = (await db.collection('notifications').get()).docs.map(d => d.data());
  ok('3.14 Notifications Maintix : Jordan reçoit ses alertes (type alert, nom comme identifiant)', notifs.filter(n => n.userId === 'Jordan' && n.type === 'alert').length === 4, notifs.length);
  ok('3.15 R5 (responsables destinataires) : Kevin notifié', notifs.some(n => n.userId === 'Kevin' && /CTA 1/.test(n.description)));
  ok('3.16 Aucune notification pour Alban / Sophie (indisponibles)', !notifs.some(n => n.userId === 'Alban' || n.userId === 'Sophie'));

  console.log('\n--- 4. Pas de doublon ---');
  r = await engine.tick(db, at('10:10'));
  ok('4.1 Vérification suivante (10:10) : aucune nouvelle alerte', r.created === 0 && (await count('supervision_alerts')) === 4, r);
  const nCount = await count('notifications');
  await db.collection('alert_rule_runs').doc(Core.runDocId('R1_matin30', DATE)).delete();     // marqueur perdu
  r = await engine.tick(db, at('10:15'));
  ok('4.2 Marqueur perdu puis réévaluation : alerte existante détectée, aucun doublon', r.duplicates === 1 && (await count('supervision_alerts')) === 4, r);
  ok('4.3 Aucune notification renvoyée', (await count('notifications')) === nCount);
  await rule('R12_concurrence', { controlTime: '10:20', slotKeys: ['tpl:tplMatin'], threshold: 50 });
  const [a1, a2, a3] = await Promise.all([engine.tick(db, at('10:21')), engine.tick(db, at('10:21')), engine.tick(db, at('10:22'))]);
  ok('4.4 Trois exécutions simultanées : une seule alerte R12', (await db.collection('supervision_alerts').where('ruleId', '==', 'R12_concurrence').get()).size === 1 && (a1.created + a2.created + a3.created) === 1, [a1.created, a2.created, a3.created]);

  console.log('\n--- 5. Résolution automatique ---');
  const r4id = by('R4_analyse')[0].id;
  await db.collection('supervision_alerts').doc(by('R1_matin30')[0].id).update({ status: 'ignoree', events: admin.firestore.FieldValue.arrayUnion({ status: 'ignoree', by: 'Kevin', atMs: 1, note: '' }) });
  const ws = (await db.collection('week_slots').doc(WK).get()).data();
  ws.days.jeudi[0].tasks.forEach(t => { t.done = true; });   // tout le matin fait (dont Analyse cuisine)
  await db.collection('week_slots').doc(WK).set(ws);
  await db.collection('missions').doc('mis1').update({ done: true });
  r = await engine.tick(db, at('10:30'));
  const a4 = (await db.collection('supervision_alerts').doc(r4id).get()).data();
  ok('5.1 Analyse faite après le contrôle → alerte résolue automatiquement', a4.status === 'resolue' && a4.resolvedBy === 'Automatique' && a4.events.length === 2, a4.status);
  const a6 = (await db.collection('supervision_alerts').doc(by('R6_missions')[0].id).get()).data();
  ok('5.2 Mission terminée après le contrôle → résolue automatiquement', a6.status === 'resolue');
  const a1d = (await db.collection('supervision_alerts').doc(by('R1_matin30')[0].id).get()).data();
  ok('5.3 Alerte « ignorée » par le responsable : jamais modifiée par le moteur', a1d.status === 'ignoree');
  const a5 = (await db.collection('supervision_alerts').doc(by('R5_releves')[0].id).get()).data();
  ok('5.4 Relevé toujours manquant : alerte toujours ouverte', a5.status === 'nouvelle');

  console.log('\n--- 6. Élément terminé AVANT le contrôle ---');
  await rule('R13_avant', { type: 'task_missing', threshold: null, controlTime: '10:40', tasks: [{ text: 'Analyse cuisine' }] });
  r = await engine.tick(db, at('10:41'));
  ok('6.1 Analyse déjà faite à l\'heure de contrôle : aucune alerte', (await db.collection('supervision_alerts').where('ruleId', '==', 'R13_avant').get()).size === 0);

  console.log('\n--- 7. Ancien système de checklist (config/checks) ---');
  await db.collection('week_slots').doc(WK).delete();
  await db.collection('tasks').doc('jeudi_matin').set({ items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }] });
  await db.collection('config').doc('assignments').set({ jeudi_matin: 'Dorian' });
  await db.collection('daily_claims').doc(DATE).set({ matin: { name: 'Jordan' } });   // revendication du jour prioritaire
  await db.collection('config').doc('checks').set({ ['jordan_' + WK + '_' + DATE + '_matin_a']: true, ['dorian_' + WK + '_' + DATE + '_matin_b']: true });
  const simL = await engine.simulate(db, { name: 'Legacy', type: 'checklist_progress', controlTime: '10:00', days: ALL_DAYS, slotKeys: ['legacy:matin'], threshold: 50, notifyTech: true }, at('10:50'));
  ok('7.1 Programmation legacy lue (source legacy)', simL.scheduleSource === 'legacy', simL.scheduleSource);
  ok('7.2 Titulaire = revendication du jour (Jordan) ; seules SES coches comptent (25 %)', simL.alerts.length === 1 && simL.alerts[0].targetUserNames[0] === 'Jordan' && /25 %/.test(simL.alerts[0].message), simL.alerts);
  const simL2 = await engine.simulate(db, { name: 'Legacy', type: 'checklist_progress', controlTime: '10:00', days: ALL_DAYS, slotKeys: ['legacy:matin'], threshold: 20, notifyTech: true }, at('10:50'));
  ok('7.3 Seuil 20 % : conforme, aucune alerte', simL2.alerts.length === 0 && simL2.okCount === 1);

  console.log('\n--- 8. Jours suivants ---');
  r = await engine.tick(db, new Date('2026-11-13T10:05:00+01:00'));
  ok('8.1 Lendemain : nouvelles évaluations (nouveau jour), marqueurs du 13/11', (await db.collection('alert_rule_runs').where('dateStr', '==', '2026-11-13').get()).size > 0);

  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
