// Test de bout en bout — SÉCURISATION PHASE B (planning et absences) : la
// VRAIE application (index.html, vrai SDK) contre les ÉMULATEURS Functions
// (verifyPin), Auth et Firestore (vraies firestore.rules). Aucun simulateur.
//
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/planning_absences_e2e_test.js"
//
// Couvre : un responsable gère le planning (poste, plage, suppression) et les
// absences (enregistrement, validation, suppression) avec le code réel de
// l'application ; un technicien consulte le planning (page Planning, données
// en temps réel) mais ne peut rien modifier ; une session anonyme (avant la
// saisie du PIN) ne peut rien modifier ; aucune erreur JavaScript.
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
const PORT = 8819;
const BASE = 'http://127.0.0.1:' + PORT;
const PROJECT = 'demo-maintix-pin';
const FUNCTIONS_DIR = path.join(ROOT, 'functions');
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (360s)'); process.exit(1); }, 360000);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html');
  const f = path.join(ROOT, rel);
  if (!f.startsWith(ROOT) || rel.startsWith('/.git') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, '127.0.0.1');

// Date locale AAAA-MM-JJ (comme l'application).
const ymd = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');

(async () => {
  process.chdir(FUNCTIONS_DIR);
  process.env.GCLOUD_PROJECT = PROJECT;
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  if (admin.apps.length === 0) admin.initializeApp({ projectId: PROJECT });
  const adb = admin.firestore();
  await adb.collection('config').doc('week').set({ label: 'S', num: 1 });
  for (const p of [
    { id: 'kevin', name: 'Kevin', role: 'responsable', rank: 'responsable', pin: '1111' },
    { id: 'jordan', name: 'Jordan', role: 'technicien', rank: 'utilisateur', pin: '2222' },
    { id: 'dorian', name: 'Dorian', role: 'technicien', rank: 'utilisateur', pin: '3333' },
    { id: 'alban', name: 'Alban', role: 'responsable', rank: 'responsable', pin: '8888' },
  ]) {
    await adb.collection('users').doc(p.id).set({ name: p.name, role: p.role, rank: p.rank, color: null });
    await adb.collection('users_private').doc(p.id).set({ pin: sha(p.pin) });
  }
  const today = new Date(), TODAY = ymd(today);
  const dayPlus = (n) => { const d = new Date(today); d.setDate(d.getDate() + n); return ymd(d); };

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
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    return { ctx, page, errs };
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
  // Tentative d'écriture par le code de l'application : 'ok' ou code d'erreur réel.
  const attempt = (page, fnBody, arg) => ev(page, async (a) => {
    try { await (new Function('a', 'return (async () => {' + a.body + '})()'))(a.arg); return 'ok'; }
    catch (e) { return String(e.code || e.message); }
  }, { body: fnBody, arg });
  const entry = async (id) => { const s = await adb.collection('planning_entries').doc(id).get(); return s.exists ? s.data() : null; };

  // ═══ Session anonyme (avant la saisie du PIN) ═══
  console.log('\n--- 1. Session anonyme (application ouverte, PIN non saisi) ---');
  const X = await newDevice();
  await boot(X.page);
  ok('1.1 Session anonyme active', await ev(X.page, () => !!(auth.currentUser && auth.currentUser.isAnonymous)));
  const r11 = await attempt(X.page, "await MX.DB.setPlanningEntry('jordan', a, 'RH');", TODAY);
  ok('1.2 Anonyme : poser un poste → refusé par les règles', /permission-denied/.test(r11), r11);
  const r12 = await attempt(X.page, "await MX.DB.addAbsence({ userId: 'jordan', userName: 'Jordan', type: 'cp', from: a, to: a, note: '' });", TODAY);
  ok('1.3 Anonyme : enregistrer une absence → refusé', /permission-denied/.test(r12), r12);
  const r13 = await attempt(X.page, "await firebase.firestore().collection('absences').add({ userId: 'jordan', userName: 'Jordan', from: a, to: a, validated: true, createdAt: firebase.firestore.FieldValue.serverTimestamp() });", TODAY);
  ok('1.4 Anonyme : absence « validée » écrite directement → refusé', /permission-denied/.test(r13), r13);
  ok('1.5 Anonyme : lecture du planning toujours possible (démarrage de l\'application)', /^ok$/.test(await attempt(X.page, "await MX.DB.loadPlanningMonth(new Date().getFullYear(), new Date().getMonth());")));
  await X.ctx.close();

  // ═══ Responsable Kevin ═══
  console.log('\n--- 2. Responsable : gestion du planning et des absences ---');
  const R = await newDevice();
  await boot(R.page);
  ok('2.1 Connexion PIN de Kevin (responsable)', (await pinLogin(R.page, 'kevin', '1111')) === 'kevin');
  ok('2.2 Poser le poste « Matin » de Jordan aujourd\'hui (setPlanningEntry)', (await attempt(R.page, "await MX.DB.setPlanningEntry('jordan', a, '1');", TODAY)) === 'ok' && (await entry('jordan_' + TODAY)).shiftCode === '1');
  const range = [1, 2, 3, 4, 5].map(dayPlus);
  ok('2.3 Appliquer « Congé » sur une plage de 5 jours (écritures en parallèle, comme planning.js)', (await attempt(R.page, "await Promise.all(a.map(d => MX.DB.setPlanningEntry('dorian', d, 'CP')));", range)) === 'ok'
    && (await Promise.all(range.map(d => entry('dorian_' + d)))).every(e => e && e.shiftCode === 'CP'));
  ok('2.4 Effacer cette plage (deletePlanningEntry)', (await attempt(R.page, "await Promise.all(a.map(d => MX.DB.deletePlanningEntry('dorian', d)));", range)) === 'ok'
    && (await Promise.all(range.map(d => entry('dorian_' + d)))).every(e => e === null));
  await ev(R.page, () => { MX.showPage('planning'); });
  await R.page.waitForTimeout(1500);
  ok('2.5 Page Planning du responsable : affichée, en mode édition', await ev(R.page, () => MX.state.currentPage === 'planning' && !!document.querySelector('[onmousedown*="_cellMouseDown"]')));
  // Absences : vrais gestionnaires du Centre de Pilotage (admin.js).
  await ev(R.page, (d) => {
    const f = document.createElement('div'); f.id = 'e2e-abs-form';
    f.innerHTML = '<select id="abs-user"><option value="jordan" selected>Jordan</option></select><select id="abs-type"><option value="cp" selected>CP</option></select>'
      + '<input id="abs-from" value="' + d.from + '"><input id="abs-to" value="' + d.to + '"><input id="abs-note" value="Congés e2e">';
    document.body.appendChild(f);
  }, { from: dayPlus(10), to: dayPlus(12) });
  await ev(R.page, async () => { await MX.Pages.Admin.addAbsence(); });
  await R.page.waitForTimeout(800);
  let abs = (await adb.collection('absences').where('note', '==', 'Congés e2e').get()).docs;
  ok('2.6 Absence enregistrée par le responsable (MX.Pages.Admin.addAbsence), NON validée', abs.length === 1 && abs[0].data().validated === false && abs[0].data().userId === 'jordan');
  const absId = abs[0] && abs[0].id;
  await ev(R.page, async (id) => { await MX.Pages.Admin.validateAbsence(id); }, absId);
  await R.page.waitForTimeout(800);
  ok('2.7 Absence validée par le responsable (MX.Pages.Admin.validateAbsence)', (await adb.collection('absences').doc(absId).get()).data().validated === true);
  ok('2.8 Écouteur des absences à jour côté responsable', await ev(R.page, (id) => (MX.state.absences || []).some(a => a.id === id && a.validated === true), absId));

  // ═══ Technicien Jordan ═══
  console.log('\n--- 3. Technicien : consultation sans modification ---');
  const T = await newDevice({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
  await boot(T.page);
  ok('3.1 Connexion PIN de Jordan (technicien)', (await pinLogin(T.page, 'jordan', '2222')) === 'jordan');
  await T.page.waitForTimeout(1000);
  await ev(T.page, () => { MX.showPage('planning'); });
  await T.page.waitForTimeout(2000);
  const tView = await ev(T.page, (key) => ({ page: MX.state.currentPage, entry: (MX.state.planningEntries || {})[key], editable: !!document.querySelector('[onmousedown*="_cellMouseDown"]'), text: (document.getElementById('main-content') || {}).innerText || '' }), 'jordan_' + TODAY);
  ok('3.2 Page Planning du technicien : affichée avec son poste du jour (temps réel)', tView.page === 'planning' && tView.entry && tView.entry.shiftCode === '1' && /Jordan/.test(tView.text), tView.entry);
  ok('3.3 Page Planning du technicien : en lecture seule (aucune case modifiable)', tView.editable === false);
  await ev(R.page, (d) => MX.DB.setPlanningEntry('jordan', d, '4'), TODAY);
  await T.page.waitForTimeout(1500);
  ok('3.4 Modification du responsable reçue en temps réel par le technicien (Soir)', await ev(T.page, (key) => ((MX.state.planningEntries || {})[key] || {}).shiftCode === '4', 'jordan_' + TODAY));
  const t5 = await attempt(T.page, "await MX.DB.setPlanningEntry('jordan', a, 'RH');", TODAY);
  ok('3.5 Technicien : se mettre en repos → refusé par les règles', /permission-denied/.test(t5), t5);
  const t6 = await attempt(T.page, "await MX.DB.setPlanningEntry('dorian', a, '1');", TODAY);
  ok('3.6 Technicien : modifier le planning d\'un collègue → refusé', /permission-denied/.test(t6), t6);
  const t7 = await attempt(T.page, "await MX.DB.deletePlanningEntry('jordan', a);", TODAY);
  ok('3.7 Technicien : supprimer une case → refusé', /permission-denied/.test(t7), t7);
  ok('3.8 Planning inchangé après les refus (Soir)', (await entry('jordan_' + TODAY)).shiftCode === '4');
  const t9 = await attempt(T.page, "await firebase.firestore().collection('absences').add({ userId: 'jordan', userName: 'Jordan', type: 'cp', from: a, to: a, note: '', validated: true, createdAt: firebase.firestore.FieldValue.serverTimestamp() });", TODAY);
  ok('3.9 Technicien : se déclarer absent « validé » → refusé', /permission-denied/.test(t9), t9);
  const t10 = await attempt(T.page, "await MX.DB.validateAbsence(a);", absId);
  ok('3.10 Technicien : valider / modifier une absence → refusé', /permission-denied/.test(t10), t10);
  const t11 = await attempt(T.page, "await MX.DB.deleteAbsence(a);", absId);
  ok('3.11 Technicien : supprimer une absence → refusé', /permission-denied/.test(t11), t11);
  ok('3.12 Technicien : consultation des absences toujours possible', await ev(T.page, (id) => (MX.state.absences || []).some(a => a.id === id), absId));

  console.log('\n--- 4. Responsable : suppression d\'une absence ---');
  await ev(R.page, (id) => { window.__origConfirm = window.confirm; MX.Pages.Admin.deleteAbsence(id); }, absId);
  await R.page.waitForTimeout(300);
  await ev(R.page, () => { const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => /Supprimer/.test(x.textContent)); if (b) b.click(); });
  await R.page.waitForTimeout(1000);
  ok('4.1 Absence supprimée par le responsable (confirmation)', !(await adb.collection('absences').doc(absId).get()).exists);
  ok('4.2 Aucune erreur JavaScript (anonyme, responsable, technicien)', X.errs.length === 0 && R.errs.length === 0 && T.errs.length === 0, X.errs.concat(R.errs, T.errs).slice(0, 3));

  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
