"use strict";
// ── MAINTIX — AUTHENTIFICATION PIN (LOT A) ───────────────────────────────────
// Toutes les fonctions serveur liées au PIN. `verifyPin` a été DÉPLACÉE ici
// depuis index.js (et adaptée) — aucune duplication ; index.js réexporte ce
// module. PRÉPARÉ, NON DÉPLOYÉ.
//
// Principes :
//  • Le PIN n'est JAMAIS lu, haché ni écrit par le navigateur : tout passe
//    par ces fonctions (Admin SDK). firestore.rules refuse toute lecture et
//    toute écriture client de users_private.
//  • Stockage v2 (pin-crypto.js) : scrypt + sel individuel + clé secrète
//    PIN_PEPPER (Secret Manager). Anciens formats (SHA-256 hex, PIN en clair)
//    acceptés à la connexion puis convertis automatiquement en v2.
//  • TRANSITION (retour arrière possible) : tant que TRANSITION_KEEP_LEGACY
//    vaut true, le champ historique users_private.pin est conservé sous forme
//    d'empreinte SHA-256 (jamais en clair) pour que l'ancienne version puisse
//    être redéployée. Il sera retiré par scripts/migrate-pins-v2.js --finalize
//    une fois la migration validée.
//  • Identité : jeton personnalisé (uid pinuser_<userId>[__<appareil>]) portant
//    les claims { role, userId, roleId }. Session limitée à 30 jours et
//    révocable (changement de rôle : toutes les sessions ; fin de session :
//    cet appareil) — contrôlé ici ET dans firestore.rules (auth_time).
//  • Seul l'Administrateur AUTORISÉ (e-mail/mot de passe + claim mxAdmin,
//    correctif B1) modifie les rôles (setUserRole).
//  • Anti-force brute : 5 essais, puis verrouillage progressif PLAFONNÉ à
//    10 minutes (personne ne peut bloquer durablement un compte) + limite par
//    appelant.
//  • App Check (Lot A.1) : PRÊT mais NON IMPOSÉ par défaut — paramètre
//    APP_CHECK_ENFORCE (false par défaut). Désactivé : chaque appel est
//    mesuré (journal appCheckMonitor : VALID / MISSING_OR_INVALID /
//    OTHER_APP) sans jamais bloquer. Activé (APP_CHECK_ENFORCE=true, une fois
//    la clé reCAPTCHA Enterprise configurée ET les mesures concluantes) :
//    jeton vérifié par Firebase (enforceAppCheck) PUIS contrôlé ici
//    (_assertAppCheck : jeton présent ET émis pour l'application web Maintix).
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { defineSecret, defineBoolean } = require("firebase-functions/params");
const admin = require("firebase-admin");
const { FieldValue } = require("firebase-admin/firestore");
const C = require("./pin-crypto");

const REGION = "europe-west1";
const PIN_PEPPER = defineSecret("PIN_PEPPER");
// App Check (Lot A.1) — imposition PILOTÉE par le paramètre APP_CHECK_ENFORCE
// (functions/.env.maintix-c9dbd ; false par défaut, et false si la variable
// est absente : jamais de blocage par configuration incomplète). Ne le passer
// à true qu'après : clé reCAPTCHA Enterprise créée, application enregistrée
// dans App Check, clé renseignée côté client, et mesures appCheckMonitor
// quasi intégralement VALID (APP_CHECK.md).
// Une fois activé :
//  1. enforceAppCheck : Firebase refuse toute requête sans jeton valide
//     (signature vérifiée par le SDK Admin en production) ;
//  2. _assertAppCheck : défense en profondeur — exige en plus que le jeton ait
//     été émis pour l'application web Maintix.
const APP_CHECK_ENFORCE = defineBoolean("APP_CHECK_ENFORCE", {
  default: false,
  description: "Imposer App Check sur les fonctions PIN (true uniquement après configuration reCAPTCHA Enterprise et mesures — voir APP_CHECK.md).",
});
const APP_CHECK_APP_IDS = ["1:98524288307:web:681d2df0c7ac216caf9a46"]; // application web Maintix
const APP_OPTS  = { region: REGION, enforceAppCheck: APP_CHECK_ENFORCE };
const CALL_OPTS = Object.assign({}, APP_OPTS, { secrets: [PIN_PEPPER] });
function _appCheckEnforced() {
  try { return APP_CHECK_ENFORCE.value() === true; } catch (e) { return false; }
}
// VALID : jeton valide émis pour Maintix. OTHER_APP : jeton valide d'une autre
// application. MISSING_OR_INVALID : aucun jeton, ou jeton refusé par Firebase
// (non imposé : Firebase laisse alors passer la requête sans request.app).
function _appCheckStatus(request) {
  const a = request && request.app;
  if (!a) return "MISSING_OR_INVALID";
  if (typeof a.appId !== "string" || APP_CHECK_APP_IDS.indexOf(a.appId) === -1) return "OTHER_APP";
  return "VALID";
}
function _assertAppCheck(request, fnName) {
  const status = _appCheckStatus(request);
  const enforced = _appCheckEnforced();
  // Mesure (Cloud Logging) : base de la décision d'imposer App Check.
  console.log(JSON.stringify({ appCheckMonitor: status, fn: fnName || "", enforced }));
  if (status !== "VALID" && enforced) {
    throw new HttpsError("unauthenticated", "Application non vérifiée (App Check).");
  }
  return status;
}
const TRANSITION_KEEP_LEGACY = true;

const SESSION_MAX_AGE_S       = 30 * 24 * 3600;   // 30 jours (décision D5)
const PIN_MAX_ATTEMPTS        = 5;
const PIN_LOCKOUT_BASE_MS     = 60 * 1000;        // 1 min, puis 2, 4, 8…
const PIN_LOCKOUT_MAX_MS      = 10 * 60 * 1000;   // … plafonné à 10 min (décision D4)
const PIN_CALLER_WINDOW_MS    = 10 * 60 * 1000;
const PIN_CALLER_MAX_FAILURES = 20;
const PIN_CALLER_COOLDOWN_MS  = 5 * 60 * 1000;
const PIN_GENERIC_ERROR       = "PIN incorrect.";
const ROLES = ["technicien", "responsable"];

function _db() { return admin.firestore(); }
function _isPlausibleUserId(v) { return typeof v === "string" && v.length > 0 && v.length <= 100 && /^[A-Za-z0-9_-]+$/.test(v); }
function _isPlausiblePin(v) { return typeof v === "string" && /^[0-9]{4,8}$/.test(v); }
function _isPlausibleDeviceId(v) { return typeof v === "string" && /^[A-Za-z0-9_-]{8,24}$/.test(v); }
function _normalizeRole(userDoc) {
  return (userDoc && (userDoc.rank === "responsable" || userDoc.role === "responsable")) ? "responsable" : "technicien";
}
function _nowSec() { return Math.floor(Date.now() / 1000); }
function _pepper() {
  let v = "";
  try { v = PIN_PEPPER.value(); } catch (e) { v = ""; }
  try { C.assertPepper(v); } catch (e) {
    console.error("[pin-auth] Clé secrète PIN_PEPPER absente ou invalide — refus (échec fermé).");
    throw new HttpsError("failed-precondition", "Service d'authentification indisponible (configuration).");
  }
  return v;
}
// Empreinte factice (calculée une fois par instance) : un compte inconnu ou
// sans PIN coûte le même temps qu'un vrai — le délai ne révèle rien.
let _dummyHashP = null;
function _dummyHash(pepper) { if (!_dummyHashP) _dummyHashP = C.hashPin("00000000", pepper); return _dummyHashP; }

// ── Administrateur EXPLICITEMENT AUTORISÉ (correctif B1) ──
// Même politique que firestore.rules (isAdmin) : session e-mail / mot de
// passe ET claim mxAdmin === true, posé uniquement par l'Admin SDK
// (scripts/set-admin-claim.js, propriétaire du projet). Un compte e-mail
// ordinaire — même à l'adresse vérifiée — n'est JAMAIS Administrateur ; un
// jeton PIN (custom) ou anonyme non plus, quels que soient ses claims.
// verifyPin n'émet jamais ce claim (claims PIN : role, userId, roleId).
const ADMIN_CLAIM = "mxAdmin";
function _isTrustedAdmin(token) {
  return !!(token && token.firebase && token.firebase.sign_in_provider === "password" && token[ADMIN_CLAIM] === true);
}
// Identité de l'appelant, lue UNIQUEMENT dans le jeton vérifié par Firebase.
//   admin    : Administrateur autorisé (_isTrustedAdmin) ;
//   ordinary : tout autre compte non anonyme et non PIN — AUCUN droit.
function _caller(request) {
  const a = request && request.auth;
  if (!a || !a.token) return { kind: "none" };
  const prov = a.token.firebase && a.token.firebase.sign_in_provider;
  if (prov === "anonymous") return { kind: "anonymous", uid: a.uid };
  if (prov === "custom") return { kind: "pin", uid: a.uid, userId: a.token.userId, role: a.token.role, authTime: a.token.auth_time };
  if (_isTrustedAdmin(a.token)) return { kind: "admin", uid: a.uid, email: a.token.email || "" };
  if (prov) return { kind: "ordinary", uid: a.uid };
  return { kind: "none" };
}
// Session PIN valide : moins de 30 jours, non révoquée (toutes sessions ou cet
// appareil), utilisateur existant. Renvoie la fiche et le rôle RÉEL actuel.
async function _assertPinSession(db, ctx) {
  if (ctx.kind !== "pin" || !_isPlausibleUserId(ctx.userId) || typeof ctx.authTime !== "number") {
    throw new HttpsError("unauthenticated", "Session PIN requise.");
  }
  if (_nowSec() - ctx.authTime > SESSION_MAX_AGE_S) throw new HttpsError("unauthenticated", "Session expirée — ressaisissez votre PIN.");
  const [uSnap, pSnap] = await Promise.all([db.collection("users").doc(ctx.userId).get(), db.collection("users_private").doc(ctx.userId).get()]);
  // Fiche privée obligatoire (créée par verifyPin) : sans elle, aucune
  // révocation vérifiable → refus (même règle que pinSessionValid()).
  if (!pSnap.exists) throw new HttpsError("unauthenticated", "Session inconnue — ressaisissez votre PIN.");
  const priv = pSnap.data() || {};
  // Appareil enregistré par verifyPin (même règle que pinSessionValid()).
  if (!priv.devices || typeof priv.devices !== "object" || !Object.prototype.hasOwnProperty.call(priv.devices, ctx.uid)) {
    throw new HttpsError("unauthenticated", "Appareil inconnu — ressaisissez votre PIN.");
  }
  const all = typeof priv.sessionsValidAfter === "number" ? priv.sessionsValidAfter : 0;
  const dev = (priv.devicesValidAfter && typeof priv.devicesValidAfter[ctx.uid] === "number") ? priv.devicesValidAfter[ctx.uid] : 0;
  if (ctx.authTime < all || ctx.authTime < dev) throw new HttpsError("unauthenticated", "Session révoquée — ressaisissez votre PIN.");
  if (!uSnap.exists) throw new HttpsError("unauthenticated", "Utilisateur introuvable.");
  const userDoc = uSnap.data() || {};
  return { userDoc, liveRole: _normalizeRole(userDoc), priv };
}
// Administrateur (connexion e-mail) OU responsable PIN dont le rôle est
// confirmé par la fiche ACTUELLE (pas seulement par le claim).
async function _assertAdminOrResponsable(db, ctx) {
  if (ctx.kind === "admin") return { isAdmin: true, actorName: ctx.email || "Administrateur" };
  if (ctx.kind === "ordinary") throw new HttpsError("permission-denied", "Compte non autorisé.");
  const s = await _assertPinSession(db, ctx);
  if (ctx.role !== "responsable" || s.liveRole !== "responsable") throw new HttpsError("permission-denied", "Action réservée aux responsables.");
  return { isAdmin: false, actorName: s.userDoc.name || ctx.userId };
}
async function _log(db, actorName, action, text) {
  try { await db.collection("logs").add({ workerName: actorName, action, taskText: text, ts: FieldValue.serverTimestamp() }); }
  catch (e) { console.warn("[pin-auth] journal non écrit :", e.message); }
}
// Écriture d'un NOUVEAU PIN (format v2). Transition : empreinte SHA-256
// historique conservée (jamais le PIN en clair) pour un retour arrière.
// Un PIN remplacé ferme les sessions ouvertes avec l'ancien, dans la MÊME
// transaction : appareils retirés (un jeton émis avant mais échangé après est donc
// refusé lui aussi), seuils de validité, puis jetons de rafraîchissement.
//   keep { uid, mark } : la personne change SON PIN (setOwnPin). Cet appareil reste
//     connecté ; refusé si le PIN ou la session a changé depuis la vérification.
//   sans keep : réinitialisation (resetUserPin). Toutes les sessions sont fermées et
//     ses appareils push désinscrits : chacun se réinscrit à la reconnexion.
async function _writePin(db, userId, pin, pepper, keep) {
  const payload = { pinHash: await C.hashPin(pin, pepper), pinAlgo: "v2-scrypt", pinUpdatedAt: FieldValue.serverTimestamp() };
  payload.pin = TRANSITION_KEEP_LEGACY ? C.sha256Hex(pin) : FieldValue.delete();
  const ref = db.collection("users_private").doc(userId);
  const { closed, after } = await db.runTransaction(async (tx) => {
    const priv = (await tx.get(ref)).data() || {}, devices = priv.devices || {};
    const push = keep ? [] : (await tx.get(db.collection("fcmTokens").where("userId", "==", userId))).docs;
    if (priv.deletedAt) throw new HttpsError("not-found", "Utilisateur introuvable.");
    if (keep && (_pinMark(priv) !== keep.mark || !Object.prototype.hasOwnProperty.call(devices, keep.uid))) throw new HttpsError("unauthenticated", "Le PIN a changé entre-temps — reconnectez-vous.");
    const closed = Array.from(new Set(Object.keys(devices).concat(["pinuser_" + userId]))).filter((u) => !keep || u !== keep.uid);
    const after = _nowSec() + 1, known = closed.filter((u) => Object.prototype.hasOwnProperty.call(devices, u));
    const next = Object.assign({}, payload); // la transaction peut être rejouée
    if (known.length) next.devices = Object.fromEntries(known.map((u) => [u, FieldValue.delete()]));
    if (keep) next.devicesValidAfter = Object.fromEntries(closed.map((u) => [u, after]));
    else next.sessionsValidAfter = after;
    tx.set(ref, next, { merge: true });
    push.forEach((d) => tx.delete(d.ref));
    return { closed, after };
  }, { maxAttempts: 10 });
  // Serveur ralenti : au-delà du seuil, une nouvelle session a pu s'ouvrir et ne doit
  // pas être coupée. Les anciennes sont déjà refusées (règles et _assertPinSession).
  await Promise.all(closed.map(async (uid) => {
    if (_nowSec() > after) return;
    try { await admin.auth().revokeRefreshTokens(uid); }
    catch (e) { if (!(e && e.code === "auth/user-not-found")) console.warn("[pin-auth] révocation " + uid + " :", e.message); }
  }));
}
// Empreinte du PIN enregistré : a-t-il changé depuis sa vérification ?
function _pinMark(priv) { const p = priv || {}; return JSON.stringify([p.pinHash || null, p.pin || null]); }
// Écrit dans la fiche privée si le PIN enregistré est toujours celui de seen ; sinon
// n'écrit rien et renvoie la fiche actuelle.
async function _setIfSamePin(db, userId, seen, data) {
  const ref = db.collection("users_private").doc(userId);
  return db.runTransaction(async (tx) => {
    const live = (await tx.get(ref)).data() || {};
    if (_pinMark(live) !== _pinMark(seen)) return live;
    tx.set(ref, data(), { merge: true });
    return null;
  }, { maxAttempts: 10 });
}
// Connexion : enregistre l'appareil SEULEMENT si le PIN vérifié est toujours le PIN
// enregistré. Sinon une connexion commencée avec l'ancien PIN aboutirait après son
// remplacement. S'il a changé (conversion, autre connexion), il est revérifié.
async function _registerDevice(db, userId, deviceUid, pin, userDoc, priv, pepper) {
  let seen = priv || {};
  for (let i = 0; i < 4; i++) {
    const changed = await _setIfSamePin(db, userId, seen, () => ({ devices: { [deviceUid]: Date.now() } }));
    if (!changed) return;
    const chk = await _checkPin(pin, _effectivePriv(userDoc, changed), pepper);
    if (!chk.match) throw new HttpsError("permission-denied", PIN_GENERIC_ERROR);
    seen = changed;
  }
  throw new HttpsError("unavailable", "Service momentanément indisponible. Réessayez.");
}
// Transition : un compte dont le PIN n'est encore QUE dans l'ancien champ
// public users/{id}.pin (pas encore recopié) reste connectable — lu côté
// serveur uniquement, puis converti en v2 dans users_private à la connexion.
// Aucun compte n'est perdu si la migration n'a pas encore été exécutée.
function _effectivePriv(userDoc, priv) {
  const p = priv || {};
  if (C.isV2(p.pinHash) || (typeof p.pin === "string" && p.pin)) return p;
  if (userDoc && typeof userDoc.pin === "string" && userDoc.pin) return Object.assign({}, p, { pin: userDoc.pin });
  return p;
}
// Vérifie un PIN contre la fiche privée : v2 en priorité, sinon ancien format.
async function _checkPin(pin, priv, pepper) {
  if (priv && C.isV2(priv.pinHash)) return { match: await C.verifyV2(pin, priv.pinHash, pepper), legacy: false };
  if (priv && priv.pin) {
    await _dummyHash(pepper).then(h => C.verifyV2(pin, h, pepper)); // temps constant
    return { match: C.verifyLegacy(pin, priv.pin), legacy: true };
  }
  await _dummyHash(pepper).then(h => C.verifyV2(pin, h, pepper));
  return { match: false, legacy: false };
}

// Compteurs anti-force brute — UNE transaction (atomique sous concurrence).
// Résultats : "locked" | "caller_cooldown" | "ok" | "denied".
async function _recordPinAttempt(db, userId, callerUid, matched, now) {
  const targetRef = db.collection("pin_attempts").doc(userId);
  const callerRef = callerUid ? db.collection("pin_attempts_by_caller").doc(callerUid) : null;
  return db.runTransaction(async (tx) => {
    const targetSnap = await tx.get(targetRef);
    const callerSnap = callerRef ? await tx.get(callerRef) : null;
    const t = targetSnap.exists ? targetSnap.data() : null;
    const c = callerSnap && callerSnap.exists ? callerSnap.data() : null;
    if (t && typeof t.lockedUntilMs === "number" && t.lockedUntilMs > now) {
      return { outcome: "locked", retryAfterSeconds: Math.ceil((t.lockedUntilMs - now) / 1000) };
    }
    if (callerRef && c && typeof c.cooldownUntilMs === "number" && c.cooldownUntilMs > now) {
      return { outcome: "caller_cooldown", retryAfterSeconds: Math.ceil((c.cooldownUntilMs - now) / 1000) };
    }
    if (matched) { tx.delete(targetRef); return { outcome: "ok" }; }
    const newCount = (t ? (t.count || 0) : 0) + 1;
    const upd = { count: newCount, lastAttemptAt: FieldValue.serverTimestamp() };
    if (newCount >= PIN_MAX_ATTEMPTS) {
      const level = (t ? (t.lockoutLevel || 0) : 0) + 1;
      // Verrouillage progressif PLAFONNÉ : jamais plus de 10 minutes d'affilée.
      upd.count = 0;
      upd.lockoutLevel = level;
      upd.lockedUntilMs = now + Math.min(PIN_LOCKOUT_BASE_MS * Math.pow(2, Math.min(level, 20) - 1), PIN_LOCKOUT_MAX_MS);
    }
    tx.set(targetRef, upd, { merge: true });
    if (callerRef) {
      let windowStartMs = (c && typeof c.windowStartMs === "number") ? c.windowStartMs : now;
      let fails = c ? (c.failCountInWindow || 0) : 0;
      if (now - windowStartMs > PIN_CALLER_WINDOW_MS) { windowStartMs = now; fails = 0; }
      fails += 1;
      const cu = { windowStartMs, failCountInWindow: fails, lastAttemptAt: FieldValue.serverTimestamp() };
      if (fails >= PIN_CALLER_MAX_FAILURES) cu.cooldownUntilMs = now + PIN_CALLER_COOLDOWN_MS;
      tx.set(callerRef, cu, { merge: true });
    }
    return { outcome: "denied" };
  }, { maxAttempts: 30 });
}
async function _countedCheck(db, userId, callerUid, pin, priv, pepper) {
  const chk = await _checkPin(pin, priv, pepper);
  let result;
  try { result = await _recordPinAttempt(db, userId, callerUid, chk.match, Date.now()); }
  catch (e) {
    console.error("[pin-auth] Échec de la transaction de comptage :", e);
    throw new HttpsError("unavailable", "Service temporairement surchargé — réessayez dans quelques secondes.");
  }
  if (result.outcome === "locked" || result.outcome === "caller_cooldown") {
    throw new HttpsError("resource-exhausted", "Trop de tentatives — réessayez dans " + result.retryAfterSeconds + "s.");
  }
  if (result.outcome === "denied") throw new HttpsError("permission-denied", PIN_GENERIC_ERROR);
  return chk;
}

// ── Révocation récente et nouvelle session ──────────────────────────────────
// setUserRole (sessionsValidAfter) et endSession (devicesValidAfter.<uid>)
// fixent le seuil à « seconde actuelle + 1 ». Un jeton émis avant que l'heure
// ne dépasse ce seuil recevrait un auth_time (secondes) inférieur : la session
// paraîtrait ouverte mais serait refusée par les règles (pinSessionValid) et
// par _assertPinSession, sans retour possible (auth_time ne change pas au
// renouvellement). On attend donc, avant d'émettre le jeton, que l'heure soit
// STRICTEMENT supérieure aux seuils applicables, relus à cet instant (après
// l'enregistrement de l'appareil). Attente BORNÉE, sans boucle : au-delà de
// REVOCATION_WAIT_MAX_MS (seuil anormalement lointain), refus « réessayez »
// — jamais de jeton émis en contournant une révocation. Une révocation
// postérieure à cette lecture reste appliquée normalement.
//
// Toutes les sessions d'un utilisateur sur un appareil ont le MÊME uid : seul
// auth_time (en secondes) les distingue. Deux garanties, ensemble, empêchent une
// ancienne déconnexion traitée en retard de toucher la session suivante :
//   1. verifyPin enregistre l'appareil (devices.<uid>, en ms) dans une seconde
//      STRICTEMENT postérieure à l'ouverture de la session précédente
//      (_distinctSecondWaitMs), et n'émet le jeton qu'ensuite ;
//   2. endSession compare cet enregistrement à l'auth_time de la session qu'elle
//      ferme, dans une transaction (_revokeDeviceSession).
const REVOCATION_WAIT_MAX_MS = 3000;
const REVOCATION_WAIT_MARGIN_MS = 50;
function _revocationThreshold(priv, deviceUid) {
  const p = priv || {};
  const all = typeof p.sessionsValidAfter === "number" ? p.sessionsValidAfter : 0;
  const dev = (p.devicesValidAfter && typeof p.devicesValidAfter[deviceUid] === "number") ? p.devicesValidAfter[deviceUid] : 0;
  return Math.max(all, dev);
}
// Délai (ms) avant que _nowSec() soit strictement supérieur au seuil (0 : aucun).
function _revocationWaitMs(threshold, nowMs) {
  if (!threshold) return 0;
  const waitMs = (threshold + 1) * 1000 - nowMs;
  return waitMs > 0 ? waitMs + REVOCATION_WAIT_MARGIN_MS : 0;
}
async function _waitPastRevocation(db, userId, deviceUid) {
  const snap = await db.collection("users_private").doc(userId).get();
  const threshold = _revocationThreshold(snap.exists ? snap.data() : {}, deviceUid);
  const waitMs = _revocationWaitMs(threshold, Date.now());
  if (waitMs === 0) return 0;
  if (waitMs > REVOCATION_WAIT_MAX_MS) {
    console.warn("[verifyPin] Seuil de révocation trop lointain (" + waitMs + " ms) — connexion refusée, réessayer.");
    throw new HttpsError("unavailable", "Session en cours de révocation — réessayez dans quelques secondes.");
  }
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  return waitMs;
}

// Délai (ms) avant d'enregistrer une nouvelle connexion. L'application ouvre la
// session précédente AVANT de demander la suivante (startMs) : il suffit d'attendre
// la seconde qui suit startMs (1 s au plus, calcul du PIN compris). Inutile si le
// dernier jeton de cet appareil a plus d'une heure : il n'est plus échangeable, sa
// session est donc forcément plus ancienne.
const CUSTOM_TOKEN_TTL_MS = 3600 * 1000;
function _distinctSecondWaitMs(lastIssuedMs, startMs, nowMs) {
  if (typeof lastIssuedMs !== "number" || startMs - lastIssuedMs > CUSTOM_TOKEN_TTL_MS) return 0;
  return Math.max(0, (Math.floor(startMs / 1000) + 1) * 1000 + REVOCATION_WAIT_MARGIN_MS - nowMs);
}
// Révoque la session ctx (uid + auth_time) sur son appareil, sans jamais toucher
// une session ouverte APRÈS elle. Transaction : une connexion simultanée est vue
// ici (enregistrée avant), ou bien attend le seuil écrit ici (enregistrée après).
//   • aucune connexion plus récente : seuil « maintenant + 1 s » et jetons de
//     rafraîchissement révoqués ;
//   • connexion plus récente : seuil limité à auth_time + 1 — l'ancienne session
//     (et toute plus ancienne) est refusée, la nouvelle non. revokeRefreshTokens
//     vaut pour TOUT l'uid, à l'heure de l'appel : il couperait le renouvellement
//     de la nouvelle session, donc il n'est pas appelé. Un ancien jeton renouvelé
//     garde son auth_time : il reste refusé (règles et _assertPinSession).
// Un seuil déjà plus élevé n'est jamais abaissé.
async function _revokeDeviceSession(db, ctx) {
  const ref = db.collection("users_private").doc(ctx.userId);
  const authTime = typeof ctx.authTime === "number" ? ctx.authTime : _nowSec();
  for (let i = 0; i < 3; i++) {
    const r = await db.runTransaction(async (tx) => {
      const snap = await tx.get(ref), priv = snap.exists ? (snap.data() || {}) : {};
      const last = (priv.devices || {})[ctx.uid];
      const replaced = typeof last === "number" && Math.floor(last / 1000) > authTime;
      const current = _revocationThreshold({ devicesValidAfter: priv.devicesValidAfter }, ctx.uid);
      const after = Math.max(current, (replaced ? authTime : _nowSec()) + 1);
      if (after > current) tx.set(ref, { devicesValidAfter: { [ctx.uid]: after } }, { merge: true });
      return { replaced, after };
    }, { maxAttempts: 10 });
    if (r.replaced) return;
    // Toute connexion postérieure à la transaction s'ouvre APRÈS le seuil : tant
    // que l'heure ne l'a pas dépassé, révoquer l'uid ne peut pas la toucher.
    // Serveur ralenti entre-temps : tout revérifier.
    if (_nowSec() <= r.after) {
      try { await admin.auth().revokeRefreshTokens(ctx.uid); }
      catch (e) { if (!(e && e.code === "auth/user-not-found")) console.warn("[endSession] révocation :", e.message); }
      return;
    }
  }
  console.warn("[endSession] Serveur trop lent : session révoquée par son seuil, jetons de rafraîchissement laissés.");
}

// ── verifyPin : connexion PIN (accessible avant connexion) ──────────────────
const verifyPin = onCall(CALL_OPTS, async (request) => {
  const startMs = Date.now();
  _assertAppCheck(request, "verifyPin");
  const data = request.data || {};
  const userId = data.userId, pin = data.pin;
  if (!_isPlausibleUserId(userId) || !_isPlausiblePin(pin)) throw new HttpsError("invalid-argument", PIN_GENERIC_ERROR);
  const pepper = _pepper();
  const db = _db();
  const callerUid = (request.auth && request.auth.uid) ? request.auth.uid : null;
  const [userSnap, privSnap] = await Promise.all([db.collection("users").doc(userId).get(), db.collection("users_private").doc(userId).get()]);
  const userDoc = userSnap.exists ? userSnap.data() : null;
  const priv = userDoc ? _effectivePriv(userDoc, privSnap.exists ? (privSnap.data() || {}) : {}) : null;
  const chk = await _countedCheck(db, userId, callerUid, pin, priv, pepper);
  // Conversion automatique d'un ancien format (SHA-256 ou clair) vers v2 — jamais
  // par-dessus un PIN remplacé entre-temps.
  if (chk.legacy) {
    try {
      const v2 = {
        pinHash: await C.hashPin(pin, pepper), pinAlgo: "v2-scrypt", pinUpdatedAt: FieldValue.serverTimestamp(),
        pin: TRANSITION_KEEP_LEGACY ? C.legacyFormOf(priv.pin) : FieldValue.delete(),
      };
      await _setIfSamePin(db, userId, privSnap.data(), () => v2);
    } catch (e) { console.warn("[verifyPin] Conversion v2 différée (sera retentée) :", e.message); }
  }
  const deviceUid = _isPlausibleDeviceId(data.deviceId) ? ("pinuser_" + userId + "__" + data.deviceId) : ("pinuser_" + userId);
  // Seconde distincte de la session précédente sur cet appareil (voir plus haut).
  const distinctMs = _distinctSecondWaitMs(((privSnap.exists && privSnap.data().devices) || {})[deviceUid], startMs, Date.now());
  if (distinctMs) await new Promise((resolve) => setTimeout(resolve, distinctMs));
  // Enregistrement OBLIGATOIRE : il garantit l'existence de la fiche privée
  // exigée par les règles (pinSessionValid) et la révocation par appareil.
  try { await _registerDevice(db, userId, deviceUid, pin, userDoc, privSnap.data(), pepper); }
  catch (e) {
    if (e instanceof HttpsError) throw e;
    console.warn("[verifyPin] Appareil non enregistré :", e.message);
    throw new HttpsError("unavailable", "Service momentanément indisponible. Réessayez.");
  }
  // Révocation récente : le nouveau jeton doit naître APRÈS les seuils, sinon
  // son auth_time serait refusé pour toujours (règles et _assertPinSession).
  await _waitPastRevocation(db, userId, deviceUid);
  // Rôle relu MAINTENANT : il a pu changer pendant la vérification du PIN et les
  // attentes ; un jeton neuf ne doit pas porter l'ancien rôle.
  const liveSnap = await db.collection("users").doc(userId).get();
  if (!liveSnap.exists) throw new HttpsError("permission-denied", PIN_GENERIC_ERROR);
  const liveDoc = liveSnap.data() || {};
  const role = _normalizeRole(liveDoc);
  // Claims PIN : role, userId (et roleId) UNIQUEMENT — jamais mxAdmin (B1).
  const claims = { role, userId };
  if (liveDoc.roleId) claims.roleId = liveDoc.roleId;
  let token;
  try { token = await admin.auth().createCustomToken(deviceUid, claims); }
  catch (e) { console.error("[verifyPin] Échec de création du jeton :", e); throw new HttpsError("internal", "Erreur serveur — réessayez."); }
  console.log("[verifyPin] Authentification réussie pour userId=" + userId + " (role=" + role + ").");
  return { token };
});

// ── setOwnPin : changer SON PIN (session PIN, PIN actuel exigé) ─────────────
const setOwnPin = onCall(CALL_OPTS, async (request) => {
  _assertAppCheck(request, "setOwnPin");
  const ctx = _caller(request);
  const data = request.data || {};
  if (!_isPlausiblePin(data.currentPin) || !_isPlausiblePin(data.newPin)) throw new HttpsError("invalid-argument", "PIN de 4 à 8 chiffres attendu.");
  const pepper = _pepper();
  const db = _db();
  const s = await _assertPinSession(db, ctx);
  await _countedCheck(db, ctx.userId, ctx.uid, data.currentPin, _effectivePriv(s.userDoc, s.priv), pepper); // PIN actuel vérifié et compté
  await _writePin(db, ctx.userId, data.newPin, pepper, { uid: ctx.uid, mark: _pinMark(s.priv) });
  await _log(db, s.userDoc.name || ctx.userId, "pin_change", "PIN modifié par l'utilisateur");
  return { ok: true };
});

// ── resetUserPin : réinitialiser le PIN d'un autre utilisateur ──────────────
// Administrateur : tout utilisateur. Responsable (rôle vérifié + fiche) :
// uniquement un NON-responsable. Lève aussi un verrouillage en cours.
const resetUserPin = onCall(CALL_OPTS, async (request) => {
  _assertAppCheck(request, "resetUserPin");
  const ctx = _caller(request);
  const data = request.data || {};
  if (!_isPlausibleUserId(data.userId) || !_isPlausiblePin(data.pin)) throw new HttpsError("invalid-argument", "Utilisateur et PIN de 4 à 8 chiffres attendus.");
  const pepper = _pepper();
  const db = _db();
  const actor = await _assertAdminOrResponsable(db, ctx);
  const target = await db.collection("users").doc(data.userId).get();
  if (!target.exists) throw new HttpsError("not-found", "Utilisateur introuvable.");
  if (!actor.isAdmin && _normalizeRole(target.data()) === "responsable") throw new HttpsError("permission-denied", "Seul l'Administrateur peut réinitialiser le PIN d'un responsable.");
  await _writePin(db, data.userId, data.pin, pepper);
  await db.collection("pin_attempts").doc(data.userId).delete().catch(() => {});
  await _log(db, actor.actorName, "pin_reset", "PIN réinitialisé pour " + (target.data().name || data.userId));
  return { ok: true };
});

// ── initUserPin : premier PIN d'un compte qui n'en a pas ────────────────────
const initUserPin = onCall(CALL_OPTS, async (request) => {
  _assertAppCheck(request, "initUserPin");
  const ctx = _caller(request);
  const data = request.data || {};
  if (!_isPlausibleUserId(data.userId) || !_isPlausiblePin(data.pin)) throw new HttpsError("invalid-argument", "Utilisateur et PIN de 4 à 8 chiffres attendus.");
  const pepper = _pepper();
  const db = _db();
  const actor = await _assertAdminOrResponsable(db, ctx);
  const target = await db.collection("users").doc(data.userId).get();
  if (!target.exists) throw new HttpsError("not-found", "Utilisateur introuvable.");
  if (!actor.isAdmin && _normalizeRole(target.data()) === "responsable") throw new HttpsError("permission-denied", "Seul l'Administrateur peut définir le PIN d'un responsable.");
  const ref = db.collection("users_private").doc(data.userId);
  const payload = { pinHash: await C.hashPin(data.pin, pepper), pinAlgo: "v2-scrypt", pinUpdatedAt: FieldValue.serverTimestamp() };
  if (TRANSITION_KEEP_LEGACY) payload.pin = C.sha256Hex(data.pin);
  // Vérification « aucun PIN » et écriture dans la MÊME transaction : deux
  // initialisations simultanées ne peuvent pas s'écraser.
  const created = await db.runTransaction(async (tx) => {
    const p = await tx.get(ref);
    const d = p.exists ? (p.data() || {}) : {};
    if (C.isV2(d.pinHash) || (typeof d.pin === "string" && d.pin)) return false;
    tx.set(ref, payload, { merge: true });
    return true;
  });
  if (!created) throw new HttpsError("already-exists", "Ce compte a déjà un PIN : utilisez la réinitialisation.");
  await _log(db, actor.actorName, "pin_init", "PIN initial défini pour " + (target.data().name || data.userId));
  return { ok: true };
});

// ── setUserRole : changement de rôle — ADMINISTRATEUR UNIQUEMENT ────────────
// Révoque TOUTES les sessions de l'utilisateur (jetons de rafraîchissement +
// date de validité lue par les règles) : le nouveau rôle s'applique dès sa
// prochaine requête, sans attendre l'expiration du jeton en cours.
const setUserRole = onCall(APP_OPTS, async (request) => {
  _assertAppCheck(request, "setUserRole");
  const ctx = _caller(request);
  if (ctx.kind !== "admin") throw new HttpsError("permission-denied", "Seul l'Administrateur peut modifier les rôles.");
  const data = request.data || {};
  if (!_isPlausibleUserId(data.userId) || ROLES.indexOf(data.role) === -1) throw new HttpsError("invalid-argument", "Utilisateur et rôle (technicien | responsable) attendus.");
  const db = _db();
  const userRef = db.collection("users").doc(data.userId);
  const snap = await userRef.get();
  if (!snap.exists) throw new HttpsError("not-found", "Utilisateur introuvable.");
  let roleId = null;
  if (data.roleId !== undefined && data.roleId !== null && data.roleId !== "") {
    if (!_isPlausibleUserId(data.roleId) || !(await db.collection("roles").doc(data.roleId).get()).exists) throw new HttpsError("invalid-argument", "Profil de permissions inconnu.");
    roleId = data.roleId;
  }
  await userRef.update({ role: data.role, rank: data.role === "responsable" ? "responsable" : "utilisateur", roleId: roleId === null ? FieldValue.delete() : roleId });
  const revokedAfter = _nowSec() + 1;
  const privRef = db.collection("users_private").doc(data.userId);
  const priv = (await privRef.get()).data() || {};
  await privRef.set({ sessionsValidAfter: revokedAfter }, { merge: true });
  const uids = Array.from(new Set(Object.keys(priv.devices || {}).concat(["pinuser_" + data.userId])));
  let revoked = 0;
  // Tous EN MÊME TEMPS, aussitôt le seuil écrit : l'un après l'autre, les derniers
  // appels (datés de leur envoi) couperaient une session rouverte entre-temps.
  await Promise.all(uids.map(async (uid) => {
    try { await admin.auth().revokeRefreshTokens(uid); revoked++; }
    catch (e) { if (!(e && e.code === "auth/user-not-found")) console.warn("[setUserRole] révocation " + uid + " :", e.message); }
  }));
  await _log(db, ctx.email || "Administrateur", "role_change", "Rôle de " + (snap.data().name || data.userId) + " : " + data.role + (roleId ? " (" + roleId + ")" : "") + " — sessions révoquées");
  return { ok: true, revokedSessions: revoked };
});

// ── endSession : fin de session de CET appareil (changement d'utilisateur) ──
// Le jeton de cet appareil devient inutilisable immédiatement (règles), les
// autres appareils du même utilisateur restent connectés. L'application n'attend
// cette fonction que 2,5 s : elle peut donc s'exécuter APRÈS la connexion
// suivante, qu'elle ne doit jamais toucher (_revokeDeviceSession).
const endSession = onCall(APP_OPTS, async (request) => {
  _assertAppCheck(request, "endSession");
  const ctx = _caller(request);
  if (ctx.kind !== "pin" || !_isPlausibleUserId(ctx.userId)) return { ok: true, revoked: false }; // rien à révoquer côté serveur
  await _revokeDeviceSession(_db(), ctx);
  return { ok: true, revoked: true };
});

module.exports = {
  verifyPin, setOwnPin, resetUserPin, initUserPin, setUserRole, endSession,
  // Contrôles d'identité réutilisés par d'autres fonctions appelables
  // (simulateAlertRule) — exactement les mêmes vérifications, sans copie.
  shared: { APP_OPTS, _caller, _assertAppCheck, _assertAdminOrResponsable, _assertPinSession },
  // exposés pour les tests uniquement
  _internals: { ADMIN_CLAIM, _isTrustedAdmin, _caller, APP_CHECK_ENFORCE, _appCheckEnforced, _appCheckStatus, APP_CHECK_APP_IDS, CALL_OPTS, APP_OPTS, _recordPinAttempt, PIN_LOCKOUT_MAX_MS, SESSION_MAX_AGE_S, TRANSITION_KEEP_LEGACY, REVOCATION_WAIT_MAX_MS, _revocationThreshold, _revocationWaitMs, _distinctSecondWaitMs },
};
