// Tests unitaires — assets/js/utils/stock-core.js (logique pure des
// mouvements de stock). Exécution : node tests/stock_core_test.js
const SC = require('../assets/js/utils/stock-core.js');
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' → ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }

console.log('--- A. Lecture des quantités ---');
ok('A.1 toQty(8) = 8', SC.toQty(8) === 8);
ok('A.2 toQty("8") = 8 (anciens produits)', SC.toQty('8') === 8);
ok('A.3 toQty(undefined / "" / "abc" / -3) = 0', [undefined, '', 'abc', -3].every(v => SC.toQty(v) === 0));
ok('A.4 parseInput("12") = 12', SC.parseInput('12') === 12);
ok('A.5 parseInput refuse décimal, négatif, texte, vide', ['1.5', '-2', 'abc', '', ' ', '1e3'].every(v => SC.parseInput(v) === null));
ok('A.6 parseInput(" 7 ") = 7 (espaces tolérés)', SC.parseInput(' 7 ') === 7);
ok('A.7 parseInput au-delà du maximum : refusé', SC.parseInput('99999999') === null);

console.log('--- B. Calcul des mouvements ---');
let m = SC.compute('ajout', 5, '3');
ok('B.1 Ajout 5 + 3 = 8, delta +3', m.ok && m.qtyBefore === 5 && m.qtyAfter === 8 && m.delta === 3, m);
m = SC.compute('retrait', 5, 2);
ok('B.2 Retrait 5 − 2 = 3, delta −2', m.ok && m.qtyAfter === 3 && m.delta === -2, m);
m = SC.compute('retrait', 5, 6);
ok('B.3 Retrait supérieur au stock : refusé avec message clair', !m.ok && /stock actuel 5/.test(m.error), m);
ok('B.4 Retrait de tout le stock (5 − 5 = 0) : accepté', SC.compute('retrait', 5, 5).qtyAfter === 0);
ok('B.5 Ajout / retrait de 0 : refusés', !SC.compute('ajout', 5, 0).ok && !SC.compute('retrait', 5, 0).ok);
m = SC.compute('correction', 5, 12);
ok('B.6 Correction 5 → 12 (valeur absolue), delta +7', m.ok && m.qtyAfter === 12 && m.delta === 7, m);
ok('B.7 Correction identique au stock : refusée (aucun mouvement inutile)', !SC.compute('correction', 5, 5).ok);
ok('B.8 Correction à 0 : acceptée', SC.compute('correction', 5, 0).qtyAfter === 0);
ok('B.9 Inventaire = valeur comptée', SC.compute('inventaire', 5, 9).qtyAfter === 9);
ok('B.10 Type inconnu : refusé', !SC.compute('vol', 5, 1).ok);
ok('B.11 Quantité d\'origine texte "8" + 1 = 9', SC.compute('ajout', '8', 1).qtyAfter === 9);
ok('B.12 Saisie invalide : refusée', !SC.compute('ajout', 5, 'x').ok);

console.log('--- C. Droits par type ---');
ok('C.1 Technicien : ajout et retrait autorisés', SC.canUse('ajout', false) && SC.canUse('retrait', false));
ok('C.2 Technicien : correction refusée', !SC.canUse('correction', false));
ok('C.3 Responsable : correction autorisée', SC.canUse('correction', true));
ok('C.4 Type inconnu : refusé à tous', !SC.canUse('x', true));

console.log('--- D. Document de mouvement ---');
const d = SC.movementDoc({ id: 'p1', name: 'Ampoule', location: 'Armoire A' }, SC.compute('ajout', 2, 3), { name: 'Jordan', userId: 'jordan' }, { reason: 'Livraison' });
ok('D.1 Champs attendus (produit, type, avant/après, delta, auteur, motif)', d.productId === 'p1' && d.productName === 'Ampoule' && d.type === 'ajout' && d.qtyBefore === 2 && d.qtyAfter === 5 && d.delta === 3 && d.byUserId === 'jordan' && d.reason === 'Livraison', d);
ok('D.2 Pas de checkId hors inventaire', !('checkId' in d));
ok('D.3 Motif tronqué à 200 caractères', SC.movementDoc({ id: 'p' }, SC.compute('ajout', 0, 1), {}, { reason: 'x'.repeat(500) }).reason.length === 200);

console.log('--- E. Stock faible (carte « Stock critique » corrigée) ---');
ok('E.1 qty 2 ≤ min 3 : faible', SC.isLow({ qty: 2, minQty: 3 }));
ok('E.2 qty 3 = min 3 : faible', SC.isLow({ qty: 3, minQty: 3 }));
ok('E.3 qty 4 > min 3 : normal', !SC.isLow({ qty: 4, minQty: 3 }));
ok('E.4 Sans minimum (0) : jamais faible', !SC.isLow({ qty: 0, minQty: 0 }));
ok('E.5 Valeurs texte ("1" / "5") : faible', SC.isLow({ qty: '1', minQty: '5' }));
ok('E.6 Anciens champs quantity/minStock ignorés (jamais utilisés par le stock)', !SC.isLow({ quantity: 0, minStock: 5 }));
ok('E.7 maxQty : max, sinon recommandé, sinon 2 × min', SC.maxQty({ maxQty: 20 }) === 20 && SC.maxQty({ recQty: 12 }) === 12 && SC.maxQty({ minQty: 4 }) === 8);

console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
process.exit(failures ? 1 : 0);
