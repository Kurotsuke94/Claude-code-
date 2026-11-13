// ── RECALCUL DES CONSOMMATIONS (CSO) — Phase D2-A ──────────────────────────
// Le recalcul chronologique des consommations d'un compteur n'est plus écrit
// par le navigateur d'un technicien (qui ne peut plus modifier un relevé
// existant, voir firestore.rules) : il est fait ici, côté serveur (Admin SDK,
// non soumis aux règles ni à leurs limites de lectures par lot).
//
// Algorithme IDENTIQUE à consommations.js:_recalcMeter : relevés triés par
// date puis createdAt ; consommation = index − index précédent (arrondi au
// millième) si l'index ne diminue pas, sinon null ; lastIndex du compteur =
// index du dernier relevé chronologique.
//
// Anti-boucle : le déclencheur ne recalcule que si un relevé est créé ou
// supprimé, ou si son index, sa date, son compteur ou createdAt change — une
// écriture qui ne modifie QUE `consumption` (celle de ce recalcul) est
// ignorée. Seuls les relevés dont la valeur change sont réécrits.
'use strict';

function tsMs(ts) {
  if (!ts) return 0;
  if (typeof ts.toMillis === 'function') return ts.toMillis();
  if (ts._seconds != null) return ts._seconds * 1000;
  if (ts.seconds != null) return ts.seconds * 1000;
  return 0;
}

// Pur : [{ id, index, date, createdAt, consumption }] → { updates: [{ id, consumption }], lastIndex }
function computeConsumptions(readings) {
  const all = (readings || []).slice().sort((a, b) => {
    if ((a.date || '') < (b.date || '')) return -1;
    if ((a.date || '') > (b.date || '')) return 1;
    return tsMs(a.createdAt) - tsMs(b.createdAt);
  });
  const updates = [];
  let lastIndex = null, newLastIndex = null;
  all.forEach(r => {
    const newCons = (lastIndex !== null && r.index != null && r.index >= lastIndex)
      ? Math.round((r.index - lastIndex) * 1000) / 1000
      : null;
    const cur = (r.consumption === undefined) ? null : r.consumption;
    if (cur !== newCons) updates.push({ id: r.id, consumption: newCons });
    if (r.index != null) { lastIndex = r.index; newLastIndex = r.index; }
  });
  return { updates, lastIndex: newLastIndex };
}

const WATCHED = ['index', 'date', 'meterId'];
function needsRecalc(before, after) {
  if (!before || !after) return true;                   // création ou suppression
  for (const k of WATCHED) if (before[k] !== after[k]) return true;
  return tsMs(before.createdAt) !== tsMs(after.createdAt);
}

async function recalcMeter(db, meterId) {
  if (!meterId) return { updated: 0 };
  const snap = await db.collection('cso_readings').where('meterId', '==', meterId).get();
  const { updates, lastIndex } = computeConsumptions(snap.docs.map(d => Object.assign({ id: d.id }, d.data())));
  for (let i = 0; i < updates.length; i += 400) {
    const b = db.batch();
    updates.slice(i, i + 400).forEach(u => b.update(db.collection('cso_readings').doc(u.id), { consumption: u.consumption }));
    await b.commit();
  }
  if (lastIndex !== null) {
    const mRef = db.collection('cso_meters').doc(meterId);
    const m = await mRef.get();
    if (m.exists && m.data().lastIndex !== lastIndex) await mRef.update({ lastIndex });
  }
  return { updated: updates.length, lastIndex };
}

async function onReadingChange(db, before, after) {
  if (!needsRecalc(before, after)) return { skipped: true };
  const ids = new Set();
  if (before && before.meterId) ids.add(before.meterId);
  if (after && after.meterId) ids.add(after.meterId);
  const out = {};
  for (const id of ids) out[id] = await recalcMeter(db, id);
  return out;
}

module.exports = { computeConsumptions, needsRecalc, recalcMeter, onReadingChange, tsMs };
