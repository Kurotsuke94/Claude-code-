// Tests — un PIN changé ou réinitialisé ferme les sessions ouvertes avec l'ancien.
// VRAIES fonctions, VRAIS jetons (émulateur Auth), VRAIES règles. Données FICTIVES.
//
//   npx firebase emulators:exec --only firestore,auth --project demo-maintix-pinchg \
//     "node tests/pin_change_sessions_test.js"
'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const FUNCTIONS_DIR = path.resolve(process.env.FUNCTIONS_DIR || path.join(__dirname, '..', 'functions'));
const PROJECT = process.env.TEST_PROJECT || 'demo-maintix-pinchg';
const FS_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8090', AUTH_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 700) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('TIMEOUT GLOBAL (150s)'); process.exit(1); }, 150000);
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');

(async () => {
  const rules = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
  process.chdir(FUNCTIONS_DIR);
  Object.assign(process.env, { FIRESTORE_EMULATOR_HOST: FS_HOST, FIREBASE_AUTH_EMULATOR_HOST: AUTH_HOST, GCLOUD_PROJECT: PROJECT, PIN_PEPPER: 'cle-de-test-uniquement-0123456789-abcdef' });
  delete process.env.FIREBASE_CONFIG;
  const fns = require(path.join(FUNCTIONS_DIR, 'index.js')), C = require(path.join(FUNCTIONS_DIR, 'pin-crypto.js'));
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin')), db = admin.firestore();
  const log = console.log; console.log = (...a) => { if (!/appCheckMonitor|\[verifyPin\]/.test(String(a[0]))) log(...a); };
  const put = await fetch('http://' + FS_HOST + '/emulator/v1/projects/' + PROJECT + ':securityRules', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: rules }] } }) });
  if (!put.ok) throw new Error('Règles non chargées');

  const ADMIN = { uid: 'adm', token: { firebase: { sign_in_provider: 'password' }, mxAdmin: true } };
  const call = async (fn, data, auth) => { try { return { ok: true, r: await fns[fn].run({ data, auth: auth === undefined ? ADMIN : auth }) }; } catch (e) { return { code: e.code || 'ERREUR', msg: e.message }; } };
  const post = async (url, body) => (await fetch('http://' + AUTH_HOST + url + '?key=x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
  const open = (id, refresh) => { const c = JSON.parse(Buffer.from(id.split('.')[1], 'base64url').toString()); return { id, refresh, auth: { uid: c.user_id || c.sub, token: c } }; };
  const exchange = async token => { const r = await post('/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken', { token, returnSecureToken: true }); return open(r.idToken, r.refreshToken); };
  const renew = async s => { const r = await post('/securetoken.googleapis.com/v1/token', { grant_type: 'refresh_token', refresh_token: s.refresh }); return r.id_token ? open(r.id_token, r.refresh_token) : null; };
  const verify = (userId, pin, deviceId) => call('verifyPin', { userId, pin, deviceId }, null);
  const login = async (userId, pin, deviceId) => { const r = await verify(userId, pin, deviceId); return r.ok ? exchange(r.r.token) : null; };
  // Règles : une lecture réservée aux sessions valides (document absent = 404, refusée = 403).
  const byRules = async s => (await fetch('http://' + FS_HOST + '/v1/projects/' + PROJECT + '/databases/(default)/documents/cso_perf_config/_session', { headers: { Authorization: 'Bearer ' + s.id } })).status !== 403;
  // Fonctions : réinitialiser un PIN est refusé à un technicien (permission-denied) ;
  // une session fermée est refusée avant (unauthenticated).
  const byFns = async s => (await call('resetUserPin', { userId: 'personne', pin: '0001' }, s.auth)).code !== 'unauthenticated';
  const alive = async s => { const a = [await byRules(s), await byFns(s)]; return a[0] === a[1] ? a[0] : 'règles ' + a[0] + ', fonctions ' + a[1]; };
  const all = async (list, v) => { const r = []; for (const s of list) r.push(await alive(s)); return { ok: r.every(x => x === v), r }; };
  const priv = async id => (await db.doc('users_private/' + id).get()).data() || {};
  const user = async (id, name, pin, legacy) => { await db.doc('users/' + id).set({ name, role: 'technicien', rank: 'utilisateur' }); await db.doc('users_private/' + id).set(legacy ? { pin: sha(pin) } : { pinHash: await C.hashPin(pin, process.env.PIN_PEPPER), pin: sha(pin) }); await db.doc('pin_attempts/' + id).delete(); };
  const tel = (id, userName, userId) => db.doc('fcmTokens/' + id).set(Object.assign({ token: id, userName, platform: 'ios', ts: admin.firestore.Timestamp.now() }, userId ? { userId } : {}));
  const tels = async () => (await db.collection('fcmTokens').get()).docs.map(d => d.id).sort().join();
  // Exécute « pendant » à la fin de la prochaine vérification de PIN : l'instant
  // précis où une opération en cours croit encore à l'ancien PIN.
  const during = pendant => { const real = C.verifyV2; C.verifyV2 = async (...a) => { C.verifyV2 = real; const v = await real(...a); await pendant(); return v; }; };

  log('\n--- 1. Réinitialisation (resetUserPin) ---');
  await user('lea', 'Léa', '1111');
  const a1 = await login('lea', '1111', 'telephone1'), a2 = await login('lea', '1111', 'tablette22'), a3 = await login('lea', '1111'), unused = (await verify('lea', '1111', 'telephone3')).r.token;
  const s11 = await all([a1, a2, a3], true); ok('1.1 Trois appareils connectés, dont un ancien sans identifiant d\'appareil', s11.ok, s11.r);
  await tel('tLea', 'Léa', 'lea'); await tel('tAncien', 'Léa'); await tel('tAutre', 'Jordan', 'jordan');
  const r12 = await call('resetUserPin', { userId: 'lea', pin: '2222' }); ok('1.2 Réinitialisation acceptée', r12.ok, r12);
  const s13 = await all([a1, a2, a3], false); ok('1.3 Toutes les sessions sont refusées aussitôt, par les règles ET par les fonctions', s13.ok, s13.r);
  await new Promise(r => setTimeout(r, 2100)); const s14 = await alive(await exchange(unused));
  ok('1.4 Jeton obtenu avec l\'ancien PIN et échangé APRÈS la réinitialisation : sans aucun droit', s14 === false, s14);
  const rn = await renew(a1); ok('1.5 Ancienne session renouvelée : toujours sans droit', !rn || await alive(rn) === false);
  const t16 = await tels(); ok('1.6 Ses appareils push sont désinscrits ; ceux d\'un autre, ou de propriétaire incertain, non', t16 === 'tAncien,tAutre', t16);
  ok('1.7 Ancien PIN refusé', (await verify('lea', '1111', 'telephone1')).code === 'permission-denied');
  const b1 = await login('lea', '2222', 'telephone1'), b1r = b1 && await renew(b1);
  ok('1.8 Nouveau PIN sur le même appareil : tous les droits, session renouvelable ; l\'ancienne reste refusée', b1 && await alive(b1) === true && b1r && await alive(b1r) === true && await alive(a1) === false);
  await user('vite', 'Vite', '1111'); const v0 = await login('vite', '1111', 'telephone1'); await call('resetUserPin', { userId: 'vite', pin: '2222' }); const v1 = await login('vite', '2222', 'telephone1');
  ok('1.9 Reconnexion IMMÉDIATE après la réinitialisation : acceptée, utilisable et renouvelable', v1 && await alive(v1) === true && await alive(v0) === false && !!(await renew(v1)));

  log('\n--- 2. Changement de son propre PIN (setOwnPin) ---');
  await user('marie', 'Marie', '1111'); const m1 = await login('marie', '1111', 'telephone1'), m2 = await login('marie', '1111', 'tablette22'), m3 = await login('marie', '1111');
  await tel('tMarie', 'Marie', 'marie');
  const r21 = await call('setOwnPin', { currentPin: '1111', newPin: '3333' }, m1.auth); ok('2.1 Accepté', r21.ok, r21);
  const m1r = await renew(m1), s22 = [await alive(m1), !!m1r && await alive(m1r), await alive(m2), await alive(m3)];
  ok('2.2 Cet appareil reste connecté, tous les autres sont fermés', JSON.stringify(s22) === '[true,true,false,false]', s22);
  ok('2.3 Aucun appareil push retiré à l\'aveugle', /tMarie/.test(await tels()));
  const m4 = await login('marie', '3333', 'tablette22'); ok('2.4 L\'autre appareil se reconnecte avec le nouveau PIN, sans fermer le premier', m4 && await alive(m4) === true && await alive(m1) === true && await alive(m2) === false);
  const r25 = await call('setOwnPin', { currentPin: '9999', newPin: '4444' }, m1.auth); ok('2.5 PIN actuel faux : rien ne change', r25.code === 'permission-denied' && await alive(m4) === true, r25);

  log('\n--- 3. Opérations simultanées ---');
  await user('paul', 'Paul', '1111'); during(() => call('resetUserPin', { userId: 'paul', pin: '2222' }));
  const c31 = await verify('paul', '1111', 'telephone1');
  ok('3.1 Réinitialisation PENDANT une connexion avec l\'ancien PIN : connexion refusée, aucun appareil enregistré', c31.code === 'permission-denied' && !Object.keys((await priv('paul')).devices || {}).length, c31);
  ok('3.2 … et le nouveau PIN fonctionne', !!(await login('paul', '2222', 'telephone1')));
  await user('zoe', 'Zoé', '1111', true); during(() => call('resetUserPin', { userId: 'zoe', pin: '2222' }));
  const c33 = await verify('zoe', '1111', 'telephone1');
  ok('3.3 Même chose avec un PIN d\'ancien format : le nouveau PIN n\'est pas écrasé par l\'ancien', c33.code === 'permission-denied' && !!(await login('zoe', '2222', 'telephone1')) && (await verify('zoe', '1111', 'telephone1')).code === 'permission-denied', c33);
  await user('luc', 'Luc', '1111', true); const two = await Promise.all([login('luc', '1111', 'telephone1'), login('luc', '1111', 'tablette22')]);
  ok('3.4 Deux connexions simultanées pendant la conversion d\'un ancien format : les deux réussissent', two.every(Boolean) && (await all(two, true)).ok && C.isV2((await priv('luc')).pinHash));
  await user('eve', 'Ève', '1111'); const e1 = await login('eve', '1111', 'telephone1'); during(() => call('resetUserPin', { userId: 'eve', pin: '2222' }));
  const c35 = await call('setOwnPin', { currentPin: '1111', newPin: '5555' }, e1.auth);
  ok('3.5 Téléphone perdu qui change le PIN pendant la réinitialisation : refusé, le PIN de l\'Administrateur est gardé', c35.code === 'unauthenticated' && !!(await login('eve', '2222', 'telephone2')) && (await verify('eve', '5555', 'telephone1')).code === 'permission-denied', c35);
  await db.doc('users/fini').set({ name: 'Fini' }); await db.doc('users_private/fini').set({ sessionsValidAfter: 253402300799, devices: {}, deletedAt: admin.firestore.Timestamp.now() });
  ok('3.6 Blocage d\'un compte supprimé : jamais levé par une réinitialisation', (await call('resetUserPin', { userId: 'fini', pin: '2222' })).code === 'not-found' && (await priv('fini')).sessionsValidAfter === 253402300799);

  await user('tom', 'Tom', '1111'); const t1 = await login('tom', '1111', 'telephone1'); let first; during(async () => { first = await call('setOwnPin', { currentPin: '1111', newPin: '6666' }, t1.auth); });
  const c37 = await call('setOwnPin', { currentPin: '1111', newPin: '7777' }, t1.auth);
  ok('3.7 Deux changements simultanés depuis le même appareil : un seul est appliqué, l\'autre refusé', first.ok && c37.code === 'unauthenticated' && !!(await login('tom', '6666', 'tablette22')) && await alive(t1) === true, { first, c37 });

  log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
