// Correctif B1 (audit final PR #1) — configuration Firebase locale.
// Vérifie, SANS réseau ni émulateur :
//   1. firebase.json et firebase.local.json chargent firestore.rules (jamais
//      le brouillon obsolète firestore.rules.draft-claims-migration) ;
//   2. chaque cible déployable de firebase.local.json (hosting, firestore,
//      storage, functions) porte un predeploy qui REFUSE tout projet autre
//      que demo-* — exécuté ici exactement comme le fait la CLI Firebase
//      (commande shell, variable GCLOUD_PROJECT) ;
//   3. le brouillon s'annonce « NE JAMAIS DÉPLOYER » et ne contient plus
//      aucune instruction de déploiement ;
//   4. aucun test ni script ne charge plus le brouillon comme règles.
// Exécution : node tests/firebase_local_config_test.js
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
let failures = 0, oks = 0;
function ok(label, cond) { if (!cond) { failures++; console.error('FAIL ' + label); } else { oks++; console.log('ok   ' + label); } }
const readJson = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
const DRAFT = 'firestore.rules.draft-claims-migration';

const prod = readJson('firebase.json');
const local = readJson('firebase.local.json');

console.log('\n--- 1. Fichier de règles chargé ---');
ok('1.1 firebase.json → firestore.rules', prod.firestore && prod.firestore.rules === 'firestore.rules');
ok('1.2 firebase.local.json → firestore.rules', local.firestore && local.firestore.rules === 'firestore.rules');
ok('1.3 Aucune des deux configurations ne cite le brouillon',
  !JSON.stringify(prod).includes(DRAFT) && !JSON.stringify(local).includes(DRAFT));
ok('1.4 Mêmes index que la configuration principale', local.firestore.indexes === prod.firestore.indexes);
ok('1.5 Mêmes ports d\'émulateurs que la configuration principale', JSON.stringify(local.emulators) === JSON.stringify(prod.emulators));

console.log('\n--- 2. Garde-fou de déploiement (predeploy) de firebase.local.json ---');
const targets = {
  hosting: local.hosting,
  firestore: local.firestore,
  storage: local.storage,
  functions: Array.isArray(local.functions) ? local.functions[0] : local.functions,
};
const GUARD = 'node scripts/local-config-deploy-guard.js';
// Exécution directe du script (shell, cwd = dossier du projet,
// GCLOUD_PROJECT = projet visé), comme le fait la CLI.
function runDirect(project) {
  const env = Object.assign({}, process.env, { GCLOUD_PROJECT: project });
  return spawnSync(GUARD, { cwd: ROOT, env, shell: true, encoding: 'utf8' });
}
for (const [name, cfg] of Object.entries(targets)) {
  const hooks = cfg && cfg.predeploy;
  ok('2.' + name + '.a predeploy = garde-fou', Array.isArray(hooks) && hooks.length === 1 && hooks[0] === GUARD);
  // La CLI passe la commande à cross-env-shell : un « = » y serait lu comme
  // une affectation de variable et la commande ne s'exécuterait pas (code 0).
  ok('2.' + name + '.b commande sans « = » (piège cross-env-shell)', Array.isArray(hooks) && !hooks.some(h => h.includes('=')));
}
const G = require(path.join(ROOT, 'scripts', 'local-config-deploy-guard.js'));
ok('2.c check(maintix-c9dbd) refusé', G.check('maintix-c9dbd').ok === false);
ok('2.d check(projet quelconque) refusé', G.check('un-autre-projet').ok === false);
ok('2.e check(vide / absent) refusé', G.check('').ok === false && G.check(undefined).ok === false);
ok('2.f check(demo-maintix-local) accepté', G.check('demo-maintix-local').ok === true);
ok('2.g check(« xdemo-… », préfixe non initial) refusé', G.check('xdemo-test').ok === false);
const direct = runDirect('maintix-c9dbd');
ok('2.h script : maintix-c9dbd → code non nul (' + direct.status + ')', direct.status !== 0 && direct.status !== null);
ok('2.i script : message explicite', /configuration LOCALE/.test(direct.stderr || ''));
ok('2.j script : demo-* → code 0', runDirect('demo-maintix-local').status === 0);

// Preuve de bout en bout avec le VRAI moteur de hooks de la CLI Firebase
// (firebase-tools lib/deploy/lifecycleHooks.js, devDependency du projet) :
// hors ligne, aucun déploiement — seule l'étape predeploy est exécutée.
let ft = null;
try {
  ft = {
    Config: require(require.resolve('firebase-tools/lib/config.js', { paths: [ROOT] })).Config,
    lifecycleHooks: require(require.resolve('firebase-tools/lib/deploy/lifecycleHooks.js', { paths: [ROOT] })).lifecycleHooks,
  };
} catch (e) { ft = null; }

(async () => {
  if (!ft) {
    console.log('INFO 2.k–2.l non exécutés : firebase-tools absent (npm ci à la racine pour la preuve CLI).');
  } else {
    const cfg = ft.Config.load({ cwd: ROOT, configPath: 'firebase.local.json' });
    ok('2.k CLI : firebase.local.json → règles ' + cfg.get('firestore.rules'), cfg.get('firestore.rules') === 'firestore.rules');
    for (const t of Object.keys(targets)) {
      for (const [project, expectBlocked] of [['maintix-c9dbd', true], ['demo-maintix-local', false]]) {
        const opts = { config: cfg, project, projectId: project, projectRoot: cfg.projectDir, only: t, cwd: cfg.projectDir, rc: { projects: {} } };
        let blocked = false;
        try { await ft.lifecycleHooks(t, 'predeploy')({}, opts); } catch (e) { blocked = /predeploy error/.test(String(e.message)); }
        ok('2.l CLI ' + t + ' → ' + project + ' : ' + (expectBlocked ? 'déploiement BLOQUÉ' : 'predeploy accepté'), blocked === expectBlocked);
      }
    }
  }
  ok('2.z firebase.json (Production) : aucun garde-fou ajouté sur firestore/functions/storage',
    !prod.firestore.predeploy && !prod.storage.predeploy && !(prod.functions[0] || {}).predeploy);
  finish();
})();

function finish() {

console.log('\n--- 3. Brouillon obsolète ---');
const draft = fs.readFileSync(path.join(ROOT, DRAFT), 'utf8');
ok('3.1 En-tête « BROUILLON OBSOLÈTE — NE JAMAIS DÉPLOYER »', draft.split('\n').slice(0, 6).join('\n').includes('BROUILLON OBSOLÈTE — NE JAMAIS DÉPLOYER'));
ok('3.2 Plus de titre « RÈGLES FIRESTORE PRODUCTION »', !draft.includes('RÈGLES FIRESTORE PRODUCTION'));
ok('3.3 Aucune commande « firebase deploy »', !/firebase\s+deploy/i.test(draft));
ok('3.4 Aucune ligne « Commande de déploiement »', !/Commande de déploiement/i.test(draft));

console.log('\n--- 4. Aucun test ni script ne charge le brouillon ---');
const offenders = [];
for (const dir of ['tests', 'scripts']) {
  for (const f of fs.readdirSync(path.join(ROOT, dir))) {
    if (!f.endsWith('.js') || f === path.basename(__filename)) continue;
    const src = fs.readFileSync(path.join(ROOT, dir, f), 'utf8');
    // Chargement effectif : chemin construit vers le brouillon (path.join / readFileSync).
    if (/['"]firestore\.rules\.draft-claims-migration['"]/.test(src)) offenders.push(dir + '/' + f);
  }
}
ok('4.1 Aucun chargement du brouillon (' + (offenders.join(', ') || 'aucun') + ')', offenders.length === 0);

console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
process.exit(failures ? 1 : 0);
}
