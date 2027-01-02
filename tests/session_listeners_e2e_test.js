// Test de bout en bout — LOT 0 : cycle de vie des écouteurs Firestore lors des
// changements de session (démarrage anonyme, connexion PIN, déconnexion,
// reconnexion, autre rôle, rétrogradation, actualisation de la page).
// La VRAIE application (index.html, vrai SDK) contre les ÉMULATEURS Functions
// (verifyPin), Auth et Firestore (vraies règles firestore.rules).
//
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/session_listeners_e2e_test.js"
//
// Les écouteurs sont COMPTÉS sans dépendre de l'implémentation : db.js est
// servi avec, en tête, une instrumentation de Query/DocumentReference.onSnapshot
// (fichier du dépôt inchangé, réponse réseau interceptée — même principe que
// firebase-config.js ci-dessous).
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
const PORT = 8817;
const BASE = 'http://127.0.0.1:' + PORT;
const PROJECT = 'demo-maintix-pin';
const FUNCTIONS_DIR = path.join(ROOT, 'functions');
let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label); }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (360s)'); process.exit(1); }, 360000);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const srv = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html');
  const f = path.join(ROOT, rel);
  if (!f.startsWith(ROOT) || rel.startsWith('/.git') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, '127.0.0.1');

// Compteur global d'écouteurs Firestore (créés / actifs), injecté AVANT db.js.
const LISTENER_PROBE = '(function(){var c={created:0,active:0};window.__fsListeners=c;' +
  '[firebase.firestore.Query,firebase.firestore.DocumentReference].forEach(function(K){var o=K.prototype.onSnapshot;' +
  'K.prototype.onSnapshot=function(){c.created++;c.active++;var u=o.apply(this,arguments),done=false;' +
  'return function(){if(!done){done=true;c.active--;}return u.apply(this,arguments);};};});})();\n';
// Compteur PAR fonction MX.DB.listen* (appels / abonnements actifs), injecté APRÈS
// db.js : un abonnement n'est « inactif » que si la fonction renvoie son
// désabonnement et que l'application l'appelle (sinon il reste compté actif).
const DB_LISTEN_PROBE = '\n;(function(){var D=window.MX&&window.MX.DB;if(!D)return;var st={};window.__dbListen=st;' +
  'Object.keys(D).forEach(function(k){if(!/^listen/.test(k)||typeof D[k]!=="function")return;var o=D[k];' +
  'D[k]=function(){var s=st[k]=st[k]||{calls:0,active:0};s.calls++;s.active++;var u=o.apply(this,arguments);' +
  'if(typeof u!=="function")return u;var done=false;return function(){if(!done){done=true;s.active--;}return u.apply(this,arguments);};};});})();\n';
// TOUS les écouteurs globaux ouverts par setupListeners() (app.js) — liste
// vérifiée par le contrôle 0.1 contre le code source d'app.js.
const APP_FNS = ['listenAbsences', 'listenAlertRules', 'listenAlerts', 'listenAllTasks', 'listenAnnouncements', 'listenAssignments',
  'listenBadges', 'listenChecks', 'listenCsoAlerts', 'listenDailyClaims', 'listenHistory', 'listenLogs', 'listenMessages', 'listenMissions',
  'listenNavVisibility', 'listenNotes', 'listenNotifications', 'listenOrders', 'listenPlanning', 'listenPlanningShifts', 'listenPresence',
  'listenProducts', 'listenRoles', 'listenStockChecks', 'listenStockFamilies', 'listenStockZones', 'listenTeams', 'listenTransfers',
  'listenTriggeredAlerts', 'listenUserBadges', 'listenUsers', 'listenWeek', 'listenWeekSlots'];

(async () => {
  process.chdir(FUNCTIONS_DIR);
  process.env.GCLOUD_PROJECT = PROJECT;
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  if (admin.apps.length === 0) admin.initializeApp({ projectId: PROJECT });
  const adb = admin.firestore();
  const FV = admin.firestore.FieldValue;
  await adb.collection('config').doc('week').set({ label: 'S', num: 1 });
  const P = [
    { id: 'kevin', name: 'Kevin', role: 'responsable', rank: 'responsable', pin: '1111' },
    { id: 'jordan', name: 'Jordan', role: 'technicien', rank: 'utilisateur', pin: '2222' },
    { id: 'dorian', name: 'Dorian', role: 'technicien', rank: 'utilisateur', pin: '3333' },
    { id: 'alban', name: 'Alban', role: 'responsable', rank: 'responsable', pin: '8888' },
  ];
  for (const p of P) {
    await adb.collection('users').doc(p.id).set({ name: p.name, role: p.role, rank: p.rank, color: null });
    await adb.collection('users_private').doc(p.id).set({ pin: sha(p.pin) });
  }
  const tplDoc = (name, order) => ({ name, active: true, archived: false, version: 1, order,
    columns: [{ key: 'c1', sourceShiftTemplateId: 'st-e2e', name: 'Matin', icon: '', color: '#FDE047', start: '08:00', end: '16:00', capturedAt: '' }],
    days: { lundi: { c1: { active: true, missions: [{ id: 'm-' + order, text: 'Ronde ' + name, order: 0 }] } } } });
  await adb.collection('week_templates').doc('tpl-a').set(tplDoc('Modèle A', 1));
  await adb.collection('missions').doc('mis-0').set({ text: 'Mission initiale', done: false, ts: FV.serverTimestamp() });

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  // App Check en mode débogage : échange du jeton simulé (aucune requête réelle).
  const DEBUG_TOKEN = 'e2e-jeton-debogage-enregistre-0001';
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const appToken = (appId) => b64u({ alg: 'RS256', typ: 'JWT', kid: 'e2e' }) + '.' + b64u({ sub: appId, iss: 'https://firebaseappcheck.googleapis.com/98524288307', aud: ['projects/98524288307', 'projects/' + PROJECT], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }) + '.c2ltdWxl';
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  await ctx.addInitScript({ content: 'try{localStorage.setItem("mx_appcheck_debug_token",' + JSON.stringify(DEBUG_TOKEN) + ')}catch(e){}' });
  await ctx.route('**/*', async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    if (u.hostname === 'content-firebaseappcheck.googleapis.com' && u.pathname.endsWith(':exchangeDebugToken')) {
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS, body: '' });
      const appId = decodeURIComponent(u.pathname.split('/apps/')[1].replace(/:exchangeDebugToken$/, ''));
      return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ token: appToken(appId), ttl: '3600s' }) });
    }
    if (u.hostname.endsWith('googleapis.com')) return route.abort();
    if (u.hostname === '127.0.0.1' && u.port === String(PORT) && u.pathname === '/assets/js/firebase-config.js') {
      return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: fs.readFileSync(path.join(ROOT, 'assets/js/firebase-config.js'), 'utf8').split('maintix-c9dbd').join(PROJECT) });
    }
    if (u.hostname === '127.0.0.1' && u.port === String(PORT) && u.pathname === '/assets/js/db.js') {
      return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: LISTENER_PROBE + fs.readFileSync(path.join(ROOT, 'assets/js/db.js'), 'utf8') + DB_LISTEN_PROBE });
    }
    return route.continue();
  });
  const errs = [];
  const ev = (page, fn, ...a) => page.evaluate(fn, ...a);
  const wireErrors = (page) => page.on('pageerror', e => errs.push(e.message));
  const waitBoot = async (page) => {
    await page.waitForFunction(() => typeof auth !== 'undefined' && auth.currentUser && window.MX && MX.state && (MX.state.users || []).length >= 4, null, { timeout: 30000 });
    await page.waitForTimeout(1200);
  };
  const pinLogin = (page, id, pin) => ev(page, async (a) => {
    MX.Auth.selectUser(a.id); await new Promise(r => setTimeout(r, 150));
    document.getElementById('pin-input').value = a.pin;
    await MX.Auth.confirmPin(); await new Promise(r => setTimeout(r, 1500));
    return { err: (document.getElementById('pin-error') || {}).textContent || '', cu: MX.state.currentUser && MX.state.currentUser.id };
  }, { id, pin });
  const logout = async (page) => {
    await ev(page, async () => { MX.Auth.clearCurrentUser(); });
    await page.waitForFunction(() => auth.currentUser && auth.currentUser.isAnonymous, null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(1500);
  };
  const counters = (page) => ev(page, (fns) => {
    const st = window.__dbListen || {};
    const per = {}; fns.concat(['listenShiftTemplates', 'listenWeekTemplates']).forEach(f => { per[f] = Object.assign({ calls: 0, active: 0 }, st[f] || {}); });
    return Object.assign({}, window.__fsListeners, { per });
  }, APP_FNS);
  { // 0.1 : la liste APP_FNS correspond exactement aux appels de setupListeners() dans app.js
    // Fins de ligne normalisées (CRLF sous Windows avec core.autocrlf) : le
    // découpage ci-dessous suppose des LF.
    const appSrc = fs.readFileSync(path.join(ROOT, 'assets/js/app.js'), 'utf8').replace(/\r\n/g, '\n');
    const start = appSrc.indexOf('  function setupListeners() {');
    const body = appSrc.slice(start, appSrc.indexOf('\n  }\n', start));
    const inCode = Array.from(new Set((body.match(/DB\.listen[A-Za-z]+/g) || []).map(s => s.slice(3)))).sort();
    ok('0.1 Tous les écouteurs globaux de setupListeners() sont contrôlés (' + inCode.length + ')', JSON.stringify(inCode) === JSON.stringify(APP_FNS.slice().sort()), JSON.stringify(inCode));
  }
  const snap = (page) => ev(page, () => ({ users: (MX.state.users || []).length, missions: (MX.state.missions || []).length, uid: auth.currentUser && auth.currentUser.uid, anon: !!(auth.currentUser && auth.currentUser.isAnonymous) }));
  const wtState = (page) => ev(page, () => (MX.Pages.WeekTpl && typeof MX.Pages.WeekTpl._state === 'function') ? MX.Pages.WeekTpl._state() : null);
  const openWeekTpl = (page) => ev(page, async () => {
    MX.showPage('gestion-semaine-tech'); await new Promise(r => setTimeout(r, 400));
    if (MX.Pages.GestSemaine && MX.state.currentPage === 'gestion-semaine-tech') { MX.Pages.GestSemaine._setTab('weektpl'); await new Promise(r => setTimeout(r, 1500)); }
    return { page: MX.state.currentPage, txt: (document.getElementById('wt-root') || {}).textContent || '' };
  });
  // Relancés : chaque écouteur global a été RÉ-ouvert (nouvel appel) ; sans
  // doublon : exactement UN abonnement actif par écouteur global.
  const relaunched = (a, b) => APP_FNS.every(f => b.per[f].calls > a.per[f].calls);
  const noDup = (b) => APP_FNS.every(f => b.per[f].active === 1);
  const brief = (c) => APP_FNS.map(f => f.replace('listen', '') + ':' + c.per[f].calls + '/' + c.per[f].active).join(' ');

  // ═══ 1. Premier démarrage (session anonyme) ═══
  let page = await ctx.newPage(); wireErrors(page);
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await waitBoot(page);
  const c1 = await counters(page), s1 = await snap(page);
  ok('1.1 Premier démarrage : session anonyme, écouteurs de l\'application actifs (un par écouteur global)', s1.anon && c1.active >= 25 && noDup(c1), brief(c1));
  ok('1.2 Données chargées au démarrage (utilisateurs, missions)', s1.users === 4 && s1.missions === 1, JSON.stringify(s1));

  // ═══ 2. Connexion PIN (responsable) ═══
  await adb.collection('notifications').doc('n-kevin').set({ userId: 'Kevin', title: 'Pour Kevin', read: false, archived: false, createdAt: FV.serverTimestamp() });
  await page.waitForTimeout(800);
  let lk = await pinLogin(page, 'kevin', '1111');
  const c2 = await counters(page), s2 = await snap(page);
  ok('2.1 Connexion PIN : écouteurs arrêtés puis relancés pour la nouvelle session', lk.cu === 'kevin' && relaunched(c1, c2), brief(c2));
  ok('2.2 Aucun doublon d\'écouteur après connexion (un seul abonnement actif par écouteur)', noDup(c2), brief(c2));
  ok('2.3 Données existantes conservées (utilisateurs, missions)', s2.users === s1.users && s2.missions === s1.missions, JSON.stringify(s2));
  ok('2.4 Notifications refiltrées pour l\'utilisateur connecté (notification personnelle visible)', await ev(page, () => (MX.state.notifications || []).some(n => n.title === 'Pour Kevin')));

  // ═══ 3. Semaines types (responsable) ═══
  let wt = await openWeekTpl(page);
  ok('3.1 Semaines types : liste affichée pour le responsable', /Modèle A/.test(wt.txt), wt.txt.slice(0, 160));

  // ═══ 4. Déconnexion ═══
  await page.evaluate(() => MX.showPage('home'));
  const c3 = await counters(page);
  await logout(page);
  const c4 = await counters(page), s4 = await snap(page);
  ok('4.1 Déconnexion : écouteurs relancés pour la session anonyme, sans doublon', s4.anon && relaunched(c3, c4) && noDup(c4), brief(c4));
  const w4 = await wtState(page);
  ok('4.2 Semaines types : écouteur fermé et état local effacé à la déconnexion', !!w4 && w4.listening === false && w4.count === 0, JSON.stringify(w4));
  ok('4.3 Données toujours présentes après déconnexion (aucune disparition)', s4.users === s1.users && s4.missions === s1.missions, JSON.stringify(s4));

  // ═══ 5. Reconnexion avec le même compte + ajout d'un modèle ═══
  lk = await pinLogin(page, 'kevin', '1111');
  await adb.collection('week_templates').doc('tpl-b').set(tplDoc('Modèle B', 2));
  await page.waitForTimeout(1200);
  wt = await openWeekTpl(page);
  ok('5.1 Reconnexion : un modèle ajouté pendant la session reconnectée apparaît', lk.cu === 'kevin' && /Modèle B/.test(wt.txt), wt.txt.slice(0, 200));
  ok('5.2 Aucun doublon (Modèle A affiché une seule fois)', (wt.txt.match(/Modèle A/g) || []).length === 1, wt.txt.slice(0, 200));
  const w5 = await wtState(page);
  ok('5.3 Un seul écouteur week_templates actif', !!w5 && w5.listening === true && w5.count === 2, JSON.stringify(w5));
  await adb.collection('missions').doc('mis-1').set({ text: 'Mission après reconnexion', done: false, ts: FV.serverTimestamp() });
  await page.waitForTimeout(1200);
  ok('5.4 Missions : mise à jour en direct après reconnexion', await ev(page, () => (MX.state.missions || []).some(m => m.text === 'Mission après reconnexion')));

  // ═══ 6. Connexion avec un autre rôle (technicien) ═══
  await page.evaluate(() => MX.showPage('home'));
  await logout(page);
  const lj = await pinLogin(page, 'jordan', '2222');
  const w6 = await wtState(page);
  ok('6.1 Technicien : aucun modèle de l\'ancienne session en mémoire', lj.cu === 'jordan' && !!w6 && w6.count === 0 && w6.listening === false, JSON.stringify(w6));
  const g6 = await openWeekTpl(page);
  ok('6.2 Technicien : Gestion semaine tech toujours inaccessible', g6.page !== 'gestion-semaine-tech' && !/Modèle/.test(g6.txt), JSON.stringify(g6).slice(0, 160));
  // Checklist : une coche week_slots du technicien après les relances d'écouteurs.
  const wk = await ev(page, () => MX.weekKeyOf(new Date()));
  const today = await ev(page, () => MX.todayId());
  await adb.collection('week_slots').doc(wk).set({ weekKey: wk, label: 'S', days: { [today]: [{ id: 'i1', shiftTemplateId: 'st', name: 'Matin', userId: 'jordan', userName: 'Jordan', tasks: [{ id: 't1', text: 'Tâche e2e', done: false }] }] } }, { merge: true });
  await page.waitForTimeout(1200);
  const tick = await ev(page, async (a) => { try { await MX.DB.setWeekSlotTaskDone(a.wk, a.today, 'i1', 't1', true, 'Jordan'); } catch (e) { return 'ERR ' + (e.code || e.message); } await new Promise(r => setTimeout(r, 1200));
    const inst = ((MX.state.weekSlots && MX.state.weekSlots.days && MX.state.weekSlots.days[a.today]) || []).find(i => i.id === 'i1');
    return inst && inst.tasks[0].done === true ? 'ok' : 'non reflété'; }, { wk, today });
  ok('6.3 Checklist : coche du technicien enregistrée et reflétée par l\'écouteur relancé', tick === 'ok', tick);
  const pages6 = await ev(page, async () => { const r = {}; for (const p of ['today-cl', 'mes-missions', 'planning', 'notifs', 'home']) { MX.showPage(p); await new Promise(x => setTimeout(x, 400)); r[p] = (document.getElementById('main-content') || {}).textContent.length > 20; } return r; });
  ok('6.4 Checklist, Mes missions, planning, notifications, accueil : affichés après changement de session', Object.values(pages6).every(Boolean), JSON.stringify(pages6));

  // ═══ 7. Rétrogradation responsable → technicien (Kevin) ═══
  await logout(page);
  lk = await pinLogin(page, 'kevin', '1111');
  await openWeekTpl(page);
  await adb.collection('users').doc('kevin').update({ role: 'technicien', rank: 'utilisateur' });
  await adb.collection('users_private').doc('kevin').set({ sessionsValidAfter: Math.floor(Date.now() / 1000) + 1 }, { merge: true });
  await page.waitForTimeout(2200);
  const c7a = await counters(page);
  await ev(page, async () => { await MX.Auth.checkPinSessionRoleNow(); });
  await page.waitForFunction(() => auth.currentUser && auth.currentUser.isAnonymous, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const c7b = await counters(page), w7 = await wtState(page);
  ok('7.1 Rétrogradation détectée : session fermée, écouteurs relancés sans doublon, modèles effacés de la mémoire', (await snap(page)).anon && relaunched(c7a, c7b) && noDup(c7b) && !!w7 && w7.count === 0, brief(c7b) + ' ' + JSON.stringify(w7));
  const lk2 = await pinLogin(page, 'kevin', '1111');
  const id7 = await ev(page, async () => (await auth.currentUser.getIdTokenResult()).claims.role);
  const g7 = await openWeekTpl(page);
  ok('7.2 Reconnexion en technicien : aucun accès aux Semaines types', lk2.cu === 'kevin' && id7 === 'technicien' && g7.page !== 'gestion-semaine-tech', JSON.stringify({ lk2, id7, page: g7.page }));
  await adb.collection('users').doc('kevin').update({ role: 'responsable', rank: 'responsable' });

  // ═══ 8. Actualisation de la page ═══
  await logout(page);
  lk = await pinLogin(page, 'kevin', '1111');
  await page.reload({ waitUntil: 'load' });
  await waitBoot(page);
  await page.waitForFunction(() => MX.state.currentUser && MX.state.currentUser.id === 'kevin', null, { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(1500);
  const c8 = await counters(page), s8 = await snap(page);
  const g8 = await openWeekTpl(page);
  ok('8.1 Actualisation : session conservée, écouteurs actifs sans doublon, données présentes', !s8.anon && noDup(c8) && s8.missions === 2, brief(c8) + ' ' + JSON.stringify(s8));
  ok('8.2 Actualisation : Semaines types à jour (Modèle A et Modèle B)', /Modèle A/.test(g8.txt) && /Modèle B/.test(g8.txt), g8.txt.slice(0, 200));

  // ═══ 10. Pages et écouteurs propres aux pages après changement de session ═══
  const mainTxt = (p) => ev(p, () => ({ page: MX.state.currentPage, txt: (document.getElementById('main-content') || {}).textContent || '',
    edit: !!document.querySelector('#main-content [onmousedown*="_cellMouseDown"], #main-content .plnx-user-acts, #main-content .plng-user-actions') }));
  const showP = (p, id) => ev(p, async (i) => { MX.showPage(i); await new Promise(r => setTimeout(r, 1500)); }, id);
  await logout(page);
  await pinLogin(page, 'kevin', '1111');
  await showP(page, 'org-resp');
  const or0 = await mainTxt(page);
  await logout(page);
  const or1 = await mainTxt(page);
  ok('10.1 Organisation Responsable : après déconnexion, le contenu du responsable n\'est plus affiché', or0.page === 'org-resp' && !/Accès réservé/.test(or0.txt)
    && (or1.page !== 'org-resp' || /Accès réservé/.test(or1.txt)), JSON.stringify({ avant: or0.txt.slice(0, 60), apres: or1.page + ' ' + or1.txt.slice(0, 80) }));
  await pinLogin(page, 'kevin', '1111');
  await showP(page, 'planning');
  const pl0 = await mainTxt(page);
  await logout(page);
  const pl1 = await mainTxt(page);
  ok('10.2 Planning : après déconnexion, plus aucun contrôle d\'édition du responsable', pl0.page === 'planning' && pl0.edit === true && pl1.edit === false, JSON.stringify({ avant: pl0.edit, apres: pl1.edit, page: pl1.page }));
  await pinLogin(page, 'jordan', '2222');
  const pl2 = await mainTxt(page);
  ok('10.3 Responsable → technicien sur la même page : planning en lecture seule pour le technicien', pl2.edit === false, JSON.stringify({ page: pl2.page, edit: pl2.edit }));
  await logout(page);
  await pinLogin(page, 'kevin', '1111');
  await ev(page, async () => { MX.showPage('gestion-semaine-tech'); await new Promise(r => setTimeout(r, 1500)); });
  const g10a = await counters(page);
  await logout(page);
  const g10b = await counters(page);
  ok('10.4 Gestion semaine tech : écouteurs de la page (semaine, modèles de créneaux) fermés à la déconnexion',
    g10a.per.listenShiftTemplates.active >= 1 && g10b.per.listenShiftTemplates.active === 0 && g10b.per.listenWeekSlots.active === 1,
    JSON.stringify({ avant: { st: g10a.per.listenShiftTemplates, ws: g10a.per.listenWeekSlots }, apres: { st: g10b.per.listenShiftTemplates, ws: g10b.per.listenWeekSlots } }));
  await pinLogin(page, 'kevin', '1111');
  await adb.collection('shift_templates').doc('st-audit').set({ name: 'Créneau audit', icon: '', color: '#3B82F6', start: '07:00', end: '15:00', active: true, order: 9, tasks: [] });
  const g10c = await ev(page, async () => { MX.showPage('gestion-semaine-tech'); await new Promise(r => setTimeout(r, 400)); MX.Pages.GestSemaine._setTab('templates'); await new Promise(r => setTimeout(r, 1500)); return (document.getElementById('main-content') || {}).textContent || ''; });
  ok('10.5 Gestion semaine tech : après reconnexion, modèles de créneaux à jour (nouveau créneau visible)', /Créneau audit/.test(g10c), g10c.slice(0, 160));
  await ev(page, () => MX.showPage('home'));

  // ═══ 11. Renouvellement du jeton, puis changement de rôle SANS changement d'UID ═══
  await logout(page);
  await pinLogin(page, 'kevin', '1111');
  // Connexion réellement établie (verifyPin peut attendre ~2 s après une révocation) et relance terminée.
  await page.waitForFunction(() => auth.currentUser && !auth.currentUser.isAnonymous && MX.state.currentUser && MX.state.currentUser.id === 'kevin', null, { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(1500);
  await openWeekTpl(page);
  // Mesure seulement une fois les relances liées à la connexion terminées (compteurs stables 2 s).
  let c11a = await counters(page);
  for (let i = 0; i < 10; i++) { await page.waitForTimeout(2000); const n = await counters(page); if (APP_FNS.every(f => n.per[f].calls === c11a.per[f].calls)) break; c11a = n; }
  await ev(page, async () => { for (let i = 0; i < 3; i++) { await auth.currentUser.getIdToken(true); await new Promise(r => setTimeout(r, 1200)); } });
  const c11b = await counters(page);
  // (Gestion semaine tech est ouverte : son écouteur de semaine s'ajoute à l'écouteur global → 2 abonnements légitimes.)
  ok('11.1 Renouvellement normal du jeton (3 fois) : aucune relance des écouteurs, aucun doublon',
    APP_FNS.every(f => c11b.per[f].calls === c11a.per[f].calls)
    && APP_FNS.every(f => c11b.per[f].active === (f === 'listenWeekSlots' ? 2 : 1)),
    brief(c11a) + ' → ' + brief(c11b));
  const uid11 = await ev(page, () => auth.currentUser.uid);
  await adb.collection('users').doc('kevin').update({ role: 'technicien', rank: 'utilisateur' });
  await adb.collection('users_private').doc('kevin').set({ sessionsValidAfter: Math.floor(Date.now() / 1000) + 1 }, { merge: true });
  // Nouveau jeton émis par la vraie fonction verifyPin pour le MÊME appareil (même UID), posé sans déconnexion.
  const r11 = await ev(page, async () => {
    const dev = auth.currentUser.uid.split('__')[1];
    const res = await MX.Functions.httpsCallable('verifyPin')({ userId: 'kevin', pin: '1111', deviceId: dev });
    await auth.signInWithCustomToken(res.data.token);
    await new Promise(r => setTimeout(r, 3000));
    const t = await auth.currentUser.getIdTokenResult();
    let wtRead = 'ok'; try { await db.collection('week_templates').limit(1).get(); } catch (e) { wtRead = e.code || e.message; }
    return { uid: auth.currentUser.uid, role: t.claims.role, cu: MX.state.currentUser && MX.state.currentUser.role, wtRead, page: MX.state.currentPage,
      txt: ((document.getElementById('main-content') || {}).textContent || '') };
  });
  const c11c = await counters(page), w11 = await wtState(page);
  ok('11.2 Même UID, rôle technicien : refusé par le serveur (Semaines types)', r11.uid === uid11 && r11.role === 'technicien' && r11.wtRead === 'permission-denied', JSON.stringify({ uid: r11.uid, role: r11.role, wt: r11.wtRead }));
  ok('11.3 Même UID : écouteurs relancés, un seul abonnement actif par écouteur', relaunched(c11b, c11c) && noDup(c11c), brief(c11c));
  ok('11.4 Même UID : aucune donnée de l\'ancien responsable (modèles effacés, page réservée quittée, profil technicien)', !!w11 && w11.count === 0 && !w11.listening && r11.cu === 'technicien' && r11.page !== 'gestion-semaine-tech' && !/Modèle A/.test(r11.txt), JSON.stringify({ w11, cu: r11.cu, page: r11.page }));
  await adb.collection('users').doc('kevin').update({ role: 'responsable', rank: 'responsable' });

  // ═══ 12. MX Doc : accès direct refusé au technicien, écouteurs fermés ═══
  await logout(page);
  await pinLogin(page, 'kevin', '1111');
  await ev(page, async () => { MX.showPage('mx-doc'); await new Promise(r => setTimeout(r, 800)); MX.Pages.MxDoc._newTemplate && MX.Pages.MxDoc._newTemplate(); await new Promise(r => setTimeout(r, 1200)); });
  const mx0 = await ev(page, () => MX.Pages.MxDoc._listenerState());
  ok('12.1 Responsable : MX Doc ouvert, écouteurs actifs (modèles, instances, bibliothèque)', mx0.templates && mx0.instances && mx0.library, JSON.stringify(mx0));
  await logout(page);
  const mx1 = await ev(page, () => MX.Pages.MxDoc._listenerState());
  ok('12.2 Déconnexion : TOUS les écouteurs MX Doc fermés (bibliothèque comprise), données oubliées', !mx1.templates && !mx1.instances && !mx1.library && mx1.libraryItems === 0 && mx1.templatesLoaded === 0, JSON.stringify(mx1));
  await pinLogin(page, 'jordan', '2222');
  const mx2 = await ev(page, async () => { MX.showPage('mx-doc'); await new Promise(r => setTimeout(r, 1200)); return { st: MX.Pages.MxDoc._listenerState(), txt: ((document.getElementById('main-content') || {}).textContent || '').replace(/\s+/g, ' ') }; });
  ok('12.3 Technicien : MX Doc inaccessible en accès direct (« Accès réservé »), aucun écouteur ouvert', /Accès réservé/.test(mx2.txt) && !/Mes modèles/.test(mx2.txt) && !mx2.st.templates && !mx2.st.instances && !mx2.st.library, JSON.stringify(mx2).slice(0, 200));
  await ev(page, () => MX.showPage('home'));

  ok('9.1 Aucune erreur JavaScript', errs.length === 0, errs.slice(0, 5).join(' | '));
  await browser.close(); srv.close();
  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
