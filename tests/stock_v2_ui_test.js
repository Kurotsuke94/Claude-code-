// Tests d'INTERFACE — refonte Stock v2 (orders.js), avec tests/mock-firebase.js
// (aucun réseau, aucune donnée de production). Serveur statique attendu sur
// 127.0.0.1:8811.   node tests/stock_v2_ui_test.js
// Playwright : PLAYWRIGHT_REQUIRE_PATH, sinon chemin Linux habituel.
//
// Couvre : 3 vues (+ Gérer responsables) ; recherche sans perte de focus ;
// filtres ; ajout / retrait technicien avec article, quantité actuelle et
// nouvelle quantité affichés avant confirmation ; retrait impossible sous
// zéro ; correction réservée au responsable ; conflit de saisie simultanée
// (quantité changée entre-temps) ; historique des mouvements ; inventaire
// (mouvement « inventaire » seulement en cas d'écart) ; fiche article sans
// modification directe de la quantité ; création avec quantité initiale
// tracée ; anciens identifiants d'onglets ; carte « Stock critique » ;
// affichage Android / iOS / PC (cibles ≥ 44 px, pas de défilement horizontal).
const path = require('path');
const { chromium, devices } = require(process.env.PLAYWRIGHT_REQUIRE_PATH || '/opt/node22/lib/node_modules/playwright');
const BASE = 'http://127.0.0.1:8811';
const MOCK_FB = path.join(__dirname, 'mock-firebase.js');
const SEED = path.join(__dirname, 'gst_seed.js');

let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (240s)'); process.exit(1); }, 240000);

async function boot(browser, ctxOpts) {
  const ctx = await browser.newContext(Object.assign({ serviceWorkers: 'block' }, ctxOpts || {}));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript({ path: MOCK_FB });
  await page.addInitScript({ path: SEED });
  await page.route('**://*.gstatic.com/**', r => r.abort());
  await page.route('**://*.googleapis.com/**', r => r.abort());
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  await page.evaluate(async () => { await window.__seedGst(); });
  await page.waitForTimeout(300);
  await page.evaluate(() => { const o = document.getElementById('ver-modal-overlay'); if (o) o.remove(); });
  return { ctx, page, errors };
}
async function login(page, id, pin) {
  await page.evaluate((u) => MX.Auth.selectUser(u), id);
  await page.waitForTimeout(150);
  await page.evaluate((p) => { document.getElementById('pin-input').value = p; }, pin);
  await page.evaluate(async () => { await MX.Auth.confirmPin(); });
  await page.waitForTimeout(700);
  await page.evaluate(() => { const o = document.getElementById('ver-modal-overlay'); if (o) o.remove(); });
}
// Invitation aux notifications push (#notif-onboard) et fenêtre de version :
// apparaissent après la connexion, fermées comme le ferait l'utilisateur.
async function closeOverlays(page) {
  await page.evaluate(() => { ['notif-onboard', 'ver-modal-overlay'].forEach(id => { const o = document.getElementById(id); if (o) o.remove(); }); });
}
async function seedProducts(page) {
  await page.evaluate(async () => {
    const db = window.__mockDb;
    // Les produits d'exemple créés au démarrage (db.js, base vide) sont retirés.
    for (const d of (await db.collection('products').get()).docs) await db.collection('products').doc(d.id).delete();
    const ts = { seconds: Date.now() / 1000 - 86400, toDate() { return new Date(Date.now() - 86400000); } };
    await db.collection('products').doc('p1').set({ name: 'Ampoule E27', ref: 'AMP-1', qty: 5, minQty: 2, maxQty: 12, location: 'Armoire A', supplier: 'Elec+', lastCheckAt: ts });
    await db.collection('products').doc('p2').set({ name: 'Gants latex', ref: 'GNT', qty: '1', minQty: 3, location: 'Réserve', lastCheckAt: ts });
    await db.collection('products').doc('p3').set({ name: 'Filtre CTA', ref: 'F-20', qty: 10, minQty: 2, maxQty: 10, location: 'Armoire A', lastCheckAt: ts });
    await db.collection('products').doc('p4').set({ name: 'Papier A4', ref: 'PAP', qty: 0, minQty: 5, location: 'Réserve' });
    await db.collection('orders').doc('o1').set({ number: 'CMD-001', status: 'pending', user: 'Sophie', createdAt: ts, items: [] });
  });
  await page.waitForTimeout(300);
}
const movs = (page) => page.evaluate(async () => (await window.__mockDb.collection('stock_movements').get()).docs.map(d => d.data()));
const prod = (page, id) => page.evaluate(async (id) => (await window.__mockDb.collection('products').doc(id).get()).data(), id);
const txt = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : null; }, sel);

(async () => {
  const browser = await chromium.launch();

  // ════════ TECHNICIEN (Kevin) — Android (Pixel 7) ════════
  console.log('\n--- 1. Technicien — navigation et liste (Android, Pixel 7) ---');
  let { ctx, page, errors } = await boot(browser, devices['Pixel 7']);
  await login(page, 'kevin', '1111');
  await seedProducts(page);
  await page.evaluate(() => MX.showPage('orders'));
  await page.waitForTimeout(400);
  ok('1.1 Page Stock v2 affichée', await page.evaluate(() => !!document.querySelector('.stk2 .stk2-list')));
  const views = await page.evaluate(() => Array.from(document.querySelectorAll('.stk2-nav-btn')).map(b => b.dataset.view));
  ok('1.2 Technicien : 3 vues (Articles, Inventaire, Commandes), pas de « Gérer »', JSON.stringify(views) === '["articles","inventaire","commandes"]', views);
  ok('1.3 4 articles, triés par nom', JSON.stringify(await page.evaluate(() => Array.from(document.querySelectorAll('.stk2-row-name')).map(e => e.textContent.replace(' non contrôlé', '').trim()))) === '["Ampoule E27","Filtre CTA","Gants latex","Papier A4"]');
  ok('1.4 Quantité visible immédiatement (Ampoule = 5)', await page.evaluate(() => document.querySelector('.stk2-row[data-pid="p1"] .stk2-qty b').textContent === '5'));
  ok('1.5 Ancien produit à quantité texte "1" affiché 1, signalé en stock faible', await page.evaluate(() => { const r = document.querySelector('.stk2-row[data-pid="p2"]'); return r.querySelector('.stk2-qty b').textContent === '1' && r.classList.contains('stk2-row--low'); }));
  ok('1.6 Retrait désactivé à 0 (Papier)', await page.evaluate(() => document.querySelector('.stk2-row[data-pid="p4"] [data-act="retrait"]').disabled));
  await page.evaluate(() => MX.Pages.Orders._setArtFilter('low'));
  ok('1.7 Filtre « Stock faible » : Gants + Papier', (await page.evaluate(() => document.querySelectorAll('.stk2-row').length)) === 2);
  await page.evaluate(() => { MX.Pages.Orders._setArtFilter('all'); MX.Pages.Orders._setArtLoc('Armoire A'); });
  ok('1.8 Puce d\'emplacement « Armoire A » : 2 articles', (await page.evaluate(() => document.querySelectorAll('.stk2-row').length)) === 2);
  await page.evaluate(() => MX.Pages.Orders._setArtLoc(''));
  // Toucher réel au centre du champ (page.click bloque sur certains postes Windows).
  const q = await page.evaluate(() => { const r = document.getElementById('stk2-q').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await closeOverlays(page);
  await page.touchscreen.tap(q.x, q.y);
  await page.keyboard.type('gan', { delay: 30 });
  ok('1.9 Recherche « gan » : 1 article, le champ garde le focus (clavier mobile)', (await page.evaluate(() => document.querySelectorAll('.stk2-row').length)) === 1 && (await page.evaluate(() => document.activeElement && document.activeElement.id)) === 'stk2-q');
  await page.evaluate(() => { MX.Pages.Orders._onArtSearch(''); MX.Pages.Orders._rerender(); });

  console.log('\n--- 2. Ajout / retrait (technicien) ---');
  const plus = await page.evaluate(() => { const r = document.querySelector('.stk2-row[data-pid="p1"] [data-act="ajout"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; });
  ok('2.1 Bouton + accessible au doigt (≥ 44 × 44 px)', plus.w >= 44 && plus.h >= 44, plus);
  await closeOverlays(page);
  ok('2.1b Le bouton + est bien l\'élément touché (aucun calque devant)', await page.evaluate((p) => { const e = document.elementFromPoint(p.x, p.y); return !!(e && e.closest('[data-act="ajout"]')); }, plus));
  await page.touchscreen.tap(plus.x, plus.y);
  await page.waitForTimeout(300);
  ok('2.2 Fenêtre de saisie : article + quantité actuelle → nouvelle quantité', /Ampoule E27/.test(await txt(page, '#m-body')) && /Stock actuel 5/.test(await txt(page, '#stk2-mv-prev')) && /Nouveau stock 6/.test(await txt(page, '#stk2-mv-prev')), await txt(page, '#stk2-mv-prev'));
  const segs = await page.evaluate(() => Array.from(document.querySelectorAll('.stk2-seg-btn')).map(b => b.dataset.type));
  ok('2.3 Technicien : Ajouter / Retirer seulement (pas de Corriger)', JSON.stringify(segs) === '["ajout","retrait"]', segs);
  await page.evaluate(() => MX.Pages.Orders._mvStep(1));
  ok('2.4 Bouton + de la fenêtre : 5 → 7', /Nouveau stock 7/.test(await txt(page, '#stk2-mv-prev')));
  ok('2.5 Rien n\'est écrit avant confirmation', (await movs(page)).length === 0 && (await prod(page, 'p1')).qty === 5);
  await page.evaluate(() => MX.Pages.Orders._mvConfirm());
  await page.waitForTimeout(400);
  let m = await movs(page), p1 = await prod(page, 'p1');
  ok('2.6 Confirmé : quantité 7 et un mouvement « ajout » +2 (5 → 7), auteur Kevin', p1.qty === 7 && m.length === 1 && m[0].type === 'ajout' && m[0].qtyBefore === 5 && m[0].qtyAfter === 7 && m[0].delta === 2 && m[0].byName === 'Kevin' && m[0].byUserId === 'kevin', m);
  ok('2.7 Produit rattaché au mouvement (lastMovementId)', !!p1.lastMovementId);
  ok('2.8 Fenêtre fermée, liste à jour (7)', !(await page.evaluate(() => document.getElementById('modal-bg').classList.contains('show'))) && (await page.evaluate(() => document.querySelector('.stk2-row[data-pid="p1"] .stk2-qty b').textContent)) === '7');
  await page.evaluate(() => MX.Pages.Orders._openMove('p1', 'retrait'));
  await page.evaluate(() => MX.Pages.Orders._mvInput('10'));
  ok('2.9 Retrait de 10 sur 7 : message clair, confirmation désactivée', /Impossible de retirer 10/.test(await txt(page, '#stk2-mv-prev')) && (await page.evaluate(() => document.getElementById('stk2-mv-ok').disabled)));
  await page.evaluate(() => MX.Pages.Orders._mvInput('3'));
  await page.evaluate(() => { document.getElementById('stk2-mv-reason').value = 'Chambre 12'; MX.Pages.Orders._mvReason('Chambre 12'); });
  await page.evaluate(() => MX.Pages.Orders._mvConfirm());
  await page.waitForTimeout(400);
  m = await movs(page);
  ok('2.10 Retrait −3 (7 → 4) avec motif', (await prod(page, 'p1')).qty === 4 && m.some(x => x.type === 'retrait' && x.delta === -3 && x.reason === 'Chambre 12'));
  await page.evaluate(() => MX.Pages.Orders._openMove('p1', 'correction'));
  ok('2.11 Technicien : « Corriger » refusé (aucune fenêtre)', !(await page.evaluate(() => document.getElementById('modal-bg').classList.contains('show') && !!document.getElementById('stk2-mv-val'))));

  console.log('\n--- 3. Saisie simultanée (autre appareil) ---');
  await page.evaluate(() => MX.Pages.Orders._openMove('p1', 'ajout'));
  await page.evaluate(async () => { await window.__mockDb.collection('products').doc('p1').update({ qty: 9 }); });
  await page.evaluate(() => MX.Pages.Orders._mvConfirm());
  await page.waitForTimeout(400);
  ok('3.1 Quantité changée entre-temps : rien écrit, message explicite', (await prod(page, 'p1')).qty === 9 && /changé entre-temps/.test(await txt(page, '#stk2-mv-err')), await txt(page, '#stk2-mv-err'));
  ok('3.2 Nouvelle quantité réaffichée (9 → 10) avant reconfirmation', /Stock actuel 9/.test(await txt(page, '#stk2-mv-prev')) && /Nouveau stock 10/.test(await txt(page, '#stk2-mv-prev')));
  await page.evaluate(() => MX.Pages.Orders._mvConfirm());
  await page.waitForTimeout(400);
  ok('3.3 Reconfirmé : 10', (await prod(page, 'p1')).qty === 10);

  console.log('\n--- 4. Fiche article et historique ---');
  await page.evaluate(() => MX.Pages.Orders._openArticle('p1'));
  await page.waitForTimeout(400);
  const hist = await page.evaluate(() => Array.from(document.querySelectorAll('#stk2-art-movs .stk2-mov-delta')).map(e => e.textContent));
  ok('4.1 Derniers mouvements visibles, du plus récent au plus ancien (+1, −3, +2)', JSON.stringify(hist) === '["+1","-3","+2"]', hist);
  ok('4.2 Technicien : pas de « Modifier la fiche » ni « Corriger »', !/Modifier la fiche|Corriger/.test(await txt(page, '#m-body')));
  await page.evaluate(() => MX.closeModal());

  console.log('\n--- 5. Inventaire ---');
  await page.evaluate(() => MX.Pages.Orders._goTab('inventaire'));
  ok('5.1 Vue Inventaire : nouvel inventaire + historique', /Nouvel inventaire/.test(await txt(page, '.stk2')) && /Derniers inventaires/.test(await txt(page, '.stk2')));
  await page.evaluate(() => MX.Pages.Orders._startCheck('Armoire A', 'location'));
  await page.waitForTimeout(400);
  await page.fill('.stk-check-input[data-pid="p1"]', '4');
  await page.fill('.stk-check-input[data-pid="p3"]', '10');
  await page.evaluate(() => MX.Pages.Orders._validateCheck());
  await page.waitForTimeout(500);
  m = await movs(page);
  const inv = m.filter(x => x.type === 'inventaire');
  ok('5.2 Mouvement « inventaire » uniquement pour l\'écart (Ampoule 10 → 4), rattaché à l\'état des lieux', inv.length === 1 && inv[0].productId === 'p1' && inv[0].qtyBefore === 10 && inv[0].qtyAfter === 4 && !!inv[0].checkId, inv);
  ok('5.3 Quantités inventoriées appliquées (p1 = 4, p3 = 10)', (await prod(page, 'p1')).qty === 4 && (await prod(page, 'p3')).qty === 10);
  const items = await page.evaluate(async () => { const c = (await window.__mockDb.collection('stock_checks').get()).docs[0]; return (await window.__mockDb.collection('stock_checks').doc(c.id).collection('items').get()).docs.map(d => d.data()); });
  ok('5.4 Lignes d\'inventaire inchangées (pas de champ technique qtyBefore)', items.length === 2 && items.every(i => !('qtyBefore' in i) && typeof i.countedQty === 'number'));

  console.log('\n--- 6. Commandes ---');
  await page.evaluate(() => MX.Pages.Orders._goTab('commandes'));
  const ord = await page.evaluate(() => Array.from(document.querySelectorAll('.stk2-ord b')).map(e => e.textContent));
  ok('6.1 Articles à commander listés (besoin le plus fort d\'abord)', ord.length >= 2 && ord.indexOf('Ampoule E27') >= 0, ord);
  ok('6.2 Technicien : statut / suppression de commande masqués', await page.evaluate(() => !document.querySelector('.ord-hist-upd') && !document.querySelector('.ord-hist-del')));
  ok('6.3 Ancien onglet « products » → vue Articles pour un technicien', await page.evaluate(() => { MX.showOrdersTab('products'); return true; }) && await page.waitForTimeout(300).then(() => page.evaluate(() => !!document.querySelector('.stk2-nav-btn.on[data-view="articles"]'))));
  ok('6.4 Menu latéral Stock : 3 entrées pour un technicien', (await page.evaluate(() => Array.from(document.querySelectorAll('.sx-item.sx-sub')).filter(b => /showOrdersTab/.test(b.getAttribute('onclick') || '')).length)) === 3);
  const noHScroll = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  ok('6.5 Android : aucun défilement horizontal', noHScroll);
  ok('6.6 Aucune erreur JavaScript (technicien, Android)', errors.length === 0, errors);
  await ctx.close();

  // ════════ RESPONSABLE (Sophie) — iPhone 13 ════════
  console.log('\n--- 7. Responsable — correction, fiche, création (iOS, iPhone 13) ---');
  ({ ctx, page, errors } = await boot(browser, devices['iPhone 13']));
  await login(page, 'sophie', '9999');
  await seedProducts(page);
  await page.evaluate(() => MX.showPage('orders'));
  await page.waitForTimeout(400);
  const v2 = await page.evaluate(() => Array.from(document.querySelectorAll('.stk2-nav-btn')).map(b => b.dataset.view));
  ok('7.1 Responsable : vue « Gérer » en plus', JSON.stringify(v2) === '["articles","inventaire","commandes","gerer"]', v2);
  ok('7.2 Bouton flottant « Ajouter un article »', await page.evaluate(() => !!document.querySelector('.stk2-fab')));
  await page.evaluate(() => MX.Pages.Orders._openMove('p3', 'correction'));
  ok('7.3 Correction : quantité actuelle pré-remplie (10)', (await page.evaluate(() => document.getElementById('stk2-mv-val').value)) === '10');
  await page.evaluate(() => MX.Pages.Orders._mvInput('10'));
  ok('7.4 Correction identique : refusée', await page.evaluate(() => document.getElementById('stk2-mv-ok').disabled));
  await page.evaluate(() => MX.Pages.Orders._mvInput('7'));
  await page.evaluate(() => MX.Pages.Orders._mvConfirm());
  await page.waitForTimeout(400);
  m = await movs(page);
  ok('7.5 Correction 10 → 7 tracée (auteur Sophie)', (await prod(page, 'p3')).qty === 7 && m.some(x => x.type === 'correction' && x.qtyBefore === 10 && x.qtyAfter === 7 && x.byName === 'Sophie'));
  await page.evaluate(() => MX.Pages.Orders._openProdModal('p1'));
  ok('7.6 Fiche : quantité en lecture seule + lien « Corriger le stock »', await page.evaluate(() => document.getElementById('prod-qty').disabled && /Corriger le stock/.test(document.getElementById('m-body').innerText)));
  await page.evaluate(() => { document.getElementById('prod-name').value = 'Ampoule E27 LED'; document.getElementById('prod-minqty').value = '3'; MX.Pages.Orders._saveProd('p1'); });
  await page.waitForTimeout(400);
  p1 = await prod(page, 'p1');
  ok('7.7 Fiche enregistrée sans toucher la quantité (5)', p1.name === 'Ampoule E27 LED' && p1.minQty === 3 && p1.qty === 5 && p1.ref === 'AMP-1', p1);
  await page.evaluate(() => MX.Pages.Orders._openProdModal(null));
  await page.evaluate(() => { document.getElementById('prod-name').value = 'Joint torique'; document.getElementById('prod-qty').value = '4'; document.getElementById('prod-loc').value = 'Réserve'; MX.Pages.Orders._saveProd(null); });
  await page.waitForTimeout(400);
  const created = await page.evaluate(async () => (await window.__mockDb.collection('products').get()).docs.map(d => Object.assign({ id: d.id }, d.data())).find(p => p.name === 'Joint torique'));
  m = await movs(page);
  ok('7.8 Création à 4 : article + mouvement « Création de l\'article » 0 → 4', created && created.qty === 4 && m.some(x => x.productId === created.id && x.type === 'correction' && x.qtyBefore === 0 && x.qtyAfter === 4), created);
  await page.evaluate(() => MX.showOrdersTab('movements'));
  await page.waitForTimeout(500);
  ok('7.9 Gérer › Mouvements : historique global', (await page.evaluate(() => document.querySelectorAll('.stk2-movs .stk2-mov').length)) >= 2);
  await page.evaluate(() => MX.showOrdersTab('products'));
  await page.waitForTimeout(300);
  ok('7.10 Ancien onglet « products » → Gérer › Fiches articles (responsable)', await page.evaluate(() => !!document.querySelector('.stk2-nav-btn.on[data-view="gerer"]') && !!document.getElementById('stk-prod-q')));
  await page.evaluate(() => MX.showOrdersTab('locations'));
  await page.waitForTimeout(200);
  await page.evaluate(() => { const b = Array.from(document.querySelectorAll('button')).find(x => /Voir les articles/.test(x.textContent)); b && b.click(); });
  await page.waitForTimeout(300);
  ok('7.11 Emplacements › « Voir les articles » ouvre la liste filtrée (correctif bouton cassé)', await page.evaluate(() => !!document.querySelector('.stk2-nav-btn.on[data-view="articles"]') && document.querySelectorAll('.stk2-chip--loc.on').length === 1 && !/Tous les emplacements/.test(document.querySelector('.stk2-chip--loc.on').textContent)));
  await page.evaluate(() => MX.Pages.Orders._goTab('commandes'));
  ok('7.12 Responsable : statut et suppression de commande disponibles', await page.evaluate(() => !!document.querySelector('.ord-hist-upd') && !!document.querySelector('.ord-hist-del')));
  ok('7.13 iOS : aucun défilement horizontal', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  ok('7.14 Aucune erreur JavaScript (responsable, iOS)', errors.length === 0, errors);
  await ctx.close();

  // ════════ RESPONSABLE — PC + carte « Stock critique » ════════
  console.log('\n--- 8. PC (1366 px) + carte « Stock critique » ---');
  ({ ctx, page, errors } = await boot(browser, { viewport: { width: 1366, height: 820 } }));
  await login(page, 'alban', '8888');
  await seedProducts(page);
  await page.evaluate(() => MX.showPage('orders'));
  await page.waitForTimeout(400);
  ok('8.1 PC : page Stock v2, 4 vues', (await page.evaluate(() => document.querySelectorAll('.stk2-nav-btn').length)) === 4);
  ok('8.2 PC : aucun défilement horizontal', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  const crit = await page.evaluate(() => { const el = Array.from(document.querySelectorAll('.dxp-section, [class*="dxp"]')).find(e => /Stock critique/.test(e.textContent)); return el ? el.textContent.replace(/\s+/g, ' ').slice(0, 300) : null; });
  ok('8.3 Carte « Stock critique » affichée (Gants 1/3, Papier 0/5) — correctif qty/minQty', !!crit && /Gants latex/.test(crit) && /Papier A4/.test(crit) && !/Ampoule/.test(crit), crit);
  ok('8.4 Aucune erreur JavaScript (PC)', errors.length === 0, errors);
  await ctx.close();

  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
