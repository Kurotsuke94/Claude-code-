// Tests unitaires DIRECTS du moteur RVI (assets/js/utils/rvi-engine.js) — pur
// Node, aucun navigateur, aucun réseau, aucun Firestore. Charge le VRAI fichier
// livré (IIFE navigateur, window.MX.Rvi) dans un contexte vm isolé.
//   node tests/rvi_engine_test.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const FILE = path.join(__dirname, '..', 'assets', 'js', 'utils', 'rvi-engine.js');
const sandbox = { window: {}, console, Intl, Date };
vm.createContext(sandbox);
new vm.Script(fs.readFileSync(FILE, 'utf8'), { filename: FILE }).runInContext(sandbox);
const R = sandbox.window.MX && sandbox.window.MX.Rvi;
if (!R) { console.error('window.MX.Rvi non exporté'); process.exit(1); }

let fails = 0, oks = 0;
function ok(label, cond, extra) { if (cond) { oks++; console.log('ok   ' + label + (extra ? ' — ' + extra : '')); } else { fails++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } }
const J = v => JSON.parse(JSON.stringify(v));
const near = (a, b) => typeof a === 'number' && Math.abs(a - b) < 1e-9;

// ── Données de test (fictives) ──
const USERS = [
  { id: 'u-kev', name: 'Kevin', role: 'responsable' },
  { id: 'u-jor', name: 'Jordan', role: 'technicien' },
  { id: 'u-dor', name: 'Dorian', role: 'technicien' },
  { id: 'u-bry', name: 'Bryan', role: 'technicien' },
  { id: 'u-ama', name: 'Amaury', role: 'technicien' },
];
const REG = [
  { userId: 'u-jor', displayName: 'Jordan', knownNames: ['Jordan'], periods: [{ from: '2026-11' }] },
  { userId: 'u-dor', displayName: 'Dorian', knownNames: ['Dorian'], periods: [{ from: '2026-11' }] },
  { userId: 'u-bry', displayName: 'Bryan', knownNames: ['Bryan'], periods: [{ from: '2026-11' }] },
];
const ALL3 = [{ userId: 'u-jor' }, { userId: 'u-dor' }, { userId: 'u-bry' }];
let seq = 0;
// Poste : tâches données sous forme 'x' (cochée) / 'o' (non cochée).
function post(owner, ticks, extra) {
  const u = USERS.find(x => x.id === owner);
  const id = 'i' + (++seq);
  return Object.assign({ id, name: 'Matin', userId: owner || null, userName: u ? u.name : '', tasks: ticks.split('').map((c, k) => ({ id: id + '-t' + k, text: 'Mission ' + k, done: c === 'x' })) }, extra || {});
}
const week = (weekKey, days) => ({ weekKey, days });
const base = (o) => Object.assign({ month: '2026-11', config: { target: 70, sources: { checklist: true, interventions: false } }, users: USERS, registry: REG, participants: ALL3, weeks: [], interventions: [], missionDecisions: [], interventionDecisions: [], today: '2026-12-31' }, o);
const P = (res, id) => res.participants.find(p => p.userId === id);

// ═══ 0. Dates ═══
ok('0.1 Semaine ISO : 2026_W46 lundi = 09/11/2026, 2026_W44 dimanche = 01/11/2026', R.dateForWeekDay('2026_W46', 'lundi') === '2026-11-09' && R.dateForWeekDay('2026_W44', 'dimanche') === '2026-11-01');
ok('0.2 Semaines de novembre 2026 : W44 → W49', R.weeksOfMonth('2026-11').join(',') === '2026_W44,2026_W45,2026_W46,2026_W47,2026_W48,2026_W49', R.weeksOfMonth('2026-11').join(','));
ok('0.3 Janvier 2027 commence en 2026_W53', R.weeksOfMonth('2027-01')[0] === '2026_W53', R.weeksOfMonth('2027-01')[0]);
ok('0.4 Clôture à 23:30 UTC le 30/11 = 01/12 en heure de Paris', R.parisDate('2026-11-30T23:30:00Z') === '2026-12-01' && R.parisDate({ seconds: Date.UTC(2026, 10, 30, 22, 30) / 1000 }) === '2026-11-30');

// ═══ 1. Une seule source (Checklist) ═══
let r = R.computeMonth(base({ weeks: [week('2026_W45', { lundi: [post('u-jor', 'xxxo')], mardi: [post('u-dor', 'xxoo')] })] }));
ok('1.1 Checklist seule : Jordan 3/4 = 75 % → atteint (objectif 70)', near(P(r, 'u-jor').rate, 75) && P(r, 'u-jor').status === R.STATUS.REACHED);
ok('1.2 Dorian 2/4 = 50 % → non atteint', near(P(r, 'u-dor').rate, 50) && P(r, 'u-dor').status === R.STATUS.NOT_REACHED);
ok('1.3 Bryan (participant sans mission) : « Données insuffisantes », taux null (jamais 0 %)', P(r, 'u-bry').status === R.STATUS.INSUFFICIENT && P(r, 'u-bry').rate === null && R.formatRate(P(r, 'u-bry').rate, 70) === '—');
ok('1.4 Équipe : 1 atteint sur 2 évalués, 1 en données insuffisantes ; taux global 5/8', r.team.reached === 1 && r.team.scored === 2 && r.team.insufficient === 1 && near(r.team.rate, 62.5));

// ═══ 2. Deux sources : total des réussites / total des éligibles ═══
const ivs = (n, ok, who, extra) => Array.from({ length: n }, (_, k) => Object.assign({ id: 'iv-' + who + '-' + ok + '-' + k + '-' + (++seq), title: 'Intervention', status: ok ? 'terminee' : 'en_cours', assignedTo: [who], endDate: '2026-11-1' + (k % 9) }, extra || {}));
r = R.computeMonth(base({ config: { target: 70, sources: { checklist: true, interventions: true } }, weeks: [week('2026_W45', { lundi: [post('u-jor', 'xxxxxxxxoo')] })], interventions: ivs(1, true, 'Jordan').concat(ivs(3, false, 'Jordan')) }));
const jr = P(r, 'u-jor');
ok('2.1 Deux sources : (8 + 1) / (10 + 4) = 64,29 % (et non (80 + 25) / 2 = 52,5 %)', near(jr.rate, 900 / 14) && jr.checklist.success === 8 && jr.interventions.success === 1 && jr.eligible === 14);
// Exemple du rapport : 112 + 28 sur 136 + 46.
const many = (owner, n, ok) => post(owner, (ok ? 'x' : 'o').repeat(n));
r = R.computeMonth(base({ config: { target: 70, sources: { checklist: true, interventions: true } },
  weeks: [week('2026_W45', { lundi: [many('u-jor', 112, true), many('u-jor', 24, false)] })],
  interventions: ivs(28, true, 'Jordan').concat(ivs(18, false, 'Jordan')) }));
ok('2.2 Pondération par les volumes : (112 + 28) / (136 + 46) = 76,92 % → atteint', near(P(r, 'u-jor').rate, 14000 / 182) && P(r, 'u-jor').status === R.STATUS.REACHED, R.formatRate(P(r, 'u-jor').rate, 70));
r = R.computeMonth(base({ config: { target: 77, sources: { checklist: true, interventions: false } }, weeks: [week('2026_W45', { lundi: [many('u-jor', 120, true), many('u-jor', 30, false)] })], interventions: ivs(5, false, 'Jordan') }));
ok('2.3 Décembre-type « Checklist seule » : interventions présentes IGNORÉES (120/150 = 80 %)', near(P(r, 'u-jor').rate, 80) && P(r, 'u-jor').interventions.eligible === 0 && !P(r, 'u-jor').interventions.enabled);
r = R.computeMonth(base({ config: { target: 70, sources: { checklist: false, interventions: true } }, weeks: [week('2026_W45', { lundi: [post('u-jor', 'xxxx')] })], interventions: ivs(1, true, 'Jordan').concat(ivs(1, false, 'Jordan')) }));
ok('2.4 Interventions seules : 1/2 = 50 %, missions ignorées', near(P(r, 'u-jor').rate, 50) && P(r, 'u-jor').checklist.eligible === 0);

// ═══ 3. Aucune source / aucune donnée / aucun bénéficiaire ═══
r = R.computeMonth(base({ config: { target: 70, sources: { checklist: false, interventions: false } }, weeks: [week('2026_W45', { lundi: [post('u-jor', 'xx')] })] }));
ok('3.1 Aucune source activée : « Configuration incomplète » pour tous et pour l\'équipe, aucun taux', r.status === R.STATUS.CONFIG_INCOMPLETE && r.participants.every(p => p.status === R.STATUS.CONFIG_INCOMPLETE && p.rate === null) && r.team.rate === null);
r = R.computeMonth(base({}));
ok('3.2 Aucun élément éligible : « Données insuffisantes » (équipe et personnes), jamais 0 %', r.status === R.STATUS.INSUFFICIENT && r.participants.every(p => p.status === R.STATUS.INSUFFICIENT && p.rate === null) && r.team.rate === null);
r = R.computeMonth(base({ participants: [], weeks: [week('2026_W45', { lundi: [post('u-jor', 'xx')] })] }));
ok('3.3 Aucun bénéficiaire : « Aucun bénéficiaire », missions listées « hors dispositif »', r.status === R.STATUS.NO_BENEFICIARY && r.participants.length === 0 && r.excluded.filter(x => x.excluded === R.EXCLUDED.OUT_OF_SCHEME).length === 2);

// ═══ 4. Mission non attribuée, hors dispositif, doublon, mois ═══
const unas = post(null, 'xxxxx'); unas.userName = '';
r = R.computeMonth(base({ weeks: [week('2026_W45', { jeudi: [unas, post('u-jor', 'xo')] })] }));
ok('4.1 Missions d\'un poste NON attribué : exclues (5 « non-attribuee »), comptées pour personne', r.excluded.filter(x => x.excluded === R.EXCLUDED.UNASSIGNED).length === 5 && r.team.checklist.eligible === 2);
r = R.computeMonth(base({ weeks: [week('2026_W45', { lundi: [post('u-kev', 'xxxx'), post('u-jor', 'xo')] })] }));
ok('4.2 Kevin (responsable, non sélectionné) : missions « hors dispositif », hors des totaux d\'équipe', r.excluded.filter(x => x.excluded === R.EXCLUDED.OUT_OF_SCHEME && x.userId === 'u-kev').length === 4 && r.team.checklist.eligible === 2 && !P(r, 'u-kev'));
const dupPost = post('u-jor', 'xo');
r = R.computeMonth(base({ weeks: [week('2026_W45', { lundi: [dupPost, J(dupPost)] })] }));
ok('4.3 Même mission présente deux fois (même clé) : comptée UNE fois, doublon signalé', P(r, 'u-jor').checklist.eligible === 2 && r.excluded.filter(x => x.excluded === R.EXCLUDED.DUPLICATE).length === 2 && r.anomalies.some(a => a.type === 'mission-en-double'));
const reused = post('u-jor', 'x');
const reused2 = J(reused); reused2.tasks[0].done = false;
r = R.computeMonth(base({ weeks: [week('2026_W45', { lundi: [reused] }), week('2026_W46', { lundi: [reused2] })] }));
ok('4.4 Même identifiant de tâche dans deux semaines (copie de semaine) : deux missions distinctes', P(r, 'u-jor').checklist.eligible === 2 && P(r, 'u-jor').checklist.success === 1);
r = R.computeMonth(base({ weeks: [week('2026_W44', { vendredi: [post('u-jor', 'oooo')], dimanche: [post('u-jor', 'x')] })] }));
ok('4.5 Semaine à cheval : seuls les jours de novembre comptent (W44 : dimanche 01/11 seulement)', P(r, 'u-jor').checklist.eligible === 1 && P(r, 'u-jor').checklist.items[0].date === '2026-11-01');
const custom = post('u-jor', 'xx', { name: 'Rose', role: 'custom', templateId: 'custom:rose' });
r = R.computeMonth(base({ weeks: [week('2026_W45', { samedi: [custom] })] }));
ok('4.6 Horaire personnalisé : compté comme un poste (titulaire par userId)', P(r, 'u-jor').checklist.success === 2 && P(r, 'u-jor').checklist.items[0].poste === 'Rose');

// ═══ 5. Vérification responsable ═══
const pv = post('u-jor', 'xxoo');
const k = i => '2026_W45|lundi|' + pv.id + '|' + pv.tasks[i].id;
r = R.computeMonth(base({ weeks: [week('2026_W45', { lundi: [pv] })], missionDecisions: [
  { key: k(1), decision: 'not_done', reason: 'Cochée, non faite (contrôle du 06/11)', by: 'Kevin', at: '2026-11-06T10:00:00Z', doneSeen: true },
  { key: k(2), decision: 'confirmed', by: 'Kevin', at: '2026-11-06T10:00:00Z', doneSeen: false },
  { key: k(3), decision: 'neutralized', reason: 'Accès impossible (travaux)', by: 'Kevin', at: '2026-11-06T10:00:00Z' },
] }));
const it = i => P(r, 'u-jor').checklist.items.find(x => x.taskId === pv.tasks[i].id);
ok('5.1 Cochée sans décision : « cochée non vérifiée », réussie, non vérifiée', it(0).state === R.MISSION_STATE.CHECKED_UNVERIFIED && it(0).success && !it(0).verified);
ok('5.2 Cochée mais déclarée NON RÉALISÉE (motif) : non réussie, la décision prime', it(1).state === R.MISSION_STATE.DECLARED_NOT_DONE && !it(1).success && it(1).verified && /non faite/.test(it(1).reason));
ok('5.3 Non cochée mais CONFIRMÉE réalisée : réussie (oubli de coche corrigé)', it(2).state === R.MISSION_STATE.CONFIRMED_DONE && it(2).success && it(2).verified);
ok('5.4 Neutralisée (motif) : retirée des éligibles, listée avec son motif', !it(3) && r.excluded.some(x => x.excluded === R.EXCLUDED.NEUTRALIZED && x.reason === 'Accès impossible (travaux)'));
ok('5.5 Résultat : 2 réussies / 3 éligibles ; 2 vérifiées, 1 non vérifiée', P(r, 'u-jor').checklist.success === 2 && P(r, 'u-jor').checklist.eligible === 3 && P(r, 'u-jor').checklist.verified === 2 && P(r, 'u-jor').checklist.unverified === 1);
const pv2 = post('u-jor', 'o');
const k2 = '2026_W45|mardi|' + pv2.id + '|' + pv2.tasks[0].id;
r = R.computeMonth(base({ weeks: [week('2026_W45', { mardi: [pv2] })], missionDecisions: [
  { key: k2, decision: 'neutralized', reason: '', by: 'Kevin', at: '2026-11-06T09:00:00Z' },
  { key: k2, decision: 'not_done', reason: 'Non faite', by: 'Kevin', at: '2026-11-06T09:00:00Z', revoked: true },
] }));
ok('5.6 Neutralisation SANS motif : ignorée et signalée ; décision annulée ignorée ; la coche compte', P(r, 'u-jor').checklist.eligible === 1 && P(r, 'u-jor').checklist.items[0].state === R.MISSION_STATE.UNCHECKED_UNVERIFIED && r.anomalies.some(a => a.type === 'decision-sans-motif'));
r = R.computeMonth(base({ weeks: [week('2026_W45', { mardi: [pv2] })], missionDecisions: [
  { key: k2, decision: 'not_done', reason: 'Non faite', by: 'Kevin', at: '2026-11-06T09:00:00Z', doneSeen: false },
  { key: k2, decision: 'confirmed', by: 'Alban', at: '2026-11-07T09:00:00Z', doneSeen: false },
] }));
ok('5.7 Historique : la décision la PLUS RÉCENTE l\'emporte (confirmée par Alban le 07/11)', P(r, 'u-jor').checklist.items[0].state === R.MISSION_STATE.CONFIRMED_DONE && P(r, 'u-jor').checklist.items[0].decidedBy === 'Alban');
const pv3 = post('u-jor', 'x');
r = R.computeMonth(base({ weeks: [week('2026_W45', { mardi: [pv3] })], missionDecisions: [{ key: '2026_W45|mardi|' + pv3.id + '|' + pv3.tasks[0].id, decision: 'confirmed', by: 'Kevin', at: '2026-11-06T09:00:00Z', doneSeen: false }] }));
ok('5.8 Coche modifiée APRÈS la vérification : signalée (tickChangedAfterDecision)', P(r, 'u-jor').checklist.items[0].tickChangedAfterDecision === true);

// ═══ 6. Interventions ═══
const IV = [
  { id: 'iv-multi', title: 'Fuite chaufferie', status: 'terminee', assignedTo: ['Jordan', 'Dorian'], endDate: '2026-11-05' },
  { id: 'iv-ann', title: 'Annulée', status: 'annulee', assignedTo: ['Jordan'], endDate: '2026-11-06' },
  { id: 'iv-trash', title: 'Corbeille', status: 'terminee', assignedTo: ['Jordan'], endDate: '2026-11-06', inTrash: true },
  { id: 'iv-open-nodate', title: 'Ouverte sans échéance', status: 'a_prendre_en_charge', assignedTo: ['Jordan'] },
  { id: 'iv-imm', title: 'Immédiate', status: 'terminee', assignedTo: ['Jordan'], completedAt: '2026-11-30T23:30:00Z' },
  { id: 'iv-imm2', title: 'Immédiate du 30/11', status: 'terminee', assignedTo: ['Jordan'], completedAt: '2026-11-30T22:30:00Z' },
  { id: 'iv-late', title: 'En retard', status: 'en_pause', assignedTo: ['Dorian'], endDate: '2026-11-08' },
  { id: 'iv-fut', title: 'Échéance future', status: 'en_cours', assignedTo: ['Dorian'], endDate: '2026-11-25' },
  { id: 'iv-twice', title: 'Nom en double', status: 'terminee', assignedTo: ['Bryan', 'Bryan'], endDate: '2026-11-04' },
  { id: 'iv-nc', title: 'Non conforme', status: 'terminee', assignedTo: ['Bryan'], endDate: '2026-11-04' },
  { id: 'iv-oct', title: 'Octobre', status: 'terminee', assignedTo: ['Jordan'], endDate: '2026-10-30' },
  { id: 'iv-none', title: 'Sans technicien', status: 'en_cours', assignedTo: [], endDate: '2026-11-03' },
];
const cfgI = { target: 70, sources: { checklist: false, interventions: true } };
r = R.computeMonth(base({ config: cfgI, interventions: IV, today: '2026-11-11', interventionDecisions: [{ interventionId: 'iv-nc', decision: 'non_conforme', reason: 'Reprise nécessaire', by: 'Kevin', at: '2026-11-05T08:00:00Z' }] }));
ok('6.1 Multi-techniciens : « Fuite chaufferie » comptée pour Jordan ET pour Dorian', P(r, 'u-jor').interventions.items.some(x => x.interventionId === 'iv-multi' && x.multi) && P(r, 'u-dor').interventions.items.some(x => x.interventionId === 'iv-multi'));
ok('6.2 … et UNE seule fois dans les totaux d\'équipe', r.team.interventions.eligible === new Set(r.participants.flatMap(p => p.interventions.items.map(x => x.interventionId))).size);
ok('6.3 Annulée, corbeille, ouverte sans échéance : exclues avec leur motif', ['iv-ann:annulee', 'iv-trash:corbeille', 'iv-open-nodate:mois-indeterminable'].every(s => r.excluded.some(x => x.interventionId + ':' + x.excluded === s)));
ok('6.4 Intervention immédiate : mois = clôture en heure de Paris (30/11 23:30 UTC → décembre)', !P(r, 'u-jor').interventions.items.some(x => x.interventionId === 'iv-imm') && P(r, 'u-jor').interventions.items.some(x => x.interventionId === 'iv-imm2'));
ok('6.5 En pause, échéance passée : éligible NON réussie ; échéance future non terminée : pas encore due', P(r, 'u-dor').interventions.items.some(x => x.interventionId === 'iv-late' && !x.success) && r.excluded.some(x => x.interventionId === 'iv-fut' && x.excluded === R.EXCLUDED.NOT_YET_DUE));
ok('6.6 Même nom inscrit deux fois : comptée une fois pour Bryan', P(r, 'u-bry').interventions.items.filter(x => x.interventionId === 'iv-twice').length === 1);
ok('6.7 Terminée mais déclarée « non conforme » (motif) : non réussie', P(r, 'u-bry').interventions.items.some(x => x.interventionId === 'iv-nc' && !x.success && x.decision === 'non_conforme'));
ok('6.8 Échéance en octobre : absente de novembre ; sans technicien : exclue « non-attribuee »', !r.participants.some(p => p.interventions.items.some(x => x.interventionId === 'iv-oct')) && r.excluded.some(x => x.interventionId === 'iv-none' && x.excluded === R.EXCLUDED.UNASSIGNED));
const rc = R.computeMonth(base({ config: cfgI, interventions: IV, today: '2026-11-11', closing: true }));
ok('6.9 À la clôture : l\'intervention à échéance future non terminée devient éligible non réussie', P(rc, 'u-dor').interventions.items.some(x => x.interventionId === 'iv-fut' && !x.success));
ok('6.10 Totaux : Jordan 2/2 (multi + immédiate du 30/11), Dorian 1/2, Bryan 1/2', P(r, 'u-jor').interventions.success === 2 && P(r, 'u-jor').interventions.eligible === 2 && P(r, 'u-dor').interventions.success === 1 && P(r, 'u-dor').interventions.eligible === 2 && P(r, 'u-bry').interventions.success === 1 && P(r, 'u-bry').interventions.eligible === 2,
  [P(r, 'u-jor'), P(r, 'u-dor'), P(r, 'u-bry')].map(p => p.name + ' ' + p.interventions.success + '/' + p.interventions.eligible).join(', '));

// ═══ 7. Participation en cours de mois ═══
const parts7 = [{ userId: 'u-jor', fromDate: '2026-11-15' }, { userId: 'u-dor', toDate: '2026-11-10' }];
r = R.computeMonth(base({ participants: parts7, weeks: [week('2026_W45', { mardi: [post('u-jor', 'oooo'), post('u-dor', 'xx')] }), week('2026_W47', { mardi: [post('u-jor', 'xx'), post('u-dor', 'oooo')] })] }));
ok('7.1 Début le 15/11 : missions du 03/11 « hors période » (non pénalisantes) ; 2/2 après', P(r, 'u-jor').checklist.eligible === 2 && near(P(r, 'u-jor').rate, 100) && r.excluded.filter(x => x.userId === 'u-jor' && x.excluded === R.EXCLUDED.OUT_OF_PERIOD).length === 4);
ok('7.2 Fin le 10/11 : missions du 17/11 hors période', P(r, 'u-dor').checklist.eligible === 2 && r.excluded.filter(x => x.userId === 'u-dor' && x.excluded === R.EXCLUDED.OUT_OF_PERIOD).length === 4);

// ═══ 8. Missions pas encore dues ═══
r = R.computeMonth(base({ today: '2026-11-11', weeks: [week('2026_W46', { mardi: [post('u-jor', 'xo')], mercredi: [post('u-jor', 'oo')], jeudi: [post('u-jor', 'oo')] })] }));
ok('8.1 Mois en cours (11/11) : missions du jour et à venir non comptées (« pas encore due »)', P(r, 'u-jor').checklist.eligible === 2 && r.excluded.filter(x => x.excluded === R.EXCLUDED.NOT_YET_DUE).length === 4);
r = R.computeMonth(base({ today: '2026-11-11', closing: true, weeks: [week('2026_W46', { mardi: [post('u-jor', 'xo')], mercredi: [post('u-jor', 'oo')] })] }));
ok('8.2 À la clôture : tout le mois est dû', P(r, 'u-jor').checklist.eligible === 4);

// ═══ 9. Identité : renommage, inconnue, ambiguë, attribution par tâche ═══
const usersRen = USERS.map(u => u.id === 'u-jor' ? Object.assign({}, u, { name: 'Jordan M.' }) : u);
const reg2 = R.refreshRegistryNames(REG, usersRen);
const ej = reg2.find(x => x.userId === 'u-jor');
ok('9.1 Renommage « Jordan » → « Jordan M. » : même bénéficiaire, ancien nom conservé', reg2.length === REG.length && ej.displayName === 'Jordan M.' && ej.knownNames.includes('Jordan') && ej.knownNames.includes('Jordan M.') && ej.renamedFrom === 'Jordan');
r = R.computeMonth(base({ users: usersRen, registry: reg2, config: cfgI, interventions: [{ id: 'iv-old', status: 'terminee', assignedTo: ['Jordan'], endDate: '2026-11-04' }, { id: 'iv-new', status: 'terminee', assignedTo: ['Jordan M.'], endDate: '2026-11-05' }] }));
ok('9.2 Interventions sous l\'ancien ET le nouveau nom : rattachées au même userId (2/2)', P(r, 'u-jor').interventions.eligible === 2 && P(r, 'u-jor').name === 'Jordan M.' && r.participants.length === 3);
const usersAmb = USERS.concat([{ id: 'u-jor2', name: 'Jordan', role: 'technicien' }]);
r = R.computeMonth(base({ users: usersAmb, config: cfgI, interventions: [{ id: 'iv-amb', status: 'terminee', assignedTo: ['Jordan'], endDate: '2026-11-04' }, { id: 'iv-unk', status: 'terminee', assignedTo: ['Inconnu'], endDate: '2026-11-04' }] }));
ok('9.3 Nom porté par deux utilisateurs : élément NON attribué, « identite-ambigue » (candidats listés)', P(r, 'u-jor').interventions.eligible === 0 && r.excluded.some(x => x.interventionId === 'iv-amb' && x.excluded === R.EXCLUDED.IDENTITY_AMBIGUOUS && x.candidates.length === 2));
ok('9.4 Nom inconnu : « identite-inconnue », à rattacher', r.excluded.some(x => x.interventionId === 'iv-unk' && x.excluded === R.EXCLUDED.IDENTITY_UNKNOWN));
const mism = post('u-jor', 'xx'); mism.userName = 'Dorian';
r = R.computeMonth(base({ weeks: [week('2026_W45', { lundi: [mism] })] }));
ok('9.5 userId et nom du poste discordants : le userId (stable) l\'emporte, anomalie signalée', P(r, 'u-jor').checklist.eligible === 2 && P(r, 'u-dor').checklist.eligible === 0 && r.anomalies.some(a => a.type === 'nom-et-userId-differents'));
const pt = post('u-jor', 'xx'); pt.tasks[1].assignedTo = 'Bryan';
r = R.computeMonth(base({ weeks: [week('2026_W45', { lundi: [pt] })] }));
ok('9.6 Tâche attribuée nommément à Bryan dans le poste de Jordan : comptée pour Bryan', P(r, 'u-jor').checklist.eligible === 1 && P(r, 'u-bry').checklist.eligible === 1);
const noId = post(null, 'xo'); noId.userName = 'Dorian';
r = R.computeMonth(base({ weeks: [week('2026_W45', { lundi: [noId] })] }));
ok('9.7 Ancien poste sans userId : rattaché par le nom', P(r, 'u-dor').checklist.eligible === 2);

// ═══ 10. Bénéficiaires ajoutés / retirés ═══
const reg10 = [
  { userId: 'u-jor', displayName: 'Jordan', periods: [{ from: '2026-11' }] },
  { userId: 'u-dor', displayName: 'Dorian', periods: [{ from: '2026-11', to: '2026-11' }] },
  { userId: 'u-ama', displayName: 'Amaury', periods: [{ from: '2026-12', fromDate: '2026-12-15' }] },
];
const dec = R.proposeParticipants('2026-12', reg10, [{ userId: 'u-jor' }, { userId: 'u-dor' }]);
ok('10.1 Décembre proposé : Jordan reconduit, Dorian (retiré fin novembre) absent, Amaury ajouté à partir du 15/12', dec.map(p => p.userId).join(',') === 'u-jor,u-ama' && dec.find(p => p.userId === 'u-ama').fromDate === '2026-12-15');
const nov = R.proposeParticipants('2026-11', reg10, []);
ok('10.2 Novembre : Jordan et Dorian ; Amaury (début en décembre) absent', nov.map(p => p.userId).sort().join(',') === 'u-dor,u-jor');
const nu = R.detectNewUsers(USERS, reg10);
ok('10.3 Nouveaux utilisateurs détectés (Kevin responsable, Bryan) : proposés, JAMAIS sélectionnés ni ajoutés', nu.map(x => x.userId).sort().join(',') === 'u-bry,u-kev' && nu.every(x => x.selectedByDefault === false) && !dec.some(p => p.userId === 'u-bry' || p.userId === 'u-kev'));
const weeksNov = [week('2026_W45', { lundi: [post('u-jor', 'xxxx'), post('u-dor', 'xxoo')] })];
const novRes = R.computeMonth(base({ participants: nov, weeks: weeksNov }));
const novCopy = J(novRes);
R.computeMonth(base({ month: '2026-12', participants: dec, config: { target: 77, sources: { checklist: true, interventions: true } }, weeks: weeksNov }));
ok('10.4 Calcul de décembre (autre liste, autre objectif) : résultat de novembre inchangé', JSON.stringify(novRes) === JSON.stringify(novCopy) && P(novRes, 'u-dor').checklist.eligible === 4);

// ═══ 11. Seuil, affichage, clôture, évolution, pureté ═══
r = R.computeMonth(base({ weeks: [week('2026_W45', { lundi: [post('u-jor', 'xxxxxxxooo')] })] }));
ok('11.1 Exactement 70 % (7/10) : atteint', P(r, 'u-jor').status === R.STATUS.REACHED);
const big = post('u-jor', 'x'.repeat(6999) + 'o'.repeat(3001));
r = R.computeMonth(base({ weeks: [week('2026_W45', { lundi: [big] })] }));
ok('11.2 69,99 % : NON atteint (aucun arrondi) ; affiché « 69,9 % »', P(r, 'u-jor').status === R.STATUS.NOT_REACHED && R.formatRate(P(r, 'u-jor').rate, 70) === '69,9 %', R.formatRate(P(r, 'u-jor').rate, 70));
ok('11.3 Affichage : 85,4 % → « 85 % » ; 70 % → « 70,0 % » ; 69,96 → « 69,9 % »', R.formatRate(85.4, 70) === '85 %' && R.formatRate(70, 70) === '70,0 %' && R.formatRate(69.96, 70) === '69,9 %');
const cr = R.closureReadiness('2026-11', ['2026_W44', '2026_W45', '2026_W47', '2026_W48', '2026_W49'].map(w => ({ weekKey: w, verified: true, late: w === '2026_W45' })));
ok('11.4 Clôture : impossible tant que W46 n\'est pas vérifiée ; semaine vérifiée a posteriori signalée', !cr.canClose && cr.missing.join() === '2026_W46' && cr.late.join() === '2026_W45');
ok('11.5 Clôture possible quand toutes les semaines du mois sont vérifiées', R.closureReadiness('2026-11', R.weeksOfMonth('2026-11').map(w => ({ weekKey: w, verified: true }))).canClose);
const prevM = { participants: [{ userId: 'u-jor', rate: 70, status: R.STATUS.REACHED }, { userId: 'u-dor', rate: null, status: R.STATUS.INSUFFICIENT }] };
const curM = { participants: [{ userId: 'u-jor', name: 'Jordan', rate: 74, status: R.STATUS.REACHED }, { userId: 'u-dor', name: 'Dorian', rate: 60, status: R.STATUS.NOT_REACHED }] };
const cmp = R.compareWithPrevious(curM, prevM);
ok('11.6 Évolution : +4 points pour Jordan ; aucune évolution si le mois précédent est « données insuffisantes »', near(cmp[0].delta, 4) && cmp[1].delta === null);
const input = base({ config: { target: 70, sources: { checklist: true, interventions: true } }, weeks: [week('2026_W45', { lundi: [post('u-jor', 'xo')] })], interventions: IV, missionDecisions: [{ key: 'x', decision: 'confirmed', at: '2026-11-01' }] });
const before = JSON.stringify(input);
R.computeMonth(input); R.computeMonth(input);
ok('11.7 Fonction pure : données d\'entrée jamais modifiées ; deux calculs identiques', JSON.stringify(input) === before && JSON.stringify(R.computeMonth(input)) === JSON.stringify(R.computeMonth(input)));
ok('11.8 Mois invalide : refusé', (() => { try { R.computeMonth(base({ month: '2026-13' })); return false; } catch (e) { return /Mois invalide/.test(e.message); } })());
ok('11.9 Version d\'algorithme exposée dans le résultat (traçabilité)', R.computeMonth(base({})).algoVersion === 'rvi-2');

// ═══ 12. Décisions validées : intervention partagée (1) et sans échéance (2) ═══
const cfgI2 = { target: 70, sources: { checklist: false, interventions: true } };
const shared = (extra) => [Object.assign({ id: 'sh', title: 'Partagée', status: 'terminee', assignedTo: ['Jordan', 'Dorian'], endDate: '2026-11-05' }, extra || {})];
const D1 = (decs, ivx) => R.computeMonth(base({ config: cfgI2, interventions: ivx || shared(), interventionDecisions: decs || [] }));
r = D1([]);
ok('12.1 Partagée terminée, sans décision : 1/1 pour Jordan ET Dorian, UNE seule dans l\'équipe (1/1)', P(r, 'u-jor').interventions.success === 1 && P(r, 'u-dor').interventions.success === 1 && r.team.interventions.eligible === 1 && r.team.interventions.success === 1);
r = D1([{ interventionId: 'sh', userId: 'u-dor', decision: 'non_conforme', reason: 'Part de Dorian non conforme', at: '2026-11-06T08:00:00Z' }]);
ok('12.2 « Non conforme » pour Dorian SEUL : Dorian 0/1, Jordan 1/1 ; équipe 1/1 (validation globale positive)', P(r, 'u-dor').interventions.success === 0 && P(r, 'u-jor').interventions.success === 1 && r.team.interventions.success === 1 && r.team.interventions.eligible === 1);
ok('12.3 … le détail indique la portée de la décision (technicien) et la validation globale', P(r, 'u-dor').interventions.items[0].decisionScope === 'technicien' && P(r, 'u-dor').interventions.items[0].teamSuccess === true);
r = D1([{ interventionId: 'sh', decision: 'non_conforme', reason: 'Non conforme', at: '2026-11-06T08:00:00Z' }]);
ok('12.4 « Non conforme » GLOBAL : 0/1 pour chacun ; équipe 0/1 (comptée une fois)', P(r, 'u-jor').interventions.success === 0 && P(r, 'u-dor').interventions.success === 0 && r.team.interventions.success === 0 && r.team.interventions.eligible === 1);
r = D1([{ interventionId: 'sh', decision: 'non_conforme', reason: 'Non conforme', at: '2026-11-06T08:00:00Z' }, { interventionId: 'sh', userId: 'u-jor', decision: 'non_conforme', reason: 'x', at: '2026-11-06T08:00:00Z' }]);
ok('12.5 Équipe : jamais multipliée (2 techniciens → 1 intervention dans le total)', r.team.interventions.eligible === 1);
r = D1([{ interventionId: 'sh', userId: 'u-dor', decision: 'neutralized', reason: 'Dorian absent ce jour', at: '2026-11-06T08:00:00Z' }]);
ok('12.6 Neutralisée pour Dorian seul : Dorian exclu, Jordan 1/1, équipe 1/1', P(r, 'u-dor').interventions.eligible === 0 && P(r, 'u-jor').interventions.success === 1 && r.team.interventions.eligible === 1 && r.team.interventions.success === 1);
r = D1([{ interventionId: 'sh', decision: 'neutralized', reason: 'Hors périmètre', at: '2026-11-06T08:00:00Z' }]);
ok('12.7 Neutralisée GLOBALEMENT : exclue pour tous et du total de l\'équipe (0 éligible)', P(r, 'u-jor').interventions.eligible === 0 && P(r, 'u-dor').interventions.eligible === 0 && r.team.interventions.eligible === 0);
r = D1([{ interventionId: 'sh', userId: 'u-jor', decision: 'non_conforme', reason: 'Part de Jordan', at: '2026-11-06T08:00:00Z' }, { interventionId: 'sh', userId: 'u-dor', decision: 'non_conforme', reason: 'Part de Dorian', at: '2026-11-06T08:00:00Z' }]);
ok('12.5b Chacun « non conforme » INDIVIDUELLEMENT, validation globale positive : 0/1 chacun, équipe 1/1 (règle validée ; l\'ancienne donnait 0/1)', P(r, 'u-jor').interventions.success === 0 && P(r, 'u-dor').interventions.success === 0 && r.team.interventions.success === 1 && r.team.interventions.eligible === 1);
r = D1([], shared({ status: 'en_pause' }));
ok('12.8 Partagée non terminée à l\'échéance : 0/1 chacun, équipe 0/1', P(r, 'u-jor').interventions.success === 0 && r.team.interventions.success === 0 && r.team.interventions.eligible === 1);
const lateVal = [
  { id: 'nd1', title: 'Créée en nov., validée en déc.', status: 'terminee', assignedTo: ['Jordan'], createdAt: '2026-11-20T09:00:00Z', completedAt: '2026-12-03T10:00:00Z' },
  { id: 'nd2', title: 'Ouverte sans échéance', status: 'en_cours', assignedTo: ['Jordan'], createdAt: '2026-11-04T09:00:00Z' },
  { id: 'nd3', title: 'Terminée sans date de validation', status: 'terminee', assignedTo: ['Jordan'], createdAt: '2026-11-04T09:00:00Z' },
  { id: 'nd4', title: 'Validée le 1er déc. à 0 h 30 (Paris)', status: 'terminee', assignedTo: ['Jordan'], createdAt: '2026-11-25T09:00:00Z', completedAt: '2026-11-30T23:30:00Z' },
];
const rn = R.computeMonth(base({ config: cfgI2, interventions: lateVal }));
const rd = R.computeMonth(base({ month: '2026-12', config: cfgI2, interventions: lateVal }));
ok('12.9 Créée en novembre, validée en décembre : comptée en DÉCEMBRE, jamais en novembre', !P(rn, 'u-jor').interventions.items.some(x => x.interventionId === 'nd1') && P(rd, 'u-jor').interventions.items.some(x => x.interventionId === 'nd1' && x.success && x.basis === 'cloture'));
ok('12.10 Validée le 1er décembre à 0 h 30, heure de Paris : décembre', P(rd, 'u-jor').interventions.items.some(x => x.interventionId === 'nd4') && !P(rn, 'u-jor').interventions.items.some(x => x.interventionId === 'nd4'));
ok('12.11 Ouverte sans échéance : rattachée à AUCUN mois, à examiner (novembre ET décembre)', [rn, rd].every(x => x.excluded.some(e => e.interventionId === 'nd2' && e.excluded === R.EXCLUDED.NO_MONTH) && !P(x, 'u-jor').interventions.items.some(i => i.interventionId === 'nd2')));
ok('12.12 Terminée sans date de validation : à examiner, jamais attribuée à un mois', [rn, rd].every(x => x.excluded.some(e => e.interventionId === 'nd3' && e.excluded === R.EXCLUDED.NO_MONTH)));
ok('12.13 La date de création n\'intervient jamais (novembre : 0 intervention éligible pour Jordan)', P(rn, 'u-jor').interventions.eligible === 0 && P(rd, 'u-jor').interventions.eligible === 2);

console.log('\n' + oks + ' réussi(s), ' + fails + ' échec(s)');
console.log(fails ? fails + ' ÉCHEC(S)' : 'TOUS LES TESTS PASSENT');
process.exit(fails ? 1 : 0);
