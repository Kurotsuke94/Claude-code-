// Tests — la bonne personne, et elle seule : alertes, rappels d'équipe, comptes
// supprimés. VRAIES fonctions (moteur d'alertes, rappels, connexion PIN,
// correction d'un nom, suppression), VRAIES règles, émulateurs Firestore et Auth,
// messagerie push simulée, données FICTIVES.
//
//   npx firebase emulators:exec --only firestore,auth --project demo-maintix-acces \
//     "node tests/user_identity_access_test.js"
'use strict';
const path = require('path');
const fs = require('fs');
const { isDeepStrictEqual: same } = require('util');
const FUNCTIONS_DIR = path.resolve(process.env.FUNCTIONS_DIR || path.join(__dirname, '..', 'functions'));
const PROJECT = process.env.TEST_PROJECT || 'demo-maintix-acces';
const RULES = fs.readFileSync(process.env.RULES_FILE || path.join(__dirname, '..', 'firestore.rules'), 'utf8');
const AUTH = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 700) : '')); } else { oks++; console.log('ok   ' + label); } }
const wait = ms => new Promise(r => setTimeout(r, ms));
setTimeout(() => { console.error('TIMEOUT GLOBAL (180s)'); process.exit(1); }, 180000);

(async () => {
  const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
  process.chdir(FUNCTIONS_DIR);
  Object.assign(process.env, { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8090', FIREBASE_AUTH_EMULATOR_HOST: AUTH, GCLOUD_PROJECT: PROJECT, PIN_PEPPER: process.env.PIN_PEPPER || 'cle-de-test-uniquement-0123456789-abcdef' });
  delete process.env.FIREBASE_CONFIG;
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  let sent = [];
  const messaging = { sendEachForMulticast: async m => { sent.push(...m.tokens); return { successCount: m.tokens.length, responses: m.tokens.map(() => ({ success: true })) }; } };
  Object.defineProperty(admin, 'messaging', { value: () => messaging });
  const fns = require(path.join(FUNCTIONS_DIR, 'index.js'));
  const Alerts = require(path.join(FUNCTIONS_DIR, 'alerts-v2.js')), Core = require(path.join(FUNCTIONS_DIR, 'alert-rules-core.js'));
  const { _internals: I } = require(path.join(FUNCTIONS_DIR, 'user-names.js'));
  const db = admin.firestore(), log = console.log, TX = admin.firestore.Transaction.prototype, T = admin.firestore.Timestamp, col = c => db.collection(c);
  console.log = (...a) => { if (!/appCheckMonitor|verifyPin/.test(String(a[0]))) log(...a); };
  console.warn = () => {};
  const DEF = { lateMs: 0, budgetMs: 30000, pageSize: 400 };
  Object.assign(I.timing, DEF);
  const ADMIN = { uid: 'admin-uid', token: { firebase: { sign_in_provider: 'password' }, email: 'chef@maintix.local', mxAdmin: true } };
  const call = async (fn, data, auth) => { try { return { ok: true, r: await fns[fn].run({ data, auth: auth === undefined ? ADMIN : auth }) }; } catch (e) { return { code: e.code || 'ERREUR', msg: e.message, d: e.details }; } };
  const fix = (userId, expectedName, name, more) => call('correctUserName', Object.assign({ userId, expectedName, name, reason: 'fiche mal renseignée' }, more));
  const reset = async users => {
    for (const c of (await db.listCollections())) { const s = await c.get(); for (let i = 0; i < s.docs.length; i += 400) { const b = db.batch(); s.docs.slice(i, i + 400).forEach(d => b.delete(d.ref)); await b.commit(); } }
    for (const [id, u] of Object.entries(users)) await col('users').doc(id).set(Object.assign({ role: 'technicien' }, typeof u === 'string' ? { name: u } : u));
  };
  const token = (id, userName, userId) => col('fcmTokens').doc(id).set(Object.assign({ token: id, userName, platform: 'android', ts: T.now() }, userId ? { userId } : {}));
  const tokens = async () => (await col('fcmTokens').get()).docs.map(d => d.id).sort();
  const now = new Date(), P = Core.parisParts(now), hhmm = now.toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris', hour: '2-digit', minute: '2-digit' });
  const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];

  log('\n--- 1. Alertes : notification ET push à la bonne personne (moteur réel) ---');
  const rule = more => Object.assign({ name: 'R', type: 'mission_late', threshold: null, missionScope: 'today', controlTime: hhmm, days: DAYS, level: 'warning', active: true, notifyTech: true, notifyResp: false, notifyUserIds: [], slotKeys: [], targetMode: 'all', targetUserIds: [], tasks: [], readings: [] }, more);
  const run = async (users, r, seed) => {
    await reset(users); for (const [id, u] of Object.entries(users)) { const n = typeof u === 'string' ? u : u.name; await token('tel-' + id, n); await col('planning_entries').doc(id).set({ userId: id, date: P.dateStr, ym: P.dateStr.slice(0, 7), shiftCode: '1' }); }
    await col('config').doc('alerts_v2').set({ enabled: true }); await col('alert_rules_v2').doc('r').set(rule(r)); await seed(); sent = [];
    const rep = await Alerts.tick(db, now, { messaging });
    return { notifs: (await col('notifications').get()).docs.map(d => d.data().userId).sort(), push: sent.slice().sort(), created: rep.created, skipped: ((await col('alert_rule_runs').get()).docs[0] || { data: () => ({}) }).data().skipped || [] };
  };
  const mission = assignedTo => () => col('missions').doc('m').set({ title: 'Fuite', assignedTo, done: false, dueDate: P.dateStr });
  const KEV = { a: 'Kevin', b: 'Kévin' };
  for (const [name, tel] of [['Kévin', 'tel-b'], ['Kevin', 'tel-a']]) { const r = await run(KEV, {}, mission(name)); ok('1.1 Mission de « ' + name + ' », les deux fiches existant : lui seul est prévenu', same(r.notifs, [name]) && same(r.push, [tel]), r); }
  const r12 = await run({ a: 'Kevin' }, {}, mission('Kévin'));
  ok('1.2 « Kévin » n\'a plus de fiche : « Kevin » n\'est PAS prévenu, l\'élément est signalé', r12.created === 0 && !r12.notifs.length && !r12.push.length && /inconnu \(Kévin\)/.test(JSON.stringify(r12.skipped)), r12);
  const r13 = await run({ a: 'MARTIN', b: 'Martin' }, {}, mission('Martin')); ok('1.3 Majuscules : la bonne fiche', same(r13.notifs, ['Martin']) && same(r13.push, ['tel-b']), r13);
  const r14 = await run({ a: 'Jean Paul', b: 'Jean-Paul' }, {}, mission('Jean  Paul ')); ok('1.4 Espaces superflus dans l\'affectation : la bonne fiche', same(r14.notifs, ['Jean Paul']) && same(r14.push, ['tel-a']), r14);
  const r15 = await run({ a: 'Martin', b: 'Martin' }, {}, mission('Martin')); ok('1.5 Homonymes exacts : personne n\'est prévenu au hasard, motif enregistré', r15.created === 0 && !r15.push.length && /plusieurs fiches/.test(JSON.stringify(r15.skipped)), r15);
  const r16 = await run({ r: { name: 'Martin', role: 'responsable', rank: 'responsable' }, t: 'Martin', s: { name: 'Sophie', role: 'responsable', rank: 'responsable' }, k: 'Kevin' }, { notifyResp: true, notifyUserIds: ['t'] }, mission('Kevin'));
  ok('1.6 Destinataire choisi portant un nom partagé : écarté ; les autres sont prévenus', same(r16.notifs, ['Kevin', 'Sophie']) && same(r16.push, ['tel-k', 'tel-s']), r16);
  const slot = (userId, userName) => () => col('week_slots').doc(P.weekKey).set({ weekKey: P.weekKey, days: { [P.dayId]: [{ id: 'i', templateId: 't', name: 'Matin', start: '00:00', end: '23:59', userId, userName, tasks: [{ id: 'x', text: 'A', done: false }] }] } });
  const r17 = await run(KEV, { type: 'checklist_not_started' }, slot('b', 'Kevin')); ok('1.7 Créneau de la semaine : l\'identifiant de la fiche prime sur un nom périmé', same(r17.notifs, ['Kévin']) && same(r17.push, ['tel-b']), r17);
  const r18 = await run(KEV, { type: 'checklist_not_started' }, slot('partie', 'Kevin')); ok('1.8 Créneau d\'une fiche supprimée : personne d\'autre n\'est prévenu', !r18.notifs.length && !r18.push.length, r18);
  const r19 = await run(KEV, { type: 'task_missing', tasks: [{ text: 'Analyse' }] }, async () => { for (const s of ['matin', 'journee', 'soir']) await col('tasks').doc(P.dayId + '_' + s).set({ items: s === 'soir' ? [{ id: 'z', text: 'Analyse', assignedTo: 'Kévin' }] : [] }); });
  ok('1.9 Tâche de l\'ancienne Checklist affectée à « Kévin » : lui seul', same(r19.notifs, ['Kévin']) && same(r19.push, ['tel-b']), r19);

  const claim = name => async () => { for (const s of ['matin', 'journee', 'soir']) await col('tasks').doc(P.dayId + '_' + s).set({ items: s === 'soir' ? [{ id: 'z', text: 'A' }] : [] }); await col('daily_claims').doc(P.dateStr).set({ soir: { name } }); };
  const r110 = await run({ a: 'Martin', b: 'Martin', c: 'Kevin' }, { type: 'checklist_not_started' }, claim('Martin')), r111 = await run(KEV, { type: 'checklist_not_started' }, claim('Kévin'));
  ok('1.10 Créneau pris dans l\'ancienne Checklist : le bon titulaire ; nom partagé, personne', !r110.notifs.length && !r110.push.length && same(r111.notifs, ['Kévin']) && same(r111.push, ['tel-b']), { r110, r111 });

  log('\n--- 2. Équipes des rappels : correction d\'un nom ---');
  const teams = async () => (await col('config').doc('teams').get()).data();
  const SLOTS = ['matin', 'journee', 'soir'];
  const remind = async () => { await col('config').doc('alerts').set(Object.fromEntries(SLOTS.map(s => [s, { active: true, deadline: hhmm }]))); for (const s of SLOTS) await col('tasks').doc(P.dayId + '_' + s).set({ items: [{ id: '1' }] }); sent = []; await fns.slotReminders.run({}); return sent.slice().sort(); };
  await reset({ j: 'Jordan', b: 'Bryan' }); await col('config').doc('teams').set({ matin: ['Jordan', 'Bryan'], journee: ['Bryan'], soir: ['Jordan'] }); await token('telJ', 'Jordan'); await token('telB', 'Bryan');
  ok('2.1 Avant : Jordan et Bryan reçoivent leurs rappels', same(await remind(), ['telB', 'telB', 'telJ', 'telJ']));
  const r22 = await fix('j', 'Jordan', 'Jordan Blanc');
  ok('2.2 Correction : deux équipes mises à jour, à la même place, celles de Bryan intactes, résultat complet', same(await teams(), { matin: ['Jordan Blanc', 'Bryan'], journee: ['Bryan'], soir: ['Jordan Blanc'] }) && r22.r.teams.moved === 2 && r22.r.notifications.complete === true && r22.r.warning === null, r22);
  ok('2.3 Après : chacun garde exactement ses rappels', same(await remind(), ['telB', 'telB', 'telJ', 'telJ']));
  const r24 = await call('createUser', { name: 'Jordan' }); await token('telNouveau', 'Jordan');
  ok('2.4 Un nouvel arrivant prend l\'ancien nom : aucun rappel de l\'autre', r24.ok && !(await remind()).includes('telNouveau'), r24);
  await reset({ a: 'Martin', b: 'Martin' }); await col('config').doc('teams').set({ matin: ['Martin'] }); await token('telA', 'Martin', 'a'); await token('telB', 'Martin', 'b');
  const r25 = await fix('a', 'Martin', 'Alice');
  ok('2.5 Nom partagé : équipe NON modifiée, avertissement', same(await teams(), { matin: ['Martin'] }) && r25.r.teams.left === 1 && r25.r.notifications.complete === false && /1 équipe\(s\) des rappels/.test(r25.r.warning) && !(await remind()).includes('telA'), r25);
  await reset({ p: 'Provisoire P' }); await col('config').doc('teams').set({ matin: ['Kevin'], soir: ['Kevin'] });
  const r26 = [await call('createUser', { name: 'Kevin' }), await fix('p', 'Provisoire P', 'Kevin')];
  ok('2.6 Prendre un nom encore présent dans une équipe : confirmation exigée (création et correction)', r26.every(r => r.d && r.d.kind === 'confirm' && r.d.total === 2 && /2 équipes des rappels/.test(r.msg)), r26);
  await fix('p', 'Provisoire P', 'Kevin', { confirmRefs: 2 });
  ok('2.7 Équipe héritée d\'un autre porteur, puis nouvelle correction : laissée, signalée', (r => r.r.teams.moved === 0 && r.r.teams.left === 2)(await fix('p', 'Kevin', 'Paul')) && same(await teams(), { matin: ['Kevin'], soir: ['Kevin'] }));
  await reset({ k: 'Kevin' }); await col('config').doc('teams').set({ matin: ['Kevin', 'Kévin', 'kevin'], soir: 'Kevin', note: 3 });
  const r28 = await fix('k', 'Kevin', 'Kévin', { confirmRefs: 1 });
  ok('2.8 Nouveau nom déjà dans l\'équipe : jamais deux fois ; nom proche et valeur inattendue intacts', r28.ok && same(await teams(), { matin: ['Kévin', 'kevin'], soir: 'Kevin', note: 3 }), { r28, t: await teams() });
  const upd = TX.update, set = TX.set;
  await reset({ k: 'Kevin' }); await col('config').doc('teams').set({ matin: ['Kevin'] }); await token('telK', 'Kevin');
  TX.set = function (ref, ...a) { if (ref.path === 'config/teams') throw new Error('panne simulée'); return set.call(this, ref, ...a); };
  const r29 = await fix('k', 'Kevin', 'Kévin'); TX.set = set;
  ok('2.9 Panne pendant l\'équipe : annoncé INCOMPLET, équipe intacte, ancien nom réservé', r29.r.notifications.status === 'pending' && r29.r.notifications.complete === false && same(await teams(), { matin: ['Kevin'] }) && (r => r.d && r.d.kind === 'transfer')(await call('createUser', { name: 'Kevin', confirmRefs: 2 })), r29);
  const r210 = await Promise.all([1, 2, 3].map(() => fix('k', 'Kevin', 'Kévin')));
  ok('2.10 Trois reprises simultanées : terminé, compté une seule fois, aucun doublon', r210.every(r => r.r.notifications.complete && r.r.teams.moved === 1) && same(await teams(), { matin: ['Kévin'] }), r210);
  let bad = [];
  for (let i = 0; i < 4; i++) {
    await reset({ k: 'Kevin', j: 'Jordan' }); await col('config').doc('teams').set({ matin: ['Kevin', 'Jordan'], soir: ['Jordan'] });
    const rs = await Promise.all([fix('k', 'Kevin', 'Kévin'), fix('j', 'Jordan', 'Jordan B.')]);
    if (!rs.every(r => r.ok && r.r.notifications.complete) || !same(await teams(), { matin: ['Kévin', 'Jordan B.'], soir: ['Jordan B.'] })) bad.push({ rs, t: await teams() });
  }
  ok('2.11 Deux corrections simultanées dans la même équipe (4 fois) : aucune perte', !bad.length, bad[0]);

  log('\n--- 3. Utilisateur supprimé : accès, anciens jetons, reconnexion ---');
  const env = await initializeTestEnvironment({ projectId: PROJECT, firestore: { rules: RULES, host: '127.0.0.1', port: 8090 } });
  const can = async p => { try { await p(); return true; } catch (e) { if (/permission|false for|evaluation|Null value/i.test(e.code + e.message)) return false; throw e; } };
  const auth = async (m, body) => (await (await fetch('http://' + AUTH + '/' + m + '?key=x', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json());
  const open = custom => auth('identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken', { token: custom, returnSecureToken: true });
  const claimsOf = idToken => JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString());
  // Session navigateur portant EXACTEMENT le contenu du jeton délivré.
  const session = idToken => { const c = claimsOf(idToken), uid = c.user_id; for (const k of ['iss', 'aud', 'sub', 'user_id', 'iat', 'exp']) delete c[k]; return { uid, token: Object.assign({}, c, { uid }), fs: env.authenticatedContext(uid, c).firestore() }; };
  const login = async (id, deviceId) => call('verifyPin', { userId: id, pin: '4321', deviceId }, null);
  const firebase = require(require.resolve('firebase/compat/app', { paths: [path.dirname(require.resolve('@firebase/rules-unit-testing'))] })).default, ST = firebase.firestore.FieldValue.serverTimestamp;
  const ACTS = {
    'lire l\'historique du stock': s => s.fs.collection('stock_movements').limit(1).get(), 'créer une notification': s => s.fs.collection('notifications').add({ type: 'x', title: 't', description: '', userId: 'Kevin', read: false, archived: false, createdAt: ST() }),
    'valider sa tâche': s => s.fs.doc('org_tasks/t').update({ done: true, doneBy: 'Kevin', doneAt: ST() }), 'modifier son profil': s => s.fs.doc('users/k').update({ pseudo: 'K' }),
    'créer un bon de commande': s => s.fs.collection('orders').add({ user: 'Kevin', items: [] }),
    'réinscrire son appareil': s => s.fs.doc('fcmTokens/tel1').set({ token: 'tel1', userName: 'Kevin', platform: 'ios', ts: ST(), userId: 'k' }),
  };
  const allowed = async s => { const o = []; for (const [n, f] of Object.entries(ACTS)) if (await can(() => f(s))) o.push(n); return o; };
  const prepare = async (users) => { await reset(users || { k: 'Kevin', j: 'Jordan' }); for (const id of Object.keys(users || { k: 1, j: 1 })) await call('initUserPin', { userId: id, pin: '4321' }); await col('org_tasks').doc('t').set({ weekKey: P.weekKey, title: 'T', assignedTo: ['Kevin'], done: false }); };
  await prepare();
  const t1 = await open((await login('k', 'appareil0001')).r.token), t2 = await open((await login('k', 'appareil0002')).r.token), held = (await login('k', 'appareil0003')).r.token, tj = await open((await login('j', 'appareil0009')).r.token);
  const s1 = session(t1.idToken), s2 = session(t2.idToken), sj = session(tj.idToken);
  ok('3.1 Avant : deux appareils connectés par un vrai PIN, toutes les actions permises', (await allowed(s1)).length === 6 && (await col('org_tasks').doc('t').update({ done: false }), await allowed(s2)).length === 6);
  await token('tel1', 'Kevin', 'k'); await token('ancienTel', 'Kevin'); await token('telJ', 'Jordan', 'j'); await col('notifications').doc('n').set({ userId: 'Kevin', read: false }); await col('user_badges').doc('b').set({ badgeId: 'x', userName: 'Kevin' }); await col('rewards_users').doc('k').set({ points: 9 });
  for (const [label, a] of [['sans session', null], ['la personne elle-même', s1], ['collègue', sj], ['responsable', { uid: 'x', token: { firebase: { sign_in_provider: 'custom' }, role: 'responsable', userId: 'j' } }]]) ok('3.2 Suppression demandée par : ' + label + ' → refusée', (await call('deleteUser', { userId: 'k' }, a)).code === 'permission-denied' && (await col('users').doc('k').get()).exists);
  ok('3.3 Demandes invalides : refusées', (await call('deleteUser', {})).code === 'invalid-argument' && (await call('deleteUser', { userId: '../x' })).code === 'invalid-argument' && (await call('deleteUser', { userId: 'absent' })).code === 'not-found');
  const d = await call('deleteUser', { userId: 'k' });
  ok('3.4 Suppression : fiche effacée, deux appareils push désinscrits, celui de Jordan intact', d.ok && d.r.devices === 2 && d.r.warning === null && !(await col('users').doc('k').get()).exists && same(await tokens(), ['telJ']), d);
  const a1 = await allowed(s1), a2 = await allowed(s2);
  ok('3.5 Appareils déjà connectés : plus AUCUNE action permise', !a1.length && !a2.length, { a1, a2 });
  // TOUTES les collections des règles : rien de plus qu'une session anonyme.
  const names = Array.from(new Set(Array.from(RULES.matchAll(/^ {4}match \/([A-Za-z_0-9]+)\/\{/gm)).map(m => m[1])));
  const anon = { fs: env.authenticatedContext('anonyme', { firebase: { sign_in_provider: 'anonymous' } }).firestore() }, more = [], colleague = [];
  for (const n of names) {
    await col(n).doc('sonde').set({ x: 1 }, { merge: true });
    const ops = { lire: s => s.fs.doc(n + '/sonde').get(), lister: s => s.fs.collection(n).limit(1).get(), supprimer: s => s.fs.doc(n + '/sonde').delete() };
    for (const [o, f] of Object.entries(ops)) { const gone = await can(() => f(s1)); await col(n).doc('sonde').set({ x: 1 }, { merge: true }); if (gone && !(await can(() => f(anon)))) more.push(o + ' ' + n); if (o === 'lire' && !gone && await can(() => f(sj))) colleague.push(n); await col(n).doc('sonde').set({ x: 1 }, { merge: true }); }
  }
  await Promise.all(names.map(n => col(n).doc('sonde').delete()));
  ok('3.5b Les ' + names.length + ' collections : aucun accès de plus qu\'une session anonyme (un collègue en lit ' + colleague.length + ' de plus)', names.length > 50 && !more.length && colleague.length > 5, { n: names.length, more, colleague });
  const late = await open(held), sl = session(late.idToken), a3 = await allowed(sl);
  ok('3.6 Jeton délivré avant la suppression, utilisé après : session sans aucun droit', !a3.length, a3);
  const ref = await auth('securetoken.googleapis.com/v1/token', { grant_type: 'refresh_token', refresh_token: t1.refreshToken });
  const afterRefresh = ref.id_token ? await allowed(session(ref.id_token)) : [];
  ok('3.7 Renouvellement de l\'ancien jeton : aucun droit retrouvé' + (ref.error ? ' (refusé par Auth)' : ''), !afterRefresh.length, { afterRefresh, e: ref.error });
  const f38 = [await call('setOwnPin', { currentPin: '4321', newPin: '5678' }, s1), await call('commitStockCheck', { checkId: 'x' }, s1)];
  ok('3.8 Fonctions serveur appelées avec l\'ancienne session : refusées', f38.every(r => r.code === 'unauthenticated'), f38);
  const r39 = [await login('k', 'appareil0001'), await login('k', 'appareil0099'), await call('resetUserPin', { userId: 'k', pin: '4321' }), await call('initUserPin', { userId: 'k', pin: '4321' }), await call('setUserRole', { userId: 'k', role: 'responsable' })];
  ok('3.9 Reconnexion, nouveau PIN, changement de rôle : refusés', r39[0].code === 'permission-denied' && r39[1].code === 'permission-denied' && r39.slice(2).every(r => r.code === 'not-found'), r39);
  ok('3.10 … et ces tentatives ne raniment pas l\'ancienne session', !(await allowed(s1)).length && !(await allowed(sl)).length);
  const priv = (await col('users_private').doc('k').get()).data();
  ok('3.11 PIN effacé de la fiche privée', !priv.pin && !priv.pinHash && !!priv.deletedAt);
  sent = []; await fns.onNewMission.run({ data: { data: () => ({ text: 'x', assignedTo: 'Kevin' }) } }); await fns.onNewMission.run({ data: { data: () => ({ text: 'x', assignedTo: 'all' }) } });
  ok('3.12 Push : plus rien pour la personne supprimée, même « pour tous » ; Jordan oui', same(sent, ['telJ']), sent);
  ok('3.13 Collègue : session et droits intacts', (await can(() => ACTS['lire l\'historique du stock'](sj))) && (await can(() => sj.fs.doc('users/j').update({ pseudo: 'J' }))));
  ok('3.14 Historique conservé : tâche, notification, badge, points ; journal écrit une fois', (await col('org_tasks').doc('t').get()).exists && (await col('notifications').doc('n').get()).exists && (await col('user_badges').doc('b').get()).exists && (await col('rewards_users').doc('k').get()).data().points === 9 && (await col('logs').where('action', '==', 'user_delete').get()).size === 1);
  const again = await call('deleteUser', { userId: 'k' });
  ok('3.15 Demande répétée (réponse perdue) : même succès, rien de plus', again.ok && again.r.already === true && (await col('logs').where('action', '==', 'user_delete').get()).size === 1, again);
  const re = await call('createUser', { name: 'Kevin', confirmRefs: (await col('notifications').where('userId', '==', 'Kevin').get()).size + 1 });
  ok('3.16 Nouvelle personne au même nom : les anciennes sessions restent sans droits', re.ok && !(await allowed(s1)).length && !(await allowed(sl)).length, re);

  await prepare({ a: 'Martin', b: 'Martin' }); await token('telA', 'Martin', 'a'); await token('telB', 'Martin', 'b'); await token('inconnu', 'Martin');
  const d17 = await call('deleteUser', { userId: 'a' });
  ok('3.17 Homonymes : seul l\'appareil PROUVÉ est désinscrit ; l\'incertain reste, signalé', d17.r.devices === 1 && /1 appareil/.test(d17.r.warning) && same(await tokens(), ['inconnu', 'telB']), d17);
  await prepare({ x: 'Admin' }); await token('poste', 'admin'); await token('poste2', 'Admin');
  ok('3.18 Fiche au nom réservé : le poste de l\'Administrateur n\'est pas désinscrit', (await call('deleteUser', { userId: 'x' })).r.devices === 0 && same(await tokens(), ['poste', 'poste2']));
  await prepare({ k: 'Kevin' }); await col('org_tasks').doc('t').delete(); await token('tel1', 'Kevin', 'k'); await token('tel2', 'Kevin');
  TX.update = function (r2, ...a) { if (/^fcmTokens/.test(r2.path)) throw new Error('panne simulée'); return upd.call(this, r2, ...a); }; const f19 = await fix('k', 'Kevin', 'Kévin'); TX.update = upd;
  ok('3.19 Supprimé alors que sa correction de nom est inachevée : tous ses appareils désinscrits', f19.r.notifications.status === 'pending' && f19.r.devices.left === 2 && (await call('deleteUser', { userId: 'k' })).r.devices === 2 && !(await tokens()).length);
  await prepare({ k: 'Kevin' }); await token('tel1', 'Kevin', 'k');
  const del = TX.delete; TX.delete = function (r2) { if (/^fcmTokens/.test(r2.path)) throw new Error('panne simulée'); return del.call(this, r2); };
  const d20 = await call('deleteUser', { userId: 'k' }); TX.delete = del;
  ok('3.20 Panne pendant la suppression : rien n\'est fait à moitié ; la reprise réussit', !d20.ok && (await col('users').doc('k').get()).exists && !!(await col('users_private').doc('k').get()).data().pinHash && (await call('deleteUser', { userId: 'k' })).ok && !(await tokens()).length, d20);
  bad = [];
  for (let i = 0; i < 5; i++) {
    await prepare({ k: 'Kevin' }); const s = session((await open((await login('k', 'appareil0001')).r.token)).idToken);
    const [x, l, l2] = await Promise.all([wait(i * 60).then(() => call('deleteUser', { userId: 'k' })), login('k', 'appareil0001'), login('k', 'appareil0002')]);
    const ss = [s]; for (const r of [l, l2]) if (r.ok) ss.push(session((await open(r.r.token)).idToken));
    for (const q of ss) { const a = await allowed(q); if (a.length || !x.ok) bad.push({ i, a, x }); }
  }
  ok('3.21 Connexions en cours au moment de la suppression (5 courses, même appareil et autre) : aucun droit ensuite', !bad.length, bad[0]);
  await prepare({ k: 'Kevin' }); const many = await Promise.all([1, 2, 3].map(() => call('deleteUser', { userId: 'k' })));
  ok('3.22 Trois suppressions simultanées : une seule effective, aucune erreur interne', many.some(r => r.ok) && many.every(r => r.ok || r.code === 'aborted') && (await col('logs').where('action', '==', 'user_delete').get()).size === 1, many);
  const A = env.authenticatedContext('admin-uid', ADMIN.token).firestore(); await prepare();
  ok('3.23 Ancien appareil de l\'Administrateur, suppression directe : refusée, fiche et session intactes', !(await can(() => A.doc('users/k').delete())) && (await login('k', 'appareil0001')).ok === true);
  await env.cleanup();

  log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
