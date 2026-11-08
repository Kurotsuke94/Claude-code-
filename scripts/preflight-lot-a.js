#!/usr/bin/env node
// ── MAINTIX — CONTRÔLE AVANT DÉPLOIEMENT DU LOT A / A.1 (LECTURE SEULE) ──
// N'écrit rien, ne contacte aucun service : lit les fichiers du dépôt et
// vérifie la cohérence App Check / clé reCAPTCHA / paramètres des fonctions
// pour la phase visée (APP_CHECK.md § 6).
//
//   node scripts/preflight-lot-a.js --phase=1   (Lot A, App Check non imposé)
//   node scripts/preflight-lot-a.js --phase=2   (clé reCAPTCHA renseignée, non imposé)
//   node scripts/preflight-lot-a.js --phase=3   (imposition sur les fonctions)
//   [--root=<dossier du dépôt>]  (par défaut : dossier parent de scripts/)
//
// Code de sortie 0 : prêt pour la phase ; 1 : au moins un blocage.
'use strict';
const fs = require('fs');
const path = require('path');

function parseArgs(argv) {
  const o = {};
  for (const a of argv) { const m = /^--([a-z]+)=(.*)$/.exec(a); if (m) o[m[1]] = m[2]; }
  return o;
}
function readOrNull(p) { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; } }

function preflight(root, phase) {
  const problems = [], infos = [];
  const cfg = readOrNull(path.join(root, 'assets/js/firebase-config.js'));
  const env = readOrNull(path.join(root, 'functions/.env.maintix-c9dbd'));
  const html = readOrNull(path.join(root, 'index.html'));
  const pinAuth = readOrNull(path.join(root, 'functions/pin-auth.js'));
  if (!cfg || !env || !html || !pinAuth) {
    problems.push('Fichier manquant : ' + [!cfg && 'assets/js/firebase-config.js', !env && 'functions/.env.maintix-c9dbd', !html && 'index.html', !pinAuth && 'functions/pin-auth.js'].filter(Boolean).join(', '));
    return { problems, infos };
  }
  const keyM = /const MX_APPCHECK_SITE_KEY = '([^']*)';/.exec(cfg);
  const siteKey = keyM ? keyM[1].trim() : null;
  const envM = env.match(/^APP_CHECK_ENFORCE=(.*)$/m);
  const enforceRaw = envM ? envM[1].trim() : null;
  if (siteKey === null) problems.push('Ligne MX_APPCHECK_SITE_KEY introuvable dans firebase-config.js.');
  if (enforceRaw !== 'true' && enforceRaw !== 'false') problems.push('functions/.env.maintix-c9dbd : APP_CHECK_ENFORCE doit valoir exactement true ou false (lu : ' + JSON.stringify(enforceRaw) + ').');
  const enforce = enforceRaw === 'true';
  const keySet = !!siteKey;
  infos.push('Clé reCAPTCHA Enterprise côté client : ' + (keySet ? 'renseignée' : 'VIDE'));
  infos.push('APP_CHECK_ENFORCE (production) : ' + enforceRaw);

  // Combinaison interdite : imposition sans clé = toute connexion PIN refusée.
  if (enforce && !keySet) problems.push('APP_CHECK_ENFORCE=true avec une clé reCAPTCHA VIDE : toute connexion PIN serait refusée.');
  if (keySet && !/^[A-Za-z0-9_-]{20,64}$/.test(siteKey)) problems.push('Clé reCAPTCHA au format inattendu (ID de clé public attendu) : vérifier qu\'il ne s\'agit pas d\'une clé secrète.');
  if (phase === '1' && enforce) problems.push('Phase 1 : APP_CHECK_ENFORCE doit valoir false.');
  if (phase === '2' && !keySet) problems.push('Phase 2 : renseigner MX_APPCHECK_SITE_KEY (APP_CHECK.md § 4).');
  if (phase === '2' && enforce) problems.push('Phase 2 : APP_CHECK_ENFORCE doit encore valoir false (mesurer d\'abord).');
  if (phase === '3' && (!keySet || !enforce)) problems.push('Phase 3 : clé renseignée ET APP_CHECK_ENFORCE=true requis.');

  // Fichiers de test qui ne doivent jamais partir en production.
  for (const f of ['functions/.secret.local', 'functions/.env.local']) {
    if (fs.existsSync(path.join(root, f))) problems.push('Fichier de test présent, à supprimer avant déploiement : ' + f);
  }
  if (!/firebase-app-check-compat\.js/.test(html)) problems.push('index.html ne charge pas le SDK App Check.');
  if (/FIREBASE_APPCHECK_DEBUG_TOKEN\s*=\s*['"][^'"]+['"]/.test(cfg)) problems.push('Jeton de débogage App Check écrit en dur dans firebase-config.js.');
  return { problems, infos };
}

if (require.main === module) {
  const a = parseArgs(process.argv.slice(2));
  const phase = a.phase;
  if (!['1', '2', '3'].includes(phase)) { console.error('Usage : node scripts/preflight-lot-a.js --phase=1|2|3 [--root=<dossier>]'); process.exit(2); }
  const root = a.root ? path.resolve(a.root) : path.join(__dirname, '..');
  const r = preflight(root, phase);
  console.log('Contrôle Lot A / A.1 — phase ' + phase + ' — ' + root);
  r.infos.forEach(i => console.log('  · ' + i));
  if (r.problems.length) { r.problems.forEach(p => console.error('  ✗ ' + p)); console.error('NON PRÊT (' + r.problems.length + ' blocage(s)).'); process.exit(1); }
  console.log('PRÊT pour la phase ' + phase + '.');
}
module.exports = { preflight };
