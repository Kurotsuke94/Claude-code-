// Test de bout en bout — INVENTAIRES (Stock) : la VRAIE application
// (index.html, vrai SDK Firebase) contre les ÉMULATEURS Functions
// (commitStockCheck, verifyPin), Auth et Firestore (vraies firestore.rules).
// AUCUN simulateur : les erreurs du serveur et des règles sont réelles.
//
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/stock_inventory_e2e_test.js"
//
// Couvre : double appui avec réseau lent (requêtes réseau comptées) ; erreur
// réseau sans perte de saisie ; inventaire interrompu visible avec sa
// progression réelle, y compris après rechargement ; reprise refusée tant que
// le verrou est actif (message réel du serveur) ; reprise depuis un AUTRE
// appareil / utilisateur, un seul appel ; résultat identique à un inventaire
// de référence sans interruption ; aucun doublon.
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
const PORT = 8818;
const BASE = 'http://127.0.0.1:' + PORT;
const PROJECT = 'demo-maintix-pin';
const FUNCTIONS_DIR = path.join(ROOT, 'functions');
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (420s)'); process.exit(1); }, 420000);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html');
  const f = path.join(ROOT, rel);
  if (!f.startsWith(ROOT) || rel.startsWith('/.git') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, '127.0.0.1');

(async () => {
  process.chdir(FUNCTIONS_DIR);
  process.env.GCLOUD_PROJECT = PROJECT;
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  if (admin.apps.length === 0) admin.initializeApp({ projectId: PROJECT });
  // A8 : émulateurs locaux (projet demo-*) remis à zéro — suite indépendante de l'ordre d'exécution.
  await require("./emulator-reset").resetEmulators(PROJECT);
  const adb = admin.firestore();
  const SC = require(path.join(FUNCTIONS_DIR, 'stock-check.js'));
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
  // Petite zone (3 articles) et deux grandes zones IDENTIQUES de 160 articles
  // (ZE : interrompue puis reprise ; ZR : référence sans interruption).
  const seedZone = async (zone, n) => {
    const ids = Array.from({ length: n }, (_, i) => zone + '_' + String(i).padStart(3, '0'));
    let b = adb.batch(), k = 0;
    for (let i = 0; i < n; i++) { b.set(adb.collection('products').doc(ids[i]), { name: zone + ' article ' + i, qty: i % 9, minQty: 2, location: zone, lastCheckAt: admin.firestore.Timestamp.now() }); if (++k === 200) { await b.commit(); b = adb.batch(); k = 0; } }
    await b.commit();
    return ids;
  };
  const ZS = await seedZone('ZS', 3);
  const ZE = await seedZone('ZE', 160);
  const ZR = await seedZone('ZR', 160);
  const counted = (i) => (i * 7) % 13;

  const browser = await chromium.launch();
  // App Check en mode débogage + projet de démonstration (même montage que session_listeners_e2e_test.js).
  const DEBUG_TOKEN = 'e2e-jeton-debogage-enregistre-0001';
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const appToken = (appId) => b64u({ alg: 'RS256', typ: 'JWT', kid: 'e2e' }) + '.' + b64u({ sub: appId, iss: 'https://firebaseappcheck.googleapis.com/98524288307', aud: ['projects/98524288307', 'projects/' + PROJECT], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }) + '.c2ltdWxl';
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  // Réseau vers la fonction commitStockCheck : requêtes COMPTÉES, délai ou coupure réglables.
  const net = { calls: 0, delayMs: 0, cut: false };
  const newDevice = async () => {
    const ctx = await browser.newContext({ viewport: { width: 412, height: 915 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
    await ctx.addInitScript({ content: 'try{localStorage.setItem("mx_appcheck_debug_token",' + JSON.stringify(DEBUG_TOKEN) + ')}catch(e){}' });
    await ctx.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '#notif-onboard{display:none!important}'; document.head.appendChild(s); }); });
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
      if (u.pathname.endsWith('/commitStockCheck') && req.method() === 'POST') {
        net.calls++;
        if (net.cut) return route.abort('internetdisconnected');
        if (net.delayMs) await new Promise(r => setTimeout(r, net.delayMs));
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
    // Fin RÉELLE du démarrage (cause démontrée de l'échec 2.1 / 2.3 en
    // exécution enchaînée) : la fenêtre « nouvelle version » (showWelcome)
    // s'affiche 2,5 s après MX.Updates.init(), lui-même appelé à la fin de
    // init() (app.js). L'ancien délai fixe d'1 s la fermait AVANT son
    // apparition sur une machine chargée : elle recouvrait ensuite le bouton
    // « Valider » (appui tactile reçu par la fenêtre, aucun appel réseau).
    // Signal strict au lieu d'un délai : on attend la fenêtre, puis on la ferme.
    await page.waitForFunction(() => !!document.getElementById('ver-modal-overlay'), null, { timeout: 30000 });
    await ev(page, () => { const o = document.getElementById('ver-modal-overlay'); if (o) o.remove(); });
  };
  const pinLogin = (page, id, pin) => ev(page, async (a) => {
    MX.Auth.selectUser(a.id); await new Promise(r => setTimeout(r, 150));
    document.getElementById('pin-input').value = a.pin;
    await MX.Auth.confirmPin(); await new Promise(r => setTimeout(r, 1800));
    const o = document.getElementById('ver-modal-overlay'); if (o) o.remove();
    return MX.state.currentUser && MX.state.currentUser.id;
  }, { id, pin });
  const toasts = (page) => ev(page, () => window.__toasts || []);
  const trackToasts = (page) => ev(page, () => { window.__toasts = []; const t = MX.toast; MX.toast = function (m, e) { window.__toasts.push({ m: String(m), err: !!e }); return t.apply(this, arguments); }; });
  const startCheck = async (page, zone) => {
    await ev(page, (z) => { MX.showPage('orders'); MX.Pages.Orders._goTab('inventaire'); MX.Pages.Orders._startCheck(z, 'location'); }, zone);
    await page.waitForFunction(() => document.querySelectorAll('.stk-check-input').length > 0, null, { timeout: 15000 });
  };
  const fillAll = (page) => ev(page, () => {
    document.querySelectorAll('.stk-check-input').forEach(inp => {
      const i = parseInt(inp.getAttribute('data-pid').split('_')[1], 10);
      inp.value = String((i * 7) % 13); inp.dispatchEvent(new Event('input', { bubbles: true }));
    });
  });
  const tapValidate = async (page) => {
    const b = await ev(page, () => { const r = document.getElementById('stk-check-validate').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
    await page.touchscreen.tap(b.x, b.y);
  };
  const qtys = async (ids) => (await adb.getAll(...ids.map(id => adb.collection('products').doc(id)))).map(s => s.data().qty);
  const movKeys = async (checkId) => (await adb.collection('stock_movements').where('checkId', '==', checkId).get()).docs
    .map(d => d.data()).map(m => [m.productId.split('_')[1], m.qtyBefore, m.qtyAfter, m.delta].join('|')).sort();

  // ═══ Appareil A — technicien Jordan ═══
  const A = await newDevice();
  await boot(A.page);
  ok('0.1 Connexion PIN réelle (verifyPin, émulateurs)', (await pinLogin(A.page, 'jordan', '2222')) === 'jordan');
  await trackToasts(A.page);

  console.log('\n--- 1. Double appui sur « Valider », réseau lent (1,5 s) ---');
  await startCheck(A.page, 'ZS');
  await fillAll(A.page);
  await A.page.waitForTimeout(1000);
  net.calls = 0; net.delayMs = 1500;
  await tapValidate(A.page);
  await tapValidate(A.page);
  await ev(A.page, () => MX.Pages.Orders._validateCheck());
  await A.page.waitForTimeout(400);
  ok('1.1 Pendant l\'appel : bouton désactivé « Validation en cours… »', await ev(A.page, () => { const b = document.getElementById('stk-check-validate'); return !!b && b.disabled && /Validation en cours/.test(b.textContent); }));
  await A.page.waitForFunction(() => !document.getElementById('stk-check-validate'), null, { timeout: 15000 });
  await A.page.waitForTimeout(500);
  ok('1.2 UNE SEULE requête réseau vers commitStockCheck (3 appuis)', net.calls === 1, net.calls);
  const t1 = await toasts(A.page);
  ok('1.3 Un seul message, de réussite ; aucune erreur de seconde validation', t1.length === 1 && !t1[0].err && /validé/.test(t1[0].m), t1);
  const zsCheck = (await adb.collection('stock_checks').where('location', '==', 'ZS').get()).docs[0].data();
  ok('1.4 Validation faite par le SERVEUR (état des lieux validé par Jordan, quantités appliquées)', zsCheck.status === 'done' && zsCheck.validatedByUserId === 'jordan' && JSON.stringify(await qtys(ZS)) === JSON.stringify([0, 7, 1]));

  console.log('\n--- 2. Erreur réseau : la saisie n\'est pas perdue ---');
  await ev(A.page, () => { window.__toasts = []; });
  await startCheck(A.page, 'ZS');
  await fillAll(A.page);
  await A.page.waitForTimeout(1000);
  net.calls = 0; net.delayMs = 0; net.cut = true;
  await tapValidate(A.page);
  await A.page.waitForTimeout(2500);
  ok('2.1 Coupure réseau : message d\'erreur réel affiché', (await toasts(A.page)).some(t => t.err));
  ok('2.2 Bouton réactivé, saisie conservée (3 quantités toujours présentes)', await ev(A.page, () => { const b = document.getElementById('stk-check-validate'); const v = Array.from(document.querySelectorAll('.stk-check-input')).map(i => i.value); return !!b && !b.disabled && v.join(',') === '0,7,1'; }));
  net.cut = false;
  await tapValidate(A.page);
  await A.page.waitForFunction(() => !document.getElementById('stk-check-validate'), null, { timeout: 15000 });
  const zsChecks = (await adb.collection('stock_checks').where('location', '==', 'ZS').get()).docs.map(d => d.data().status).sort();
  ok('2.3 Relance après rétablissement : validée (2 états des lieux ZS, tous deux validés)', JSON.stringify(zsChecks) === '["done","done"]', zsChecks);

  console.log('\n--- 3. Grand inventaire (160 lignes) interrompu après le 1er paquet ---');
  await startCheck(A.page, 'ZE');
  await fillAll(A.page);
  await A.page.waitForTimeout(1200);
  const zeId = await ev(A.page, () => MX.Pages.Orders && document.querySelector('.stk-check-input') && (MX.state.stockChecks || []).find(c => c.status === 'in_progress' && c.location === 'ZE').id);
  const counts = {}; ZE.forEach((id, i) => { counts[id] = counted(i); });
  // Coupure du SERVEUR après le 1er paquet (même code que la fonction déployée).
  try { await SC.commit(adb, { name: 'Jordan', userId: 'jordan' }, { checkId: zeId, counts }, { stopAfterChunks: 1 }); } catch (e) { /* coupure simulée */ }
  let ze = (await adb.collection('stock_checks').doc(zeId).get()).data();
  ok('3.1 État serveur : « en validation », 150 / 160 traités', ze.status === 'committing' && ze.commitProcessed === 150 && ze.commitTotal === 160, [ze.status, ze.commitProcessed]);
  await ev(A.page, () => { MX.Pages.Orders._goTab('articles'); MX.Pages.Orders._goTab('inventaire'); });
  await A.page.waitForSelector('.stk2-interrupted[data-check="' + zeId + '"]', { timeout: 10000 });
  const bannerA = await ev(A.page, (id) => document.querySelector('.stk2-interrupted[data-check="' + id + '"]').innerText.replace(/\s+/g, ' '), zeId);
  ok('3.2 Bandeau : zone, date de création, progression RÉELLE 150 / 160, bouton « Reprendre la validation »', /ZE/.test(bannerA) && /créé le/.test(bannerA) && /150 \/ 160 produits déjà traités/.test(bannerA) && /Reprendre la validation/.test(bannerA), bannerA);
  await A.page.reload({ waitUntil: 'load' });
  await A.page.waitForFunction(() => window.MX && MX.state && MX.state.currentUser && (MX.state.stockChecks || []).length > 0, null, { timeout: 30000 });
  // Fin du démarrage (l'application ouvre l'Accueil), puis navigation comme un utilisateur.
  await A.page.waitForFunction(() => MX.state.currentPage === 'home', null, { timeout: 20000 }).catch(() => {});
  await A.page.waitForTimeout(1500);
  await ev(A.page, () => { const o = document.getElementById('ver-modal-overlay'); if (o) o.remove(); MX.showPage('orders'); MX.Pages.Orders._goTab('inventaire'); });
  ok('3.3 Après RECHARGEMENT : session conservée, bandeau toujours visible', !!(await A.page.waitForSelector('.stk2-interrupted[data-check="' + zeId + '"]', { timeout: 10000 }).catch(() => null)));
  await trackToasts(A.page);
  net.calls = 0;
  await ev(A.page, (id) => document.querySelector('[data-resume="' + id + '"]').click(), zeId);
  await A.page.waitForTimeout(2500);
  const tLease = await toasts(A.page);
  ok('3.4 Reprise pendant que le verrou est actif : refus RÉEL du serveur (« réessayez dans … s »)', net.calls === 1 && tLease.some(t => t.err && /réessayez dans/.test(t.m)), tLease);
  ze = (await adb.collection('stock_checks').doc(zeId).get()).data();
  ok('3.5 … sans aucune écriture (toujours 150 / 160)', ze.status === 'committing' && ze.commitProcessed === 150);

  console.log('\n--- 4. Reprise depuis un AUTRE appareil (responsable Kevin) ---');
  // Temps écoulé : le verrou expire (échéance déplacée dans le passé).
  await adb.collection('stock_checks').doc(zeId).update({ commitLeaseUntil: Date.now() - 1000 });
  const B = await newDevice();
  await boot(B.page);
  ok('4.1 Appareil B : connexion PIN de Kevin', (await pinLogin(B.page, 'kevin', '1111')) === 'kevin');
  await ev(B.page, () => { MX.showPage('orders'); MX.Pages.Orders._goTab('inventaire'); });
  ok('4.2 Appareil B : bandeau visible sans aucune ressaisie (pas de formulaire)', !!(await B.page.waitForSelector('.stk2-interrupted[data-check="' + zeId + '"]', { timeout: 10000 }).catch(() => null)) && !(await ev(B.page, () => !!document.querySelector('.stk-check-input'))));
  await trackToasts(B.page);
  net.calls = 0; net.delayMs = 800;
  await ev(B.page, (id) => { const b = document.querySelector('[data-resume="' + id + '"]'); b.click(); const b2 = document.querySelector('[data-resume="' + id + '"]'); if (b2) b2.click(); }, zeId);
  await B.page.waitForFunction((id) => !document.querySelector('.stk2-interrupted[data-check="' + id + '"]'), zeId, { timeout: 30000 });
  await B.page.waitForTimeout(500);
  ok('4.3 Deux appuis sur « Reprendre » → UNE SEULE requête réseau', net.calls === 1, net.calls);
  const tB = await toasts(B.page);
  ok('4.4 Message de réussite (160 produits)', tB.length === 1 && !tB[0].err && /160 produits/.test(tB[0].m), tB);
  ze = (await adb.collection('stock_checks').doc(zeId).get()).data();
  ok('4.5 Serveur : validé, 160 produits contrôlés, reprise tracée (Kevin)', ze.status === 'done' && ze.checkedProducts === 160 && ze.commitResumedBy === 'Kevin');
  await A.page.waitForTimeout(1500);
  ok('4.6 Appareil A : le bandeau disparaît (mise à jour en temps réel)', !(await ev(A.page, (id) => !!document.querySelector('.stk2-interrupted[data-check="' + id + '"]'), zeId)));

  console.log('\n--- 5. Comparaison avec un inventaire de référence sans interruption ---');
  await adb.collection('stock_checks').doc('refZR').set({ status: 'in_progress', location: 'ZR', userId: 'jordan' });
  const countsR = {}; ZR.forEach((id, i) => { countsR[id] = counted(i); });
  await SC.commit(adb, { name: 'Jordan', userId: 'jordan' }, { checkId: 'refZR', counts: countsR });
  ok('5.1 Quantités finales identiques à la référence (160 articles)', JSON.stringify(await qtys(ZE)) === JSON.stringify(await qtys(ZR)));
  const mE = await movKeys(zeId), mR = await movKeys('refZR');
  ok('5.2 Mouvements identiques à la référence (' + mR.length + '), aucun doublon', JSON.stringify(mE) === JSON.stringify(mR) && new Set(mE).size === mE.length, [mE.length, mR.length]);
  ok('5.3 Une ligne d\'inventaire par article (160)', (await adb.collection('stock_checks').doc(zeId).collection('items').get()).size === 160);
  ok('5.4 Aucune erreur JavaScript (appareils A et B)', A.errs.length === 0 && B.errs.length === 0, A.errs.concat(B.errs).slice(0, 3));

  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
