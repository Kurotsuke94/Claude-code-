// Tests pour scripts/purge-public-pins.js — exécutés contre un véritable
// émulateur Firestore (Admin SDK), jamais un mock ni la production. Données
// entièrement factices.
//
//   npx firebase emulators:exec --only firestore --project demo-maintix-rules \
//     "node tests/purge_public_pins_test.js"
//
// Vérifie : simulation sans écriture ; retrait du PIN public UNIQUEMENT si un
// hash scrypt v2 VALIDE est confirmé dans users_private (une simple copie de
// l'ancienne empreinte ne suffit pas) ; compte sans hash v2 laissé intact
// (jamais de compte sans PIN) ; idempotence ; enchaînement avec
// migrate-pins-v2.js ; absence de toute valeur de PIN / empreinte dans les
// journaux ; refus d'exécution hors émulateur sans --allow-production.
const path = require('path');
const crypto = require('crypto');
const FUNCTIONS_DIR = path.join(__dirname, '..', 'functions');
let failures = 0;
function ok(label, cond) { if (!cond) { failures++; console.error('FAIL ' + label); } else console.log('ok   ' + label); }
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const PEPPER = 'test-pepper-maintix-purge-emulateur-0123456789';

(async () => {
  process.chdir(FUNCTIONS_DIR);
  process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8090';
  process.env.GCLOUD_PROJECT = 'demo-maintix-purge';
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  if (admin.apps.length === 0) admin.initializeApp({ projectId: 'demo-maintix-purge' });
  const db = admin.firestore();
  const C = require(path.join(FUNCTIONS_DIR, 'pin-crypto.js'));
  const { runPurge } = require(path.join(__dirname, '..', 'scripts', 'purge-public-pins.js'));
  const { runMigrationV2 } = require(path.join(__dirname, '..', 'scripts', 'migrate-pins-v2.js'));
  const { _checkPreconditions, _parseArgs } = require(path.join(__dirname, '..', 'scripts', 'migrate-pins-to-private.js'));

  const V2_U1 = await C.hashPin('1234', PEPPER), V2_U2 = await C.hashPin('2468', PEPPER);
  const SECRETS = ['1234', '2468', '9876', '5555', sha('1234'), sha('9876'), sha('5555'), V2_U1, V2_U2];
  const logs = [];
  const log = (m) => { logs.push(String(m)); };
  const origLog = console.log, origWarn = console.warn;
  console.warn = (...a) => { logs.push(a.join(' ')); };

  for (const c of ['users', 'users_private']) {
    const s = await db.collection(c).get();
    await Promise.all(s.docs.map(d => d.ref.delete()));
  }
  // u1 : ancien SHA-256 public + hash v2 CONFIRMÉ → à nettoyer
  await db.collection('users').doc('u1').set({ name: 'Un', role: 'technicien', pin: sha('1234') });
  await db.collection('users_private').doc('u1').set({ pinHash: V2_U1, pinAlgo: 'v2-scrypt', pin: sha('1234') });
  // u2 : ancien PIN EN CLAIR public, hash v2 plus récent (PIN changé) → à nettoyer
  await db.collection('users').doc('u2').set({ name: 'Deux', role: 'responsable', rank: 'responsable', pin: '9876' });
  await db.collection('users_private').doc('u2').set({ pinHash: V2_U2, pinAlgo: 'v2-scrypt' });
  // u3 : PIN public SANS fiche privée → JAMAIS retiré
  await db.collection('users').doc('u3').set({ name: 'Trois', role: 'technicien', pin: sha('9876') });
  // u4 : simple COPIE de l'ancienne empreinte, SANS hash v2 → JAMAIS retiré (nouveau hash non confirmé)
  await db.collection('users').doc('u4').set({ name: 'Quatre', role: 'technicien', pin: sha('5555') });
  await db.collection('users_private').doc('u4').set({ pin: sha('5555') });
  // u5 : déjà propre
  await db.collection('users').doc('u5').set({ name: 'Cinq', role: 'technicien' });
  await db.collection('users_private').doc('u5').set({ pinHash: V2_U1 });
  // u6 : hash v2 MAL FORMÉ → JAMAIS retiré
  await db.collection('users').doc('u6').set({ name: 'Six', role: 'technicien', pin: sha('5555') });
  await db.collection('users_private').doc('u6').set({ pinHash: 'v2$scrypt$abimé' });

  const pub = async (id) => ((await db.collection('users').doc(id).get()).data() || {}).pin;

  // 1. Simulation
  const dry = await runPurge({ db, admin, dryRun: true, log });
  ok('1.1 Simulation : seuls les comptes avec hash v2 confirmé seraient nettoyés (u1, u2)', dry.purged.sort().join(',') === 'u1,u2');
  ok('1.2 Simulation : u3 (aucune fiche), u4 (copie SHA-256 seule), u6 (v2 mal formé) conservés', dry.keptNoPrivatePin.sort().join(',') === 'u3,u4,u6');
  ok('1.3 Simulation : AUCUNE écriture', (await pub('u1')) === sha('1234') && (await pub('u2')) === '9876');

  // 2. Exécution
  const run = await runPurge({ db, admin, dryRun: false, log });
  ok('2.1 Exécution : u1 et u2 nettoyés', run.purged.sort().join(',') === 'u1,u2');
  ok('2.2 PIN retiré du document public de u1 et u2', (await pub('u1')) === undefined && (await pub('u2')) === undefined);
  ok('2.3 Hash v2 intacts (u1, u2)', ((await db.collection('users_private').doc('u1').get()).data().pinHash === V2_U1) && ((await db.collection('users_private').doc('u2').get()).data().pinHash === V2_U2));
  ok('2.4 u3 (sans fiche privée) INTACT : jamais de compte sans PIN', (await pub('u3')) === sha('9876'));
  ok('2.5 u4 (copie de l\'ancienne empreinte, sans hash v2) INTACT', (await pub('u4')) === sha('5555'));
  ok('2.6 u6 (hash v2 mal formé) INTACT', (await pub('u6')) === sha('5555'));
  ok('2.7 Autres champs conservés (nom, rôle)', ((await db.collection('users').doc('u2').get()).data().role === 'responsable'));

  // 3. Idempotence
  const again = await runPurge({ db, admin, dryRun: false, log });
  ok('3.1 Seconde exécution : rien à nettoyer, rien de cassé', again.purged.length === 0 && again.errors.length === 0);

  // 4. Enchaînement complet : migration v2 (émulateur, clé de test) puis retrait
  await db.collection('users_private').doc('u6').delete();
  await runMigrationV2({ db, admin, dryRun: false, pepper: PEPPER, log });
  const fin = await runPurge({ db, admin, dryRun: false, log });
  ok('4.1 Après migrate-pins-v2 + purge : u3, u4 et u6 nettoyés', ['u3', 'u4', 'u6'].every(id => fin.purged.includes(id)) && fin.keptNoPrivatePin.length === 0);
  const allUsers = await db.collection('users').get();
  const remaining = allUsers.docs.filter(d => d.data().pin !== undefined).map(d => d.id);
  const privs = await db.collection('users_private').get();
  ok('4.2 Plus AUCUN PIN dans users, et chaque compte a un hash v2', remaining.length === 0 && ['u1', 'u2', 'u3', 'u4', 'u6'].every(id => C.isV2((privs.docs.find(d => d.id === id) || { data: () => ({}) }).data().pinHash)));

  // 5. Journaux sans secret
  const joined = logs.join('\n');
  ok('5.1 Aucune valeur de PIN, empreinte SHA-256 ou hash v2 dans les journaux', SECRETS.every(s => joined.indexOf(s) === -1));

  // 6. Garde-fou production (même fonction que migrate-pins-to-private.js)
  const saved = process.env.FIRESTORE_EMULATOR_HOST;
  delete process.env.FIRESTORE_EMULATOR_HOST;
  const refusal = await _checkPreconditions(_parseArgs(['--execute']), { collection: () => ({ limit: () => ({ get: async () => ({}) }) }), projectId: 'maintix-c9dbd' });
  process.env.FIRESTORE_EMULATOR_HOST = saved;
  ok('6.1 Hors émulateur, --execute sans --allow-production est REFUSÉ', typeof refusal === 'string' && /allow-production/.test(refusal));

  console.warn = origWarn; console.log = origLog;
  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
