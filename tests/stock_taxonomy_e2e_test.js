// Test de bout en bout — STOCK FAMILLES ET ZONES V1 : la VRAIE application
// (index.html, vrai SDK Firebase) contre les ÉMULATEURS Functions
// (verifyPin, commitStockCheck), Auth et Firestore (vraies firestore.rules).
// Données de TEST uniquement (projet demo-*), jamais la production.
//
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/stock_taxonomy_e2e_test.js"
//
// Couvre : technicien sans accès (interface ET serveur) ; assistant de
// migration — analyse, aperçu SANS écriture, validation, résultat exact
// (variantes fusionnées, anciens libellés conservés), quantités, mouvements,
// commandes et inventaires intacts, articles accessibles pendant la
// migration, relance sans effet ; gestion des familles (création,
// renommage recopié sur les articles, archivage bloqué tant qu'utilisée) ;
// déplacement groupé par la sélection (et de 160 articles en plusieurs
// lots) ; filtres zone / famille, regroupement ; création d'article avec
// zone ; inventaire par zone (zoneId), y compris après renommage de la
// zone ; ancien QR code ; affichage 375 px compact ; aucune erreur JS.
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
const PORT = 8821;
const BASE = 'http://127.0.0.1:' + PORT;
const PROJECT = 'demo-maintix-pin';
const FUNCTIONS_DIR = path.join(ROOT, 'functions');
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (480s)'); process.exit(1); }, 480000);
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
  // ── Données de test : anciens articles (texte libre), historique ──
  const LEG = [
    { id: 'L1', name: 'Ampoule E27', qty: '2', minQty: 2, maxQty: 10, category: 'Éclairage', location: 'Armoire A3', legacyField: 'x' },
    { id: 'L2', name: 'Câble 2,5', qty: 5, minQty: 1, category: 'Electrique', location: 'armoire a3 ' },
    { id: 'L3', name: 'Joint fibre', qty: 3, minQty: 1, category: 'Plomberie', location: 'Réserve' },
    { id: 'L4', name: 'Gants nitrile', qty: 10, minQty: 2, category: '', location: '' },
    { id: 'L5', name: 'Graisse', qty: 1, minQty: 1, category: 'Lubrifiants', location: 'Atelier' },
  ];
  for (const p of LEG) { const d = Object.assign({ lastCheckAt: TS.now() }, p); delete d.id; await adb.collection('products').doc(p.id).set(d); }
  const BULK = Array.from({ length: 160 }, (_, i) => 'B' + String(i).padStart(3, '0'));
  for (let k = 0; k < BULK.length; k += 400) {
    const b = adb.batch();
    BULK.slice(k, k + 400).forEach((id, i) => b.set(adb.collection('products').doc(id), { name: 'Filtre ' + (k + i), qty: (k + i) % 7, minQty: 1, category: 'Consommables', location: 'Local CTA', lastCheckAt: TS.now() }));
    await b.commit();
  }
  await adb.collection('stock_movements').doc('hist1').set({ productId: 'L1', productName: 'Ampoule E27', location: 'Armoire A3', type: 'ajout', qtyBefore: 1, qtyAfter: 2, delta: 1, reason: 'Réception', byName: 'Kevin', byUserId: 'kevin', at: TS.now() });
  await adb.collection('orders').doc('o1').set({ number: 'CMD-001', user: 'Kevin', supplier: 'Elec+', status: 'ordered', createdAt: TS.now(), items: [{ id: 'L1', name: 'Ampoule E27', location: 'Armoire A3', need: 5 }] });
  await adb.collection('stock_checks').doc('ck-old').set({ status: 'done', location: 'Armoire A3', userId: 'jordan', userName: 'Jordan', createdAt: TS.now(), updatedAt: TS.now(), checkedProducts: 2, productsToOrder: 0 });
  const ALL = LEG.map(p => p.id).concat(BULK);
  const snapAll = async (col) => (await adb.collection(col).get()).docs.map(d => [d.id, JSON.stringify(d.data())]).sort().join('\n');
  const qtyAll = async () => { const o = {}; (await adb.getAll(...ALL.map(id => adb.collection('products').doc(id)))).forEach(s => { o[s.id] = s.data().qty; }); return o; };
  const prod = async (id) => (await adb.collection('products').doc(id).get()).data();
  const Q0 = await qtyAll();
  const MOV0 = await snapAll('stock_movements'), ORD0 = await snapAll('orders'), CHK0 = await snapAll('stock_checks');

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

  // ════════ 1. Technicien : aucun accès (interface et serveur) ════════
  console.log('\n--- 1. Technicien : interface sans gestion, écritures refusées par le serveur ---');
  const J = await device('jordan', '2222');
  ok('1.0 Connexion PIN réelle (technicien Jordan)', J.user === 'jordan', J.user);
  ok('1.1 Ni bouton « Familles et zones », ni bandeau d\'assistant, ni « Sélectionner »', await ev(J.page, () => !document.querySelector('.stx-hdr-btn') && !document.querySelector('.stx-banner') && !Array.from(document.querySelectorAll('.stk2-chip')).some(b => /Sélectionner/.test(b.textContent))));
  ok('1.2 Articles anciens visibles (zone = ancien emplacement) avant toute migration', await ev(J.page, () => document.querySelectorAll('.stk2-row').length === MX.state.products.length && /Armoire A3/.test(document.querySelector('.stk2-row[data-pid="L1"]').textContent)));
  const tFam = await ev(J.page, () => MX.DB.createStockRef('family', 'fam-pirate', { name: 'Pirate', order: 1, active: true }).then(() => 'ok', e => e.code || e.message));
  ok('1.3 Création de famille par un technicien : refusée par le serveur', /permission/.test(String(tFam)) && (await count('stock_families')) === 0, tFam);
  const tMove = await ev(J.page, () => MX.DB.moveProductsTax([{ id: 'L1', set: { zoneId: 'zone-x', location: 'X' } }]).then(r => r.error ? (r.error.code || r.error.message) : 'ok'));
  ok('1.4 Déplacement par un technicien : refusé par le serveur, rien écrit', /permission/.test(String(tMove)) && !(await prod('L1')).zoneId, tMove);
  ok('1.5 Ouvrir la gestion directement : refusé (interface)', await ev(J.page, () => { MX.Pages.StockTax.open(); return !/Familles et zones/.test(document.getElementById('m-title').textContent || ''); }));

  // ════════ 2. Assistant de migration (responsable) ════════
  console.log('\n--- 2. Assistant de migration : analyse, aperçu sans écriture, validation ---');
  const K = await device('kevin', '1111');
  ok('2.0 Connexion PIN réelle (responsable Kevin)', K.user === 'kevin', K.user);
  ok('2.1 Bandeau : ' + ALL.length + ' articles à classer', await ev(K.page, (n) => { const b = document.querySelector('.stx-banner'); return !!b && b.textContent.indexOf(String(n)) >= 0; }, ALL.length));
  await ev(K.page, () => MX.Pages.StockTax.migrate());
  const an = await ev(K.page, () => ({
    rows: document.querySelectorAll('.stx-map').length,
    txt: document.getElementById('m-body').innerText,
  }));
  ok('2.2 Analyse : variantes « Armoire A3 / armoire a3 » regroupées, sans catégorie et sans emplacement listés', /Armoire A3/.test(an.txt) && /armoire a3/.test(an.txt) && /sans emplacement/.test(an.txt) && /sans catégorie/.test(an.txt), an.txt.slice(0, 400));
  ok('2.3 Rien n\'est encore enregistré', (await count('stock_families')) === 0 && (await count('stock_zones')) === 0);
  await ev(K.page, () => MX.Pages.StockTax._migPreview());
  // Validation possible seulement après la vérification SERVEUR des
  // inventaires en cours (revue I1).
  ok('2.4a Aperçu : inventaires en cours vérifiés sur le serveur avant validation', await waitFor(() => ev(K.page, () => /Aucun inventaire en cours concerné/.test(document.getElementById('m-body').innerText))));
  const pv = await ev(K.page, () => ({ txt: document.getElementById('m-body').innerText, rows: document.querySelectorAll('.stx-table .stx-tr').length, okBtn: !!document.getElementById('stx-mig-ok') && !document.getElementById('stx-mig-ok').disabled }));
  ok('2.4 Aperçu : familles et zones à créer, articles modifiés, bouton de validation actif', /Électricité/.test(pv.txt) && /Local CTA/.test(pv.txt) && /165/.test(pv.txt) && pv.rows > 100 && pv.okBtn, { rows: pv.rows, txt: pv.txt.slice(0, 300) });
  ok('2.5 Aperçu affiché : toujours AUCUNE écriture', (await count('stock_families')) === 0 && (await count('stock_zones')) === 0 && !(await prod('L1')).zoneId);
  await ev(K.page, () => MX.Pages.StockTax._migApply());
  // Pendant la migration : la liste reste utilisable (articles accessibles).
  const during = await ev(J.page, () => document.querySelectorAll('.stk2-row').length);
  ok('2.6 Pendant la migration : tous les articles restent visibles (autre appareil)', during === ALL.length, during);
  ok('2.7 Migration terminée (vrai serveur, lots de 150)', await waitFor(async () => { const t = await ev(K.page, () => document.getElementById('m-body').innerText); return /Migration terminée/.test(t); }, 60000));
  const fams = (await adb.collection('stock_families').get()).docs.map(d => d.id).sort();
  const zones = (await adb.collection('stock_zones').get()).docs.map(d => d.id).sort();
  ok('2.8 Les 9 familles de départ créées', ['fam-autre', 'fam-chauffage', 'fam-climatisation-ventilation', 'fam-consommables', 'fam-electricite', 'fam-epi', 'fam-outillage', 'fam-plomberie', 'fam-quincaillerie'].every(f => fams.includes(f)) && fams.length === 9, fams);
  ok('2.9 Zones : À définir, Armoire A3, Atelier, Local CTA, Réserve', JSON.stringify(zones) === JSON.stringify(['zone-a-definir', 'zone-armoire-a3', 'zone-atelier', 'zone-local-cta', 'zone-reserve']), zones);
  const l1 = await prod('L1'), l2 = await prod('L2'), l4 = await prod('L4'), l5 = await prod('L5');
  ok('2.10 Ancien article classé : famille Électricité, zone Armoire A3, ancienne catégorie conservée, champ historique intact',
    l1.familyId === 'fam-electricite' && l1.category === 'Électricité' && l1.legacyCategory === 'Éclairage' && l1.zoneId === 'zone-armoire-a3' && l1.location === 'Armoire A3' && l1.legacyField === 'x', l1);
  ok('2.11 Variante d\'écriture réunie dans la même zone, ancien libellé conservé TEL QUEL (espace final compris)', l2.zoneId === 'zone-armoire-a3' && l2.legacyLocation === 'armoire a3 ' && l1.legacyLocation === 'Armoire A3', [l1.legacyLocation, l2.legacyLocation]);
  ok('2.12 Sans emplacement → « À définir » ; sans catégorie → « Non classé »', l4.zoneId === 'zone-a-definir' && !l4.familyId, l4);
  ok('2.13 Lubrifiants → Consommables (proposition)', l5.familyId === 'fam-consommables', l5);
  ok('2.14 Tous les articles ont une zone', (await adb.getAll(...ALL.map(id => adb.collection('products').doc(id)))).every(s => !!s.data().zoneId));
  ok('2.15 Quantités STRICTEMENT identiques (y compris « 2 » texte)', JSON.stringify(await qtyAll()) === JSON.stringify(Q0));
  ok('2.16 Mouvements, commandes et inventaires passés : identiques (aucune écriture)', (await snapAll('stock_movements')) === MOV0 && (await snapAll('orders')) === ORD0 && (await snapAll('stock_checks')) === CHK0);
  await K.page.waitForTimeout(800);
  ok('2.17 Bandeau d\'assistant disparu', await ev(K.page, () => { MX.closeModal(); MX.Pages.Orders.render(); return !document.querySelector('.stx-banner'); }));
  await ev(K.page, () => { MX.Pages.StockTax.migrate(); MX.Pages.StockTax._migPreview(); });
  ok('2.18 Relance : « Rien à faire », validation impossible', await ev(K.page, () => /Rien à faire/.test(document.getElementById('m-sub').textContent) && document.getElementById('stx-mig-ok').disabled));
  await ev(K.page, () => MX.closeModal());

  // ════════ 3. Gestion des familles ════════
  console.log('\n--- 3. Familles : création, renommage recopié, archivage protégé ---');
  await ev(K.page, () => { MX.Pages.StockTax.editRef('family', null); document.getElementById('stx-name').value = 'Serrurerie'; MX.Pages.StockTax._pick('color', '#EC4899'); MX.Pages.StockTax._pick('icon', 'wrench'); MX.Pages.StockTax.saveRef(); });
  ok('3.1 Nouvelle famille « Serrurerie » (couleur, icône)', await waitFor(async () => { const s = await adb.collection('stock_families').doc('fam-serrurerie').get(); return s.exists && s.data().color === '#EC4899' && s.data().icon === 'wrench' && s.data().active === true; }));
  await ev(K.page, () => { MX.Pages.StockTax.editRef('family', null); document.getElementById('stx-name').value = 'électricité'; MX.Pages.StockTax.saveRef(); });
  ok('3.2 Doublon « électricité » refusé avec message', await ev(K.page, () => /existe déjà/.test(document.getElementById('stx-err').textContent)));
  await ev(K.page, () => { MX.Pages.StockTax.editRef('family', 'fam-plomberie'); document.getElementById('stx-name').value = 'Plomberie / Sanitaire'; MX.Pages.StockTax.saveRef(); });
  ok('3.3 Renommage : nom recopié sur les articles de la famille', await waitFor(async () => (await prod('L3')).category === 'Plomberie / Sanitaire' && (await adb.collection('stock_families').doc('fam-plomberie').get()).data().name === 'Plomberie / Sanitaire'));
  ok('3.4 Renommage : quantité inchangée', (await prod('L3')).qty === 3);
  await ev(K.page, () => MX.Pages.StockTax.archive('family', 'fam-plomberie', true));
  ok('3.5 Archivage d\'une famille utilisée : bloqué, déplacement proposé', await ev(K.page, () => /Déplacez/.test(document.getElementById('m-body').innerText)) && (await adb.collection('stock_families').doc('fam-plomberie').get()).data().active === true);
  await ev(K.page, () => MX.Pages.StockTax.archive('family', 'fam-epi', true));
  ok('3.6 Archivage d\'une famille vide : effectué (jamais supprimée)', await waitFor(async () => { const s = await adb.collection('stock_families').doc('fam-epi').get(); return s.exists && s.data().active === false; }));
  await ev(K.page, () => MX.Pages.StockTax.archive('zone', 'zone-a-definir', true));
  ok('3.7 Zone « À définir » : archivage impossible', (await adb.collection('stock_zones').doc('zone-a-definir').get()).data().active === true);

  // ════════ 4. Déplacement groupé ════════
  console.log('\n--- 4. Déplacement groupé (sélection) ---');
  await ev(K.page, () => { MX.closeModal(); MX.Pages.Orders._goTab('articles'); MX.Pages.Orders._setArtLoc('zone-local-cta'); });
  ok('4.1 Filtre zone « Local CTA » : 160 articles', await ev(K.page, () => document.querySelectorAll('.stk2-row').length === 160));
  await ev(K.page, () => { MX.Pages.Orders._toggleSelMode(); ['B000', 'B001', 'B002'].forEach(id => MX.Pages.Orders._toggleArtSel(id)); });
  ok('4.2 Mode sélection : 3 sélectionnés, barre d\'action, contrôles + / − masqués', await ev(K.page, () => /3/.test(document.querySelector('.stx-selbar-n').textContent) && document.querySelectorAll('.stx-row-sel').length === 3 && !document.querySelector('.stk2-row [data-act="ajout"]')));
  await ev(K.page, () => MX.Pages.Orders._selMove());
  await ev(K.page, () => { MX.Pages.StockTax._mvSet('zoneId', 'zone-reserve'); MX.Pages.StockTax._mvSet('familyId', 'fam-outillage'); });
  ok('4.3 Aperçu du déplacement : 3 articles modifiés', await ev(K.page, () => /3/.test(document.getElementById('stx-mv-prev').textContent) && !document.getElementById('stx-mv-ok').disabled));
  await ev(K.page, () => MX.Pages.StockTax._mvConfirm());
  ok('4.4 Déplacés : zone Réserve + famille Outillage, quantités intactes', await waitFor(async () => {
    const ps = await Promise.all(['B000', 'B001', 'B002'].map(prod));
    return ps.every(p => p.zoneId === 'zone-reserve' && p.location === 'Réserve' && p.familyId === 'fam-outillage' && p.category === 'Outillage') && ps.map(p => p.qty).join() === [Q0.B000, Q0.B001, Q0.B002].join();
  }));
  ok('4.5 Sélection terminée après déplacement', await waitFor(async () => ev(K.page, () => !document.querySelector('.stx-selbar'))));
  const r160 = await ev(K.page, () => {
    const ids = MX.state.products.filter(p => p.zoneId === 'zone-local-cta').map(p => p.id);
    return new Promise((res) => { MX.Pages.StockTax.bulkMove(ids, () => res(ids.length)); MX.Pages.StockTax._mvSet('zoneId', 'zone-atelier'); MX.Pages.StockTax._mvConfirm(); });
  });
  ok('4.6 Déplacement de ' + r160 + ' articles (plusieurs lots) : tous dans « Atelier »', r160 === 157 && await waitFor(async () => (await adb.collection('products').where('zoneId', '==', 'zone-atelier').get()).size === 158, 30000), r160);
  ok('4.7 Quantités toujours identiques après les déplacements', JSON.stringify(await qtyAll()) === JSON.stringify(Q0));

  // ════════ 5. Filtres, regroupement, fiche article ════════
  console.log('\n--- 5. Filtres, regroupement par famille, création d\'article ---');
  await K.page.waitForTimeout(500);
  await ev(K.page, () => { MX.closeModal(); MX.Pages.Orders._setArtLoc(''); MX.Pages.Orders._setArtFam('fam-electricite'); });
  ok('5.1 Filtre famille « Électricité » : Ampoule + Câble', await ev(K.page, () => Array.from(document.querySelectorAll('.stk2-row')).map(r => r.dataset.pid).sort().join() === 'L1,L2'));
  await ev(K.page, () => { MX.Pages.Orders._setArtFam(''); MX.Pages.Orders._toggleGroup(); });
  ok('5.2 Regroupement par famille : en-têtes dans l\'ordre, « Non classé » en dernier', await ev(K.page, () => { const g = Array.from(document.querySelectorAll('.stx-grp')).map(e => e.dataset.fam); return g.length >= 4 && g[g.length - 1] === '__none__' && g.indexOf('fam-electricite') < g.indexOf('fam-plomberie'); }));
  await ev(K.page, () => MX.Pages.Orders._toggleGroup());
  await ev(K.page, () => { MX.Pages.Orders._openProdModal(null); });
  ok('5.3 Fiche : liste Zone (défaut « À définir ») et liste Famille (défaut « Non classé »)', await ev(K.page, () => document.getElementById('prod-zone').value === 'zone-a-definir' && document.getElementById('prod-fam').value === '' && !document.getElementById('prod-loc') && !document.getElementById('prod-cat')));
  await ev(K.page, () => { document.getElementById('prod-name').value = 'Cylindre européen'; document.getElementById('prod-qty').value = '2'; document.getElementById('prod-zone').value = 'zone-reserve'; document.getElementById('prod-fam').value = 'fam-serrurerie'; MX.Pages.Orders._saveProd(null); });
  ok('5.4 Création (règles réelles) : zone + famille + mouvement initial avec zoneId', await waitFor(async () => {
    const s = (await adb.collection('products').where('name', '==', 'Cylindre européen').get()).docs[0];
    if (!s) return false;
    const p = s.data(), m = (await adb.collection('stock_movements').where('productId', '==', s.id).get()).docs.map(d => d.data());
    return p.zoneId === 'zone-reserve' && p.location === 'Réserve' && p.familyId === 'fam-serrurerie' && p.category === 'Serrurerie' && p.qty === 2 && m.length === 1 && m[0].zoneId === 'zone-reserve';
  }));
  await ev(K.page, () => { MX.Pages.Orders._openProdModal(null); document.getElementById('prod-name').value = 'Sans zone choisie'; MX.Pages.Orders._saveProd(null); });
  ok('5.5 Création sans choix : zone « À définir » posée automatiquement', await waitFor(async () => { const s = (await adb.collection('products').where('name', '==', 'Sans zone choisie').get()).docs[0]; return !!s && s.data().zoneId === 'zone-a-definir'; }));

  // ════════ 6. Inventaire par zone ════════
  console.log('\n--- 6. Inventaire par zone (zoneId), renommage pendant l\'inventaire ---');
  await J.page.waitForTimeout(500);
  await ev(J.page, () => { MX.showPage('orders'); MX.Pages.Orders._goTab('inventaire'); });
  ok('6.1 Cartes d\'inventaire = zones du référentiel', await ev(J.page, () => ['zone-reserve', 'zone-atelier', 'zone-armoire-a3', 'zone-a-definir'].every(k => !!document.querySelector('.stk2-zone[data-zone-key="' + k + '"]'))));
  await ev(J.page, () => document.querySelector('.stk2-zone[data-zone-key="zone-reserve"]').click());
  await J.page.waitForFunction(() => document.querySelectorAll('.stk-check-input').length > 0, null, { timeout: 15000 });
  const ck = (await adb.collection('stock_checks').where('status', '==', 'in_progress').get()).docs.map(d => Object.assign({ id: d.id }, d.data()))[0];
  ok('6.2 État des lieux créé avec zoneId (règles réelles)', ck && ck.zoneId === 'zone-reserve' && ck.location === 'Réserve', ck);
  const nIn = await ev(J.page, () => document.querySelectorAll('.stk-check-input').length);
  ok('6.3 Articles de la zone uniquement (Joint, 3 déplacés, Cylindre) = 5', nIn === 5, nIn);
  // Le responsable renomme la zone PENDANT l'inventaire.
  await ev(K.page, () => { MX.Pages.StockTax.editRef('zone', 'zone-reserve'); document.getElementById('stx-name').value = 'Réserve centrale'; MX.Pages.StockTax.saveRef(); });
  ok('6.4 Zone renommée, libellés des articles mis à jour', await waitFor(async () => (await prod('L3')).location === 'Réserve centrale'));
  await ev(J.page, () => document.querySelectorAll('.stk-check-input').forEach(inp => { inp.value = '4'; inp.dispatchEvent(new Event('input', { bubbles: true })); }));
  await J.page.waitForTimeout(900);
  await ev(J.page, () => MX.Pages.Orders._validateCheck());
  ok('6.5 Validation par la fonction serveur malgré le renommage (périmètre par zoneId)', await waitFor(async () => (await adb.collection('stock_checks').doc(ck.id).get()).data().status === 'done', 30000));
  const invMov = (await adb.collection('stock_movements').where('checkId', '==', ck.id).get()).docs.map(d => d.data());
  ok('6.6 Mouvements « inventaire » avec zoneId, quantités = 4', invMov.length >= 1 && invMov.every(m => m.type === 'inventaire' && m.zoneId === 'zone-reserve' && m.qtyAfter === 4) && (await prod('L3')).qty === 4, invMov.length);
  await ev(J.page, () => MX.Pages.Orders._onScanResult('MX-ZONE:Armoire A3'));
  await J.page.waitForFunction(() => document.querySelectorAll('.stk-check-input').length > 0, null, { timeout: 15000 });
  // L'état des lieux est écrit de façon asynchrone : attendre le document.
  await waitFor(async () => (await adb.collection('stock_checks').where('status', '==', 'in_progress').get()).size > 0, 15000);
  const ck2 = (await adb.collection('stock_checks').where('status', '==', 'in_progress').get()).docs.map(d => d.data())[0];
  ok('6.7 Ancienne étiquette QR « MX-ZONE:<nom> » : zone reconnue (zoneId)', ck2 && ck2.zoneId === 'zone-armoire-a3', ck2);

  // ════════ 6.8 Audit final I-A : renommage partiellement refusé (vraies règles) ════════
  // Un ancien article invalide (nom numérique : refusé par firestore.rules)
  // dans la zone renommée : le renommage est recopié sur les autres, l'article
  // refusé garde son libellé et est CITÉ ; jamais « Modifications enregistrées ✓ ».
  console.log('\n--- 6.8 Renommage partiellement refusé ---');
  await adb.collection('products').doc('RN-OK').set({ name: 'Pince', qty: 1, minQty: 0, zoneId: 'zone-atelier', location: 'Atelier' });
  await adb.collection('products').doc('RN-BAD').set({ name: 12345, qty: 1, minQty: 0, zoneId: 'zone-atelier', location: 'Atelier' });
  await waitFor(() => ev(K.page, () => (MX.state.products || []).some(p => p.id === 'RN-BAD')), 15000);
  await ev(K.page, () => { window.__t = []; const o = MX.toast; MX.toast = function (m) { window.__t.push(String(m)); return o.apply(this, arguments); }; });
  await ev(K.page, () => { MX.closeModal(); MX.Pages.StockTax.editRef('zone', 'zone-atelier'); document.getElementById('stx-name').value = 'Atelier Sud'; MX.Pages.StockTax.saveRef(); });
  await waitFor(() => ev(K.page, () => /Renommage incomplet|enregistrées ✓/.test(((document.getElementById('m-title') || {}).textContent || '') + (window.__t || []).join('|'))), 30000);
  const rnB = await ev(K.page, () => ({ title: (document.getElementById('m-title') || {}).textContent || '', body: (document.getElementById('m-body') || {}).innerText || '', toasts: window.__t }));
  const zAt = (await adb.collection('stock_zones').doc('zone-atelier').get()).data();
  ok('6.8 Renommage partiellement refusé : rapport « Renommage incomplet » citant l\'article refusé, aucun « ✓ »',
    /Renommage incomplet/.test(rnB.title) && /refusé par le serveur \(fiche à corriger\) : 12345\./.test(rnB.body) && !/RN-BAD/.test(rnB.body) && /1 article refusé/.test(rnB.body) && !rnB.toasts.some(x => /✓/.test(x)), rnB);
  ok('6.9 Nouveau nom et articles valides conservés ; article refusé intact (ancien libellé, quantité)',
    zAt.name === 'Atelier Sud' && (await prod('RN-OK')).location === 'Atelier Sud' && (await prod('RN-BAD')).location === 'Atelier' && (await prod('RN-BAD')).qty === 1, [zAt.name, (await prod('RN-OK')).location, (await prod('RN-BAD')).location]);
  await ev(K.page, () => MX.closeModal());
  await adb.collection('products').doc('RN-BAD').delete();   // donnée de test invalide (émulateur)

  // ════════ 6.10 m2 : familles / zones lisibles par une session de l'application ════════
  // Lecture réservée à isAppUser() : refusée en session anonyme (avant le
  // PIN), puis écouteurs relancés à la connexion (cycle de vie des écouteurs).
  console.log('\n--- 6.10 Lecture réservée aux sessions : relance des écouteurs ---');
  const R = await newDevice();
  const preCons = [];
  R.page.on('console', m => { if (/stock_(families|zones)/.test(m.text())) preCons.push(m.type() + ' ' + m.text().split('\n')[0].slice(0, 90)); });
  await boot(R.page);
  await new Promise(r => setTimeout(r, 1500));
  const pre = await ev(R.page, () => ({ zones: Array.isArray(MX.state.stockZones) ? MX.state.stockZones.length : null, fams: Array.isArray(MX.state.stockFamilies) ? MX.state.stockFamilies.length : null, prods: (MX.state.products || []).length }));
  ok('6.10 Avant la connexion (session anonyme) : familles et zones refusées, articles toujours lus', pre.zones === null && pre.fams === null && pre.prods > 0, pre);
  console.log('    console avant PIN : ' + (preCons.length ? preCons.join(' | ') : '(rien)'));
  R.user = await pinLogin(R.page, 'jordan', '2222');
  const nZ = await count('stock_zones'), nF = await count('stock_families');
  const got = await waitFor(() => ev(R.page, (n) => (MX.state.stockZones || []).length === n[0] && (MX.state.stockFamilies || []).length === n[1], [nZ, nF]), 20000);
  ok('6.11 Après connexion PIN (technicien) : écouteurs relancés, toutes les familles et zones reçues', R.user === 'jordan' && got, await ev(R.page, () => [(MX.state.stockZones || []).length, (MX.state.stockFamilies || []).length]));
  await ev(R.page, () => { MX.showPage('orders'); MX.Pages.Orders._goTab('articles'); });
  await R.page.waitForFunction((n) => (MX.state.products || []).length >= n, ALL.length, { timeout: 20000 });
  ok('6.12 Écran Stock après connexion : familles affichées sur les articles', await ev(R.page, () => document.querySelectorAll('.stk2-row').length > 0 && document.querySelectorAll('.stk2-row-meta .stx-dot').length > 0));
  await ev(R.page, () => MX.Pages.Orders._goTab('inventaire'));
  ok('6.13 Inventaire après connexion : cartes de zone du référentiel', await ev(R.page, () => !!document.querySelector('.stk2-zone[data-zone-key="zone-armoire-a3"]') && !!document.querySelector('.stk2-zone[data-zone-key="zone-reserve"]')));
  await ev(K.page, () => MX.DB.createStockRef('zone', 'zone-m2-live', { name: 'Zone M2', order: 99, active: true }));
  ok('6.14 Mise à jour en direct reçue par le technicien connecté', await waitFor(() => ev(R.page, () => (MX.state.stockZones || []).some(z => z.id === 'zone-m2-live')), 15000));
  ok('6.15 Aucune erreur JavaScript sur cet appareil', R.errs.length === 0, R.errs.slice(0, 3));
  // Confidentialité : auteur des familles / zones = nom d'affichage de la
  // session PIN (responsable Kevin), jamais une adresse e-mail.
  const authors = [];
  for (const c of ['stock_families', 'stock_zones']) (await adb.collection(c).get()).docs.forEach(d => authors.push(c + '/' + d.id + '=' + (d.data().updatedBy || '')));
  ok('6.16 Familles et zones écrites par le responsable : auteur « Kevin », aucune adresse e-mail', authors.length > 10 && authors.every(x => /=Kevin$/.test(x)) && !authors.some(x => /@/.test(x)), authors.filter(x => !/=Kevin$/.test(x)).slice(0, 5));
  await R.ctx.close();

  // ════════ 7. Affichage compact 375 px ════════
  console.log('\n--- 7. Affichage 375 px ---');
  const S = await device('kevin', '1111', { width: 375, height: 740 });
  ok('7.1 Liste Stock : pas de défilement horizontal, lignes compactes', await noHScroll(S.page) && await ev(S.page, () => { const r = document.querySelector('.stk2-row'); return !!r && r.getBoundingClientRect().height <= 72; }));
  await ev(S.page, () => MX.Pages.StockTax.open('zone'));
  ok('7.2 Gestion des zones : pas de défilement horizontal', await noHScroll(S.page));
  await ev(S.page, () => { MX.closeModal(); MX.Pages.StockTax.migrate(); MX.Pages.StockTax._migPreview(); });
  ok('7.3 Assistant (aperçu) : pas de défilement horizontal', await noHScroll(S.page));
  ok('7.4 Cibles tactiles ≥ 36 px (puces, boutons de liste)', await ev(S.page, () => { MX.closeModal(); return Array.from(document.querySelectorAll('.stk2-chip, .stk2-step')).every(b => b.getBoundingClientRect().height >= 36); }));

  ok('8.1 Aucune erreur JavaScript (technicien, responsable, 375 px)', J.errs.length === 0 && K.errs.length === 0 && S.errs.length === 0, J.errs.concat(K.errs, S.errs).slice(0, 3));
  await browser.close();
  server.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
