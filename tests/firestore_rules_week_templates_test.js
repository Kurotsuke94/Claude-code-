// Tests des règles Firestore — semaines types + sécurisation PIN (rôles
// vérifiés par le serveur). Exécutés contre l'ÉMULATEUR Firestore local
// (jamais la production) :
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/firestore_rules_week_templates_test.js"
// (projectId « demo-… » : l'émulateur refuse tout appel réel à Google Cloud.)
//
// Modèle d'identité testé (functions/index.js:verifyPin) : une session PIN
// vérifiée est un custom token → sign_in_provider 'custom' + claims
// { role, userId } posés par le SERVEUR. La session de démarrage (avant saisie
// du PIN) est anonyme. Les règles :
//   • week_templates : responsable vérifié (claim) ET encore responsable dans
//     users/{userId} (relu à chaque requête), ou Administrateur ;
//   • users : plus de champ pin, pas d'auto-promotion de rôle ;
//   • users_private : jamais lisible ; écriture limitée ;
//   • isAdmin() exclut les sessions PIN (sinon un technicien serait admin).
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');

const RULES_PATH = path.join(__dirname, '..', 'firestore.rules');
let failures = 0;
function ok(label, cond) { if (!cond) { failures++; console.error('FAIL ' + label); } else console.log('ok   ' + label); }
async function check(label, fn) {
  try { await fn(); ok(label, true); }
  catch (e) { ok(label, false); console.error('   → ' + String(e.message).split('\n')[0]); }
}

const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
function tpl(over) {
  const columns = [{ key: 'c1', sourceShiftTemplateId: 's1', name: 'Matin', icon: '', color: '#FDE047', start: '08:00', end: '16:30', capturedAt: '' }];
  const days = {};
  DAYS.forEach(d => { days[d] = { c1: { active: d === 'lundi', missions: d === 'lundi' ? [{ id: 'm1', text: 'Ronde', order: 0 }] : [] } }; });
  return Object.assign({
    order: 0, name: 'Semaine standard', description: '', active: true, columns, days,
    archived: false, version: 1, createdBy: 'Kevin', updatedBy: 'Kevin',
  }, over || {});
}

(async () => {
  const testEnv = await initializeTestEnvironment({
    projectId: 'demo-maintix-rules',
    firestore: { rules: fs.readFileSync(RULES_PATH, 'utf8'), host: '127.0.0.1', port: 8090 },
  });
  const NOW_S = Math.floor(Date.now() / 1000); // LOT A : sessions PIN datées (auth_time, posé par Firebase)
  const kevin = testEnv.authenticatedContext('pinuser_kevin', { firebase: { sign_in_provider: 'custom' }, auth_time: NOW_S, role: 'responsable', userId: 'kevin' });
  const alban = testEnv.authenticatedContext('pinuser_alban', { firebase: { sign_in_provider: 'custom' }, auth_time: NOW_S, role: 'responsable', userId: 'alban' });
  const jordan = testEnv.authenticatedContext('pinuser_jordan', { firebase: { sign_in_provider: 'custom' }, auth_time: NOW_S, role: 'technicien', userId: 'jordan' });
  // Ancien responsable rétrogradé : claim encore « responsable » (jeton émis avant), fiche désormais technicien.
  const demoted = testEnv.authenticatedContext('pinuser_ex', { firebase: { sign_in_provider: 'custom' }, auth_time: NOW_S, role: 'responsable', userId: 'ex' });
  // Tentative de falsification : session anonyme qui « ajoute » des claims (impossible en vrai, testé quand même).
  const forgedAnon = testEnv.authenticatedContext('anon-uid', { firebase: { sign_in_provider: 'anonymous' }, role: 'responsable', userId: 'kevin' });
  const anon = testEnv.authenticatedContext('anon-uid2', { firebase: { sign_in_provider: 'anonymous' } });
  const admin = testEnv.authenticatedContext('admin-uid', { email: 'admin@maintix.local', firebase: { sign_in_provider: 'password' }, mxAdmin: true });
  const unauth = testEnv.unauthenticatedContext();
  const col = (ctx) => ctx.firestore().collection('week_templates');
  const seed = async (coll, id, data) => testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().collection(coll).doc(id).set(data); });
  await seed('users', 'kevin', { name: 'Kevin', role: 'responsable', rank: 'responsable' });
  await seed('users', 'alban', { name: 'Alban', role: 'responsable', rank: 'responsable' });
  await seed('users', 'jordan', { name: 'Jordan', role: 'technicien', rank: 'utilisateur' });
  await seed('users', 'ex', { name: 'Ex', role: 'technicien', rank: 'utilisateur' });
  // LOT A : verifyPin enregistre l'appareil (devices) à chaque connexion ; les règles l'exigent.
  await seed('users_private', 'jordan', { pin: 'hashJ', devices: { 'pinuser_jordan': 1 } });
  await seed('users_private', 'alban', { pin: 'hashA', devices: { 'pinuser_alban': 1, 'pinuser_alban__ancien': 1 } });
  // LOT A : verifyPin crée TOUJOURS la fiche privée à la connexion (appareils).
  await seed('users_private', 'kevin', { pin: 'hashK', devices: { 'pinuser_kevin': 1, 'pinuser_kevin__old': 1, 'pinuser_kevin__29': 1, 'pinuser_kevin__vieux': 1 } });
  await seed('users_private', 'ex', { pin: 'hashE', devices: { 'pinuser_ex': 1 } });

  console.log('\n--- 1. Lecture des semaines types ---');
  await seed('week_templates', 't0', tpl());
  await check('1.1 Responsable vérifié (Kevin) : lecture autorisée', () => assertSucceeds(col(kevin).doc('t0').get()));
  await check('1.2 Administrateur : lecture autorisée', () => assertSucceeds(col(admin).doc('t0').get()));
  await check('1.3 Technicien vérifié (Jordan) : lecture REFUSÉE', () => assertFails(col(jordan).doc('t0').get()));
  await check('1.4 Session anonyme (avant PIN) : lecture REFUSÉE', () => assertFails(col(anon).doc('t0').get()));
  await check('1.5 Sans session : lecture REFUSÉE', () => assertFails(col(unauth).doc('t0').get()));
  await check('1.6 Liste triée (listenWeekTemplates) : responsable OK', () => assertSucceeds(col(kevin).orderBy('order').get()));
  await check('1.7 Liste triée : technicien REFUSÉ', () => assertFails(col(jordan).orderBy('order').get()));

  console.log('\n--- 2. Technicien : aucune écriture possible, même en direct ---');
  await check('2.1 Technicien : créer un modèle REFUSÉ', () => assertFails(col(jordan).doc('j1').set(tpl())));
  await check('2.2 Technicien : modifier un modèle REFUSÉ', () => assertFails(col(jordan).doc('t0').update({ name: 'Piraté', version: 2 })));
  await check('2.3 Technicien : désactiver un modèle REFUSÉ', () => assertFails(col(jordan).doc('t0').update({ active: false, version: 2 })));
  await check('2.4 Technicien : activer un modèle REFUSÉ', () => assertFails(col(jordan).doc('t0').update({ active: true, version: 2 })));
  await check('2.5 Technicien : archiver un modèle REFUSÉ', () => assertFails(col(jordan).doc('t0').update({ archived: true, version: 2 })));
  await check('2.6 Technicien : dupliquer (créer une copie) REFUSÉ', () => assertFails(col(jordan).doc('copy').set(tpl({ name: 'Semaine standard (copie)' }))));
  await check('2.7 Technicien : supprimer REFUSÉ', () => assertFails(col(jordan).doc('t0').delete()));
  await check('2.8 Session anonyme avec faux claims « responsable » : écriture REFUSÉE', () => assertFails(col(forgedAnon).doc('f1').set(tpl())));
  await check('2.9 Session anonyme : écriture REFUSÉE', () => assertFails(col(anon).doc('a1').set(tpl())));
  await check('2.10 Sans session : écriture REFUSÉE', () => assertFails(col(unauth).doc('u1').set(tpl())));

  console.log('\n--- 3. Responsables et Administrateur : toutes les opérations ---');
  await check('3.1 Kevin : créer (version 1) autorisé', () => assertSucceeds(col(kevin).doc('k1').set(tpl())));
  await check('3.2 Alban : modifier (version + 1) autorisé', () => assertSucceeds(col(alban).doc('k1').update({ name: 'Modifié par Alban', version: 2 })));
  await check('3.3 Kevin : désactiver autorisé', () => assertSucceeds(col(kevin).doc('k1').update({ active: false, version: 3 })));
  await check('3.4 Kevin : activer autorisé', () => assertSucceeds(col(kevin).doc('k1').update({ active: true, version: 4 })));
  await check('3.5 Kevin : dupliquer (nouvelle copie version 1) autorisé', () => assertSucceeds(col(kevin).doc('k1copy').set(tpl({ name: 'Copie' }))));
  await check('3.6 Alban : archiver autorisé', () => assertSucceeds(col(alban).doc('k1').update({ archived: true, archivedBy: 'Alban', version: 5 })));
  await check('3.7 Archivé : modification du contenu REFUSÉE même au responsable', () => assertFails(col(kevin).doc('k1').update({ name: 'Interdit', version: 6 })));
  await check('3.8 Kevin : réactiver autorisé', () => assertSucceeds(col(kevin).doc('k1').update({ archived: false, version: 6 })));
  await check('3.9 Administrateur : créer autorisé', () => assertSucceeds(col(admin).doc('adm').set(tpl())));
  await check('3.10 Personne ne supprime (archivage uniquement), même l\'Administrateur', () => assertFails(col(admin).doc('adm').delete()));

  console.log('\n--- 4. Contrôle de version et de format (inchangés) ---');
  await check('4.1 Modification sans incrémenter la version REFUSÉE', () => assertFails(col(kevin).doc('k1').update({ name: 'Écrasement' })));
  await check('4.2 Création en version 2 REFUSÉE', () => assertFails(col(kevin).doc('k2').set(tpl({ version: 2 }))));
  await check('4.3 Création sans nom REFUSÉE', () => assertFails(col(kevin).doc('k3').set(tpl({ name: '' }))));
  await check('4.4 Plus de 12 créneaux REFUSÉ', () => assertFails(col(kevin).doc('k4').set(tpl({ columns: Array.from({ length: 13 }, (_, i) => ({ key: 'k' + i })) }))));
  await check('4.5 Champ inconnu REFUSÉ', () => assertFails(col(kevin).doc('k5').set(tpl({ hack: true }))));

  console.log('\n--- 5. Rôle relu à chaque requête (rétrogradation immédiate) ---');
  await check('5.1 Claim « responsable » mais fiche devenue technicien : lecture REFUSÉE', () => assertFails(col(demoted).doc('t0').get()));
  await check('5.2 Claim « responsable » mais fiche devenue technicien : écriture REFUSÉE', () => assertFails(col(demoted).doc('d1').set(tpl())));

  console.log('\n--- 6. users : plus de modification de rôle ni de PIN ---');
  const users = (ctx) => ctx.firestore().collection('users');
  await check('6.1 Technicien : se promouvoir responsable (role) REFUSÉ', () => assertFails(users(jordan).doc('jordan').update({ role: 'responsable' })));
  await check('6.2 Technicien : changer son rank REFUSÉ', () => assertFails(users(jordan).doc('jordan').update({ rank: 'responsable' })));
  // Phase A : sur sa fiche, un technicien ne modifie plus que pseudo / avatarUrl
  // (couleur, nom, état : responsables et administrateurs).
  await check('6.3 Technicien : modifier sa propre fiche (pseudo) autorisé', () => assertSucceeds(users(jordan).doc('jordan').update({ pseudo: 'Jo' })));
  await check('6.4 Technicien : modifier la fiche d\'un autre REFUSÉ', () => assertFails(users(jordan).doc('kevin').update({ color: '#000000' })));
  await check('6.5 Session anonyme : modifier une fiche REFUSÉ (autorisé avant)', () => assertFails(users(anon).doc('jordan').update({ role: 'responsable' })));
  await check('6.6 Responsable : modifier une fiche de l\'équipe autorisé', () => assertSucceeds(users(kevin).doc('jordan').update({ color: '#3B82F6' })));
  await check('6.7 Personne n\'écrit de champ pin dans users (même un responsable)', () => assertFails(users(kevin).doc('jordan').update({ pin: '1234' })));
  await check('6.9 LOT A — Responsable : modifier un rôle directement REFUSÉ', () => assertFails(users(kevin).doc('jordan').update({ role: 'responsable' })));
  await check('6.10 LOT A — Administrateur : modifier un rôle directement REFUSÉ (fonction setUserRole uniquement)', () => assertFails(users(admin).doc('jordan').update({ role: 'responsable', rank: 'responsable' })));
  await check('6.11 LOT A — Administrateur : modifier roleId directement REFUSÉ', () => assertFails(users(admin).doc('jordan').update({ roleId: 'x' })));
  await check('6.12 Administrateur : modifier les autres champs d\'une fiche autorisé', () => assertSucceeds(users(admin).doc('jordan').update({ color: '#123456' })));
  await check('6.8 Lecture des fiches toujours publique (sélecteur de profil)', () => assertSucceeds(users(unauth).doc('jordan').get()));

  console.log('\n--- 7. users_private et compteurs anti-force brute ---');
  const priv = (ctx) => ctx.firestore().collection('users_private');
  await check('7.1 users_private : lecture REFUSÉE au technicien lui-même', () => assertFails(priv(jordan).doc('jordan').get()));
  await check('7.2 users_private : lecture REFUSÉE au responsable', () => assertFails(priv(kevin).doc('jordan').get()));
  await check('7.3 users_private : lecture REFUSÉE à l\'Administrateur (client)', () => assertFails(priv(admin).doc('jordan').get()));
  await check('7.4 LOT A — Technicien : écrire SON PIN directement REFUSÉ (fonction serveur setOwnPin uniquement)', () => assertFails(priv(jordan).doc('jordan').update({ pin: 'newHashJ' })));
  await check('7.5 Technicien : changer le PIN d\'un autre REFUSÉ', () => assertFails(priv(jordan).doc('alban').update({ pin: 'x' })));
  await check('7.6 LOT A — Responsable : écrire le PIN d\'un technicien directement REFUSÉ (resetUserPin uniquement)', () => assertFails(priv(kevin).doc('jordan').update({ pin: 'resetJ' })));
  await check('7.6b LOT A — Administrateur : écrire users_private directement REFUSÉ', () => assertFails(priv(admin).doc('jordan').set({ pin: 'x' }, { merge: true })));
  await check('7.7 Responsable : réinitialiser le PIN d\'un AUTRE responsable REFUSÉ', () => assertFails(priv(kevin).doc('alban').update({ pin: 'x' })));
  await check('7.8 pin_attempts : lecture/écriture client REFUSÉES', async () => { await assertFails(kevin.firestore().collection('pin_attempts').doc('jordan').get()); await assertFails(jordan.firestore().collection('pin_attempts').doc('jordan').set({ count: 0 })); });

  console.log('\n--- 8. isAdmin() n\'accorde rien aux sessions PIN ; reste inchangé ---');
  await check('8.1 Responsable PIN : écrire config/hotel_config (réservé admin) REFUSÉ', () => assertFails(kevin.firestore().collection('config').doc('hotel_config').set({ x: 1 })));
  await check('8.2 Administrateur : écrire config/hotel_config autorisé', () => assertSucceeds(admin.firestore().collection('config').doc('hotel_config').set({ x: 1 })));
  await check('8.3 Technicien PIN : supprimer une mission (réservé admin) REFUSÉ', () => assertFails(jordan.firestore().collection('missions').doc('m1').delete()));
  // Phase C3 : week_slots réservé aux responsables (coches dans week_slot_checks)
  // et config/checks soumis à la propriété des coches — détail : firestore_rules_c3_test.js.
  await check('8.4 week_slots : écriture technicien PIN désormais REFUSÉE (phase C3)', () => assertFails(jordan.firestore().collection('week_slots').doc('2026_W50').set({ days: {} }, { merge: true })));
  await check('8.4b week_slots : écriture responsable autorisée', () => assertSucceeds(kevin.firestore().collection('week_slots').doc('2026_W50').set({ days: {} }, { merge: true })));
  await check('8.5 config/checks : écriture technicien hors protocole de propriété REFUSÉE (phase C3)', () => assertFails(jordan.firestore().collection('config').doc('checks').set({ a: 1 }, { merge: true })));
  await check('8.6 Collection inconnue : toujours REFUSÉE', () => assertFails(kevin.firestore().collection('collection_inconnue').doc('x').set({ x: 1 })));

  console.log('\n--- 9. LOT A — Durée et révocation des sessions PIN ---');
  const ctxPin = (uid, userId, role, authTime) => testEnv.authenticatedContext(uid, Object.assign({ firebase: { sign_in_provider: 'custom' }, role, userId }, authTime === undefined ? {} : { auth_time: authTime }));
  await check('9.1 Session PIN de plus de 30 jours : lecture semaines types REFUSÉE', () => assertFails(col(ctxPin('pinuser_kevin__old', 'kevin', 'responsable', NOW_S - 31 * 24 * 3600)).doc('t0').get()));
  await check('9.2 Session PIN de 29 jours : autorisée', () => assertSucceeds(col(ctxPin('pinuser_kevin__29', 'kevin', 'responsable', NOW_S - 29 * 24 * 3600)).doc('t0').get()));
  await seed('users_private', 'alban', { pin: 'hashA', devices: { 'pinuser_alban': 1, 'pinuser_alban__ancien': 1 }, sessionsValidAfter: NOW_S + 5 });
  await check('9.3 Révocation de TOUTES les sessions (setUserRole) : jeton antérieur REFUSÉ immédiatement', () => assertFails(col(alban).doc('t0').get()));
  await check('9.4 …y compris pour modifier sa propre fiche', () => assertFails(users(alban).doc('alban').update({ pseudo: 'x' })));
  await check('9.5 Nouvelle connexion après la révocation : autorisée', () => assertSucceeds(col(ctxPin('pinuser_alban', 'alban', 'responsable', NOW_S + 6)).doc('t0').get()));
  await seed('users_private', 'kevin', { devices: { 'pinuser_kevin': 1, 'pinuser_kevin__tablette': 1, 'pinuser_kevin__phone': 1, 'pinuser_kevin__vieux': 1 }, devicesValidAfter: { 'pinuser_kevin__tablette': NOW_S + 5 } });
  await check('9.6 Fin de session d\'UN appareil (endSession) : cet appareil REFUSÉ', () => assertFails(col(ctxPin('pinuser_kevin__tablette', 'kevin', 'responsable', NOW_S)).doc('t0').get()));
  await check('9.7 …l\'autre appareil du même utilisateur reste autorisé', () => assertSucceeds(col(ctxPin('pinuser_kevin__phone', 'kevin', 'responsable', NOW_S)).doc('t0').get()));

  console.log('\n--- 10. LOT A — Fiche privée absente, session expirée ou révoquée : aucune écriture sensible ---');
  await seed('users', 'fantome', { name: 'Fantôme', role: 'responsable', rank: 'responsable' });
  const ghost = ctxPin('pinuser_fantome', 'fantome', 'responsable', NOW_S);
  await check('10.1 users_private ABSENT : lecture semaines types REFUSÉE (pinSessionValid)', () => assertFails(col(ghost).doc('t0').get()));
  await check('10.2 users_private ABSENT : création de semaine type REFUSÉE', () => assertFails(col(ghost).doc('g1').set(tpl())));
  await check('10.3 users_private ABSENT : modifier sa propre fiche REFUSÉ', () => assertFails(users(ghost).doc('fantome').update({ pseudo: 'x' })));
  await check('10.4 users_private ABSENT : créer sa fiche privée REFUSÉ', () => assertFails(priv(ghost).doc('fantome').set({ pin: 'x' })));
  const unknownDev = ctxPin('pinuser_jordan__inconnu', 'jordan', 'technicien', NOW_S);
  await check('10.4b Appareil NON enregistré (fiche privée présente) : modifier sa propre fiche REFUSÉ', () => assertFails(users(unknownDev).doc('jordan').update({ pseudo: 'x' })));
  await check('10.4c …le même utilisateur depuis son appareil enregistré : autorisé', () => assertSucceeds(users(jordan).doc('jordan').update({ pseudo: 'Jo2' })));
  const unknownResp = ctxPin('pinuser_kevin__inconnu', 'kevin', 'responsable', NOW_S);
  await check('10.4d Appareil NON enregistré (responsable) : création de semaine type REFUSÉE', () => assertFails(col(unknownResp).doc('u1').set(tpl())));
  const expired = ctxPin('pinuser_kevin__vieux', 'kevin', 'responsable', NOW_S - 31 * 24 * 3600);
  const revoked = ctxPin('pinuser_alban__ancien', 'alban', 'responsable', NOW_S);
  for (const [lbl, c, id] of [['expirée (31 jours)', expired, 'kevin'], ['révoquée (changement de rôle)', revoked, 'alban']]) {
    await check('10.5 Session ' + lbl + ' : création de semaine type REFUSÉE', () => assertFails(col(c).doc('x-' + id).set(tpl())));
    await check('10.6 Session ' + lbl + ' : modification de semaine type REFUSÉE', () => assertFails(col(c).doc('t0').update({ active: false })));
    await check('10.7 Session ' + lbl + ' : modifier sa propre fiche REFUSÉ', () => assertFails(users(c).doc(id).update({ pseudo: 'x' })));
    await check('10.8 Session ' + lbl + ' : modifier un rôle REFUSÉ', () => assertFails(users(c).doc('jordan').update({ role: 'responsable' })));
    await check('10.9 Session ' + lbl + ' : écrire users_private REFUSÉ', () => assertFails(priv(c).doc(id).set({ pin: 'x' }, { merge: true })));
  }

  await testEnv.cleanup();
  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
