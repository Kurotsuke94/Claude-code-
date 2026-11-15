// Tests des règles Firestore — PHASE D2-B1 : maintenance préventive (PMP).
// ÉMULATEUR uniquement, sur le VRAI firestore.rules (ou MX_RULES_PATH pour les
// tests de mutation) :
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/firestore_rules_pmp_test.js"
// Droits validés :
//   • technicien, sur SES interventions (technicien désigné, prise par lui,
//     ou mission liée à son nom) : consultation, prise d'une intervention
//     libre, libération, validation, observations, liste de contrôle, photos,
//     commentaires, créneau. Équipement : AUCUNE écriture (Cloud Function
//     pmpOnInterventionCompleted). Jamais : intervention d'un collègue, champs de
//     gestion, création, suppression, plans, modèles, équipements ;
//   • responsable (rôle relu en direct) / administrateur : gestion complète,
//     suppression physique des interventions et plans : administrateur ;
//   • sans session PIN valide : aucun accès.
// Données FICTIVES uniquement.
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { serverTimestamp, arrayUnion, Timestamp } = require('firebase/firestore');

const RULES_PATH = process.env.MX_RULES_PATH || path.join(__dirname, '..', 'firestore.rules');
let failures = 0, oks = 0;
function ok(label, cond) { if (!cond) { failures++; console.error('FAIL ' + label); } else { oks++; console.log('ok   ' + label); } }
async function check(label, fn) {
  try { await fn(); ok(label, true); }
  catch (e) { ok(label, false); console.error('   → ' + String(e.message).split('\n')[0]); }
}
const isoUtc = (ms) => new Date(ms).toISOString().slice(0, 10);
const TODAY = isoUtc(Date.now());
const plusDays = (ds, n) => { const d = new Date(ds + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

(async () => {
  const SRC = fs.readFileSync(RULES_PATH, 'utf8');
  console.log('\n--- 0. Garde-fou statique : plus aucune autorisation ouverte sur pmp_* ---');
  for (const c of ['pmp_equipments', 'pmp_interventions', 'pmp_plans', 'pmp_templates']) {
    const all = SRC.split('match /' + c + '/').length - 1;
    const m = new RegExp('match /' + c + '/\\{[^}]+\\} \\{([\\s\\S]*?)\\n    \\}').exec(SRC);
    const body = m ? m[1].replace(/\/\/.*$/gm, '') : '';
    ok('0.1 ' + c + ' : UN seul bloc, aucune autorisation « if true » / session seule en écriture',
      all === 1 && !!m && !/if\s+(true|isAuthenticated\(\))\s*;/.test(body) && !/allow\s+[a-z, ]*(create|update|delete|write)[a-z, ]*:\s*if\s+(isAppUser|isTokenUser|pinSessionValid)\(\)\s*;/.test(body));
  }
  {
    const m = /match \/pmp_equipments\/\{docId\} \{([\s\S]*?)\n    \}/.exec(SRC);
    const body = m ? m[1].replace(/\/\/.*$/gm, '') : '';
    const writes = body.split('\n').filter(l => /allow /.test(l) && !/allow read:/.test(l)).map(l => l.trim());
    ok('0.3 pmp_equipments : écriture réservée aux responsables / administrateurs (aucune branche technicien)',
      writes.length === 1 && writes[0] === 'allow create, update, delete: if isLiveResponsableOrAdmin();');
  }
  ok('0.2 Aucun bloc joker ne couvre la racine (match /{document=**})', !/match \/\{[a-zA-Z]+=\*\*\}/.test(SRC));

  const testEnv = await initializeTestEnvironment({ projectId: 'demo-maintix-rules', firestore: { rules: SRC, host: '127.0.0.1', port: 8090 } });
  const NOW_S = Math.floor(Date.now() / 1000);
  const pin = (uid, role, userId) => testEnv.authenticatedContext(uid, { firebase: { sign_in_provider: 'custom' }, auth_time: NOW_S, role, userId });
  const kevin = pin('pinuser_kevin', 'responsable', 'kevin');
  const jordan = pin('pinuser_jordan', 'technicien', 'jordan');
  const lucas = pin('pinuser_lucas', 'technicien', 'lucas');
  const cust = pin('pinuser_cust', 'technicien', 'cust');
  const demoted = pin('pinuser_ex', 'responsable', 'ex');
  const revoked = pin('pinuser_rev', 'technicien', 'rev');
  const otherDevice = pin('pinuser_jordan_vole', 'technicien', 'jordan');
  const anon = testEnv.authenticatedContext('anon-uid', { firebase: { sign_in_provider: 'anonymous' } });
  const admin = testEnv.authenticatedContext('admin-uid', { email: 'admin@maintix.local', firebase: { sign_in_provider: 'password' }, mxAdmin: true });
  const unauth = testEnv.unauthenticatedContext();
  const seed = async (p, data) => testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc(p).set(data); });
  const read = async (p) => { let v; await testEnv.withSecurityRulesDisabled(async (c) => { const s = await c.firestore().doc(p).get(); v = s.exists ? s.data() : null; }); return v; };
  await testEnv.clearFirestore();
  for (const [id, data] of [['kevin', { name: 'Kevin', role: 'responsable', rank: 'responsable' }], ['jordan', { name: 'Jordan', role: 'technicien', rank: 'utilisateur' }],
                            ['lucas', { name: 'Lucas', role: 'technicien', rank: 'utilisateur' }], ['cust', { name: 'Camille', role: 'technicien', rank: 'utilisateur', roleId: 'r_custom' }],
                            ['ex', { name: 'Ex', role: 'technicien', rank: 'utilisateur' }], ['rev', { name: 'Rev', role: 'technicien', rank: 'utilisateur' }]]) {
    await seed('users/' + id, data);
  }
  for (const u of ['kevin', 'jordan', 'lucas', 'cust', 'ex']) await seed('users_private/' + u, { devices: { ['pinuser_' + u]: 1 } });
  await seed('users_private/rev', { devices: { pinuser_rev: 1 }, sessionsValidAfter: NOW_S + 100 });
  await seed('roles/r_custom', { name: 'Rôle personnalisé', pages: ['pmp'] });
  await seed('pmp_equipments/e1', { name: 'CTA 1', type: 'cta', zone: 'Toit', frequency: 30, lastDone: '2026-10-01', nextDue: '2026-10-31', status: 'actif' });
  await seed('pmp_equipments/e2', { name: 'Chaudière', type: 'chaudiere', zone: 'Chaufferie', lastDone: '', nextDue: '' });
  await seed('pmp_plans/p1', { equipmentId: 'e1', name: 'Plan CTA', nextDue: '2026-11-10', frequency: 30, technician: 'Jordan', status: 'actif' });
  await seed('pmp_templates/t1', { name: 'Checklist CTA', items: [{ text: 'Filtres' }] });
  const iv = (o) => Object.assign({ equipmentId: 'e1', equipmentName: 'CTA 1', planId: 'p1', planName: 'Plan CTA', dueDate: '2026-11-10', technician: 'Jordan', status: 'planifiee', source: 'auto',
    checklistItems: [{ text: 'Filtres', done: false }], pmpComments: [{ text: 'Ancien', by: 'Kevin', ts: 1 }], interventionHistory: [], criticite: 'normale' }, o || {});
  for (const id of ['iJ', 'iJ2', 'iJ3', 'iJ4', 'iJ5', 'iJ6']) await seed('pmp_interventions/' + id, iv());
  await seed('pmp_interventions/iL', iv({ technician: 'Lucas' }));
  await seed('pmp_interventions/iT', iv({ status: 'terminee', doneDate: '2026-11-10', doneBy: 'Jordan' }));
  await seed('pmp_interventions/iTaken', iv({ takenBy: 'Lucas', status: 'en_cours' }));
  await seed('pmp_interventions/iM', iv({ technician: 'Lucas', missionId: 'mJ', status: 'en_cours' }));
  await seed('pmp_interventions/iM2', iv({ technician: 'Lucas', missionId: 'mX', status: 'en_cours' }));
  await seed('missions/mJ', { text: 'PMP', assignedTo: 'Jordan', pmpIntId: 'iM', isPmp: true, done: false });
  await seed('missions/mX', { text: 'PMP', assignedTo: 'Jordan', pmpIntId: 'autre', isPmp: true, done: false });
  for (let i = 0; i < 10; i++) await seed('pmp_interventions/b' + i, iv({ technician: 'Lucas' }));

  const I = (c, id) => c.firestore().doc('pmp_interventions/' + id);
  const E = (c, id) => c.firestore().doc('pmp_equipments/' + (id || 'e1'));
  const Pl = (c, id) => c.firestore().doc('pmp_plans/' + (id || 'p1'));
  const Tp = (c, id) => c.firestore().doc('pmp_templates/' + (id || 't1'));
  const autoPayload = () => ({ equipmentId: 'e1', equipmentName: 'CTA 1', planId: 'p1', planName: 'Plan CTA', type: 'cta', zone: 'Toit', subZone: '', ref: '', dueDate: '2026-11-10', frequency: 30,
    technician: 'Jordan', criticite: 'normale', status: 'en_retard', source: 'auto', checklistItems: [], estimatedDuration: '', technicalNotes: '', templateId: '', createdAt: serverTimestamp() });

  // ═══ 1. Sans session PIN valide ═══
  console.log('\n--- 1. Sans session PIN valide ---');
  for (const [n, c] of [['sans session', unauth], ['session anonyme', anon], ['session révoquée', revoked], ['appareil non enregistré', otherDevice]]) {
    await check('1.1 ' + n + ' : lecture équipements / interventions / plans / modèles → refusée', async () => {
      for (const p of ['pmp_equipments/e1', 'pmp_interventions/iJ', 'pmp_plans/p1', 'pmp_templates/t1']) await assertFails(c.firestore().doc(p).get());
      await assertFails(c.firestore().collection('pmp_interventions').get());
    });
    await check('1.2 ' + n + ' : génération (ancien navigateur), modification, suppression → refusées', async () => {
      await assertFails(c.firestore().collection('pmp_interventions').add(autoPayload()));
      await assertFails(I(c, 'iJ').update({ status: 'terminee' }));
      await assertFails(E(c).update({ name: 'x' }));
      await assertFails(Pl(c).update({ nextDue: '2030-01-01' }));
      await assertFails(Tp(c).delete());
      await assertFails(c.firestore().collection('pmp_plans').add({ equipmentId: 'e1', name: 'Plan', status: 'actif' }));
    });
  }

  // ═══ 2. Technicien ═══
  console.log('\n--- 2. Technicien sur SES interventions ---');
  await check('2.1 Lecture de SES interventions (mes-missions.js : where technician == son nom)', async () => {
    await assertSucceeds(jordan.firestore().collection('pmp_interventions').where('technician', '==', 'Jordan').get());
    await assertSucceeds(I(jordan, 'iJ').get());
  });
  await check('2.2 Lecture via la mission liée à son nom (mission PMP prise)', () => assertSucceeds(I(jordan, 'iM').get()));
  await check('2.3 Intervention d\'un collègue, liste d\'un collègue, collection entière → refusées', async () => {
    await assertFails(I(jordan, 'iL').get());
    await assertFails(jordan.firestore().collection('pmp_interventions').where('technician', '==', 'Lucas').get());
    await assertFails(jordan.firestore().collection('pmp_interventions').get());
    await assertFails(I(jordan, 'iM2').get());
  });
  await check('2.4 Lecture des équipements, plans, modèles (session valide)', async () => {
    await assertSucceeds(E(jordan).get()); await assertSucceeds(Pl(jordan).get()); await assertSucceeds(Tp(jordan).get());
  });
  const log = (by) => ({ text: by + ' a pris cette maintenance', by, ts: '14/11/2026 - 09:00', isSystemLog: true });
  await check('2.5 Prendre une intervention libre (takenBy = lui, heure serveur, en_cours, journal)', () =>
    assertSucceeds(I(jordan, 'iJ').update({ takenBy: 'Jordan', takenAt: serverTimestamp(), status: 'en_cours', pmpComments: arrayUnion(log('Jordan')) })));
  for (const [n, id, o] of [
    ['au nom d\'un collègue', 'iJ2', { takenBy: 'Lucas', takenAt: serverTimestamp(), status: 'en_cours' }],
    ['heure client', 'iJ2', { takenBy: 'Jordan', takenAt: Timestamp.fromDate(new Date('2026-01-01')), status: 'en_cours' }],
    ['déjà prise par un autre', 'iTaken', { takenBy: 'Jordan', takenAt: serverTimestamp(), status: 'en_cours' }],
    ['intervention d\'un collègue', 'iL', { takenBy: 'Jordan', takenAt: serverTimestamp(), status: 'en_cours' }],
  ]) await check('2.6 Prise refusée : ' + n, () => assertFails(I(jordan, id).update(o)));
  await check('2.7 Liste de contrôle : cocher / décocher', async () => {
    await assertSucceeds(I(jordan, 'iJ').update({ 'completedChecklist.0': true }));
    await assertSucceeds(I(jordan, 'iJ').update({ 'completedChecklist.0': false }));
  });
  await check('2.8 Commentaire à son nom (arrayUnion)', () => assertSucceeds(I(jordan, 'iJ').update({ pmpComments: arrayUnion({ text: 'RAS', by: 'Jordan', ts: Date.now() }) })));
  await check('2.9 Commentaire au nom d\'un autre → refusé', () => assertFails(I(jordan, 'iJ').update({ pmpComments: arrayUnion({ text: 'x', by: 'Kevin', ts: 1 }) })));
  await check('2.10 Réécriture / effacement du journal → refusé', async () => {
    await assertFails(I(jordan, 'iJ').update({ pmpComments: [] }));
    await assertFails(I(jordan, 'iJ').update({ pmpComments: [{ text: 'Faux', by: 'Jordan', ts: 1 }] }));
  });
  const img = 'data:image/jpeg;base64,' + 'A'.repeat(30000);
  await check('2.11 Photo avant / pendant / après (arrayUnion)', async () => {
    for (const c of ['avant', 'pendant', 'apres']) await assertSucceeds(I(jordan, 'iJ').update({ ['pmpPhotos.' + c]: arrayUnion(img + c) }));
  });
  await check('2.12 Photo : catégorie inconnue, image trop lourde, suppression de photos → refusées', async () => {
    await assertFails(I(jordan, 'iJ').update({ 'pmpPhotos.autre': arrayUnion(img) }));
    await assertFails(I(jordan, 'iJ').update({ 'pmpPhotos.avant': arrayUnion('A'.repeat(700001)) }));
    await assertFails(I(jordan, 'iJ').update({ 'pmpPhotos.avant': [] })); // photos existantes (2.11)
  });
  await check('2.13 Créneau (cpSlot)', () => assertSucceeds(I(jordan, 'iJ').update({ cpSlot: 'matin' })));
  await check('2.14 Libérer SA prise (takenBy null, planifiee)', () => assertSucceeds(I(jordan, 'iJ').update({ takenBy: null, takenAt: null, status: 'planifiee' })));
  await check('2.15 Libérer la prise d\'un autre → refusé', () => assertFails(I(jordan, 'iTaken').update({ takenBy: null, takenAt: null, status: 'planifiee' })));
  const histEntry = { date: TODAY, by: 'Jordan', observations: 'OK', completedChecklist: { 0: true } };
  await check('2.16 Validation complète (mes-missions.js:_validatePmpDirectMission)', () => assertSucceeds(I(jordan, 'iJ').update({
    status: 'terminee', doneDate: TODAY, doneBy: 'Jordan', observations: 'OK', completedChecklist: { 0: true }, interventionHistory: arrayUnion(histEntry), updatedAt: serverTimestamp() })));
  await check('2.16b Validation hors ligne synchronisée plus tard (date de réalisation il y a 5 jours)', () => assertSucceeds(I(jordan, 'iJ6').update({ status: 'terminee', doneDate: plusDays(TODAY, -5), doneBy: 'Jordan' })));
  await check('2.17 Validation rapide (_quickValidate)', () => assertSucceeds(I(jordan, 'iJ2').update({ status: 'terminee', doneDate: TODAY, doneBy: 'Jordan' })));
  await check('2.18 Validation d\'une mission PMP liée à son nom (_validatePmpMission)', () => assertSucceeds(I(jordan, 'iM').update({
    status: 'terminee', doneDate: TODAY, observations: '', doneBy: 'Jordan', completedChecklist: {}, interventionHistory: arrayUnion(histEntry), updatedAt: serverTimestamp() })));
  for (const [n, id, o] of [
    ['réalisée au nom d\'un autre', 'iJ3', { status: 'terminee', doneDate: TODAY, doneBy: 'Lucas' }],
    ['date au mauvais format', 'iJ3', { status: 'terminee', doneDate: '14/11/2026', doneBy: 'Jordan' }],
    ['historique au nom d\'un autre', 'iJ3', { status: 'terminee', doneDate: TODAY, doneBy: 'Jordan', interventionHistory: arrayUnion(Object.assign({}, histEntry, { by: 'Lucas' })) }],
    ['heure client (updatedAt)', 'iJ3', { status: 'terminee', doneDate: TODAY, doneBy: 'Jordan', updatedAt: Timestamp.fromDate(new Date('2026-01-01')) }],
    ['lien de mission falsifié (mission d\'une autre intervention)', 'iM2', { status: 'terminee', doneDate: TODAY, doneBy: 'Jordan' }],
    ['date de réalisation antidatée (> 35 jours)', 'iJ3', { status: 'terminee', doneDate: plusDays(TODAY, -40), doneBy: 'Jordan' }],
    ['date de réalisation future (+5 jours)', 'iJ3', { status: 'terminee', doneDate: plusDays(TODAY, 5), doneBy: 'Jordan' }],
    ['intervention d\'un collègue', 'iL', { status: 'terminee', doneDate: TODAY, doneBy: 'Jordan' }],
  ]) await check('2.19 Validation refusée : ' + n, () => assertFails(I(jordan, id).update(o)));
  for (const [n, o] of [
    ['réaffectation (technician)', { technician: 'Lucas' }], ['échéance (dueDate)', { dueDate: '2030-01-01' }], ['plan (planId)', { planId: 'p9' }],
    ['mission liée (missionId)', { missionId: 'mJ' }], ['corbeille (inTrash)', { inTrash: true }], ['criticité', { criticite: 'critique' }],
    ['liste de contrôle du modèle', { checklistItems: [] }], ['statut annulee', { status: 'annulee' }], ['statut en_retard', { status: 'en_retard' }],
    ['statut en_cours sans prise', { status: 'en_cours' }], ['champ inconnu', { validatedBy: 'Kevin' }],
  ]) await check('2.20 Champ interdit sur SA propre intervention : ' + n, () => assertFails(I(jordan, 'iJ4').update(o)));
  await check('2.21 Intervention terminée : réouverture, nouvelle date, nouveau réalisateur → refusés', async () => {
    await assertFails(I(jordan, 'iT').update({ status: 'planifiee' }));
    await assertFails(I(jordan, 'iT').update({ doneDate: TODAY }));
    await assertFails(I(jordan, 'iT').update({ status: 'terminee', doneDate: TODAY, doneBy: 'Jordan', updatedAt: serverTimestamp() }));
  });
  await check('2.22 Intervention terminée : commentaire et photo encore possibles', async () => {
    await assertSucceeds(I(jordan, 'iT').update({ pmpComments: arrayUnion({ text: 'Complément', by: 'Jordan', ts: 2 }) }));
    await assertSucceeds(I(jordan, 'iT').update({ 'pmpPhotos.apres': arrayUnion(img) }));
  });
  await check('2.23 Intervention d\'un collègue : commentaire, liste de contrôle, photo, créneau → refusés', async () => {
    await assertFails(I(jordan, 'iL').update({ pmpComments: arrayUnion({ text: 'x', by: 'Jordan', ts: 1 }) }));
    await assertFails(I(jordan, 'iL').update({ 'completedChecklist.0': true }));
    await assertFails(I(jordan, 'iL').update({ 'pmpPhotos.avant': arrayUnion(img) }));
    await assertFails(I(jordan, 'iL').update({ cpSlot: 'soir' }));
  });
  await check('2.24 Créer une intervention (ancienne génération navigateur) / écraser par set → refusés', async () => {
    await assertFails(jordan.firestore().collection('pmp_interventions').add(autoPayload()));
    await assertFails(I(jordan, 'iJ5').set(autoPayload()));
  });
  await check('2.25 Supprimer une intervention (même la sienne) → refusé', () => assertFails(I(jordan, 'iJ5').delete()));
  ok('2.26 Interventions d\'un collègue intactes', ((await read('pmp_interventions/iL')) || {}).status === 'planifiee' && ((await read('pmp_interventions/iM2')) || {}).status === 'en_cours');

  console.log('\n--- 3. Technicien : équipements, plans, modèles ---');
  // Phase D2-B1 (correctif) : AUCUNE écriture technicien sur un équipement —
  // lastDone / nextDue sont posés par la Cloud Function pmpOnInterventionCompleted
  // à partir de l'intervention terminée (tests/pmp_autogen_emulator_test.js).
  for (const [n, id, o] of [
    ['équipement de SA propre intervention terminée (valeurs cohérentes)', 'e1', { lastDone: TODAY, nextDue: plusDays(TODAY, 30), updatedAt: serverTimestamp() }],
    ['équipement d\'une AUTRE intervention (celle de Lucas), valeurs cohérentes', 'e2', { lastDone: TODAY, nextDue: plusDays(TODAY, 30), updatedAt: serverTimestamp() }],
    ['ancien navigateur : écart d\'un jour (heure locale)', 'e1', { lastDone: TODAY, nextDue: plusDays(TODAY, 29), updatedAt: serverTimestamp() }],
    ['validation hors ligne synchronisée (lastDone il y a 5 jours)', 'e1', { lastDone: plusDays(TODAY, -5), nextDue: plusDays(TODAY, 25), updatedAt: serverTimestamp() }],
    ['lastDone seul', 'e1', { lastDone: TODAY }],
    ['échéance repoussée (+90 j)', 'e1', { lastDone: TODAY, nextDue: plusDays(TODAY, 90), updatedAt: serverTimestamp() }],
    ['date ancienne (2020)', 'e1', { lastDone: '2020-01-01', nextDue: '2020-01-31', updatedAt: serverTimestamp() }],
    ['fréquence', 'e1', { frequency: 365 }],
    ['nom / statut', 'e1', { name: 'Piraté', status: 'inactif' }],
  ]) await check('3.1 Équipement : écriture technicien refusée — ' + n, () => assertFails(E(jordan, id).update(o)));
  await check('3.2 Équipement : écrasement par set() → refusé', () => assertFails(E(jordan, 'e1').set({ name: 'CTA 1', lastDone: TODAY, nextDue: plusDays(TODAY, 30) })));
  ok('3.3 Équipements intacts après toutes les tentatives', ((await read('pmp_equipments/e1')) || {}).lastDone === '2026-10-01' && ((await read('pmp_equipments/e2')) || {}).lastDone === '');
  await check('3.6 Équipement : création / suppression → refusées', async () => { await assertFails(E(jordan, 'e_new').set({ name: 'x' })); await assertFails(E(jordan).delete()); });
  await check('3.7 Plans : création / modification (échéance, technicien) / suppression → refusées', async () => {
    await assertFails(jordan.firestore().collection('pmp_plans').add({ equipmentId: 'e1', name: 'x', status: 'actif' }));
    await assertFails(Pl(jordan).update({ nextDue: '2030-01-01' }));
    await assertFails(Pl(jordan).update({ technician: 'Jordan', frequency: 365 }));
    await assertFails(Pl(jordan).delete());
  });
  await check('3.8 Modèles : création / modification / suppression → refusées', async () => {
    await assertFails(jordan.firestore().collection('pmp_templates').add({ name: 'x', items: [] }));
    await assertFails(Tp(jordan).update({ items: [] }));
    await assertFails(Tp(jordan).delete());
  });
  await check('3.9 Rôle personnalisé (roleId, page PMP visible côté client) : mêmes droits qu\'un technicien', async () => {
    await assertFails(Pl(cust).update({ nextDue: '2030-01-01' }));
    await assertFails(cust.firestore().collection('pmp_interventions').add(autoPayload()));
    await assertFails(cust.firestore().collection('pmp_interventions').get());
    await assertSucceeds(Pl(cust).get());
  });
  await check('3.10 Responsable RÉTROGRADÉ (jeton responsable, fiche technicien) : gestion refusée', async () => {
    await assertFails(Pl(demoted).update({ nextDue: '2030-01-01' }));
    await assertFails(demoted.firestore().collection('pmp_interventions').add(autoPayload()));
    await assertFails(demoted.firestore().collection('pmp_interventions').get());
    await assertFails(Tp(demoted).delete());
  });

  // ═══ 4. Responsable ═══
  console.log('\n--- 4. Responsable ---');
  await check('4.1 Lecture de toute la collection (pmp.js, org-resp.js, corbeille)', async () => {
    await assertSucceeds(kevin.firestore().collection('pmp_interventions').get());
    await assertSucceeds(kevin.firestore().collection('pmp_interventions').where('inTrash', '==', true).get());
  });
  await check('4.2 Création manuelle / activation immédiate / intervention suivante (_markDone)', () => assertSucceeds(kevin.firestore().collection('pmp_interventions').add(autoPayload())));
  await check('4.3 Affectation (_assignModal), glisser-déposer (org-resp.js), validation (_markDone)', async () => {
    await assertSucceeds(I(kevin, 'iL').update({ technician: 'Jordan', criticite: 'haute', estimatedDuration: '1h', status: 'en_cours', assignedAt: serverTimestamp(), assignedBy: 'Kevin', updatedAt: serverTimestamp() }));
    await assertSucceeds(I(kevin, 'iL').update({ missionId: 'm_new' }));
    await assertSucceeds(I(kevin, 'iL').update({ cpDayId: 'mardi', dueDate: '2026-11-18' }));
    await assertSucceeds(I(kevin, 'iL').update({ status: 'terminee', doneDate: TODAY, observations: '', doneBy: 'Kevin', updatedAt: serverTimestamp() }));
  });
  await check('4.4 Corbeille d\'un lot de 10 interventions (trash.js, limite de lectures par lot)', async () => {
    const b = kevin.firestore().batch();
    for (let i = 0; i < 10; i++) b.update(kevin.firestore().doc('pmp_interventions/b' + i), { inTrash: true, trashedAt: serverTimestamp(), trashedBy: 'Kevin' });
    await assertSucceeds(b.commit());
  });
  await check('4.5 Équipements : création, modification, suppression', async () => {
    await assertSucceeds(E(kevin, 'e_k').set({ name: 'Nouveau', type: 'cta', zone: 'Z', lastDone: '', nextDue: '' }));
    await assertSucceeds(E(kevin, 'e_k').update({ name: 'Renommé', status: 'inactif' }));
    await assertSucceeds(E(kevin, 'e_k').delete());
  });
  await check('4.6 Plans : création, modification (échéance, fréquence, technicien), mise en corbeille', async () => {
    await assertSucceeds(kevin.firestore().collection('pmp_plans').add({ equipmentId: 'e1', name: 'Plan 2', nextDue: '2026-12-01', frequency: 90, status: 'actif', createdAt: serverTimestamp() }));
    await assertSucceeds(Pl(kevin).update({ lastDone: TODAY, nextDue: plusDays(TODAY, 30), technician: 'Lucas', frequency: 60, updatedAt: serverTimestamp() }));
    await assertSucceeds(Pl(kevin).update({ inTrash: true }));
  });
  await check('4.7 Modèles : création, modification, suppression', async () => {
    await assertSucceeds(Tp(kevin, 't_k').set({ name: 'M', items: [{ text: 'a' }] }));
    await assertSucceeds(Tp(kevin, 't_k').update({ items: [] }));
    await assertSucceeds(Tp(kevin, 't_k').delete());
  });
  await check('4.8 Suppression PHYSIQUE d\'une intervention ou d\'un plan → réservée à l\'administrateur', async () => {
    await assertFails(I(kevin, 'iL').delete());
    await assertFails(Pl(kevin).delete());
  });

  // ═══ 5. Administrateur ═══
  console.log('\n--- 5. Administrateur ---');
  await check('5.1 Lecture, création, modification, suppression physique (interventions, plans, équipements, modèles)', async () => {
    await assertSucceeds(admin.firestore().collection('pmp_interventions').get());
    const r = admin.firestore().doc('pmp_interventions/adm');
    await assertSucceeds(r.set(autoPayload()));
    await assertSucceeds(r.update({ status: 'annulee' }));
    await assertSucceeds(r.delete());
    await assertSucceeds(Pl(admin).delete());
    await assertSucceeds(E(admin, 'e2').update({ frequency: 60 }));
    await assertSucceeds(Tp(admin).delete());
  });

  await testEnv.cleanup();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
