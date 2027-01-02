// Tests des règles Firestore — SÉCURISATION PHASE A : anciennes alertes
// (triggered_alerts), notifications et fiches users. ÉMULATEUR uniquement
// (jamais la production) :
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/firestore_rules_alerts_notifications_users_test.js"
// Les données écrites sont EXACTEMENT celles de l'application :
// db.js:createTriggeredAlert / resolveTriggeredAlert / acknowledgeAlert
// (ancien moteur alerts-engine.js) ; db.js:createNotification /
// markNotificationRead / archiveNotification / deleteNotification ;
// settings.js / admin.js (fiches users). Les Cloud Functions écrivent avec
// l'Admin SDK (hors règles) : leurs notifications sont reproduites à
// l'identique (règles désactivées) puis manipulées par les destinataires.
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment, assertSucceeds, assertFails } = require('@firebase/rules-unit-testing');
const { serverTimestamp, arrayUnion, arrayRemove, deleteField } = require('firebase/firestore');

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
// Date UTC AAAA-MM-JJ décalée de n jours (les règles raisonnent en UTC ± 1 jour).
const dayKey = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

(async () => {
  console.log('\n--- 0. Garde-fou statique : aucune ancienne autorisation d\'écriture ouverte ---');
  const SRC = fs.readFileSync(RULES_PATH, 'utf8');
  for (const p of ['/triggered_alerts/r1_2026-11-13', '/notifications/n1', '/users/jordan']) {
    const g = openWriteGrants(SRC, p);
    ok('0.1 ' + p.split('/')[1] + ' : aucune écriture « if true » / « isAuthenticated() » applicable (bloc, doublon ou joker)' + (g.open.length ? ' → ' + g.open.join(' | ') : ''), g.open.length === 0);
    ok('0.2 ' + p.split('/')[1] + ' : un seul bloc de règles applicable (' + g.blocks + ')', g.blocks === 1);
  }

  const testEnv = await initializeTestEnvironment({
    projectId: 'demo-maintix-rules',
    firestore: { rules: SRC, host: '127.0.0.1', port: 8090 },
  });
  const NOW_S = Math.floor(Date.now() / 1000);
  const pin = (uid, role, userId) => testEnv.authenticatedContext(uid, { firebase: { sign_in_provider: 'custom' }, auth_time: NOW_S, role, userId });
  const kevin = pin('pinuser_kevin', 'responsable', 'kevin');
  const jordan = pin('pinuser_jordan', 'technicien', 'jordan');
  const dorian = pin('pinuser_dorian', 'technicien', 'dorian');
  const forged = pin('pinuser_jordan', 'responsable', 'jordan');      // claim falsifié, fiche technicien
  const demoted = pin('pinuser_ex', 'responsable', 'ex');             // ancien responsable rétrogradé
  const revoked = pin('pinuser_rev', 'technicien', 'rev');            // session révoquée
  const anon = testEnv.authenticatedContext('anon-uid', { firebase: { sign_in_provider: 'anonymous' } });
  const admin = testEnv.authenticatedContext('admin-uid', { email: 'admin@maintix.local', firebase: { sign_in_provider: 'password' }, mxAdmin: true });
  const fakeAdmin = testEnv.authenticatedContext('x-uid', { email: 'x@maintix.local', firebase: { sign_in_provider: 'password' } });
  const unauth = testEnv.unauthenticatedContext();
  const OUTSIDERS = [['session anonyme', anon], ['sans session', unauth], ['compte e-mail sans claim admin', fakeAdmin], ['session PIN révoquée', revoked]];
  const seed = async (p, data) => testEnv.withSecurityRulesDisabled(async (c) => { await c.firestore().doc(p).set(data); });
  const read = async (p) => { let v; await testEnv.withSecurityRulesDisabled(async (c) => { const s = await c.firestore().doc(p).get(); v = s.exists ? s.data() : null; }); return v; };
  await testEnv.clearFirestore();
  await seed('users/kevin', { name: 'Kevin', role: 'responsable', rank: 'responsable', color: '#123456' });
  await seed('users/jordan', { name: 'Jordan', role: 'technicien', rank: 'utilisateur', color: '#00aa00' });
  await seed('users/dorian', { name: 'Dorian', role: 'technicien', rank: 'utilisateur' });
  await seed('users/ex', { name: 'Ex', role: 'technicien', rank: 'utilisateur' });
  await seed('users/rev', { name: 'Rev', role: 'technicien', rank: 'utilisateur' });
  for (const u of ['kevin', 'jordan', 'dorian', 'ex']) await seed('users_private/' + u, { devices: { ['pinuser_' + u]: 1 } });
  await seed('users_private/rev', { devices: { pinuser_rev: 1 }, sessionsValidAfter: NOW_S + 100 });
  await seed('alert_rules/r1', { name: 'Checklist matin', level: 'important', active: true, conditions: [{ type: 'checklist_pct_below', slot: 'matin', threshold: 50 }] });
  await seed('alert_rules/r2', { name: 'Règle désactivée', level: 'info', active: false });
  await seed('alert_rules/r3', { name: 'Sans niveau', conditions: [{ type: 'missions_unassigned' }] });

  // ═══════════════════ A. ANCIENNES ALERTES (triggered_alerts) ═══════════════════
  const TODAY = dayKey(0);
  // Données exactes de alerts-engine.js:_fire → db.js:createTriggeredAlert.
  const fire = (ruleId, over) => Object.assign({
    ruleId, ruleName: ruleId === 'r1' ? 'Checklist matin' : ruleId === 'r3' ? 'Sans niveau' : 'Règle désactivée',
    level: ruleId === 'r1' ? 'important' : ruleId === 'r3' ? 'warning' : 'info',
    message: 'Checklist matin à 20 %', kind: ruleId === 'r3' ? 'missions' : 'checklist', location: ruleId === 'r3' ? '' : 'Matin',
    dateKey: TODAY, acknowledged: false,
  }, over || {});
  const TA = (ctx, id) => ctx.firestore().collection('triggered_alerts').doc(id);
  const create = (ctx, data, id) => TA(ctx, id || (data.ruleId + '_' + data.dateKey)).set(Object.assign({}, data, { status: 'active', ts: serverTimestamp() }), { merge: true });
  const resolve = (ctx, id) => TA(ctx, id).update({ status: 'resolved', resolvedAt: serverTimestamp() });
  const ack = (ctx, id) => TA(ctx, id).update({ acknowledged: true });

  console.log('\n--- A1. Ancien moteur : création, résolution, acquittement (sessions applicatives) ---');
  await check('A1.1 Technicien (moteur dans son navigateur) : créer l\'alerte d\'une règle existante', () => assertSucceeds(create(jordan, fire('r1'))));
  ok('A1.2 Document stable {ruleId}_{dateKey}, état actif, non acquitté', ((d) => d && d.status === 'active' && d.acknowledged === false && d.level === 'important')(await read('triggered_alerts/r1_' + TODAY)));
  await check('A1.3 Redéclenchement après le délai (même document, nouveau message)', () => assertSucceeds(create(dorian, fire('r1', { message: 'Checklist matin à 10 %' }))));
  await check('A1.4 Résolution automatique (condition levée)', () => assertSucceeds(resolve(jordan, 'r1_' + TODAY)));
  ok('A1.5 Alerte résolue, horodatée par le serveur', ((d) => d.status === 'resolved' && !!d.resolvedAt)(await read('triggered_alerts/r1_' + TODAY)));
  await check('A1.6 Réapparition après résolution : nouvelle occurrence (redevient active)', () => assertSucceeds(create(jordan, fire('r1'))));
  await check('A1.7 Acquittement par un technicien (tableau de bord)', () => assertSucceeds(ack(jordan, 'r1_' + TODAY)));
  await check('A1.8 Responsable : créer l\'alerte d\'une règle sans niveau (niveau « warning » du moteur)', () => assertSucceeds(create(kevin, fire('r3'))));
  await check('A1.9 Administrateur : redéclencher / acquitter', async () => { await assertSucceeds(create(admin, fire('r3', { message: 'x' }))); await assertSucceeds(ack(admin, 'r3_' + TODAY)); });
  await check('A1.10 Date locale en avance sur l\'UTC (France après minuit) acceptée', () => assertSucceeds(create(jordan, fire('r1', { dateKey: dayKey(1) }))));
  await check('A1.11 Lecture du jour (écouteur listenTriggeredAlerts) : technicien', () => assertSucceeds(jordan.firestore().collection('triggered_alerts').where('dateKey', '==', TODAY).orderBy('ts', 'desc').get()));
  await check('A1.12 Lecture inchangée : session anonyme et sans session', async () => { await assertSucceeds(TA(anon, 'r1_' + TODAY).get()); await assertSucceeds(TA(unauth, 'r1_' + TODAY).get()); });

  console.log('\n--- A2. Création / modification refusées hors session applicative ---');
  for (const [n, c] of OUTSIDERS) {
    await check('A2.1 ' + n + ' : créer une alerte (même valide) → refusé', () => assertFails(create(c, fire('r1', { dateKey: dayKey(-1) }))));
    await check('A2.2 ' + n + ' : modifier / résoudre / acquitter → refusé', async () => {
      await assertFails(create(c, fire('r1', { message: 'Faux' })));
      await assertFails(resolve(c, 'r1_' + TODAY));
      await assertFails(TA(c, 'r1_' + TODAY).update({ acknowledged: false }));
    });
    await check('A2.3 ' + n + ' : supprimer → refusé', () => assertFails(TA(c, 'r1_' + TODAY).delete()));
  }
  await check('A2.4 [C1 audit] Sans session : fausse alerte critique « ancien système » → refusé', () => assertFails(TA(unauth, 'fake').set({ ruleName: 'Alerte critique', level: 'critical', message: 'Faux', dateKey: TODAY, acknowledged: false, status: 'active' })));

  console.log('\n--- A3. Technicien connecté : impossible de fabriquer une alerte arbitraire ---');
  for (const [n, data, id] of [
    ['règle inexistante', fire('inconnue', { ruleName: 'Inventée' })],
    ['règle désactivée', fire('r2')],
    ['nom différent de la règle', fire('r1', { ruleName: 'Fuite de gaz' })],
    ['niveau différent de la règle (critique)', fire('r1', { level: 'critical' })],
    ['niveau inconnu', fire('r1', { level: 'apocalypse' })],
    ['identifiant ≠ {ruleId}_{dateKey}', fire('r1'), 'r1_autre'],
    ['date passée (J-3)', fire('r1', { dateKey: dayKey(-3) })],
    ['date future (J+3)', fire('r1', { dateKey: dayKey(3) })],
    ['date mal formée', fire('r1', { dateKey: '13/11/2026' })],
    ['catégorie inconnue', fire('r1', { kind: 'incendie' })],
    ['champ inconnu', fire('r1', { targetUserIds: ['dorian'] })],
    ['message trop long', fire('r1', { message: 'x'.repeat(1001) })],
    ['déjà acquittée à la création', fire('r1', { acknowledged: true })],
  ]) {
    await check('A3.1 Refusé : ' + n, () => assertFails(create(jordan, data, id)));
  }
  await check('A3.2 Refusé : horodatage fourni par le client', () => assertFails(TA(jordan, 'r3_' + dayKey(-1)).set(Object.assign(fire('r3', { dateKey: dayKey(-1) }), { status: 'active', ts: new Date('2020-01-01') }))));
  await check('A3.3 Refusé : création directement « résolue »', () => assertFails(TA(jordan, 'r3_' + dayKey(-1)).set(Object.assign(fire('r3', { dateKey: dayKey(-1) }), { status: 'resolved', ts: serverTimestamp() }))));
  await check('A3.4 Refusé : création avec resolvedAt', () => assertFails(TA(jordan, 'r3_' + dayKey(-1)).set(Object.assign(fire('r3', { dateKey: dayKey(-1) }), { status: 'active', ts: serverTimestamp(), resolvedAt: serverTimestamp() }))));

  console.log('\n--- A4. Champs interdits en modification ---');
  await seed('triggered_alerts/r1_' + dayKey(-2), Object.assign(fire('r1', { dateKey: dayKey(-2) }), { status: 'active', ts: new Date() }));
  const OLD = 'r1_' + dayKey(-2);
  for (const [n, upd] of [
    ['changer le message seul', { message: 'Réécrit' }],
    ['changer le niveau seul', { level: 'critical' }],
    ['changer la règle d\'origine', { ruleId: 'r3' }],
    ['changer la date', { dateKey: TODAY }],
    ['désacquitter (acknowledged → false) sans redéclenchement', { acknowledged: false }],
    ['résoudre avec une date client', { status: 'resolved', resolvedAt: new Date('2020-01-01') }],
    ['résoudre en changeant le message', { status: 'resolved', resolvedAt: serverTimestamp(), message: 'x' }],
    ['acquitter en changeant le niveau', { acknowledged: true, level: 'info' }],
    ['statut inconnu', { status: 'supprimee' }],
    ['ajouter un champ', { hack: 1 }],
  ]) {
    await check('A4.1 Technicien : ' + n + ' → refusé', () => assertFails(TA(jordan, OLD).update(upd)));
  }
  await check('A4.2 Redéclenchement d\'une alerte d\'un AUTRE jour (J-2) → refusé', () => assertFails(create(jordan, fire('r1', { dateKey: dayKey(-2) }))));
  await check('A4.3 Acquittement d\'une alerte d\'un autre jour : autorisé (acknowledged seul)', () => assertSucceeds(ack(jordan, OLD)));

  console.log('\n--- A5. Suppression ---');
  for (const [n, c] of [['technicien', jordan], ['claim responsable falsifié', forged], ['responsable rétrogradé', demoted]]) {
    await check('A5.1 ' + n + ' : supprimer une alerte → refusé', () => assertFails(TA(c, OLD).delete()));
  }
  await check('A5.2 Responsable : supprimer une alerte (clearTodayAlerts)', () => assertSucceeds(TA(kevin, OLD).delete()));
  await check('A5.3 Administrateur : supprimer une alerte', () => assertSucceeds(TA(admin, 'r3_' + TODAY).delete()));

  // ═══════════════════ B. NOTIFICATIONS ═══════════════════
  const NC = (ctx, id) => ctx.firestore().collection('notifications').doc(id);
  // Données exactes de db.js:createNotification (clé facultative retirée).
  const notif = (userId, over) => Object.assign({ type: 'message', title: '📩 Nouveau message', description: 'Bonjour', icon: '📩', author: 'Kevin', userId, read: false, archived: false, createdAt: serverTimestamp() }, over || {});

  console.log('\n--- B1. Création ---');
  for (const [n, c] of OUTSIDERS) {
    await check('B1.1 ' + n + ' : créer une notification → refusé', () => assertFails(NC(c, 'b1-' + n.length).set(notif('all'))));
  }
  await check('B1.2 [C2 audit] Sans session : fausse notification d\'alerte critique → refusé', () => assertFails(NC(unauth, 'fake').set({ userId: 'Dorian', type: 'alert', level: 'critical', title: 'Faux', read: false, archived: false })));
  await check('B1.3 Technicien : notification « pour tous » (annonce, stock faible, version)', () => assertSucceeds(NC(jordan, 'ann_1').set(notif('all'))));
  await check('B1.4 Technicien : notification personnelle d\'un collègue (intervention urgente assignée)', () => assertSucceeds(NC(jordan, 'int_urgent_1').set(notif('Dorian', { type: 'intervention', title: '🔧 Intervention urgente', icon: '🔧', author: 'Jordan' }))));
  await check('B1.5 Technicien : notification issue de MX.Notifs.push (niveau, données, icône nulle)', () => assertSucceeds(NC(jordan, 'push_1').set(notif('all', { type: 'alert', level: 'warning', icon: null, data: { url: '/?page=missions' } }))));
  await check('B1.6 Responsable : créer une notification', () => assertSucceeds(NC(kevin, 'sys_1').set(notif('all', { type: 'system' }))));
  await check('B1.7 Administrateur : créer une notification', () => assertSucceeds(NC(admin, 'sys_2').set(notif('all', { type: 'system' }))));
  for (const [n, d] of [
    ['créée déjà lue', notif('all', { read: true })],
    ['créée déjà archivée', notif('all', { archived: true })],
    ['date client', notif('all', { createdAt: new Date('2020-01-01') })],
    ['sans destinataire', (() => { const d = notif('all'); delete d.userId; return d; })()],
    ['destinataire vide', notif('')],
    ['champ inconnu (readBy pré-rempli)', notif('all', { readBy: ['dorian'] })],
    ['titre trop long', notif('all', { title: 'x'.repeat(301) })],
    ['données non structurées', notif('all', { data: 'texte' })],
  ]) {
    await check('B1.8 Technicien, schéma refusé : ' + n, () => assertFails(NC(jordan, 'bad').set(d)));
  }
  await check('B1.9 Une notification existante ne peut pas être écrasée (set sur une clé existante)', () => assertFails(NC(dorian, 'ann_1').set(notif('all', { title: 'Écrasée' }))));

  console.log('\n--- B2. Notification personnelle : seul le destinataire agit ---');
  await seed('notifications/p-jordan', Object.assign(notif('Jordan'), { createdAt: new Date() }));
  await seed('notifications/p-dorian', Object.assign(notif('Dorian'), { createdAt: new Date() }));
  await check('B2.1 Technicien : lire ses notifications (écouteur global, inchangé)', () => assertSucceeds(jordan.firestore().collection('notifications').orderBy('createdAt', 'desc').limit(150).get()));
  await check('B2.2 Technicien : marquer SA notification comme lue', () => assertSucceeds(NC(jordan, 'p-jordan').update({ read: true })));
  await check('B2.3 Technicien : archiver SA notification', () => assertSucceeds(NC(jordan, 'p-jordan').update({ archived: true })));
  await check('B2.4 Technicien : modifier le contenu de SA notification → refusé', () => assertFails(NC(jordan, 'p-jordan').update({ title: 'Modifié' })));
  await check('B2.5 Technicien : se réattribuer la notification d\'un collègue → refusé', () => assertFails(NC(jordan, 'p-dorian').update({ userId: 'Jordan' })));
  await check('B2.6 Technicien : marquer lue la notification d\'un collègue → refusé', () => assertFails(NC(jordan, 'p-dorian').update({ read: true })));
  await check('B2.7 Technicien : archiver la notification d\'un collègue → refusé', () => assertFails(NC(jordan, 'p-dorian').update({ archived: true })));
  await check('B2.8 Technicien : supprimer la notification personnelle d\'un collègue → refusé', () => assertFails(NC(jordan, 'p-dorian').delete()));
  await check('B2.9 Claim falsifié (même fiche) : supprimer la notification d\'un collègue → refusé', () => assertFails(NC(forged, 'p-dorian').delete()));
  for (const [n, c] of OUTSIDERS) {
    await check('B2.10 ' + n + ' : marquer lue / supprimer une notification → refusé', async () => { await assertFails(NC(c, 'p-dorian').update({ read: true })); await assertFails(NC(c, 'p-dorian').delete()); });
  }
  ok('B2.11 Notification du collègue intacte (non lue, non archivée)', ((d) => d && d.read === false && d.archived === false && d.userId === 'Dorian')(await read('notifications/p-dorian')));
  await check('B2.12 Destinataire : supprimer SA notification', () => assertSucceeds(NC(dorian, 'p-dorian').delete()));
  await check('B2.13 Administrateur : marquer lue / archiver une notification personnelle', () => assertSucceeds(NC(admin, 'int_urgent_1').update({ read: true, archived: true })));

  console.log('\n--- B3. Notification « pour tous » : état personnel, jamais celui des autres ---');
  await seed('notifications/all-1', Object.assign(notif('all'), { createdAt: new Date() }));
  await check('B3.1 Technicien : marquer « lue » pour tous (read: true) → refusé', () => assertFails(NC(jordan, 'all-1').update({ read: true })));
  await check('B3.2 Technicien : archiver pour tous (archived: true) → refusé', () => assertFails(NC(jordan, 'all-1').update({ archived: true })));
  await check('B3.3 Technicien : marquer lue POUR LUI (readBy += son identifiant)', () => assertSucceeds(NC(jordan, 'all-1').update({ readBy: arrayUnion('jordan') })));
  await check('B3.4 Technicien : marquer lue pour un collègue (readBy += dorian) → refusé', () => assertFails(NC(jordan, 'all-1').update({ readBy: arrayUnion('dorian') })));
  await check('B3.5 Collègue : marquer lue pour lui', () => assertSucceeds(NC(dorian, 'all-1').update({ readBy: arrayUnion('dorian') })));
  await check('B3.6 Technicien : retirer un collègue de readBy → refusé', () => assertFails(NC(jordan, 'all-1').update({ readBy: arrayRemove('dorian') })));
  await check('B3.7 Technicien : remplacer readBy par sa seule entrée → refusé', () => assertFails(NC(jordan, 'all-1').update({ readBy: ['jordan'] })));
  await check('B3.8 Technicien : s\'ajouter deux fois (gonfler la liste) → refusé', () => assertFails(NC(jordan, 'all-1').update({ readBy: ['jordan', 'dorian', 'jordan'] })));
  await check('B3.9 Technicien : archiver POUR LUI (archivedBy += son identifiant)', () => assertSucceeds(NC(jordan, 'all-1').update({ archivedBy: arrayUnion('jordan') })));
  await check('B3.10 Technicien : archiver pour un collègue → refusé', () => assertFails(NC(jordan, 'all-1').update({ archivedBy: arrayUnion('kevin') })));
  await check('B3.11 Administrateur : marquer lue pour lui (uid) ; pour un autre → refusé', async () => { await assertSucceeds(NC(admin, 'all-1').update({ readBy: arrayUnion('admin-uid') })); await assertFails(NC(admin, 'all-1').update({ readBy: arrayUnion('kevin') })); });
  await check('B3.12 Technicien : supprimer une notification « pour tous » → refusé', () => assertFails(NC(jordan, 'all-1').delete()));
  await check('B3.13 Claim responsable falsifié / responsable rétrogradé : supprimer → refusé', async () => { await assertFails(NC(forged, 'all-1').delete()); await assertFails(NC(demoted, 'all-1').delete()); });
  const a1 = await read('notifications/all-1');
  ok('B3.14 Données partagées intactes : read/archived inchangés, readBy = [jordan, dorian, admin-uid], archivedBy = [jordan]',
    a1.read === false && a1.archived === false && JSON.stringify(a1.readBy) === JSON.stringify(['jordan', 'dorian', 'admin-uid']) && JSON.stringify(a1.archivedBy) === JSON.stringify(['jordan']));
  await check('B3.15 Responsable : supprimer une notification « pour tous » (gestion)', () => assertSucceeds(NC(kevin, 'all-1').delete()));
  await check('B3.16 Administrateur : supprimer une notification', () => assertSucceeds(NC(admin, 'sys_1').delete()));

  console.log('\n--- B4. Notifications des Cloud Functions (Admin SDK) manipulées par leurs destinataires ---');
  // Reproduction exacte (règles désactivées = Admin SDK) de functions/index.js
  // (_cso_notifyOverconsumption) et functions/alerts-v2.js (notify).
  await seed('notifications/cso_overconsumption_m1_1', { type: 'counter', level: 'critical', title: 'Surconsommation — Eau', description: 'x', icon: '🚨', author: 'Maintix', userId: 'all', data: { meterId: 'm1' }, read: false, archived: false, createdAt: new Date() });
  await seed('notifications/supal_a1_Jordan', { userId: 'Jordan', type: 'alert', level: 'warning', title: '⚠️ Checklist', description: 'x', icon: '⚠️', author: 'Maintix', data: { alertId: 'a1' }, read: false, archived: false, createdAt: new Date() });
  await check('B4.1 Surconsommation (pour tous) : un technicien la marque lue pour lui', () => assertSucceeds(NC(jordan, 'cso_overconsumption_m1_1').update({ readBy: arrayUnion('jordan') })));
  await check('B4.2 Alerte v2 personnelle : son destinataire la marque lue puis l\'archive', async () => { await assertSucceeds(NC(jordan, 'supal_a1_Jordan').update({ read: true })); await assertSucceeds(NC(jordan, 'supal_a1_Jordan').update({ archived: true })); });
  await check('B4.3 Alerte v2 personnelle : un collègue ne peut pas la supprimer', () => assertFails(NC(dorian, 'supal_a1_Jordan').delete()));

  // ═══════════════════ C. FICHES USERS ═══════════════════
  const U = (ctx, id) => ctx.firestore().collection('users').doc(id);
  console.log('\n--- C1. Technicien : champs sensibles de SA fiche ---');
  for (const [n, upd] of [
    ['active', { active: false }], ['archived', { archived: true }], ['disabled', { disabled: true }], ['name', { name: 'Dorian' }],
    ['color', { color: '#ff0000' }], ['planningOrder', { planningOrder: 0 }], ['email', { email: 'x@y.z' }],
    ['name + pseudo ensemble (ancien enregistrement du profil)', { name: 'Jordan B', pseudo: 'JB' }],
  ]) {
    await check('C1.1 Technicien : modifier son propre champ « ' + n + ' » → refusé', () => assertFails(U(jordan, 'jordan').update(upd)));
  }
  await check('C1.2 Technicien : réactiver sa fiche archivée → refusé', async () => {
    await seed('users/dorian', { name: 'Dorian', role: 'technicien', rank: 'utilisateur', archived: true, active: false });
    await assertFails(U(dorian, 'dorian').update({ archived: false, active: true }));
  });
  await check('C1.3 Technicien : pseudo (profil) autorisé', () => assertSucceeds(U(jordan, 'jordan').update({ pseudo: 'Jo' })));
  await check('C1.4 Technicien : photo de profil (avatarUrl) ajoutée puis supprimée', async () => { await assertSucceeds(U(jordan, 'jordan').update({ avatarUrl: 'data:image/png;base64,AAAA' })); await assertSucceeds(U(jordan, 'jordan').update({ avatarUrl: '' })); });
  await check('C1.5 Technicien : pseudo trop long (> 60) → refusé', () => assertFails(U(jordan, 'jordan').update({ pseudo: 'x'.repeat(61) })));
  await check('C1.6 Technicien : nom inchangé renvoyé avec le pseudo (aucun champ sensible modifié) → autorisé', () => assertSucceeds(U(jordan, 'jordan').update({ name: 'Jordan', pseudo: 'Jordy' })));
  ok('C1.7 Fiche du technicien : nom, couleur intacts', ((d) => d.name === 'Jordan' && d.color === '#00aa00' && d.active === undefined && d.archived === undefined)(await read('users/jordan')));

  console.log('\n--- C2. Fiches des collègues ---');
  for (const [n, upd] of [['active', { active: false }], ['archived', { archived: true }], ['disabled', { disabled: true }], ['name', { name: 'Intrus' }], ['pseudo', { pseudo: 'x' }]]) {
    await check('C2.1 Technicien : modifier « ' + n + ' » d\'un collègue → refusé', () => assertFails(U(jordan, 'kevin').update(upd)));
  }
  for (const [n, c] of OUTSIDERS) {
    await check('C2.2 ' + n + ' : modifier une fiche → refusé', () => assertFails(U(c, 'jordan').update({ name: 'Intrus' })));
  }

  console.log('\n--- C3. Responsable / Administrateur : gestion conservée ---');
  await check('C3.1 Responsable : changer la couleur d\'un technicien, nom inchangé renvoyé (ancien appareil)', () => assertSucceeds(U(kevin, 'jordan').update({ name: 'Jordan', color: '#00bb00' })));
  await check('C3.2 Responsable : archiver / désactiver puis réactiver un technicien', async () => { await assertSucceeds(U(kevin, 'dorian').update({ archived: true, active: false, disabled: true })); await assertSucceeds(U(kevin, 'dorian').update({ archived: false, active: true, disabled: false })); });
  await check('C3.3 Responsable : ordre du planning (updateUserPlanningOrder)', () => assertSucceeds(U(kevin, 'jordan').update({ planningOrder: 3 })));
  await check('C3.4 Responsable : pseudo avec son nom inchangé (ancien enregistrement du profil)', () => assertSucceeds(U(kevin, 'kevin').update({ name: 'Kevin', pseudo: 'K' })));
  await check('C3.5 Administrateur : modifier l\'état d\'une fiche, nom inchangé renvoyé', () => assertSucceeds(U(admin, 'dorian').update({ name: 'Dorian', active: true })));
  await check('C3.6 Supprimer une fiche directement (ancien appareil) : refusé à tous, Administrateur compris (fonction deleteUser)', async () => { await seed('users/tmp', { name: 'Tmp', role: 'technicien' }); for (const c of [admin, kevin, jordan]) await assertFails(U(c, 'tmp').delete()); });
  // Nom et création : fonctions serveur uniquement (functions/user-names.js).
  for (const [n, c, own] of [['Technicien', jordan, 'jordan'], ['Responsable', kevin, 'kevin'], ['Administrateur', admin, 'dorian']]) {
    await check('C3.7 ' + n + ' : renommer une fiche (la sienne, une autre) → refusé', async () => { await assertFails(U(c, own).update({ name: 'Renommé' })); await assertFails(U(c, 'rev').update({ name: 'Renommé' })); });
    await check('C3.8 ' + n + ' : nom changé avec d\'autres champs, vidé, supprimé, d\'un autre type, ou fiche remplacée → refusé', async () => {
      await assertFails(U(c, 'rev').update({ name: 'Ancien nom', color: '#111111' }));
      await assertFails(U(c, 'rev').update({ name: '' }));
      await assertFails(U(c, 'rev').update({ name: deleteField() }));
      await assertFails(U(c, 'rev').update({ name: ['Rev'] }));
      await assertFails(U(c, 'rev').set({ name: 'Autre', role: 'technicien', rank: 'utilisateur' }));
      await assertFails(U(c, 'rev').update({ name: 'rev' }));
    });
    await check('C3.9 ' + n + ' : créer une fiche (« Nouveau » d\'un ancien appareil, nom libre) → refusé', async () => { await assertFails(U(c, 'n1').set({ name: 'Nouveau', role: 'technicien', planningOrder: 9 })); await assertFails(c.firestore().collection('users').add({ name: 'Paul', role: 'technicien' })); });
  }
  ok('C3.10 Nom intact après toutes ces tentatives', (await read('users/rev')).name === 'Rev');

  console.log('\n--- C4. Rôles et PIN : protections intactes ---');
  for (const [n, c, id] of [['technicien (sa fiche)', jordan, 'jordan'], ['responsable (un technicien)', kevin, 'jordan'], ['administrateur (navigateur)', admin, 'jordan']]) {
    await check('C4.1 ' + n + ' : écrire role / rank / roleId / pin → refusé', async () => {
      await assertFails(U(c, id).update({ role: 'responsable' }));
      await assertFails(U(c, id).update({ rank: 'responsable' }));
      await assertFails(U(c, id).update({ roleId: 'r-x' }));
      await assertFails(U(c, id).update({ pin: '1234' }));
    });
  }
  await check('C4.2 users_private : aucun accès navigateur (lecture / écriture)', async () => { await assertFails(jordan.firestore().doc('users_private/jordan').get()); await assertFails(admin.firestore().doc('users_private/jordan').set({ pin: 'x' })); });
  await check('C4.3 Lecture des fiches inchangée (sélecteur de profil avant le PIN)', () => assertSucceeds(unauth.firestore().collection('users').get()));
  await check('C4.4 Technicien : se renommer comme un collègue pour lire / supprimer ses notifications → bloqué dès le renommage', () => assertFails(U(jordan, 'jordan').update({ name: 'Kevin' })));

  console.log('\n--- D. Non-régression : collections voisines inchangées ---');
  await check('D.1 alert_rules : responsable écrit, technicien refusé (inchangé)', async () => { await assertSucceeds(kevin.firestore().doc('alert_rules/r1').update({ cooldownMin: 30 })); await assertFails(jordan.firestore().doc('alert_rules/r1').update({ cooldownMin: 1 })); });
  await check('D.2 cso_energy_alerts : inchangé', () => assertSucceeds(jordan.firestore().collection('cso_energy_alerts').doc('overconsumption_m1').get()));
  await check('D.3 config/alerts_v2 : technicien refusé (moteur v2 non modifiable)', () => assertFails(jordan.firestore().doc('config/alerts_v2').set({ enabled: true, updatedAt: serverTimestamp(), updatedBy: 'Jordan' })));

  await testEnv.cleanup();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
