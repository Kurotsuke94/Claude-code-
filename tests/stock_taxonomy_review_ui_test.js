// Tests d'INTERFACE — STOCK FAMILLES ET ZONES V1 : régressions de la revue
// du commit 8bc1c50 (I1, I2, I3, I4, I7), avec tests/mock-firebase.js
// (aucun réseau, aucune donnée de production). Serveur statique attendu sur
// 127.0.0.1:8811.   node tests/stock_taxonomy_review_ui_test.js
// Playwright : PLAYWRIGHT_REQUIRE_PATH, sinon chemin Linux habituel.
//
//   I2 : fiche article ouverte avant le chargement des familles / zones (ou
//        zone inconnue) : le classement affiché est l'actuel et n'est PAS
//        réécrit à l'enregistrement.
//   I3 : ancien article non classé modifié : catégorie et emplacement
//        d'origine intacts, toujours proposés par l'assistant ; un choix
//        explicite conserve l'ancien libellé tel quel.
//   I1 : inventaire en cours : déplacement groupé, renommage, migration et
//        changement de zone d'une fiche refusés avant toute écriture ;
//        validation d'un inventaire dont des articles comptés sont sortis :
//        avertissement explicite, jamais d'oubli silencieux.
//   I4 : assistant face à une zone / famille archivée : réactivation
//        affichée dans les choix et l'aperçu, appliquée explicitement.
//   I7 : fiche et export CSV d'un ancien article : catégorie / emplacement
//        d'origine visibles.
'use strict';
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_REQUIRE_PATH || '/opt/node22/lib/node_modules/playwright');
const BASE = 'http://127.0.0.1:8811';
const MOCK_FB = path.join(__dirname, 'mock-firebase.js');
const SEED = path.join(__dirname, 'gst_seed.js');

let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (300s)'); process.exit(1); }, 300000);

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
  const prod = (id) => ev(async (i) => { const d = await window.__mockDb.collection('products').doc(i).get(); return d.exists ? d.data() : null; }, id);
  const body = () => ev(() => (document.getElementById('m-body') || {}).innerText || '');
  const clean = () => ev(() => ['notif-onboard', 'ver-modal-overlay'].forEach(id => { const o = document.getElementById(id); if (o) o.remove(); }));

  // ── Données de test ──
  await ev(async () => {
    const db = window.__mockDb;
    for (const d of (await db.collection('products').get()).docs) await db.collection('products').doc(d.id).delete();
    const ts = { seconds: Date.now() / 1000, toDate() { return new Date(); } };
    const Z = (id, name, extra) => db.collection('stock_zones').doc(id).set(Object.assign({ name, order: 10, active: true, createdAt: ts, updatedAt: ts }, extra || {}));
    const F = (id, name, extra) => db.collection('stock_families').doc(id).set(Object.assign({ name, order: 10, active: true, color: '#3B82F6', icon: 'tag', createdAt: ts, updatedAt: ts }, extra || {}));
    await Z('zone-a-definir', 'À définir', { order: 0, system: true });
    await Z('zone-local-cta', 'Local CTA');
    await Z('zone-atelier', 'Atelier', { order: 20 });
    await Z('zone-reserve', 'Réserve', { order: 30, active: false });   // archivée
    await F('fam-electricite', 'Électricité');
    await F('fam-plomberie', 'Plomberie', { active: false });           // archivée
    const P = (id, d) => db.collection('products').doc(id).set(Object.assign({ qty: 4, minQty: 1, lastCheckAt: ts }, d));
    await P('m1', { name: 'Disjoncteur', category: 'Électricité', familyId: 'fam-electricite', location: 'Local CTA', zoneId: 'zone-local-cta' });
    await P('m2', { name: 'Contacteur', category: 'Électricité', familyId: 'fam-electricite', location: 'Local CTA', zoneId: 'zone-local-cta' });
    await P('l1', { name: 'Courroie', category: 'Mécanique', location: 'Toit  Nord' });
    await P('l2', { name: 'Joint', category: 'Plomberie', location: 'Réserve' });
    await P('l3', { name: 'Raccord', category: 'plomberie', location: 'reserve' });
  });
  await ev(() => MX.Auth.selectUser('sophie')); await wait(150);
  await ev(() => { document.getElementById('pin-input').value = '9999'; });
  await ev(async () => { await MX.Auth.confirmPin(); }); await wait(900); await clean();
  await ev(() => { MX.showPage('orders'); MX.Pages.Orders._goTab('articles'); }); await wait(500); await clean();
  ok('0.1 Responsable connectée, référentiels chargés', await ev(() => (MX.state.stockZones || []).length === 4 && (MX.state.stockFamilies || []).length === 2 && (MX.state.products || []).length === 5));

  // ════════ I2 : fiche ouverte sans référentiels chargés ════════
  console.log('\n--- I2. Fiche article : classement jamais réécrit en silence ---');
  const saved = await ev(() => { const s = { z: MX.state.stockZones, f: MX.state.stockFamilies }; MX.state.stockZones = undefined; MX.state.stockFamilies = undefined; window.__savedRefs = s; return true; });
  await ev(() => MX.Pages.Orders._openProdModal('m1'));
  const sel2 = await ev(() => ({ z: document.getElementById('prod-zone').value, zt: document.getElementById('prod-zone').selectedOptions[0].textContent, f: document.getElementById('prod-fam').value, ft: document.getElementById('prod-fam').selectedOptions[0].textContent }));
  ok('I2.1 Référentiels non chargés : le menu affiche la zone et la famille ACTUELLES (pas « À définir » / « Non classé »)', sel2.z === 'zone-local-cta' && /Local CTA/.test(sel2.zt) && sel2.f === 'fam-electricite' && /Électricité/.test(sel2.ft), sel2);
  await ev(() => { document.getElementById('prod-minqty').value = '3'; MX.Pages.Orders._saveProd('m1'); }); await wait(500);
  let m1 = await prod('m1');
  ok('I2.2 Seul le minimum change : zone, famille et libellés intacts, aucun champ de classement écrit', m1.minQty === 3 && m1.zoneId === 'zone-local-cta' && m1.location === 'Local CTA' && m1.familyId === 'fam-electricite' && m1.category === 'Électricité' && !('taxAt' in m1), m1);
  await ev(() => { MX.state.stockZones = window.__savedRefs.z; MX.state.stockFamilies = window.__savedRefs.f; });
  // Zone référencée inconnue (fiche absente de l'état)
  await ev(async () => { await window.__mockDb.collection('products').doc('m2').update({ zoneId: 'zone-fantome', location: 'Fantôme' }); }); await wait(300);
  await ev(() => MX.Pages.Orders._openProdModal('m2'));
  const sel3 = await ev(() => ({ z: document.getElementById('prod-zone').value, t: document.getElementById('prod-zone').selectedOptions[0].textContent }));
  ok('I2.3 Zone inconnue de l\'état : affichée comme zone actuelle', sel3.z === 'zone-fantome' && /Fantôme/.test(sel3.t), sel3);
  await ev(() => { document.getElementById('prod-name').value = 'Contacteur 3P'; MX.Pages.Orders._saveProd('m2'); }); await wait(500);
  const m2 = await prod('m2');
  ok('I2.4 Enregistrée sans toucher au menu : zone inconnue conservée (pas de bascule vers « À définir »)', m2.name === 'Contacteur 3P' && m2.zoneId === 'zone-fantome' && m2.location === 'Fantôme' && m2.familyId === 'fam-electricite', m2);
  await ev(async () => { await window.__mockDb.collection('products').doc('m2').update({ zoneId: 'zone-local-cta', location: 'Local CTA' }); }); await wait(200);
  // Choix explicite : écrit, avec horodatage de classement
  await ev(() => MX.Pages.Orders._openProdModal('m1'));
  await ev(() => { document.getElementById('prod-zone').value = 'zone-atelier'; MX.Pages.Orders._saveProd('m1'); }); await wait(500);
  m1 = await prod('m1');
  ok('I2.5 Choix explicite d\'une autre zone : écrit (zone + libellé + taxAt), famille inchangée', m1.zoneId === 'zone-atelier' && m1.location === 'Atelier' && ('taxAt' in m1) && m1.familyId === 'fam-electricite', m1);

  // Double appui sur « Ajouter » / « Enregistrer » : une seule écriture.
  await ev(() => MX.Pages.Orders._openProdModal(null));
  const dbl = await ev(async () => {
    document.getElementById('prod-name').value = 'Double appui';
    MX.Pages.Orders._saveProd(null); MX.Pages.Orders._saveProd(null); MX.Pages.Orders._saveProd(null);
    const btnOff = !!(document.getElementById('prod-save') || {}).disabled;
    await new Promise(r => setTimeout(r, 700));
    const n = (await window.__mockDb.collection('products').get()).docs.filter(d => d.data().name === 'Double appui').length;
    return { btnOff, n };
  });
  ok('I2.6 Double appui (×3) sur « Ajouter » : bouton désactivé, UN seul article créé', dbl.btnOff && dbl.n === 1, dbl);
  await ev(() => MX.Pages.Orders._openProdModal('m2'));
  const dbl2 = await ev(async () => {
    document.getElementById('prod-zone').value = 'zone-atelier';
    let writes = 0; const o = MX.DB.updateProduct; MX.DB.updateProduct = function () { writes++; return o.apply(this, arguments); };
    MX.Pages.Orders._saveProd('m2'); MX.Pages.Orders._saveProd('m2');
    await new Promise(r => setTimeout(r, 700));
    MX.DB.updateProduct = o;
    return writes;
  });
  ok('I2.7 Double appui sur « Enregistrer » (avec contrôle d\'inventaire) : une seule écriture', dbl2 === 1, dbl2);
  await ev(async () => { await window.__mockDb.collection('products').doc('m2').update({ zoneId: 'zone-local-cta', location: 'Local CTA' }); }); await wait(200);
  await ev(() => MX.closeModal());

  // ════════ I3 : ancien article non classé ════════
  console.log('\n--- I3. Ancien article : catégorie et emplacement d\'origine jamais effacés ---');
  await ev(() => MX.Pages.Orders._openProdModal('l1'));
  const sel4 = await ev(() => ({ z: document.getElementById('prod-zone').value, zt: document.getElementById('prod-zone').selectedOptions[0].textContent, f: document.getElementById('prod-fam').value, ft: document.getElementById('prod-fam').selectedOptions[0].textContent }));
  ok('I3.1 Menus : ancien emplacement et ancienne catégorie affichés « à classer »', sel4.z === '__keep__' && /Toit {2}Nord/.test(sel4.zt) && sel4.f === '__keep__' && /Mécanique/.test(sel4.ft), sel4);
  await ev(() => { document.getElementById('prod-minqty').value = '2'; MX.Pages.Orders._saveProd('l1'); }); await wait(500);
  let l1 = await prod('l1');
  ok('I3.2 Enregistré sans toucher aux menus : catégorie et emplacement intacts, rien de classé', l1.minQty === 2 && l1.category === 'Mécanique' && l1.location === 'Toit  Nord' && !l1.familyId && !l1.zoneId && !l1.legacyCategory && !l1.legacyLocation, l1);
  const grp = await ev(() => { const T = MX.StockTaxonomy; const an = T.analyze(MX.state.products, MX.state.stockFamilies, MX.state.stockZones); const g = an.families.find(x => x.key === 'mecanique'); return g ? g.productIds : null; });
  ok('I3.3 Toujours proposé par l\'assistant avec sa catégorie d\'origine', Array.isArray(grp) && grp.indexOf('l1') >= 0, grp);
  await ev(() => MX.Pages.Orders._openProdModal('l1'));
  await ev(() => { document.getElementById('prod-zone').value = 'zone-atelier'; MX.Pages.Orders._saveProd('l1'); }); await wait(500);
  l1 = await prod('l1');
  ok('I3.4 Choix explicite de zone : ancien emplacement conservé TEL QUEL (espaces compris), catégorie intacte', l1.zoneId === 'zone-atelier' && l1.location === 'Atelier' && l1.legacyLocation === 'Toit  Nord' && l1.category === 'Mécanique' && !l1.familyId && !l1.legacyCategory, l1);

  // ════════ I7 : affichage et export avant migration ════════
  console.log('\n--- I7. Fiche et export : catégorie d\'origine visible avant migration ---');
  await ev(() => MX.Pages.Orders._openArticle('l2'));
  await wait(200);
  const det = await ev(() => ({ sub: (document.getElementById('m-sub') || {}).textContent || '', body: (document.getElementById('m-body') || {}).innerText || '' }));
  ok('I7.1 Fiche d\'un ancien article : « Plomberie (à classer) » au lieu de « Non classé »', /Plomberie \(à classer\)/.test(det.sub) && /Plomberie \(à classer\)/.test(det.body) && !/Non classé/.test(det.sub), det);
  await ev(() => MX.closeModal());
  const csv = await ev(() => new Promise((res) => {
    const orig = URL.createObjectURL;
    URL.createObjectURL = function (b) { b.text().then(res); URL.createObjectURL = orig; return 'blob:x'; };
    MX.Pages.Orders._export();
  }));
  const line = (csv.split('\r\n').find(r => r.indexOf('"l2"') === 0) || '');
  ok('I7.2 Export : Famille « Plomberie (à classer) », Zone « Réserve (à classer) », anciennes valeurs dans leurs colonnes', /"Plomberie \(à classer\)","Réserve \(à classer\)"/.test(line) && /"Plomberie","Réserve"$/.test(line), line);
  const lineM = (csv.split('\r\n').find(r => r.indexOf('"m2"') === 0) || '');
  ok('I7.3 Export d\'un article classé : famille et zone réelles, colonnes anciennes vides', /"Électricité","Local CTA"/.test(lineM) && /"",""$/.test(lineM), lineM);

  // ════════ I4 : fiches archivées dans l'assistant ════════
  console.log('\n--- I4. Assistant : zone / famille archivée réactivée explicitement ---');
  await ev(() => MX.Pages.StockTax.migrate()); await wait(200);
  const ch = await ev(() => Array.from(document.querySelectorAll('.stx-map select')).map(s => s.selectedOptions[0].textContent));
  ok('I4.1 Choix : « Plomberie » et « Réserve » proposées comme archivées (« sera réactivée »)', ch.some(t => /Plomberie \(archivée — sera réactivée\)/.test(t)) && ch.some(t => /Réserve \(archivée — sera réactivée\)/.test(t)), ch);
  await ev(() => MX.Pages.StockTax._migPreview()); await wait(400);
  const pv = await body();
  ok('I4.2 Aperçu : réactivation annoncée, aucun doublon créé', /réactivée/.test(pv) && /Réserve/.test(pv) && /Plomberie/.test(pv), pv.slice(0, 500));
  const enabled = await ev(() => !document.getElementById('stx-mig-ok').disabled);
  ok('I4.3 Aucun inventaire en cours : validation possible', enabled && /Aucun inventaire en cours concerné/.test(await body()));
  await ev(() => MX.Pages.StockTax._migApply());
  ok('I4.4 Migration terminée', await (async () => { for (let i = 0; i < 60; i++) { if (/Migration terminée/.test(await body())) return true; await wait(100); } return false; })(), await body());
  const st = await ev(async () => { const db = window.__mockDb; const z = (await db.collection('stock_zones').doc('zone-reserve').get()).data(); const f = (await db.collection('stock_families').doc('fam-plomberie').get()).data(); const zs = (await db.collection('stock_zones').get()).docs.map(d => d.id); return { z: z.active, f: f.active, zs }; });
  const l2 = await prod('l2'), l3 = await prod('l3');
  ok('I4.5 Fiches réactivées, articles rangés dedans, aucune zone en double', st.z === true && st.f === true && !st.zs.some(id => /reserve-2/.test(id)) && l2.zoneId === 'zone-reserve' && l3.zoneId === 'zone-reserve' && l2.familyId === 'fam-plomberie' && l3.legacyLocation === 'reserve', { st, l2, l3 });
  await ev(() => MX.closeModal());

  // ════════ I1 : inventaire en cours ════════
  console.log('\n--- I1. Inventaire en cours : périmètre protégé ---');
  await ev(async () => {
    const ts = { seconds: Date.now() / 1000, toDate() { return new Date(); } };
    await window.__mockDb.collection('stock_checks').doc('ck-run').set({ status: 'in_progress', location: 'Atelier', zoneId: 'zone-atelier', userId: 'kevin', userName: 'Kevin', createdAt: ts, updatedAt: ts, draftCounts: {} });
    await window.__mockDb.collection('stock_checks').doc('ck-lbl').set({ status: 'in_progress', location: 'Local CTA', userId: 'jordan', userName: 'Jordan', createdAt: ts, updatedAt: ts, draftCounts: {} });
  });
  await wait(300);
  const before = JSON.stringify([await prod('m1'), await prod('m2')]);
  // Déplacement groupé hors de la zone inventoriée
  await ev(() => MX.Pages.StockTax.bulkMove(['m1'], null)); await wait(100);
  await ev(() => { MX.Pages.StockTax._mvSet('zoneId', 'zone-local-cta'); MX.Pages.StockTax._mvConfirm(); }); await wait(500);
  const mvErr = await ev(() => (document.getElementById('stx-err') || {}).textContent || '');
  ok('I1.1 Déplacement groupé qui ferait sortir un article d\'un inventaire en cours : refusé avec message, rien écrit', /Inventaire/.test(mvErr) && /Atelier/.test(mvErr) && /Kevin/.test(mvErr) && JSON.stringify([await prod('m1'), await prod('m2')]) === before, mvErr);
  await ev(() => MX.Pages.StockTax._mvCancel());
  // Renommage de la zone comptée par libellé (« Local CTA »)
  const zBefore = await ev(async () => (await window.__mockDb.collection('stock_zones').doc('zone-local-cta').get()).data().name);
  await ev(() => { MX.Pages.StockTax.editRef('zone', 'zone-local-cta'); document.getElementById('stx-name').value = 'Local CTA Est'; MX.Pages.StockTax.saveRef(); }); await wait(500);
  const rnErr = await ev(() => (document.getElementById('stx-err') || {}).textContent || '');
  const zAfter = await ev(async () => (await window.__mockDb.collection('stock_zones').doc('zone-local-cta').get()).data().name);
  ok('I1.2 Renommage d\'une zone comptée par son libellé : refusé AVANT écriture (fiche et articles intacts)', /Inventaire/.test(rnErr) && /Jordan/.test(rnErr) && zAfter === zBefore && (await prod('m2')).location === 'Local CTA', { rnErr, zAfter });
  await ev(() => MX.closeModal());
  // Fiche article : changement de zone d'un article compté
  await ev(() => MX.Pages.Orders._openProdModal('m2'));
  const toasts = [];
  await page.exposeFunction('__toastSpy', (m) => toasts.push(m));
  await ev(() => { const o = MX.toast; MX.toast = function (m, e) { window.__toastSpy(String(m)); return o.apply(this, arguments); }; });
  await ev(() => { document.getElementById('prod-zone').value = 'zone-atelier'; MX.Pages.Orders._saveProd('m2'); }); await wait(500);
  ok('I1.3 Fiche : changement de zone d\'un article compté → refusé avec message, rien écrit', toasts.some(t => /Inventaire/.test(t)) && (await prod('m2')).zoneId === 'zone-local-cta', toasts);
  await ev(() => MX.closeModal());
  // Migration : aperçu bloqué si un inventaire en cours est concerné
  // Ancien client : inventaire lancé sur le libellé « local cta » ; la
  // migration normaliserait ce libellé (« Local CTA ») → l'article sortirait.
  await ev(async () => {
    const ts = { seconds: Date.now() / 1000, toDate() { return new Date(); } };
    await window.__mockDb.collection('products').doc('l9').set({ name: 'Ancien', qty: 1, minQty: 0, location: 'local cta' });
    await window.__mockDb.collection('stock_checks').doc('ck-old').set({ status: 'in_progress', location: 'local cta', userId: 'dorian', userName: 'Dorian', createdAt: ts, updatedAt: ts, draftCounts: { l9: '1' } });
  }); await wait(300);
  await ev(() => { MX.Pages.StockTax.migrate(); MX.Pages.StockTax._migPreview(); }); await wait(400);
  const pv2 = await body(), dis = await ev(() => document.getElementById('stx-mig-ok').disabled);
  ok('I1.4 Assistant : inventaire « local cta » (ancien client) concerné → aperçu bloqué avec message', dis && /Inventaire/.test(pv2) && /local cta/.test(pv2) && /Dorian/.test(pv2), pv2.slice(0, 400));
  await ev(() => MX.Pages.StockTax._migApply()); await wait(300);
  ok('I1.5 Validation forcée impossible : l\'article n\'est pas modifié', !(await prod('l9')).zoneId);
  await ev(() => MX.closeModal());
  // Validation d'un inventaire dont un article compté est sorti
  await ev(async () => { await window.__mockDb.collection('stock_checks').doc('ck-lbl').update({ status: 'cancelled' }); await window.__mockDb.collection('stock_checks').doc('ck-old').update({ status: 'cancelled' }); await window.__mockDb.collection('stock_checks').doc('ck-run').update({ draftCounts: { m1: '7' } }); }); await wait(300);
  await ev(() => { MX.Pages.Orders._goTab('inventaire'); MX.Pages.Orders._resumeCheck('ck-run'); }); await wait(300);
  await ev(async () => { await window.__mockDb.collection('products').doc('m1').update({ zoneId: 'zone-local-cta', location: 'Local CTA' }); }); await wait(300);
  let committed = false;
  await ev(() => { const o = MX.DB.commitStockCheck; MX.DB.commitStockCheck = function () { window.__committed = true; return o.apply(this, arguments); }; });
  await ev(() => MX.Pages.Orders._validateCheck()); await wait(300);
  const vw = await ev(() => ({ t: (document.getElementById('m-title') || {}).textContent || '', b: (document.getElementById('m-body') || {}).innerText || '', c: !!window.__committed }));
  ok('I1.6 Validation : article compté sorti de la zone → avertissement explicite (nom, nouvelle zone), rien envoyé', /sortis de l'inventaire/.test(vw.t) && /Disjoncteur/.test(vw.b) && /Local CTA/.test(vw.b) && !vw.c, vw);
  committed = await ev(() => !!window.__committed);
  ok('I1.7 « Revenir au comptage » : aucune validation', !committed);
  await ev(() => MX.closeModal());

  // ════════ Confidentialité : auteur (updatedBy) des familles / zones ════════
  // Jamais d'adresse e-mail : Administrateur → « Administrateur » ;
  // responsable (PIN) → son nom d'affichage. Toutes les écritures : création,
  // renommage, archivage / réactivation, assistant (réactivation, création),
  // zone système. (Technicien : écritures refusées par les règles —
  // firestore_rules_stock_taxonomy_test 1.4, stock_taxonomy_e2e_test 1.3.)
  console.log('\n--- Auteur des familles / zones : jamais d\'adresse e-mail ---');
  const by = (col, id) => ev(async (a) => { const d = await window.__mockDb.collection(a[0]).doc(a[1]).get(); return d.exists ? d.data().updatedBy : null; }, [col, id]);
  const asAdmin = (fn) => ev(async (src) => {
    const cu = MX.state.currentUser, au = MX.state.adminUser;
    MX.state.currentUser = null; MX.state.adminUser = { uid: 'adm-1', email: 'chef.atelier@exemple.fr' };
    try { await (0, eval)('(' + src + ')')(); } finally { MX.state.currentUser = cu; MX.state.adminUser = au; }
  }, fn.toString());
  await asAdmin(async () => { await MX.DB.createStockRef('family', 'fam-admin-test', { name: 'Admin test', order: 50, active: true, color: '#3B82F6', icon: 'tag' }); });
  const byCreate = await by('stock_families', 'fam-admin-test');
  await asAdmin(async () => { await MX.DB.updateStockRef('family', 'fam-admin-test', { name: 'Admin test 2', order: 50, active: true, color: '#3B82F6', icon: 'tag' }, []); });
  const byRename = await by('stock_families', 'fam-admin-test');
  await asAdmin(async () => { await MX.DB.updateStockRef('family', 'fam-admin-test', { name: 'Admin test 2', order: 50, active: false, color: '#3B82F6', icon: 'tag' }, []); });
  const byArchive = await by('stock_families', 'fam-admin-test');
  await asAdmin(async () => { await MX.DB.applyStockTaxonomyPlan({ ok: true, createFamilies: [{ id: 'fam-admin-plan', name: 'Plan admin', order: 60, active: true }], createZones: [], reactivate: [{ kind: 'family', id: 'fam-admin-test' }], updates: [] }); });
  const byReact = await by('stock_families', 'fam-admin-test'), byPlan = await by('stock_families', 'fam-admin-plan');
  await ev(async () => { await window.__mockDb.collection('stock_zones').doc('zone-a-definir').delete(); });
  await asAdmin(async () => { await MX.DB.ensureUndefZone(); });
  const bySys = await by('stock_zones', 'zone-a-definir');
  const allAdmin = [byCreate, byRename, byArchive, byReact, byPlan, bySys];
  ok('U.1 Administrateur : création, renommage, archivage, réactivation, assistant, zone système → « Administrateur », aucune adresse e-mail', allAdmin.every(v => v === 'Administrateur'), allAdmin);
  ok('U.2 L\'adresse e-mail de l\'administrateur n\'apparaît dans AUCUNE famille ni zone', await ev(async () => {
    for (const c of ['stock_families', 'stock_zones']) for (const d of (await window.__mockDb.collection(c).get()).docs) if (/chef\.atelier|@/.test(JSON.stringify(d.data()))) return false;
    return true;
  }));
  await ev(async () => { await MX.DB.createStockRef('zone', 'zone-resp-test', { name: 'Zone resp', order: 70, active: true }); });
  ok('U.3 Responsable (session PIN) : son nom d\'affichage (« Sophie »)', await by('stock_zones', 'zone-resp-test') === 'Sophie', await by('stock_zones', 'zone-resp-test'));
  await ev(async () => { const cu = MX.state.currentUser; MX.state.currentUser = Object.assign({}, cu, { name: 'sophie@exemple.fr' }); try { await MX.DB.updateStockRef('zone', 'zone-resp-test', { name: 'Zone resp', order: 70, active: true }, []); } finally { MX.state.currentUser = cu; } });
  ok('U.4 Nom d\'affichage ressemblant à une adresse e-mail : remplacé par la valeur neutre « Utilisateur »', await by('stock_zones', 'zone-resp-test') === 'Utilisateur', await by('stock_zones', 'zone-resp-test'));
  // Nettoyage des fiches de test (données simulées).
  await ev(async () => { for (const [c, i] of [['stock_families', 'fam-admin-test'], ['stock_families', 'fam-admin-plan'], ['stock_zones', 'zone-resp-test']]) await window.__mockDb.collection(c).doc(i).delete(); await MX.DB.ensureUndefZone(); });

  // ════════ Audit final I-A : renommage partiellement refusé ════════
  // La couche données renvoie { updated, failed, rejected, error } (couverte
  // avec les vraies règles par stock_taxonomy_e2e_test 6.8) ; ici, chaque
  // issue possible est rejouée dans l'interface.
  console.log('\n--- I-A. Renommage : succès complet, partiel, refus total, interruption ---');
  const rename = async (res) => {
    toasts.length = 0;
    await ev((res) => {
      window.__rnArgs = null;
      const o = MX.DB.updateStockRef; window.__rnOrig = window.__rnOrig || o;
      MX.DB.updateStockRef = function (k, id, data, prods) { window.__rnArgs = [k, id, data.name]; return Promise.resolve(res); };
      MX.closeModal(); MX.Pages.StockTax.editRef('zone', 'zone-atelier');
      document.getElementById('stx-name').value = 'Atelier Nord'; MX.Pages.StockTax.saveRef();
    }, res);
    await wait(400);
    return ev(() => ({ t: (document.getElementById('m-title') || {}).textContent || '', b: (document.getElementById('m-body') || {}).innerText || '', args: window.__rnArgs }));
  };
  let rn = await rename({ updated: 2, skipped: 0, failed: 0, rejected: [], error: null });
  ok('IA.1 Succès complet : « Modifications enregistrées ✓ », pas de rapport d\'échec', toasts.some(t => /Modifications enregistrées ✓/.test(t)) && !/Renommage incomplet/.test(rn.t) && JSON.stringify(rn.args) === JSON.stringify(['zone', 'zone-atelier', 'Atelier Nord']), { toasts, rn });
  rn = await rename({ updated: 1, skipped: 0, failed: 1, rejected: [{ id: 'm2', name: 'Contacteur', error: 'permission-denied' }], error: null });
  ok('IA.2 Succès partiel (1 refusé, sans erreur) : JAMAIS « ✓ » ; rapport « Renommage incomplet » citant l\'article refusé',
    !toasts.some(t => /✓/.test(t)) && /Renommage incomplet/.test(rn.t) && /Contacteur/.test(rn.b) && /1 article refusé par le serveur/.test(rn.b) && /1 article mis à jour · 1 garde l'ancien libellé/.test(rn.b) && !/Interrompu/.test(rn.b), { toasts, rn });
  rn = await rename({ updated: 0, skipped: 0, failed: 2, rejected: [{ id: 'm1', name: 'Disjoncteur', error: 'permission-denied' }, { id: 'm2', name: 'Contacteur', error: 'permission-denied' }], error: { code: 'permission-denied', message: 'permission-denied' } });
  ok('IA.3 Échec complet (tous refusés) : rapport, les 2 articles cités, aucun « ✓ »', !toasts.some(t => /✓/.test(t)) && /Renommage incomplet/.test(rn.t) && /Disjoncteur/.test(rn.b) && /Contacteur/.test(rn.b) && /0 article mis à jour · 2 gardent/.test(rn.b), { toasts, rn });
  rn = await rename({ updated: 1, skipped: 0, failed: 1, rejected: [], error: { code: 'unavailable', message: 'Réseau indisponible.' } });
  ok('IA.4 Interruption (réseau) : rapport avec reprise proposée, aucun « ✓ »', !toasts.some(t => /✓/.test(t)) && /Renommage incomplet/.test(rn.t) && /Interrompu : Réseau indisponible\./.test(rn.b) && /Enregistrez de nouveau/.test(rn.b), { toasts, rn });
  await ev(() => { if (window.__rnOrig) MX.DB.updateStockRef = window.__rnOrig; MX.closeModal(); });

  ok('9.1 Aucune erreur JavaScript', errors.length === 0, errors);
  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
