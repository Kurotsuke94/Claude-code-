// Tests des règles Firestore — PHASE D1 : lots Firestore et lectures de règles.
// ÉMULATEUR uniquement, sur le VRAI firestore.rules (ou MX_RULES_PATH pour les
// tests de mutation) :
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/firestore_rules_d1_batches_test.js"
// Couvre :
//   0. garde-fou statique : pinSessionValid / _isResponsable = UNE lecture
//      (get) par document, aucun exists() — coût borné à 2 appels par
//      opération pour un responsable, sans dépendre d'un cache ;
//   1. équivalence stricte des contrôles d'identité après réécriture ;
//   2. config/assignments (option A) : responsables avec schéma strict ;
//   3. lots réels (missions PMP, tâches) de 1, 4, 10, 20, 21, 30 opérations,
//      découpés comme l'application (10 au plus) et en lot unique ;
//   4. responsable rétrogradé, technicien, administrateur.
// NB : l'émulateur compte les lectures de documents DISTINCTS par lot (une
// relecture du même document ne compte qu'une fois) ; la borne de 2 appels
// par opération rend les lots de 10 sûrs même SANS ce regroupement.
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { deleteField } = require('firebase/firestore');

const RULES_PATH = process.env.MX_RULES_PATH || path.join(__dirname, '..', 'firestore.rules');
let failures = 0, oks = 0;
function ok(label, cond) { if (!cond) { failures++; console.error('FAIL ' + label); } else { oks++; console.log('ok   ' + label); } }
async function check(label, fn) {
  try { await fn(); ok(label, true); }
  catch (e) { ok(label, false); console.error('   → ' + String(e.message).split('\n')[0]); }
}
function fnBody(src, name) {
  const i = src.indexOf('function ' + name + '(');
  if (i < 0) return null;
  let depth = 0, j = src.indexOf('{', i);
  for (let k = j; k < src.length; k++) {
    if (src[k] === '{') depth++;
    else if (src[k] === '}') { depth--; if (depth === 0) return src.slice(j, k + 1).replace(/\/\/.*$/gm, ''); }
  }
  return null;
}

(async () => {
  const SRC = fs.readFileSync(RULES_PATH, 'utf8');
  console.log('\n--- 0. Garde-fou statique : lectures des règles d\'identité ---');
  for (const name of ['pinSessionValid', '_isResponsable']) {
    const b = fnBody(SRC, name) || '';
    // Accès DOCUMENT uniquement (get/getAfter/exists sur un chemin) — pas les .get() de map.
    const gets = (b.match(/(^|[^.\w])(get|getAfter)\(\s*\/databases/g) || []).length;
    const exs = (b.match(/(^|[^.\w])(exists|existsAfter)\(/g) || []).length;
    ok('0.1 ' + name + ' : exactement 1 get() et aucun exists() (' + gets + ' get, ' + exs + ' exists)', gets === 1 && exs === 0);
  }
  ok('0.2 config/assignments : bloc dédié présent, sans écriture ouverte', /match \/config\/assignments \{[\s\S]*?allow create, update: if isLiveResponsableOrAdmin\(\) && assignmentsOk\(request\.resource\.data\);[\s\S]*?\}/.test(SRC)
    && !/match \/config\/assignments \{[^}]*allow (write|delete)/.test(SRC));

  const testEnv = await initializeTestEnvironment({ projectId: 'demo-maintix-rules', firestore: { rules: SRC, host: '127.0.0.1', port: 8090 } });
  const NOW_S = Math.floor(Date.now() / 1000);
  const pinAt = (uid, role, userId, at) => testEnv.authenticatedContext(uid, { firebase: { sign_in_provider: 'custom' }, auth_time: at, role, userId });
  const pin = (uid, role, userId) => pinAt(uid, role, userId, NOW_S);
  const kevin = pin('pinuser_kevin', 'responsable', 'kevin');
  const rose = pin('pinuser_rose', 'responsable', 'rose');          // fiche : role responsable (sans rank)
  const jordan = pin('pinuser_jordan', 'technicien', 'jordan');
  const forged = pin('pinuser_jordan', 'responsable', 'jordan');     // claim falsifié (fiche technicien)
  const demoted = pin('pinuser_ex', 'responsable', 'ex');            // rétrogradé (fiche technicien)
  const ghost = pin('pinuser_ghost', 'responsable', 'ghost');        // aucune fiche users / users_private
  const unknownDev = pin('pinuser_autre', 'responsable', 'kevin');   // appareil non enregistré
  const revoked = pin('pinuser_rev', 'responsable', 'rev');          // sessionsValidAfter postérieur
  const devRevoked = pin('pinuser_dr', 'responsable', 'dr');         // devicesValidAfter de cet appareil
  const expired = pinAt('pinuser_kevin', 'responsable', 'kevin', NOW_S - 31 * 86400);
  const anon = testEnv.authenticatedContext('anon-uid', { firebase: { sign_in_provider: 'anonymous' } });
  const admin = testEnv.authenticatedContext('admin-uid', { email: 'admin@maintix.local', firebase: { sign_in_provider: 'password' }, mxAdmin: true });
  const unauth = testEnv.unauthenticatedContext();
  const seed = async (p, data) => testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc(p).set(data); });
  const read = async (p) => { let v; await testEnv.withSecurityRulesDisabled(async (c) => { const s = await c.firestore().doc(p).get(); v = s.exists ? s.data() : null; }); return v; };
  await testEnv.clearFirestore();
  for (const [id, data] of [['kevin', { name: 'Kevin', role: 'responsable', rank: 'responsable' }], ['rose', { name: 'Rose', role: 'responsable' }],
                            ['jordan', { name: 'Jordan', role: 'technicien', rank: 'utilisateur' }], ['ex', { name: 'Ex', role: 'technicien', rank: 'utilisateur' }],
                            ['rev', { name: 'Rev', role: 'responsable', rank: 'responsable' }], ['dr', { name: 'Dr', role: 'responsable', rank: 'responsable' }]]) {
    await seed('users/' + id, data);
  }
  for (const u of ['kevin', 'rose', 'jordan', 'ex']) await seed('users_private/' + u, { devices: { ['pinuser_' + u]: 1 } });
  await seed('users_private/rev', { devices: { pinuser_rev: 1 }, sessionsValidAfter: NOW_S + 100 });
  await seed('users_private/dr', { devices: { pinuser_dr: 1 }, devicesValidAfter: { pinuser_dr: NOW_S + 100 } });

  // ═══ 1. Équivalence des contrôles d'identité ═══
  console.log('\n--- 1. Contrôles d\'identité inchangés ---');
  const T = (c, id) => c.firestore().doc('tasks/' + (id || 'lundi_matin'));
  await check('1.1 Responsable (rank) : écriture réservée aux responsables', () => assertSucceeds(T(kevin).set({ items: [] })));
  await check('1.2 Responsable (role seul, sans rank)', () => assertSucceeds(T(rose).set({ items: [] })));
  await check('1.3 Administrateur', () => assertSucceeds(T(admin).set({ items: [] })));
  for (const [n, c] of [['technicien', jordan], ['claim responsable falsifié', forged], ['responsable rétrogradé', demoted], ['fiche absente (users + users_private)', ghost],
                        ['appareil non enregistré', unknownDev], ['sessions révoquées (sessionsValidAfter)', revoked], ['appareil révoqué (devicesValidAfter)', devRevoked],
                        ['jeton de plus de 30 jours', expired], ['session anonyme', anon], ['sans session', unauth]]) {
    await check('1.4 ' + n + ' → refusé', () => assertFails(T(c).set({ items: [{ id: 'x' }] })));
  }
  // Session technicien (pinSessionValid seul) : coche de créneau légitime.
  const DC = (c, d) => c.firestore().doc('daily_claims/' + (d || '2026-11-16'));
  await check('1.5 Technicien, session valide : son créneau (pinSessionValid)', () => assertSucceeds(DC(jordan).set({ matin: { name: 'Jordan', lockedBy: '' } }, { merge: true })));
  await seed('users_private/jordan', { devices: { pinuser_jordan: 1 }, sessionsValidAfter: NOW_S + 100 });
  await check('1.6 Même technicien après révocation de ses sessions → refusé', () => assertFails(DC(jordan, '2026-11-17').set({ matin: { name: 'Jordan', lockedBy: '' } }, { merge: true })));
  await seed('users_private/jordan', { devices: { pinuser_jordan: 1 } });
  await testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc('users_private/jordan').delete(); });
  await check('1.7 Technicien sans fiche privée → refusé', () => assertFails(DC(jordan, '2026-11-18').set({ matin: { name: 'Jordan', lockedBy: '' } }, { merge: true })));
  await seed('users_private/jordan', { devices: { pinuser_jordan: 1 } });

  // ═══ 2. config/assignments (option A) ═══
  console.log('\n--- 2. config/assignments ---');
  const AS = (c) => c.firestore().doc('config/assignments');
  await seed('config/assignments', { lundi_matin: 'Jordan', lundi_soir: 'Dorian' });
  await check('2.1 Responsable : affecter un créneau (db.js:setAssignment)', () => assertSucceeds(AS(kevin).update({ mardi_journee: 'Jordan' })));
  await check('2.2 Responsable : modifier une affectation existante', () => assertSucceeds(AS(kevin).update({ lundi_matin: 'Lucas' })));
  await check('2.3 Responsable : libérer un créneau (valeur vide)', () => assertSucceeds(AS(kevin).update({ lundi_soir: '' })));
  await check('2.4 Responsable : weekend (samedi_soir, dimanche_soir)', () => assertSucceeds(AS(kevin).update({ samedi_soir: 'Jordan', dimanche_soir: 'Lucas' })));
  await check('2.5 Responsable : remise à zéro (promoteWeeklyToActive / rotation)', () => assertSucceeds(AS(kevin).set({})));
  await check('2.6 Responsable : clé inconnue → refusé', () => assertFails(AS(kevin).update({ lundi_nuit: 'Jordan' })));
  await check('2.7 Responsable : champ étranger (role) → refusé', () => assertFails(AS(kevin).update({ role: 'responsable' })));
  await check('2.8 Responsable : valeur non textuelle → refusé', () => assertFails(AS(kevin).update({ lundi_matin: { name: 'Jordan' } })));
  await check('2.9 Responsable : valeur > 120 caractères → refusé', () => assertFails(AS(kevin).update({ lundi_matin: 'x'.repeat(121) })));
  await check('2.10 Responsable : suppression du document → refusé', () => assertFails(AS(kevin).delete()));
  await seed('config/assignments', { lundi_matin: 'Jordan', lundi_soir: 'Dorian' });
  for (const [n, c] of [['technicien', jordan], ['claim responsable falsifié', forged], ['responsable rétrogradé', demoted], ['sessions révoquées', revoked],
                        ['session anonyme', anon], ['sans session', unauth]]) {
    await check('2.11 ' + n + ' : s\'affecter un créneau / tout remettre à zéro → refusé', async () => {
      await assertFails(AS(c).update({ lundi_matin: 'Jordan2' }));
      await assertFails(AS(c).set({}));
    });
  }
  ok('2.12 Affectations intactes après les tentatives refusées', JSON.stringify(await read('config/assignments')) === JSON.stringify({ lundi_matin: 'Jordan', lundi_soir: 'Dorian' }));
  await check('2.13 Administrateur : gestion (règle générique config/{docId} conservée)', () => assertSucceeds(AS(admin).set({ lundi_matin: 'Kevin' })));
  await check('2.14 Lecture libre (checklist, Accueil, slotReminders)', () => assertSucceeds(AS(unauth).get()));
  await check('2.15 Les autres documents config restent réservés à l\'administrateur (config/week)', () => assertFails(kevin.firestore().doc('config/week').set({ label: 'x' })));

  // ═══ 3. Lots réels ═══
  console.log('\n--- 3. Lots : missions PMP et tâches (1, 4, 10, 20, 21, 30) ---');
  const SIZES = [1, 4, 10, 20, 21, 30];
  const seedMissions = async (pre, n) => testEnv.withSecurityRulesDisabled(async (c) => { const b = c.firestore().batch(); for (let k = 0; k < n; k++) b.set(c.firestore().doc('missions/' + pre + k), { text: 'Mission PMP ' + k, pmpIntId: 'pi' + k, done: false, assignedTo: 'Jordan' }); await b.commit(); });
  const trashedCount = async (pre, n) => { let t = 0; await testEnv.withSecurityRulesDisabled(async (c) => { for (let k = 0; k < n; k++) { const d = (await c.firestore().doc('missions/' + pre + k).get()).data(); if (d && d.inTrash === true) t++; } }); return t; };
  const trashBatch = (ctx, pre, from, to) => { const db = ctx.firestore(); const b = db.batch(); for (let k = from; k < to; k++) b.update(db.doc('missions/' + pre + k), { inTrash: true, trashReason: 'Équipement supprimé', _trashType: 'Mission PMP' }); return b.commit(); };
  for (const n of SIZES) {
    await seedMissions('c' + n + '_', n);
    await check('3.1 Responsable : ' + n + ' mission(s) mises en corbeille par lots de 10 (pmp.js)', async () => {
      for (let i = 0; i < n; i += 10) await assertSucceeds(trashBatch(kevin, 'c' + n + '_', i, Math.min(n, i + 10)));
      const t = await trashedCount('c' + n + '_', n); if (t !== n) throw new Error(t + '/' + n);
    });
    await seedMissions('u' + n + '_', n);
    await check('3.2 Responsable : ' + n + ' mission(s) en lot UNIQUE (émulateur)', async () => { await assertSucceeds(trashBatch(kevin, 'u' + n + '_', 0, n)); const t = await trashedCount('u' + n + '_', n); if (t !== n) throw new Error(t + '/' + n); });
    await seedMissions('j' + n + '_', n);
    await check('3.3 Technicien : ' + n + ' mission(s) → refusé, aucune modification partielle', async () => { await assertFails(trashBatch(jordan, 'j' + n + '_', 0, Math.min(n, 10))); const t = await trashedCount('j' + n + '_', n); if (t !== 0) throw new Error(t + ' modifiée(s)'); });
    await check('3.4 Responsable rétrogradé : ' + n + ' mission(s) → refusé, rien modifié', async () => { await assertFails(trashBatch(demoted, 'j' + n + '_', 0, Math.min(n, 10))); const t = await trashedCount('j' + n + '_', n); if (t !== 0) throw new Error(t + ' modifiée(s)'); });
    await check('3.5 Administrateur : ' + n + ' mission(s) par lots de 10', async () => { for (let i = 0; i < n; i += 10) await assertSucceeds(trashBatch(admin, 'j' + n + '_', i, Math.min(n, i + 10))); });
  }
  console.log('\n--- 4. promoteWeeklyToActive : 21 tâches puis remise à zéro ---');
  const KEYS21 = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'].flatMap(d => ['matin', 'journee', 'soir'].map(s => d + '_' + s));
  const promote = async (ctx, items) => {
    const db = ctx.firestore();
    for (let i = 0; i < KEYS21.length; i += 10) {
      const b = db.batch(); KEYS21.slice(i, i + 10).forEach(k => b.set(db.doc('tasks/' + k), { items: items(k) })); await b.commit();
    }
    const r = db.batch(); r.set(db.doc('config/checks'), {}); r.set(db.doc('config/assignments'), {}); await r.commit();
  };
  await seed('config/checks', { 'jordan_2026_W47_2026-11-16_matin_t1': true });
  await seed('config/assignments', { lundi_matin: 'Jordan' });
  await check('4.1 Technicien : promotion → refusée dès le premier lot, coches et affectations intactes', async () => {
    await assertFails(promote(jordan, k => [{ id: 'hack', text: k }]));
    const c = await read('config/checks'), a = await read('config/assignments');
    if (!(c && c['jordan_2026_W47_2026-11-16_matin_t1'] === true && a && a.lundi_matin === 'Jordan')) throw new Error('remise à zéro effectuée');
  });
  await check('4.2 Responsable rétrogradé : promotion → refusée', () => assertFails(promote(demoted, k => [])));
  await check('4.3 Responsable : 21 tâches (3 lots de 10/10/1) puis remise à zéro des coches et affectations', async () => {
    await assertSucceeds(promote(kevin, k => [{ id: 't_' + k, text: 'Tâche ' + k, order: 0 }]));
    let all = true; for (const k of KEYS21) { const d = await read('tasks/' + k); if (!(d && d.items.length === 1 && d.items[0].id === 't_' + k)) all = false; }
    const c = await read('config/checks'), a = await read('config/assignments');
    if (!all || Object.keys(c).length !== 0 || Object.keys(a).length !== 0) throw new Error('état final incorrect');
  });
  await check('4.4 Relance identique (reprise) : aucune erreur, aucun doublon', async () => {
    await assertSucceeds(promote(kevin, k => [{ id: 't_' + k, text: 'Tâche ' + k, order: 0 }]));
    for (const k of KEYS21) { const d = await read('tasks/' + k); if (d.items.length !== 1) throw new Error('doublon ' + k); }
  });
  await check('4.5 Responsable : 21 tâches + remise à zéro en lot UNIQUE (23 opérations, émulateur)', async () => {
    const db = kevin.firestore(); const b = db.batch();
    KEYS21.forEach(k => b.set(db.doc('tasks/' + k), { items: [] })); b.set(db.doc('config/checks'), {}); b.set(db.doc('config/assignments'), {});
    await assertSucceeds(b.commit());
  });
  await check('4.6 Administrateur : promotion complète', () => assertSucceeds(promote(admin, k => [])));

  await testEnv.cleanup();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(2); });
