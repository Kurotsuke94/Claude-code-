// ── NOMS DES UTILISATEURS — création et correction côté serveur ─────────────
// Le nom sert d'identité dans les affectations (tâches, missions, interventions,
// PMP…) : deux fiches au même nom partagent leurs droits, et un renommage fait
// perdre l'accès aux tâches gardées sous l'ancien nom. Tant que les affectations
// ne portent pas l'identifiant de la fiche :
//   • firestore.rules interdit à TOUT navigateur de créer une fiche users ou de
//     modifier son nom (anciens appareils et Administrateur compris) ;
//   • seules ces deux fonctions, réservées à l'Administrateur, le peuvent.
//
// createUser      : nom réel obligatoire, jamais un nom déjà porté.
// correctUserName : corrige UNE fiche mal renseignée. Refusée si du travail en
//   cours est encore au nom actuel (il faut d'abord le réaffecter : rien n'est
//   réattribué automatiquement). Une confirmation est exigée si le nouveau nom
//   figure déjà sur des tâches : la personne en hériterait.
//   Les notifications personnelles suivent la personne (voir « Notifications »).
"use strict";
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");
const { FieldValue, FieldPath } = require("firebase-admin/firestore");
const { APP_OPTS, _caller, _assertAppCheck } = require("./pin-auth").shared;
const Core = require("./alert-rules-core");

const NAME_MIN = 2, NAME_MAX = 60;
// Noms provisoires, ou ayant un sens particulier dans l'application (« all » :
// mission pour tous). Comparés sous leur forme normalisée.
const RESERVED = ["nouveau", "nouvel utilisateur", "utilisateur", "all", "tous", "tout le monde", "non assigné", "unassigned", "anon", "admin", "administrateur", "responsable", "technicien", "maintix"];

// Forme ENREGISTRÉE : accents composés (NFC), espaces simples, sans bord.
function cleanName(v) { return String(v).normalize("NFC").replace(/\s+/g, " ").trim(); }
// Forme COMPARÉE : sans distinction de majuscules, d'espaces ni de variantes
// d'écriture Unicode. Les accents comptent (« Kevin » et « Kévin » diffèrent).
function nameKey(v) { return cleanName(String(v || "").normalize("NFKC")).toLowerCase(); }

function _validName(v) {
  const bad = (msg) => { throw new HttpsError("invalid-argument", msg); };
  if (typeof v !== "string" || !v.trim()) bad("Le nom est obligatoire.");
  if (v.length > 200) bad("Le nom est limité à " + NAME_MAX + " caractères.");
  // Avant nettoyage : un caractère invisible rendrait deux noms identiques à l'œil.
  if (/[\p{Cc}\p{Cf}\p{Co}\p{Cn}]/u.test(v.replace(/[\t\r\n]/g, " "))) bad("Le nom contient un caractère invisible ou non autorisé.");
  const name = cleanName(v);
  if (/[/\\<>"`{}[\]]/.test(name)) bad("Le nom contient un caractère non autorisé.");
  if (name.length < NAME_MIN) bad("Le nom doit compter au moins " + NAME_MIN + " caractères.");
  if (name.length > NAME_MAX) bad("Le nom est limité à " + NAME_MAX + " caractères.");
  if (!/\p{L}/u.test(name)) bad("Le nom doit contenir au moins une lettre.");
  if (RESERVED.indexOf(nameKey(name)) !== -1) bad("« " + name + " » n'est pas un nom réel : saisissez le nom de la personne.");
  return name;
}
function _assertAdmin(request, fnName) {
  _assertAppCheck(request, fnName);
  const ctx = _caller(request);
  if (ctx.kind !== "admin") throw new HttpsError("permission-denied", "Seul l'Administrateur peut créer un utilisateur ou corriger un nom.");
  return ctx;
}
function _duplicate(docs, key, exceptId) {
  return docs.find((d) => d.id !== exceptId && nameKey(d.data().name) === key) || null;
}
function _refuseDuplicate(docs, name, exceptId) {
  const dup = _duplicate(docs, nameKey(name), exceptId);
  if (dup) throw new HttpsError("already-exists", "Ce nom est déjà utilisé par « " + dup.data().name + " ». Ajoutez par exemple une initiale.");
}

// ── Travail EN COURS affecté à ce nom exact (les droits comparent le nom exact).
// L'historique (tâches terminées, archivées, corbeille) n'est pas compté.
// read : lecture d'une requête — tx.get DANS une transaction, sinon .get().
async function openReferences(db, name, read, now) {
  if (!name) return { total: 0, items: [] };
  const parts = Core.parisParts(now || new Date());
  const col = (c) => db.collection(c);
  const get = read || ((q) => q.get());
  // Union de plusieurs requêtes, chaque document une seule fois.
  const find = async (c, conds, keep) => {
    const snaps = await Promise.all(conds.map(([f, op]) => get(col(c).where(f, op || "==", name))));
    const docs = new Map(); snaps.forEach((s) => s.docs.forEach((d) => docs.set(d.id, d.data())));
    return Array.from(docs.values()).filter(keep).length;
  };
  const both = (f) => [[f, "=="], [f, "array-contains"]];
  const live = (d) => !d.inTrash && !d.archived;
  const notFinal = (d) => live(d) && ["terminee", "annulee"].indexOf(d.status) === -1;
  const has = (v) => v === name || (Array.isArray(v) && v.indexOf(name) !== -1);
  const scan = async (q, count) => (await get(q)).docs.reduce((n, d) => n + count(d.data()), 0);

  const counts = await Promise.all([
    ["tâches d'organisation", find("org_tasks", both("assignedTo"), (d) => !d.archivedFromActive && !d.deleted && (!d.done || !!d.recurrence))],
    ["modèles d'organisation", scan(col("org_templates"), (d) => (d.tasks || []).some((t) => t && has(t.assignedTo)) ? 1 : 0)],
    ["missions", find("missions", both("assignedTo").concat([["takenBy"]]), (d) => live(d) && !d.done)],
    ["interventions", find("interventions", both("assignedTo"), notFinal)],
    ["interventions PMP", find("pmp_interventions", [["technician"], ["takenBy"]], notFinal)],
    ["plans PMP", find("pmp_plans", [["technician"]], live)],
    ["équipements PMP", find("pmp_equipments", [["technician"]], live)],
    ["transferts d'intervention", find("int_transfers", [["fromTech"], ["toTech"]], (d) => d.status === "pending")],
    ["transferts de tâche", find("transfers", [["fromUser"], ["toUser"]], (d) => d.status === "pending")],
    ["créneaux affectés", get(col("config").doc("assignments")).then((s) => Object.values(s.data() || {}).filter(has).length)],
    ["tâches de Checklist", scan(col("tasks"), (d) => (d.items || []).filter((t) => t && has(t.assignedTo)).length)],
    ["créneaux pris", scan(col("daily_claims").where(FieldPath.documentId(), ">=", parts.dateStr), (d) => Object.values(d).filter((c) => c && c.name === name).length)],
    // Gestion semaine : l'identifiant de la fiche prime ; le nom ne compte que sans lui.
    ["créneaux de la semaine", scan(col("week_slots").where(FieldPath.documentId(), ">=", parts.weekKey), (d) => Object.values(d.days || {}).reduce((n, l) => n + (Array.isArray(l) ? l : []).filter((i) => i && !i.userId && i.userName === name).length, 0))],
  ].map(async ([label, p]) => ({ label, count: await p })));
  const items = counts.filter((c) => c.count > 0);
  return { total: items.reduce((n, c) => n + c.count, 0), items };
}
function _refText(refs) { return refs.items.map((i) => i.count + " " + i.label).join(", "); }
// La confirmation porte sur le nombre EXACT annoncé : s'il a changé, redemander.
function _requireConfirm(refs, confirmed, text) {
  if (refs.total > 0 && confirmed !== refs.total) {
    throw new HttpsError("failed-precondition", text, { kind: "confirm", total: refs.total, items: refs.items });
  }
}
function _inheritText(name, refs) {
  return "Des éléments portent déjà le nom « " + name + " » (" + _refText(refs) + "). Cette personne y aura accès.";
}
function _logEntry(ctx, action, text) {
  return { workerName: ctx.email || "Administrateur", action, taskText: text, actorUid: ctx.uid, ts: FieldValue.serverTimestamp() };
}

// ── Notifications personnelles ──────────────────────────────────────────────
// Collection notifications : userId = NOM du destinataire, ou « all » (pour
// tous, jamais concernée : « all » est un nom réservé). author n'est pas un
// destinataire. Seul userId est réécrit, DANS le même document : identifiant,
// contenu, dates et état lu / archivé ne bougent pas, et rien n'est copié ni
// supprimé — donc ni doublon ni perte, même si un lot est rejoué.
//
// État : server_locks/name_<fiche> (sans règle : fermé aux navigateurs), écrit
// DANS la transaction du nouveau nom. Tant qu'il est « pending » :
//   • l'ancien nom reste réservé, personne d'autre ne peut le prendre ;
//   • le transfert se reprend en redemandant la même correction (ou « Corriger »
//     sans changer le nom). Les notifications déjà transférées ne portent plus
//     l'ancien nom : reprendre du début ne traite que le reste.
//
// Au moindre doute sur le propriétaire, rien n'est transféré :
//   • ancien nom partagé, provisoire, ou identifiant de l'Administrateur ;
//   • nom pris alors que des notifications d'un précédent porteur y étaient déjà ;
//   • notification plus ancienne que la fiche : destinée à un précédent porteur.
const _stateRef = (db, userId) => db.collection("server_locks").doc("name_" + userId);
const _notifsOf = (db, name) => db.collection("notifications").where("userId", "==", name);
// Noms différents à une majuscule ou un espace près : considérés comme partagés.
const _sharedBy = (docs, name, exceptId) => docs.some((d) => d.id !== exceptId && nameKey(d.data().name) === nameKey(name));

function _doubtfulOwner(ctx, docs, userId, name, prev) {
  if (_sharedBy(docs, name, userId)) return "plusieurs fiches portent ce nom";
  if (RESERVED.indexOf(nameKey(name)) !== -1) return "c'est un nom provisoire, utilisé par plusieurs personnes";
  if (ctx.email && nameKey(ctx.email.split("@")[0]) === nameKey(name)) return "c'est aussi l'identifiant de l'Administrateur";
  if (prev && prev.to === name && prev.inherited) return "certaines datent d'un précédent porteur de ce nom";
  return null;
}
// Ancien nom encore en cours de transfert pour une autre fiche : réservé (sauf si
// cette fiche a disparu : plus personne ne pourrait reprendre le transfert).
async function _refuseReserved(db, tx, docs, name, exceptId) {
  const busy = (await tx.get(db.collection("server_locks").where("status", "==", "pending"))).docs.map((d) => d.data())
    .find((t) => t.userId !== exceptId && nameKey(t.from) === nameKey(name) && docs.some((d) => d.id === t.userId && d.data().name === t.to));
  if (busy) {
    throw new HttpsError("failed-precondition", "Le nom « " + name + " » est encore réservé : le transfert des notifications de « " + busy.to + " » n'est pas terminé. Ouvrez « Corriger » sur sa fiche et validez sans changer le nom pour le reprendre.", { kind: "transfer" });
  }
}
// Notifications déjà au nom que la personne va porter : elle les verrait.
async function _withNotifs(db, tx, name, refs) {
  const count = (await tx.get(_notifsOf(db, name).count())).data().count;
  return count ? { total: refs.total + count, notifs: count, items: refs.items.concat([{ label: "notifications personnelles", count }]) } : Object.assign({ notifs: 0 }, refs);
}
// Un lot, en une transaction : propriétaire revérifié, puis tout ou rien.
async function _transferPage(db, userId, after, finish) {
  const ref = _stateRef(db, userId);
  return db.runTransaction(async (tx) => {
    const t = (await tx.get(ref)).data();
    if (!t || t.status !== "pending") return { over: true };
    const users = (await tx.get(db.collection("users"))).docs, me = users.find((d) => d.id === userId);
    if (!me || me.data().name !== t.to || _sharedBy(users, t.from, userId) || _sharedBy(users, t.to, userId)) {
      tx.update(ref, { status: "stopped", at: FieldValue.serverTimestamp() });
      return { over: true };
    }
    let q = _notifsOf(db, t.from).orderBy(FieldPath.documentId()).limit(timing.pageSize);
    if (after) q = q.startAfter(after);
    const page = (await tx.get(q)).docs;
    const mine = page.filter((n) => n.createTime.toMillis() >= me.createTime.toMillis());
    const last = page.length < timing.pageSize;
    mine.forEach((n) => tx.update(n.ref, { userId: t.to }));
    const done = finish && last && !mine.length;
    if (mine.length || done) tx.update(ref, Object.assign({ moved: FieldValue.increment(mine.length), at: FieldValue.serverTimestamp() }, done ? { status: "done" } : {}));
    return { moved: mine.length, last, after: page.length ? page[page.length - 1].id : after };
  }, { maxAttempts: 5 });
}
// Parcourt les notifications jusqu'à un passage complet sans rien à transférer.
// finish : ce dernier passage, fait après le délai des écrans en retard, clôt.
async function _transferAll(db, userId, finish, deadline) {
  for (;;) {
    let after = null, moved = 0, p;
    do {
      if (Date.now() > deadline) throw new Error("délai dépassé");
      p = await _transferPage(db, userId, after, finish && !moved);
      if (p.over) return;
      after = p.after; moved += p.moved;
    } while (!p.last);
    if (!moved) return;
  }
}
// Résultat réel, relu dans la base : « complete » seulement si tout est traité.
async function _transferResult(db, userId, error) {
  const t = (await _stateRef(db, userId).get()).data();
  const left = (await _notifsOf(db, t.from).count().get()).data().count;
  const r = { status: t.status, complete: !left && ["done", "refused"].indexOf(t.status) !== -1, moved: t.moved || 0, left };
  let text = null;
  if (t.status === "pending") {
    text = "Le transfert des notifications n'est PAS terminé : " + r.moved + " transférée(s), " + left + " restante(s) à l'ancien nom « " + t.from + " ». Rien n'est perdu et ce nom reste réservé. Reprenez le transfert, maintenant ou plus tard : « Corriger » sur la fiche, sans changer le nom.";
  } else if (t.status === "stopped") {
    text = "Le transfert des notifications a été arrêté par sécurité (" + r.moved + " transférée(s), " + left + " laissée(s) à « " + t.from + " ») : la liste des utilisateurs a changé pendant l'opération.";
  } else if (left && t.status === "refused") {
    text = left + " notification(s) au nom « " + t.from + " » n'ont pas été transférées : " + t.why + ", leur propriétaire n'est donc pas certain.";
  } else if (left) {
    text = r.moved + " notification(s) transférée(s). " + left + " laissée(s) à l'ancien nom « " + t.from + " » : elles sont plus anciennes que la fiche et pouvaient être destinées à un précédent porteur, ou viennent d'arriver.";
  }
  if (error) console.warn("[correctUserName] transfert des notifications interrompu :", error.message);
  return { notifications: r, text };
}
async function _transfer(db, ctx, userId, deadline, lateCheck) {
  let error = null, late = null;
  try { await _transferAll(db, userId, false, deadline); } catch (e) { error = e; }
  await new Promise((r) => setTimeout(r, timing.lateMs));
  if (lateCheck) late = await lateCheck();
  if (!error) { try { await _transferAll(db, userId, true, deadline); } catch (e) { error = e; } }
  let res;
  try { res = await _transferResult(db, userId, error); } catch (e) {
    console.warn("[correctUserName] état du transfert :", e.message);
    res = { notifications: { status: "unknown", complete: false }, text: "L'état du transfert des notifications n'a pas pu être vérifié. Reprenez-le : « Corriger » sur la fiche, sans changer le nom." };
  }
  // Trace dans le journal : l'écran peut avoir été fermé avant la réponse.
  if (res.notifications.status === "pending") await db.collection("logs").add(_logEntry(ctx, "user_notifs_pending", res.text)).catch((e) => console.warn("[correctUserName] journal :", e.message));
  return { notifications: res.notifications, warning: [late, res.text].filter(Boolean).join(" ") || null };
}

// Modification des noms, une opération à la fois. Le document verrou est lu puis
// réécrit à chaque fois : deux opérations simultanées se gênent donc toujours,
// et la seconde recommence avec la liste à jour. Collection sans règle :
// inaccessible aux navigateurs.
// Une transaction peut être REJOUÉE alors que son premier envoi a réussi : elle
// verrait alors sa propre écriture et répondrait « nom déjà utilisé » à tort.
// L'entrée du journal, écrite dans la même transaction, prouve qu'elle est faite.
async function _changeNames(db, entry, apply) {
  const lock = db.collection("server_locks").doc("user_names"), logRef = db.collection("logs").doc();
  await db.runTransaction(async (tx) => {
    const done = await tx.get(logRef);
    await tx.get(lock);
    const docs = (await tx.get(db.collection("users"))).docs;
    if (done.exists) return;
    await apply(tx, docs);
    tx.set(lock, { at: FieldValue.serverTimestamp() });
    tx.set(logRef, entry);
  }, { maxAttempts: 10 });
}

// ── createUser ──────────────────────────────────────────────────────────────
const createUser = onCall(APP_OPTS, async (request) => {
  const ctx = _assertAdmin(request, "createUser");
  const data = request.data || {};
  const name = _validName(data.name);
  const db = admin.firestore();
  const ref = db.collection("users").doc();
  await _changeNames(db, _logEntry(ctx, "user_create", "Utilisateur créé : " + name), async (tx, docs) => {
    _refuseDuplicate(docs, name, null);
    await _refuseReserved(db, tx, docs, name, null);
    const refs = await _withNotifs(db, tx, name, await openReferences(db, name, (q) => tx.get(q)));
    _requireConfirm(refs, data.confirmRefs, _inheritText(name, refs));
    const order = docs.reduce((m, d) => typeof d.data().planningOrder === "number" ? Math.max(m, d.data().planningOrder) : m, -1);
    tx.set(ref, { name, role: "technicien", planningOrder: order + 1 });
  });
  return { ok: true, id: ref.id, name };
});

// ── correctUserName ─────────────────────────────────────────────────────────
// Tâche affectée à l'ancien nom PENDANT la correction :
//  • avant son enregistrement : les affectations sont lues dans la transaction,
//    Firestore la fait alors échouer ou recommencer, et la correction est bloquée ;
//  • juste après, par un écran qui affichait encore l'ancien nom : seconde
//    vérification, signalée à l'Administrateur (late). Rien n'est réattribué seul.
// budgetMs : durée laissée au transfert des notifications (60 s au plus pour la
// fonction) ; au-delà, il est annoncé incomplet et se reprend.
const timing = { lateMs: 3000, budgetMs: 30000, pageSize: 400 };
const correctUserName = onCall(APP_OPTS, async (request) => {
  const ctx = _assertAdmin(request, "correctUserName");
  const data = request.data || {};
  if (typeof data.userId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(data.userId)) throw new HttpsError("invalid-argument", "Utilisateur attendu.");
  if (typeof data.expectedName !== "string") throw new HttpsError("invalid-argument", "Nom actuel attendu.");
  const reason = typeof data.reason === "string" ? data.reason.replace(/\s+/g, " ").trim() : "";
  if (reason.length < 3 || reason.length > 200) throw new HttpsError("invalid-argument", "Indiquez le motif de la correction (3 à 200 caractères).");
  const name = _validName(data.name);
  const db = admin.firestore();
  const userRef = db.collection("users").doc(data.userId), stateRef = _stateRef(db, data.userId);
  const deadline = Date.now() + timing.budgetMs;
  // Même correction redemandée (reprise, réponse perdue), ou transfert précédent
  // de cette fiche à terminer avant un nouveau changement de nom.
  const [prevSnap, meSnap] = await Promise.all([stateRef.get(), userRef.get()]);
  const prev = prevSnap.data(), held = meSnap.exists ? meSnap.data().name || "" : null;
  if (prev && prev.to === held && (prev.status === "pending" || (name === held && data.expectedName === prev.from))) {
    const again = name === held && (data.expectedName === prev.from || data.expectedName === held);
    const r = await _transfer(db, ctx, data.userId, deadline);
    if (again) return Object.assign({ ok: true, name, resumed: true }, r);
    if (["pending", "unknown"].indexOf(r.notifications.status) !== -1) throw new HttpsError("failed-precondition", "Nom inchangé. " + r.warning, { kind: "transfer" });
  }
  const check = (docs) => {
    const me = docs.find((d) => d.id === data.userId);
    if (!me) throw new HttpsError("not-found", "Utilisateur introuvable.");
    const current = me.data().name || "";
    // Écran périmé : le nom a changé depuis son affichage.
    if (current !== data.expectedName) throw new HttpsError("aborted", "Le nom de cette fiche a changé entre-temps (« " + current + " »). Vérifiez avant de recommencer.");
    if (current === name) throw new HttpsError("failed-precondition", "Cette fiche porte déjà ce nom.");
    _refuseDuplicate(docs, name, data.userId);
    // Nom partagé : les tâches peuvent appartenir à l'autre fiche.
    return { current, shared: docs.some((d) => d.id !== data.userId && (d.data().name || "") === current) };
  };
  const old = data.expectedName;
  let sharedName = false;
  const entry = _logEntry(ctx, "user_name_fix", "Nom corrigé : « " + old + " » → « " + name + " » (fiche " + data.userId + "). Motif : " + reason);
  await _changeNames(db, entry, async (tx, docs) => {
    const { current, shared } = check(docs);
    sharedName = shared;
    const read = (q) => tx.get(q);
    const state = (await tx.get(stateRef)).data();
    if (state && state.status === "pending" && state.to === current) throw new HttpsError("aborted", "Le transfert des notifications de cette fiche est en cours. Réessayez dans un instant.");
    await _refuseReserved(db, tx, docs, name, data.userId);
    const [oldRefs, openNew] = await Promise.all([openReferences(db, current, read), openReferences(db, name, read)]);
    const newRefs = await _withNotifs(db, tx, name, openNew);
    if (oldRefs.total > 0 && !shared) {
      throw new HttpsError("failed-precondition", "Du travail en cours est encore au nom de « " + current + " » (" + _refText(oldRefs) + "). Réaffectez-le ou terminez-le avant de corriger le nom : il deviendrait inaccessible.",
        { kind: "blocked", total: oldRefs.total, items: oldRefs.items });
    }
    const all = { total: oldRefs.total + newRefs.total, items: oldRefs.items.map((i) => ({ label: i.label + " au nom de « " + current + " »", count: i.count })).concat(newRefs.items.map((i) => ({ label: i.label + " au nom de « " + name + " »", count: i.count }))) };
    const texts = [];
    if (oldRefs.total) texts.push("Plusieurs fiches portent le nom « " + current + " » et des éléments en cours y sont affectés (" + _refText(oldRefs) + "). Ils resteront à l'autre fiche.");
    if (newRefs.total) texts.push(_inheritText(name, newRefs));
    _requireConfirm(all, data.confirmRefs, texts.join(" "));
    tx.update(userRef, { name });
    const why = current ? _doubtfulOwner(ctx, docs, data.userId, current, state) : null;
    tx.set(stateRef, { userId: data.userId, from: current, to: name, status: why ? "refused" : (current ? "pending" : "done"), why, inherited: newRefs.notifs > 0, moved: 0, at: FieldValue.serverTimestamp() });
  });
  // Le nom EST corrigé : un échec de cette vérification ne doit pas dire le contraire.
  const lateWork = async () => {
    if (!old || sharedName) return null;
    try {
      const late = await openReferences(db, old);
      if (late.total) return "Pendant la correction, du travail a été affecté à l'ancien nom « " + old + " » (" + _refText(late) + "). Réaffectez-le à « " + name + " » : cette personne ne le voit pas.";
    } catch (e) {
      console.warn("[correctUserName] seconde vérification :", e.message);
      return "Le nom est corrigé, mais la vérification des tâches restées à l'ancien nom a échoué. Contrôlez les affectations de « " + old + " ».";
    }
    return null;
  };
  return Object.assign({ ok: true, name }, await _transfer(db, ctx, data.userId, deadline, lateWork));
});

module.exports = { createUser, correctUserName, _internals: { cleanName, nameKey, _validName, openReferences, RESERVED, timing } };
