// Tests — correctif B1 : fonctions sensibles (setUserRole, resetUserPin,
// initUserPin) appelées DIRECTEMENT en HTTP (même chemin qu'un script ou un
// outil externe, sans l'application) sur les ÉMULATEURS Functions + Auth +
// Firestore, avec de VRAIS comptes de l'émulateur Auth. Données factices.
//
//   (clé de test dans functions/.secret.local, ignorée par Git, supprimée après)
//   npx firebase emulators:exec --only functions,firestore,auth --project demo-maintix-pin \
//     "node tests/admin_authz_functions_test.js"
// App Check : non imposé (défaut) — ce test porte sur les droits.
'use strict';
const path = require('path');
const crypto = require('crypto');
const FUNCTIONS_DIR = path.join(__dirname, '..', 'functions');
const PROJECT = 'demo-maintix-pin';
const FN_BASE = 'http://127.0.0.1:5002/' + PROJECT + '/europe-west1/';
const AUTH_BASE = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/';
const TOKEN_URL = 'http://127.0.0.1:9099/securetoken.googleapis.com/v1/token?key=fake-api-key';
const OWNER = 'keyzeur94460@hotmail.fr';
let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label); }
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

async function callFn(fn, data, idToken) {
  const headers = { 'Content-Type': 'application/json' };
  if (idToken) headers.Authorization = 'Bearer ' + idToken;
  const res = await fetch(FN_BASE + fn, { method: 'POST', headers, body: JSON.stringify({ data: data || {} }) });
  let body = {}; try { body = await res.json(); } catch (e) {}
  return { http: res.status, result: body.result, status: body.error && body.error.status, message: body.error && body.error.message };
}
async function authRest(op, body) {
  const res = await fetch(AUTH_BASE + op + '?key=fake-api-key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ returnSecureToken: true }, body)) });
  const j = await res.json(); if (!j.idToken) throw new Error(op + ' : ' + JSON.stringify(j)); return j;
}
async function refreshId(refreshToken) {
  const res = await fetch(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(refreshToken) });
  const j = await res.json(); if (!j.id_token) throw new Error('refresh : ' + JSON.stringify(j)); return j.id_token;
}

(async () => {
  process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8090';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
  process.env.GCLOUD_PROJECT = PROJECT;
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  admin.initializeApp({ projectId: PROJECT });
  const db = admin.firestore();
  for (const c of ['users', 'users_private', 'pin_attempts', 'pin_attempts_by_caller', 'logs']) { const s = await db.collection(c).get(); await Promise.all(s.docs.map(d => d.ref.delete())); }
  const U = [['jordan', 'technicien', '2222'], ['kevin', 'responsable', '1111'], ['alban', 'responsable', '8888'], ['neo', 'technicien', null]];
  for (const [id, role, pin] of U) {
    await db.collection('users').doc(id).set({ name: id, role, rank: role === 'responsable' ? 'responsable' : 'utilisateur' });
    if (pin) await db.collection('users_private').doc(id).set({ pin: sha(pin) });
  }
  const mk = async (uid, email, extra) => {
    await admin.auth().deleteUser(uid).catch(() => {});
    await admin.auth().createUser(Object.assign({ uid, email, password: 'mot-de-passe-test' }, extra || {}));
  };
  // Comptes e-mail de l'émulateur (fictifs).
  await mk('b1-ordinaire', 'ordinaire@exemple.fr');
  await mk('b1-verifie', 'verifie@exemple.fr', { emailVerified: true });
  await mk('b1-owner-sans', OWNER, { emailVerified: true });
  await mk('b1-admin', 'admin-b1@maintix.local');
  await admin.auth().setCustomUserClaims('b1-admin', { mxAdmin: true }); // désignation explicite (comme set-admin-claim.js)
  await mk('b1-texte', 'texte@exemple.fr');
  await admin.auth().setCustomUserClaims('b1-texte', { mxAdmin: 'true' });
  const pwId = async (email) => (await authRest('accounts:signInWithPassword', { email, password: 'mot-de-passe-test' })).idToken;
  const T = {
    'Compte e-mail ORDINAIRE': await pwId('ordinaire@exemple.fr'),
    'Compte e-mail ordinaire VÉRIFIÉ': await pwId('verifie@exemple.fr'),
    'Adresse du propriétaire SANS claim mxAdmin': await pwId(OWNER),
    'Claim mxAdmin texte « true »': await pwId('texte@exemple.fr'),
  };
  // Session anonyme portant un faux claim mxAdmin (posé par l'Admin SDK, jeton rafraîchi).
  const anon = await authRest('accounts:signUp', {});
  await admin.auth().setCustomUserClaims(anon.localId, { mxAdmin: true });
  T['Session anonyme avec mxAdmin'] = await refreshId(anon.refreshToken);
  const anonPlain = (await authRest('accounts:signUp', {})).idToken;
  // Jeton PIN forgé portant mxAdmin (même un jeton signé par le serveur ne doit pas suffire).
  const forged = await admin.auth().createCustomToken('pinuser_jordan__forge01', { role: 'technicien', userId: 'jordan', mxAdmin: true });
  T['Jeton PIN avec mxAdmin'] = (await authRest('accounts:signInWithCustomToken', { token: forged })).idToken;
  // Vraies sessions PIN via verifyPin (HTTP).
  const pinSession = async (userId, pin, dev) => {
    const r = await callFn('verifyPin', { userId, pin, deviceId: dev }, anonPlain);
    if (!(r.result && r.result.token)) throw new Error('verifyPin ' + userId + ' : ' + JSON.stringify(r));
    return (await authRest('accounts:signInWithCustomToken', { token: r.result.token })).idToken;
  };
  T['Technicien PIN'] = await pinSession('jordan', '2222', 'tabletteB1j1');
  T['Responsable PIN (Kevin)'] = await pinSession('kevin', '1111', 'tabletteB1k1');
  const ADMIN_ID = await pwId('admin-b1@maintix.local');
  const privOf = async (id) => ((await db.collection('users_private').doc(id).get()).data() || {});
  const roleOf = async (id) => ((await db.collection('users').doc(id).get()).data() || {}).role;

  console.log('\n--- 1. Pur : politique _isTrustedAdmin (functions/pin-auth.js) ---');
  const I = require(path.join(FUNCTIONS_DIR, 'pin-auth.js'))._internals;
  const tk = (p, c) => Object.assign({ firebase: { sign_in_provider: p } }, c || {});
  ok('1.1 password + mxAdmin === true → Administrateur', I._isTrustedAdmin(tk('password', { mxAdmin: true })) === true);
  ok('1.2 password sans claim, même vérifié / adresse du propriétaire → NON', !I._isTrustedAdmin(tk('password', { email_verified: true, email: OWNER })));
  ok('1.3 mxAdmin "true" (texte) → NON', !I._isTrustedAdmin(tk('password', { mxAdmin: 'true' })));
  ok('1.4 custom / anonymous / google.com avec mxAdmin → NON', ['custom', 'anonymous', 'google.com'].every(p => !I._isTrustedAdmin(tk(p, { mxAdmin: true }))));
  ok('1.5 _caller : compte e-mail ordinaire → « ordinary » (aucun droit)', I._caller({ auth: { uid: 'x', token: tk('password', { email: 'a@b.c' }) } }).kind === 'ordinary');

  console.log('\n--- 2. Appels DIRECTS refusés pour tout compte non autorisé ---');
  const kevinPrivBefore = JSON.stringify((await privOf('kevin')).pinHash || (await privOf('kevin')).pin);
  for (const [label, id] of Object.entries(T)) {
    const a = await callFn('setUserRole', { userId: 'jordan', role: 'responsable' }, id);
    ok('2 ' + label + ' : setUserRole (promouvoir un technicien) REFUSÉ', a.http !== 200 && a.status === 'PERMISSION_DENIED', a.status + ':' + a.message);
    const b = await callFn('resetUserPin', { userId: 'kevin', pin: '4321' }, id);
    ok('2 ' + label + ' : resetUserPin du compte de Kevin (prise de contrôle) REFUSÉ', b.http !== 200 && ['PERMISSION_DENIED', 'UNAUTHENTICATED'].includes(b.status), b.status + ':' + b.message);
    if (label !== 'Responsable PIN (Kevin)') {
      const c = await callFn('initUserPin', { userId: 'neo', pin: '5656' }, id);
      ok('2 ' + label + ' : initUserPin REFUSÉ', c.http !== 200 && ['PERMISSION_DENIED', 'UNAUTHENTICATED'].includes(c.status), c.status + ':' + c.message);
    }
  }
  const noAuth = await callFn('setUserRole', { userId: 'jordan', role: 'responsable' }, null);
  ok('2 Sans aucune session : setUserRole REFUSÉ', noAuth.http !== 200, noAuth.status + ':' + noAuth.message);
  ok('2 Aucun effet : Jordan toujours technicien, PIN de Kevin inchangé, Neo sans PIN', (await roleOf('jordan')) === 'technicien' && JSON.stringify((await privOf('kevin')).pinHash || (await privOf('kevin')).pin) === kevinPrivBefore && !(await privOf('neo')).pinHash);

  console.log('\n--- 3. Droits Responsable de Kevin conservés (périmètre inchangé) ---');
  let r = await callFn('resetUserPin', { userId: 'jordan', pin: '2468' }, T['Responsable PIN (Kevin)']);
  ok('3.1 Kevin réinitialise le PIN d\'un TECHNICIEN : autorisé', r.http === 200 && r.result && r.result.ok === true, JSON.stringify(r));
  r = await callFn('resetUserPin', { userId: 'alban', pin: '9090' }, T['Responsable PIN (Kevin)']);
  ok('3.2 Kevin réinitialise le PIN d\'un autre RESPONSABLE : refusé (Administrateur seulement)', r.status === 'PERMISSION_DENIED', r.status + ':' + r.message);
  r = await callFn('initUserPin', { userId: 'neo', pin: '5656' }, T['Responsable PIN (Kevin)']);
  ok('3.3 Kevin définit le premier PIN d\'un technicien : autorisé', r.http === 200 && r.result && r.result.ok === true, JSON.stringify(r));

  console.log('\n--- 4. Administrateur EXPLICITEMENT autorisé ---');
  r = await callFn('resetUserPin', { userId: 'alban', pin: '9090' }, ADMIN_ID);
  ok('4.1 Admin autorisé : resetUserPin d\'un responsable → AUTORISÉ', r.http === 200 && r.result && r.result.ok === true, JSON.stringify(r));
  r = await callFn('setUserRole', { userId: 'jordan', role: 'technicien' }, ADMIN_ID);
  ok('4.2 Admin autorisé : setUserRole → AUTORISÉ', r.http === 200 && r.result && r.result.ok === true, JSON.stringify(r));

  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
