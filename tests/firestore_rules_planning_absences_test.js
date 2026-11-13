// Tests des règles Firestore — SÉCURISATION PHASE B : planning (planning_entries)
// et absences. ÉMULATEUR uniquement (jamais la production) :
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/firestore_rules_planning_absences_test.js"
// Couvre : responsables (rôle relu en direct) et administrateurs gèrent le
// planning et les absences avec les MÊMES données que l'application
// (db.js:setPlanningEntry / addAbsence / validateAbsence) ; techniciens,
// claims falsifiés, responsables rétrogradés, sessions anonymes et appels sans
// session refusés en écriture ; consultation inchangée ; une absence n'est
// jamais validée par la simple écriture de validated: true ; sondes C4 / C5
// de l'audit ; non-régression des collections voisines.
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { serverTimestamp } = require('firebase/firestore');

// MX_RULES_PATH : contrôle par mutation (fichier de règles volontairement
// altéré) — par défaut, le firestore.rules du dépôt.
const RULES_PATH = process.env.MX_RULES_PATH || path.join(__dirname, '..', 'firestore.rules');

// ── Garde-fou STATIQUE : les règles Firestore sont additives (OU). Toute
// autorisation d'écriture ouverte (if true / isAuthenticated() seul)
// applicable à ces collections — dans leur bloc, dans un bloc en double ou
// via un joker ({document=**}, {coll}/{doc}…) — annulerait les restrictions.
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
    if (/create|update|delete|write/.test(ops) && /^(true|isAuthenticated\(\))$/.test(cond)) found.push('L' + a.line + ' ' + a.txt);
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
  for (const p of ['/planning_entries/jordan_2026-11-12', '/absences/a1']) {
    const g = openWriteGrants(SRC, p);
    ok('0.1 ' + p.split('/')[1] + ' : aucune écriture « if true » / « isAuthenticated() » applicable (bloc, doublon ou joker)' + (g.open.length ? ' → ' + g.open.join(' | ') : ''), g.open.length === 0);
    ok('0.2 ' + p.split('/')[1] + ' : un seul bloc de règles applicable (' + g.blocks + ')', g.blocks === 1);
  }

  const testEnv = await initializeTestEnvironment({
    projectId: 'demo-maintix-rules',
    firestore: { rules: fs.readFileSync(RULES_PATH, 'utf8'), host: '127.0.0.1', port: 8090 },
  });
  const NOW_S = Math.floor(Date.now() / 1000);
  const pin = (uid, role, userId) => testEnv.authenticatedContext(uid, { firebase: { sign_in_provider: 'custom' }, auth_time: NOW_S, role, userId });
  const kevin = pin('pinuser_kevin', 'responsable', 'kevin');
  const jordan = pin('pinuser_jordan', 'technicien', 'jordan');
  const forged = pin('pinuser_jordan', 'responsable', 'jordan');      // claim falsifié, fiche technicien
  const demoted = pin('pinuser_ex', 'responsable', 'ex');             // ancien responsable rétrogradé
  const revoked = pin('pinuser_rev', 'responsable', 'rev');           // session révoquée
  const anon = testEnv.authenticatedContext('anon-uid', { firebase: { sign_in_provider: 'anonymous' } });
  const admin = testEnv.authenticatedContext('admin-uid', { email: 'admin@maintix.local', firebase: { sign_in_provider: 'password' }, mxAdmin: true });
  const fakeAdmin = testEnv.authenticatedContext('x-uid', { email: 'x@maintix.local', firebase: { sign_in_provider: 'password' } });
  const unauth = testEnv.unauthenticatedContext();
  const seed = async (p, data) => testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc(p).set(data); });
  const read = async (p) => { let v; await testEnv.withSecurityRulesDisabled(async (c) => { const s = await c.firestore().doc(p).get(); v = s.exists ? s.data() : null; }); return v; };
  await testEnv.clearFirestore();
  await seed('users/kevin', { name: 'Kevin', role: 'responsable', rank: 'responsable' });
  await seed('users/rev', { name: 'Rev', role: 'responsable', rank: 'responsable' });
  await seed('users/jordan', { name: 'Jordan', role: 'technicien', rank: 'utilisateur' });
  await seed('users/ex', { name: 'Ex', role: 'technicien', rank: 'utilisateur' });
  for (const u of ['kevin', 'jordan', 'ex']) await seed('users_private/' + u, { devices: { ['pinuser_' + u]: 1 } });
  await seed('users_private/rev', { devices: { pinuser_rev: 1 }, sessionsValidAfter: NOW_S + 100 });

  // Données exactes de db.js:setPlanningEntry (acteur = nom ou e-mail admin).
  const entry = (userId, date, code, over) => Object.assign({ userId, userName: userId === 'jordan' ? 'Jordan' : 'Kevin', date, ym: date.slice(0, 7), shiftCode: code, updatedBy: 'Kevin', updatedAt: serverTimestamp() }, over || {});
  const PE = (ctx, id) => ctx.firestore().collection('planning_entries').doc(id);

  console.log('\n--- 1. Planning : gestion par les responsables / administrateurs ---');
  await check('1.1 Responsable : poser un poste (matin) pour un technicien', () => assertSucceeds(PE(kevin, 'jordan_2026-11-16').set(entry('jordan', '2026-11-16', '1'))));
  await check('1.2 Responsable : modifier ce poste (repos)', () => assertSucceeds(PE(kevin, 'jordan_2026-11-16').set(entry('jordan', '2026-11-16', 'RH'))));
  await check('1.3 Responsable : supprimer une case', () => assertSucceeds(PE(kevin, 'jordan_2026-11-16').delete()));
  await check('1.4 Administrateur : poser un poste', () => assertSucceeds(PE(admin, 'jordan_2026-11-17').set(entry('jordan', '2026-11-17', '4', { updatedBy: 'admin@maintix.local' }))));
  await check('1.5 Responsable : application sur une plage (31 cases en parallèle, comme planning.js)', () => assertSucceeds(Promise.all(
    Array.from({ length: 31 }, (_, i) => { const d = '2026-12-' + String(i + 1).padStart(2, '0'); return PE(kevin, 'jordan_' + d).set(entry('jordan', d, 'CP')); }))));
  await check('1.6 Responsable : effacement d\'une plage (10 cases en parallèle)', () => assertSucceeds(Promise.all(
    Array.from({ length: 10 }, (_, i) => PE(kevin, 'jordan_2026-12-' + String(i + 1).padStart(2, '0')).delete()))));
  await check('1.7 Code de poste personnalisé (« EXT », « JFL ») accepté', () => assertSucceeds(PE(kevin, 'kevin_2026-11-18').set(entry('kevin', '2026-11-18', 'EXT'))));

  console.log('\n--- 2. Planning : écriture refusée aux autres ---');
  await seed('planning_entries/jordan_2026-11-20', entry('jordan', '2026-11-20', '1', { updatedAt: new Date() }));
  for (const [n, c] of [['technicien', jordan], ['claim responsable falsifié', forged], ['responsable rétrogradé', demoted], ['session révoquée', revoked],
                        ['session anonyme', anon], ['compte e-mail sans claim admin', fakeAdmin], ['sans session', unauth]]) {
    await check('2.1 ' + n + ' : poser un poste → refusé', () => assertFails(PE(c, 'jordan_2026-11-21').set(entry('jordan', '2026-11-21', '1'))));
    await check('2.2 ' + n + ' : modifier un poste existant → refusé', () => assertFails(PE(c, 'jordan_2026-11-20').set(entry('jordan', '2026-11-20', 'RH'))));
    await check('2.3 ' + n + ' : supprimer → refusé', () => assertFails(PE(c, 'jordan_2026-11-20').delete()));
  }
  await check('2.4 [C5] Technicien : se mettre lui-même en repos (RH) → refusé', () => assertFails(PE(jordan, 'jordan_2026-11-12').set(entry('jordan', '2026-11-12', 'RH', { updatedBy: 'Jordan' }))));
  await check('2.5 [C5] Sans session : mettre un technicien en repos → refusé', () => assertFails(PE(unauth, 'jordan_2026-11-12').set(entry('jordan', '2026-11-12', 'RH'))));
  ok('2.6 Case existante intacte après les refus (poste 1)', (await read('planning_entries/jordan_2026-11-20')).shiftCode === '1');

  console.log('\n--- 3. Planning : contrôle des données (même pour un responsable) ---');
  for (const [n, id, d] of [
    ['identifiant ≠ {userId}_{date}', 'jordan_2026-11-22', entry('kevin', '2026-11-22', '1')],
    ['mois incohérent avec la date', 'jordan_2026-11-23', entry('jordan', '2026-11-23', '1', { ym: '2026-10' })],
    ['date invalide', 'jordan_23-11-2026', entry('jordan', '23-11-2026', '1', { ym: '2026-11' })],
    ['code de poste vide', 'jordan_2026-11-24', entry('jordan', '2026-11-24', '')],
    ['code de poste trop long', 'jordan_2026-11-25', entry('jordan', '2026-11-25', 'X'.repeat(13))],
    ['champ inconnu', 'jordan_2026-11-26', entry('jordan', '2026-11-26', '1', { hack: true })],
    ['horodatage client', 'jordan_2026-11-27', entry('jordan', '2026-11-27', '1', { updatedAt: new Date('2020-01-01') })],
    ['userId vide', '_2026-11-28', entry('', '2026-11-28', '1')],
  ]) {
    await check('3.1 Refusé : ' + n, () => assertFails(PE(kevin, id).set(d)));
  }

  console.log('\n--- 4. Planning : consultation inchangée ---');
  await check('4.1 Technicien : lire le planning', () => assertSucceeds(PE(jordan, 'jordan_2026-11-20').get()));
  await check('4.2 Technicien : requête du mois (loadPlanningMonth)', () => assertSucceeds(jordan.firestore().collection('planning_entries').where('ym', '==', '2026-11').get()));
  await check('4.3 Session anonyme (démarrage, avant le PIN) : lecture du mois', () => assertSucceeds(anon.firestore().collection('planning_entries').where('ym', '==', '2026-11').get()));
  await check('4.4 Sans session : lecture (inchangée)', () => assertSucceeds(PE(unauth, 'jordan_2026-11-20').get()));

  // Données exactes de db.js:addAbsence ({ ...data, validated: false, createdAt }).
  const absence = (over) => Object.assign({ userId: 'jordan', userName: 'Jordan', type: 'cp', from: '2026-11-23', to: '2026-11-27', note: 'Congés', validated: false, createdAt: serverTimestamp() }, over || {});
  const AB = (ctx, id) => ctx.firestore().collection('absences').doc(id);

  console.log('\n--- 5. Absences : gestion par les responsables / administrateurs ---');
  await check('5.1 Responsable : enregistrer une absence (non validée)', () => assertSucceeds(AB(kevin, 'a1').set(absence())));
  await check('5.2 Responsable : valider l\'absence (validateAbsence)', () => assertSucceeds(AB(kevin, 'a1').update({ validated: true })));
  ok('5.3 Absence validée par le responsable', (await read('absences/a1')).validated === true);
  await check('5.4 Responsable : annuler la validation', () => assertSucceeds(AB(kevin, 'a1').update({ validated: false })));
  await check('5.5 Administrateur : enregistrer puis valider', async () => { await assertSucceeds(AB(admin, 'a2').set(absence({ type: 'maladie' }))); await assertSucceeds(AB(admin, 'a2').update({ validated: true })); });
  await check('5.6 Responsable : supprimer une absence', () => assertSucceeds(AB(kevin, 'a2').delete()));
  await check('5.7 Absence d\'une seule journée (from == to)', () => assertSucceeds(AB(kevin, 'a3').set(absence({ from: '2026-11-30', to: '2026-11-30' }))));
  await check('5.8 Absence sans note ni type (champs facultatifs absents)', () => assertSucceeds(AB(kevin, 'a4').set({ userId: 'jordan', userName: 'Jordan', from: '2026-12-01', to: '2026-12-02', validated: false, createdAt: serverTimestamp() })));
  await seed('absences/old', { userId: 'jordan', userName: 'Jordan', from: '2026-10-01', to: '2026-10-02', validated: false });   // ancien document sans createdAt
  await check('5.9 Ancienne absence (sans createdAt) : validation possible', () => assertSucceeds(AB(kevin, 'old').update({ validated: true })));

  console.log('\n--- 6. Absences : une absence n\'est JAMAIS validée par simple écriture ---');
  await check('6.1 [C4] Technicien : se déclarer absent « validé » → refusé', () => assertFails(AB(jordan, 'f1').set(absence({ validated: true }))));
  await check('6.2 Technicien : déclarer une absence non validée → refusé (aucune interface technicien)', () => assertFails(AB(jordan, 'f2').set(absence())));
  await check('6.3 Responsable : créer une absence DÉJÀ validée → refusé (validation = étape distincte)', () => assertFails(AB(kevin, 'f3').set(absence({ validated: true }))));
  await check('6.4 Technicien : valider une absence existante → refusé', () => assertFails(AB(jordan, 'a3').update({ validated: true })));
  await check('6.5 Responsable : validated non booléen → refusé', () => assertFails(AB(kevin, 'a3').update({ validated: 'oui' })));
  await check('6.6 Responsable : modifier les dates en validant → refusé (seul validated est modifiable)', () => assertFails(AB(kevin, 'a3').update({ validated: true, to: '2027-01-31' })));
  await check('6.7 Responsable : réécrire l\'absence (set) → refusé', () => assertFails(AB(kevin, 'a3').set(absence({ validated: true }))));
  for (const [n, c] of [['claim responsable falsifié', forged], ['responsable rétrogradé', demoted], ['session révoquée', revoked], ['session anonyme', anon],
                        ['compte e-mail sans claim admin', fakeAdmin], ['sans session', unauth]]) {
    await check('6.8 ' + n + ' : créer / valider / supprimer → refusé', async () => {
      await assertFails(AB(c, 'f9').set(absence()));
      await assertFails(AB(c, 'a3').update({ validated: true }));
      await assertFails(AB(c, 'a3').delete());
    });
  }
  await check('6.9 Technicien : supprimer une absence → refusé', () => assertFails(AB(jordan, 'a3').delete()));
  ok('6.10 Absence a3 intacte (non validée, dates inchangées)', (await read('absences/a3')).validated === false && (await read('absences/a3')).to === '2026-11-30');

  console.log('\n--- 7. Absences : contrôle des données ---');
  for (const [n, o] of [['fin avant début', { from: '2026-11-27', to: '2026-11-23' }], ['date invalide', { from: '23/11/2026' }], ['champ inconnu', { hack: 1 }],
                        ['horodatage client', { createdAt: new Date('2020-01-01') }], ['userId absent', { userId: undefined }], ['note trop longue', { note: 'x'.repeat(501) }]]) {
    const d = absence(o); Object.keys(d).forEach(k => d[k] === undefined && delete d[k]);
    await check('7.1 Refusé : ' + n, () => assertFails(AB(kevin, 'v-' + n.length).set(d)));
  }

  console.log('\n--- 8. Absences : consultation inchangée ---');
  await check('8.1 Technicien : lire les absences (listenAbsences)', () => assertSucceeds(jordan.firestore().collection('absences').orderBy('from', 'asc').get()));
  await check('8.2 Sans session : lecture (inchangée en phase B)', () => assertSucceeds(AB(unauth, 'a3').get()));

  console.log('\n--- 9. Non-régression des collections voisines (hors phase B) ---');
  await check('9.1 planning_shifts : inchangé (hors phase B)', () => assertSucceeds(jordan.firestore().collection('planning_shifts').doc('s1').set({ code: '1', name: 'Matin', order: 0 })));
  await check('9.2 daily_claims : inchangé (phase C)', () => assertSucceeds(jordan.firestore().collection('daily_claims').doc('2026-11-12').set({ matin: { name: 'Jordan' } }, { merge: true })));
  await check('9.3 users : modification de sa fiche (pseudo) toujours autorisée — phase A : liste blanche pseudo / avatarUrl', () => assertSucceeds(jordan.firestore().collection('users').doc('jordan').update({ pseudo: 'Jo' })));
  await check('9.4 rvi_config : toujours fermé aux techniciens', () => assertFails(jordan.firestore().collection('rvi_config').doc('2026-11').set({ x: 1 })));

  await testEnv.cleanup();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
