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

console.log('--- F. Quantité à commander unifiée (Maximum → Recommandé → 2 × Minimum) ---');
ok('F.1 Maximum seul : 12 − 5 = 7', SC.needQty({ qty: 5, maxQty: 12 }) === 7);
ok('F.2 Recommandé seul : 10 − 4 = 6', SC.needQty({ qty: 4, recQty: 10 }) === 6);
ok('F.3 Maximum ET Recommandé : le Maximum l\'emporte (20 − 5 = 15, pas 10 − 5)', SC.needQty({ qty: 5, maxQty: 20, recQty: 10 }) === 15);
ok('F.4 Ni l\'un ni l\'autre : 2 × Minimum (2 × 3 − 1 = 5)', SC.needQty({ qty: 1, minQty: 3 }) === 5);
ok('F.5 Stock au-dessus du Maximum : 0, jamais négatif', SC.needQty({ qty: 30, maxQty: 12 }) === 0 && SC.needQty({ qty: 9, minQty: 2 }) === 0);
ok('F.6 Valeurs texte ("3", "10") et quantité absente', SC.needQty({ qty: '3', maxQty: '10' }) === 7 && SC.needQty({ maxQty: 4 }) === 4);
ok('F.7 Maximum explicitement 0 : rien à commander', SC.needQty({ qty: 0, maxQty: 0, minQty: 5 }) === 0);
ok('F.8 Quantité comptée fournie (inventaire) : max − compté', SC.needQty({ qty: 9, maxQty: 10 }, 2) === 8);
ok('F.9 Article vide / invalide : 0', SC.needQty({}) === 0 && SC.needQty(null) === 0);
// Même règle que la fonction serveur des inventaires (functions/stock-check.js,
// maxQtyOf) : fonction extraite du fichier source et comparée sur des cas.
{
  // Fins de ligne normalisées (CRLF sous Windows avec core.autocrlf) : le
  // découpage ci-dessous suppose des LF.
  const src = require('fs').readFileSync(require('path').join(__dirname, '../functions/stock-check.js'), 'utf8').replace(/\r\n/g, '\n');
  const fToQty = src.match(/function toQty\(v\)[^\n]*\n/)[0];
  const fMax = src.match(/function maxQtyOf\(p\) \{[\s\S]*?\n\}\n/)[0];
  const serverMax = new Function(fToQty + fMax + 'return maxQtyOf;')();
  const cases = [{ maxQty: 20, recQty: 10, minQty: 3 }, { recQty: 7, minQty: 3 }, { minQty: 4 }, { maxQty: '', recQty: 5 }, { maxQty: null, minQty: 2 }, { maxQty: 0, minQty: 9 }, { maxQty: '15' }, {}];
  ok('F.10 Même repli que le serveur (functions/stock-check.js maxQtyOf) sur 8 cas', cases.every(p => serverMax(p) === SC.maxQty(p)), cases.map(p => [serverMax(p), SC.maxQty(p)]));
}

console.log('--- G. Motifs (D6) ---');
ok('G.1 Liste des motifs', JSON.stringify(SC.REASONS) === JSON.stringify(['Intervention', 'Réception', 'Retour', 'Casse ou perte', 'Autre']));
ok('G.2 Motif + commentaire', SC.reasonText('Intervention', ' chambre  12 ') === 'Intervention — chambre 12');
ok('G.3 Motif seul / commentaire seul / rien', SC.reasonText('Retour', '') === 'Retour' && SC.reasonText('', 'Chambre 12') === 'Chambre 12' && SC.reasonText('', '') === '');
ok('G.4 Motif inconnu ignoré (commentaire seul conservé)', SC.reasonText('<b>x</b>', 'ok') === 'ok');
ok('G.5 Limité à 200 caractères', SC.reasonText('Autre', 'y'.repeat(500)).length === 200);

console.log('--- H. Numéro de bon de commande ---');
const num = SC.orderNumber(new Date(2026, 10, 20), 'aB3xZZ9qq');
ok('H.1 Format CMD-AAMMJJ-XXXX (4 derniers caractères de l\'identifiant)', num === 'CMD-261120-Z9QQ', num);
ok('H.2 Deux identifiants différents → deux numéros différents le même jour', SC.orderNumber(new Date(2026, 0, 2), 'auto_k9a1') !== SC.orderNumber(new Date(2026, 0, 2), 'auto_k9a2'));
ok('H.3 Identifiant trop court : aucun numéro (refus explicite)', SC.orderNumber(new Date(), 'ab') === null);

console.log('--- I. Réception de bon de commande ---');
ok('I.1 Identifiant de mouvement stable', SC.receiptMovementId('o1', 2, 'p9') === 'rcv-o1-2-p9' && SC.receiptMovementId('o1', 2, 'p9') === SC.receiptMovementId('o1', '2', 'p9'));
ok('I.2 Distinct par réception et par article', new Set([SC.receiptMovementId('o1', 1, 'p1'), SC.receiptMovementId('o1', 2, 'p1'), SC.receiptMovementId('o1', 1, 'p2'), SC.receiptMovementId('o2', 1, 'p1')]).size === 4);
ok('I.3 Conforme à docIdOk (^[A-Za-z0-9_.:-]{1,200}$)', /^[A-Za-z0-9_.:-]{1,200}$/.test(SC.receiptMovementId('AbC123xyz', 1, 'Zz09')));
ok('I.4 Identifiants invalides refusés (null)', [SC.receiptMovementId('o/1', 1, 'p'), SC.receiptMovementId('o1', 0, 'p'), SC.receiptMovementId('', 1, 'p'), SC.receiptMovementId('o1', 1, 'p 1'), SC.receiptMovementId('o1', 1, 'x'.repeat(200))].every(v => v === null));
const oldOrder = { number: 'CMD-001', items: [{ id: 'p1', name: 'A', qty: 1, minQty: 2, recQty: 8, need: 7 }, { id: 'p2', name: 'B', need: '3' }, { id: 'p1', name: 'A', need: 1 }, { name: 'sans id', need: 4 }] };
const ol = SC.orderLines(oldOrder);
ok('I.5 Ancien format de bon lu sans modification (doublon fusionné, ligne sans id ignorée)', ol.length === 2 && ol[0].id === 'p1' && ol[0].need === 8 && ol[1].need === 3, ol);
ok('I.6 Aucun reçu : reste = commandé', JSON.stringify(SC.remainingByProduct(oldOrder)) === '{"p1":8,"p2":3}');
const partial = Object.assign({}, oldOrder, { receipts: [{ n: 1, kind: 'physical', lines: { p1: 5 } }] });
ok('I.7 Après une réception partielle (5/8) : reste 3 et 3', JSON.stringify(SC.remainingByProduct(partial)) === '{"p1":3,"p2":3}');
const over = Object.assign({}, oldOrder, { receipts: [{ n: 1, lines: { p1: 6 } }, { n: 2, lines: { p1: 5, p2: 1 } }] });
ok('I.8 Reçu au-delà du commandé : reste 0, jamais négatif', SC.remainingByProduct(over).p1 === 0 && SC.remainingByProduct(over).p2 === 2);
ok('I.9 Clôture administrative : n\'ajoute aucune quantité reçue', JSON.stringify(SC.receivedByProduct({ receipts: [{ n: 1, kind: 'administrative', lines: { p1: 9 } }] })) === '{}');
ok('I.10 Numéro de réception : 1, puis suivant, et réception en cours conservée', SC.nextReceiptNo({}) === 1 && SC.nextReceiptNo(over) === 3 && SC.nextReceiptNo(Object.assign({}, over, { receiving: { n: 2 } })) === 2);
ok('I.11 L\'objet bon n\'est jamais modifié par ces calculs', JSON.stringify(oldOrder.items[0]) === '{"id":"p1","name":"A","qty":1,"minQty":2,"recQty":8,"need":7}');

console.log('--- J. Export CSV : injection de formules (m-B) ---');
const dangerous = ['=SUM(A1)', '+1+1', '-2+3', '@cmd', ' =1', '   +A1', '\t=1', '\r=1', '\n=1', '\u0000=1', '\u001f@x', '\u00a0=1', '\u200b=1', '\ufeff=1', '\uff1d1', '\tTexte', '-A1', '+ 5 x'];
ok('J.1 Préfixes dangereux (=, +, -, @, tabulation, CR, LF, espaces / contrôles / espaces Unicode avant, variantes pleine chasse) : apostrophe ajoutée', dangerous.every(v => SC.csvSafeText(v) === "'" + v), dangerous.filter(v => SC.csvSafeText(v) !== "'" + v));
const normal = ['Vis M6', 'a=b', "l'atelier", 'Câble 3G1,5', 'Réserve (à classer)', '', 'x@y.fr', 'Tuyau -PER-'];
ok('J.2 Valeurs normales inchangées (y compris « = » ou « @ » au milieu)', normal.every(v => SC.csvSafeText(v) === v), normal.filter(v => SC.csvSafeText(v) !== v));
ok('J.3 Nombres et texte purement numérique inchangés (-5, -5,5, +3, 12, 0, 1.25)', [-5, 0, 42, 1.25].every(v => SC.csvSafeText(v) === String(v)) && ['-5', '-5,5', '+3', '12', ' -7 '].every(v => SC.csvSafeText(v) === v));
ok('J.4 Idempotent : aucune double neutralisation', dangerous.concat(normal).every(v => SC.csvSafeText(SC.csvSafeText(v)) === SC.csvSafeText(v)));
ok('J.5 Cellule : guillemets doublés, virgule et retour à la ligne conservés entre guillemets', SC.csvCell('Tuyau "PER", 16\nmm') === '"Tuyau ""PER"", 16\nmm"' && SC.csvCell('=1,"a"') === '"\'=1,""a"""');
ok('J.6 Cellule : null / undefined → vide ; nombre → texte', SC.csvCell(null) === '""' && SC.csvCell(undefined) === '""' && SC.csvCell(7) === '"7"');
console.log('--- K. Auteur Administrateur sans adresse e-mail (m-D) ---');
ok('K.1 Sans nom d\'affichage : « Administrateur » (jamais l\'adresse e-mail)', SC.adminDisplayName({ uid: 'a', email: 'chef@exemple.fr' }) === 'Administrateur');
ok('K.2 Nom d\'affichage renseigné : conservé (espaces retirés)', SC.adminDisplayName({ email: 'chef@exemple.fr', displayName: '  Chef Atelier ' }) === 'Chef Atelier');
ok('K.3 Nom d\'affichage qui ressemble à une adresse e-mail : « Administrateur »', SC.adminDisplayName({ displayName: 'chef@exemple.fr' }) === 'Administrateur');
ok('K.4 Absent / vide / null : « Administrateur » ; limité à 120 caractères', SC.adminDisplayName(null) === 'Administrateur' && SC.adminDisplayName({ displayName: '   ' }) === 'Administrateur' && SC.adminDisplayName({ displayName: 'x'.repeat(200) }).length === 120);

console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
process.exit(failures ? 1 : 0);
