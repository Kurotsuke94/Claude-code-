// Tests unitaires — PHASE D2-A : recalcul serveur des consommations
// (functions/cso-recalc.js). Vérifie l'IDENTITÉ avec l'algorithme historique
// du navigateur (consommations.js:_recalcMeter, recopié ci-dessous tel quel)
// et la garde anti-boucle du déclencheur. Aucune base, aucun réseau :
//   node tests/cso_recalc_test.js
'use strict';
const path = require('path');
const R = require(path.join(__dirname, '..', 'functions', 'cso-recalc.js'));
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }

// Algorithme historique du navigateur (avant D2-A), pour comparaison.
function legacyClient(readings) {
  const tsMs = R.tsMs;
  const all = readings.slice().sort((a, b) => {
    if ((a.date || '') < (b.date || '')) return -1;
    if ((a.date || '') > (b.date || '')) return 1;
    return tsMs(a.createdAt) - tsMs(b.createdAt);
  });
  const out = {}; let lastIndex = null, newLastIndex = null;
  all.forEach(r => {
    const newCons = (lastIndex !== null && r.index != null && r.index >= lastIndex) ? Math.round((r.index - lastIndex) * 1000) / 1000 : null;
    out[r.id] = newCons;
    if (r.index != null) { lastIndex = r.index; newLastIndex = r.index; }
  });
  return { values: out, lastIndex: newLastIndex };
}
const ts = (ms) => ({ toMillis: () => ms });
const apply = (readings, res) => { const v = {}; readings.forEach(r => { v[r.id] = r.consumption === undefined ? null : r.consumption; }); res.updates.forEach(u => { v[u.id] = u.consumption; }); return v; };

// Jeux de données fictifs, y compris aléatoires.
const cases = [];
cases.push([{ id: 'a', index: 100, date: '2026-11-01', createdAt: ts(1) }, { id: 'b', index: 112.345, date: '2026-11-02', createdAt: ts(2) }, { id: 'c', index: 130, date: '2026-11-03', createdAt: ts(3) }]);
cases.push([{ id: 'a', index: 100, date: '2026-11-01', createdAt: ts(1) }, { id: 'c', index: 130, date: '2026-11-03', createdAt: ts(2) }, { id: 'b', index: 110, date: '2026-11-02', createdAt: ts(3) }]); // rétroactif
cases.push([{ id: 'a', index: 500, date: '2026-11-01', createdAt: ts(1) }, { id: 'b', index: 20, date: '2026-11-02', createdAt: ts(2) }, { id: 'c', index: 35, date: '2026-11-03', createdAt: ts(3) }]); // remise à zéro
cases.push([{ id: 'a', index: 100, date: '2026-11-01', createdAt: ts(5) }, { id: 'b', index: 101, date: '2026-11-01', createdAt: ts(1) }]); // même date : createdAt
cases.push([{ id: 'a', index: null, date: '2026-11-01', createdAt: ts(1) }, { id: 'b', index: 7, date: '2026-11-02', createdAt: ts(2) }]); // index absent
let seed = 42; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
for (let n = 0; n < 40; n++) {
  const k = 1 + Math.floor(rnd() * 25), arr = [];
  for (let i = 0; i < k; i++) arr.push({ id: 'r' + i, index: rnd() < 0.08 ? null : Math.round(rnd() * 5000) / 10, date: '2026-1' + (rnd() < 0.5 ? '0' : '1') + '-' + String(1 + Math.floor(rnd() * 28)).padStart(2, '0'), createdAt: ts(Math.floor(rnd() * 1e6)), consumption: rnd() < 0.5 ? null : Math.round(rnd() * 100) });
  cases.push(arr);
}
cases.forEach((c, i) => {
  const res = R.computeConsumptions(c), leg = legacyClient(c);
  const got = apply(c, res);
  ok('1.' + (i + 1) + ' Résultat IDENTIQUE à l\'algorithme du navigateur (' + c.length + ' relevés)', JSON.stringify(got) === JSON.stringify(Object.assign({}, got, leg.values)) && Object.keys(leg.values).every(id => got[id] === leg.values[id]) && res.lastIndex === leg.lastIndex, { got, leg });
});
{
  const c = [{ id: 'a', index: 100, date: '2026-11-01', createdAt: ts(1), consumption: null }, { id: 'b', index: 110, date: '2026-11-02', createdAt: ts(2), consumption: 10 }];
  ok('2.1 Rien à réécrire quand les valeurs sont déjà justes (aucune écriture inutile)', R.computeConsumptions(c).updates.length === 0);
  const c2 = [{ id: 'a', index: 100, date: '2026-11-01', createdAt: ts(1), consumption: null }, { id: 'n', index: 105, date: '2026-11-02', createdAt: ts(3) }, { id: 'b', index: 110, date: '2026-11-03', createdAt: ts(2), consumption: 10 }];
  const r2 = R.computeConsumptions(c2);
  ok('2.2 Relevé rétroactif : seuls le nouveau relevé et le suivant sont réécrits', r2.updates.length === 2 && r2.updates.find(u => u.id === 'n').consumption === 5 && r2.updates.find(u => u.id === 'b').consumption === 5 && r2.lastIndex === 110, r2);
}
console.log('\n--- 3. Garde anti-boucle du déclencheur ---');
const base = { meterId: 'm1', index: 100, date: '2026-11-01', createdAt: ts(1), consumption: null };
ok('3.1 Création → recalcul', R.needsRecalc(null, base) === true);
ok('3.2 Suppression → recalcul', R.needsRecalc(base, null) === true);
ok('3.3 Index modifié → recalcul', R.needsRecalc(base, Object.assign({}, base, { index: 101 })) === true);
ok('3.4 Date modifiée → recalcul', R.needsRecalc(base, Object.assign({}, base, { date: '2026-11-02' })) === true);
ok('3.5 Compteur modifié → recalcul', R.needsRecalc(base, Object.assign({}, base, { meterId: 'm2' })) === true);
ok('3.6 SEULE la consommation change (écriture du recalcul) → AUCUN recalcul (pas de boucle)', R.needsRecalc(base, Object.assign({}, base, { consumption: 5 })) === false);
ok('3.7 Champs annexes (motif, editedBy) seuls → aucun recalcul', R.needsRecalc(base, Object.assign({}, base, { motif: 'x', editedBy: 'Kevin' })) === false);

console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
process.exit(failures ? 1 : 0);
