// Test de CHARGE — STOCK FAMILLES ET ZONES V1 (revue I5) : la VRAIE
// application (vrai SDK Firebase) contre les ÉMULATEURS (vraies règles),
// 2 000 anciens articles. Données de TEST uniquement (projet demo-*).
//
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/stock_taxonomy_load_e2e_test.js"
//
// Mesure l'assistant de migration et le déplacement groupé (lots
// transactionnels) : sans latence, avec latence réseau mobile simulée
// (CDP), avec des sorties de stock simultanées sur un autre appareil, et
// avec un ancien article refusé par les règles. Vérifie à chaque fois :
// quantités = quantités initiales + mouvements, aucun mouvement perdu.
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
const PORT = 8823;
const BASE = 'http://127.0.0.1:' + PORT;
const PROJECT = 'demo-maintix-pin';
const FUNCTIONS_DIR = path.join(ROOT, 'functions');
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (1500s)'); process.exit(1); }, 1500000);
const LAT = parseInt(process.env.LOAD_LATENCY_MS || '60', 10);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const server = http.createServer((req, res) => {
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
  await require('./emulator-reset').resetEmulators(PROJECT);
  const adb = admin.firestore();
  const TS = admin.firestore.Timestamp;
  await adb.collection('config').doc('week').set({ label: 'S', num: 1 });
  for (const p of [
    { id: 'kevin', name: 'Kevin', role: 'responsable', rank: 'responsable', pin: '1111' },
    { id: 'jordan', name: 'Jordan', role: 'technicien', rank: 'utilisateur', pin: '2222' },
  ]) {
    await adb.collection('users').doc(p.id).set({ name: p.name, role: p.role, rank: p.rank, color: null });
    await adb.collection('users_private').doc(p.id).set({ pin: sha(p.pin) });
  }

  const N = parseInt(process.env.LOAD_N || '2000', 10);
  const ALL = Array.from({ length: N }, (_, i) => 'P' + String(i).padStart(4, '0'));
  const CATS = ['Éclairage', 'electrique', 'Plomberie', 'Filtration', 'Mécanique', 'Lubrifiants', '', 'Divers'];
  const LOCS = ['Armoire A3', 'armoire a3', 'Réserve', 'Local CTA', 'Atelier', '', 'Toit', 'Chaufferie'];
  const seed = async (poison) => {
    for (let k = 0; k < ALL.length; k += 400) {
      const b = adb.batch();
      ALL.slice(k, k + 400).forEach((id, j) => { const i = k + j; b.set(adb.collection('products').doc(id), { name: 'Article ' + i, qty: i % 9, minQty: 1, category: CATS[i % CATS.length], location: LOCS[(i * 3) % LOCS.length], lastCheckAt: TS.now() }); });
      await b.commit();
    }
    if (poison) await adb.collection('products').doc(ALL[poison]).update({ name: 12345 });
  };
  const wipeTax = async () => {
    for (const col of ['stock_families', 'stock_zones', 'stock_movements']) {
      const ds = (await adb.collection(col).get()).docs;
      for (let k = 0; k < ds.length; k += 400) { const b = adb.batch(); ds.slice(k, k + 400).forEach(d => b.delete(d.ref)); await b.commit(); }
    }
  };
  for (const p of [{ id: 'kevin', name: 'Kevin', role: 'responsable', rank: 'responsable', pin: '1111' }, { id: 'jordan', name: 'Jordan', role: 'technicien', rank: 'utilisateur', pin: '2222' }]) {
    await adb.collection('users').doc(p.id).set({ name: p.name, role: p.role, rank: p.rank, color: null });
    await adb.collection('users_private').doc(p.id).set({ pin: sha(p.pin) });
  }
  await seed(0);
  const qtyAll = async () => { const o = {}; const refs = ALL.map(id => adb.collection('products').doc(id)); for (let k = 0; k < refs.length; k += 500) (await adb.getAll(...refs.slice(k, k + 500))).forEach(s => { o[s.id] = s.data().qty; }); return o; };
  const zoned = async () => { let n = 0; const refs = ALL.map(id => adb.collection('products').doc(id)); for (let k = 0; k < refs.length; k += 500) (await adb.getAll(...refs.slice(k, k + 500))).forEach(s => { if (s.data().zoneId) n++; }); return n; };
  // Cohérence : qty finale = qty initiale + somme des deltas des mouvements.
  const consistent = async (Q0) => {
    const Q = await qtyAll(), d = {};
    (await adb.collection('stock_movements').get()).docs.forEach(m => { const x = m.data(); d[x.productId] = (d[x.productId] || 0) + x.delta; });
    const bad = ALL.filter(id => Number(Q[id]) !== Number(Q0[id]) + (d[id] || 0));
    return { ok: bad.length === 0, bad: bad.slice(0, 5), movs: Object.values(d).length };
  };
  const browser = await chromium.launch();
  const DEBUG_TOKEN = 'e2e-jeton-debogage-enregistre-0001';
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const appToken = (appId) => b64u({ alg: 'RS256', typ: 'JWT', kid: 'e2e' }) + '.' + b64u({ sub: appId, iss: 'https://firebaseappcheck.googleapis.com/98524288307', aud: ['projects/98524288307', 'projects/' + PROJECT], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }) + '.c2ltdWxl';
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  const newDevice = async (vp) => {
    const ctx = await browser.newContext({ viewport: vp || { width: 412, height: 915 }, hasTouch: true, isMobile: true, serviceWorkers: 'block' });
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
    await page.waitForFunction(() => typeof auth !== 'undefined' && auth.currentUser && window.MX && MX.state && (MX.state.users || []).length >= 2, null, { timeout: 30000 });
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
  const device = async (id, pin, vp) => {
    const d = await newDevice(vp);
    await boot(d.page);
    d.user = await pinLogin(d.page, id, pin);
    await ev(d.page, () => { MX.showPage('orders'); MX.Pages.Orders._goTab('articles'); });
    await d.page.waitForFunction((n) => (MX.state.products || []).length >= n, ALL.length, { timeout: 20000 });
    return d;
  };
  const waitFor = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 20000)) { if (await fn()) return true; await new Promise(r => setTimeout(r, 80)); } return false; };
  const count = async (col) => (await adb.collection(col).get()).size;
  const noHScroll = (page) => ev(page, () => document.documentElement.scrollWidth <= window.innerWidth + 1);


  const setLatency = async (d, ms) => {
    if (!d.cdp) { d.cdp = await d.ctx.newCDPSession(d.page); await d.cdp.send('Network.enable'); }
    await d.cdp.send('Network.emulateNetworkConditions', { offline: false, latency: ms, downloadThroughput: -1, uploadThroughput: -1 });
  };
  // Lance l'assistant (mêmes fonctions que l'interface : analyse →
  // choix par défaut → plan → application) ; renvoie durée et résultat.
  const runMigration = (page) => ev(page, async () => {
    const T = MX.StockTaxonomy, st = MX.state;
    const an = T.analyze(st.products, st.stockFamilies || [], st.stockZones || []);
    const plan = T.buildPlan(an, T.defaultChoices(an), st.stockFamilies || [], st.stockZones || [], st.products);
    const t0 = performance.now(), prog = [];
    const r = await MX.DB.applyStockTaxonomyPlan(plan, (d, t) => prog.push([d, Math.round(performance.now() - t0)]));
    return { ms: Math.round(performance.now() - t0), updates: plan.updates.length, updated: r.updated, skipped: r.skipped, failed: r.failed, rejected: (r.rejected || []).map(x => x.id + ':' + x.name), error: r.error ? String(r.error.code || r.error.message) : null, prog };
  });
  const runMove = (page, ids, zoneId, name) => ev(page, async (a) => {
    const ups = a.ids.map(id => ({ id, set: { zoneId: a.zoneId, location: a.name } }));
    const t0 = performance.now();
    const r = await MX.DB.moveProductsTax(ups);
    return { ms: Math.round(performance.now() - t0), updated: r.updated, failed: r.failed, error: r.error ? String(r.error.code || r.error.message) : null };
  }, { ids, zoneId, name });
  const report = {};

  const K = await device('kevin', '1111');
  ok('0.1 Connexion responsable, ' + N + ' articles chargés', K.user === 'kevin');
  const tLoad = await ev(K.page, () => { const t0 = performance.now(); MX.Pages.Orders.render(); return Math.round(performance.now() - t0); });
  report.renderMs = tLoad;
  ok('0.2 Rendu de la liste Stock (' + N + ' articles) : ' + tLoad + ' ms', tLoad < 3000, tLoad);

  // ── S1 : migration sans latence ──
  console.log('\n--- S1. Migration de ' + N + ' articles, réseau local (sans latence) ---');
  let Q0 = await qtyAll();
  let r1 = await runMigration(K.page);
  report.S1 = r1;
  console.log('    S1', JSON.stringify({ ms: r1.ms, updated: r1.updated, failed: r1.failed, error: r1.error }));
  ok('S1.1 Migration complète', r1.error === null && r1.updated === N && (await zoned()) === N, r1);
  ok('S1.2 Quantités intactes', (await consistent(Q0)).ok);

  // ── S2 : migration avec latence mobile simulée ──
  console.log('\n--- S2. Migration de ' + N + ' articles, latence ' + LAT + ' ms par requête (mobile) ---');
  await wipeTax(); await seed(0); await K.page.waitForTimeout(1500);
  await ev(K.page, () => new Promise(r => { const t = setInterval(() => { if (!(MX.state.products || []).some(p => p.zoneId) && !(MX.state.stockZones || []).length) { clearInterval(t); r(); } }, 100); }));
  await setLatency(K, LAT);
  Q0 = await qtyAll();
  const r2 = await runMigration(K.page);
  report.S2 = r2;
  const per = r2.prog.length > 2 ? Math.round((r2.prog[r2.prog.length - 1][1] - r2.prog[1][1]) / (r2.prog.length - 2)) : null;
  report.S2.msPerChunk = per;
  console.log('    S2', JSON.stringify({ ms: r2.ms, msPerChunk: per, updated: r2.updated, failed: r2.failed, error: r2.error }));
  ok('S2.1 Migration complète avec latence', r2.error === null && r2.updated === N, r2.error);
  // Lectures en parallèle dans chaque lot (revue I5) au lieu de 150
  // lectures en série (≥ 150 × latence). L'émulateur sert en HTTP/1.1
  // (6 connexions par hôte) : ~25 allers-retours restent par lot ici.
  const serial = LAT * 150;
  ok('S2.3 Lot de 150 au moins 2,5× plus rapide que la lecture en série (' + serial + ' ms) : mesuré ' + per + ' ms', per !== null && per < serial / 2.5, per);
  ok('S2.2 Quantités intactes', (await consistent(Q0)).ok);
  await setLatency(K, 0);

  // ── S3 : déplacement groupé + sorties de stock simultanées ──
  console.log('\n--- S3. Déplacement de 600 articles (latence ' + LAT + ' ms) + sorties simultanées sur le lot en cours ---');
  const J = await device('jordan', '2222');
  ok('S3.0 Connexion technicien (2e appareil)', J.user === 'jordan');
  await ev(K.page, () => MX.DB.createStockRef('zone', 'zone-s3', { name: 'Zone S3', order: 900, active: true }));
  await setLatency(K, LAT);
  Q0 = await qtyAll();
  const movIds = ALL.slice(0, 600);
  const movP = runMove(K.page, movIds, 'zone-s3', 'Zone S3');
  let exits = 0, exitErr = 0, stop = false;
  const tech = (async () => {
    let i = 0;
    while (!stop) {
      const id = movIds[(i * 37) % 600]; i++;
      const r = await ev(J.page, (pid) => MX.DB.applyStockMovement(pid, 'ajout', 1, 'charge').then(() => 'ok', e => String(e.code || e.message)), id);
      if (r === 'ok') exits++; else exitErr++;
      await new Promise(res => setTimeout(res, 1500));
    }
  })();
  const r3 = await movP; stop = true; await tech;
  report.S3 = Object.assign({ techOk: exits, techErr: exitErr }, r3);
  console.log('    S3', JSON.stringify(report.S3));
  ok('S3.1 Mouvements du technicien tous enregistrés pendant le déplacement', exitErr === 0, exitErr);
  const c3 = await consistent(Q0);
  ok('S3.2 Quantités = initiales + mouvements (aucune perte, aucun écrasement)', c3.ok, c3);
  report.S3.complete = r3.error === null && r3.updated === 600;
  ok('S3.3 (mesure) Déplacement complet malgré les écritures concurrentes : ' + (report.S3.complete ? 'oui' : 'NON (' + r3.error + ', ' + r3.failed + ' restants)'), true);
  await setLatency(K, 0);

  // ── S4 : un ancien article refusé par les règles ──
  console.log('\n--- S4. Ancien article invalide (nom non texte) au milieu des 2000 ---');
  await wipeTax(); await seed(5); await K.page.waitForTimeout(1500);
  await ev(K.page, () => new Promise(r => { const t = setInterval(() => { if (!(MX.state.products || []).some(p => p.zoneId)) { clearInterval(t); r(); } }, 100); }));
  Q0 = await qtyAll();
  const r4 = await runMigration(K.page);
  const z4 = await zoned();
  report.S4 = Object.assign({ zoned: z4 }, r4); delete report.S4.prog;
  console.log('    S4', JSON.stringify(report.S4));
  ok('S4.1 Quantités intactes', (await consistent(Q0)).ok);
  ok('S4.2 Article invalide isolé et signalé par son nom ; tous les autres classés', r4.error === null && r4.updated === N - 1 && z4 === N - 1 && r4.rejected.length === 1 && r4.rejected[0] === ALL[5] + ':12345', report.S4);
  const r4b = await runMigration(K.page);
  report.S4.retry = { updated: r4b.updated, rejected: r4b.rejected, error: r4b.error, zoned: await zoned() };
  console.log('    S4 reprise', JSON.stringify(report.S4.retry));
  ok('S4.3 Reprise : seul l\'article invalide reste, de nouveau signalé, rien d\'autre réécrit', r4b.updated === 0 && r4b.rejected.length === 1 && report.S4.retry.zoned === N - 1, report.S4.retry);

  console.log('\nRAPPORT ' + JSON.stringify(Object.assign({}, report, { S1: Object.assign({}, report.S1, { prog: undefined }), S2: Object.assign({}, report.S2, { prog: undefined }) })));
  await browser.close(); server.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
