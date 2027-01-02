// Test de bout en bout — noms des utilisateurs : la VRAIE application (vrai SDK)
// contre les ÉMULATEURS Functions, Auth et Firestore. Données et comptes FICTIFS.
//
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/user_names_ui_e2e_test.js"
//
// Couvre : création avec nom obligatoire, doublon, double clic ; correction par
// l'Administrateur (travail en cours, confirmation) ; enregistrement des profils
// depuis un écran périmé ; écritures exactes d'un ancien appareil ; session d'un
// technicien ouverte pendant la correction ; écrans du responsable.
// OLD_APP_ROOT=dossier d'une version antérieure : section 6 (ancien appareil réel).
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
const PORT = parseInt(process.env.TEST_PORT || '8871');
const PROJECT = 'demo-maintix-pin';
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 600) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('TIMEOUT GLOBAL (240s)'); process.exit(1); }, 240000);
const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };
const serve = (root, port) => http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html'), f = path.join(root, rel);
  if (!f.startsWith(root) || rel.startsWith('/.git') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
}).listen(port, '127.0.0.1');

(async () => {
  serve(ROOT, PORT);
  process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8090';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
  const admin = require(process.env.FIREBASE_ADMIN_REQUIRE_PATH || path.join(ROOT, 'functions', 'node_modules', 'firebase-admin'));
  admin.initializeApp({ projectId: PROJECT });
  const adb = admin.firestore();
  await adb.collection('config').doc('week').set({ label: 'S', num: 1 });
  for (const [id, name, role, pin] of [['kevin', 'Kevin', 'responsable', '1111'], ['jordan', 'Jordan', 'technicien', '2222'], ['dorian', 'Dorian', 'technicien', '3333'], ['vide1', 'Nouveau', 'technicien', null], ['vide2', 'Nouveau', 'technicien', null]]) {
    await adb.collection('users').doc(id).set({ name, role, rank: role === 'responsable' ? role : 'utilisateur', color: '#00aa00' });
    if (pin) await adb.collection('users_private').doc(id).set({ pin: sha(pin) });
  }
  await adb.doc('badges/elec').set({ name: 'Expert', icon: 'E', color: '#123456', mode: 'manual', active: true, priority: 1 });
  await adb.doc('user_badges/ubj').set({ badgeId: 'elec', userName: 'Jordan', badgeName: 'Expert', assignedBy: 'Kevin', assignedAt: admin.firestore.Timestamp.now() });
  const MAIL = 'admin@maintix.local', PASS = 'secret-admin-123';
  const au = await admin.auth().createUser({ email: MAIL, password: PASS }).catch(() => admin.auth().getUserByEmail(MAIL));
  await admin.auth().setCustomUserClaims(au.uid, { mxAdmin: true });
  const user = async id => (await adb.collection('users').doc(id).get()).data();
  const all = async () => (await adb.collection('users').get()).docs.map(d => Object.assign({ id: d.id }, d.data()));
  const waitFor = async (fn, ms) => { const end = Date.now() + (ms || 15000); while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(200); } return null; };

  const notif = (id, userId, more) => adb.collection('notifications').doc(id).set(Object.assign({ type: 'alert', title: id, description: '', icon: '', author: 'Maintix', userId, data: {}, read: false, archived: false, createdAt: admin.firestore.Timestamp.now() }, more));
  // Messagerie push simulée dans la page : l'enregistrement de l'application est réel.
  const fcm = id => adb.doc('fcmTokens/' + id).get().then(s => s.exists ? s.data() : null);
  const phone = (d, id) => d.page.evaluate(t => { MX.messaging = { getToken: async () => t, onMessage() {}, deleteToken: async () => true }; Object.defineProperty(Notification, 'permission', { value: 'granted', configurable: true }); }, id);
  // Autorisation rendue ensuite : sans service worker (bloqué ici), le SDK ferait
  // échouer les appels aux fonctions serveur.
  const register = async (d, id) => { await phone(d, id); await d.page.evaluate(async () => { MX.Auth.setCurrentUser(MX.state.currentUser); await new Promise(r => setTimeout(r, 400)); Object.defineProperty(Notification, 'permission', { value: 'default', configurable: true }); }); };
  const seenBy = d => d.page.evaluate(() => (MX.state.notifications || []).map(n => n.id + (n.read ? ':lue' : '')).sort().join());

  const browser = await chromium.launch();
  // App Check : jeton de débogage factice, échange simulé (aucun appel à Google).
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const appToken = (appId) => b64u({ alg: 'RS256', typ: 'JWT', kid: 'e2e' }) + '.' + b64u({ sub: appId, iss: 'https://firebaseappcheck.googleapis.com/98524288307', aud: ['projects/98524288307', 'projects/' + PROJECT], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }) + '.c2ltdWxl';
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  const device = async (root, port) => {
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript(() => { try { localStorage.setItem('mx_appcheck_debug_token', 'e2e-jeton-debogage-enregistre-0001'); } catch (e) {} });
    await ctx.route('**/*', route => {
      const u = new URL(route.request().url());
      if (u.hostname === 'content-firebaseappcheck.googleapis.com' && u.pathname.endsWith(':exchangeDebugToken')) {
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS, body: '' });
        return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ token: appToken(decodeURIComponent(u.pathname.split('/apps/')[1].replace(/:exchangeDebugToken$/, ''))), ttl: '3600s' }) });
      }
      if (u.hostname.endsWith('googleapis.com')) return route.abort();
      if (u.port === String(port) && u.pathname === '/assets/js/firebase-config.js') return route.fulfill({ status: 200, contentType: TYPES['.js'], body: fs.readFileSync(path.join(root, 'assets/js/firebase-config.js'), 'utf8').split('maintix-c9dbd').join(PROJECT) });
      return route.continue();
    });
    const page = await ctx.newPage(), errs = [], logs = [];
    page.on('console', m => logs.push(m.text()));
    page.on('pageerror', e => errs.push(e.message));
    await page.goto('http://127.0.0.1:' + port + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => typeof auth !== 'undefined' && auth.currentUser && window.MX && MX.state && (MX.state.users || []).length >= 5, null, { timeout: 30000 }).catch(async e => { console.error(logs.slice(-15).join('\n'), errs); throw e; });
    await sleep(800);
    await page.evaluate(() => { const s = document.createElement('style'); s.textContent = '#notif-onboard,#ver-modal-overlay{display:none!important}'; document.head.appendChild(s);
      window.__toasts = []; const t = MX.toast; MX.toast = (m, e) => { window.__toasts.push({ m: String(m), err: !!e }); return t(m, e); }; });
    return { page, errs, ctx };
  };
  const pin = async (d, id, code) => { await d.page.evaluate(async a => { MX.Auth.selectUser(a.id); await new Promise(r => setTimeout(r, 150)); document.getElementById('pin-input').value = a.code; await MX.Auth.confirmPin(); }, { id, code }); return waitFor(() => d.page.evaluate(() => MX.state.currentUser && auth.currentUser && !auth.currentUser.isAnonymous && MX.state.currentUser.id)); };
  const adminLogin = async d => { await d.page.evaluate(async c => { MX.Auth.showLogin && MX.Auth.showLogin(); document.getElementById('login-email').value = c.m; document.getElementById('login-password').value = c.p; await MX.Auth.login({ preventDefault() {} }); }, { m: MAIL, p: PASS }); return waitFor(() => d.page.evaluate(() => !!MX.state.adminUser)); };
  const attempt = (d, body) => d.page.evaluate(async b => { try { await (new Function('return (async () => {' + b + '})()'))(); return 'ok'; } catch (e) { return String(e.code || e.message); } }, body);
  const modal = d => d.page.evaluate(() => ({ open: document.getElementById('modal-bg').classList.contains('show'), title: document.getElementById('m-title').textContent, sub: document.getElementById('m-sub').textContent, err: (document.getElementById('usr-name-err') || {}).textContent || '', confirm: (document.getElementById('usr-name-confirm') || {}).textContent || '', html: document.getElementById('m-body').innerHTML + document.getElementById('m-sub').innerHTML }));
  const press = (d, label, times) => d.page.evaluate(a => { const b = [...document.querySelectorAll('#m-actions button')].find(x => x.textContent.trim() === a.label); for (let i = 0; i < a.times; i++) b.click(); }, { label, times: times || 1 });
  const fill = (d, name, why) => d.page.evaluate(a => { document.getElementById('usr-name-in').value = a.name; const w = document.getElementById('usr-name-why'); if (w) w.value = a.why || ''; }, { name, why });
  const settled = d => waitFor(async () => { const m = await modal(d); return !m.open || m.confirm || (m.err && m.err !== 'Vérification…') ? m : null; }, 20000);
  const openUsers = async d => { await d.page.evaluate(() => MX.showPage('utilisateurs')); await sleep(700); };

  const A = await device(ROOT, PORT), R = await device(ROOT, PORT), T = await device(ROOT, PORT);
  ok('0.1 Connexions : administrateur, responsable, technicien', await adminLogin(A) && await pin(R, 'kevin', '1111') === 'kevin' && await pin(T, 'jordan', '2222') === 'jordan');

  console.log('\n--- 1. Création ---');
  await openUsers(A);
  const scr = await A.page.evaluate(() => { const t = document.getElementById('main-content'); return { add: /Ajouter un utilisateur/.test(t.innerText), fix: t.querySelectorAll('[onclick*="correctName"]').length, free: t.querySelectorAll('[oninput*="\'name\'"]').length, issues: [...t.querySelectorAll('.usr-name-issue')].map(x => x.textContent.trim()) }; });
  ok('1.1 Écran administrateur : bouton d\'ajout, un bouton « Corriger » par fiche, plus aucun nom modifiable librement', scr.add && scr.fix === 5 && scr.free === 0, scr);
  ok('1.2 Les deux fiches « Nouveau » sont signalées', scr.issues.length === 2 && scr.issues.every(x => x === 'Nom à renseigner'), scr.issues);
  await A.page.evaluate(() => MX.Pages.Admin.addUser());
  await fill(A, '   '); await press(A, 'Créer');
  ok('1.3 Nom vide : message, fenêtre ouverte, rien de créé', ((m) => m.open && /obligatoire/.test(m.err))(await modal(A)) && (await all()).length === 5);
  await fill(A, ' JORDAN '); await press(A, 'Créer');
  const m14 = await settled(A);
  ok('1.4 Doublon (autre casse, espaces) : refus du serveur affiché', m14 && m14.open && /déjà utilisé par « Jordan »/.test(m14.err) && (await all()).length === 5, m14);
  await fill(A, 'Nouveau'); await press(A, 'Créer'); await sleep(200);
  ok('1.5 « Nouveau » : refusé', /nom réel/.test((await settled(A)).err));
  await fill(A, 'Paul  Martin'); await press(A, 'Créer', 3);
  const m16 = await settled(A), c16 = (await all()).filter(u => /paul/i.test(u.name));
  ok('1.6 Nom valide, trois clics rapides : une seule fiche, sans rôle particulier', m16 && !m16.open && c16.length === 1 && c16[0].name === 'Paul Martin' && c16[0].role === 'technicien', { m16, c16 });

  console.log('\n--- 2. Correction ---');
  const fix = async (id, name, why) => { await A.page.evaluate(i => MX.Pages.Admin.correctName(i), id); await fill(A, name, why); await press(A, 'Corriger'); await sleep(50); return settled(A); };
  ok('2.1 Sans motif : refusé', /motif/.test((await fix('vide1', 'Luc Petit', '')).err));
  const m22 = await fix('vide1', 'Luc Petit', 'fiche sans nom');
  ok('2.2 Fiche « Nouveau » corrigée, couleur et rôle intacts', !m22.open && ((u) => u.name === 'Luc Petit' && u.color === '#00aa00' && u.role === 'technicien')(await user('vide1')), m22);
  await adb.collection('missions').doc('m1').set({ text: 'Mission', assignedTo: 'Dorian', done: false, ts: admin.firestore.Timestamp.now() });
  const m23 = await fix('dorian', 'Dorian B.', 'initiale');
  ok('2.3 Travail en cours à ce nom : refus expliqué (1 mission), nom inchangé', m23.open && /1 missions/.test(m23.err) && /Réaffectez/.test(m23.err) && (await user('dorian')).name === 'Dorian', m23);
  await adb.collection('missions').doc('m2').set({ text: 'Orpheline', assignedTo: 'Ancienne Collègue', done: false, ts: admin.firestore.Timestamp.now() });
  const m24 = await fix('vide2', 'Ancienne Collègue', 'retour');
  const before = (await user('vide2')).name; await press(A, 'Confirmer'); await sleep(50);
  const m25 = await waitFor(async () => !(await modal(A)).open);
  ok('2.4 Nom encore présent sur une tâche : confirmation demandée avant toute écriture, puis acceptée', /y aura accès/.test(m24.confirm) && before === 'Nouveau' && !!m25 && (await user('vide2')).name === 'Ancienne Collègue', { m24, before });
  await adb.collection('users').doc('xss').set({ name: '<img src=x onerror="window.__xss=1">', role: 'technicien' });
  await waitFor(() => A.page.evaluate(() => MX.state.users.some(u => u.id === 'xss')));
  const m26 = await fix('xss', 'Jordan', 'test'); await openUsers(A);
  ok('2.5 Nom contenant du code dans une ancienne fiche : affiché comme texte, jamais exécuté', /<img/.test(m26.sub) && !/<img/.test(m26.html) && await A.page.evaluate(() => !window.__xss), m26);
  await adb.collection('users').doc('xss').delete();

  const p26 = fix('vide1', 'Lucie Petit', 'prénom');
  while ((await user('vide1')).name !== 'Lucie Petit') await sleep(50);
  await adb.collection('missions').doc('tard').set({ text: 'Tardive', assignedTo: 'Luc Petit', done: false, ts: admin.firestore.Timestamp.now() }); await p26;
  const w26 = await A.page.evaluate(() => (document.getElementById('usr-name-warning') || {}).textContent || '');
  ok('2.6 Mission affectée à l\'ancien nom pendant la correction : avertissement affiché à l\'Administrateur', /1 missions/.test(w26) && /« Lucie Petit »/.test(w26), w26);
  await press(A, 'Compris'); await adb.collection('missions').doc('tard').delete();

  console.log('\n--- 3. Session ouverte pendant la correction ---');
  await T.page.evaluate(() => MX.showPage('mes-missions')); await sleep(800);
  await notif('jo1', 'Jordan'); await notif('jo2', 'Jordan', { read: true }); await notif('tous', 'all'); await notif('pourKevin', 'Kevin');
  await register(T, 'telT'); const t30 = await waitFor(() => fcm('telT'));
  ok('3.0 Inscription push : nom et identifiant de la fiche enregistrés', t30 && t30.userName === 'Jordan' && t30.userId === 'jordan' && t30.token === 'telT', t30);
  await adb.doc('fcmTokens/telFerme').set({ token: 'telFerme', userName: 'Jordan', platform: 'ios', ts: admin.firestore.Timestamp.now() });
  await waitFor(() => T.page.evaluate(() => (MX.state.userBadges.Jordan || []).length === 1));
  const m31 = await fix('jordan', 'Jordan Blanc', 'nom incomplet');
  const s31 = await waitFor(() => T.page.evaluate(() => MX.state.currentUser.name === 'Jordan Blanc' && JSON.parse(localStorage.getItem('mx_user')).name === 'Jordan Blanc'));
  ok('3.1 Le technicien connecté reprend son nom corrigé, sans reconnexion', !m31.open && s31 === true, m31);
  const n31 = await waitFor(async () => (await seenBy(T)) === 'jo1,jo2:lue,tous');
  ok('3.1b Il retrouve aussitôt ses notifications, lues et non lues, et elles seules', n31 === true, await seenBy(T));
  ok('3.1d Badge : affiché aussitôt sous le nouveau nom, sans nouvelle notification « badge obtenu »', !!(await waitFor(() => T.page.evaluate(() => (MX.state.userBadges['Jordan Blanc'] || []).length === 1 && !MX.state.userBadges.Jordan && !!MX.primaryBadge('Jordan Blanc')))) && !(await adb.doc('notifications/badge_ubj').get()).exists);
  const f31 = [await waitFor(async () => { const t = await fcm('telT'); return t.userName === 'Jordan Blanc' && t; }), await fcm('telFerme')];
  ok('3.1e Push : l\'appareil ouvert ET le téléphone resté fermé suivent', f31[0] && f31[0].userId === 'jordan' && f31[1].userName === 'Jordan Blanc', f31);
  await T.page.evaluate(() => MX.Notifs.onItemClick('jo1'));
  ok('3.1c Il peut les gérer sous son nouveau nom (marquer lue)', !!(await waitFor(async () => (await adb.doc('notifications/jo1').get()).data().read === true)));
  // Tâche affectée APRÈS la correction : visible seulement si les écoutes ont été
  // rouvertes au nouveau nom (compteur « n missions » de la page).
  const week = await T.page.evaluate(() => ({ weekKey: MX.weekKeyOf(new Date()), dayId: MX.todayId() }));
  const count = () => T.page.evaluate(() => parseInt((document.getElementById('main-content').innerText.match(/(\d+) missions?/) || [])[1] || '0'));
  const c0 = await count();
  await adb.collection('org_tasks').doc('o3').set(Object.assign({ title: 'Tâche au nouveau nom', assignedTo: ['Jordan Blanc'], slot: 'soir', done: false, status: 'todo', priority: 'normale', itemType: 'tache' }, week));
  const c1 = await waitFor(async () => (await count()) === c0 + 1, 8000);
  ok('3.2 Mes missions, déjà ouverte : une tâche au nouveau nom s\'affiche', c1 === true, { avant: c0, apres: await count() });
  await T.page.evaluate(() => MX.showPage('parametres')); await sleep(700);
  await T.page.evaluate(async () => { document.getElementById('stt-name').value = 'Kevin'; document.getElementById('stt-pseudo').value = 'Jo'; await MX.Pages.Settings._saveProfile(); });
  ok('3.3 Profil : pseudo enregistré, nom en lecture seule et inchangé même si le champ est forcé', await T.page.evaluate(() => document.getElementById('stt-name').readOnly) && ((u) => u.pseudo === 'Jo' && u.name === 'Jordan Blanc')(await user('jordan')));

  console.log('\n--- 4. Écran périmé et ancien appareil ---');
  await R.page.evaluate(async () => { MX.showPage('utilisateurs'); });
  await sleep(700);
  const scrR = await R.page.evaluate(() => { const t = document.getElementById('main-content'); return { add: /Ajouter un utilisateur/.test(t.innerText), fix: t.querySelectorAll('[onclick*="correctName"]').length, save: /Enregistrer les profils/.test(t.innerText) }; });
  ok('4.1 Responsable : ni ajout ni correction proposés, enregistrement des profils conservé', !scrR.add && scrR.fix === 0 && scrR.save, scrR);
  await R.page.evaluate(async () => { MX.state.users = MX.state.users.map(u => Object.assign({}, u, u.id === 'jordan' ? { name: 'Jordan', color: '#ff0000' } : {})); await MX.Pages.Admin.saveUsers(); });
  const u42 = await user('jordan');
  ok('4.2 « Enregistrer les profils » depuis un écran gardant l\'ancien nom : couleur enregistrée, nom corrigé CONSERVÉ', u42.name === 'Jordan Blanc' && u42.color === '#ff0000', u42);
  for (const [who, d] of [['responsable', R], ['administrateur', A]]) {
    const a = await attempt(d, "await db.collection('users').doc('jordan').update({ name: 'Jordan', color: '#00ff00' });"), b = await attempt(d, "await db.collection('users').add({ name: 'Nouveau', role: 'technicien', planningOrder: 9 });"), c = await attempt(d, "await db.collection('users').doc('jordan').update({ name: 'Jordan Blanc', color: '#0000ff' });");
    ok('4.3 Écritures d\'un ancien appareil (' + who + ') : ancien nom et « Nouveau » refusés ; nom à jour accepté', /permission-denied/.test(a) && /permission-denied/.test(b) && c === 'ok', { a, b, c });
  }
  const f44 = [await attempt(R, "await MX.DB.addUser('Intrus');"), await attempt(R, "await MX.DB.correctUserName({ userId: 'jordan', expectedName: 'Jordan Blanc', name: 'Intrus', reason: 'test' });"), await attempt(T, "await MX.DB.addUser('Intrus');")];
  ok('4.4 Responsable et technicien appelant directement les fonctions : refusés', f44.every(x => /permission-denied/.test(x)), f44);
  // Écriture préparée hors ligne AVANT la correction, envoyée après.
  await R.page.evaluate(async () => { await db.disableNetwork(); window.__late = db.collection('users').doc('dorian').update({ name: 'Dorian', color: '#111111' }).then(() => 'ok', e => e.code); });
  await adb.collection('users').doc('dorian').update({ name: 'Dorian Corrigé' });
  const late = await R.page.evaluate(async () => { await db.enableNetwork(); return window.__late; });
  ok('4.5 Écriture hors ligne portant l\'ancien nom, envoyée après la correction : refusée', /permission-denied/.test(late) && (await user('dorian')).name === 'Dorian Corrigé', late);

  // Application à jour, fonctions serveur pas encore déployées.
  await A.ctx.route('**/europe-west1/createUser', r => r.fulfill({ status: 404, headers: CORS, contentType: 'text/html', body: 'Page not found' }));
  const n46 = (await all()).length; await A.page.evaluate(() => MX.Pages.Admin.addUser()); await fill(A, 'Trop Tôt'); await press(A, 'Créer'); await sleep(50);
  const m46 = await settled(A); await press(A, 'Annuler'); await A.ctx.unroute('**/europe-west1/createUser');
  ok('4.6 Fonction serveur absente : message compréhensible, rien de créé', m46.open && /Serveur injoignable/.test(m46.err) && (await all()).length === n46, m46);

  // Déconnexion après un rechargement de la page : l'appareil ne doit plus
  // recevoir les notifications de la personne partie. Puis reconnexion.
  const D = await device(ROOT, PORT); await pin(D, 'dorian', '3333'); await register(D, 'telD'); const d49 = await waitFor(() => fcm('telD'));
  await D.page.reload({ waitUntil: 'load' }); await D.page.waitForFunction(() => window.MX && MX.state && (MX.state.users || []).length >= 5 && auth.currentUser && !auth.currentUser.isAnonymous, null, { timeout: 20000 });
  await D.page.evaluate(() => MX.Auth.clearCurrentUser());
  ok('4.9 Déconnexion après rechargement : appareil désinscrit', d49 && !!(await waitFor(async () => !(await fcm('telD')), 8000)));
  await D.page.waitForFunction(() => auth.currentUser && auth.currentUser.isAnonymous); await sleep(500); await pin(D, 'dorian', '3333'); await register(D, 'telD');
  const d410 = await waitFor(() => fcm('telD'));
  ok('4.10 Reconnexion : réinscrit sous le nom actuel', d410 && d410.userName === 'Dorian Corrigé' && d410.userId === 'dorian', d410);
  const x411 = [await attempt(D, "await MX.DB.saveFcmToken('vol', 'Kevin', 'ios');"), await fcm('vol')];
  ok('4.11 S\'inscrire sous le nom d\'un collègue depuis l\'application : refusé', /permission-denied/.test(x411[0]) && x411[1] === null, x411);
  ok('4.12 Aucune erreur JavaScript sur cet appareil', !D.errs.length, D.errs); await D.ctx.close();

  // Transfert interrompu : 2 notifications encore à l'ancien nom. La première
  // réponse (incomplète) est simulée, la reprise passe par la vraie fonction.
  await notif('reste1', 'Luc Petit'); await notif('reste2', 'Luc Petit');
  await adb.doc('server_locks/name_vide1').set({ userId: 'vide1', from: 'Luc Petit', to: 'Lucie Petit', status: 'pending', why: null, inherited: false, moved: 1 });
  await A.ctx.route('**/europe-west1/correctUserName', r => r.request().method() === 'OPTIONS' ? r.fulfill({ status: 204, headers: CORS, body: '' }) : r.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ result: { ok: true, name: 'Lucie Petit', warning: 'PAS terminé', notifications: { status: 'pending', complete: false, moved: 1, left: 2 } } }) }));
  await openUsers(A); await A.page.evaluate(() => { window.__toasts = []; MX.Pages.Admin.correctName('vide1'); }); await fill(A, 'Lucie Petit', 'reprise'); await press(A, 'Corriger');
  const m47 = await waitFor(async () => { const m = await modal(A); return /transfert incomplet/.test(m.title) && m; }), t47 = await A.page.evaluate(() => window.__toasts.filter(t => !t.err).length);
  ok('4.7 Transfert incomplet : fenêtre « transfert incomplet », aucun message de réussite', !!m47 && t47 === 0, { m47, t47 });
  await A.ctx.unroute('**/europe-west1/correctUserName'); await press(A, 'Reprendre le transfert');
  const c48 = await waitFor(async () => !(await modal(A)).open), d48 = (await adb.collection('notifications').where('userId', '==', 'Lucie Petit').get()).size;
  ok('4.8 « Reprendre le transfert » : terminé, puis seulement annoncé comme réussi', c48 === true && d48 === 2 && (await adb.doc('server_locks/name_vide1').get()).data().status === 'done' && await A.page.evaluate(() => window.__toasts.some(t => !t.err)), d48);

  // Suppression d'une personne connectée, depuis l'écran d'administration.
  await adb.collection('users').doc('marie').set({ name: 'Marie', role: 'technicien', rank: 'utilisateur' }); await adb.collection('users_private').doc('marie').set({ pin: sha('5555') });
  const M = await device(ROOT, PORT); await pin(M, 'marie', '5555'); await register(M, 'telM'); const m0 = await waitFor(() => fcm('telM')), w0 = await attempt(M, "await db.collection('users').doc('marie').update({ pseudo: 'Ma' });");
  await openUsers(A); await A.page.evaluate(() => { window.__toasts = []; MX.Pages.Admin.delUser('marie'); }); await A.page.evaluate(() => [...document.querySelectorAll('#m-actions button')].find(b => b.textContent.trim() === 'Supprimer').click());
  const g1 = await waitFor(async () => !(await user('marie'))), g2 = await waitFor(async () => !(await fcm('telM')), 5000);
  ok('4.13 Suppression depuis l\'écran : fiche effacée, appareil désinscrit, confirmation affichée', w0 === 'ok' && !!m0 && !!g1 && !!g2 && !!(await waitFor(() => A.page.evaluate(() => window.__toasts.some(t => /^Supprimé/.test(t.m) && !t.err)))), { w0, m0, g1, g2 });
  const w1 = [await attempt(M, "await db.collection('notifications').add({ type: 'x', title: 't', description: '', userId: 'all', read: false, archived: false, createdAt: firebase.firestore.FieldValue.serverTimestamp() });"), await attempt(M, "await db.collection('stock_movements').limit(1).get({ source: 'server' });"), await attempt(M, "await MX.DB.saveFcmToken('telM', 'Marie', 'ios');")];
  ok('4.14 Son appareil encore connecté : écriture, lecture protégée et réinscription push refusées aussitôt', w1.every(x => /permission-denied/.test(x)), w1);
  await M.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  ok('4.15 Retour sur l\'application : session fermée, nouvelle saisie du PIN demandée', !!(await waitFor(() => M.page.evaluate(() => !MX.state.currentUser))));
  const w2 = await attempt(M, "await MX.Functions.httpsCallable('verifyPin')({ userId: 'marie', pin: '5555' });");
  ok('4.16 Reconnexion avec son ancien PIN : refusée', /permission-denied/.test(w2) && !M.errs.length, { w2, errs: M.errs }); await M.ctx.close();

  console.log('\n--- 5. Écrans ---');
  ok('5.1 Aucune erreur JavaScript', A.errs.length + R.errs.length + T.errs.length === 0, A.errs.concat(R.errs, T.errs).slice(0, 3));

  if (process.env.OLD_APP_ROOT) {
    console.log('\n--- 6. Application antérieure réelle ---');
    const old = path.resolve(process.env.OLD_APP_ROOT); serve(old, PORT + 1);
    const O = await device(old, PORT + 1); await pin(O, 'kevin', '1111'); await openUsers(O);
    await O.page.evaluate(async () => { MX.state.users = MX.state.users.map(u => Object.assign({}, u, u.id === 'jordan' ? { name: 'Jordan' } : {})); await MX.Pages.Admin.saveUsers(); });
    ok('6.1 Ancienne version, écran périmé, « Enregistrer les profils » : nom corrigé conservé, refus affiché', (await user('jordan')).name === 'Jordan Blanc' && await O.page.evaluate(() => window.__toasts.some(t => t.err)));
    await sleep(500); await O.page.evaluate(async () => { window.__toasts = []; await MX.Pages.Admin.saveUsers(); });
    ok('6.2 Ancienne version à jour des noms : enregistrement accepté', await O.page.evaluate(() => window.__toasts.some(t => !t.err && /enregistrés/.test(t.m))), await O.page.evaluate(() => window.__toasts));
    const n = (await all()).length; await O.page.evaluate(() => MX.Pages.Admin.addUser()); await sleep(1200);
    ok('6.3 Ancienne version, « Ajouter un utilisateur » : aucune fiche « Nouveau » créée', (await all()).length === n);
    await O.page.evaluate(async () => { window.__toasts = []; MX.Pages.Admin.updUser('vide1', 'name', 'Renommée'); await MX.Pages.Admin.saveUsers(); });
    ok('6.4 Ancienne version, renommage à l\'écran par un responsable : refusé, message affiché', (await user('vide1')).name === 'Lucie Petit' && await O.page.evaluate(() => window.__toasts.some(t => t.err && /refusée/.test(t.m))), await O.page.evaluate(() => window.__toasts));
    const Z = await device(old, PORT + 1); await adminLogin(Z); await Z.page.evaluate(() => { window.__toasts = []; MX.Pages.Admin.delUser('vide1'); }); await Z.page.evaluate(() => [...document.querySelectorAll('#m-actions button')].find(b => b.textContent.trim() === 'Supprimer').click());
    ok('6.4b Ancienne version, suppression par l\'Administrateur : refusée, message affiché, fiche intacte', !!(await waitFor(() => Z.page.evaluate(() => window.__toasts.some(t => t.err)))) && !!(await user('vide1'))); await Z.ctx.close();
    await O.page.evaluate(() => MX.showPage('parametres')); await sleep(700);
    const prof = async (name, pseudo) => { await O.page.evaluate(async a => { window.__toasts = []; document.getElementById('stt-name').value = a.name; document.getElementById('stt-pseudo').value = a.pseudo; await MX.Pages.Settings._saveProfile(); }, { name, pseudo }); return user('kevin'); };
    const k1 = await prof('Kevin Renommé', 'KR'), k2 = await prof('Kevin', 'K2');
    ok('6.5 Ancienne version, profil d\'un responsable : avec un nouveau nom, refusé en entier ; nom inchangé, pseudo enregistré', k1.name === 'Kevin' && k1.pseudo === undefined && k2.name === 'Kevin' && k2.pseudo === 'K2', { k1, k2 });
    // Technicien connecté sur l'ancienne version pendant la correction de SON nom.
    await adb.collection('users').doc('olive').set({ name: 'Olive', role: 'technicien', rank: 'utilisateur' }); await adb.collection('users_private').doc('olive').set({ pin: sha('4444') });
    const V = await device(old, PORT + 1); await pin(V, 'olive', '4444');
    await notif('ol1', 'Olive'); await register(V, 'telO'); const v0 = await waitFor(() => fcm('telO'));
    const mv = await fix('olive', 'Olive Martin', 'nom incomplet');
    await register(V, 'telO'); await sleep(1000); const v1 = await fcm('telO'); // se réinscrit sous l'ancien nom
    await sleep(1000);
    const nom = () => V.page.evaluate(() => MX.state.currentUser && MX.state.currentUser.name);
    const nb = async () => /ol1/.test(await seenBy(V)), na = await nb(), a66 = await nom(); await V.page.reload({ waitUntil: 'load' }); await V.page.waitForFunction(() => MX.state.users && MX.state.users.length >= 5 && auth.currentUser); await sleep(1500);
    const b66 = await nom(); await V.page.evaluate(() => MX.Auth.clearCurrentUser()); await V.page.waitForFunction(() => auth.currentUser && auth.currentUser.isAnonymous); await sleep(800); await pin(V, 'olive', '4444'); const c66 = await nom(), nc = await waitFor(nb), v2 = await fcm('telO');
    console.log('     ancienne version : nom en session ' + JSON.stringify({ apresCorrection: a66, apresRechargement: b66, apresReconnexion: c66, notificationVisible: [na, !!nc] }));
    ok('6.6 Ancienne version, technicien connecté : nom corrigé et notifications retrouvés à la reconnexion', !mv.open && c66 === 'Olive Martin' && nc === true, { a66, b66, c66, na, nc });
    ok('6.7 Ancienne version, push : inscrite sans identifiant, suit la correction, ne peut pas revenir à l\'ancien nom', v0 && v0.userName === 'Olive' && !v0.userId && v1 && v1.userName === 'Olive Martin' && (!v2 || v2.userName === 'Olive Martin'), { v0, v1, v2 });
  }
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  await browser.close(); process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
