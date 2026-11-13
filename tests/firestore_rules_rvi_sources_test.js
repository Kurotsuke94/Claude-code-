// Tests des règles Firestore — SÉCURISATION PHASE C (C1 + C2) : données
// sources du RVI (interventions, int_transfers) et collections annexes
// (tasks, missions, config/checks, config/notes, daily_claims).
// ÉMULATEUR uniquement, sur le VRAI firestore.rules (jamais un brouillon) :
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/firestore_rules_rvi_sources_test.js"
// Données écrites = celles de l'application : interventions.js (_newInt,
// _startInt, _pauseInt, _closeInt, _transferInt, _acceptXfr, _refuseXfr,
// _decideReport), mes-missions.js (clôture, commentaires, cpSlot,
// signalement d'anomalie), trash.js, db.js (setCheck, resetChecks,
// setNote, setTasks, setDailyClaim, addMission), mes-missions.js (missions).
// Aucune donnée réelle : jeu de test fictif.
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { serverTimestamp, arrayUnion, deleteField } = require('firebase/firestore');

const RULES_PATH = process.env.MX_RULES_PATH || path.join(__dirname, '..', 'firestore.rules');

// Garde-fou STATIQUE (règles additives) — même analyse que les phases A / B.
function openWriteGrants(src, docPath) {
  const lines = src.split(/\r?\n/), stack = [], found = [];
  let depth = 0;
  const ROOT = '/databases/{database}/documents';
  const reOf = (full) => new RegExp('^' + full.replace(ROOT, '').replace(/[.+^$()|[\]\\]/g, '\\$&')
    .replace(/\{[^}=]+=\*\*\}/g, '.+').replace(/\{[^}]+\}/g, '[^/]+') + '$');
  const blocks = [];
  lines.forEach((raw, i) => {
    const l = raw.replace(/\/\/.*$/, '');
    const m = /^\s*match\s+(\S+)\s*\{/.exec(l);
    if (m) { const b = { full: (stack.length ? stack[stack.length - 1].full : '') + m[1], d: depth + 1, line: i + 1, allows: [] }; stack.push(b); blocks.push(b); }
    if (/^\s*allow\s/.test(l) && stack.length) {
      let txt = l.trim(), j = i;
      while (!/;\s*$/.test(txt) && j + 1 < lines.length) { j++; txt += ' ' + lines[j].replace(/\/\/.*$/, '').trim(); }
      stack[stack.length - 1].allows.push({ line: i + 1, txt });
    }
    depth += (l.match(/\{/g) || []).length - (l.match(/\}/g) || []).length;
    while (stack.length && depth < stack[stack.length - 1].d) stack.pop();
  });
  const applicable = blocks.filter(b => reOf(b.full).test(docPath));
  applicable.forEach(b => b.allows.forEach(a => {
    const mm = /allow\s+([a-z ,]+):\s*if\s+(.*);\s*$/.exec(a.txt);
    if (!mm) return;
    const ops = mm[1], cond = mm[2].trim();
    if (/create|update|delete|write/.test(ops) && /^(true|isAuthenticated\(\)|request\.auth\s*!=\s*null)$/.test(cond)) found.push('L' + a.line + ' ' + a.txt);
  }));
  return { blocks: applicable.length, open: found };
}
let failures = 0, oks = 0;
function ok(label, cond) { if (!cond) { failures++; console.error('FAIL ' + label); } else { oks++; console.log('ok   ' + label); } }
async function check(label, fn) {
  try { await fn(); ok(label, true); }
  catch (e) { ok(label, false); console.error('   → ' + String(e.message).split('\n')[0]); }
}

(async () => {
  console.log('\n--- 0. Garde-fou statique : aucune ancienne autorisation d\'écriture ouverte ---');
  const SRC = fs.readFileSync(RULES_PATH, 'utf8');
  for (const [p, n] of [['/interventions/iv1', 1], ['/int_transfers/x1', 1], ['/tasks/lundi_matin', 1], ['/missions/m1', 1],
                        ['/config/checks', 2], ['/config/notes', 2], ['/daily_claims/2026-11-12', 1]]) {
    const g = openWriteGrants(SRC, p);
    ok('0.1 ' + p + ' : aucune écriture « if true » / « isAuthenticated() » applicable (bloc, doublon ou joker)' + (g.open.length ? ' → ' + g.open.join(' | ') : ''), g.open.length === 0);
    ok('0.2 ' + p + ' : ' + n + ' bloc(s) applicable(s) attendu(s) (' + g.blocks + ')' + (n === 2 ? ' — config/{docId} (administrateur) + bloc dédié' : ''), g.blocks === n);
  }

  const testEnv = await initializeTestEnvironment({ projectId: 'demo-maintix-rules', firestore: { rules: SRC, host: '127.0.0.1', port: 8090 } });
  const NOW_S = Math.floor(Date.now() / 1000);
  const pin = (uid, role, userId) => testEnv.authenticatedContext(uid, { firebase: { sign_in_provider: 'custom' }, auth_time: NOW_S, role, userId });
  const kevin = pin('pinuser_kevin', 'responsable', 'kevin');
  const jordan = pin('pinuser_jordan', 'technicien', 'jordan');
  const dorian = pin('pinuser_dorian', 'technicien', 'dorian');
  const lucas = pin('pinuser_lucas', 'technicien', 'lucas');
  const forged = pin('pinuser_jordan', 'responsable', 'jordan');
  const demoted = pin('pinuser_ex', 'responsable', 'ex');
  const revoked = pin('pinuser_rev', 'technicien', 'rev');
  const anon = testEnv.authenticatedContext('anon-uid', { firebase: { sign_in_provider: 'anonymous' } });
  const admin = testEnv.authenticatedContext('admin-uid', { email: 'admin@maintix.local', firebase: { sign_in_provider: 'password' }, mxAdmin: true });
  const fakeAdmin = testEnv.authenticatedContext('x-uid', { email: 'x@maintix.local', firebase: { sign_in_provider: 'password' } });
  const unauth = testEnv.unauthenticatedContext();
  const OUT = [['sans session', unauth], ['session anonyme', anon], ['e-mail sans claim admin', fakeAdmin], ['session PIN révoquée', revoked]];
  const seed = async (p, data) => testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc(p).set(data); });
  const read = async (p) => { let v; await testEnv.withSecurityRulesDisabled(async (c) => { const s = await c.firestore().doc(p).get(); v = s.exists ? s.data() : null; }); return v; };
  await testEnv.clearFirestore();
  for (const [id, name, role] of [['kevin', 'Kevin', 'responsable'], ['jordan', 'Jordan', 'technicien'], ['dorian', 'Dorian', 'technicien'], ['lucas', 'Lucas', 'technicien'], ['ex', 'Ex', 'technicien'], ['rev', 'Rev', 'technicien']]) {
    await seed('users/' + id, { name, role, rank: role === 'responsable' ? 'responsable' : 'utilisateur' });
  }
  for (const u of ['kevin', 'jordan', 'dorian', 'lucas', 'ex']) await seed('users_private/' + u, { devices: { ['pinuser_' + u]: 1 } });
  await seed('users_private/rev', { devices: { pinuser_rev: 1 }, sessionsValidAfter: NOW_S + 100 });

  const PAST = new Date('2026-11-05T10:00:00Z');
  const iv = (assignedTo, over) => Object.assign({ title: 'Fuite', description: '', location: 'Ch. 12', priority: 'normale', status: 'a_prendre_en_charge',
    startDate: '2026-11-20', startTime: '09:00', endDate: '2026-11-20', endTime: '10:00', assignedTo, photo: null, createdBy: 'Kevin', createdAt: PAST, updatedAt: PAST }, over || {});
  const IV = (c, id) => c.firestore().collection('interventions').doc(id);
  const XF = (c, id) => c.firestore().collection('int_transfers').doc(id);
  const reset = async () => {
    await seed('interventions/iv1', iv(['Jordan']));
    await seed('interventions/iv2', iv(['Dorian']));
    await seed('interventions/ivShared', iv(['Jordan', 'Dorian']));
    await seed('interventions/ivDone', iv(['Jordan'], { status: 'terminee', completedAt: PAST, completedBy: 'Jordan' }));
    await seed('interventions/ivCancel', iv(['Jordan'], { status: 'annulee', cancelledBy: 'Kevin' }));
    await seed('interventions/ivLegacy', iv('Jordan'));
  };
  await reset();
  // Données exactes des chemins de l'application.
  const START = { status: 'en_cours', updatedAt: serverTimestamp() };
  const PAUSE = { status: 'en_pause', pauseReason: 'Pièce', pausedAt: serverTimestamp(), pausedBy: 'Jordan', updatedAt: serverTimestamp() };
  const CLOSE = { status: 'terminee', completionNotes: 'OK', timeSpentMin: 30, completedBy: 'Jordan', completedAt: serverTimestamp(), updatedAt: serverTimestamp() };
  const CLOSE_MM = (n) => ({ status: 'terminee', doneDate: '2026-11-12', doneBy: n, completedAt: serverTimestamp(), completedBy: n });

  // ═══════════════════ C1 — INTERVENTIONS ═══════════════════
  console.log('\n--- 1. Hors session : aucune écriture ---');
  for (const [n, c] of OUT) {
    await check('1.1 ' + n + ' : créer / modifier / clôturer / supprimer une intervention → refusé', async () => {
      await assertFails(IV(c, 'new_' + n.length).set(iv(['Jordan'])));
      await assertFails(IV(c, 'iv1').update(CLOSE));
      await assertFails(IV(c, 'iv1').update({ endDate: '2026-12-01' }));
      await assertFails(IV(c, 'iv1').delete());
    });
  }
  await check('1.2 Lecture inchangée (sans session)', () => assertSucceeds(IV(unauth, 'iv1').get()));

  console.log('\n--- 2. Technicien affecté : opérations prévues ---');
  await check('2.1 Prise en charge (interventions.js:_startInt)', () => assertSucceeds(IV(jordan, 'iv1').update(START)));
  await check('2.2 Pause (interventions.js:_pauseInt)', () => assertSucceeds(IV(jordan, 'iv1').update(PAUSE)));
  await check('2.3 Reprise', () => assertSucceeds(IV(jordan, 'iv1').update(START)));
  await check('2.4 Clôture (interventions.js:_closeInt), completedAt = heure serveur', () => assertSucceeds(IV(jordan, 'iv1').update(CLOSE)));
  ok('2.5 completedAt enregistré par le serveur', ((d) => d.status === 'terminee' && d.completedAt && d.completedAt.toMillis() > PAST.getTime())(await read('interventions/iv1')));
  await check('2.6 Commentaire après clôture (mes-missions.js:1662)', () => assertSucceeds(IV(jordan, 'iv1').update({ interventionComments: arrayUnion({ text: 'RAS', by: 'Jordan', ts: 1 }) })));
  await check('2.7 Créneau (mes-missions.js:1757, cpSlot)', () => assertSucceeds(IV(jordan, 'iv1').update({ cpSlot: 'apres-midi' })));
  await check('2.8 Clôture « Mes missions » (mes-missions.js:1559)', () => assertSucceeds(IV(jordan, 'ivLegacy').update(CLOSE_MM('Jordan'))));
  ok('2.9 Ancienne affectation en chaîne (« Jordan ») reconnue', (await read('interventions/ivLegacy')).status === 'terminee');

  console.log('\n--- 3. Technicien : falsifications refusées ---');
  await reset();
  await check('3.1 Modifier l\'intervention d\'un autre (prise en charge de iv2)', () => assertFails(IV(jordan, 'iv2').update(START)));
  await check('3.2 Clôturer une intervention non affectée', () => assertFails(IV(jordan, 'iv2').update(CLOSE)));
  for (const [n, upd] of [['assignedTo (s\'ajouter)', { assignedTo: ['Jordan', 'Dorian'] }], ['assignedTo (retirer un collègue)', { assignedTo: ['Jordan'] }], ['endDate (changer de mois)', { endDate: '2026-12-15' }],
                          ['completedAt seul', { completedAt: serverTimestamp() }], ['inTrash', { inTrash: true }], ['titre', { title: 'Autre' }], ['statut annulé', { status: 'annulee', cancelledBy: 'Jordan' }],
                          ['createdBy', { createdBy: 'Lucas' }]]) {
    await check('3.3 Modifier « ' + n + ' » sur SA propre intervention → refusé', () => assertFails(IV(jordan, n.indexOf('retirer') >= 0 ? 'ivShared' : 'iv1').update(upd)));
  }
  await check('3.4 Clôture avec completedAt fourni par le client (antidaté) → refusé', () => assertFails(IV(jordan, 'iv1').update(Object.assign({}, CLOSE, { completedAt: new Date('2026-11-01T08:00:00Z') }))));
  // Horloge client décalée de 1,5 s : une heure client ne peut coïncider avec
  // request.time qu'à la milliseconde près (coïncidence observée sur l'émulateur
  // local, où client et serveur partagent la même horloge).
  await check('3.5 Clôture avec completedAt client « maintenant » (horloge client) → refusé (heure serveur uniquement)', () => assertFails(IV(jordan, 'iv1').update(Object.assign({}, CLOSE, { completedAt: new Date(Date.now() - 1500) }))));
  await check('3.6 Clôture sans completedAt → refusé', () => assertFails(IV(jordan, 'iv1').update({ status: 'terminee', completedBy: 'Jordan' })));
  await check('3.7 Rouvrir une intervention terminée → refusé', () => assertFails(IV(jordan, 'ivDone').update(START)));
  await check('3.8 Rouvrir une intervention annulée → refusé', () => assertFails(IV(jordan, 'ivCancel').update(START)));
  await check('3.9 Réécrire completedAt d\'une intervention terminée → refusé', () => assertFails(IV(jordan, 'ivDone').update({ completedAt: serverTimestamp() })));
  await check('3.10 Effacer un commentaire (liste réécrite) → refusé', async () => {
    await seed('interventions/ivC', iv(['Jordan'], { interventionComments: [{ text: 'a' }, { text: 'b' }] }));
    await assertFails(IV(jordan, 'ivC').update({ interventionComments: [{ text: 'a' }] }));
  });
  await check('3.11 Claim responsable falsifié : modifier endDate → refusé', () => assertFails(IV(forged, 'iv1').update({ endDate: '2026-12-15' })));
  await check('3.12 Responsable rétrogradé : modifier endDate → refusé', () => assertFails(IV(demoted, 'iv1').update({ endDate: '2026-12-15' })));
  await check('3.13 Technicien : supprimer (purge) → refusé', () => assertFails(IV(jordan, 'iv1').delete()));

  console.log('\n--- 4. Intervention partagée ---');
  await check('4.1 Jordan (affecté) : prise en charge', () => assertSucceeds(IV(jordan, 'ivShared').update(START)));
  await check('4.2 Dorian (affecté) : pause', () => assertSucceeds(IV(dorian, 'ivShared').update(Object.assign({}, PAUSE, { pausedBy: 'Dorian' }))));
  await check('4.3 Lucas (NON affecté) : clôture → refusé', () => assertFails(IV(lucas, 'ivShared').update(CLOSE)));
  await check('4.4 Dorian (affecté) : clôture pour l\'équipe', () => assertSucceeds(IV(dorian, 'ivShared').update(Object.assign({}, CLOSE, { completedBy: 'Dorian' }))));

  console.log('\n--- 5. Création par un technicien (signalement) et validation responsable ---');
  // interventions.js:_newInt (technicien) et mes-missions.js:_doSignalerAnomalie.
  const techNew = (over) => Object.assign(iv([], { createdBy: 'Jordan', createdAt: serverTimestamp(), updatedAt: serverTimestamp() }), { techReport: true, validationStatus: 'en_attente' }, over || {});
  const anomaly = { text: 'Fuite', description: '', priority: 'normale', zone: 'Cuisine', assignedTo: ['Jordan'], status: 'ouverte', source: 'pmp_anomalie',
    sourcePmpId: 'p1', sourceEqName: 'Chaudière', createdBy: 'Jordan', createdAt: serverTimestamp(), techReport: true, validationStatus: 'en_attente' };
  await check('5.1 Technicien : intervention « + » (non affectée) en attente de validation', () => assertSucceeds(IV(jordan, 'rep1').set(techNew())));
  await check('5.2 Technicien : signalement d\'anomalie à son nom', () => assertSucceeds(IV(jordan, 'rep2').set(anomaly)));
  for (const [n, d] of [['sans marquage techReport', (() => { const x = techNew(); delete x.techReport; delete x.validationStatus; return x; })()],
                        ['déjà validée', techNew({ validationStatus: 'validee' })],
                        ['au nom d\'un collègue (assignedTo)', techNew({ assignedTo: ['Dorian'] })],
                        ['créée « par » un autre (createdBy)', techNew({ createdBy: 'Kevin' })],
                        ['directement terminée', techNew({ status: 'terminee' })],
                        ['avec completedAt', techNew({ completedAt: serverTimestamp() })],
                        ['avec validatedBy', techNew({ validatedBy: 'Jordan' })],
                        ['en corbeille', techNew({ inTrash: true })]]) {
    await check('5.3 Création technicien refusée : ' + n, () => assertFails(IV(jordan, 'bad').set(d)));
  }
  await check('5.4 Auto-validation par le technicien → refusé', () => assertFails(IV(jordan, 'rep2').update({ validationStatus: 'validee', validatedBy: 'Jordan', validatedByUserId: 'jordan', validatedAt: serverTimestamp(), validationNote: '' })));
  await check('5.5 Technicien : retirer le marquage techReport → refusé', () => assertFails(IV(jordan, 'rep2').update({ techReport: deleteField() })));
  await check('5.6 Technicien : passer validationStatus à « en_attente »/autre → refusé', () => assertFails(IV(jordan, 'rep2').update({ validationStatus: 'refusee' })));
  await check('5.7 Technicien : prendre en charge et clôturer son signalement (n\'en valide pas la prise en compte)', async () => {
    await assertSucceeds(IV(jordan, 'rep2').update(START));
    await assertSucceeds(IV(jordan, 'rep2').update(CLOSE));
  });
  ok('5.8 Après clôture : toujours en attente de validation', (await read('interventions/rep2')).validationStatus === 'en_attente');
  const DECIDE = (status, by, byId, over) => Object.assign({ validationStatus: status, validatedBy: by, validatedByUserId: byId, validatedAt: serverTimestamp(), validationNote: '', updatedAt: serverTimestamp() }, over || {});
  await check('5.9 Responsable : validation tracée (nom, identifiant, heure serveur)', () => assertSucceeds(IV(kevin, 'rep2').update(DECIDE('validee', 'Kevin', 'kevin'))));
  ok('5.10 Décision enregistrée', ((d) => d.validationStatus === 'validee' && d.validatedBy === 'Kevin' && d.validatedByUserId === 'kevin' && !!d.validatedAt && d.techReport === true)(await read('interventions/rep2')));
  await check('5.11 Responsable : refus tracé avec motif', () => assertSucceeds(IV(kevin, 'rep1').update(DECIDE('refusee', 'Kevin', 'kevin', { validationNote: 'Doublon' }))));
  ok('5.12 Refus ≠ annulation ≠ clôture : statut inchangé', ((d) => d.validationStatus === 'refusee' && d.status === 'a_prendre_en_charge')(await read('interventions/rep1')));
  await check('5.13 Administrateur : décision avec son uid', async () => {
    await seed('interventions/rep3', Object.assign(iv([]), { techReport: true, validationStatus: 'en_attente', createdBy: 'Jordan' }));
    await assertSucceeds(IV(admin, 'rep3').update(DECIDE('validee', 'admin@maintix.local', 'admin-uid')));
  });
  await check('5.14 Responsable : décision au nom d\'un autre (identifiant falsifié) → refusé', async () => {
    await seed('interventions/rep4', Object.assign(iv([]), { techReport: true, validationStatus: 'en_attente', createdBy: 'Jordan' }));
    await assertFails(IV(kevin, 'rep4').update(DECIDE('validee', 'Kevin', 'alban')));
  });
  await check('5.15 Responsable : date de décision fournie par le client → refusé', () => assertFails(IV(kevin, 'rep4').update(DECIDE('validee', 'Kevin', 'kevin', { validatedAt: new Date() }))));
  await check('5.16 Responsable : valider une intervention qui n\'est PAS un signalement → refusé', () => assertFails(IV(kevin, 'iv2').update(DECIDE('validee', 'Kevin', 'kevin'))));
  await check('5.17 Responsable : retirer techReport (contourner la validation) → refusé', () => assertFails(IV(kevin, 'rep4').update({ techReport: false })));
  await check('5.18 Claim falsifié / rétrogradé : valider → refusé', async () => {
    await assertFails(IV(forged, 'rep4').update(DECIDE('validee', 'Jordan', 'jordan')));
    await assertFails(IV(demoted, 'rep4').update(DECIDE('validee', 'Ex', 'ex')));
  });
  await check('5.19 Responsable : créer une intervention marquée techReport → refusé (marquage réservé aux créations technicien)', () => assertFails(IV(kevin, 'r5').set(Object.assign(iv(['Jordan']), { techReport: true, validationStatus: 'validee' }))));

  console.log('\n--- 6. Responsable / administrateur : gestion conservée ---');
  await reset();
  await check('6.1 Responsable : créer (interventions.js:_newInt)', () => assertSucceeds(IV(kevin, 'r6').set(Object.assign(iv(['Jordan', 'Dorian']), { createdAt: serverTimestamp(), updatedAt: serverTimestamp() }))));
  await check('6.2 Responsable : modifier (affectation, échéance, statut)', () => assertSucceeds(IV(kevin, 'iv1').update({ assignedTo: ['Dorian'], endDate: '2026-11-25', status: 'en_cours', updatedAt: serverTimestamp() })));
  await check('6.3 Responsable : passage à terminée avec completedAt serveur (completionFields)', () => assertSucceeds(IV(kevin, 'iv1').update({ status: 'terminee', completedAt: serverTimestamp(), completedBy: 'Kevin' })));
  await check('6.4 Responsable : completedAt antidaté → refusé (pour tous)', () => assertFails(IV(kevin, 'iv2').update({ status: 'terminee', completedAt: new Date('2026-10-01') })));
  await check('6.5 Responsable : annuler', () => assertSucceeds(IV(kevin, 'iv2').update({ status: 'annulee', cancelledBy: 'Kevin', updatedAt: serverTimestamp() })));
  await check('6.6 Responsable : glisser-déposer (org-resp.js:2376)', () => assertSucceeds(IV(kevin, 'ivShared').update({ cpDayId: 'mardi', startDate: '2026-11-17' })));
  await check('6.7 Responsable : corbeille puis restauration (trash.js)', async () => {
    await assertSucceeds(IV(kevin, 'ivShared').update({ inTrash: true, trashedAt: serverTimestamp(), trashedBy: 'Kevin', trashReason: '', _trashName: 'Fuite', _trashType: 'Intervention' }));
    await assertSucceeds(IV(kevin, 'ivShared').update({ inTrash: false, archived: deleteField(), archivedAt: deleteField(), archivedBy: deleteField(), trashedAt: deleteField(), trashedBy: deleteField(), trashReason: deleteField(), _trashName: deleteField(), _trashType: deleteField() }));
  });
  await check('6.8 Responsable : purge définitive (décision 3)', () => assertSucceeds(IV(kevin, 'ivCancel').delete()));
  await check('6.9 Administrateur : modifier et purger', async () => { await assertSucceeds(IV(admin, 'ivLegacy').update({ endDate: '2026-11-30' })); await assertSucceeds(IV(admin, 'ivLegacy').delete()); });

  // ═══════════════════ C1 — TRANSFERTS ═══════════════════
  console.log('\n--- 7. Transferts ---');
  await reset();
  const XFR = (over) => Object.assign({ interventionId: 'iv1', fromTech: 'Jordan', toTech: 'Dorian', status: 'pending', requestedAt: serverTimestamp() }, over || {});
  await check('7.1 Technicien affecté : demande de transfert (interventions.js:_transferInt)', () => assertSucceeds(XF(jordan, 'x1').set(XFR())));
  await check('7.2 Technicien NON affecté : demande de transfert → refusé', () => assertFails(XF(lucas, 'x2').set(XFR({ fromTech: 'Lucas' }))));
  await check('7.3 Demande au nom d\'un autre (fromTech) → refusé', () => assertFails(XF(dorian, 'x3').set(XFR({ interventionId: 'ivShared', fromTech: 'Jordan' }))));
  await check('7.4 Demande sur une intervention terminée → refusé', () => assertFails(XF(jordan, 'x4').set(XFR({ interventionId: 'ivDone' }))));
  await check('7.5 Demande « déjà acceptée » → refusé', () => assertFails(XF(jordan, 'x5').set(XFR({ status: 'accepted' }))));
  for (const [n, c] of OUT) await check('7.6 ' + n + ' : demande de transfert → refusé', () => assertFails(XF(c, 'x6').set(XFR())));
  const accept = (c, xfrId, intId, newAssigned, extra) => {
    const b = c.firestore().batch();
    b.update(IV(c, intId), Object.assign({ assignedTo: newAssigned, transferId: xfrId, updatedAt: serverTimestamp() }, extra || {}));
    b.update(XF(c, xfrId), { status: 'accepted' });
    return b.commit();
  };
  await check('7.7 Tiers (Lucas) : accepter le transfert destiné à Dorian → refusé', () => assertFails(accept(lucas, 'x1', 'iv1', ['Lucas'])));
  await check('7.8 Émetteur (Jordan) : accepter à la place du destinataire → refusé', () => assertFails(accept(jordan, 'x1', 'iv1', ['Dorian'])));
  await check('7.9 Destinataire : accepter SANS mettre à jour l\'intervention → refusé', () => assertFails(XF(dorian, 'x1').update({ status: 'accepted' })));
  await check('7.10 Destinataire : modifier l\'affectation SANS accepter le transfert → refusé', () => assertFails(IV(dorian, 'iv1').update({ assignedTo: ['Dorian'], transferId: 'x1', updatedAt: serverTimestamp() })));
  await check('7.11 Destinataire : accepter en modifiant aussi un autre champ (endDate) → refusé', () => assertFails(accept(dorian, 'x1', 'iv1', ['Dorian'], { endDate: '2026-12-31' })));
  await check('7.12 Destinataire : accepter en gardant l\'émetteur → refusé', () => assertFails(accept(dorian, 'x1', 'iv1', ['Jordan', 'Dorian'])));
  await check('7.13 Destinataire : acceptation atomique (interventions.js:_acceptXfr)', () => assertSucceeds(accept(dorian, 'x1', 'iv1', ['Dorian'])));
  ok('7.14 Intervention réaffectée à Dorian, transfert accepté', ((d, x) => JSON.stringify(d.assignedTo) === '["Dorian"]' && d.transferId === 'x1' && x.status === 'accepted')(await read('interventions/iv1'), await read('int_transfers/x1')));
  await check('7.15 Rejouer le même transfert accepté → refusé', () => assertFails(accept(dorian, 'x1', 'iv1', ['Dorian'])));
  await check('7.16 Refus par le destinataire (interventions.js:_refuseXfr)', async () => {
    await seed('int_transfers/x7', { interventionId: 'ivShared', fromTech: 'Jordan', toTech: 'Lucas', status: 'pending', requestedAt: PAST });
    await assertFails(XF(dorian, 'x7').update({ status: 'refused' }));
    await assertSucceeds(XF(lucas, 'x7').update({ status: 'refused' }));
  });
  await check('7.17 Intervention partagée : transfert accepté remplace UNIQUEMENT l\'émetteur', async () => {
    await seed('interventions/ivShared', iv(['Jordan', 'Dorian']));
    await seed('int_transfers/x8', { interventionId: 'ivShared', fromTech: 'Jordan', toTech: 'Lucas', status: 'pending', requestedAt: PAST });
    await assertFails(accept(lucas, 'x8', 'ivShared', ['Lucas']));
    await assertSucceeds(accept(lucas, 'x8', 'ivShared', ['Dorian', 'Lucas']));
  });
  await check('7.18 Responsable : gestion des transferts', () => assertSucceeds(XF(kevin, 'x9').set(XFR({ interventionId: 'iv2', fromTech: 'Dorian', toTech: 'Lucas' }))));

  // ═══════════════════ C2 — COLLECTIONS ANNEXES ═══════════════════
  console.log('\n--- 8. tasks ---');
  await seed('tasks/lundi_matin', { items: [{ id: 't1', text: 'Ronde', order: 0 }] });
  for (const [n, c] of OUT.concat([['technicien', jordan], ['claim falsifié', forged], ['responsable rétrogradé', demoted]])) {
    await check('8.1 ' + n + ' : modifier les tâches (setTasks) → refusé', () => assertFails(c.firestore().doc('tasks/lundi_matin').set({ items: [] })));
  }
  await check('8.2 Responsable : setTasks / promoteWeeklyToActive (lot)', async () => {
    await assertSucceeds(kevin.firestore().doc('tasks/lundi_matin').set({ items: [{ id: 't1', text: 'Ronde', order: 0 }, { id: 't2', text: 'Relevé', order: 1 }] }));
    const b = kevin.firestore().batch(); b.set(kevin.firestore().doc('tasks/mardi_matin'), { items: [] }); b.set(kevin.firestore().doc('config/checks'), {}); await assertSucceeds(b.commit());
  });
  await check('8.3 Administrateur : setTasks', () => assertSucceeds(admin.firestore().doc('tasks/mercredi_soir').set({ items: [] })));
  await check('8.4 Lecture inchangée', () => assertSucceeds(unauth.firestore().doc('tasks/lundi_matin').get()));

  console.log('\n--- 9. config/checks et config/notes ---');
  await seed('config/checks', { 'jordan_2026_W46_2026-11-12_matin_t1': false, 'dorian_2026_W46_2026-11-12_matin_t2': true });
  await seed('config/notes', { 'k1': 'Bloquée : accès' });
  const CK = (c) => c.firestore().doc('config/checks');
  const NT = (c) => c.firestore().doc('config/notes');
  for (const [n, c] of OUT) {
    await check('9.1 ' + n + ' : cocher / bloquer une tâche → refusé', async () => { await assertFails(CK(c).update({ 'x': true })); await assertFails(NT(c).set({ k2: 'x' }, { merge: true })); });
  }
  // Phase C3 : protocole de propriété (_ck / _ckBy, _nk / _owners) — détail : firestore_rules_c3_test.js.
  await check('9.2 Technicien : cocher SA tâche (db.js:setCheck, _ck / _ckBy)', () => assertSucceeds(CK(jordan).update({ 'jordan_2026_W46_2026-11-12_matin_t1': true, _ck: 'jordan_2026_W46_2026-11-12_matin_t1', _ckBy: 'jordan' })));
  await check('9.3 Technicien : remise à zéro (resetChecks : set {}) → refusé', () => assertFails(CK(jordan).set({})));
  await check('9.4 Technicien : modification globale (plusieurs coches) → refusé', () => assertFails(CK(jordan).update({ 'a': true, 'b': true })));
  await check('9.5 Technicien : supprimer une coche → refusé', () => assertFails(CK(jordan).update({ 'dorian_2026_W46_2026-11-12_matin_t2': deleteField() })));
  await check('9.6 Responsable : remise à zéro (admin.js:1407)', () => assertSucceeds(CK(kevin).set({})));
  await check('9.7 Technicien : note de blocage (db.js:setNote, ajout puis retrait)', async () => {
    await assertSucceeds(NT(jordan).set({ k2: 'Bloquée : pièce', _nk: 'k2', _owners: { k2: 'jordan' } }, { merge: true }));
    await assertSucceeds(NT(jordan).update({ k2: deleteField(), _nk: 'k2', '_owners.k2': 'jordan' }));
  });
  await check('9.8 Technicien : réécrire toutes les notes (2 notes) → refusé', async () => { await seed('config/notes', { k1: 'a', k4: 'b' }); await assertFails(NT(jordan).set({})); });
  await check('9.9 Responsable / administrateur : notes', async () => { await assertSucceeds(NT(kevin).set({})); await assertSucceeds(NT(admin).set({ k3: 'x' })); });

  console.log('\n--- 10. daily_claims ---');
  const DC = (c, d) => c.firestore().doc('daily_claims/' + (d || '2026-11-12'));
  for (const [n, c] of OUT) await check('10.1 ' + n + ' : prendre un créneau → refusé', () => assertFails(DC(c).set({ matin: { name: 'Jordan', lockedBy: '' } }, { merge: true })));
  await check('10.2 Technicien : prendre SON créneau (db.js:setDailyClaim)', () => assertSucceeds(DC(jordan).set({ matin: { name: 'Jordan', lockedBy: '' } }, { merge: true })));
  await check('10.3 Technicien : prendre un créneau au nom d\'un collègue → refusé', () => assertFails(DC(jordan).set({ soir: { name: 'Dorian', lockedBy: '' } }, { merge: true })));
  await check('10.4 Collègue : libérer / reprendre le créneau de Jordan → refusé', async () => {
    await assertFails(DC(dorian).set({ matin: { name: '', lockedBy: '' } }, { merge: true }));
    await assertFails(DC(dorian).set({ matin: { name: 'Dorian', lockedBy: '' } }, { merge: true }));
  });
  await check('10.5 Technicien : libérer SON créneau (db.js:clearDailyClaim)', () => assertSucceeds(DC(jordan).set({ matin: { name: '', lockedBy: '' } }, { merge: true })));
  await check('10.6 Technicien : verrouiller (lockedBy) → refusé', () => assertFails(DC(jordan).set({ journee: { name: 'Jordan', lockedBy: 'Jordan' } }, { merge: true })));
  await check('10.7 Responsable : verrouiller un créneau pour un technicien', () => assertSucceeds(DC(kevin).set({ journee: { name: 'Dorian', lockedBy: 'Kevin' } }, { merge: true })));
  await check('10.8 Technicien : reprendre / libérer un créneau verrouillé → refusé', () => assertFails(DC(dorian).set({ journee: { name: '', lockedBy: '' } }, { merge: true })));
  await check('10.9 Technicien : champ inconnu → refusé', () => assertFails(DC(jordan, '2026-11-13').set({ matin: { name: 'Jordan' }, hack: 1 }, { merge: true })));
  await check('10.10 Technicien : nouveau jour, créneau à son nom', () => assertSucceeds(DC(jordan, '2026-11-14').set({ matin: { name: 'Jordan' } }, { merge: true })));

  console.log('\n--- 11. missions ---');
  const MS = (c, id) => c.firestore().collection('missions').doc(id);
  await seed('missions/m1', { text: 'Ronde', dayId: 'lundi', assignedTo: 'Jordan', priority: 'normale', category: 'x', deadline: null, createdBy: 'Kevin', done: false, ts: PAST });
  await seed('missions/m2', { text: 'Contrôle', dayId: 'lundi', assignedTo: 'Dorian', priority: 'normale', createdBy: 'Kevin', done: false, ts: PAST });
  await seed('missions/pmp1', { text: 'PMP', assignedTo: '', takenBy: null, isPmp: true, missionType: 'pmp', pmpIntId: 'pi1', done: false, ts: PAST });
  for (const [n, c] of OUT) await check('11.1 ' + n + ' : créer / modifier une mission → refusé', async () => { await assertFails(MS(c, 'mx').set({ text: 'x' })); await assertFails(MS(c, 'm1').update({ done: true })); });
  await check('11.2 Technicien : créer une mission → refusé', () => assertFails(MS(jordan, 'mx').set({ text: 'x', assignedTo: 'Jordan', done: false, ts: serverTimestamp() })));
  await check('11.3 Responsable : créer (db.js:addMission)', () => assertSucceeds(MS(kevin, 'm3').set({ text: 'Nouvelle', dayId: 'mardi', assignedTo: 'Jordan', priority: 'haute', category: 'x', deadline: null, createdBy: 'Kevin', done: false, ts: serverTimestamp() })));
  await check('11.4 Technicien concerné : accepter, commenter, pièce, liste, clôture (mes-missions.js / checklist.js:1089)', async () => {
    await assertSucceeds(MS(jordan, 'm1').update({ accepted: true }));
    await assertSucceeds(MS(jordan, 'm1').update({ interventionComments: arrayUnion({ text: 'x' }) }));
    await assertSucceeds(MS(jordan, 'm1').update({ usedParts: arrayUnion({ name: 'Joint' }) }));
    await assertSucceeds(MS(jordan, 'm1').update({ 'completedChecklist.0': true }));
    await assertSucceeds(MS(jordan, 'm1').update({ done: true, completionComment: 'OK', completedBy: 'Jordan' }));
  });
  await check('11.5 Technicien : modifier la mission d\'un collègue → refusé', () => assertFails(MS(jordan, 'm2').update({ done: true })));
  for (const [n, upd] of [['texte', { text: 'Autre' }], ['jour', { dayId: 'mardi' }], ['priorité', { priority: 'basse' }], ['réaffecter', { assignedTo: 'Dorian' }], ['réactiver (done → false)', { done: false }], ['completedAt antidaté', { completedAt: new Date('2026-10-01') }]]) {
    await check('11.6 Technicien : « ' + n + ' » sur SA mission → refusé', () => assertFails(MS(jordan, 'm1').update(upd)));
  }
  await check('11.7 Technicien : prendre une mission PMP libre (mes-missions.js:2737)', () => assertSucceeds(MS(jordan, 'pmp1').update({ assignedTo: 'Jordan', takenBy: 'Jordan', takenAt: serverTimestamp(), pmpComments: arrayUnion({ text: 'pris', by: 'Jordan' }) })));
  await check('11.8 Collègue : prendre la mission déjà prise → refusé', () => assertFails(MS(dorian, 'pmp1').update({ assignedTo: 'Dorian', takenBy: 'Dorian', takenAt: serverTimestamp() })));
  await check('11.9 Technicien : photos, commentaires PMP, validation (completedAt serveur)', async () => {
    await assertSucceeds(MS(jordan, 'pmp1').update({ 'pmpPhotos.avant': arrayUnion('data:x') }));
    await assertSucceeds(MS(jordan, 'pmp1').update({ done: true, takenBy: 'Jordan', completedAt: serverTimestamp(), completedBy: 'Jordan' }));
  });
  await check('11.10 Technicien : libérer une mission prise (mes-missions.js:2777)', async () => {
    await seed('missions/pmp2', { text: 'PMP2', assignedTo: 'Jordan', takenBy: 'Jordan', isPmp: true, done: false, ts: PAST });
    await assertFails(MS(dorian, 'pmp2').update({ takenBy: null, takenAt: null }));
    await assertSucceeds(MS(jordan, 'pmp2').update({ takenBy: null, takenAt: null }));
  });
  await check('11.11 Responsable : modifier, réactiver ; administrateur : supprimer', async () => {
    await assertSucceeds(MS(kevin, 'm1').update({ text: 'Ronde 2', assignedTo: 'Dorian', done: false }));
    await assertFails(MS(kevin, 'm2').delete());
    await assertSucceeds(MS(admin, 'm2').delete());
  });

  console.log('\n--- 12. RVI : aucune écriture directe dans les résultats et vérifications ---');
  for (const [n, c] of [['technicien', jordan], ['responsable', kevin], ['administrateur', admin], ['sans session', unauth]]) {
    await check('12.1 ' + n + ' : écrire rvi_results / rvi_verifications / rvi_decisions / rvi_corrections → refusé', async () => {
      await assertFails(c.firestore().doc('rvi_results/2026-11').set({ x: 1 }));
      await assertFails(c.firestore().doc('rvi_verifications/2026_W46/decisions/d1').set({ x: 1 }));
      await assertFails(c.firestore().doc('rvi_decisions/d1').set({ month: '2026-11' }));
      await assertFails(c.firestore().doc('rvi_corrections/c1').set({ x: 1 }));
    });
  }

  await testEnv.cleanup();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
