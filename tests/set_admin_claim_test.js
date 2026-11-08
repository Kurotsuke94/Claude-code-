// Tests — scripts/set-admin-claim.js (désignation des Administrateurs, B1)
// sur l'ÉMULATEUR Auth (projet demo-*), jamais la production.
//
//   npx firebase emulators:exec --only auth --project demo-maintix-admin \
//     "node tests/set_admin_claim_test.js"
'use strict';
const path = require('path');
const FUNCTIONS_DIR = path.join(__dirname, '..', 'functions');
let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label); }
const S = require(path.join(__dirname, '..', 'scripts', 'set-admin-claim.js'));

(async () => {
  console.log('\n--- 1. Arguments et garde-fous (sans réseau) ---');
  let threw = null; try { S.parseArgs([]); } catch (e) { threw = e.message; }
  ok('1.1 Aucun compte désigné : refus (jamais d\'attribution implicite)', /explicitement/.test(threw || ''));
  threw = null; try { S.parseArgs(['--email', 'a@b.c', '--uid', 'x']); } catch (e) { threw = e.message; }
  ok('1.2 --email ET --uid : refus', /OU/.test(threw || ''));
  ok('1.3 Simulation par défaut', S.parseArgs(['--email', 'a@b.c']).execute === false);
  ok('1.4 Hors émulateur, projet autre que maintix-c9dbd : refusé (même en simulation)', /refusé/.test(S.checkEnvironment(S.parseArgs(['--email', 'a@b.c', '--project', 'autre-projet']), {}) || ''));
  ok('1.5 Hors émulateur, --execute sans --allow-production : refusé', /allow-production/.test(S.checkEnvironment(S.parseArgs(['--email', 'a@b.c', '--project', 'maintix-c9dbd', '--execute']), {}) || ''));
  ok('1.6 Hors émulateur, simulation sur maintix-c9dbd : acceptée (lecture seule)', S.checkEnvironment(S.parseArgs(['--email', 'a@b.c', '--project', 'maintix-c9dbd']), {}) === null);
  ok('1.7 Adresses masquées', S.maskEmail('keyzeur94460@hotmail.fr') === 'k***@hotmail.fr');

  process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
  process.env.GCLOUD_PROJECT = 'demo-maintix-admin';
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  admin.initializeApp({ projectId: 'demo-maintix-admin' });
  const auth = admin.auth();
  for (const uid of ['sa-1', 'sa-2', 'sa-anon']) await auth.deleteUser(uid).catch(() => {});
  await auth.createUser({ uid: 'sa-1', email: 'futur-admin@exemple.fr', password: 'mot-de-passe-test' });
  await auth.setCustomUserClaims('sa-1', { autreClaim: 'conservé' });
  await auth.createUser({ uid: 'sa-2', email: 'ordinaire@exemple.fr', password: 'mot-de-passe-test' });
  await auth.createUser({ uid: 'sa-anon' }); // aucun fournisseur (ni e-mail ni mot de passe)
  const logs = []; const log = (m) => logs.push(String(m));
  const claims = async (uid) => ((await auth.getUser(uid)).customClaims || {});

  console.log('\n--- 2. Attribution ---');
  let r = await S.runSetAdminClaim({ auth, email: 'futur-admin@exemple.fr', dryRun: true, log });
  ok('2.1 Simulation : « accorderait », AUCUN changement', r.outcome === 'would-grant' && (await claims('sa-1')).mxAdmin === undefined);
  r = await S.runSetAdminClaim({ auth, email: 'futur-admin@exemple.fr', dryRun: false, log });
  const c1 = await claims('sa-1');
  ok('2.2 Exécution : mxAdmin accordé, autres claims CONSERVÉS', r.outcome === 'granted' && c1.mxAdmin === true && c1.autreClaim === 'conservé', JSON.stringify(c1));
  r = await S.runSetAdminClaim({ auth, email: 'futur-admin@exemple.fr', dryRun: false, log });
  ok('2.3 Seconde exécution : « déjà Administrateur » (idempotent)', r.outcome === 'already-admin');
  ok('2.4 Seul le compte désigné a reçu le droit (aucune attribution automatique)', (await claims('sa-2')).mxAdmin === undefined);
  r = await S.runSetAdminClaim({ auth, uid: 'sa-anon', dryRun: false, log });
  ok('2.5 Compte sans connexion e-mail/mot de passe : REFUSÉ', r.outcome === 'refused-provider' && (await claims('sa-anon')).mxAdmin === undefined);
  r = await S.runSetAdminClaim({ auth, email: 'inexistant@exemple.fr', dryRun: false, log });
  ok('2.6 Compte introuvable : signalé, rien écrit', r.outcome === 'not-found');

  console.log('\n--- 3. Liste et retrait ---');
  const listed = []; const n = await S.listAdmins(auth, (m) => listed.push(m));
  ok('3.1 --list : 1 Administrateur, adresse masquée', n === 1 && listed.some(l => /f\*\*\*@exemple\.fr/.test(l)) && !listed.some(l => /futur-admin@/.test(l)));
  const before = (await auth.getUser('sa-1')).tokensValidAfterTime;
  await new Promise(res => setTimeout(res, 1100));
  r = await S.runSetAdminClaim({ auth, uid: 'sa-1', revoke: true, dryRun: true, log });
  ok('3.2 Retrait en simulation : rien changé', r.outcome === 'would-revoke' && (await claims('sa-1')).mxAdmin === true);
  r = await S.runSetAdminClaim({ auth, uid: 'sa-1', revoke: true, dryRun: false, log });
  const c2 = await claims('sa-1');
  ok('3.3 Retrait : mxAdmin supprimé, autres claims conservés', r.outcome === 'revoked' && c2.mxAdmin === undefined && c2.autreClaim === 'conservé', JSON.stringify(c2));
  ok('3.4 Retrait : sessions du compte révoquées', (await auth.getUser('sa-1')).tokensValidAfterTime !== before);
  r = await S.runSetAdminClaim({ auth, uid: 'sa-2', revoke: true, dryRun: false, log });
  ok('3.5 Retrait sur un compte non Administrateur : « rien à retirer »', r.outcome === 'not-admin');

  console.log('\n--- 4. Journaux ---');
  ok('4.1 Aucune adresse complète ni uid complet dans les journaux', !logs.some(l => /futur-admin@|ordinaire@|sa-anon\b/.test(l)), logs.find(l => /futur-admin@|ordinaire@/.test(l)));

  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
