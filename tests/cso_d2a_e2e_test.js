// Test de bout en bout — PHASE D2-A : module CSO. La VRAIE application
// (index.html, vrai SDK) contre les ÉMULATEURS Functions (verifyPin,
// onReadingRecalc, onReadingWritten), Auth et Firestore (vraies règles).
// Données FICTIVES uniquement.
//
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/cso_d2a_e2e_test.js"
//
// Couvre : saisie d'un relevé par un technicien depuis un téléphone (bouton
// flottant, formulaire réel) ; relevé rétroactif → recalcul SERVEUR des
// consommations et de lastIndex ; aucun recalcul ni écriture d'un relevé
// existant par le navigateur du technicien ; actions de gestion masquées et
// refusées (relevés, compteurs, clients, alertes, graphiques, configuration) ;
// gestion complète par le responsable ; absence d'erreurs JavaScript.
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
const PORT = 8825;
const BASE = 'http://127.0.0.1:' + PORT;
const PROJECT = 'demo-maintix-pin';
const FUNCTIONS_DIR = path.join(ROOT, 'functions');
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (600s)'); process.exit(2); }, 600000);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html');
  const f = path.join(ROOT, rel);
  if (!f.startsWith(ROOT) || rel.startsWith('/.git') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, '127.0.0.1');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  process.chdir(FUNCTIONS_DIR);
  process.env.GCLOUD_PROJECT = PROJECT;
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  if (admin.apps.length === 0) admin.initializeApp({ projectId: PROJECT });
  const adb = admin.firestore();
  const TS = admin.firestore.Timestamp;
  await adb.collection('config').doc('week').set({ label: 'S', num: 1 });
  for (const p of [
    { id: 'kevin', name: 'Kevin', role: 'responsable', rank: 'responsable', pin: '1111' },
    { id: 'jordan', name: 'Jordan', role: 'technicien', rank: 'utilisateur', pin: '2222' },
    { id: 'dorian', name: 'Dorian', role: 'technicien', rank: 'utilisateur', pin: '3333' },
    { id: 'lucas', name: 'Lucas', role: 'technicien', rank: 'utilisateur', pin: '4444' },
  ]) {
    await adb.collection('users').doc(p.id).set({ name: p.name, role: p.role, rank: p.rank, color: '#00aa00' });
    await adb.collection('users_private').doc(p.id).set({ pin: sha(p.pin) });
  }
  // Compteur et relevés fictifs (dates relatives à aujourd'hui).
  const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
  const D = { m10: day(-10), m6: day(-6), m3: day(-3), today: day(0) };
  await adb.collection('cso_meters').doc('m1').set({ name: 'Eau froide E2E', type: 'eau_froide', unit: 'm³', location: 'Sous-sol', lastIndex: 130, alertEnabled: false, order: 0 });
  await adb.collection('cso_readings').doc('r10').set({ meterId: 'm1', meterName: 'Eau froide E2E', meterType: 'eau_froide', index: 100, consumption: null, technicienName: 'Kevin', date: D.m10, createdAt: TS.fromMillis(Date.now() - 10 * 864e5) });
  await adb.collection('cso_readings').doc('r3').set({ meterId: 'm1', meterName: 'Eau froide E2E', meterType: 'eau_froide', index: 130, consumption: 30, technicienName: 'Kevin', date: D.m3, createdAt: TS.fromMillis(Date.now() - 3 * 864e5) });
  await adb.collection('cso_clients').doc(D.today).set({ date: D.today, count: 100 });
  await adb.collection('cso_energy_alerts').doc('overconsumption_m1').set({ type: 'surconsommation', level: 'warning', status: 'active', meterId: 'm1', meterName: 'Eau froide E2E', title: 'Surconsommation détectée', msg: 'Test', ts: TS.now(), acknowledged: false });
  await adb.collection('cso_charts').doc('c1').set({ name: 'Graphique partagé E2E', createdBy: 'Kevin', order: 0, series: [] });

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
    page.on('console', m => { if (/permission|PERMISSION_DENIED|insufficient permissions/i.test(m.text())) denied.push(m.text().slice(0, 700)); });
    page.__denied = denied;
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
  const attempt = (page, fnBody, arg) => ev(page, async (a) => {
    try { await (new Function('a', 'return (async () => {' + a.body + '})()'))(a.arg); return 'ok'; }
    catch (e) { return String(e.code || e.message); }
  }, { body: fnBody, arg });
  const doc = async (c, id) => { const s = await adb.collection(c).doc(id).get(); return s.exists ? s.data() : null; };
  const waitFor = async (fn, ms) => { const end = Date.now() + (ms || 15000); while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(400); } return null; };
  const readingsOf = async () => (await adb.collection('cso_readings').where('meterId', '==', 'm1').get()).docs.map(d => Object.assign({ id: d.id }, d.data()));
  const openCso = async (page, tab) => { await ev(page, (t) => MX.showCsoTab(t), tab || 'releves'); await page.waitForTimeout(1500); };
  const fillReading = async (page, date, index) => {
    try { await page.waitForSelector('#cso-ri', { timeout: 8000 }); }
    catch (e) {
      const diag = await ev(page, () => ({ title: (document.getElementById('m-title') || {}).textContent || '', modal: !!document.querySelector('#modal-bg.show'),
        body: ((document.getElementById('m-body') || {}).innerText || '').slice(0, 200), page: MX.state.currentPage, toast: (document.querySelector('.toast, #toast') || {}).textContent || '' }));
      diag.direct = await ev(page, async () => { try { const s = await db.collection('cso_meters').get(); return 'ok:' + s.size; } catch (e) { return 'err:' + e.code; } });
      diag.denied = (page.__denied || []).slice(0, 3);
      throw new Error('formulaire de relevé absent : ' + JSON.stringify(diag));
    }
    await ev(page, (a) => { document.getElementById('cso-rm').value = 'm1'; document.getElementById('cso-rd').value = a.date; document.getElementById('cso-ri').value = String(a.index); }, { date, index });
    await ev(page, () => { const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => /Enregistrer/.test(x.textContent)); b.click(); });
  };

  // ═══ 1. Technicien sur téléphone ═══
  console.log('\n--- 1. Technicien : saisie depuis un téléphone ---');
  const T = await newDevice({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await boot(T.page);
  ok('1.1 Connexion PIN de Jordan (technicien, téléphone 390×844)', (await pinLogin(T.page, 'jordan', '2222')) === 'jordan');
  // Avant la connexion (session anonyme), les lectures cso_* sont refusées
  // par conception ; seuls les refus APRÈS la connexion PIN sont mesurés.
  const deniedAtLogin = T.denied.length;
  await openCso(T.page, 'compteurs');
  ok('1.2 Menu « Compteurs » accessible au technicien (barre du bas mobile)', await ev(T.page, () => !!Array.from(document.querySelectorAll('.mbn-btn')).find(b => /showCsoTab/.test(b.getAttribute('onclick') || ''))));
  const fab = await ev(T.page, () => { const b = document.querySelector('.cso-mob-fab'); return !!b && getComputedStyle(b).display !== 'none'; });
  ok('1.3 Bouton flottant « Nouveau relevé » visible sur téléphone', fab);
  await ev(T.page, () => document.querySelector('.cso-mob-fab').click());
  await fillReading(T.page, D.today, 145.25);
  const rNew = await waitFor(async () => (await readingsOf()).find(r => r.date === D.today && r.index === 145.25));
  ok('1.4 Relevé enregistré (auteur = Jordan, heure serveur, compteur m1)', !!rNew && rNew.technicienName === 'Jordan' && !!rNew.createdAt && rNew.meterId === 'm1', rNew);
  const m1a = await waitFor(async () => { const m = await doc('cso_meters', 'm1'); return m.lastIndex === 145.25 && m.lastReadAt ? m : null; });
  ok('1.5 Compteur : lastIndex et lastReadAt mis à jour par le technicien', !!m1a, await doc('cso_meters', 'm1'));
  const cNew = await waitFor(async () => { const r = (await readingsOf()).find(x => x.id === rNew.id); return r && r.consumption === 15.25 ? r : null; });
  ok('1.6 Consommation du nouveau relevé = 15,25 (145,25 − 130)', !!cNew);

  console.log('\n--- 2. Relevé rétroactif : recalcul SERVEUR ---');
  await openCso(T.page, 'releves');
  await ev(T.page, () => MX.Pages.Conso._newReading('m1'));
  await fillReading(T.page, D.m6, 112);
  const rRetro = await waitFor(async () => (await readingsOf()).find(r => r.date === D.m6 && r.index === 112));
  ok('2.1 Relevé rétroactif enregistré par le technicien', !!rRetro);
  const rec = await waitFor(async () => { const all = await readingsOf(); const r3 = all.find(r => r.id === 'r3'); const rr = all.find(r => r.id === (rRetro && rRetro.id)); return r3 && rr && r3.consumption === 18 && rr.consumption === 12 ? { r3, rr } : null; }, 20000);
  ok('2.2 Cloud Function onReadingRecalc : consommations recalculées (rétroactif = 12, relevé suivant 30 → 18)', !!rec, (await readingsOf()).map(r => [r.date, r.index, r.consumption]));
  const mAfter = await doc('cso_meters', 'm1');
  ok('2.3 lastIndex = dernier relevé chronologique (145,25), jamais reculé par le relevé rétroactif', mAfter.lastIndex === 145.25, mAfter);
  // Refus de permission pendant l'usage NORMAL (avant les essais volontaires
  // de la section 3) : aucun sur cso_* ni aucun lot d'écritures (Commit) —
  // le navigateur du technicien ne tente plus aucun recalcul.
  // (initShiftTemplateDefaults — hors CSO, effet de C3 — est exclu.)
  const deniedNormal = T.denied.slice(deniedAtLogin).filter(m => /cso_/i.test(m) || (/RPC 'Commit'/.test(m) && !/shift_templates/.test(m)));
  await sleep(3000);
  const stable = (await readingsOf()).map(r => r.id + ':' + r.consumption).sort().join();
  await sleep(3000);
  ok('2.4 Pas de boucle de recalcul : valeurs stables', stable === (await readingsOf()).map(r => r.id + ':' + r.consumption).sort().join());

  console.log('\n--- 3. Technicien : actions de gestion masquées et refusées ---');
  await openCso(T.page, 'releves');
  ok('3.1 Onglet Relevés : aucun bouton Modifier / Supprimer', await ev(T.page, () => !document.querySelector('[onclick*="_editReading("]') && !document.querySelector('[onclick*="_delReading("]')));
  const delUi = await ev(T.page, async (id) => { window.__t = []; const o = MX.toast; MX.toast = (m, e) => { window.__t.push(String(m)); return o(m, e); }; MX.Pages.Conso._delReading(id); await new Promise(r => setTimeout(r, 300)); MX.toast = o; return { t: window.__t, modal: /Supprimer le relevé/.test((document.getElementById('m-title') || {}).textContent || '') }; }, 'r3');
  ok('3.2 Suppression par l\'interface (appel direct) : refusée, message « réservée au responsable »', !delUi.modal && delUi.t.some(m => /réservée au responsable/.test(m)), delUi);
  ok('3.3 Modification directe d\'un relevé (Firestore) → permission-denied', /permission-denied/.test(await attempt(T.page, "await db.collection('cso_readings').doc('r3').update({ index: 1 });")));
  ok('3.4 Suppression directe d\'un relevé → permission-denied', /permission-denied/.test(await attempt(T.page, "await db.collection('cso_readings').doc('r3').delete();")));
  ok('3.5 Compteur : renommer / supprimer → permission-denied', /permission-denied/.test(await attempt(T.page, "await db.collection('cso_meters').doc('m1').update({ name: 'x' });")) && /permission-denied/.test(await attempt(T.page, "await db.collection('cso_meters').doc('m1').delete();")));
  ok('3.6 Clients / alertes / configuration / graphiques : écriture directe → permission-denied', /permission-denied/.test(await attempt(T.page, "await db.collection('cso_clients').doc(a).set({ count: 1 });", D.today))
    && /permission-denied/.test(await attempt(T.page, "await db.collection('cso_energy_alerts').doc('overconsumption_m1').update({ status: 'resolved' });"))
    && /permission-denied/.test(await attempt(T.page, "await db.collection('cso_perf_config').doc('thresholds').set({ a: 1 });"))
    && /permission-denied/.test(await attempt(T.page, "await db.collection('cso_charts').doc('c1').delete();")));
  await openCso(T.page, 'compteurs');
  ok('3.7 Clients : bouton de saisie masqué ; données visibles', await ev(T.page, () => !document.querySelector('[onclick*="_editCli("]')));
  await openCso(T.page, 'alertes');
  ok('3.8 Supervision : alertes consultables, aucun bouton Résoudre / Sauvegarder', await ev(T.page, () => /Supervision|alerte/i.test(document.getElementById('main-content').innerText) && !document.querySelector('[onclick*="_resolveAlert("]') && !document.querySelector('[onclick*="_salSave("]')));
  await openCso(T.page, 'analyses');
  ok('3.9 Analyses : graphique partagé consultable, sans Ajouter / Modifier / Supprimer', await ev(T.page, () => /Graphique partagé E2E/.test(document.getElementById('main-content').innerText) && !document.querySelector('[onclick*="_anOpenChartForm(null,\'shared\')"]') && !document.querySelector('[onclick*="_anDeleteChart"][onclick*="shared"]')));
  await openCso(T.page, 'dashboard');
  ok('3.10 Performance : bouton de configuration « Compteurs généraux » masqué', await ev(T.page, () => !document.querySelector('[onclick*="_peOpenGeneralMetersConfig"]')));
  ok('3.11 Aucune modification de relevé existant par le navigateur du technicien (r10 et r3 intacts sauf recalcul serveur)', (await doc('cso_readings', 'r10')).index === 100 && (await doc('cso_readings', 'r3')).index === 130);
  ok('3.12 Usage normal du technicien : aucun refus cso_* ni lot refusé (aucun recalcul client tenté)', deniedNormal.length === 0, deniedNormal.slice(0, 3));
  ok('3.13 Aucune erreur JavaScript (technicien)', T.errs.length === 0, T.errs.slice(0, 3));

  // ═══ 4. Responsable ═══
  console.log('\n--- 4. Responsable : gestion complète ---');
  const K = await newDevice();
  await boot(K.page);
  ok('4.1 Connexion PIN de Kevin (responsable)', (await pinLogin(K.page, 'kevin', '1111')) === 'kevin');
  await openCso(K.page, 'releves');
  ok('4.2 Onglet Relevés : boutons Modifier et Supprimer présents', await ev(K.page, () => !!document.querySelector('[onclick*="_editReading("]') && !!document.querySelector('[onclick*="_delReading("]')));
  await ev(K.page, () => MX.Pages.Conso._editReading('r3')); await K.page.waitForTimeout(400);
  await ev(K.page, () => { document.getElementById('cso-ei').value = '140'; document.getElementById('cso-em').value = 'Erreur de saisie (test)'; const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => /Enregistrer/.test(x.textContent)); b.click(); });
  const ed = await waitFor(async () => { const r3 = await doc('cso_readings', 'r3'); const rn = await doc('cso_readings', rNew.id); return r3.index === 140 && r3.consumption === 28 && rn.consumption === 5.25 ? { r3, rn } : null; }, 20000);
  ok('4.3 Correction d\'un relevé : index 140, consommations recalculées (28 puis 5,25), motif tracé', !!ed && ed.r3.motif === 'Erreur de saisie (test)' && ed.r3.editedBy === 'Kevin', (await readingsOf()).map(r => [r.date, r.index, r.consumption]));
  const log = await waitFor(async () => { const s = await adb.collection('cso_activity_log').where('action', '==', 'edit_reading').get(); return s.size ? s.docs[0].data() : null; });
  ok('4.4 Journal d\'activité : correction enregistrée', !!log && log.by === 'Kevin' && log.newIndex === 140);
  ok('4.5 Responsable : clients, alerte, configuration, graphique partagé', (await attempt(K.page, "await db.collection('cso_clients').doc(a).set({ date: a, count: 150, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });", D.today)) === 'ok'
    && (await attempt(K.page, "await MX.Pages.Conso._resolveAlert('overconsumption_m1');")) === 'ok' && (await doc('cso_energy_alerts', 'overconsumption_m1')).status === 'resolved'
    && (await attempt(K.page, "await db.collection('cso_perf_config').doc('thresholds').set({ a: 2 });")) === 'ok'
    && (await attempt(K.page, "await db.collection('cso_charts').doc('c1').update({ name: 'Renommé' });")) === 'ok');
  await ev(K.page, () => MX.Pages.Conso._delReading('r10')); await K.page.waitForTimeout(300);
  await ev(K.page, () => { const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => /Supprimer/.test(x.textContent)); b.click(); });
  const del = await waitFor(async () => (await doc('cso_readings', 'r10')) === null ? true : null);
  const afterDel = await waitFor(async () => { const all = await readingsOf(); const first = all.sort((a, b) => a.date < b.date ? -1 : 1)[0]; return first && first.consumption === null ? all : null; }, 20000);
  ok('4.6 Suppression d\'un relevé par le responsable, puis recalcul (premier relevé : consommation nulle)', !!del && !!afterDel, (await readingsOf()).map(r => [r.date, r.index, r.consumption]));
  ok('4.7 Aucune erreur JavaScript (responsable)', K.errs.length === 0, K.errs.slice(0, 3));

  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(2); });
