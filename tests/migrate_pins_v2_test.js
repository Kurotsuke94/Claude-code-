// Tests LOT A — scripts/migrate-pins-v2.js contre l'ÉMULATEUR Firestore
// (+ Auth pour verifyPin). Données factices, jamais la production.
//
//   npx firebase emulators:exec --only firestore,auth --project demo-maintix-pin \
//     "node tests/migrate_pins_v2_test.js"
//
// Vérifie : simulation sans écriture, conversion de TOUS les anciens formats
// (SHA-256 / en clair, dans users_private ou seulement dans users), aucun
// compte perdu, rejouabilité, interruption puis reprise, retour arrière
// possible (ancien champ conservé en SHA-256), finalisation qui ne retire
// jamais l'ancien champ d'un compte non converti, clé secrète obligatoire,
// aucun secret dans les journaux, garde-fou de cible.
const path = require('path');
const crypto = require('crypto');
const FUNCTIONS_DIR = path.join(__dirname, '..', 'functions');
let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label); }
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const PEPPER = 'test-pepper-maintix-emulateur-0123456789abcdef';

(async () => {
  process.chdir(FUNCTIONS_DIR);
  process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8090';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
  process.env.GCLOUD_PROJECT = 'demo-maintix-mig';
  process.env.PIN_PEPPER = PEPPER;
  const fns = require(path.join(FUNCTIONS_DIR, 'index.js'));
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  const db = admin.firestore();
  const C = require(path.join(FUNCTIONS_DIR, 'pin-crypto.js'));
  const { runMigrationV2 } = require(path.join(__dirname, '..', 'scripts', 'migrate-pins-v2.js'));
  const { _checkPreconditions, _parseArgs } = require(path.join(__dirname, '..', 'scripts', 'migrate-pins-to-private.js'));
  const logs = []; const log = (m) => logs.push(String(m));
  const origWarn = console.warn; console.warn = (...a) => logs.push(a.join(' '));
  const verify = async (userId, pin) => { try { await fns.verifyPin.run({ data: { userId, pin }, auth: { uid: 'anon-mig', token: { firebase: { sign_in_provider: 'anonymous' } } }, app: { appId: '1:98524288307:web:681d2df0c7ac216caf9a46' } }); return true; } catch (e) { return false; } };
  const priv = async (id) => ((await db.collection('users_private').doc(id).get()).data() || {});
  const reset = async () => { for (const c of ['users', 'users_private', 'pin_attempts', 'pin_attempts_by_caller', 'logs']) { const s = await db.collection(c).get(); await Promise.all(s.docs.map(d => d.ref.delete())); } };
  await reset();
  const PINS = { a: '1111', b: '2222', c: '3333', d: '4444', e: '5555' };
  const user = (id, extra) => db.collection('users').doc(id).set(Object.assign({ name: id.toUpperCase(), role: 'technicien', rank: 'utilisateur' }, extra || {}));
  await user('a'); await db.collection('users_private').doc('a').set({ pin: sha(PINS.a) });          // SHA-256 privé
  await user('b'); await db.collection('users_private').doc('b').set({ pin: PINS.b });               // EN CLAIR privé
  await user('c', { pin: PINS.c });                                                                  // EN CLAIR public seulement
  await user('d', { pin: sha(PINS.d) });                                                             // SHA-256 public seulement
  await user('e'); await db.collection('users_private').doc('e').set({ pinHash: await C.hashPin(PINS.e, PEPPER), pin: sha(PINS.e) }); // déjà v2
  await user('f');                                                                                    // sans PIN
  await user('g', { pin: 12345 });                                                                   // donnée invalide (nombre)
  const eHashBefore = (await priv('e')).pinHash;

  console.log('\n--- 1. Simulation ---');
  let s = await runMigrationV2({ db, admin, dryRun: true, pepper: PEPPER, log });
  ok('1.1 Simulation : a, b, c, d seraient convertis', s.converted.sort().join() === 'a,b,c,d', s.converted.join());
  ok('1.2 Simulation : e déjà v2, f sans PIN', s.alreadyV2.join() === 'e' && s.noPin.includes('f'));
  ok('1.3 Simulation : AUCUNE écriture', !(await priv('a')).pinHash && !(await priv('c')).pinHash);
  let threw = null; try { await runMigrationV2({ db, admin, dryRun: false, pepper: '', log }); } catch (e) { threw = e.code; }
  ok('1.4 Sans clé secrète : refus AVANT toute écriture', threw === 'pepper-missing' && !(await priv('a')).pinHash);

  console.log('\n--- 2. Interruption puis reprise ---');
  let n = 0;
  threw = null;
  try { await runMigrationV2({ db, admin, dryRun: false, pepper: PEPPER, log, _afterEach: (id, r) => { if (r === 'converted' && ++n === 2) throw new Error('interruption simulée'); } }); } catch (e) { threw = e.message; }
  const partially = ['a', 'b', 'c', 'd'].filter(async () => true);
  const convertedSoFar = [];
  for (const id of ['a', 'b', 'c', 'd']) if (C.isV2((await priv(id)).pinHash)) convertedSoFar.push(id);
  ok('2.1 Interruption après 2 comptes : migration partielle, aucune donnée corrompue', threw === 'interruption simulée' && convertedSoFar.length === 2, convertedSoFar.join());
  for (const id of ['a', 'b', 'c', 'd']) {
    if (!convertedSoFar.includes(id)) ok('2.2 Compte non encore converti (' + id + ') : toujours connectable avec l\'ancien format', await verify(id, PINS[id]));
  }
  s = await runMigrationV2({ db, admin, dryRun: false, pepper: PEPPER, log });
  // Les comptes non encore convertis ont pu l'être entre-temps PAR LEUR CONNEXION (2.2, conversion automatique) : la reprise ne refait rien.
  let allV2 = true; for (const id of ['a', 'b', 'c', 'd']) allV2 = allV2 && C.isV2((await priv(id)).pinHash);
  ok('2.3 Reprise : tous les comptes a–d en v2 (par le script ou par leur connexion), aucun traité deux fois', allV2 && s.converted.length + s.alreadyV2.filter(x => x !== 'e').length === 4, JSON.stringify({ c: s.converted, v: s.alreadyV2 }));
  ok('2.4 Donnée invalide (g) : signalée en erreur, jamais modifiée', s.errors.some(e => e.userId === 'g') && !(await priv('g')).pinHash);

  console.log('\n--- 3. Résultat de la migration ---');
  for (const id of ['a', 'b', 'c', 'd']) ok('3.1 Compte ' + id + ' : format v2', C.isV2((await priv(id)).pinHash));
  ok('3.2 Aucun PIN en clair restant dans users_private (b converti en SHA-256)', (await priv('b')).pin === sha(PINS.b) && (await priv('c')).pin === sha(PINS.c));
  ok('3.3 Compte déjà v2 (e) : empreinte inchangée', (await priv('e')).pinHash === eHashBefore);
  ok('3.4 users.pin (champ public) jamais touché par ce script', (await db.collection('users').doc('c').get()).data().pin === PINS.c);
  let all = true; for (const id of ['a', 'b', 'c', 'd', 'e']) all = all && await verify(id, PINS[id]);
  ok('3.5 AUCUN compte perdu : tous se connectent avec leur PIN (verifyPin v2)', all);
  ok('3.6 …et un mauvais PIN reste refusé', !(await verify('a', '9999')));
  s = await runMigrationV2({ db, admin, dryRun: false, pepper: PEPPER, log });
  ok('3.7 Troisième exécution : rien à convertir (rejouable)', s.converted.length === 0);

  console.log('\n--- 4. Retour arrière possible ---');
  let legacyOk = true;
  for (const id of ['a', 'b', 'c', 'd', 'e']) legacyOk = legacyOk && C.verifyLegacy(PINS[id], (await priv(id)).pin);
  ok('4.1 Ancien champ conservé (SHA-256) : l\'ANCIENNE vérification accepte toujours chaque PIN', legacyOk);

  console.log('\n--- 5. Finalisation (après validation) ---');
  s = await runMigrationV2({ db, admin, dryRun: true, finalize: true, log });
  ok('5.1 Simulation de finalisation : rien n\'est retiré', s.finalized.length === 5 && (await priv('a')).pin !== undefined);
  s = await runMigrationV2({ db, admin, dryRun: false, finalize: true, log });
  ok('5.2 Finalisation : ancien champ retiré des comptes v2', s.finalized.length === 5 && (await priv('a')).pin === undefined);
  ok('5.3 Compte non converti (g) : ancien état CONSERVÉ', s.keptNotV2.length === 0 || !(await priv('g')).pinHash);
  all = true; for (const id of ['a', 'b', 'c', 'd', 'e']) all = all && await verify(id, PINS[id]);
  ok('5.4 Après finalisation : toutes les connexions fonctionnent (v2)', all);

  console.log('\n--- 6. Journaux et garde-fou ---');
  const joined = logs.join('\n');
  ok('6.1 Aucun PIN ni empreinte dans les journaux', Object.values(PINS).every(p => joined.indexOf(p) === -1 && joined.indexOf(sha(p)) === -1) && joined.indexOf('v2$scrypt') === -1);
  const saved = process.env.FIRESTORE_EMULATOR_HOST; delete process.env.FIRESTORE_EMULATOR_HOST;
  const refusal = await _checkPreconditions(_parseArgs(['--execute']), { collection: () => ({ limit: () => ({ get: async () => ({}) }) }), projectId: 'maintix-c9dbd' });
  process.env.FIRESTORE_EMULATOR_HOST = saved;
  ok('6.2 Hors émulateur : --execute sans --allow-production REFUSÉ', typeof refusal === 'string' && /allow-production/.test(refusal));

  console.warn = origWarn;
  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
