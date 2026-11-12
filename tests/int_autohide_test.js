// Tests unitaires DIRECTS du masquage automatique des interventions terminées
// (assets/js/utils/int-autohide.js) + PROTECTION DU RVI — pur Node, aucun
// navigateur, aucun réseau, aucun Firestore. Charge les VRAIS fichiers livrés
// dans des contextes vm isolés.
//   node tests/int_autohide_test.js
//
// Couvre :
//   A. Règle de masquage (10 h → visible jusqu'à 15:59:59, masquée à 16:00,
//      terminée depuis 2 h, statuts non terminés, sans completedAt, nul,
//      invalide, doneDate seule, createdAt/updatedAt jamais utilisés).
//   B. Délai : défaut 6 h, valeurs invalides, changement de délai sans
//      aucune mutation des données (completedAt identique octet pour octet).
//   C. Fuseau horaire Europe/Paris et changements d'heure (durée réelle).
//   D. Champs de validation selon les transitions de statut (« Modifier »).
//   E. RVI : changer le délai de masquage ne change JAMAIS le résultat RVI ;
//      une intervention masquée reste comptée ; rvi-engine.js n'utilise pas
//      ce module.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const AH_FILE  = path.join(__dirname, '..', 'assets', 'js', 'utils', 'int-autohide.js');
const RVI_FILE = path.join(__dirname, '..', 'assets', 'js', 'utils', 'rvi-engine.js');

function load(file, key) {
  const sb = { window: {}, console, Intl, Date };
  vm.createContext(sb);
  new vm.Script(fs.readFileSync(file, 'utf8'), { filename: file }).runInContext(sb);
  return sb.window.MX && sb.window.MX[key];
}
const AH = load(AH_FILE, 'IntAutoHide');
const R  = load(RVI_FILE, 'Rvi');
if (!AH) { console.error('window.MX.IntAutoHide non exporté'); process.exit(1); }
if (!R)  { console.error('window.MX.Rvi non exporté'); process.exit(1); }

let fails = 0, oks = 0;
function ok(label, cond, extra) { if (cond) { oks++; console.log('ok   ' + label); } else { fails++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + extra : '')); } }
const J = v => JSON.stringify(v);
const H = 3600 * 1000;
// Horodatage Firestore (forme {seconds, nanoseconds}) d'un instant ISO.
const ts = iso => ({ seconds: Math.floor(Date.parse(iso) / 1000), nanoseconds: 0 });
const at = iso => Date.parse(iso);

// Intervention terminée le 12/11/2026 à 10:00 heure de Paris (= 09:00 UTC, CET).
const DONE_10H = { id: 'a', status: 'terminee', completedAt: ts('2026-11-12T09:00:00Z'), createdAt: ts('2026-11-01T08:00:00Z') };

// ═══ A. Règle de masquage ═══
ok('A.1 Terminée à 10:00 (Paris) : visible à 15:59:59', !AH.isAutoHidden(DONE_10H, at('2026-11-12T14:59:59Z'), 6));
ok('A.2 Terminée à 10:00 (Paris) : masquée à 16:00:00 pile', AH.isAutoHidden(DONE_10H, at('2026-11-12T15:00:00Z'), 6));
ok('A.3 Heure de masquage affichée à l\'heure de Paris : 12/11/2026 16:00', AH.formatParis(AH.hiddenAtMs(DONE_10H, 6)) === '12/11/2026 16:00', AH.formatParis(AH.hiddenAtMs(DONE_10H, 6)));
ok('A.4 Terminée depuis 2 h : toujours visible', !AH.isAutoHidden({ status: 'terminee', completedAt: ts('2026-11-12T10:00:00Z') }, at('2026-11-12T12:00:00Z'), 6));
['en_cours', 'en_pause', 'a_prendre_en_charge', 'annulee', 'planifiee', 'en_retard', undefined].forEach(st => {
  ok('A.5 Statut ' + st + ' avec un ancien completedAt (réouverture) : jamais masquée',
    !AH.isAutoHidden({ status: st, completedAt: ts('2026-01-01T00:00:00Z') }, at('2026-11-12T12:00:00Z'), 1));
});
ok('A.6 Terminée SANS completedAt (ancienne) : jamais masquée, même très ancienne',
  !AH.isAutoHidden({ status: 'terminee', createdAt: ts('2020-01-01T00:00:00Z'), updatedAt: ts('2020-01-02T00:00:00Z') }, at('2026-11-12T12:00:00Z'), 1));
ok('A.7 completedAt nul (serverTimestamp en attente) : visible', !AH.isAutoHidden({ status: 'terminee', completedAt: null }, at('2030-01-01T00:00:00Z'), 1));
ok('A.8 completedAt invalide (chaîne, objet vide, NaN, 0) : jamais masquée',
  ['2026-11-12', 'n\'importe quoi', {}, { seconds: NaN }, 0, -5].every(v => !AH.isAutoHidden({ status: 'terminee', completedAt: v }, at('2030-01-01T00:00:00Z'), 1)));
ok('A.9 doneDate seule (date sans heure, Mes missions avant correctif) : jamais masquée',
  !AH.isAutoHidden({ status: 'terminee', doneDate: '2026-01-01' }, at('2030-01-01T00:00:00Z'), 1));
ok('A.10 createdAt/updatedAt ne remplacent jamais completedAt (hasValidationDate = false)',
  !AH.hasValidationDate({ status: 'terminee', createdAt: ts('2026-01-01T00:00:00Z'), updatedAt: ts('2026-01-01T00:00:00Z') }));
ok('A.11 Formats d\'horodatage acceptés : Timestamp (toMillis), {seconds}, Date, ms',
  [{ toMillis: () => at('2026-11-12T09:00:00Z') }, ts('2026-11-12T09:00:00Z'), new Date('2026-11-12T09:00:00Z'), at('2026-11-12T09:00:00Z')]
    .every(c => AH.hiddenAtMs({ status: 'terminee', completedAt: c }, 6) === at('2026-11-12T15:00:00Z')));
ok('A.12 nanosecondes prises en compte (masquée à +6 h exactement, pas avant)',
  !AH.isAutoHidden({ status: 'terminee', completedAt: { seconds: Date.parse('2026-11-12T09:00:00Z') / 1000, nanoseconds: 500e6 } }, at('2026-11-12T15:00:00Z'), 6));
ok('A.13 Aucune mutation de l\'intervention par le calcul', (() => { const iv = JSON.parse(J(DONE_10H)); const before = J(iv); AH.isAutoHidden(iv, Date.now(), 6); AH.hiddenAtMs(iv, 6); AH.hasValidationDate(iv); return J(iv) === before; })());

// ═══ B. Délai ═══
ok('B.1 Défaut = 6 h (document absent / null / champ manquant)', AH.hoursFromConfig(null) === 6 && AH.hoursFromConfig(undefined) === 6 && AH.hoursFromConfig({}) === 6 && AH.DEFAULT_HOURS === 6);
ok('B.2 Valeurs invalides → 6 h (0, -1, 6.5, "6", 721, NaN, Infinity)', [0, -1, 6.5, '6', 721, NaN, Infinity, null, true].every(v => AH.normalizeHours(v) === 6));
ok('B.3 Durées validées : 1, 2, 4, 6, 12, 24, 48, 72 h et 7 jours', J(AH.CHOICES) === J([1, 2, 4, 6, 12, 24, 48, 72, 168]) && AH.CHOICES.every(v => AH.normalizeHours(v) === v));
ok('B.4 Libellés', AH.hoursLabel(1) === '1 heure' && AH.hoursLabel(6) === '6 heures' && AH.hoursLabel(24) === '1 jour' && AH.hoursLabel(48) === '2 jours' && AH.hoursLabel(168) === '7 jours');
{
  // Changement de délai : seul le classement change, jamais les données.
  const ivs = [
    { id: 'x1', status: 'terminee', completedAt: ts('2026-11-12T09:00:00Z') },  // il y a 3 h
    { id: 'x2', status: 'terminee', completedAt: ts('2026-11-11T12:00:00Z') },  // il y a 24 h
    { id: 'x3', status: 'terminee' },                                            // sans date
    { id: 'x4', status: 'en_cours', completedAt: ts('2026-11-01T09:00:00Z') },
  ];
  const snapshot = J(ivs);
  const now = at('2026-11-12T12:00:00Z');
  const hid = h => ivs.filter(iv => AH.isAutoHidden(iv, now, h)).map(iv => iv.id).join(',');
  ok('B.5 Délai 6 h → x2 masquée', hid(6) === 'x2', hid(6));
  ok('B.6 Délai 2 h → x1 et x2 masquées', hid(2) === 'x1,x2', hid(2));
  ok('B.7 Délai 7 jours → aucune masquée', hid(168) === '', hid(168));
  ok('B.8 Retour à 6 h → même résultat qu\'au départ', hid(6) === 'x2');
  ok('B.9 completedAt et tous les champs identiques après les changements de délai', J(ivs) === snapshot);
}

// ═══ C. Fuseau horaire et changements d'heure ═══
{
  // Passage à l'heure d'été : 29/03/2026 02:00 → 03:00 (Paris).
  const spring = { status: 'terminee', completedAt: ts('2026-03-28T23:00:00Z') }; // 29/03 00:00 Paris (CET)
  ok('C.1 Heure d\'été : terminée à 00:00 → masquée 6 h RÉELLES plus tard, soit 07:00 à l\'horloge de Paris',
    AH.formatParis(AH.hiddenAtMs(spring, 6)) === '29/03/2026 07:00', AH.formatParis(AH.hiddenAtMs(spring, 6)));
  // Retour à l'heure d'hiver : 25/10/2026 03:00 → 02:00 (Paris).
  const autumn = { status: 'terminee', completedAt: ts('2026-10-24T22:00:00Z') }; // 25/10 00:00 Paris (CEST)
  ok('C.2 Heure d\'hiver : terminée à 00:00 → masquée 6 h réelles plus tard, soit 05:00 à l\'horloge de Paris',
    AH.formatParis(AH.hiddenAtMs(autumn, 6)) === '25/10/2026 05:00', AH.formatParis(AH.hiddenAtMs(autumn, 6)));
  ok('C.3 Été (CEST) : 10:00 Paris → masquée 16:00 Paris',
    AH.formatParis(AH.hiddenAtMs({ status: 'terminee', completedAt: ts('2026-07-01T08:00:00Z') }, 6)) === '01/07/2026 16:00');
  ok('C.4 Le calcul ne dépend pas du fuseau de l\'appareil (comparaison en ms absolues)',
    AH.hiddenAtMs(DONE_10H, 6) - DONE_10H.completedAt.seconds * 1000 === 6 * H);
}

// ═══ D. Transitions de statut (chemin « Modifier ») ═══
{
  const SV = { __sv: 'timestamp' };
  const f = (a, b) => AH.completionFields(a, b, SV, 'Kevin');
  ok('D.1 en_cours → terminee : completedAt serveur + completedBy', f('en_cours', 'terminee').completedAt === SV && f('en_cours', 'terminee').completedBy === 'Kevin');
  ok('D.2 en_pause / a_prendre_en_charge / ancien statut → terminee : completedAt écrit',
    ['en_pause', 'a_prendre_en_charge', 'planifiee', 'en_retard', 'annulee', undefined].every(s => f(s, 'terminee').completedAt === SV));
  ok('D.3 terminee → terminee (simple modification) : rien n\'est écrit (date conservée)', J(f('terminee', 'terminee')) === '{}');
  ok('D.4 terminee → en_cours (réouverture) : completedAt ni écrasé ni effacé', J(f('terminee', 'en_cours')) === '{}');
  ok('D.5 Réouverture puis nouvelle clôture : NOUVELLE date de validation', f('en_cours', 'terminee').completedAt === SV);
  ok('D.6 Autres transitions sans terminee : rien', J(f('en_cours', 'en_pause')) === '{}' && J(f('a_prendre_en_charge', 'annulee')) === '{}');
}

// ═══ E. Protection du RVI ═══
{
  ok('E.1 rvi-engine.js ne référence pas le masquage (ni IntAutoHide, ni hideCompletedAfterHours, ni interventions_display)',
    !/IntAutoHide|hideCompletedAfterHours|interventions_display|isAutoHidden/.test(fs.readFileSync(RVI_FILE, 'utf8')));

  const USERS = [{ id: 'u-jor', name: 'Jordan', role: 'technicien' }, { id: 'u-dor', name: 'Dorian', role: 'technicien' }];
  const REG = [
    { userId: 'u-jor', displayName: 'Jordan', knownNames: ['Jordan'], periods: [{ from: '2026-11' }] },
    { userId: 'u-dor', displayName: 'Dorian', knownNames: ['Dorian'], periods: [{ from: '2026-11' }] },
  ];
  // Mélange : masquées (clôture ancienne), visibles (clôture récente), sans
  // completedAt, en cours, avec et sans échéance.
  const INTERVENTIONS = [
    { id: 'r1', title: 'Fuite', status: 'terminee', assignedTo: ['Jordan'], completedAt: ts('2026-11-03T09:00:00Z') },
    { id: 'r2', title: 'Clim', status: 'terminee', assignedTo: ['Jordan'], endDate: '2026-11-05', completedAt: ts('2026-11-05T15:00:00Z') },
    { id: 'r3', title: 'Porte', status: 'terminee', assignedTo: ['Dorian'], completedAt: ts('2026-11-12T10:30:00Z') },
    { id: 'r4', title: 'Ancienne', status: 'terminee', assignedTo: ['Dorian'], endDate: '2026-11-04' },
    { id: 'r5', title: 'Éclairage', status: 'en_cours', assignedTo: ['Dorian'], endDate: '2026-11-06' },
    { id: 'r6', title: 'Partagée', status: 'terminee', assignedTo: ['Jordan', 'Dorian'], completedAt: ts('2026-11-10T08:00:00Z') },
  ];
  const input = () => ({
    month: '2026-11', config: { target: 70, sources: { checklist: false, interventions: true } },
    users: USERS, registry: REG, participants: [{ userId: 'u-jor' }, { userId: 'u-dor' }],
    weeks: [], interventions: JSON.parse(J(INTERVENTIONS)), missionDecisions: [], interventionDecisions: [], today: '2026-11-12',
  });
  const reference = J(R.computeMonth(input()));
  const now = at('2026-11-12T12:00:00Z');
  const sameForAll = AH.CHOICES.concat([undefined, 0, 720]).every(h => {
    // Simule exactement ce que fait l'onglet Interventions : calcul du
    // masquage avec ce délai, puis calcul RVI sur les MÊMES données.
    const inp = input();
    inp.interventions.forEach(iv => AH.isAutoHidden(iv, now, h));
    return J(R.computeMonth(inp)) === reference;
  });
  ok('E.2 Résultat RVI strictement identique pour chaque délai (1 h → 7 jours, défaut, invalides)', sameForAll);

  const hiddenAt6 = INTERVENTIONS.filter(iv => AH.isAutoHidden(iv, now, 6)).map(iv => iv.id);
  const res = R.computeMonth(input());
  const items = res.participants.flatMap(p => (p.interventions && p.interventions.items) || []).map(i => i.interventionId);
  ok('E.3 Des interventions sont bien masquées à 6 h dans ce jeu de données (' + hiddenAt6.join(',') + ')', hiddenAt6.length >= 2);
  ok('E.4 Chaque intervention masquée reste comptée dans le RVI', hiddenAt6.every(id => items.includes(id)), J(items));
  const r2 = res.participants.find(p => p.userId === 'u-jor').interventions.items.find(i => i.interventionId === 'r2');
  ok('E.5 Date de validation lue par le RVI inchangée (05/11/2026, heure de Paris)', r2 && r2.completedOn === '2026-11-05', r2 && r2.completedOn);
  ok('E.6 Données d\'entrée du RVI non modifiées par le calcul de masquage', (() => { const inp = input(); const b = J(inp.interventions); inp.interventions.forEach(iv => AH.isAutoHidden(iv, now, 1)); return J(inp.interventions) === b; })());
}

console.log('\n' + oks + ' ok, ' + fails + ' échec(s)');
process.exit(fails ? 1 : 0);
