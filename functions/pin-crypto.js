"use strict";
// ── MAINTIX — STOCKAGE DES PIN (format v2) ───────────────────────────────────
// Module PUR (aucune dépendance Firebase) : partagé par les Cloud Functions
// (pin-auth.js) et le script de migration (scripts/migrate-pins-v2.js).
//
// Format stocké dans users_private/{userId}.pinHash :
//   v2$scrypt$<N>$<r>$<p>$<sel base64url>$<empreinte base64url>
// Calcul : empreinte = scrypt( HMAC-SHA256(clé secrète, SHA-256hex(PIN)), sel )
//   • sel : 16 octets aléatoires PROPRES À CHAQUE PIN (deux PIN identiques ⇒
//     deux empreintes différentes) ;
//   • clé secrète (« poivre ») : Secret Manager (PIN_PEPPER), JAMAIS stockée
//     dans Firestore — une copie de la base seule ne permet pas de retrouver
//     les PIN, même à 4 chiffres (10 000 valeurs) ;
//   • passage par SHA-256hex : permet de convertir les ANCIENNES empreintes
//     SHA-256 (format historique) sans connaître les PIN.
//   • scrypt (N=16384, r=8, p=1) : coûteux, ralentit toute attaque hors ligne.
const crypto = require("crypto");

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 32;
const SALT_LEN = 16;
const MIN_PEPPER_LEN = 32;
const V2_RE = /^v2\$scrypt\$(\d+)\$(\d+)\$(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

function sha256Hex(str) {
  return crypto.createHash("sha256").update(String(str), "utf8").digest("hex");
}
function assertPepper(pepper) {
  if (typeof pepper !== "string" || pepper.length < MIN_PEPPER_LEN) {
    const e = new Error("Clé secrète PIN absente ou trop courte (configuration serveur).");
    e.code = "pepper-missing";
    throw e;
  }
  // Les clés de TEST (« test-pepper… », écrites en clair dans tests/) ne
  // sont acceptées QUE sur les émulateurs : jamais en production.
  const onEmulator = process.env.FUNCTIONS_EMULATOR === "true" || !!process.env.FIRESTORE_EMULATOR_HOST;
  if (/^test-pepper/i.test(pepper) && !onEmulator) {
    const e = new Error("Clé secrète de TEST refusée hors émulateur.");
    e.code = "pepper-test-in-production";
    throw e;
  }
}
function _scrypt(input, salt, N, r, p) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(input, salt, KEY_LEN, { N, r, p, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}
function _keyFromSha(pepper, shaHex) {
  return crypto.createHmac("sha256", pepper).update(shaHex, "utf8").digest();
}
// Empreinte v2 à partir d'une empreinte SHA-256 hex (ancienne ou calculée).
async function hashFromSha256(shaHex, pepper) {
  assertPepper(pepper);
  if (!SHA256_HEX_RE.test(shaHex)) throw new Error("Empreinte SHA-256 attendue.");
  const salt = crypto.randomBytes(SALT_LEN);
  const dk = await _scrypt(_keyFromSha(pepper, shaHex), salt, SCRYPT_N, SCRYPT_R, SCRYPT_P);
  return ["v2", "scrypt", SCRYPT_N, SCRYPT_R, SCRYPT_P, salt.toString("base64url"), dk.toString("base64url")].join("$");
}
async function hashPin(pin, pepper) {
  return hashFromSha256(sha256Hex(pin), pepper);
}
function isV2(stored) { return typeof stored === "string" && V2_RE.test(stored); }
// Vérification en temps constant. Faux pour tout format inconnu.
async function verifyV2(pin, stored, pepper) {
  assertPepper(pepper);
  const m = typeof stored === "string" ? stored.match(V2_RE) : null;
  if (!m) return false;
  const N = parseInt(m[1], 10), r = parseInt(m[2], 10), p = parseInt(m[3], 10);
  if (N < 1024 || N > 1048576 || r < 1 || r > 32 || p < 1 || p > 16) return false;
  const salt = Buffer.from(m[4], "base64url");
  const expected = Buffer.from(m[5], "base64url");
  const dk = await _scrypt(_keyFromSha(pepper, sha256Hex(pin)), salt, N, r, p);
  return expected.length === dk.length && crypto.timingSafeEqual(expected, dk);
}
// Ancien format (avant v2) : empreinte SHA-256 hex OU PIN en clair.
function verifyLegacy(pin, stored) {
  const s = String(stored || "");
  if (!s) return false;
  const a = Buffer.from(SHA256_HEX_RE.test(s) ? sha256Hex(pin) : String(pin), "utf8");
  const b = Buffer.from(s, "utf8");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
// Forme « ancienne » conservée pendant la transition (retour arrière possible) :
// toujours une empreinte SHA-256 — jamais un PIN en clair.
function legacyFormOf(stored) {
  const s = String(stored || "");
  if (!s) return "";
  return SHA256_HEX_RE.test(s) ? s : sha256Hex(s);
}

module.exports = {
  sha256Hex, hashPin, hashFromSha256, verifyV2, verifyLegacy, legacyFormOf, isV2, assertPepper,
  SCRYPT_N, SCRYPT_R, SCRYPT_P, MIN_PEPPER_LEN, SHA256_HEX_RE,
};
