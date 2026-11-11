// Tests unitaires DIRECTS du modèle RVI phase 2 (assets/js/utils/rvi-engine.js :
// registre des bénéficiaires, configuration mensuelle) — pur Node, aucun
// navigateur, aucun réseau, aucun Firestore. Charge le VRAI fichier livré.
//   node tests/rvi_model_test.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const FILE = path.join(__dirname, '..', 'assets', 'js', 'utils', 'rvi-engine.js');
const sandbox = { window: {}, console, Intl, Date };
vm.createContext(sandbox);
new vm.Script(fs.readFileSync(FILE, 'utf8'), { filename: FILE }).runInContext(sandbox);
const R = sandbox.window.MX.Rvi;
let fails = 0, oks = 0;
function ok(label, cond, extra) { if (cond) { oks++; console.log('ok   ' + label + (extra ? ' — ' + extra : '')); } else { fails++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } }
const err = fn => { try { fn(); return null; } catch (e) { return e.code + ':' + e.message; } };
const C = { by: 'Kevin', at: '2026-11-11T10:00:00Z' };
const J = v => JSON.parse(JSON.stringify(v));

// ═══ 1. Création, ajout à partir d'un mois ═══
let b = R.applyBeneficiaryOp(null, { type: 'create', userId: 'u-jor', name: 'Jordan', from: '2026-11' }, C);
ok('1.1 Création : userId stable, nom, une période ouverte depuis novembre 2026, auteur tracé', b.userId === 'u-jor' && b.displayName === 'Jordan' && b.periods.length === 1 && b.periods[0].from === '2026-11' && !b.periods[0].to && b.periods[0].addedBy === 'Kevin');
const b2 = R.applyBeneficiaryOp(null, { type: 'create', userId: 'u-ama', name: 'Amaury', from: '2026-12', fromDate: '2026-12-15' }, C);
ok('1.2 Ajout à partir d\'un jour précis (15/12/2026)', b2.periods[0].from === '2026-12' && b2.periods[0].fromDate === '2026-12-15');
ok('1.3 Date de début hors du mois choisi : refusée', /date de début/.test(err(() => R.applyBeneficiaryOp(null, { type: 'create', userId: 'x', name: 'X', from: '2026-12', fromDate: '2026-11-30' }, C)) || ''));
ok('1.4 Inscrire deux fois la même personne : refusé', /déjà inscrite/.test(err(() => R.applyBeneficiaryOp(b, { type: 'create', userId: 'u-jor', name: 'Jordan', from: '2026-12' }, C)) || ''));
ok('1.5 Identifiant invalide ou nom vide : refusés', !!err(() => R.applyBeneficiaryOp(null, { type: 'create', userId: 'a/b', name: 'X', from: '2026-11' }, C)) && !!err(() => R.applyBeneficiaryOp(null, { type: 'create', userId: 'u1', name: ' ', from: '2026-11' }, C)));
ok('1.6 Date impossible (31/11) : refusée', !!err(() => R.applyBeneficiaryOp(null, { type: 'create', userId: 'u1', name: 'X', from: '2026-11', fromDate: '2026-11-31' }, C)));

// ═══ 2. Retrait sans perte d'historique, plusieurs périodes ═══
ok('2.1 Retrait sans motif : refusé', /motif/.test(err(() => R.applyBeneficiaryOp(b, { type: 'closePeriod', to: '2027-01', reason: '' }, C)) || ''));
let bc = R.applyBeneficiaryOp(b, { type: 'closePeriod', to: '2027-01', toDate: '2027-01-20', reason: 'Changement de poste' }, { by: 'Alban', at: '2027-01-20T09:00:00Z' });
ok('2.2 Retrait fin janvier 2027 : période FERMÉE (rien d\'effacé), motif et auteur conservés', bc.periods.length === 1 && bc.periods[0].to === '2027-01' && bc.periods[0].toDate === '2027-01-20' && bc.periods[0].reason === 'Changement de poste' && bc.periods[0].closedBy === 'Alban' && bc.periods[0].from === '2026-11');
ok('2.3 Retrait avant le début : refusé', !!err(() => R.applyBeneficiaryOp(b, { type: 'closePeriod', to: '2026-10', reason: 'x' }, C)));
ok('2.4 Retirer une personne déjà retirée : refusé', /Aucune participation/.test(err(() => R.applyBeneficiaryOp(bc, { type: 'closePeriod', to: '2027-02', reason: 'x' }, C)) || ''));
let br = R.applyBeneficiaryOp(bc, { type: 'addPeriod', from: '2027-04' }, C);
ok('2.5 Réinscription en avril 2027 : deuxième période, la première intacte', br.periods.length === 2 && br.periods[0].to === '2027-01' && br.periods[1].from === '2027-04' && !br.periods[1].to);
ok('2.6 Réinscription chevauchant la période close : refusée', /chevauchent/.test(err(() => R.applyBeneficiaryOp(bc, { type: 'addPeriod', from: '2027-01', fromDate: '2027-01-15' }, C)) || ''));
ok('2.7 Deuxième inscription alors qu\'une participation est en cours : refusée', /déjà en cours/.test(err(() => R.applyBeneficiaryOp(b, { type: 'addPeriod', from: '2027-02' }, C)) || ''));
const h = R.participationHistory(br);
ok('2.8 Historique lisible : 2 périodes, la première close avec motif, la seconde en cours', h.length === 2 && !h[0].open && h[0].reason === 'Changement de poste' && h[1].open);
ok('2.9 Participation par mois : déc. 2026 oui, fév. 2027 non, mai 2027 oui', R.registryActive(br, '2026-12') && !R.registryActive(br, '2027-02') && R.registryActive(br, '2027-05'));
ok('2.10 Plus de 50 périodes : refusé', !!err(() => R.normalizeBeneficiary({ userId: 'u', displayName: 'U', periods: Array.from({ length: 51 }, (_, i) => ({ from: (2030 + i) + '-01', to: (2030 + i) + '-01' })) })));

// ═══ 3. Changement de nom ═══
const bn = R.applyBeneficiaryOp(b, { type: 'rename', name: 'Jordan M.' }, C);
ok('3.1 Renommage : même userId, nouveau nom affiché, ancien nom conservé', bn.userId === 'u-jor' && bn.displayName === 'Jordan M.' && bn.knownNames.indexOf('Jordan') !== -1 && bn.knownNames.indexOf('Jordan M.') !== -1);
ok('3.2 Renommage : périodes inchangées', JSON.stringify(bn.periods) === JSON.stringify(b.periods));
const bn2 = R.applyBeneficiaryOp(bn, { type: 'rename', name: 'Jordan M.' }, C);
ok('3.3 Même nom : rien ne change (aucun doublon d\'ancien nom)', JSON.stringify(bn2) === JSON.stringify(bn));

// ═══ 4. Configuration mensuelle ═══
const cfg = { month: '2026-11', target: 70, sources: { checklist: true, interventions: true }, participants: [{ userId: 'u-jor', name: 'Jordan' }, { userId: 'u-dor', name: 'Dorian', fromDate: '2026-11-15' }] };
const n = R.normalizeConfig(cfg);
ok('4.1 Configuration valide : objectif 70, deux sources, 2 participants triés, état « open »', n.target === 70 && n.sources.checklist && n.sources.interventions && n.participants.map(p => p.name).join() === 'Dorian,Jordan' && n.status === 'open');
const bads = [
  ['objectif 101', { target: 101 }], ['objectif vide', { target: '' }], ['objectif à 2 décimales', { target: 70.25 }], ['mois invalide', { month: '2026-13' }],
  ['participant en double', { participants: [{ userId: 'a', name: 'A' }, { userId: 'a', name: 'A' }] }],
  ['date hors du mois', { participants: [{ userId: 'a', name: 'A', fromDate: '2026-12-01' }] }],
  ['fin avant début', { participants: [{ userId: 'a', name: 'A', fromDate: '2026-11-20', toDate: '2026-11-10' }] }],
];
ok('4.2 Refusés : ' + bads.map(x => x[0]).join(', '), bads.every(([, o]) => !!err(() => R.normalizeConfig(Object.assign({}, cfg, o)))));
ok('4.3 Objectif 72,5 % accepté (une décimale)', R.normalizeConfig(Object.assign({}, cfg, { target: 72.5 })).target === 72.5);
ok('4.4 Aucune source activée : accepté (le calcul affichera « Configuration incomplète »)', !err(() => R.normalizeConfig(Object.assign({}, cfg, { sources: {} }))));

// ═══ 5. Préremplissage du mois suivant ═══
const registry = [
  { userId: 'u-jor', displayName: 'Jordan', periods: [{ from: '2026-11' }] },
  { userId: 'u-dor', displayName: 'Dorian', periods: [{ from: '2026-11', to: '2026-11', reason: 'x' }] },
  { userId: 'u-ama', displayName: 'Amaury', periods: [{ from: '2026-12', fromDate: '2026-12-15' }] },
];
const dec = R.draftConfig('2026-12', registry, n);
ok('5.1 Décembre prérempli depuis novembre : objectif et sources repris', dec.target === 70 && dec.sources.checklist && dec.sources.interventions && dec.prefilledFrom === '2026-11');
ok('5.2 Participants proposés : Jordan reconduit, Dorian (retiré) absent, Amaury à partir du 15/12', dec.participants.map(p => p.userId).join() === 'u-jor,u-ama' && dec.participants[1].fromDate === '2026-12-15');
const first = R.draftConfig('2026-11', registry, null);
ok('5.3 Premier mois sans configuration précédente : objectif vide, aucune source (à saisir)', first.target === null && !first.sources.checklist && !first.sources.interventions && first.prefilledFrom === null);
const users = [{ id: 'u-jor', name: 'Jordan', role: 'technicien' }, { id: 'u-bry', name: 'Bryan', role: 'technicien' }, { id: 'u-kev', name: 'Kevin', role: 'responsable' }, { id: 'u-adm', name: 'Admin', role: 'admin' }];
const fresh = R.detectNewUsers(users, registry);
ok('5.4 Nouveaux utilisateurs détectés (Bryan, Kevin, Admin) : jamais sélectionnés par défaut', fresh.map(u => u.userId).sort().join() === 'u-adm,u-bry,u-kev' && fresh.every(u => u.selectedByDefault === false));
ok('5.5 … et absents du préremplissage', !dec.participants.some(p => ['u-bry', 'u-kev', 'u-adm'].indexOf(p.userId) !== -1));

// ═══ 6. Indépendance des mois, journal ═══
const novBefore = J(n);
const decEdited = R.normalizeConfig(Object.assign({}, dec, { target: 77, sources: { checklist: true, interventions: false } }));
ok('6.1 Modifier décembre ne modifie pas novembre (objets distincts)', JSON.stringify(n) === JSON.stringify(novBefore) && decEdited.target === 77 && n.target === 70);
const diff = R.configDiff(n, decEdited);
ok('6.2 Écart lisible pour le journal (objectif, source, participants)', diff.some(x => /objectif 70 % → 77 %/.test(x)) && diff.some(x => /Interventions désactivée/.test(x)) && diff.some(x => /^\+ Amaury/.test(x)) && diff.some(x => /^− Dorian/.test(x)), diff.join(' | '));
ok('6.3 Aucun écart : liste vide (aucune entrée de journal inutile)', R.configDiff(n, R.normalizeConfig(J(n))).length === 0);
ok('6.4 Création : écart depuis rien', R.configDiff(null, n).some(x => /objectif — → 70 %/.test(x)));
const input = J(br); R.applyBeneficiaryOp(input, { type: 'rename', name: 'Z' }, C);
ok('6.5 Opérations pures : l\'entrée n\'est jamais modifiée', JSON.stringify(input) === JSON.stringify(br));

console.log('\n' + oks + ' réussi(s), ' + fails + ' échec(s)');
console.log(fails ? fails + ' ÉCHEC(S)' : 'TOUS LES TESTS PASSENT');
process.exit(fails ? 1 : 0);
