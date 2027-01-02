// Tests — correctif B1 : droits Administrateur réservés aux comptes
// EXPLICITEMENT autorisés (session e-mail / mot de passe + claim mxAdmin).
// Vraies règles firestore.rules sur l'ÉMULATEUR Firestore (projet demo-*).
//
//   npx firebase emulators:exec --only firestore --project demo-maintix-admin \
//     "node tests/firestore_rules_admin_claims_test.js"
'use strict';
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label); }
async function check(label, fn) { try { await fn(); ok(label, true); } catch (e) { ok(label, false, String((e && e.message) || e).slice(0, 140)); } }
const P_DELETE = (c) => c.firestore().collection('users').doc('cible').delete();
const OWNER = 'keyzeur94460@hotmail.fr';

(async () => {
  const env = await initializeTestEnvironment({
    projectId: 'demo-maintix-admin',
    firestore: { rules: fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8'), host: '127.0.0.1', port: 8090 },
  });
  await env.clearFirestore();
  const NOW = Math.floor(Date.now() / 1000);
  await env.withSecurityRulesDisabled(async (x) => {
    const db = x.firestore();
    await db.collection('users').doc('kevin').set({ name: 'Kevin', role: 'responsable', rank: 'responsable' });
    await db.collection('users').doc('jordan').set({ name: 'Jordan', role: 'technicien', rank: 'utilisateur' });
    await db.collection('users').doc('cible').set({ name: 'Cible', role: 'technicien', rank: 'utilisateur' });
    await db.collection('users_private').doc('kevin').set({ devices: { pinuser_kevin__t1: 1 } });
    await db.collection('users_private').doc('jordan').set({ devices: { pinuser_jordan__t1: 1, pinuser_jordan__forge: 1 } });
    await db.collection('roles').doc('r1').set({ name: 'Profil' });
    await db.collection('missions').doc('m1').set({ title: 'M' });
    await db.collection('config').doc('general').set({ v: 1 });
    await db.collection('week_templates').doc('wt1').set({ name: 'S', active: true, archived: false, version: 1, order: 1, columns: [{ id: 'c' }], days: { lundi: [] } });
  });
  const pw = (uid, extra) => env.authenticatedContext(uid, Object.assign({ firebase: { sign_in_provider: 'password' } }, extra));
  const P = {
    ordinaire:            pw('u-ordinaire', { email: 'quelquun@exemple.fr' }),
    ordinaireVerifie:     pw('u-verifie', { email: 'verifie@exemple.fr', email_verified: true }),
    proprietaireSansDroit: pw('u-owner-sans', { email: OWNER, email_verified: true }),
    claimTexte:           pw('u-texte', { email: 'texte@exemple.fr', mxAdmin: 'true' }),
    autreFournisseur:     env.authenticatedContext('u-google', { email: 'g@exemple.fr', mxAdmin: true, firebase: { sign_in_provider: 'google.com' } }),
    anonymeFauxDroit:     env.authenticatedContext('anon-x', { mxAdmin: true, firebase: { sign_in_provider: 'anonymous' } }),
    pinFauxDroit:         env.authenticatedContext('pinuser_jordan__forge', { firebase: { sign_in_provider: 'custom' }, auth_time: NOW, role: 'technicien', userId: 'jordan', mxAdmin: true }),
    technicien:           env.authenticatedContext('pinuser_jordan__t1', { firebase: { sign_in_provider: 'custom' }, auth_time: NOW, role: 'technicien', userId: 'jordan' }),
    responsableKevin:     env.authenticatedContext('pinuser_kevin__t1', { firebase: { sign_in_provider: 'custom' }, auth_time: NOW, role: 'responsable', userId: 'kevin' }),
  };
  const ADMIN = pw('u-admin', { email: 'admin@maintix.local', mxAdmin: true });
  const OWNER_ADMIN = pw('u-owner', { email: OWNER, mxAdmin: true });
  const tpl = { name: 'N', active: true, archived: false, version: 1, order: 2, columns: [{ id: 'c' }], days: { mardi: [] } };
  // Opérations réservées à l'Administrateur dans les règles.
  const ADMIN_OPS = [
    ['écrire un profil de droits (roles)', (c) => c.firestore().collection('roles').doc('r1').update({ name: 'X' })],
    ['supprimer un compte (users)', (c) => P_DELETE(c)],
    ['modifier la configuration (config)', (c) => c.firestore().collection('config').doc('general').update({ v: 2 })],
    ['supprimer une mission', (c) => c.firestore().collection('missions').doc('m1').delete()],
    ['écrire la session admin (super-admin)', (c) => c.firestore().collection('config').doc('adminSession').set({ v: 2 })],
  ];

  console.log('\n--- 1. Aucun de ces profils n\'est Administrateur ---');
  const LABELS = {
    ordinaire: 'Compte e-mail ORDINAIRE', ordinaireVerifie: 'Compte e-mail ordinaire VÉRIFIÉ',
    proprietaireSansDroit: 'Adresse du propriétaire SANS claim mxAdmin', claimTexte: 'Claim mxAdmin = "true" (texte, pas booléen)',
    autreFournisseur: 'Autre fournisseur (Google) avec mxAdmin', anonymeFauxDroit: 'Session anonyme avec un faux mxAdmin',
    pinFauxDroit: 'Jeton PIN (technicien) avec un faux mxAdmin', technicien: 'Technicien PIN', responsableKevin: 'Responsable PIN (Kevin)',
  };
  // Création d'un compte : plus aucun navigateur, Administrateur compris (fonction
  // serveur createUser, tests/user_names_functions_test.js).
  const createUserDoc = (c) => c.firestore().collection('users').doc('nouveau').set({ name: 'N' });
  await check('1 Administrateur autorisé : créer un compte (users) directement → REFUSÉ', () => assertFails(createUserDoc(ADMIN)));
  for (const k of Object.keys(P)) {
    await check('1 ' + LABELS[k] + ' : créer un compte (users) → REFUSÉ', () => assertFails(createUserDoc(P[k])));
    for (const [op, fn] of ADMIN_OPS) await check('1 ' + LABELS[k] + ' : ' + op + ' → REFUSÉ', () => assertFails(fn(P[k])));
  }

  console.log('\n--- 2. Semaines types : Responsable oui, comptes non autorisés non ---');
  for (const k of ['ordinaire', 'ordinaireVerifie', 'proprietaireSansDroit', 'anonymeFauxDroit', 'technicien']) {
    await check('2 ' + LABELS[k] + ' : lecture des Semaines types REFUSÉE', () => assertFails(P[k].firestore().collection('week_templates').doc('wt1').get()));
  }
  await check('2 Responsable PIN (Kevin) : lit et crée une Semaine type (droits Responsable conservés)', async () => {
    await assertSucceeds(P.responsableKevin.firestore().collection('week_templates').doc('wt1').get());
    await assertSucceeds(P.responsableKevin.firestore().collection('week_templates').doc('k1').set(tpl));
  });

  console.log('\n--- 3. Technicien et Responsable ne peuvent pas s\'attribuer de droits ---');
  await check('3.1 Technicien : s\'attribuer le rôle responsable REFUSÉ', () => assertFails(P.technicien.firestore().collection('users').doc('jordan').update({ role: 'responsable', rank: 'responsable' })));
  // Phase A : sur sa fiche, un technicien n'écrit plus que pseudo / avatarUrl —
  // l'écriture elle-même est désormais refusée (et ne donnerait aucun droit).
  await check('3.2 Technicien : écrire un champ mxAdmin / admin dans sa fiche REFUSÉ et ne donne aucun droit (refusé pour roles ensuite)', async () => {
    await assertFails(P.technicien.firestore().collection('users').doc('jordan').update({ mxAdmin: true, admin: true }));
    await assertFails(P.technicien.firestore().collection('roles').doc('r1').update({ name: 'Y' }));
  });
  await check('3.3 Kevin : modifier le rôle d\'un technicien directement REFUSÉ', () => assertFails(P.responsableKevin.firestore().collection('users').doc('jordan').update({ role: 'responsable' })));

  console.log('\n--- 4. Administrateur EXPLICITEMENT autorisé ---');
  for (const [op, fn] of ADMIN_OPS.slice(0, 4).filter(([o]) => !/^supprimer un compte/.test(o))) await check('4 Admin autorisé (e-mail + mxAdmin) : ' + op + ' → AUTORISÉ', () => assertSucceeds(fn(ADMIN)));
  // Suppression : fonction serveur deleteUser, qui ferme aussi les sessions.
  await check('4 Admin autorisé : supprimer un compte (users) directement → REFUSÉ', () => assertFails(P_DELETE(ADMIN)));
  await check('4 Admin autorisé (autre que le propriétaire) : session admin super-admin → REFUSÉ', () => assertFails(ADMIN_OPS[4][1](ADMIN)));
  await check('4 Propriétaire AVEC mxAdmin : session admin (super-admin) → AUTORISÉ', () => assertSucceeds(ADMIN_OPS[4][1](OWNER_ADMIN)));
  await check('4 Admin autorisé : Semaines types lisibles', () => assertSucceeds(ADMIN.firestore().collection('week_templates').doc('wt1').get()));
  await check('4 Admin autorisé : users_private reste fermée (aucun accès navigateur)', () => assertFails(ADMIN.firestore().collection('users_private').doc('kevin').get()));

  console.log('\n--- 5. config/adminSession : écriture Super-admin UNIQUEMENT (document existant) ---');
  await env.withSecurityRulesDisabled(async (x) => { await x.firestore().collection('config').doc('adminSession').set({ version: 1 }); });
  const upd = (c, v) => c.firestore().collection('config').doc('adminSession').update({ version: v });
  const setMerge = (c, v) => c.firestore().collection('config').doc('adminSession').set({ version: v }, { merge: true });
  await check('5.1 Administrateur mxAdmin NON Super-admin : mise à jour REFUSÉE', () => assertFails(upd(ADMIN, 10)));
  await check('5.2 Administrateur mxAdmin NON Super-admin : écriture fusionnée REFUSÉE', () => assertFails(setMerge(ADMIN, 11)));
  await check('5.3 Compte e-mail ordinaire : REFUSÉ', () => assertFails(upd(P.ordinaire, 12)));
  await check('5.4 Compte e-mail ordinaire vérifié : REFUSÉ', () => assertFails(upd(P.ordinaireVerifie, 13)));
  await check('5.5 Adresse du propriétaire SANS mxAdmin : REFUSÉ', () => assertFails(upd(P.proprietaireSansDroit, 14)));
  await check('5.6 Responsable PIN (Kevin) : REFUSÉ', () => assertFails(upd(P.responsableKevin, 15)));
  await check('5.7 Technicien PIN : REFUSÉ', () => assertFails(upd(P.technicien, 16)));
  await check('5.8 Session anonyme : REFUSÉ', () => assertFails(upd(P.anonymeFauxDroit, 17)));
  await check('5.9 Super-admin (propriétaire + mxAdmin) : mise à jour AUTORISÉE', () => assertSucceeds(upd(OWNER_ADMIN, 20)));
  await check('5.10 Lecture inchangée : toujours libre (vérification périodique de la version par auth.js)', async () => {
    await assertSucceeds(P.technicien.firestore().collection('config').doc('adminSession').get());
    await assertSucceeds(env.unauthenticatedContext().firestore().collection('config').doc('adminSession').get());
  });
  await check('5.11 Les autres documents config restent modifiables par un Administrateur autorisé (aucune régression)', () => assertSucceeds(ADMIN.firestore().collection('config').doc('general').update({ v: 3 })));
  await check('5.12 …et toujours refusés au compte e-mail ordinaire', () => assertFails(P.ordinaire.firestore().collection('config').doc('general').update({ v: 4 })));

  await env.cleanup();
  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error('ERREUR', e); process.exit(1); });
