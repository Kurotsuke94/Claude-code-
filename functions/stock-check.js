// ════════════════════════════════════════════════════════════════════════
// VALIDATION D'UN INVENTAIRE (état des lieux de stock) — CÔTÉ SERVEUR.
// Fonction appelable commitStockCheck (index.js). Seul chemin autorisé pour
// écrire les quantités inventoriées, les lignes d'inventaire et les
// mouvements « inventaire » (firestore.rules l'interdit au navigateur —
// correctifs F1 / F2 / F3).
//
// Contrôles AVANT toute écriture : appelant (administrateur ou session PIN
// valide : révocation, appareil, compte actif — resolveActor) ; état des
// lieux existant et « en cours » ; chaque ligne = produit EXISTANT de la
// zone de l'état des lieux ; quantités entières 0 … 1 000 000.
//
// ── ≤ 150 lignes : UNE transaction, tout ou rien (≤ 3 × 150 + 1 = 451
//    écritures, limite 500). Un état des lieux « en validation » (grand
//    inventaire interrompu) est REFUSÉ par ce chemin (correctif P3).
//
// ── > 150 lignes (correctifs P2 / P3 / P4) :
//    1. Pré-vérification de toutes les lignes (existence, zone).
//    2. Transaction de VERROU : l'état des lieux doit être « en cours » ;
//       la saisie complète est enregistrée côté serveur
//       (stock_checks/{id}/commit/{runId}, illisible pour le navigateur) et
//       devient la SEULE source de vérité ; l'état passe « en validation »
//       avec un identifiant d'exécution (runId) et un BAIL exclusif
//       (leaseId + échéance). Un second appareil reçoit un refus clair ; sa
//       saisie ne remplace jamais la première.
//    3. Paquets de 150 lignes dans l'ordre enregistré, chacun dans une
//       transaction qui vérifie : runId, bail détenu, paquet pas encore
//       fait, et — au moment même de l'écriture — l'existence et la ZONE de
//       chaque produit (P4). Lignes, quantités, mouvements et marque
//       « paquet fait » sont écrits ensemble : un paquet n'est jamais
//       appliqué deux fois. Le bail est prolongé à chaque paquet.
//    4. Vérification de TOUTES les lignes écrites (présence et quantité
//       conformes à la saisie enregistrée), puis clôture transactionnelle :
//       produits contrôlés = nombre exact de lignes enregistrées.
//    Reprise (même appareil, autre appareil, après rechargement, coupure ou
//    redémarrage) : { checkId, resumeRunId } — jamais de nouvelle saisie.
//    Acceptée seulement si le bail est EXPIRÉ (aucune exécution vivante) ;
//    l'exécution expirée qui se réveillerait ne peut plus rien écrire (bail
//    perdu). Les paquets déjà faits ne sont pas rejoués.
//    Produit changé de zone pendant la validation : le paquet n'est PAS
//    écrit, l'état des lieux reste « en validation » avec l'erreur
//    (commitError) et le bail libéré ; après remise du produit dans sa zone,
//    la reprise termine sans doublon — jamais de clôture incohérente.
// ════════════════════════════════════════════════════════════════════════
const crypto = require("crypto");
const { Timestamp, FieldValue } = require("firebase-admin/firestore");

const CHUNK = 150;
const MAX_LINES = 2000;
const MAX_QTY = 1000000;
const LEASE_MS = 120000;
const ALL_LOCATIONS = "Tous les produits";
// Familles et Zones V1 : zone système des articles sans emplacement
// (= ZONE_UNDEF_ID de assets/js/utils/stock-taxonomy.js).
const ZONE_UNDEF_ID = "zone-a-definir";

class StockCheckError extends Error {
  constructor(code, message, details) { super(message); this.code = code; this.details = details; }
}
const fail = (code, msg, details) => { throw new StockCheckError(code, msg, details); };
const newId = () => crypto.randomBytes(12).toString("hex");

function toQty(v) { const n = parseInt(v, 10); return isNaN(n) || n < 0 ? 0 : n; }
function maxQtyOf(p) {
  if (p.maxQty !== undefined && p.maxQty !== null && p.maxQty !== "") return toQty(p.maxQty);
  if (p.recQty) return toQty(p.recQty);
  return toQty(p.minQty) * 2;
}
const ID_RE = /^[A-Za-z0-9_-]{1,120}$/;

// Lignes transmises → [{ productId, counted }] triées par produit (ordre
// déterministe des paquets).
function parseCounts(counts) {
  if (!counts || typeof counts !== "object" || Array.isArray(counts)) fail("invalid-argument", "Quantités manquantes.");
  const ids = Object.keys(counts);
  if (!ids.length) fail("invalid-argument", "Saisissez au moins une quantité avant de valider.");
  if (ids.length > MAX_LINES) fail("invalid-argument", "Trop de lignes (" + ids.length + ").");
  return ids.map(id => {
    if (!ID_RE.test(id)) fail("invalid-argument", "Identifiant de produit invalide.");
    const v = counts[id];
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > MAX_QTY) fail("invalid-argument", "Quantité invalide pour un produit (entier de 0 à " + MAX_QTY + ").");
    return { productId: id, counted: v };
  }).sort((a, b) => (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0));
}

// Zone EFFECTIVE d'un article — MÊME règle que stock-taxonomy.js
// (effectiveZoneId) : zoneId renseigné → cette zone ; sinon, sans
// emplacement → « À définir » ; sinon (ancien article non migré) → aucune.
function effectiveZoneId(product) {
  if (product && typeof product.zoneId === "string" && product.zoneId) return product.zoneId;
  return String((product && product.location) || "").trim() ? null : ZONE_UNDEF_ID;
}
// Périmètre : état des lieux par identifiant de zone (Familles et Zones V1 :
// renommer une zone ne sort aucun article du périmètre) ; sinon ancien
// périmètre par libellé, et « Tous les produits ».
function inScope(check, product) {
  if (typeof check.zoneId === "string" && check.zoneId) return effectiveZoneId(product) === check.zoneId;
  if (check.location === ALL_LOCATIONS) return true;
  return String(product.location || "") === String(check.location || "");
}
function scopeIssues(check, lines, snaps) {
  const missing = [], moved = [];
  snaps.forEach((s, i) => {
    if (!s.exists) missing.push(lines[i].productId);
    else if (!inScope(check, s.data())) moved.push(s.data().name || lines[i].productId);
  });
  return { missing, moved };
}
function assertScope(check, lines, snaps) {
  const { missing, moved } = scopeIssues(check, lines, snaps);
  if (missing.length) fail("failed-precondition", "Produit introuvable : " + missing.join(", ") + ".", { kind: "missing", products: missing });
  if (moved.length) fail("permission-denied", "Ligne étrangère à cet état des lieux : « " + moved.join(" », « ") + " ».", { kind: "zone", products: moved });
}

// Écritures d'un paquet dans la transaction tx (lecture des produits FAITE
// ICI : zone et quantité « avant » relues au moment même de l'écriture).
async function _writeLines(db, tx, checkRef, check, lines, actor, now) {
  const refs = lines.map(l => db.collection("products").doc(l.productId));
  const snaps = await tx.getAll(...refs);
  assertScope(check, lines, snaps);
  let toOrder = 0, movements = 0;
  snaps.forEach((s, i) => {
    const p = s.data(), line = lines[i];
    const before = toQty(p.qty), counted = line.counted, max = maxQtyOf(p), need = Math.max(0, max - counted);
    if (need > 0) toOrder++;
    tx.set(checkRef.collection("items").doc(line.productId), {
      productId: line.productId, productName: p.name || "", reference: p.ref || "", location: p.location || "",
      ...(p.zoneId ? { zoneId: String(p.zoneId) } : {}),
      countedQty: counted, minQty: toQty(p.minQty), maxQty: max, qtyToOrder: need,
      status: need > 0 ? (counted <= 0 ? "rupture" : "a_commander") : "optimal",
    });
    tx.update(refs[i], { qty: counted, lastCheckAt: now, lastCheckId: checkRef.id });
    if (before !== counted) {
      movements++;
      tx.set(db.collection("stock_movements").doc(checkRef.id + "_" + line.productId), {
        productId: line.productId, productName: p.name || "", location: p.location || "",
        ...(p.zoneId ? { zoneId: String(p.zoneId) } : {}),
        type: "inventaire", qtyBefore: before, qtyAfter: counted, delta: counted - before, reason: "",
        checkId: checkRef.id, byName: actor.name, byUserId: actor.userId, at: now,
      });
    }
  });
  return { toOrder, movements };
}

function _statusError(check) {
  if (check.status === "done") fail("already-exists", "Cet état des lieux est déjà validé.");
  if (check.status === "cancelled") fail("failed-precondition", "Cet état des lieux a été abandonné.");
  if (check.status === "committing") fail("failed-precondition", "Une validation de cet état des lieux est déjà en cours ou interrompue : utilisez « Reprendre la validation ».", { kind: "committing", runId: check.commitRunId || null });
  fail("failed-precondition", "Cet état des lieux n'est pas en cours.");
}

// ── Point d'entrée ───────────────────────────────────────────────────────
// data : { checkId, counts }            → nouvelle validation ;
//        { checkId, resumeRunId }       → reprise d'une validation interrompue.
// opts (tests uniquement) : { clock: () => ms, stopAfterChunks: n }.
async function commit(db, actor, data, opts) {
  opts = opts || {};
  const clock = opts.clock || (() => Date.now());
  const checkId = data && data.checkId;
  if (typeof checkId !== "string" || !ID_RE.test(checkId)) fail("invalid-argument", "État des lieux invalide.");
  const checkRef = db.collection("stock_checks").doc(checkId);
  if (data.resumeRunId !== undefined) return _resume(db, actor, checkRef, data.resumeRunId, clock, opts);

  const lines = parseCounts(data.counts);
  const now = Timestamp.now();

  if (lines.length <= CHUNK) {
    // Petit inventaire : tout ou rien, jamais sur un état « en validation » (P3).
    return db.runTransaction(async tx => {
      const cs = await tx.get(checkRef);
      if (!cs.exists) fail("not-found", "État des lieux introuvable.");
      const check = cs.data();
      if (check.status !== "in_progress") _statusError(check);
      const r = await _writeLines(db, tx, checkRef, check, lines, actor, now);
      tx.update(checkRef, {
        status: "done", checkedProducts: lines.length, productsToOrder: r.toOrder, draftCounts: FieldValue.delete(),
        updatedAt: now, validatedAt: now, validatedBy: actor.name, validatedByUserId: actor.userId,
      });
      return { ok: true, checkId, checkedProducts: lines.length, productsToOrder: r.toOrder, movements: r.movements, chunks: 1 };
    });
  }

  // 1. Pré-vérification (aucune écriture).
  const pre = await checkRef.get();
  if (!pre.exists) fail("not-found", "État des lieux introuvable.");
  if (pre.data().status !== "in_progress") _statusError(pre.data());
  for (let i = 0; i < lines.length; i += 300) {
    const part = lines.slice(i, i + 300);
    assertScope(pre.data(), part, await db.getAll(...part.map(l => db.collection("products").doc(l.productId))));
  }
  // 2. Verrou + saisie enregistrée (même transaction).
  const runId = newId(), leaseId = newId();
  const chunks = Math.ceil(lines.length / CHUNK);
  const inputRef = checkRef.collection("commit").doc(runId);
  await db.runTransaction(async tx => {
    const cs = await tx.get(checkRef);
    if (!cs.exists) fail("not-found", "État des lieux introuvable.");
    if (cs.data().status !== "in_progress") _statusError(cs.data());
    const counts = {};
    lines.forEach(l => { counts[l.productId] = l.counted; });
    tx.set(inputRef, {
      runId, counts, order: lines.map(l => l.productId), total: lines.length, chunkSize: CHUNK, chunks,
      location: cs.data().location || "", createdAt: now, byName: actor.name, byUserId: actor.userId,
    });
    tx.update(checkRef, {
      status: "committing", commitRunId: runId, commitTotal: lines.length, commitChunks: chunks,
      commitDoneChunks: [], commitProcessed: 0, commitLeaseId: leaseId, commitLeaseUntil: clock() + LEASE_MS,
      commitBy: actor.name, commitByUserId: actor.userId, commitStartedAt: now, commitError: null, updatedAt: now,
    });
  });
  return _runChunks(db, actor, checkRef, runId, leaseId, clock, opts, false);
}

// Reprise : uniquement l'exécution enregistrée, bail expiré requis.
async function _resume(db, actor, checkRef, runId, clock, opts) {
  if (typeof runId !== "string" || !/^[a-f0-9]{24}$/.test(runId)) fail("invalid-argument", "Identifiant d'exécution invalide.");
  const leaseId = newId();
  await db.runTransaction(async tx => {
    const cs = await tx.get(checkRef);
    if (!cs.exists) fail("not-found", "État des lieux introuvable.");
    const c = cs.data();
    if (c.status === "done") fail("already-exists", "Cet état des lieux est déjà validé.");
    if (c.status !== "committing") fail("failed-precondition", "Aucune validation interrompue à reprendre pour cet état des lieux.");
    if (c.commitRunId !== runId) fail("permission-denied", "Identifiant d'exécution inconnu pour cet état des lieux.");
    const left = (c.commitLeaseUntil || 0) - clock();
    if (left > 0) fail("failed-precondition", "Validation en cours sur un autre appareil — réessayez dans " + Math.ceil(left / 1000) + " s.", { kind: "lease", retryInMs: left });
    tx.update(checkRef, { commitLeaseId: leaseId, commitLeaseUntil: clock() + LEASE_MS, commitResumedBy: actor.name, commitResumedByUserId: actor.userId, commitError: null, updatedAt: Timestamp.now() });
  });
  return _runChunks(db, actor, checkRef, runId, leaseId, clock, opts, true);
}

async function _runChunks(db, actor, checkRef, runId, leaseId, clock, opts, resumed) {
  const input = (await checkRef.collection("commit").doc(runId).get()).data();
  if (!input) fail("failed-precondition", "Saisie enregistrée introuvable pour cette exécution.");
  const lines = input.order.map(id => ({ productId: id, counted: input.counts[id] }));
  const now = Timestamp.now();
  let written = 0, movements = 0;
  for (let k = 0; k < input.chunks; k++) {
    if (opts.stopAfterChunks !== undefined && written >= opts.stopAfterChunks) fail("aborted", "Interruption simulée (tests).");
    const part = lines.slice(k * CHUNK, (k + 1) * CHUNK);
    try {
      const r = await db.runTransaction(async tx => {
        const cs = await tx.get(checkRef);
        const c = cs.exists ? cs.data() : {};
        if (c.status !== "committing" || c.commitRunId !== runId) fail("aborted", "Validation interrompue (état des lieux modifié).");
        if (c.commitLeaseId !== leaseId) fail("aborted", "Cette exécution a perdu son verrou (reprise ailleurs) : aucune écriture.", { kind: "lease-lost" });
        const done = c.commitDoneChunks || [];
        if (done.indexOf(k) >= 0) return null;                       // déjà fait : jamais rejoué
        const w = await _writeLines(db, tx, checkRef, c, part, actor, now);
        tx.update(checkRef, {
          commitDoneChunks: done.concat([k]), commitProcessed: (c.commitProcessed || 0) + part.length,
          commitLeaseUntil: clock() + LEASE_MS, commitError: null, updatedAt: now,
        });
        return w;
      });
      if (r) { written++; movements += r.movements; }
    } catch (e) {
      // Zone changée / produit disparu : rien d'écrit pour ce paquet ; l'erreur
      // est consignée et le bail libéré pour permettre une reprise sûre.
      if (e instanceof StockCheckError && e.details && (e.details.kind === "zone" || e.details.kind === "missing")) {
        await db.runTransaction(async tx => {
          const cs = await tx.get(checkRef);
          if (cs.exists && cs.data().commitLeaseId === leaseId) {
            tx.update(checkRef, { commitError: { kind: e.details.kind, message: e.message, products: e.details.products.slice(0, 20), chunk: k }, commitLeaseUntil: 0 });
          }
        });
      }
      throw e;
    }
  }
  // 4. Vérification de TOUTES les lignes, puis clôture.
  let toOrder = 0;
  for (let i = 0; i < lines.length; i += 300) {
    const part = lines.slice(i, i + 300);
    const snaps = await db.getAll(...part.map(l => checkRef.collection("items").doc(l.productId)));
    snaps.forEach((s, j) => {
      if (!s.exists || s.data().countedQty !== part[j].counted) fail("data-loss", "Ligne d'inventaire manquante ou différente de la saisie enregistrée : " + part[j].productId + ".");
      if (s.data().qtyToOrder > 0) toOrder++;
    });
  }
  return db.runTransaction(async tx => {
    const cs = await tx.get(checkRef);
    const c = cs.exists ? cs.data() : {};
    if (c.status === "done") fail("already-exists", "Cet état des lieux est déjà validé.");
    if (c.status !== "committing" || c.commitRunId !== runId || c.commitLeaseId !== leaseId) fail("aborted", "Validation interrompue avant la clôture.");
    if ((c.commitDoneChunks || []).length !== input.chunks || c.commitProcessed !== input.total) fail("aborted", "Paquets incomplets : clôture refusée.");
    tx.update(checkRef, {
      status: "done", checkedProducts: input.total, productsToOrder: toOrder, draftCounts: FieldValue.delete(),
      commitLeaseUntil: 0, commitError: null, updatedAt: now, validatedAt: now, validatedBy: actor.name, validatedByUserId: actor.userId,
    });
    return { ok: true, checkId: checkRef.id, checkedProducts: input.total, productsToOrder: toOrder, movements, chunks: input.chunks, chunksWrittenNow: written, resumed };
  });
}

// Appelant autorisé : administrateur (claim vérifié par pin-auth.js:_caller)
// ou session PIN validée par assertPinSession (pin-auth.js : moins de 30
// jours, non révoquée, appareil enregistré, fiche existante) ; compte actif.
async function resolveActor(db, ctx, assertPinSession) {
  // Administrateur : jamais d'adresse e-mail dans byName / validatedBy /
  // commitBy (lisibles par toute session de l'application).
  if (ctx && ctx.kind === "admin") return { name: "Administrateur", userId: "" };
  if (!ctx || ctx.kind !== "pin") fail("unauthenticated", "Session PIN requise.");
  const s = await assertPinSession(db, ctx);   // lève HttpsError si la session est invalide
  const u = (s && s.userDoc) || {};
  if (u.active === false || u.archived === true || u.disabled === true) fail("permission-denied", "Compte désactivé.");
  return { name: String(u.name || ctx.userId), userId: String(ctx.userId) };
}

module.exports = {
  commit, resolveActor, parseCounts, StockCheckError, CHUNK, MAX_LINES, LEASE_MS, ALL_LOCATIONS,
  ZONE_UNDEF_ID, inScope, effectiveZoneId,
  // Tests uniquement : rejouer une exécution avec un ancien verrou (exécution expirée).
  _internals: { runChunks: _runChunks },
};
