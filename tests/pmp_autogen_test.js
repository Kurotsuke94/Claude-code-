// Tests unitaires — PHASE D2-B1 : génération automatique PMP côté serveur
// (functions/pmp-autogen.js). Vérifie l'ÉQUIVALENCE avec l'algorithme
// historique du navigateur (pmp.js:_checkAndGenerate, recopié ci-dessous tel
// quel) : mêmes plans retenus, mêmes équipements, mêmes échéances, mêmes
// champs ; puis le correctif d'échéance réalisée. Aucune base, aucun réseau :
//   node tests/pmp_autogen_test.js
'use strict';
const path = require('path');
const G = require(path.join(__dirname, '..', 'functions', 'pmp-autogen.js'));
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }

// Algorithme historique du navigateur (avant D2-B1). _pmpPlans / _pmpInt
// excluent la corbeille (inTrash) ; `today` = date UTC du navigateur.
function legacyGenerate(plans, ints, eqs, tpls, today) {
  const _pmpPlans = plans.filter(x => !x.inTrash), _pmpInt = ints.filter(x => !x.inTrash);
  const out = [];
  _pmpPlans.filter(p => p.status !== 'inactif').forEach(plan => {
    if (!plan.nextDue || plan.nextDue > today) return;
    const eq = eqs.find(e => e.id === plan.equipmentId);
    if (eq && eq.status === 'inactif') return;
    if (_pmpInt.find(x => x.planId === plan.id && x.dueDate === plan.nextDue && (x.status === 'planifiee' || x.status === 'en_cours' || x.status === 'en_retard'))) return;
    let checklistItems = [];
    if (plan.templateId) { const tpl = tpls.find(t => t.id === plan.templateId); if (tpl && tpl.items) checklistItems = tpl.items.map(it => ({ text: it.text || it, done: false })); }
    out.push({
      equipmentId: plan.equipmentId, equipmentName: plan.equipmentName || (eq && eq.name) || '', planId: plan.id, planName: plan.name,
      type: (eq && eq.type) || 'divers', zone: (eq && eq.zone) || '', subZone: (eq && eq.subZone) || '', ref: (eq && eq.ref) || '',
      dueDate: plan.nextDue, frequency: plan.frequency || 30, technician: plan.technician || '', criticite: (eq && eq.criticite) || 'normale',
      status: plan.nextDue < today ? 'en_retard' : 'planifiee', source: 'auto', checklistItems, estimatedDuration: plan.duration || '',
      technicalNotes: plan.technicalNotes || '', templateId: plan.templateId || '',
    });
  });
  return out;
}

// Décision serveur SANS base (même logique que stepPlan, sur données en
// mémoire), pour un état où aucune échéance n'est terminée.
function serverGenerate(plans, ints, eqs, tpls, today) {
  const out = [];
  plans.forEach(p => {
    if (!G.planDue(p, today)) return;
    const docs = ints.filter(x => x.planId === p.id && x.dueDate === p.nextDue);
    if (docs.some(x => x.id === G.autoId(p.id, p.nextDue))) return;
    if (G.coveredByActive(p, docs)) return;
    const eq = eqs.find(e => e.id === p.equipmentId) || null;
    if (eq && eq.status === 'inactif') return;
    const tpl = p.templateId ? (tpls.find(t => t.id === p.templateId) || null) : null;
    out.push(G.buildIntervention(p, eq, tpl, today));
  });
  return out;
}

const TODAY = '2026-11-14';
console.log('\n--- 1. Équivalence avec le navigateur (jeux fictifs) ---');
const eqs = [
  { id: 'e1', name: 'CTA 1', type: 'cta', zone: 'Toit', subZone: 'Nord', ref: 'R1', criticite: 'haute', status: 'actif' },
  { id: 'e2', name: 'Pompe', type: 'pompe', zone: 'Sous-sol', status: 'inactif' },
  { id: 'e3', name: 'Chaudière', zone: 'Chaufferie' },
];
const tpls = [{ id: 't1', items: [{ text: 'Filtres' }, 'Courroie'] }, { id: 't2' }];
const basePlans = [
  { id: 'p1', equipmentId: 'e1', name: 'Plan CTA', nextDue: '2026-11-10', frequency: 30, technician: 'Jordan', templateId: 't1', duration: '1h', technicalNotes: 'Couper', status: 'actif' },
  { id: 'p2', equipmentId: 'e2', name: 'Plan pompe', nextDue: '2026-11-01', status: 'actif' },               // équipement inactif
  { id: 'p3', equipmentId: 'e3', name: 'Plan chaudière', nextDue: TODAY, status: 'actif' },                  // dû aujourd'hui
  { id: 'p4', equipmentId: 'e1', name: 'Plan futur', nextDue: '2026-12-01', status: 'actif' },               // pas encore dû
  { id: 'p5', equipmentId: 'e1', name: 'Plan inactif', nextDue: '2026-11-01', status: 'inactif' },
  { id: 'p6', equipmentId: 'e1', name: 'Plan corbeille', nextDue: '2026-11-01', status: 'actif', inTrash: true },
  { id: 'p7', equipmentId: 'e_absent', equipmentName: 'Ancien', name: 'Plan sans équipement', nextDue: '2026-10-01', frequency: 7, templateId: 't2' },
  { id: 'p8', equipmentId: 'e3', name: 'Plan sans échéance', nextDue: '', status: 'actif' },
  { id: 'p9', equipmentId: 'e3', name: 'Plan couvert', nextDue: '2026-11-05', status: 'actif' },
  { id: 'p10', equipmentId: 'e3', name: 'Plan couvert corbeille', nextDue: '2026-11-05', status: 'actif' },
];
const baseInts = [
  { id: 'x1', planId: 'p9', dueDate: '2026-11-05', status: 'en_cours' },
  { id: 'x2', planId: 'p10', dueDate: '2026-11-05', status: 'planifiee', inTrash: true },   // en corbeille → ne couvre pas
  { id: 'x3', planId: 'p1', dueDate: '2026-10-10', status: 'planifiee' },                   // autre échéance
  { id: 'x4', planId: 'p3', dueDate: TODAY, status: 'annulee' },                             // annulée → ne couvre pas
];
const leg = legacyGenerate(basePlans, baseInts, eqs, tpls, TODAY);
const srv = serverGenerate(basePlans, baseInts, eqs, tpls, TODAY);
ok('1.1 Mêmes plans générés (' + leg.map(x => x.planId).join(',') + ')', JSON.stringify(leg.map(x => x.planId)) === JSON.stringify(srv.map(x => x.planId)), { leg: leg.map(x => x.planId), srv: srv.map(x => x.planId) });
ok('1.2 Champs et valeurs IDENTIQUES (échéances, équipement, affectation, liste de contrôle, statut)', JSON.stringify(leg) === JSON.stringify(srv), { leg, srv });
ok('1.3 Équipement inactif, plan inactif, plan en corbeille, plan futur, sans échéance : rien', !srv.some(x => ['p2', 'p4', 'p5', 'p6', 'p8'].includes(x.planId)));
ok('1.4 Intervention active à la même échéance : couvert (p9) ; en corbeille : non couvert (p10)', !srv.some(x => x.planId === 'p9') && srv.some(x => x.planId === 'p10'));
const p1 = srv.find(x => x.planId === 'p1');
ok('1.5 Statut en_retard si échéance passée, planifiee si aujourd\'hui', p1.status === 'en_retard' && srv.find(x => x.planId === 'p3').status === 'planifiee');
ok('1.6 Liste de contrôle copiée du modèle (texte ou chaîne)', JSON.stringify(p1.checklistItems) === JSON.stringify([{ text: 'Filtres', done: false }, { text: 'Courroie', done: false }]));
ok('1.7 Affectation au technicien du plan, champs de l\'équipement', p1.technician === 'Jordan' && p1.zone === 'Toit' && p1.subZone === 'Nord' && p1.criticite === 'haute' && p1.type === 'cta' && p1.ref === 'R1');
ok('1.8 Équipement absent : valeurs par défaut (nom du plan, divers, normale)', (() => { const x = srv.find(y => y.planId === 'p7'); return x && x.equipmentName === 'Ancien' && x.type === 'divers' && x.criticite === 'normale' && x.frequency === 7 && x.checklistItems.length === 0; })());

let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = (a) => a[Math.floor(rnd() * a.length)];
const days = ['2026-10-01', '2026-11-01', '2026-11-13', TODAY, '2026-11-15', '2026-12-01', ''];
for (let n = 0; n < 60; n++) {
  const plans = [], ints = [];
  for (let i = 0; i < 1 + Math.floor(rnd() * 12); i++) {
    plans.push({ id: 'p' + i, equipmentId: pick(['e1', 'e2', 'e3', 'eX']), name: 'P' + i, nextDue: pick(days), frequency: pick([undefined, 7, 30, 90]),
      technician: pick(['', 'Jordan', 'Lucas']), templateId: pick(['', 't1', 't2', 'tX']), status: pick(['actif', 'actif', 'inactif', undefined]), inTrash: rnd() < 0.1 });
  }
  for (let i = 0; i < Math.floor(rnd() * 15); i++) {
    const p = pick(plans);
    ints.push({ id: 'i' + i, planId: p.id, dueDate: rnd() < 0.7 ? p.nextDue : pick(days), status: pick(['planifiee', 'en_cours', 'en_retard', 'annulee']), inTrash: rnd() < 0.1 });
  }
  const a = legacyGenerate(plans, ints, eqs, tpls, TODAY).filter(x => x.dueDate), b = serverGenerate(plans, ints, eqs, tpls, TODAY);
  ok('1.9.' + (n + 1) + ' Jeu aléatoire : génération identique (' + a.length + ' intervention(s))', JSON.stringify(a) === JSON.stringify(b), { a: a.map(x => x.planId), b: b.map(x => x.planId) });
}

console.log('\n--- 2. Échéance réalisée (correctif du doublon navigateur) ---');
const plan = { id: 'p1', nextDue: '2026-11-10', frequency: 30 };
ok('2.1 Validée par un technicien (terminée, plan non avancé) → plan avancé : réalisation + fréquence',
  JSON.stringify(G.completionAdvance(plan, [{ id: 'x', planId: 'p1', dueDate: '2026-11-10', status: 'terminee', doneDate: '2026-11-12' }], TODAY)) === JSON.stringify({ lastDone: '2026-11-12', nextDue: '2026-12-12' }));
ok('2.2 Le navigateur aurait RÉGÉNÉRÉ la même échéance (doublon) ; le serveur non',
  legacyGenerate([Object.assign({ name: 'P', equipmentId: 'e3' }, plan)], [{ id: 'x', planId: 'p1', dueDate: '2026-11-10', status: 'terminee' }], eqs, tpls, TODAY).length === 1);
ok('2.3 Intervention générée par le serveur, déplacée à une autre date puis terminée → reconnue (identifiant)',
  !!G.completionAdvance(plan, [{ id: G.autoId('p1', '2026-11-10'), planId: 'p1', dueDate: '2026-11-20', status: 'terminee', doneDate: '2026-11-13' }], TODAY));
ok('2.4 Terminée mais en corbeille, ou d\'une autre échéance → aucune avance',
  G.completionAdvance(plan, [{ id: 'y', planId: 'p1', dueDate: '2026-11-10', status: 'terminee', inTrash: true }, { id: 'z', planId: 'p1', dueDate: '2026-10-10', status: 'terminee' }], TODAY) === null);
ok('2.5 Fréquence absente / invalide → 30 jours ; date de réalisation absente → aujourd\'hui',
  G.completionAdvance({ id: 'p1', nextDue: '2026-11-10', frequency: 'x' }, [{ id: 'x', planId: 'p1', dueDate: '2026-11-10', status: 'terminee' }], TODAY).nextDue === '2026-12-14');
ok('2.6 Avance idempotente (même résultat si rejouée)', (() => { const r = G.completionAdvance(plan, [{ id: 'x', planId: 'p1', dueDate: '2026-11-10', status: 'terminee', doneDate: '2026-11-12' }], TODAY); return r && G.completionAdvance({ id: 'p1', nextDue: r.nextDue, frequency: 30 }, [{ id: 'x', planId: 'p1', dueDate: '2026-11-10', status: 'terminee', doneDate: '2026-11-12' }], TODAY) === null; })());
ok('2.7 Calcul de date exact (fin de mois, année bissextile)', G.addDays('2026-01-31', 30) === '2026-03-02' && G.addDays('2028-02-28', 1) === '2028-02-29' && G.addDays('2026-12-31', 1) === '2027-01-01');
ok('2.8 Identifiants déterministes', G.autoId('p1', '2026-11-10') === 'auto_p1_2026-11-10' && G.legacyPlanId('e1') === 'legacy_e1');

const NOWMS = Date.parse('2026-11-14T09:00:00Z');
const tsAt = (ms) => ({ toMillis: () => ms });
ok('2.9 Délai de grâce : réalisation datant de moins de 15 min → report (ni avance, ni génération)',
  JSON.stringify(G.completionAdvance(plan, [{ id: 'x', planId: 'p1', dueDate: '2026-11-10', status: 'terminee', doneDate: '2026-11-14', updatedAt: tsAt(NOWMS - 60000) }], TODAY, NOWMS)) === JSON.stringify({ defer: true }));
ok('2.10 Après le délai de grâce : avance normale',
  JSON.stringify(G.completionAdvance(plan, [{ id: 'x', planId: 'p1', dueDate: '2026-11-10', status: 'terminee', doneDate: '2026-11-14', updatedAt: tsAt(NOWMS - G.GRACE_MS - 1) }], TODAY, NOWMS)) === JSON.stringify({ lastDone: '2026-11-14', nextDue: '2026-12-14' }));

console.log('\n--- 2b. Équipement de l\'intervention terminée ---');
const EQ = { frequency: 30, lastDone: '2026-10-01', nextDue: '2026-10-31' };
const bef = { status: 'en_cours', equipmentId: 'e1' }, aft = { status: 'terminee', equipmentId: 'e1', doneDate: '2026-11-13' };
ok('2b.1 Clôture : lastDone = date de réalisation, nextDue = + fréquence de l\'équipement', JSON.stringify(G.equipmentUpdateFor(bef, aft, EQ, TODAY)) === JSON.stringify({ lastDone: '2026-11-13', nextDue: '2026-12-13' }));
ok('2b.2 Pas une transition vers terminee : rien', G.equipmentUpdateFor(aft, aft, EQ, TODAY) === null && G.equipmentUpdateFor(null, bef, EQ, TODAY) === null);
ok('2b.2b Création d\'une intervention déjà terminée (aucun document avant) : rien', G.equipmentUpdateFor(null, aft, EQ, TODAY) === null);
ok('2b.3 En corbeille ou équipement absent : rien', G.equipmentUpdateFor(bef, Object.assign({}, aft, { inTrash: true }), EQ, TODAY) === null && G.equipmentUpdateFor(bef, aft, null, TODAY) === null);
ok('2b.4 Jamais de recul (équipement déjà réalisé plus tard)', G.equipmentUpdateFor(bef, aft, { frequency: 30, lastDone: '2026-11-14' }, TODAY) === null);
ok('2b.5 Déjà à jour (événement rejoué) : rien', G.equipmentUpdateFor(bef, aft, { frequency: 30, lastDone: '2026-11-13', nextDue: '2026-12-13' }, TODAY) === null);
ok('2b.6 Fréquence absente → 30 j ; date absente → aujourd\'hui ; date future → aujourd\'hui',
  G.equipmentUpdateFor(bef, aft, {}, TODAY).nextDue === '2026-12-13'
  && G.equipmentUpdateFor(bef, { status: 'terminee' }, {}, TODAY).lastDone === TODAY
  && G.equipmentUpdateFor(bef, { status: 'terminee', doneDate: '2030-01-01' }, {}, TODAY).lastDone === TODAY);

console.log('\n--- 3. Migration des anciens équipements ---');
const lp = G.buildLegacyPlan({ id: 'e9', name: 'Vieux', frequency: 60, lastDone: '2026-09-01', nextDue: '2026-10-31', technician: 'Lucas' });
ok('3.1 Plan migré : mêmes champs que pmp.js:_migrateLegacyEquipments', lp.equipmentId === 'e9' && lp.name === 'Plan de maintenance — Vieux' && lp.frequency === 60 && lp.nextDue === '2026-10-31' && lp.status === 'actif' && lp.createdBy === 'Migration automatique v1.0.37' && lp.technician === 'Lucas');

console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
process.exit(failures ? 1 : 0);
