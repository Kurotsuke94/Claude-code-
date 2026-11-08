// Test de bout en bout — LOT 0 : DÉMARRAGES SIMULTANÉS sur une base vide.
// La VRAIE application (vrai SDK Firestore) dans deux navigateurs qui démarrent
// en même temps, contre l'ÉMULATEUR Firestore (vraies transactions).
//
//   npx firebase emulators:exec --only firestore,auth --project demo-maintix-init \
//     "node tests/init_concurrent_e2e_test.js"
//
// Projet de démonstration DÉDIÉ (demo-maintix-init) : ce test y charge des
// règles OUVERTES via l'API de l'émulateur (situation d'un véritable premier
// lancement par un compte autorisé). Le fichier firestore.rules du dépôt n'est
// ni lu ni modifié ; les règles de sécurité réelles sont testées ailleurs.
'use strict';
const path = require('path');
const http = require('http');
const fs = require('fs');
const { chromium } = (function () {
  try { return require('playwright'); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
  if (process.env.PLAYWRIGHT_REQUIRE_PATH) return require(process.env.PLAYWRIGHT_REQUIRE_PATH);
  return require('/opt/node22/lib/node_modules/playwright');
})();
const ROOT = path.join(__dirname, '..');
const PORT = 8818;
const BASE = 'http://127.0.0.1:' + PORT;
const PROJECT = 'demo-maintix-init';
const FUNCTIONS_DIR = path.join(ROOT, 'functions');
let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label); }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (300s)'); process.exit(1); }, 300000);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const srv = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html');
  const f = path.join(ROOT, rel);
  if (!f.startsWith(ROOT) || rel.startsWith('/.git') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, '127.0.0.1');

(async () => {
  // Règles OUVERTES pour CE projet de démonstration uniquement (API de l'émulateur).
  const OPEN = "rules_version = '2';\nservice cloud.firestore {\n  match /databases/{database}/documents {\n    match /{document=**} { allow read, write: if true; }\n  }\n}\n";
  const put = await fetch('http://127.0.0.1:8090/emulator/v1/projects/' + PROJECT + ':securityRules', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: OPEN }] } }) });
  if (!put.ok) { console.error('ERREUR ENVIRONNEMENT : règles de test non chargées (' + put.status + ')'); process.exit(1); }
  process.chdir(FUNCTIONS_DIR);
  process.env.GCLOUD_PROJECT = PROJECT;
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  if (admin.apps.length === 0) admin.initializeApp({ projectId: PROJECT });
  const adb = admin.firestore();
  const COLLS = ['config', 'tasks', 'products', 'messages', 'badges', 'shift_templates', 'users'];
  const wipe = async () => { for (const c of COLLS) { const q = await adb.collection(c).get(); await Promise.all(q.docs.map(d => d.ref.delete())); } };
  const count = async (c) => (await adb.collection(c).get()).size;
  const ids = async (c) => (await adb.collection(c).get()).docs.map(d => d.id).sort();

  const browser = await chromium.launch();
  const errs = [];
  const DEBUG_TOKEN = 'e2e-jeton-debogage-enregistre-0001';
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const appToken = (appId) => b64u({ alg: 'RS256', typ: 'JWT', kid: 'e2e' }) + '.' + b64u({ sub: appId, iss: 'https://firebaseappcheck.googleapis.com/98524288307', aud: ['projects/98524288307', 'projects/' + PROJECT], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }) + '.c2ltdWxl';
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  const newCtx = async () => {
    const c = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    await c.addInitScript({ content: 'try{localStorage.setItem("mx_appcheck_debug_token",' + JSON.stringify(DEBUG_TOKEN) + ')}catch(e){}' });
    await c.route('**/*', async (route) => {
      const req = route.request(); const u = new URL(req.url());
      if (u.hostname === 'content-firebaseappcheck.googleapis.com' && u.pathname.endsWith(':exchangeDebugToken')) {
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS, body: '' });
        const appId = decodeURIComponent(u.pathname.split('/apps/')[1].replace(/:exchangeDebugToken$/, ''));
        return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ token: appToken(appId), ttl: '3600s' }) });
      }
      if (u.hostname.endsWith('googleapis.com')) return route.abort();
      if (u.hostname === '127.0.0.1' && u.port === String(PORT) && u.pathname === '/assets/js/firebase-config.js') {
        return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: fs.readFileSync(path.join(ROOT, 'assets/js/firebase-config.js'), 'utf8').split('maintix-c9dbd').join(PROJECT) });
      }
      return route.continue();
    });
    return c;
  };
  // n navigateurs démarrent EN MÊME TEMPS ; renvoie l'état final de la base.
  const race = async (n) => {
    const ctxs = []; for (let i = 0; i < n; i++) ctxs.push(await newCtx());
    const pages = await Promise.all(ctxs.map(c => c.newPage()));
    pages.forEach(p => p.on('pageerror', e => errs.push(e.message)));
    await Promise.all(pages.map(p => p.goto(BASE + '/index.html', { waitUntil: 'load' })));
    await Promise.all(pages.map(p => p.waitForFunction(() => window.MX && MX._initStatus && MX.state && (MX.state.users || []).length >= 1, null, { timeout: 30000 }).catch(() => {})));
    await pages[0].waitForTimeout(4000);
    const failed = await Promise.all(pages.map(p => p.evaluate(() => MX._initStatus().failed)));
    for (const c of ctxs) await c.close();
    return { products: await count('products'), messages: await count('messages'), badges: await count('badges'), shifts: await count('shift_templates'), tasks: await count('tasks'),
      week: (await adb.collection('config').doc('week').get()).exists, failed: failed.flat() };
  };

  // ═══ 1. Base vide (sauf deux documents existants), 2 démarrages simultanés, 3 fois ═══
  const runs = [];
  for (let i = 0; i < 3; i++) {
    await wipe();
    await adb.collection('users').doc('jordan').set({ name: 'Jordan', role: 'technicien', rank: 'utilisateur' });
    await adb.collection('config').doc('teams').set({ matin: ['Équipe déjà configurée'], journee: [], soir: [] });
    await adb.collection('tasks').doc('lundi_matin').set({ items: [{ id: 'perso', text: 'Tâche déjà personnalisée', order: 0 }] });
    const r = await race(2);
    r.teams = ((await adb.collection('config').doc('teams').get()).data() || {}).matin;
    r.lundi = (((await adb.collection('tasks').doc('lundi_matin').get()).data() || {}).items || []).map(t => t.text);
    r.badgeIds = (await ids('badges')).every(id => /^default-/.test(id));
    r.shiftIds = (await ids('shift_templates')).join(',');
    r.productIds = (await ids('products')).join(',');
    r.messageIds = (await ids('messages')).join(',');
    runs.push(r);
    console.log('INFO course ' + (i + 1) + ' : ' + JSON.stringify(r));
  }
  ok('1.1 Initialisation terminée à chaque course, sans échec', runs.every(r => r.week && r.failed.length === 0), JSON.stringify(runs.map(r => r.failed)));
  ok('1.2 Badges : aucun doublon (14, identifiants fixes « default-… »)', runs.every(r => r.badges === 14 && r.badgeIds), JSON.stringify(runs.map(r => r.badges)));
  ok('1.3 Créneaux par défaut : aucun doublon (3 : default-journee, default-matin, default-soir)', runs.every(r => r.shifts === 3 && r.shiftIds === 'default-journee,default-matin,default-soir'), JSON.stringify(runs.map(r => r.shiftIds)));
  ok('1.4 Produits d\'exemple : aucun doublon (4, seed-product-1…4)', runs.every(r => r.products === 4 && r.productIds === 'seed-product-1,seed-product-2,seed-product-3,seed-product-4'), JSON.stringify(runs.map(r => r.productIds)));
  ok('1.5 Message d\'accueil : aucun doublon (1, « welcome »)', runs.every(r => r.messages === 1 && r.messageIds === 'welcome'), JSON.stringify(runs.map(r => r.messageIds)));
  ok('1.6 Tâches de checklist : 17, aucune en double', runs.every(r => r.tasks === 17), JSON.stringify(runs.map(r => r.tasks)));
  ok('1.7 Documents existants jamais écrasés (config/teams, tasks/lundi_matin)', runs.every(r => Array.isArray(r.teams) && r.teams[0] === 'Équipe déjà configurée' && r.lundi.length === 1 && r.lundi[0] === 'Tâche déjà personnalisée'), JSON.stringify(runs.map(r => [r.teams, r.lundi])));

  // ═══ 2. Données existantes (installation déjà utilisée), 3 démarrages simultanés ═══
  await wipe();
  await adb.collection('users').doc('jordan').set({ name: 'Jordan', role: 'technicien', rank: 'utilisateur' });
  await adb.collection('shift_templates').doc('ancien-id-aleatoire').set({ isDefaultSeed: 'matin', name: 'Matin (personnalisé)', icon: '', color: '#000000', start: '06:00', end: '14:00', active: true, order: 0, tasks: [] });
  await adb.collection('badges').doc('badge-existant').set({ name: 'Badge maison', icon: '⭐', active: true });
  await adb.collection('products').doc('produit-existant').set({ name: 'Produit réel', qty: 3 });
  await adb.collection('messages').doc('message-existant').set({ title: 'Message réel' });
  const r2 = await race(3);
  const matin = (await adb.collection('shift_templates').doc('ancien-id-aleatoire').get()).data() || {};
  const sIds = await ids('shift_templates');
  console.log('INFO données existantes : ' + JSON.stringify(Object.assign({}, r2, { shiftIds: sIds })));
  ok('2.1 Installation existante : badges, produits et messages existants intacts, aucun contenu d\'exemple ajouté', r2.badges === 1 && r2.products === 1 && r2.messages === 1, JSON.stringify(r2));
  ok('2.2 Créneau par défaut existant (ancien identifiant) conservé, non dupliqué ; seuls les absents créés', matin.name === 'Matin (personnalisé)' && r2.shifts === 3 && sIds.indexOf('default-matin') === -1 && sIds.indexOf('default-journee') !== -1 && sIds.indexOf('default-soir') !== -1, JSON.stringify(sIds));
  ok('2.3 Aucune erreur JavaScript', errs.length === 0, errs.slice(0, 4).join(' | '));
  await browser.close(); srv.close();
  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
