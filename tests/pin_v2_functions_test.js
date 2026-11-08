// Tests LOT A — fonctions serveur PIN (functions/pin-auth.js) appelées
// directement (Admin SDK réel) contre les ÉMULATEURS Firestore + Auth.
//
//   npx firebase emulators:exec --only firestore,auth --project demo-maintix-pin \
//     "node tests/pin_v2_functions_test.js"
//
// Couvre : format v2 (scrypt + sel individuel + clé secrète), anciens PIN
// (SHA-256 et en clair) convertis à la connexion, permissions de chaque
// fonction (Administrateur / responsable / technicien / anonyme / sans
// session), rôles modifiables uniquement par l'Administrateur, révocation
// (toutes sessions / cet appareil), session limitée à 30 jours, verrouillage
// plafonné à 10 minutes, échec fermé sans clé secrète. Données factices.
const path = require('path');
const crypto = require('crypto');
const FUNCTIONS_DIR = path.join(__dirname, '..', 'functions');
let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label); }
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const PEPPER = 'test-pepper-maintix-emulateur-0123456789abcdef';

(async () => {
  process.chdir(FUNCTIONS_DIR);
  process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8090';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
  process.env.GCLOUD_PROJECT = 'demo-maintix-pin';
  process.env.PIN_PEPPER = PEPPER;
  // index.js initialise Firebase Admin (projet GCLOUD_PROJECT) : le charger EN PREMIER.
  const fns = require(path.join(FUNCTIONS_DIR, 'index.js'));
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  const db = admin.firestore();
  const C = require(path.join(FUNCTIONS_DIR, 'pin-crypto.js'));
  const now = () => Math.floor(Date.now() / 1000);
  const A = {
    none: null,
    anon: { uid: 'anon-1', token: { firebase: { sign_in_provider: 'anonymous' } } },
    admin: { uid: 'admin-uid', token: { firebase: { sign_in_provider: 'password' }, email: 'admin@maintix.local', mxAdmin: true } }, // correctif B1 : Administrateur AUTORISÉ
    pin: (userId, role, opt) => ({ noDevice: !!(opt && opt.noDevice), uid: (opt && opt.uid) || ('pinuser_' + userId), token: { firebase: { sign_in_provider: 'custom' }, role, userId, auth_time: (opt && opt.authTime) || now() } }),
  };
  // Session PIN : l'appareil est enregistré comme le fait verifyPin à la connexion
  // (sauf noDevice : cas « appareil inconnu » / « fiche absente » testés exprès).
  // request.app = jeton App Check déjà vérifié par Firebase (application web Maintix).
  // 4e argument : contexte App Check explicite (null = absent) pour les tests dédiés.
  const MAINTIX_APP = { appId: '1:98524288307:web:681d2df0c7ac216caf9a46' };
  const call = async (fn, data, auth, app) => {
    if (app === undefined) app = MAINTIX_APP;
    if (auth && auth.token && auth.token.firebase && auth.token.firebase.sign_in_provider === 'custom') {
      if (!auth.noDevice) await db.collection('users_private').doc(auth.token.userId).set({ devices: { [auth.uid]: Date.now() } }, { merge: true });
      auth = { uid: auth.uid, token: auth.token };
    }
    try { return { ok: true, r: await fns[fn].run(app ? { data, auth, app } : { data, auth }) }; } catch (e) { return { ok: false, code: e.code, msg: e.message }; } };
  const priv = async (id) => ((await db.collection('users_private').doc(id).get()).data() || {});
  const reset = async () => { for (const c of ['users', 'users_private', 'pin_attempts', 'pin_attempts_by_caller', 'logs', 'roles']) { const s = await db.collection(c).get(); await Promise.all(s.docs.map(d => d.ref.delete())); } };
  const decode = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
  await reset();
  const U = [
    ['kevin', 'Kevin', 'responsable'], ['alban', 'Alban', 'responsable'],
    ['jordan', 'Jordan', 'technicien'], ['dorian', 'Dorian', 'technicien'], ['bryan', 'Bryan', 'technicien'], ['neo', 'Néo', 'technicien'],
  ];
  for (const [id, name, role] of U) await db.collection('users').doc(id).set({ name, role, rank: role === 'responsable' ? 'responsable' : 'utilisateur' });
  // Anciens formats : Kevin/Alban/Jordan en SHA-256, Dorian EN CLAIR, Bryan sans PIN, Néo : à créer.
  await db.collection('users_private').doc('kevin').set({ pin: sha('1111') });
  await db.collection('users_private').doc('alban').set({ pin: sha('8888') });
  await db.collection('users_private').doc('jordan').set({ pin: sha('2222') });
  await db.collection('users_private').doc('dorian').set({ pin: '3333' });
  await db.collection('roles').doc('electricien').set({ name: 'Électricien' });

  console.log('\n--- 1. Stockage v2 ---');
  let r = await call('initUserPin', { userId: 'neo', pin: '1234' }, A.admin);
  let p = await priv('neo');
  ok('1.1 initUserPin (Administrateur) : empreinte au format v2 scrypt', r.ok && C.isV2(p.pinHash) && /^v2\$scrypt\$16384\$8\$1\$/.test(p.pinHash), JSON.stringify(r));
  ok('1.2 Aucun PIN en clair stocké (champ historique = SHA-256 de transition)', p.pin === sha('1234') && JSON.stringify(p).indexOf('"1234"') === -1);
  await call('initUserPin', { userId: 'bryan', pin: '1234' }, A.admin);
  const pb = await priv('bryan');
  ok('1.3 Même PIN (1234) pour deux comptes ⇒ deux empreintes DIFFÉRENTES (sel individuel)', pb.pinHash !== p.pinHash);
  ok('1.4 L\'empreinte ne dépend pas que du PIN : sans la clé secrète, impossible de la vérifier', !(await C.verifyV2('1234', p.pinHash, 'autre-cle-secrete-0123456789abcdef-xyz')));
  r = await call('verifyPin', { userId: 'neo', pin: '1234' }, A.anon);
  ok('1.5 verifyPin accepte le PIN v2', r.ok && !!r.r.token);
  r = await call('verifyPin', { userId: 'neo', pin: '9999' }, A.anon);
  ok('1.6 verifyPin refuse un mauvais PIN (« PIN incorrect. »)', !r.ok && r.code === 'permission-denied' && r.msg === 'PIN incorrect.');
  ok('1.7 La réponse ne contient ni PIN ni empreinte (jeton seulement)', (await call('verifyPin', { userId: 'neo', pin: '1234' }, A.anon)).r && Object.keys((await call('verifyPin', { userId: 'neo', pin: '1234' }, A.anon)).r).join() === 'token');

  console.log('\n--- 2. Anciens PIN convertis à la connexion ---');
  r = await call('verifyPin', { userId: 'jordan', pin: '2222' }, A.anon);
  p = await priv('jordan');
  ok('2.1 Ancienne empreinte SHA-256 : connexion OK', r.ok);
  ok('2.2 …convertie en v2, ancienne empreinte SHA-256 conservée (retour arrière)', C.isV2(p.pinHash) && p.pin === sha('2222'));
  r = await call('verifyPin', { userId: 'dorian', pin: '3333' }, A.anon);
  p = await priv('dorian');
  ok('2.3 Ancien PIN EN CLAIR : connexion OK', r.ok);
  ok('2.4 …converti en v2 et le PIN en clair a DISPARU (remplacé par son SHA-256)', C.isV2(p.pinHash) && p.pin === sha('3333') && p.pin !== '3333');
  ok('2.5 Après conversion : le bon PIN marche (v2), un mauvais est refusé', (await call('verifyPin', { userId: 'dorian', pin: '3333' }, A.anon)).ok && !(await call('verifyPin', { userId: 'dorian', pin: '3334' }, A.anon)).ok);

  console.log('\n--- 3. Jeton d\'identité ---');
  r = await call('verifyPin', { userId: 'kevin', pin: '1111', deviceId: 'tabletteA1234' }, A.anon);
  const claims = decode(r.r.token);
  ok('3.1 Jeton : uid par appareil, rôle et userId posés par le serveur', claims.uid === 'pinuser_kevin__tabletteA1234' && claims.claims.role === 'responsable' && claims.claims.userId === 'kevin', JSON.stringify(claims));
  ok('3.2 Appareil enregistré côté serveur (pour la révocation)', !!((await priv('kevin')).devices || {})['pinuser_kevin__tabletteA1234']);
  ok('3.3 deviceId invalide ignoré (uid par défaut)', decode((await call('verifyPin', { userId: 'kevin', pin: '1111', deviceId: 'x' }, A.anon)).r.token).uid === 'pinuser_kevin');

  console.log('\n--- 4. setOwnPin ---');
  ok('4.1 Sans session / anonyme : refusé', !(await call('setOwnPin', { currentPin: '2222', newPin: '2468' }, A.anon)).ok && !(await call('setOwnPin', { currentPin: '2222', newPin: '2468' }, A.none)).ok);
  r = await call('setOwnPin', { currentPin: '0000', newPin: '2468' }, A.pin('jordan', 'technicien'));
  ok('4.2 PIN actuel faux : refusé (et compté)', !r.ok && r.code === 'permission-denied' && ((await db.collection('pin_attempts').doc('jordan').get()).data() || {}).count === 1);
  r = await call('setOwnPin', { currentPin: '2222', newPin: '2468' }, A.pin('jordan', 'technicien'));
  ok('4.3 PIN actuel correct : nouveau PIN enregistré', r.ok && (await call('verifyPin', { userId: 'jordan', pin: '2468' }, A.anon)).ok && !(await call('verifyPin', { userId: 'jordan', pin: '2222' }, A.anon)).ok);
  r = await call('setOwnPin', { currentPin: '2468', newPin: '1357' }, A.pin('jordan', 'technicien', { authTime: now() - 31 * 24 * 3600 }));
  ok('4.4 Session de plus de 30 jours : refusée', !r.ok && r.code === 'unauthenticated');
  ok('4.5 Un technicien ne change que SON PIN (userId du jeton, jamais un paramètre)', (await call('setOwnPin', { currentPin: '2468', newPin: '1357', userId: 'kevin' }, A.pin('jordan', 'technicien'))).ok && (await call('verifyPin', { userId: 'kevin', pin: '1111' }, A.anon)).ok);

  console.log('\n--- 5. resetUserPin ---');
  ok('5.1 Administrateur : réinitialise un responsable', (await call('resetUserPin', { userId: 'alban', pin: '8889' }, A.admin)).ok && (await call('verifyPin', { userId: 'alban', pin: '8889' }, A.anon)).ok);
  await db.collection('pin_attempts').doc('dorian').set({ count: 0, lockoutLevel: 1, lockedUntilMs: Date.now() + 600000 });
  ok('5.2 Responsable (Kevin) : réinitialise un technicien ET lève son verrouillage', (await call('resetUserPin', { userId: 'dorian', pin: '4444' }, A.pin('kevin', 'responsable'))).ok && !(await db.collection('pin_attempts').doc('dorian').get()).exists && (await call('verifyPin', { userId: 'dorian', pin: '4444' }, A.anon)).ok);
  r = await call('resetUserPin', { userId: 'alban', pin: '0000' }, A.pin('kevin', 'responsable'));
  ok('5.3 Responsable → AUTRE responsable : refusé', !r.ok && r.code === 'permission-denied');
  ok('5.4 Technicien : refusé', !(await call('resetUserPin', { userId: 'dorian', pin: '0000' }, A.pin('jordan', 'technicien'))).ok);
  ok('5.5 Anonyme / sans session : refusé', !(await call('resetUserPin', { userId: 'dorian', pin: '0000' }, A.anon)).ok && !(await call('resetUserPin', { userId: 'dorian', pin: '0000' }, A.none)).ok);
  ok('5.6 Faux « responsable » (claim responsable, fiche technicien) : refusé', !(await call('resetUserPin', { userId: 'dorian', pin: '0000' }, A.pin('jordan', 'responsable'))).ok);
  ok('5.7 Journal sans PIN : action tracée, aucune valeur de PIN', (await db.collection('logs').where('action', '==', 'pin_reset').get()).docs.every(d => !/\d{4}/.test(d.data().taskText)));

  console.log('\n--- 6. initUserPin ---');
  r = await call('initUserPin', { userId: 'dorian', pin: '5555' }, A.admin);
  ok('6.1 Compte ayant déjà un PIN : « already-exists » (jamais d\'écrasement)', !r.ok && r.code === 'already-exists' && (await call('verifyPin', { userId: 'dorian', pin: '4444' }, A.anon)).ok);
  await db.collection('users').doc('zoe').set({ name: 'Zoé', role: 'technicien', rank: 'utilisateur' });
  ok('6.2 Responsable : PIN initial d\'un nouveau technicien', (await call('initUserPin', { userId: 'zoe', pin: '6060' }, A.pin('kevin', 'responsable'))).ok);
  ok('6.3 Technicien : refusé', !(await call('initUserPin', { userId: 'zoe', pin: '7070' }, A.pin('jordan', 'technicien'))).ok);

  console.log('\n--- 7. setUserRole (Administrateur uniquement) + révocation ---');
  ok('7.1 Technicien : refusé', (await call('setUserRole', { userId: 'jordan', role: 'responsable' }, A.pin('jordan', 'technicien'))).code === 'permission-denied');
  ok('7.2 Responsable : refusé (même pour un technicien)', (await call('setUserRole', { userId: 'dorian', role: 'responsable' }, A.pin('kevin', 'responsable'))).code === 'permission-denied');
  ok('7.3 Anonyme : refusé', (await call('setUserRole', { userId: 'jordan', role: 'responsable' }, A.anon)).code === 'permission-denied');
  ok('7.4 Profil de permissions inconnu : refusé', (await call('setUserRole', { userId: 'kevin', role: 'responsable', roleId: 'inconnu' }, A.admin)).code === 'invalid-argument');
  await admin.auth().createUser({ uid: 'pinuser_kevin__tabletteA1234' }).catch(() => {});
  const before = (await admin.auth().getUser('pinuser_kevin__tabletteA1234')).tokensValidAfterTime;
  const authBefore = now() - 5;
  await new Promise(res => setTimeout(res, 1100));
  const revokeCallMs = Date.now();
  r = await call('setUserRole', { userId: 'kevin', role: 'technicien', roleId: 'electricien' }, A.admin);
  const kdoc = (await db.collection('users').doc('kevin').get()).data();
  ok('7.5 Administrateur : Kevin rétrogradé (role, rank, roleId)', r.ok && kdoc.role === 'technicien' && kdoc.rank === 'utilisateur' && kdoc.roleId === 'electricien', JSON.stringify(r));
  const after = (await admin.auth().getUser('pinuser_kevin__tabletteA1234')).tokensValidAfterTime;
  ok('7.6 Jetons de rafraîchissement de ses appareils RÉVOQUÉS (Firebase Auth : date de validité posée au moment de l\'appel)', !!after && new Date(after).getTime() >= Math.floor(revokeCallMs / 1000) * 1000, before + ' → ' + after);
  ok('7.7 Date de révocation enregistrée (lue par les règles)', ((await priv('kevin')).sessionsValidAfter || 0) > authBefore);
  r = await call('resetUserPin', { userId: 'dorian', pin: '1212' }, A.pin('kevin', 'responsable', { uid: 'pinuser_kevin__tabletteA1234', authTime: authBefore }));
  ok('7.8 Ancienne session de Kevin (jeton émis avant) : refusée IMMÉDIATEMENT', !r.ok && r.code === 'unauthenticated', r.code);
  r = await call('verifyPin', { userId: 'kevin', pin: '1111' }, A.anon);
  ok('7.9 Reconnexion de Kevin : nouveau jeton avec le NOUVEAU rôle (technicien)', r.ok && decode(r.r.token).claims.role === 'technicien');
  await call('setUserRole', { userId: 'kevin', role: 'responsable' }, A.admin);
  ok('7.10 Rétabli responsable par l\'Administrateur (roleId retiré)', (await db.collection('users').doc('kevin').get()).data().role === 'responsable' && (await db.collection('users').doc('kevin').get()).data().roleId === undefined);

  console.log('\n--- 8. endSession (cet appareil seulement) ---');
  const t0 = now() - 2;
  r = await call('endSession', {}, A.pin('alban', 'responsable', { uid: 'pinuser_alban__phone12345', authTime: t0 }));
  ok('8.1 endSession : appareil révoqué côté serveur', r.ok && r.r.revoked && (((await priv('alban')).devicesValidAfter || {})['pinuser_alban__phone12345'] || 0) > t0);
  ok('8.2 Même appareil, ancien jeton : refusé ensuite', (await call('resetUserPin', { userId: 'dorian', pin: '1313' }, A.pin('alban', 'responsable', { uid: 'pinuser_alban__phone12345', authTime: t0 }))).code === 'unauthenticated');
  ok('8.3 AUTRE appareil d\'Alban : toujours valide', (await call('resetUserPin', { userId: 'dorian', pin: '1313' }, A.pin('alban', 'responsable', { uid: 'pinuser_alban__tablet9999', authTime: t0 }))).ok);
  ok('8.4 Session anonyme : sans effet', (await call('endSession', {}, A.anon)).r.revoked === false);

  console.log('\n--- 9. Verrouillage plafonné à 10 minutes ---');
  for (let i = 0; i < 5; i++) await call('verifyPin', { userId: 'bryan', pin: '000' + i }, A.anon);
  r = await call('verifyPin', { userId: 'bryan', pin: '1234' }, A.anon);
  ok('9.1 Après 5 échecs : verrouillé, même le bon PIN refusé', !r.ok && r.code === 'resource-exhausted');
  await db.collection('pin_attempts').doc('bryan').set({ count: 4, lockoutLevel: 12, lockedUntilMs: 0 });
  await call('verifyPin', { userId: 'bryan', pin: '9999' }, A.anon);
  const lk = (await db.collection('pin_attempts').doc('bryan').get()).data();
  ok('9.2 Même après 12 verrouillages successifs : durée ≤ 10 minutes', lk.lockedUntilMs - Date.now() <= 600000 && lk.lockedUntilMs - Date.now() > 590000, String(lk.lockedUntilMs - Date.now()));
  await db.collection('pin_attempts').doc('bryan').set({ count: 0, lockoutLevel: 12, lockedUntilMs: Date.now() - 1 });
  ok('9.3 Verrou expiré : le bon PIN passe et remet le compteur à zéro', (await call('verifyPin', { userId: 'bryan', pin: '1234' }, A.anon)).ok && !(await db.collection('pin_attempts').doc('bryan').get()).exists);
  const e1 = await call('verifyPin', { userId: 'inconnu', pin: '1234' }, A.anon), e2 = await call('verifyPin', { userId: 'neo', pin: '0000' }, A.anon);
  ok('9.4 Compte inconnu et mauvais PIN : erreurs identiques (aucune énumération)', e1.code === e2.code && e1.msg === e2.msg);

  console.log('\n--- 12. App Check (Lot A.1) : piloté par APP_CHECK_ENFORCE ---');
  const I = require(path.join(FUNCTIONS_DIR, 'pin-auth.js'))._internals;
  ok('12.1 Configuration : enforceAppCheck = paramètre APP_CHECK_ENFORCE (fonctions avec et sans secret), défaut false', I.CALL_OPTS.enforceAppCheck === I.APP_CHECK_ENFORCE && I.APP_OPTS.enforceAppCheck === I.APP_CHECK_ENFORCE && I.APP_CHECK_ENFORCE.name === 'APP_CHECK_ENFORCE');
  const savedEnforce = process.env.APP_CHECK_ENFORCE;
  delete process.env.APP_CHECK_ENFORCE;
  const noAc = await call('verifyPin', { userId: 'inconnu12', pin: '0000' }, A.anon, null);
  ok('12.1b NON imposé (défaut) : requête sans jeton App Check traitée normalement (ici : mauvais PIN → « PIN incorrect. »)', !noAc.ok && noAc.code === 'permission-denied' && noAc.msg === 'PIN incorrect.', noAc.code + ':' + noAc.msg);
  process.env.APP_CHECK_ENFORCE = 'true'; // imposé pour les contrôles 12.2 à 12.4
  const SIX = [
    ['verifyPin', { userId: 'jordan', pin: '0000' }, A.anon],
    ['setOwnPin', { currentPin: '0000', newPin: '2468' }, A.pin('jordan', 'technicien')],
    ['resetUserPin', { userId: 'dorian', pin: '1616' }, A.admin],
    ['initUserPin', { userId: 'fantome3', pin: '1616' }, A.admin],
    ['setUserRole', { userId: 'jordan', role: 'technicien' }, A.admin],
    ['endSession', {}, A.pin('jordan', 'technicien', { uid: 'pinuser_jordan__ac12' })],
  ];
  const dorianBefore = (await priv('dorian')).pinHash;
  for (const [fn, data, auth] of SIX) {
    const none = await call(fn, data, auth, null);
    const other = await call(fn, data, auth, { appId: '1:000000000000:web:autre-application' });
    const empty = await call(fn, data, auth, {});
    const refused = (x) => !x.ok && x.code === 'unauthenticated' && /App Check/.test(x.msg);
    ok('12.2 ' + fn + ' : sans jeton App Check REFUSÉ, jeton d\'une autre application REFUSÉ, jeton sans application REFUSÉ', refused(none) && refused(other) && refused(empty), [none, other, empty].map(x => x.code + ':' + x.msg).join(' | '));
  }
  ok('12.3 Aucune de ces requêtes refusées n\'a produit d\'effet (PIN de Dorian inchangé, aucun compte créé)', (await priv('dorian')).pinHash === dorianBefore && !(await db.collection('users_private').doc('fantome3').get()).exists);
  const withApp = await call('resetUserPin', { userId: 'dorian', pin: '1616' }, A.admin);
  ok('12.4 Même requête AVEC le jeton App Check de Maintix : acceptée (autres conditions réunies)', withApp.ok && (await call('verifyPin', { userId: 'dorian', pin: '1616' }, A.anon)).ok);
  if (savedEnforce === undefined) delete process.env.APP_CHECK_ENFORCE; else process.env.APP_CHECK_ENFORCE = savedEnforce;

  console.log('\n--- 11. Session inconnue, expirée ou révoquée : aucune action sensible ---');
  await db.collection('users').doc('fantome').set({ name: 'Fantôme', role: 'responsable', rank: 'responsable' });
  const sens = async (auth) => [
    (await call('setOwnPin', { currentPin: '1111', newPin: '2468' }, auth)).code,
    (await call('resetUserPin', { userId: 'dorian', pin: '1414' }, auth)).code,
    (await call('initUserPin', { userId: 'fantome2', pin: '1414' }, auth)).code,
  ];
  // Kevin (responsable valide, fiche privée présente) depuis un appareil jamais enregistré :
  // le refus doit venir de l'appareil (motif exact vérifié), pas d'une autre condition.
  const unk = A.pin('kevin', 'responsable', { uid: 'pinuser_kevin__inconnu', noDevice: true });
  const unkRes = [await call('setOwnPin', { currentPin: '1111', newPin: '2468' }, unk), await call('resetUserPin', { userId: 'dorian', pin: '1414' }, unk), await call('initUserPin', { userId: 'fantome2', pin: '1414' }, unk)];
  ok('11.0 Appareil NON enregistré (fiche privée présente) : setOwnPin, resetUserPin, initUserPin REFUSÉS (« Appareil inconnu »)', unkRes.every(x => x.code === 'unauthenticated' && /Appareil inconnu/.test(x.msg)), unkRes.map(x => x.code + ':' + x.msg).join(' | '));
  ok('11.0b …le même Kevin depuis un appareil enregistré : autorisé', (await call('resetUserPin', { userId: 'dorian', pin: '1515' }, A.pin('kevin', 'responsable', { uid: 'pinuser_kevin__connu' }))).ok);
  let codes;
  codes = await sens(A.pin('fantome', 'responsable', { noDevice: true }));
  ok('11.1 Fiche privée users_private ABSENTE : setOwnPin, resetUserPin, initUserPin REFUSÉS', codes.every(c => c === 'unauthenticated') && !(await db.collection('users_private').doc('fantome').get()).exists, codes.join());
  codes = await sens(A.pin('kevin', 'responsable', { authTime: now() - 31 * 24 * 3600 }));
  ok('11.2 Session de plus de 30 jours : les trois REFUSÉES', codes.every(c => c === 'unauthenticated'), codes.join());
  await db.collection('users_private').doc('alban').set({ sessionsValidAfter: now() + 5 }, { merge: true });
  codes = await sens(A.pin('alban', 'responsable', { authTime: now() }));
  ok('11.3 Toutes les sessions révoquées (changement de rôle) : les trois REFUSÉES', codes.every(c => c === 'unauthenticated'), codes.join());
  await db.collection('users_private').doc('alban').set({ sessionsValidAfter: 0 }, { merge: true });
  const dorianAfter = await call('verifyPin', { userId: 'dorian', pin: '1414' }, A.anon);
  ok('11.4 Aucune de ces tentatives n\'a modifié un PIN', !dorianAfter.ok);

  console.log('\n--- 10. Échec fermé sans clé secrète ---');
  delete process.env.PIN_PEPPER;
  r = await call('verifyPin', { userId: 'neo', pin: '1234' }, A.anon);
  ok('10.1 Clé secrète absente : connexion refusée (failed-precondition), jamais un repli faible', !r.ok && r.code === 'failed-precondition');
  process.env.PIN_PEPPER = 'trop-court';
  ok('10.2 Clé secrète trop courte : refusée aussi', (await call('verifyPin', { userId: 'neo', pin: '1234' }, A.anon)).code === 'failed-precondition');
  process.env.PIN_PEPPER = PEPPER;
  const emuHost = process.env.FIRESTORE_EMULATOR_HOST, fnEmu = process.env.FUNCTIONS_EMULATOR;
  delete process.env.FIRESTORE_EMULATOR_HOST; delete process.env.FUNCTIONS_EMULATOR;
  let testKeyCode = null; try { C.assertPepper(PEPPER); } catch (e) { testKeyCode = e.code; }
  let realKeyOk = true; try { C.assertPepper('cle-reelle-' + 'x'.repeat(40)); } catch (e) { realKeyOk = false; }
  process.env.FIRESTORE_EMULATOR_HOST = emuHost; if (fnEmu !== undefined) process.env.FUNCTIONS_EMULATOR = fnEmu;
  ok('10.3 Clé de TEST hors émulateur (production) : REFUSÉE', testKeyCode === 'pepper-test-in-production', String(testKeyCode));
  ok('10.4 Clé réelle hors émulateur : acceptée', realKeyOk);
  ok('10.5 Clé de test sur émulateur : acceptée (tests)', (() => { try { C.assertPepper(PEPPER); return true; } catch (e) { return false; } })());

  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
