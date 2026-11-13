// Test de bout en bout — SÉCURISATION PHASE C (C1 + C2) : données sources du
// RVI. La VRAIE application (index.html, vrai SDK) contre les ÉMULATEURS
// Functions (verifyPin), Auth et Firestore (vraies firestore.rules). Données
// de test FICTIVES uniquement (jamais celles de novembre).
//
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/rvi_sources_e2e_test.js"
//
// Couvre : session anonyme refusée ; technicien : prise en charge, pause,
// clôture par l'interface (completedAt serveur), falsifications refusées ;
// transfert (tiers refusé, destinataire accepté atomiquement) ; signalement
// technicien en attente, exclu du RVI jusqu'à validation responsable
// (moteur inchangé, résultat des autres interventions identique), refus
// tracé ; corbeille et purge ; tasks, config/checks, daily_claims,
// missions ; pages habituelles sans erreur JavaScript.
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
const PORT = 8822;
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
    { id: 'lucas', name: 'Lucas', role: 'technicien', rank: 'utilisateur', pin: '4444' },
  ]) {
    await adb.collection('users').doc(p.id).set({ name: p.name, role: p.role, rank: p.rank, color: '#00aa00' });
    await adb.collection('users_private').doc(p.id).set({ pin: sha(p.pin) });
  }
  const TODAY = ymd(new Date());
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

  // ═══ PHASE C — données de test FICTIVES (jamais celles de novembre) ═══
  const IVS = adb.collection('interventions');
  const MONTH = TODAY.slice(0, 7);
  const DAY = MONTH + '-15';
  const base = (assignedTo, over) => Object.assign({ title: 'E2E', description: '', location: 'Ch. 1', priority: 'normale', status: 'a_prendre_en_charge',
    startDate: DAY, startTime: '09:00', endDate: DAY, endTime: '10:00', assignedTo, photo: null, createdBy: 'Kevin',
    createdAt: admin.firestore.Timestamp.now(), updatedAt: admin.firestore.Timestamp.now() }, over || {});
  await IVS.doc('ivJ').set(base(['Jordan'], { title: 'Intervention de Jordan' }));
  await IVS.doc('ivD').set(base(['Dorian'], { title: 'Intervention de Dorian' }));
  await IVS.doc('ivX').set(base(['Jordan'], { title: 'À transférer' }));
  await IVS.doc('ivOk').set(base(['Jordan'], { title: 'Déjà terminée', status: 'terminee', completedAt: admin.firestore.Timestamp.now(), completedBy: 'Jordan' }));
  await IVS.doc('ivTrash').set(base(['Dorian'], { title: 'À purger' }));
  await adb.collection('tasks').doc('lundi_matin').set({ items: [{ id: 't1', text: 'Ronde', order: 0 }] });
  await adb.collection('config').doc('checks').set({});
  await adb.collection('missions').doc('mJ').set({ text: 'Mission Jordan', dayId: 'lundi', assignedTo: 'Jordan', priority: 'normale', createdBy: 'Kevin', done: false, ts: admin.firestore.Timestamp.now() });
  await adb.collection('missions').doc('mD').set({ text: 'Mission Dorian', dayId: 'lundi', assignedTo: 'Dorian', priority: 'normale', createdBy: 'Kevin', done: false, ts: admin.firestore.Timestamp.now() });
  const click = (page, re) => ev(page, (src) => { const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => new RegExp(src).test(x.textContent)); if (b) { b.click(); return true; } return false; }, re.source);
  const toasts = (page) => ev(page, () => { window.__toasts = []; if (!MX.__th) { const o = MX.toast; MX.toast = function (m, e) { window.__toasts.push({ m: String(m), err: !!e }); return o.apply(this, arguments); }; MX.__th = true; } });
  const openInts = async (page) => { await ev(page, () => MX.showPage('interventions')); await page.waitForFunction(() => MX.Pages.Int && MX.Pages.Int.isReady && MX.Pages.Int.isReady(), null, { timeout: 15000 }); await page.waitForTimeout(800); };

  // ═══ 1. Hors session ═══
  console.log('\n--- 1. Session anonyme : aucune écriture sur les sources du RVI ---');
  const X = await newDevice();
  await boot(X.page);
  for (const [n, body] of [
    ['clôturer une intervention', "await firebase.firestore().collection('interventions').doc('ivJ').update({ status: 'terminee', completedAt: firebase.firestore.FieldValue.serverTimestamp() });"],
    ['créer une intervention', "await firebase.firestore().collection('interventions').add({ title: 'x', status: 'terminee', assignedTo: ['Jordan'] });"],
    ['remettre la checklist à zéro', "await MX.DB.resetChecks();"],
    ['modifier les tâches', "await MX.DB.setTasks('lundi', 'matin', []);"],
    ['modifier une mission', "await MX.DB.updateMission('mJ', { done: true });"],
    ['prendre un créneau', "await MX.DB.setDailyClaim(a, 'matin', 'Jordan', '');"],
  ]) {
    const r = await attempt(X.page, body, TODAY);
    ok('1.x Anonyme : ' + n + ' → refusé', /permission-denied/.test(r), r);
  }
  await X.ctx.close();

  // ═══ 2. Technicien : opérations réelles de l'interface ═══
  console.log('\n--- 2. Technicien Jordan : prise en charge, pause, clôture (interface) ---');
  const T = await newDevice({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true });
  await boot(T.page);
  ok('2.1 Connexion PIN de Jordan', (await pinLogin(T.page, 'jordan', '2222')) === 'jordan');
  await openInts(T.page);
  await toasts(T.page);
  await ev(T.page, () => MX.Pages.Int._startInt('ivJ')); await T.page.waitForTimeout(300); await click(T.page, /Démarrer|Reprendre/);
  ok('2.2 Prise en charge (en_cours)', !!(await waitFor(async () => (await doc('interventions', 'ivJ')).status === 'en_cours')));
  await ev(T.page, () => MX.Pages.Int._pauseInt('ivJ')); await T.page.waitForTimeout(300);
  await ev(T.page, () => { document.getElementById('int-pause-reason').value = 'Pièce'; }); await click(T.page, /Mettre en pause/);
  ok('2.3 Pause (en_pause, motif, heure serveur)', !!(await waitFor(async () => { const d = await doc('interventions', 'ivJ'); return d.status === 'en_pause' && d.pauseReason === 'Pièce' && !!d.pausedAt; })));
  const tClose = Date.now();
  await ev(T.page, () => MX.Pages.Int._closeInt('ivJ')); await T.page.waitForTimeout(300);
  await ev(T.page, () => { document.getElementById('int-close-notes').value = 'Réparé'; document.getElementById('int-close-time').value = '25'; }); await click(T.page, /Terminer/);
  const cJ = await waitFor(async () => { const d = await doc('interventions', 'ivJ'); return d.status === 'terminee' ? d : null; });
  ok('2.4 Clôture : terminée, completedAt = heure SERVEUR, auteur, temps passé', !!cJ && cJ.completedAt && Math.abs(cJ.completedAt.toMillis() - tClose) < 60000 && cJ.completedBy === 'Jordan' && cJ.timeSpentMin === 25, cJ && { by: cJ.completedBy });
  ok('2.5 Aucun message d\'erreur pendant ces opérations', (await ev(T.page, () => window.__toasts.filter(t => t.err).length)) === 0);
  for (const [n, body] of [
    ['clôturer l\'intervention de Dorian', "await firebase.firestore().collection('interventions').doc('ivD').update({ status: 'terminee', completedAt: firebase.firestore.FieldValue.serverTimestamp(), completedBy: 'Jordan' });"],
    ['changer l\'échéance de SON intervention', "await firebase.firestore().collection('interventions').doc('ivX').update({ endDate: '2099-01-01' });"],
    ['s\'ajouter à l\'intervention de Dorian', "await firebase.firestore().collection('interventions').doc('ivD').update({ assignedTo: ['Dorian', 'Jordan'] });"],
    ['antidater completedAt', "await firebase.firestore().collection('interventions').doc('ivX').update({ status: 'terminee', completedAt: new Date('2020-01-01') });"],
    ['rouvrir une intervention terminée', "await firebase.firestore().collection('interventions').doc('ivOk').update({ status: 'en_cours' });"],
    ['mettre une intervention en corbeille', "await MX.Trash.sendToTrash('interventions', 'ivX', { name: 'x', type: 'Intervention', reason: '' });"],
  ]) {
    const r = await attempt(T.page, body);
    ok('2.6 Jordan : ' + n + ' → refusé', /permission-denied/.test(r), r);
  }
  ok('2.7 Données de Dorian intactes', ((d) => d.status === 'a_prendre_en_charge' && JSON.stringify(d.assignedTo) === '["Dorian"]')(await doc('interventions', 'ivD')));

  // ═══ 3. Transferts ═══
  console.log('\n--- 3. Transfert Jordan → Dorian (interface) ---');
  await ev(T.page, () => MX.Pages.Int._transferInt('ivX')); await T.page.waitForTimeout(300);
  await ev(T.page, () => { document.getElementById('int-xfr-to').value = 'Dorian'; }); await click(T.page, /Envoyer la demande/);
  const xf = await waitFor(async () => (await adb.collection('int_transfers').where('interventionId', '==', 'ivX').get()).docs[0]);
  ok('3.1 Demande de transfert créée par le technicien affecté', !!xf && xf.data().status === 'pending' && xf.data().fromTech === 'Jordan');
  const L = await newDevice();
  await boot(L.page);
  ok('3.2 Connexion PIN de Lucas (tiers)', (await pinLogin(L.page, 'lucas', '4444')) === 'lucas');
  await openInts(L.page); await toasts(L.page);
  await ev(L.page, (a) => MX.Pages.Int._acceptXfr(a.x, a.i), { x: xf.id, i: 'ivX' }); await L.page.waitForTimeout(1500);
  ok('3.3 Lucas (tiers) : accepter le transfert destiné à Dorian → refusé, rien de modifié', ((d, t) => JSON.stringify(d.assignedTo) === '["Jordan"]' && t.status === 'pending')(await doc('interventions', 'ivX'), await doc('int_transfers', xf.id)));
  const D = await newDevice();
  await boot(D.page);
  ok('3.4 Connexion PIN de Dorian', (await pinLogin(D.page, 'dorian', '3333')) === 'dorian');
  await openInts(D.page); await toasts(D.page);
  await ev(D.page, (a) => MX.Pages.Int._acceptXfr(a.x, a.i), { x: xf.id, i: 'ivX' });
  const ax = await waitFor(async () => { const d = await doc('interventions', 'ivX'); return JSON.stringify(d.assignedTo) === '["Dorian"]' ? d : null; });
  ok('3.5 Dorian (destinataire) : acceptation atomique (affectation + transferId + transfert accepté)', !!ax && ax.transferId === xf.id && (await doc('int_transfers', xf.id)).status === 'accepted');
  ok('3.6 Aucun message d\'erreur chez Dorian', (await ev(D.page, () => window.__toasts.filter(t => t.err).length)) === 0);

  // ═══ 4. Signalement technicien + validation responsable + RVI ═══
  console.log('\n--- 4. Signalement technicien, validation responsable, effet sur le RVI ---');
  await ev(T.page, () => MX.Pages.Int._newInt()); await T.page.waitForTimeout(400);
  await ev(T.page, () => { document.getElementById('int-f-title').value = 'Signalement + Jordan'; }); await click(T.page, /Créer l'intervention/);
  const rp1 = await waitFor(async () => (await IVS.where('title', '==', 'Signalement + Jordan').get()).docs[0]);
  ok('4.1 Création « + » par un technicien : techReport, en attente de validation', !!rp1 && rp1.data().techReport === true && rp1.data().validationStatus === 'en_attente' && rp1.data().createdBy === 'Jordan');
  // Signalement d'anomalie (même contenu que mes-missions.js:_doSignalerAnomalie), à son nom, puis clôturé.
  const rA = await attempt(T.page, "const r = await firebase.firestore().collection('interventions').add({ text: 'Anomalie', title: 'Anomalie Jordan', description: '', priority: 'normale', zone: 'Cuisine', assignedTo: [MX.state.currentUser.name], status: 'ouverte', source: 'pmp_anomalie', sourcePmpId: 'p1', sourceEqName: 'Chaudière', createdBy: MX.state.currentUser.name, createdAt: firebase.firestore.FieldValue.serverTimestamp(), techReport: true, validationStatus: 'en_attente', endDate: a }); window.__rep = r.id;", DAY);
  const repId = await ev(T.page, () => window.__rep);
  ok('4.2 Signalement d\'anomalie à son nom (règles acceptées)', rA === 'ok' && !!repId, rA);
  await sleep(1200);
  await ev(T.page, () => MX.Pages.Int._startInt(window.__rep)); await T.page.waitForTimeout(300); await click(T.page, /Démarrer|Reprendre/);
  await waitFor(async () => (await doc('interventions', repId)).status === 'en_cours');
  await ev(T.page, () => MX.Pages.Int._closeInt(window.__rep)); await T.page.waitForTimeout(300); await click(T.page, /Terminer/);
  ok('4.3 Jordan clôture son signalement : terminé, toujours en attente de validation', !!(await waitFor(async () => { const d = await doc('interventions', repId); return d.status === 'terminee' && d.validationStatus === 'en_attente'; })));
  const sv = await attempt(T.page, "await firebase.firestore().collection('interventions').doc(a).update({ validationStatus: 'validee', validatedBy: 'Jordan', validatedByUserId: 'jordan', validatedAt: firebase.firestore.FieldValue.serverTimestamp(), validationNote: '' });", repId);
  ok('4.4 Auto-validation par le technicien → refusé', /permission-denied/.test(sv), sv);
  const R = await newDevice();
  await boot(R.page);
  ok('4.5 Connexion PIN de Kevin (responsable)', (await pinLogin(R.page, 'kevin', '1111')) === 'kevin');
  await openInts(R.page); await toasts(R.page);
  // Calcul RVI EN MÉMOIRE (moteur inchangé), comme la page RVI : couche de chargement + moteur.
  const rvi = () => ev(R.page, async (m) => {
    const src = await MX.DB.getRviMonthSources(m, MX.Rvi.weeksOfMonth(m), { withInterventions: true });
    const users = (MX.state.users || []).map(u => ({ id: u.id, name: u.name, role: u.role }));
    const run = (ints) => MX.Rvi.computeMonth({ month: m, config: { target: 80, sources: { checklist: false, interventions: true } }, users, registry: [],
      participants: [{ userId: 'jordan' }, { userId: 'dorian' }], weeks: [], interventions: ints, missionDecisions: [], interventionDecisions: [], today: '9999-12-31', closing: true });
    const raw = (await firebase.firestore().collection('interventions').get()).docs.map(d => Object.assign({ id: d.id }, d.data()));
    const pick = (res) => JSON.stringify((res.participants || []).map(p => ({ u: p.userId, s: p.interventions.success, e: p.interventions.eligible, ids: p.interventions.items.map(i => i.interventionId).sort() })));
    return { loadedIds: src.interventions.map(i => i.id).sort(), loaded: pick(run(src.interventions)), withoutReports: pick(run(raw.filter(i => i.techReport !== true))), rawAll: pick(run(raw)) };
  }, MONTH);
  const r1 = await rvi();
  ok('4.6 RVI (avant validation) : le signalement n\'est PAS transmis au moteur', r1.loadedIds.indexOf(repId) === -1, r1.loadedIds);
  ok('4.7 RVI (avant validation) : résultat IDENTIQUE à celui calculé sans aucun signalement (autres interventions inchangées)', r1.loaded === r1.withoutReports, { loaded: r1.loaded, ref: r1.withoutReports });
  ok('4.8 Contrôle : sans le filtre, le signalement clôturé aurait compté pour Jordan', r1.rawAll !== r1.loaded);
  await ev(R.page, (id) => MX.Pages.Int._viewInt(id), repId); await R.page.waitForTimeout(400);
  ok('4.9 Fiche responsable : actions « Valider / Refuser le signalement »', await ev(R.page, () => /Valider le signalement/.test(document.getElementById('m-actions').innerText) && /Refuser le signalement/.test(document.getElementById('m-actions').innerText)));
  await click(R.page, /Valider le signalement/);
  const vd = await waitFor(async () => { const d = await doc('interventions', repId); return d.validationStatus === 'validee' ? d : null; });
  ok('4.10 Validation tracée : responsable (nom + identifiant), heure serveur', !!vd && vd.validatedBy === 'Kevin' && vd.validatedByUserId === 'kevin' && !!vd.validatedAt && vd.techReport === true);
  const r2 = await rvi();
  ok('4.11 RVI (après validation) : le signalement est transmis et compte pour Jordan', r2.loadedIds.indexOf(repId) >= 0 && r2.loaded === r2.rawAll, { loaded: r2.loaded });
  await ev(R.page, (id) => MX.Pages.Int._rejectReport(id), rp1.id); await R.page.waitForTimeout(300);
  await ev(R.page, () => { document.getElementById('int-rej-note').value = 'Doublon'; }); await click(R.page, /^Refuser$/);
  const rj = await waitFor(async () => { const d = await doc('interventions', rp1.id); return d.validationStatus === 'refusee' ? d : null; });
  ok('4.12 Refus tracé (motif), statut de l\'intervention inchangé (ni annulée, ni terminée)', !!rj && rj.validationNote === 'Doublon' && rj.status === 'a_prendre_en_charge' && rj.validatedBy === 'Kevin');
  ok('4.13 RVI : signalement refusé non transmis', (await rvi()).loadedIds.indexOf(rp1.id) === -1);
  ok('4.14 Aucun message d\'erreur chez le responsable', (await ev(R.page, () => window.__toasts.filter(t => t.err).length)) === 0);

  // ═══ 5. Corbeille et purge ═══
  console.log('\n--- 5. Corbeille et purge ---');
  const p1 = await attempt(T.page, "const ok = await MX.Trash.purge('interventions', 'ivTrash'); if (ok !== false) throw new Error('purge autorisée côté interface');");
  const p2 = await attempt(T.page, "await firebase.firestore().collection('interventions').doc('ivTrash').delete();");
  ok('5.1 Technicien : purge refusée (interface et règles)', p1 === 'ok' && /permission-denied/.test(p2), { p1, p2 });
  const p3 = await attempt(R.page, "await MX.Trash.sendToTrash('interventions', 'ivTrash', { name: 'À purger', type: 'Intervention', reason: 'test' }); await MX.Trash.restore('interventions', 'ivTrash'); await MX.Trash.sendToTrash('interventions', 'ivTrash', { name: 'À purger', type: 'Intervention', reason: 'test' }); const ok = await MX.Trash.purge('interventions', 'ivTrash'); if (ok === false) throw new Error('refusée');");
  ok('5.2 Responsable : corbeille, restauration, purge définitive', p3 === 'ok' && (await doc('interventions', 'ivTrash')) === null, p3);
  await ev(R.page, () => MX.showPage('corbeille')); await R.page.waitForTimeout(600);
  ok('5.3 Responsable : MX.Trash.canPurge — interventions oui, autres collections non', await ev(R.page, () => MX.Trash.canPurge('interventions') === true && MX.Trash.canPurge('missions') === false && MX.Trash.canPurge('products') === false));

  // ═══ 6. C2 — collections annexes ═══
  console.log('\n--- 6. tasks, config/checks, daily_claims, missions ---');
  const c1 = await attempt(T.page, "await MX.DB.setCheck('jordan_x_' + a + '_matin_t1', true);", TODAY);
  ok('6.1 Technicien : cocher une tâche (db.js:setCheck)', c1 === 'ok', c1);
  ok('6.2 Technicien : remise à zéro (resetChecks) → refusé', /permission-denied/.test(await attempt(T.page, 'await MX.DB.resetChecks();')));
  ok('6.3 Technicien : modifier les tâches (setTasks) → refusé', /permission-denied/.test(await attempt(T.page, "await MX.DB.setTasks('lundi', 'matin', []);")));
  ok('6.4 Responsable : setTasks et resetChecks', (await attempt(R.page, "await MX.DB.setTasks('lundi', 'matin', [{ id: 't1', text: 'Ronde', order: 0 }]); await MX.DB.resetChecks();")) === 'ok');
  ok('6.5 Technicien : prendre SON créneau (setDailyClaim)', (await attempt(T.page, "await MX.DB.setDailyClaim(a, 'matin', 'Jordan', '');", TODAY)) === 'ok');
  ok('6.6 Technicien : créneau au nom d\'un collègue → refusé', /permission-denied/.test(await attempt(T.page, "await MX.DB.setDailyClaim(a, 'soir', 'Dorian', '');", TODAY)));
  ok('6.7 Collègue : libérer le créneau de Jordan → refusé', /permission-denied/.test(await attempt(D.page, "await MX.DB.clearDailyClaim(a, 'matin');", TODAY)));
  ok('6.8 Technicien : libérer SON créneau (clearDailyClaim)', (await attempt(T.page, "await MX.DB.clearDailyClaim(a, 'matin');", TODAY)) === 'ok');
  ok('6.9 Responsable : créer une mission (addMission)', (await attempt(R.page, "await MX.DB.addMission({ text: 'Nouvelle mission', dayId: 'mardi', assignedTo: 'Jordan', priority: 'normale', category: 'x', deadline: null, createdBy: 'Kevin' });")) === 'ok');
  ok('6.10 Technicien : créer une mission → refusé', /permission-denied/.test(await attempt(T.page, "await MX.DB.addMission({ text: 'x', assignedTo: 'Jordan' });")));
  ok('6.11 Technicien : clôturer SA mission (checklist.js:1089)', (await attempt(T.page, "await MX.DB.updateMission('mJ', { done: true, completionComment: 'OK', completedBy: 'Jordan' });")) === 'ok');
  ok('6.12 Technicien : clôturer la mission de Dorian → refusé', /permission-denied/.test(await attempt(T.page, "await MX.DB.updateMission('mD', { done: true });")));
  ok('6.13 Technicien : modifier le texte de SA mission → refusé', /permission-denied/.test(await attempt(T.page, "await MX.DB.updateMission('mJ', { text: 'Autre' });")));

  // ═══ 7. Pages ═══
  console.log('\n--- 7. Pages habituelles ---');
  const visit = async (page, ids) => { const out = {}; for (const id of ids) { await ev(page, (i) => MX.showPage(i), id); await page.waitForTimeout(900); out[id] = await ev(page, (i) => MX.state.currentPage === i && ((document.getElementById('main-content') || {}).innerText || '').trim().length > 0, id); } return out; };
  const tp = await visit(T.page, ['home', 'today-cl', 'mes-missions', 'interventions', 'planning']);
  ok('7.1 Technicien : Accueil, Checklist, Mes missions, Interventions, Planning affichés', Object.values(tp).every(Boolean), tp);
  const rp = await visit(R.page, ['interventions', 'missions', 'utilisateurs', 'corbeille', 'rvi']);
  ok('7.2 Responsable : Interventions, Missions, Centre de Pilotage, Corbeille, RVI affichés', Object.values(rp).every(Boolean), rp);
  ok('7.3 Aucune erreur JavaScript (technicien, collègue, tiers, responsable)', T.errs.length === 0 && D.errs.length === 0 && L.errs.length === 0 && R.errs.length === 0, T.errs.concat(D.errs, L.errs, R.errs).slice(0, 3));

  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
