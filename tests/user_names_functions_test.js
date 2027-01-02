// Tests — noms des utilisateurs (functions/user-names.js) : createUser et
// correctUserName. VRAIES fonctions, émulateur Firestore, données FICTIVES.
//
//   npx firebase emulators:exec --only firestore --project demo-maintix-names \
//     "node tests/user_names_functions_test.js"
//
// Les droits navigateur sur users sont testés par
// firestore_rules_alerts_notifications_users_test.js (section C), les écrans par
// user_names_ui_e2e_test.js.
'use strict';
const path = require('path');
const FUNCTIONS_DIR = path.resolve(process.env.FUNCTIONS_DIR || path.join(__dirname, '..', 'functions'));
const PROJECT = process.env.TEST_PROJECT || 'demo-maintix-names';
const ROUNDS = parseInt(process.env.ROUNDS || '4');
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 600) : '')); } else { oks++; console.log('ok   ' + label); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
setTimeout(() => { console.error('TIMEOUT GLOBAL (180s)'); process.exit(1); }, 180000);

(async () => {
  process.chdir(FUNCTIONS_DIR);
  Object.assign(process.env, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8090', GCLOUD_PROJECT: PROJECT });
  const fns = require(path.join(FUNCTIONS_DIR, 'index.js'));
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  const { _internals: I } = require(path.join(FUNCTIONS_DIR, 'user-names.js'));
  const Core = require(path.join(FUNCTIONS_DIR, 'alert-rules-core.js'));
  const db = admin.firestore(), log = console.log;
  I.timing.lateMs = 0; // seconde vérification immédiate, sauf en 8
  console.log = (...a) => { if (!/appCheckMonitor/.test(String(a[0]))) log(...a); };
  const now = Math.floor(Date.now() / 1000);
  const ADMIN = { uid: 'admin-uid', token: { firebase: { sign_in_provider: 'password' }, email: 'admin@maintix.local', mxAdmin: true } };
  const call = async (fn, data, auth) => { try { return { ok: true, r: await fns[fn].run({ data, auth: auth === undefined ? ADMIN : auth }) }; } catch (e) { return { code: e.code || 'ERREUR', msg: e.message, d: e.details }; } };
  const COLS = ['users', 'users_private', 'logs', 'org_tasks', 'org_templates', 'missions', 'interventions', 'pmp_interventions', 'pmp_plans', 'pmp_equipments', 'int_transfers', 'transfers', 'config', 'tasks', 'daily_claims', 'week_slots', 'notifications', 'server_locks', 'user_badges', 'fcmTokens'];
  const reset = async (users) => {
    await Promise.all(COLS.map(async c => { const s = await db.collection(c).get(); await Promise.all(s.docs.map(d => d.ref.delete())); }));
    await Promise.all(Object.entries(users || {}).map(([id, u]) => db.collection('users').doc(id).set(Object.assign({ role: 'technicien' }, typeof u === 'string' ? { name: u } : u))));
  };
  const names = async () => (await db.collection('users').get()).docs.map(d => d.data().name).sort();
  const nameOf = async id => (await db.collection('users').doc(id).get()).data().name;
  const fix = (userId, expectedName, name, more, auth) => call('correctUserName', Object.assign({ userId, expectedName, name, reason: 'fiche mal renseignée' }, more), auth);

  console.log('\n--- 1. Droits : Administrateur uniquement ---');
  await reset({ kevin: { name: 'Kevin', role: 'responsable', rank: 'responsable' }, jordan: 'Jordan' });
  for (const id of ['kevin', 'jordan']) await db.collection('users_private').doc(id).set({ devices: { ['pinuser_' + id]: 1 } });
  const pinS = (id, role) => ({ uid: 'pinuser_' + id, token: { firebase: { sign_in_provider: 'custom' }, role, userId: id, auth_time: now } });
  for (const [label, auth] of [
    ['sans session', null], ['session anonyme', { uid: 'a', token: { firebase: { sign_in_provider: 'anonymous' } } }],
    ['technicien', pinS('jordan', 'technicien')], ['responsable', pinS('kevin', 'responsable')],
    ['session PIN portant un faux mxAdmin', { uid: 'pinuser_kevin', token: Object.assign({ mxAdmin: true }, pinS('kevin', 'responsable').token) }],
    ['compte e-mail ordinaire', { uid: 'o', token: { firebase: { sign_in_provider: 'password' }, email: 'ordinaire@exemple.fr' } }],
  ]) {
    const a = await call('createUser', { name: 'Intrus' }, auth), b = await fix('jordan', 'Jordan', 'Intrus', {}, auth);
    ok('1.1 ' + label + ' : création et correction REFUSÉES', a.code === 'permission-denied' && b.code === 'permission-denied', { a, b });
  }
  ok('1.2 Aucune fiche créée ni modifiée', JSON.stringify(await names()) === '["Jordan","Kevin"]');

  console.log('\n--- 2. Nom obligatoire et réel ---');
  const BAD = [[undefined, 'absent'], [null, 'null'], [42, 'nombre'], [['Paul'], 'liste'], [{ name: 'Paul' }, 'objet'], ['', 'vide'], ['   ', 'espaces'], ['\u00a0\t', 'espaces insécables'], ['A', 'une lettre'], ['x'.repeat(61), '61 caractères'], ['x'.repeat(5000), '5000 caractères'], ['12 34', 'sans lettre'],
    ['Nouveau', '« Nouveau »'], ['  nOUVEAU ', '« nOUVEAU » avec espaces'], ['all', '« all » (mission pour tous)'], ['Administrateur', '« Administrateur »'], ['Tout  le monde', '« Tout le monde »'],
    ['Paul\u200b', 'espace de largeur nulle'], ['Pa\u00adul', 'tiret invisible'], ['\u202eluaP', 'sens d\'écriture inversé'], ['Paul\u0000', 'caractère de contrôle'], ['<b>Paul</b>', 'balise'], ['Paul/Marie', 'barre oblique'], ['Paul"', 'guillemet']];
  for (const [v, label] of BAD) { const r = await call('createUser', { name: v }), c = await fix('jordan', 'Jordan', v); ok('2.1 ' + label + ' : refusé à la création et à la correction', r.code === 'invalid-argument' && c.code === 'invalid-argument', { r, c }); }
  for (const v of ["Jean-Marc D'Angelo", 'Zoé', 'Łukasz Żak', 'Ana-María', 'K. Martin', '李 明']) { const r = await call('createUser', { name: v }); ok('2.2 « ' + v + ' » : accepté', r.ok === true && r.r.name === v, r); }
  const r23 = await call('createUser', { name: '  Marie   Curie\u00a0 ' });
  ok('2.3 Espaces superflus retirés avant enregistrement', r23.ok && await nameOf(r23.r.id) === 'Marie Curie', r23);

  console.log('\n--- 3. Doublons ---');
  await reset({ jordan: { name: 'Jordan', planningOrder: 4 }, ancien: { name: 'Élodie  Blanc', archived: true, active: false }, sansNom: {} });
  for (const v of ['Jordan', 'JORDAN', 'jordan', '  Jordan ', 'JoRdAn\u00a0', 'Ｊｏｒｄａｎ', 'élodie blanc', 'E\u0301lodie Blanc', 'ÉLODIE\tBLANC']) { const r = await call('createUser', { name: v }); ok('3.1 ' + JSON.stringify(v) + ' : doublon refusé (fiche archivée comprise)', r.code === 'already-exists', r); }
  const r32 = await call('createUser', { name: 'Jordan B.' });
  const d32 = r32.ok && (await db.collection('users').doc(r32.r.id).get()).data();
  ok('3.2 Nom distinct : créé, technicien, à la suite du planning, sans aucun autre champ', JSON.stringify(Object.entries(d32 || {}).sort()) === JSON.stringify([['name', 'Jordan B.'], ['planningOrder', 5], ['role', 'technicien']]), d32);
  ok('3.3 Accent différent : nom distinct (« Élodie » et « Elodie »)', (await call('createUser', { name: 'Elodie Blanc' })).ok === true);
  const r34 = await call('createUser', { name: 'Hugo', role: 'responsable', rank: 'responsable', roleId: 'x', pin: '1234', mxAdmin: true });
  ok('3.4 Champs ajoutés à la demande (rôle, PIN…) : ignorés', JSON.stringify(Object.keys((await db.collection('users').doc(r34.r.id).get()).data()).sort()) === '["name","planningOrder","role"]');

  console.log('\n--- 4. Demandes simultanées ---');
  let bad = [];
  for (let i = 0; i < ROUNDS; i++) {
    const n = 'Simultané ' + String.fromCharCode(65 + i);
    const rs = await Promise.all([n, n.toUpperCase(), ' ' + n, n.toLowerCase(), n.replace(' ', '  ')].map(name => call('createUser', { name })));
    const nb = (await names()).filter(x => I.nameKey(x) === I.nameKey(n)).length;
    if (nb !== 1 || rs.filter(r => r.ok).length !== 1 || !rs.every(r => r.ok || r.code === 'already-exists')) bad.push({ i, nb, rs });
  }
  ok('4.1 Cinq créations simultanées du même nom : une seule réussit (' + ROUNDS + ' fois)', bad.length === 0, bad[0]);
  bad = [];
  for (let i = 0; i < ROUNDS; i++) {
    await reset({ a: 'Nom provisoire A', b: 'Nom provisoire B' });
    const rs = await Promise.all([fix('a', 'Nom provisoire A', 'Camille'), fix('b', 'Nom provisoire B', 'CAMILLE'), call('createUser', { name: 'camille' })]);
    const nb = (await names()).filter(x => I.nameKey(x) === 'camille').length;
    if (nb !== 1 || rs.filter(r => r.ok).length !== 1) bad.push({ i, nb, rs });
  }
  ok('4.2 Deux corrections et une création vers le même nom : une seule réussit (' + ROUNDS + ' fois)', bad.length === 0, bad[0]);

  console.log('\n--- 5. Correction d\'une fiche ---');
  await reset({ neuf: { name: 'Nouveau', role: 'technicien', color: '#123456', pseudo: 'N', planningOrder: 2 }, jordan: 'Jordan' });
  ok('5.1 Nom affiché périmé : refusé', (await fix('neuf', 'Autre', 'Paul')).code === 'aborted');
  ok('5.2 Motif absent ou trop court : refusé', (await fix('neuf', 'Nouveau', 'Paul', { reason: '' })).code === 'invalid-argument' && (await fix('neuf', 'Nouveau', 'Paul', { reason: ' x ' })).code === 'invalid-argument');
  ok('5.3 Fiche inconnue, identifiant invalide : refusés', (await fix('absent', 'Nouveau', 'Paul')).code === 'not-found' && (await fix('a/b', 'Nouveau', 'Paul')).code === 'invalid-argument');
  ok('5.4 Nom déjà porté (autre casse) : refusé', (await fix('neuf', 'Nouveau', 'JORDAN')).code === 'already-exists');
  ok('5.5 Même nom : refusé, rien à faire', (await fix('jordan', 'Jordan', 'Jordan')).code === 'failed-precondition');
  const r56 = await fix('neuf', 'Nouveau', ' Paul  Martin ');
  const d56 = (await db.collection('users').doc('neuf').get()).data();
  ok('5.6 Fiche « Nouveau » corrigée : seul le nom change', r56.ok && JSON.stringify(Object.entries(d56).sort()) === JSON.stringify([['color', '#123456'], ['name', 'Paul Martin'], ['planningOrder', 2], ['pseudo', 'N'], ['role', 'technicien']]), { r56, d56 });
  const logs = (await db.collection('logs').get()).docs.map(d => d.data()).filter(l => l.action === 'user_name_fix');
  ok('5.7 Journal : une seule entrée, avec auteur, ancien nom, nouveau nom et motif (rien pour les refus)', logs.length === 1 && logs[0].actorUid === 'admin-uid' && /« Nouveau » → « Paul Martin »/.test(logs[0].taskText) && /fiche mal renseignée/.test(logs[0].taskText), logs);
  ok('5.8 Casse seule corrigée sur sa propre fiche : accepté', (await fix('jordan', 'Jordan', 'JORDAN')).ok === true && await nameOf('jordan') === 'JORDAN');

  console.log('\n--- 6. Travail en cours au nom actuel : correction bloquée ---');
  const P = Core.parisParts(new Date());
  const REFS = {
    'tâche d\'organisation (liste)': ['org_tasks', 'r', { assignedTo: ['X', 'Kevin'], done: false }], 'tâche d\'organisation (texte)': ['org_tasks', 'r', { assignedTo: 'Kevin' }],
    'série récurrente dont l\'origine est terminée': ['org_tasks', 'r', { assignedTo: ['Kevin'], done: true, recurrence: 'weekly' }],
    'modèle d\'organisation': ['org_templates', 'r', { tasks: [{ assignedTo: null }, { assignedTo: ['Kevin'] }] }],
    'mission affectée': ['missions', 'r', { assignedTo: 'Kevin', done: false }], 'mission prise': ['missions', 'r', { assignedTo: null, takenBy: 'Kevin' }],
    'intervention partagée': ['interventions', 'r', { assignedTo: ['Kevin', 'X'], status: 'en_cours' }], 'intervention (texte)': ['interventions', 'r', { assignedTo: 'Kevin', status: 'ouverte' }],
    'intervention PMP': ['pmp_interventions', 'r', { technician: 'Kevin', status: 'planifiee' }], 'plan PMP': ['pmp_plans', 'r', { technician: 'Kevin' }], 'équipement PMP': ['pmp_equipments', 'r', { technician: 'Kevin' }],
    'transfert d\'intervention': ['int_transfers', 'r', { fromTech: 'X', toTech: 'Kevin', status: 'pending' }], 'transfert de tâche': ['transfers', 'r', { fromUser: 'Kevin', toUser: 'X', status: 'pending' }],
    'créneau affecté': ['config', 'assignments', { lundi_matin: 'Kevin', lundi_soir: 'X' }], 'tâche de Checklist': ['tasks', 'lundi_matin', { items: [{ id: 'a' }, { id: 'b', assignedTo: 'Kevin' }] }],
    'créneau pris aujourd\'hui': ['daily_claims', P.dateStr, { matin: { name: 'Kevin' } }], 'créneau de la semaine sans identifiant': ['week_slots', P.weekKey, { days: { lundi: [{ id: 'i', userId: null, userName: 'Kevin' }] } }],
  };
  for (const [label, [c, id, data]] of Object.entries(REFS)) {
    await reset({ k: 'Kevin' }); await db.collection(c).doc(id).set(data);
    const r = await fix('k', 'Kevin', 'Kévin'), forced = await fix('k', 'Kevin', 'Kévin', { confirmRefs: 1 }), after = (await db.collection(c).doc(id).get()).data();
    ok('6.1 ' + label + ' : bloqué, même en forçant la confirmation ; donnée intacte', r.code === 'failed-precondition' && r.d.kind === 'blocked' && r.d.total === 1 && forced.d && forced.d.kind === 'blocked' && await nameOf('k') === 'Kevin' && JSON.stringify(after) === JSON.stringify(data), { r, forced });
  }
  await reset({ k: 'Kevin' });
  const OLD = [['org_tasks', { assignedTo: ['Kevin'], done: true }], ['org_tasks', { assignedTo: ['Kevin'], archivedFromActive: true }], ['missions', { assignedTo: 'Kevin', done: true }], ['missions', { assignedTo: 'Kevin', inTrash: true }], ['interventions', { assignedTo: ['Kevin'], status: 'terminee' }], ['pmp_interventions', { technician: 'Kevin', status: 'annulee' }], ['int_transfers', { toTech: 'Kevin', status: 'accepted' }]];
  for (const [c, d] of OLD) await db.collection(c).add(d);
  await db.collection('daily_claims').doc('2020-01-01').set({ matin: { name: 'Kevin' } });
  await db.collection('week_slots').doc(P.weekKey).set({ days: { lundi: [{ id: 'i', userId: 'k', userName: 'Kevin' }] } });
  const r62 = await fix('k', 'Kevin', 'Kévin');
  ok('6.2 Historique, corbeille et créneaux par identifiant : ne bloquent pas', r62.ok === true && await nameOf('k') === 'Kévin', r62);

  console.log('\n--- 7. Confirmations ---');
  await reset({ n1: 'Nouveau', n2: 'Nouveau' });
  await db.collection('missions').doc('m').set({ assignedTo: 'Nouveau', done: false });
  const r71 = await fix('n1', 'Nouveau', 'Paul');
  ok('7.1 Deux fiches « Nouveau » avec une mission : confirmation demandée, rien de modifié', r71.code === 'failed-precondition' && r71.d.kind === 'confirm' && r71.d.total === 1 && /autre fiche/.test(r71.msg) && await nameOf('n1') === 'Nouveau', r71);
  await db.collection('missions').doc('m2').set({ assignedTo: 'Nouveau', done: false });
  const r72 = await fix('n1', 'Nouveau', 'Paul', { confirmRefs: 1 });
  ok('7.2 Le nombre a changé depuis l\'annonce : nouvelle confirmation exigée', r72.d && r72.d.total === 2 && await nameOf('n1') === 'Nouveau', r72);
  ok('7.3 Confirmation exacte : corrigé, missions laissées à l\'autre fiche', (await fix('n1', 'Nouveau', 'Paul', { confirmRefs: 2 })).ok === true && (await db.collection('missions').doc('m').get()).data().assignedTo === 'Nouveau' && await nameOf('n2') === 'Nouveau');
  ok('7.4 La fiche restante, seule à porter ce nom, est bloquée par ces missions', ((r) => r.d && r.d.kind === 'blocked')(await fix('n2', 'Nouveau', 'Luc', { confirmRefs: 2 })));
  await db.collection('org_tasks').doc('o').set({ assignedTo: ['Ancien Salarié'], done: false });
  const r75 = await call('createUser', { name: 'Ancien Salarié' }), r76 = await call('createUser', { name: 'Ancien Salarié', confirmRefs: 1 });
  ok('7.5 Création au nom d\'une personne supprimée ayant encore une tâche : confirmation demandée, puis acceptée', r75.d && r75.d.kind === 'confirm' && /y aura accès/.test(r75.msg) && r76.ok === true, { r75, r76 });
  await db.collection('org_tasks').doc('o2').set({ assignedTo: ['Autre Ancien'], done: false });
  const r76b = await Promise.all([true, '1', 0, 2, null, [1]].map(v => call('createUser', { name: 'Autre Ancien', confirmRefs: v })));
  ok('7.6 Confirmation inexacte ou d\'un autre type : jamais acceptée', r76b.every(r => r.d && r.d.kind === 'confirm'), r76b);

  console.log('\n--- 8. Tâche affectée PENDANT la correction ---');
  // Règle : jamais un nom corrigé avec du travail resté à l'ancien nom SANS que
  // l'Administrateur en soit averti.
  const KINDS = [['org_tasks', { assignedTo: ['Kevin'], done: false }], ['missions', { assignedTo: 'Kevin', done: false }], ['interventions', { assignedTo: ['X', 'Kevin'], status: 'ouverte' }], ['pmp_interventions', { technician: 'Kevin', status: 'planifiee' }]];
  const seen = { bloquee: 0, avertie: 0 }, wrong = [];
  const judge = async (r, label) => {
    const n = await nameOf('k');
    if (r.ok && n === 'Kévin' && r.r.warning && /ancien nom « Kevin »/.test(r.r.warning)) seen.avertie++;
    else if (!r.ok && r.d && r.d.kind === 'blocked' && n === 'Kevin') seen.bloquee++;
    else wrong.push({ label, r, n });
  };
  I.timing.lateMs = 700;
  for (let i = 0; i < ROUNDS * 4; i++) {
    await reset({ k: 'Kevin' });
    const [c, d] = KINDS[i % KINDS.length];
    const [r] = await Promise.all([fix('k', 'Kevin', 'Kévin'), wait(i * 25).then(() => db.collection(c).add(d))]);
    await judge(r, c + ' +' + i * 25 + ' ms');
  }
  ok('8.1 Affectation à des instants variés (' + ROUNDS * 4 + ' courses) : toujours bloquée ou signalée', wrong.length === 0, wrong[0]);
  // Instant le plus défavorable : entre la lecture des tâches et l'enregistrement du nom.
  const TX = admin.firestore.Transaction.prototype, get = TX.get; wrong.length = 0;
  for (const [c, d] of KINDS) {
    await reset({ k: 'Kevin' }); let write = null;
    TX.get = async function (q) { const s = await get.call(this, q); if (!write && s.query && q._queryOptions && q._queryOptions.collectionId === c) { write = db.collection(c).add(d); await wait(400); } return s; };
    const r = await fix('k', 'Kevin', 'Kévin'); TX.get = get; await write;
    if (!write) wrong.push({ c, erreur: 'écriture jamais lancée' }); else await judge(r, c);
  }
  ok('8.2 Affectation entre la lecture des tâches et l\'enregistrement du nom (4 collections) : bloquée ou signalée', wrong.length === 0, wrong[0]);
  log('     (bloquées : ' + seen.bloquee + ', signalées : ' + seen.avertie + ')');
  await reset({ k: 'Kevin' });
  const late = fix('k', 'Kevin', 'Kévin'); while (await nameOf('k') === 'Kevin') await wait(20);
  await db.collection('missions').add({ assignedTo: 'Kevin', done: false }); const r83 = await late;
  ok('8.3 Écran gardant l\'ancien nom juste après la correction : signalé avec le nombre et le nouveau nom, tâche non modifiée', r83.ok && /1 missions/.test(r83.r.warning) && /« Kévin »/.test(r83.r.warning) && (await db.collection('missions').get()).docs[0].data().assignedTo === 'Kevin', r83);
  await reset({ k: 'Kevin' });
  ok('8.4 Aucune affectation : aucun avertissement', ((r) => r.ok && r.r.warning === null)(await fix('k', 'Kevin', 'Kévin')));
  await reset({ k: 'Kevin' });
  const col = db.collection, p85 = fix('k', 'Kevin', 'Kévin'); while (await nameOf('k') === 'Kevin') await wait(20);
  db.collection = function (c) { if (c === 'pmp_plans') throw new Error('panne simulée'); return col.call(db, c); };
  const r85 = await p85; db.collection = col;
  ok('8.5 Seconde vérification en panne : nom corrigé ET avertissement, jamais « échec »', r85.ok && /a échoué/.test(r85.r.warning) && await nameOf('k') === 'Kévin', r85);

  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
