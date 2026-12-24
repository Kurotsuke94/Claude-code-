// Tests unitaires — assets/js/utils/stock-taxonomy.js (familles et zones
// du stock, assistant de migration, déplacement groupé). Données de test
// uniquement. Exécution : node tests/stock_taxonomy_test.js
const T = require('../assets/js/utils/stock-taxonomy.js');
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
const clone = (x) => JSON.parse(JSON.stringify(x));

console.log('--- A. Normalisation et identifiants ---');
ok('A.1 Clé normalisée : casse, accents, espaces et ponctuation ignorés',
  T.normKey('  Armoire  A3 ') === 'armoire a3' && T.normKey('ARMOIRE-A3') === 'armoire a3' && T.normKey('Électricité') === 'electricite');
ok('A.2 cleanName : espaces réduits, 60 caractères au plus', T.cleanName('  Local   CTA ') === 'Local CTA' && T.cleanName('x'.repeat(80)).length === 60);
ok('A.3 Identifiant lisible et stable', T.newId('zone', 'Local CTA', {}) === 'zone-local-cta' && T.newId('fam', 'Climatisation / Ventilation', []) === 'fam-climatisation-ventilation');
ok('A.4 Identifiant déjà pris → suffixe -2, -3', T.newId('zone', 'Réserve', ['zone-reserve']) === 'zone-reserve-2' && T.newId('zone', 'Réserve', new Set(['zone-reserve', 'zone-reserve-2'])) === 'zone-reserve-3');
ok('A.5 Nom sans lettre ni chiffre → identifiant valide quand même', T.idOk(T.newId('zone', '!!!', {})));
ok('A.6 Tous les identifiants générés respectent docIdOk / ID_RE serveur',
  ['Électricité', 'Armoire A3', 'Local CTA (sous-sol) n°2', 'é'.repeat(70)].every(n => T.idOk(T.newId('zone', n, {}))));
ok('A.7 Familles par défaut : 9, identifiants valides et uniques, noms demandés',
  T.DEFAULT_FAMILIES.length === 9 && new Set(T.DEFAULT_FAMILIES.map(f => f.id)).size === 9 && T.DEFAULT_FAMILIES.every(f => T.idOk(f.id))
  && JSON.stringify(T.DEFAULT_FAMILIES.map(f => f.name)) === JSON.stringify(['Électricité', 'Plomberie', 'Chauffage', 'Climatisation / Ventilation', 'Quincaillerie', 'Outillage', 'Consommables', 'EPI', 'Autre']));

console.log('--- B. Validation des noms ---');
const fams = [{ id: 'fam-electricite', name: 'Électricité', active: true }, { id: 'fam-old', name: 'Ancienne', active: false }];
ok('B.1 Nom vide refusé', T.validateName('  ', fams) !== '');
ok('B.2 Doublon (accents / casse) refusé', /existe déjà/.test(T.validateName('electricite', fams)));
ok('B.3 Doublon d\'une fiche archivée : message de réactivation', /archivée/.test(T.validateName('ANCIENNE', fams)));
ok('B.4 Renommer une fiche avec son propre nom : accepté', T.validateName('Électricité', fams, 'fam-electricite') === '');
ok('B.5 « Non classé » réservé pour une famille', T.validateName('Non classé', fams) !== '');
ok('B.6 Nom trop long refusé', T.validateName('x'.repeat(61), fams) !== '');
ok('B.7 Nom libre accepté', T.validateName('Serrurerie', fams) === '');

console.log('--- C. Documents de référentiel ---');
const fd = T.familyDoc({ name: ' Serrurerie ', color: '#12ab34', icon: 'key', order: 25.4, extra: 'x' });
ok('C.1 familyDoc : champs connus seulement, nom nettoyé, ordre entier', JSON.stringify(fd) === JSON.stringify({ name: 'Serrurerie', order: 25, active: true, color: '#12ab34', icon: 'key' }), fd);
ok('C.2 familyDoc : couleur / icône invalides ignorées', !('color' in T.familyDoc({ name: 'A', color: 'red' })) && !('icon' in T.familyDoc({ name: 'A', icon: '<b>' })));
ok('C.3 zoneDoc : zone système « À définir » toujours active', JSON.stringify(T.zoneDoc({ name: 'À définir', active: false }, T.ZONE_UNDEF_ID)) === JSON.stringify({ name: 'À définir', order: 0, active: true, system: true }));
ok('C.4 zoneDoc : description nettoyée (200 max), jamais « system » pour une autre zone',
  T.zoneDoc({ name: 'Atelier', description: '  a  b ', system: true }, 'zone-atelier').description === 'a b' && !('system' in T.zoneDoc({ name: 'Atelier', system: true }, 'zone-atelier')));

console.log('--- D. Lecture d\'un article ---');
const famMap = T.indexById([{ id: 'fam-plomberie', name: 'Plomberie' }]);
const zoneMap = T.indexById([{ id: 'zone-reserve', name: 'Réserve' }]);
ok('D.1 Famille connue', T.familyLabel({ familyId: 'fam-plomberie' }, famMap) === 'Plomberie' && T.familyKey({ familyId: 'fam-plomberie' }, famMap) === 'fam-plomberie');
ok('D.2 Sans famille, ou famille inconnue → « Non classé »', T.familyLabel({}, famMap) === 'Non classé' && T.familyKey({ familyId: 'fam-x' }, famMap) === '');
ok('D.3 Zone par identifiant (prioritaire sur l\'ancien libellé)', T.zoneLabel({ zoneId: 'zone-reserve', location: 'Vieux nom' }, zoneMap) === 'Réserve');
ok('D.4 Ancien article : libellé conservé ; sans rien → « À définir »', T.zoneLabel({ location: 'Armoire A' }, zoneMap) === 'Armoire A' && T.zoneLabel({}, zoneMap) === 'À définir');
ok('D.5 Zone effective : zoneId, sinon « À définir » si aucun emplacement, sinon aucune',
  T.effectiveZoneId({ zoneId: 'zone-reserve' }) === 'zone-reserve' && T.effectiveZoneId({ location: '' }) === T.ZONE_UNDEF_ID && T.effectiveZoneId({ location: 'Armoire A' }) === null);
ok('D.6 Clé de regroupement : ancien libellé préfixé loc:', T.zoneKey({ location: 'Armoire A' }) === 'loc:Armoire A' && T.zoneKey({ zoneId: 'z1' }) === 'z1');

console.log('--- E. Périmètre d\'un état des lieux (= fonction serveur) ---');
const pNew = { zoneId: 'zone-a', location: 'Armoire A' }, pOld = { location: 'Armoire A' }, pNone = {};
ok('E.1 Nouvel état des lieux (zoneId) : articles de la zone uniquement', T.inCheckScope({ zoneId: 'zone-a' }, pNew) && !T.inCheckScope({ zoneId: 'zone-a' }, pOld) && !T.inCheckScope({ zoneId: 'zone-b' }, pNew));
ok('E.2 Zone « À définir » : articles sans zone ni emplacement inclus', T.inCheckScope({ zoneId: T.ZONE_UNDEF_ID }, pNone) && T.inCheckScope({ zoneId: T.ZONE_UNDEF_ID }, { zoneId: T.ZONE_UNDEF_ID }));
ok('E.3 Ancien état des lieux (libellé) : inchangé, y compris après migration (libellé conservé)', T.inCheckScope({ location: 'Armoire A' }, pOld) && T.inCheckScope({ location: 'Armoire A' }, pNew));
ok('E.4 « Tous les produits » : tout', T.inCheckScope({ location: 'Tous les produits' }, pNone) && T.inCheckScope({ location: 'Tous les produits' }, pNew));

console.log('--- F. Assistant de migration : analyse ---');
const products = [
  { id: 'p1', name: 'Ampoule', qty: 5, category: 'Éclairage', location: 'Armoire A3' },
  { id: 'p2', name: 'Câble', qty: '8', category: 'Electrique', location: 'armoire a3 ' },
  { id: 'p3', name: 'Joint', qty: 2, category: 'Plomberie', location: 'Réserve' },
  { id: 'p4', name: 'Gants', qty: 10, category: '', location: '' },
  { id: 'p5', name: 'Graisse', qty: 1, category: 'Lubrifiants', location: 'Atelier' },
  { id: 'p6', name: 'Bidule', qty: 0, category: 'Mystère', location: 'Local CTA' },
  { id: 'p7', name: 'Déjà classé', qty: 3, category: 'Plomberie', location: 'Réserve', familyId: 'fam-plomberie', zoneId: 'zone-reserve' },
  { id: 'p8', name: 'Armoire écrite autrement', qty: 4, category: 'ELECTRIQUE', location: 'ARMOIRE A3' },
];
const snapshot = clone(products);
const existingFams = [{ id: 'fam-plomberie', name: 'Plomberie', order: 20, active: true }];
const existingZones = [{ id: 'zone-reserve', name: 'Réserve', order: 10, active: true }];
const an = T.analyze(products, existingFams, existingZones);
const gFam = k => an.families.find(g => g.key === k), gZone = k => an.zones.find(g => g.key === k);
ok('F.1 Articles déjà classés ignorés', !an.families.some(g => g.productIds.includes('p7')) && !an.zones.some(g => g.productIds.includes('p7')));
ok('F.2 Variantes fusionnées (Electrique / ELECTRIQUE)', gFam('electrique').count === 2 && gFam('electrique').variantList.length === 2);
ok('F.3 Emplacements fusionnés (Armoire A3 / armoire a3 / ARMOIRE A3), libellé le plus fréquent',
  gZone('armoire a3').count === 3 && gZone('armoire a3').productIds.join() === 'p1,p2,p8', gZone('armoire a3'));
ok('F.4 Suggestions : ancienne catégorie → famille par défaut', gFam('eclairage').suggestion.id === 'fam-electricite' && gFam('lubrifiants').suggestion.id === 'fam-consommables');
ok('F.5 Suggestion : famille existante (même nom)', gFam('plomberie').suggestion.action === 'existing' && gFam('plomberie').suggestion.id === 'fam-plomberie');
ok('F.6 Catégorie inconnue → créer une famille du même nom', gFam('mystere').suggestion.action === 'create' && gFam('mystere').suggestion.name === 'Mystère');
ok('F.7 Sans catégorie → « Non classé » (aucune écriture de famille)', gFam('').suggestion.action === 'none');
ok('F.8 Sans emplacement → zone « À définir » ; zone existante reconnue', gZone('').suggestion.id === T.ZONE_UNDEF_ID && gZone('reserve').suggestion.id === 'zone-reserve');
ok('F.9 Familles par défaut manquantes listées (Plomberie déjà là)', an.missingDefaultFamilies.length === 8 && !an.missingDefaultFamilies.includes('fam-plomberie'));
ok('F.10 Compteurs', an.counts.toClassify === 6 && an.counts.unclassified === 1 && an.counts.toLocate === 7, an.counts);
ok('F.11 L\'analyse ne modifie aucun article', JSON.stringify(products) === JSON.stringify(snapshot));

console.log('--- G. Assistant de migration : plan (aperçu) ---');
const choices = T.defaultChoices(an);
const plan = T.buildPlan(an, choices, existingFams, existingZones, products);
const u = id => plan.updates.find(x => x.id === id);
ok('G.1 Plan valide, sans erreur', plan.ok && plan.errors.length === 0, plan.errors);
ok('G.2 Crée les 8 familles par défaut manquantes + « Mystère »', plan.createFamilies.length === 9 && plan.createFamilies.some(f => f.id === 'fam-mystere'));
ok('G.3 Crée « À définir » + Armoire A3, Atelier, Local CTA (Réserve existe)',
  JSON.stringify(plan.createZones.map(z => z.id).sort()) === JSON.stringify(['zone-a-definir', 'zone-armoire-a3', 'zone-atelier', 'zone-local-cta']), plan.createZones);
ok('G.4 Zone « À définir » marquée système', plan.createZones.find(z => z.id === T.ZONE_UNDEF_ID).system === true);
ok('G.5 Article classé : famille + libellé, ancien libellé conservé', u('p1').set.familyId === 'fam-electricite' && u('p1').set.category === 'Électricité' && u('p1').set.legacyCategory === 'Éclairage');
ok('G.6 Libellé identique : ancien libellé conservé quand même (survit à un renommage ultérieur)', u('p3').set.category === 'Plomberie' && u('p3').set.legacyCategory === 'Plomberie');
ok('G.7 Variantes d\'emplacement réunies dans UNE zone', ['p1', 'p2', 'p8'].every(id => u(id).set.zoneId === 'zone-armoire-a3' && u(id).set.location === 'Armoire A3'));
ok('G.8 Variante d\'écriture conservée À L\'IDENTIQUE en legacyLocation (espace final compris)', u('p2').set.legacyLocation === 'armoire a3 ' && u('p1').set.legacyLocation === 'Armoire A3');
ok('G.9 Article sans emplacement → « À définir », famille non écrite', u('p4').set.zoneId === T.ZONE_UNDEF_ID && !('familyId' in u('p4').set));
ok('G.10 Article déjà classé : aucune écriture', !u('p7'));
ok('G.11 JAMAIS de quantité ni d\'autre champ dans le plan',
  plan.updates.every(x => Object.keys(x.set).every(k => T.PRODUCT_TAX_FIELDS.includes(k))) && plan.updates.every(x => !('qty' in x.set)));
ok('G.12 Résumé cohérent', plan.summary.productsUpdated === 7 && plan.summary.classified === 6 && plan.summary.unclassified === 1 && plan.summary.located === 7, plan.summary);
ok('G.13 Le plan ne modifie aucun article ni référentiel en mémoire', JSON.stringify(products) === JSON.stringify(snapshot) && existingFams.length === 1 && existingZones.length === 1);
ok('G.14 Identifiants de référentiel valides', plan.createFamilies.concat(plan.createZones).every(r => T.idOk(r.id)));

// Choix modifiés dans l'aperçu
const c2 = clone(choices);
c2.families['mystere'] = { action: 'existing', id: 'fam-autre' };
c2.families['electrique'] = { action: 'create', name: 'Courant fort' };
c2.zones['local cta'] = { action: 'existing', id: 'zone-reserve' };
c2.seedDefaults = false;
const plan2 = T.buildPlan(an, c2, existingFams, existingZones, products);
const u2 = id => plan2.updates.find(x => x.id === id);
ok('G.15 Choix « famille existante » (par défaut, créée à la volée)', u2('p6').set.familyId === 'fam-autre' && plan2.createFamilies.some(f => f.id === 'fam-autre'));
ok('G.16 Choix « nouvelle famille » au nom libre', u2('p2').set.familyId === 'fam-courant-fort' && u2('p8').set.familyId === 'fam-courant-fort');
ok('G.17 Sans familles par défaut : seules les familles utilisées sont créées', !plan2.createFamilies.some(f => f.id === 'fam-epi'));
ok('G.18 Regroupement de deux emplacements dans une zone existante', u2('p6').set.zoneId === 'zone-reserve' && !plan2.createZones.some(z => z.id === 'zone-local-cta'));
const c3 = clone(choices); c3.families['plomberie'] = { action: 'existing', id: 'fam-inexistante' };
ok('G.19 Famille inconnue → plan refusé avec message', !T.buildPlan(an, c3, existingFams, existingZones, products).ok);
const c4 = clone(choices); c4.families['mystere'] = { action: 'create', name: 'plomberie' };
ok('G.20 « Créer » un nom déjà existant → réutilise la famille (pas de doublon)', T.buildPlan(an, c4, existingFams, existingZones, products).updates.find(x => x.id === 'p6').set.familyId === 'fam-plomberie');

// Reprise : après application, plus rien à faire
const applied = clone(products);
plan.updates.forEach(x => Object.assign(applied.find(p => p.id === x.id), x.set));
const fAfter = existingFams.concat(plan.createFamilies), zAfter = existingZones.concat(plan.createZones);
const an2 = T.analyze(applied, fAfter, zAfter);
ok('G.21 Relance après application : aucun article à localiser, rien à créer',
  an2.counts.toLocate === 0 && an2.counts.toClassify === 0 && an2.missingDefaultFamilies.length === 0 && !an2.needUndefZone, an2.counts);
const plan3 = T.buildPlan(an2, T.defaultChoices(an2), fAfter, zAfter, applied);
ok('G.22 Relance : plan vide (idempotent)', plan3.updates.length === 0 && plan3.createFamilies.length === 0 && plan3.createZones.length === 0);
ok('G.23 Quantités identiques avant / après migration', applied.every((p, i) => p.qty === snapshot[i].qty));
// Reprise PARTIELLE (interruption au milieu des articles)
const half = clone(products);
plan.updates.slice(0, 3).forEach(x => Object.assign(half.find(p => p.id === x.id), x.set));
const anH = T.analyze(half, fAfter, zAfter), planH = T.buildPlan(anH, T.defaultChoices(anH), fAfter, zAfter, half);
ok('G.24 Reprise partielle : seuls les articles restants, mêmes zones', planH.updates.length === 4 && planH.createZones.length === 0
  && planH.updates.every(x => !plan.updates.slice(0, 3).some(y => y.id === x.id)), planH.updates.map(x => x.id));

console.log('--- H. Déplacement groupé ---');
const fm = T.indexById([{ id: 'fam-a', name: 'A', active: true }, { id: 'fam-z', name: 'Z', active: false }]);
const zm = T.indexById([{ id: 'zone-1', name: 'Un', active: true }, { id: 'zone-off', name: 'Off', active: false }]);
const prods = [{ id: 'a', qty: 1, familyId: 'fam-a', category: 'A', zoneId: 'zone-1', location: 'Un' }, { id: 'b', qty: 2, category: 'Vieux', location: 'Ancien' }, { id: 'c', qty: 3 }];
let r = T.bulkMoveUpdates(prods, ['a', 'b'], { zoneId: 'zone-1' }, fm, zm);
ok('H.1 Déplacer vers une zone : article déjà en place ignoré', r.ok && r.updates.length === 1 && r.updates[0].id === 'b' && r.updates[0].set.zoneId === 'zone-1' && r.updates[0].set.location === 'Un');
ok('H.2 Ancien libellé conservé à la première affectation', r.updates[0].set.legacyLocation === 'Ancien');
r = T.bulkMoveUpdates(prods, ['a', 'b', 'c'], { familyId: 'fam-a' }, fm, zm);
ok('H.3 Changer la famille de plusieurs articles', r.ok && r.updates.length === 2 && r.updates.every(x => x.set.familyId === 'fam-a' && !('zoneId' in x.set)));
r = T.bulkMoveUpdates(prods, ['a'], { familyId: '' }, fm, zm);
ok('H.4 Repasser en « Non classé »', r.ok && r.updates[0].set.familyId === '' && r.updates[0].set.category === '');
ok('H.5 Zone ou famille archivée / inconnue refusée', !T.bulkMoveUpdates(prods, ['a'], { zoneId: 'zone-off' }, fm, zm).ok && !T.bulkMoveUpdates(prods, ['a'], { familyId: 'fam-z' }, fm, zm).ok && !T.bulkMoveUpdates(prods, ['a'], { zoneId: 'nope' }, fm, zm).ok);
ok('H.6 Aucune cible → refusé', !T.bulkMoveUpdates(prods, ['a'], {}, fm, zm).ok);
r = T.bulkMoveUpdates(prods, ['a', 'b', 'c'], { familyId: 'fam-a', zoneId: 'zone-1' }, fm, zm);
ok('H.7 Jamais de quantité dans un déplacement', r.updates.every(x => Object.keys(x.set).every(k => T.PRODUCT_TAX_FIELDS.includes(k))));

console.log('--- I. Renommage, compteurs, lots, QR ---');
const rp = [{ id: 'a', zoneId: 'zone-1', location: 'Un' }, { id: 'b', zoneId: 'zone-1', location: 'Un' }, { id: 'c', zoneId: 'zone-2', location: 'Deux' }];
const ru = T.renameUpdates(rp, 'zone', 'zone-1', ' Un bis ');
ok('I.1 Renommage : libellé recopié sur les articles de la zone seulement', ru.length === 2 && ru.every(x => x.set.location === 'Un bis' && Object.keys(x.set).length === 1));
ok('I.2 Renommage famille', T.renameUpdates([{ id: 'a', familyId: 'f', category: 'Old' }], 'family', 'f', 'New')[0].set.category === 'New');
ok('I.3 Compteurs par zone', JSON.stringify(T.countBy(rp, 'zone')) === JSON.stringify({ 'zone-1': 2, 'zone-2': 1 }));
ok('I.4 Lots de 400', T.chunk(new Array(1001).fill(0), 400).map(c => c.length).join() === '400,400,201');
ok('I.5 QR : identifiant stable', T.zoneQrText({ id: 'zone-armoire-a3' }) === 'MX-ZONE:zone-armoire-a3');
const zl = [{ id: 'zone-armoire-a3', name: 'Armoire A3', active: true }];
ok('I.6 QR nouveau format → zoneId', JSON.stringify(T.parseZoneQr('MX-ZONE:zone-armoire-a3', zl)) === '{"zoneId":"zone-armoire-a3"}');
ok('I.7 Ancienne étiquette (nom) → zone reconnue par nom', JSON.stringify(T.parseZoneQr('mx-zone:armoire  a3', zl)) === '{"zoneId":"zone-armoire-a3"}');
ok('I.8 Texte inconnu → ancien périmètre par libellé ; vide → null', JSON.stringify(T.parseZoneQr('Hall B', zl)) === '{"location":"Hall B"}' && T.parseZoneQr('  ', zl) === null);
ok('I.9 Tri : ordre puis nom', T.sortRefs([{ name: 'B', order: 2 }, { name: 'A', order: 2 }, { name: 'C', order: 1 }]).map(x => x.name).join('') === 'CAB');
ok('I.10 Référentiels actifs uniquement', T.activeRefs([{ name: 'a', active: false }, { name: 'b' }]).length === 1);

console.log('--- R. Régressions de la revue (I1, I3, I4, M5, M6) ---');
// I1 — inventaires en cours : migration / renommage / déplacement
const ckLabel = { id: 'c1', status: 'in_progress', location: 'armoire a3 ', userName: 'Jordan' };
const ckZone  = { id: 'c2', status: 'in_progress', location: 'Armoire A3', zoneId: 'zone-armoire-a3' };
const ckAll   = { id: 'c3', status: 'in_progress', location: 'Tous les produits' };
const ckDone  = { id: 'c4', status: 'done', location: 'armoire a3 ' };
const ckCommit = { id: 'c5', status: 'committing', location: 'Réserve' };
const legacyP = [{ id: 'a', location: 'armoire a3 ' }, { id: 'b', location: 'Réserve' }, { id: 'c', location: 'Armoire A3', zoneId: 'zone-armoire-a3' }];
const migUps = [{ id: 'a', set: { zoneId: 'zone-armoire-a3', location: 'Armoire A3' } }, { id: 'b', set: { zoneId: 'zone-reserve', location: 'Réserve' } }];
const cf1 = T.checkConflicts([ckLabel, ckAll, ckDone], legacyP, migUps);
ok('R.1 Migration : inventaire par libellé « armoire a3 » en cours → conflit (article a sortirait)', cf1.length === 1 && cf1[0].check.id === 'c1' && cf1[0].productIds.join() === 'a', cf1);
ok('R.2 Inventaire « Tous les produits » et inventaire validé : jamais en conflit', T.checkConflicts([ckAll, ckDone], legacyP, migUps).length === 0);
ok('R.3 Libellé inchangé (« Réserve » → zone Réserve) : pas de conflit, même pendant la validation serveur', T.checkConflicts([ckCommit], legacyP, migUps).length === 0);
const renUps = T.renameUpdates(legacyP, 'zone', 'zone-armoire-a3', 'Armoire A3 bis');
const ckLbl2 = { id: 'c6', status: 'in_progress', location: 'Armoire A3' };
ok('R.4 Renommage : inventaire par libellé de l\'ancien nom → conflit ; inventaire par zoneId → aucun', T.checkConflicts([ckLbl2], legacyP, renUps).length === 1 && T.checkConflicts([ckZone], legacyP, renUps).length === 0);
const mvUps = [{ id: 'c', set: { zoneId: 'zone-reserve', location: 'Réserve' } }];
ok('R.5 Déplacement hors de la zone inventoriée (zoneId) → conflit ; vers la zone inventoriée « Réserve » (en validation) → conflit', T.checkConflicts([ckZone], legacyP, mvUps).length === 1 && T.checkConflicts([ckCommit], legacyP, mvUps).length === 1);
ok('R.6 Message explicite (zone, technicien, nombre d\'articles)', /armoire a3/.test(T.checkConflictMessage(cf1)) && /Jordan/.test(T.checkConflictMessage(cf1)) && /1 article/.test(T.checkConflictMessage(cf1)));
// M6 / exigence 2 — anciens libellés conservés tels quels
ok('R.7 Ancien libellé conservé à l\'identique (long, espaces) ; vide/blanc → rien', T.legacyLabel('  Armoire   A3 ') === '  Armoire   A3 ' && T.legacyLabel('x'.repeat(100)).length === 100 && T.legacyLabel('   ') === '' && T.legacyLabel(null) === '');
const bm = T.bulkMoveUpdates([{ id: 'q', category: 'Divers  ', location: 'Hall B' }], ['q'], { familyId: 'fam-autre', zoneId: 'zone-x' }, { 'fam-autre': { id: 'fam-autre', name: 'Autre' } }, { 'zone-x': { id: 'zone-x', name: 'Hall B' } });
ok('R.8 Déplacement groupé d\'un ancien article : anciens libellés conservés tels quels, même si identiques', bm.updates[0].set.legacyCategory === 'Divers  ' && bm.updates[0].set.legacyLocation === 'Hall B', bm.updates[0]);
// I4 — fiches archivées
const famsA = [{ id: 'fam-plomberie', name: 'Plomberie', active: false }];
const zonesA = [{ id: 'zone-a-definir', name: 'À définir', active: true, system: true }, { id: 'zone-reserve', name: 'Réserve', active: false }];
const prA = [{ id: 'x1', category: 'Plomberie', location: 'Réserve' }, { id: 'x2', category: 'plomberie', location: 'reserve' }];
const anA = T.analyze(prA, famsA, zonesA);
const gF = anA.families.find(g => g.key === 'plomberie'), gZ = anA.zones.find(g => g.key === 'reserve');
ok('R.9 Proposition vers une fiche archivée : signalée « réactivation »', gF.suggestion.id === 'fam-plomberie' && gF.suggestion.reactivate === true && gZ.suggestion.id === 'zone-reserve' && gZ.suggestion.reactivate === true, [gF.suggestion, gZ.suggestion]);
const plA = T.buildPlan(anA, T.defaultChoices(anA), famsA, zonesA, prA);
ok('R.10 Plan : fiches archivées RÉACTIVÉES explicitement (liste + compteurs), jamais recréées en double', plA.ok && plA.reactivate.length === 2 && plA.summary.familiesReactivated === 1 && plA.summary.zonesReactivated === 1 && !plA.createZones.some(z => z.id !== 'zone-a-definir' && /reserve/.test(z.id)) && !plA.createFamilies.some(f => /plomberie/.test(f.id)), plA.reactivate);
const plB = T.buildPlan(anA, { seedDefaults: false, families: { plomberie: { action: 'create', name: 'Plomberie' } }, zones: { reserve: { action: 'create', name: 'Réserve' } } }, famsA, zonesA, prA);
ok('R.11 « Nouvelle » fiche au nom d\'une archivée : la fiche archivée est réactivée (pas de doublon)', plB.reactivate.length === 2 && plB.updates.every(u => u.set.familyId === 'fam-plomberie' && u.set.zoneId === 'zone-reserve'));
const famsC = famsA.concat([{ id: 'fam-plomberie-2', name: 'Plomberie', active: true }]);
const anC = T.analyze(prA, famsC, zonesA);
ok('R.12 Même nom actif et archivé : la fiche ACTIVE est proposée', anC.families.find(g => g.key === 'plomberie').suggestion.id === 'fam-plomberie-2' && !anC.families.find(g => g.key === 'plomberie').suggestion.reactivate);
ok('R.13 Plan sans fiche archivée : aucune réactivation', T.buildPlan(T.analyze(products, [], []), T.defaultChoices(T.analyze(products, [], [])), [], [], products).reactivate.length === 0);
// M5 — nom réservé
ok('R.14 Zone « Tous les produits » refusée (réservée à l\'inventaire complet)', /réservé/.test(T.validateName('tous les produits', [], null, 'zone')) && T.validateName('Tous les produits', [], null, 'family') === '');

console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
process.exit(failures ? 1 : 0);
