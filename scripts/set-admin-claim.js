#!/usr/bin/env node
'use strict';
// ── MAINTIX — DÉSIGNATION DES ADMINISTRATEURS (claim mxAdmin, correctif B1) ──
//
// SEUL mécanisme prévu pour accorder ou retirer les droits Administrateur :
// firestore.rules (isAdmin), functions/pin-auth.js (_isTrustedAdmin) et
// assets/js/auth.js exigent une session e-mail / mot de passe ET le claim
// mxAdmin === true. Ce claim ne peut être posé que par l'Admin SDK, donc par
// une personne disposant d'un accès d'administration au projet Google Cloud
// (identifiants locaux du propriétaire). Rien n'est jamais attribué
// automatiquement : le compte visé doit être désigné explicitement.
//
// Usage :
//   node scripts/set-admin-claim.js --list --project maintix-c9dbd
//   node scripts/set-admin-claim.js --email <adresse> --project maintix-c9dbd            (simulation)
//   node scripts/set-admin-claim.js --email <adresse> --project maintix-c9dbd --execute --allow-production
//   node scripts/set-admin-claim.js --uid <uid> --revoke --project maintix-c9dbd --execute --allow-production
//
// Garde-fous :
//   • simulation par défaut (aucune écriture) ; --execute pour appliquer ;
//   • hors émulateur Auth : --execute refusé sans --allow-production, et seul
//     le projet maintix-c9dbd est accepté (même en simulation) ;
//   • le compte doit utiliser la connexion e-mail / mot de passe (jamais un
//     compte anonyme ou PIN) ;
//   • les autres claims du compte sont CONSERVÉS (fusion, jamais écrasés) ;
//   • --revoke retire le claim ET révoque les sessions du compte (un jeton
//     déjà émis reste accepté par les règles au plus 1 heure) ;
//   • les adresses sont MASQUÉES dans les journaux.
// Après attribution : l'Administrateur se déconnecte puis se reconnecte.
const path = require('path');
const FUNCTIONS_DIR = path.join(__dirname, '..', 'functions');
const EXPECTED_PROJECT = 'maintix-c9dbd';
const ADMIN_CLAIM = 'mxAdmin';

function parseArgs(argv) {
  const a = { execute: false, allowProduction: false, revoke: false, list: false, email: null, uid: null, project: null, help: false };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--execute') a.execute = true;
    else if (x === '--dry-run') a.execute = false;
    else if (x === '--allow-production') a.allowProduction = true;
    else if (x === '--revoke') a.revoke = true;
    else if (x === '--list') a.list = true;
    else if (x === '--email') a.email = argv[++i] || null;
    else if (x === '--uid') a.uid = argv[++i] || null;
    else if (x === '--project') a.project = argv[++i] || null;
    else if (x === '--help' || x === '-h') a.help = true;
    else throw new Error('Argument inconnu : ' + x + ' (voir --help)');
  }
  if (!a.help && !a.list && !a.email && !a.uid) throw new Error('Compte à désigner explicitement : --email <adresse> ou --uid <uid> (ou --list).');
  if (a.email && a.uid) throw new Error('Utiliser --email OU --uid, pas les deux.');
  return a;
}
function maskEmail(e) {
  if (typeof e !== 'string' || e.indexOf('@') < 1) return '(sans e-mail)';
  const [loc, dom] = e.split('@');
  return loc.slice(0, 1) + '***@' + dom;
}
function maskUid(u) { return typeof u === 'string' && u.length > 6 ? u.slice(0, 3) + '…' + u.slice(-3) : '***'; }

// Garde-fous d'environnement (sans réseau). Renvoie un message de refus ou null.
function checkEnvironment(args, env) {
  const emulator = !!env.FIREBASE_AUTH_EMULATOR_HOST;
  const project = args.project || env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT || null;
  if (!emulator && project !== EXPECTED_PROJECT) {
    return 'Projet "' + (project || '(indéterminé)') + '" refusé hors émulateur : seul "' + EXPECTED_PROJECT + '" est accepté (--project ' + EXPECTED_PROJECT + ').';
  }
  if (!emulator && args.execute && !args.allowProduction) {
    return 'Écriture sur la PRODUCTION refusée sans --allow-production (autorisation explicite et séparée requise).';
  }
  return null;
}

async function listAdmins(auth, log) {
  let token, n = 0;
  log('Comptes Administrateurs (claim ' + ADMIN_CLAIM + ') :');
  do {
    const page = await auth.listUsers(1000, token);
    for (const u of page.users) {
      if (u.customClaims && u.customClaims[ADMIN_CLAIM] === true) { n++; log('  • ' + maskEmail(u.email) + ' (uid ' + maskUid(u.uid) + ')' + (u.disabled ? ' [DÉSACTIVÉ]' : '')); }
    }
    token = page.pageToken;
  } while (token);
  log('Total : ' + n);
  return n;
}

// Cœur : attribue ou retire le claim. Renvoie un résultat décrivant l'action.
async function runSetAdminClaim({ auth, email, uid, revoke, dryRun, log }) {
  log = log || ((m) => console.log('[set-admin-claim] ' + m));
  let user;
  try { user = email ? await auth.getUserByEmail(email) : await auth.getUser(uid); }
  catch (e) { if (e && e.code === 'auth/user-not-found') return { outcome: 'not-found' }; throw e; }
  const providers = (user.providerData || []).map(p => p.providerId);
  const current = Object.assign({}, user.customClaims || {});
  const has = current[ADMIN_CLAIM] === true;
  log((dryRun ? '[SIMULATION] ' : '[EXÉCUTION] ') + 'Compte ' + maskEmail(user.email) + ' (uid ' + maskUid(user.uid) + ') — fournisseurs : ' + (providers.join(', ') || 'aucun') + ' — Administrateur actuel : ' + (has ? 'oui' : 'non'));
  if (!revoke && providers.indexOf('password') === -1) {
    log('REFUS : seul un compte e-mail / mot de passe peut être Administrateur.');
    return { outcome: 'refused-provider', uid: user.uid };
  }
  if (!revoke && has) { log('Déjà Administrateur : rien à faire.'); return { outcome: 'already-admin', uid: user.uid }; }
  if (revoke && !has) { log('N\'est pas Administrateur : rien à retirer.'); return { outcome: 'not-admin', uid: user.uid }; }
  const next = Object.assign({}, current);
  if (revoke) delete next[ADMIN_CLAIM]; else next[ADMIN_CLAIM] = true;
  if (dryRun) {
    log((revoke ? 'Retirerait' : 'Accorderait') + ' le droit Administrateur (autres claims conservés : ' + (Object.keys(current).filter(k => k !== ADMIN_CLAIM).join(', ') || 'aucun') + ').');
    return { outcome: revoke ? 'would-revoke' : 'would-grant', uid: user.uid };
  }
  await auth.setCustomUserClaims(user.uid, next);
  if (revoke) await auth.revokeRefreshTokens(user.uid);
  log(revoke ? 'Droit Administrateur RETIRÉ ; sessions du compte révoquées.' : 'Droit Administrateur ACCORDÉ. L\'Administrateur doit se déconnecter puis se reconnecter.');
  return { outcome: revoke ? 'revoked' : 'granted', uid: user.uid };
}

async function main() {
  let args;
  try { args = parseArgs(process.argv.slice(2)); }
  catch (e) { console.error('[set-admin-claim] ' + e.message); process.exit(2); }
  if (args.help) { console.log('Voir l\'en-tête de scripts/set-admin-claim.js.'); return; }
  const refusal = checkEnvironment(args, process.env);
  if (refusal) { console.error('[set-admin-claim] ✖ ' + refusal); process.exit(1); }
  if (args.project) process.env.GCLOUD_PROJECT = args.project;
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  if (admin.apps.length === 0) admin.initializeApp(args.project ? { projectId: args.project } : undefined);
  const log = (m) => console.log('[set-admin-claim] ' + m);
  log('Projet : ' + (args.project || process.env.GCLOUD_PROJECT) + (process.env.FIREBASE_AUTH_EMULATOR_HOST ? '  [ÉMULATEUR]' : '  [PRODUCTION]'));
  if (args.list) { await listAdmins(admin.auth(), log); return; }
  const r = await runSetAdminClaim({ auth: admin.auth(), email: args.email, uid: args.uid, revoke: args.revoke, dryRun: !args.execute, log });
  if (r.outcome === 'not-found') { console.error('[set-admin-claim] ✖ Compte introuvable.'); process.exit(1); }
  if (r.outcome === 'refused-provider') process.exit(1);
}

if (require.main === module) main().catch(e => { console.error('[set-admin-claim] ✖ ' + ((e && e.message) || e)); process.exit(1); });
module.exports = { parseArgs, checkEnvironment, runSetAdminClaim, listAdmins, maskEmail, ADMIN_CLAIM, EXPECTED_PROJECT };
