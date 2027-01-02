// Test de bout en bout — sessions fermées et appareils push (points M3 et M5,
// réinscription au rechargement). La VRAIE application (vrai SDK) contre les
// ÉMULATEURS Functions, Auth et Firestore. Messagerie push simulée dans la page :
// l'inscription, les règles et les fonctions sont réelles. Données FICTIVES.
//
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/session_push_e2e_test.js"
//
// « ÉCART » : avec APP_ROOT seulement, protection que l'ancienne application n'a
// pas (affichée, sans faire échouer le test). Sans APP_ROOT, c'est un échec.
'use strict';
const path = require('path');
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const { chromium } = (function () {
  try { return require('playwright'); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
  if (process.env.PLAYWRIGHT_REQUIRE_PATH) return require(process.env.PLAYWRIGHT_REQUIRE_PATH);
  return require('/opt/node22/lib/node_modules/playwright');
})();
const ROOT = path.join(__dirname, '..');
// APP_ROOT=… : autre version de l'application (comparaison). Avant la PR #6, un
// appareil s'inscrivait sans l'identifiant de la fiche : le nom fait alors foi.
const APP = path.resolve(process.env.APP_ROOT || ROOT);
const owns = (t, id, name) => !!t && t.userName === name && (t.userId === id || (!!process.env.APP_ROOT && t.userId === undefined));
const PORT = parseInt(process.env.TEST_PORT || '8873'), PROJECT = 'demo-maintix-pin';
let failures = 0, oks = 0, gaps = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 700) : '')); } else { oks++; console.log('ok   ' + label); } }
function gap(label, cond, extra) { if (cond || !process.env.APP_ROOT) return ok(label, cond, extra); gaps++; console.log('ÉCART ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 300) : '')); }
setTimeout(() => { console.error('TIMEOUT GLOBAL (180s)'); process.exit(1); }, 180000);
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };
http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html'), f = path.join(APP, rel);
  if (!f.startsWith(APP) || rel.startsWith('/.git') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
}).listen(PORT, '127.0.0.1');

(async () => {
  process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8090';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
  const admin = require(process.env.FIREBASE_ADMIN_REQUIRE_PATH || path.join(ROOT, 'functions', 'node_modules', 'firebase-admin'));
  admin.initializeApp({ projectId: PROJECT });
  const adb = admin.firestore();
  const waitFor = async (fn, ms) => { const end = Date.now() + (ms || 15000); while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(150); } return null; };
  await adb.doc('config/week').set({ label: 'S', num: 1 });
  for (const [id, name, pin] of [['jordan', 'Jordan', '2222'], ['dorian', 'Dorian', '3333'], ['marie', 'Marie', '4444'], ['lea', 'Léa', '5555']]) {
    await adb.doc('users/' + id).set({ name, role: 'technicien', rank: 'utilisateur' }); await adb.doc('users_private/' + id).set({ pin: sha(pin) });
  }
  const MAIL = 'admin@maintix.local', PASS = 'secret-admin-123';
  const au = await admin.auth().createUser({ email: MAIL, password: PASS }).catch(() => admin.auth().getUserByEmail(MAIL));
  await admin.auth().setCustomUserClaims(au.uid, { mxAdmin: true });
  const fcm = async id => (await adb.doc('fcmTokens/' + id).get()).data() || null;
  const ofName = async n => (await adb.collection('fcmTokens').where('userName', '==', n).get()).docs.map(d => d.id).sort().join();

  const browser = await chromium.launch();
  const b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const appToken = appId => b64u({ alg: 'RS256', typ: 'JWT', kid: 'e2e' }) + '.' + b64u({ sub: appId, iss: 'https://firebaseappcheck.googleapis.com/98524288307', aud: ['projects/98524288307', 'projects/' + PROJECT], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }) + '.c2ltdWxl';
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  const ready = page => page.waitForFunction(() => typeof auth !== 'undefined' && auth.currentUser && window.MX && MX.state && (MX.state.users || []).length >= 4, null, { timeout: 30000 });
  const device = async tel => {
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(t => {
      try { localStorage.setItem('mx_appcheck_debug_token', 'e2e-jeton-debogage-enregistre-0001'); if (!localStorage.getItem('__tel')) localStorage.setItem('__tel', t); } catch (e) {}
      // Autorisation vue par l'application seulement : sans service worker, le SDK
      // des fonctions échouerait en demandant lui aussi un jeton push.
      Object.defineProperty(Notification, 'permission', { configurable: true, get: () => /_registerFcmToken/.test(new Error().stack.split('\n')[2]) ? 'granted' : 'default' });
    }, tel);
    await ctx.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.hostname === 'content-firebaseappcheck.googleapis.com' && u.pathname.endsWith(':exchangeDebugToken')) {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS, body: '' });
        return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ token: appToken(decodeURIComponent(u.pathname.split('/apps/')[1].replace(/:exchangeDebugToken$/, ''))), ttl: '3600s' }) });
      }
      if (u.hostname.endsWith('googleapis.com')) return route.abort();
      if (u.port === String(PORT) && u.pathname === '/assets/js/firebase-config.js') return route.fulfill({ status: 200, contentType: TYPES['.js'], body: fs.readFileSync(path.join(APP, 'assets/js/firebase-config.js'), 'utf8').split('maintix-c9dbd').join(PROJECT)
        + '\n;window.MX.messaging = { getToken: async () => localStorage.getItem("__tel"), onMessage() {}, deleteToken: async () => true };' });
      return route.continue();
    });
    const page = await ctx.newPage(), errs = [];
    page.on('pageerror', e => errs.push(e.message));
    await page.goto('http://127.0.0.1:' + PORT + '/index.html', { waitUntil: 'load' }); await ready(page); await sleep(600);
    return { page, errs, ctx };
  };
  const who = d => d.page.evaluate(() => MX.state.currentUser && auth.currentUser && !auth.currentUser.isAnonymous ? MX.state.currentUser.id : null);
  const pin = async (d, id, code) => { await d.page.evaluate(async a => { MX.Auth.selectUser(a.id); await new Promise(r => setTimeout(r, 150)); document.getElementById('pin-input').value = a.code; await MX.Auth.confirmPin(); }, { id, code }); return who(d); };
  const reload = async d => { await d.page.reload({ waitUntil: 'load' }); await ready(d.page); await sleep(1500); };
  const check = d => d.page.evaluate(() => MX.Auth.checkPinSessionRoleNow());
  // Droit réellement laissé par le serveur : créer une notification est réservé à
  // une session PIN valide.
  const mayWrite = d => d.page.evaluate(async () => { try { await db.collection('notifications').add({ type: 'message', title: 'essai', description: '', icon: '', author: 'x', userId: 'Léa', data: {}, read: false, archived: false, createdAt: firebase.firestore.FieldValue.serverTimestamp() }); return 'ok'; } catch (e) { return e.code === 'already-exists' ? 'ok' : e.code || e.message; } }); // already-exists : écriture acceptée, puis renvoyée par le SDK
  const fn = (d, name, data) => d.page.evaluate(async a => { try { return { ok: (await MX.Functions.httpsCallable(a.name)(a.data)).data }; } catch (e) { return { code: e.code, msg: e.message }; } }, { name, data });

  const A = await device('telA');
  await A.page.evaluate(async c => { MX.Auth.showLogin(); document.getElementById('login-email').value = c.m; document.getElementById('login-password').value = c.p; await MX.Auth.login({ preventDefault() {} }); }, { m: MAIL, p: PASS });
  ok('0.1 Administrateur connecté', !!(await waitFor(() => A.page.evaluate(() => !!MX.state.adminUser))));

  console.log('\n--- 1. Inscription push et rechargement de la page ---');
  const J = await device('telJ'); await sleep(500);
  ok('1.1 Avant la saisie du PIN : aucun appareil inscrit', !(await fcm('telJ')), await fcm('telJ'));
  await pin(J, 'jordan', '2222'); const j1 = await waitFor(() => fcm('telJ'));
  ok('1.2 Connexion : appareil inscrit à la personne', owns(j1, 'jordan', 'Jordan'), j1);
  await reload(J); const j2 = await fcm('telJ');
  ok('1.3 Rechargement : session gardée, appareil toujours inscrit à la personne (jamais « admin »)', await who(J) === 'jordan' && j2 && j2.userName === 'Jordan', j2);
  await J.page.evaluate(() => localStorage.setItem('__tel', 'telJ2')); await reload(J);
  const j3 = await waitFor(() => fcm('telJ2'), 4000);
  gap('1.4 Jeton push renouvelé par le navigateur : inscrit dès le rechargement', !!j3 && j3.userName === 'Jordan', { telJ2: j3 });
  ok('1.5 Aucun appareil d\'un technicien sous le nom « admin »', !/telJ/.test(await ofName('admin')), await ofName('admin'));
  await pin(J, 'jordan', '2222'); await waitFor(() => fcm('telJ2'));

  console.log('\n--- 2. Session fermée de force (M3) ---');
  const r2 = await fn(A, 'setUserRole', { userId: 'jordan', role: 'responsable' });
  ok('2.1 Rôle changé : droits de la session ouverte retirés aussitôt par le serveur', r2.ok && await mayWrite(J) === 'permission-denied', r2);
  await check(J); ok('2.2 L\'application ferme la session et redemande le PIN', await J.page.evaluate(() => MX.state.currentUser === null));
  const gone = await waitFor(async () => !(await fcm('telJ2')), 3000);
  gap('2.3 L\'appareil ne reçoit plus les notifications de la personne', !!gone, await fcm('telJ2'));
  const D = await pin(J, 'dorian', '3333'); await sleep(600); const t24 = await fcm('telJ2');
  ok('2.4 Une autre personne se connecte ensuite : l\'appareil passe à son nom', D === 'dorian' && owns(t24, 'dorian', 'Dorian'), t24);
  await J.page.evaluate(() => MX.Auth.clearCurrentUser());
  ok('2.5 « Changer d\'utilisateur » : appareil désinscrit', !!(await waitFor(async () => !(await fcm('telJ2')), 6000)));

  console.log('\n--- 3. Changement de PIN et sessions ouvertes (M5) ---');
  const M1 = await device('telM1'), M2 = await device('telM2');
  ok('3.1 Marie connectée sur deux appareils', await pin(M1, 'marie', '4444') === 'marie' && await pin(M2, 'marie', '4444') === 'marie' && await mayWrite(M1) === 'ok' && await mayWrite(M2) === 'ok');
  const own = await fn(M1, 'setOwnPin', { currentPin: '4444', newPin: '4455' });
  ok('3.2 Marie change son PIN : elle reste connectée sur cet appareil', own.ok && await mayWrite(M1) === 'ok' && await who(M1) === 'marie', own);
  const w33 = await mayWrite(M2); ok('3.3 … et son autre appareil perd ses droits', w33 === 'permission-denied', w33);
  const L = await device('telL'); await pin(L, 'lea', '5555');
  const rst = await fn(A, 'resetUserPin', { userId: 'lea', pin: '5566' }), w34 = await mayWrite(L);
  ok('3.4 PIN réinitialisé par l\'Administrateur (appareil perdu) : la session ouverte perd ses droits', !!rst.ok && w34 === 'permission-denied', { rst, w34 });
  await check(L); gap('3.5 … et l\'application redemande le PIN', await L.page.evaluate(() => MX.state.currentUser === null));
  const L2 = await device('telL2');
  const p36 = [await pin(L2, 'lea', '5555'), await L2.page.evaluate(() => (document.getElementById('pin-error') || {}).textContent), await pin(L2, 'lea', '5566'), await mayWrite(L2)];
  ok('3.6 Ancien PIN refusé, nouveau accepté, et la nouvelle session a tous ses droits', p36[0] === null && /incorrect/.test(p36[1]) && p36[2] === 'lea' && p36[3] === 'ok', p36);
  await check(L2); await check(M1); ok('3.7 Le contrôle périodique ne ferme jamais une session valide', await who(L2) === 'lea' && await who(M1) === 'marie');
  await L2.ctx.setOffline(true); await check(L2); await L2.ctx.setOffline(false);
  ok('3.8 … ni pendant une coupure du réseau', await who(L2) === 'lea');

  // Session perdue autrement : le SDK la ferme si Google refuse de la renouveler.
  ok('3.9 Nouvelle session : appareil inscrit', owns(await waitFor(() => fcm('telL2')), 'lea', 'Léa'));
  await L2.page.evaluate(() => auth.signOut()); await L2.page.waitForFunction(() => auth.currentUser && auth.currentUser.isAnonymous);
  gap('3.10 Session fermée par le SDK : appareil désinscrit', !!(await waitFor(async () => !(await fcm('telL2')), 5000)), await fcm('telL2'));
  const S = await device('telS'); await S.page.evaluate(() => { const g = MX.messaging.getToken; MX.messaging.getToken = async () => { await new Promise(r => setTimeout(r, 2500)); return g(); }; });
  await pin(S, 'dorian', '3333'); await S.page.evaluate(() => MX.Auth.clearCurrentUser()); await sleep(4000);
  ok('3.11 Déconnexion pendant l\'inscription : l\'appareil n\'est pas réinscrit ensuite', !(await fcm('telS')), await fcm('telS'));

  const errs = [A, J, S, M1, M2, L, L2].flatMap(d => d.errs).filter(e => !/permission|insufficient|network|offline/i.test(e));
  ok('Z.1 Aucune erreur JavaScript inattendue', errs.length === 0, errs.slice(0, 3));
  await browser.close();
  console.log('\n' + oks + ' ok, ' + gaps + ' écart(s) connu(s), ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
