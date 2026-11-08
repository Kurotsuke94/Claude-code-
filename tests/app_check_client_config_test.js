// Tests LOT A.1 — initialisation App Check côté navigateur (assets/js/firebase-config.js)
// et chargement du SDK (index.html). Exécute le VRAI fichier firebase-config.js
// dans un bac à sable Node (vm) avec un SDK Firebase simulé qui enregistre les
// appels : aucune connexion réseau, aucun projet Firebase.
//
//   node tests/app_check_client_config_test.js
//
// Vérifie : production (domaine réel ou personnalisé) → reCAPTCHA Enterprise
// avec la clé publique, JAMAIS de jeton de débogage (même injecté) ; clé absente
// → App Check inactif et signalé ; développement local → jeton de débogage, pas
// de reCAPTCHA ; activation AVANT Firestore/Auth ; SDK absent (harnais de test)
// → aucune régression de l'initialisation ; index.html charge le SDK une fois,
// dans le bon ordre, en 10.12.0.
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ROOT = path.join(__dirname, '..');
const CFG = fs.readFileSync(path.join(ROOT, 'assets/js/firebase-config.js'), 'utf8');
let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label); }

const KEY_LINE = "const MX_APPCHECK_SITE_KEY = '';";
function run({ hostname, siteKey, withAppCheck = true, presetDebug, storedDebug }) {
  const calls = [];
  const firebase = {
    initializeApp() { calls.push('initializeApp'); },
    firestore() { calls.push('firestore'); return { useEmulator() { calls.push('firestore.useEmulator'); } }; },
    auth() { calls.push('auth'); return { useEmulator() {}, onAuthStateChanged() {}, signInAnonymously() { return Promise.resolve(); } }; },
    app() { return { functions() { return { useEmulator() {} }; } }; },
  };
  if (withAppCheck) {
    const ac = function () { calls.push('appCheck'); return { activate(p, auto) { calls.push({ activate: p.kind, key: p.key, auto, provider: p }); } }; };
    ac.CustomProvider = function (o) { this.kind = 'custom'; this.options = o; };
    ac.ReCaptchaEnterpriseProvider = function (k) { this.kind = 'recaptcha-enterprise'; this.key = k; calls.push('recaptcha-provider-created'); };
    firebase.appCheck = ac;
  }
  const store = {};
  if (storedDebug) store.mx_appcheck_debug_token = storedDebug;
  const logs = [];
  const g = {
    firebase, location: { hostname },
    localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); } },
    console: { log() {}, warn: (...a) => logs.push('warn ' + a.join(' ')), error: (...a) => logs.push('error ' + a.join(' ')), group() {}, groupEnd() {} },
  };
  g.window = g; g.self = g;
  if (presetDebug !== undefined) g.FIREBASE_APPCHECK_DEBUG_TOKEN = presetDebug;
  let src = CFG;
  if (siteKey !== undefined) {
    if (src.split(KEY_LINE).length !== 2) throw new Error('ligne de clé introuvable dans firebase-config.js');
    src = src.replace(KEY_LINE, 'const MX_APPCHECK_SITE_KEY = ' + JSON.stringify(siteKey) + ';');
  }
  vm.createContext(g);
  vm.runInContext(src, g, { filename: 'firebase-config.js' });
  const act = calls.find(c => c && c.activate);
  return { g, calls, logs, act, state: g.MX && g.MX.AppCheck, debug: g.FIREBASE_APPCHECK_DEBUG_TOKEN };
}
const idx = (calls, name) => calls.findIndex(c => (typeof c === 'string' ? c === name : !!c.activate && name === 'activate'));

console.log('\n--- 1. Production ---');
let r = run({ hostname: 'maintix-c9dbd.web.app' });
ok('1.1 Clé du site NON renseignée : App Check inactif, signalé clairement (jamais un repli silencieux)', r.state.mode === 'non-configure' && r.state.activated === false && !r.act && r.logs.some(l => /error/.test(l) && /APP_CHECK\.md/.test(l)), JSON.stringify(r.state));
ok('1.2 …et aucun jeton de débogage', r.debug === undefined);
r = run({ hostname: 'maintix-c9dbd.web.app', siteKey: 'cle-publique-du-site-test' });
ok('1.3 Clé renseignée : fournisseur reCAPTCHA Enterprise avec CETTE clé, renouvellement automatique', r.act && r.act.activate === 'recaptcha-enterprise' && r.act.key === 'cle-publique-du-site-test' && r.act.auto === true && r.state.mode === 'recaptcha-enterprise' && r.state.activated === true, JSON.stringify(r.state));
ok('1.4 Aucun jeton de débogage en production', r.debug === undefined);
ok('1.5 App Check activé IMMÉDIATEMENT après initializeApp, AVANT Firestore et Auth', idx(r.calls, 'initializeApp') === 0 && idx(r.calls, 'activate') < idx(r.calls, 'firestore') && idx(r.calls, 'activate') < idx(r.calls, 'auth'), JSON.stringify(r.calls.map(c => typeof c === 'string' ? c : 'activate')));
r = run({ hostname: 'maintix-c9dbd.firebaseapp.com', siteKey: 'cle-publique-du-site-test', presetDebug: 'jeton-injecte', storedDebug: 'jeton-dans-le-stockage' });
ok('1.6 Jeton de débogage INJECTÉ (global ou stockage local) sur un domaine de production : supprimé, jamais utilisé', r.debug === undefined && r.act.activate === 'recaptcha-enterprise' && r.logs.some(l => /débogage ignoré/.test(l)));
r = run({ hostname: 'maintix.exemple.fr', siteKey: 'cle-publique-du-site-test' });
ok('1.7 Domaine personnalisé : production (reCAPTCHA Enterprise)', r.act && r.act.activate === 'recaptcha-enterprise' && r.debug === undefined);
r = run({ hostname: 'localhost.attaquant.example', siteKey: 'cle-publique-du-site-test', storedDebug: 'x' });
ok('1.8 Domaine qui IMITE localhost : traité comme production (pas de mode débogage)', r.act && r.act.activate === 'recaptcha-enterprise' && r.debug === undefined);
ok('1.9 Pas d\'émulateurs en production', !r.calls.includes('firestore.useEmulator'));

console.log('\n--- 2. Développement local ---');
r = run({ hostname: 'localhost', siteKey: 'cle-publique-du-site-test', storedDebug: 'jeton-debogage-enregistre' });
ok('2.1 localhost : jeton de débogage = valeur enregistrée (stockage local)', r.debug === 'jeton-debogage-enregistre' && r.state.mode === 'debogage-local' && r.state.activated === true);
ok('2.2 …fournisseur neutre, AUCUN script reCAPTCHA en local (même si la clé est renseignée)', r.act.activate === 'custom' && !r.calls.includes('recaptcha-provider-created'));
const localToken = r.act.provider.options.getToken().then(() => 'jeton délivré', (e) => 'refus : ' + (e && e.message));
r = run({ hostname: '127.0.0.1' });
ok('2.3 127.0.0.1 sans jeton enregistré : le SDK en génère un (à enregistrer dans la console)', r.debug === true && r.act.activate === 'custom');
ok('2.4 Mode local : émulateurs connectés comme avant', r.calls.includes('firestore.useEmulator'));

console.log('\n--- 3. Aucune régression de l\'initialisation ---');
r = run({ hostname: '127.0.0.1', withAppCheck: false });
ok('3.1 SDK App Check absent (harnais de test) : signalé, sans exception', r.state.mode === 'sdk-absent' && r.state.activated === false);
ok('3.2 …Firestore, Auth, Functions et l\'état de l\'application sont initialisés comme avant', r.calls.includes('firestore') && r.calls.includes('auth') && !!r.g.MX.Functions && !!r.g.MX.state && Array.isArray(r.g.MX.state.users));

console.log('\n--- 4. index.html ---');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const sdk = [...html.matchAll(/<script src="https:\/\/www\.gstatic\.com\/firebasejs\/([0-9.]+)\/(firebase-[a-z-]+)\.js"><\/script>/g)].map(m => ({ v: m[1], name: m[2], at: m.index }));
const names = sdk.map(s => s.name);
ok('4.1 SDK App Check compat chargé UNE fois, en 10.12.0', names.filter(n => n === 'firebase-app-check-compat').length === 1 && sdk.find(s => s.name === 'firebase-app-check-compat').v === '10.12.0');
ok('4.2 Tous les SDK Firebase en 10.12.0, aucun chargé deux fois', sdk.every(s => s.v === '10.12.0') && new Set(names).size === names.length, names.join());
ok('4.3 Ordre : app → app-check → autres SDK', names[0] === 'firebase-app-compat' && names[1] === 'firebase-app-check-compat', names.join());
const cfgAt = html.indexOf('/assets/js/firebase-config.js');
ok('4.4 firebase-config.js chargé APRÈS tous les SDK', cfgAt > Math.max(...sdk.map(s => s.at)));

console.log('\n--- 5. Aucun secret dans le code client ---');
ok('5.1 Clé du site : seule une clé PUBLIQUE est prévue côté client (aucun secret reCAPTCHA / clé API privée)', !/secret/i.test((CFG.match(/MX_APPCHECK_SITE_KEY = [^;]*;/) || [''])[0]) && !/BEGIN (RSA )?PRIVATE KEY|private_key|recaptcha.*secret/i.test(CFG));

(async () => {
  const v = await localToken;
  ok('3.3 Le fournisseur local ne délivre jamais de jeton par lui-même (seul le jeton de débogage sert en local)', /^refus : /.test(v), v);
  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})();
