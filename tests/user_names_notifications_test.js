// Tests — transfert des notifications personnelles quand l'Administrateur
// corrige un nom (functions/user-names.js). VRAIES fonctions, VRAIES règles,
// émulateur Firestore, données FICTIVES.
//
//   npx firebase emulators:exec --only firestore --project demo-maintix-notifs \
//     "node tests/user_names_notifications_test.js"
//
// Règle de fond : au moindre doute sur le propriétaire, rien n'est transféré ;
// un transfert incomplet n'est jamais présenté comme terminé.
'use strict';
const path = require('path');
const fs = require('fs');
const { isDeepStrictEqual } = require('util');
const { spawn } = require('child_process');
const FUNCTIONS_DIR = path.resolve(process.env.FUNCTIONS_DIR || path.join(__dirname, '..', 'functions'));
const PROJECT = process.env.TEST_PROJECT || 'demo-maintix-notifs';
const RULES = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8');
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 700) : '')); } else { oks++; console.log('ok   ' + label); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
setTimeout(() => { console.error('TIMEOUT GLOBAL (180s)'); process.exit(1); }, 180000);

(async () => {
  const { initializeTestEnvironment } = process.env.CHILD ? {} : require('@firebase/rules-unit-testing');
  process.chdir(FUNCTIONS_DIR);
  Object.assign(process.env, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8090', GCLOUD_PROJECT: PROJECT });
  delete process.env.FIREBASE_CONFIG;
  const fns = require(path.join(FUNCTIONS_DIR, 'index.js'));
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  const { _internals: I } = require(path.join(FUNCTIONS_DIR, 'user-names.js'));
  const Alerts = require(path.join(FUNCTIONS_DIR, 'alerts-v2.js'));
  const db = admin.firestore(), log = console.log, TX = admin.firestore.Transaction.prototype;
  const T = admin.firestore.Timestamp;
  console.log = (...a) => { if (!/appCheckMonitor/.test(String(a[0]))) log(...a); };
  console.warn = () => {};
  const DEF = { lateMs: 0, budgetMs: 30000, pageSize: 400 };
  Object.assign(I.timing, DEF);
  const ADMIN = { uid: 'admin-uid', token: { firebase: { sign_in_provider: 'password' }, email: 'chef@maintix.local', mxAdmin: true } };
  const call = async (fn, data, auth) => { try { return { ok: true, r: await fns[fn].run({ data, auth: auth === undefined ? ADMIN : auth }) }; } catch (e) { return { code: e.code || 'ERREUR', msg: e.message, d: e.details }; } };
  const fix = (userId, expectedName, name, more, auth) => call('correctUserName', Object.assign({ userId, expectedName, name, reason: 'fiche mal renseignée' }, more), auth);

  // Processus enfant (section 8) : transfert réel, lent, destiné à être tué.
  if (process.env.CHILD) {
    I.timing.pageSize = 50;
    const run = db.runTransaction; db.runTransaction = async function (...a) { await wait(120); return run.apply(db, a); };
    await fix('k', 'Kevin', 'Kévin'); process.exit(0);
  }

  const col = c => db.collection(c);
  const reset = async users => {
    for (const c of ['users', 'users_private', 'logs', 'notifications', 'server_locks', 'missions', 'user_badges', 'fcmTokens']) {
      const s = await col(c).get(); for (let i = 0; i < s.docs.length; i += 400) { const b = db.batch(); s.docs.slice(i, i + 400).forEach(d => b.delete(d.ref)); await b.commit(); }
    }
    for (const [id, name] of Object.entries(users)) await col('users').doc(id).set({ name, role: 'technicien' });
  };
  const notif = (userId, more) => Object.assign({ type: 'alert', level: 'warning', title: 'Titre', description: 'Texte', icon: '🔧', author: 'Maintix', userId, data: { alertId: 'a1', lien: '/x' }, read: false, archived: false, createdAt: T.now() }, more);
  const add = (id, userId, more) => col('notifications').doc(id).set(notif(userId, more));
  const many = async (n, userId, prefix) => { for (let i = 0; i < n; i += 400) { const b = db.batch(); for (let j = i; j < Math.min(n, i + 400); j++) b.set(col('notifications').doc((prefix || 'v') + String(j).padStart(5, '0')), notif(userId, { title: 'N' + j, read: j % 3 === 0, archived: j % 7 === 0, createdAt: T.fromMillis(1.7e12 + j * 1000) })); await b.commit(); } };
  const all = async () => { const o = {}; (await col('notifications').get()).docs.forEach(d => { o[d.id] = d.data(); }); return o; };
  const size = async userId => (await col('notifications').where('userId', '==', userId).count().get()).data().count;
  const state = async id => (await col('server_locks').doc('name_' + id).get()).data();
  const nameOf = async id => (await col('users').doc(id).get()).data().name;
  const nt = r => (r.ok && r.r.notifications) || {};
  const same = (a, b) => isDeepStrictEqual(a, b); // valeurs ET types (dates comprises), ordre des champs indifférent
  // Tout est resté identique, sauf userId pour les documents attendus.
  const onlyMoved = (before, after, from, to) => { const bad = Object.keys(before).filter(id => !same(Object.assign({}, before[id], before[id].userId === from ? { userId: to } : {}), after[id])); if (bad.length) console.error('     différent :', bad[0], JSON.stringify(before[bad[0]]), JSON.stringify(after[bad[0]])); return !bad.length && same(Object.keys(before).sort(), Object.keys(after).sort()); };

  log('\n--- 1. Contenu préservé, destinataires respectés ---');
  await reset({ k: 'Kevin', j: 'Jordan' });
  await add('p_nonlue', 'Kevin'); await add('p_lue', 'Kevin', { read: true }); await add('p_archivee', 'Kevin', { read: true, archived: true });
  await add('p_riche', 'Kevin', { createdAt: T.fromMillis(1.6e12 + 123), data: { alertId: 'zz', actions: [{ id: 'ok', url: '/m?id=3' }], n: { a: null } }, champInconnu: ['x', 1], author: 'Jordan' });
  await add('int_urgent_7', 'Kevin', { type: 'intervention' }); await col('notifications').doc('minimale').set({ userId: 'Kevin' });
  await add('generale', 'all', { readBy: ['k', 'j'], archivedBy: ['j'] });
  await add('generale_kevin', 'all', { author: 'Kevin', title: 'Kevin', data: { userName: 'Kevin' } });
  await add('autre', 'Jordan', { author: 'Kevin', description: 'Pour Kevin ?' });
  for (const [id, v] of [['casse', 'kevin'], ['espace', 'Kevin '], ['long', 'Kevin B'], ['vide', ''], ['nul', null], ['liste', ['Kevin']], ['fiche', 'k']]) await add('x_' + id, v);
  await col('notifications').doc('sansDestinataire').set({ title: 'Kevin' });
  const b1 = await all(), r1 = await fix('k', 'Kevin', 'Kévin'), a1 = await all();
  ok('1.1 Six notifications personnelles transférées, résultat complet, aucun avertissement', nt(r1).status === 'done' && nt(r1).complete === true && nt(r1).moved === 6 && nt(r1).left === 0 && r1.r.warning === null, r1);
  ok('1.2 Lu / non lu / archivé conservés', a1.p_nonlue.read === false && a1.p_lue.read === true && a1.p_archivee.archived === true);
  ok('1.3 Dates, actions, liens, auteur, champs inconnus et identifiants : identiques ; seul userId change', onlyMoved(b1, a1, 'Kevin', 'Kévin'));
  ok('1.4 Notifications générales intactes (readBy / archivedBy compris), même si elles citent Kevin', same(b1.generale, a1.generale) && same(b1.generale_kevin, a1.generale_kevin));
  ok('1.5 Notifications d\'un autre, destinataire proche, vide ou mal formé : intactes', ['autre', 'x_casse', 'x_espace', 'x_long', 'x_vide', 'x_nul', 'x_liste', 'x_fiche', 'sansDestinataire'].every(id => same(b1[id], a1[id])));
  await reset({ k: 'Kevin' }); await add('generale', 'all');
  const r16 = await fix('k', 'Kevin', 'Kévin');
  ok('1.6 Aucune notification personnelle : réussite simple, rien de modifié', nt(r16).complete === true && nt(r16).moved === 0 && r16.r.warning === null && (await all()).generale.userId === 'all', r16);

  log('\n--- 2. Propriétaire incertain : rien n\'est transféré ---');
  const refused = async (label, users, prep, args, auth) => {
    await reset(users); await prep();
    const b = await all(), r = await fix(...args, {}, auth), a = await all();
    ok(label + ' : nom corrigé, aucun transfert, motif annoncé', r.ok && nt(r).status === 'refused' && nt(r).moved === 0 && nt(r).complete === false && /^Non transféré, resté au nom/.test(r.r.warning) && same(b, a) && await nameOf(args[0]) === args[2], r);
  };
  await refused('2.1 Nom porté par deux fiches', { a: 'Martin', b: 'Martin' }, () => many(3, 'Martin'), ['a', 'Martin', 'Alice']);
  await refused('2.2 Nom porté par deux fiches, à une majuscule près', { a: 'Martin', b: 'MARTIN ' }, () => many(3, 'Martin'), ['a', 'Martin', 'Alice']);
  await refused('2.3 Nom provisoire « Nouveau », même porté par une seule fiche', { a: 'Nouveau' }, () => many(3, 'Nouveau'), ['a', 'Nouveau', 'Alice']);
  await refused('2.4 Fiche nommée « all » : les notifications générales ne deviennent JAMAIS personnelles', { a: 'all' }, () => many(5, 'all'), ['a', 'all', 'Alice']);
  await refused('2.5 Nom égal à l\'identifiant de l\'Administrateur', { a: 'Chef' }, () => many(2, 'Chef'), ['a', 'Chef', 'Alice']);
  await reset({ b: 'Jordan' }); await many(4, 'Kevin', 'ancien'); await wait(30);
  await col('users').doc('k').set({ name: 'Kevin', role: 'technicien' }); await many(2, 'Kevin', 'recent');
  const r26 = await fix('k', 'Kevin', 'Kévin');
  ok('2.6 Notifications plus anciennes que la fiche (précédent porteur supprimé) : laissées et signalées, les récentes suivent', nt(r26).moved === 2 && nt(r26).left === 4 && nt(r26).complete === false && /précédent porteur/.test(r26.r.warning) && await size('Kévin') === 2, r26);
  await reset({ p: 'Provisoire P' }); await many(2, 'Kevin', 'ancien');
  const r27 = await fix('p', 'Provisoire P', 'Kevin'), r27c = await call('createUser', { name: 'Kevin' });
  ok('2.7 Prendre un nom qui a déjà des notifications (correction ou création) : confirmation exigée, rien de modifié', [r27, r27c].every(r => r.d && r.d.kind === 'confirm' && r.d.total === 2 && /2 notifications personnelles/.test(r.msg)) && await nameOf('p') === 'Provisoire P', { r27, r27c });
  await fix('p', 'Provisoire P', 'Kevin', { confirmRefs: 2 }); await many(3, 'Kevin', 'recent');
  const r28 = await fix('p', 'Kevin', 'Paul');
  ok('2.8 Nom pris dans ces conditions, puis corrigé : mélange possible, rien n\'est transféré', nt(r28).status === 'refused' && nt(r28).moved === 0 && await size('Kevin') === 5, r28);

  log('\n--- 3. Volumes ---');
  for (const n of [399, 400, 401, 1250]) {
    await reset({ k: 'Kevin', j: 'Jordan' }); await many(n, 'Kevin'); await add('generale', 'all'); await add('autre', 'Jordan');
    const b = await all(), t = Date.now(), r = await fix('k', 'Kevin', 'Kévin'), ms = Date.now() - t;
    ok('3.1 ' + n + ' notifications : toutes transférées, contenu identique, aucun doublon (' + ms + ' ms)', nt(r).complete === true && nt(r).moved === n && onlyMoved(b, await all(), 'Kevin', 'Kévin'), r);
  }
  await reset({}); await many(25, 'Kevin', 'm'); await wait(30); await col('users').doc('k').set({ name: 'Kevin' }); await many(25, 'Kevin', 'z'); I.timing.pageSize = 10;
  const r32 = await fix('k', 'Kevin', 'Kévin');
  ok('3.2 Plusieurs pages entières de notifications douteuses : la pagination continue au-delà', nt(r32).moved === 25 && nt(r32).left === 25 && nt(r32).status === 'done', r32);
  Object.assign(I.timing, DEF);

  log('\n--- 4. Échec Firestore, reprise, réservation du nom ---');
  const isNotif = ref => ref.path.startsWith('notifications/');
  const upd = TX.update; let pagesLeft = 2;
  const breakAfter = pages => { pagesLeft = pages; let seen = null; TX.update = function (ref, ...a) { if (isNotif(ref) && this !== seen) { seen = this; if (pagesLeft-- <= 0) throw new Error('panne Firestore simulée'); } return upd.call(this, ref, ...a); }; };
  await reset({ k: 'Kevin', j: 'Jordan', p: 'Provisoire P' }); await many(55, 'Kevin'); const b4 = await all();
  I.timing.pageSize = 10; breakAfter(2);
  const r41 = await fix('k', 'Kevin', 'Kévin');
  ok('4.1 Panne au 3e lot : nom corrigé, transfert annoncé INCOMPLET avec les nombres exacts', r41.ok && nt(r41).status === 'pending' && nt(r41).complete === false && nt(r41).moved === 20 && nt(r41).left === 35 && /n'est PAS terminé/.test(r41.r.warning), r41);
  ok('4.2 Rien de perdu : 20 au nouveau nom, 35 à l\'ancien ; trace dans le journal', await size('Kévin') === 20 && await size('Kevin') === 35 && (await col('logs').where('action', '==', 'user_transfer_pending').get()).size === 1);
  const r43 = [await call('createUser', { name: 'Kevin' }), await call('createUser', { name: ' KEVIN', confirmRefs: 35 }), await fix('p', 'Provisoire P', 'Kevin', { confirmRefs: 35 })];
  ok('4.3 Ancien nom réservé : personne ne peut le prendre, même en confirmant', r43.every(r => r.d && r.d.kind === 'transfer' && /Kévin/.test(r.msg)) && await nameOf('p') === 'Provisoire P', r43);
  const r44 = await fix('k', 'Kévin', 'Kevin Dupont');
  ok('4.4 Nouveau changement de nom alors que la panne dure : refusé, nom inchangé', r44.code === 'failed-precondition' && /^Nom inchangé/.test(r44.msg) && await nameOf('k') === 'Kévin', r44);
  TX.update = upd;
  const r45 = await fix('k', 'Kevin', 'Kévin');
  ok('4.5 Même demande après la panne : transfert repris et terminé, total exact', nt(r45).complete === true && nt(r45).moved === 55 && r45.r.resumed === true && r45.r.warning === null, r45);
  ok('4.6 Aucun doublon, aucune perte, contenu identique', onlyMoved(b4, await all(), 'Kevin', 'Kévin'));
  const r47 = await fix('k', 'Kevin', 'Kévin');
  ok('4.7 Demande répétée une fois terminée : même réponse, rien de plus (idempotence), une seule entrée de correction au journal', nt(r47).complete === true && nt(r47).moved === 55 && (await col('logs').where('action', '==', 'user_name_fix').get()).size === 1, r47);
  ok('4.8 Ancien nom libéré une fois le transfert terminé', (await call('createUser', { name: 'Kevin' })).ok === true && await size('Kevin') === 0);
  await reset({ k: 'Kevin' }); await many(30, 'Kevin'); breakAfter(1); await fix('k', 'Kevin', 'Kévin'); TX.update = upd;
  const r49 = await fix('k', 'Kévin', 'Kévin');
  ok('4.9 Reprise depuis « Corriger » sans changer le nom', nt(r49).complete === true && nt(r49).moved === 30, r49);
  await reset({ k: 'Kevin' }); await many(30, 'Kevin'); breakAfter(1); await fix('k', 'Kevin', 'Kévin'); TX.update = upd;
  const r410 = await fix('k', 'Kévin', 'Kevin Dupont');
  ok('4.10 Nouveau nom demandé, panne finie : le premier transfert est terminé d\'abord, tout suit', nt(r410).complete === true && await size('Kevin Dupont') === 30 && await size('Kevin') + await size('Kévin') === 0, r410);
  await reset({ k: 'Kevin' }); await many(30, 'Kevin'); I.timing.budgetMs = -1;
  const r411 = await fix('k', 'Kevin', 'Kévin'); I.timing.budgetMs = DEF.budgetMs;
  ok('4.11 Durée autorisée dépassée : annoncé incomplet, puis repris', nt(r411).status === 'pending' && nt(r411).left === 30 && nt(await fix('k', 'Kevin', 'Kévin')).moved === 30, r411);
  await reset({ k: 'Kevin' }); await many(30, 'Kevin'); breakAfter(1); await fix('k', 'Kevin', 'Kévin'); TX.update = upd;
  await col('users').doc('k').delete();
  const r412 = await call('createUser', { name: 'Kevin' });
  ok('4.12 Fiche supprimée pendant un transfert : nom non bloqué à vie, mais confirmation exigée', r412.d && r412.d.kind === 'confirm' && r412.d.total === 20, r412);
  await reset({ k: 'Kevin' }); await many(30, 'Kevin'); breakAfter(1); await fix('k', 'Kevin', 'Kévin'); TX.update = upd;
  await col('users').doc('intrus').set({ name: 'Kevin' }); // ancien appareil, avant les nouvelles règles
  const r413 = await fix('k', 'Kevin', 'Kévin');
  ok('4.13 Ancien nom repris malgré tout par une autre fiche : transfert arrêté, signalé', nt(r413).status === 'stopped' && nt(r413).moved === 10 && nt(r413).complete === false && /arrêté par sécurité/.test(r413.r.warning) && await size('Kevin') === 20, r413);

  log('\n--- 5. Réponse perdue après enregistrement ---');
  const commit = TX.commit; let lost = 0;
  ok('5.0 Point d\'injection présent', typeof commit === 'function');
  await reset({ k: 'Kevin' }); await many(35, 'Kevin'); const b5 = await all();
  TX.commit = async function () { const r = await commit.apply(this, arguments); if (lost++ % 2 === 0) { const e = new Error('réponse perdue'); e.code = 10; throw e; } return r; };
  const r51 = await fix('k', 'Kevin', 'Kévin'); TX.commit = commit;
  ok('5.1 Lots rejoués alors qu\'ils avaient réussi : total exact, aucun doublon (' + lost + ' envois)', nt(r51).complete === true && nt(r51).moved === 35 && onlyMoved(b5, await all(), 'Kevin', 'Kévin') && lost > 4, r51);

  log('\n--- 6. Notifications créées pendant le transfert ---');
  await reset({ k: 'Kevin' }); await many(200, 'Kevin'); I.timing.lateMs = 800;
  let on = true, made = 0; const ids = [];
  const writer = (async () => { while (on) { const id = (made % 2 ? 'a' : 'zz') + 'pendant' + made++; ids.push(id); await add(id, 'Kevin', { title: id }); await wait(15); } })();
  const p6 = fix('k', 'Kevin', 'Kévin'); while (await nameOf('k') === 'Kevin') await wait(5); await wait(400); on = false; await writer;
  const r61 = await p6, a6 = await all();
  ok('6.1 ' + made + ' notifications arrivées pendant le transfert, avant et après le curseur : toutes transférées une fois', nt(r61).complete === true && ids.every(id => a6[id].userId === 'Kévin' && a6[id].title === id) && Object.keys(a6).length === 200 + made, r61);
  await reset({ k: 'Kevin' }); await add('lecture', 'Kevin'); await many(60, 'Kevin');
  const p62 = fix('k', 'Kevin', 'Kévin'); while (await nameOf('k') === 'Kevin') await wait(5);
  await col('notifications').doc('lecture').update({ read: true }); await p62;
  ok('6.2 Marquée lue pendant le transfert : reste lue ET suit la personne', same([(await all()).lecture.read, (await all()).lecture.userId], [true, 'Kévin']));
  await reset({ k: 'Kevin' }); I.timing.lateMs = 0; await fix('k', 'Kevin', 'Kévin'); await add('tardive', 'Kevin');
  const r63 = await call('createUser', { name: 'Kevin' }), r63b = await fix('k', 'Kevin', 'Kévin');
  ok('6.3 Arrivée APRÈS la fin : jamais donnée à un nouvel arrivant sans confirmation, et signalée si l\'on redemande', r63.d && r63.d.kind === 'confirm' && nt(r63b).complete === false && nt(r63b).left === 1, { r63, r63b });
  await reset({ k: 'Kevin' });
  const rule = { level: 'warning', name: 'R', notifyUserIds: ['k'] }, al = { message: 'm' };
  await add('supal_x_Kevin', 'Kevin'); await fix('k', 'Kevin', 'Kévin');
  ok('6.4 Moteur d\'alertes : vise le nouveau nom ensuite, notification déjà reçue conservée sous le même identifiant', same(Alerts.recipientsOf(rule, al, { users: [{ id: 'k', name: await nameOf('k') }] }), ['Kévin']) && (await all()).supal_x_Kevin.userId === 'Kévin');

  log('\n--- 7. Corrections simultanées ---');
  let bad = [];
  for (let i = 0; i < 4; i++) {
    await reset({ k: 'Kevin', j: 'Jordan' }); await many(60, 'Kevin', 'k'); await many(60, 'Jordan', 'j'); I.timing.pageSize = 20;
    const [x, y] = await Promise.all([fix('k', 'Kevin', 'Kévin'), fix('j', 'Jordan', 'Jordan B.')]), a = await all();
    if (!nt(x).complete || !nt(y).complete || !Object.entries(a).every(([id, n]) => n.userId === (id[0] === 'k' ? 'Kévin' : 'Jordan B.'))) bad.push({ x, y });
  }
  ok('7.1 Deux personnes corrigées en même temps (4 fois) : chacune garde SES notifications', !bad.length, bad[0]);
  bad = [];
  for (let i = 0; i < 4; i++) {
    await reset({ k: 'Kevin', j: 'Jordan' }); await many(60, 'Kevin', 'k'); await many(60, 'Jordan', 'j');
    // Jordan voudrait prendre le nom que Kevin est en train de quitter.
    const [x, y] = await Promise.all([fix('k', 'Kevin', 'Kévin'), wait(i * 60).then(() => fix('j', 'Jordan', 'Kevin'))]), a = await all(), jn = await nameOf('j');
    if (!x.ok || !Object.entries(a).every(([id, n]) => n.userId === (id[0] === 'k' ? 'Kévin' : jn)) || (!y.ok && jn !== 'Jordan')) bad.push({ x, y, jn });
  }
  ok('7.2 Une fiche prend le nom qu\'une autre quitte (4 courses) : aucun mélange', !bad.length, bad[0]);
  bad = [];
  for (let i = 0; i < 4; i++) {
    await reset({ k: 'Kevin' }); await many(60, 'Kevin');
    const rs = await Promise.all([fix('k', 'Kevin', 'Kévin'), fix('k', 'Kevin', 'Kevin Dupont')]), n = await nameOf('k');
    if (rs.filter(r => r.ok).length !== 1 || await size(n) !== 60) bad.push({ rs, n });
  }
  ok('7.3 Deux corrections différentes de la MÊME fiche (4 fois) : une seule réussit, tout suit le nom retenu', !bad.length, bad[0]);
  await reset({ k: 'Kevin' }); await many(95, 'Kevin'); breakAfter(1); await fix('k', 'Kevin', 'Kévin'); TX.update = upd;
  const r74 = await Promise.all([1, 2, 3].map(() => fix('k', 'Kevin', 'Kévin')));
  ok('7.4 Trois reprises simultanées : total exact (95), aucun doublon', r74.every(r => nt(r).moved === 95 && nt(r).complete) && await size('Kévin') === 95 && (await state('k')).moved === 95, r74);
  Object.assign(I.timing, DEF);

  log('\n--- 8. Serveur réellement arrêté en plein transfert ---');
  await reset({ k: 'Kevin' }); await many(600, 'Kevin'); const b8 = await all();
  const child = spawn(process.execPath, [__filename], { env: Object.assign({}, process.env, { CHILD: '1', FUNCTIONS_DIR, TEST_PROJECT: PROJECT }), stdio: 'ignore' });
  const gone = new Promise(r => child.on('exit', r)); let st;
  for (let i = 0; i < 600 && !((st = await state('k')) && st.moved >= 100); i++) await wait(20);
  child.kill('SIGKILL'); await gone; await wait(300); st = await state('k');
  const left8 = await size('Kevin');
  ok('8.1 Processus tué : état « pending », compteur égal au nombre réellement transféré (' + st.moved + ' / 600)', st.status === 'pending' && st.moved >= 100 && st.moved < 600 && st.moved + left8 === 600 && await size('Kévin') === st.moved, { st, left8 });
  const r82 = await fix('k', 'Kevin', 'Kévin');
  ok('8.2 Reprise dans un autre processus : 600 au total, contenu identique, aucun doublon', nt(r82).complete === true && nt(r82).moved === 600 && onlyMoved(b8, await all(), 'Kevin', 'Kévin'), r82);

  log('\n--- 9. Droits : aucun navigateur ne déclenche ni ne simule un transfert ---');
  const now = Math.floor(Date.now() / 1000);
  await reset({ k: 'Kevin', r: 'Rita', j: 'Jordan' }); await many(3, 'Kevin'); await add('deJordan', 'Jordan');
  await col('users').doc('r').update({ role: 'responsable', rank: 'responsable' });
  for (const id of ['k', 'r', 'j']) await col('users_private').doc(id).set({ devices: { ['pinuser_' + id]: 1 } });
  const tok = (id, role) => ({ firebase: { sign_in_provider: 'custom' }, role, userId: id, auth_time: now });
  const b9 = await all();
  for (const [label, auth] of [['sans session', null], ['anonyme', { uid: 'a', token: { firebase: { sign_in_provider: 'anonymous' } } }], ['la personne elle-même', { uid: 'pinuser_k', token: tok('k', 'technicien') }], ['responsable', { uid: 'pinuser_r', token: tok('r', 'responsable') }], ['session PIN avec faux mxAdmin', { uid: 'pinuser_r', token: Object.assign({ mxAdmin: true }, tok('r', 'responsable')) }]]) {
    const r = await fix('k', 'Kevin', 'Kévin', {}, auth);
    ok('9.1 Fonction appelée par : ' + label + ' → refusé, rien de modifié', r.code === 'permission-denied' && same(b9, await all()) && await nameOf('k') === 'Kevin', r);
  }
  const env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: RULES, host: '127.0.0.1', port: 8090 } });
  const as = (id, role) => env.authenticatedContext('pinuser_' + id, tok(id, role)).firestore();
  const ctxs = [['technicien', as('j', 'technicien')], ['responsable', as('r', 'responsable')], ['Administrateur', env.authenticatedContext('admin-uid', ADMIN.token).firestore()], ['anonyme', env.unauthenticatedContext().firestore()]];
  const denied = async p => { try { await p(); return false; } catch (e) { return /permission|PERMISSION/.test(e.code + e.message); } };
  for (const [label, c] of ctxs) {
    ok('9.2 ' + label + ' : changer le destinataire d\'une notification → refusé', await denied(() => c.doc('notifications/v00000').update({ userId: 'Jordan' })) && await denied(() => c.doc('notifications/deJordan').update({ userId: 'Kevin' })));
    ok('9.3 ' + label + ' : lire ou écrire l\'état des transferts → refusé', await denied(() => c.doc('server_locks/name_k').get()) && await denied(() => c.doc('server_locks/name_k').set({ userId: 'k', from: 'Jordan', to: 'Kevin', status: 'pending' })) && await denied(() => c.collection('server_locks').get()));
  }
  await fix('k', 'Kevin', 'Kévin');
  const me = as('k', 'technicien');
  ok('9.4 Après transfert, la personne gère ses notifications sous son nouveau nom ; un collègue non', !(await denied(() => me.doc('notifications/v00001').update({ read: true, archived: false }))) && await denied(() => ctxs[0][1].doc('notifications/v00002').update({ read: true, archived: false })));
  await env.cleanup();

  log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
