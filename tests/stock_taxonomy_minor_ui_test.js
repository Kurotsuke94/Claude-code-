// Tests d'INTERFACE — STOCK FAMILLES ET ZONES V1 : points mineurs de la
// revue (M1, M2, M3, M10), avec tests/mock-firebase.js (aucun réseau, aucune
// donnée de production). Serveur statique attendu sur 127.0.0.1:8811.
//   node tests/stock_taxonomy_minor_ui_test.js
// Playwright : PLAYWRIGHT_REQUIRE_PATH, sinon chemin Linux habituel.
//
//   M1  : ancienne étiquette « MX-ZONE:<nom> » (ou V1) alors que des
//         articles NON classés portent encore cet emplacement, ou plusieurs
//         variantes d'écriture : choix explicite, jamais d'oubli silencieux ;
//         aucun classement modifié.
//   M2  : cartes d'inventaire « ancien emplacement » : nombre = périmètre
//         réel (articles déjà classés de même libellé compris) ; anciens
//         inventaires en cours / validés lus sans être modifiés.
//   M3  : sélection multiple = articles AFFICHÉS uniquement (filtre,
//         recherche) ; compteur et « Déplacer » cohérents.
//   M10 : zones tactiles ≥ 44 × 44 px (mobile 390 px et bureau 1280 px).
'use strict';
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_REQUIRE_PATH || '/opt/node22/lib/node_modules/playwright');
const BASE = 'http://127.0.0.1:8811';
const MOCK_FB = path.join(__dirname, 'mock-firebase.js');
const SEED = path.join(__dirname, 'gst_seed.js');

let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (300s)'); process.exit(1); }, 300000);

async function boot(browser, vp) {
  const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: vp.w, height: vp.h }, isMobile: vp.mobile, hasTouch: vp.mobile });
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
  await ev(async () => {
    const db = window.__mockDb;
    for (const d of (await db.collection('products').get()).docs) await db.collection('products').doc(d.id).delete();
    for (const d of (await db.collection('stock_checks').get()).docs) await db.collection('stock_checks').doc(d.id).delete();
    const ts = { seconds: Date.now() / 1000, toDate() { return new Date(); } };
    const old = { seconds: Date.now() / 1000 - 86400 * 30, toDate() { return new Date(Date.now() - 86400000 * 30); } };
    const Z = (id, name, extra) => db.collection('stock_zones').doc(id).set(Object.assign({ name, order: 10, active: true, createdAt: ts, updatedAt: ts }, extra || {}));
    await Z('zone-a-definir', 'À définir', { order: 0, system: true });
    await Z('zone-armoire-a3', 'Armoire A3', { order: 10 });
    await Z('zone-atelier', 'Atelier', { order: 20 });
    await db.collection('stock_families').doc('fam-electricite').set({ name: 'Électricité', order: 10, active: true, color: '#3B82F6', icon: 'bolt', createdAt: ts, updatedAt: ts });
    const P = (id, d) => db.collection('products').doc(id).set(Object.assign({ qty: 4, minQty: 1, lastCheckAt: ts }, d));
    await P('a1', { name: 'Disjoncteur', familyId: 'fam-electricite', category: 'Électricité', zoneId: 'zone-armoire-a3', location: 'Armoire A3' });
    await P('a2', { name: 'Contacteur', familyId: 'fam-electricite', category: 'Électricité', zoneId: 'zone-armoire-a3', location: 'Armoire A3' });
    await P('u1', { name: 'Fusible', category: 'Électricité', location: 'Armoire A3' });          // non classé, même libellé
    await P('u2', { name: 'Bornier', category: 'Électricité', location: 'armoire a3 ' });        // non classé, variante
    await P('t1', { name: 'Courroie', zoneId: 'zone-atelier', location: 'Atelier' });
    await P('r1', { name: 'Tuile', location: 'Toit' });
    await P('r2', { name: 'Gouttière', location: 'toit' });
    await P('c1', { name: 'Vanne', location: 'Cave' });
    // Anciens inventaires (format sans zoneId) : un validé, un en cours.
    await db.collection('stock_checks').doc('ck-old-done').set({ location: 'Armoire A3', status: 'done', checkedProducts: 7, productsToOrder: 1, totalProducts: 7, userName: 'Ancien', createdAt: old, updatedAt: old, items: [] });
    await db.collection('stock_checks').doc('ck-old-run').set({ location: 'Cave', status: 'in_progress', checkedProducts: 0, productsToOrder: 0, totalProducts: 1, userName: 'Ancien', createdAt: old, updatedAt: old, draftCounts: {} });
  });
  await ev(() => MX.Auth.selectUser('sophie')); await wait(150);
  await ev(() => { document.getElementById('pin-input').value = '9999'; });
  await ev(async () => { await MX.Auth.confirmPin(); }); await wait(900); await clean();
  return { ctx, page, ev, wait, clean, errors };
}

(async () => {
  const browser = await chromium.launch();

  // ═════════════════════════ Mobile 390 px : M1, M2, M3 ═════════════════════════
  const S = await boot(browser, { w: 390, h: 844, mobile: true });
  const { ev, wait, clean } = S;
  const snapshot = () => ev(async () => {
    const out = {};
    for (const c of ['products', 'stock_checks']) for (const d of (await window.__mockDb.collection(c).get()).docs) out[c + '/' + d.id] = d.data();
    return JSON.parse(JSON.stringify(out));
  });
  const checks = () => ev(async () => (await window.__mockDb.collection('stock_checks').get()).docs.map(d => Object.assign({ id: d.id }, d.data())));
  const body = () => ev(() => (document.getElementById('m-body') || {}).innerText || '');
  const leaveCheck = async () => {
    // Abandon via l'interface (fenêtre de confirmation), retour à l'inventaire.
    const id = await ev(() => { const c = (MX.state.stockChecks || []).filter(x => x.status === 'in_progress' && x.id !== 'ck-old-run'); return c.length ? c[0].id : null; });
    if (id) { await ev((i) => MX.Pages.Orders._cancelCheck(i), id); await wait(150); await ev(() => { const b = Array.from(document.querySelectorAll('.modal-btn')).find(x => /Abandonner/.test(x.textContent)); if (b) b.click(); }); await wait(400); }
    await ev(() => MX.Pages.Orders._goTab('inventaire')); await wait(250); await clean();
  };
  await ev(() => { MX.showPage('orders'); MX.Pages.Orders._goTab('inventaire'); }); await wait(500); await clean();
  ok('0.1 Responsable connectée, données de test chargées', await ev(() => (MX.state.products || []).length === 8 && (MX.state.stockZones || []).length === 3 && (MX.state.stockChecks || []).length === 2));
  const before = await snapshot();

  // ── M2 : cartes d'inventaire ──
  const card = (k) => ev((k) => { const e = document.querySelector('.stk2-zone[data-zone-key="' + k + '"]'); return e ? e.querySelector('small').textContent : null; }, k);
  const realScope = (k) => ev((k) => MX.Pages.Orders._scopeInfo(k), k);
  const cLoc = await card('loc:Armoire A3'), cZone = await card('zone-armoire-a3'), cVar = await card('loc:armoire a3 ');
  ok('M2.1 Carte « Armoire A3 » (ancien emplacement) : 3 art. dont 2 déjà classés = périmètre réel', /^3 art\. \(dont 2 déjà classés\)/.test(cLoc || '') && (await realScope('loc:Armoire A3')).total === 3, cLoc);
  ok('M2.2 Carte zone « Armoire A3 » : 2 art. ; variante « armoire a3 » : 1 art.', /^2 art\./.test(cZone || '') && /^1 art\./.test(cVar || ''), [cZone, cVar]);
  ok('M2.3 Ancien inventaire validé : dernier inventaire affiché sur la carte, nombre enregistré (7 art.) inchangé dans l\'historique',
    /dernier : /.test(cLoc || '') && await ev(() => Array.from(document.querySelectorAll('.stk2-hist')).some(b => /Armoire A3/.test(b.textContent) && /7 art\./.test(b.textContent))));

  // ── M1 : anciennes étiquettes QR ──
  await ev(() => MX.Pages.Orders._onScanResult('MX-ZONE:Armoire A3')); await wait(300);
  const m1 = await ev(() => ({ title: (document.getElementById('m-title') || {}).textContent || '', keys: Array.from(document.querySelectorAll('#m-body [data-scan-key]')).map(b => b.getAttribute('data-scan-key') + ' | ' + b.querySelector('small').textContent) }));
  ok('M1.1 Ancienne étiquette « MX-ZONE:Armoire A3 » + articles non classés : choix proposé (zone, ancien emplacement, variante)',
    m1.keys.length === 3 && /^zone-armoire-a3 \| 2 art\./.test(m1.keys[0]) && /^loc:Armoire A3 \| 3 art\. · 1 à classer \+ 2 déjà classés/.test(m1.keys[1]) && /^loc:armoire a3  \| 1 art\. · 1 à classer/.test(m1.keys[2]), m1);
  ok('M1.2 Aucun inventaire créé tant qu\'aucun choix n\'est fait', (await checks()).length === 2);
  await ev(() => MX.closeModal()); await wait(100);
  await ev(() => MX.Pages.Orders._onScanResult('MX-ZONE:zone-armoire-a3')); await wait(300);
  ok('M1.3 Étiquette V1 (identifiant) de la même zone : même choix', await ev(() => document.querySelectorAll('#m-body [data-scan-key]').length === 3));
  await ev(() => document.querySelector('#m-body [data-scan-key="loc:Armoire A3"]').click()); await wait(600); await clean();
  const ckL = (await checks()).find(c => c.status === 'in_progress' && c.id !== 'ck-old-run');
  ok('M1.4 Choix « ancien emplacement » : inventaire par libellé, 3 articles (non classé compris) = nombre annoncé',
    !!ckL && ckL.location === 'Armoire A3' && !ckL.zoneId && ckL.totalProducts === 3 && await ev(() => document.querySelectorAll('.stk-check-input').length === 3), ckL);
  await leaveCheck();
  await ev(() => MX.Pages.Orders._onScanResult('MX-ZONE:zone-armoire-a3')); await wait(300);
  await ev(() => document.querySelector('#m-body [data-scan-key="zone-armoire-a3"]').click()); await wait(600); await clean();
  const ckZ = (await checks()).find(c => c.status === 'in_progress' && c.id !== 'ck-old-run');
  ok('M1.5 Choix « zone » : inventaire par zone (2 articles classés)', !!ckZ && ckZ.zoneId === 'zone-armoire-a3' && ckZ.totalProducts === 2, ckZ);
  await leaveCheck();
  await ev(() => MX.Pages.Orders._onScanResult('MX-ZONE:TOIT')); await wait(300);
  const m6 = await ev(() => Array.from(document.querySelectorAll('#m-body [data-scan-key]')).map(b => b.getAttribute('data-scan-key')));
  ok('M1.6 Sans zone du même nom, deux variantes « Toit » / « toit » : choix (plus de variante ignorée)', JSON.stringify(m6.slice().sort()) === JSON.stringify(['loc:Toit', 'loc:toit']), m6);
  await ev(() => MX.closeModal()); await wait(100);
  const n0 = (await checks()).length;
  await ev(() => MX.Pages.Orders._onScanResult('MX-ZONE:Atelier')); await wait(600); await clean();
  const ckA = (await checks()).find(c => c.status === 'in_progress' && c.zoneId === 'zone-atelier');
  ok('M1.7 Zone sans ancien emplacement homonyme : inventaire direct, sans fenêtre (inchangé)', !!ckA && (await checks()).length === n0 + 1 && !(await body()).includes('Quel inventaire'));
  await leaveCheck();

  // ── M2 : ancien inventaire EN COURS (format sans zoneId) ──
  await ev(() => MX.Pages.Orders._resumeCheck('ck-old-run')); await wait(400); await clean();
  ok('M2.4 Ancien inventaire en cours repris : périmètre par libellé (1 article « Cave »)', await ev(() => document.querySelectorAll('.stk-check-input').length === 1));
  await ev(() => { MX.Pages.Orders._goTab('inventaire'); }); await wait(200);
  const after = await snapshot();
  const changed = Object.keys(before).filter(k => k.indexOf('products/') === 0 || k === 'stock_checks/ck-old-done' || k === 'stock_checks/ck-old-run').filter(k => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  ok('M1.8 / M2.5 Articles et anciens inventaires strictement inchangés (classement, quantités, compteurs)', changed.length === 0, changed);

  // ── M3 : sélection et filtres ──
  await ev(() => { MX.Pages.Orders._goTab('articles'); }); await wait(300); await clean();
  const selN = () => ev(() => { const e = document.querySelector('#stx-selbar .stx-selbar-n b'); return e ? +e.textContent : null; });
  let moved = null;
  await ev(() => { window.__mvIds = null; const o = MX.Pages.StockTax.bulkMove; window.__bm = o; MX.Pages.StockTax.bulkMove = function (ids) { window.__mvIds = ids.slice(); }; });
  await ev(() => MX.Pages.Orders._setArtLoc('zone-atelier')); await wait(200);
  await ev(() => MX.Pages.Orders._toggleSelMode()); await wait(200);
  await ev(() => MX.Pages.Orders._selAll()); await wait(150);
  ok('M3.1 Filtre « Atelier » : « Tout » sélectionne les articles affichés (1)', await selN() === 1);
  await ev(() => MX.Pages.Orders._setArtLoc('zone-armoire-a3')); await wait(250);
  ok('M3.2 Changement de filtre : l\'article masqué quitte la sélection (compteur 0, « Déplacer » inactif)', await selN() === 0 && await ev(() => Array.from(document.querySelectorAll('#stx-selbar button')).find(b => /Déplacer/.test(b.textContent)).disabled));
  await ev(() => MX.Pages.Orders._selAll()); await wait(150);
  const nZone = await selN();
  await ev(() => MX.Pages.Orders._onArtSearch('disj')); await wait(200);
  ok('M3.3 Recherche pendant la sélection : compteur mis à jour (' + nZone + ' → 1)', nZone >= 2 && await selN() === 1, [nZone, await selN()]);
  await ev(() => MX.Pages.Orders._selMove()); await wait(150);
  moved = await ev(() => window.__mvIds);
  ok('M3.4 « Déplacer » ne transmet que l\'article affiché (a1)', JSON.stringify(moved) === JSON.stringify(['a1']), moved);
  await ev(() => MX.Pages.Orders._onArtSearch('')); await wait(150);
  ok('M3.5 Recherche effacée : les articles retirés ne reviennent pas en silence dans la sélection', await selN() === 1);
  await ev(() => { MX.Pages.StockTax.bulkMove = window.__bm; MX.Pages.Orders._toggleSelMode(); MX.Pages.Orders._setArtLoc(''); }); await wait(200);
  ok('M3.6 Aucune JS error (mobile)', S.errors.length === 0, S.errors);
  await S.ctx.close();

  // ═════════════════════════ M10 : zones tactiles, mobile et bureau ═════════════════════════
  for (const vp of [{ w: 390, h: 844, mobile: true, n: 'mobile 390 px' }, { w: 1280, h: 900, mobile: false, n: 'bureau 1280 px' }]) {
    const B = await boot(browser, vp);
    const e = B.ev, w = B.wait;
    // Zone tactile : 4 points à ±21 px du centre (et le centre) atteignent
    // l'élément (pseudo-élément d'extension compris).
    const audit = (sel) => e((sel) => Array.from(document.querySelectorAll(sel)).filter(x => x.offsetParent !== null || getComputedStyle(x).position === 'fixed').map(x => {
      x.scrollIntoView({ block: 'center', inline: 'nearest' });
      const r = x.getBoundingClientRect(), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const pts = [[cx, cy], [cx, cy - 21], [cx, cy + 21], [cx - 21, cy], [cx + 21, cy]];
      let by = '';
      const hit = pts.every(([px, py]) => { const t = document.elementFromPoint(px, py); const good = !!t && (t === x || x.contains(t) || (t.closest && t.closest('label') === x)); if (!good && !by) by = t ? (t.tagName + '.' + String(t.className).split(' ')[0] + '@' + Math.round(px) + ',' + Math.round(py)) : 'rien@' + Math.round(px) + ',' + Math.round(py); return good; });
      return { t: (x.getAttribute('aria-label') || x.innerText || x.className).trim().slice(0, 24), w: Math.round(r.width), h: Math.round(r.height), hit, by };
    }).filter(x => !x.hit), sel);
    // La fenêtre « Nouveautés » de version (hors sujet) peut apparaître à tout
    // moment pendant le test : retirée avant chaque mesure.
    const T = async (label, sel) => { await B.clean(); const bad = await audit(sel); ok('M10 [' + vp.n + '] ' + label + ' : zones tactiles ≥ 44 × 44 px', bad.length === 0, bad.slice(0, 6)); };
    await e(() => { MX.showPage('orders'); MX.Pages.Orders._goTab('articles'); }); await w(400); await B.clean();
    await T('en-tête « Familles et zones », bandeau, puces de filtre', '.stx-hdr-btn, .stx-banner button, .stk2-chips .stk2-chip');
    ok('M10 [' + vp.n + '] puces de filtre : visuel inchangé (36 px de haut)', await e(() => Array.from(document.querySelectorAll('.stk2-chips .stk2-chip')).every(c => Math.round(c.getBoundingClientRect().height) === 36)));
    await e(() => MX.Pages.Orders._toggleSelMode()); await w(200);
    await T('sélection (lignes, barre)', '#stk2-list [role=checkbox], #stx-selbar button');
    await e(() => MX.Pages.Orders._toggleSelMode()); await w(100);
    await e(() => MX.Pages.StockTax.open('family')); await w(300);
    await T('fenêtre Familles', '#m-body button, #m-body select, #m-body input, .modal-btn');
    await e(() => MX.Pages.StockTax.open('zone')); await w(300);
    await T('fenêtre Zones (ordre, lignes, onglets)', '#m-body button, .modal-btn');
    ok('M10 [' + vp.n + '] fenêtre Zones : nom de zone toujours lisible (≥ 120 px)', await e(() => Array.from(document.querySelectorAll('#m-body .stx-row-main')).every(b => b.getBoundingClientRect().width >= 120)));
    await e(() => MX.Pages.StockTax.editRef('family', 'fam-electricite')); await w(300);
    await T('édition famille (couleurs, icônes)', '#m-body .stx-sw, #m-body .stx-ic, #m-body input, .modal-btn');
    ok('M10 [' + vp.n + '] pastille de couleur : visuel 30 px dans une cible de 44 px', await e(() => { const s = document.querySelector('.stx-sw'); const cs = getComputedStyle(s); return Math.round(s.getBoundingClientRect().width) === 44 && (44 - 2 * parseFloat(cs.paddingLeft) - 2 * parseFloat(cs.borderLeftWidth)) === 30; }));
    await e(() => MX.closeModal()); await w(100);
    await e(() => MX.Pages.StockTax.migrate()); await w(400);
    await T('assistant de migration (choix)', '#m-body select, #m-body label.stx-check, #m-body button, .modal-btn');
    await e(() => MX.closeModal()); await w(100);
    await e(() => MX.Pages.StockTax.bulkMove(['a1'], () => {})); await w(300);
    await T('déplacement groupé', '#m-body select, #m-body button, #m-body input, .modal-btn');
    await e(() => MX.closeModal()); await w(100);
    await e(() => MX.Pages.Orders._openFamPicker()); await w(300);
    await T('choix de famille', '#m-body button, .modal-btn');
    await e(() => MX.closeModal()); await w(100);
    await e(() => MX.Pages.Orders._goTab('inventaire')); await w(300); await B.clean();
    await T('cartes de zone (inventaire)', '.stk2-zone');
    await e(() => MX.Pages.Orders._onScanResult('MX-ZONE:Armoire A3')); await w(300);
    await T('choix d\'inventaire (ancienne étiquette)', '#m-body button, .modal-btn');
    await e(() => MX.closeModal());
    ok('M10 [' + vp.n + '] aucune JS error', B.errors.length === 0, B.errors);
    await B.ctx.close();
  }

  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
