// Tests UNITAIRES — cœur pur de la vue simplifiée Organisation Responsable
// (assets/js/pages/org-resp-simple.js, partie sans DOM).
//   node tests/org_resp_simple_core_test.js
'use strict';
const C = require('../assets/js/pages/org-resp-simple.js');

let failures = 0, oks = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); }
  else { oks++; console.log('ok   ' + label); }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'].map(id => ({ id }));
// Fiches calquées sur la Production (rôles lus en lecture seule) + cas limites.
const USERS = [
  { id: 'jordan', name: 'Jordan', role: 'technicien', rank: 'utilisateur', roleId: 'technicien-maintenance' },
  { id: 'amaury', name: 'Amaury', role: 'technicien', rank: 'utilisateur', roleId: 'peintre-x' },
  { id: 'kevin',  name: 'Kevin',  role: 'responsable' },                                    // sans rank ni roleId
  { id: 'alban',  name: 'Alban',  role: 'responsable', rank: 'responsable', roleId: 'responsable-technique' },
  { id: 'bryan',  name: 'Bryan',  role: 'technicien', rank: 'utilisateur', roleId: 'technicien-maintenance' },
  { id: 'faux',   name: 'Faux',   role: 'technicien', roleId: 'responsable-technique' },    // métier seul ≠ accès
];

// ── A. Grade responsable ──
ok('A.1 Kevin (role=responsable, sans métier) est responsable', C.isResponsableUser(USERS[2]));
ok('A.2 Alban (role+rank+métier) est responsable', C.isResponsableUser(USERS[3]));
ok('A.3 Jordan et Bryan (techniciens) ne le sont pas', !C.isResponsableUser(USERS[0]) && !C.isResponsableUser(USERS[4]));
ok('A.4 Un peintre (métier) ne l\'est pas', !C.isResponsableUser(USERS[1]));
ok('A.5 Le métier « Responsable Technique » sans accès responsable ne suffit pas', !C.isResponsableUser(USERS[5]));
ok('A.6 rank=responsable seul suffit (même prédicat que le module)', C.isResponsableUser({ name: 'R', rank: 'responsable', role: 'technicien' }));
ok('A.7 Fiche sans nom ignorée', !C.isResponsableUser({ role: 'responsable' }));
ok('A.8 Valeurs nulles sans exception', !C.isResponsableUser(null) && !C.isResponsableUser(undefined));

// ── B. Liste des filtres ──
ok('B.1 Responsables = Alban, Kevin (triés, sans techniciens)', eq(C.responsablesFrom(USERS).map(r => r.name), ['Alban', 'Kevin']));
const withNew = USERS.concat([{ id: 'nadia', name: 'Nadia', role: 'responsable' }]);
ok('B.2 Un nouveau responsable apparaît sans changement de code', eq(C.responsablesFrom(withNew).map(r => r.name), ['Alban', 'Kevin', 'Nadia']));
ok('B.3 Doublon de nom dédoublonné', C.responsablesFrom(USERS.concat([{ id: 'k2', name: 'Kevin', role: 'responsable' }])).length === 2);
ok('B.4 Liste vide / absente → []', eq(C.responsablesFrom(null), []) && eq(C.responsablesFrom([]), []));
ok('B.5 Administrateur (absent de users) jamais responsable', !C.responsablesFrom(USERS).some(r => /admin/i.test(r.name)));

// ── C. Affectations historiques conservées ──
ok('C.1 Chaîne historique → [nom]', eq(C.taskAssignees({ assignedTo: 'Kevin' }), ['Kevin']));
ok('C.2 Tableau conservé tel quel (responsable inclus)', eq(C.taskAssignees({ assignedTo: ['Alban', 'Jordan'] }), ['Alban', 'Jordan']));
ok('C.3 null / absent / vide → []', eq(C.taskAssignees({ assignedTo: null }), []) && eq(C.taskAssignees({}), []) && eq(C.taskAssignees({ assignedTo: '' }), []));
ok('C.4 Entrées vides du tableau ignorées, ordre conservé', eq(C.taskAssignees({ assignedTo: ['B', '', null, 'A'] }), ['B', 'A']));

// ── D. Responsable explicite uniquement ──
ok('D.1 Ancienne tâche sans champ responsable → null (aucune déduction)', C.explicitResponsable({ assignedTo: ['Kevin'], createdBy: 'Alban' }, USERS) === null);
ok('D.2 responsable (nom) explicite', C.explicitResponsable({ responsable: 'Kevin' }, USERS) === 'Kevin');
ok('D.3 responsableId résolu via les fiches', C.explicitResponsable({ responsableId: 'alban' }, USERS) === 'Alban');
ok('D.4 responsableId inconnu sans nom → null (jamais deviné)', C.explicitResponsable({ responsableId: 'inconnu' }, USERS) === null);
ok('D.5 responsableId inconnu + nom conservé → nom', C.explicitResponsable({ responsableId: 'inconnu', responsable: 'Kevin' }, USERS) === 'Kevin');

// ── E. Filtre ──
const tLegacy = { id: 'l', assignedTo: ['Kevin', 'Jordan'] };
const tExplicitK = { id: 'e', responsable: 'Kevin', assignedTo: ['Jordan'] };
const tExplicitA = { id: 'x', responsable: 'Alban', assignedTo: ['Kevin'] };
const tNone = { id: 'n', assignedTo: null };
ok('E.1 « Tous » accepte toute tâche', C.filterMatch(tNone, '', USERS) && C.filterMatch(tLegacy, '', USERS));
ok('E.2 Responsable explicite = Kevin → correspond (explicit)', C.filterMatch(tExplicitK, 'Kevin', USERS) === 'explicit');
ok('E.3 Ancienne tâche où Kevin est affecté → correspond (legacy)', C.filterMatch(tLegacy, 'Kevin', USERS) === 'legacy');
ok('E.4 Responsable explicite Alban, Kevin seulement affecté → exclu du filtre Kevin', C.filterMatch(tExplicitA, 'Kevin', USERS) === false);
ok('E.5 Tâche sans aucune affectation → exclue d\'un filtre nominatif', C.filterMatch(tNone, 'Kevin', USERS) === false);
ok('E.6 Ancienne affectation en chaîne prise en compte', C.filterMatch({ assignedTo: 'Alban' }, 'Alban', USERS) === 'legacy');

// ── F. Ordre exact du Planning ──
const items = [
  { id: 'a', dayId: 'mercredi' }, { id: 'b', dayId: 'lundi' }, { id: 'c', dayId: 'mercredi' },
  { id: 'd', dayId: 'lundi' }, { id: 'e', dayId: null }, { id: 'f', dayId: 'dimanche' }, { id: 'g', dayId: 'jour-inconnu' },
];
ok('F.1 Jours dans l\'ordre de MX.DAYS, tâches dans l\'ordre source (aucun tri)', eq(C.orderedByDay(items, DAYS).map(t => t.id), ['b', 'd', 'a', 'c', 'f']));
ok('F.2 Tâches sans jour / jour inconnu exclues (comme la grille)', !C.orderedByDay(items, DAYS).some(t => t.id === 'e' || t.id === 'g'));
ok('F.3 Entrée vide sans exception', eq(C.orderedByDay(null, DAYS), []) && eq(C.orderedByDay(items, null), []));
const ties = [{ id: 'z', dayId: 'lundi', title: 'Z', priority: 'haute' }, { id: 'y', dayId: 'lundi', title: 'A', priority: 'haute' }];
ok('F.4 Priorité et titre identiques/inversés : ordre source conservé (pas de tri alphabétique)', eq(C.orderedByDay(ties, DAYS).map(t => t.id), ['z', 'y']));

// ── G. Colonnes ──
const ordered = [{ id: '1', done: false }, { id: '2', done: true }, { id: '3', status: 'inprogress' }, { id: '4', done: true }, { id: '5' }];
const cols = C.splitColumns(ordered);
ok('G.1 À FAIRE garde l\'ordre relatif, « En cours » inclus', eq(cols.todo.map(t => t.id), ['1', '3', '5']));
ok('G.2 FAIT garde l\'ordre relatif', eq(cols.done.map(t => t.id), ['2', '4']));
ok('G.3 Statuts : Validée / En cours / À faire', C.statusOf({ done: true, status: 'inprogress' }).id === 'done' && C.statusOf({ status: 'inprogress' }).id === 'inprogress' && C.statusOf({}).id === 'todo');
ok('G.4 done=true sans status (validation depuis Mes missions) → FAIT', C.splitColumns([{ id: 'm', done: true, status: 'todo' }]).done.length === 1);

// ── H. Préférences ──
const d = C.defaultPrefs();
ok('H.1 Par défaut : 7 informations demandées visibles, créateur masqué', ['title', 'description', 'day', 'responsable', 'priority', 'techs', 'status'].every(k => d.fields[k] === true) && d.fields.creator === false);
ok('H.2 Préférences corrompues → valeurs par défaut', eq(C.normalizePrefs('x'), d) && eq(C.normalizePrefs(null), d));
const n = C.normalizePrefs({ fields: { description: false, inconnu: true, techs: 'oui' }, filter: 'Kevin' });
ok('H.3 Champ inconnu ignoré, valeur non booléenne ignorée, filtre conservé', n.fields.description === false && !('inconnu' in n.fields) && n.fields.techs === true && n.filter === 'Kevin');
ok('H.4 Clé de stockage par utilisateur, préfixe versionné', C.prefsKey('u_alban') === 'mx_orgresp_simple_v1_u_alban' && C.prefsKey('') === 'mx_orgresp_simple_v1_anonyme');

console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
process.exit(failures ? 1 : 0);
