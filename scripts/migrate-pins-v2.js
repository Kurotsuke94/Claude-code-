#!/usr/bin/env node
'use strict';
// ── MAINTIX — MIGRATION DES PIN VERS LE FORMAT v2 (scrypt + sel + clé secrète) ──
//
// Convertit CHAQUE compte vers users_private/{id}.pinHash (format v2, voir
// functions/pin-crypto.js), SANS connaître les PIN : l'ancienne empreinte
// SHA-256 sert d'entrée ; un ancien PIN EN CLAIR est d'abord converti en
// SHA-256. Sources acceptées, par priorité : users_private.pin, puis
// users.pin (ancien champ public, si la copie privée n'existe pas encore).
//
// Sûreté :
//   • N'EFFACE RIEN : users.pin n'est jamais touché (voir purge-public-pins.js) ;
//     users_private.pin est conservé sous forme d'empreinte SHA-256 (jamais en
//     clair) pour permettre un RETOUR ARRIÈRE vers l'ancienne version.
//   • Idempotent : un compte déjà en v2 est ignoré ; relecture + écriture dans
//     la même transaction. Une exécution interrompue se reprend sans risque.
//   • --finalize (APRÈS validation de la migration uniquement) : retire le
//     champ historique users_private.pin des comptes DÉJÀ en v2 valide. Rend
//     le retour arrière impossible sans restauration de sauvegarde.
//   • Garde-fous identiques aux autres scripts : simulation par défaut ;
//     --execute hors émulateur refusé sans --allow-production ; projet résolu
//     obligatoirement « maintix-c9dbd » hors émulateur.
//   • Clé secrète : variable d'environnement PIN_PEPPER (la même que le secret
//     Secret Manager des fonctions) — refus si absente ou trop courte.
//   • Ne journalise JAMAIS un PIN ni une empreinte.
const path = require('path');
const FUNCTIONS_DIR = path.join(__dirname, '..', 'functions');
const C = require(path.join(FUNCTIONS_DIR, 'pin-crypto.js'));
const { _checkPreconditions, _parseArgs } = require(path.join(__dirname, 'migrate-pins-to-private.js'));

function _log(msg) { console.log('[migrate-pins-v2] ' + msg); }
function _warn(msg) { console.warn('[migrate-pins-v2] ⚠ ' + msg); }

async function _convertOne(db, admin, userId, pubPin, dryRun, finalize, pepper) {
  const privRef = db.collection('users_private').doc(userId);
  if (dryRun) {
    const p = await privRef.get();
    const d = p.exists ? (p.data() || {}) : {};
    if (C.isV2(d.pinHash)) return finalize && d.pin !== undefined ? 'would-finalize' : 'already-v2';
    if (finalize) return 'not-v2-kept';
    const src = (typeof d.pin === 'string' && d.pin) ? d.pin : ((typeof pubPin === 'string' && pubPin) ? pubPin : '');
    return src ? 'would-convert' : 'no-pin';
  }
  // Empreinte calculée hors transaction (scrypt est coûteux), décision dans la transaction.
  const preSnap = await privRef.get();
  const pre = preSnap.exists ? (preSnap.data() || {}) : {};
  const preSrc = (typeof pre.pin === 'string' && pre.pin) ? pre.pin : ((typeof pubPin === 'string' && pubPin) ? pubPin : '');
  if (!finalize && !C.isV2(pre.pinHash) && pubPin !== undefined && pubPin !== null && typeof pubPin !== 'string') {
    throw new Error('champ users.pin de type inattendu');
  }
  const preSha = preSrc ? C.legacyFormOf(preSrc) : '';
  const newHash = (!finalize && preSha && !C.isV2(pre.pinHash)) ? await C.hashFromSha256(preSha, pepper) : null;
  return db.runTransaction(async (tx) => {
    const s = await tx.get(privRef);
    const d = s.exists ? (s.data() || {}) : {};
    if (finalize) {
      if (!C.isV2(d.pinHash)) return 'not-v2-kept';           // jamais retirer sans v2 valide
      if (d.pin === undefined) return 'already-v2';
      tx.update(privRef, { pin: admin.firestore.FieldValue.delete() });
      return 'finalized';
    }
    if (C.isV2(d.pinHash)) return 'already-v2';
    const src = (typeof d.pin === 'string' && d.pin) ? d.pin : ((typeof pubPin === 'string' && pubPin) ? pubPin : '');
    if (!src) return 'no-pin';
    if (C.legacyFormOf(src) !== preSha || !newHash) throw new Error('donnée modifiée pendant la migration — relancer');
    tx.set(privRef, { pinHash: newHash, pinAlgo: 'v2-scrypt', pinUpdatedAt: admin.firestore.FieldValue.serverTimestamp(), pin: preSha }, { merge: true });
    return 'converted';
  });
}

async function runMigrationV2(opts) {
  const { db, admin } = opts;
  const dryRun = opts.dryRun !== false;
  const finalize = !!opts.finalize;
  const log = opts.log || _log;
  const pepper = opts.pepper;
  // Conversion (simulation comprise) : la clé secrète est exigée — une
  // configuration incorrecte est détectée AVANT toute écriture. La
  // finalisation ne calcule rien et n'en a pas besoin.
  if (!finalize) C.assertPepper(pepper);
  log((dryRun ? '[DRY-RUN] ' : '[EXÉCUTION] ') + (finalize ? 'Finalisation (retrait de l\'ancien champ pin des comptes v2).' : 'Conversion des PIN vers le format v2.'));
  const summary = { dryRun, finalize, converted: [], alreadyV2: [], noPin: [], finalized: [], keptNotV2: [], errors: [], totalScanned: 0 };
  const snap = await db.collection('users').get();
  for (const doc of snap.docs) {
    summary.totalScanned++;
    let r;
    try { r = await _convertOne(db, admin, doc.id, (doc.data() || {}).pin, dryRun, finalize, pepper); }
    catch (e) { summary.errors.push({ userId: doc.id, errorMessage: (e && e.message) || String(e) }); _warn('Compte ' + doc.id + ' : ' + ((e && e.message) || e)); continue; }
    // Point d'accroche RÉSERVÉ AUX TESTS (simulation d'une interruption) — jamais utilisé par le CLI.
    if (typeof opts._afterEach === 'function') opts._afterEach(doc.id, r);
    if (r === 'converted' || r === 'would-convert') summary.converted.push(doc.id);
    else if (r === 'finalized' || r === 'would-finalize') summary.finalized.push(doc.id);
    else if (r === 'already-v2') summary.alreadyV2.push(doc.id);
    else if (r === 'no-pin') summary.noPin.push(doc.id);
    else if (r === 'not-v2-kept') summary.keptNotV2.push(doc.id);
  }
  log('--- BILAN ---');
  log('Comptes scannés : ' + summary.totalScanned);
  if (finalize) {
    log((dryRun ? 'Seraient finalisés : ' : 'Finalisés : ') + summary.finalized.length);
    log('Non v2 (ancien champ CONSERVÉ) : ' + summary.keptNotV2.length);
  } else {
    log((dryRun ? 'Seraient convertis : ' : 'Convertis : ') + summary.converted.length);
    log('Sans PIN : ' + summary.noPin.length);
  }
  log('Déjà v2 : ' + summary.alreadyV2.length);
  log('Erreurs : ' + summary.errors.length);
  return summary;
}

async function main() {
  const argv = process.argv.slice(2);
  const finalize = argv.indexOf('--finalize') !== -1;
  let args;
  try { args = _parseArgs(argv.filter(a => a !== '--finalize')); }
  catch (e) { console.error(e.message); process.exit(2); }
  if (args.help) {
    console.log('Migration des PIN vers le format v2.\nOptions : --dry-run (défaut) | --execute | --allow-production | --project <id> | --finalize\nVariable requise : PIN_PEPPER (clé secrète des fonctions).');
    return;
  }
  process.chdir(FUNCTIONS_DIR);
  if (args.project) process.env.GCLOUD_PROJECT = args.project;
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  if (admin.apps.length === 0) admin.initializeApp(args.project ? { projectId: args.project } : undefined);
  const db = admin.firestore();
  const refusal = await _checkPreconditions(args, db);
  if (refusal) { console.error('[migrate-pins-v2] ✖ ' + refusal); process.exit(1); }
  try {
    const summary = await runMigrationV2({ db, admin, dryRun: !args.execute, finalize, pepper: process.env.PIN_PEPPER });
    process.exit(summary.errors.length ? 1 : 0);
  } catch (e) { console.error('[migrate-pins-v2] ✖ ' + ((e && e.message) || e)); process.exit(1); }
}

if (require.main === module) main();
module.exports = { runMigrationV2 };
