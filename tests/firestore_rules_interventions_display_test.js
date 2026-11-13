// Tests des règles Firestore — config/interventions_display (délai de
// masquage automatique des interventions terminées). Exécutés contre
// l'ÉMULATEUR Firestore local (jamais la production) :
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/firestore_rules_interventions_display_test.js"
// Couvre : écriture réservée aux responsables (rôle relu en direct) et aux
// administrateurs ; refus technicien / claim falsifié / rétrogradé / anonyme
// / sans session ; schéma strict (entier 1..720, champs autorisés, horodatage
// serveur) ; suppression interdite ; lecture publique ; l'exclusion du bloc
// générique /config/{docId} n'ouvre ni ne ferme rien d'autre.
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { serverTimestamp } = require('firebase/firestore');

const RULES_PATH = path.join(__dirname, '..', 'firestore.rules');
let failures = 0, oks = 0;
function ok(label, cond) { if (!cond) { failures++; console.error('FAIL ' + label); } else { oks++; console.log('ok   ' + label); } }
async function check(label, fn) {
  try { await fn(); ok(label, true); }
  catch (e) { ok(label, false); console.error('   → ' + String(e.message).split('\n')[0]); }
}
const val = (h, over) => Object.assign({ hideCompletedAfterHours: h, updatedAt: serverTimestamp(), updatedBy: 'Kevin' }, over || {});

(async () => {
  const testEnv = await initializeTestEnvironment({
    projectId: 'demo-maintix-rules',
    firestore: { rules: fs.readFileSync(RULES_PATH, 'utf8'), host: '127.0.0.1', port: 8090 },
  });
  const NOW_S = Math.floor(Date.now() / 1000);
  const pin = (uid, role, userId) => testEnv.authenticatedContext(uid, { firebase: { sign_in_provider: 'custom' }, auth_time: NOW_S, role, userId });
  const kevin = pin('pinuser_kevin', 'responsable', 'kevin');
  const jordan = pin('pinuser_jordan', 'technicien', 'jordan');
  const demoted = pin('pinuser_ex', 'responsable', 'ex');
  const forgedTech = pin('pinuser_jordan', 'responsable', 'jordan');      // claim falsifié : fiche « technicien »
  const unknownDevice = pin('pinuser_autre', 'responsable', 'kevin');     // appareil non enregistré
  const anon = testEnv.authenticatedContext('anon-uid', { firebase: { sign_in_provider: 'anonymous' } });
  const admin = testEnv.authenticatedContext('admin-uid', { email: 'admin@maintix.local', firebase: { sign_in_provider: 'password' }, mxAdmin: true });
  const fakeAdmin = testEnv.authenticatedContext('x-uid', { email: 'x@maintix.local', firebase: { sign_in_provider: 'password' } });
  const unauth = testEnv.unauthenticatedContext();
  const seed = async (p, data) => testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc(p).set(data); });
  const read = async (p) => { let v; await testEnv.withSecurityRulesDisabled(async (c) => { const s = await c.firestore().doc(p).get(); v = s.exists ? s.data() : null; }); return v; };
  await testEnv.clearFirestore();
  await seed('users/kevin', { name: 'Kevin', role: 'responsable', rank: 'responsable' });
  await seed('users/jordan', { name: 'Jordan', role: 'technicien', rank: 'utilisateur' });
  await seed('users/ex', { name: 'Ex', role: 'technicien', rank: 'utilisateur' });
  await seed('users_private/kevin', { devices: { pinuser_kevin: 1 } });
  await seed('users_private/jordan', { devices: { pinuser_jordan: 1 } });
  await seed('users_private/ex', { devices: { pinuser_ex: 1 } });
  const D = (ctx) => ctx.firestore().collection('config').doc('interventions_display');

  console.log('\n--- 1. Accès ---');
  await check('1.1 Lecture sans session : autorisée (tout client applique le même délai)', () => assertSucceeds(D(unauth).get()));
  await check('1.2 Lecture technicien : autorisée', () => assertSucceeds(D(jordan).get()));
  await check('1.3 Responsable (rôle relu en direct) : création 6 h', () => assertSucceeds(D(kevin).set(val(6))));
  await check('1.4 Responsable : modification 12 h (merge, comme l\'application)', () => assertSucceeds(D(kevin).set(val(12), { merge: true })));
  await check('1.5 Administrateur : modification 48 h', () => assertSucceeds(D(admin).set(val(48, { updatedBy: 'admin@maintix.local' }), { merge: true })));
  for (const [n, ctx] of [['technicien', jordan], ['claim responsable falsifié (fiche technicien)', forgedTech], ['responsable rétrogradé', demoted],
                          ['appareil non enregistré', unknownDevice], ['session anonyme', anon], ['mot de passe sans claim admin', fakeAdmin], ['sans session', unauth]]) {
    await check('1.6 ' + n + ' : écriture refusée', () => assertFails(D(ctx).set(val(2), { merge: true })));
  }
  ok('1.7 Valeur intacte après les tentatives refusées (48 h)', await read('config/interventions_display').then(d => d && d.hideCompletedAfterHours === 48));
  await check('1.8 Suppression (responsable) : refusée', () => assertFails(D(kevin).delete()));
  await check('1.9 Suppression (administrateur) : refusée', () => assertFails(D(admin).delete()));

  console.log('\n--- 2. Schéma ---');
  for (const h of [1, 2, 4, 6, 12, 24, 48, 72, 168, 720]) {
    await check('2.1 Durée ' + h + ' h : acceptée', () => assertSucceeds(D(kevin).set(val(h), { merge: true })));
  }
  for (const [n, d] of [['0 h', val(0)], ['721 h', val(721)], ['négatif', val(-6)], ['décimal 6.5', val(6.5)], ['texte "6"', val('6')], ['null', val(null)],
                        ['booléen', val(true)], ['champ inconnu', val(6, { other: 1 })], ['updatedBy non texte', val(6, { updatedBy: 42 })],
                        ['horodatage client', val(6, { updatedAt: new Date('2020-01-01') })]]) {
    await check('2.2 Refusé (responsable) : ' + n, () => assertFails(D(kevin).set(d)));
  }
  await check('2.3 Refusé (administrateur) : 0 h — le bloc générique ne contourne pas la validation', () => assertFails(D(admin).set(val(0))));
  await check('2.4 Refusé (administrateur) : champ inconnu', () => assertFails(D(admin).set(val(6, { x: 1 }))));
  await check('2.5 Champ obligatoire absent : refusé', () => assertFails(D(kevin).set({ updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));

  console.log('\n--- 3. Non-régression des autres documents config ---');
  await check('3.1 Administrateur : config/hotel_config toujours modifiable', () => assertSucceeds(admin.firestore().collection('config').doc('hotel_config').set({ lat: 48.8 }, { merge: true })));
  await check('3.2 Responsable PIN : config/hotel_config toujours refusé', () => assertFails(kevin.firestore().collection('config').doc('hotel_config').set({ lat: 1 }, { merge: true })));
  await check('3.3 Administrateur non super-admin : config/navigation_visibility toujours refusé', () => assertFails(admin.firestore().collection('config').doc('navigation_visibility').set({ x: { tech: true } })));
  await check('3.4 Administrateur non super-admin : config/adminSession toujours refusé', () => assertFails(admin.firestore().collection('config').doc('adminSession').set({ v: 2 })));
  await check('3.5 Responsable PIN : config/interventions_display n\'ouvre pas les autres config (week)', () => assertFails(kevin.firestore().collection('config').doc('week').set({ label: 'x' })));
  // Phase C (C1 + C2) : config/checks et interventions ne sont plus ouverts
  // (détail : firestore_rules_rvi_sources_test.js) ; purge des interventions
  // désormais permise aux responsables (décision phase C).
  await check('3.6 Session anonyme : remise à zéro de config/checks refusée (phase C)', () => assertFails(anon.firestore().collection('config').doc('checks').set({})));
  await check('3.7 Interventions : écriture sans session refusée (phase C)', () => assertFails(unauth.firestore().collection('interventions').doc('i1').set({ title: 't', status: 'terminee' })));
  await check('3.8 Interventions : purge définitive permise au responsable (phase C)', async () => {
    await assertSucceeds(kevin.firestore().collection('interventions').doc('i1').set({ title: 't', status: 'a_prendre_en_charge', assignedTo: [] }));
    await assertSucceeds(kevin.firestore().collection('interventions').doc('i1').delete());
  });

  await testEnv.cleanup();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
