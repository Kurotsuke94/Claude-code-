// Tests — RECONNEXION PIN RAPIDE : courses entre une ancienne déconnexion et une
// nouvelle session du même utilisateur sur le même appareil (même uid).
// RÈGLE VÉRIFIÉE : une ancienne déconnexion ne touche jamais une session ouverte
// après elle, et l'ancienne session est toujours réellement révoquée.
//
//   npx firebase emulators:exec --only firestore,auth --project demo-maintix-pin \
//     "node tests/pin_reconnexion_rapide_test.js"
//
// VRAIES fonctions (functions/pin-auth.js), vrais jetons (émulateur Auth), vraies
// règles (firestore.rules, collections org_* comprises). Chaque session est jugée
// sur QUATRE points : règles Firestore, fonctions serveur, révocation du jeton
// (verifyIdToken checkRevoked) et renouvellement. Données et projet FICTIFS.
// PROJET : le même que celui de l'émulateur Auth (il signe les jetons à ce nom).
// ROUNDS=n : sessions concurrentes par scénario (20 par défaut).
// FUNCTIONS_DIR=… : autre version des fonctions (comparaison avant / après).
'use strict';
const path = require('path');
const fs = require('fs');
const FUNCTIONS_DIR = path.resolve(process.env.FUNCTIONS_DIR || path.join(__dirname, '..', 'functions'));
const PROJECT = process.env.TEST_PROJECT || 'demo-maintix-pin';
const N = parseInt(process.env.ROUNDS || '20');
const AUTH = 'http://127.0.0.1:9099/', FS = 'http://127.0.0.1:8090/';
const DOCS = FS + 'v1/projects/' + PROJECT + '/databases/(default)/documents/';
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 700) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('TIMEOUT GLOBAL (240s)'); process.exit(1); }, 240000);
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  process.chdir(FUNCTIONS_DIR);
  Object.assign(process.env, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8090', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9099', GCLOUD_PROJECT: PROJECT, PIN_PEPPER: 'test-pepper-maintix-emulateur-0123456789abcdef' });
  const put = await fetch(FS + 'emulator/v1/projects/' + PROJECT + ':securityRules', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8') }] } }) });
  if (!put.ok) throw new Error('Règles non chargées : ' + put.status);
  const fns = require(path.join(FUNCTIONS_DIR, 'index.js')); // initialise Firebase Admin
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  const pin = require(path.join(FUNCTIONS_DIR, 'pin-auth.js')), C = require(path.join(FUNCTIONS_DIR, 'pin-crypto.js'));
  const db = admin.firestore(), log = console.log; console.log = (...a) => { if (!/appCheckMonitor|\[verifyPin\]/.test(String(a[0]))) log(...a); };
  const APP = { appId: '1:98524288307:web:681d2df0c7ac216caf9a46' };
  const ADMIN = { uid: 'admin-uid', token: { firebase: { sign_in_provider: 'password' }, email: 'admin@maintix.local', mxAdmin: true } };
  const call = async (fn, data, auth) => { try { return { ok: true, r: await fns[fn].run({ data, auth, app: APP }) }; } catch (e) { return { ok: false, code: e.code || String(e), msg: e.message }; } };
  const decode = jwt => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
  const post = async (url, body, type) => (await fetch(AUTH + url + '?key=fake-api-key', { method: 'POST', headers: { 'content-type': type || 'application/json' }, body })).json();

  // ── Connexion, comme l'application : verifyPin, puis échange du jeton ──
  const ask = (u, dev) => call('verifyPin', { userId: u, pin: '1111', deviceId: dev }, { uid: 'anon-' + u + dev, token: { firebase: { sign_in_provider: 'anonymous' } } });
  const enter = async token => { const j = await post('identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken', JSON.stringify({ token, returnSecureToken: true })); if (!j.idToken) return { err: JSON.stringify(j) }; const c = decode(j.idToken); return { idToken: j.idToken, refresh: j.refreshToken, uid: c.user_id || c.sub, authTime: c.auth_time, role: c.role, userId: c.userId }; };
  const login = async (u, dev) => { const r = await ask(u, dev || 'tablette0001'); return r.ok ? enter(r.r.token) : { err: r.code + ' ' + r.msg }; };
  const fauth = s => ({ uid: s.uid, token: { firebase: { sign_in_provider: 'custom' }, role: s.role, userId: s.userId, auth_time: s.authTime } });
  const logout = s => call('endSession', {}, fauth(s));
  // ── État réel d'une session ──
  const read = async (idToken, doc) => { const r = await fetch(DOCS + doc, { headers: { authorization: 'Bearer ' + idToken } }); return r.status === 200 ? 'ok' : r.status === 403 ? 'refusé' : 'HTTP ' + r.status; };
  const state = async s => {
    if (!s || !s.idToken) return { err: (s && s.err) || 'aucune session' };
    const [tache, config, fonction, jeton, suite] = await Promise.all([read(s.idToken, 'org_tasks/t'), read(s.idToken, 'org_config/2027_W01'),
      pin.shared._assertPinSession(db, pin._internals._caller({ auth: fauth(s) })).then(() => 'ok', e => e.code === 'unauthenticated' ? 'refusé' : 'ERREUR ' + e.message),
      admin.auth().verifyIdToken(s.idToken, true).then(() => 'ok', e => e.code === 'auth/id-token-revoked' ? 'refusé' : 'ERREUR ' + e.code),
      post('securetoken.googleapis.com/v1/token', 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(s.refresh), 'application/x-www-form-urlencoded').then(async j => j.id_token ? read(j.id_token, 'org_tasks/t') : 'refusé')]);
    return { tache, config, fonction, jeton, suite };
  };
  const alive = e => ['tache', 'config', 'fonction', 'jeton', 'suite'].every(k => e[k] === 'ok');
  // Révoquée : plus aucune donnée, plus aucune fonction. Le renouvellement d'une session
  // REMPLACÉE n'est pas jugé ici : l'émulateur Auth date le jeton renouvelé de la DERNIÈRE
  // connexion du compte (lastLoginAt), alors que Firebase conserve l'auth_time d'origine,
  // donc inférieur au seuil. Sans nouvelle session, il est exigé refusé (gone).
  const dead = e => ['tache', 'config', 'fonction'].every(k => e[k] === 'refusé');
  // (La révocation Firebase est à la seconde : ces scénarios attendent 1,1 s après la connexion.)
  const gone = e => dead(e) && e.suite === 'refusé' && e.jeton === 'refusé';
  // ── Utilisateurs : un par course, pour les exécuter en parallèle ──
  let seq = 0; const hash = await C.hashPin('1111', process.env.PIN_PEPPER);
  const user = async role => { const u = 'u' + process.pid.toString(36) + Date.now().toString(36) + (++seq); await db.doc('users/' + u).set({ name: u, role: role || 'responsable', rank: (role || 'responsable') === 'responsable' ? 'responsable' : 'utilisateur' }); await db.doc('users_private/' + u).set({ pinHash: hash, pinAlgo: 'v2-scrypt' }); return u; };
  const many = async (label, n, fn) => { const r = await Promise.all(Array.from({ length: n }, async (_, i) => { try { return await fn(await user(), i); } catch (e) { return String(e && e.stack || e); } })); const bad = r.filter(x => x !== true); ok(label + ' (' + n + ' fois)', bad.length === 0, { echecs: bad.length, premier: bad[0] }); };
  const judge = async (neu, old, more) => { const [n, o] = await Promise.all([state(neu), old ? state(old) : null]); return alive(n) && (!old || (dead(o) && neu.authTime > old.authTime)) && (more === undefined || more === true) ? true : { nouvelle: n, ancienne: o, ouvertures: [old && old.authTime, neu && neu.authTime], more }; };
  await db.doc('org_tasks/t').set({ title: 'T', weekKey: '2027_W01', assignedTo: null }); await db.doc('org_config/2027_W01').set({ seed: { v: 2 } });

  if (pin._internals._distinctSecondWaitMs) {
    console.log('\n--- 0. Calcul du délai entre deux connexions ---');
    const w = pin._internals._distinctSecondWaitMs;
    ok('0.1 Appareil jamais vu, ou dernier jeton de plus d\'une heure : aucune attente', w(undefined, 5e6, 5e6) === 0 && w(1000, 1000 + 3600001, 1000 + 3600001) === 0);
    ok('0.2 Sinon : jusqu\'à la seconde suivante, calcul du PIN déduit, jamais plus de 1,05 s', w(5000000, 5000300, 5000400) === 650 && w(5000000, 5000300, 5001100) === 0 && w(5000000, 5001000, 5001000) === 1050);
  }
  console.log('\n--- 1. Connexion et déconnexion normales ---');
  await many('1.1 Connexion : session valide partout', 5, async u => judge(await login(u)));
  await many('1.2 Déconnexion : session refusée partout, renouvellement compris', 5, async u => { const s = await login(u); await wait(1100); const r = await logout(s), e = await state(s); return (r.ok && r.r.revoked === true && gone(e)) || { r, e }; });
  await many('1.3 Déconnexion terminée, puis reconnexion immédiate', N, async u => { const a = await login(u); await logout(a); return judge(await login(u), a); });

  console.log('\n--- 2. Connexions très rapprochées, même appareil ---');
  await many('2.1 Deux connexions de suite : la seconde est valide et distincte (seconde d\'ouverture différente)', N, async u => { const a = await login(u), b = await login(u), e = await state(b); return (alive(e) && b.authTime > a.authTime) || { e, a: a.authTime, b: b.authTime }; });
  await many('2.2 … puis déconnexion de la seconde : les deux sont refusées', 5, async u => { const a = await login(u), b = await login(u); await wait(1100); await logout(b); const [x, y] = [await state(a), await state(b)]; return (gone(x) && gone(y)) || { x, y }; });
  await many('2.3 Trois allers-retours sans aucune pause', 10, async u => { let a = await login(u); for (let i = 0; i < 3; i++) { const end = logout(a), b = await login(u); await end; const j = await judge(b, a); if (j !== true) return { tour: i, j }; a = b; } return true; });

  console.log('\n--- 3. Ancienne déconnexion traitée APRÈS la nouvelle connexion ---');
  await many('3.1 Reconnexion complète, puis l\'ancienne déconnexion arrive', N, async u => { const a = await login(u), b = await login(u); const r = await logout(a); return judge(b, a, r.ok && r.r.revoked === true); });
  await many('3.2 … avec plusieurs secondes de retard', 10, async u => { const a = await login(u), b = await login(u); await wait(3200); await logout(a); return judge(b, a); });
  await many('3.3 … et répétée (nouvel envoi après une coupure)', 10, async u => { const a = await login(u), b = await login(u); await Promise.all([logout(a), logout(a)]); await wait(1100); await logout(a); return judge(b, a); });
  for (let v = 0; v < 3; v++) await many('3.4 Course réelle, décalages de 0 à 1,9 s, vague ' + (v + 1), N, async (u, i) => { const a = await login(u); const [b] = await Promise.all([login(u), wait((i * 97 + v * 31) % 1900).then(() => logout(a))]); return judge(b, a); });
  { // Le serveur s'arrête 5 s APRÈS avoir révoqué l'ancienne session, avant les jetons de renouvellement.
    const proto = Object.getPrototypeOf(db), real = proto.runTransaction, slow = new Set(), set = Object.getPrototypeOf(db.doc('a/b')).set, D = Object.getPrototypeOf(db.doc('a/b'));
    const hold = async p => { const r = await p; await wait(5000); return r; };
    proto.runTransaction = function () { const p = real.apply(this, arguments); return slow.size && /devicesValidAfter/.test(String(arguments[0])) ? hold(p) : p; };
    D.set = function (x) { const p = set.apply(this, arguments); return slow.size && x && x.devicesValidAfter ? hold(p) : p; };
    slow.add(1); await many('3.5 Serveur ralenti au milieu de la déconnexion : la nouvelle session garde aussi son renouvellement', 10, async u => { const a = await login(u); const end = logout(a); await wait(150); const b = await login(u); await end; return judge(b, a); }); slow.clear();
    proto.runTransaction = real; D.set = set;
  }

  console.log('\n--- 4. Ancien jeton, session expirée, appareil révoqué ---');
  await many('4.1 Ancien jeton réutilisé après révocation : refusé, et sans pouvoir sur la nouvelle session', 10, async u => { const a = await login(u); await logout(a); const b = await login(u); const r = await call('setOwnPin', { currentPin: '1111', newPin: '2222' }, fauth(a)); await logout(a); return judge(b, a, r.code === 'unauthenticated'); });
  const forge = (s, x) => { const c = Object.assign(decode(s.idToken), x); return Object.assign({}, s, { authTime: c.auth_time, uid: c.user_id, idToken: Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url') + '.' + Buffer.from(JSON.stringify(c)).toString('base64url') + '.' }); };
  const shut = async s => { const e = await state(s); return (e.tache === 'refusé' && e.config === 'refusé' && e.fonction === 'refusé') || e; };
  await many('4.2 Session de plus de 30 jours : refusée', 3, async u => { const s = await login(u); return shut(forge(s, { auth_time: s.authTime - 31 * 86400 })); });
  await many('4.3 … sa déconnexion ne touche pas la session actuelle', 5, async u => { const s = await login(u); await logout(forge(s, { auth_time: s.authTime - 31 * 86400 })); return judge(s); });
  await many('4.4 Appareil jamais enregistré : refusé', 3, async u => { const s = await login(u); return shut(forge(s, { user_id: s.uid + 'x', sub: s.uid + 'x' })); });
  await many('4.5 Appareil révoqué côté serveur : refusé', 3, async u => { const s = await login(u); await db.doc('users_private/' + u).set({ devicesValidAfter: { [s.uid]: s.authTime + 1 } }, { merge: true }); return shut(s); });
  await many('4.6 Seuil déjà plus élevé : jamais abaissé par une ancienne déconnexion', 5, async u => { const a = await login(u); await login(u); const far = a.authTime + 500; await db.doc('users_private/' + u).set({ devicesValidAfter: { [a.uid]: far } }, { merge: true }); await logout(a); const v = (await db.doc('users_private/' + u).get()).data().devicesValidAfter[a.uid]; return v >= far || { v, far }; });

  console.log('\n--- 5. Deux appareils, même compte ---');
  await many('5.1 Déconnexion du téléphone : la tablette reste connectée', 10, async u => { const t = await login(u, 'tablette0001'), p = await login(u, 'telephone0001'); await wait(1100); await logout(p); const e = await state(p); return judge(t, null, gone(e) || e); });
  await many('5.2 Déconnexion tardive du téléphone, déjà reconnecté : les deux restent valides', 10, async u => { const t = await login(u, 'tablette0001'), p = await login(u, 'telephone0001'), q = await login(u, 'telephone0001'); await logout(p); const j = await judge(t); return judge(q, p, j); });

  console.log('\n--- 6. Réseau coupé ---');
  await many('6.1 La déconnexion n\'arrive jamais : la reconnexion fonctionne', 10, async u => { await login(u); return judge(await login(u)); });
  await many('6.2 Réponse de connexion perdue, nouvel essai, puis l\'ancienne déconnexion arrive', 10, async u => { const a = await login(u); await ask(u, 'tablette0001'); const b = await login(u); await logout(a); return judge(b, a); });
  await many('6.3 Connexion jamais terminée : l\'ancienne session est quand même révoquée', 10, async u => { const a = await login(u); await ask(u, 'tablette0001'); await logout(a); const e = await state(a); return dead(e) || e; });

  console.log('\n--- 7. Vraies révocations et rôle ---');
  await many('7.1 Changement de rôle : la session issue d\'une reconnexion rapide est bien coupée', 10, async u => { const a = await login(u), b = await login(u); await logout(a); await wait(1100); const r = await call('setUserRole', { userId: u, role: 'technicien' }, ADMIN); const e = await state(b); return (r.ok && gone(e)) || { r, e }; });
  await many('7.2 … reconnexion immédiate : rôle technicien, configuration refusée, fonctions et renouvellement valides', 10, async u => { await login(u); await call('setUserRole', { userId: u, role: 'technicien' }, ADMIN); const b = await login(u), e = await state(b); return (b.role === 'technicien' && e.config === 'refusé' && e.fonction === 'ok' && e.jeton === 'ok') || { role: b.role, e }; });
  await many('7.3 Connexion et rétrogradation en même temps : jamais de session valide portant l\'ancien rôle', N, async (u, i) => { await login(u); const [b] = await Promise.all([login(u), wait((i * 53) % 1100).then(() => call('setUserRole', { userId: u, role: 'technicien' }, ADMIN))]); const e = await state(b); return b.role === 'technicien' || e.fonction === 'refusé' || { role: b.role, e }; });
  await many('7.4 Rétrogradation d\'un compte à 25 appareils, reconnexion aussitôt : la nouvelle session se renouvelle', 3, async u => { const devices = {}; for (let i = 0; i < 25; i++) { const x = 'pinuser_' + u + '__appareil' + String(i).padStart(4, '0'); devices[x] = 1; await admin.auth().createUser({ uid: x }); } await db.doc('users_private/' + u).set({ devices }, { merge: true }); await login(u); // la tablette est révoquée en dernier
    const real = Object.getPrototypeOf(Object.getPrototypeOf(admin.auth())), rv = real.revokeRefreshTokens; let first = true;
    real.revokeRefreshTokens = function () { const p = rv.apply(this, arguments), lent = first; first = false; return lent ? p.then(() => wait(5000)) : p; }; // un premier appareil très lent
    try { const end = call('setUserRole', { userId: u, role: 'technicien' }, ADMIN); await wait(200); const b = await login(u); await end; const e = await state(b); return (b.role === 'technicien' && e.fonction === 'ok' && e.jeton === 'ok') || { role: b.role, e }; } finally { real.revokeRefreshTokens = rv; } });

  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
