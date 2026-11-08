// Tests LOT A.1 — App Check sur les six fonctions PIN, par de VRAIES requêtes
// HTTP « callable » vers l'émulateur Functions (même chemin que le navigateur :
// en-têtes Authorization + X-Firebase-AppCheck, vérification par le SDK
// firebase-functions avec enforceAppCheck, puis contrôle _assertAppCheck).
// Données factices, projet de démonstration : jamais la production.
//
//   (clé de test dans functions/.secret.local, fichier ignoré par Git, supprimé après)
//   npx firebase emulators:exec --only functions,firestore,auth --project demo-maintix-pin \
//     "node tests/app_check_functions_test.js"
//
// LIMITE DE L'ÉMULATEUR : il ne vérifie pas la SIGNATURE des jetons (App Check
// comme Auth) — il les décode seulement (option skipTokenVerification). Un jeton
// bien formé pour l'application Maintix y est donc accepté sans signature
// Google ; en production, le SDK Admin vérifie la signature, l'émetteur et
// l'expiration. Ce test prouve : présence obligatoire du jeton, refus des jetons
// mal formés ou destinés à une autre application, protection des six fonctions,
// et que les contrôles de session restent appliqués une fois App Check passé.
const path = require('path');
const crypto = require('crypto');
const FUNCTIONS_DIR = path.join(__dirname, '..', 'functions');
const PROJECT = 'demo-maintix-pin';
const FN_BASE = 'http://127.0.0.1:5002/' + PROJECT + '/europe-west1/';
const AUTH_BASE = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/';
const MAINTIX_APP_ID = '1:98524288307:web:681d2df0c7ac216caf9a46';
let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label); }
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const nowS = () => Math.floor(Date.now() / 1000);
// Jeton au FORMAT App Check (JWT) pour une application donnée — non signé par Google.
const appToken = (appId) => b64u({ alg: 'RS256', typ: 'JWT', kid: 'test' }) + '.' + b64u({
  sub: appId, iss: 'https://firebaseappcheck.googleapis.com/98524288307',
  aud: ['projects/98524288307', 'projects/' + PROJECT], iat: nowS(), exp: nowS() + 3600,
}) + '.c2lnbmF0dXJlLW5vbi12ZXJpZmllZQ';
const VALID = appToken(MAINTIX_APP_ID);
const OTHER_APP = appToken('1:000000000000:web:autre-application');
const MALFORMED = 'pas-un-jeton-app-check';

async function callFn(fn, data, idToken, appCheck) {
  const headers = { 'Content-Type': 'application/json' };
  if (idToken) headers.Authorization = 'Bearer ' + idToken;
  if (appCheck) headers['X-Firebase-AppCheck'] = appCheck;
  const res = await fetch(FN_BASE + fn, { method: 'POST', headers, body: JSON.stringify({ data: data || {} }) });
  let body = {}; try { body = await res.json(); } catch (e) {}
  return { http: res.status, result: body.result, status: body.error && body.error.status, message: body.error && body.error.message };
}
async function authRest(op, body) {
  const res = await fetch(AUTH_BASE + op + '?key=fake-api-key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ returnSecureToken: true }, body)) });
  const j = await res.json(); if (!j.idToken) throw new Error(op + ' : ' + JSON.stringify(j)); return j.idToken;
}
// Refus App Check : par Firebase (jeton absent/invalide : « Unauthenticated ») ou
// par _assertAppCheck (jeton d'une autre application / sans application).
const appCheckRefused = (r) => r.http === 401 && r.status === 'UNAUTHENTICATED' && (/^Unauthenticated$/.test(r.message) || /App Check/.test(r.message));
const notAppCheckRefusal = (r) => !(r.http === 401 && (/^Unauthenticated$/.test(r.message || '') || /App Check/.test(r.message || '')));

(async () => {
  process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8090';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
  process.env.GCLOUD_PROJECT = PROJECT;
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  admin.initializeApp({ projectId: PROJECT });
  const db = admin.firestore();
  for (const c of ['users', 'users_private', 'pin_attempts', 'pin_attempts_by_caller', 'logs']) { const s = await db.collection(c).get(); await Promise.all(s.docs.map(d => d.ref.delete())); }
  const U = [['jordan', 'technicien', '2222'], ['dorian', 'technicien', '3333'], ['kevin', 'responsable', '1111'], ['neo', 'technicien', null], ['fantome', 'responsable', null]];
  for (const [id, role, pin] of U) {
    await db.collection('users').doc(id).set({ name: id, role, rank: role === 'responsable' ? 'responsable' : 'utilisateur' });
    if (pin) await db.collection('users_private').doc(id).set({ pin: sha(pin) });
  }
  const anonId = await authRest('accounts:signUp', {});
  await admin.auth().createUser({ uid: 'admin-ac', email: 'admin-ac@maintix.local', password: 'mot-de-passe-test' }).catch(() => {});
  await admin.auth().setCustomUserClaims('admin-ac', { mxAdmin: true }); // correctif B1 : Administrateur AUTORISÉ (claim posé par l'Admin SDK, comme set-admin-claim.js)
  const adminId = await authRest('accounts:signInWithPassword', { email: 'admin-ac@maintix.local', password: 'mot-de-passe-test' });
  const privOf = async (id) => ((await db.collection('users_private').doc(id).get()).data() || {});

  // Pour une fonction : sans jeton, jeton mal formé, jeton d'une autre application → refusés ;
  // retourne la réponse avec le jeton VALIDE de Maintix.
  async function sixCase(fn, data, idToken) {
    const none = await callFn(fn, data, idToken, null);
    const bad = await callFn(fn, data, idToken, MALFORMED);
    const other = await callFn(fn, data, idToken, OTHER_APP);
    const fmt = (r) => r.http + ':' + r.status + ':' + r.message;
    // Refus par FIREBASE lui-même (enforceAppCheck actif sur CETTE fonction), avant tout code Maintix.
    ok('A ' + fn + ' : SANS jeton App Check → REFUSÉ par Firebase (enforceAppCheck actif)', none.http === 401 && none.status === 'UNAUTHENTICATED' && none.message === 'Unauthenticated', fmt(none));
    ok('A ' + fn + ' : jeton App Check MAL FORMÉ → REFUSÉ', appCheckRefused(bad), fmt(bad));
    ok('A ' + fn + ' : jeton App Check d\'une AUTRE application → REFUSÉ', appCheckRefused(other), fmt(other));
    return callFn(fn, data, idToken, VALID);
  }

  console.log('\n--- D. Paramètre APP_CHECK_ENFORCE (logique pure, sans réseau) ---');
  {
    const saved = process.env.APP_CHECK_ENFORCE;
    const I = require(path.join(FUNCTIONS_DIR, 'pin-auth.js'))._internals;
    delete process.env.APP_CHECK_ENFORCE;
    ok('D.1 Variable ABSENTE : App Check NON imposé (jamais de blocage par configuration incomplète)', I._appCheckEnforced() === false);
    process.env.APP_CHECK_ENFORCE = 'false';
    ok('D.2 APP_CHECK_ENFORCE=false : non imposé', I._appCheckEnforced() === false);
    process.env.APP_CHECK_ENFORCE = 'oui';
    ok('D.3 Valeur inattendue : non imposé (seul « true » active)', I._appCheckEnforced() === false);
    process.env.APP_CHECK_ENFORCE = 'true';
    ok('D.4 APP_CHECK_ENFORCE=true : imposé', I._appCheckEnforced() === true);
    ok('D.5 Statuts mesurés : VALID / OTHER_APP / MISSING_OR_INVALID',
      I._appCheckStatus({ app: { appId: MAINTIX_APP_ID } }) === 'VALID' &&
      I._appCheckStatus({ app: { appId: '1:0:web:autre' } }) === 'OTHER_APP' &&
      I._appCheckStatus({}) === 'MISSING_OR_INVALID');
    const fs = require('fs');
    const prodEnv = fs.readFileSync(path.join(FUNCTIONS_DIR, '.env.maintix-c9dbd'), 'utf8');
    ok('D.6 Production (functions/.env.maintix-c9dbd) : APP_CHECK_ENFORCE=false tant que reCAPTCHA n\'est pas configuré', /^APP_CHECK_ENFORCE=false\s*$/m.test(prodEnv) && !/^APP_CHECK_ENFORCE=true/m.test(prodEnv));
    if (saved === undefined) delete process.env.APP_CHECK_ENFORCE; else process.env.APP_CHECK_ENFORCE = saved;
  }

  // Mode de l'émulateur Functions pour CE passage : « enforce » (functions/.env.local
  // temporaire contenant APP_CHECK_ENFORCE=true) ou « monitor » (valeur par défaut).
  const MODE = process.env.MAINTIX_APP_CHECK_MODE;
  if (MODE !== 'enforce' && MODE !== 'monitor') { console.error('MAINTIX_APP_CHECK_MODE=enforce|monitor requis'); process.exit(1); }
  console.log('\n=== Mode testé : ' + MODE + ' ===');

  let r0;
  if (MODE === 'monitor') {
    console.log('\n--- M. App Check NON imposé : mesure seulement, aucun utilisateur légitime bloqué ---');
    r0 = await callFn('verifyPin', { userId: 'jordan', pin: '2222', deviceId: 'tabletteM001' }, anonId, null);
    ok('M.1 verifyPin SANS jeton App Check : connexion PIN réussie (clé reCAPTCHA pas encore configurée)', r0.http === 200 && r0.result && typeof r0.result.token === 'string', JSON.stringify(r0).slice(0, 200));
    const jId = await authRest('accounts:signInWithCustomToken', { token: r0.result.token });
    r0 = await callFn('verifyPin', { userId: 'kevin', pin: '1111', deviceId: 'tabletteM002' }, anonId, MALFORMED);
    ok('M.2 verifyPin avec jeton MAL FORMÉ : non bloqué (mesuré MISSING_OR_INVALID)', r0.http === 200 && r0.result && typeof r0.result.token === 'string', JSON.stringify(r0).slice(0, 200));
    r0 = await callFn('verifyPin', { userId: 'kevin', pin: '1111', deviceId: 'tabletteM003' }, anonId, OTHER_APP);
    ok('M.3 verifyPin avec jeton d\'une AUTRE application : non bloqué (mesuré OTHER_APP)', r0.http === 200 && r0.result && typeof r0.result.token === 'string');
    r0 = await callFn('verifyPin', { userId: 'jordan', pin: '9999' }, anonId, null);
    ok('M.4 Sans App Check, MAUVAIS PIN : toujours refusé (le PIN reste exigé)', r0.http !== 200 && r0.message === 'PIN incorrect.', r0.status + ':' + r0.message);
    r0 = await callFn('setOwnPin', { currentPin: '12', newPin: '3' }, jId, null);
    ok('M.5 setOwnPin sans jeton : atteint les contrôles Maintix (pas de refus App Check)', r0.status === 'INVALID_ARGUMENT', r0.status + ':' + r0.message);
    r0 = await callFn('resetUserPin', { userId: 'dorian', pin: '4545' }, jId, null);
    ok('M.6 resetUserPin par un TECHNICIEN sans jeton : refusé par les droits (pas par App Check)', r0.status === 'PERMISSION_DENIED' && /responsables/.test(r0.message), r0.status + ':' + r0.message);
    r0 = await callFn('setUserRole', { userId: 'jordan', role: 'responsable' }, jId, null);
    ok('M.7 setUserRole par un TECHNICIEN (auto-promotion) : REFUSÉ', r0.status === 'PERMISSION_DENIED' && /Administrateur/.test(r0.message), r0.status + ':' + r0.message);
    r0 = await callFn('endSession', {}, jId, null);
    ok('M.8 endSession sans jeton : session de cet appareil révoquée', r0.http === 200 && r0.result && r0.result.revoked === true, JSON.stringify(r0));
    console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
    process.exit(failures ? 1 : 0);
  }

  console.log('\n--- A. Les six fonctions exigent App Check (requêtes HTTP réelles) ---');
  // verifyPin : connexion PIN de Jordan (ancien format SHA-256 → converti en v2).
  const jordanBefore = await privOf('jordan');
  let r = await sixCase('verifyPin', { userId: 'jordan', pin: '2222', deviceId: 'tabletteAC01' }, anonId);
  ok('A verifyPin : refus App Check sans effet (aucune conversion, aucun appareil enregistré)', !jordanBefore.pinHash && !jordanBefore.devices);
  ok('A verifyPin AVEC jeton valide : connexion PIN réussie (jeton de session émis)', r.http === 200 && r.result && typeof r.result.token === 'string', JSON.stringify(r).slice(0, 200));
  const jordanId = await authRest('accounts:signInWithCustomToken', { token: r.result.token });
  ok('A verifyPin : appareil enregistré et PIN converti en v2 après la connexion', !!(await privOf('jordan')).devices['pinuser_jordan__tabletteAC01'] && /^v2\$scrypt\$/.test((await privOf('jordan')).pinHash));
  r = await callFn('verifyPin', { userId: 'jordan', pin: '9999' }, anonId, VALID);
  ok('A verifyPin AVEC jeton valide mais MAUVAIS PIN : toujours refusé (App Check ne remplace pas le PIN)', r.http !== 200 && notAppCheckRefusal(r), r.status + ':' + r.message);

  r = await sixCase('setOwnPin', { currentPin: '2222', newPin: '2468' }, jordanId);
  ok('A setOwnPin AVEC jeton valide : PIN changé', r.http === 200 && r.result && r.result.ok === true, JSON.stringify(r));

  const dorianHash0 = (await privOf('dorian')).pin;
  r = await sixCase('resetUserPin', { userId: 'dorian', pin: '3434' }, adminId);
  ok('A resetUserPin AVEC jeton valide : PIN réinitialisé (refus précédents sans effet)', r.http === 200 && r.result && r.result.ok === true && dorianHash0 === sha('3333'), JSON.stringify(r));

  r = await sixCase('initUserPin', { userId: 'neo', pin: '5656' }, adminId);
  ok('A initUserPin AVEC jeton valide : PIN initial créé', r.http === 200 && r.result && r.result.ok === true && /^v2\$/.test((await privOf('neo')).pinHash || ''), JSON.stringify(r));

  r = await sixCase('setUserRole', { userId: 'dorian', role: 'technicien' }, adminId);
  ok('A setUserRole AVEC jeton valide : rôle enregistré', r.http === 200 && r.result && r.result.ok === true, JSON.stringify(r));

  console.log('\n--- B. Avec App Check valide, les contrôles de session restent appliqués ---');
  const unkTok = await admin.auth().createCustomToken('pinuser_jordan__inconnu', { role: 'technicien', userId: 'jordan' });
  const unkId = await authRest('accounts:signInWithCustomToken', { token: unkTok });
  r = await callFn('setOwnPin', { currentPin: '2468', newPin: '1357' }, unkId, VALID);
  ok('B Appareil INCONNU (jeton émis hors verifyPin) : refusé', r.status === 'UNAUTHENTICATED' && /Appareil inconnu/.test(r.message), r.message);
  const ghostTok = await admin.auth().createCustomToken('pinuser_fantome', { role: 'responsable', userId: 'fantome' });
  const ghostId = await authRest('accounts:signInWithCustomToken', { token: ghostTok });
  r = await callFn('resetUserPin', { userId: 'dorian', pin: '4545' }, ghostId, VALID);
  ok('B Compte sans fiche privée : refusé', r.status === 'UNAUTHENTICATED' && /Session inconnue/.test(r.message), r.message);
  // Session expirée : l'émulateur Auth fixe auth_time à la connexion ; l'émulateur
  // Functions ne vérifiant pas la signature, on lui présente un jeton d'identité
  // de 31 jours (limite de l'émulateur, non reproductible en production).
  const oldId = b64u({ alg: 'none', typ: 'JWT' }) + '.' + b64u({ sub: 'pinuser_jordan__tabletteAC01', user_id: 'pinuser_jordan__tabletteAC01', aud: PROJECT, iss: 'https://securetoken.google.com/' + PROJECT, auth_time: nowS() - 31 * 24 * 3600, iat: nowS(), exp: nowS() + 3600, role: 'technicien', userId: 'jordan', firebase: { sign_in_provider: 'custom' } }) + '.';
  r = await callFn('setOwnPin', { currentPin: '2468', newPin: '1357' }, oldId, VALID);
  ok('B Session de plus de 30 jours : refusée', r.status === 'UNAUTHENTICATED' && /expirée/.test(r.message), r.message);

  console.log('\n--- C. endSession (fin de session) ---');
  r = await sixCase('endSession', {}, jordanId);
  ok('A endSession AVEC jeton valide : appareil révoqué', r.http === 200 && r.result && r.result.revoked === true, JSON.stringify(r));
  r = await callFn('setOwnPin', { currentPin: '2468', newPin: '1357' }, jordanId, VALID);
  ok('C Même session après endSession : REFUSÉE (révoquée)', r.status === 'UNAUTHENTICATED' && /révoquée/.test(r.message), r.message);
  r = await callFn('verifyPin', { userId: 'jordan', pin: '2468', deviceId: 'tabletteAC01' }, anonId, VALID);
  ok('C Nouvelle connexion PIN (nouveau PIN) avec App Check : réussie', r.http === 200 && r.result && typeof r.result.token === 'string');

  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
