// Tests unitaires — alert-rules-core.js (règles d'alertes v2, logique pure).
// Exécution : node tests/alert_rules_core_test.js
const fs = require('fs');
const path = require('path');
const SRV = path.join(__dirname, '..', 'functions', 'alert-rules-core.js');
const CLI = path.join(__dirname, '..', 'assets', 'js', 'utils', 'alert-rules-core.js');
const Core = require(SRV);
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }

console.log('--- A. Copies serveur / navigateur ---');
const norm = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
ok('A.1 functions/alert-rules-core.js et assets/js/utils/alert-rules-core.js STRICTEMENT identiques', norm(SRV) === norm(CLI));

console.log('--- B. Validation des règles ---');
const base = { name: 'Checklist matin', type: 'checklist_progress', controlTime: '10:00', days: ['lundi'], threshold: 30, notifyTech: true };
ok('B.1 Règle valide', Core.normalizeRule(base).ok);
for (const [n, o] of [['nom vide', { name: '' }], ['type inconnu', { type: 'x' }], ['heure 24:00', { controlTime: '24:00' }], ['heure 9:5', { controlTime: '9:5' }],
                      ['aucun jour', { days: [] }], ['seuil 0', { threshold: 0 }], ['seuil 101', { threshold: 101 }], ['aucun destinataire', { notifyTech: false }]]) {
  ok('B.2 Refusée : ' + n, !Core.normalizeRule(Object.assign({}, base, o)).ok);
}
ok('B.3 Analyse sans tâche : refusée', !Core.normalizeRule(Object.assign({}, base, { type: 'task_missing' })).ok);
ok('B.4 Relevé sans élément : refusé', !Core.normalizeRule(Object.assign({}, base, { type: 'reading_missing' })).ok);
ok('B.5 Relevé « techniciens désignés » sans technicien : refusé', !Core.normalizeRule(Object.assign({}, base, { type: 'reading_missing', readings: [{ kind: 'cso', id: 'm' }], targetMode: 'users' })).ok);
const n1 = Core.normalizeRule(Object.assign({}, base, { type: 'mission_late', slotKeys: ['legacy:matin'], tasks: [{ text: 'x' }] })).rule;
ok('B.6 Champs hors type nettoyés (seuil, créneaux, tâches)', n1.threshold === null && !n1.slotKeys.length && !n1.tasks.length, n1);
ok('B.7 Jours triés et dédoublonnés dans l\'ordre de la semaine', JSON.stringify(Core.normalizeRule(Object.assign({}, base, { days: ['dimanche', 'lundi', 'lundi', 'x'] })).rule.days) === '["lundi","dimanche"]');
ok('B.8 Résumé lisible', Core.ruleSummary(Core.normalizeRule(base).rule) === 'Checklist matin — seuil 30 % — contrôle 10:00', Core.ruleSummary(Core.normalizeRule(base).rule));
ok('B.9 Libellé de jours : Lun–Ven / Tous les jours / Week-end', Core.daysLabel(Core.DAY_IDS.slice(0, 5)) === 'Lun–Ven' && Core.daysLabel(Core.DAY_IDS) === 'Tous les jours' && Core.daysLabel(['samedi', 'dimanche']) === 'Week-end');

console.log('--- C. Heure de Paris et échéances ---');
const P = (iso) => Core.parisParts(new Date(iso));
ok('C.1 Hiver : 09:00 UTC = 10:00 Paris', P('2026-01-15T09:00:00Z').hhmm === '10:00');
ok('C.2 Été : 08:00 UTC = 10:00 Paris', P('2026-07-15T08:00:00Z').hhmm === '10:00');
ok('C.3 Passage à l\'heure d\'été (29/03/2026 01:30 UTC = 03:30 Paris)', P('2026-03-29T01:30:00Z').hhmm === '03:30');
ok('C.4 Minuit Paris : la date change à 23:00 UTC en hiver', P('2026-11-12T23:00:00Z').dateStr === '2026-11-13');
const b = Core.parisDayBoundsIso('2026-11-12');
ok('C.5 Journée de Paris en UTC (hiver) : 23:00 la veille → 23:00', b.start === '2026-11-11T23:00:00.000Z' && b.end === '2026-11-12T23:00:00.000Z', b);
const bs = Core.parisDayBoundsIso('2026-07-01');
ok('C.6 Journée de Paris en UTC (été) : 22:00 la veille → 22:00', bs.start === '2026-06-30T22:00:00.000Z' && bs.end === '2026-07-01T22:00:00.000Z', bs);
ok('C.7 Semaine ISO 2026-01-01 = 2026_W01 ; 2027-01-01 = 2026_W53', Core.weekKeyOf('2026-01-01') === '2026_W01' && Core.weekKeyOf('2027-01-01') === '2026_W53', [Core.weekKeyOf('2026-01-01'), Core.weekKeyOf('2027-01-01')]);
const r = Core.normalizeRule(base).rule;
const lundi10h05 = { dateStr: '2026-11-09', hhmm: '10:05', dayId: 'lundi' };
ok('C.8 Contrôle atteint (10:05 ≥ 10:00)', Core.dueState(r, lundi10h05).due && !Core.dueState(r, lundi10h05).late);
ok('C.9 Avant l\'heure (09:59)', !Core.dueState(r, Object.assign({}, lundi10h05, { hhmm: '09:59' })).due);
ok('C.10 Plus de 60 min de retard (11:01) : « manquée »', Core.dueState(r, Object.assign({}, lundi10h05, { hhmm: '11:01' })).late);
ok('C.11 Jour non sélectionné (mardi)', !Core.dueState(r, Object.assign({}, lundi10h05, { dayId: 'mardi' })).due);
ok('C.12 Règle inactive', !Core.dueState(Object.assign({}, r, { active: false }), lundi10h05).due);
ok('C.13 Échéances de mission : AAAA-MM-JJ, AAAAMMJJ, ISO, Timestamp', Core.missionDueDate({ dueDate: '2026-11-12' }) === '2026-11-12' && Core.missionDueDate({ dueDate: '20261112' }) === '2026-11-12'
  && Core.missionDueDate({ dueDate: '2026-11-12T08:00:00Z' }) === '2026-11-12' && Core.missionDueDate({ dueDate: { seconds: Date.parse('2026-11-12T08:00:00Z') / 1000 } }) === '2026-11-12'
  && Core.missionDueDate({ pmpData: { dueDate: '2026-11-13' }, dueDate: '2026-11-12' }) === '2026-11-13' && Core.missionDueDate({}) === '');

console.log('--- D. Identifiants (anti-doublon) ---');
ok('D.1 Un identifiant par règle + jour + élément', Core.alertDocId('r1', '2026-11-12', 'inst_i1') === 'r1__2026-11-12__inst_i1');
ok('D.2 Caractères interdits neutralisés (/ . espace)', Core.alertDocId('r/1', '2026-11-12', 'task_a b.c') === 'r_1__2026-11-12__task_a_b_c');
ok('D.3 Même entrée → même identifiant (déterministe)', Core.alertDocId('x', 'd', 'k') === Core.alertDocId('x', 'd', 'k'));

console.log('--- E. Disponibilité ---');
const ctx = { dateStr: '2026-11-12', users: [{ id: 'u1', name: 'Jordan' }, { id: 'u2', name: 'Alban' }, { id: 'u3', name: 'Sophie' }, { id: 'u4', name: 'Off', active: false }],
  planning: { u2: 'RH', u1: '1' }, absences: [{ userId: 'u3', from: '2026-11-12', to: '2026-11-12', validated: true }] };
ok('E.1 En poste : disponible', Core.availability(ctx, ctx.users[0]).ok);
ok('E.2 Repos (RH) : indisponible', !Core.availability(ctx, ctx.users[1]).ok);
ok('E.3 Absence validée : indisponible', !Core.availability(ctx, ctx.users[2]).ok);
ok('E.4 Compte désactivé : indisponible', !Core.availability(ctx, ctx.users[3]).ok);
// E.5 à E.9 : une alerte part à UNE personne certaine, sinon à personne.
const people = (names) => ({ users: names.map((n, i) => ({ id: 'u' + i, name: n })) });
const who = (names, ref) => (Core.findUser(people(names), typeof ref === 'string' ? { userName: ref } : ref) || {}).id || null;
ok('E.5 Accents : « Kevin » et « Kévin » sont deux personnes, dans les deux ordres', who(['Kevin', 'Kévin'], 'Kévin') === 'u1' && who(['Kévin', 'Kevin'], 'Kevin') === 'u1' && who(['Kevin'], 'Kévin') === null && who(['Aurélien'], 'aurelien') === null);
ok('E.6 Majuscules : jamais confondues', who(['MARTIN', 'Martin'], 'Martin') === 'u1' && who(['MARTIN'], 'Martin') === null);
ok('E.7 Espaces superflus et écriture Unicode décomposée : même personne ; l\'écriture exacte prime', who(['Jean Paul'], ' Jean  Paul\u00a0') === 'u0' && who(['Kévin'], 'Ke\u0301vin') === 'u0' && who(['Jean  Paul', 'Jean Paul'], 'Jean Paul') === 'u1');
ok('E.8 Homonymes : personne (jamais le premier trouvé) ; par identifiant : la bonne fiche', who(['Martin', 'Martin'], 'Martin') === null && who(['Jean  Paul', ' Jean Paul'], 'Jean Paul') === null && who(['Martin', 'Martin'], { userId: 'u1', userName: 'Martin' }) === 'u1');
ok('E.9 Identifiant d\'une fiche supprimée : aucun repli sur le nom ; nom vide ou absent : personne', who(['Kevin'], { userId: 'partie', userName: 'Kevin' }) === null && who(['', 'Kevin'], '') === null && who(['Kevin'], {}) === null && Core.findUser(people([]), null) === null);
const abs = a => Core.availability(Object.assign(people(['Kevin', 'Kévin']), { dateStr: '2026-01-02', absences: [Object.assign({ validated: true, from: '2026-01-01', to: '2026-01-03' }, a)] }), { id: 'u1', name: 'Kévin' }).ok;
ok('E.10 Absence d\'un quasi-homonyme : n\'empêche pas l\'alerte ; la sienne, si', abs({ userName: 'Kevin' }) === true && abs({ userId: 'u0', userName: 'Kévin' }) === true && abs({ userName: 'Kévin' }) === false && abs({ userId: 'u1' }) === false);

console.log('--- F. Évaluation (sans Firestore) ---');
const sched = { source: 'week_slots', instances: [
  { id: 'i1', templateId: 'tM', name: 'Matin', start: '08:00', userId: 'u1', userName: 'Jordan', tasks: [{ id: 't1', text: 'Analyse cuisine', done: false }, { id: 't2', text: 'Ronde', done: true }], total: 2, done: 1 },
] };
const c2 = Object.assign({}, ctx, { schedule: sched });
const ev = (o) => Core.evaluateRule(Core.normalizeRule(Object.assign({}, base, { days: Core.DAY_IDS }, o)).rule, c2);
ok('F.1 50 % < seuil 60 % : alerte', ev({ threshold: 60 }).alerts.length === 1);
ok('F.2 50 % ≥ seuil 50 % : conforme', ev({ threshold: 50 }).alerts.length === 0 && ev({ threshold: 50 }).ok.length === 1);
ok('F.3 Créneau d\'ancien système « Matin » correspond à l\'instance de semaine type « Matin »', ev({ threshold: 60, slotKeys: ['legacy:matin'] }).alerts.length === 1);
ok('F.4 Créneau non sélectionné : non contrôlé', ev({ threshold: 60, slotKeys: ['legacy:soir'] }).alerts.length === 0);
ok('F.5 Analyse « analyse CUISINE » (casse) non faite : alerte', ev({ type: 'task_missing', threshold: null, tasks: [{ text: 'analyse CUISINE' }] }).alerts.length === 1);
ok('F.6 Message personnalisé ajouté en tête', /^Prévenir le chef — /.test(ev({ threshold: 60, message: 'Prévenir le chef' }).alerts[0].message));

console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
process.exit(failures ? 1 : 0);
