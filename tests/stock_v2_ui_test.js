// Tests d'INTERFACE — refonte Stock v2 (orders.js), avec tests/mock-firebase.js
// (aucun réseau, aucune donnée de production). Serveur statique attendu sur
// 127.0.0.1:8811.   node tests/stock_v2_ui_test.js
// Playwright : PLAYWRIGHT_REQUIRE_PATH, sinon chemin Linux habituel.
//
// Refonte UX : une entrée « Stock » au menu ; onglets Stock / Inventaire /
// Commandes (+ Historique responsables, D4) ; boutons Entrée / Sortie,
// sélecteur d'article, raccourcis, motifs (D6) ; filtre Emplacement ; bon de
// commande = lignes cochées, quantité unifiée (D2), PDF bloqué / échec
// d'enregistrement (D7) ; réception de bon partielle, 2e réception,
// interruption + reprise sans doublon, clôture administrative (D3) ;
// 375 px ; nouveaux affichages rendus comme texte.
// Couvre aussi : recherche sans perte de focus ;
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
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (480s)'); process.exit(1); }, 480000);

async function boot(browser, ctxOpts) {
  const ctx = await browser.newContext(Object.assign({ serviceWorkers: 'block' }, ctxOpts || {}));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript({ path: MOCK_FB });
  await page.addInitScript({ path: SEED });
  // L'invitation aux notifications push (#notif-onboard) peut apparaître à tout
  // moment après la connexion et intercepter un toucher : masquée pendant ce
  // test (fonction indépendante du stock).
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      const st = document.createElement('style'); st.textContent = '#notif-onboard{display:none!important}'; document.head.appendChild(st);
    });
  });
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
  // D4 : historique des mouvements réservé aux responsables (interface). La
  // vérification de l'ordre (+1, −3, +2) est faite côté responsable (7.5b).
  ok('4.1 Technicien : fiche article SANS « Derniers mouvements » (D4, interface)', await page.evaluate(() => !document.getElementById('stk2-art-movs') && !/Derniers mouvements/.test(document.getElementById('m-body').innerText)));
  ok('4.1b Technicien : fiche avec Sortie / Entrée et stock actuel 10', /Stock actuel 10/.test(await txt(page, '#m-body')) && /Sortie/.test(await txt(page, '#m-body')) && /Entrée/.test(await txt(page, '#m-body')));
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
  ok('5.3b Validation faite par la fonction serveur commitStockCheck (aucune écriture directe du navigateur)', await page.evaluate(() => (window.__mockFnCalls || []).indexOf('commitStockCheck') >= 0));
  ok('5.4 Lignes d\'inventaire inchangées (pas de champ technique qtyBefore)', items.length === 2 && items.every(i => !('qtyBefore' in i) && typeof i.countedQty === 'number'));

  console.log('\n--- 5b. Double appui sur « Valider » avec réseau lent (correctif P1) ---');
  await page.evaluate(() => {
    window.__toasts = [];
    const t = MX.toast; MX.toast = function (m, err) { window.__toasts.push({ m: String(m), err: !!err }); return t.apply(this, arguments); };
    window.__mockFnDelay = 1500;
  });
  await page.evaluate(() => MX.Pages.Orders._startCheck('Réserve', 'location'));
  await page.waitForTimeout(400);
  await page.fill('.stk-check-input[data-pid="p2"]', '2');
  await page.fill('.stk-check-input[data-pid="p4"]', '6');
  await closeOverlays(page);
  const callsBefore = await page.evaluate(() => (window.__mockFnCalls || []).filter(n => n === 'commitStockCheck').length);
  const vb = await page.evaluate(() => { const r = document.getElementById('stk-check-validate').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await page.touchscreen.tap(vb.x, vb.y);
  await page.touchscreen.tap(vb.x, vb.y);                               // 2e appui rapide
  await page.evaluate(() => MX.Pages.Orders._validateCheck());          // 3e appel direct (au cas où le bouton n'aurait pas bloqué)
  await page.waitForTimeout(300);
  ok('5b.1 Pendant l\'appel : bouton désactivé avec indicateur « Validation en cours… »', await page.evaluate(() => { const b = document.getElementById('stk-check-validate'); return !!b && b.disabled && /Validation en cours/.test(b.textContent); }));
  ok('5b.2 « Terminer plus tard » désactivé pendant l\'appel', await page.evaluate(() => document.getElementById('stk-check-later').disabled));
  await page.waitForTimeout(1800);
  const callsAfter = await page.evaluate(() => (window.__mockFnCalls || []).filter(n => n === 'commitStockCheck').length);
  ok('5b.3 [1] Trois appuis rapides → UN SEUL appel serveur', callsAfter - callsBefore === 1, callsAfter - callsBefore);
  const toasts = await page.evaluate(() => window.__toasts);
  ok('5b.4 Un seul message, de réussite, aucune erreur de seconde validation', toasts.length === 1 && !toasts[0].err && /validé/.test(toasts[0].m), toasts);
  ok('5b.5 Écran quitté normalement (vue Articles)', await page.evaluate(() => !!document.querySelector('.stk2-nav-btn.on[data-view="articles"]')));
  // Échec relançable : bouton réactivé, saisie conservée.
  await page.evaluate(() => { window.__mockFnDelay = 300; window.__toasts = []; });
  await page.evaluate(() => MX.Pages.Orders._startCheck('Réserve', 'location'));
  await page.waitForTimeout(400);
  await page.fill('.stk-check-input[data-pid="p2"]', '3');
  await page.evaluate(() => { const db = MX.DB; const o = db.commitStockCheck; db.commitStockCheck = function () { db.commitStockCheck = o; return Promise.reject(Object.assign(new Error('Réseau indisponible'), { code: 'functions/unavailable' })); }; });
  await page.evaluate(() => MX.Pages.Orders._validateCheck());
  await page.waitForTimeout(300);
  ok('5b.6 Échec réseau : bouton réactivé, saisie conservée, relance possible', await page.evaluate(() => { const b = document.getElementById('stk-check-validate'); const i = document.querySelector('.stk-check-input[data-pid="p2"]'); return !!b && !b.disabled && i && i.value === '3'; }));
  await page.evaluate(() => MX.Pages.Orders._validateCheck());
  await page.waitForTimeout(800);
  ok('5b.7 Relance après échec : validée', await page.evaluate(() => !!document.querySelector('.stk2-nav-btn.on[data-view="articles"]')));

  console.log('\n--- 5c. Validation interrompue : reprise depuis la vue Inventaire ---');
  await page.evaluate(async () => {
    window.__mockFnDelay = 300;
    await window.__mockDb.collection('stock_checks').doc('cint').set({ status: 'committing', location: 'Armoire A', commitRunId: 'f'.repeat(24), commitTotal: 250, commitProcessed: 150,
      commitLeaseUntil: 0, createdAt: { seconds: Date.now() / 1000 - 3600, toDate() { return new Date(Date.now() - 3600000); } }, userName: 'Jordan' });
  });
  await page.waitForTimeout(400);
  await page.evaluate(() => MX.Pages.Orders._goTab('inventaire'));
  await page.waitForTimeout(200);
  const banner = await txt(page, '.stk2-interrupted[data-check="cint"]');
  ok('5c.1 Bandeau : zone, date de création, 150 / 250 produits traités, bouton « Reprendre la validation »', /Armoire A/.test(banner) && /créé le/.test(banner) && /150 \/ 250 produits déjà traités/.test(banner) && /Reprendre la validation/.test(banner), banner);
  ok('5c.2 Aucune ressaisie demandée (pas de formulaire de quantités)', await page.evaluate(() => !document.querySelector('.stk-check-input')));
  const resumeCallsBefore = await page.evaluate(() => (window.__mockFnCalls || []).filter(n => n === 'commitStockCheck').length);
  await page.evaluate(() => { document.querySelector('[data-resume="cint"]').click(); document.querySelector('[data-resume="cint"]') && document.querySelector('[data-resume="cint"]').click(); });
  await page.waitForTimeout(100);
  ok('5c.3 Pendant la reprise : bouton désactivé (« Reprise… »)', await page.evaluate(() => { const b = document.querySelector('[data-resume="cint"]'); return !!b && b.disabled && /Reprise/.test(b.textContent); }));
  await page.waitForTimeout(700);
  ok('5c.4 Reprise appelée avec l\'identifiant d\'exécution EXISTANT, une seule fois malgré deux appuis',
    (await page.evaluate(() => window.__lastResume && window.__lastResume.runId === 'f'.repeat(24)))
    && (await page.evaluate(() => (window.__mockFnCalls || []).filter(n => n === 'commitStockCheck').length)) - resumeCallsBefore === 1);
  ok('5c.5 État des lieux validé, bandeau retiré', (await page.evaluate(async () => (await window.__mockDb.collection('stock_checks').doc('cint').get()).data().status)) === 'done' && !(await page.evaluate(() => !!document.querySelector('.stk2-interrupted[data-check="cint"]'))));
  await page.evaluate(async () => {
    await window.__mockDb.collection('stock_checks').doc('czone').set({ status: 'committing', location: 'Armoire A', commitRunId: 'e'.repeat(24), commitTotal: 300, commitProcessed: 150, commitLeaseUntil: 0,
      commitError: { kind: 'zone', message: 'Ligne étrangère à cet état des lieux : « Ampoule E27 ».', products: ['Ampoule E27'] }, createdAt: { seconds: Date.now() / 1000 } });
  });
  await page.waitForTimeout(300);
  ok('5c.6 Erreur de zone affichée avec la consigne (remettre le produit, puis reprendre)', /Ligne étrangère/.test(await txt(page, '.stk2-interrupted[data-check="czone"]')) && /Remettez le produit dans sa zone/.test(await txt(page, '.stk2-interrupted[data-check="czone"]')));
  await page.evaluate(() => { window.__mockFnDelay = 0; });

  console.log('\n--- 5d. Entrée / Sortie depuis les grands boutons, emplacement, inventaire − / + (technicien) ---');
  await page.evaluate(() => { MX.closeModal(); MX.Pages.Orders._goTab('articles'); });
  await page.waitForTimeout(200);
  const io = await page.evaluate(() => Array.from(document.querySelectorAll('.stk2-io-btn')).map(b => { const r = b.getBoundingClientRect(); return { io: b.dataset.io, t: b.innerText.trim(), h: r.height, w: r.width }; }));
  ok('5d.1 Deux grands boutons « Entrée » et « Sortie » en tête de liste (≥ 44 px)', io.length === 2 && io[0].io === 'ajout' && /Entrée/.test(io[0].t) && io[1].io === 'retrait' && /Sortie/.test(io[1].t) && io.every(b => b.h >= 44 && b.w >= 44), io);
  ok('5d.2 Couleurs distinctes Entrée / Sortie', await page.evaluate(() => getComputedStyle(document.querySelector('.stk2-io-btn--in')).color !== getComputedStyle(document.querySelector('.stk2-io-btn--out')).color));
  const ob = await page.evaluate(() => { const r = document.querySelector('.stk2-io-btn--out').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await closeOverlays(page);
  await page.touchscreen.tap(ob.x, ob.y);
  await page.waitForTimeout(300);
  ok('5d.3 Sélecteur « Sortie » ouvert au toucher, curseur dans la recherche', /Sortie de stock/.test(await txt(page, '#m-title')) && (await page.evaluate(() => document.activeElement && document.activeElement.id)) === 'stk2-pick-q');
  await page.keyboard.type('filt', { delay: 20 });
  const pr = await page.evaluate(() => Array.from(document.querySelectorAll('#stk2-pick-list .stk2-pick-row')).map(b => b.dataset.pid));
  ok('5d.4 Recherche « filt » : seul « Filtre CTA » proposé, focus conservé', JSON.stringify(pr) === '["p3"]' && (await page.evaluate(() => document.activeElement && document.activeElement.id)) === 'stk2-pick-q', pr);
  await page.evaluate(() => document.querySelector('#stk2-pick-list .stk2-pick-row[data-pid="p3"]').click());
  await page.waitForTimeout(200);
  ok('5d.5 Article choisi : fenêtre « Sortie de stock », type Sortie actif, stock actuel 10', /Sortie de stock/.test(await txt(page, '#m-title')) && (await page.evaluate(() => !!document.querySelector('.stk2-seg-btn.on[data-type="retrait"]'))) && /Stock actuel 10/.test(await txt(page, '#stk2-mv-prev')));
  await page.evaluate(() => document.querySelector('.stk2-quick-btn[data-step="5"]').click());
  ok('5d.6 Raccourci +5 : 1 + 5 = 6 → nouveau stock 4', (await page.evaluate(() => document.getElementById('stk2-mv-val').value)) === '6' && /Nouveau stock 4/.test(await txt(page, '#stk2-mv-prev')));
  const rs = await page.evaluate(() => Array.from(document.querySelectorAll('.stk2-reason')).map(b => b.dataset.reason));
  ok('5d.7 Motifs proposés (D6) : Intervention, Réception, Retour, Casse ou perte, Autre', JSON.stringify(rs) === JSON.stringify(['Intervention', 'Réception', 'Retour', 'Casse ou perte', 'Autre']), rs);
  await page.evaluate(() => { const b = document.querySelector('.stk2-reason[data-reason="Retour"]'); b.click(); b.click(); });
  ok('5d.8 Motif : un second appui le retire', await page.evaluate(() => !document.querySelector('.stk2-reason.on')));
  await page.evaluate(() => { document.querySelector('.stk2-reason[data-reason="Intervention"]').click(); const i = document.getElementById('stk2-mv-reason'); i.value = 'chambre 3'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  ok('5d.9 Motif choisi signalé (Intervention, aria-pressed)', await page.evaluate(() => { const b = document.querySelector('.stk2-reason.on'); return !!b && b.dataset.reason === 'Intervention' && b.getAttribute('aria-pressed') === 'true'; }));
  await page.evaluate(() => MX.Pages.Orders._mvConfirm());
  await page.waitForTimeout(400);
  m = await movs(page);
  const so = m.filter(x => x.productId === 'p3' && x.type === 'retrait');
  ok('5d.10 Sortie enregistrée : retrait −6 (10 → 4), motif « Intervention — chambre 3 »', (await prod(page, 'p3')).qty === 4 && so.length === 1 && so[0].delta === -6 && so[0].reason === 'Intervention — chambre 3', so);
  await page.evaluate(async () => { await window.__mockDb.collection('products').doc('p4').update({ qty: 0 }); });
  await page.waitForTimeout(200);
  await page.evaluate(() => MX.Pages.Orders._openPicker('retrait'));
  await page.waitForTimeout(150);
  ok('5d.11 Sélecteur : article utilisé en premier (« récent ») ; article à 0 non sélectionnable en sortie', await page.evaluate(() => { const rows = Array.from(document.querySelectorAll('#stk2-pick-list .stk2-pick-row')); const p4 = rows.find(r => r.dataset.pid === 'p4'); return rows[0].dataset.pid === 'p3' && /récent/.test(rows[0].innerText) && !!p4 && p4.disabled; }));
  await page.evaluate(() => { MX.closeModal(); MX.Pages.Orders._openPicker('ajout'); });
  await page.waitForTimeout(150);
  ok('5d.12 Sélecteur « Entrée » : article à 0 sélectionnable', await page.evaluate(() => { const r = document.querySelector('#stk2-pick-list .stk2-pick-row[data-pid="p4"]'); return !!r && !r.disabled && /Entrée de stock/.test(document.getElementById('m-title').innerText); }));
  await page.evaluate(() => MX.Pages.Orders._pickChoose('p4'));
  ok('5d.12b Fenêtre « Entrée de stock », type Entrée actif', /Entrée de stock/.test(await txt(page, '#m-title')) && (await page.evaluate(() => !!document.querySelector('.stk2-seg-btn.on[data-type="ajout"]'))));
  await page.evaluate(() => MX.Pages.Orders._mvConfirm());
  await page.waitForTimeout(400);
  ok('5d.13 Entrée sans motif ni commentaire : ajout +1 (0 → 1), motif vide', (await prod(page, 'p4')).qty === 1 && (await movs(page)).some(x => x.productId === 'p4' && x.type === 'ajout' && x.delta === 1 && x.reason === ''));
  await page.evaluate(() => MX.Pages.Orders._openLocPicker());
  const locs = await page.evaluate(() => Array.from(document.querySelectorAll('.stk2-pick-row[data-loc]')).map(b => b.dataset.loc));
  ok('5d.14 Emplacements proposés dans une liste (plus de rangée d\'une puce par emplacement)', JSON.stringify(locs) === '["Armoire A","Réserve"]' && (await page.evaluate(() => document.querySelectorAll('.stk2-chip--loc').length)) === 0 && (await page.evaluate(() => document.querySelectorAll('.stk2-chips').length)) === 1, locs);
  await page.evaluate(() => document.querySelector('.stk2-pick-row[data-loc="Réserve"]').click());
  await page.waitForTimeout(200);
  ok('5d.15 Emplacement choisi : une puce active (Réserve), 2 articles', (await page.evaluate(() => document.querySelectorAll('.stk2-chip--loc.on').length)) === 1 && /Réserve/.test(await txt(page, '.stk2-chip--loc.on')) && (await page.evaluate(() => document.querySelectorAll('.stk2-row').length)) === 2);
  await page.evaluate(() => document.querySelector('.stk2-chip--loc.on').click());
  await page.waitForTimeout(150);
  ok('5d.16 Puce retirée d\'un appui : tous les articles', (await page.evaluate(() => document.querySelectorAll('.stk2-row').length)) === 4);
  await page.evaluate(() => MX.Pages.Orders._goTab('inventaire'));
  await page.waitForTimeout(150);
  const zones = await page.evaluate(() => Array.from(document.querySelectorAll('.stk2-zone')).map(z => z.dataset.zone + '|' + z.innerText.replace(/\s+/g, ' ')));
  ok('5d.17 Inventaire : zones en cartes avec date du dernier inventaire (+ « Tous les articles »), plus de liste déroulante', zones.length === 3 && /^Armoire A\|.*dernier/.test(zones[0]) && /^Réserve\|/.test(zones[1]) && /^__all__\|Tous les articles/.test(zones[2]) && (await page.evaluate(() => !document.getElementById('stk-manual-loc'))), zones);
  await page.evaluate(() => document.querySelector('.stk2-zone[data-zone="Réserve"]').click());
  await page.waitForTimeout(400);
  await page.evaluate(() => { MX.Pages.Orders._ckStep('p2', 1); MX.Pages.Orders._ckStep('p2', 1); MX.Pages.Orders._ckStep('p2', -1); });
  ok('5d.18 Inventaire : boutons − / + (vide → 1) et progression mise à jour', (await page.evaluate(() => document.querySelector('.stk-check-input[data-pid="p2"]').value)) === '1' && /1 \/ 2 produits saisis/.test(await txt(page, '#stk-check-progress')));
  const ckb = await page.evaluate(() => { const r = document.querySelector('.stk-check-row[data-pid="p2"] .stk2-cstep').getBoundingClientRect(); return { w: r.width, h: r.height }; });
  ok('5d.18b Boutons − / + de l\'inventaire ≥ 44 px', ckb.w >= 44 && ckb.h >= 44, ckb);
  await page.evaluate(() => MX.Pages.Orders._checkLater());
  await page.waitForTimeout(400);
  ok('5d.19 « Terminer plus tard » : reste sur Inventaire, bandeau « Reprendre », brouillon enregistré', await page.evaluate(async () => {
    const ip = (await window.__mockDb.collection('stock_checks').get()).docs.map(d => d.data()).filter(c => c.status === 'in_progress');
    return !!document.querySelector('.stk2-nav-btn.on[data-view="inventaire"]') && /en cours/.test(document.querySelector('.stk-resume-banner:not(.stk2-interrupted)').innerText) && ip.length === 1 && (ip[0].draftCounts || {}).p2 === '1';
  }));

  console.log('\n--- 6. Commandes ---');
  await page.evaluate(() => MX.Pages.Orders._goTab('commandes'));
  const ord = await page.evaluate(() => Array.from(document.querySelectorAll('.stk2-ord b')).map(e => e.textContent));
  ok('6.1 Articles à commander listés (besoin le plus fort d\'abord)', ord.length >= 2 && ord.indexOf('Ampoule E27') >= 0, ord);
  ok('6.2 Technicien : statut / suppression de commande masqués', await page.evaluate(() => !document.querySelector('.ord-hist-upd') && !document.querySelector('.ord-hist-del')));
  ok('6.3 Ancien onglet « products » → vue Articles pour un technicien', await page.evaluate(() => { MX.showOrdersTab('products'); return true; }) && await page.waitForTimeout(300).then(() => page.evaluate(() => !!document.querySelector('.stk2-nav-btn.on[data-view="articles"]'))));
  ok('6.4 Menu latéral : UNE seule entrée « Stock » (D1), plus de groupe ni de sous-entrées', await page.evaluate(() => {
    const it = document.querySelectorAll('.sx-item[data-page="orders"]');
    return it.length === 1 && /^Stock$/.test(it[0].innerText.trim()) && !document.querySelector('[data-group="stock"]')
      && Array.from(document.querySelectorAll('.sx-item.sx-sub')).filter(b => /showOrdersTab/.test(b.getAttribute('onclick') || '')).length === 0;
  }));

  console.log('\n--- 6b. Bon de commande : sélection, quantités, PDF, enregistrement (technicien) ---');
  await page.evaluate(() => MX.Pages.Orders._goTab('commandes'));
  await page.waitForTimeout(200);
  const lines0 = await page.evaluate(() => Array.from(document.querySelectorAll('.stk2-ord')).map(r => ({ pid: r.dataset.pid, on: r.querySelector('.stk2-ord-chk').checked, q: r.querySelector('.stk2-ord-qty').value })));
  ok('6b.1 Articles à commander pré-cochés ; quantité proposée = Maximum − stock (p4 : 2×5 − 1 = 9 ; p1 : 12 − 4 = 8 ; p2 : 2×3 − 3 = 3)', lines0.length === 4 && lines0.every(l => l.on) && lines0.find(l => l.pid === 'p4').q === '9' && lines0.find(l => l.pid === 'p1').q === '8' && lines0.find(l => l.pid === 'p2').q === '3', lines0);
  ok('6b.2 Plus de panneau à 4 cases (Rupture / Sous le seuil / Sous recommandé / Sélection manuelle)', await page.evaluate(() => !document.getElementById('pdf-inc-rupture') && !document.getElementById('pdf-inc-manual') && !/Sous recommandé|Sélection manuelle/.test(document.querySelector('.stk2').innerText)));
  await page.evaluate(() => { const c = document.querySelector('.stk2-ord[data-pid="p2"] .stk2-ord-chk'); c.checked = false; c.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.waitForTimeout(100);
  await page.evaluate(() => { const i = document.querySelector('.stk2-ord[data-pid="p1"] .stk2-ord-qty'); i.value = '3'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  ok('6b.3 Ligne décochée + quantité modifiée : le bouton annonce 3 articles', (await page.evaluate(() => document.querySelector('#stk2-pdf-btn .ord-pdf-cnt').textContent)) === '3');
  const pdf1 = await page.evaluate(async () => {
    const before = (await window.__mockDb.collection('orders').get()).size;
    const fr = document.createElement('iframe'); fr.style.display = 'none'; document.body.appendChild(fr); fr.contentWindow.print = function () {};
    const o = window.open; window.open = function () { return fr.contentWindow; };
    try { MX.Pages.Orders._generatePDF(); } finally { window.open = o; }
    await new Promise(r => setTimeout(r, 700));
    const d = fr.contentWindow.document;
    return { before, rows: Array.from(d.querySelectorAll('tbody tr')).map(tr => Array.from(tr.children).map(td => td.textContent)), title: d.title, head: Array.from(d.querySelectorAll('thead th')).map(t => t.textContent),
      orders: (await window.__mockDb.collection('orders').get()).docs.map(x => Object.assign({ id: x.id }, x.data())) };
  });
  const pnames = pdf1.rows.map(r => r[1]);
  ok('6b.4 PDF = exactement les lignes cochées (« Gants latex » décoché : exclu) — correctif sélection ignorée', pnames.length === 3 && pnames.indexOf('Gants latex') < 0 && pnames.indexOf('Ampoule E27') >= 0 && pnames.indexOf('Papier A4') >= 0, pnames);
  ok('6b.5 PDF : quantité modifiée (Ampoule = 3), colonne « Maximum » (plus « Recommandé »)', (pdf1.rows.find(r => r[1] === 'Ampoule E27') || [])[6] === '3' && pdf1.head.indexOf('Maximum') >= 0 && pdf1.head.indexOf('Recommandé') < 0, pdf1.head);
  const newO = pdf1.orders.find(o => o.number === pdf1.title);
  ok('6b.6 Bon enregistré une fois ; numéro CMD-AAMMJJ-XXXX identique au PDF ; en attente ; auteur Kevin', pdf1.orders.length === pdf1.before + 1 && !!newO && /^CMD-\d{6}-[A-Z0-9]{4}$/.test(newO.number) && newO.status === 'pending' && newO.user === 'Kevin', pdf1.orders.map(o => o.number));
  ok('6b.7 Lignes du bon : quantité saisie, Maximum, aucun champ « recQty » ajouté', !!newO && newO.items.length === 3 && newO.items.find(i => i.id === 'p1').need === 3 && newO.items.find(i => i.id === 'p1').maxQty === 12 && newO.items.every(i => !('recQty' in i)), newO && newO.items);
  await page.waitForTimeout(300);
  ok('6b.8 Articles du bon signalés « en commande » dans la liste Stock (pas les autres)', await page.evaluate(() => { MX.Pages.Orders._goTab('articles'); return /en commande/.test(document.querySelector('.stk2-row[data-pid="p1"]').innerText) && !/en commande/.test(document.querySelector('.stk2-row[data-pid="p2"]').innerText); }));
  await page.evaluate(() => MX.Pages.Orders._goTab('commandes'));
  const blk = await page.evaluate(async () => {
    const before = (await window.__mockDb.collection('orders').get()).size;
    const o = window.open; window.open = function () { return null; };
    try { MX.Pages.Orders._generatePDF(); } finally { window.open = o; }
    await new Promise(r => setTimeout(r, 300));
    return { before, after: (await window.__mockDb.collection('orders').get()).size, title: document.getElementById('m-title').innerText, body: document.getElementById('m-body').innerText, retry: !!document.getElementById('stk2-pdf-retry') };
  });
  ok('6b.9 Fenêtre bloquée : message clair + « Réessayer », AUCUN bon enregistré', blk.after === blk.before && /Fenêtre bloquée/.test(blk.title) && /Aucun bon n'a été enregistré/.test(blk.body) && blk.retry, blk);
  await page.evaluate(() => MX.closeModal());
  const sv = await page.evaluate(async () => {
    const before = (await window.__mockDb.collection('orders').get()).size;
    const db = MX.DB, orig = db.addOrder; const calls = [];
    db.addOrder = function (d, id) { calls.push(id); if (calls.length === 1) return Promise.reject(Object.assign(new Error('Réseau indisponible'), { code: 'unavailable' })); return orig.apply(db, arguments); };
    const fr = document.createElement('iframe'); fr.style.display = 'none'; document.body.appendChild(fr); fr.contentWindow.print = function () {};
    const o = window.open; window.open = function () { return fr.contentWindow; };
    try { MX.Pages.Orders._generatePDF(); } finally { window.open = o; }
    await new Promise(r => setTimeout(r, 400));
    const banner = document.querySelector('.stk2-pending-save[data-state="error"]');
    const bannerTxt = banner ? banner.innerText : null;
    const mid = (await window.__mockDb.collection('orders').get()).size;
    const rb = document.getElementById('stk2-save-retry'); if (rb) rb.click();
    await new Promise(r => setTimeout(r, 400));
    db.addOrder = orig;
    const docs = (await window.__mockDb.collection('orders').get()).docs;
    return { before, mid, after: docs.length, calls, bannerTxt, gone: !document.querySelector('.stk2-pending-save'), ids: docs.map(x => x.id), pdfTitle: fr.contentWindow.document.title };
  });
  ok('6b.10 Échec d\'enregistrement : bandeau persistant « non enregistré » avec la cause + « Réessayer » ; rien d\'écrit', sv.mid === sv.before && /non enregistré/.test(sv.bannerTxt || '') && /Réseau indisponible/.test(sv.bannerTxt || ''), sv);
  ok('6b.11 Nouvel essai : MÊME identifiant, un seul bon ajouté, bandeau retiré', sv.calls.length === 2 && sv.calls[0] === sv.calls[1] && sv.after === sv.before + 1 && sv.ids.indexOf(sv.calls[0]) >= 0 && sv.gone, sv);
  await page.evaluate(async () => { await window.__mockDb.collection('products').doc('p3').update({ qty: 10 }); });
  await page.waitForTimeout(200);
  await page.evaluate(() => MX.Pages.Orders._ordAddToggle(true));
  await page.waitForTimeout(100);
  ok('6b.12 « Ajouter un autre article » : article non « à commander » proposé (Filtre CTA, stock = max)', await page.evaluate(() => !!document.querySelector('#stk2-ord-addlist .stk2-pick-row[data-pid="p3"]') && !document.querySelector('.stk2-ord[data-pid="p3"]')));
  await page.evaluate(() => document.querySelector('#stk2-ord-addlist .stk2-pick-row[data-pid="p3"]').click());
  await page.waitForTimeout(100);
  ok('6b.13 Article ajouté au bon : coché, quantité 1, mention « ajouté »', await page.evaluate(() => { const r = document.querySelector('.stk2-ord[data-pid="p3"]'); return !!r && r.querySelector('.stk2-ord-chk').checked && r.querySelector('.stk2-ord-qty').value === '1' && /ajouté/.test(r.innerText); }));
  ok('6b.14 Technicien : ni « Réceptionner », ni « Clôturer sans entrée de stock », ni statut / suppression', await page.evaluate(() => !document.querySelector('.ord-hist-rcv') && !document.querySelector('.ord-hist-close') && !document.querySelector('.ord-hist-upd') && !document.querySelector('.ord-hist-del')));
  ok('6b.15 Technicien : pas d\'onglet « Historique » ; ancien lien « movements » → vue Stock', await page.evaluate(() => { MX.showOrdersTab('movements'); return true; }) && await page.waitForTimeout(300).then(() => page.evaluate(() => !document.querySelector('[data-view="historique"]') && !!document.querySelector('.stk2-nav-btn.on[data-view="articles"]'))));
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
  ok('7.1 Responsable : onglet « Historique » en plus (vue « Gérer » supprimée)', JSON.stringify(v2) === '["articles","inventaire","commandes","historique"]', v2);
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
  // Historique de la fiche (D4 : responsables) — même vérification d'ordre
  // que l'ancienne assertion technicien 4.1 (+2, −3, +1 → affichés +1, −3, +2).
  for (const a of [['ajout', '2'], ['retrait', '3'], ['ajout', '1']]) {
    await page.evaluate((x) => { MX.Pages.Orders._openMove('p1', x[0]); MX.Pages.Orders._mvInput(x[1]); }, a);
    await page.evaluate(() => MX.Pages.Orders._mvConfirm());
    await page.waitForTimeout(350);
  }
  await page.evaluate(() => MX.Pages.Orders._openArticle('p1'));
  await page.waitForTimeout(400);
  const histR = await page.evaluate(() => Array.from(document.querySelectorAll('#stk2-art-movs .stk2-mov-delta')).map(e => e.textContent));
  ok('7.5b Responsable : derniers mouvements de la fiche, du plus récent au plus ancien (+1, −3, +2)', JSON.stringify(histR) === '["+1","-3","+2"]', histR);
  ok('7.5c Libellés Entrée / Sortie dans l\'historique', /Entrée/.test(await txt(page, '#stk2-art-movs')) && /Sortie/.test(await txt(page, '#stk2-art-movs')));
  await page.evaluate(() => MX.closeModal());
  await page.evaluate(() => MX.Pages.Orders._openProdModal('p1'));
  ok('7.6 Fiche : quantité en lecture seule + lien « Corriger le stock »', await page.evaluate(() => document.getElementById('prod-qty').disabled && /Corriger le stock/.test(document.getElementById('m-body').innerText)));
  await page.evaluate(() => { document.getElementById('prod-name').value = 'Ampoule E27 LED'; document.getElementById('prod-minqty').value = '3'; MX.Pages.Orders._saveProd('p1'); });
  await page.waitForTimeout(400);
  p1 = await prod(page, 'p1');
  ok('7.7 Fiche enregistrée sans toucher la quantité (5)', p1.name === 'Ampoule E27 LED' && p1.minQty === 3 && p1.qty === 5 && p1.ref === 'AMP-1', p1);
  ok('7.7b Ancien article modifié sans toucher aux menus : AUCUN classement écrit (reste « à classer », libellé intact — revue I3)', !p1.zoneId && !('familyId' in p1) && p1.location === 'Armoire A' && !p1.legacyLocation && !('taxAt' in p1), p1);
  await page.evaluate(() => MX.Pages.Orders._openProdModal(null));
  // Familles et Zones V1 : zone principale choisie dans une liste (ici,
  // création d'une nouvelle zone « Réserve » depuis la fiche).
  await page.evaluate(() => { document.getElementById('prod-name').value = 'Joint torique'; document.getElementById('prod-qty').value = '4'; const z = document.getElementById('prod-zone'); z.value = '__new__'; z.dispatchEvent(new Event('change')); document.getElementById('prod-zone-new').value = 'Réserve'; MX.Pages.Orders._saveProd(null); });
  await page.waitForTimeout(600);
  const created = await page.evaluate(async () => (await window.__mockDb.collection('products').get()).docs.map(d => Object.assign({ id: d.id }, d.data())).find(p => p.name === 'Joint torique'));
  m = await movs(page);
  ok('7.8 Création à 4 : article + mouvement « Création de l\'article » 0 → 4', created && created.qty === 4 && m.some(x => x.productId === created.id && x.type === 'correction' && x.qtyBefore === 0 && x.qtyAfter === 4), created);
  ok('7.8b Zone principale enregistrée (zoneId + libellé) et reprise dans le mouvement', created && created.zoneId === 'zone-reserve' && created.location === 'Réserve' && m.some(x => x.productId === created.id && x.zoneId === 'zone-reserve'), created);
  await page.evaluate(() => MX.showOrdersTab('movements'));
  await page.waitForTimeout(500);
  ok('7.9 Gérer › Mouvements : historique global', (await page.evaluate(() => document.querySelectorAll('.stk2-movs .stk2-mov').length)) >= 2);
  await page.evaluate(() => MX.showOrdersTab('products'));
  await page.waitForTimeout(300);
  ok('7.10 Ancien onglet « products » → vue Stock (vue « Gérer » supprimée, fiche via la liste)', await page.evaluate(() => !!document.querySelector('.stk2-nav-btn.on[data-view="articles"]') && !document.querySelector('[data-view="gerer"]') && !document.getElementById('stk-prod-q') && !!document.querySelector('.stk2-fab')));
  await page.evaluate(() => MX.showOrdersTab('locations'));
  await page.waitForTimeout(200);
  await page.evaluate(() => { MX.Pages.Orders._openLocPicker(); const b = document.querySelector('.stk2-pick-row[data-loc="Armoire A"]'); b && b.click(); });
  await page.waitForTimeout(300);
  ok('7.11 Ancien onglet « locations » → vue Stock ; filtre Emplacement « Armoire A » : puce active, 2 articles', await page.evaluate(() => !!document.querySelector('.stk2-nav-btn.on[data-view="articles"]') && document.querySelectorAll('.stk2-chip--loc.on').length === 1 && /Armoire A/.test(document.querySelector('.stk2-chip--loc.on').textContent) && document.querySelectorAll('.stk2-row').length === 2));
  await page.evaluate(() => MX.Pages.Orders._setArtLoc(''));
  await page.evaluate(() => MX.Pages.Orders._goTab('commandes'));
  ok('7.12 Responsable : statut et suppression de commande disponibles', await page.evaluate(() => !!document.querySelector('.ord-hist-upd') && !!document.querySelector('.ord-hist-del')));
  ok('7.12b Statut explicite (« Commandée », « En livraison ») au lieu du bouton cyclique ↻', await page.evaluate(() => { const b = Array.from(document.querySelectorAll('.ord-hist-row[data-order="o1"] .ord-hist-upd')).map(x => x.textContent.trim()); return JSON.stringify(b) === '["Commandée","En livraison"]' && !/↻/.test(document.querySelector('.ord-panel').innerText); }));
  await page.evaluate(() => document.querySelector('.ord-hist-row[data-order="o1"] .ord-hist-upd[data-status="ordered"]').click());
  await page.waitForTimeout(300);
  ok('7.12c « Commandée » : statut du bon mis à jour', (await page.evaluate(async () => (await window.__mockDb.collection('orders').doc('o1').get()).data().status)) === 'ordered');

  console.log('\n--- 7b. Réception de bon (responsable) : partielle, 2e réception, interruption + reprise, clôture administrative ---');
  await page.evaluate(async () => {
    const db = window.__mockDb;
    const ts = (h) => ({ seconds: Date.now() / 1000 - h * 3600, toDate() { return new Date(Date.now() - h * 3600000); } });
    await db.collection('orders').doc('o2').set({ number: 'CMD-002', status: 'ordered', user: 'Sophie', supplier: 'Elec+', comment: 'urgent', createdAt: ts(1),
      items: [{ id: 'p1', name: 'Ampoule E27', ref: 'AMP-1', location: 'Armoire A', qty: 1, minQty: 2, recQty: 4, need: 5 }, { id: 'p2', name: 'Gants latex', need: 4 }] });
    await db.collection('orders').doc('o3').set({ number: 'CMD-003', status: 'pending', user: 'Sophie', createdAt: ts(2), items: [{ id: 'p1', name: 'Ampoule E27', need: 1 }, { id: 'p2', name: 'Gants latex', need: 2 }, { id: 'p3', name: 'Filtre CTA', need: 3 }] });
    // Réception démarrée sur un AUTRE appareil puis interrompue : 1re ligne déjà passée.
    await db.collection('orders').doc('o4').set({ number: 'CMD-004', status: 'delivering', user: 'Sophie', createdAt: ts(3),
      items: [{ id: 'p1', name: 'Ampoule E27', need: 2 }, { id: 'pX', name: 'Article supprimé', need: 7 }, { id: 'p3', name: 'Filtre CTA', need: 1 }],
      receiving: { n: 1, lines: { p1: 2, pX: 7, p3: 1 }, by: 'Alban', byUserId: 'alban', startedAt: new Date().toISOString() } });
    await db.collection('stock_movements').doc('rcv-o4-1-p1').set({ productId: 'p1', productName: 'Ampoule E27', type: 'ajout', qtyBefore: 0, qtyAfter: 2, delta: 2, reason: 'Réception — CMD-004', byName: 'Alban', byUserId: 'alban', at: ts(0) });
    await db.collection('orders').doc('o5').set({ number: 'CMD-005', status: 'pending', user: 'Sophie', createdAt: ts(4), items: [{ id: 'p1', name: 'Ampoule E27', need: 9 }] });
  });
  await page.waitForTimeout(400);
  const o2Before = await page.evaluate(async () => (await window.__mockDb.collection('orders').doc('o2').get()).data());
  const snapQ = () => page.evaluate(async () => { const o = {}; (await window.__mockDb.collection('products').get()).docs.forEach(d => { o[d.id] = d.data().qty; }); return o; });
  const rcvMovs = () => page.evaluate(async () => (await window.__mockDb.collection('stock_movements').get()).docs.filter(d => /^rcv-/.test(d.id)).map(d => Object.assign({ id: d.id }, d.data())));
  const orderDoc = (id) => page.evaluate(async (id) => (await window.__mockDb.collection('orders').doc(id).get()).data(), id);
  const rcvDefaults = () => page.evaluate(() => Array.from(document.querySelectorAll('.stk2-rcv-row')).map(r => r.dataset.pid + '=' + (r.querySelector('.stk2-rcv-qty') || r.querySelector('.stk2-rcv-fixed')).textContent.trim() + (r.querySelector('.stk2-rcv-qty') ? r.querySelector('.stk2-rcv-qty').value : '')));
  await page.evaluate(() => MX.Pages.Orders._goTab('commandes'));
  await page.waitForTimeout(200);
  ok('7b.1 Bon CMD-002 : « Réceptionner » et « Clôturer sans entrée de stock » (responsable)', await page.evaluate(() => { const r = document.querySelector('.ord-hist-row[data-order="o2"]'); return !!r && !!r.querySelector('.ord-hist-rcv') && !!r.querySelector('.ord-hist-close'); }));
  ok('7b.2 Bon CMD-004 interrompu affiché en tête : « Réception interrompue » + « Reprendre la réception »', await page.evaluate(() => { const r = document.querySelector('.ord-hist-list .ord-hist-row'); return !!r && r.dataset.order === 'o4' && /Réception interrompue/.test(r.innerText) && /Reprendre la réception/.test(r.innerText); }));
  const q0 = await snapQ();
  await page.evaluate(() => document.querySelector('.ord-hist-row[data-order="o2"] .ord-hist-rcv').click());
  await page.waitForTimeout(200);
  let def = await rcvDefaults();
  ok('7b.3 Réception n° 1 : quantités proposées = reste à recevoir (5 et 4), « Clôturer » coché', JSON.stringify(def) === '["p1=5","p2=4"]' && await page.evaluate(() => document.getElementById('stk2-rcv-closechk').checked), def);
  await page.evaluate(() => { const i = document.querySelector('.stk2-rcv-row[data-pid="p1"] .stk2-rcv-qty'); i.value = '3'; i.dispatchEvent(new Event('input', { bubbles: true })); });
  ok('7b.4 Quantité réellement reçue modifiée (3 / 5) : « Clôturer » décoché automatiquement', !(await page.evaluate(() => document.getElementById('stk2-rcv-closechk').checked)));
  await page.evaluate(() => { MX.Pages.Orders._rcvConfirm(); MX.Pages.Orders._rcvConfirm(); });
  await page.waitForTimeout(900);
  let q1 = await snapQ(), rm = await rcvMovs(), o2 = await orderDoc('o2');
  ok('7b.5 Réception partielle (double appui) : +3 Ampoule, +4 Gants (quantité texte « 1 » → 5), UNE entrée par ligne (rcv-o2-1-p1, rcv-o2-1-p2)', q1.p1 === Number(q0.p1) + 3 && q1.p2 === Number(q0.p2) + 4 && JSON.stringify(rm.filter(x => /^rcv-o2-/.test(x.id)).map(x => x.id).sort()) === '["rcv-o2-1-p1","rcv-o2-1-p2"]' && rm.find(x => x.id === 'rcv-o2-1-p1').delta === 3 && rm.find(x => x.id === 'rcv-o2-1-p1').type === 'ajout', { q0, q1, ids: rm.map(x => x.id) });
  ok('7b.6 Entrée tracée : motif « Réception — CMD-002 », auteur Sophie', rm.find(x => x.id === 'rcv-o2-1-p1').reason === 'Réception — CMD-002' && rm.find(x => x.id === 'rcv-o2-1-p1').byName === 'Sophie');
  ok('7b.7 Bon : réception n° 1 suivie LIGNE PAR LIGNE (p1 : 3, p2 : 4), statut inchangé, plus de réception en cours', o2.receipts.length === 1 && o2.receipts[0].n === 1 && o2.receipts[0].kind === 'physical' && o2.receipts[0].lines.p1 === 3 && o2.receipts[0].lines.p2 === 4 && !o2.receiving && o2.status === 'ordered', o2);
  ok('7b.7b Liste : « 1 réception · reste 2 à recevoir »', /1 réception · reste 2 à recevoir/.test(await txt(page, '.ord-hist-row[data-order="o2"]')));
  await page.evaluate(() => MX.Pages.Orders._openReceive('o2'));
  def = await rcvDefaults();
  ok('7b.8 2e réception : seul le reste est proposé (p1 = 2, p2 = 0)', JSON.stringify(def) === '["p1=2","p2=0"]' && await page.evaluate(() => document.getElementById('stk2-rcv-closechk').checked), def);
  await page.evaluate(() => MX.Pages.Orders._rcvConfirm());
  await page.waitForTimeout(900);
  const q2 = await snapQ(); rm = await rcvMovs(); o2 = await orderDoc('o2');
  ok('7b.9 2e réception : UNIQUEMENT la nouvelle quantité (+2 Ampoule, Gants inchangé), identifiant rcv-o2-2-p1', q2.p1 === q1.p1 + 2 && q2.p2 === q1.p2 && JSON.stringify(rm.filter(x => /^rcv-o2-2-/.test(x.id)).map(x => x.id)) === '["rcv-o2-2-p1"]', { q1, q2, ids: rm.map(x => x.id) });
  ok('7b.10 Bon clôturé « Reçue » (reste 0) ; 2 réceptions ; données d\'origine intactes (numéro, auteur, fournisseur, commentaire, lignes, date)', o2.status === 'received' && o2.receipts.length === 2 && o2.receipts[1].lines.p1 === 2 && !('p2' in o2.receipts[1].lines)
    && ['number', 'user', 'supplier', 'comment', 'items', 'createdAt'].every(k => JSON.stringify(o2[k]) === JSON.stringify(o2Before[k])), o2);
  // Panne PONCTUELLE (une transaction échoue une fois) : la ligne est
  // rejouée automatiquement (identifiant stable), réception terminée.
  await page.evaluate(async () => { await window.__mockDb.collection('orders').doc('o6').set({ number: 'CMD-006', status: 'ordered', user: 'Sophie', createdAt: { seconds: Date.now() / 1000 - 9000 }, items: [{ id: 'p1', name: 'Ampoule E27', need: 1 }, { id: 'p3', name: 'Filtre CTA', need: 1 }] }); });
  await page.waitForTimeout(300);
  const q6a = await snapQ();
  await page.evaluate(() => { const db = window.__mockDb, orig = db.runTransaction; let n = 0; window.__restoreTx = () => { db.runTransaction = orig; }; db.runTransaction = function (fn) { n++; if (n === 2) return Promise.reject(Object.assign(new Error('Réseau indisponible'), { code: 'unavailable' })); return orig.call(db, fn); }; });
  await page.evaluate(() => { MX.Pages.Orders._openReceive('o6'); MX.Pages.Orders._rcvConfirm(); });
  await page.waitForTimeout(900);
  await page.evaluate(() => window.__restoreTx());
  const o6 = await orderDoc('o6'), q6b = await snapQ();
  ok('7b.10b Panne ponctuelle : ligne rejouée automatiquement, réception terminée, AUCUN doublon (+1 / +1)', q6b.p1 === Number(q6a.p1) + 1 && q6b.p3 === Number(q6a.p3) + 1 && o6.receipts && o6.receipts.length === 1 && !o6.receiving && JSON.stringify((await rcvMovs()).filter(x => /^rcv-o6-/.test(x.id)).map(x => x.id).sort()) === '["rcv-o6-1-p1","rcv-o6-1-p3"]', { q6a, q6b, o6 });
  // Panne PERSISTANTE sur la 2e ligne (échec à chaque essai) : interruption
  // signalée, lignes passées conservées, puis reprise : aucun doublon.
  // Transactions : 1 démarrage, 2 p1, 3 p2 (échec), 4 p3, 5 et 6 nouveaux essais de p2 (échec).
  const q3a = await snapQ();
  await page.evaluate(() => { const db = window.__mockDb, orig = db.runTransaction; let n = 0; window.__restoreTx = () => { db.runTransaction = orig; }; db.runTransaction = function (fn) { n++; if (n === 3 || n === 5 || n === 6) return Promise.reject(Object.assign(new Error('Réseau indisponible'), { code: 'unavailable' })); return orig.call(db, fn); }; });
  await page.evaluate(() => MX.Pages.Orders._openReceive('o3'));
  await page.evaluate(() => MX.Pages.Orders._rcvConfirm());
  await page.waitForTimeout(900);
  await page.evaluate(() => window.__restoreTx());
  let o3 = await orderDoc('o3'); const q3b = await snapQ(); rm = await rcvMovs();
  ok('7b.11 Interruption : lignes passées conservées (+1 Ampoule, +3 Filtre), ligne en échec non écrite, réception « en cours » enregistrée', q3b.p1 === q3a.p1 + 1 && q3b.p3 === q3a.p3 + 3 && q3b.p2 === q3a.p2 && !!o3.receiving && o3.receiving.n === 1 && !o3.receipts && JSON.stringify(rm.filter(x => /^rcv-o3-/.test(x.id)).map(x => x.id).sort()) === '["rcv-o3-1-p1","rcv-o3-1-p3"]', { q3a, q3b, o3 });
  ok('7b.12 Message d\'interruption explicite + bouton « Reprendre la réception »', /Réception interrompue/.test(await txt(page, '#stk2-rcv-err')) && /aucun doublon/.test(await txt(page, '#stk2-rcv-err')) && /Reprendre la réception/.test(await txt(page, '#stk2-rcv-ok')));
  await page.evaluate(() => MX.Pages.Orders._rcvCancel());
  await page.waitForTimeout(200);
  ok('7b.13 Après fermeture : bon signalé « Réception interrompue » avec « Reprendre la réception »', await page.evaluate(() => { const r = document.querySelector('.ord-hist-row[data-order="o3"]'); return !!r && /Réception interrompue/.test(r.innerText) && !!r.querySelector('.ord-hist-rcv') && !r.querySelector('.ord-hist-close'); }));
  await page.evaluate(() => document.querySelector('.ord-hist-row[data-order="o3"] .ord-hist-rcv').click());
  await page.waitForTimeout(200);
  def = await rcvDefaults();
  ok('7b.14 Reprise : quantités enregistrées au démarrage, non modifiables (1, 2, 3)', JSON.stringify(def) === '["p1=1","p2=2","p3=3"]' && await page.evaluate(() => !document.querySelector('.stk2-rcv-qty')), def);
  await page.evaluate(() => MX.Pages.Orders._rcvConfirm());
  await page.waitForTimeout(900);
  o3 = await orderDoc('o3'); const q3c = await snapQ(); rm = await rcvMovs();
  ok('7b.15 Reprise : seule la ligne manquante est ajoutée (+2 Gants) ; Ampoule et Filtre PAS rajoutés', q3c.p1 === q3b.p1 && q3c.p3 === q3b.p3 && q3c.p2 === q3b.p2 + 2, { q3b, q3c });
  ok('7b.16 Aucun doublon : 3 mouvements rcv-o3-1-*, réception n° 1 complète (1, 2, 3), bon clôturé', JSON.stringify(rm.filter(x => /^rcv-o3-/.test(x.id)).map(x => x.id).sort()) === '["rcv-o3-1-p1","rcv-o3-1-p2","rcv-o3-1-p3"]' && o3.receipts.length === 1 && JSON.stringify(o3.receipts[0].lines) === JSON.stringify({ p1: 1, p2: 2, p3: 3 }) && !o3.receiving && o3.status === 'received', o3);
  // Reprise d'une réception démarrée sur un autre appareil (ligne déjà passée + article supprimé).
  const q4a = await snapQ();
  await page.evaluate(() => { MX.Pages.Orders._openReceive('o4'); MX.Pages.Orders._rcvConfirm(); MX.Pages.Orders._rcvConfirm(); });
  await page.waitForTimeout(900);
  const o4 = await orderDoc('o4'); const q4b = await snapQ(); rm = await rcvMovs();
  ok('7b.17 Reprise d\'un autre appareil : ligne déjà passée (Ampoule) NON rejouée, Filtre +1, article supprimé ignoré sans bloquer', q4b.p1 === q4a.p1 && q4b.p3 === q4a.p3 + 1 && rm.filter(x => /^rcv-o4-/.test(x.id)).length === 2 && o4.receipts.length === 1 && JSON.stringify(o4.receipts[0].skipped) === '["pX"]' && o4.receipts[0].lines.p1 === 2 && o4.receipts[0].lines.p3 === 1 && !o4.receiving, { q4a, q4b, o4 });
  // Clôture administrative (sans mouvement de stock).
  const nMovBefore = (await movs(page)).length;
  await page.evaluate(() => { MX.closeModal(); MX.Pages.Orders._goTab('commandes'); });
  await page.evaluate(() => document.querySelector('.ord-hist-row[data-order="o5"] .ord-hist-close').click());
  await page.waitForTimeout(200);
  ok('7b.18 Clôture sans entrée de stock : avertissement explicite, différenciée de « Réceptionner », bouton désactivé sans confirmation', /Aucune quantité ne sera ajoutée au stock/.test(await txt(page, '#m-body')) && /sans réception physique/.test(await txt(page, '#m-body')) && await page.evaluate(() => document.getElementById('stk2-close-ok').disabled));
  await page.evaluate(() => MX.Pages.Orders._closeWithoutStockConfirm('o5'));
  await page.waitForTimeout(200);
  ok('7b.19 Sans la case de confirmation : rien n\'est clôturé', (await orderDoc('o5')).status === 'pending');
  await page.evaluate(() => { document.getElementById('stk2-close-ack').click(); });
  ok('7b.20 Case cochée : bouton activé', await page.evaluate(() => !document.getElementById('stk2-close-ok').disabled));
  await page.evaluate(() => document.getElementById('stk2-close-ok').click());
  await page.waitForTimeout(400);
  const o5 = await orderDoc('o5');
  ok('7b.21 Bon clôturé « reçu » SANS aucun mouvement de stock, tracé « administrative »', o5.status === 'received' && o5.closedWithoutStock === true && o5.receipts.length === 1 && o5.receipts[0].kind === 'administrative' && (await movs(page)).length === nMovBefore, o5);
  ok('7b.22 Libellé distinct : « Clôturé sans entrée de stock » (≠ « Reçue »)', /Clôturé sans entrée de stock/.test(await txt(page, '.ord-hist-row[data-order="o5"]')) && /Reçue/.test(await txt(page, '.ord-hist-row[data-order="o2"]')));
  await page.evaluate(() => MX.Pages.Orders._goTab('historique'));
  await page.waitForTimeout(500);
  ok('7b.23 Onglet Historique (responsable) : entrées de réception visibles avec leur motif', /Réception — CMD-002/.test(await txt(page, '.stk2-movs')));
  await page.evaluate(() => MX.Pages.Orders._goTab('commandes'));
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
  ok('8.5 PC : boutons Entrée / Sortie visibles côte à côte, onglet Historique accessible', await page.evaluate(() => { const a = document.querySelector('.stk2-io-btn--in').getBoundingClientRect(), b = document.querySelector('.stk2-io-btn--out').getBoundingClientRect(); return a.width > 100 && Math.abs(a.top - b.top) < 2 && !!document.querySelector('[data-view="historique"]'); }));
  for (const v of ['inventaire', 'commandes', 'historique']) { await page.evaluate((x) => MX.Pages.Orders._goTab(x), v); await page.waitForTimeout(250); }
  ok('8.6 PC : aucun défilement horizontal sur Inventaire, Commandes, Historique', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  ok('8.7 Aucune erreur JavaScript (PC)', errors.length === 0, errors);
  await ctx.close();

  // ════════ PETIT ÉCRAN (iPhone SE de Playwright : 320 px) — responsable ════════
  console.log('\n--- 9. Petit écran (iPhone SE de Playwright : 320 px) ---');
  ({ ctx, page, errors } = await boot(browser, devices['iPhone SE']));
  await login(page, 'sophie', '9999');
  await seedProducts(page);
  await page.evaluate(async () => { await window.__mockDb.collection('orders').doc('o9').set({ number: 'CMD-009', status: 'ordered', user: 'Sophie', createdAt: { seconds: Date.now() / 1000 }, items: [{ id: 'p1', name: 'Ampoule E27', need: 7 }, { id: 'p2', name: 'Gants latex', need: 2 }] }); });
  await page.evaluate(() => MX.showPage('orders'));
  await page.waitForTimeout(400);
  const noH = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  const bodyFits = () => page.evaluate(() => { const b = document.getElementById('m-body'); return !!b && b.scrollWidth <= b.clientWidth + 1; });
  ok('9.1 Petit écran (largeur ≤ 375 px, ici 320) : vue Stock sans défilement horizontal', (await page.evaluate(() => window.innerWidth)) <= 375 && await noH(), await page.evaluate(() => window.innerWidth));
  const sizes = await page.evaluate(() => ['.stk2-io-btn--in', '.stk2-io-btn--out', '.stk2-row[data-pid="p1"] [data-act="ajout"]', '.stk2-row[data-pid="p1"] [data-act="retrait"]', '.stk2-nav-btn'].map(s => { const r = document.querySelector(s).getBoundingClientRect(); return [s, Math.round(r.width), Math.round(r.height)]; }));
  ok('9.2 Cibles tactiles ≥ 44 px (Entrée, Sortie, + / −, onglets)', sizes.every(x => x[1] >= 44 && x[2] >= 44), sizes);
  await page.evaluate(() => MX.Pages.Orders._openPicker('ajout'));
  ok('9.3 Sélecteur d\'article : contenu sans débordement', await bodyFits() && await noH());
  await page.evaluate(() => MX.Pages.Orders._pickChoose('p1'));
  const mvSizes = await page.evaluate(() => Array.from(document.querySelectorAll('.stk2-reason, .stk2-quick-btn, .stk2-stepper .stk2-step')).map(b => { const r = b.getBoundingClientRect(); return Math.round(Math.min(r.width, r.height)); }));
  ok('9.4 Fenêtre de saisie : sans débordement ; motifs, raccourcis et − / + ≥ 44 px', await bodyFits() && mvSizes.length === 9 && mvSizes.every(s => s >= 44), mvSizes);
  await page.evaluate(() => { MX.closeModal(); MX.Pages.Orders._goTab('commandes'); });
  await page.waitForTimeout(250);
  ok('9.5 Commandes (lignes, quantités, bons et leurs actions) : sans défilement horizontal', await noH());
  const vw = await page.evaluate(() => window.innerWidth);
  const actSizes = await page.evaluate(() => Array.from(document.querySelectorAll('.ord-hist-row[data-order="o9"] .ord-hist-acts button')).map(b => { const r = b.getBoundingClientRect(); return [b.textContent.trim(), Math.round(r.height), Math.round(r.right)]; }));
  ok('9.6 Actions du bon : hauteur ≥ 44 px, toutes dans l\'écran', actSizes.length >= 4 && actSizes.every(a => a[1] >= 44 && a[2] <= vw), actSizes);
  await page.evaluate(() => MX.Pages.Orders._openReceive('o9'));
  ok('9.7 Fenêtre de réception : sans débordement', await bodyFits() && await noH());
  await page.evaluate(() => { MX.Pages.Orders._rcvCancel(); MX.Pages.Orders._openProdModal('p1'); });
  ok('9.8 Fiche article (responsable) : « Plus d\'options » repliable, sans débordement', await bodyFits() && await page.evaluate(() => !!document.querySelector('details.stk2-more') && !document.querySelector('details.stk2-more').open));
  await page.evaluate(() => { MX.closeModal(); MX.Pages.Orders._goTab('inventaire'); });
  await page.waitForTimeout(200);
  ok('9.9 Inventaire (cartes de zones) : sans défilement horizontal', await noH());
  await page.evaluate(() => MX.Pages.Orders._startCheck('Armoire A', 'location'));
  await page.waitForTimeout(400);
  ok('9.10 Saisie d\'inventaire − / + : sans défilement horizontal', await noH() && (await page.evaluate(() => document.querySelectorAll('.stk2-cstep').length)) === 4);
  ok('9.11 Aucune erreur JavaScript (iPhone SE)', errors.length === 0, errors);
  await ctx.close();

  // ════════ XSS : nouveaux affichages (sélecteur, motifs, bon, réception, étiquette) ════════
  console.log('\n--- 10. Nouveaux affichages : contenu rendu comme TEXTE ---');
  ({ ctx, page, errors } = await boot(browser, { viewport: { width: 1280, height: 800 } }));
  await login(page, 'sophie', '9999');
  await seedProducts(page);
  const PAY = '<img src=x onerror="window.__xss=1">';
  await page.evaluate(async (P) => {
    const db = window.__mockDb;
    await db.collection('products').doc('px').set({ name: P, ref: P, location: P, supplier: P, category: P, qty: 1, minQty: 4, maxQty: 9 });
    await db.collection('orders').doc('ox').set({ number: P, status: 'ordered', user: P, supplier: P, comment: P, createdAt: { seconds: Date.now() / 1000 }, items: [{ id: 'px', name: P, need: 3 }] });
  }, PAY);
  await page.evaluate(() => MX.showPage('orders'));
  await page.waitForTimeout(400);
  await page.evaluate(() => { MX.Pages.Orders._openPicker('ajout'); MX.Pages.Orders._pickSearch('img'); });
  await page.evaluate(() => { MX.Pages.Orders._pickChoose('px'); MX.Pages.Orders._mvMotif('Retour'); });
  await page.evaluate(() => { MX.closeModal(); MX.Pages.Orders._openLocPicker(); });
  await page.evaluate(() => { MX.closeModal(); MX.Pages.Orders._openArticle('px'); });
  await page.waitForTimeout(300);
  await page.evaluate(() => { MX.closeModal(); MX.Pages.Orders._goTab('commandes'); });
  await page.evaluate(() => { MX.Pages.Orders._ordAddToggle(true); MX.Pages.Orders._openReceive('ox'); });
  await page.waitForTimeout(200);
  const rcvTxt = await txt(page, '#m-body');
  await page.evaluate(() => { MX.Pages.Orders._rcvCancel(); MX.Pages.Orders._closeWithoutStock('ox'); });
  await page.waitForTimeout(200);
  ok('10.1 Nom, emplacement, fournisseur, numéro de bon : affichés comme texte (sélecteur, fiche, bon, réception, clôture)', /<img src=x/.test(rcvTxt || '') && /<img src=x/.test(await txt(page, '#m-body')) && /<img src=x/.test(await txt(page, '.stk2')));
  ok('10.2 Aucune balise injectée ni charge exécutée', !(await page.evaluate(() => !!window.__xss || !!document.querySelector('img[src="x"]'))));
  ok('10.3 Aucune erreur JavaScript', errors.length === 0, errors);
  await ctx.close();

  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
