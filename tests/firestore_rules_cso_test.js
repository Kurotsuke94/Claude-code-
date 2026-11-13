// Tests des règles Firestore — PHASE D2-A : module CSO (consommations).
// ÉMULATEUR uniquement, sur le VRAI firestore.rules (ou MX_RULES_PATH pour les
// tests de mutation) :
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/firestore_rules_cso_test.js"
// Droits validés :
//   • technicien : consultation ; CRÉATION d'un relevé (schéma strict, auteur =
//     sa fiche, heure serveur) ; compteur relevé : lastIndex / lastReadAt
//     seulement ; journal d'activité en ajout seul. Jamais : modifier ou
//     supprimer un relevé, un compteur, les clients, alertes, graphiques,
//     configuration ;
//   • responsable / administrateur : gestion complète ;
//   • sans session PIN : aucun accès.
// Données FICTIVES uniquement.
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { serverTimestamp, Timestamp } = require('firebase/firestore');

const RULES_PATH = process.env.MX_RULES_PATH || path.join(__dirname, '..', 'firestore.rules');
let failures = 0, oks = 0;
function ok(label, cond) { if (!cond) { failures++; console.error('FAIL ' + label); } else { oks++; console.log('ok   ' + label); } }
async function check(label, fn) {
  try { await fn(); ok(label, true); }
  catch (e) { ok(label, false); console.error('   → ' + String(e.message).split('\n')[0]); }
}

(async () => {
  const SRC = fs.readFileSync(RULES_PATH, 'utf8');
  console.log('\n--- 0. Garde-fou statique : aucune écriture ouverte sur cso_* ---');
  for (const c of ['cso_meters', 'cso_readings', 'cso_clients', 'cso_energy_alerts', 'cso_activity_log', 'cso_perf_config', 'cso_charts']) {
    const m = new RegExp('match /' + c + '/\\{[^}]+\\} \\{([\\s\\S]*?)\\n    \\}').exec(SRC);
    const body = m ? m[1].replace(/\/\/.*$/gm, '') : '';
    ok('0.1 ' + c + ' : bloc présent, aucune autorisation « if true » / session seule',
      !!m && !/:\s*if\s+(true|isAuthenticated\(\))\s*;/.test(body) && !/allow\s+[a-z, ]*(create|update|delete|write)[a-z, ]*:\s*if\s+isAppUser\(\)\s*;/.test(body));
  }

  const testEnv = await initializeTestEnvironment({ projectId: 'demo-maintix-rules', firestore: { rules: SRC, host: '127.0.0.1', port: 8090 } });
  const NOW_S = Math.floor(Date.now() / 1000);
  const pin = (uid, role, userId) => testEnv.authenticatedContext(uid, { firebase: { sign_in_provider: 'custom' }, auth_time: NOW_S, role, userId });
  const kevin = pin('pinuser_kevin', 'responsable', 'kevin');
  const jordan = pin('pinuser_jordan', 'technicien', 'jordan');
  const demoted = pin('pinuser_ex', 'responsable', 'ex');
  const forged = pin('pinuser_jordan', 'responsable', 'jordan');
  const revoked = pin('pinuser_rev', 'technicien', 'rev');
  const anon = testEnv.authenticatedContext('anon-uid', { firebase: { sign_in_provider: 'anonymous' } });
  const admin = testEnv.authenticatedContext('admin-uid', { email: 'admin@maintix.local', firebase: { sign_in_provider: 'password' }, mxAdmin: true });
  const unauth = testEnv.unauthenticatedContext();
  const seed = async (p, data) => testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc(p).set(data); });
  const read = async (p) => { let v; await testEnv.withSecurityRulesDisabled(async (c) => { const s = await c.firestore().doc(p).get(); v = s.exists ? s.data() : null; }); return v; };
  await testEnv.clearFirestore();
  for (const [id, data] of [['kevin', { name: 'Kevin', role: 'responsable', rank: 'responsable' }], ['jordan', { name: 'Jordan', role: 'technicien', rank: 'utilisateur' }],
                            ['ex', { name: 'Ex', role: 'technicien', rank: 'utilisateur' }], ['rev', { name: 'Rev', role: 'technicien', rank: 'utilisateur' }]]) {
    await seed('users/' + id, data);
  }
  for (const u of ['kevin', 'jordan', 'ex']) await seed('users_private/' + u, { devices: { ['pinuser_' + u]: 1 } });
  await seed('users_private/rev', { devices: { pinuser_rev: 1 }, sessionsValidAfter: NOW_S + 100 });
  await seed('cso_meters/m1', { name: 'Eau froide', type: 'eau_froide', unit: 'm³', lastIndex: 100, alertEnabled: true });
  await seed('cso_readings/r1', { meterId: 'm1', meterName: 'Eau froide', meterType: 'eau_froide', index: 100, consumption: null, technicienName: 'Kevin', date: '2026-11-10', createdAt: Timestamp.fromDate(new Date('2026-11-10T08:00:00Z')) });
  await seed('cso_clients/2026-11-12', { date: '2026-11-12', count: 120 });
  await seed('cso_energy_alerts/overconsumption_m1', { status: 'active', level: 'warning', meterId: 'm1' });
  await seed('cso_perf_config/thresholds', { a: 1 });
  await seed('cso_charts/c1', { name: 'Graphique partagé', createdBy: 'Kevin' });
  await seed('cso_activity_log/l1', { action: 'edit_reading', by: 'Kevin', ts: Timestamp.now() });

  const R = (c, id) => c.firestore().doc('cso_readings/' + (id || 'r_new'));
  const reading = (o) => Object.assign({ meterId: 'm1', meterName: 'Eau froide', meterType: 'eau_froide', index: 112.5, consumption: 12.5,
    technicienName: 'Jordan', date: '2026-11-12', createdAt: serverTimestamp(), photoB64: null, photoExpiresAt: null }, o || {});

  // ═══ 1. Accès sans session PIN ═══
  console.log('\n--- 1. Sans session PIN valide ---');
  for (const [n, c] of [['sans session', unauth], ['session anonyme', anon], ['session révoquée', revoked]]) {
    await check('1.1 ' + n + ' : lecture compteurs / relevés / clients / alertes / graphiques / config → refusée', async () => {
      for (const p of ['cso_meters/m1', 'cso_readings/r1', 'cso_clients/2026-11-12', 'cso_energy_alerts/overconsumption_m1', 'cso_charts/c1', 'cso_perf_config/thresholds', 'cso_activity_log/l1']) await assertFails(c.firestore().doc(p).get());
    });
    await check('1.2 ' + n + ' : créer un relevé → refusé', () => assertFails(R(c, 'x_' + n.length).set(reading())));
  }

  // ═══ 2. Technicien ═══
  console.log('\n--- 2. Technicien ---');
  await check('2.1 Lecture : compteurs, relevés, clients, alertes, graphiques, configuration', async () => {
    for (const p of ['cso_meters/m1', 'cso_readings/r1', 'cso_clients/2026-11-12', 'cso_energy_alerts/overconsumption_m1', 'cso_charts/c1', 'cso_perf_config/thresholds']) await assertSucceeds(jordan.firestore().doc(p).get());
  });
  await check('2.2 Lecture des requêtes (liste des relevés d\'un compteur, alertes)', async () => {
    await assertSucceeds(jordan.firestore().collection('cso_readings').where('meterId', '==', 'm1').get());
    await assertSucceeds(jordan.firestore().collection('cso_energy_alerts').get());
  });
  await check('2.3 Journal d\'activité : lecture → refusée (responsables)', () => assertFails(jordan.firestore().doc('cso_activity_log/l1').get()));
  await check('2.4 Créer un relevé valide (consommations.js:_saveReading)', () => assertSucceeds(R(jordan, 'rJ1').set(reading())));
  await check('2.5 Créer un relevé avec photo (téléphone) et expiration', () => assertSucceeds(R(jordan, 'rJ2').set(reading({ photoB64: 'data:image/jpeg;base64,' + 'A'.repeat(40000), photoExpiresAt: Timestamp.fromDate(new Date(Date.now() + 7 * 864e5)) }))));
  await check('2.6 Créer un relevé rétroactif (date passée, consommation null)', () => assertSucceeds(R(jordan, 'rJ3').set(reading({ date: '2026-11-01', consumption: null }))));
  await check('2.7 Créer via add() (identifiant automatique, comme l\'application)', () => assertSucceeds(jordan.firestore().collection('cso_readings').add(reading())));
  for (const [n, o] of [
    ['champ non autorisé (validatedBy)', { validatedBy: 'Kevin' }],
    ['auteur falsifié (technicienName = Kevin)', { technicienName: 'Kevin' }],
    ['heure client (createdAt antidaté)', { createdAt: new Date('2026-01-01T00:00:00Z') }],
    ['compteur inexistant', { meterId: 'm_inconnu' }],
    ['index texte', { index: '112' }],
    ['index négatif', { index: -5 }],
    ['consommation texte', { consumption: '12' }],
    ['date au mauvais format', { date: '12/11/2026' }],
    ['photo trop volumineuse', { photoB64: 'A'.repeat(700001) }],
    ['photoExpiresAt texte', { photoExpiresAt: '2026-12-01' }],
  ]) await check('2.8 Création refusée : ' + n, () => assertFails(R(jordan, 'bad_' + n.length).set(reading(o))));
  await check('2.9 Création refusée : champ obligatoire absent (index)', () => { const d = reading(); delete d.index; return assertFails(R(jordan, 'bad_noidx').set(d)); });
  await check('2.10 Modifier un relevé existant (index) → refusé', () => assertFails(R(jordan, 'r1').update({ index: 999 })));
  await check('2.11 Modifier la consommation d\'un relevé (ancien recalcul client) → refusé', () => assertFails(R(jordan, 'r1').update({ consumption: 5 })));
  await check('2.12 Modifier SON propre relevé → refusé', () => assertFails(R(jordan, 'rJ1').update({ index: 113 })));
  await check('2.13 Écraser un relevé existant par set() → refusé', () => assertFails(R(jordan, 'r1').set(reading())));
  await check('2.14 Supprimer un relevé (y compris le sien) → refusé', async () => { await assertFails(R(jordan, 'r1').delete()); await assertFails(R(jordan, 'rJ1').delete()); });
  ok('2.15 Relevé existant intact (ni modifié ni supprimé)', ((await read('cso_readings/r1')) || {}).index === 100);
  const M = (c, id) => c.firestore().doc('cso_meters/' + (id || 'm1'));
  await check('2.16 Compteur : mise à jour lastIndex + lastReadAt (heure serveur) après relevé', () => assertSucceeds(M(jordan).update({ lastIndex: 112.5, lastReadAt: serverTimestamp() })));
  await check('2.17 Compteur : lastReadAt seul (relevé rétroactif)', () => assertSucceeds(M(jordan).update({ lastReadAt: serverTimestamp() })));
  for (const [n, o] of [['nom du compteur', { name: 'Piraté' }], ['alertes désactivées', { alertEnabled: false }], ['archivage', { archived: true }],
                        ['lastIndex texte', { lastIndex: '1' }], ['lastIndex négatif', { lastIndex: -1 }], ['lastReadAt client', { lastReadAt: new Date('2020-01-01') }],
                        ['lastIndex + autre champ', { lastIndex: 120, unit: 'L' }]]) {
    await check('2.18 Compteur : modification refusée — ' + n, () => assertFails(M(jordan).update(o)));
  }
  await check('2.19 Compteur : création / suppression → refusées', async () => { await assertFails(M(jordan, 'm_new').set({ name: 'x' })); await assertFails(M(jordan).delete()); });
  await check('2.20 Clients : création / modification / suppression → refusées', async () => {
    await assertFails(jordan.firestore().doc('cso_clients/2026-11-13').set({ date: '2026-11-13', count: 1 }));
    await assertFails(jordan.firestore().doc('cso_clients/2026-11-12').update({ count: 999 }));
    await assertFails(jordan.firestore().doc('cso_clients/2026-11-12').delete());
  });
  await check('2.21 Alertes : acquitter / résoudre / créer / supprimer → refusés', async () => {
    await assertFails(jordan.firestore().doc('cso_energy_alerts/overconsumption_m1').update({ acknowledged: true, status: 'resolved' }));
    await assertFails(jordan.firestore().collection('cso_energy_alerts').add({ type: 'x', level: 'warning' }));
    await assertFails(jordan.firestore().doc('cso_energy_alerts/overconsumption_m1').delete());
  });
  await check('2.22 Configuration et graphiques partagés : écriture refusée', async () => {
    await assertFails(jordan.firestore().doc('cso_perf_config/thresholds').set({ a: 2 }));
    await assertFails(jordan.firestore().doc('cso_perf_config/ref_meters').set({ ids: [] }, { merge: true }));
    await assertFails(jordan.firestore().collection('cso_charts').add({ name: 'x' }));
    await assertFails(jordan.firestore().doc('cso_charts/c1').update({ name: 'y' }));
    await assertFails(jordan.firestore().doc('cso_charts/c1').delete());
  });
  const LOG = (o) => Object.assign({ action: 'edit_reading_denied', meterId: null, meterName: null, by: 'Jordan', allowed: false, ts: serverTimestamp() }, o || {});
  await check('2.23 Journal : ajout d\'une entrée (tentative refusée tracée, _logActivity)', () => assertSucceeds(jordan.firestore().collection('cso_activity_log').add(LOG())));
  for (const [n, o] of [['auteur falsifié', { by: 'Kevin' }], ['champ inconnu', { extra: 1 }], ['heure client', { ts: new Date('2020-01-01') }], ['action vide', { action: '' }]]) {
    await check('2.24 Journal refusé : ' + n, () => assertFails(jordan.firestore().collection('cso_activity_log').add(LOG(o))));
  }
  await check('2.25 Journal : modification / suppression → refusées', async () => { await assertFails(jordan.firestore().doc('cso_activity_log/l1').update({ by: 'x' })); await assertFails(jordan.firestore().doc('cso_activity_log/l1').delete()); });

  // ═══ 3. Responsable rétrogradé / claim falsifié ═══
  console.log('\n--- 3. Responsable rétrogradé, claim falsifié ---');
  for (const [n, c] of [['responsable rétrogradé', demoted], ['claim responsable falsifié', forged]]) {
    await check('3.1 ' + n + ' : modifier / supprimer un relevé, gérer un compteur, les clients, une alerte → refusés', async () => {
      await assertFails(R(c, 'r1').update({ index: 1 }));
      await assertFails(R(c, 'r1').delete());
      await assertFails(M(c).update({ name: 'x' }));
      await assertFails(c.firestore().doc('cso_clients/2026-11-12').set({ count: 1 }));
      await assertFails(c.firestore().doc('cso_energy_alerts/overconsumption_m1').update({ status: 'resolved' }));
    });
  }

  // ═══ 4. Responsable / administrateur ═══
  console.log('\n--- 4. Responsable et administrateur ---');
  await check('4.1 Responsable : corriger un relevé (index, motif, editedAt / editedBy)', () => assertSucceeds(R(kevin, 'r1').update({ index: 101, consumption: null, editedAt: serverTimestamp(), editedBy: 'Kevin', motif: 'Erreur de saisie' })));
  await check('4.2 Responsable : créer et supprimer un relevé', async () => { await assertSucceeds(R(kevin, 'rK').set(reading({ technicienName: 'Kevin' }))); await assertSucceeds(R(kevin, 'rK').delete()); });
  await check('4.3 Responsable : gérer un compteur (création, modification, archivage, suppression)', async () => {
    await assertSucceeds(M(kevin, 'm2').set({ name: 'Électricité', type: 'electricite' }));
    await assertSucceeds(M(kevin, 'm2').update({ alertEnabled: false, archived: true }));
    await assertSucceeds(M(kevin, 'm2').delete());
  });
  await check('4.4 Responsable : clients, alertes, configuration, graphiques', async () => {
    await assertSucceeds(kevin.firestore().doc('cso_clients/2026-11-13').set({ date: '2026-11-13', count: 140, updatedAt: serverTimestamp() }));
    await assertSucceeds(kevin.firestore().doc('cso_energy_alerts/overconsumption_m1').update({ acknowledged: true, status: 'resolved' }));
    await assertSucceeds(kevin.firestore().collection('cso_energy_alerts').add({ type: 'x', level: 'warning', ts: serverTimestamp() }));
    await assertSucceeds(kevin.firestore().doc('cso_perf_config/thresholds').set({ a: 3 }));
    await assertSucceeds(kevin.firestore().collection('cso_charts').add({ name: 'Nouveau' }));
    await assertSucceeds(kevin.firestore().doc('cso_charts/c1').delete());
  });
  await check('4.5 Responsable : journal (lecture et ajout d\'une correction tracée)', async () => {
    await assertSucceeds(kevin.firestore().doc('cso_activity_log/l1').get());
    await assertSucceeds(kevin.firestore().collection('cso_activity_log').add({ action: 'edit_reading', meterId: 'm1', meterName: 'Eau froide', oldIndex: 100, newIndex: 101, motif: 'x', by: 'Kevin', allowed: true, ts: serverTimestamp(), date: '2026-11-13' }));
  });
  await check('4.6 Administrateur : gestion complète', async () => {
    await assertSucceeds(R(admin, 'r1').update({ index: 102 }));
    await assertSucceeds(M(admin).update({ unit: 'm³' }));
    await assertSucceeds(admin.firestore().doc('cso_clients/2026-11-14').set({ count: 1 }));
    await assertSucceeds(admin.firestore().doc('cso_activity_log/l1').get());
  });

  // ═══ 5. Recalcul par un responsable : lots de 10 (consommations.js:_recalcMeter) ═══
  console.log('\n--- 5. Recalcul par lots de 10 (responsable) ---');
  await testEnv.withSecurityRulesDisabled(async (c) => {
    const b = c.firestore().batch();
    for (let k = 0; k < 30; k++) b.set(c.firestore().doc('cso_readings/rc' + k), { meterId: 'm1', index: 200 + k, consumption: null, date: '2026-10-' + String(1 + k % 28).padStart(2, '0'), createdAt: Timestamp.now(), technicienName: 'Kevin' });
    await b.commit();
  });
  await check('5.1 Responsable : 30 mises à jour de consumption en 3 lots de 10', async () => {
    for (let i = 0; i < 30; i += 10) { const b = kevin.firestore().batch(); for (let k = i; k < i + 10; k++) b.update(kevin.firestore().doc('cso_readings/rc' + k), { consumption: k }); await assertSucceeds(b.commit()); }
  });
  await check('5.2 Technicien : même lot de recalcul → refusé (le serveur recalcule)', () => { const b = jordan.firestore().batch(); for (let k = 0; k < 10; k++) b.update(jordan.firestore().doc('cso_readings/rc' + k), { consumption: 0 }); return assertFails(b.commit()); });

  await testEnv.cleanup();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(2); });
