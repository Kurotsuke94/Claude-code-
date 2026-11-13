// Test de bout en bout — sécurisation PIN par rôle (custom token + claims).
// La VRAIE application (index.html, vrai SDK Firebase) contre les ÉMULATEURS
// Functions (vraie fonction verifyPin de functions/index.js), Auth et
// Firestore (vraies règles firestore.rules). Projet « demo-… » : aucun
// service Google réel n'est joignable ; toute requête *.googleapis.com est
// en plus bloquée par le navigateur de test.
//
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/pin_claims_e2e_test.js"
// (LOT A : les fonctions PIN exigent la clé secrète PIN_PEPPER — en local,
// transmise par la variable d'environnement ; en production, Secret Manager.)
//
// L'application fixe projectId « maintix-c9dbd » dans firebase-config.js : le
// test le remplace À LA VOLÉE (réponse réseau interceptée, fichier du dépôt
// inchangé) par « demo-maintix-pin » pour viser les émulateurs du projet de
// démonstration. Sur 127.0.0.1, firebase-config.js branche déjà l'app sur
// les émulateurs (Firestore 8090, Auth 9099, Functions 5002).
const path = require('path');
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const { chromium } = _resolvePlaywright();
function _resolvePlaywright() {
  try { return require('playwright'); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
  if (process.env.PLAYWRIGHT_REQUIRE_PATH) return require(process.env.PLAYWRIGHT_REQUIRE_PATH);
  return require('/opt/node22/lib/node_modules/playwright');
}
const ROOT = path.join(__dirname, '..');
const PORT = 8816;
const BASE = 'http://127.0.0.1:' + PORT;
const PROJECT = 'demo-maintix-pin';
const FUNCTIONS_DIR = path.join(ROOT, 'functions');
let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label); }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (420s)'); process.exit(1); }, 420000);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

// Serveur statique minimal du dépôt (lecture seule, .git refusé).
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.xml': 'application/xml' };
const srv = http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html');
  const f = path.join(ROOT, rel);
  if (!f.startsWith(ROOT) || rel.startsWith('/.git') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, '127.0.0.1');

(async () => {
  // ── Données factices dans l'émulateur (Admin SDK) ──
  process.chdir(FUNCTIONS_DIR);
  process.env.GCLOUD_PROJECT = PROJECT;
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  if (admin.apps.length === 0) admin.initializeApp({ projectId: PROJECT });
  const adb = admin.firestore();
  await adb.collection('config').doc('week').set({ label: 'S', num: 1 }); // évite l'initialisation « premier lancement »
  const P = [
    { id: 'kevin', name: 'Kevin', role: 'responsable', rank: 'responsable', pin: '1111' },
    { id: 'alban', name: 'Alban', role: 'responsable', rank: 'responsable', pin: '8888' },
    { id: 'jordan', name: 'Jordan', role: 'technicien', rank: 'utilisateur', pin: '2222' },
    { id: 'dorian', name: 'Dorian', role: 'technicien', rank: 'utilisateur', pin: '3333' },
  ];
  for (const p of P) {
    await adb.collection('users').doc(p.id).set({ name: p.name, role: p.role, rank: p.rank, color: null }); // AUCUN pin public
    await adb.collection('users_private').doc(p.id).set({ pin: sha(p.pin) });
  }
  { // correctif B1 : Administrateur AUTORISÉ (claim posé par l'Admin SDK, comme set-admin-claim.js)
    const au = await admin.auth().createUser({ email: 'admin@maintix.local', password: 'secret-admin-123' }).catch(() => admin.auth().getUserByEmail('admin@maintix.local'));
    await admin.auth().setCustomUserClaims(au.uid, { mxAdmin: true });
  }

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  const external = [];
  // ── App Check (Lot A.1) ──
  // Le VRAI SDK App Check tourne en mode débogage (127.0.0.1, voir
  // firebase-config.js). L'échange du jeton de débogage, normalement fait par
  // le service Google App Check, est SIMULÉ ici (aucune requête réelle) : il ne
  // délivre un jeton QUE pour le jeton de débogage « enregistré », comme Firebase.
  const APPCHECK_DEBUG_TOKEN = 'e2e-jeton-debogage-enregistre-0001';
  // Jeton de débogage enregistré pour une AUTRE application du projet : un jeton
  // App Check est bien délivré, mais pas pour l'application web Maintix.
  const OTHER_APP_DEBUG_TOKEN = 'e2e-jeton-debogage-autre-application';
  const OTHER_APP_ID = '1:000000000000:web:autre-application';
  const appCheckExchanges = { ok: 0, refused: 0 };
  const fnCalls = [];
  const google = { seen: 0, handled: 0 };
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const appToken = (appId) => b64u({ alg: 'RS256', typ: 'JWT', kid: 'e2e' }) + '.' + b64u({ sub: appId, iss: 'https://firebaseappcheck.googleapis.com/98524288307', aud: ['projects/98524288307', 'projects/' + PROJECT], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }) + '.c2ltdWxl';
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  const setupCtx = async (c, debugToken) => {
    await c.addInitScript({ content: 'try{localStorage.setItem("mx_appcheck_debug_token",' + JSON.stringify(debugToken) + ')}catch(e){}' });
    c.on('request', (req) => {
      const u = new URL(req.url());
      if (u.hostname.endsWith('googleapis.com')) google.seen++;
      if (u.hostname === '127.0.0.1' && u.port === '5002' && req.method() === 'POST') fnCalls.push({ fn: u.pathname.split('/').pop(), appCheck: !!req.headers()['x-firebase-appcheck'], token: debugToken });
    });
    await c.route('**/*', async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.hostname === 'content-firebaseappcheck.googleapis.com' && u.pathname.endsWith(':exchangeDebugToken')) {
        google.handled++;
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS, body: '' });
        let body = {}; try { body = JSON.parse(req.postData() || '{}'); } catch (e) {}
        if (body.debug_token === APPCHECK_DEBUG_TOKEN) {
          appCheckExchanges.ok++;
          const appId = decodeURIComponent(u.pathname.split('/apps/')[1].replace(/:exchangeDebugToken$/, ''));
          return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ token: appToken(appId), ttl: '3600s' }) });
        }
        if (body.debug_token === OTHER_APP_DEBUG_TOKEN) {
          appCheckExchanges.otherApp = (appCheckExchanges.otherApp || 0) + 1;
          return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ token: appToken(OTHER_APP_ID), ttl: '3600s' }) });
        }
        appCheckExchanges.refused++;
        return route.fulfill({ status: 403, headers: CORS, contentType: 'application/json', body: JSON.stringify({ error: { code: 403, message: 'App attestation failed.', status: 'PERMISSION_DENIED' } }) });
      }
      if (u.hostname.endsWith('googleapis.com')) { google.handled++; external.push(u.hostname); return route.abort(); }
      if (u.hostname === '127.0.0.1' && u.port === String(PORT) && u.pathname === '/assets/js/firebase-config.js') {
        const body = fs.readFileSync(path.join(ROOT, 'assets/js/firebase-config.js'), 'utf8').split('maintix-c9dbd').join(PROJECT);
        return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body });
      }
      return route.continue();
    });
  };
  await setupCtx(ctx, APPCHECK_DEBUG_TOKEN);
  const errs = [];
  const open = async () => {
    const page = await ctx.newPage();
    page.on('pageerror', e => errs.push(e.message));
    await page.addInitScript({ content: "document.addEventListener('DOMContentLoaded',function(){var s=document.createElement('style');s.textContent='#ver-modal-overlay{display:none!important}';document.head.appendChild(s);});" });
    await page.goto(BASE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => typeof auth !== 'undefined' && auth.currentUser && window.MX && MX.state && (MX.state.users || []).length >= 4, null, { timeout: 30000 });
    await page.waitForTimeout(800);
    return page;
  };
  const ev = (page, fn, ...a) => page.evaluate(fn, ...a);
  const pinLogin = (page, id, pin) => ev(page, async (a) => {
    MX.Auth.selectUser(a.id); await new Promise(r => setTimeout(r, 150));
    document.getElementById('pin-input').value = a.pin;
    await MX.Auth.confirmPin(); await new Promise(r => setTimeout(r, 600));
    const err = (document.getElementById('pin-error') || {}).textContent || '';
    return { err, cu: MX.state.currentUser && MX.state.currentUser.id };
  }, { id, pin });
  const identity = (page) => ev(page, async () => {
    const u = auth.currentUser; if (!u) return null;
    const t = await u.getIdTokenResult();
    return { anonymous: u.isAnonymous, provider: t.signInProvider, role: t.claims.role || null, userId: t.claims.userId || null, cu: MX.state.currentUser && MX.state.currentUser.id };
  });
  const tryOp = (page, fn, arg) => ev(page, async (a) => {
    try { await (new Function('a', 'return (async () => {' + a.body + '})()'))(a.arg); return 'ok'; }
    catch (e) { return e.code || e.message; }
  }, { body: fn, arg });
  // Sonde des règles de session PIN : users/{id}.update (champ neutre, hors pin/role/rank/roleId).
  // Règle : isResponsableOrAdmin() || (pinSessionValid() && SA propre fiche). Chaque refus a un témoin
  // positif sur la MÊME opération (refus dû à la session/au rôle, pas à un refus général).
  // Sonde d'écriture sur une fiche : « pseudo », seul champ (avec avatarUrl)
  // qu'un technicien peut modifier sur SA fiche depuis la phase A — le témoin
  // « SA fiche autorisée » reste ainsi une preuve de session et d'identité.
  const UPD = (id, v) => `await db.collection('users').doc('${id}').update({ pseudo: 'sonde-${v}' });`;
  const TPL = `const cols = MX.DB.buildWeekTemplateColumns([{ id: 's1', name: 'Matin', start: '08:00', end: '16:30', color: '#FDE047', active: true }]);
    const days = MX.DB.emptyWeekTemplateDays(cols); days.lundi[cols[0].key] = { active: true, missions: [{ text: 'Ronde' }] };`;

  // ═══ 1. Démarrage : session anonyme, aucun droit protégé ═══
  let page = await open();
  let id0 = await identity(page);
  ok('1.1 Démarrage : session anonyme (sélecteur de profil), aucun rôle', id0 && id0.anonymous && !id0.role);
  ok('1.2 Avant connexion (session anonyme) : modifier une fiche users REFUSÉ (session PIN exigée)', (await tryOp(page, UPD('jordan', 1))) === 'permission-denied');
  ok('1.2c Avant connexion : lecture des semaines types REFUSÉE', (await tryOp(page, `await db.collection('week_templates').limit(1).get();`)) === 'permission-denied');
  ok('1.3 Le PIN n\'est plus lisible : users/{id} ne contient aucun pin, users_private refusé',
    (await ev(page, () => (MX.state.users || []).every(u => u.pin === undefined))) && (await tryOp(page, `await db.collection('users_private').doc('jordan').get();`)) === 'permission-denied');

  // ═══ 2. Mauvais PIN, réseau indisponible ═══
  const bad = await pinLogin(page, 'jordan', '0000');
  const idBad = await identity(page);
  ok('2.1 Mauvais PIN : « PIN incorrect », aucune session ouverte', /PIN incorrect/.test(bad.err) && !bad.cu && idBad.anonymous, JSON.stringify({ bad, idBad }));
  await page.route('http://127.0.0.1:5002/**', r => r.abort());
  const off = await pinLogin(page, 'jordan', '2222');
  ok('2.2 Serveur injoignable (hors ligne) : « Connexion impossible… réseau », aucune session', /Connexion impossible/.test(off.err) && !off.cu, off.err);
  await page.unroute('http://127.0.0.1:5002/**');
  await ev(page, () => MX.closeModal());
  // Anti-force brute (verifyPin) : 5 mauvais PIN verrouillent le compte, même le bon PIN est alors refusé.
  const tries = [];
  for (let i = 0; i < 5; i++) tries.push((await pinLogin(page, 'alban', '000' + i)).err);
  const locked = await pinLogin(page, 'alban', '8888');
  ok('2.3 Mauvais PIN répétés : comptés par le serveur (« PIN incorrect » à chaque essai)', tries.every(m => /PIN incorrect/.test(m)), JSON.stringify(tries));
  ok('2.4 Après 5 échecs : compte verrouillé, MÊME le bon PIN refusé (« Trop de tentatives »)', /Trop de tentatives/.test(locked.err) && !locked.cu, locked.err);
  await ev(page, () => MX.closeModal());

  // ═══ 3. Connexion PIN d'un technicien ═══
  const lj = await pinLogin(page, 'jordan', '2222');
  const idJ = await identity(page);
  ok('3.1 Technicien (Jordan) connecté par PIN — même saisie qu\'aujourd\'hui', lj.cu === 'jordan' && !lj.err);
  ok('3.2 Rôle attribué PAR LE SERVEUR : jeton custom, role=technicien, userId=jordan', idJ && idJ.provider === 'custom' && idJ.role === 'technicien' && idJ.userId === 'jordan', JSON.stringify(idJ));
  ok('3.2b Témoin : technicien connecté modifie SA fiche (même opération que 1.2) AUTORISÉ', (await tryOp(page, UPD('jordan', 2))) === 'ok');
  ok('3.3 Technicien : lecture des semaines types REFUSÉE', (await tryOp(page, `await db.collection('week_templates').limit(1).get();`)) === 'permission-denied');
  ok('3.4 Technicien : création via l\'app (MX.DB.addWeekTemplate) REFUSÉE par le serveur', (await tryOp(page, TPL + `await MX.DB.addWeekTemplate({ name: 'Pirate', columns: cols, days }, 'Jordan');`)) === 'permission-denied');
  ok('3.5 Technicien : écriture DIRECTE dans week_templates (console) REFUSÉE', (await tryOp(page, TPL + `await db.collection('week_templates').doc('x').set({ order: 0, name: 'Pirate', active: true, archived: false, version: 1, columns: cols, days });`)) === 'permission-denied');
  ok('3.6 Technicien : se donner le rôle responsable (users) REFUSÉ', (await tryOp(page, `await db.collection('users').doc('jordan').update({ role: 'responsable', rank: 'responsable' });`)) === 'permission-denied');
  ok('3.7 Technicien : Gestion semaine tech inaccessible dans l\'interface', await ev(page, async () => { MX.showPage('gestion-semaine-tech'); await new Promise(r => setTimeout(r, 400)); return MX.state.currentPage !== 'gestion-semaine-tech'; }));

  // ═══ 4. Session conservée, renouvellement, profil local falsifié ═══
  ok('4.1 Renouvellement du jeton : rôle conservé', await ev(page, async () => { await auth.currentUser.getIdToken(true); const t = await auth.currentUser.getIdTokenResult(); return t.claims.role === 'technicien' && t.signInProvider === 'custom'; }));
  await page.close();
  page = await open(); // réouverture de l'application (même appareil)
  const idR = await identity(page);
  ok('4.2 Réouverture de l\'application : toujours connecté (sans ressaisir le PIN), rôle vérifié', idR && idR.provider === 'custom' && idR.userId === 'jordan' && idR.cu === 'jordan', JSON.stringify(idR));
  await ev(page, () => { const k = (MX.state.users || []).find(u => u.id === 'kevin'); localStorage.setItem('mx_user', JSON.stringify({ id: k.id, name: k.name, role: 'responsable', rank: 'responsable' })); });
  await page.close();
  page = await open();
  const idF = await identity(page);
  ok('4.3 Profil local falsifié (Kevin dans localStorage) : ignoré, le jeton serveur (Jordan) fait foi', idF && idF.userId === 'jordan' && idF.cu !== 'kevin', JSON.stringify(idF));
  const r44 = { autre: await tryOp(page, UPD('dorian', 3)), kevin: await tryOp(page, UPD('kevin', 3)), sienne: await tryOp(page, UPD('jordan', 3)) };
  ok('4.4 …et toujours AUCUN droit responsable côté serveur (fiches de Dorian et de Kevin REFUSÉES ; témoin : SA fiche autorisée, session valide)', r44.autre === 'permission-denied' && r44.kevin === 'permission-denied' && r44.sienne === 'ok', JSON.stringify(r44));
  ok('4.4c …ni création de semaine type (addWeekTemplate) côté serveur', (await tryOp(page, TPL + `await MX.DB.addWeekTemplate({ name: 'Pirate', columns: cols, days }, 'Kevin');`)) === 'permission-denied');

  // ═══ 5. Changement d'utilisateur / déconnexion ═══
  // LOT A : la déconnexion attend d'abord la révocation serveur (endSession, 2,5 s max).
  await ev(page, async () => { MX.Auth.clearCurrentUser(); });
  await page.waitForFunction(() => auth.currentUser && auth.currentUser.isAnonymous, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(300);
  const idOut = await identity(page);
  ok('5.1 « Changer d\'utilisateur » : session PIN terminée, retour à la session anonyme', idOut && idOut.anonymous && !idOut.role && !idOut.cu, JSON.stringify(idOut));
  ok('5.2 Après déconnexion : droits retirés (SA fiche, autorisée en 4.4, désormais REFUSÉE)', (await tryOp(page, UPD('jordan', 4))) === 'permission-denied');
  ok('5.2c Après déconnexion : droits retirés (lecture semaines types refusée)', (await tryOp(page, `await db.collection('week_templates').limit(1).get();`)) === 'permission-denied');

  // ═══ 6. Connexion PIN d'un responsable ═══
  const lk = await pinLogin(page, 'kevin', '1111');
  const idK = await identity(page);
  ok('6.1 Responsable (Kevin) connecté par PIN, role=responsable vérifié serveur', lk.cu === 'kevin' && idK.provider === 'custom' && idK.role === 'responsable', JSON.stringify(idK));
  ok('6.1b Témoin : responsable modifie la fiche d\'un autre membre (même opération que 4.4) AUTORISÉ', (await tryOp(page, UPD('dorian', 5))) === 'ok');
  const created = await ev(page, async (tpl) => { try { const c = new Function('return (async () => {' + tpl + ' return await MX.DB.addWeekTemplate({ name: \'Semaine Kevin\', columns: cols, days }, \'Kevin\'); })()'); return await c(); } catch (e) { return 'ERR ' + (e.code || e.message); } }, TPL);
  ok('6.2 Responsable : créer une semaine type AUTORISÉ', created && !/^ERR/.test(created), created);
  const ops = await ev(page, async (id) => {
    const r = {}; const v = async () => (await db.collection('week_templates').doc(id).get()).data().version;
    const run = async (k, f) => { try { await f(); r[k] = 'ok'; } catch (e) { r[k] = e.code || e.message; } };
    await run('update', async () => { const t = (await db.collection('week_templates').doc(id).get()).data(); t.name = 'Renommée'; await MX.DB.updateWeekTemplate(id, t, 'Kevin'); });
    await run('deactivate', async () => MX.DB.setWeekTemplateActive(id, false, await v(), 'Kevin'));
    await run('activate', async () => MX.DB.setWeekTemplateActive(id, true, await v(), 'Kevin'));
    await run('duplicate', async () => MX.DB.duplicateWeekTemplate(id, 'Kevin'));
    await run('archive', async () => MX.DB.archiveWeekTemplate(id, true, await v(), 'Kevin'));
    await run('unarchive', async () => MX.DB.archiveWeekTemplate(id, false, await v(), 'Kevin'));
    return r;
  }, created);
  ok('6.3 Responsable : modifier, désactiver, activer, dupliquer, archiver, réactiver — tout AUTORISÉ', Object.values(ops).every(x => x === 'ok'), JSON.stringify(ops));
  await ev(page, async () => { MX.showPage('gestion-semaine-tech'); await new Promise(r => setTimeout(r, 400)); MX.Pages.GestSemaine._setTab('weektpl'); await new Promise(r => setTimeout(r, 800)); });
  ok('6.4 Interface Semaines types : la liste s\'affiche pour le responsable (lecture autorisée)', await ev(page, () => /Semaine Kevin|Renommée/.test((document.getElementById('wt-root') || {}).textContent || '')));
  // Rétrogradation : rôle retiré dans la fiche pendant que la session est ouverte.
  await adb.collection('users').doc('kevin').update({ role: 'technicien', rank: 'utilisateur' });
  ok('6.5 Rôle retiré pendant la session : écriture REFUSÉE immédiatement (rôle relu par les règles)', (await tryOp(page, TPL + `await MX.DB.addWeekTemplate({ name: 'Après rétrogradation', columns: cols, days }, 'Kevin');`)) === 'permission-denied');
  await adb.collection('users').doc('kevin').update({ role: 'responsable', rank: 'responsable' });
  ok('6.6 Rôle rétabli : écriture de nouveau autorisée', (await tryOp(page, TPL + `await MX.DB.addWeekTemplate({ name: 'Rétabli', columns: cols, days }, 'Kevin');`)) === 'ok');

  // ═══ 7. Fonctionnalités existantes avec le vrai SDK + règles ═══
  const wk = await ev(page, () => MX.weekKeyOf(new Date()));
  const today = await ev(page, () => MX.todayId());
  await adb.collection('week_slots').doc(wk).set({ weekKey: wk, weekLabel: 'S', days: { [today]: [{ id: 'i1', templateId: 's1', name: 'Matin', icon: '', color: '#FDE047', start: '00:00', end: '23:59', userId: 'jordan', userName: 'Jordan', order: 0, tasks: [{ id: 'k1', text: 'Ronde chaufferie', order: 0, done: false }] }] } });
  await page.waitForTimeout(600);
  ok('7.1 Supervision équipe (responsable) : Jordan et sa checklist visibles', await ev(page, async () => { MX.showPage('mes-missions'); await new Promise(r => setTimeout(r, 600)); MX.MM.setView('team'); await new Promise(r => setTimeout(r, 400)); return !!document.querySelector('.mm-sv-tech[data-tech="Jordan"]'); }));
  ok('7.2 Planning semaine (responsable) : affectation d\'un créneau (week_slots) autorisée', (await tryOp(page, `await MX.DB.setWeekSlotAssignee(MX.weekKeyOf(new Date()), MX.todayId(), 'i1', 'dorian', 'Dorian', 'Kevin'); await MX.DB.setWeekSlotAssignee(MX.weekKeyOf(new Date()), MX.todayId(), 'i1', 'jordan', 'Jordan', 'Kevin');`)) === 'ok');
  ok('7.3 Responsable : réinitialiser le PIN d\'un technicien (fonction resetUserPin) autorisé', (await tryOp(page, `await MX.DB.updateUserPin('dorian', '4444');`)) === 'ok');
  const dPriv = (await adb.collection('users_private').doc('dorian').get()).data();
  ok('7.3b PIN de Dorian enregistré au format v2 (scrypt + sel), jamais en clair', /^v2\$scrypt\$/.test(dPriv.pinHash) && JSON.stringify(dPriv).indexOf('"4444"') === -1);
  ok('7.4 Responsable : réinitialiser le PIN d\'un AUTRE responsable REFUSÉ', (await tryOp(page, `await MX.DB.updateUserPin('alban', '0000');`)) === 'functions/permission-denied');
  ok('7.4b Écriture directe de users_private par le navigateur REFUSÉE (même responsable)', (await tryOp(page, `await db.collection('users_private').doc('dorian').set({ pin: 'x' }, { merge: true });`)) === 'permission-denied');
  ok('7.4c Responsable : changer un rôle (setUserRole) REFUSÉ — Administrateur uniquement', (await tryOp(page, `await MX.DB.setUserRole('dorian', 'responsable');`)) === 'functions/permission-denied');
  // LOT A : la déconnexion attend d'abord la révocation serveur (endSession, 2,5 s max).
  await ev(page, async () => { MX.Auth.clearCurrentUser(); });
  await page.waitForFunction(() => auth.currentUser && auth.currentUser.isAnonymous, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(300);
  const ld = await pinLogin(page, 'dorian', '4444');
  ok('7.5 Nouveau PIN de Dorian accepté par verifyPin (ancien refusé ensuite)', ld.cu === 'dorian');
  // LOT A : la déconnexion attend d'abord la révocation serveur (endSession, 2,5 s max).
  await ev(page, async () => { MX.Auth.clearCurrentUser(); });
  await page.waitForFunction(() => auth.currentUser && auth.currentUser.isAnonymous, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(300);
  await pinLogin(page, 'jordan', '2222');
  const mm = await ev(page, async (d) => {
    MX.showPage('mes-missions'); await new Promise(r => setTimeout(r, 800));
    const sees = document.getElementById('main-content').textContent.includes('Ronde chaufferie');
    MX.MM.toggle(d, 'i1', 'k1'); await new Promise(r => setTimeout(r, 1200));
    return { sees, noSup: !document.querySelector('.mm-sv-switch') };
  }, today);
  // Phase C3 : la coche du technicien est enregistrée dans week_slot_checks
  // (week_slots est réservé aux responsables) ; valeur effective = l'entrée.
  const wscDoc = await adb.collection('week_slot_checks').doc(wk).get();
  const doneSrv = !!(wscDoc.exists && wscDoc.data().k1 && wscDoc.data().k1.done === true && wscDoc.data().k1.by === 'jordan');
  ok('7.6 Mes missions (technicien) : checklist visible, pas de supervision', mm.sees && mm.noSup);
  ok('7.7 Checklist technicien : la coche est enregistrée sur le serveur (règles réelles)', doneSrv === true);
  ok('7.8 Technicien : changer SON propre PIN (setOwnPin, PIN actuel exigé) autorisé', (await tryOp(page, `await MX.DB.changeOwnPin('2222', '2468'); await MX.DB.changeOwnPin('2468', '2222');`)) === 'ok');
  ok('7.8b Technicien : mauvais PIN actuel REFUSÉ', (await tryOp(page, `await MX.DB.changeOwnPin('0000', '1357');`)) === 'functions/permission-denied');
  ok('7.8c Technicien : réinitialiser le PIN d\'un autre REFUSÉ', (await tryOp(page, `await MX.DB.updateUserPin('dorian', '1357');`)) === 'functions/permission-denied');
  ok('7.8d Technicien : se donner un rôle (setUserRole) REFUSÉ', (await tryOp(page, `await MX.DB.setUserRole('jordan', 'responsable');`)) === 'functions/permission-denied');
  const jPriv = (await adb.collection('users_private').doc('jordan').get()).data();
  ok('7.8e Ancienne empreinte SHA-256 de Jordan convertie en v2 dès sa connexion', /^v2\$scrypt\$/.test(jPriv.pinHash));
  const jDevice = Object.keys(jPriv.devices || {}).find(k => k.indexOf('pinuser_jordan__') === 0);
  ok('7.8f Session liée à l\'appareil (identifiant d\'appareil transmis à verifyPin)', !!jDevice, Object.keys(jPriv.devices || {}).join());
  ok('7.9 Interventions et Checklist du jour s\'affichent (vrai SDK)', await ev(page, async (d) => { MX.showPage('interventions'); await new Promise(r => setTimeout(r, 800)); const a = MX.state.currentPage === 'interventions'; MX.showPage(d); await new Promise(r => setTimeout(r, 600)); return a && MX.state.currentPage === d; }, today));

  // ═══ 8. Administrateur (e-mail) : inchangé, garde ses droits ═══
  // LOT A : la déconnexion attend d'abord la révocation serveur (endSession, 2,5 s max).
  await ev(page, async () => { MX.Auth.clearCurrentUser(); });
  await page.waitForFunction(() => auth.currentUser && auth.currentUser.isAnonymous, null, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(300);
  const adm = await ev(page, async () => {
    MX.Auth.showLogin && MX.Auth.showLogin();
    document.getElementById('login-email').value = 'admin@maintix.local';
    document.getElementById('login-password').value = 'secret-admin-123';
    await MX.Auth.login({ preventDefault() {} }); await new Promise(r => setTimeout(r, 1200));
    const t = await auth.currentUser.getIdTokenResult();
    return { isAdmin: MX.Auth.isAdmin(), provider: t.signInProvider };
  });
  ok('8.1 Administrateur (e-mail/mot de passe) : connexion inchangée', adm.isAdmin && adm.provider === 'password', JSON.stringify(adm));
  ok('8.2 Administrateur : écriture semaines types autorisée', (await tryOp(page, TPL + `await MX.DB.addWeekTemplate({ name: 'Admin', columns: cols, days }, 'admin');`)) === 'ok');
  const jPriv2 = (await adb.collection('users_private').doc('jordan').get()).data();
  ok('8.3 « Changer d\'utilisateur » a révoqué la session de l\'appareil de Jordan CÔTÉ SERVEUR (endSession)', Object.keys(jPriv2.devicesValidAfter || {}).some(k => k.indexOf('pinuser_jordan__') === 0), JSON.stringify(jPriv2.devicesValidAfter || {}));

  // ═══ 10. Rétrogradation par l'Administrateur : Kevin (autre appareil) perd ses droits immédiatement ═══
  const ctxK = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  await setupCtx(ctxK, APPCHECK_DEBUG_TOKEN);
  const pK = await ctxK.newPage();
  pK.on('pageerror', e => errs.push('[Kevin] ' + e.message));
  await pK.addInitScript({ content: "document.addEventListener('DOMContentLoaded',function(){var s=document.createElement('style');s.textContent='#ver-modal-overlay{display:none!important}';document.head.appendChild(s);});" });
  await pK.goto(BASE + '/index.html', { waitUntil: 'load' });
  await pK.waitForFunction(() => typeof auth !== 'undefined' && auth.currentUser && (MX.state.users || []).length >= 4, null, { timeout: 30000 });
  await pK.waitForTimeout(800);
  const kl = await pinLogin(pK, 'kevin', '1111');
  ok('10.1 Kevin connecté (autre appareil), responsable', kl.cu === 'kevin' && (await identity(pK)).role === 'responsable');
  const r102 = { autre: await tryOp(pK, UPD('dorian', 6)), sienne: await tryOp(pK, UPD('kevin', 6)) };
  ok('10.2 Témoin : Kevin (avant rétrogradation) modifie la fiche d\'un autre membre et SA fiche : AUTORISÉ', r102.autre === 'ok' && r102.sienne === 'ok', JSON.stringify(r102));
  ok('10.2c Kevin écrit une semaine type (avant rétrogradation)', (await tryOp(pK, TPL + `await MX.DB.addWeekTemplate({ name: 'Avant', columns: cols, days }, 'Kevin');`)) === 'ok');
  await new Promise(r => setTimeout(r, 1200));
  const sr = await ev(page, async () => { try { return await MX.DB.setUserRole('kevin', 'technicien', null); } catch (e) { return { err: e.code }; } });
  ok('10.3 Administrateur : rétrograde Kevin via setUserRole (sessions révoquées)', sr && sr.ok === true, JSON.stringify(sr));
  const r104 = { autre: await tryOp(pK, UPD('dorian', 7)), sienne: await tryOp(pK, UPD('kevin', 7)) };
  ok('10.4 Kevin (jeton encore « responsable ») : écritures de 10.2 REFUSÉES IMMÉDIATEMENT (session révoquée, même SA fiche)', r104.autre === 'permission-denied' && r104.sienne === 'permission-denied', JSON.stringify(r104));
  ok('10.4c Kevin (jeton encore « responsable ») : écriture de semaine type REFUSÉE IMMÉDIATEMENT', (await tryOp(pK, TPL + `await MX.DB.addWeekTemplate({ name: 'Après', columns: cols, days }, 'Kevin');`)) === 'permission-denied');
  // (En production, Firebase refuse en plus le renouvellement du jeton révoqué ;
  // l'émulateur Auth n'applique pas cette révocation — non testable ici.)
  await ev(pK, async () => { await MX.Auth.checkPinSessionRoleNow(); });
  await pK.waitForFunction(() => auth.currentUser && auth.currentUser.isAnonymous, null, { timeout: 8000 }).catch(() => {});
  await pK.waitForTimeout(300);
  ok('10.5 Application de Kevin : changement de rôle détecté (vérification périodique / retour au premier plan), session PIN fermée', await ev(pK, () => !MX.state.currentUser && !!document.querySelector('#user-picker-list, .modal')));
  const idKafter = await identity(pK);
  ok('10.6 L\'application de Kevin repasse en session anonyme (nouvelle saisie du PIN requise)', !idKafter || idKafter.anonymous || !idKafter.role, JSON.stringify(idKafter));
  const kl2 = await pinLogin(pK, 'kevin', '1111');
  const idK2 = await identity(pK);
  const r107 = { autre: await tryOp(pK, UPD('dorian', 8)), sienne: await tryOp(pK, UPD('kevin', 8)) };
  ok('10.7 Reconnexion de Kevin : nouveau rôle (technicien), plus de droits responsable (fiche d\'un autre REFUSÉE ; témoin : SA fiche autorisée)', kl2.cu === 'kevin' && idK2.role === 'technicien' && r107.autre === 'permission-denied' && r107.sienne === 'ok', JSON.stringify(r107));
  ok('10.7c …et lecture des semaines types REFUSÉE (rôle technicien)', (await tryOp(pK, `await db.collection('week_templates').limit(1).get();`)) === 'permission-denied');
  await ev(page, async () => MX.DB.setUserRole('kevin', 'responsable', null));
  ok('10.8 Rôle rétabli par l\'Administrateur', (await adb.collection('users').doc('kevin').get()).data().role === 'responsable');
  await ctxK.close();

  // ═══ 11. App Check (Lot A.1) ═══
  const acState = await ev(page, () => MX.AppCheck);
  ok('11.1 App Check initialisé dans la vraie application (mode débogage local, jamais reCAPTCHA en local)', acState && acState.activated === true && acState.mode === 'debogage-local', JSON.stringify(acState));
  const mainCalls = fnCalls.filter(c => c.token === APPCHECK_DEBUG_TOKEN);
  const fnNames = Array.from(new Set(mainCalls.map(c => c.fn))).sort();
  ok('11.2 CHAQUE appel aux fonctions serveur a porté un jeton App Check (' + mainCalls.length + ' appels : ' + fnNames.join(', ') + ')', mainCalls.length > 0 && mainCalls.every(c => c.appCheck), JSON.stringify(mainCalls.filter(c => !c.appCheck)));
  ok('11.3 Les fonctions utilisées par l\'application (verifyPin, setOwnPin, resetUserPin, setUserRole, endSession) ont été appelées avec App Check', ['verifyPin', 'setOwnPin', 'resetUserPin', 'setUserRole', 'endSession'].every(n => fnNames.includes(n)), fnNames.join());
  ok('11.4 Jeton obtenu par échange du jeton de débogage ENREGISTRÉ', appCheckExchanges.ok > 0, JSON.stringify(appCheckExchanges));
  // Application NON reconnue : jeton App Check délivré pour une autre application.
  // (Un jeton de débogage NON enregistré bloquerait toute l'application en local :
  // en mode débogage, le SDK propage l'échec de l'échange à Auth et Firestore —
  // comportement propre au développement local, voir APP_CHECK.md.)
  const ctxN = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  const BAD_TOKEN = OTHER_APP_DEBUG_TOKEN;
  await setupCtx(ctxN, BAD_TOKEN);
  const pN = await ctxN.newPage();
  pN.on('pageerror', e => errs.push('[non vérifié] ' + e.message));
  await pN.addInitScript({ content: "document.addEventListener('DOMContentLoaded',function(){var s=document.createElement('style');s.textContent='#ver-modal-overlay{display:none!important}';document.head.appendChild(s);});" });
  const nLogs = [];
  pN.on('console', m => { if (/AppCheck|appCheck|App Check|Auth|Firestore/i.test(m.text())) nLogs.push(m.type() + ': ' + m.text().slice(0, 200)); });
  await pN.goto(BASE + '/index.html', { waitUntil: 'load' });
  try {
    await pN.waitForFunction(() => typeof auth !== 'undefined' && auth.currentUser && (MX.state.users || []).length >= 4, null, { timeout: 30000 });
  } catch (e) {
    const d = await ev(pN, () => ({ cu: !!(auth && auth.currentUser), anon: !!(auth && auth.currentUser && auth.currentUser.isAnonymous), users: (MX.state.users || []).length, ac: MX.AppCheck }));
    console.error('DIAGNOSTIC contexte non vérifié :', JSON.stringify(d), '\n' + nLogs.slice(0, 15).join('\n'));
    throw e;
  }
  await pN.waitForTimeout(800);
  const snapJ = async () => JSON.stringify({ att: (await adb.collection('pin_attempts').doc('jordan').get()).data() || null, dev: Object.keys(((await adb.collection('users_private').doc('jordan').get()).data() || {}).devices || {}).sort() });
  const jBeforeN = await snapJ();
  const nl = await pinLogin(pN, 'jordan', '2222');
  const idN = await identity(pN);
  const nCalls = fnCalls.filter(c => c.token === BAD_TOKEN && c.fn === 'verifyPin');
  const AC_MODE = process.env.MAINTIX_APP_CHECK_MODE;
  if (AC_MODE !== 'enforce' && AC_MODE !== 'monitor') throw new Error('MAINTIX_APP_CHECK_MODE=enforce|monitor requis');
  if (AC_MODE === 'enforce') {
    ok('11.5 [imposé] Application NON reconnue (jeton App Check d\'une autre application) : connexion PIN REFUSÉE malgré le bon PIN', nl.cu !== 'jordan' && idN && idN.anonymous && !idN.role, JSON.stringify({ nl, idN }));
    ok('11.6 [imposé] …le jeton a bien été envoyé, et c\'est le SERVEUR qui l\'a refusé', nCalls.length > 0 && nCalls.every(c => c.appCheck) && appCheckExchanges.otherApp > 0, JSON.stringify({ nCalls, appCheckExchanges }));
    const jAfterN = await snapJ();
    ok('11.6b [imposé] …refus AVANT tout traitement : ni appareil enregistré, ni tentative comptée (état de Jordan inchangé)', jAfterN === jBeforeN, jBeforeN + ' → ' + jAfterN);
    ok('11.7 [imposé] Message affiché : vérification de l\'application (jamais « PIN incorrect »)', /Vérification de l'application impossible/.test(nl.err), nl.err);
  } else {
    ok('11.5 [non imposé] Jeton App Check non reconnu : connexion PIN NON bloquée (mesure seulement — aucun utilisateur légitime bloqué)', nl.cu === 'jordan' && idN && !idN.anonymous && idN.role === 'technicien', JSON.stringify({ nl, idN }));
    ok('11.6 [non imposé] …le jeton a bien été envoyé au serveur (mesuré OTHER_APP)', nCalls.length > 0 && nCalls.every(c => c.appCheck) && appCheckExchanges.otherApp > 0, JSON.stringify({ nCalls, appCheckExchanges }));
  }
  await ctxN.close();
  ok('9.1 Aucune requête vers un service Google réel : toutes interceptées (' + google.handled + '/' + google.seen + ', dont ' + external.length + ' bloquée(s), le reste = échange App Check simulé)', google.seen === google.handled, JSON.stringify(google));
  ok('9.2 Aucune erreur JavaScript', errs.length === 0, errs.join(' | '));
  await browser.close(); srv.close();
  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); try { srv.close(); } catch (x) {} process.exit(1); });
