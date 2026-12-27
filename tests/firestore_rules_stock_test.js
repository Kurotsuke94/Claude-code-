// Tests des règles Firestore — STOCK v2 (products, stock_movements, orders).
// Exécutés contre l'ÉMULATEUR Firestore local (jamais la production) :
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/firestore_rules_stock_test.js"
// Couvre : ajout/retrait technicien adossés à un mouvement dans la même
// transaction ; correction réservée au responsable (rôle relu en direct) ;
// quantité jamais modifiable sans mouvement ; auteur = identité du jeton ;
// mouvements en ajout seul ; fiche article réservée aux responsables ;
// inventaire INTERDIT depuis le navigateur (sondes F1/F2/F3 de l'audit) ;
// états des lieux (stock_checks, sonde F4) ; anciens produits à quantité
// texte ; commandes (création par tous, statut/suppression responsables).
// La validation réelle d'un inventaire : tests/stock_check_function_test.js.
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { serverTimestamp } = require('firebase/firestore');

const RULES_PATH = path.join(__dirname, '..', 'firestore.rules');
let failures = 0, oks = 0;
function ok(label, cond) { if (!cond) { failures++; console.error('FAIL ' + label); } else { oks++; console.log('ok   ' + label); } }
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
  const pin = (uid, role, userId) => testEnv.authenticatedContext(uid, { firebase: { sign_in_provider: 'custom' }, auth_time: NOW_S, role, userId });
  const kevin = pin('pinuser_kevin', 'responsable', 'kevin');
  const jordan = pin('pinuser_jordan', 'technicien', 'jordan');
  const demoted = pin('pinuser_ex', 'responsable', 'ex');
  const forged = pin('pinuser_jordan', 'responsable', 'jordan');
  const anon = testEnv.authenticatedContext('anon-uid', { firebase: { sign_in_provider: 'anonymous' } });
  const admin = testEnv.authenticatedContext('admin-uid', { email: 'admin@maintix.local', firebase: { sign_in_provider: 'password' }, mxAdmin: true });
  const unauth = testEnv.unauthenticatedContext();
  const seed = async (p, data) => testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc(p).set(data); });
  const read = async (p) => { let v; await testEnv.withSecurityRulesDisabled(async (c) => { const s = await c.firestore().doc(p).get(); v = s.exists ? s.data() : null; }); return v; };
  await testEnv.clearFirestore();
  await seed('users/kevin', { name: 'Kevin', role: 'responsable', rank: 'responsable' });
  await seed('users/jordan', { name: 'Jordan', role: 'technicien', rank: 'utilisateur' });
  await seed('users/ex', { name: 'Ex', role: 'technicien', rank: 'utilisateur' });
  for (const u of ['kevin', 'jordan', 'ex']) await seed('users_private/' + u, { devices: { ['pinuser_' + u]: 1 } });
  await seed('products/p1', { name: 'Ampoule E27', qty: 5, minQty: 2, location: 'Armoire A', legacyField: 'x' });
  await seed('products/p2', { name: 'Gants', qty: '8', minQty: 3 });       // ancien produit : quantité texte
  await seed('stock_checks/c1', { status: 'in_progress', location: 'Armoire A' });

  // Mouvement standard (même forme que db.js:applyStockMovement).
  function move(ctx, pid, type, before, after, over, prodOver) {
    const f = ctx.firestore();
    const mRef = f.collection('stock_movements').doc();
    const m = Object.assign({ productId: pid, productName: 'X', location: '', type, qtyBefore: before, qtyAfter: after, delta: after - before,
      reason: '', byName: 'Jordan', byUserId: 'jordan', at: serverTimestamp() }, over || {});
    return f.runTransaction(async (tx) => {
      await tx.get(f.collection('products').doc(pid));
      tx.update(f.collection('products').doc(pid), Object.assign({ qty: after, lastMovementId: mRef.id, lastMovementAt: serverTimestamp() }, prodOver || {}));
      tx.set(mRef, m);
    });
  }
  const K = { byName: 'Kevin', byUserId: 'kevin' };

  console.log('\n--- 1. Ajout / retrait (technicien) ---');
  await check('1.1 Technicien : ajout +3 (5 → 8) adossé au mouvement', () => assertSucceeds(move(jordan, 'p1', 'ajout', 5, 8)));
  ok('1.2 Quantité produit = 8', (await read('products/p1')).qty === 8);
  await check('1.3 Technicien : retrait −2 (8 → 6)', () => assertSucceeds(move(jordan, 'p1', 'retrait', 8, 6)));
  await check('1.4 Retrait sous zéro (6 → −1) : refusé', () => assertFails(move(jordan, 'p1', 'retrait', 6, -1)));
  await check('1.5 Ajout déclaré mais delta négatif : refusé', () => assertFails(move(jordan, 'p1', 'ajout', 6, 4)));
  await check('1.6 Correction par un technicien : refusée', () => assertFails(move(jordan, 'p1', 'correction', 6, 50)));
  await check('1.7 Claim responsable falsifié (fiche technicien) : correction refusée', () => assertFails(move(forged, 'p1', 'correction', 6, 50)));
  await check('1.8 Responsable rétrogradé : correction refusée', () => assertFails(move(demoted, 'p1', 'correction', 6, 50, { byName: 'Ex', byUserId: 'ex' })));
  await check('1.9 Auteur usurpé (byUserId ≠ jeton) : refusé', () => assertFails(move(jordan, 'p1', 'ajout', 6, 7, { byUserId: 'kevin' })));
  await check('1.10 qtyBefore faux (stock réel 6, déclaré 10) : refusé', () => assertFails(move(jordan, 'p1', 'ajout', 10, 11)));
  await check('1.11 Mouvement ≠ quantité écrite (mouvement 6→7, produit 9) : refusé', () => assertFails(move(jordan, 'p1', 'ajout', 6, 7, null, { qty: 9 })));
  await check('1.12 Session anonyme : ajout refusé', () => assertFails(move(anon, 'p1', 'ajout', 6, 7, { byUserId: '' })));
  await check('1.13 Sans session : ajout refusé', () => assertFails(move(unauth, 'p1', 'ajout', 6, 7, { byUserId: '' })));
  await check('1.14 Champ inconnu dans le mouvement : refusé', () => assertFails(move(jordan, 'p1', 'ajout', 6, 7, { hack: 1 })));
  await check('1.15 Horodatage client dans le mouvement : refusé', () => assertFails(move(jordan, 'p1', 'ajout', 6, 7, { at: new Date('2020-01-01') })));
  await check('1.16 Quantité décimale : refusée', () => assertFails(move(jordan, 'p1', 'ajout', 6, 6.5)));
  await check('1.17 Ancien produit à quantité texte "8" : ajout 8 → 9 accepté', () => assertSucceeds(move(jordan, 'p2', 'ajout', 8, 9)));
  ok('1.18 Quantité convertie en entier (9)', (await read('products/p2')).qty === 9);
  ok('1.19 Quantité intacte après les refus (6)', (await read('products/p1')).qty === 6);

  console.log('\n--- 2. Quantité jamais modifiable sans mouvement ---');
  const P = (ctx, id) => ctx.firestore().collection('products').doc(id || 'p1');
  await check('2.1 Technicien : qty modifiée directement : refusé', () => assertFails(P(jordan).update({ qty: 99 })));
  await check('2.2 Responsable : qty modifiée directement : refusé', () => assertFails(P(kevin).update({ qty: 99 })));
  await check('2.3 Administrateur : qty modifiée directement : refusé', () => assertFails(P(admin).update({ qty: 99 })));
  await check('2.4 Mouvement seul sans mise à jour du produit : refusé', () => assertFails(jordan.firestore().collection('stock_movements').doc().set({
    productId: 'p1', productName: 'X', location: '', type: 'ajout', qtyBefore: 6, qtyAfter: 7, delta: 1, reason: '', byName: 'Jordan', byUserId: 'jordan', at: serverTimestamp() })));
  const oldMov = (await (async () => { let id; await testEnv.withSecurityRulesDisabled(async (c) => { const s = await c.firestore().collection('stock_movements').where('productId', '==', 'p1').limit(1).get(); id = s.docs[0].id; }); return id; })());
  await check('2.5 Réutiliser un ancien mouvement pour changer qty : refusé', () => assertFails(P(jordan).update({ qty: 8, lastMovementId: oldMov, lastMovementAt: serverTimestamp() })));

  console.log('\n--- 3. Correction (responsable / administrateur) ---');
  await check('3.1 Responsable : correction 6 → 20', () => assertSucceeds(move(kevin, 'p1', 'correction', 6, 20, K)));
  await check('3.2 Administrateur : correction 20 → 18', () => assertSucceeds(move(admin, 'p1', 'correction', 20, 18, { byName: 'admin@maintix.local', byUserId: '' })));
  ok('3.3 Quantité = 18', (await read('products/p1')).qty === 18);

  console.log('\n--- 4. Mouvements : ajout seul ---');
  const M = (ctx) => ctx.firestore().collection('stock_movements').doc(oldMov);
  await check('4.1 Modifier un mouvement (responsable) : refusé', () => assertFails(M(kevin).update({ delta: 0 })));
  await check('4.2 Supprimer un mouvement (administrateur) : refusé', () => assertFails(M(admin).delete()));
  await check('4.3 Lecture technicien : autorisée', () => assertSucceeds(M(jordan).get()));
  await check('4.4 Lecture sans session : refusée', () => assertFails(M(unauth).get()));
  await check('4.5 Lecture session anonyme : refusée', () => assertFails(M(anon).get()));

  console.log('\n--- 5. Fiche article ---');
  await check('5.1 Responsable : renommer (qty inchangée, ancien champ conservé)', () => assertSucceeds(P(kevin).update({ name: 'Ampoule E27 LED', minQty: 4 })));
  await check('5.2 Technicien : renommer : refusé', () => assertFails(P(jordan).update({ name: 'Hack' })));
  await check('5.3 Responsable : renommer + qty dans la même écriture : refusé', () => assertFails(P(kevin).update({ name: 'Y', qty: 1 })));
  await check('5.4 Responsable : statut de commande', () => assertSucceeds(P(kevin).update({ orderStatus: 'ordered' })));
  await check('5.5 Technicien : statut de commande : refusé', () => assertFails(P(jordan).update({ orderStatus: 'received' })));
  await check('5.6 Responsable : créer un article à 0 (zone principale obligatoire)', () => assertSucceeds(P(kevin, 'p3').set({ name: 'Filtre', ref: 'F1', category: '', location: 'Local', qty: 0, minQty: 1, recQty: 0, supplier: '', maxQty: null, zoneId: 'zone-a-definir' })));
  await check('5.7 Responsable : créer un article à 5 SANS mouvement : refusé', () => assertFails(P(kevin, 'p4').set({ name: 'Filtre', qty: 5, minQty: 1 })));
  await check('5.8 Responsable : créer à 5 avec mouvement « correction » 0 → 5 (lot)', async () => {
    const f = kevin.firestore(); const b = f.batch(); const mRef = f.collection('stock_movements').doc();
    b.set(mRef, { productId: 'p5', productName: 'Filtre', location: '', type: 'correction', qtyBefore: 0, qtyAfter: 5, delta: 5, reason: "Création de l'article", byName: 'Kevin', byUserId: 'kevin', at: serverTimestamp() });
    b.set(f.collection('products').doc('p5'), { name: 'Filtre', qty: 5, minQty: 1, lastMovementId: mRef.id, lastMovementAt: serverTimestamp(), zoneId: 'zone-a-definir' });
    await assertSucceeds(b.commit());
  });
  await check('5.9 Technicien : créer un article : refusé', () => assertFails(P(jordan, 'p6').set({ name: 'X', qty: 0 })));
  await check('5.10 Technicien : supprimer un article : refusé', () => assertFails(P(jordan, 'p3').delete()));
  await check('5.11 Responsable : supprimer un article', () => assertSucceeds(P(kevin, 'p3').delete()));
  await check('5.12 Lecture des produits sans session (inchangée)', () => assertSucceeds(P(unauth).get()));

  console.log('\n--- 6. Inventaire depuis le navigateur : INTERDIT (correctifs F1 / F2 / F3) ---');
  const N = 150;
  await testEnv.withSecurityRulesDisabled(async (c) => {
    const b = c.firestore().batch();
    for (let i = 0; i < N; i++) b.set(c.firestore().collection('products').doc('inv' + i), { name: 'Inv ' + i, qty: i % 7, minQty: 2 });
    await b.commit();
  });
  await check('6.1 Technicien : ancien lot d\'inventaire de ' + N + ' lignes écrit par le navigateur : REFUSÉ', async () => {
    const f = jordan.firestore(); const b = f.batch();
    for (let i = 0; i < N; i++) {
      const before = i % 7, counted = (i % 5);
      b.set(f.collection('stock_checks').doc('c1').collection('items').doc(), { productId: 'inv' + i, countedQty: counted });
      b.update(f.collection('products').doc('inv' + i), { qty: counted, lastCheckAt: serverTimestamp(), lastCheckId: 'c1' });
      if (before !== counted) b.set(f.collection('stock_movements').doc(), { productId: 'inv' + i, productName: 'Inv ' + i, location: '', type: 'inventaire', qtyBefore: before, qtyAfter: counted, delta: counted - before, reason: '', checkId: 'c1', byName: 'Jordan', byUserId: 'jordan', at: serverTimestamp() });
    }
    await assertFails(b.commit());
  });
  ok('6.2 Aucune quantité modifiée par le lot refusé', (await read('products/inv13')).qty === 6);
  // F1 — sonde de l'audit : quantité changée via un lastCheckId inventé
  await check('6.3 [F1] Technicien : qty → 999 avec lastCheckId INVENTÉ : refusé', () => assertFails(P(jordan, 'inv1').update({ qty: 999, lastCheckAt: serverTimestamp(), lastCheckId: 'inexistant' })));
  await check('6.4 [F1] Technicien : qty → 999 avec lastCheckId d\'un état des lieux RÉEL en cours : refusé', () => assertFails(P(jordan, 'inv1').update({ qty: 999, lastCheckAt: serverTimestamp(), lastCheckId: 'c1' })));
  await check('6.5 [F1] Responsable : qty via lastCheckId : refusé', () => assertFails(P(kevin, 'inv1').update({ qty: 999, lastCheckAt: serverTimestamp(), lastCheckId: 'c1' })));
  await check('6.6 [F1] Administrateur : qty via lastCheckId : refusé', () => assertFails(P(admin, 'inv1').update({ qty: 999, lastCheckAt: serverTimestamp(), lastCheckId: 'c1' })));
  await check('6.7 [F1] Session anonyme : qty via lastCheckId : refusé', () => assertFails(P(anon, 'inv1').update({ qty: 1, lastCheckAt: serverTimestamp(), lastCheckId: 'c1' })));
  // F2 — sonde de l'audit : correction déguisée en mouvement « inventaire »
  await seed('products/pf2', { name: 'Sonde F2', qty: 5 });
  await check('6.8 [F2] Technicien : qty 5 → 500 adossée à un mouvement « inventaire » inventé : refusé', () => assertFails(move(jordan, 'pf2', 'inventaire', 499, 500, { checkId: 'x' })));
  await check('6.9 [F2] Même tentative sans checkId : refusée', () => assertFails(move(jordan, 'pf2', 'inventaire', 5, 500)));
  await check('6.10 [F2] Responsable : mouvement « inventaire » ne justifie pas une quantité : refusé', () => assertFails(move(kevin, 'pf2', 'inventaire', 5, 50, Object.assign({ checkId: 'c1' }, K))));
  await check('6.11 [F2] Type inconnu (« transfert ») : refusé', () => assertFails(move(jordan, 'pf2', 'transfert', 5, 50)));
  ok('6.12 [F2] Quantité intacte (5)', (await read('products/pf2')).qty === 5);
  // F3 — sonde de l'audit : faux mouvement « inventaire » seul
  const fakeInv = (ctx, over) => {
    const d = Object.assign({ productId: 'pf2', productName: 'Sonde F2', location: '', type: 'inventaire', checkId: 'c1', qtyBefore: 5, qtyAfter: 5, delta: 0, reason: '', byName: 'Jordan', byUserId: 'jordan', at: serverTimestamp() }, over || {});
    Object.keys(d).forEach(k => { if (d[k] === undefined) delete d[k]; });
    return ctx.firestore().collection('stock_movements').doc().set(d);
  };
  await check('6.13 [F3] Technicien : faux mouvement « inventaire » seul (écart nul) : refusé', () => assertFails(fakeInv(jordan)));
  await check('6.14 [F3] Technicien : faux mouvement « inventaire » sans checkId : refusé', () => assertFails(fakeInv(jordan, { checkId: undefined, qtyAfter: 6, delta: 1 })));
  await check('6.15 [F3] Responsable : faux mouvement « inventaire » : refusé', () => assertFails(fakeInv(kevin, K)));
  await check('6.16 [F3] Administrateur : faux mouvement « inventaire » : refusé', () => assertFails(fakeInv(admin, { byName: 'admin', byUserId: '' })));

  console.log('\n--- 6b. États des lieux (stock_checks) — correctif F4 ---');
  const C = (ctx, id) => ctx.firestore().collection('stock_checks').doc(id || 'c1');
  const newCheck = (over) => Object.assign({ date: '2026-11-12', semaine: 'S.46', userId: 'jordan', userName: 'Jordan', location: 'Armoire A', totalProducts: 2,
    checkedProducts: 0, productsToOrder: 0, status: 'in_progress', createdAt: serverTimestamp(), updatedAt: serverTimestamp() }, over || {});
  await check('6b.1 Technicien : créer un état des lieux (comme orders.js)', () => assertSucceeds(C(jordan, 'c2').set(newCheck())));
  await check('6b.2 Responsable : créer un état des lieux', () => assertSucceeds(C(kevin, 'c3').set(newCheck({ userId: 'kevin', userName: 'Kevin' }))));
  await check('6b.3 Créer au nom d\'un autre (userId ≠ jeton) : refusé', () => assertFails(C(jordan, 'c4').set(newCheck({ userId: 'kevin' }))));
  await check('6b.4 Créer directement « validé » (done) : refusé', () => assertFails(C(jordan, 'c5').set(newCheck({ status: 'done' }))));
  await check('6b.5 Champ inconnu : refusé', () => assertFails(C(jordan, 'c6').set(newCheck({ hack: 1 }))));
  await check('6b.6 Session anonyme : créer : refusé', () => assertFails(C(anon, 'c7').set(newCheck({ userId: '' }))));
  await check('6b.7 Technicien : enregistrer le brouillon (draftCounts)', () => assertSucceeds(C(jordan, 'c2').update({ draftCounts: { p1: '4' }, updatedAt: serverTimestamp() })));
  await check('6b.8 Technicien : abandonner (cancelled)', () => assertSucceeds(C(jordan, 'c3').update({ status: 'cancelled', updatedAt: serverTimestamp() })));
  await check('6b.9 Abandonné : rouvrir : refusé (immuable)', () => assertFails(C(jordan, 'c3').update({ status: 'in_progress', updatedAt: serverTimestamp() })));
  await check('6b.10 Technicien : se déclarer « validé » (done) : refusé', () => assertFails(C(jordan, 'c2').update({ status: 'done', updatedAt: serverTimestamp() })));
  await check('6b.11 Technicien : modifier la zone : refusé', () => assertFails(C(jordan, 'c2').update({ location: 'Réserve', updatedAt: serverTimestamp() })));
  await seed('stock_checks/cdone', { status: 'done', location: 'Armoire A', checkedProducts: 2, userId: 'jordan' });
  await seed('stock_checks/ccomm', { status: 'committing', location: 'Armoire A', userId: 'jordan' });
  await check('6b.12 [F4] État des lieux VALIDÉ : modification refusée (technicien)', () => assertFails(C(jordan, 'cdone').update({ draftCounts: {}, updatedAt: serverTimestamp() })));
  await check('6b.13 [F4] État des lieux VALIDÉ : modification refusée (responsable)', () => assertFails(C(kevin, 'cdone').update({ status: 'cancelled', updatedAt: serverTimestamp() })));
  await check('6b.14 [F4] État des lieux VALIDÉ : modification refusée (administrateur)', () => assertFails(C(admin, 'cdone').update({ status: 'cancelled', updatedAt: serverTimestamp() })));
  await check('6b.15 [F4] État des lieux « en validation » : modification refusée', () => assertFails(C(jordan, 'ccomm').update({ status: 'cancelled', updatedAt: serverTimestamp() })));
  await check('6b.16 [F4] Session ANONYME : modifier un état des lieux en cours : refusé', () => assertFails(C(anon, 'c2').update({ draftCounts: {}, updatedAt: serverTimestamp() })));
  await check('6b.17 [F4] Session ANONYME : supprimer un état des lieux validé : refusé', () => assertFails(C(anon, 'cdone').delete()));
  await check('6b.18 [F4] Technicien / responsable / admin : suppression refusée', async () => { await assertFails(C(jordan, 'c2').delete()); await assertFails(C(kevin, 'cdone').delete()); await assertFails(C(admin, 'cdone').delete()); });
  await check('6b.19 Lecture : technicien autorisé', () => assertSucceeds(C(jordan, 'cdone').get()));
  await check('6b.20 Lecture : session anonyme / sans session refusées', async () => { await assertFails(C(anon, 'cdone').get()); await assertFails(C(unauth, 'cdone').get()); });
  await check('6b.21 Lignes items : écriture navigateur refusée (même en cours)', () => assertFails(C(jordan, 'c2').collection('items').doc('x').set({ productId: 'p1', countedQty: 1 })));
  await check('6b.22 Lignes items : lecture technicien autorisée', () => assertSucceeds(C(jordan, 'cdone').collection('items').doc('x').get()));
  ok('6b.23 Données de l\'état des lieux validé intactes', (await read('stock_checks/cdone')).status === 'done');
  await seed('stock_checks/ccomm/commit/run1', { counts: { p1: 4 }, order: ['p1'], total: 1 });
  await check('6b.24 Saisie enregistrée d\'une validation (commit/{runId}) : lecture refusée (technicien, responsable, admin)', async () => {
    await assertFails(C(jordan, 'ccomm').collection('commit').doc('run1').get());
    await assertFails(C(kevin, 'ccomm').collection('commit').doc('run1').get());
    await assertFails(C(admin, 'ccomm').collection('commit').doc('run1').get());
  });
  await check('6b.25 Saisie enregistrée : remplacement depuis le navigateur refusé (une autre saisie ne remplace jamais la première)', async () => {
    await assertFails(C(jordan, 'ccomm').collection('commit').doc('run1').set({ counts: { p1: 99 } }));
    await assertFails(C(admin, 'ccomm').collection('commit').doc('run2').set({ counts: { p1: 99 } }));
  });
  await check('6b.26 État « en validation » : identifiant d\'exécution / verrou non modifiables depuis le navigateur', () => assertFails(C(admin, 'ccomm').update({ commitRunId: 'x', commitLeaseUntil: 0, updatedAt: serverTimestamp() })));

  console.log('\n--- 7. Commandes fournisseur ---');
  const O = (ctx, id) => ctx.firestore().collection('orders').doc(id || 'o1');
  // Refonte Stock : création au nom de SA fiche (champ « user », schéma réel
  // d'orders.js) — l'ancien contrôle utilisait un schéma minimal sans auteur.
  await check('7.1 Technicien : créer un bon de commande (schéma orders.js, à son nom)', () => assertSucceeds(O(jordan).set({ number: 'CMD-1', user: 'Jordan', supplier: '', comment: '', status: 'pending', createdAt: serverTimestamp(), items: [] })));
  await check("7.1b Technicien : bon au nom d'un autre / sans auteur : refusés", async () => {
    await assertFails(O(jordan, 'o_forge').set({ number: 'CMD-2', user: 'Kevin', supplier: '', comment: '', status: 'pending', createdAt: serverTimestamp(), items: [] }));
    await assertFails(O(jordan, 'o_forge2').set({ number: 'CMD-3', status: 'pending', items: [] }));
  });
  await check('7.2 Technicien : changer le statut : refusé', () => assertFails(O(jordan).update({ status: 'ordered' })));
  await check('7.3 Technicien : supprimer : refusé', () => assertFails(O(jordan).delete()));
  await check('7.4 Responsable : changer le statut', () => assertSucceeds(O(kevin).update({ status: 'ordered' })));
  await check('7.5 Session anonyme : créer : refusé', () => assertFails(O(anon, 'o2').set({ number: 'X' })));
  await check('7.6 Responsable : supprimer', () => assertSucceeds(O(kevin).delete()));

  console.log('\n--- 8. Non-régression ---');
  await check('8.1 Ajout technicien après les refus : toujours possible', () => assertSucceeds(move(jordan, 'pf2', 'ajout', 5, 6)));
  await check('8.1b Correction responsable : toujours possible', () => assertSucceeds(move(kevin, 'pf2', 'correction', 6, 9, K)));
  await check('8.2 transfers (transferts de tâches) : inchangé, ouvert', () => assertSucceeds(unauth.firestore().collection('transfers').doc('t1').set({ taskId: 'x' })));

  await testEnv.cleanup();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
