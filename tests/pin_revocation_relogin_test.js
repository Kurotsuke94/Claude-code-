// Tests LOT A — reconnexion PIN IMMÉDIATEMENT après une révocation.
// Non-régression du défaut « jeton émis dans la seconde de la révocation » :
// setUserRole (sessionsValidAfter) et endSession (devicesValidAfter.<appareil>)
// fixent le seuil à « seconde actuelle + 1 » ; un jeton émis trop tôt aurait
// un auth_time inférieur et serait refusé pour toujours. verifyPin doit donc
// attendre (borné) que l'heure dépasse STRICTEMENT les seuils.
//
//   npx firebase emulators:exec --only firestore,auth --project demo-maintix-pin \
//     "node tests/pin_revocation_relogin_test.js"
//
// Vrais jetons : verifyPin → signInWithCustomToken (émulateur Auth, auth_time
// réel) → écriture users/{id} par l'API REST de l'émulateur Firestore (vraies
// règles firestore.rules du dépôt) + fonctions appelées avec ce même auth_time.
// Le test lui-même n'attend JAMAIS (sauf en 4, volontairement) : toute attente vient de verifyPin.
// Émulateurs uniquement (projet demo-*), données factices.
'use strict';
const path = require('path');
const crypto = require('crypto');
const FUNCTIONS_DIR = path.join(__dirname, '..', 'functions');
const PROJECT = 'demo-maintix-pin';
const PEPPER = 'test-pepper-maintix-emulateur-0123456789abcdef';
const REPEAT = 6;
const AUTH_BASE = 'http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/';
const FS_BASE = 'http://127.0.0.1:8090/v1/projects/' + PROJECT + '/databases/(default)/documents/';
let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label); }
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
setTimeout(() => { console.error('TIMEOUT GLOBAL'); process.exit(1); }, 240000);

(async () => {
  process.chdir(FUNCTIONS_DIR);
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8090';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
  process.env.GCLOUD_PROJECT = PROJECT;
  process.env.PIN_PEPPER = PEPPER;
  // index.js initialise Firebase Admin (projet GCLOUD_PROJECT) : le charger EN PREMIER.
  const fns = require(path.join(FUNCTIONS_DIR, 'index.js'));
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  const I = require(path.join(FUNCTIONS_DIR, 'pin-auth.js'))._internals;
  const db = admin.firestore();
  const APP = { appId: '1:98524288307:web:681d2df0c7ac216caf9a46' }; // jeton App Check déjà vérifié (application web Maintix)
  const ADMIN = { uid: 'admin-uid', token: { firebase: { sign_in_provider: 'password' }, email: 'admin@maintix.local', mxAdmin: true } };
  const call = async (fn, data, auth) => { try { return { ok: true, r: await fns[fn].run({ data, auth, app: APP }) }; } catch (e) { return { ok: false, code: e.code, msg: e.message }; } };
  const decode = (jwt) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString('utf8'));
  const priv = async (id) => ((await db.collection('users_private').doc(id).get()).data() || {});
  // Connexion PIN complète, comme l'application : verifyPin puis échange du jeton.
  const login = async (userId, pin, deviceId) => {
    const t0 = Date.now();
    const r = await call('verifyPin', { userId, pin, deviceId }, { uid: 'anon-' + deviceId, token: { firebase: { sign_in_provider: 'anonymous' } } });
    const verifyMs = Date.now() - t0;
    if (!r.ok) return { err: r.code + ' ' + r.msg, verifyMs };
    const res = await fetch(AUTH_BASE + 'accounts:signInWithCustomToken?key=fake-api-key', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: r.r.token, returnSecureToken: true }) });
    const j = await res.json();
    if (!j.idToken) return { err: 'signInWithCustomToken ' + JSON.stringify(j), verifyMs };
    const c = decode(j.idToken);
    return { idToken: j.idToken, uid: c.user_id || c.sub, authTime: c.auth_time, role: c.role, userId: c.userId, verifyMs };
  };
  // Écriture users/{id} (champ « pseudo » : modifiable sur SA fiche depuis la
  // phase A, hors pin/role/rank/roleId) avec le jeton : vraies règles.
  const write = async (s, id, v) => {
    const res = await fetch(FS_BASE + 'users/' + id + '?updateMask.fieldPaths=pseudo&currentDocument.exists=true', { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.idToken }, body: JSON.stringify({ fields: { pseudo: { stringValue: 'sonde-' + v } } }) });
    return res.status === 200 ? 'ok' : (res.status === 403 ? 'denied' : 'HTTP ' + res.status);
  };
  // Même session côté fonctions (même auth_time) : contrôlée par _assertPinSession.
  const fauth = (s) => ({ uid: s.uid, token: { firebase: { sign_in_provider: 'custom' }, role: s.role, userId: s.userId, auth_time: s.authTime } });

  for (const c of ['users', 'users_private', 'pin_attempts', 'pin_attempts_by_caller']) { const q = await db.collection(c).get(); await Promise.all(q.docs.map(d => d.ref.delete())); }
  await db.collection('users').doc('kevin').set({ name: 'Kevin', role: 'responsable', rank: 'responsable' });
  await db.collection('users').doc('jordan').set({ name: 'Jordan', role: 'technicien', rank: 'utilisateur' });
  await db.collection('users').doc('dorian').set({ name: 'Dorian', role: 'technicien', rank: 'utilisateur' });
  await db.collection('users_private').doc('kevin').set({ pin: sha('1111') });
  await db.collection('users_private').doc('jordan').set({ pin: sha('2222') });

  console.log('\n--- 0. Calcul du délai (sans émulateur) ---');
  ok('0.1 Aucun seuil : aucune attente', I._revocationWaitMs(0, 1000000) === 0);
  ok('0.2 Seuil déjà dépassé (heure = seuil + 1 s) : aucune attente', I._revocationWaitMs(100, 101000) === 0);
  ok('0.3 Heure = seuil : attente jusqu\'à la seconde SUIVANTE (strictement supérieure)', I._revocationWaitMs(100, 100300) === 750);
  ok('0.4 Révocation dans la même seconde : attente < 3 s', I._revocationWaitMs(100, 99400) === 1650);
  ok('0.5 Seuil retenu = le plus élevé (compte / cet appareil) ; valeurs non numériques ignorées',
    I._revocationThreshold({ sessionsValidAfter: 5, devicesValidAfter: { d: 9 } }, 'd') === 9
    && I._revocationThreshold({ sessionsValidAfter: 5, devicesValidAfter: { x: 9 } }, 'd') === 5
    && I._revocationThreshold({ sessionsValidAfter: '9', devicesValidAfter: { d: null } }, 'd') === 0);
  ok('0.6 Attente bornée à 3 s', I.REVOCATION_WAIT_MAX_MS === 3000);

  console.log('\n--- 1. Rétrogradation puis reconnexion IMMÉDIATE (même appareil), ' + REPEAT + ' répétitions ---');
  const waits = [];
  for (let i = 1; i <= REPEAT; i++) {
    await db.collection('users').doc('kevin').update({ role: 'responsable', rank: 'responsable' });
    const old = await login('kevin', '1111', 'tabletteKevin01');
    const pre = { autre: await write(old, 'dorian', i), sienne: await write(old, 'kevin', i) };
    const sr = await call('setUserRole', { userId: 'kevin', role: 'technicien' }, ADMIN);
    const neu = await login('kevin', '1111', 'tabletteKevin01'); // immédiatement
    const th = (await priv('kevin')).sessionsValidAfter;
    waits.push(neu.verifyMs);
    const r = {
      pre, sr: sr.ok, th, authTime: neu.authTime, role: neu.role, verifyMs: neu.verifyMs, err: neu.err,
      newSienne: neu.idToken && await write(neu, 'kevin', 100 + i), newAutre: neu.idToken && await write(neu, 'dorian', 100 + i),
      oldSienne: await write(old, 'kevin', 200 + i), oldAutre: await write(old, 'dorian', 200 + i),
      oldFn: (await call('setOwnPin', { currentPin: '1111', newPin: '1111' }, fauth(old))).code,
      newFn: neu.idToken ? (await call('endSession', {}, fauth(neu))).ok : false,
    };
    ok('1.' + i + ' Avant : responsable (fiche d\'un autre OK) ; après rétrogradation, nouvelle session : auth_time > seuil, rôle technicien, SA fiche OK, fiche d\'un autre REFUSÉE ; ancienne session REFUSÉE (règles et fonctions)',
      r.pre.autre === 'ok' && r.pre.sienne === 'ok' && r.sr && !r.err && r.role === 'technicien' && r.authTime > r.th
      && r.newSienne === 'ok' && r.newAutre === 'denied' && r.oldSienne === 'denied' && r.oldAutre === 'denied'
      && r.oldFn === 'unauthenticated' && r.newFn === true,
      JSON.stringify(r));
  }
  // Promotion : le nouveau rôle (responsable) est appliqué dès la reconnexion immédiate.
  {
    const old = await login('kevin', '1111', 'tabletteKevin01');
    const sr = await call('setUserRole', { userId: 'kevin', role: 'responsable' }, ADMIN);
    const neu = await login('kevin', '1111', 'tabletteKevin01');
    const th = (await priv('kevin')).sessionsValidAfter;
    waits.push(neu.verifyMs);
    const r = { sr: sr.ok, oldRole: old.role, role: neu.role, authTime: neu.authTime, th, err: neu.err,
      newAutre: neu.idToken && await write(neu, 'dorian', 300), oldSienne: await write(old, 'kevin', 300) };
    ok('1.P Promotion puis reconnexion immédiate : rôle responsable appliqué (fiche d\'un autre OK), ancienne session (technicien) REFUSÉE',
      r.sr && r.oldRole === 'technicien' && !r.err && r.role === 'responsable' && r.authTime > r.th && r.newAutre === 'ok' && r.oldSienne === 'denied',
      JSON.stringify(r));
  }

  console.log('\n--- 2. Déconnexion (endSession) puis reconnexion IMMÉDIATE sur le même appareil, ' + REPEAT + ' répétitions ---');
  for (let i = 1; i <= REPEAT; i++) {
    const old = await login('jordan', '2222', 'telephoneJordan1');
    const pre = await write(old, 'jordan', i);
    const es = await call('endSession', {}, fauth(old));
    const neu = await login('jordan', '2222', 'telephoneJordan1'); // immédiatement
    const th = ((await priv('jordan')).devicesValidAfter || {})[old.uid];
    waits.push(neu.verifyMs);
    const r = {
      pre, revoked: !!(es.ok && es.r && es.r.revoked), th, authTime: neu.authTime, role: neu.role, verifyMs: neu.verifyMs, err: neu.err, sameUid: neu.uid === old.uid,
      newSienne: neu.idToken && await write(neu, 'jordan', 100 + i), newAutre: neu.idToken && await write(neu, 'dorian', 100 + i),
      oldSienne: await write(old, 'jordan', 200 + i),
      oldFn: (await call('setOwnPin', { currentPin: '2222', newPin: '2222' }, fauth(old))).code,
    };
    ok('2.' + i + ' Même appareil : auth_time > seuil de l\'appareil ; nouvelle session OK (rôle technicien inchangé, fiche d\'un autre REFUSÉE) ; ancienne session REFUSÉE (règles et fonctions)',
      r.pre === 'ok' && r.revoked && r.sameUid && !r.err && r.role === 'technicien' && r.authTime > r.th
      && r.newSienne === 'ok' && r.newAutre === 'denied' && r.oldSienne === 'denied' && r.oldFn === 'unauthenticated',
      JSON.stringify(r));
  }

  console.log('\n--- 3. Attente bornée, jamais de contournement ---');
  ok('3.1 Reconnexion juste après révocation : attente de verifyPin toujours ≤ 3 s (max ' + Math.max(...waits) + ' ms)', Math.max(...waits) <= 3500, JSON.stringify(waits));
  await db.collection('users_private').doc('kevin').set({ sessionsValidAfter: Math.floor(Date.now() / 1000) + 3600 }, { merge: true });
  const far = await login('kevin', '1111', 'tabletteKevin01');
  ok('3.2 Seuil de compte anormalement lointain (+1 h) : AUCUN jeton, refus « réessayez » immédiat (pas de boucle)', !far.idToken && /^unavailable /.test(far.err || '') && far.verifyMs < 2000, JSON.stringify(far));
  await db.collection('users_private').doc('kevin').set({ sessionsValidAfter: 0, devicesValidAfter: { pinuser_kevin__tabletteKevin01: Math.floor(Date.now() / 1000) + 3600 } }, { merge: true });
  const farDev = await login('kevin', '1111', 'tabletteKevin01');
  ok('3.3 Seuil d\'APPAREIL anormalement lointain (+1 h) : AUCUN jeton, refus immédiat', !farDev.idToken && /^unavailable /.test(farDev.err || '') && farDev.verifyMs < 2000, JSON.stringify(farDev));
  const otherDev = await login('kevin', '1111', 'telephoneKevin02');
  ok('3.4 …le seuil d\'un appareil ne bloque pas un AUTRE appareil (connexion sans attente)', !!otherDev.idToken && otherDev.verifyMs < 1500, JSON.stringify({ err: otherDev.err, verifyMs: otherDev.verifyMs }));
  await db.collection('users_private').doc('kevin').set({ devicesValidAfter: { pinuser_kevin__tabletteKevin01: 0 } }, { merge: true });
  const plain = await login('kevin', '1111', 'tabletteKevin01');
  ok('3.5 Sans révocation récente : connexion sans attente (< 1,5 s)', !!plain.idToken && plain.verifyMs < 1500, JSON.stringify({ err: plain.err, verifyMs: plain.verifyMs }));
  const bad = await login('kevin', '0000', 'tabletteKevin01');
  ok('3.6 Mauvais PIN : toujours refusé (« PIN incorrect »), aucun jeton', !bad.idToken && /PIN incorrect/.test(bad.err || ''), JSON.stringify(bad));

  console.log('\n--- 4. Jeton PIN demandé AVANT la rétrogradation, échangé APRÈS ---');
  // verifyPin remet un jeton échangeable pendant une heure, qui porte le rôle du
  // moment. Échangé après setUserRole, il ouvre une session non révoquée (auth_time
  // récent) mais au rôle périmé : seule la relecture du rôle par les règles protège.
  {
    for (const [id, name, role] of [['rita', 'Rita', 'responsable'], ['victor', 'Victor', 'technicien'], ['paula', 'Paula', 'responsable']]) {
      await db.collection('users').doc(id).set({ name, role, rank: role === 'responsable' ? 'responsable' : 'utilisateur' });
      await db.collection('users_private').doc(id).set({ pin: sha('3333') });
    }
    await db.collection('org_tasks').doc('tacheVictor').set({ title: 'Tâche de Victor', weekKey: '2027_W01', assignedTo: ['Victor'] });
    const ask = (userId, deviceId) => call('verifyPin', { userId, pin: '3333', deviceId }, { uid: 'anon-' + deviceId, token: { firebase: { sign_in_provider: 'anonymous' } } });
    const exchange = async (token) => {
      const j = await (await fetch(AUTH_BASE + 'accounts:signInWithCustomToken?key=fake-api-key', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, returnSecureToken: true }) })).json();
      if (!j.idToken) throw new Error('signInWithCustomToken ' + JSON.stringify(j));
      const c = decode(j.idToken);
      return { idToken: j.idToken, role: c.role, authTime: c.auth_time };
    };
    // Modifie UN champ de users/{id} avec le jeton (vraies règles).
    const patch = async (s, id, field, value) => {
      const res = await fetch(FS_BASE + 'users/' + id + '?updateMask.fieldPaths=' + field + '&currentDocument.exists=true', { method: 'PATCH', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.idToken }, body: JSON.stringify({ fields: { [field]: value } }) });
      return res.status === 200 ? 'ok' : (res.status === 403 ? 'denied' : 'HTTP ' + res.status);
    };
    const str = (v) => ({ stringValue: v });
    const readTask = async (s) => (await fetch(FS_BASE + 'org_tasks/tacheVictor', { headers: { authorization: 'Bearer ' + s.idToken } })).status;
    const nameOf = async (id) => (await db.collection('users').doc(id).get()).data().name;

    const opened = await ask('rita', 'tabletteRita001');  // session ouverte normalement
    const kept = await ask('rita', 'telephoneRita02');    // jeton mis de côté, pas encore échangé
    const before = await exchange(opened.r.token);
    ok('4.1 Avant : Rita est responsable et peut modifier la fiche de Victor', before.role === 'responsable' && await patch(before, 'victor', 'color', str('#111111')) === 'ok');
    const sr = await call('setUserRole', { userId: 'rita', role: 'technicien' }, ADMIN);
    const threshold = (await priv('rita')).sessionsValidAfter;
    // Attente VOLONTAIRE (l'attaquant a une heure) : échange après le seuil de révocation.
    while (Date.now() < (threshold + 1) * 1000) await new Promise(r => setTimeout(r, 100));
    const stale = await exchange(kept.r.token);
    const pseudo = await patch(stale, 'rita', 'pseudo', str('Riri'));
    ok('4.2 Rétrogradée, puis jeton échangé : la session porte ENCORE le rôle responsable et n\'est pas révoquée (elle modifie son pseudo)',
      sr.ok && stale.role === 'responsable' && stale.authTime > threshold && pseudo === 'ok', JSON.stringify({ sr, role: stale.role, authTime: stale.authTime, threshold, pseudo }));
    const own = await patch(stale, 'rita', 'name', str('Victor'));
    ok('4.3 Renommer SA fiche au nom de Victor : REFUSÉ, nom inchangé', own === 'denied' && await nameOf('rita') === 'Rita', own);
    const st = await readTask(stale);
    ok('4.4 La tâche privée de Victor reste illisible (403)', st === 403, 'HTTP ' + st);
    const other = await patch(stale, 'victor', 'name', str('Autre'));
    ok('4.5 Renommer la fiche de VICTOR : REFUSÉ, nom inchangé', other === 'denied' && await nameOf('victor') === 'Victor', other);
    const fields = [];
    for (const id of ['rita', 'victor']) for (const [f, v] of [['color', str('#222222')], ['planningOrder', { integerValue: '1' }], ['active', { booleanValue: false }]]) fields.push(await patch(stale, id, f, v));
    ok('4.6 Autres champs de gestion (couleur, ordre du planning, actif), sur les deux fiches : REFUSÉS', fields.every(r => r === 'denied'), JSON.stringify(fields));
    const late = [await patch(before, 'rita', 'name', str('Victor')), await patch(before, 'victor', 'name', str('Autre'))];
    ok('4.7 Session ouverte AVANT la rétrogradation : les deux renommages REFUSÉS aussi', late.every(r => r === 'denied'), JSON.stringify(late));

    const paula = await exchange((await ask('paula', 'tablettePaula01')).r.token);
    const legit = {
      sonNom: await patch(paula, 'paula', 'name', str('Paula B.')), nomAutre: await patch(paula, 'victor', 'name', str('Victor B.')),
      couleur: await patch(paula, 'victor', 'color', str('#333333')), ordre: await patch(paula, 'victor', 'planningOrder', { integerValue: '2' }),
      pseudo: await patch(paula, 'paula', 'pseudo', str('Popo')), photo: await patch(paula, 'paula', 'avatarUrl', str('data:image/png;base64,AAAA')),
    };
    ok('4.8 Responsable TOUJOURS en poste : son nom, le nom, la couleur et l\'ordre d\'un autre, son pseudo et sa photo : ACCEPTÉS',
      Object.values(legit).every(r => r === 'ok') && await nameOf('paula') === 'Paula B.' && await nameOf('victor') === 'Victor B.', JSON.stringify(legit));
    const locked = [];
    for (const f of ['role', 'rank', 'roleId', 'pin']) locked.push(await patch(paula, 'paula', f, str('admin')));
    ok('4.9 … mais toujours aucun rôle ni PIN modifiable directement', locked.every(r => r === 'denied'), JSON.stringify(locked));
  }

  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
