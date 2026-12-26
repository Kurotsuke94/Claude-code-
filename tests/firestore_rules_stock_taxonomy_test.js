// Tests des règles Firestore — STOCK FAMILLES ET ZONES V1
// (stock_families, stock_zones, products.familyId / zoneId, zoneId des
// mouvements et des états des lieux). Données de test uniquement, contre
// l'ÉMULATEUR Firestore local (jamais la production) :
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/firestore_rules_stock_taxonomy_test.js"
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { serverTimestamp, deleteField, Timestamp } = require('firebase/firestore');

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
  const demoted = pin('pinuser_ex', 'responsable', 'ex');            // jeton « responsable », fiche rétrogradée
  const forged = pin('pinuser_jordan', 'responsable', 'jordan');     // technicien avec un rôle falsifié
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
  const OLD = Timestamp.fromMillis(Date.UTC(2026, 0, 1));
  await seed('stock_families/fam-plomberie', { name: 'Plomberie', order: 10, active: true, color: '#3B82F6', icon: 'faucet-drip', createdAt: OLD, updatedAt: OLD });
  await seed('stock_zones/zone-reserve', { name: 'Réserve', order: 10, active: true, createdAt: OLD, updatedAt: OLD });
  await seed('stock_zones/zone-a-definir', { name: 'À définir', order: 0, active: true, system: true, createdAt: OLD, updatedAt: OLD });
  // Ancien article (non migré) et article classé.
  await seed('products/old1', { name: 'Ampoule E27', qty: 5, minQty: 2, category: 'Éclairage', location: 'Armoire A', legacyField: 'x' });
  await seed('products/new1', { name: 'Joint', qty: 4, minQty: 1, category: 'Plomberie', location: 'Réserve', familyId: 'fam-plomberie', zoneId: 'zone-reserve' });

  const F = (ctx, id) => ctx.firestore().collection('stock_families').doc(id);
  const Z = (ctx, id) => ctx.firestore().collection('stock_zones').doc(id);
  const P = (ctx, id) => ctx.firestore().collection('products').doc(id);
  const fam = (over) => Object.assign({ name: 'Électricité', order: 20, active: true, color: '#F59E0B', icon: 'bolt', createdAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: 'Kevin' }, over || {});
  const zone = (over) => Object.assign({ name: 'Local CTA', order: 20, active: true, createdAt: serverTimestamp(), updatedAt: serverTimestamp() }, over || {});

  console.log('--- 1. Familles : lecture et création ---');
  // m2 : lecture réservée aux sessions de l'application (isAppUser).
  await check('1.1 Lecture sans session → refusée', () => assertFails(F(unauth, 'fam-plomberie').get()));
  await check('1.1a Lecture en session anonyme (avant PIN) → refusée', () => assertFails(F(anon, 'fam-plomberie').get()));
  await check('1.1b Lecture : technicien (PIN), responsable (PIN), Administrateur', async () => {
    await assertSucceeds(F(jordan, 'fam-plomberie').get());
    await assertSucceeds(F(kevin, 'fam-plomberie').get());
    await assertSucceeds(F(admin, 'fam-plomberie').get());
  });
  await check('1.1c Liste complète (écoute de l\'application) : technicien OK, sans session refusée', async () => {
    await assertSucceeds(jordan.firestore().collection('stock_families').get());
    await assertFails(unauth.firestore().collection('stock_families').get());
  });
  await check('1.1d PIN sans fiche privée (session non vérifiable) → refusée', () => assertFails(pin('pinuser_ghost', 'technicien', 'ghost').firestore().collection('stock_families').doc('fam-plomberie').get()));
  await check('1.2 Responsable : créer une famille', () => assertSucceeds(F(kevin, 'fam-electricite').set(fam())));
  await check('1.3 Administrateur : créer une famille', () => assertSucceeds(F(admin, 'fam-epi').set(fam({ name: 'EPI', icon: 'helmet-safety' }))));
  await check('1.4 Technicien : créer une famille → refusé', () => assertFails(F(jordan, 'fam-t').set(fam({ name: 'T' }))));
  await check('1.5 Responsable rétrogradé (rôle relu en direct) → refusé', () => assertFails(F(demoted, 'fam-d').set(fam({ name: 'D' }))));
  await check('1.6 Rôle falsifié dans le jeton → refusé', () => assertFails(F(forged, 'fam-f').set(fam({ name: 'F' }))));
  await check('1.7 Session anonyme / sans session → refusé', async () => { await assertFails(F(anon, 'fam-a').set(fam({ name: 'A' }))); await assertFails(F(unauth, 'fam-u').set(fam({ name: 'U' }))); });
  await check('1.8 Identifiant invalide (point, espace) → refusé', async () => { await assertFails(F(kevin, 'fam.x').set(fam({ name: 'X1' }))); await assertFails(F(kevin, 'fam x').set(fam({ name: 'X2' }))); });
  await check('1.9 Champ inconnu → refusé', () => assertFails(F(kevin, 'fam-x3').set(fam({ name: 'X3', qty: 5 }))));
  await check('1.10 Nom vide / trop long / non texte → refusé', async () => {
    await assertFails(F(kevin, 'fam-x4').set(fam({ name: '' })));
    await assertFails(F(kevin, 'fam-x5').set(fam({ name: 'x'.repeat(61) })));
    await assertFails(F(kevin, 'fam-x6').set(fam({ name: 12 })));
  });
  await check('1.11 Couleur / icône invalides → refusé', async () => {
    await assertFails(F(kevin, 'fam-x7').set(fam({ name: 'X7', color: 'red' })));
    await assertFails(F(kevin, 'fam-x8').set(fam({ name: 'X8', icon: '<script>' })));
  });
  await check('1.12 Ordre négatif / décimal, active non booléen → refusé', async () => {
    await assertFails(F(kevin, 'fam-x9').set(fam({ name: 'X9', order: -1 })));
    await assertFails(F(kevin, 'fam-x10').set(fam({ name: 'X10', order: 1.5 })));
    await assertFails(F(kevin, 'fam-x11').set(fam({ name: 'X11', active: 'oui' })));
  });
  await check('1.13 Horodatage fourni par le client → refusé', () => assertFails(F(kevin, 'fam-x12').set(fam({ name: 'X12', createdAt: OLD }))));
  await check('1.14 Sans couleur ni icône : accepté (facultatifs)', () => assertSucceeds(F(kevin, 'fam-autre').set({ name: 'Autre', order: 90, active: true, createdAt: serverTimestamp(), updatedAt: serverTimestamp() })));

  console.log('--- 2. Familles : modification, archivage, suppression ---');
  await check('2.1 Responsable : renommer, couleur, ordre', () => assertSucceeds(F(kevin, 'fam-plomberie').update({ name: 'Plomberie / Sanitaire', color: '#2563EB', order: 15, updatedAt: serverTimestamp() })));
  await check('2.2 Responsable : archiver puis réactiver', async () => {
    await assertSucceeds(F(kevin, 'fam-autre').update({ active: false, updatedAt: serverTimestamp() }));
    await assertSucceeds(F(kevin, 'fam-autre').update({ active: true, updatedAt: serverTimestamp() }));
  });
  await check('2.3 Modifier la date de création → refusé', () => assertFails(F(kevin, 'fam-plomberie').update({ createdAt: serverTimestamp(), updatedAt: serverTimestamp() })));
  await check('2.4 Modification sans updatedAt serveur → refusé', () => assertFails(F(kevin, 'fam-plomberie').update({ name: 'Y' })));
  await check('2.5 Technicien : renommer → refusé', () => assertFails(F(jordan, 'fam-plomberie').update({ name: 'Pirate', updatedAt: serverTimestamp() })));
  await check('2.6 Suppression : refusée (responsable ET administrateur)', async () => {
    await assertFails(F(kevin, 'fam-plomberie').delete());
    await assertFails(F(admin, 'fam-plomberie').delete());
  });

  console.log('--- 3. Zones ---');
  await check('3.1 Responsable : créer une zone (avec description)', () => assertSucceeds(Z(kevin, 'zone-local-cta').set(zone({ description: 'Sous-sol, porte 2' }))));
  await check('3.2 Technicien : créer une zone → refusé', () => assertFails(Z(jordan, 'zone-t').set(zone({ name: 'T' }))));
  await check('3.3 Zone ordinaire marquée « system » → refusé', () => assertFails(Z(kevin, 'zone-fake').set(zone({ name: 'Fake', system: true }))));
  await check('3.4 Description trop longue → refusé', () => assertFails(Z(kevin, 'zone-x').set(zone({ name: 'X', description: 'x'.repeat(201) }))));
  await check('3.5 Zone « À définir » : renommage accepté, « system » obligatoire', async () => {
    await assertSucceeds(Z(kevin, 'zone-a-definir').update({ name: 'À définir (à ranger)', updatedAt: serverTimestamp() }));
    await assertFails(Z(kevin, 'zone-a-definir').update({ system: false, updatedAt: serverTimestamp() }));
  });
  await check('3.6 Zone « À définir » : archivage → refusé', () => assertFails(Z(kevin, 'zone-a-definir').update({ active: false, updatedAt: serverTimestamp() })));
  await check('3.7 Zone ordinaire : archivage accepté', () => assertSucceeds(Z(kevin, 'zone-local-cta').update({ active: false, updatedAt: serverTimestamp() })));
  await check('3.8 Suppression d\'une zone → refusée', () => assertFails(Z(admin, 'zone-reserve').delete()));
  await check('3.9 Lecture sans session ou anonyme → refusée', async () => {
    await assertFails(Z(unauth, 'zone-reserve').get());
    await assertFails(Z(anon, 'zone-reserve').get());
    await assertFails(unauth.firestore().collection('stock_zones').get());
  });
  await check('3.9a Lecture : technicien (PIN), responsable (PIN), Administrateur (document et liste)', async () => {
    await assertSucceeds(Z(jordan, 'zone-reserve').get());
    await assertSucceeds(Z(kevin, 'zone-reserve').get());
    await assertSucceeds(Z(admin, 'zone-reserve').get());
    await assertSucceeds(jordan.firestore().collection('stock_zones').get());
  });
  await check('3.10 Création de la zone système sans « system » → refusé', async () => {
    await testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc('stock_zones/zone-a-definir').delete(); });
    await assertFails(Z(kevin, 'zone-a-definir').set(zone({ name: 'À définir' })));
    await assertSucceeds(Z(kevin, 'zone-a-definir').set(zone({ name: 'À définir', order: 0, system: true })));
  });

  console.log('--- 4. Articles : création (zone posée par l\'application ; ancien client toléré) ---');
  const art = (over) => Object.assign({ name: 'Disjoncteur', ref: 'D1', category: 'Électricité', location: 'Réserve', qty: 0, minQty: 1, supplier: '', maxQty: null, familyId: 'fam-electricite', zoneId: 'zone-reserve' }, over || {});
  await check('4.1 Responsable : créer avec famille et zone', () => assertSucceeds(P(kevin, 'a1').set(art())));
  await check('4.2 Famille facultative (\'\' = Non classé)', () => assertSucceeds(P(kevin, 'a2').set(art({ familyId: '', category: '' }))));
  await check('4.3 Sans famille du tout : accepté', async () => { const d = art(); delete d.familyId; await assertSucceeds(P(kevin, 'a3').set(d)); });
  await check('4.4 Sans zone (ancien client encore ouvert pendant la mise à jour) → accepté, article « à classer »', async () => { const d = art(); delete d.zoneId; delete d.familyId; await assertSucceeds(P(kevin, 'a4').set(d)); });
  await check('4.5 Zone vide → acceptée comme « à classer »', () => assertSucceeds(P(kevin, 'a5').set(art({ zoneId: '' }))));
  await check('4.6 Identifiant de zone / famille invalide → refusé', async () => {
    await assertFails(P(kevin, 'a6').set(art({ zoneId: 'zone a' })));
    await assertFails(P(kevin, 'a7').set(art({ familyId: 'fam:x' })));
    await assertFails(P(kevin, 'a8').set(art({ zoneId: 5 })));
  });
  await check('4.7 Zone « À définir » par défaut : accepté', () => assertSucceeds(P(kevin, 'a9').set(art({ zoneId: 'zone-a-definir', location: 'À définir' }))));
  await check('4.8 Technicien : créer un article → toujours refusé', () => assertFails(P(jordan, 'a10').set(art())));
  await check('4.9 Ancien libellé conservé jusqu\'à 500 caractères ; au-delà → refusé', async () => {
    await assertSucceeds(P(kevin, 'a12').set(art({ legacyLocation: 'x'.repeat(500) })));
    await assertFails(P(kevin, 'a11').set(art({ legacyLocation: 'x'.repeat(501) })));
  });

  console.log('--- 5. Articles : classement, migration, déplacement ---');
  await check('5.1 Migration d\'un ancien article : famille, zone, libellés, ancien libellé sauvegardé', () => assertSucceeds(P(kevin, 'old1').update({
    familyId: 'fam-electricite', category: 'Électricité', legacyCategory: 'Éclairage',
    zoneId: 'zone-reserve', location: 'Réserve', legacyLocation: 'Armoire A' })));
  const o1 = await read('products/old1');
  ok('5.2 Quantité et champs historiques intacts après migration', o1.qty === 5 && o1.minQty === 2 && o1.legacyField === 'x' && o1.legacyLocation === 'Armoire A');
  await check('5.3 Ancien libellé sauvegardé : modification → refusée', () => assertFails(P(kevin, 'old1').update({ legacyLocation: 'Autre' })));
  await check('5.4 Ancien libellé sauvegardé : suppression → refusée', () => assertFails(P(kevin, 'old1').update({ legacyCategory: deleteField() })));
  await check('5.5 Zone posée : la retirer (\'\' ou suppression) → refusé', async () => {
    await assertFails(P(kevin, 'new1').update({ zoneId: '' }));
    await assertFails(P(kevin, 'new1').update({ zoneId: deleteField() }));
  });
  await check('5.6 Responsable : changer de zone et de famille (taxAt = heure serveur)', () => assertSucceeds(P(kevin, 'new1').update({ zoneId: 'zone-local-cta', location: 'Local CTA', familyId: '', category: '', taxAt: serverTimestamp() })));
  await check('5.7 Technicien : changer la zone ou la famille → refusé', async () => {
    await assertFails(P(jordan, 'new1').update({ zoneId: 'zone-reserve', location: 'Réserve' }));
    await assertFails(P(jordan, 'new1').update({ familyId: 'fam-plomberie' }));
  });
  await check('5.8 Responsable : classement + quantité dans la même écriture → refusé', () => assertFails(P(kevin, 'new1').update({ zoneId: 'zone-reserve', qty: 99 })));
  await check('5.9 Identifiant de zone invalide en modification → refusé', () => assertFails(P(kevin, 'new1').update({ zoneId: '../x' })));
  await check('5.10 Ancien article jamais migré : modification de fiche toujours acceptée', async () => {
    await seed('products/old2', { name: 'Gants', qty: '8', minQty: 3 });
    await assertSucceeds(P(kevin, 'old2').update({ minQty: 4 }));
  });

  console.log('--- 6. Déplacement groupé / assistant : lots ---');
  const N = 200;
  await testEnv.withSecurityRulesDisabled(async (c) => {
    const b = c.firestore().batch();
    for (let i = 0; i < N; i++) b.set(c.firestore().doc('products/bulk' + i), { name: 'Article ' + i, qty: i, minQty: 1, location: 'Hall B', category: 'Divers' });
    await b.commit();
  });
  await check('6.1 Responsable : lot de ' + N + ' articles (zone + famille + anciens libellés)', async () => {
    const f = kevin.firestore(), b = f.batch();
    for (let i = 0; i < N; i++) b.update(f.doc('products/bulk' + i), { zoneId: 'zone-reserve', location: 'Réserve', legacyLocation: 'Hall B', familyId: 'fam-autre', category: 'Autre', legacyCategory: 'Divers' });
    await assertSucceeds(b.commit());
  });
  let qtyKept = true;
  for (let i = 0; i < N; i += 37) { const d = await read('products/bulk' + i); if (d.qty !== i || d.zoneId !== 'zone-reserve') qtyKept = false; }
  ok('6.2 Quantités inchangées après le lot', qtyKept);
  await check('6.3 Assistant : transaction de 150 lectures + écritures (relit chaque article)', async () => {
    const f = kevin.firestore();
    await f.runTransaction(async (tx) => {
      const refs = []; for (let i = 0; i < 150; i++) refs.push(f.doc('products/bulk' + i));
      const snaps = []; for (const r of refs) snaps.push(await tx.get(r));
      snaps.forEach((s, i) => { if (s.exists) tx.update(refs[i], { zoneId: 'zone-local-cta', location: 'Local CTA', taxAt: serverTimestamp() }); });
    });
  });
  await check('6.4 Technicien : lot de déplacement → refusé (tout ou rien)', async () => {
    const f = jordan.firestore(), b = f.batch();
    for (let i = 0; i < 5; i++) b.update(f.doc('products/bulk' + i), { zoneId: 'zone-reserve', location: 'Réserve' });
    await assertFails(b.commit());
  });
  ok('6.5 Lot refusé : rien écrit', (await read('products/bulk0')).zoneId === 'zone-local-cta');

  console.log('--- 7. Mouvements et états des lieux ---');
  function move(ctx, pid, before, after, over) {
    const f = ctx.firestore(); const mRef = f.collection('stock_movements').doc();
    return f.runTransaction(async (tx) => {
      await tx.get(f.collection('products').doc(pid));
      tx.update(f.collection('products').doc(pid), { qty: after, lastMovementId: mRef.id, lastMovementAt: serverTimestamp() });
      const m = Object.assign({ productId: pid, productName: 'X', location: 'Réserve', zoneId: 'zone-reserve', type: 'ajout', qtyBefore: before, qtyAfter: after, delta: after - before, reason: '', byName: 'Jordan', byUserId: 'jordan', at: serverTimestamp() }, over || {});
      Object.keys(m).forEach((k) => { if (m[k] === undefined) delete m[k]; });
      tx.set(mRef, m);
    });
  }
  await check('7.1 Technicien : entrée de stock sur un article classé, mouvement avec zoneId', () => assertSucceeds(move(jordan, 'a1', 0, 3)));
  await check('7.2 Mouvement : zoneId invalide → refusé', () => assertFails(move(jordan, 'a1', 3, 4, { zoneId: 'zone x' })));
  await check('7.3 Mouvement sans zoneId (ancien format) : accepté', () => assertSucceeds(move(jordan, 'a1', 3, 4, { zoneId: undefined })));
  const ck = (over) => Object.assign({ date: '2026-12-24', semaine: 'S52', userId: 'jordan', userName: 'Jordan', location: 'Réserve', zoneId: 'zone-reserve',
    totalProducts: 2, checkedProducts: 0, productsToOrder: 0, status: 'in_progress', createdAt: serverTimestamp(), updatedAt: serverTimestamp() }, over || {});
  await check('7.4 État des lieux par zone (zoneId) : accepté', () => assertSucceeds(jordan.firestore().collection('stock_checks').doc('ck1').set(ck())));
  await check('7.5 État des lieux : zoneId invalide → refusé', () => assertFails(jordan.firestore().collection('stock_checks').doc('ck2').set(ck({ zoneId: 'a/b' }))));
  await check('7.6 État des lieux par libellé (ancien format) : toujours accepté', async () => { const d = ck(); delete d.zoneId; await assertSucceeds(jordan.firestore().collection('stock_checks').doc('ck3').set(d)); });

  console.log('--- 8. Anciens clients (revue I6) : article classé protégé par taxAt ---');
  await seed('products/cl1', { name: 'Fusible', qty: 4, minQty: 1, category: 'Électricité', familyId: 'fam-electricite', location: 'Réserve', zoneId: 'zone-reserve' });
  await check('8.1 Ancien client : zone réécrite en texte libre sur un article classé → refusé (jamais appliqué en silence)', () => assertFails(P(kevin, 'cl1').update({ location: 'Armoire B', category: 'Électricité' })));
  await check('8.2 Ancien client : catégorie libre sur un article classé → refusé', () => assertFails(P(kevin, 'cl1').update({ category: 'Electrique' })));
  await check('8.3 Ancien client : fiche modifiée sans toucher au classement (mêmes libellés) → accepté', () => assertSucceeds(P(kevin, 'cl1').update({ name: 'Fusible 10A', minQty: 2, category: 'Électricité', location: 'Réserve' })));
  await check('8.4 taxAt ancien (recopié, pas l\'heure serveur de l\'écriture) → refusé', () => assertFails(P(kevin, 'cl1').update({ location: 'Atelier', zoneId: 'zone-atelier', taxAt: new Date(Date.now() - 3600000) })));
  await check('8.5 Client à jour : changement de zone avec taxAt serveur → accepté', () => assertSucceeds(P(kevin, 'cl1').update({ location: 'Atelier', zoneId: 'zone-atelier', taxAt: serverTimestamp() })));
  await seed('products/cl2', { name: 'Vis', qty: 9, minQty: 1, category: 'Divers', location: 'Hall' });
  await check('8.6 Article pas encore classé : ancien client garde la main (texte libre accepté)', () => assertSucceeds(P(kevin, 'cl2').update({ location: 'Hall B', category: 'Quincaillerie' })));
  await check('8.7 Technicien : sortie de stock sur un article classé, sans taxAt → acceptée (mouvement)', () => assertSucceeds(move(jordan, 'cl1', 4, 3, { type: 'retrait', zoneId: 'zone-atelier', location: 'Atelier' })));
  const c1 = await read('products/cl1');
  ok('8.8 Article classé : quantité et classement cohérents', c1.qty === 3 && c1.zoneId === 'zone-atelier' && c1.location === 'Atelier' && c1.familyId === 'fam-electricite');

  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  await testEnv.cleanup();
  process.exit(failures ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
