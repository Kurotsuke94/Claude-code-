// Tests des règles Firestore — RVI TECHNICIENS (phase 2). Exécutés contre
// l'ÉMULATEUR Firestore local (jamais la production) :
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/firestore_rules_rvi_test.js"
// Couvre : accès réservé (responsable vérifié par le serveur + fiche relue, ou
// Administrateur) ; refus technicien / anonyme / sans session / rétrogradé ;
// validation des écritures ; version +1 ; aucune suppression ; historique non
// raccourcissable ; journal en ajout seul ; mois clôturé immuable ; collections
// des phases suivantes en lecture seule.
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

const ben = (over) => Object.assign({ userId: 'u-jor', displayName: 'Jordan', knownNames: ['Jordan'], periods: [{ from: '2026-11', fromDate: null, to: null, toDate: null, addedBy: 'Kevin', addedAt: '2026-11-11T10:00:00Z' }], version: 1, createdAt: serverTimestamp(), createdBy: 'Kevin', updatedAt: serverTimestamp(), updatedBy: 'Kevin' }, over || {});
const cfg = (over) => Object.assign({ month: '2026-11', target: 70, sources: { checklist: true, interventions: true }, participants: [{ userId: 'u-jor', name: 'Jordan' }], status: 'open', version: 1, createdAt: serverTimestamp(), createdBy: 'Kevin', updatedAt: serverTimestamp(), updatedBy: 'Kevin' }, over || {});
const aud = (over) => Object.assign({ at: serverTimestamp(), by: 'Kevin', type: 'config-create', target: '2026-11', month: '2026-11', summary: 'Configuration créée', changes: ['objectif — → 70 %'] }, over || {});

(async () => {
  const testEnv = await initializeTestEnvironment({
    projectId: 'demo-maintix-rules',
    firestore: { rules: fs.readFileSync(RULES_PATH, 'utf8'), host: '127.0.0.1', port: 8090 },
  });
  const NOW_S = Math.floor(Date.now() / 1000);
  const pin = (uid, role, userId) => testEnv.authenticatedContext(uid, { firebase: { sign_in_provider: 'custom' }, auth_time: NOW_S, role, userId });
  const kevin = pin('pinuser_kevin', 'responsable', 'kevin');
  const alban = pin('pinuser_alban', 'responsable', 'alban');
  const jordan = pin('pinuser_jordan', 'technicien', 'jordan');
  const demoted = pin('pinuser_ex', 'responsable', 'ex');
  const forgedTech = pin('pinuser_jordan', 'responsable', 'jordan');      // claim falsifié : fiche « technicien »
  const anon = testEnv.authenticatedContext('anon-uid', { firebase: { sign_in_provider: 'anonymous' } });
  const admin = testEnv.authenticatedContext('admin-uid', { email: 'admin@maintix.local', firebase: { sign_in_provider: 'password' }, mxAdmin: true });
  const unauth = testEnv.unauthenticatedContext();
  const seed = async (p, data) => testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc(p).set(data); });
  const read = async (p) => { let v; await testEnv.withSecurityRulesDisabled(async (c) => { const s = await c.firestore().doc(p).get(); v = s.exists ? s.data() : null; }); return v; };
  await seed('users/kevin', { name: 'Kevin', role: 'responsable', rank: 'responsable' });
  await seed('users/alban', { name: 'Alban', role: 'responsable', rank: 'responsable' });
  await seed('users/jordan', { name: 'Jordan', role: 'technicien', rank: 'utilisateur' });
  await seed('users/ex', { name: 'Ex', role: 'technicien', rank: 'utilisateur' });
  await seed('users_private/kevin', { devices: { pinuser_kevin: 1 } });
  await seed('users_private/alban', { devices: { pinuser_alban: 1 } });
  await seed('users_private/jordan', { devices: { pinuser_jordan: 1 } });
  await seed('users_private/ex', { devices: { pinuser_ex: 1 } });
  const B = (ctx) => ctx.firestore().collection('rvi_beneficiaries');
  const CF = (ctx) => ctx.firestore().collection('rvi_config');
  const A = (ctx) => ctx.firestore().collection('rvi_audit');

  console.log('\n--- 1. Registre des bénéficiaires ---');
  await check('1.1 Responsable : création (version 1)', () => assertSucceeds(B(kevin).doc('u-jor').set(ben())));
  await check('1.2 Administrateur : lecture', () => assertSucceeds(B(admin).doc('u-jor').get()));
  await check('1.3 Responsable : lecture', () => assertSucceeds(B(alban).doc('u-jor').get()));
  for (const [n, ctx] of [['technicien', jordan], ['claim falsifié (fiche technicien)', forgedTech], ['responsable rétrogradé', demoted], ['session anonyme', anon], ['sans session', unauth]]) {
    await check('1.4 ' + n + ' : lecture refusée', () => assertFails(B(ctx).doc('u-jor').get()));
    await check('1.5 ' + n + ' : écriture refusée', () => assertFails(B(ctx).doc('u-tech').set(ben({ userId: 'u-tech' }))));
  }
  await check('1.6 Identifiant du document ≠ userId : refusé', () => assertFails(B(kevin).doc('u-autre').set(ben())));
  await check('1.7 Création en version 2 : refusée', () => assertFails(B(kevin).doc('u-dor').set(ben({ userId: 'u-dor', version: 2 }))));
  await check('1.8 Champ inconnu : refusé', () => assertFails(B(kevin).doc('u-dor').set(ben({ userId: 'u-dor', prime: 500 }))));
  await check('1.9 Sans période : refusé', () => assertFails(B(kevin).doc('u-dor').set(ben({ userId: 'u-dor', periods: [] }))));
  await check('1.10 Horodatage client (au lieu du serveur) : refusé', () => assertFails(B(kevin).doc('u-dor').set(ben({ userId: 'u-dor', updatedAt: new Date('2020-01-01') }))));
  const closed = [{ from: '2026-11', fromDate: null, to: '2027-01', toDate: null, addedBy: 'Kevin', addedAt: 'x', closedBy: 'Alban', closedAt: 'y', reason: 'Départ' }];
  await check('1.11 Mise à jour : version +1, période close (historique complété)', () => assertSucceeds(B(alban).doc('u-jor').update({ periods: closed, version: 2, updatedAt: serverTimestamp(), updatedBy: 'Alban' })));
  await check('1.12 Version non incrémentée (écrasement) : refusé', () => assertFails(B(kevin).doc('u-jor').update({ displayName: 'J', knownNames: ['Jordan', 'J'], version: 2, updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));
  await check('1.13 Historique raccourci (périodes supprimées) : refusé', () => assertFails(B(kevin).doc('u-jor').update({ periods: [], version: 3, updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));
  await check('1.14 Anciens noms effacés : refusé', () => assertFails(B(kevin).doc('u-jor').update({ displayName: 'Jordan M.', knownNames: [], version: 3, updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));
  await check('1.15 Changement de nom (ancien nom conservé) : accepté', () => assertSucceeds(B(kevin).doc('u-jor').update({ displayName: 'Jordan M.', knownNames: ['Jordan', 'Jordan M.'], version: 3, updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));
  await check('1.16 Changer le userId : refusé', () => assertFails(B(kevin).doc('u-jor').update({ userId: 'u-x', version: 4, updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));
  await check('1.17 Modifier la date de création : refusé', () => assertFails(B(kevin).doc('u-jor').update({ createdAt: serverTimestamp(), version: 4, updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));
  await check('1.18 Suppression (responsable) : refusée', () => assertFails(B(kevin).doc('u-jor').delete()));
  await check('1.19 Suppression (administrateur) : refusée', () => assertFails(B(admin).doc('u-jor').delete()));
  ok('1.20 Historique intact après les tentatives : 1 période close, anciens noms conservés', await read('rvi_beneficiaries/u-jor').then(d => d.periods.length === 1 && d.periods[0].reason === 'Départ' && d.knownNames.join() === 'Jordan,Jordan M.' && d.version === 3));

  console.log('\n--- 2. Configuration mensuelle ---');
  await check('2.1 Responsable : création de novembre 2026', () => assertSucceeds(CF(kevin).doc('2026-11').set(cfg())));
  await check('2.2 Administrateur : création de décembre 2026', () => assertSucceeds(CF(admin).doc('2026-12').set(cfg({ month: '2026-12', target: 77, sources: { checklist: true, interventions: false } }))));
  for (const [n, ctx] of [['technicien', jordan], ['session anonyme', anon], ['sans session', unauth], ['responsable rétrogradé', demoted]]) {
    await check('2.3 ' + n + ' : lecture refusée', () => assertFails(CF(ctx).doc('2026-11').get()));
    await check('2.4 ' + n + ' : modification refusée', () => assertFails(CF(ctx).doc('2026-11').update({ target: 10, version: 2, updatedAt: serverTimestamp(), updatedBy: 'x' })));
  }
  for (const [n, o] of [['objectif 101', { target: 101 }], ['objectif texte', { target: '70' }], ['source non booléenne', { sources: { checklist: 'oui', interventions: false } }], ['source inconnue', { sources: { checklist: true, interventions: false, pmp: true } }], ['état « closed » écrit en phase 2', { status: 'closed' }], ['champ inconnu', { prime: 1 }]]) {
    await check('2.5 Refusé : ' + n, () => assertFails(CF(kevin).doc('2027-01').set(cfg(Object.assign({ month: '2027-01' }, o)))));
  }
  await check('2.6 Identifiant de mois invalide (2026-13) : refusé', () => assertFails(CF(kevin).doc('2026-13').set(cfg({ month: '2026-13' }))));
  await check('2.7 Document ≠ mois indiqué : refusé', () => assertFails(CF(kevin).doc('2027-02').set(cfg({ month: '2027-03' }))));
  await check('2.8 Modification de novembre (version +1)', () => assertSucceeds(CF(alban).doc('2026-11').update({ target: 72, version: 2, updatedAt: serverTimestamp(), updatedBy: 'Alban' })));
  await check('2.9 Écrasement concurrent (même version) : refusé', () => assertFails(CF(kevin).doc('2026-11').update({ target: 60, version: 2, updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));
  await check('2.10 Changer le mois d\'un document : refusé', () => assertFails(CF(kevin).doc('2026-11').update({ month: '2026-12', version: 3, updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));
  ok('2.11 Décembre inchangé par les modifications de novembre', await read('rvi_config/2026-12').then(d => d.target === 77 && d.version === 1));
  await check('2.12 Suppression : refusée', () => assertFails(CF(admin).doc('2026-11').delete()));
  await seed('rvi_config/2026-10', Object.assign(cfg({ month: '2026-10' }), { status: 'closed', createdAt: new Date(), updatedAt: new Date() }));
  await check('2.13 Mois clôturé : aucune modification possible', () => assertFails(CF(kevin).doc('2026-10').update({ target: 50, version: 2, updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));
  await check('2.14 Mois clôturé : lecture autorisée (responsable)', () => assertSucceeds(CF(kevin).doc('2026-10').get()));

  console.log('\n--- 3. Journal ---');
  await check('3.1 Responsable : ajout d\'une entrée', () => assertSucceeds(A(kevin).doc('a1').set(aud())));
  await check('3.2 Administrateur : lecture', () => assertSucceeds(A(admin).doc('a1').get()));
  await check('3.3 Modification d\'une entrée : refusée', () => assertFails(A(kevin).doc('a1').update({ summary: 'effacé' })));
  await check('3.4 Suppression d\'une entrée : refusée', () => assertFails(A(admin).doc('a1').delete()));
  await check('3.5 Entrée antidatée (horodatage client) : refusée', () => assertFails(A(kevin).doc('a2').set(aud({ at: new Date('2020-01-01') }))));
  await check('3.6 Type inconnu : refusé', () => assertFails(A(kevin).doc('a3').set(aud({ type: 'prime-versee' }))));
  await check('3.7 Technicien : ajout refusé', () => assertFails(A(jordan).doc('a4').set(aud())));
  await check('3.8 Technicien : lecture refusée', () => assertFails(A(jordan).doc('a1').get()));

  console.log('\n--- 4. Collections des phases suivantes (préparées, sans écriture) ---');
  for (const c of ['rvi_verifications/2026_W45', 'rvi_decisions/d1', 'rvi_results/2026-11', 'rvi_results/2026-11/techs/u-jor', 'rvi_corrections/c1', 'rvi_verifications/2026_W45/items/k1']) {
    await check('4.1 ' + c + ' : écriture refusée même au responsable et à l\'administrateur', async () => { await assertFails(kevin.firestore().doc(c).set({ x: 1 })); await assertFails(admin.firestore().doc(c).set({ x: 1 })); });
    await check('4.2 ' + c + ' : lecture responsable autorisée, technicien refusée', async () => { await assertSucceeds(kevin.firestore().doc(c).get()); await assertFails(jordan.firestore().doc(c).get()); });
  }
  await check('4.3 Collection rvi_* non déclarée : refusée par défaut', () => assertFails(kevin.firestore().doc('rvi_autre/x').set({ x: 1 })));

  await testEnv.cleanup();
  console.log('\n' + oks + ' réussi(s), ' + failures + ' échec(s)');
  console.log(failures ? failures + ' ÉCHEC(S)' : 'TOUS LES TESTS PASSENT');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
