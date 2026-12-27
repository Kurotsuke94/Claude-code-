// Tests d'INTERFACE — STOCK : export CSV sans injection de formules (m-B) et
// auteur Administrateur sans adresse e-mail (m-D) dans les mouvements,
// commandes, réceptions et états des lieux. tests/mock-firebase.js (aucun
// réseau, aucune donnée de production). Serveur statique attendu sur
// 127.0.0.1:8811.   node tests/stock_csv_privacy_ui_test.js
// Playwright : PLAYWRIGHT_REQUIRE_PATH, sinon chemin Linux habituel.
'use strict';
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_REQUIRE_PATH || '/opt/node22/lib/node_modules/playwright');
const BASE = 'http://127.0.0.1:8811';
const MOCK_FB = path.join(__dirname, 'mock-firebase.js');
const SEED = path.join(__dirname, 'gst_seed.js');
const ADMIN_EMAIL = 'chef.atelier@exemple.fr';

let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (300s)'); process.exit(1); }, 300000);

// Lecture d'un CSV (guillemets doublés, retours à la ligne dans une cellule).
function parseCsv(t) {
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) { if (c === '"') { if (t[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r' && t[i + 1] === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; i++; }
    else cell += c;
  }
  row.push(cell); rows.push(row);
  return rows;
}

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript({ path: MOCK_FB });
  await page.addInitScript({ path: SEED });
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => { const st = document.createElement('style'); st.textContent = '#notif-onboard{display:none!important}'; document.head.appendChild(st); });
  });
  await page.route('**://*.gstatic.com/**', r => r.abort());
  await page.route('**://*.googleapis.com/**', r => r.abort());
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  await page.evaluate(async () => { await window.__seedGst(); });
  await page.waitForTimeout(300);
  const ev = (fn, a) => page.evaluate(fn, a);
  const wait = (ms) => page.waitForTimeout(ms);
  const clean = () => ev(() => ['notif-onboard', 'ver-modal-overlay'].forEach(id => { const o = document.getElementById(id); if (o) o.remove(); }));
  const docs = (col) => ev(async (c) => (await window.__mockDb.collection(c).get()).docs.map(d => Object.assign({ _id: d.id }, d.data())), col);
  // Exécute fn en session Administrateur (connexion e-mail), état restauré ensuite.
  const asAdmin = (fn, admin) => ev(async (a) => {
    const cu = MX.state.currentUser, au = MX.state.adminUser;
    MX.state.currentUser = null; MX.state.adminUser = a.admin;
    try { return await (0, eval)('(' + a.src + ')')(); } finally { MX.state.currentUser = cu; MX.state.adminUser = au; }
  }, { src: fn.toString(), admin: admin || { uid: 'adm-1', email: 'chef.atelier@exemple.fr' } });

  // ── Données de test (simulées) ──
  await ev(async () => {
    const db = window.__mockDb;
    for (const c of ['products', 'stock_movements', 'orders', 'stock_checks']) for (const d of (await db.collection(c).get()).docs) await db.collection(c).doc(d.id).delete();
    const ts = { seconds: Date.now() / 1000, toDate() { return new Date(); } };
    await db.collection('stock_families').doc('fam-danger').set({ name: '@SUM(1+1)', order: 5, active: true, color: '#3B82F6', icon: 'tag', createdAt: ts, updatedAt: ts });
    await db.collection('stock_zones').doc('zone-danger').set({ name: '-2+3', order: 5, active: true, createdAt: ts, updatedAt: ts });
    await db.collection('products').doc('p-csv').set({ name: '=HYPERLINK("http://x","clic")', ref: '+33 1 23', familyId: 'fam-danger', zoneId: 'zone-danger', category: '@SUM(1+1)', location: '-2+3',
      legacyCategory: ' =cmd|calc', legacyLocation: '\t=1+1', supplier: 'Fournisseur, "A"\nligne 2', orderStatus: '', qty: 1, minQty: 5, maxQty: 10 });
    await db.collection('products').doc('p-norm').set({ name: 'Vis M6', ref: '-12', category: 'Quincaillerie', location: 'Réserve', supplier: "L'atelier", qty: 7, minQty: 2, maxQty: 4 });
    // Ancien mouvement (historique antérieur) portant une adresse e-mail.
    await db.collection('stock_movements').doc('old-mov').set({ productId: 'p-csv', productName: 'x', location: '', type: 'ajout', qtyBefore: 0, qtyAfter: 1, delta: 1, reason: '', byName: 'chef.atelier@exemple.fr', byUserId: '', at: ts });
  });
  await wait(500);
  await clean();
  // Responsable connectée par PIN (fiche de test « Sophie »).
  await ev(() => MX.Auth.selectUser('sophie')); await wait(150);
  await ev(() => { document.getElementById('pin-input').value = '9999'; });
  await ev(async () => { await MX.Auth.confirmPin(); }); await wait(900); await clean();
  await ev(() => { MX.showPage('orders'); MX.Pages.Orders._goTab('articles'); }); await wait(500); await clean();
  ok('0.1 Responsable connectée, articles de test chargés', await ev(() => !!MX.state.currentUser && MX.state.currentUser.name === 'Sophie' && (MX.state.products || []).length === 2));

  // ════════ m-B : export CSV ════════
  console.log('\n--- m-B : export CSV ---');
  const csv = await ev(async () => {
    let blob = null; const oc = URL.createObjectURL, ok2 = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = function (b) { blob = b; return 'blob:test'; }; HTMLAnchorElement.prototype.click = function () {};
    try { MX.Pages.Orders._export(); } finally { URL.createObjectURL = oc; HTMLAnchorElement.prototype.click = ok2; }
    return blob ? await blob.text() : null;
  });
  ok('B.1 Export produit', typeof csv === 'string' && csv.length > 0);
  const rows = parseCsv((csv || '').replace(/^\ufeff/, ''));
  const H = rows[0] || [], col = (r, n) => r[H.indexOf(n)];
  const rc = rows.find(r => r[0] === 'p-csv') || [], rn = rows.find(r => r[0] === 'p-norm') || [];
  ok('B.2 En-têtes inchangés (14 colonnes)', H.length === 14 && H[1] === 'Nom' && H[13] === 'Ancien emplacement', H);
  ok('B.3 Nom « =HYPERLINK(...) » neutralisé (apostrophe) et guillemets conservés', col(rc, 'Nom') === '\'=HYPERLINK("http://x","clic")', col(rc, 'Nom'));
  ok('B.4 Référence « +33 1 23 » neutralisée', col(rc, 'Référence') === "'+33 1 23", col(rc, 'Référence'));
  ok('B.5 Famille « @SUM(1+1) » neutralisée', col(rc, 'Famille') === "'@SUM(1+1)", col(rc, 'Famille'));
  ok('B.6 Zone « -2+3 » neutralisée', col(rc, 'Zone') === "'-2+3", col(rc, 'Zone'));
  ok('B.7 Ancienne catégorie précédée d\'un espace «  =cmd|calc » neutralisée', col(rc, 'Ancienne catégorie') === "' =cmd|calc", col(rc, 'Ancienne catégorie'));
  ok('B.8 Ancien emplacement commençant par une tabulation neutralisé', col(rc, 'Ancien emplacement') === "'\t=1+1", col(rc, 'Ancien emplacement'));
  ok('B.9 Fournisseur avec virgule, guillemets et retour à la ligne : intact, cellule bien délimitée', col(rc, 'Fournisseur') === 'Fournisseur, "A"\nligne 2' && rc.length === 14, col(rc, 'Fournisseur'));
  ok('B.10 Valeurs numériques inchangées (Stock 1, Min 5, Max 10, À commander 9)', col(rc, 'Stock') === '1' && col(rc, 'Min') === '5' && col(rc, 'Max') === '10' && col(rc, 'À commander') === '9', [col(rc, 'Stock'), col(rc, 'Min'), col(rc, 'Max'), col(rc, 'À commander')]);
  ok('B.11 Valeurs normales inchangées (Vis M6, référence numérique « -12 », « L\'atelier », Quincaillerie (à classer))', col(rn, 'Nom') === 'Vis M6' && col(rn, 'Référence') === '-12' && col(rn, 'Fournisseur') === "L'atelier" && /^Quincaillerie/.test(col(rn, 'Famille')) && col(rn, 'Stock') === '7', rn);
  ok('B.12 Aucune cellule du fichier ne commence par =, +, @ ou un - suivi de texte (hors nombres)', rows.every(r => r.every(c => !/^[\s\u0000-\u001f]*[=+@]/.test(c) && !/^[\s]*-(?![\d.,]+$)/.test(c))), rows.flat().filter(c => /^[\s\u0000-\u001f]*[=+@-]/.test(c)));
  const csv2 = await ev(async () => {
    let blob = null; const oc = URL.createObjectURL, ok2 = HTMLAnchorElement.prototype.click;
    URL.createObjectURL = function (b) { blob = b; return 'blob:test'; }; HTMLAnchorElement.prototype.click = function () {};
    try { MX.Pages.Orders._export(); } finally { URL.createObjectURL = oc; HTMLAnchorElement.prototype.click = ok2; }
    return blob ? await blob.text() : null;
  });
  ok('B.13 Export répété : fichier identique (aucune double neutralisation)', csv2 === csv);
  ok('B.14 Données d\'origine inchangées (le nom de l\'article reste « =HYPERLINK… » en base)', (await docs('products')).find(p => p._id === 'p-csv').name === '=HYPERLINK("http://x","clic")');

  // ════════ m-D : auteur Administrateur ════════
  console.log('\n--- m-D : mouvements, commandes, réceptions, états des lieux ---');
  const movBy = async (pred) => (await docs('stock_movements')).filter(pred).map(m => m.byName);
  await asAdmin(async () => { await MX.DB.applyStockMovement('p-csv', 'ajout', 2, 'Autre'); });
  await wait(200);
  const m1 = await movBy(m => m.productId === 'p-csv' && m.type === 'ajout' && m._id !== 'old-mov');
  ok('D.1 Mouvement (entrée) par l\'Administrateur : byName « Administrateur »', m1.length === 1 && m1[0] === 'Administrateur', m1);
  await asAdmin(async () => { await MX.DB.applyStockMovement('p-norm', 'correction', 6, 'Autre'); }, { uid: 'adm-1', email: ADMIN_EMAIL, displayName: 'Chef Atelier' });
  await wait(200);
  const m2 = await movBy(m => m.productId === 'p-norm' && m.type === 'correction');
  ok('D.2 Administrateur avec nom d\'affichage : byName « Chef Atelier »', m2.length === 1 && m2[0] === 'Chef Atelier', m2);
  await asAdmin(async () => { await MX.DB.applyStockMovement('p-norm', 'retrait', 1, 'Autre'); }, { uid: 'adm-1', email: ADMIN_EMAIL, displayName: 'chef.atelier@exemple.fr' });
  await wait(200);
  const m3 = await movBy(m => m.productId === 'p-norm' && m.type === 'retrait');
  ok('D.3 Nom d\'affichage qui est une adresse e-mail : remplacé par « Administrateur »', m3.length === 1 && m3[0] === 'Administrateur', m3);
  await ev(async () => { await MX.DB.applyStockMovement('p-norm', 'ajout', 1, 'Autre'); });
  await wait(200);
  const m4 = await movBy(m => m.productId === 'p-norm' && m.type === 'ajout');
  ok('D.4 Responsable (session PIN) : son nom conservé (« Sophie »)', m4.length === 1 && m4[0] === 'Sophie', m4);

  // Bon de commande (PDF) généré par l'Administrateur.
  await ev(() => MX.Pages.Orders._goTab('commandes'));
  await wait(300);
  const ord = await asAdmin(async () => {
    const before = (await window.__mockDb.collection('orders').get()).docs.map(d => d.id);
    const fr = document.createElement('iframe'); fr.style.display = 'none'; document.body.appendChild(fr); fr.contentWindow.print = function () {};
    const o = window.open; window.open = function () { return fr.contentWindow; };
    try { MX.Pages.Orders._generatePDF(); } finally { window.open = o; }
    await new Promise(r => setTimeout(r, 800));
    const meta = Array.from(fr.contentWindow.document.querySelectorAll('.meta-item')).map(x => x.innerText).join(' | ');
    const after = (await window.__mockDb.collection('orders').get()).docs.map(d => Object.assign({ id: d.id }, d.data()));
    return { meta, created: after.filter(x => before.indexOf(x.id) < 0) };
  });
  const newOrder = (ord.created || [])[0];
  ok('D.5 Commande créée par l\'Administrateur : champ « user » = « Administrateur »', ord.created.length === 1 && newOrder.user === 'Administrateur', ord.created.map(o => o.user));
  ok('D.6 Bon PDF : « Créé par Administrateur », aucune adresse e-mail', /Administrateur/.test(ord.meta) && !/chef\.atelier|@/.test(ord.meta), ord.meta);

  // Réception physique puis clôture sans stock, par l'Administrateur.
  if (newOrder) {
    // Commande retrouvée par son identifiant (indépendant de l'auteur enregistré).
    await ev((id) => { window.__admOrderId = id; }, newOrder.id);
    await asAdmin(async () => {
      const o = (await window.__mockDb.collection('orders').get()).docs.map(d => Object.assign({ id: d.id }, d.data())).find(x => x.id === window.__admOrderId);
      const pid = o.items[0].id;
      const lines = {}; lines[pid] = 1;
      await MX.DB.receiveOrder(o.id, lines, false, o.number);
    });
    await wait(300);
    const o2 = (await docs('orders')).find(o => o._id === newOrder.id);
    const r1 = (o2.receipts || [])[0] || {};
    const rm = await movBy(m => /^rcv-/.test(m._id) && m._id.indexOf(newOrder.id) >= 0);
    ok('D.7 Réception physique : reçu « by » = « Administrateur », réception en cours effacée', r1.by === 'Administrateur' && r1.kind === 'physical' && !o2.receiving, { r1, receiving: o2.receiving });
    ok('D.8 Mouvement de réception : byName « Administrateur »', rm.length === 1 && rm[0] === 'Administrateur', rm);
    await asAdmin(async () => {
      const o = (await window.__mockDb.collection('orders').get()).docs.map(d => Object.assign({ id: d.id }, d.data())).find(x => x.id === window.__admOrderId);
      await MX.DB.closeOrderWithoutStock(o.id);
    });
    await wait(300);
    const o3 = (await docs('orders')).find(o => o._id === newOrder.id);
    const r2 = (o3.receipts || [])[1] || {};
    ok('D.9 Clôture sans stock : reçu administratif « by » = « Administrateur »', r2.by === 'Administrateur' && r2.kind === 'administrative', r2);
  } else { ok('D.7-D.9 Commande introuvable : réception non testée', false); }

  // État des lieux ouvert par l'Administrateur.
  await asAdmin(async () => { MX.Pages.Orders._startCheck(null, 'all'); });
  await wait(600);
  const chk = (await docs('stock_checks')).filter(c => c.status === 'in_progress');
  ok('D.10 État des lieux démarré par l\'Administrateur : userName « Administrateur »', chk.length === 1 && chk[0].userName === 'Administrateur', chk.map(c => c.userName));
  await ev(() => { if (MX.closeModal) MX.closeModal(); });

  // Aucune adresse e-mail dans les NOUVEAUX enregistrements ; historique intact.
  const all = [];
  for (const c of ['stock_movements', 'orders', 'stock_checks']) for (const d of await docs(c)) if (d._id !== 'old-mov') all.push([c, d._id, JSON.stringify(d)]);
  const leaks = all.filter(x => /chef\.atelier|@exemple/.test(x[2])).map(x => x[0] + '/' + x[1]);
  ok('D.11 Aucune adresse e-mail (ni partie avant « @ ») dans les nouveaux mouvements, commandes, réceptions et états des lieux', all.length >= 6 && leaks.length === 0, { n: all.length, leaks });
  const old = (await docs('stock_movements')).find(m => m._id === 'old-mov');
  ok('D.12 Ancien mouvement non réécrit (données historiques intactes)', !!old && old.byName === 'chef.atelier@exemple.fr');
  await ev(() => MX.Pages.Orders._openArticle('p-csv'));
  await wait(600);
  const hist = await ev(() => (document.getElementById('stk2-art-movs') || {}).innerText || '');
  ok('D.13 Historique existant toujours lisible dans la fiche (ancien et nouveau mouvements affichés)', /chef\.atelier@exemple\.fr/.test(hist) && /Administrateur/.test(hist), hist);
  await ev(() => { if (MX.closeModal) MX.closeModal(); });

  ok('9.1 Aucune erreur JavaScript', errors.length === 0, errors);
  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
