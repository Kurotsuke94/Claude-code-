// Test de bout en bout — RÉCEPTION DE BON DE COMMANDE (refonte Stock) : la
// VRAIE application (index.html, vrai SDK Firebase) contre les ÉMULATEURS
// Functions (verifyPin), Auth et Firestore (vraies firestore.rules, NON
// modifiées). Aucun simulateur : les refus du serveur sont réels.
//
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/stock_reception_e2e_test.js"
//
// Couvre : réception partielle avec quantités modifiées, suivie ligne par
// ligne ; 2e réception = uniquement les nouvelles quantités ; appareil fermé
// en pleine réception puis reprise depuis un AUTRE appareil / responsable :
// aucun doublon, quantités exactes ; deux reprises SIMULTANÉES : aucun
// doublon ; technicien refusé par le serveur avant toute écriture ; clôture
// administrative sans mouvement ; bon de commande à identifiant fourni et
// nouvel essai sans doublon ; anciens bons intacts ; D4 (constat règles).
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
  // Émulateurs locaux (projet demo-*) remis à zéro — suite indépendante de l'ordre d'exécution.
  await require('./emulator-reset').resetEmulators(PROJECT);
  const adb = admin.firestore();
  await adb.collection('config').doc('week').set({ label: 'S', num: 1 });
  for (const p of [
    { id: 'kevin', name: 'Kevin', role: 'responsable', rank: 'responsable', pin: '1111' },
    { id: 'alban', name: 'Alban', role: 'responsable', rank: 'responsable', pin: '8888' },
    { id: 'jordan', name: 'Jordan', role: 'technicien', rank: 'utilisateur', pin: '2222' },
  ]) {
    await adb.collection('users').doc(p.id).set({ name: p.name, role: p.role, rank: p.rank, color: null });
    await adb.collection('users_private').doc(p.id).set({ pin: sha(p.pin) });
  }
  const TS = admin.firestore.Timestamp;
  const ago = (h) => TS.fromMillis(Date.now() - h * 3600000);
  // Articles : A1 (quantité texte « 2 »), A2, puis R00..R39 (grande réception).
  await adb.collection('products').doc('A1').set({ name: 'Ampoule', qty: '2', minQty: 2, maxQty: 10, location: 'Armoire A', lastCheckAt: TS.now() });
  await adb.collection('products').doc('A2').set({ name: 'Gants', qty: 1, minQty: 3, recQty: 8, location: 'Réserve', lastCheckAt: TS.now() });
  const R = Array.from({ length: 40 }, (_, i) => 'R' + String(i).padStart(2, '0'));
  let b = adb.batch();
  R.forEach((id, i) => b.set(adb.collection('products').doc(id), { name: 'Pièce ' + i, qty: i % 5, minQty: 1, location: 'Zone R', lastCheckAt: TS.now() }));
  await b.commit();
  const C = Array.from({ length: 10 }, (_, i) => 'C' + i);
  b = adb.batch();
  C.forEach((id, i) => b.set(adb.collection('products').doc(id), { name: 'Consommable ' + i, qty: 10 + i, minQty: 1, location: 'Zone C', lastCheckAt: TS.now() }));
  await b.commit();
  const OLD1 = { number: 'CMD-001', user: 'Kevin', supplier: 'Elec+', comment: 'urgent', status: 'ordered', createdAt: ago(5),
    items: [{ id: 'A1', name: 'Ampoule', ref: '', location: 'Armoire A', qty: 2, minQty: 2, recQty: 4, need: 5 }, { id: 'A2', name: 'Gants', need: 4 }] };
  await adb.collection('orders').doc('o1').set(OLD1);
  await adb.collection('orders').doc('o2').set({ number: 'CMD-002', user: 'Kevin', supplier: '', comment: '', status: 'delivering', createdAt: ago(4), items: R.map((id, i) => ({ id, name: 'Pièce ' + i, need: 1 + (i % 3) })) });
  await adb.collection('orders').doc('o3').set({ number: 'CMD-003', user: 'Kevin', supplier: '', comment: '', status: 'ordered', createdAt: ago(3), items: C.map((id, i) => ({ id, name: 'Consommable ' + i, need: 2 })),
    receiving: { n: 1, lines: Object.fromEntries(C.map(id => [id, 2])), by: 'Kevin', byUserId: 'kevin', startedAt: new Date().toISOString() } });
  await adb.collection('orders').doc('o4').set({ number: 'CMD-004', user: 'Kevin', supplier: '', comment: '', status: 'pending', createdAt: ago(2), items: [{ id: 'A1', name: 'Ampoule', need: 3 }] });
  await adb.collection('orders').doc('o5').set({ number: 'CMD-005', user: 'Kevin', supplier: '', comment: '', status: 'pending', createdAt: ago(1), items: [{ id: 'A2', name: 'Gants', need: 6 }] });
  const qtyOf = async (ids) => { const out = {}; (await adb.getAll(...ids.map(id => adb.collection('products').doc(id)))).forEach(s => { out[s.id] = s.data().qty; }); return out; };
  const rcvIds = async (prefix) => (await adb.collection('stock_movements').get()).docs.map(d => d.id).filter(id => id.indexOf(prefix) === 0).sort();
  const order = async (id) => (await adb.collection('orders').doc(id).get()).data();

  const browser = await chromium.launch();
  // App Check en mode débogage + projet de démonstration (même montage que stock_inventory_e2e_test.js).
  const DEBUG_TOKEN = 'e2e-jeton-debogage-enregistre-0001';
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const appToken = (appId) => b64u({ alg: 'RS256', typ: 'JWT', kid: 'e2e' }) + '.' + b64u({ sub: appId, iss: 'https://firebaseappcheck.googleapis.com/98524288307', aud: ['projects/98524288307', 'projects/' + PROJECT], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }) + '.c2ltdWxl';
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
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
    await page.waitForFunction(() => typeof auth !== 'undefined' && auth.currentUser && window.MX && MX.state && (MX.state.users || []).length >= 3, null, { timeout: 30000 });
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
  const device = async (id, pin) => {
    const d = await newDevice();
    await boot(d.page);
    d.user = await pinLogin(d.page, id, pin);
    await ev(d.page, () => { MX.showPage('orders'); MX.Pages.Orders._goTab('commandes'); });
    await d.page.waitForFunction(() => (MX.state.orders || []).length >= 5 && (MX.state.products || []).length >= 52, null, { timeout: 20000 });
    return d;
  };
  const waitFor = async (fn, ms) => { const t0 = Date.now(); while (Date.now() - t0 < (ms || 20000)) { if (await fn()) return true; await new Promise(r => setTimeout(r, 50)); } return false; };

  // ════════ 1. Réception partielle + 2e réception (Kevin, appareil A) ════════
  console.log('\n--- 1. Réception partielle (quantités modifiées) puis 2e réception ---');
  const A = await device('kevin', '1111');
  ok('1.0 Connexion PIN réelle (responsable Kevin)', A.user === 'kevin', A.user);
  const q0 = await qtyOf(['A1', 'A2']);
  await ev(A.page, () => MX.Pages.Orders._openReceive('o1'));
  await ev(A.page, () => { const i = document.querySelector('.stk2-rcv-row[data-pid="A1"] .stk2-rcv-qty'); i.value = '3'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  await ev(A.page, () => { MX.Pages.Orders._rcvConfirm(); MX.Pages.Orders._rcvConfirm(); });
  ok('1.1 Réception n° 1 terminée (vrai serveur)', await waitFor(async () => { const o = await order('o1'); return !!(o.receipts && o.receipts.length === 1 && !o.receiving); }));
  let q1 = await qtyOf(['A1', 'A2']), o1 = await order('o1');
  ok('1.2 Stock : Ampoule « 2 » (texte) + 3 = 5, Gants 1 + 4 = 5', q1.A1 === 5 && q1.A2 === 5, { q0, q1 });
  ok('1.3 Une entrée par ligne, identifiants stables (rcv-o1-1-A1, rcv-o1-1-A2), double appui sans effet', JSON.stringify(await rcvIds('rcv-o1-')) === '["rcv-o1-1-A1","rcv-o1-1-A2"]');
  const m11 = (await adb.collection('stock_movements').doc('rcv-o1-1-A1').get()).data();
  ok('1.4 Entrée tracée : type ajout, 2 → 5, motif « Réception — CMD-001 », auteur Kevin (jeton)', m11.type === 'ajout' && m11.qtyBefore === 2 && m11.qtyAfter === 5 && m11.reason === 'Réception — CMD-001' && m11.byUserId === 'kevin', m11);
  ok('1.5 Suivi ligne par ligne sur le bon (A1 : 3, A2 : 4), statut inchangé', o1.receipts[0].kind === 'physical' && o1.receipts[0].lines.A1 === 3 && o1.receipts[0].lines.A2 === 4 && o1.status === 'ordered', o1.receipts);
  await A.page.waitForTimeout(500);
  await ev(A.page, () => MX.Pages.Orders._openReceive('o1'));
  const def2 = await ev(A.page, () => Array.from(document.querySelectorAll('.stk2-rcv-row')).map(r => r.dataset.pid + '=' + r.querySelector('.stk2-rcv-qty').value));
  ok('1.6 2e réception : seul le reste est proposé (A1 = 2, A2 = 0)', JSON.stringify(def2) === '["A1=2","A2=0"]', def2);
  await ev(A.page, () => MX.Pages.Orders._rcvConfirm());
  ok('1.7 2e réception terminée', await waitFor(async () => { const o = await order('o1'); return !!(o.receipts && o.receipts.length === 2 && !o.receiving); }));
  const q2 = await qtyOf(['A1', 'A2']); o1 = await order('o1');
  ok('1.8 UNIQUEMENT la nouvelle quantité : Ampoule +2 (5 → 7), Gants inchangé (5) ; identifiant rcv-o1-2-A1', q2.A1 === 7 && q2.A2 === 5 && JSON.stringify(await rcvIds('rcv-o1-2-')) === '["rcv-o1-2-A1"]', q2);
  ok('1.9 Bon clôturé « reçu » ; numéro, auteur, fournisseur, commentaire, lignes et date d\'origine intacts', o1.status === 'received' && ['number', 'user', 'supplier', 'comment', 'items'].every(k => JSON.stringify(o1[k]) === JSON.stringify(OLD1[k])) && o1.createdAt.toMillis() === OLD1.createdAt.toMillis(), o1);

  // ════════ 2. Appareil fermé en pleine réception, reprise par un autre responsable ════════
  console.log('\n--- 2. Interruption réelle (appareil fermé) puis reprise sur un AUTRE appareil ---');
  const qR0 = await qtyOf(R);
  await ev(A.page, () => { MX.Pages.Orders._openReceive('o2'); MX.Pages.Orders._rcvConfirm(); });
  const started = await waitFor(async () => (await rcvIds('rcv-o2-1-')).length >= 3, 30000);
  await A.ctx.close();                                                     // coupure brutale
  await new Promise(r => setTimeout(r, 1500));
  const kCut = (await rcvIds('rcv-o2-1-')).length;
  let o2 = await order('o2');
  ok('2.1 Coupure pendant la réception : une partie des lignes passée (' + kCut + ' / 40), réception « en cours » enregistrée', started && kCut >= 3 && kCut < 40 && !!o2.receiving && o2.receiving.n === 1 && !o2.receipts, { kCut, receiving: !!o2.receiving });
  const B = await device('alban', '8888');
  ok('2.2 Autre appareil (Alban) : bon signalé « Réception interrompue » avec « Reprendre la réception »', await ev(B.page, () => { const r = document.querySelector('.ord-hist-row[data-order="o2"]'); return !!r && /Réception interrompue/.test(r.innerText) && !!r.querySelector('.ord-hist-rcv'); }));
  await ev(B.page, () => document.querySelector('.ord-hist-row[data-order="o2"] .ord-hist-rcv').click());
  await B.page.waitForTimeout(200);
  ok('2.3 Reprise : quantités enregistrées au démarrage, non modifiables', await ev(B.page, () => document.querySelectorAll('.stk2-rcv-fixed').length === 40 && !document.querySelector('.stk2-rcv-qty')));
  await ev(B.page, () => MX.Pages.Orders._rcvConfirm());
  ok('2.4 Reprise terminée', await waitFor(async () => { const o = await order('o2'); return !!(o.receipts && o.receipts.length === 1 && !o.receiving); }, 60000));
  const qR1 = await qtyOf(R); o2 = await order('o2');
  const ids2 = await rcvIds('rcv-o2-');
  ok('2.5 AUCUN doublon : exactement 40 entrées rcv-o2-1-*, une par article', ids2.length === 40 && new Set(ids2).size === 40 && ids2.every(id => /^rcv-o2-1-R\d\d$/.test(id)), ids2.length);
  ok('2.6 Quantités exactes : chaque article + sa quantité UNE seule fois', R.every((id, i) => qR1[id] === qR0[id] + 1 + (i % 3)), R.filter((id, i) => qR1[id] !== qR0[id] + 1 + (i % 3)));
  ok('2.7 Suivi ligne par ligne : 40 lignes dans la réception n° 1, aucune ignorée, bon clôturé', Object.keys(o2.receipts[0].lines).length === 40 && o2.receipts[0].skipped.length === 0 && o2.status === 'received');

  // ════════ 3. Deux reprises SIMULTANÉES (deux responsables) ════════
  console.log('\n--- 3. Deux reprises simultanées de la même réception ---');
  const A2 = await device('kevin', '1111');
  const qC0 = await qtyOf(C);
  const both = await Promise.all([
    ev(A2.page, () => MX.DB.receiveOrder('o3', null, true, 'CMD-003').then(r => ({ ok: true, finished: r.finished, already: r.already, retried: r.retried, failed: (r.failed || []).map(x => x.code + ':' + x.message) }), e => ({ ok: false, code: e.code, m: e.message }))),
    ev(B.page, () => MX.DB.receiveOrder('o3', null, true, 'CMD-003').then(r => ({ ok: true, finished: r.finished, already: r.already, retried: r.retried, failed: (r.failed || []).map(x => x.code + ':' + x.message) }), e => ({ ok: false, code: e.code, m: e.message }))),
  ]);
  const qC1 = await qtyOf(C), o3 = await order('o3'), ids3 = await rcvIds('rcv-o3-');
  console.log('   (reprises simultanées : ' + JSON.stringify(both) + ')');
  ok('3.1 Les deux reprises se terminent sans erreur (conflit éventuel rejoué sans doublon, ou « déjà terminée »)', both.every(x => x.ok && x.finished), both);
  ok('3.2 AUCUN doublon : 10 entrées, chaque article +2 une seule fois', ids3.length === 10 && C.every(id => qC1[id] === qC0[id] + 2), { n: ids3.length, qC0, qC1 });
  ok('3.3 Une seule réception enregistrée sur le bon (pas deux)', o3.receipts.length === 1 && !o3.receiving && o3.status === 'received', o3.receipts && o3.receipts.length);

  // ════════ 4. Technicien : refusé par le serveur ════════
  console.log('\n--- 4. Technicien : réception et clôture refusées par le serveur ---');
  const J = await device('jordan', '2222');
  ok('4.0 Connexion PIN réelle (technicien Jordan)', J.user === 'jordan');
  ok('4.1 Interface technicien : ni « Réceptionner » ni « Clôturer sans entrée de stock »', await ev(J.page, () => !document.querySelector('.ord-hist-rcv') && !document.querySelector('.ord-hist-close')));
  const qA = await qtyOf(['A1']);
  const jr = await ev(J.page, () => MX.DB.receiveOrder('o4', { A1: 3 }, true, 'CMD-004').then(() => 'ok', e => e.code || e.message));
  const jc = await ev(J.page, () => MX.DB.closeOrderWithoutStock('o4').then(() => 'ok', e => e.code || e.message));
  const o4 = await order('o4');
  ok('4.2 Réception forcée (appel direct) : REFUSÉE par le serveur (permission-denied)', /permission-denied/.test(String(jr)), jr);
  ok('4.3 Rien n\'est écrit : aucune entrée rcv-o4-*, stock inchangé, bon inchangé', (await rcvIds('rcv-o4-')).length === 0 && (await qtyOf(['A1'])).A1 === qA.A1 && !o4.receiving && o4.status === 'pending' && !o4.receipts);
  ok('4.4 Clôture administrative forcée : REFUSÉE (permission-denied)', /permission-denied/.test(String(jc)), jc);
  ok('4.5 D4 : pas d\'onglet « Historique » pour le technicien', await ev(J.page, () => !document.querySelector('[data-view="historique"]')));
  const jRead = await ev(J.page, () => MX.DB.getStockMovements(null, 5).then(l => l.length, e => 'refus:' + (e.code || e.message)));
  ok('4.6 D4 CONSTAT : la lecture de stock_movements reste autorisée au technicien par les règles (restriction d\'interface seulement)', typeof jRead === 'number' && jRead > 0, jRead);

  // ════════ 5. Bon de commande : identifiant fourni, nouvel essai sans doublon ════════
  console.log('\n--- 5. Bon de commande (technicien, vraies règles) ---');
  const nO0 = (await adb.collection('orders').get()).size;
  const gen = await ev(J.page, async () => {
    MX.Pages.Orders._goTab('commandes');
    const fr = document.createElement('iframe'); fr.style.display = 'none'; document.body.appendChild(fr); fr.contentWindow.print = function () {};
    const o = window.open; window.open = function () { return fr.contentWindow; };
    try { MX.Pages.Orders._generatePDF(); } finally { window.open = o; }
    await new Promise(r => setTimeout(r, 2500));
    return { title: fr.contentWindow.document.title, banner: !!document.querySelector('.stk2-pending-save') };
  });
  const all = (await adb.collection('orders').get()).docs.map(d => Object.assign({ id: d.id }, d.data()));
  const mine = all.find(o => o.number === gen.title);
  ok('5.1 Bon enregistré par le serveur : numéro CMD-AAMMJJ-XXXX = PDF, au nom de Jordan, en attente', all.length === nO0 + 1 && !!mine && /^CMD-\d{6}-[A-Z0-9]{4}$/.test(mine.number) && mine.number.slice(-4) === mine.id.replace(/[^A-Za-z0-9]/g, '').slice(-4).toUpperCase() && mine.user === 'Jordan' && mine.status === 'pending' && !gen.banner, { gen, n: all.length });
  const again = await ev(J.page, (a) => MX.DB.addOrder(a.data, a.id).then(r => r, e => ({ err: e.code || e.message })), { id: mine.id, data: { number: mine.number, user: mine.user, supplier: mine.supplier, comment: mine.comment, status: 'pending', items: mine.items } });
  ok('5.2 Nouvel essai du MÊME bon (réponse perdue) : succès sans doublon (relecture), refus serveur de réécriture absorbé', again && again.already === true && (await adb.collection('orders').get()).size === nO0 + 1, again);

  // ════════ 6. Clôture administrative (responsable) ════════
  console.log('\n--- 6. Clôture administrative d\'un ancien bon (responsable) ---');
  const nMov = (await adb.collection('stock_movements').get()).size;
  await ev(A2.page, () => { MX.Pages.Orders._goTab('commandes'); MX.Pages.Orders._closeWithoutStock('o5'); });
  await ev(A2.page, () => { document.getElementById('stk2-close-ack').click(); document.getElementById('stk2-close-ok').click(); });
  ok('6.1 Bon clôturé « reçu » sans entrée de stock, tracé « administrative »', await waitFor(async () => { const o = await order('o5'); return o.status === 'received' && o.closedWithoutStock === true && o.receipts && o.receipts[0].kind === 'administrative'; }));
  ok('6.2 AUCUN mouvement de stock créé', (await adb.collection('stock_movements').get()).size === nMov);

  ok('7.1 Aucune erreur JavaScript (appareils B, A2, J)', B.errs.length === 0 && A2.errs.length === 0 && J.errs.length === 0, B.errs.concat(A2.errs, J.errs).slice(0, 3));
  await browser.close();
  server.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
