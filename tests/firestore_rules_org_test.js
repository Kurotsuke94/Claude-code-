// Tests des règles Firestore — ORGANISATION RESPONSABLE (PR #6) :
// org_tasks, org_config, org_templates. ÉMULATEUR uniquement, données FICTIVES.
//
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/firestore_rules_org_test.js"
//
// Par défaut : firestore.rules dont les trois blocs org_* sont remplacés EN
// MÉMOIRE par tests/firestore_rules_org_candidate.rules (firestore.rules n'est
// pas modifié). MX_ORG_RULES=current : mêmes attentes sur les règles actuelles
// (les échecs montrent alors les accès ouverts).
//
// ATTENTION : l'émulateur n'applique PAS la limite de 20 lectures de règles par
// lot. La section 9 calcule le budget ; elle ne prouve rien sur la Production.
'use strict';
const fs = require('fs');
const path = require('path');
const { initializeTestEnvironment } = require('@firebase/rules-unit-testing');
const { serverTimestamp, arrayUnion, deleteField, setLogLevel } = require('firebase/firestore');
setLogLevel('silent'); // les refus attendus sont vérifiés ci-dessous, pas journalisés

const CURRENT = process.env.MX_ORG_RULES === 'current';
function orgRules(current) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'firestore.rules'), 'utf8').replace(/\r\n/g, '\n');
  if (current) return src;
  const from = src.indexOf('    // ── ORGANISATION RESPONSABLE ─'), to = src.indexOf('    // ── GESTION SEMAINE TECH — SHIFT_TEMPLATES');
  if (from < 0 || to < from) throw new Error('Blocs org_* introuvables dans firestore.rules');
  return src.slice(0, from) + fs.readFileSync(path.join(__dirname, 'firestore_rules_org_candidate.rules'), 'utf8').replace(/\r\n/g, '\n') + '\n' + src.slice(to);
}
module.exports = { orgRules };
if (require.main !== module) return;

let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else { oks++; console.log('ok   ' + label); } }
const DENIED = /permission[- _]denied|PERMISSION_DENIED|false for|evaluation error|Null value/i;
// Une erreur autre qu'un refus de règle n'est JAMAIS comptée comme un refus.
async function outcome(fn) { try { await fn(); return 'autorisé'; } catch (e) { return DENIED.test(String(e.code) + ' ' + e.message) ? 'refusé' : 'ERREUR ' + String(e.message).split('\n')[0]; } }
async function allow(label, fn) { const r = await outcome(fn); ok(label + ' → autorisé', r === 'autorisé', r); }
async function deny(label, fn) { const r = await outcome(fn); ok(label + ' → refusé', r === 'refusé', r); }

(async () => {
  const W = '2026_W53', NOW = Math.floor(Date.now() / 1000), DAY = 86400;
  const SRC = orgRules(CURRENT);
  const env = await initializeTestEnvironment({ projectId: 'demo-maintix-rules-org', firestore: { rules: SRC, host: '127.0.0.1', port: 8090 } });
  const pin = (id, role, x) => env.authenticatedContext('pinuser_' + id, Object.assign({ firebase: { sign_in_provider: 'custom' }, auth_time: NOW, role, userId: id }, x)).firestore();
  const DB = {
    'sans authentification': env.unauthenticatedContext().firestore(),
    'session anonyme': env.authenticatedContext('anon', { firebase: { sign_in_provider: 'anonymous' } }).firestore(),
    'compte e-mail sans droit administrateur': env.authenticatedContext('mail', { firebase: { sign_in_provider: 'password' } }).firestore(),
    admin: env.authenticatedContext('adm', { firebase: { sign_in_provider: 'password' }, mxAdmin: true }).firestore(),
    resp: pin('resp', 'responsable'), kevin: pin('kevin', 'technicien'), paul: pin('paul', 'technicien', { roleId: 'peintre' }),
    'technicien au jeton « responsable » périmé': pin('kevin', 'responsable'),
    'responsable rétrogradé': pin('retro', 'responsable'),
    'responsable supprimé (fiche effacée, session encore ouverte)': pin('parti', 'responsable'),
    'responsable aux sessions révoquées': pin('revoque', 'responsable'),
    'responsable, appareil déconnecté': pin('deco', 'responsable'),
    'responsable, session de plus de 30 jours': pin('vieux', 'responsable', { auth_time: NOW - 31 * DAY }),
    'responsable, appareil inconnu': pin('inconnu', 'responsable'),
    'technicien révoqué': pin('trev', 'technicien'),
  };
  const task = x => Object.assign({ title: 'Ronde', description: '', weekKey: W, dayId: 'lundi', slot: 'matin', type: 'unique', assignedTo: 'Kevin', priority: 'haute', done: false, status: 'todo', createdBy: 'Resp', isDefault: false, comments: [] }, x);
  const c0 = { text: 'premier', by: 'Jordan', ts: '2026-12-28T08:00:00Z' };
  const reset = () => env.withSecurityRulesDisabled(async ctx => {
    const d = ctx.firestore(); await env.clearFirestore();
    const U = { resp: ['Resp', 'responsable'], kevin: ['Kevin', 'technicien'], paul: ['Paul', 'technicien'], jordan: ['Jordan', 'technicien'], retro: ['Retro', 'technicien'], revoque: ['Rev', 'responsable'], deco: ['Deco', 'responsable'], vieux: ['Vieux', 'responsable'], inconnu: ['Inc', 'responsable'], trev: ['Kevin', 'technicien'] };
    for (const id in U) await d.doc('users/' + id).set({ name: U[id][0], role: U[id][1], rank: U[id][1] === 'responsable' ? 'responsable' : 'utilisateur' });
    for (const id of Object.keys(U).concat('parti')) if (id !== 'inconnu') await d.doc('users_private/' + id).set({ devices: { ['pinuser_' + id]: 1 }, sessionsValidAfter: id === 'revoque' || id === 'trev' ? NOW + 1 : 0, devicesValidAfter: id === 'deco' ? { pinuser_deco: NOW + 1 } : {} });
    await d.doc('users_private/inconnu').set({ devices: {} });
    await d.doc('org_tasks/seul').set(task()); await d.doc('org_tasks/liste').set(task({ assignedTo: ['Jordan', 'Kevin'], comments: [c0] }));
    await d.doc('org_tasks/collegue').set(task({ assignedTo: 'Jordan' })); await d.doc('org_tasks/collegues').set(task({ assignedTo: ['Jordan', 'Kevin Martin'] }));
    await d.doc('org_tasks/libre').set(task({ assignedTo: null })); await d.doc('org_tasks/faite').set(task({ done: true, doneBy: 'Jordan', assignedTo: ['Jordan', 'Kevin'] }));
    await d.doc('org_tasks/serie').set(task({ recurrence: 'daily', assignedTo: ['Jordan'] }));
    await d.doc('org_config/' + W).set({ seed: { v: 2 }, slotConfig: {} }); await d.doc('org_config/priorities').set({ levels: [] }); await d.doc('org_templates/m').set({ name: 'Lundi', tasks: [] });
  });
  const T = d => d.collection('org_tasks');
  const valider = me => ({ done: true, doneBy: me, doneAt: serverTimestamp() });

  console.log('\n--- 1. Sans droit : AUCUN accès aux trois collections ---');
  const none = Object.keys(DB).filter(k => !['admin', 'resp', 'kevin', 'paul', 'technicien au jeton « responsable » périmé'].includes(k));
  for (const who of none) {
    await reset(); const d = DB[who]; const got = [];
    const ops = { 'lire une tâche': () => T(d).doc('seul').get(), 'lister la semaine': () => T(d).where('weekKey', '==', W).get(), 'créer une tâche': () => T(d).doc('x').set(task()), 'modifier': () => T(d).doc('seul').update({ title: 'x' }), 'valider': () => T(d).doc('seul').update(valider('Kevin')), 'supprimer': () => T(d).doc('seul').delete(),
      'lire la configuration': () => d.doc('org_config/' + W).get(), 'écrire la configuration': () => d.doc('org_config/' + W).set({ closed: true }, { merge: true }), 'lire les modèles': () => d.collection('org_templates').get(), 'créer un modèle': () => d.collection('org_templates').add({ name: 'x' }), 'supprimer un modèle': () => d.doc('org_templates/m').delete() };
    for (const k in ops) { const r = await outcome(ops[k]); if (r !== 'refusé') got.push(k + ' : ' + r); }
    ok('1. ' + who + ' : 11 opérations refusées', got.length === 0, got.join(' ; '));
  }

  console.log('\n--- 2. Responsable (session PIN) et administrateur : usages de org-resp.js ---');
  for (const who of ['resp', 'admin']) {
    await reset(); const d = DB[who], n = '2. ' + who + ' : ';
    await allow(n + 'semaine complète', () => T(d).where('weekKey', '==', W).get());
    await allow(n + 'séries récurrentes', () => T(d).where('recurrence', 'in', ['daily', 'weekly', 'monthly']).get());
    await allow(n + 'historique (8 semaines)', () => T(d).where('weekKey', 'in', [W, '2026_W52']).get());
    await allow(n + 'plus ancienne semaine', () => T(d).where('weekKey', '<', W).orderBy('weekKey', 'desc').limit(1).get());
    await allow(n + 'créer (identifiant automatique)', () => T(d).add(task()));
    for (const id of ['seed_2026_W53_d0', 'seed_2026_W53_c_AbC123', 'dup_2027_W01_AbC123', 'AbC123_occ_2026-12-29']) await allow(n + 'créer « ' + id + ' »', () => T(d).doc(id).set({ weekKey: W, isException: true }, { merge: true }));
    await allow(n + 'modifier titre, affectations, jour', () => T(d).doc('seul').update({ title: 'Autre', assignedTo: ['Paul'], dayId: 'mardi' }));
    await allow(n + 'rouvrir une tâche', () => T(d).doc('faite').update({ done: false, status: 'todo', doneBy: null, doneAt: null, comment: null }));
    await allow(n + 'supprimer avec trace (lot)', () => { const b = d.batch(); b.delete(T(d).doc('seul')); b.set(d.doc('org_config/' + W), { removed: { 'c:x': { title: 'x' } } }, { merge: true }); return b.commit(); });
    await allow(n + 'transaction semaine + tâches', () => d.runTransaction(async tx => { await tx.get(d.doc('org_config/2027_W01')); await tx.get(T(d).doc('seed_2027_W01_d0')); tx.set(d.doc('org_config/2027_W01'), { copyRev: 1 }, { merge: true }); for (let i = 0; i < 7; i++) tx.set(T(d).doc('seed_2027_W01_d' + i), task({ weekKey: '2027_W01' })); }));
    await allow(n + 'priorités', () => d.doc('org_config/priorities').set({ levels: [{ id: 'haute' }] }));
    await allow(n + 'modèles : lire', () => d.collection('org_templates').get());
    await allow(n + 'modèles : créer', () => d.collection('org_templates').add({ name: 'x', tasks: [] }));
    await allow(n + 'modèles : supprimer', () => d.doc('org_templates/m').delete());
    await deny(n + 'supprimer une configuration', () => d.doc('org_config/' + W).delete());
    await deny(n + 'configuration au nom inattendu', () => d.doc('org_config/autre').set({ a: 1 }));
    await deny(n + 'identifiant de tâche piégé (injection)', () => T(d).doc("x');alert(1);('").set(task()));
    await deny(n + 'semaine invalide', () => T(d).doc('sem').set(task({ weekKey: 'demain' })));
  }

  console.log('\n--- 3. Technicien : lecture ---');
  await reset(); const K = DB.kevin;
  await allow('3.1 Sa tâche (nom seul)', () => T(K).doc('seul').get());
  await allow('3.2 Sa tâche partagée (liste)', () => T(K).doc('liste').get());
  await allow('3.3 Requête de « Mes missions » (nom seul)', () => T(K).where('assignedTo', '==', 'Kevin').where('weekKey', '==', W).get());
  await allow('3.4 Requête sur les tâches partagées (liste)', () => T(K).where('assignedTo', 'array-contains', 'Kevin').where('weekKey', '==', W).get());
  for (const [id, l] of [['collegue', 'd\'un collègue'], ['collegues', 'partagée sans lui (nom approchant « Kevin Martin »)'], ['libre', 'non affectée']]) await deny('3.5 Tâche ' + l, () => T(K).doc(id).get());
  await deny('3.6 Semaine complète', () => T(K).where('weekKey', '==', W).get());
  await deny('3.7 Tâches d\'un collègue', () => T(K).where('assignedTo', '==', 'Jordan').get());
  await deny('3.8 Tâches partagées d\'un collègue', () => T(K).where('assignedTo', 'array-contains', 'Jordan').get());
  await deny('3.9 Configuration', () => K.doc('org_config/' + W).get());
  await deny('3.10 Modèles', () => K.collection('org_templates').get());
  await allow('3.11 Peintre : même droit sur ses tâches', () => T(DB.paul).where('assignedTo', 'array-contains', 'Paul').get());

  console.log('\n--- 4. Technicien : validation ---');
  for (const id of ['seul', 'liste']) { await reset(); await allow('4.1 Valider en son nom (' + id + ')', () => T(K).doc(id).update(valider('Kevin'))); await deny('4.2 … puis valider de nouveau (' + id + ')', () => T(K).doc(id).update(valider('Kevin'))); }
  await reset();
  await deny('4.3 Valider au nom d\'un collègue affecté', () => T(K).doc('liste').update(valider('Jordan')));
  await deny('4.4 Valider la tâche d\'un collègue', () => T(K).doc('collegue').update(valider('Kevin')));
  await deny('4.5 Valider une tâche non affectée', () => T(K).doc('libre').update(valider('Kevin')));
  await deny('4.6 Reprendre la validation d\'un collègue', () => T(K).doc('faite').update(valider('Kevin')));
  await deny('4.7 Rouvrir une tâche', () => T(K).doc('faite').update({ done: false, doneBy: null, doneAt: null }));
  await deny('4.8 Date de validation choisie', () => T(K).doc('seul').update({ done: true, doneBy: 'Kevin', doneAt: new Date(2020, 1, 1) }));
  await deny('4.9 Valider sans signer', () => T(K).doc('seul').update({ done: true }));
  await deny('4.10 S\'ajouter à une tâche et la valider', () => T(K).doc('collegue').update(Object.assign({ assignedTo: ['Jordan', 'Kevin'] }, valider('Kevin'))));

  console.log('\n--- 5. Technicien : champs interdits (seuls, ou glissés dans une validation) ---');
  const forbidden = { title: 'x', description: 'x', assignedTo: ['Kevin'], weekKey: '2027_W01', dayId: 'mardi', priority: 'basse', category: 'x', type: 'hebdomadaire', status: 'done', createdBy: 'Kevin', order: 0, isDefault: true, seedRoot: 'x', defaultKey: 1, copiedFrom: 'x', recurrence: 'daily', isException: true, archivedFromActive: true, comment: 'x', responsable: 'Kevin', responsableId: 'kevin', itemType: 'note', duration: 5, role: 'responsable', inconnu: 1 };
  await reset(); const passed = [];
  for (const f in forbidden) { for (const [mode, upd] of [['seul', { [f]: forbidden[f] }], ['avec validation', Object.assign({ [f]: forbidden[f] }, valider('Kevin'))]]) { const r = await outcome(() => T(K).doc('liste').update(upd)); if (r !== 'refusé') passed.push(f + ' (' + mode + ') : ' + r); } }
  ok('5.1 ' + Object.keys(forbidden).length + ' champs × 2 : tous refusés', passed.length === 0, passed.join(' ; '));
  await deny('5.2 Effacer les affectations', () => T(K).doc('liste').update({ assignedTo: deleteField() }));
  await deny('5.3 Remplacer tout le document', () => T(K).doc('seul').set({ done: true, doneBy: 'Kevin', doneAt: serverTimestamp() }));
  await deny('5.4 Créer une tâche à son nom', () => T(K).doc('n').set(task()));
  await deny('5.5 Supprimer sa tâche', () => T(K).doc('seul').delete());
  await deny('5.6 Écrire la configuration', () => K.doc('org_config/' + W).set({ closed: true }, { merge: true }));
  await deny('5.7 Créer un modèle', () => K.collection('org_templates').add({ name: 'x' }));

  console.log('\n--- 6. Technicien : commentaire et créneau (mes-missions.js) ---');
  await reset(); const mine = { text: 'vu', by: 'Kevin', ts: '2026-12-31T08:00:00Z' };
  await allow('6.1 Ajouter un commentaire (liste non vide)', () => T(K).doc('liste').update({ comments: arrayUnion(mine) }));
  await allow('6.2 Premier commentaire (liste vide)', () => T(K).doc('seul').update({ comments: arrayUnion(mine) }));
  await env.withSecurityRulesDisabled(c => c.firestore().doc('org_tasks/seul').update({ comments: deleteField() }));
  await allow('6.2b Premier commentaire (champ absent, cas réel)', () => T(K).doc('seul').update({ comments: arrayUnion(mine) }));
  await deny('6.3 Commentaire signé d\'un collègue', () => T(K).doc('liste').update({ comments: arrayUnion({ text: 'x', by: 'Jordan', ts: '1' }) }));
  await deny('6.4 Réécrire le commentaire d\'un collègue', () => T(K).doc('liste').update({ comments: [{ text: 'falsifié', by: 'Jordan', ts: c0.ts }, mine, mine] }));
  await deny('6.5 Effacer les commentaires', () => T(K).doc('liste').update({ comments: [] }));
  await deny('6.6 Commentaire vide ou démesuré', () => T(K).doc('seul').update({ comments: arrayUnion({ text: 'x'.repeat(2001), by: 'Kevin', ts: '2' }) }));
  await allow('6.7 Changer le créneau', () => T(K).doc('seul').update({ slot: 'soir' }));
  await deny('6.8 Créneau inventé', () => T(K).doc('seul').update({ slot: 'nuit' }));

  console.log('\n--- 7. Rôle relu en direct ---');
  await reset(); const stale = DB['technicien au jeton « responsable » périmé'];
  await deny('7.1 Jeton « responsable » mais fiche technicien : semaine complète', () => T(stale).where('weekKey', '==', W).get());
  await deny('7.2 … supprimer', () => T(stale).doc('seul').delete());
  await deny('7.3 … configuration', () => stale.doc('org_config/' + W).get());
  await allow('7.4 Responsable avant rétrogradation', () => T(DB.resp).doc('seul').update({ title: 'a' }));
  await env.withSecurityRulesDisabled(c => c.firestore().doc('users/resp').update({ role: 'technicien', rank: 'utilisateur' }));
  await deny('7.5 Rétrogradé pendant sa session : refus dès la requête suivante', () => T(DB.resp).doc('seul').update({ title: 'b' }));
  await reset(); await env.withSecurityRulesDisabled(c => c.firestore().doc('users/resp').delete());
  await deny('7.6 Fiche supprimée pendant sa session : refus immédiat', () => T(DB.resp).doc('seul').update({ title: 'b' }));

  console.log('\n--- 8. Écouteurs temps réel ---');
  await reset();
  const listen = q => new Promise(r => { let off = () => {}; const t = setTimeout(() => { off(); r('muet'); }, 5000); off = q.onSnapshot({ includeMetadataChanges: true }, s => { if (s.metadata.fromCache) return; /* cache local de l'appareil : seule la réponse du serveur compte */ clearTimeout(t); setTimeout(() => off(), 0); r('ouvert ' + s.size); }, () => { clearTimeout(t); r('refusé'); }); });
  const L = async (l, q, want) => { const r = await listen(q); ok('8. ' + l + ' → ' + want, r === want, r); };
  await L('responsable, semaine', T(DB.resp).where('weekKey', '==', W), 'ouvert 7');
  await L('responsable, configuration', DB.resp.doc('org_config/' + W).firestore.collection('org_config'), 'ouvert 2');
  await L('technicien, ses tâches (nom seul)', T(K).where('assignedTo', '==', 'Kevin').where('weekKey', '==', W), 'ouvert 1');
  await L('technicien, ses tâches partagées', T(K).where('assignedTo', 'array-contains', 'Kevin').where('weekKey', '==', W), 'ouvert 2');
  await L('technicien, semaine complète', T(K).where('weekKey', '==', W), 'refusé');
  await L('session anonyme, semaine', T(DB['session anonyme']).where('weekKey', '==', W), 'refusé');

  console.log('\n--- 9. Budget de lectures des règles (CALCUL, pas une preuve) ---');
  const READS = 2, LIMIT = 20;
  const body = SRC.slice(SRC.indexOf('match /org_tasks/'), SRC.indexOf('match /org_config/'));
  if (!CURRENT) {
    ok('9.1 Écritures du responsable : session ET rôle actuel vérifiés (aucun affaiblissement)', (body.match(/isLiveResponsableOrAdmin\(\)/g) || []).length === 4 && !/orgClaim|isResponsableOrAdmin/.test(body));
    console.log('INFO 9.2 ' + READS + ' lectures par écriture, ' + LIMIT + ' par lot : ' + (LIMIT / READS) + ' écritures GARANTIES par lot pour un responsable PIN.');
    await reset(); const r = await outcome(() => { const b = DB.resp.batch(); for (let i = 0; i < 450; i++) b.set(T(DB.resp).doc('g' + i), task()); return b.commit(); });
    console.log('INFO 9.3 Lot de 450 dans l\'émulateur : ' + r + ' — NON PROBANT : la limite n\'y est pas appliquée.');
  }
  await env.cleanup();
  console.log('\n' + (CURRENT ? '[RÈGLES ACTUELLES] ' : '[RÈGLES CANDIDATES] ') + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR', e); process.exit(1); });
