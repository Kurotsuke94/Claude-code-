// Tests des règles Firestore — SÉCURISATION PHASE C3 (+ finalisation C2) :
// week_slots (réservé aux responsables), week_slot_checks (coches des
// créneaux, vérifiées contre le titulaire réel), propriété des coches
// (config/checks) et des notes (config/notes), configuration des tâches
// (shift_templates, weekly_checks), purge groupée de la corbeille.
// ÉMULATEUR uniquement, sur le VRAI firestore.rules (ou MX_RULES_PATH pour
// les tests de mutation) :
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/firestore_rules_c3_test.js"
// Données écrites = celles de l'application (db.js : setWeekSlotTaskDone /
// _wsWrite, setCheck, setNote, resetChecks, week_slots des responsables ;
// trash.js : purgeMany). Jeu de test FICTIF uniquement.
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { serverTimestamp, deleteField } = require('firebase/firestore');

const RULES_PATH = process.env.MX_RULES_PATH || path.join(__dirname, '..', 'firestore.rules');

// Garde-fou STATIQUE (règles additives) — même analyse que les phases A / B / C.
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
    if (/create|update|delete|write/.test(ops) && /^(true|isAuthenticated\(\)|request\.auth\s*!=\s*null|isAppUser\(\)|pinSessionValid\(\))$/.test(cond)) found.push('L' + a.line + ' ' + a.txt);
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
  console.log('\n--- 0. Garde-fou statique : aucune écriture ouverte ---');
  const SRC = fs.readFileSync(RULES_PATH, 'utf8');
  for (const [p, n] of [['/week_slots/2026_W47', 1], ['/week_slot_checks/2026_W47', 1], ['/shift_templates/s1', 1], ['/weekly_checks/2026_W47', 1],
                        ['/config/checks', 2], ['/config/notes', 2]]) {
    const g = openWriteGrants(SRC, p);
    ok('0.1 ' + p + ' : aucune écriture « if true » / session seule applicable' + (g.open.length ? ' → ' + g.open.join(' | ') : ''), g.open.length === 0);
    ok('0.2 ' + p + ' : ' + n + ' bloc(s) applicable(s) attendu(s) (' + g.blocks + ')', g.blocks === n);
  }

  const testEnv = await initializeTestEnvironment({ projectId: 'demo-maintix-rules', firestore: { rules: SRC, host: '127.0.0.1', port: 8090 } });
  const NOW_S = Math.floor(Date.now() / 1000);
  const pin = (uid, role, userId) => testEnv.authenticatedContext(uid, { firebase: { sign_in_provider: 'custom' }, auth_time: NOW_S, role, userId });
  const kevin = pin('pinuser_kevin', 'responsable', 'kevin');
  const jordan = pin('pinuser_jordan', 'technicien', 'jordan');
  const dorian = pin('pinuser_dorian', 'technicien', 'dorian');
  const lucas = pin('pinuser_lucas', 'technicien', 'lucas');
  const forged = pin('pinuser_jordan', 'responsable', 'jordan');
  const revoked = pin('pinuser_rev', 'technicien', 'rev');
  const anon = testEnv.authenticatedContext('anon-uid', { firebase: { sign_in_provider: 'anonymous' } });
  const admin = testEnv.authenticatedContext('admin-uid', { email: 'admin@maintix.local', firebase: { sign_in_provider: 'password' }, mxAdmin: true });
  const fakeAdmin = testEnv.authenticatedContext('x-uid', { email: 'x@maintix.local', firebase: { sign_in_provider: 'password' } });
  const unauth = testEnv.unauthenticatedContext();
  const OUT = [['sans session', unauth], ['session anonyme', anon], ['e-mail sans claim admin', fakeAdmin], ['session PIN révoquée', revoked]];
  const seed = async (p, data) => testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc(p).set(data); });
  const read = async (p) => { let v; await testEnv.withSecurityRulesDisabled(async (c) => { const s = await c.firestore().doc(p).get(); v = s.exists ? s.data() : null; }); return v; };
  await testEnv.clearFirestore();
  for (const [id, name, role] of [['kevin', 'Kevin', 'responsable'], ['jordan', 'Jordan', 'technicien'], ['dorian', 'Dorian', 'technicien'], ['lucas', 'Lucas', 'technicien'], ['rev', 'Rev', 'technicien']]) {
    await seed('users/' + id, { name, role, rank: role === 'responsable' ? 'responsable' : 'utilisateur' });
  }
  for (const u of ['kevin', 'jordan', 'dorian', 'lucas']) await seed('users_private/' + u, { devices: { ['pinuser_' + u]: 1 } });
  await seed('users_private/rev', { devices: { pinuser_rev: 1 }, sessionsValidAfter: NOW_S + 100 });

  // ═══ 1. config/checks — propriété des coches ═══
  console.log('\n--- 1. config/checks : propriété ---');
  const KJ = 'jordan_2026_W47_2026-11-16_matin_t1', KD = 'dorian_2026_W47_2026-11-16_matin_t2', KN = 'name:Jordan_2026_W47_2026-11-16_soir_t3';
  await seed('config/checks', { [KJ]: false, [KD]: true });
  const CK = (c) => c.firestore().doc('config/checks');
  const tick = (k, v, by) => ({ [k]: v, _ck: k, _ckBy: by });
  for (const [n, c] of OUT) await check('1.1 ' + n + ' : cocher → refusé', () => assertFails(CK(c).update(tick(KJ, true, 'jordan'))));
  await check('1.2 Technicien : cocher SA coche (setCheck)', () => assertSucceeds(CK(jordan).update(tick(KJ, true, 'jordan'))));
  await check('1.3 Technicien : décocher SA coche', () => assertSucceeds(CK(jordan).update(tick(KJ, false, 'jordan'))));
  await check('1.4 Technicien : coche d\'un nom sans fiche = SON nom (name:Jordan)', () => assertSucceeds(CK(jordan).update(tick(KN, true, 'jordan'))));
  await check('1.5 Technicien : modifier la coche d\'un collègue → refusé', () => assertFails(CK(jordan).update(tick(KD, false, 'jordan'))));
  await check('1.6 Technicien : coche d\'un collègue sous name:Dorian → refusé', () => assertFails(CK(jordan).update(tick('name:Dorian_x_t9', true, 'jordan'))));
  await check('1.7 Technicien : _ck = sa clé mais modifie AUSSI celle d\'un collègue → refusé', () => assertFails(CK(jordan).update({ [KJ]: true, [KD]: false, _ck: KJ, _ckBy: 'jordan' })));
  await check('1.8 Technicien : sans _ck (ancien protocole) → refusé', () => assertFails(CK(jordan).update({ [KJ]: true })));
  await check('1.9 Technicien : auteur falsifié (_ckBy = dorian) → refusé', () => assertFails(CK(jordan).update(tick(KJ, true, 'dorian'))));
  await check('1.10 Collègue (Dorian) : se faire passer pour Jordan via la clé → refusé', () => assertFails(CK(dorian).update(tick(KJ, true, 'dorian'))));
  await check('1.11 Technicien : supprimer la coche d\'un collègue → refusé', () => assertFails(CK(jordan).update({ [KD]: deleteField(), _ck: KJ, _ckBy: 'jordan' })));
  await check('1.12 Technicien : supprimer SA coche → refusé (aucune suppression)', () => assertFails(CK(jordan).update({ [KJ]: deleteField(), _ck: KJ, _ckBy: 'jordan' })));
  await check('1.13 Technicien : réinitialisation globale (set {}) → refusé', () => assertFails(CK(jordan).set({})));
  await check('1.14 Technicien : valeur non booléenne → refusé', () => assertFails(CK(jordan).update(tick(KJ, 'oui', 'jordan'))));
  await check('1.15 Claim responsable falsifié (fiche technicien) : réinitialisation → refusé', () => assertFails(CK(forged).set({})));
  ok('1.16 Coche du collègue intacte après les tentatives', ((await read('config/checks')) || {})[KD] === true);
  await check('1.17 Responsable : cocher pour un technicien (gestion)', () => assertSucceeds(CK(kevin).update({ [KD]: false })));
  await check('1.18 Responsable : remise à zéro (resetChecks)', () => assertSucceeds(CK(kevin).set({})));
  await check('1.19 Administrateur : remise à zéro', () => assertSucceeds(CK(admin).set({})));
  await check('1.20 Technicien : première coche sur document absent (création, sa clé seule)', async () => {
    await testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc('config/checks').delete(); });
    await assertSucceeds(CK(jordan).set(tick(KJ, true, 'jordan')));
  });
  await check('1.21 Lecture libre inchangée', () => assertSucceeds(CK(unauth).get()));

  // ═══ 2. config/notes — propriété des notes ═══
  console.log('\n--- 2. config/notes : propriété ---');
  await seed('config/notes', { legacy: 'Ancienne note sans propriétaire', nD: 'Note de Dorian', _owners: { nD: 'dorian' } });
  const NT = (c) => c.firestore().doc('config/notes');
  const note = (k, v, owner) => Object.assign({ [k]: v, _nk: k }, owner ? { _owners: { [k]: owner } } : {});
  for (const [n, c] of OUT) await check('2.1 ' + n + ' : écrire une note → refusé', () => assertFails(NT(c).set(note('x', 'y', 'jordan'), { merge: true })));
  await check('2.2 Technicien : créer SA note (setNote)', () => assertSucceeds(NT(jordan).set(note('nJ', 'Bloquée : pièce', 'jordan'), { merge: true })));
  await check('2.3 Technicien : modifier SA note', () => assertSucceeds(NT(jordan).set(note('nJ', 'Bloquée : pièce\n[BLOQUÉ] accès', 'jordan'), { merge: true })));
  await check('2.4 Technicien : modifier la note d\'un collègue → refusé', () => assertFails(NT(jordan).set(note('nD', 'écrasée', 'jordan'), { merge: true })));
  await check('2.5 Technicien : modifier la note d\'un collègue en gardant son propriétaire → refusé', () => assertFails(NT(jordan).set(note('nD', 'écrasée', 'dorian'), { merge: true })));
  await check('2.6 Technicien : supprimer la note d\'un collègue → refusé', () => assertFails(NT(jordan).update({ nD: deleteField(), _nk: 'nD', '_owners.nD': 'jordan' })));
  await check('2.7 Technicien : s\'approprier une note sans propriétaire (ancienne) → refusé', () => assertFails(NT(jordan).set(note('legacy', 'remplacée', 'jordan'), { merge: true })));
  await check('2.8 Technicien : note sans _owners → refusé', () => assertFails(NT(jordan).set({ nX: 'x', _nk: 'nX' }, { merge: true })));
  await check('2.9 Technicien : écrire deux notes à la fois → refusé', () => assertFails(NT(jordan).set({ nY: 'a', nZ: 'b', _nk: 'nY', _owners: { nY: 'jordan', nZ: 'jordan' } }, { merge: true })));
  await check('2.10 Technicien : réécrire tout le document (set {}) → refusé', () => assertFails(NT(jordan).set({})));
  await check('2.11 Technicien : retirer le propriétaire d\'une note → refusé', () => assertFails(NT(jordan).update({ _nk: 'nD', '_owners.nD': deleteField() })));
  await check('2.12 Technicien : supprimer SA note', () => assertSucceeds(NT(jordan).update({ nJ: deleteField(), _nk: 'nJ', '_owners.nJ': 'jordan' })));
  await check('2.13 Technicien : recréer SA note supprimée', () => assertSucceeds(NT(jordan).set(note('nJ', 'à nouveau', 'jordan'), { merge: true })));
  {
    const n = (await read('config/notes')) || {};
    ok('2.14 Notes du collègue et ancienne note intactes (aucune perte)', n.nD === 'Note de Dorian' && n.legacy === 'Ancienne note sans propriétaire' && (n._owners || {}).nD === 'dorian');
  }
  await check('2.15 Responsable : modifier la note d\'un technicien (sans changer le propriétaire)', () => assertSucceeds(NT(kevin).set({ nD: 'Vue par Kevin', _nk: 'nD' }, { merge: true })));
  await check('2.16 Responsable : supprimer une ancienne note', () => assertSucceeds(NT(kevin).update({ legacy: deleteField(), _nk: 'legacy' })));
  await check('2.17 Administrateur : notes', () => assertSucceeds(NT(admin).set({ nA: 'x', _nk: 'nA' }, { merge: true })));
  await check('2.18 Technicien : note sur document absent (création)', async () => {
    await testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc('config/notes').delete(); });
    await assertSucceeds(NT(dorian).set(note('nD2', 'x', 'dorian'), { merge: true }));
  });

  // ═══ 3. week_slots — réservé aux responsables ═══
  console.log('\n--- 3. week_slots ---');
  const WK = '2026_W47';  // 16 → 22 novembre 2026 (semaine fictive)
  const inst = (id, userId, userName, tasks) => ({ id, templateId: 'tpl', name: 'Matin', icon: '', color: '#6B7280', start: '08:00', end: '16:00', userId, userName, order: 0,
    tasks: tasks.map((t, i) => ({ id: t, text: 'Tâche ' + t, order: i, done: false })) });
  const weekDoc = () => ({ weekKey: WK, weekLabel: 'S47', days: {
    lundi: [inst('iJ', 'jordan', 'Jordan', ['ta', 'tb']), inst('iD', 'dorian', 'Dorian', ['tc'])],
    mardi: [inst('iL', null, 'Lucas', ['te']), inst('iU', null, '', ['tf'])],
  } });
  await seed('week_slots/' + WK, weekDoc());
  const WS = (c, wk) => c.firestore().doc('week_slots/' + (wk || WK));
  const tickedDay = () => { const d = weekDoc().days.lundi; d[0].tasks[0].done = true; return d; };
  for (const [n, c] of OUT) await check('3.1 ' + n + ' : écrire week_slots → refusé', () => assertFails(WS(c).set({ days: { lundi: tickedDay() } }, { merge: true })));
  await check('3.2 Technicien : cocher par l\'ancien chemin (liste du jour réécrite) → refusé', () => assertFails(WS(jordan).set({ days: { lundi: tickedDay() }, updatedAt: serverTimestamp(), updatedBy: 'Jordan' }, { merge: true })));
  await check('3.3 Technicien : s\'affecter le créneau d\'un collègue → refusé', () => { const d = weekDoc().days.lundi; d[1].userId = 'jordan'; d[1].userName = 'Jordan'; return assertFails(WS(jordan).set({ days: { lundi: d } }, { merge: true })); });
  await check('3.4 Technicien : modifier les tâches d\'un créneau → refusé', () => { const d = weekDoc().days.lundi; d[0].tasks = []; return assertFails(WS(jordan).set({ days: { lundi: d } }, { merge: true })); });
  await check('3.5 Technicien : créer une semaine → refusé', () => assertFails(WS(jordan, '2026_W50').set({ weekKey: '2026_W50', days: {} })));
  await check('3.6 Technicien : supprimer la semaine → refusé', () => assertFails(WS(jordan).delete()));
  await check('3.7 Claim responsable falsifié → refusé', () => assertFails(WS(forged).set({ days: { lundi: tickedDay() } }, { merge: true })));
  ok('3.8 week_slots intact après les tentatives', JSON.stringify(((await read('week_slots/' + WK)) || {}).days) === JSON.stringify(weekDoc().days));
  await check('3.9 Lecture libre (planning, checklist)', () => assertSucceeds(WS(unauth).get()));
  await check('3.10 Responsable : préparer une semaine (ensureWeekSlots)', () => assertSucceeds(WS(kevin, '2026_W50').set({ weekKey: '2026_W50', weekLabel: 'S50', days: {}, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedBy: 'Kevin' })));
  await check('3.11 Responsable : affecter / déplacer (set merge du jour)', () => { const d = weekDoc().days.lundi; d.reverse(); return assertSucceeds(WS(kevin, '2026_W50').set({ days: { lundi: d }, updatedAt: serverTimestamp(), updatedBy: 'Kevin' }, { merge: true })); });
  await check('3.12 Administrateur : copier une semaine', () => assertSucceeds(WS(admin, '2026_W51').set(Object.assign(weekDoc(), { weekKey: '2026_W51' }))));
  await check('3.13 Responsable : suppression de document → refusée (aucune suppression)', () => assertFails(WS(kevin, '2026_W51').delete()));

  // ═══ 4. week_slot_checks — coches des créneaux ═══
  console.log('\n--- 4. week_slot_checks ---');
  const WC = (c, wk) => c.firestore().doc('week_slot_checks/' + (wk || WK));
  const entry = (o) => Object.assign({ done: true, by: 'jordan', byName: 'Jordan', at: serverTimestamp(), dayId: 'lundi', instanceId: 'iJ', i: 0, j: 0, rev: 1 }, o || {});
  const W = (taskId, o, extra) => Object.assign({ _k: taskId, [taskId]: entry(o) }, extra || {});
  for (const [n, c] of OUT) await check('4.1 ' + n + ' : cocher → refusé', () => assertFails(WC(c).set(W('ta'), { merge: true })));
  await check('4.2 Technicien : cocher SA tâche (rev 1, document créé)', () => assertSucceeds(WC(jordan).set(W('ta'), { merge: true })));
  await check('4.3 Technicien : décocher SA tâche (rev 2)', () => assertSucceeds(WC(jordan).set(W('ta', { done: false, rev: 2 }), { merge: true })));
  await check('4.4 Technicien : recocher (rev 3) — tâche non verrouillée', () => assertSucceeds(WC(jordan).set(W('ta', { done: true, rev: 3 }), { merge: true })));
  await check('4.5 Rejeu d\'une révision déjà appliquée (doublon à la reconnexion) → refusé', () => assertFails(WC(jordan).set(W('ta', { rev: 3 }), { merge: true })));
  await check('4.6 Révision sautée → refusé', () => assertFails(WC(jordan).set(W('ta', { rev: 5 }), { merge: true })));
  await check('4.7 Seconde tâche de son créneau (j = 1)', () => assertSucceeds(WC(jordan).set(W('tb', { j: 1 }), { merge: true })));
  await check('4.8 Technicien : tâche du créneau d\'un collègue → refusé', () => assertFails(WC(jordan).set(W('tc', { instanceId: 'iD', i: 1, j: 0 }), { merge: true })));
  await check('4.9 Technicien : tâche d\'un collègue en annonçant SON créneau → refusé', () => assertFails(WC(jordan).set(W('tc', { instanceId: 'iJ', i: 0, j: 0 }), { merge: true })));
  await check('4.10 Technicien : position falsifiée (j ne correspond pas) → refusé', () => assertFails(WC(jordan).set(W('tb', { j: 0, rev: 2 }), { merge: true })));
  await check('4.11 Technicien : tâche inexistante → refusé', () => assertFails(WC(jordan).set(W('zz', { j: 7 }), { merge: true })));
  await check('4.12 Technicien : jour inconnu → refusé', () => assertFails(WC(jordan).set(W('ta', { dayId: 'jeudi2', rev: 4 }), { merge: true })));
  await check('4.13 Technicien : deux tâches dans la même écriture → refusé', () => assertFails(WC(jordan).set(Object.assign(W('ta', { rev: 4 }), { tb: entry({ j: 1, rev: 2 }) }), { merge: true })));
  await check('4.14 Technicien : _k ne désigne pas l\'entrée écrite → refusé', () => assertFails(WC(jordan).set({ _k: 'ta', tb: entry({ j: 1, rev: 2 }) }, { merge: true })));
  await check('4.15 Technicien : horodatage client (antidaté) → refusé', () => assertFails(WC(jordan).set(W('ta', { rev: 4, at: new Date('2026-11-16T08:00:00Z') }), { merge: true })));
  await check('4.16 Technicien : auteur falsifié (by = dorian) → refusé', () => assertFails(WC(jordan).set(W('ta', { rev: 4, by: 'dorian' }), { merge: true })));
  await check('4.17 Technicien : champ inconnu (validatedBy) → refusé', () => assertFails(WC(jordan).set(W('ta', { rev: 4, validatedBy: 'Kevin' }), { merge: true })));
  await check('4.18 Technicien : créneau sans titulaire → refusé', () => assertFails(WC(jordan).set(W('tf', { dayId: 'mardi', instanceId: 'iU', i: 1, j: 0 }), { merge: true })));
  await check('4.19 Créneau ancien format (userName seul) : son titulaire Lucas', () => assertSucceeds(WC(lucas).set(W('te', { dayId: 'mardi', instanceId: 'iL', i: 0, j: 0, by: 'lucas', byName: 'Lucas' }), { merge: true })));
  await check('4.20 Créneau ancien format : Jordan (non titulaire) → refusé', () => assertFails(WC(jordan).set(W('te', { dayId: 'mardi', instanceId: 'iL', i: 0, j: 0, rev: 2 }), { merge: true })));
  await check('4.21 Technicien : suppression du document de coches → refusé', () => assertFails(WC(jordan).delete()));
  await check('4.22 Technicien : supprimer l\'entrée d\'un collègue → refusé', () => assertFails(WC(jordan).update({ te: deleteField(), _k: 'te' })));
  {
    const c = await read('week_slot_checks/' + WK);
    ok('4.23 État serveur exact après les tentatives (ta rev 3 cochée, tb cochée, te de Lucas intacte, rien d\'autre)', !!c && !!c.ta && !!c.tb && !!c.te && c.ta.rev === 3 && c.ta.done === true && c.tb.done === true && c.te.by === 'lucas' && !c.tc && !c.tf && !c.zz);
  }
  await check('4.24 Responsable : cocher une tâche d\'un technicien (gestion)', () => assertSucceeds(WC(kevin).set(W('tc', { instanceId: 'iD', i: 1, j: 0, by: 'kevin', byName: 'Kevin' }), { merge: true })));
  await check('4.25 Responsable : créneau sans titulaire', () => assertSucceeds(WC(kevin).set(W('tf', { dayId: 'mardi', instanceId: 'iU', i: 1, j: 0, by: 'kevin', byName: 'Kevin' }), { merge: true })));
  await check('4.26 Responsable : auteur falsifié → refusé', () => assertFails(WC(kevin).set(W('tc', { instanceId: 'iD', i: 1, j: 0, by: 'dorian', rev: 2 }), { merge: true })));
  await check('4.27 Administrateur : corriger une coche (auteur = son uid)', () => assertSucceeds(WC(admin).set(W('ta', { done: false, rev: 4, by: 'admin-uid', byName: 'admin@maintix.local' }), { merge: true })));

  console.log('\n--- 4b. Hors ligne : conflits, réaffectation, session perdue ---');
  // Écriture préparée hors ligne par Jordan sur la révision 4 (avant la
  // correction de l'administrateur, qui a écrit la révision 4) : refusée.
  await check('4.28 Conflit : écriture hors ligne sur une révision dépassée (correction d\'un responsable) → refusée, rien écrasé', async () => {
    await assertFails(WC(jordan).set(W('ta', { done: true, rev: 4 }), { merge: true }));
    const c = await read('week_slot_checks/' + WK);
    if (!(c && c.ta && c.ta.done === false && c.ta.by === 'admin-uid')) throw new Error('correction écrasée');
  });
  await check('4.29 Résolution du conflit : nouvelle coche sur la révision serveur (rev 5)', () => assertSucceeds(WC(jordan).set(W('ta', { done: true, rev: 5 }), { merge: true })));
  // Réaffectation pendant que Jordan est hors ligne.
  await seed('week_slots/' + WK, (() => { const w = weekDoc(); w.days.lundi[0].userId = 'dorian'; w.days.lundi[0].userName = 'Dorian'; return w; })());
  await check('4.30 Créneau réaffecté pendant la déconnexion : la coche de Jordan est refusée à la synchronisation', () => assertFails(WC(jordan).set(W('tb', { done: false, j: 1, rev: 2 }), { merge: true })));
  await check('4.31 Nouveau titulaire (Dorian) : peut cocher', () => assertSucceeds(WC(dorian).set(W('tb', { done: false, j: 1, rev: 2, by: 'dorian', byName: 'Dorian' }), { merge: true })));
  // Réorganisation (positions décalées) : l'ancienne position est refusée,
  // la nouvelle (renvoyée par l'application après relecture) acceptée.
  await seed('week_slots/' + WK, (() => { const w = weekDoc(); w.days.lundi.reverse(); return w; })());
  await check('4.32 Créneaux réorganisés : ancienne position (i = 0) → refusée', () => assertFails(WC(jordan).set(W('ta', { done: false, rev: 6 }), { merge: true })));
  await check('4.33 Créneaux réorganisés : position à jour (i = 1) → acceptée', () => assertSucceeds(WC(jordan).set(W('ta', { done: false, rev: 6, i: 1 }), { merge: true })));
  await check('4.34 Session perdue (révoquée) avant la synchronisation → refusée', () => assertFails(WC(revoked).set(W('ta', { done: true, rev: 7, i: 1, by: 'rev' }), { merge: true })));
  await check('4.35 Semaine non préparée (aucun week_slots) → refusée', () => assertFails(WC(jordan, '2026_W52').set(W('ta'), { merge: true })));
  await check('4.36 Identifiant de semaine invalide → refusé', async () => { await seed('week_slots/hack', weekDoc()); await assertFails(WC(jordan, 'hack').set(W('ta'), { merge: true })); });

  console.log('\n--- 4c. Verrou : mois RVI clôturé ---');
  // 2026_W49 = lundi 30 novembre → dimanche 6 décembre 2026 (calcul ISO dans les règles).
  const W49 = '2026_W49';
  await seed('week_slots/' + W49, Object.assign(weekDoc(), { weekKey: W49 }));
  await seed('rvi_config/2026-11', { month: '2026-11', status: 'closed' });
  await check('4.37 Mois clôturé (lundi 30/11) : technicien → refusé', () => assertFails(WC(jordan, W49).set(W('ta'), { merge: true })));
  await check('4.38 Même semaine, mardi 01/12 (mois ouvert) : titulaire autorisé', () => assertSucceeds(WC(lucas, W49).set(W('te', { dayId: 'mardi', instanceId: 'iL', i: 0, j: 0, by: 'lucas', byName: 'Lucas' }), { merge: true })));
  await check('4.39 Mois clôturé : responsable (correction) autorisé', () => assertSucceeds(WC(kevin, W49).set(W('ta', { by: 'kevin', byName: 'Kevin' }), { merge: true })));
  await check('4.40 Mois clôturé : W47 (16-22/11) refusé au titulaire', () => assertFails(WC(jordan).set(W('ta', { done: true, rev: 7, i: 1 }), { merge: true })));
  // Semaine 53 à cheval sur deux années : 2026_W53 = 28/12/2026 → 03/01/2027.
  const W53 = '2026_W53';
  await seed('week_slots/' + W53, Object.assign(weekDoc(), { weekKey: W53, days: { lundi: weekDoc().days.lundi, dimanche: [inst('iZ', 'jordan', 'Jordan', ['tz'])] } }));
  await seed('rvi_config/2026-12', { month: '2026-12', status: 'closed' });
  await check('4.41 Semaine 53 : lundi 28/12/2026 (décembre clôturé) → refusé', () => assertFails(WC(jordan, W53).set(W('ta'), { merge: true })));
  await check('4.42 Semaine 53 : dimanche 03/01/2027 (janvier ouvert) → autorisé', () => assertSucceeds(WC(jordan, W53).set(W('tz', { dayId: 'dimanche', instanceId: 'iZ' }), { merge: true })));
  await seed('rvi_config/2026-11', { month: '2026-11', status: 'open' });
  await check('4.43 Mois rouvert (status open) : titulaire de nouveau autorisé', () => assertSucceeds(WC(jordan).set(W('ta', { done: true, rev: 7, i: 1 }), { merge: true })));
  await check('4.44 Lecture libre des coches', () => assertSucceeds(WC(unauth).get()));

  console.log('\n--- 4d. Deux techniciens sur la même semaine ---');
  const W46 = '2026_W46';  // 9 → 15 novembre 2026 (fictive)
  await seed('week_slots/' + W46, Object.assign(weekDoc(), { weekKey: W46 }));
  await check('4.45 Jordan puis Dorian cochent chacun SA tâche dans le même document : les deux réussissent', async () => {
    await assertSucceeds(WC(jordan, W46).set(W('ta'), { merge: true }));
    await assertSucceeds(WC(dorian, W46).set(W('tc', { instanceId: 'iD', i: 1, j: 0, by: 'dorian', byName: 'Dorian' }), { merge: true }));
  });
  await check('4.46 Écritures simultanées (en parallèle) des deux techniciens : toutes acceptées', async () => {
    await Promise.all([
      assertSucceeds(WC(jordan, W46).set(W('tb', { j: 1 }), { merge: true })),
      assertSucceeds(WC(dorian, W46).set(W('tc', { instanceId: 'iD', i: 1, j: 0, by: 'dorian', byName: 'Dorian', done: false, rev: 2 }), { merge: true })),
    ]);
  });
  {
    const c = await read('week_slot_checks/' + W46);
    ok('4.47 Aucune perte : ta / tb de Jordan et tc de Dorian présentes, chacune avec son auteur', !!c && !!c.ta && !!c.tb && !!c.tc && c.ta.by === 'jordan' && c.tb.by === 'jordan' && c.tc.by === 'dorian' && c.tc.done === false && c.tc.rev === 2);
  }
  await check('4.48 Dorian : écraser l\'entrée de Jordan avec la bonne révision → refusé (pas titulaire)', () => assertFails(WC(dorian, W46).set(W('ta', { done: false, rev: 2, by: 'dorian', byName: 'Dorian' }), { merge: true })));
  await check('4.49 Dorian : réécrire l\'entrée de Jordan en se faisant passer pour lui (by = jordan) → refusé', () => assertFails(WC(dorian, W46).set(W('ta', { done: false, rev: 2 }), { merge: true })));
  await check('4.50 Double envoi simultané de la MÊME coche (même révision) : un seul accepté', async () => {
    const r = await Promise.allSettled([
      WC(jordan, W46).set(W('ta', { done: false, rev: 2 }), { merge: true }),
      WC(jordan, W46).set(W('ta', { done: false, rev: 2 }), { merge: true }),
    ]);
    const n = r.filter(x => x.status === 'fulfilled').length;
    const c = await read('week_slot_checks/' + W46);
    if (n !== 1 || !c || !c.ta || c.ta.rev !== 2) throw new Error(n + ' accepté(s), rev ' + (c && c.ta ? c.ta.rev : '—'));
  });

  // ═══ 5. Configuration des tâches ═══
  console.log('\n--- 5. shift_templates / weekly_checks ---');
  await seed('shift_templates/s1', { name: 'Matin', tasks: [{ id: 'a', text: 'Ronde' }], order: 0 });
  await seed('weekly_checks/2026_W48', { tasks: {}, status: 'future' });
  for (const [n, c] of OUT.concat([['technicien', jordan], ['claim responsable falsifié', forged]])) {
    await check('5.1 ' + n + ' : modifier un modèle de créneau → refusé', () => assertFails(c.firestore().doc('shift_templates/s1').update({ tasks: [] })));
    await check('5.2 ' + n + ' : supprimer un modèle de créneau → refusé', () => assertFails(c.firestore().doc('shift_templates/s1').delete()));
    await check('5.3 ' + n + ' : modifier les tâches d\'une semaine (weekly_checks) → refusé', () => assertFails(c.firestore().doc('weekly_checks/2026_W48').set({ tasks: { x: [] } }, { merge: true })));
  }
  await check('5.4 Responsable : créer / modifier / supprimer un modèle de créneau', async () => {
    await assertSucceeds(kevin.firestore().doc('shift_templates/s2').set({ name: 'Soir', tasks: [], order: 1 }));
    await assertSucceeds(kevin.firestore().doc('shift_templates/s2').update({ name: 'Soir 2' }));
    await assertSucceeds(kevin.firestore().doc('shift_templates/s2').delete());
  });
  await check('5.5 Responsable : semaines (weekly_checks) — enregistrer, modifier, supprimer', async () => {
    await assertSucceeds(kevin.firestore().doc('weekly_checks/2026_W48').set({ tasks: { lundi_matin: [] }, savedAt: serverTimestamp() }));
    await assertSucceeds(kevin.firestore().doc('weekly_checks/2026_W48').update({ 'tasks.lundi_matin': [{ id: 'a', text: 'x' }] }));
    await assertSucceeds(kevin.firestore().doc('weekly_checks/2026_W48').delete());
  });
  await check('5.6 Administrateur : modèle de créneau', () => assertSucceeds(admin.firestore().doc('shift_templates/s1').update({ name: 'Matin A' })));
  await check('5.7 Lectures libres (planning.js, Gestion semaine)', async () => { await assertSucceeds(unauth.firestore().doc('shift_templates/s1').get()); await assertSucceeds(unauth.firestore().doc('weekly_checks/x').get()); });

  // ═══ 6. Résultats RVI : jamais écrits directement ═══
  console.log('\n--- 6. Résultats RVI ---');
  for (const [n, c] of [['technicien', jordan], ['session anonyme', anon]]) {
    await check('6.1 ' + n + ' : écrire rvi_results / rvi_decisions / rvi_verifications / rvi_config → refusé', async () => {
      await assertFails(c.firestore().doc('rvi_results/2026-11').set({ x: 1 }));
      await assertFails(c.firestore().doc('rvi_decisions/d1').set({ month: '2026-11' }));
      await assertFails(c.firestore().doc('rvi_verifications/' + WK + '/decisions/x').set({ ok: true }));
      await assertFails(c.firestore().doc('rvi_config/2026-11').set({ status: 'open' }));
    });
  }

  // ═══ 7. Purge groupée de la corbeille (lots) ═══
  console.log('\n--- 7. Purge groupée (lots de 1, 10, 50, 120) ---');
  const seedIvs = async (prefix, n) => testEnv.withSecurityRulesDisabled(async (c) => {
    for (let i = 0; i < n; i += 400) {
      const b = c.firestore().batch();
      for (let k = i; k < Math.min(n, i + 400); k++) b.set(c.firestore().doc('interventions/' + prefix + k), { title: 'Corbeille ' + k, status: 'annulee', assignedTo: [], inTrash: true });
      await b.commit();
    }
  });
  const countIvs = async (prefix, n) => { let left = 0; await testEnv.withSecurityRulesDisabled(async (c) => { for (let k = 0; k < n; k++) if ((await c.firestore().doc('interventions/' + prefix + k).get()).exists) left++; }); return left; };
  const purgeBatch = (ctx, prefix, from, to) => { const b = ctx.firestore().batch(); for (let k = from; k < to; k++) b.delete(ctx.firestore().doc('interventions/' + prefix + k)); return b.commit(); };
  for (const n of [1, 10, 50, 120]) {
    await seedIvs('p' + n + '_', n);
    await check('7.1 Technicien : purge groupée de ' + n + ' intervention(s) → refusée, rien supprimé', async () => {
      await assertFails(purgeBatch(jordan, 'p' + n + '_', 0, Math.min(n, 10)));
      if (await countIvs('p' + n + '_', n) !== n) throw new Error('suppression partielle');
    });
    await check('7.2 Responsable : purge de ' + n + ' intervention(s) par lots de 10 (trash.js)', async () => {
      for (let i = 0; i < n; i += 10) await assertSucceeds(purgeBatch(kevin, 'p' + n + '_', i, Math.min(n, i + 10)));
      const left = await countIvs('p' + n + '_', n);
      if (left !== 0) throw new Error(left + ' restante(s)');
    });
  }
  await seedIvs('big_', 120);
  await check('7.3 Responsable : lot UNIQUE de 120 suppressions (au-delà de la limite de 20 lectures de règles sans cache)', () => assertSucceeds(purgeBatch(kevin, 'big_', 0, 120)));
  ok('7.4 Lot unique de 120 : tout supprimé (l\'émulateur met en cache les lectures répétées de la fiche — limite réelle non reproduite, d\'où les lots de 10)', await countIvs('big_', 120) === 0);
  await seedIvs('mix_', 5);
  await seed('missions/mTrash', { text: 'Mission en corbeille', inTrash: true, done: false });
  await check('7.5 Responsable : lot mixte (interventions + 1 mission) → lot entier refusé (atomique), rien supprimé', async () => {
    const b = kevin.firestore().batch();
    for (let k = 0; k < 5; k++) b.delete(kevin.firestore().doc('interventions/mix_' + k));
    b.delete(kevin.firestore().doc('missions/mTrash'));
    await assertFails(b.commit());
    if (await countIvs('mix_', 5) !== 5 || !(await read('missions/mTrash'))) throw new Error('suppression partielle');
  });
  await check('7.6 Administrateur : purge de la mission (toutes collections)', () => assertSucceeds(admin.firestore().doc('missions/mTrash').delete()));
  await check('7.7 Administrateur : lot de 50 interventions', async () => { await seedIvs('adm_', 50); for (let i = 0; i < 50; i += 10) await assertSucceeds(purgeBatch(admin, 'adm_', i, i + 10)); });

  await testEnv.cleanup();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => {
  // Plantage ≠ échec de test : code 2 (les tests de mutation distinguent les deux).
  console.error('ERREUR FATALE', e); process.exit(2);
});
