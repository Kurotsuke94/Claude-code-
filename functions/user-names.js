// ── NOMS DES UTILISATEURS — création et correction côté serveur ─────────────
// Le nom sert d'identité dans les affectations (tâches, missions, interventions,
// PMP…) : deux fiches au même nom partagent leurs droits, et un renommage fait
// perdre l'accès aux tâches gardées sous l'ancien nom. Tant que les affectations
// ne portent pas l'identifiant de la fiche :
//   • firestore.rules interdit à TOUT navigateur de créer une fiche users ou de
//     modifier son nom (anciens appareils et Administrateur compris) ;
//   • seules ces fonctions, réservées à l'Administrateur, le peuvent.
//
// deleteUser      : supprime une fiche ET ses accès (sessions, appareils push).
// createUser      : nom réel obligatoire, jamais un nom déjà porté.
// correctUserName : corrige UNE fiche mal renseignée. Refusée si du travail en
//   cours est encore au nom actuel (il faut d'abord le réaffecter : rien n'est
//   réattribué automatiquement). Une confirmation est exigée si le nouveau nom
//   figure déjà sur des tâches : la personne en hériterait.
//   Notifications, badges, appareils push et équipes des rappels suivent la
//   personne (voir « Ce qui suit la personne »).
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
  // Seuls champs téléchargés : ceux qui disent si un élément est en cours (live,
  // notFinal et les filtres plus bas). Un long historique entier dépasserait la
  // mémoire de la fonction.
  const STATE = ["inTrash", "archived", "archivedFromActive", "deleted", "done", "recurrence", "status"];
  // Union de plusieurs requêtes, chaque document une seule fois.
  const find = async (c, conds, keep) => {
    const snaps = await Promise.all(conds.map(([f, op]) => get(col(c).where(f, op || "==", name).select(...STATE))));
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

// ── Ce qui suit la personne ─────────────────────────────────────────────────
// Ces données désignent une personne par son NOM :
//   notifications.userId   destinataire (« all » = pour tous, jamais concernée)
//   user_badges.userName   badge attribué
//   fcmTokens.userName     appareil recevant ses notifications push
//   config/teams           équipes des rappels de créneau (index.js:slotReminders)
// Points, grades, scores et historiques portent l'identifiant de la fiche : rien
// à transférer. author, assignedBy et les noms d'un historique décrivent le
// passé : jamais réécrits.
// Seul ce champ est réécrit, DANS le même document : identifiant, contenu et
// dates ne bougent pas, et rien n'est copié ni supprimé — donc ni doublon ni
// perte, même si un lot est rejoué.
//
// État : server_locks/name_<fiche> (sans règle : fermé aux navigateurs), écrit
// DANS la transaction du nouveau nom. Tant qu'il est « pending » :
//   • l'ancien nom reste réservé, personne d'autre ne peut le prendre ;
//   • le transfert se reprend en redemandant la même correction (ou « Corriger »
//     sans changer le nom). Ce qui est déjà transféré ne porte plus l'ancien
//     nom : reprendre du début ne traite que le reste.
//
// Au moindre doute sur le propriétaire, rien n'est transféré :
//   • ancien nom partagé, provisoire, ou identifiant de l'Administrateur ;
//   • nom pris alors que des données d'un précédent porteur y étaient déjà ;
//   • document plus ancien que la fiche : il visait un précédent porteur.
// Exception : un appareil enregistré avec l'identifiant de la fiche (userId,
// vérifié par firestore.rules) a un propriétaire CERTAIN. Il suit cette personne
// dans tous les cas, et jamais une autre.
// Badge déjà présent au nouveau nom : laissé à l'ancien, jamais attribué deux fois.
const KINDS = [
  { key: "devices", col: "fcmTokens", field: "userName", label: "appareil(s) push" }, // d'abord : chaque instant compte
  { key: "badges", col: "user_badges", field: "userName", label: "badge(s)" },
  { key: "moved", col: "notifications", field: "userId", label: "notification(s)" },
];
const [DEVICES, BADGES, NOTIFS] = KINDS;
// Équipes des rappels : UN document, { créneau: [noms] }, traité à part.
const TEAMS = { key: "teams", label: "équipe(s) des rappels" };
const _teamsRef = (db) => db.collection("config").doc("teams");
const _teamsOf = (data, name) => Object.keys(data || {}).filter((s) => Array.isArray(data[s]) && data[s].indexOf(name) !== -1);
const _stateRef = (db, userId) => db.collection("server_locks").doc("name_" + userId);
const _of = (db, kind, name) => db.collection(kind.col).where(kind.field, "==", name);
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
    throw new HttpsError("failed-precondition", "Le nom « " + name + " » est encore réservé : le transfert des données de « " + busy.to + " » n'est pas terminé. Ouvrez « Corriger » sur sa fiche et validez sans changer le nom pour le reprendre.", { kind: "transfer" });
  }
}
// Déjà au nom que la personne va porter : elle verrait ces notifications et ces
// badges, et recevrait les rappels de ces équipes.
async function _withTraces(db, tx, name, refs) {
  const [n, b] = await Promise.all([NOTIFS, BADGES].map(async (k) => (await tx.get(_of(db, k, name).count())).data().count));
  const e = _teamsOf((await tx.get(_teamsRef(db))).data(), name).length;
  const more = [{ label: "notifications personnelles", count: n }, { label: "badges", count: b }, { label: "équipes des rappels", count: e }].filter((i) => i.count);
  return { total: refs.total + n + b + e, traces: n + b + e, items: refs.items.concat(more) };
}
// Appareils encore inscrits au nom que la personne va porter : ils ne sont pas à
// elle et recevraient SES notifications. Détachés (pas supprimés) ; chacun est
// réinscrit à la prochaine connexion de son utilisateur. Renvoie les documents :
// dans une transaction, les lectures précèdent les écritures.
async function _foreignDevices(db, tx, name, userId) {
  return (await tx.get(_of(db, DEVICES, name))).docs.filter((d) => !userId || d.data().userId !== userId);
}
function _detach(tx, docs) {
  docs.forEach((d) => tx.update(d.ref, { userName: "" }));
  return docs.length ? " — " + docs.length + " appareil(s) push d'un précédent porteur détaché(s)" : "";
}
// Ce document appartient-il, sans aucun doute, à la personne ? Un appareil est
// réinscrit sur le même document à chaque connexion : sa dernière écriture fait foi.
function _isMine(kind, d, t, me) {
  const owner = kind === DEVICES ? d.data().userId : null;
  if (owner) return owner === t.userId;
  return !t.why && (kind === DEVICES ? d.updateTime : d.createTime).toMillis() >= me.createTime.toMillis();
}
// Un lot, en une transaction : propriétaire revérifié, puis tout ou rien.
async function _transferPage(db, userId, kind, after) {
  const ref = _stateRef(db, userId);
  return db.runTransaction(async (tx) => {
    const t = (await tx.get(ref)).data();
    if (!t || t.status !== "pending") return { over: true };
    const me = await _stillOwner(db, tx, t);
    if (!me) { tx.update(ref, { status: "stopped", at: FieldValue.serverTimestamp() }); return { over: true }; }
    let q = _of(db, kind, t.from).orderBy(FieldPath.documentId()).limit(timing.pageSize);
    if (after) q = q.startAfter(after);
    const page = (await tx.get(q)).docs;
    let mine = page.filter((d) => _isMine(kind, d, t, me));
    if (kind === BADGES && mine.length) {
      const has = new Set((await tx.get(_of(db, kind, t.to))).docs.map((d) => d.data().badgeId));
      mine = mine.filter((d) => { const b = d.data().badgeId, dup = has.has(b); has.add(b); return !dup; });
    }
    mine.forEach((d) => tx.update(d.ref, { [kind.field]: t.to }));
    if (mine.length) tx.update(ref, { [kind.key]: FieldValue.increment(mine.length), at: FieldValue.serverTimestamp() });
    return { moved: mine.length, last: page.length < timing.pageSize, after: page.length ? page[page.length - 1].id : after };
  }, { maxAttempts: 5 });
}
// La fiche porte toujours le nouveau nom, et personne d'autre l'un des deux noms
// (l'ancien pouvait être partagé dès le départ : rien n'est alors déduit du nom).
async function _stillOwner(db, tx, t) {
  const users = (await tx.get(db.collection("users"))).docs, me = users.find((d) => d.id === t.userId);
  return me && me.data().name === t.to && !_sharedBy(users, t.to, t.userId) && (t.why || !_sharedBy(users, t.from, t.userId)) ? me : null;
}
// Équipes des rappels : même contrôle du propriétaire, en une transaction. Le nom
// est remplacé à sa place ; s'il y figurait déjà, jamais deux fois.
async function _transferTeams(db, userId) {
  const ref = _stateRef(db, userId);
  return db.runTransaction(async (tx) => {
    const t = (await tx.get(ref)).data();
    if (!t || t.status !== "pending" || t.why) return 0;
    if (!await _stillOwner(db, tx, t)) return 0; // arrêt constaté et noté par _transferPage
    const data = (await tx.get(_teamsRef(db))).data(), slots = _teamsOf(data, t.from), next = {};
    slots.forEach((s) => { next[s] = Array.from(new Set(data[s].map((n) => n === t.from ? t.to : n))); });
    if (!slots.length) return 0;
    tx.set(_teamsRef(db), next, { merge: true });
    tx.update(ref, { [TEAMS.key]: FieldValue.increment(slots.length), at: FieldValue.serverTimestamp() });
    return slots.length;
  }, { maxAttempts: 5 });
}
// Parcourt toutes ces données jusqu'à un tour complet sans rien à transférer.
// finish : tour fait après le délai des écrans en retard ; il clôt le transfert.
async function _transferAll(db, userId, finish, deadline) {
  for (;;) {
    if (Date.now() > deadline) throw new Error("délai dépassé");
    let moved = await _transferTeams(db, userId);
    for (const kind of KINDS) {
      let after = null, p;
      do {
        if (Date.now() > deadline) throw new Error("délai dépassé");
        p = await _transferPage(db, userId, kind, after);
        if (p.over) return;
        after = p.after; moved += p.moved;
      } while (!p.last);
    }
    if (!moved) break;
  }
  if (!finish) return;
  const ref = _stateRef(db, userId);
  await db.runTransaction(async (tx) => {
    const t = (await tx.get(ref)).data();
    if (t && t.status === "pending") tx.update(ref, { status: await _stillOwner(db, tx, t) ? "done" : "stopped", at: FieldValue.serverTimestamp() });
  });
}
// Résultat réel, relu dans la base : « complete » seulement si tout est traité.
async function _transferResult(db, userId, error) {
  const t = (await _stateRef(db, userId).get()).data();
  const left = {}, moved = {};
  await Promise.all(KINDS.map(async (k) => {
    moved[k.key] = t[k.key] || 0;
    // Appareil dont l'autre propriétaire est certain : ce n'est pas un reste.
    left[k.key] = k === DEVICES ? (await _of(db, k, t.from).get()).docs.filter((d) => !d.data().userId || d.data().userId === userId).length
      : (await _of(db, k, t.from).count().get()).data().count;
  }));
  moved.teams = t.teams || 0;
  left.teams = _teamsOf((await _teamsRef(db).get()).data(), t.from).length;
  const shown = KINDS.concat(TEAMS), list = (o) => shown.filter((k) => o[k.key]).map((k) => o[k.key] + " " + k.label).join(", ") || "rien";
  const rest = shown.some((k) => left[k.key]), from = "« " + t.from + " »";
  const status = t.status === "done" && t.why ? "refused" : t.status;
  let text = null;
  if (status === "pending") {
    text = "Le transfert n'est PAS terminé. Transféré : " + list(moved) + ". Restant à l'ancien nom " + from + " : " + list(left) + ". Rien n'est perdu et ce nom reste réservé. Reprenez le transfert, maintenant ou plus tard : « Corriger » sur la fiche, sans changer le nom.";
  } else if (status === "stopped") {
    text = "Le transfert a été arrêté par sécurité : la liste des utilisateurs a changé pendant l'opération. Transféré : " + list(moved) + ". Laissé à " + from + " : " + list(left) + ".";
  } else if (rest && status === "refused") {
    text = "Non transféré, resté au nom " + from + " : " + list(left) + ". Motif : " + t.why + ", le propriétaire n'est donc pas certain." + (shown.some((k) => moved[k.key]) ? " Transféré : " + list(moved) + "." : "");
  } else if (rest) {
    text = "Transféré : " + list(moved) + ". Laissé à l'ancien nom " + from + " : " + list(left) + ". Propriétaire incertain (plus ancien que la fiche : peut-être un précédent porteur), badge déjà présent au nouveau nom, ou arrivé à l'instant.";
  }
  if (text && left.devices) text += " Un appareil push non transféré se réinscrit quand la personne se reconnecte.";
  if (error) console.warn("[correctUserName] transfert interrompu :", error.message);
  const of = (k) => ({ moved: moved[k], left: left[k] });
  const complete = !rest && ["done", "refused"].indexOf(status) !== -1;
  return { notifications: Object.assign({ status, complete }, of("moved")), badges: of("badges"), devices: of("devices"), teams: of("teams"), text };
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
    res = { notifications: { status: "unknown", complete: false }, text: "L'état du transfert n'a pas pu être vérifié. Reprenez-le : « Corriger » sur la fiche, sans changer le nom." };
  }
  // Trace dans le journal : l'écran peut avoir été fermé avant la réponse.
  if (res.notifications.status === "pending") await db.collection("logs").add(_logEntry(ctx, "user_transfer_pending", res.text)).catch((e) => console.warn("[correctUserName] journal :", e.message));
  return { notifications: res.notifications, badges: res.badges, devices: res.devices, teams: res.teams, warning: [late, res.text].filter(Boolean).join(" ") || null };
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
    const note = await apply(tx, docs); // précision ajoutée au journal
    tx.set(lock, { at: FieldValue.serverTimestamp() });
    tx.set(logRef, Object.assign({}, entry, { taskText: entry.taskText + (note || "") }));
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
    const refs = await _withTraces(db, tx, name, await openReferences(db, name, (q) => tx.get(q)));
    _requireConfirm(refs, data.confirmRefs, _inheritText(name, refs));
    const foreign = await _foreignDevices(db, tx, name, null);
    const order = docs.reduce((m, d) => typeof d.data().planningOrder === "number" ? Math.max(m, d.data().planningOrder) : m, -1);
    tx.set(ref, { name, role: "technicien", planningOrder: order + 1 });
    return _detach(tx, foreign);
  });
  return { ok: true, id: ref.id, name };
});

// ── correctUserName ─────────────────────────────────────────────────────────
// Tâche affectée à l'ancien nom PENDANT la correction :
//  • avant son enregistrement : les affectations sont lues dans la transaction,
//    Firestore la fait alors échouer ou recommencer, et la correction est bloquée ;
//  • juste après, par un écran qui affichait encore l'ancien nom : seconde
//    vérification, signalée à l'Administrateur (late). Rien n'est réattribué seul.
// budgetMs : durée laissée au transfert (60 s au plus pour la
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
    if (state && state.status === "pending" && state.to === current) throw new HttpsError("aborted", "Le transfert des données de cette fiche est en cours. Réessayez dans un instant.");
    await _refuseReserved(db, tx, docs, name, data.userId);
    const [oldRefs, openNew] = await Promise.all([openReferences(db, current, read), openReferences(db, name, read)]);
    const newRefs = await _withTraces(db, tx, name, openNew);
    if (oldRefs.total > 0 && !shared) {
      throw new HttpsError("failed-precondition", "Du travail en cours est encore au nom de « " + current + " » (" + _refText(oldRefs) + "). Réaffectez-le ou terminez-le avant de corriger le nom : il deviendrait inaccessible.",
        { kind: "blocked", total: oldRefs.total, items: oldRefs.items });
    }
    const all = { total: oldRefs.total + newRefs.total, items: oldRefs.items.map((i) => ({ label: i.label + " au nom de « " + current + " »", count: i.count })).concat(newRefs.items.map((i) => ({ label: i.label + " au nom de « " + name + " »", count: i.count }))) };
    const texts = [];
    if (oldRefs.total) texts.push("Plusieurs fiches portent le nom « " + current + " » et des éléments en cours y sont affectés (" + _refText(oldRefs) + "). Ils resteront à l'autre fiche.");
    if (newRefs.total) texts.push(_inheritText(name, newRefs));
    _requireConfirm(all, data.confirmRefs, texts.join(" "));
    const foreign = await _foreignDevices(db, tx, name, data.userId);
    tx.update(userRef, { name });
    const why = current ? _doubtfulOwner(ctx, docs, data.userId, current, state) : null;
    tx.set(stateRef, { userId: data.userId, from: current, to: name, status: current ? "pending" : "done", why, inherited: newRefs.traces > 0, at: FieldValue.serverTimestamp() });
    return _detach(tx, foreign);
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

// ── deleteUser ──────────────────────────────────────────────────────────────
// Dans UNE transaction : la fiche disparaît, toutes ses sessions sont refusées et
// ses appareils ne reçoivent plus rien. La fiche privée n'est pas effacée mais
// remplacée par un blocage définitif (sans PIN) : les règles et les fonctions
// refusent toute session ouverte avant sessionsValidAfter. Effacée, une connexion
// en cours la recréerait (verifyPin) et ranimerait une ancienne session.
// Redemandée (réponse perdue) : même résultat. Le travail, l'historique, les
// badges et les notifications ne sont pas touchés.
const NEVER = 253402300799; // 31/12/9999, en secondes
const deleteUser = onCall(APP_OPTS, async (request) => {
  const ctx = _assertAdmin(request, "deleteUser");
  const userId = (request.data || {}).userId;
  if (typeof userId !== "string" || !/^[A-Za-z0-9_-]{1,100}$/.test(userId)) throw new HttpsError("invalid-argument", "Utilisateur attendu.");
  const db = admin.firestore(), privRef = db.collection("users_private").doc(userId), userRef = db.collection("users").doc(userId);
  let uids = [], unsure = 0, devices = 0;
  const revoke = async () => {
    await Promise.all(uids.map((uid) => admin.auth().revokeRefreshTokens(uid)
      .catch((e) => { if (!(e && e.code === "auth/user-not-found")) console.warn("[deleteUser] révocation :", e.message); })));
  };
  const before = await Promise.all([userRef.get(), privRef.get()]);
  if (!before[0].exists) {
    const gone = before[1].data();
    if (!gone || !gone.deletedAt) throw new HttpsError("not-found", "Utilisateur introuvable.");
    uids = gone.revokedUids || []; await revoke();
    return { ok: true, already: true, devices: 0, warning: null };
  }
  await _changeNames(db, _logEntry(ctx, "user_delete", "Utilisateur supprimé : " + (before[0].data().name || "—") + " (fiche " + userId + ")"), async (tx, docs) => {
    const me = docs.find((d) => d.id === userId);
    if (!me) throw new HttpsError("aborted", "Cette fiche vient d'être supprimée.");
    const name = me.data().name || "", state = (await tx.get(_stateRef(db, userId))).data();
    const shared = _sharedBy(docs, name, userId) || RESERVED.indexOf(nameKey(name)) !== -1;
    const priv = (await tx.get(privRef)).data() || {};
    const own = (await tx.get(db.collection("fcmTokens").where("userId", "==", userId))).docs;
    // Sans identifiant (anciennes versions) : au nom de cette fiche, si elle est
    // seule à le porter. Sinon l'appareil peut être à quelqu'un d'autre.
    const at = async (n) => n ? (await tx.get(_of(db, DEVICES, n))).docs.filter((d) => !d.data().userId) : [];
    const named = await at(name);
    // Correction de nom inachevée : l'ancien nom, encore réservé, est aussi le sien.
    const former = state && state.status === "pending" && !state.why && state.to === name && !_sharedBy(docs, state.from, userId) ? await at(state.from) : [];
    const gone = own.concat(shared ? [] : named, former);
    uids = Array.from(new Set(Object.keys(priv.devices || {}).concat("pinuser_" + userId)));
    unsure = shared ? named.length : 0; devices = gone.length;
    tx.delete(userRef);
    tx.set(privRef, { sessionsValidAfter: NEVER, devices: {}, revokedUids: uids, deletedAt: FieldValue.serverTimestamp() });
    tx.delete(db.collection("pin_attempts").doc(userId));
    gone.forEach((d) => tx.delete(d.ref));
    return " — sessions révoquées, " + devices + " appareil(s) push désinscrit(s)";
  });
  await revoke();
  return { ok: true, devices, warning: unsure ? unsure + " appareil(s) push restent inscrits au nom « " + before[0].data().name + " » : ce nom est partagé ou provisoire, ils sont peut-être à quelqu'un d'autre. Chacun se réinscrit à la prochaine connexion." : null };
});

module.exports = { createUser, correctUserName, deleteUser, _internals: { cleanName, nameKey, _validName, openReferences, RESERVED, timing } };
