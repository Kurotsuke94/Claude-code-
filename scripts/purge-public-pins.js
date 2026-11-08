#!/usr/bin/env node
'use strict';
// ── MAINTIX — RETRAIT DES PIN DU DOCUMENT PUBLIC users/{id} ──
//
// Dernière étape de la sécurisation PIN, APRÈS la création du hash scrypt v2
// (connexion via verifyPin, ou scripts/migrate-pins-v2.js), qui ne retirent
// jamais le PIN de users/{id}, document lisible par tous (sélecteur de
// profil). Tant que ce
// champ y reste, l'empreinte (SHA-256 non salée d'un PIN de 4 à 8 chiffres,
// retrouvable instantanément) — voire le PIN EN CLAIR pour les anciens
// comptes — reste exposée, et la sécurisation serveur ne sert à rien.
//
// Règle de sécurité : le champ users/{id}.pin n'est supprimé QUE si
// users_private/{id}.pinHash contient un hash scrypt v2 VALIDE (format
// vérifié, relu dans la MÊME transaction que la suppression) — c'est-à-dire
// APRÈS confirmation de la création du nouveau hash. Une simple copie de
// l'ancienne empreinte (users_private.pin) ne suffit pas. Sinon le compte est
// signalé et laissé intact : jamais un compte sans PIN utilisable, et l'ordre
// avec « migrate-pins-v2.js --finalize » est indifférent.
// Idempotent : un compte déjà nettoyé est ignoré.
//
// Ne journalise JAMAIS la valeur d'un PIN (ni en clair ni son empreinte).
//
// Garde-fous IDENTIQUES à migrate-pins-to-private.js (réutilisés tels quels) :
// --dry-run par défaut ; --execute hors émulateur refusé sans
// --allow-production ; projet résolu obligatoirement « maintix-c9dbd » hors
// émulateur. À n'exécuter contre la production qu'après autorisation séparée.
//
// Usage (émulateur) :
//   FIRESTORE_EMULATOR_HOST=127.0.0.1:8090 GCLOUD_PROJECT=demo-x \
//     node scripts/purge-public-pins.js --execute
const path = require('path');
const FUNCTIONS_DIR = path.join(__dirname, '..', 'functions');
const C = require(path.join(FUNCTIONS_DIR, 'pin-crypto.js'));
const { _checkPreconditions, _parseArgs } = require(path.join(__dirname, 'migrate-pins-to-private.js'));

function _log(msg) { console.log('[purge-public-pins] ' + msg); }
function _warn(msg) { console.warn('[purge-public-pins] ⚠ ' + msg); }

async function _purgeOneUser(db, admin, userId, dryRun) {
  const userRef = db.collection('users').doc(userId);
  const privRef = db.collection('users_private').doc(userId);
  if (dryRun) {
    const [u, p] = await Promise.all([userRef.get(), privRef.get()]);
    const pub = u.exists ? (u.data() || {}).pin : undefined;
    if (pub === undefined) return 'already-clean';
    return C.isV2(p.exists ? (p.data() || {}).pinHash : undefined) ? 'purged-dry-run' : 'kept-no-v2';
  }
  return db.runTransaction(async (tx) => {
    const [u, p] = [await tx.get(userRef), await tx.get(privRef)];
    if (!u.exists) return 'already-clean';
    const pub = (u.data() || {}).pin;
    if (pub === undefined) return 'already-clean';
    // Nouveau hash non confirmé : rien n'est retiré (jamais de compte sans PIN).
    if (!C.isV2(p.exists ? (p.data() || {}).pinHash : undefined)) return 'kept-no-v2';
    tx.update(userRef, { pin: admin.firestore.FieldValue.delete() });
    return 'purged';
  });
}

async function runPurge(opts) {
  const db = opts.db, admin = opts.admin;
  const dryRun = opts.dryRun !== false;
  const log = opts.log || _log;
  log((dryRun ? '[DRY-RUN] ' : '[EXÉCUTION] ') + 'Retrait du champ pin des documents users (hash scrypt v2 exigé).');
  const summary = { dryRun, purged: [], keptNoPrivatePin: [], alreadyClean: [], errors: [], totalScanned: 0 };
  const snap = await db.collection('users').get();
  for (const doc of snap.docs) {
    summary.totalScanned++;
    let outcome;
    try { outcome = await _purgeOneUser(db, admin, doc.id, dryRun); }
    catch (e) { summary.errors.push({ userId: doc.id, errorMessage: (e && e.message) || String(e) }); continue; }
    if (outcome === 'purged' || outcome === 'purged-dry-run') summary.purged.push(doc.id);
    else if (outcome === 'kept-no-v2') { summary.keptNoPrivatePin.push(doc.id); _warn('Compte ' + doc.id + ' : hash scrypt v2 absent — champ public conservé (connexion PIN ou migrate-pins-v2.js d\'abord).'); }
    else summary.alreadyClean.push(doc.id);
  }
  log('--- BILAN ---');
  log('Comptes scannés              : ' + summary.totalScanned);
  log((dryRun ? 'Seraient nettoyés (dry-run)  : ' : 'Nettoyés                     : ') + summary.purged.length);
  log('Conservés (pas de hash v2)   : ' + summary.keptNoPrivatePin.length);
  log('Déjà propres                 : ' + summary.alreadyClean.length);
  log('Erreurs                      : ' + summary.errors.length);
  return summary;
}

async function main() {
  let args;
  try { args = _parseArgs(process.argv.slice(2)); }
  catch (e) { console.error(e.message); process.exit(2); }
  if (args.help) {
    console.log('Retrait du champ pin de users/{id} (après création du hash scrypt v2 : connexion PIN ou migrate-pins-v2.js).\n\nOptions : --dry-run (défaut) | --execute | --allow-production | --project <id>');
    return;
  }
  process.chdir(FUNCTIONS_DIR);
  if (args.project) process.env.GCLOUD_PROJECT = args.project;
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  if (admin.apps.length === 0) admin.initializeApp(args.project ? { projectId: args.project } : undefined);
  const db = admin.firestore();
  const refusal = await _checkPreconditions(args, db);
  if (refusal) { console.error('[purge-public-pins] ✖ ' + refusal); process.exit(1); }
  const summary = await runPurge({ db, admin, dryRun: !args.execute });
  process.exit(summary.errors.length ? 1 : 0);
}

if (require.main === module) main().catch(e => { console.error('[purge-public-pins] ✖ ' + ((e && e.message) || e)); process.exit(1); });
module.exports = { runPurge, _purgeOneUser };
