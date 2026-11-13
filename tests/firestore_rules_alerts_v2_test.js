// Tests des règles Firestore — CONFIGURATION DES ALERTES (moteur v2) et
// durcissement de l'ancienne collection alert_rules. Émulateur uniquement :
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/firestore_rules_alerts_v2_test.js"
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { serverTimestamp, arrayUnion } = require('firebase/firestore');

const RULES_PATH = path.join(__dirname, '..', 'firestore.rules');
let failures = 0, oks = 0;
function ok(label, cond) { if (!cond) { failures++; console.error('FAIL ' + label); } else { oks++; console.log('ok   ' + label); } }
async function check(label, fn) {
  try { await fn(); ok(label, true); }
  catch (e) { ok(label, false); console.error('   → ' + String(e.message).split('\n')[0]); }
}

(async () => {
  const testEnv = await initializeTestEnvironment({
    projectId: 'demo-maintix-rules',
    firestore: { rules: fs.readFileSync(RULES_PATH, 'utf8'), host: '127.0.0.1', port: 8090 },
  });
  const NOW_S = Math.floor(Date.now() / 1000);
  const pin = (uid, role, userId) => testEnv.authenticatedContext(uid, { firebase: { sign_in_provider: 'custom' }, auth_time: NOW_S, role, userId });
  const kevin = pin('pinuser_kevin', 'responsable', 'kevin');
  const jordan = pin('pinuser_jordan', 'technicien', 'jordan');
  const dorian = pin('pinuser_dorian', 'technicien', 'dorian');
  const forged = pin('pinuser_jordan', 'responsable', 'jordan');
  const demoted = pin('pinuser_ex', 'responsable', 'ex');
  const anon = testEnv.authenticatedContext('anon-uid', { firebase: { sign_in_provider: 'anonymous' } });
  const admin = testEnv.authenticatedContext('admin-uid', { email: 'admin@maintix.local', firebase: { sign_in_provider: 'password' }, mxAdmin: true });
  const unauth = testEnv.unauthenticatedContext();
  const seed = async (p, data) => testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc(p).set(data); });
  const read = async (p) => { let v; await testEnv.withSecurityRulesDisabled(async (c) => { const s = await c.firestore().doc(p).get(); v = s.exists ? s.data() : null; }); return v; };
  await testEnv.clearFirestore();
  await seed('users/kevin', { name: 'Kevin', role: 'responsable', rank: 'responsable' });
  for (const u of ['jordan', 'dorian', 'ex']) await seed('users/' + u, { name: u, role: 'technicien', rank: 'utilisateur' });
  for (const u of ['kevin', 'jordan', 'dorian', 'ex']) await seed('users_private/' + u, { devices: { ['pinuser_' + u]: 1 } });

  const rule = (over) => Object.assign({ name: 'Checklist matin', type: 'checklist_progress', controlTime: '10:00', days: ['lundi', 'mardi'], level: 'warning', active: true,
    slotKeys: ['legacy:matin'], threshold: 30, tasks: [], readings: [], missionScope: 'today', targetMode: 'on_duty', targetUserIds: [], notifyTech: true, notifyResp: false,
    notifyUserIds: [], message: '', createdAt: serverTimestamp(), createdBy: 'Kevin', updatedAt: serverTimestamp(), updatedBy: 'Kevin' }, over || {});
  const R = (ctx, id) => ctx.firestore().collection('alert_rules_v2').doc(id || 'r1');

  console.log('\n--- 1. Règles v2 : droits ---');
  await check('1.1 Responsable : créer une règle', () => assertSucceeds(R(kevin).set(rule())));
  await check('1.2 Administrateur : créer une règle', () => assertSucceeds(R(admin, 'r2').set(rule({ createdBy: 'admin', updatedBy: 'admin' }))));
  for (const [n, c] of [['technicien', jordan], ['claim falsifié', forged], ['responsable rétrogradé', demoted], ['anonyme', anon], ['sans session', unauth]]) {
    await check('1.3 ' + n + ' : création refusée', () => assertFails(R(c, 'rx').set(rule())));
  }
  await check('1.4 Technicien : modification refusée', () => assertFails(R(jordan).update({ threshold: 10, updatedAt: serverTimestamp(), updatedBy: 'x' })));
  await check('1.5 Technicien : suppression refusée', () => assertFails(R(jordan).delete()));
  await check('1.6 Technicien : lecture des règles refusée', () => assertFails(R(jordan).get()));
  await check('1.7 Responsable : modifier le seuil', () => assertSucceeds(R(kevin).update({ threshold: 40, updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));
  await check('1.8 Responsable : désactiver', () => assertSucceeds(R(kevin).update({ active: false, updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));
  await check('1.9 createdAt / createdBy non modifiables', () => assertFails(R(kevin).update({ createdBy: 'Autre', updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));
  await check('1.10 Responsable : supprimer une règle', () => assertSucceeds(R(kevin, 'r2').delete()));

  console.log('\n--- 2. Règles v2 : schéma ---');
  for (const [n, o] of [['seuil 0', { threshold: 0 }], ['seuil 101', { threshold: 101 }], ['seuil décimal', { threshold: 30.5 }], ['heure 25:00', { controlTime: '25:00' }],
                        ['heure 9h', { controlTime: '9h' }], ['aucun jour', { days: [] }], ['jour inconnu', { days: ['lundi', 'funday'] }], ['type inconnu', { type: 'hack' }],
                        ['niveau inconnu', { level: 'max' }], ['nom vide', { name: '' }], ['nom trop long', { name: 'x'.repeat(81) }], ['champ inconnu', { evil: 1 }],
                        ['horodatage client', { updatedAt: new Date('2020-01-01') }], ['active texte', { active: 'oui' }], ['31 tâches', { type: 'task_missing', threshold: null, tasks: Array(31).fill({ text: 'a' }) }]]) {
    await check('2.1 Refusé : ' + n, () => assertFails(R(kevin, 'rs').set(rule(o))));
  }
  await check('2.2 Accepté : analyse (tâches), seuil null', () => assertSucceeds(R(kevin, 'r3').set(rule({ type: 'task_missing', threshold: null, tasks: [{ id: 't1', text: 'Analyse cuisine' }] }))));
  await check('2.3 Accepté : relevés, techniciens désignés', () => assertSucceeds(R(kevin, 'r4').set(rule({ type: 'reading_missing', threshold: null, readings: [{ kind: 'cso', id: 'm1', label: 'Eau' }], targetMode: 'users', targetUserIds: ['jordan'] }))));

  console.log('\n--- 3. Audit (ajout seul) ---');
  const A = (ctx, id) => ctx.firestore().collection('alert_rules_audit').doc(id || 'a1');
  const audit = (o) => Object.assign({ ruleId: 'r1', ruleName: 'Checklist matin', action: 'update', changes: { threshold: [30, 40] }, at: serverTimestamp(), byName: 'Kevin', byUserId: 'kevin' }, o || {});
  await check('3.1 Responsable : écrire une entrée d\'audit', () => assertSucceeds(A(kevin).set(audit())));
  await check('3.2 Auteur usurpé : refusé', () => assertFails(A(kevin, 'a2').set(audit({ byUserId: 'jordan' }))));
  await check('3.3 Technicien : refusé', () => assertFails(A(jordan, 'a3').set(audit({ byUserId: 'jordan' }))));
  await check('3.4 Modifier une entrée : refusé', () => assertFails(A(kevin).update({ action: 'create' })));
  await check('3.5 Supprimer une entrée (admin) : refusé', () => assertFails(A(admin).delete()));

  console.log('\n--- 4. Alertes : lecture et états ---');
  await seed('supervision_alerts/al1', { ruleId: 'r1', ruleName: 'Checklist matin', dateStr: '2026-11-12', targetUserIds: ['jordan'], targetUserNames: ['Jordan'], status: 'nouvelle',
    events: [{ status: 'nouvelle', by: 'Maintix', atMs: 1, note: '' }], message: 'm' });
  await seed('supervision_alerts/al2', { ruleId: 'r1', ruleName: 'x', dateStr: '2026-11-12', targetUserIds: ['dorian'], targetUserNames: ['Dorian'], status: 'nouvelle',
    events: [{ status: 'nouvelle', by: 'Maintix', atMs: 1, note: '' }], message: 'm' });
  const S = (ctx, id) => ctx.firestore().collection('supervision_alerts').doc(id || 'al1');
  const st = (status, by, ev, extra) => Object.assign({ status, updatedAt: serverTimestamp(), updatedBy: by, events: arrayUnion(Object.assign({ status, by, atMs: Date.now(), note: '' }, ev || {})) }, extra || {});
  await check('4.1 Technicien visé : lecture autorisée', () => assertSucceeds(S(jordan).get()));
  await check('4.2 Autre technicien : lecture refusée', () => assertFails(S(dorian).get()));
  await check('4.3 Requête « mes alertes » (array-contains) : autorisée', () => assertSucceeds(jordan.firestore().collection('supervision_alerts').where('targetUserIds', 'array-contains', 'jordan').get()));
  await check('4.4 Requête de toutes les alertes par un technicien : refusée', () => assertFails(jordan.firestore().collection('supervision_alerts').get()));
  await check('4.5 Responsable : lecture de toutes les alertes', () => assertSucceeds(kevin.firestore().collection('supervision_alerts').where('dateStr', '==', '2026-11-12').get()));
  await check('4.6 Sans session : lecture refusée', () => assertFails(S(unauth).get()));
  await check('4.7 Technicien : création d\'alerte refusée', () => assertFails(S(jordan, 'al9').set({ targetUserIds: ['jordan'], status: 'nouvelle', events: [] })));
  await check('4.8 Responsable : création d\'alerte refusée (serveur uniquement)', () => assertFails(S(kevin, 'al9').set({ targetUserIds: [], status: 'nouvelle', events: [] })));
  await check('4.9 Technicien visé : « vue »', () => assertSucceeds(S(jordan).update(st('vue', 'Jordan', null, { seenAt: serverTimestamp() }))));
  await check('4.10 Technicien visé : « en cours »', () => assertSucceeds(S(jordan).update(st('en_cours', 'Jordan'))));
  await check('4.11 Technicien visé : « ignorée » refusé', () => assertFails(S(jordan).update(st('ignoree', 'Jordan', null, { ignoredAt: serverTimestamp(), ignoredBy: 'Jordan' }))));
  await check('4.12 Autre technicien : changer l\'état refusé', () => assertFails(S(dorian).update(st('resolue', 'Dorian', null, { resolvedAt: serverTimestamp(), resolvedBy: 'Dorian' }))));
  await check('4.13 Modifier le message / la cible : refusé', () => assertFails(S(jordan).update(Object.assign(st('vue', 'Jordan'), { targetUserIds: ['jordan', 'dorian'] }))));
  await check('4.14 Réécrire l\'historique (remplacer events) : refusé', () => assertFails(S(jordan).update({ status: 'vue', updatedAt: serverTimestamp(), updatedBy: 'Jordan', events: [{ status: 'vue', by: 'Jordan', atMs: 1, note: '' }] })));
  await check('4.15 Dernier événement incohérent avec l\'état : refusé', () => assertFails(S(jordan).update({ status: 'resolue', resolvedAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: 'Jordan', events: arrayUnion({ status: 'vue', by: 'Jordan', atMs: 2, note: '' }) })));
  await check('4.16 Technicien visé : « résolue » avec note', () => assertSucceeds(S(jordan).update(st('resolue', 'Jordan', { note: 'Fait' }, { resolvedAt: serverTimestamp(), resolvedBy: 'Jordan', resolutionNote: 'Fait' }))));
  await check('4.17 Responsable : « ignorée »', () => assertSucceeds(S(kevin, 'al2').update(st('ignoree', 'Kevin', null, { ignoredAt: serverTimestamp(), ignoredBy: 'Kevin' }))));
  await check('4.18 Technicien visé : rouvrir une alerte ignorée : refusé', () => assertFails(S(dorian, 'al2').update(st('en_cours', 'Dorian'))));
  await check('4.19 Supprimer une alerte (admin) : refusé', () => assertFails(S(admin).delete()));
  ok('4.20 Historique conservé : 4 entrées sur al1', (await read('supervision_alerts/al1')).events.length === 4);

  console.log('\n--- 5. Bascule du moteur et marqueurs ---');
  const CFG = (ctx) => ctx.firestore().collection('config').doc('alerts_v2');
  await check('5.1 Responsable : activer le moteur', () => assertSucceeds(CFG(kevin).set({ enabled: true, updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));
  await check('5.2 Technicien : refusé', () => assertFails(CFG(jordan).set({ enabled: false, updatedAt: serverTimestamp(), updatedBy: 'x' })));
  await check('5.3 Champ inconnu : refusé', () => assertFails(CFG(kevin).set({ enabled: false, updatedAt: serverTimestamp(), updatedBy: 'Kevin', x: 1 })));
  await check('5.4 Administrateur : schéma appliqué malgré le bloc config générique', () => assertFails(CFG(admin).set({ enabled: 'oui', updatedAt: serverTimestamp(), updatedBy: 'a' })));
  await check('5.5 Lecture publique (état du moteur)', () => assertSucceeds(CFG(unauth).get()));
  await check('5.6 Marqueurs : écriture navigateur refusée', () => assertFails(kevin.firestore().collection('alert_rule_runs').doc('x').set({ a: 1 })));
  await check('5.7 Marqueurs : lecture responsable', () => assertSucceeds(kevin.firestore().collection('alert_rule_runs').doc('x').get()));

  console.log('\n--- 6. Ancienne collection alert_rules (correctif) ---');
  const L = (ctx, id) => ctx.firestore().collection('alert_rules').doc(id || 'old1');
  await check('6.1 Responsable : créer / modifier (comme avant)', () => assertSucceeds(L(kevin).set({ name: 'Ancienne', active: true })));
  await check('6.2 Technicien : modification refusée (désormais)', () => assertFails(L(jordan).update({ active: false })));
  await check('6.3 Anonyme : création refusée', () => assertFails(L(anon, 'old2').set({ name: 'x' })));
  await check('6.4 Lecture inchangée (ancien moteur des navigateurs)', () => assertSucceeds(L(unauth).get()));
  await check('6.5 Suppression toujours interdite', () => assertFails(L(kevin).delete()));
  // Sécurisation phase A : triggered_alerts n'est plus ouvert (session
  // applicative + schéma) — détail : firestore_rules_alerts_notifications_users_test.js.
  await check('6.6 triggered_alerts : écriture arbitraire sans session refusée (phase A)', () => assertFails(unauth.firestore().collection('triggered_alerts').doc('t1').set({ a: 1 })));

  console.log('\n--- 7. Non-régression config ---');
  await check('7.1 Administrateur : config/hotel_config toujours modifiable', () => assertSucceeds(admin.firestore().collection('config').doc('hotel_config').set({ lat: 1 }, { merge: true })));
  await check('7.2 Responsable : config/interventions_display (inchangé)', () => assertSucceeds(kevin.firestore().collection('config').doc('interventions_display').set({ hideCompletedAfterHours: 6, updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));

  await testEnv.cleanup();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
