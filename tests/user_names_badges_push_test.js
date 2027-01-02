// Tests — badges et appareils push quand l'Administrateur corrige un nom
// (functions/user-names.js). VRAIES fonctions (correction ET envois push, seule
// la messagerie Google est simulée), VRAIES règles, émulateur Firestore, données
// FICTIVES.
//
//   npx firebase emulators:exec --only firestore --project demo-maintix-push \
//     "node tests/user_names_badges_push_test.js"
//
// Règle de fond : ne rien perdre, ne jamais mélanger deux personnes, ne jamais
// envoyer une notification push à la mauvaise.
'use strict';
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const { isDeepStrictEqual: same } = require('util');
const FUNCTIONS_DIR = path.resolve(process.env.FUNCTIONS_DIR || path.join(__dirname, '..', 'functions'));
const PROJECT = process.env.TEST_PROJECT || 'demo-maintix-push';
const RULES = fs.readFileSync(process.env.RULES_FILE || path.join(__dirname, '..', 'firestore.rules'), 'utf8');
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 700) : '')); } else { oks++; console.log('ok   ' + label); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
setTimeout(() => { console.error('TIMEOUT GLOBAL (180s)'); process.exit(1); }, 180000);

(async () => {
  const { initializeTestEnvironment } = process.env.CHILD ? {} : require('@firebase/rules-unit-testing');
  process.chdir(FUNCTIONS_DIR);
  Object.assign(process.env, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8090', GCLOUD_PROJECT: PROJECT });
  delete process.env.FIREBASE_CONFIG;
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  // Messagerie simulée : retient les jetons visés ; « exp… » = jeton expiré.
  let sent = [];
  const messaging = { sendEachForMulticast: async m => { sent.push(...m.tokens); return { successCount: m.tokens.length, responses: m.tokens.map(t => /^exp/.test(t) ? { success: false, error: { code: 'messaging/registration-token-not-registered' } } : { success: true }) }; } };
  Object.defineProperty(admin, 'messaging', { value: () => messaging });
  const fns = require(path.join(FUNCTIONS_DIR, 'index.js'));
  const { _internals: I } = require(path.join(FUNCTIONS_DIR, 'user-names.js'));
  const db = admin.firestore(), log = console.log, TX = admin.firestore.Transaction.prototype, T = admin.firestore.Timestamp;
  console.log = (...a) => { if (!/appCheckMonitor/.test(String(a[0]))) log(...a); };
  console.warn = () => {};
  const DEF = { lateMs: 0, budgetMs: 30000, pageSize: 400 };
  Object.assign(I.timing, DEF);
  const ADMIN = { uid: 'admin-uid', token: { firebase: { sign_in_provider: 'password' }, email: 'chef@maintix.local', mxAdmin: true } };
  const call = async (fn, data, auth) => { try { return { ok: true, r: await fns[fn].run({ data, auth: auth === undefined ? ADMIN : auth }) }; } catch (e) { return { code: e.code || 'ERREUR', msg: e.message, d: e.details }; } };
  const fix = (userId, expectedName, name, more, auth) => call('correctUserName', Object.assign({ userId, expectedName, name, reason: 'fiche mal renseignée' }, more), auth);

  // Processus enfant (section 5) : transfert lent, destiné à être tué.
  if (process.env.CHILD) {
    I.timing.pageSize = 20;
    const run = db.runTransaction; db.runTransaction = async function (...a) { await wait(120); return run.apply(db, a); };
    await fix('k', 'Kevin', 'Kévin'); process.exit(0);
  }

  const POINTS = ['rewards_users', 'rewards_history', 'games_scores', 'games_achievements'];
  const col = c => db.collection(c);
  const reset = async users => {
    for (const c of ['users', 'users_private', 'logs', 'notifications', 'server_locks', 'missions', 'user_badges', 'badges', 'fcmTokens'].concat(POINTS)) {
      const s = await col(c).get(); for (let i = 0; i < s.docs.length; i += 400) { const b = db.batch(); s.docs.slice(i, i + 400).forEach(d => b.delete(d.ref)); await b.commit(); }
    }
    for (const [id, name] of Object.entries(users)) await col('users').doc(id).set({ name, role: 'technicien' });
  };
  const badge = (id, badgeId, userName, more) => col('user_badges').doc(id).set(Object.assign({ badgeId, userName, badgeName: 'Badge ' + badgeId, assignedBy: 'Kevin', assignedAt: T.fromMillis(1.6e12) }, more));
  const token = (id, userName, userId) => col('fcmTokens').doc(id).set(Object.assign({ token: id, userName, platform: 'android', ts: T.now() }, userId ? { userId } : {}));
  const manyBadges = async (n, userName) => { for (let i = 0; i < n; i += 400) { const b = db.batch(); for (let j = i; j < Math.min(n, i + 400); j++) b.set(col('user_badges').doc('u' + String(j).padStart(4, '0')), { badgeId: 'b' + j, userName, badgeName: 'B' + j, assignedBy: 'Chef', assignedAt: T.fromMillis(1.6e12 + j) }); await b.commit(); } };
  const dump = async c => { const o = {}; (await col(c).get()).docs.forEach(d => { o[d.id] = d.data(); }); return o; };
  const at = async (c, name) => (await col(c).where('userName', '==', name).get()).docs.map(d => d.id).sort();
  const nameOf = async id => (await col('users').doc(id).get()).data().name;
  const st = r => (r.ok && r.r.notifications) || {};
  const moved = r => (r.ok && r.r.badges ? [r.r.devices.moved, r.r.badges.moved] : null);
  // Envoi RÉEL d'une mission (functions/index.js) : jetons visés.
  const pushTo = async assignedTo => { sent = []; await fns.onNewMission.run({ data: { data: () => ({ text: 'Fuite', assignedTo, createdBy: 'Chef' }) } }); return sent.slice().sort(); };
  const onlyField = (before, after, from, to) => same(Object.keys(before).sort(), Object.keys(after).sort()) && Object.keys(before).every(id => same(Object.assign({}, before[id], before[id].userName === from ? { userName: to } : {}), after[id]));

  log('\n--- 1. Badges, points et historiques ---');
  await reset({ k: 'Kevin', j: 'Jordan' });
  await badge('a', 'elec', 'Kevin'); await badge('b', 'plomb', 'Kevin', { champInconnu: [1] }); await badge('c', 'formateur', 'Kevin'); await badge('d', 'elec', 'Jordan');
  await col('rewards_users').doc('k').set({ points: 1234, xp: 77, lastActivity: T.fromMillis(1.7e12) }); await col('rewards_users').doc('j').set({ points: 5 });
  for (let i = 0; i < 900; i += 300) { const b = db.batch(); for (let j = i; j < i + 300; j++) b.set(col('rewards_history').doc('h' + j), { userId: j % 9 ? 'k' : 'j', userName: j % 9 ? 'Kevin' : 'Jordan', event: 'task_done', points: 1, ts: T.fromMillis(1.6e12 + j) }); await b.commit(); }
  await col('games_scores').doc('s').set({ userId: 'k', userName: 'Kevin', gameId: 'quiz', score: 10 }); await col('games_achievements').doc('g').set({ userId: 'k', userName: 'Kevin', achievementId: 'x' });
  const b1 = await dump('user_badges'), p1 = await Promise.all(POINTS.map(dump)), r1 = await fix('k', 'Kevin', 'Kévin'), a1 = await dump('user_badges');
  ok('1.1 Plusieurs badges : tous suivent, dates, auteur et identifiants intacts ; ceux d\'un collègue ne bougent pas', same(moved(r1), [0, 3]) && onlyField(b1, a1, 'Kevin', 'Kévin') && st(r1).complete === true && r1.r.warning === null, r1);
  ok('1.2 Points, XP, 900 lignes d\'historique, scores et succès : strictement inchangés (rattachés à la fiche)', same(p1, await Promise.all(POINTS.map(dump))));
  ok('1.3 « Attribué par Kevin » : trace historique conservée', a1.a.assignedBy === 'Kevin');
  await reset({ k: 'Kevin' });
  const r14 = await fix('k', 'Kevin', 'Kévin');
  ok('1.4 Aucun badge, aucun appareil : réussite simple, aucun avertissement', same(moved(r14), [0, 0]) && st(r14).complete === true && r14.r.warning === null, r14);

  log('\n--- 2. Appareils push : qui reçoit quoi (envois réels) ---');
  await reset({ k: 'Kevin', j: 'Jordan' });
  await token('tel', 'Kevin', 'k'); await token('tablette', 'Kevin', 'k'); await token('ancienPC', 'Kevin'); await token('expire', 'Kevin'); await token('deJordan', 'Jordan', 'j'); await token('chef', 'admin');
  const b2 = await dump('fcmTokens');
  ok('2.1 Avant : les quatre appareils de Kevin, et eux seuls', same(await pushTo('Kevin'), ['ancienPC', 'expire', 'tablette', 'tel']));
  await token('expire', 'Kevin');
  const r2 = await fix('k', 'Kevin', 'Kévin'), a2 = await dump('fcmTokens');
  ok('2.2 Quatre appareils (nouvelle et ancienne version, jeton expiré) suivent, aucun supprimé ni doublé ; les autres ne bougent pas', same(moved(r2), [4, 0]) && r2.r.warning === null && same(Object.keys(b2).sort(), Object.keys(a2).sort()) && a2.deJordan.userName === 'Jordan' && a2.chef.userName === 'admin' && a2.tel.userId === 'k', { r2, a2 });
  ok('2.3 Après : le nouveau nom reçoit sur les quatre appareils, l\'ancien sur aucun', same(await pushTo('Kévin'), ['ancienPC', 'expire', 'tablette', 'tel']) && same(await pushTo('Kevin'), []));
  ok('2.4 Jeton expiré : supprimé par l\'envoi, comme avant ; les autres restent', !(await dump('fcmTokens')).expire && same(await at('fcmTokens', 'Kévin'), ['ancienPC', 'tablette', 'tel']));
  ok('2.5 Collègue : reçoit toujours ses notifications, et lui seul', same(await pushTo('Jordan'), ['deJordan']));
  ok('2.6 Mission pour tous : chaque appareil une fois', same(await pushTo('all'), ['ancienPC', 'chef', 'deJordan', 'tablette', 'tel']));

  log('\n--- 3. Propriétaire incertain ---');
  await reset({ a: 'Martin', b: 'Martin' });
  await token('telA', 'Martin', 'a'); await token('telB', 'Martin', 'b'); await token('inconnu', 'Martin'); await badge('x', 'elec', 'Martin');
  const r31 = await fix('a', 'Martin', 'Alice');
  ok('3.1 Deux fiches au même nom : seul l\'appareil PROUVÉ d\'Alice la suit ; badge et appareil inconnu laissés et signalés', same(moved(r31), [1, 0]) && st(r31).status === 'refused' && st(r31).complete === false && /1 appareil\(s\) push, 1 badge\(s\)/.test(r31.r.warning) && /plusieurs fiches/.test(r31.r.warning) && same(await at('fcmTokens', 'Martin'), ['inconnu', 'telB']), r31);
  ok('3.2 Alice ne reçoit plus les notifications de Martin, ni Martin celles d\'Alice', same(await pushTo('Alice'), ['telA']) && !(await pushTo('Martin')).includes('telA'));
  await reset({ a: 'Martin', b: 'MARTIN ' }); await token('t', 'Martin'); await badge('x', 'elec', 'Martin');
  const r33 = await fix('a', 'Martin', 'Alice');
  ok('3.3 Noms similaires (majuscules, espace) : badges et appareils non transférés, signalés', same(moved(r33), [0, 0]) && st(r33).complete === false && same(await at('user_badges', 'Martin'), ['x']), r33);
  await reset({ a: 'Martin', b: 'Martine' }); await token('t1', 'Martin'); await token('t2', 'Martine'); await badge('x', 'elec', 'Martin'); await badge('y', 'elec', 'Martine');
  ok('3.4 « Martin » et « Martine » : personnes distinctes, seules les données de Martin suivent', same(moved(await fix('a', 'Martin', 'Alice')), [1, 1]) && same(await at('fcmTokens', 'Martine'), ['t2']) && same(await at('user_badges', 'Martine'), ['y']));
  await reset({ a: 'Nouveau' }); await token('prouve', 'Nouveau', 'a'); await token('inconnu', 'Nouveau'); await badge('x', 'elec', 'Nouveau');
  const r35 = await fix('a', 'Nouveau', 'Alice');
  ok('3.5 Nom provisoire : seul l\'appareil prouvé suit', same(moved(r35), [1, 0]) && same(await at('fcmTokens', 'Alice'), ['prouve']), r35);
  await reset({ k: 'Kevin' }); await token('autre', 'Kevin', 'ancienneFiche');
  const r36 = await fix('k', 'Kevin', 'Kévin');
  ok('3.6 Appareil portant l\'identifiant d\'une AUTRE fiche : jamais transféré, même si le nom correspond', same(moved(r36), [0, 0]) && same(await pushTo('Kévin'), []), r36);
  await reset({}); await badge('vieux', 'elec', 'Kevin'); await token('vieuxTel', 'Kevin'); await token('reinscrit', 'Kevin'); await wait(30);
  await col('users').doc('k').set({ name: 'Kevin', role: 'technicien' }); await wait(30); await badge('neuf', 'plomb', 'Kevin'); await token('reinscrit', 'Kevin');
  const r37 = await fix('k', 'Kevin', 'Kévin');
  ok('3.7 Données plus anciennes que la fiche (précédent porteur) laissées ; appareil réinscrit depuis : suit', same(moved(r37), [1, 1]) && same(await at('user_badges', 'Kevin'), ['vieux']) && same(await at('fcmTokens', 'Kevin'), ['vieuxTel']) && /précédent porteur/.test(r37.r.warning), r37);

  log('\n--- 4. Nom déjà utilisé, badge déjà présent ---');
  await reset({ k: 'Kevin', j: 'Jordan' }); await token('t', 'Kevin', 'k');
  const r41 = await fix('k', 'Kevin', 'JORDAN');
  ok('4.1 Nom d\'un collègue : correction refusée, rien ne bouge', r41.code === 'already-exists' && same(await at('fcmTokens', 'Kevin'), ['t']), r41);
  await reset({ p: 'Provisoire P' }); await badge('ex', 'elec', 'Kevin'); await token('exTel', 'Kevin'); await token('exTel2', 'Kevin', 'partie');
  const r42 = [await fix('p', 'Provisoire P', 'Kevin'), await call('createUser', { name: 'Kevin' })];
  ok('4.2 Prendre un nom qui a encore des badges : confirmation exigée (correction et création)', r42.every(r => r.d && r.d.kind === 'confirm' && r.d.total === 1 && /1 badges/.test(r.msg)) && (await dump('fcmTokens')).exTel.userName === 'Kevin', r42);
  const r43 = await fix('p', 'Provisoire P', 'Kevin', { confirmRefs: 1 }), d43 = await dump('fcmTokens');
  ok('4.3 Appareils d\'un précédent porteur : détachés, PAS supprimés ; ils ne reçoivent pas les notifications du nouveau', r43.ok && same(await pushTo('Kevin'), []) && d43.exTel.userName === '' && d43.exTel2.userName === '' && d43.exTel.platform === 'android' && (await col('logs').get()).docs.some(d => /2 appareil\(s\) push d'un précédent porteur/.test(d.data().taskText)), { r43, d43 });
  ok('4.4 Ils restent joignables pour une mission destinée à tous', same(await pushTo('all'), ['exTel', 'exTel2']));
  await badge('sien', 'elec', 'Kevin');
  ok('4.5 Mélange confirmé auparavant, puis nouvelle correction : aucun badge déplacé', same(moved(await fix('p', 'Kevin', 'Paul')), [0, 0]) && same(await at('user_badges', 'Kevin'), ['ex', 'sien']));
  await reset({}); await token('exTel', 'Kevin');
  const r46 = await call('createUser', { name: 'Kevin' });
  ok('4.6 Création au nom d\'une personne partie : son appareil est détaché', r46.ok && same(await pushTo('Kevin'), []) && !!(await dump('fcmTokens')).exTel, r46);
  await reset({ k: 'Kevin' }); await badge('a', 'elec', 'Kevin'); await badge('b', 'plomb', 'Kevin'); I.timing.lateMs = 500;
  const p47 = fix('k', 'Kevin', 'Kévin'); while (await nameOf('k') === 'Kevin') await wait(5); await badge('resp', 'neuf', 'Kévin'); await wait(150); await badge('retard', 'neuf', 'Kevin');
  const r47 = await p47; I.timing.lateMs = 0;
  ok('4.7 Même badge attribué aux deux noms pendant la correction : jamais deux fois, le second laissé et signalé', (await at('user_badges', 'Kévin')).length === 3 && same(await at('user_badges', 'Kevin'), ['retard']) && st(r47).complete === false && /badge déjà présent/.test(r47.r.warning), r47);

  log('\n--- 5. Volumes, interruption, reprise ---');
  await reset({ k: 'Kevin' }); await manyBadges(950, 'Kevin'); for (let i = 0; i < 25; i++) await token('t' + i, 'Kevin');
  const b5 = await dump('user_badges'), r51 = await fix('k', 'Kevin', 'Kévin');
  ok('5.1 950 badges et 25 appareils, en plusieurs lots : tout suit, aucun doublon', same(moved(r51), [25, 950]) && st(r51).complete && onlyField(b5, await dump('user_badges'), 'Kevin', 'Kévin'), r51);
  const upd = TX.update; let pages = 0;
  const breakAfter = n => { pages = n; let seen = null; TX.update = function (ref, ...a) { if (/^(user_badges|fcmTokens)\//.test(ref.path) && this !== seen) { seen = this; if (pages-- <= 0) throw new Error('panne simulée'); } return upd.call(this, ref, ...a); }; };
  await reset({ k: 'Kevin' }); await manyBadges(30, 'Kevin'); for (let i = 0; i < 5; i++) await token('t' + i, 'Kevin'); const b52 = await dump('user_badges');
  I.timing.pageSize = 10; breakAfter(2); const r52 = await fix('k', 'Kevin', 'Kévin');
  ok('5.2 Panne en plein transfert : annoncé INCOMPLET, nombres exacts, ancien nom réservé', st(r52).status === 'pending' && st(r52).complete === false && same(moved(r52), [5, 10]) && r52.r.badges.left === 20 && /n'est PAS terminé/.test(r52.r.warning) && ((r) => r.d && r.d.kind === 'transfer')(await call('createUser', { name: 'Kevin', confirmRefs: 20 })), r52);
  TX.update = upd; const r53 = await fix('k', 'Kevin', 'Kévin');
  ok('5.3 Reprise : terminé, totaux exacts, aucun doublon', st(r53).complete && same(moved(r53), [5, 30]) && onlyField(b52, await dump('user_badges'), 'Kevin', 'Kévin'), r53);
  ok('5.4 Nouvelle demande identique : rien de plus (idempotence)', same(moved(await fix('k', 'Kevin', 'Kévin')), [5, 30]));
  await reset({ k: 'Kevin' }); await manyBadges(200, 'Kevin'); for (let i = 0; i < 30; i++) await token('t' + String(i).padStart(2, '0'), 'Kevin');
  const child = spawn(process.execPath, [__filename], { env: Object.assign({}, process.env, { CHILD: '1', FUNCTIONS_DIR, TEST_PROJECT: PROJECT }), stdio: 'ignore' }), gone = new Promise(r => child.on('exit', r));
  const state = async () => (await col('server_locks').doc('name_k').get()).data() || {};
  for (let i = 0; i < 600 && !((await state()).badges >= 40); i++) await wait(20);
  child.kill('SIGKILL'); await gone; await wait(300); const s5 = await state();
  ok('5.5 Serveur tué en plein transfert : compteurs égaux à ce qui est réellement transféré (' + s5.badges + ' / 200)', s5.status === 'pending' && s5.badges < 200 && (await at('user_badges', 'Kévin')).length === s5.badges && (await at('fcmTokens', 'Kévin')).length === s5.devices, s5);
  I.timing.pageSize = 400; const r56 = await fix('k', 'Kevin', 'Kévin');
  ok('5.6 Reprise par un autre processus : 30 appareils, 200 badges', st(r56).complete && same(moved(r56), [30, 200]), r56);

  log('\n--- 6. Actions simultanées ---');
  let bad = []; I.timing.pageSize = 10;
  for (let i = 0; i < 4; i++) {
    await reset({ k: 'Kevin', j: 'Jordan' });
    for (let n = 0; n < 12; n++) { await token('k' + n, 'Kevin'); await token('j' + n, 'Jordan'); await badge('k' + n, 'b' + n, 'Kevin'); await badge('j' + n, 'b' + n, 'Jordan'); }
    const [x, y] = await Promise.all([fix('k', 'Kevin', 'Kévin'), i % 2 ? fix('j', 'Jordan', 'Jordan B.') : wait(i * 40).then(() => fix('j', 'Jordan', 'Kevin'))]), jn = await nameOf('j');
    const docs = Object.entries(Object.assign({}, await dump('fcmTokens'))).concat(Object.entries(await dump('user_badges')));
    if (!x.ok || !docs.every(([id, d]) => d.userName === (id[0] === 'k' ? 'Kévin' : jn))) bad.push({ x, y, jn });
  }
  ok('6.1 Deux corrections simultanées, dont une reprenant le nom libéré (4 courses) : aucun mélange', !bad.length, bad[0]);
  I.timing.pageSize = 400; bad = [];
  for (let i = 0; i < 6; i++) {
    await reset({ k: 'Kevin', j: 'Jordan' }); await token('partage', 'Kevin', 'k'); await token('parti', 'Kevin', 'k'); I.timing.lateMs = 200;
    // Pendant la correction : Jordan se connecte sur la tablette partagée, et un autre appareil se déconnecte.
    await Promise.all([fix('k', 'Kevin', 'Kévin'), wait(i * 40).then(() => Promise.all([token('partage', 'Jordan', 'j'), col('fcmTokens').doc('parti').delete()]))]);
    const d = await dump('fcmTokens'); if (d.partage.userName !== 'Jordan' || d.partage.userId !== 'j' || d.parti) bad.push(d);
  }
  I.timing.lateMs = 0;
  ok('6.2 Tablette passée à un collègue pendant la correction (6 courses) : elle reste au collègue ; appareil déconnecté jamais recréé', !bad.length, bad[0]);

  // Appareil et badge qui arrivent à l'ancien nom PENDANT le dernier passage,
  // après le contrôle des appareils : un nouveau tour complet est nécessaire.
  await reset({ k: 'Kevin' }); I.timing.lateMs = 400; const commit = TX.commit; let armed = false, added = false;
  const p63 = fix('k', 'Kevin', 'Kévin'); while (await nameOf('k') === 'Kevin') await wait(5); await wait(150); await badge('zz', 'tardif', 'Kevin');
  TX.update = function (ref, ...a) { if (ref.path === 'user_badges/zz') armed = true; return upd.call(this, ref, ...a); };
  TX.commit = async function () { const r = await commit.apply(this, arguments); if (armed && !added) { added = true; await token('aa', 'Kevin'); await badge('aa', 'autre', 'Kevin'); } return r; };
  const r63 = await p63; TX.update = upd; TX.commit = commit; I.timing.lateMs = 0;
  ok('6.3 Arrivée pendant le dernier passage : refait un tour complet, rien d\'oublié', added && st(r63).complete === true && same(moved(r63), [1, 2]), r63);

  log('\n--- 7. Droits ---');
  const now = Math.floor(Date.now() / 1000);
  await reset({ k: 'Kevin', r: 'Rita', j: 'Jordan' }); await token('telK', 'Kevin', 'k'); await badge('bk', 'elec', 'Kevin');
  await col('users').doc('r').update({ role: 'responsable', rank: 'responsable' });
  for (const id of ['k', 'r', 'j']) await col('users_private').doc(id).set({ devices: { ['pinuser_' + id]: 1 } });
  const tok = (id, role) => ({ firebase: { sign_in_provider: 'custom' }, role, userId: id, auth_time: now });
  for (const [label, auth] of [['sans session', null], ['technicien', { uid: 'pinuser_k', token: tok('k', 'technicien') }], ['responsable', { uid: 'pinuser_r', token: tok('r', 'responsable') }]]) ok('7.1 Transfert demandé par : ' + label + ' → refusé', (await fix('k', 'Kevin', 'Kévin', {}, auth)).code === 'permission-denied' && same(await at('user_badges', 'Kevin'), ['bk']));
  const env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: RULES, host: '127.0.0.1', port: 8090 } });
  const firebase = require(require.resolve('firebase/compat/app', { paths: [path.dirname(require.resolve('@firebase/rules-unit-testing'))] })).default, FV = firebase.firestore.FieldValue;
  const as = (id, role) => env.authenticatedContext('pinuser_' + id, tok(id, role)).firestore();
  const K = as('k', 'technicien'), J = as('j', 'technicien'), R = as('r', 'responsable'), A = env.authenticatedContext('admin-uid', ADMIN.token).firestore(), X = env.unauthenticatedContext().firestore(), anon = env.authenticatedContext('anon', { firebase: { sign_in_provider: 'anonymous' } }).firestore();
  const can = async p => { try { await p; return true; } catch (e) { if (/permission/i.test(e.code + e.message)) return false; throw e; } };
  const reg = (c, id, userName, more) => can(c.doc('fcmTokens/' + id).set(Object.assign({ token: id, userName, platform: 'ios', ts: FV.serverTimestamp() }, more)));
  ok('7.2 S\'inscrire sous SON nom : accepté (ancienne version sans identifiant, nouvelle version avec)', await reg(K, 'n1', 'Kevin') && await reg(K, 'n2', 'Kevin', { userId: 'k' }) && await reg(R, 'n3', 'Rita', { userId: 'r' }));
  ok('7.3 S\'inscrire sous le nom d\'un collègue pour recevoir ses notifications : refusé (technicien, responsable, anonyme, sans session)', !(await reg(J, 'v1', 'Kevin')) && !(await reg(R, 'v2', 'Kevin')) && !(await reg(anon, 'v3', 'Kevin')) && !(await reg(X, 'v4', 'Kevin')) && !(await reg(J, 'v5', 'admin')));
  ok('7.4 Identifiant d\'un collègue, champ inconnu, jeton différent du document, date inventée, nom vide : refusés', !(await reg(J, 'v6', 'Jordan', { userId: 'k' })) && !(await reg(J, 'v7', 'Jordan', { x: 1 })) && !(await reg(J, 'v8', 'Jordan', { token: 'telK' })) && !(await reg(J, 'v9', 'Jordan', { ts: new Date(0) })) && !(await reg(J, 'v10', '')));
  ok('7.5 Détourner l\'appareil d\'un collègue (changer son nom) : refusé', !(await can(J.doc('fcmTokens/telK').update({ userName: 'Kevin B' }))) && !(await can(X.doc('fcmTokens/telK').update({ userName: 'Jordan' }))));
  ok('7.6 Administrateur : inscription de son poste acceptée', await reg(A, 'poste', 'admin'));
  ok('7.7 Appareil partagé : Jordan, connecté ensuite, reprend l\'inscription ; déconnexion acceptée', await reg(J, 'n1', 'Jordan', { userId: 'j' }) && await can(J.doc('fcmTokens/n1').delete()));
  ok('7.8 Badge : aucun navigateur ne change son titulaire', !(await can(R.doc('user_badges/bk').update({ userName: 'Rita' }))) && !(await can(A.doc('user_badges/bk').update({ userName: 'Rita' }))));
  await fix('k', 'Kevin', 'Kévin');
  ok('7.9 Ancienne version restée à l\'ancien nom après correction : réinscription refusée, l\'appareil GARDE le nouveau nom', !(await reg(K, 'telK', 'Kevin')) && (await dump('fcmTokens')).telK.userName === 'Kévin' && await reg(K, 'telK', 'Kévin', { userId: 'k' }));
  await col('users_private').doc('k').update({ devicesValidAfter: { pinuser_k: now + 60 } });
  ok('7.10 Appareil révoqué : ne peut plus s\'inscrire', !(await reg(K, 'telK', 'Kévin')));
  await env.cleanup();

  log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
