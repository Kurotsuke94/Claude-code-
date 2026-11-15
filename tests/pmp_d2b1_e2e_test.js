// Test de bout en bout — PHASE D2-B1 : maintenance préventive (PMP). La VRAIE
// application (index.html, vrai SDK) contre les ÉMULATEURS Functions
// (verifyPin), Auth et Firestore (vraies règles), et la VRAIE fonction
// planifiée pmpAutoGenerate (functions/index.js, exécutée par l'Admin SDK
// comme le planificateur). Données FICTIVES uniquement.
//
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/pmp_d2b1_e2e_test.js"
//
// Couvre : génération serveur sans aucune connexion ; technicien sur
// téléphone (prise, liste de contrôle, commentaire, photo, validation,
// échéance de l'équipement) ; période HORS LIGNE puis synchronisation ;
// échéance du plan avancée par le serveur sans doublon ; actions interdites
// refusées ; gestion PMP complète par le responsable ; absence d'erreurs JS.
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
const PORT = 8826;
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
  // Les VRAIES Cloud Functions (functions/index.js initialise l'Admin SDK).
  const fns = require(path.join(FUNCTIONS_DIR, 'index.js'));
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  const adb = admin.firestore();
  const runScheduled = async () => { await fns.pmpAutoGenerate.run({ scheduleTime: new Date().toISOString() }); };
  await adb.collection('config').doc('week').set({ label: 'S', num: 1 });
  for (const p of [
    { id: 'kevin', name: 'Kevin', role: 'responsable', rank: 'responsable', pin: '1111' },
    { id: 'jordan', name: 'Jordan', role: 'technicien', rank: 'utilisateur', pin: '2222' },
    { id: 'lucas', name: 'Lucas', role: 'technicien', rank: 'utilisateur', pin: '4444' },
    { id: 'dorian', name: 'Dorian', role: 'technicien', rank: 'utilisateur', pin: '3333' },
  ]) {
    await adb.collection('users').doc(p.id).set({ name: p.name, role: p.role, rank: p.rank, color: '#00aa00' });
    await adb.collection('users_private').doc(p.id).set({ pin: sha(p.pin) });
  }
  const utc = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const D = { m3: utc(-3), today: utc(0) };
  await adb.collection('pmp_equipments').doc('e1').set({ name: 'CTA E2E', type: 'cta', zone: 'Toiture', subZone: 'Nord', ref: 'CTA-01', criticite: 'haute', status: 'actif', frequency: 30, lastDone: '', nextDue: '' });
  await adb.collection('pmp_equipments').doc('e2').set({ name: 'Pompe E2E', type: 'pompe', zone: 'Sous-sol', status: 'actif', lastDone: '', nextDue: '' });
  await adb.collection('pmp_templates').doc('t1').set({ name: 'Checklist CTA', items: [{ text: 'Contrôler les filtres' }, { text: 'Tension courroie' }] });
  await adb.collection('pmp_plans').doc('p1').set({ equipmentId: 'e1', equipmentName: 'CTA E2E', name: 'Plan CTA mensuel', frequency: 30, technician: 'Jordan', templateId: 't1', duration: '1h', technicalNotes: 'Consigner avant intervention', nextDue: D.m3, lastDone: '', status: 'actif' });
  await adb.collection('pmp_plans').doc('p2').set({ equipmentId: 'e2', equipmentName: 'Pompe E2E', name: 'Plan pompe', frequency: 90, technician: 'Lucas', nextDue: D.today, lastDone: '', status: 'actif' });
  await adb.collection('pmp_interventions').doc('hist1').set({ equipmentId: 'e1', planId: 'p1', dueDate: utc(-33), status: 'terminee', doneDate: utc(-33), doneBy: 'Jordan', technician: 'Jordan', source: 'auto' });
  const histBefore = JSON.stringify((await adb.collection('pmp_interventions').doc('hist1').get()).data());

  const doc = async (c, id) => { const s = await adb.collection(c).doc(id).get(); return s.exists ? s.data() : null; };
  const ints = async () => (await adb.collection('pmp_interventions').get()).docs.map(d => Object.assign({ id: d.id }, d.data()));
  const waitFor = async (fn, ms) => { const end = Date.now() + (ms || 15000); while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(400); } return null; };

  // ═══ 0. Génération serveur, sans aucune connexion ═══
  console.log('\n--- 0. Génération automatique côté serveur (aucune session, aucun navigateur) ---');
  await runScheduled();
  const A1 = 'auto_p1_' + D.m3, A2 = 'auto_p2_' + D.today;
  const a1 = await doc('pmp_interventions', A1), a2 = await doc('pmp_interventions', A2);
  ok('0.1 pmpAutoGenerate : intervention du plan échu créée (Jordan, en retard, liste de contrôle du modèle)', !!a1 && a1.technician === 'Jordan' && a1.status === 'en_retard' && a1.checklistItems.length === 2 && a1.zone === 'Toiture' && a1.dueDate === D.m3, a1);
  ok('0.2 Plan dû aujourd\'hui : planifiee (Lucas)', !!a2 && a2.status === 'planifiee' && a2.technician === 'Lucas', a2);
  await runScheduled();
  ok('0.3 Seconde exécution : aucun doublon', (await ints()).length === 3);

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
  const clickModal = (page, re) => ev(page, (r) => { const b = Array.from(document.querySelectorAll('#m-actions button, .modal-btn, button')).find(x => new RegExp(r).test(x.textContent) && x.offsetParent !== null); if (b) b.click(); return !!b; }, re);

  // ═══ 1. Technicien sur téléphone ═══
  console.log('\n--- 1. Technicien : maintenance depuis un téléphone ---');
  const T = await newDevice({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await boot(T.page);
  ok('1.1 Connexion PIN de Jordan (technicien, téléphone 390×844)', (await pinLogin(T.page, 'jordan', '2222')) === 'jordan');
  const deniedAtLogin = T.denied.length;
  await ev(T.page, () => MX.showPage('mes-missions')); await T.page.waitForTimeout(2500);
  ok('1.2 Mes missions : la maintenance générée par le serveur apparaît (CTA E2E)', await ev(T.page, () => /CTA E2E/.test(document.getElementById('main-content').innerText)));
  ok('1.3 Mes missions : la maintenance de Lucas n\'apparaît pas', await ev(T.page, () => !/Pompe E2E/.test(document.getElementById('main-content').innerText)));
  await ev(T.page, (id) => MX.MM._openPmpDirectDetail(id), A1); await T.page.waitForTimeout(600);
  await ev(T.page, (id) => MX.MM._takePmpDirectMission(id), A1);
  const taken = await waitFor(async () => { const d = await doc('pmp_interventions', A1); return d.takenBy === 'Jordan' && d.status === 'en_cours' && d.takenAt ? d : null; });
  ok('1.4 Prise de la maintenance (takenBy = Jordan, heure serveur, journal)', !!taken && (taken.pmpComments || []).some(c => c.by === 'Jordan' && c.isSystemLog), await doc('pmp_interventions', A1));
  await ev(T.page, (id) => { MX.MM._toggleCheckDirect(id, 0, true); MX.MM._toggleCheckDirect(id, 1, true); }, A1);
  const ck = await waitFor(async () => { const d = await doc('pmp_interventions', A1); return d.completedChecklist && d.completedChecklist['0'] === true && d.completedChecklist['1'] === true ? d : null; });
  ok('1.5 Liste de contrôle cochée (2/2)', !!ck);
  await ev(T.page, (id) => MX.MM._openPmpDirectDetail(id), A1); await T.page.waitForTimeout(600);
  await ev(T.page, (id) => { const ta = document.getElementById('pmpd-obs-' + id); ta.value = 'Filtres changés'; MX.MM._addPmpDirectComment(id); }, A1);
  const cm = await waitFor(async () => { const d = await doc('pmp_interventions', A1); return (d.pmpComments || []).some(c => c.text === 'Filtres changés' && c.by === 'Jordan') ? d : null; });
  ok('1.6 Commentaire ajouté (auteur = Jordan)', !!cm);
  await ev(T.page, async (id) => {
    MX.MM._triggerPmpDirectPhoto(id, 'avant');
    const c = document.createElement('canvas'); c.width = 64; c.height = 48; const g = c.getContext('2d'); g.fillStyle = '#c00'; g.fillRect(0, 0, 64, 48);
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.8));
    MX.MM._onPmpDirectPh({ files: [new File([blob], 'photo.jpg', { type: 'image/jpeg' })], value: '' });
  }, A1);
  const ph = await waitFor(async () => { const d = await doc('pmp_interventions', A1); return d.pmpPhotos && (d.pmpPhotos.avant || []).length === 1 ? d : null; });
  ok('1.7 Photo « avant » jointe (image compressée)', !!ph && /^data:image\/jpeg;base64,/.test(ph.pmpPhotos.avant[0]));

  console.log('\n--- 2. Validation HORS LIGNE puis synchronisation ---');
  await T.ctx.setOffline(true);
  await ev(T.page, (id) => { const ta = document.getElementById('pmpd-obs-' + id); if (ta) { ta.value = 'Saisi hors ligne'; MX.MM._addPmpDirectComment(id); } }, A1);
  await ev(T.page, (id) => { MX.MM._validatePmpDirectMission(id); }, A1);
  await T.page.waitForTimeout(2500);
  const offlineState = await doc('pmp_interventions', A1);
  ok('2.1 Hors ligne : rien n\'a encore atteint le serveur', offlineState.status === 'en_cours' && !(offlineState.pmpComments || []).some(c => c.text === 'Saisi hors ligne'), offlineState.status);
  await T.ctx.setOffline(false);
  const synced = await waitFor(async () => { const d = await doc('pmp_interventions', A1); return d.status === 'terminee' && (d.pmpComments || []).some(c => c.text === 'Saisi hors ligne') ? d : null; }, 30000);
  ok('2.2 Retour du réseau : commentaire et validation synchronisés (terminee, doneBy Jordan, date du jour)', !!synced && synced.doneBy === 'Jordan' && synced.doneDate === D.today && (synced.interventionHistory || []).length === 1 && synced.interventionHistory[0].by === 'Jordan', synced && { s: synced.status, by: synced.doneBy });
  const eq1 = await waitFor(async () => { const e = await doc('pmp_equipments', 'e1'); return e.lastDone === D.today && e.nextDue ? e : null; }, 20000);
  const diffDays = eq1 ? Math.round((Date.parse(eq1.nextDue) - Date.parse(eq1.lastDone)) / 864e5) : null;
  ok('2.3 Équipement : lastDone = aujourd\'hui, nextDue = +30 j, posés par la Cloud Function pmpOnInterventionCompleted (le navigateur n\'écrit plus l\'équipement)', !!eq1 && diffDays === 30, eq1);
  ok('2.4 Équipement : seuls lastDone / nextDue / updatedAt modifiés', !!eq1 && eq1.name === 'CTA E2E' && eq1.frequency === 30 && eq1.status === 'actif');

  console.log('\n--- 3. Échéance du plan : avancée par le serveur, sans doublon ---');
  await runScheduled();
  ok('3.0 Validation de moins de 15 min : planificateur en attente (délai de grâce), rien de régénéré', (await doc('pmp_plans', 'p1')).nextDue === D.m3 && (await ints()).filter(x => x.planId === 'p1').length === 2);
  // Passage du temps simulé : la validation date de 20 minutes.
  await adb.collection('pmp_interventions').doc(A1).update({ updatedAt: admin.firestore.Timestamp.fromMillis(Date.now() - 20 * 60 * 1000) });
  await sleep(1500);
  await runScheduled();
  const p1 = await doc('pmp_plans', 'p1');
  ok('3.1 pmpAutoGenerate après validation : plan avancé (lastDone aujourd\'hui, nextDue +30 j)', p1.lastDone === D.today && p1.nextDue === utc(30), p1);
  ok('3.2 Aucune intervention régénérée pour l\'échéance réalisée (l\'ancien navigateur en recréait une)', (await ints()).filter(x => x.planId === 'p1' && x.dueDate === D.m3).length === 1);
  ok('3.3 Intervention historique intacte', JSON.stringify(await doc('pmp_interventions', 'hist1')) === histBefore);

  console.log('\n--- 4. Technicien : actions interdites ---');
  ok('4.1 Modifier un plan (échéance) → permission-denied', /permission-denied/.test(await attempt(T.page, "await db.collection('pmp_plans').doc('p1').update({ nextDue: '2030-01-01' });")));
  ok('4.2 Créer une intervention (ancienne génération navigateur) → permission-denied', /permission-denied/.test(await attempt(T.page, "await db.collection('pmp_interventions').add({ planId: 'p1', dueDate: '2030-01-01', status: 'planifiee', technician: 'Jordan', source: 'auto' });")));
  ok('4.3 Intervention de Lucas : validation / lecture → permission-denied', /permission-denied/.test(await attempt(T.page, "await db.collection('pmp_interventions').doc(a).update({ status: 'terminee', doneDate: '2026-01-01', doneBy: 'Jordan' });", A2))
    && /permission-denied/.test(await attempt(T.page, "await db.collection('pmp_interventions').doc(a).get({ source: 'server' });", A2)));
  ok('4.4 Équipement : renommer, supprimer ; modèle : supprimer → permission-denied', /permission-denied/.test(await attempt(T.page, "await db.collection('pmp_equipments').doc('e1').update({ name: 'x' });"))
    && /permission-denied/.test(await attempt(T.page, "await db.collection('pmp_equipments').doc('e2').delete();"))
    && /permission-denied/.test(await attempt(T.page, "await db.collection('pmp_templates').doc('t1').delete();")));
  ok('4.4b Équipement de SA propre intervention terminée : mise à jour directe (valeurs cohérentes) → permission-denied', /permission-denied/.test(await attempt(T.page, "await db.collection('pmp_equipments').doc('e1').update({ lastDone: a.d, nextDue: a.n, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });", { d: D.today, n: utc(30) })));
  ok('4.4c Équipement d\'une AUTRE intervention (Pompe, maintenance de Lucas) → permission-denied', /permission-denied/.test(await attempt(T.page, "await db.collection('pmp_equipments').doc('e2').update({ lastDone: a.d, nextDue: a.n, updatedAt: firebase.firestore.FieldValue.serverTimestamp() });", { d: D.today, n: utc(30) })));
  ok('4.4d Équipement de la Pompe intact', (await doc('pmp_equipments', 'e2')).lastDone === '');
  ok('4.5 Réouvrir sa maintenance terminée → permission-denied', /permission-denied/.test(await attempt(T.page, "await db.collection('pmp_interventions').doc(a).update({ status: 'planifiee' });", A1)));
  // Refus pendant l'usage NORMAL : seuls ceux de l'écouteur PMP de l'Accueil
  // (collection entière, réservée aux responsables, sans effet : indicateurs
  // PMP masqués au technicien) sont attendus ; aucun refus d'écriture.
  const deniedNormal = T.denied.slice(deniedAtLogin).filter(m => !/\[Firestore\] pmp_interventions — permission refusée/.test(m) && !/shift_templates/.test(m));
  ok('4.6 Usage normal du technicien : aucun refus d\'écriture PMP', deniedNormal.length === 0, deniedNormal.slice(0, 3));
  ok('4.7 Aucune erreur JavaScript (technicien)', T.errs.length === 0, T.errs.slice(0, 3));

  // ═══ 4b. Ancienne version en cache (avant D2-B1) ═══
  // Séquence EXACTE de l'ancien mes-missions.js:_validatePmpDirectMission :
  // clôture de l'intervention, lecture de l'équipement, puis écriture directe
  // de l'équipement (désormais refusée).
  console.log('\n--- 4b. Ancienne version de l\'application (validation + écriture directe de l\'équipement) ---');
  await adb.collection('pmp_equipments').doc('e4').set({ name: 'Ventilo E2E', type: 'cta', zone: 'Toit', status: 'actif', frequency: 15, lastDone: '', nextDue: '' });
  await adb.collection('pmp_interventions').doc('old1').set({ equipmentId: 'e4', equipmentName: 'Ventilo E2E', planId: '', dueDate: D.today, technician: 'Jordan', status: 'planifiee', checklistItems: [], pmpComments: [], interventionHistory: [] });
  await sleep(1500);
  const oldSeq = await ev(T.page, async (a) => {
    const FV = firebase.firestore.FieldValue; const out = {};
    try {
      await db.collection('pmp_interventions').doc('old1').update({ status: 'terminee', doneDate: a.d, doneBy: 'Jordan', observations: '', completedChecklist: {}, interventionHistory: FV.arrayUnion({ date: a.d, by: 'Jordan', observations: '', completedChecklist: {} }), updatedAt: FV.serverTimestamp() });
      out.intervention = 'ok';
      const eqSnap = await db.collection('pmp_equipments').doc('e4').get();
      out.lecture = eqSnap.exists ? 'ok' : 'absent';
      await db.collection('pmp_equipments').doc('e4').update({ lastDone: a.d, nextDue: a.n, updatedAt: FV.serverTimestamp() });
      out.equipement = 'ok';
    } catch (e) { out.erreur = String(e.code || e.message); }
    return out;
  }, { d: D.today, n: utc(15) });
  ok('4b.1 Ancienne version : clôture de l\'intervention ACCEPTÉE (charge utile inchangée), lecture de l\'équipement acceptée', oldSeq.intervention === 'ok' && oldSeq.lecture === 'ok', oldSeq);
  ok('4b.2 Ancienne version : écriture directe de l\'équipement REFUSÉE (permission-denied)', /permission-denied/.test(oldSeq.erreur || '') && oldSeq.equipement !== 'ok', oldSeq);
  const old1 = await doc('pmp_interventions', 'old1');
  ok('4b.3 L\'intervention EST enregistrée côté serveur (terminee, doneBy Jordan)', old1.status === 'terminee' && old1.doneBy === 'Jordan');
  const e4 = await waitFor(async () => { const e = await doc('pmp_equipments', 'e4'); return e.lastDone === D.today ? e : null; }, 20000);
  ok('4b.4 L\'équipement EST mis à jour par la Cloud Function (lastDone aujourd\'hui, nextDue +15 j)', !!e4 && e4.nextDue === utc(15) && e4.name === 'Ventilo E2E', e4);

  // ═══ 5. Responsable ═══
  console.log('\n--- 5. Responsable : gestion PMP ---');
  const K = await newDevice();
  await boot(K.page);
  ok('5.1 Connexion PIN de Kevin (responsable)', (await pinLogin(K.page, 'kevin', '1111')) === 'kevin');
  const deniedAtLoginK = K.denied.length;
  await ev(K.page, () => MX.showPage('pmp')); await K.page.waitForTimeout(2500);
  ok('5.2 Page PMP chargée APRÈS la connexion (écouteurs rouverts avec la session : interventions visibles)', await ev(K.page, () => MX.Pages.PMP.isReady() && MX.Pages.PMP.getStats().thisMonthCount >= 1));
  await ev(K.page, (id) => MX.Pages.PMP._assignModal(id), A2); await K.page.waitForTimeout(600);
  await ev(K.page, () => { const s = document.getElementById('pmp-asgn-tech'); s.value = 'Dorian'; });
  ok('5.3 Affecter (bouton)', await clickModal(K.page, '^\\s*Affecter\\s*$'));
  const asg = await waitFor(async () => { const d = await doc('pmp_interventions', A2); return d.technician === 'Dorian' && d.missionId ? d : null; });
  ok('5.4 Intervention réaffectée à Dorian et mission créée', !!asg && !!(await doc('missions', asg.missionId)) && (await doc('missions', asg.missionId)).assignedTo === 'Dorian');
  await ev(K.page, (id) => MX.Pages.PMP._markDone(id), A2); await K.page.waitForTimeout(500);
  ok('5.5 Valider (bouton du responsable)', await clickModal(K.page, '^\\s*Valider\\s*$'));
  const p2 = await waitFor(async () => { const p = await doc('pmp_plans', 'p2'); return p.lastDone === D.today ? p : null; });
  ok('5.6 Validation responsable : plan avancé, intervention suivante créée', !!p2 && (await ints()).some(x => x.planId === 'p2' && x.dueDate === p2.nextDue && x.status === 'planifiee'), p2);
  ok('5.7 Équipements, plans, modèles : création / modification / mise en corbeille', (await attempt(K.page, "await db.collection('pmp_equipments').doc('e3').set({ name: 'Nouveau', type: 'cta', zone: 'Z' });")) === 'ok'
    && (await attempt(K.page, "await db.collection('pmp_plans').add({ equipmentId: 'e3', name: 'Plan e3', frequency: 7, nextDue: '2030-01-01', status: 'actif' });")) === 'ok'
    && (await attempt(K.page, "await db.collection('pmp_templates').doc('t1').update({ name: 'Checklist CTA v2' });")) === 'ok'
    && (await attempt(K.page, "await MX.Trash.sendToTrash('pmp_interventions', a, { name: 'x', type: 'Intervention PMP', reason: '' });", 'hist1')) === 'ok'
    && (await attempt(K.page, "await db.collection('pmp_equipments').doc('e3').delete();")) === 'ok');
  await runScheduled();
  ok('5.8 Exécution serveur après les actions du responsable : aucun doublon (p2 couvert)', (await ints()).filter(x => x.planId === 'p2' && x.dueDate === p2.nextDue).length === 1);
  ok('5.9 Aucune erreur JavaScript (responsable)', K.errs.length === 0, K.errs.slice(0, 3));
  ok('5.10 Aucun refus de permission PMP pour le responsable après connexion', K.denied.slice(deniedAtLoginK).filter(m => /pmp_/.test(m)).length === 0, K.denied.slice(deniedAtLoginK).filter(m => /pmp_/.test(m)).slice(0, 3));

  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(2); });
