// Tests des règles Firestore — RÉCEPTION DE BON DE COMMANDE (refonte Stock).
// Les règles (firestore.rules) ne sont PAS modifiées par la refonte : ce test
// démontre que les écritures de db.js (startOrderReceipt, applyStockMovement
// avec identifiant stable, finishOrderReceipt, closeOrderWithoutStock,
// addOrder avec identifiant fourni) sont acceptées / refusées comme prévu.
// Exécuté contre l'ÉMULATEUR Firestore local (jamais la production) :
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/firestore_rules_stock_reception_test.js"
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { serverTimestamp } = require('firebase/firestore');

const RULES_PATH = path.join(__dirname, '..', 'firestore.rules');
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
async function check(label, fn) {
  try { await fn(); ok(label, true); }
  catch (e) { ok(label, false); console.error('   → ' + String(e.message).split('\n')[0]); }
}

(async () => {
  const testEnv = await initializeTestEnvironment({
    projectId: 'demo-maintix-rules',
    firestore: { rules: fs.readFileSync(RULES_PATH, 'utf8'), host: '127.0.0.1', port: 8090 },
  });
  const NOW_S = Math.floor(Date.now() / 1000);
  const pin = (uid, role, userId, name) => testEnv.authenticatedContext(uid, { firebase: { sign_in_provider: 'custom' }, auth_time: NOW_S, role, userId, name });
  const kevin = pin('pinuser_kevin', 'responsable', 'kevin', 'Kevin');
  const jordan = pin('pinuser_jordan', 'technicien', 'jordan', 'Jordan');
  const demoted = pin('pinuser_ex', 'responsable', 'ex', 'Ex');
  const admin = testEnv.authenticatedContext('admin-uid', { email: 'admin@maintix.local', firebase: { sign_in_provider: 'password' }, mxAdmin: true });
  const unauth = testEnv.unauthenticatedContext();
  const seed = async (p, data) => testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc(p).set(data); });
  const read = async (p) => { let v; await testEnv.withSecurityRulesDisabled(async (c) => { const s = await c.firestore().doc(p).get(); v = s.exists ? s.data() : null; }); return v; };
  await testEnv.clearFirestore();
  await seed('users/kevin', { name: 'Kevin', role: 'responsable', rank: 'responsable' });
  await seed('users/jordan', { name: 'Jordan', role: 'technicien', rank: 'utilisateur' });
  await seed('users/ex', { name: 'Ex', role: 'technicien', rank: 'utilisateur' });
  for (const u of ['kevin', 'jordan', 'ex']) await seed('users_private/' + u, { devices: { ['pinuser_' + u]: 1 } });
  await seed('products/p1', { name: 'Ampoule E27', qty: 5, minQty: 2, maxQty: 12, location: 'Armoire A' });
  await seed('products/p2', { name: 'Gants', qty: '1', minQty: 3, recQty: 8 });   // ancien produit : quantité texte + Recommandé
  const OLD = { number: 'CMD-001', user: 'Kevin', supplier: 'Elec+', comment: 'ancien bon', status: 'ordered', createdAt: new Date('2026-01-05T08:00:00Z'),
    items: [{ id: 'p1', name: 'Ampoule E27', ref: '', location: 'Armoire A', qty: 1, minQty: 2, recQty: 4, need: 5 }, { id: 'p2', name: 'Gants', need: 4 }] };
  await seed('orders/o1', OLD);
  await seed('orders/o2', Object.assign({}, OLD, { number: 'CMD-002', status: 'pending' }));

  // Entrée de réception : MÊME forme que db.js:applyStockMovement(…, { movId }).
  function rcvMove(ctx, movId, pid, before, add, who) {
    const f = ctx.firestore();
    const mRef = f.collection('stock_movements').doc(movId);
    const pRef = f.collection('products').doc(pid);
    return f.runTransaction(async (tx) => {
      await tx.get(pRef);
      const ms = await tx.get(mRef);
      if (ms.exists) throw new Error('déjà présent (le client saute la ligne)');
      tx.update(pRef, { qty: before + add, lastMovementId: mRef.id, lastMovementAt: serverTimestamp() });
      tx.set(mRef, { productId: pid, productName: 'X', location: '', type: 'ajout', qtyBefore: before, qtyAfter: before + add, delta: add,
        reason: 'Réception — CMD-001', byName: who.byName, byUserId: who.byUserId, at: serverTimestamp() });
    });
  }
  // Réécriture brute d'un mouvement existant (sans le contrôle client).
  const rawMove = (ctx, movId, pid, before, add, who) => {
    const f = ctx.firestore();
    const b = f.batch();
    b.update(f.collection('products').doc(pid), { qty: before + add, lastMovementId: movId, lastMovementAt: serverTimestamp() });
    b.set(f.collection('stock_movements').doc(movId), { productId: pid, productName: 'X', location: '', type: 'ajout', qtyBefore: before, qtyAfter: before + add, delta: add,
      reason: 'Réception — CMD-001', byName: who.byName, byUserId: who.byUserId, at: serverTimestamp() });
    return b.commit();
  };
  const K = { byName: 'Kevin', byUserId: 'kevin' }, J = { byName: 'Jordan', byUserId: 'jordan' };
  const O = (ctx, id) => ctx.firestore().collection('orders').doc(id);
  const receiving = { n: 1, lines: { p1: 3, p2: 4 }, by: 'Kevin', byUserId: 'kevin', startedAt: new Date().toISOString() };

  console.log('\n--- 1. Démarrage de la réception (bon) : responsables / administrateurs seulement ---');
  await check('1.1 Technicien : démarrer une réception (receiving) : REFUSÉ par le serveur', () => assertFails(O(jordan, 'o1').update({ receiving })));
  await check('1.2 Responsable rétrogradé (jeton « responsable », fiche technicien) : REFUSÉ', () => assertFails(O(demoted, 'o1').update({ receiving })));
  await check('1.3 Sans session : REFUSÉ', () => assertFails(O(unauth, 'o1').update({ receiving })));
  await check('1.4 Responsable : démarrer la réception n° 1', () => assertSucceeds(O(kevin, 'o1').update({ receiving })));
  await check('1.5 Administrateur : peut aussi démarrer / reprendre', () => assertSucceeds(O(admin, 'o2').update({ receiving: Object.assign({}, receiving, { by: 'admin', byUserId: '' }) })));

  console.log('\n--- 2. Entrées de stock à identifiant stable (rcv-<bon>-<n>-<article>) ---');
  await check('2.1 Responsable : entrée rcv-o1-1-p1 (+3, 5 → 8)', () => assertSucceeds(rcvMove(kevin, 'rcv-o1-1-p1', 'p1', 5, 3, K)));
  ok('2.2 Stock p1 = 8, mouvement rattaché', (await read('products/p1')).qty === 8 && (await read('products/p1')).lastMovementId === 'rcv-o1-1-p1');
  await check('2.3 MÊME identifiant réécrit (reprise sans contrôle client) : REFUSÉ — ajout seul, aucun doublon possible', () => assertFails(rawMove(kevin, 'rcv-o1-1-p1', 'p1', 8, 3, K)));
  await check('2.4 MÊME identifiant réécrit par un administrateur : REFUSÉ', () => assertFails(rawMove(admin, 'rcv-o1-1-p1', 'p1', 8, 3, { byName: 'admin', byUserId: '' })));
  ok('2.5 Après les refus : stock p1 toujours 8, un seul mouvement', (await read('products/p1')).qty === 8 && (await read('stock_movements/rcv-o1-1-p1')).delta === 3);
  await check('2.6 Lecture d\'un identifiant ENCORE absent dans la transaction (contrôle de doublon) : autorisée', () => assertSucceeds(kevin.firestore().collection('stock_movements').doc('rcv-o1-1-p2').get()));
  await check('2.7 Ancien produit à quantité texte « 1 » : entrée +4 (1 → 5)', () => assertSucceeds(rcvMove(kevin, 'rcv-o1-1-p2', 'p2', 1, 4, K)));
  await check('2.8 Identifiant invalide (caractère interdit) : REFUSÉ (docIdOk)', () => assertFails(rawMove(kevin, 'rcv o1 1 p2', 'p2', 5, 1, K)));
  await check('2.9 Suppression d\'une entrée de réception : REFUSÉE (historique en ajout seul)', () => assertFails(kevin.firestore().collection('stock_movements').doc('rcv-o1-1-p1').delete()));

  console.log('\n--- 3. Clôture de la réception (suivi ligne par ligne) ---');
  const receipt = { n: 1, kind: 'physical', lines: { p1: 3, p2: 4 }, skipped: [], by: 'Kevin', byUserId: 'kevin', at: new Date().toISOString() };
  await check('3.1 Technicien : enregistrer la réception sur le bon : REFUSÉ', () => assertFails(O(jordan, 'o1').update({ receipts: [receipt], receiving: null, lastReceiptAt: serverTimestamp() })));
  await check('3.2 Responsable : receipts[] += réception n° 1, receiving = null', () => assertSucceeds(O(kevin, 'o1').update({ receipts: [receipt], receiving: null, lastReceiptAt: serverTimestamp() })));
  const o1 = await read('orders/o1');
  ok('3.3 Données d\'origine du bon intactes (numéro, auteur, fournisseur, commentaire, lignes, date, statut)', ['number', 'user', 'supplier', 'comment', 'items', 'status'].every(k => JSON.stringify(o1[k]) === JSON.stringify(OLD[k])) && o1.createdAt.toMillis() === OLD.createdAt.getTime(), o1);
  await check('3.4 2e réception : seule la nouvelle quantité (+2 Ampoule, rcv-o1-2-p1)', async () => {
    await assertSucceeds(O(kevin, 'o1').update({ receiving: { n: 2, lines: { p1: 2 }, by: 'Kevin', byUserId: 'kevin', startedAt: new Date().toISOString() } }));
    await assertSucceeds(rcvMove(kevin, 'rcv-o1-2-p1', 'p1', 8, 2, K));
    await assertSucceeds(O(kevin, 'o1').update({ receipts: [receipt, Object.assign({}, receipt, { n: 2, lines: { p1: 2 } })], receiving: null, status: 'received', lastReceiptAt: serverTimestamp() }));
  });
  ok('3.5 Stock final p1 = 10 (5 + 3 + 2), p2 = 5 ; bon reçu', (await read('products/p1')).qty === 10 && (await read('products/p2')).qty === 5 && (await read('orders/o1')).status === 'received');

  console.log('\n--- 4. Clôture administrative (sans mouvement) ---');
  const adm = { status: 'received', closedWithoutStock: true, receipts: [{ n: 1, kind: 'administrative', lines: {}, skipped: [], by: 'Kevin', byUserId: 'kevin', at: new Date().toISOString() }], lastReceiptAt: serverTimestamp() };
  await seed('orders/o3', Object.assign({}, OLD, { number: 'CMD-003', status: 'pending' }));
  await check('4.1 Technicien : clôturer sans entrée de stock : REFUSÉ', () => assertFails(O(jordan, 'o3').update(adm)));
  await check('4.2 Responsable rétrogradé : REFUSÉ', () => assertFails(O(demoted, 'o3').update(adm)));
  await check('4.3 Responsable : clôture administrative', () => assertSucceeds(O(kevin, 'o3').update(adm)));

  console.log('\n--- 5. Bon de commande : identifiant fourni, nouveau numéro, nouvel essai ---');
  const newOrder = (num, user) => ({ number: num, user, supplier: '', comment: '', status: 'pending', createdAt: serverTimestamp(),
    items: [{ id: 'p1', name: 'Ampoule E27', ref: '', location: 'Armoire A', qty: 10, minQty: 2, maxQty: 12, need: 2 }] });
  await check('5.1 Technicien : bon à identifiant fourni, numéro CMD-AAMMJJ-XXXX, lignes avec maxQty', () => assertSucceeds(O(jordan, 'Ab12Cd34Ef56Gh78Ij90').set(newOrder('CMD-261120-IJ90', 'Jordan'))));
  await check('5.2 Technicien : nouvel essai sur le MÊME identifiant (déjà enregistré) : refusé (aucun doublon ; db.js le traite comme un succès après relecture)', () => assertFails(O(jordan, 'Ab12Cd34Ef56Gh78Ij90').set(newOrder('CMD-261120-IJ90', 'Jordan'))));
  await check('5.3 Relecture du bon par le technicien (contrôle de db.js:addOrder) : autorisée', () => assertSucceeds(O(jordan, 'Ab12Cd34Ef56Gh78Ij90').get()));
  await check('5.4 Technicien : bon au nom d\'un autre : refusé (inchangé)', () => assertFails(O(jordan, 'zz1').set(newOrder('CMD-261120-ZZ01', 'Kevin'))));
  await check('5.5 Technicien : statut « Commandée » : refusé (inchangé)', () => assertFails(O(jordan, 'Ab12Cd34Ef56Gh78Ij90').update({ status: 'ordered' })));
  await check('5.6 Responsable : statut « Commandée »', () => assertSucceeds(O(kevin, 'Ab12Cd34Ef56Gh78Ij90').update({ status: 'ordered' })));

  console.log('\n--- 6. D4 : historique des mouvements — restriction d\'INTERFACE seulement ---');
  // Constat documenté (règles NON modifiées dans cette phase) : la lecture de
  // stock_movements reste autorisée à tout utilisateur de l'application.
  await check('6.1 CONSTAT : un technicien peut toujours LIRE stock_movements côté règles (allow read: if isAppUser())', () => assertSucceeds(jordan.firestore().collection('stock_movements').doc('rcv-o1-1-p1').get()));
  await check('6.2 Sans session : lecture refusée', () => assertFails(unauth.firestore().collection('stock_movements').doc('rcv-o1-1-p1').get()));

  await testEnv.cleanup();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
