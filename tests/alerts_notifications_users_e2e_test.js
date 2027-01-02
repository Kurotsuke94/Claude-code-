// Test de bout en bout — SÉCURISATION PHASE A (anciennes alertes,
// notifications, fiches users) : la VRAIE application (index.html, vrai SDK)
// contre les ÉMULATEURS Functions (verifyPin, onReadingWritten), Auth et
// Firestore (vraies firestore.rules). Aucun simulateur.
//
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/alerts_notifications_users_e2e_test.js"
//
// Couvre : l'ancien moteur (alerts-engine.js) crée, résout et redéclenche ses
// alertes depuis le navigateur d'un technicien, l'acquittement fonctionne ;
// une session anonyme n'écrit rien ; un technicien ne fabrique pas d'alerte ;
// notifications « pour tous » (état lu / archivé personnel) et personnelles
// (destinataire seul) ; notification réelle d'une Cloud Function
// (surconsommation, émulateur Functions) ; réception après reconnexion ;
// fiches users (nom en lecture seule pour un technicien, pseudo modifiable,
// gestion par le responsable) ; pages habituelles sans erreur JavaScript ;
// moteur Alertes V2 jamais activé.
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
const PORT = 8820;
const BASE = 'http://127.0.0.1:' + PORT;
const PROJECT = 'demo-maintix-pin';
const FUNCTIONS_DIR = path.join(ROOT, 'functions');
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (480s)'); process.exit(1); }, 480000);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html');
  const f = path.join(ROOT, rel);
  if (!f.startsWith(ROOT) || rel.startsWith('/.git') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, '127.0.0.1');

// Date locale AAAA-MM-JJ (comme alerts-engine.js:_todayStr).
const ymd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  process.chdir(FUNCTIONS_DIR);
  process.env.GCLOUD_PROJECT = PROJECT;
  // Code RÉEL des Cloud Functions (functions/index.js), exécuté ici avec
  // l'Admin SDK branché sur l'émulateur Firestore : dans l'environnement de
  // l'émulateur Functions, admin.firestore.FieldValue est indéfini et
  // onReadingWritten y échoue avant d'écrire (limite de l'émulateur, sans
  // rapport avec les règles) — voir section 5.
  const fnIndex = require(path.join(FUNCTIONS_DIR, 'index.js'));
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  if (admin.apps.length === 0) admin.initializeApp({ projectId: PROJECT });
  const adb = admin.firestore();
  const FV = admin.firestore.FieldValue;
  await adb.collection('config').doc('week').set({ label: 'S', num: 1 });
  for (const p of [
    { id: 'kevin', name: 'Kevin', role: 'responsable', rank: 'responsable', pin: '1111' },
    { id: 'jordan', name: 'Jordan', role: 'technicien', rank: 'utilisateur', pin: '2222' },
    { id: 'dorian', name: 'Dorian', role: 'technicien', rank: 'utilisateur', pin: '3333' },
    { id: 'alban', name: 'Alban', role: 'responsable', rank: 'responsable', pin: '8888' },
  ]) {
    await adb.collection('users').doc(p.id).set({ name: p.name, role: p.role, rank: p.rank, color: '#00aa00' });
    await adb.collection('users_private').doc(p.id).set({ pin: sha(p.pin) });
  }
  const TODAY = ymd(new Date());
  const ALERT_ID = 'e2e1_' + TODAY;
  const ALWAYS = [{ type: 'time_after', value: '00:00' }];
  const NEVER = [{ type: 'time_before', value: '00:00' }];
  // Règle de l'ancien moteur : condition toujours vraie, notification navigateur.
  await adb.collection('alert_rules').doc('e2e1').set({ name: 'E2E toujours', level: 'important', active: true, conditions: ALWAYS, message: 'Alerte de test', notifyBrowser: true, cooldownMin: 60, order: 0 });
  const alertV2Before = await adb.collection('config').doc('alerts_v2').get();

  const browser = await chromium.launch();
  const DEBUG_TOKEN = 'e2e-jeton-debogage-enregistre-0001';
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const appToken = (appId) => b64u({ alg: 'RS256', typ: 'JWT', kid: 'e2e' }) + '.' + b64u({ sub: appId, iss: 'https://firebaseappcheck.googleapis.com/98524288307', aud: ['projects/98524288307', 'projects/' + PROJECT], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }) + '.c2ltdWxl';
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  const newDevice = async (vp) => {
    const ctx = await browser.newContext(Object.assign({ serviceWorkers: 'block' }, vp || { viewport: { width: 1280, height: 900 } }));
    await ctx.addInitScript({ content: 'try{localStorage.setItem("mx_appcheck_debug_token",' + JSON.stringify(DEBUG_TOKEN) + ')}catch(e){}' });
    await ctx.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '#notif-onboard{display:none!important}'; document.head.appendChild(s); }); });
    await ctx.route('**/*', async (route) => {
      const req = route.request(), u = new URL(req.url());
      if (u.hostname === 'content-firebaseappcheck.googleapis.com' && u.pathname.endsWith(':exchangeDebugToken')) {
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS, body: '' });
        const appId = decodeURIComponent(u.pathname.split('/apps/')[1].replace(/:exchangeDebugToken$/, ''));
        return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ token: appToken(appId), ttl: '3600s' }) });
      }
      if (u.hostname.endsWith('googleapis.com')) return route.abort();
      if (u.hostname === '127.0.0.1' && u.port === String(PORT) && u.pathname === '/assets/js/firebase-config.js') {
        return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: fs.readFileSync(path.join(ROOT, 'assets/js/firebase-config.js'), 'utf8').split('maintix-c9dbd').join(PROJECT) });
      }
      return route.continue();
    });
    const page = await ctx.newPage();
    const errs = [], denied = [];
    page.on('pageerror', e => errs.push(e.message));
    page.on('console', m => { if (m.type() === 'error' && /AlertsEngine|createTriggeredAlert|resolveTriggeredAlert/.test(m.text())) denied.push(m.text()); });
    return { ctx, page, errs, denied };
  };
  const ev = (page, fn, ...a) => page.evaluate(fn, ...a);
  const boot = async (page) => {
    await page.goto(BASE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => typeof auth !== 'undefined' && auth.currentUser && window.MX && MX.state && (MX.state.users || []).length >= 4, null, { timeout: 30000 });
    await page.waitForTimeout(1000);
    await ev(page, () => { const o = document.getElementById('ver-modal-overlay'); if (o) o.remove(); });
  };
  const pinLogin = (page, id, pin) => ev(page, async (a) => {
    MX.Auth.selectUser(a.id); await new Promise(r => setTimeout(r, 150));
    document.getElementById('pin-input').value = a.pin;
    await MX.Auth.confirmPin(); await new Promise(r => setTimeout(r, 1800));
    const o = document.getElementById('ver-modal-overlay'); if (o) o.remove();
    return MX.state.currentUser && MX.state.currentUser.id;
  }, { id, pin });
  const logout = async (page) => {
    await ev(page, async () => { MX.Auth.clearCurrentUser(); });
    await page.waitForFunction(() => auth.currentUser && auth.currentUser.isAnonymous, null, { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(1500);
  };
  // Tentative d'écriture par le code de l'application : 'ok' ou code d'erreur réel.
  const attempt = (page, fnBody, arg) => ev(page, async (a) => {
    try { await (new Function('a', 'return (async () => {' + a.body + '})()'))(a.arg); return 'ok'; }
    catch (e) { return String(e.code || e.message); }
  }, { body: fnBody, arg });
  const doc = async (c, id) => { const s = await adb.collection(c).doc(id).get(); return s.exists ? s.data() : null; };
  const waitFor = async (fn, ms) => { const end = Date.now() + (ms || 10000); while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(300); } return null; };
  const myNotif = (page, id) => ev(page, (i) => { const n = (MX.state.notifications || []).find(x => x.id === i); return n ? { read: !!n.read } : null; }, id);

  // ═══ 1. Session anonyme ═══
  console.log('\n--- 1. Session anonyme (application ouverte, PIN non saisi) ---');
  const X = await newDevice();
  await boot(X.page);
  ok('1.1 Session anonyme active, règles d\'alerte chargées', await ev(X.page, () => !!(auth.currentUser && auth.currentUser.isAnonymous) && (MX.state.alertRules || []).length === 1));
  await ev(X.page, () => MX.AlertsEngine.checkNow());
  await sleep(1500);
  ok('1.2 Ancien moteur en session anonyme : aucune écriture tentée (aucune alerte créée, aucune erreur)', (await doc('triggered_alerts', ALERT_ID)) === null && X.denied.length === 0, X.denied);
  const x3 = await attempt(X.page, "await firebase.firestore().collection('triggered_alerts').doc('e2e1_' + a).set({ ruleId: 'e2e1', ruleName: 'E2E toujours', level: 'important', message: 'x', kind: 'generic', location: '', dateKey: a, acknowledged: false, status: 'active', ts: firebase.firestore.FieldValue.serverTimestamp() });", TODAY);
  ok('1.3 Anonyme : écrire une alerte directement → refusé par les règles', /permission-denied/.test(x3), x3);
  await ev(X.page, () => MX.DB.createNotification({ key: 'anon_try', type: 'system', title: 'x', description: '', icon: null, author: '', userId: 'all' }));
  ok('1.4 Anonyme : createNotification ne tente aucune écriture (rien créé)', (await doc('notifications', 'anon_try')) === null);
  const x5 = await attempt(X.page, "await firebase.firestore().collection('notifications').doc('anon_direct').set({ type: 'alert', title: 'Faux', userId: 'all', read: false, archived: false, createdAt: firebase.firestore.FieldValue.serverTimestamp() });");
  ok('1.5 Anonyme : écrire une notification directement → refusé', /permission-denied/.test(x5), x5);
  const x6 = await attempt(X.page, "await MX.DB.updateUser('jordan', { name: 'Intrus' });");
  ok('1.6 Anonyme : modifier une fiche users → refusé', /permission-denied/.test(x6), x6);
  await X.ctx.close();

  // ═══ 2. Technicien Jordan : ancien moteur ═══
  console.log('\n--- 2. Ancien moteur d\'alertes dans le navigateur d\'un technicien ---');
  const T = await newDevice({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
  await boot(T.page);
  ok('2.1 Connexion PIN de Jordan (technicien)', (await pinLogin(T.page, 'jordan', '2222')) === 'jordan');
  await ev(T.page, () => MX.AlertsEngine.checkNow());
  const a1 = await waitFor(() => doc('triggered_alerts', ALERT_ID));
  ok('2.2 Création d\'une alerte par le moteur (document {ruleId}_{date}, actif, non acquitté)', a1 && a1.status === 'active' && a1.acknowledged === false && a1.ruleName === 'E2E toujours' && a1.level === 'important', a1);
  const nAlert = await waitFor(async () => (await adb.collection('notifications').where('title', '==', 'Maintix — E2E toujours').get()).docs[0]);
  ok('2.3 Notification navigateur de la règle enregistrée (MX.Notifs.push → createNotification, pour tous)', !!nAlert && nAlert.data().userId === 'all' && nAlert.data().type === 'alert');
  ok('2.4 Alerte reçue par l\'écouteur du technicien', !!(await waitFor(() => ev(T.page, (id) => (MX.state.triggeredAlerts || []).some(a => a.id === id && a.status === 'active'), ALERT_ID))));
  await adb.collection('alert_rules').doc('e2e1').update({ conditions: NEVER });
  await waitFor(() => ev(T.page, () => ((MX.state.alertRules || [])[0] || {}).conditions[0].type === 'time_before'));
  await ev(T.page, () => MX.AlertsEngine.checkNow());
  const a2 = await waitFor(async () => { const d = await doc('triggered_alerts', ALERT_ID); return d && d.status === 'resolved' ? d : null; });
  ok('2.5 Résolution automatique quand la condition disparaît (status resolved, resolvedAt serveur)', !!a2 && !!a2.resolvedAt);
  await adb.collection('alert_rules').doc('e2e1').update({ conditions: ALWAYS });
  await waitFor(() => ev(T.page, () => ((MX.state.alertRules || [])[0] || {}).conditions[0].type === 'time_after'));
  await waitFor(() => ev(T.page, (id) => (MX.state.triggeredAlerts || []).some(a => a.id === id && a.status === 'resolved'), ALERT_ID));
  await ev(T.page, () => MX.AlertsEngine.checkNow());
  const a3 = await waitFor(async () => { const d = await doc('triggered_alerts', ALERT_ID); return d && d.status === 'active' ? d : null; });
  ok('2.6 Réapparition : redéclenchement du même document (redevient active)', !!a3);
  await waitFor(() => ev(T.page, (id) => (MX.state.triggeredAlerts || []).some(a => a.id === id && a.status === 'active'), ALERT_ID));
  const t7 = await attempt(T.page, "await MX.DB.acknowledgeAlert(a);", ALERT_ID);
  ok('2.7 Acquittement par le technicien (MX.DB.acknowledgeAlert, tableau de bord)', t7 === 'ok' && (await doc('triggered_alerts', ALERT_ID)).acknowledged === true, t7);
  ok('2.8 Compteur d\'alertes actives mis à jour (acquittée → plus comptée)', !!(await waitFor(() => ev(T.page, () => MX.Alerts.getActive().every(a => a.source !== 'triggered')))));
  const t9 = await attempt(T.page, "await firebase.firestore().collection('triggered_alerts').doc('fausse_' + a).set({ ruleId: 'fausse', ruleName: 'Fuite de gaz', level: 'critical', message: 'Évacuez', kind: 'generic', location: '', dateKey: a, acknowledged: false, status: 'active', ts: firebase.firestore.FieldValue.serverTimestamp() });", TODAY);
  ok('2.9 Technicien : fabriquer une alerte (règle inexistante) → refusé', /permission-denied/.test(t9), t9);
  const t10 = await attempt(T.page, "await MX.DB.createTriggeredAlert({ ruleId: 'e2e1', ruleName: 'E2E toujours', level: 'critical', message: 'x', kind: 'generic', location: '', dateKey: a, acknowledged: false });", TODAY);
  ok('2.10 Technicien : redéclencher en changeant le niveau (critique) → refusé', /permission-denied/.test(t10), t10);
  const t11 = await attempt(T.page, "await MX.DB.clearTodayAlerts(a);", TODAY);
  ok('2.11 Technicien : supprimer les alertes du jour → refusé', /permission-denied/.test(t11), t11);
  ok('2.12 Aucune erreur du moteur dans le navigateur du technicien', T.denied.length === 0, T.denied);

  // ═══ 3. Responsable Kevin : notifications ═══
  console.log('\n--- 3. Notifications « pour tous » et personnelles ---');
  const R = await newDevice();
  await boot(R.page);
  ok('3.1 Connexion PIN de Kevin (responsable)', (await pinLogin(R.page, 'kevin', '1111')) === 'kevin');
  await ev(R.page, () => MX.Notifs.createSystemNotif('e2e', 'Coupure d\'eau', 'Demain 8 h'));
  const ALL = 'system_e2e';
  ok('3.2 Notification « pour tous » créée par l\'application (createSystemNotif)', ((d) => d && d.userId === 'all' && d.read === false)(await waitFor(() => doc('notifications', ALL))));
  ok('3.3 Reçue par le technicien, non lue', ((n) => n && n.read === false)(await waitFor(() => myNotif(T.page, ALL))));
  await ev(T.page, (id) => MX.Notifs.onItemClick(id), ALL);
  const d34 = await waitFor(async () => { const d = await doc('notifications', ALL); return d && Array.isArray(d.readBy) && d.readBy.length ? d : null; });
  ok('3.4 Technicien : marquée lue POUR LUI (readBy = [jordan], champ partagé read inchangé)', !!d34 && JSON.stringify(d34.readBy) === '["jordan"]' && d34.read === false, d34);
  await sleep(800);
  ok('3.5 Vue du technicien : lue', ((n) => n && n.read === true)(await myNotif(T.page, ALL)));
  ok('3.6 Vue du responsable : toujours NON lue (état personnel non modifié)', ((n) => n && n.read === false)(await waitFor(() => myNotif(R.page, ALL))));
  await ev(T.page, (id) => { MX.showPage('notifs'); MX.Pages.Notifications._archive(id); }, ALL);
  const d37 = await waitFor(async () => { const d = await doc('notifications', ALL); return d && Array.isArray(d.archivedBy) ? d : null; });
  ok('3.7 Technicien : archivée POUR LUI (archivedBy = [jordan], archived partagé inchangé)', !!d37 && JSON.stringify(d37.archivedBy) === '["jordan"]' && d37.archived === false, d37);
  await sleep(800);
  ok('3.8 Disparue de la liste du technicien, toujours visible pour le responsable', (await myNotif(T.page, ALL)) === null && (await myNotif(R.page, ALL)) !== null);
  // Personnelle : comme interventions.js:_sendIntNotifs (intervention urgente assignée).
  await ev(R.page, () => MX.DB.createNotification({ key: 'int_urgent_e2e', type: 'intervention', title: '🔧 Intervention urgente', description: 'Chambre 12', icon: '🔧', author: 'Kevin', userId: 'Jordan' }));
  ok('3.9 Notification personnelle reçue par son destinataire (Jordan)', ((n) => n && n.read === false)(await waitFor(() => myNotif(T.page, 'int_urgent_e2e'))));
  ok('3.10 …et absente de la liste du responsable (filtrage par destinataire)', (await myNotif(R.page, 'int_urgent_e2e')) === null);
  const r11 = await attempt(R.page, "await MX.DB.markNotificationRead('int_urgent_e2e');");
  ok('3.11 Responsable : marquer lue la notification personnelle d\'un technicien → refusé', /permission-denied/.test(r11), r11);
  await ev(T.page, (id) => MX.Pages.Notifications._markRead(id), 'int_urgent_e2e');
  ok('3.12 Destinataire : marquée lue (read: true)', !!(await waitFor(async () => (await doc('notifications', 'int_urgent_e2e')).read === true)));
  // Marquer tout comme lu : une nouvelle « pour tous » + une personnelle non lues.
  await ev(R.page, () => MX.Notifs.createSystemNotif('e2e2', 'Réunion', '14 h'));
  await ev(R.page, () => MX.DB.createNotification({ key: 'badge_e2e', type: 'badge', title: '🏆 Badge obtenu', description: 'Ponctuel', icon: '🏆', author: 'Kevin', userId: 'Jordan' }));
  await waitFor(() => ev(T.page, () => ['system_e2e2', 'badge_e2e'].every(id => (MX.state.notifications || []).some(n => n.id === id))));
  const t13 = await attempt(T.page, "await MX.DB.markAllNotificationsRead(MX.state.currentUser.name);");
  const s2 = await doc('notifications', 'system_e2e2'), b2 = await doc('notifications', 'badge_e2e');
  ok('3.13 Technicien : « Tout marquer comme lu » (sa personnelle → lue ; pour tous → readBy)', t13 === 'ok' && b2.read === true && JSON.stringify(s2.readBy) === '["jordan"]' && s2.read === false, { t13, s2, b2 });
  await sleep(800);
  ok('3.14 …le responsable voit toujours « Réunion » non lue', ((n) => n && n.read === false)(await myNotif(R.page, 'system_e2e2')));
  // Suppression d'une « pour tous » depuis le Centre d'informations : masquée pour soi.
  await ev(T.page, (id) => { MX.Pages.Notifications._delete(id); }, 'system_e2e2');
  await T.page.waitForTimeout(300);
  const modal315 = await ev(T.page, () => ((document.getElementById('m-title') || {}).innerText || '') + ' ' + ((document.getElementById('m-sub') || {}).innerText || ''));
  ok('3.15a Notification générale : message « retirée de votre liste uniquement » (plus « irréversible »)', /retirée de votre liste uniquement/.test(modal315) && !/irréversible/.test(modal315), modal315.slice(0, 200));
  await ev(T.page, () => { const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => /Retirer/.test(x.textContent)); if (b) b.click(); });
  const d15 = await waitFor(async () => { const d = await doc('notifications', 'system_e2e2'); return d && Array.isArray(d.archivedBy) ? d : null; });
  ok('3.15 Technicien : « Supprimer » une notification pour tous la masque pour lui seul (document conservé)', !!d15 && JSON.stringify(d15.archivedBy) === '["jordan"]');
  const t16 = await attempt(T.page, "await firebase.firestore().collection('notifications').doc('system_e2e2').delete();");
  ok('3.16 Technicien : suppression réelle d\'une notification pour tous → refusé', /permission-denied/.test(t16), t16);
  const t17 = await attempt(T.page, "await firebase.firestore().collection('notifications').doc(a).update({ readBy: firebase.firestore.FieldValue.arrayUnion('kevin') });", ALL);
  ok('3.17 Technicien : marquer lue pour le responsable (readBy += kevin) → refusé', /permission-denied/.test(t17), t17);
  const r18 = await attempt(R.page, "await firebase.firestore().collection('notifications').doc('system_e2e2').delete();");
  ok('3.18 Responsable : supprimer une notification pour tous (gestion) → autorisé', r18 === 'ok', r18);

  // ═══ 4. Collègue Dorian ═══
  console.log('\n--- 4. Un collègue ne touche pas aux notifications des autres ---');
  const D = await newDevice();
  await boot(D.page);
  ok('4.1 Connexion PIN de Dorian (technicien)', (await pinLogin(D.page, 'dorian', '3333')) === 'dorian');
  await ev(R.page, () => MX.DB.createNotification({ key: 'int_urgent_e2e2', type: 'intervention', title: '🔧 Intervention urgente', description: 'Chambre 14', icon: '🔧', author: 'Kevin', userId: 'Jordan' }));
  await waitFor(() => doc('notifications', 'int_urgent_e2e2'));
  ok('4.2 Dorian ne voit pas la notification personnelle de Jordan', (await myNotif(D.page, 'int_urgent_e2e2')) === null);
  ok('4.3 Dorian voit la notification « pour tous », NON lue pour lui (Jordan l\'a lue)', ((n) => n && n.read === false)(await waitFor(() => myNotif(D.page, ALL))));
  const d4 = await attempt(D.page, "await MX.DB.markNotificationRead('int_urgent_e2e2');");
  ok('4.4 Dorian : marquer lue la notification personnelle de Jordan → refusé', /permission-denied/.test(d4), d4);
  const d5 = await attempt(D.page, "await MX.DB.deleteNotification('int_urgent_e2e2');");
  ok('4.5 Dorian : supprimer la notification personnelle de Jordan → refusé', /permission-denied/.test(d5), d5);
  const d6 = await attempt(D.page, "await MX.DB.archiveNotification('int_urgent_e2e2');");
  ok('4.6 Dorian : archiver la notification personnelle de Jordan → refusé', /permission-denied/.test(d6), d6);
  ok('4.7 Notification de Jordan intacte', ((d) => d && d.read === false && d.archived === false)(await doc('notifications', 'int_urgent_e2e2')));

  // ═══ 5. Cloud Functions ═══
  console.log('\n--- 5. Notifications créées par les Cloud Functions ---');
  // Surconsommation RÉELLE : onReadingWritten (émulateur Functions, Admin SDK).
  const now = Date.now();
  await adb.collection('cso_meters').doc('m-e2e').set({ name: 'Eau E2E', type: 'eau', unit: 'm3', alertMode: 'manual', alertManualRef: 1, location: 'Sous-sol' });
  await adb.collection('cso_readings').doc('rd-e2e-1').set({ meterId: 'm-e2e', date: ymd(new Date(now - 86400000)), index: 100, createdAt: admin.firestore.Timestamp.fromMillis(now - 86400000) });
  await adb.collection('cso_readings').doc('rd-e2e-2').set({ meterId: 'm-e2e', date: TODAY, index: 110, createdAt: admin.firestore.Timestamp.fromMillis(now) });
  const after = await adb.collection('cso_readings').doc('rd-e2e-2').get();
  let runErr = null;
  try { await fnIndex.onReadingWritten.run({ params: { readingId: 'rd-e2e-2' }, data: { before: { exists: false, data: () => undefined }, after } }); }
  catch (e) { runErr = String(e && e.message || e); }
  const csoN = await waitFor(async () => (await adb.collection('notifications').where('type', '==', 'counter').get()).docs[0], 15000);
  ok('5.1 Cloud Function onReadingWritten (code réel, Admin SDK) : notification de surconsommation créée (pour tous)', !runErr && !!csoN && csoN.data().userId === 'all' && /Surconsommation/.test(csoN.data().title), runErr || (csoN && csoN.data()));
  const csoId = csoN && csoN.id;
  ok('5.2 Reçue par le technicien', !!(await waitFor(() => myNotif(T.page, csoId))));
  await ev(T.page, (id) => MX.Pages.Notifications._markRead(id), csoId);
  ok('5.3 Technicien : la marque lue pour lui (readBy)', !!(await waitFor(async () => { const d = await doc('notifications', csoId); return d && JSON.stringify(d.readBy) === '["jordan"]'; })));
  // Alertes V2 : moteur DÉSACTIVÉ (non lancé) — sa notification est reproduite
  // à l'identique (functions/alerts-v2.js:notify, Admin SDK).
  await adb.collection('notifications').doc('supal_e2e_Jordan').set({ userId: 'Jordan', type: 'alert', level: 'warning', title: '⚠️ Checklist matin', description: 'x', icon: '⚠️', author: 'Maintix', data: { alertId: 'e2e' }, read: false, archived: false, createdAt: FV.serverTimestamp() });
  ok('5.4 Notification serveur personnelle (format alerts-v2) reçue par Jordan', !!(await waitFor(() => myNotif(T.page, 'supal_e2e_Jordan'))));
  await ev(T.page, (id) => MX.Pages.Notifications._archive(id), 'supal_e2e_Jordan');
  ok('5.5 Jordan l\'archive (archived: true)', !!(await waitFor(async () => (await doc('notifications', 'supal_e2e_Jordan')).archived === true)));

  // ═══ 6. Reconnexion ═══
  console.log('\n--- 6. Réception après reconnexion ---');
  await logout(T.page);
  await ev(R.page, () => MX.DB.createNotification({ key: 'int_urgent_e2e3', type: 'intervention', title: '🔧 Pendant l\'absence', description: 'Chambre 20', icon: '🔧', author: 'Kevin', userId: 'Jordan' }));
  await waitFor(() => doc('notifications', 'int_urgent_e2e3'));
  ok('6.1 Déconnecté : la notification personnelle n\'est plus affichée', (await myNotif(T.page, 'int_urgent_e2e3')) === null);
  ok('6.2 Reconnexion PIN de Jordan', (await pinLogin(T.page, 'jordan', '2222')) === 'jordan');
  ok('6.3 Notification reçue pendant l\'absence affichée après reconnexion', !!(await waitFor(() => myNotif(T.page, 'int_urgent_e2e3'))));
  ok('6.4 État personnel conservé : « Coupure d\'eau » toujours archivée pour lui, surconsommation toujours lue', (await myNotif(T.page, ALL)) === null && ((n) => n && n.read === true)(await myNotif(T.page, csoId)));
  await ev(R.page, () => MX.DB.createNotification({ key: 'int_urgent_e2e4', type: 'intervention', title: '🔧 Après reconnexion', description: 'Chambre 21', icon: '🔧', author: 'Kevin', userId: 'Jordan' }));
  ok('6.5 Nouvelle notification reçue en temps réel après reconnexion', !!(await waitFor(() => myNotif(T.page, 'int_urgent_e2e4'))));

  // ═══ 7. Fiches users ═══
  console.log('\n--- 7. Fiches users ---');
  await ev(T.page, () => MX.showPage('parametres'));
  await T.page.waitForTimeout(800);
  const prof = await ev(T.page, () => { const n = document.getElementById('stt-name'); return n ? { ro: n.readOnly, v: n.value } : null; });
  ok('7.1 Paramètres du technicien : nom affiché en lecture seule', !!prof && prof.ro === true && prof.v === 'Jordan', prof);
  await ev(T.page, async () => { document.getElementById('stt-name').value = 'Kevin'; document.getElementById('stt-pseudo').value = 'Jo'; await MX.Pages.Settings._saveProfile(); });
  await T.page.waitForTimeout(800);
  const uj = await doc('users', 'jordan');
  ok('7.2 Enregistrement du profil : pseudo modifié, nom INCHANGÉ (même si le champ est forcé)', uj.pseudo === 'Jo' && uj.name === 'Jordan', uj);
  for (const [n, upd] of [['name', { name: 'Kevin' }], ['active', { active: false }], ['archived', { archived: true }], ['disabled', { disabled: true }], ['color', { color: '#ff0000' }]]) {
    const r = await attempt(T.page, 'await MX.DB.updateUser("jordan", a);', upd);
    ok('7.3 Technicien : modifier son propre « ' + n + ' » → refusé', /permission-denied/.test(r), r);
  }
  const t74 = await attempt(T.page, 'await MX.DB.updateUser("dorian", { archived: true });');
  ok('7.4 Technicien : archiver un collègue → refusé', /permission-denied/.test(t74), t74);
  const t75 = await attempt(T.page, 'await MX.DB.updateUser("jordan", { avatarUrl: "data:image/png;base64,AAAA" }); await MX.DB.updateUser("jordan", { avatarUrl: "" });');
  ok('7.5 Technicien : photo de profil ajoutée puis retirée (autorisé)', t75 === 'ok', t75);
  const t76 = await attempt(T.page, 'await MX.DB.setUserRole("jordan", "responsable", null);');
  ok('7.6 Technicien : changer son rôle (setUserRole serveur) → refusé', /permission-denied|unauthenticated|failed-precondition/.test(t76), t76);
  await ev(R.page, () => MX.showPage('parametres'));
  await R.page.waitForTimeout(800);
  ok('7.7 Paramètres du responsable : nom affiché en lecture seule', await ev(R.page, () => { const n = document.getElementById('stt-name'); return !!n && n.readOnly === true; }));
  const r78 = await attempt(R.page, 'await MX.DB.updateUser("jordan", { name: "Jordan", color: "#00bb00" }); await MX.DB.updateUser("dorian", { archived: true, active: false, disabled: true }); await MX.DB.updateUser("dorian", { archived: false, active: true, disabled: false });');
  ok('7.8 Responsable : recolorer (nom inchangé) / archiver puis réactiver un technicien', r78 === 'ok' && (await doc('users', 'jordan')).color === '#00bb00' && (await doc('users', 'dorian')).archived === false, r78);
  const r79 = await attempt(R.page, 'await MX.DB.updateUser("jordan", { role: "responsable" });');
  ok('7.9 Responsable : écrire le rôle directement → refusé (setUserRole serveur uniquement)', /permission-denied/.test(r79), r79);
  ok('7.10 Fiche de Jordan : rôle intact', (await doc('users', 'jordan')).role === 'technicien');

  // ═══ 8. Non-régression des pages ═══
  console.log('\n--- 8. Pages habituelles ---');
  const visit = async (page, ids) => { const out = {}; for (const id of ids) { await ev(page, (i) => MX.showPage(i), id); await page.waitForTimeout(900); out[id] = await ev(page, (i) => MX.state.currentPage === i && ((document.getElementById('main-content') || {}).innerText || '').trim().length > 0, id); } return out; };
  const tp = await visit(T.page, ['home', 'today-cl', 'planning', 'mes-missions', 'interventions', 'notifs']);
  ok('8.1 Technicien : Accueil, Checklist, Planning, Mes missions, Interventions, Notifications affichés', Object.values(tp).every(Boolean), tp);
  const rp = await visit(R.page, ['utilisateurs', 'alert-config', 'planning', 'missions', 'interventions']);
  ok('8.2 Responsable : Centre de Pilotage, Configuration des alertes, Planning, Missions, Interventions affichés', Object.values(rp).every(Boolean), rp);
  ok('8.3 Aucune erreur JavaScript (technicien, responsable, collègue)', T.errs.length === 0 && R.errs.length === 0 && D.errs.length === 0, T.errs.concat(R.errs, D.errs).slice(0, 3));
  const alertV2After = await adb.collection('config').doc('alerts_v2').get();
  ok('8.4 Moteur Alertes V2 jamais activé (config/alerts_v2 inchangé)', alertV2Before.exists === alertV2After.exists && (!alertV2After.exists || alertV2After.data().enabled !== true));
  ok('8.5 Aucune alerte de supervision v2 créée', (await adb.collection('supervision_alerts').get()).empty);

  // ═══ 9. « Tout marquer comme lu » : administrateur, deux techniciens,
  // mélange, limite de 150, refus visible ═══
  console.log('\n--- 9. Tout marquer comme lu : administrateur, isolation, 150, erreurs ---');
  const NOTIFS = adb.collection('notifications');
  const old = await NOTIFS.get();
  await Promise.all(old.docs.map(d => d.ref.delete()));
  // Même compte que pin_claims_e2e_test (adresse et mot de passe) : les suites peuvent
  // s'enchaîner dans une même session d'émulateurs sans conflit de compte.
  const ADMIN_EMAIL = 'admin@maintix.local', ADMIN_PASS = 'secret-admin-123';
  const au = await admin.auth().createUser({ email: ADMIN_EMAIL, password: ADMIN_PASS }).catch(() => admin.auth().getUserByEmail(ADMIN_EMAIL));
  await admin.auth().setCustomUserClaims(au.uid, { mxAdmin: true });
  const A = await newDevice();
  await boot(A.page);
  await ev(A.page, async (c) => { MX.Auth.showLogin && MX.Auth.showLogin(); document.getElementById('login-email').value = c.e; document.getElementById('login-password').value = c.p; await MX.Auth.login({ preventDefault() {} }); }, { e: ADMIN_EMAIL, p: ADMIN_PASS });
  await A.page.waitForTimeout(2500);
  const adm = await ev(A.page, () => ({ admin: !!MX.state.adminUser, cu: !!MX.state.currentUser, key: MX.DB.notifReaderKey(), uid: auth.currentUser && auth.currentUser.uid }));
  ok('9.1 Administrateur connecté (e-mail + claim mxAdmin, sans session PIN)', adm.admin && !adm.cu && adm.key === adm.uid, adm);
  const trackToasts = (page) => ev(page, () => { window.__toasts = []; if (!MX.__toastHooked) { const o = MX.toast; MX.toast = function (m, e) { window.__toasts.push({ m: String(m), err: !!e }); return o.apply(this, arguments); }; MX.__toastHooked = true; } });
  for (const p of [T.page, D.page, A.page]) await trackToasts(p);
  await sleep(1500);
  // 150 récentes (personnelles des 3 utilisateurs + générales) + 10 plus anciennes, hors limite.
  const boot9 = (await NOTIFS.get()).docs.map(d => d.id);
  const t9ms = Date.now();
  const owner9 = {};
  const wb = adb.batch();
  const mk = (id, userId, msAgo) => { owner9[id] = userId; wb.set(NOTIFS.doc(id), { type: 'system', title: id, description: '', icon: null, author: 'Kevin', userId, read: false, archived: false, createdAt: admin.firestore.Timestamp.fromMillis(t9ms - msAgo) }); };
  let k9 = 0;
  for (let i = 0; i < 50; i++) mk('m9j' + i, 'Jordan', 1000 * (++k9));
  for (let i = 0; i < 20; i++) mk('m9d' + i, 'Dorian', 1000 * (++k9));
  for (let i = 0; i < 20; i++) mk('m9a' + i, 'admin', 1000 * (++k9));
  const nAll9 = 150 - 90 - boot9.length;
  for (let i = 0; i < nAll9; i++) mk('m9g' + i, 'all', 1000 * (++k9));
  for (let i = 0; i < 5; i++) mk('m9oldj' + i, 'Jordan', 1e8 + i);
  for (let i = 0; i < 5; i++) mk('m9oldg' + i, 'all', 1e8 + 10 + i);
  await wb.commit();
  boot9.forEach(id => { owner9[id] = 'all'; });
  const ids9 = Object.keys(owner9);
  const recent9 = ids9.filter(id => !/^m9old/.test(id));
  ok('9.2 Jeu de données : ' + ids9.length + ' notifications (150 récentes : 50 Jordan, 20 Dorian, 20 « admin », ' + (nAll9 + boot9.length) + ' générales ; 10 plus anciennes)', recent9.length === 150 && ids9.length === 160);
  const snap9 = async () => { const m = {}; (await NOTIFS.get()).docs.forEach(d => { m[d.id] = d.data(); }); return m; };
  const gen9 = recent9.filter(id => owner9[id] === 'all');
  await sleep(2500);
  const b0 = await snap9();

  await ev(T.page, () => MX.Notifs.markAllRead());
  const s9a = await waitFor(async () => { const s = await snap9(); return recent9.filter(id => owner9[id] === 'Jordan').every(id => s[id].read === true) && gen9.every(id => (s[id].readBy || []).includes('jordan')) ? s : null; }, 20000);
  ok('9.3 Technicien Jordan (interface) : ses 50 personnelles lues, ' + gen9.length + ' générales readBy = [jordan], read partagé false', !!s9a && gen9.every(id => JSON.stringify(s9a[id].readBy) === '["jordan"]' && s9a[id].read === false));
  ok('9.4 Limite de 150 : les 10 plus anciennes (5 personnelles Jordan, 5 générales) NON modifiées', !!s9a && ids9.filter(id => /^m9old/.test(id)).every(id => JSON.stringify(s9a[id]) === JSON.stringify(b0[id])));
  ok('9.5 Isolation : personnelles de Dorian et de l\'administrateur strictement inchangées', !!s9a && ids9.filter(id => ['Dorian', 'admin'].includes(owner9[id])).every(id => JSON.stringify(s9a[id]) === JSON.stringify(b0[id])));
  ok('9.6 Aucun message d\'erreur chez Jordan', (await ev(T.page, () => window.__toasts.filter(t => t.err).length)) === 0);
  await sleep(1500);
  const vD9 = await ev(D.page, () => { const n = MX.state.notifications || []; return { gen: n.filter(x => x.userId === 'all').length, genRead: n.filter(x => x.userId === 'all' && x.read).length, own: n.filter(x => x.userId === 'Dorian').length, ownRead: n.filter(x => x.userId === 'Dorian' && x.read).length, foreign: n.filter(x => !['all', 'Dorian'].includes(x.userId)).length }; });
  ok('9.7 Vue de Dorian : générales et personnelles toujours NON lues pour lui, aucune notification d\'autrui', vD9.genRead === 0 && vD9.own === 20 && vD9.ownRead === 0 && vD9.foreign === 0, vD9);
  await ev(D.page, () => MX.Notifs.markAllRead());
  const s9b = await waitFor(async () => { const s = await snap9(); return recent9.filter(id => owner9[id] === 'Dorian').every(id => s[id].read === true) && gen9.every(id => (s[id].readBy || []).includes('dorian')) ? s : null; }, 20000);
  ok('9.8 Technicien Dorian : ses 20 personnelles lues, readBy = [jordan, dorian] ; personnelles de Jordan et de l\'administrateur inchangées',
    !!s9b && gen9.every(id => JSON.stringify(s9b[id].readBy) === '["jordan","dorian"]') && ids9.filter(id => owner9[id] === 'admin').every(id => JSON.stringify(s9b[id]) === JSON.stringify(b0[id])) && ids9.filter(id => owner9[id] === 'Jordan').every(id => JSON.stringify(s9b[id]) === JSON.stringify(s9a[id])));
  const vA0 = await ev(A.page, () => (MX.state.notifications || []).filter(n => n.userId === 'admin' && !n.read).length);
  ok('9.9 Vue de l\'administrateur : ses 20 personnelles « admin » non lues', vA0 === 20, vA0);
  await ev(A.page, () => MX.Notifs.markAllRead());
  const s9c = await waitFor(async () => { const s = await snap9(); return recent9.filter(id => owner9[id] === 'admin').every(id => s[id].read === true) && gen9.every(id => (s[id].readBy || []).includes(adm.uid)) ? s : null; }, 20000);
  ok('9.10 Administrateur (interface) : ses 20 personnelles lues ET générales readBy += son uid', !!s9c);
  ok('9.11 …personnelles des deux techniciens non modifiées par l\'administrateur', !!s9c && ids9.filter(id => ['Jordan', 'Dorian'].includes(owner9[id])).every(id => JSON.stringify(s9c[id]) === JSON.stringify(s9b[id])));
  await sleep(1500);
  ok('9.12 Vue de l\'administrateur : plus aucune notification non lue, aucun message d\'erreur', (await ev(A.page, () => (MX.state.notifications || []).filter(n => !n.read).length)) === 0 && (await ev(A.page, () => window.__toasts.filter(t => t.err).length)) === 0);

  // Refus Firestore : nom de Jordan changé côté serveur pendant sa session —
  // ses notifications personnelles ne sont plus « à lui » pour les règles.
  await NOTIFS.doc('m9err').set({ type: 'system', title: 'Refus', description: '', icon: null, author: 'Kevin', userId: 'Jordan', read: false, archived: false, createdAt: admin.firestore.Timestamp.now() });
  await NOTIFS.doc('m9errg').set({ type: 'system', title: 'Refus générale', description: '', icon: null, author: 'Kevin', userId: 'all', read: false, archived: false, createdAt: admin.firestore.Timestamp.now() });
  await waitFor(() => ev(T.page, () => ['m9err', 'm9errg'].every(id => (MX.state.notifications || []).some(n => n.id === id))));
  // L'application actuelle reprend aussitôt le nouveau nom (app.js, listenUsers) :
  // cette reprise est suspendue ici pour reproduire un appareil resté à l'ancien nom.
  await ev(T.page, () => { window.__setCU = MX.Auth.setCurrentUser; MX.Auth.setCurrentUser = () => {}; });
  await adb.collection('users').doc('jordan').update({ name: 'Jordan B' });
  await sleep(1200);
  await ev(T.page, () => { window.__toasts = []; MX.Notifs.markAllRead(); });
  const tA = await waitFor(() => ev(T.page, () => window.__toasts.find(t => t.err) || null), 10000);
  ok('9.13 Refus pendant « Tout marquer comme lu » : message d\'erreur visible (1 sur 2, action refusée)', !!tA && /Tout marquer comme lu/.test(tA.m) && /1 notification\(s\) sur 2/.test(tA.m) && /Action refusée/.test(tA.m), tA);
  ok('9.14 …la générale a été marquée malgré le refus de la personnelle', ((d) => (d.readBy || []).includes('jordan'))(await doc('notifications', 'm9errg')));
  ok('9.15 …l\'état réel est rétabli à l\'écran (personnelle refusée de nouveau non lue)', !!(await waitFor(() => ev(T.page, () => ((MX.state.notifications || []).find(n => n.id === 'm9err') || {}).read === false))));
  for (const [what, call] of [['Lecture', '_markRead'], ['Archivage', '_archive']]) {
    await ev(T.page, () => { window.__toasts = []; });
    await ev(T.page, (c) => { MX.showPage('notifs'); MX.Pages.Notifications[c]('m9err'); }, call);
    const t = await waitFor(() => ev(T.page, () => window.__toasts.find(x => x.err) || null), 10000);
    ok('9.16 Refus pendant « ' + what + ' » : message visible', !!t && t.m.indexOf(what) === 0 && /Action refusée/.test(t.m), t);
  }
  await waitFor(() => ev(T.page, () => (MX.state.notifications || []).some(n => n.id === 'm9err')));
  await ev(T.page, () => { window.__toasts = []; MX.Pages.Notifications._delete('m9err'); });
  await T.page.waitForTimeout(300);
  const modalP = await ev(T.page, () => document.getElementById('m-sub').innerText);
  ok('9.17 Suppression d\'une notification personnelle : message « irréversible » conservé', /irréversible/.test(modalP), modalP);
  await ev(T.page, () => { const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => /Supprimer/.test(x.textContent)); if (b) b.click(); });
  const tS = await waitFor(() => ev(T.page, () => window.__toasts.find(x => x.err) || null), 10000);
  ok('9.18 Refus pendant « Suppression » : message visible, notification conservée', !!tS && tS.m.indexOf('Suppression') === 0 && /Action refusée/.test(tS.m) && !!(await doc('notifications', 'm9err')), tS);
  ok('9.19 …et réaffichée dans la liste (état réel rétabli)', !!(await waitFor(() => ev(T.page, () => (MX.state.notifications || []).some(n => n.id === 'm9err')))));
  await adb.collection('users').doc('jordan').update({ name: 'Jordan' });
  await ev(T.page, () => { MX.Auth.setCurrentUser = window.__setCU; });
  const tNet = await ev(T.page, () => { window.__toasts = []; MX.Notifs.actionError({ code: 'unavailable' }, 'Lecture'); return window.__toasts[0]; });
  ok('9.20 Connexion indisponible (code « unavailable ») : message « Connexion impossible »', !!tNet && tNet.err && /^Lecture — Connexion impossible/.test(tNet.m), tNet);
  ok('9.21 Aucune erreur JavaScript (technicien, collègue, administrateur)', T.errs.length === 0 && D.errs.length === 0 && A.errs.length === 0, T.errs.concat(D.errs, A.errs).slice(0, 3));

  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
