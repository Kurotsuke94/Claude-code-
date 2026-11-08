// Tests du contrôle avant déploiement Lot A / A.1 (scripts/preflight-lot-a.js).
// Travaille sur des COPIES temporaires (dossier système temporaire) : le dépôt
// n'est jamais modifié. Aucun réseau.
//
//   node tests/preflight_lot_a_test.js
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { preflight } = require('../scripts/preflight-lot-a.js');
const ROOT = path.join(__dirname, '..');
let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label); }

const FILES = ['assets/js/firebase-config.js', 'functions/.env.maintix-c9dbd', 'index.html', 'functions/pin-auth.js'];
function sandbox({ key, enforce, extra } = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mx-preflight-'));
  for (const f of FILES) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.copyFileSync(path.join(ROOT, f), path.join(d, f)); }
  if (key !== undefined) {
    const p = path.join(d, 'assets/js/firebase-config.js');
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/const MX_APPCHECK_SITE_KEY = '[^']*';/, "const MX_APPCHECK_SITE_KEY = '" + key + "';"));
  }
  if (enforce !== undefined) {
    const p = path.join(d, 'functions/.env.maintix-c9dbd');
    fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/^APP_CHECK_ENFORCE=.*$/m, 'APP_CHECK_ENFORCE=' + enforce));
  }
  for (const f of (extra || [])) fs.writeFileSync(path.join(d, f), 'x');
  return d;
}
const KEY = '6LcExempleCleSitePublique-0123456789ab';
const has = (r, re) => r.problems.some(p => re.test(p));

console.log('\n--- État actuel du dépôt ---');
let r = preflight(ROOT, '1');
ok('1. Dépôt actuel : prêt pour la phase 1 (App Check non imposé, clé encore vide)', r.problems.length === 0, r.problems.join(' | '));
r = preflight(ROOT, '3');
ok('2. Dépôt actuel : PAS prêt pour la phase 3 (clé vide)', r.problems.length > 0);

console.log('\n--- Combinaisons ---');
r = preflight(sandbox({ key: '', enforce: 'true' }), '1');
ok('3. Imposition avec clé VIDE : refusée (toute connexion PIN serait bloquée)', has(r, /clé reCAPTCHA VIDE/));
r = preflight(sandbox({ key: KEY, enforce: 'false' }), '2');
ok('4. Phase 2 : clé renseignée + non imposé → prêt', r.problems.length === 0, r.problems.join(' | '));
r = preflight(sandbox({ key: '', enforce: 'false' }), '2');
ok('5. Phase 2 sans clé → non prêt', has(r, /Phase 2 : renseigner/));
r = preflight(sandbox({ key: KEY, enforce: 'true' }), '3');
ok('6. Phase 3 : clé + imposé → prêt', r.problems.length === 0, r.problems.join(' | '));
r = preflight(sandbox({ key: KEY, enforce: 'true' }), '2');
ok('7. Phase 2 avec imposition déjà active → non prêt (mesurer d\'abord)', has(r, /Phase 2 : APP_CHECK_ENFORCE/));
r = preflight(sandbox({ enforce: 'oui' }), '1');
ok('8. Valeur APP_CHECK_ENFORCE invalide → non prêt', has(r, /exactement true ou false/));
r = preflight(sandbox({ key: 'pas une clé : secret!' }), '2');
ok('9. Clé au format inattendu (possible clé secrète) → non prêt', has(r, /format inattendu/));
r = preflight(sandbox({ extra: ['functions/.secret.local', 'functions/.env.local'] }), '1');
ok('10. Fichiers de test (.secret.local, .env.local) présents → non prêt', has(r, /\.secret\.local/) && has(r, /\.env\.local/));

console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
process.exit(failures ? 1 : 0);
