// Fonction serveur commitStockCheck (functions/stock-check.js + index.js).
// Émulateurs uniquement (jamais la production) :
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/stock_check_function_test.js"
// Volet A (Admin SDK sur l'émulateur Firestore) : contrôles avant écriture,
//   atomicité, validation répétée, identifiants inventés, lignes étrangères,
//   quantités relues côté serveur, inventaires de 150 et 400 lignes, reprise
//   idempotente, résolution de l'appelant (révocation, appareil, compte).
// Volet B (HTTP réel via l'émulateur Functions + Auth) : appel sans session,
//   session anonyme, session PIN technicien (jeton personnalisé), validation
//   répétée.
process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8090';
const path = require('path');
const FN = path.join(__dirname, '..', 'functions');
const admin = require(path.join(FN, 'node_modules', 'firebase-admin'));
const SC = require(path.join(FN, 'stock-check.js'));
const pinAuth = require(path.join(FN, 'pin-auth.js'));

const PROJECT = 'demo-maintix-pin';
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
async function rejects(label, p, code) {
  try { await p; ok(label, false, 'aucune erreur'); }
  catch (e) { ok(label, !code || e.code === code || (e.code && String(e.code).indexOf(code) >= 0), e.code + ' ' + e.message); }
}

admin.initializeApp({ projectId: PROJECT });
const db = admin.firestore();
const NOW_S = Math.floor(Date.now() / 1000);
const JORDAN = { name: 'Jordan', userId: 'jordan' };

async function clear() {
  for (const c of ['users', 'users_private', 'products', 'stock_movements', 'stock_checks']) {
    const s = await db.collection(c).get();
    for (const d of s.docs) {
      if (c === 'stock_checks') { const it = await d.ref.collection('items').get(); for (const x of it.docs) await x.ref.delete(); }
      await d.ref.delete();
    }
  }
}
const prod = async (id) => (await db.collection('products').doc(id).get()).data();
const movs = async () => (await db.collection('stock_movements').get()).docs.map(d => Object.assign({ id: d.id }, d.data()));
const items = async (cid) => (await db.collection('stock_checks').doc(cid).collection('items').get()).docs.map(d => Object.assign({ id: d.id }, d.data()));
const check = async (cid) => (await db.collection('stock_checks').doc(cid).get()).data();

async function seedBase() {
  await clear();
  await db.collection('users').doc('jordan').set({ name: 'Jordan', role: 'technicien', rank: 'utilisateur' });
  await db.collection('users').doc('kevin').set({ name: 'Kevin', role: 'responsable', rank: 'responsable' });
  await db.collection('users').doc('ex').set({ name: 'Ex', role: 'technicien', archived: true });
  await db.collection('users_private').doc('jordan').set({ devices: { pinuser_jordan: 1 } });
  await db.collection('users_private').doc('kevin').set({ devices: { pinuser_kevin: 1 }, sessionsValidAfter: NOW_S + 100 });
  await db.collection('users_private').doc('ex').set({ devices: { pinuser_ex: 1 } });
  await db.collection('products').doc('p1').set({ name: 'Ampoule', qty: 5, minQty: 2, maxQty: 10, location: 'Armoire A' });
  await db.collection('products').doc('p2').set({ name: 'Filtre', qty: '3', minQty: 1, location: 'Armoire A' });
  await db.collection('products').doc('p3').set({ name: 'Gants', qty: 8, minQty: 2, location: 'Réserve' });
  await db.collection('stock_checks').doc('c1').set({ status: 'in_progress', location: 'Armoire A', userId: 'jordan', userName: 'Jordan', draftCounts: { p1: '4' } });
  await db.collection('stock_checks').doc('cx').set({ status: 'cancelled', location: 'Armoire A' });
}

async function partA() {
  console.log('\n--- A1. Appelant (résolution et vérification de session) ---');
  const ctx = (o) => Object.assign({ kind: 'pin', uid: 'pinuser_jordan', userId: 'jordan', role: 'technicien', authTime: NOW_S }, o || {});
  await seedBase();
  const a1 = await SC.resolveActor(db, ctx(), pinAuth.shared._assertPinSession);
  ok('A1.1 Session PIN technicien valide → auteur Jordan', a1.name === 'Jordan' && a1.userId === 'jordan', a1);
  const adm = await SC.resolveActor(db, { kind: 'admin', email: 'chef.atelier@exemple.fr' }, pinAuth.shared._assertPinSession);
  ok('A1.2 Administrateur → accepté, auteur « Administrateur » (jamais l\'adresse e-mail : byName / validatedBy / commitBy)', adm.name === 'Administrateur' && adm.userId === '' && !/@|chef/.test(JSON.stringify(adm)), adm);
  await rejects('A1.3 Session anonyme → refusée', SC.resolveActor(db, { kind: 'anonymous', uid: 'x' }, pinAuth.shared._assertPinSession), 'unauthenticated');
  await rejects('A1.4 Compte e-mail ordinaire → refusé', SC.resolveActor(db, { kind: 'ordinary', uid: 'x' }, pinAuth.shared._assertPinSession), 'unauthenticated');
  await rejects('A1.5 Appareil non enregistré → refusé', SC.resolveActor(db, ctx({ uid: 'pinuser_autre' }), pinAuth.shared._assertPinSession), 'unauthenticated');
  await rejects('A1.6 Session révoquée (sessionsValidAfter) → refusée', SC.resolveActor(db, ctx({ uid: 'pinuser_kevin', userId: 'kevin', role: 'responsable' }), pinAuth.shared._assertPinSession), 'unauthenticated');
  await rejects('A1.7 Session de plus de 30 jours → refusée', SC.resolveActor(db, ctx({ authTime: NOW_S - 31 * 86400 }), pinAuth.shared._assertPinSession), 'unauthenticated');
  await rejects('A1.8 Utilisateur sans fiche privée → refusé', SC.resolveActor(db, ctx({ userId: 'fantome', uid: 'pinuser_fantome' }), pinAuth.shared._assertPinSession), 'unauthenticated');
  await rejects('A1.9 Compte archivé → refusé', SC.resolveActor(db, ctx({ userId: 'ex', uid: 'pinuser_ex' }), pinAuth.shared._assertPinSession), 'permission-denied');

  console.log('\n--- A2. Contrôles AVANT toute écriture (rien écrit si refus) ---');
  const snapshot = async () => JSON.stringify([await prod('p1'), await prod('p2'), await prod('p3'), (await movs()).length, (await check('c1')).status, (await items('c1')).length]);
  const before = await snapshot();
  await rejects('A2.1 État des lieux inventé → refusé', SC.commit(db, JORDAN, { checkId: 'inexistant', counts: { p1: 4 } }), 'not-found');
  await rejects('A2.2 Identifiant de produit inventé → refusé', SC.commit(db, JORDAN, { checkId: 'c1', counts: { p1: 4, zzz: 1 } }), 'failed-precondition');
  await rejects('A2.3 Ligne étrangère (produit d\'une autre zone) → refusée', SC.commit(db, JORDAN, { checkId: 'c1', counts: { p1: 4, p3: 0 } }), 'permission-denied');
  await rejects('A2.4 Quantité négative → refusée', SC.commit(db, JORDAN, { checkId: 'c1', counts: { p1: -1 } }), 'invalid-argument');
  await rejects('A2.5 Quantité décimale → refusée', SC.commit(db, JORDAN, { checkId: 'c1', counts: { p1: 1.5 } }), 'invalid-argument');
  await rejects('A2.6 Quantité texte → refusée', SC.commit(db, JORDAN, { checkId: 'c1', counts: { p1: '4' } }), 'invalid-argument');
  await rejects('A2.7 Aucune ligne → refusée', SC.commit(db, JORDAN, { checkId: 'c1', counts: {} }), 'invalid-argument');
  await rejects('A2.8 Identifiant malformé (chemin) → refusé', SC.commit(db, JORDAN, { checkId: 'c1/items/x', counts: { p1: 4 } }), 'invalid-argument');
  await rejects('A2.9 État des lieux abandonné → refusé', SC.commit(db, JORDAN, { checkId: 'cx', counts: { p1: 4 } }), 'failed-precondition');
  ok('A2.10 Aucune écriture après ces 9 refus (produits, mouvements, état des lieux, lignes)', (await snapshot()) === before);

  console.log('\n--- A3. Inventaire réel validé ---');
  await db.collection('products').doc('p1').update({ qty: 6 });            // ajout fait entre-temps sur un autre appareil
  const r = await SC.commit(db, JORDAN, { checkId: 'c1', counts: { p1: 4, p2: 3 } });
  ok('A3.1 Validation acceptée (2 lignes, 1 mouvement)', r.ok && r.checkedProducts === 2 && r.movements === 1, r);
  ok('A3.2 Quantités appliquées (p1 = 4, p2 = 3 en entier)', (await prod('p1')).qty === 4 && (await prod('p2')).qty === 3);
  const m = await movs();
  ok('A3.3 Mouvement « inventaire » p1 : avant RELU côté serveur (6, pas une valeur du navigateur) → 4, auteur Jordan',
    m.length === 1 && m[0].id === 'c1_p1' && m[0].type === 'inventaire' && m[0].qtyBefore === 6 && m[0].qtyAfter === 4 && m[0].delta === -2 && m[0].byUserId === 'jordan' && m[0].checkId === 'c1', m);
  ok('A3.4 Pas de mouvement sans écart (p2 « 3 » → 3)', !m.some(x => x.productId === 'p2'));
  const c = await check('c1'), it = await items('c1');
  ok('A3.5 État des lieux clôturé (done, validé par Jordan, brouillon effacé)', c.status === 'done' && c.validatedBy === 'Jordan' && c.validatedByUserId === 'jordan' && !('draftCounts' in c) && c.checkedProducts === 2, c);
  ok('A3.6 Lignes d\'inventaire écrites (2, identifiants = produits)', it.length === 2 && it.map(x => x.id).sort().join() === 'p1,p2' && it.find(x => x.id === 'p1').countedQty === 4);
  ok('A3.7 Produits marqués contrôlés (lastCheckId = c1)', (await prod('p1')).lastCheckId === 'c1' && !!(await prod('p1')).lastCheckAt);

  console.log('\n--- A4. Validation répétée ---');
  await rejects('A4.1 Deuxième validation du même état des lieux → refusée', SC.commit(db, JORDAN, { checkId: 'c1', counts: { p1: 99 } }), 'already-exists');
  ok('A4.2 Rien de réécrit (p1 = 4, 1 seul mouvement)', (await prod('p1')).qty === 4 && (await movs()).length === 1);
  await db.collection('stock_checks').doc('c2').set({ status: 'in_progress', location: 'Armoire A' });
  const [x1, x2] = await Promise.allSettled([SC.commit(db, JORDAN, { checkId: 'c2', counts: { p1: 7 } }), SC.commit(db, JORDAN, { checkId: 'c2', counts: { p1: 8 } })]);
  ok('A4.3 Deux validations SIMULTANÉES : une seule acceptée', [x1, x2].filter(x => x.status === 'fulfilled').length === 1, [x1.status, x2.status]);
  ok('A4.4 Un seul mouvement pour c2', (await movs()).filter(x => x.checkId === 'c2').length === 1);

  console.log('\n--- A5. Volumes (limite de 500 écritures par transaction) ---');
  await clear();
  await db.collection('users').doc('jordan').set({ name: 'Jordan', role: 'technicien' });
  let limitEnforced = false;
  try { const bb = db.batch(); for (let i = 0; i < 501; i++) bb.set(db.collection('limit_probe').doc('d' + i), { i }); await bb.commit(); }
  catch (e) { limitEnforced = /500|maximum|too many/i.test(e.message); }
  console.log('     (émulateur : limite de 500 écritures ' + (limitEnforced ? 'APPLIQUÉE' : 'non appliquée — garantie par construction : 3 × 150 + 1 = 451 par transaction') + ')');
  await seedZone('Z150', 150, 'big150');
  const r150 = await SC.commit(db, JORDAN, { checkId: 'big150', counts: countsFor('Z150', 150) });
  ok('A5.1 [11] Inventaire de 150 lignes en UNE transaction (chunks = 1)', r150.ok && r150.chunks === 1 && (await check('big150')).status === 'done' && (await items('big150')).length === 150, r150);
  ok('A5.2 150 lignes : un mouvement par écart', (await movs()).filter(x => x.checkId === 'big150').length === r150.movements && r150.movements > 0);

  console.log('\n--- A6. Grand inventaire (> 150 lignes) : référence sans interruption ---');
  await seedZone('Z250', 250, 'ref');
  const rRef = await SC.commit(db, JORDAN, { checkId: 'ref', counts: countsFor('Z250', 250) });
  const REF = await snapshotZone('Z250', 'ref');
  _REF_QTY = REF.qty; _REF_MOVS = REF.movs;   // référence réutilisée par le volet B (HTTP)
  ok('A6.1 [12] 250 lignes (2 paquets) validé, produits contrôlés = 250', rRef.ok && rRef.chunks === 2 && (await check('ref')).status === 'done' && (await check('ref')).checkedProducts === 250 && (await items('ref')).length === 250, rRef);
  ok('A6.2 [12] Saisie enregistrée côté serveur (stock_checks/ref/commit/{runId})', (await db.collection('stock_checks').doc('ref').collection('commit').get()).size === 1);
  await rejects('A6.3 [13] Nouvelle validation après clôture → refusée', SC.commit(db, JORDAN, { checkId: 'ref', counts: countsFor('Z250', 250) }), 'already-exists');
  await rejects('A6.4 [13] Reprise après clôture → refusée', SC.commit(db, JORDAN, { checkId: 'ref', resumeRunId: (await check('ref')).commitRunId }), 'already-exists');

  console.log('\n--- A6b. Validation par un Administrateur (m-D) : aucun e-mail enregistré ---');
  // Auteur obtenu comme en production : resolveActor sur un contexte
  // « admin » portant une adresse e-mail (pin-auth._caller), puis commit réel.
  const ADMIN = await SC.resolveActor(db, { kind: 'admin', uid: 'adm-1', email: 'chef.atelier@exemple.fr' }, pinAuth.shared._assertPinSession);
  await seedZone('Z150', 150, 'adm-small');
  const rAs = await SC.commit(db, ADMIN, { checkId: 'adm-small', counts: countsFor('Z150', 150, 3) });
  const cAs = await check('adm-small'), mAs = (await movs()).filter(x => x.checkId === 'adm-small');
  ok('A6b.1 Petit inventaire (1 transaction) validé par l\'Administrateur : validatedBy « Administrateur », userId vide', rAs.ok && rAs.chunks === 1 && cAs.status === 'done' && cAs.validatedBy === 'Administrateur' && cAs.validatedByUserId === '', cAs);
  ok('A6b.2 Mouvements d\'inventaire : byName « Administrateur » sur chacun', mAs.length === rAs.movements && mAs.length > 0 && mAs.every(x => x.byName === 'Administrateur' && x.byUserId === ''), mAs.slice(0, 2));
  await seedZone('Z250', 250, 'adm-big');
  const rAb = await SC.commit(db, ADMIN, { checkId: 'adm-big', counts: countsFor('Z250', 250, 5) });
  const cAb = await check('adm-big'), mAb = (await movs()).filter(x => x.checkId === 'adm-big');
  const inAb = (await db.collection('stock_checks').doc('adm-big').collection('commit').get()).docs.map(d => d.data());
  ok('A6b.3 Grand inventaire (2 paquets) : commitBy et validatedBy « Administrateur », saisie enregistrée avec byName « Administrateur »', rAb.ok && rAb.chunks === 2 && cAb.status === 'done' && cAb.commitBy === 'Administrateur' && cAb.validatedBy === 'Administrateur' && inAb.length === 1 && inAb[0].byName === 'Administrateur', { commitBy: cAb.commitBy, validatedBy: cAb.validatedBy, input: inAb.map(x => x.byName) });
  ok('A6b.4 Grand inventaire : tous les mouvements byName « Administrateur »', mAb.length === rAb.movements && mAb.length > 0 && mAb.every(x => x.byName === 'Administrateur'));
  ok('A6b.5 Aucune adresse e-mail (ni « chef.atelier ») dans les états des lieux, saisies et mouvements de l\'Administrateur', ![cAs, cAb].concat(inAb, mAs, mAb).some(x => /@|chef\.atelier/.test(JSON.stringify(x))));

  console.log('\n--- A7. Coupure après le premier paquet, reprise (même / autre appareil) ---');
  await seedZone('Z250', 250, 'cut');
  await rejects('A7.1 Coupure simulée après le 1er paquet', SC.commit(db, JORDAN, { checkId: 'cut', counts: countsFor('Z250', 250) }, { stopAfterChunks: 1 }), 'aborted');
  let cc = await check('cut');
  ok('A7.2 État « en validation », 150 / 250 traités, paquet 0 fait', cc.status === 'committing' && cc.commitProcessed === 150 && JSON.stringify(cc.commitDoneChunks) === '[0]' && cc.commitTotal === 250, cc);
  ok('A7.3 Écritures du 1er paquet conservées (150 lignes)', (await items('cut')).length === 150);
  const runId = cc.commitRunId;   // ce que l'interface relit dans Firestore après rechargement
  await rejects('A7.4 [7] Reprise immédiate (verrou encore actif) → refusée, message d\'attente', SC.commit(db, KEVIN, { checkId: 'cut', resumeRunId: runId }), 'failed-precondition');
  await rejects('A7.5 Reprise avec un identifiant d\'exécution inconnu → refusée', SC.commit(db, KEVIN, { checkId: 'cut', resumeRunId: 'a'.repeat(24) }, { clock: later }), 'permission-denied');
  await rejects('A7.6 [9] Nouvelle saisie PLUS COURTE (≤ 150) sur l\'état « en validation » → refusée', SC.commit(db, KEVIN, { checkId: 'cut', counts: { [zoneIds('Z250')[0]]: 1 } }, { clock: later }), 'failed-precondition');
  await rejects('A7.7 [9] Nouvelle saisie DIFFÉRENTE (> 150) sur l\'état « en validation » → refusée', SC.commit(db, KEVIN, { checkId: 'cut', counts: countsFor('Z250', 250, 7) }, { clock: later }), 'failed-precondition');
  const rRes = await SC.commit(db, KEVIN, { checkId: 'cut', resumeRunId: runId }, { clock: later });
  ok('A7.8 [5][6] Reprise (après expiration, depuis un AUTRE appareil / utilisateur, identifiant relu dans Firestore) : terminée', rRes.ok && rRes.resumed === true && rRes.chunksWrittenNow === 1 && (await check('cut')).status === 'done', rRes);
  ok('A7.9 [9] Produits contrôlés = 250 (saisie enregistrée, jamais la saisie plus courte)', (await check('cut')).checkedProducts === 250);
  const CUT = await snapshotZone('Z250', 'cut');
  ok('A7.10 [10] Quantités identiques à l\'exécution sans interruption', JSON.stringify(CUT.qty) === JSON.stringify(REF.qty));
  ok('A7.11 [10][14] Mouvements identiques (produit, avant, après, écart), aucun doublon', JSON.stringify(CUT.movs) === JSON.stringify(REF.movs) && CUT.movs.length === REF.movs.length, [CUT.movs.length, REF.movs.length]);
  ok('A7.12 [14] Une ligne d\'inventaire par produit (250)', (await items('cut')).length === 250);
  ok('A7.13 Trace de la reprise (repris par Kevin)', (await check('cut')).commitResumedBy === 'Kevin');

  console.log('\n--- A8. Exécution expirée qui se « réveille » : aucune écriture ---');
  await seedZone('Z250', 250, 'zomb');
  await rejects('A8.1 Coupure après le 1er paquet (exécution A)', SC.commit(db, JORDAN, { checkId: 'zomb', counts: countsFor('Z250', 250) }, { stopAfterChunks: 1 }), 'aborted');
  const zc = await check('zomb'), leaseA = zc.commitLeaseId;
  await rejects('A8.2 Reprise B après expiration (prend le verrou, coupée avant d\'écrire)', SC.commit(db, KEVIN, { checkId: 'zomb', resumeRunId: zc.commitRunId }, { clock: later, stopAfterChunks: 0 }), 'aborted');
  const before8 = (await items('zomb')).length;
  await rejects('A8.3 [7] Exécution A expirée qui reprend avec son ancien verrou → refusée (verrou perdu)', SC._internals.runChunks(db, JORDAN, db.collection('stock_checks').doc('zomb'), zc.commitRunId, leaseA, () => Date.now(), {}, false), 'aborted');
  ok('A8.4 … sans aucune écriture', (await items('zomb')).length === before8 && (await check('zomb')).commitProcessed === 150);
  const r8 = await SC.commit(db, KEVIN, { checkId: 'zomb', resumeRunId: zc.commitRunId }, { clock: muchLater });
  ok('A8.5 Reprise sécurisée après nouvelle expiration : terminée, quantités = référence', r8.ok && JSON.stringify((await snapshotZone('Z250', 'zomb')).qty) === JSON.stringify(REF.qty));

  console.log('\n--- A9. Deux appareils simultanés, deux saisies différentes ---');
  await seedZone('Z250', 250, 'duo');
  const [d1, d2] = await Promise.allSettled([
    SC.commit(db, JORDAN, { checkId: 'duo', counts: countsFor('Z250', 250, 0) }),
    SC.commit(db, KEVIN, { checkId: 'duo', counts: countsFor('Z250', 250, 5) }),
  ]);
  const winners = [d1, d2].filter(x => x.status === 'fulfilled');
  ok('A9.1 [2] Une seule exécution autorisée', winners.length === 1, [d1.status, d2.status, (d1.reason || d2.reason || {}).message]);
  const loser = [d1, d2].find(x => x.status === 'rejected');
  ok('A9.2 [2] Le second appareil reçoit un refus clair', !!loser && /déjà en cours|interrompue|déjà validé/.test(loser.reason.message), loser && loser.reason.message);
  const wonOffset = d1.status === 'fulfilled' ? 0 : 5;
  const DUO = await snapshotZone('Z250', 'duo');
  const expected = countsFor('Z250', 250, wonOffset);
  ok('A9.3 [3] Aucun mélange : toutes les quantités = la saisie gagnante', Object.keys(expected).every(id => DUO.qtyById[id] === expected[id]));

  console.log('\n--- A10. Produit déplacé de zone pendant la validation (P4) ---');
  await seedZone('Z250', 250, 'zone');
  await rejects('A10.1 Coupure après le 1er paquet', SC.commit(db, JORDAN, { checkId: 'zone', counts: countsFor('Z250', 250) }, { stopAfterChunks: 1 }), 'aborted');
  const ids250 = zoneIds('Z250'), moved = ids250[200];          // produit du 2e paquet
  const qMoved = (await prod(moved)).qty;
  await db.collection('products').doc(moved).update({ location: 'Ailleurs' });
  const rc = (await check('zone')).commitRunId;
  await rejects('A10.2 [8] Reprise : produit sorti de la zone → refusée', SC.commit(db, KEVIN, { checkId: 'zone', resumeRunId: rc }, { clock: later }), 'permission-denied');
  let z = await check('zone');
  ok('A10.3 [8] Pas de clôture : toujours « en validation », 150 traités, erreur de zone consignée', z.status === 'committing' && z.commitProcessed === 150 && z.commitError && z.commitError.kind === 'zone', z.commitError);
  ok('A10.4 [8] Paquet concerné NON écrit (aucune ligne ni quantité du 2e paquet)', (await items('zone')).length === 150 && (await prod(ids250[249])).lastCheckId !== 'zone' && (await prod(moved)).qty === qMoved);
  ok('A10.5 Verrou libéré pour une reprise sûre', z.commitLeaseUntil === 0);
  await db.collection('products').doc(moved).update({ location: 'Z250' });
  const rz = await SC.commit(db, KEVIN, { checkId: 'zone', resumeRunId: rc });
  ok('A10.6 [8] Produit remis dans sa zone : reprise terminée sans doublon, quantités = référence',
    rz.ok && (await check('zone')).status === 'done' && (await items('zone')).length === 250 && JSON.stringify((await snapshotZone('Z250', 'zone')).qty) === JSON.stringify(REF.qty));
  ok('A10.7 [14] Mouvements identiques à la référence (aucun doublon)', JSON.stringify((await snapshotZone('Z250', 'zone')).movs) === JSON.stringify(REF.movs));

  console.log('\n--- A11. Chemin ≤ 150 lignes et reprises invalides ---');
  await seedZone('Z250', 250, 'p3');
  await rejects('A11.1 Coupure', SC.commit(db, JORDAN, { checkId: 'p3', counts: countsFor('Z250', 250) }, { stopAfterChunks: 1 }), 'aborted');
  await rejects('A11.2 [P3] Chemin ≤ 150 lignes sur un état « en validation » → refusé', SC.commit(db, JORDAN, { checkId: 'p3', counts: { [zoneIds('Z250')[0]]: 3 } }), 'failed-precondition');
  await db.collection('stock_checks').doc('ip').set({ status: 'in_progress', location: 'Z250' });
  await rejects('A11.3 Reprise d\'un état des lieux simplement « en cours » → refusée', SC.commit(db, JORDAN, { checkId: 'ip', resumeRunId: 'b'.repeat(24) }), 'failed-precondition');
  await rejects('A11.4 Identifiant d\'exécution malformé → refusé', SC.commit(db, JORDAN, { checkId: 'p3', resumeRunId: '../x' }), 'invalid-argument');

  console.log('\n--- A12. Reprise : sans counts, saisie enregistrée exclusive, reprises simultanées ---');
  await seedZone('Z250', 250, 'nc');
  await rejects('A12.1 Coupure après le 1er paquet', SC.commit(db, JORDAN, { checkId: 'nc', counts: countsFor('Z250', 250) }, { stopAfterChunks: 1 }), 'aborted');
  const ncRun = (await check('nc')).commitRunId;
  const resNc = await SC.commit(db, KEVIN, { checkId: 'nc', resumeRunId: ncRun }, { clock: later });   // AUCUN champ counts
  ok('A12.2 Reprise SANS counts (données = { checkId, resumeRunId } uniquement) : terminée', resNc.ok && resNc.resumed === true && (await check('nc')).status === 'done', resNc);
  ok('A12.3 Résultat identique à la référence (quantités et mouvements)', JSON.stringify((await snapshotZone('Z250', 'nc')).qty) === JSON.stringify(REF.qty) && JSON.stringify((await snapshotZone('Z250', 'nc')).movs) === JSON.stringify(REF.movs));
  await seedZone('Z250', 250, 'xc');
  await rejects('A12.4 Coupure après le 1er paquet', SC.commit(db, JORDAN, { checkId: 'xc', counts: countsFor('Z250', 250) }, { stopAfterChunks: 1 }), 'aborted');
  const xcRun = (await check('xc')).commitRunId;
  const forged = countsFor('Z250', 250, 9);   // saisie différente envoyée EN PLUS de resumeRunId
  const resXc = await SC.commit(db, KEVIN, { checkId: 'xc', resumeRunId: xcRun, counts: forged }, { clock: later });
  const XC = await snapshotZone('Z250', 'xc');
  ok('A12.5 Reprise accompagnée d\'une autre saisie : la saisie transmise est IGNORÉE, seule la saisie enregistrée est appliquée',
    resXc.ok && JSON.stringify(XC.qty) === JSON.stringify(REF.qty) && !Object.keys(forged).some(id => forged[id] !== countsFor('Z250', 250)[id] && XC.qtyById[id] === forged[id] && XC.qtyById[id] !== countsFor('Z250', 250)[id]));
  await seedZone('Z250', 250, 'dr');
  await rejects('A12.6 Coupure après le 1er paquet', SC.commit(db, JORDAN, { checkId: 'dr', counts: countsFor('Z250', 250) }, { stopAfterChunks: 1 }), 'aborted');
  const drRun = (await check('dr')).commitRunId;
  const [q1, q2] = await Promise.allSettled([
    SC.commit(db, JORDAN, { checkId: 'dr', resumeRunId: drRun }, { clock: later }),
    SC.commit(db, KEVIN, { checkId: 'dr', resumeRunId: drRun }, { clock: later }),
  ]);
  const okResumes = [q1, q2].filter(x => x.status === 'fulfilled');
  const refused = [q1, q2].find(x => x.status === 'rejected');
  ok('A12.7 Deux reprises SIMULTANÉES : une seule aboutit', okResumes.length === 1, [q1.status, q2.status]);
  ok('A12.8 L\'autre est refusée (verrou actif ou déjà validé), sans écriture', !!refused && /réessayez|déjà validé|perdu son verrou/.test(refused.reason.message), refused && refused.reason.message);
  const DR = await snapshotZone('Z250', 'dr');
  ok('A12.9 Après deux reprises simultanées : quantités et mouvements = référence, aucun doublon',
    JSON.stringify(DR.qty) === JSON.stringify(REF.qty) && JSON.stringify(DR.movs) === JSON.stringify(REF.movs) && (await items('dr')).length === 250 && (await check('dr')).checkedProducts === 250);
  const allMov = await movs();
  const dupKeys = {}; allMov.forEach(m => { const k = m.checkId + '|' + m.productId; dupKeys[k] = (dupKeys[k] || 0) + 1; });
  ok('A12.10 Sur TOUS les inventaires du test : au plus un mouvement par (état des lieux, produit)', Object.values(dupKeys).every(n => n === 1), Object.entries(dupKeys).filter(e => e[1] > 1).slice(0, 3));

  console.log('\n--- A13. Familles et Zones V1 : périmètre par identifiant de zone ---');
  const TX = require(path.join(__dirname, '..', 'assets', 'js', 'utils', 'stock-taxonomy.js'));
  const pz = [{ zoneId: 'zone-r', location: 'Réserve' }, { zoneId: 'zone-r', location: 'Ancien nom' }, { location: 'Réserve' }, {}, { location: '' },
              { zoneId: 'zone-a-definir', location: 'À définir' }, { zoneId: '', location: 'Réserve' }, { location: 'Tous les produits' }];
  const cz = [{ zoneId: 'zone-r', location: 'Réserve' }, { location: 'Réserve' }, { location: SC.ALL_LOCATIONS }, { zoneId: 'zone-a-definir', location: 'À définir' }, { zoneId: '', location: 'Réserve' }];
  ok('A13.1 Périmètre serveur IDENTIQUE au client (stock-taxonomy.js) sur toutes les combinaisons',
    cz.every(c => pz.every(p => SC.inScope(c, p) === TX.inCheckScope(c, p))) && SC.ZONE_UNDEF_ID === TX.ZONE_UNDEF_ID);
  await db.collection('products').doc('z1').set({ name: 'Joint', qty: 4, minQty: 1, maxQty: 10, zoneId: 'zone-r', location: 'Réserve', familyId: 'fam-plomberie' });
  await db.collection('products').doc('z2').set({ name: 'Raccord', qty: 2, minQty: 1, zoneId: 'zone-r', location: 'Ancien nom' });   // libellé périmé (renommage en cours)
  await db.collection('products').doc('z3').set({ name: 'Câble', qty: 7, minQty: 1, zoneId: 'zone-x', location: 'Réserve' });     // même libellé, AUTRE zone
  await db.collection('products').doc('z4').set({ name: 'Ancien', qty: 1, minQty: 1, location: 'Réserve' });                       // non migré
  await db.collection('products').doc('z5').set({ name: 'Sans zone', qty: 3, minQty: 1 });
  await db.collection('stock_checks').doc('cz').set({ status: 'in_progress', location: 'Réserve', zoneId: 'zone-r', userId: 'jordan', userName: 'Jordan' });
  await rejects('A13.2 Article d\'une autre zone portant le même libellé → refusé', SC.commit(db, JORDAN, { checkId: 'cz', counts: { z1: 3, z3: 0 } }), 'permission-denied');
  await rejects('A13.3 Ancien article non migré (libellé identique, sans zoneId) → refusé', SC.commit(db, JORDAN, { checkId: 'cz', counts: { z1: 3, z4: 0 } }), 'permission-denied');
  const rz13 = await SC.commit(db, JORDAN, { checkId: 'cz', counts: { z1: 3, z2: 2 } });
  ok('A13.4 Articles de la zone (même avec un libellé périmé) : validé', rz13.ok && (await check('cz')).status === 'done', rz13);
  const mz1 = (await movs()).find(m => m.checkId === 'cz' && m.productId === 'z1');
  ok('A13.5 Mouvement « inventaire » : zoneId recopié', mz1 && mz1.zoneId === 'zone-r' && mz1.qtyBefore === 4 && mz1.qtyAfter === 3, mz1);
  const iz = await db.collection('stock_checks').doc('cz').collection('items').doc('z1').get();
  ok('A13.6 Ligne d\'inventaire : zoneId recopié', iz.exists && iz.data().zoneId === 'zone-r');
  ok('A13.7 Quantité inchangée = aucun mouvement (z2 compté 2)', !(await movs()).some(m => m.checkId === 'cz' && m.productId === 'z2'));
  ok('A13.8 Famille de l\'article jamais modifiée par un inventaire', (await prod('z1')).familyId === 'fam-plomberie');
  await db.collection('stock_checks').doc('cu').set({ status: 'in_progress', location: 'À définir', zoneId: 'zone-a-definir', userId: 'jordan', userName: 'Jordan' });
  const ru13 = await SC.commit(db, JORDAN, { checkId: 'cu', counts: { z5: 5 } });
  ok('A13.9 Zone « À définir » : article sans zone ni emplacement inclus', ru13.ok && (await prod('z5')).qty === 5);
  const mz5 = (await movs()).find(m => m.checkId === 'cu' && m.productId === 'z5');
  ok('A13.10 Article sans zoneId : pas de champ zoneId dans le mouvement (aucune donnée inventée)', mz5 && !('zoneId' in mz5));
}

// ── Aides des sections A5 à A11 ──
const KEVIN = { name: 'Kevin', userId: 'kevin' };
const later = () => Date.now() + 121000;
const muchLater = () => Date.now() + 250000;
const _zones = {};
function zoneIds(zone) { return _zones[zone]; }
// Quantités comptées déterministes (offset : seconde saisie différente).
function countsFor(zone, n, offset) {
  const o = {}; zoneIds(zone).slice(0, n).forEach((id, i) => { o[id] = (i * 7 + (offset || 0)) % 13; }); return o;
}
// Produits de la zone remis à l'état initial + nouvel état des lieux « en cours ».
async function seedZone(zone, n, checkId) {
  const ids = Array.from({ length: n }, (_, i) => zone + '_' + String(i).padStart(3, '0'));
  _zones[zone] = ids;
  let b = db.batch(), k = 0;
  for (let i = 0; i < n; i++) {
    b.set(db.collection('products').doc(ids[i]), { name: zone + ' ' + i, qty: i % 9, minQty: 2, location: zone });
    if (++k === 200) { await b.commit(); b = db.batch(); k = 0; }
  }
  await b.commit();
  await db.collection('stock_checks').doc(checkId).set({ status: 'in_progress', location: zone, userId: 'jordan' });
}
// Quantités et mouvements d'une zone pour un état des lieux (comparables).
async function snapshotZone(zone, checkId) {
  const ids = zoneIds(zone), qty = [], qtyById = {};
  for (let i = 0; i < ids.length; i += 300) {
    (await db.getAll(...ids.slice(i, i + 300).map(id => db.collection('products').doc(id)))).forEach(s => { qty.push(s.data().qty); qtyById[s.id] = s.data().qty; });
  }
  const m = (await db.collection('stock_movements').where('checkId', '==', checkId).get()).docs.map(d => d.data())
    .map(x => [x.productId, x.qtyBefore, x.qtyAfter, x.delta].join('|')).sort();
  return { qty, qtyById, movs: m };
}

// ── Volet B : appel HTTP réel (émulateurs Functions + Auth) ─────────────────
async function partB() {
  const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (!AUTH) { console.log('\n(volet B non exécuté : émulateur Auth absent)'); return; }
  console.log('\n--- B. Appel HTTP réel de commitStockCheck ---');
  const URL = 'http://127.0.0.1:5002/' + PROJECT + '/europe-west1/commitStockCheck';
  const call = async (token, data) => {
    const r = await fetch(URL, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, token ? { Authorization: 'Bearer ' + token } : {}), body: JSON.stringify({ data }) });
    return r.json();
  };
  const idp = (p, body) => fetch('http://' + AUTH + '/identitytoolkit.googleapis.com/v1/' + p + '?key=fake-api-key', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
  // Jeton personnalisé NON signé (accepté par l'émulateur Auth uniquement).
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const customToken = (uid, claims) => b64({ alg: 'none', typ: 'JWT' }) + '.' + b64({
    aud: 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit',
    iat: NOW_S, exp: NOW_S + 3600, iss: 'firebase-auth-emulator@example.com', sub: 'firebase-auth-emulator@example.com', uid, claims }) + '.';
  await seedBase();
  const r0 = await call(null, { checkId: 'c1', counts: { p1: 4 } });
  ok('B1 Sans session → UNAUTHENTICATED', r0.error && r0.error.status === 'UNAUTHENTICATED', r0);
  const anonTok = (await idp('accounts:signUp', { returnSecureToken: true })).idToken;
  const r1 = await call(anonTok, { checkId: 'c1', counts: { p1: 4 } });
  ok('B2 Session anonyme → UNAUTHENTICATED', r1.error && r1.error.status === 'UNAUTHENTICATED', r1);
  const pinTok = (await idp('accounts:signInWithCustomToken', { token: customToken('pinuser_jordan', { role: 'technicien', userId: 'jordan' }), returnSecureToken: true })).idToken;
  ok('B3 Jeton de session PIN obtenu (émulateur Auth)', !!pinTok);
  const r3 = await call(pinTok, { checkId: 'c1', counts: { p1: 4, p3: 1 } });
  ok('B4 Technicien PIN : ligne étrangère → PERMISSION_DENIED', r3.error && r3.error.status === 'PERMISSION_DENIED', r3);
  const r4 = await call(pinTok, { checkId: 'c1', counts: { p1: 4, p2: 3 } });
  ok('B5 Technicien PIN : inventaire réel validé', r4.result && r4.result.ok === true && r4.result.movements === 1, r4);
  ok('B6 Écritures faites par le serveur (p1 = 4, état des lieux done, auteur Jordan)', (await prod('p1')).qty === 4 && (await check('c1')).status === 'done' && (await movs())[0].byUserId === 'jordan');
  const r5 = await call(pinTok, { checkId: 'c1', counts: { p1: 4 } });
  ok('B7 Validation répétée → ALREADY_EXISTS', r5.error && r5.error.status === 'ALREADY_EXISTS', r5);
  const otherTok = (await idp('accounts:signInWithCustomToken', { token: customToken('pinuser_inconnu', { role: 'technicien', userId: 'jordan' }), returnSecureToken: true })).idToken;
  const r6 = await call(otherTok, { checkId: 'c2x', counts: { p1: 1 } });
  ok('B8 Jeton PIN d\'un appareil non enregistré → UNAUTHENTICATED', r6.error && r6.error.status === 'UNAUTHENTICATED', r6);

  // Reprise par l'appel HTTP RÉEL (même charge utile que db.js:resumeStockCheck).
  await seedZone('Z250', 250, 'http');
  await db.collection('stock_checks').doc('http').update({ userId: 'jordan' });
  try { await SC.commit(db, JORDAN, { checkId: 'http', counts: countsFor('Z250', 250) }, { stopAfterChunks: 1 }); } catch (e) { /* coupure simulée */ }
  const hRun = (await check('http')).commitRunId;
  const r7 = await call(pinTok, { checkId: 'http', resumeRunId: hRun });
  ok('B9 HTTP : reprise avant expiration du verrou → refusée avec délai d\'attente', r7.error && r7.error.status === 'FAILED_PRECONDITION' && /réessayez dans/.test(r7.error.message) && r7.error.details && r7.error.details.kind === 'lease', r7);
  const r8 = await call(pinTok, { checkId: 'http', resumeRunId: 'c'.repeat(24) });
  ok('B10 HTTP : mauvais identifiant d\'exécution → PERMISSION_DENIED', r8.error && r8.error.status === 'PERMISSION_DENIED', r8);
  await db.collection('stock_checks').doc('http').update({ commitLeaseUntil: Date.now() - 1000 });   // expiration du verrou (temps écoulé)
  const r9 = await call(pinTok, { checkId: 'http', resumeRunId: hRun });   // AUCUN champ counts
  ok('B11 HTTP : reprise SANS counts après expiration → validée', r9.result && r9.result.ok === true && r9.result.resumed === true && r9.result.checkedProducts === 250, r9);
  ok('B12 HTTP : quantités et mouvements = référence', JSON.stringify((await snapshotZone('Z250', 'http')).qty) === JSON.stringify(_REF_QTY) && JSON.stringify((await snapshotZone('Z250', 'http')).movs) === JSON.stringify(_REF_MOVS));
}
let _REF_QTY = null, _REF_MOVS = null;

(async () => {
  await partA();
  await partB();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
