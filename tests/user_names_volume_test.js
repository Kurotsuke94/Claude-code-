// Test — correction du nom d'une personne au très gros historique (point M4).
// La vraie fonction correctUserName, dans un processus à part dont on mesure la
// mémoire. Émulateur Firestore, données FICTIVES.
//
//   npx firebase emulators:exec --only firestore --project demo-maintix-volume \
//     "node tests/user_names_volume_test.js"
//
// N=12000 : missions et interventions terminées (moitié-moitié) au nom de la personne.
// LIMITE : la mémoire d'un vrai serveur diffère un peu de celle mesurée ici.
'use strict';
const path = require('path');
const { spawnSync } = require('child_process');
const FUNCTIONS_DIR = path.resolve(process.env.FUNCTIONS_DIR || path.join(__dirname, '..', 'functions'));
const PROJECT = process.env.TEST_PROJECT || 'demo-maintix-volume', N = parseInt(process.env.N || '12000');
Object.assign(process.env, { FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8090', GCLOUD_PROJECT: PROJECT });
delete process.env.FIREBASE_CONFIG;
const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
const OLD = 'Jean Ancien', NEW = 'Jean Nouveau';

async function child() {
  const fns = require(path.join(FUNCTIONS_DIR, 'index.js')); // comme en Production : TOUTES les fonctions chargées
  const { _internals: I } = require(path.join(FUNCTIONS_DIR, 'user-names.js')); I.timing.lateMs = 0;
  const mb = () => Math.round(process.memoryUsage().rss / 1048576), start = mb(), t0 = Date.now(); let peak = start;
  const iv = setInterval(() => { peak = Math.max(peak, mb()); }, 20);
  const auth = { uid: 'admin-uid', token: { firebase: { sign_in_provider: 'password' }, email: 'chef@maintix.local', mxAdmin: true } };
  const r = await fns.correctUserName.run({ data: { userId: 'jean', expectedName: OLD, name: NEW, reason: 'essai de volume' }, auth }).catch(e => ({ erreur: e.message }));
  clearInterval(iv); peak = Math.max(peak, mb());
  process.stdout.write('\nRESULTAT ' + JSON.stringify({ ok: r.ok === true, erreur: r.erreur, start, peak, ms: Date.now() - t0 }) + '\n'); process.exit(0);
}
async function main() {
  let failures = 0, oks = 0;
  const ok = (l, c, x) => { if (c) { oks++; console.log('ok   ' + l); } else { failures++; console.error('FAIL ' + l + ' — ' + JSON.stringify(x)); } };
  admin.initializeApp({ projectId: PROJECT }); const db = admin.firestore();
  const run = () => { const p = spawnSync(process.execPath, [__filename], { env: Object.assign({}, process.env, { VOLUME_CHILD: '1' }), encoding: 'utf8', timeout: 90000, maxBuffer: 1e8 }); const m = /RESULTAT (.*)/.exec(p.stdout || ''); return m ? JSON.parse(m[1]) : { ok: false, erreur: (p.stderr || '').slice(-400) }; };
  const user = () => db.doc('users/jean').set({ name: OLD, role: 'technicien' });
  await user(); const small = run();
  ok('1. Sans historique : nom corrigé', small.ok && (await db.doc('users/jean').get()).data().name === NEW, small);
  await user(); await db.recursiveDelete(db.collection('server_locks'));
  const text = 'Contrôle périodique terminé, rien à signaler. '.repeat(16); // environ 750 octets
  const w = db.bulkWriter(); w.onWriteError(e => e.failedAttempts < 5);
  for (let i = 0; i < N; i++) {
    const mission = i % 2 === 0;
    w.set(db.doc((mission ? 'missions/m' : 'interventions/i') + i), Object.assign({ title: 'Ancienne ' + i, description: text, assignedTo: OLD, createdBy: 'Sophie', history: [{ by: OLD, at: i, action: 'terminé' }] }, mission ? { done: true } : { status: 'terminee' }));
  }
  await w.close();
  const big = run();
  ok('2. ' + N + ' anciens éléments : nom corrigé, historique laissé à l\'ancien nom', big.ok && (await db.doc('users/jean').get()).data().name === NEW && (await db.collection('missions').where('assignedTo', '==', OLD).count().get()).data().count === N / 2, big);
  console.log('     Mémoire : ' + small.peak + ' Mo sans historique, ' + big.peak + ' Mo avec (limite par défaut des fonctions : 256). Durée : ' + big.ms + ' ms.');
  ok('3. L\'historique ne fait pas approcher la limite de mémoire (moins de 90 Mo en plus)', big.peak - small.peak < 90, { enPlus: big.peak - small.peak });
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
}
(process.env.VOLUME_CHILD ? child() : main()).catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
