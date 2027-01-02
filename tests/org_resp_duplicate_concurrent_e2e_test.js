// Test de bout en bout — Organisation Responsable : « Dupliquer la semaine »
// ATOMIQUE et idempotente. La VRAIE application (vrai SDK Firestore) dans trois
// navigateurs indépendants, contre l'ÉMULATEUR Firestore et les règles du dépôt
// (firestore.rules, chargé tel quel). Chaque responsable a une VRAIE session PIN :
// jeton signé par l'émulateur Auth, fiche et appareil enregistrés.
//
//   npx firebase emulators:exec --only firestore,auth --project demo-maintix-dup \
//     "node tests/org_resp_duplicate_concurrent_e2e_test.js"
//
// ROUNDS=n   : répétitions de chaque course (10 par défaut ; une sur deux avec
//              écritures RETENUES jusqu'à ce que tous les appareils soient prêts).
// APP_ROOT=… : dossier d'une autre version de l'application (comparaison).
// ONLY=1,3   : scénarios à exécuter (TEST_PROJECT / TEST_PORT : exécutions parallèles).
'use strict';
const path = require('path');
const http = require('http');
const fs = require('fs');
const { chromium } = (function () {
  try { return require('playwright'); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
  if (process.env.PLAYWRIGHT_REQUIRE_PATH) return require(process.env.PLAYWRIGHT_REQUIRE_PATH);
  return require('/opt/node22/lib/node_modules/playwright');
})();
const REPO = path.join(__dirname, '..');
const ROOT = path.resolve(process.env.APP_ROOT || REPO);
const PORT = parseInt(process.env.TEST_PORT || '8821');
const BASE = 'http://127.0.0.1:' + PORT;
const PROJECT = process.env.TEST_PROJECT || 'demo-maintix-dup';
const ROUNDS = parseInt(process.env.ROUNDS || '10');
const ONLY = (process.env.ONLY || '').split(',').filter(Boolean);
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 900) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (420s)'); process.exit(1); }, 420000);

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };
http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html');
  const f = path.join(ROOT, rel);
  if (!f.startsWith(ROOT) || rel.startsWith('/.git') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, '127.0.0.1');

const DEF = ['Contrôle carnets sécurité|sécurité', 'Vérification registre piscine|réglementaire', 'Contrôle stock EPI|stock', 'Contrôle affichages réglementaires|réglementaire', 'Vérification contrats prestataires|administratif', 'Contrôle chambres PMR|hébergement'];
const wk = n => { const d = new Date(); d.setDate(d.getDate() + n * 7); const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7)); const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); return t.getUTCFullYear() + '_W' + String(Math.ceil(((t - y) / 864e5 + 1) / 7)).padStart(2, '0'); };
const S0 = wk(0), S1 = wk(1), S2 = wk(2);
const task = (title, x) => Object.assign({ title, description: '', category: 'autre', type: 'hebdomadaire', isDefault: false, dayId: null, slot: null, weekKey: S0, order: 8, assignedTo: ['Alban', 'Jordan'], priority: 'haute', done: true, status: 'done', doneBy: 'Alban', comment: 'historique', createdBy: 'Alban' }, x);
const defaults = () => DEF.reduce((o, d, i) => { o['def' + i] = task(d.split('|')[0], { category: d.split('|')[1], isDefault: true, order: i, assignedTo: null }); return o; }, {});
// 7 tâches : 6 contrôles + 1 hebdomadaire ; ou mélange avec homonymes et ponctuelles.
const WEEKLY = () => Object.assign(defaults(), { R: task('Ronde') });
const MIXED = () => { const d = defaults(); return { def0: d.def0, def1: d.def1, def2: d.def2, R: task('Ronde', { description: 'Bât A' }), R2: task('Ronde', { description: 'Bât B' }), V: task('Visite Ronde', { type: 'unique', dayId: 'lundi', slot: 'matin' }), V2: task('Livraison', { type: 'unique', dayId: 'mardi' }) }; };

(async () => {
  process.env.FIRESTORE_EMULATOR_HOST = process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8090';
  process.env.FIREBASE_AUTH_EMULATOR_HOST = process.env.FIREBASE_AUTH_EMULATOR_HOST || '127.0.0.1:9099';
  const put = await fetch('http://' + process.env.FIRESTORE_EMULATOR_HOST + '/emulator/v1/projects/' + PROJECT + ':securityRules', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: fs.readFileSync(path.join(REPO, 'firestore.rules'), 'utf8') }] } }) });
  if (!put.ok) throw new Error('Règles non chargées dans l\'émulateur : ' + put.status);
  const admin = require(process.env.FIREBASE_ADMIN_REQUIRE_PATH || path.join(REPO, 'functions', 'node_modules', 'firebase-admin'));
  admin.initializeApp({ projectId: PROJECT });
  const adb = admin.firestore();
  const setAll = async (tasks, cfgs) => {
    for (const c of ['org_tasks', 'org_config']) { const q = await adb.collection(c).get(); const b = adb.batch(); q.docs.filter(d => d.id !== 'priorities').forEach(d => b.delete(d.ref)); await b.commit(); }
    const ids = Object.keys(tasks);
    for (let i = 0; i < ids.length; i += 400) { const b = adb.batch(); ids.slice(i, i + 400).forEach(id => b.set(adb.collection('org_tasks').doc(id), tasks[id])); await b.commit(); }
    for (const id in cfgs || {}) await adb.collection('org_config').doc(id).set(cfgs[id]);
  };
  const week = async w => (await adb.collection('org_tasks').where('weekKey', '==', w).get()).docs.map(d => Object.assign({ _id: d.id }, d.data()));
  const cfg = async w => (await adb.collection('org_config').doc(w).get()).data() || null;
  const canon = docs => JSON.stringify(docs.map(d => JSON.stringify(d, Object.keys(d).sort())).sort());
  const names = docs => docs.map(d => d.title + '|' + (d.description || '') + '|' + (d.dayId || '')).sort();
  await adb.collection('org_config').doc('priorities').set({ levels: [{ id: 'haute', label: 'Haute', color: '#EF4444', order: 0 }, { id: 'normale', label: 'Normale', color: '#22C55E', order: 1 }] });

  const RESP = ['R1', 'R2', 'R3'];
  for (const id of RESP) { await adb.doc('users/' + id).set({ name: id, role: 'responsable', rank: 'responsable' }); await adb.doc('users_private/' + id).set({ devices: { ['pinuser_' + id]: 1 } }); }

  const browser = await chromium.launch({ args: ['--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests'] });
  const errs = [];
  const b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  // Écritures vers la semaine de destination : seules concernées par les
  // retenues et les coupures (p.net), quel que soit le mécanisme du SDK.
  const isWrite = req => req.method() === 'POST' && /Ronde/.test(req.postData() || '') && !/runQuery|batchGet/.test(req.url());
  const open = async name => {
    const c = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    const p = await c.newPage(); p.net = null; p.nm = name;
    await c.route('**/*', async route => {
      const req = route.request(), u = new URL(req.url());
      if (u.hostname === 'content-firebaseappcheck.googleapis.com') {
        if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS, body: '' });
        const n = Math.floor(Date.now() / 1000);
        return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify({ token: b64u({ alg: 'RS256', typ: 'JWT' }) + '.' + b64u({ sub: 'x', iat: n, exp: n + 3600 }) + '.c2ln', ttl: '3600s' }) });
      }
      if (u.hostname.endsWith('googleapis.com')) return route.abort();
      if (u.host === '127.0.0.1:' + PORT && u.pathname === '/assets/js/firebase-config.js') return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: fs.readFileSync(path.join(ROOT, 'assets/js/firebase-config.js'), 'utf8').split('maintix-c9dbd').join(PROJECT) });
      if (p.mute && u.port === '8090') { p.mute.push(route); return; }
      if (p.net && isWrite(req)) return p.net(route);
      return route.continue();
    });
    p.on('pageerror', e => errs.push(e.message));
    await p.goto(BASE + '/index.html', { waitUntil: 'load' });
    await p.waitForFunction(() => window.MX && MX.Pages && MX.Pages.OrgResp && MX.showPage);
    await p.waitForTimeout(5000); // fin du démarrage
    await p.evaluate(n => {
      window.__t = []; const t = MX.toast; MX.toast = function (m, e) { window.__t.push([String(m), !!e]); return t.apply(this, arguments); };
      window.__me = () => { MX.state.currentUser = { id: n, name: n, role: 'responsable', rank: 'responsable' }; };
    }, name);
    const tk = await admin.auth().createCustomToken('pinuser_' + name, { role: 'responsable', userId: name });
    const who = await p.evaluate(async ([tk, id]) => { await auth.signInWithCustomToken(tk); MX.Auth.setCurrentUser({ id, name: id, role: 'responsable', rank: 'responsable' }); return auth.currentUser.uid; }, [tk, name]);
    if (who !== 'pinuser_' + name) throw new Error('Session PIN non ouverte : ' + who);
    await p.waitForTimeout(1500); // écouteurs relancés pour la nouvelle session
    return p;
  };
  const show = async (p, w) => {
    await p.evaluate(() => { __me(); ['ver-modal-overlay', 'notif-onboard'].forEach(i => { const e = document.getElementById(i); if (e) e.remove(); }); MX.closeModal(); MX.showPage('org-resp'); MX.Pages.OrgResp._goToCurrentWeek(); });
    if (w === S1) await p.evaluate(() => MX.Pages.OrgResp._nextWeek());
    await p.waitForFunction(k => MX.state.currentPage === 'org-resp' && MX.Pages.OrgResp._simpleApi().weekKey === k, w);
    await p.waitForTimeout(350);
    await p.evaluate(() => { window.__t = []; });
  };
  const btn = (p, label, times) => p.evaluate(([l, n]) => { const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => x.textContent.trim() === l); for (let i = 0; b && i < n; i++) b.click(); return !!b; }, [label, times || 1]);
  const openDup = (p, replace) => p.evaluate(r => { MX.Pages.OrgResp.openDuplicateWeek(); document.getElementById('or-wdup-assign').checked = true; document.getElementById('or-wdup-replace').checked = !!r; }, replace);
  const init = p => p.evaluate(() => { MX.Pages.OrgResp._initWeek(); });
  const toasts = async (p, ms) => { const end = Date.now() + (ms || 25000); while (Date.now() < end) { const t = await p.evaluate(() => window.__t); if (t.length) { await p.waitForTimeout(150); return p.evaluate(() => window.__t.splice(0)); } await p.waitForTimeout(40); } return []; };
  // Barrière : retient la 1re écriture de chaque appareil jusqu'à ce que tous
  // soient prêts, puis les libère ensemble.
  const barrier = pages => {
    let n = 0, go; const gate = new Promise(r => { go = r; });
    pages.forEach(p => { let first = true; p.net = async route => { if (first) { first = false; if (++n >= pages.length) go(); await Promise.race([gate, new Promise(r => setTimeout(r, 3000))]); } return route.continue(); }; });
  };
  const free = pages => pages.forEach(p => { p.net = null; });
  const P = await Promise.all(RESP.map(open));
  const good = t => t.length > 0 && !t.some(x => x[1]);
  const success = t => t.some(x => /✓/.test(x[0]));

  // Course : actions simultanées, répétées ; toutes les tâches une seule fois,
  // source intacte, un message véridique par appareil.
  const race = async (label, pages, make, weeks, act, expected, after) => {
    const bad = []; const counts = [];
    for (let r = 0; r < ROUNDS; r++) {
      await setAll(make());
      const src = canon(await week(S0));
      await Promise.all(pages.map((p, i) => show(p, weeks[i])));
      await Promise.all(pages.map((p, i) => act[i] === 'dup' ? openDup(p) : null));
      if (r % 2) barrier(pages);
      await Promise.all(pages.map((p, i) => act[i] === 'dup' ? btn(p, 'Dupliquer') : init(p)));
      const t = await Promise.all(pages.map(p => toasts(p)));
      free(pages);
      await pages[0].waitForTimeout(200);
      const d = await week(S1); counts.push(d.length);
      const why = [];
      if (d.length !== expected.length || JSON.stringify(names(d)) !== JSON.stringify(expected)) why.push(names(d));
      if (canon(await week(S0)) !== src) why.push('source modifiée');
      if (!t.every(good) || !t.some(success)) why.push(t);
      if (after) { const a = await after(r); if (a) why.push(a); }
      if (why.length) bad.push({ r, n: d.length, why });
    }
    ok(label + ' (' + ROUNDS + ' courses) : ' + expected.length + ' tâches à chaque fois, source intacte, messages exacts', bad.length === 0, { echecs: bad.length, comptes: counts.join(','), premier: bad[0] });
  };
  const want = tasks => names(Object.values(tasks));
  // Semaine d'après : le report ne propage aucun doublon.
  const nextIsClean = async r => { if (r % 5) return null; await show(P[0], S1); await P[0].evaluate(() => MX.Pages.OrgResp._nextWeek({ initialize: true })); const d = await week(S2); return d.length === 7 && new Set(names(d)).size === 7 ? null : 'S+2 : ' + d.length; };

  const T = {
    1: async () => {
      await race('1.1 Deux responsables, « Dupliquer » en même temps', P.slice(0, 2), WEEKLY, [S0, S0], ['dup', 'dup'], want(WEEKLY()), nextIsClean);
      await race('1.2 … avec homonymes et tâches ponctuelles', P.slice(0, 2), MIXED, [S0, S0], ['dup', 'dup'], want(MIXED()));
    },
    2: () => race('2.1 Trois responsables, « Dupliquer » en même temps', P, MIXED, [S0, S0, S0], ['dup', 'dup', 'dup'], want(MIXED())),
    3: async () => {
      await race('3.1 « Dupliquer » et « Initialiser » en même temps', P.slice(0, 2), WEEKLY, [S0, S1], ['dup', 'init'], want(WEEKLY()), nextIsClean);
      await race('3.2 Deux « Dupliquer » et un « Initialiser »', P, WEEKLY, [S0, S0, S1], ['dup', 'dup', 'init'], want(WEEKLY()));
    },
    4: () => race('4.1 Deux appareils, « Initialiser » en même temps', P.slice(0, 2), WEEKLY, [S1, S1], ['init', 'init'], want(WEEKLY())),
    5: async () => {
      const n = [];
      for (let r = 0; r < ROUNDS; r++) {
        await setAll(MIXED()); await show(P[0], S0); await openDup(P[0]); await btn(P[0], 'Dupliquer', 2);
        const t = await toasts(P[0]); await P[0].waitForTimeout(400); const c = (await week(S1)).length;
        if (c !== 7 || !good(t)) n.push({ c, t });
      }
      ok('5.1 Double clic sur « Dupliquer » (' + ROUNDS + ' fois) : 7 tâches', n.length === 0, n);
      await show(P[0], S0); await openDup(P[0]); await btn(P[0], 'Dupliquer');
      const t = await toasts(P[0]);
      ok('5.2 Dupliquer de nouveau : rien ajouté, aucun faux succès', (await week(S1)).length === 7 && good(t) && !success(t) && /7 déjà présentes/.test(t[0][0]), t);
    },
    6: async () => {
      const p = P[0], before = async () => { await setAll(MIXED()); await show(p, S0); await openDup(p); };
      await before(); let k = 0; p.net = r => (k++ ? r.continue() : r.abort('connectionreset')); await btn(p, 'Dupliquer');
      let t = await toasts(p); free(P);
      ok('6.1 Coupure pendant l\'écriture, réseau revenu aussitôt : copie complète', (await week(S1)).length === 7 && good(t) && success(t), { k, t });
      await before(); p.net = r => r.abort('connectionreset'); await btn(p, 'Dupliquer'); t = await toasts(p, 60000);
      ok('6.2 Coupure persistante : rien d\'écrit, erreur annoncée, aucun succès', (await week(S1)).length === 0 && (await cfg(S1)) === null && t.some(x => x[1]) && !success(t), t);
      free(P); await show(p, S0); await openDup(p); await btn(p, 'Dupliquer'); t = await toasts(p);
      ok('8.1 Nouvelle tentative après l\'erreur : copie complète', (await week(S1)).length === 7 && JSON.stringify(names(await week(S1))) === JSON.stringify(want(MIXED())) && success(t), t);
      await before(); await p.context().setOffline(true); await btn(p, 'Dupliquer'); t = await toasts(p, 60000); await p.context().setOffline(false); await p.waitForTimeout(4000);
      ok('6.3 Hors ligne : aucun succès, aucune écriture tardive au retour du réseau', !success(t) && (await week(S1)).length === 0, t);
      await p.evaluate(() => { window.__t = []; }); await show(p, S0); await openDup(p); await btn(p, 'Dupliquer'); t = await toasts(p, 40000);
      ok('8.2 Reprise après le retour du réseau : copie complète', (await week(S1)).length === 7, t);
    },
    7: async () => {
      const bad = [];
      for (let r = 0; r < Math.min(5, ROUNDS); r++) {
        const p = P[0]; await setAll(MIXED()); await show(p, S0); await openDup(p);
        let k = 0; p.net = async rt => { if (k++) return rt.continue(); await rt.fetch(); return rt.abort('connectionreset'); };
        await btn(p, 'Dupliquer'); const t = await toasts(p, 40000); free(P); await p.waitForTimeout(300);
        const d = await week(S1); if (d.length !== 7 || !good(t)) bad.push({ n: d.length, t });
      }
      ok('7.1 Écriture appliquée mais réponse perdue : aucune copie en double, aucun message faux', bad.length === 0, bad);
    },
    9: async () => {
      const seen = { ['seed_' + S1 + '_c_R']: task('Ronde', { weekKey: S1, seedRoot: 'R', comment: 'fait lundi', assignedTo: ['Kevin'] }), perso: task('Réunion', { weekKey: S1, type: 'unique', dayId: 'jeudi' }), ['seed_' + S1 + '_d0']: task('Autre tâche au même identifiant', { weekKey: S1, type: 'unique', dayId: 'lundi' }) };
      const bad = [];
      for (let r = 0; r < ROUNDS; r++) {
        await setAll(Object.assign(WEEKLY(), seen)); const pre = canon(await week(S1));
        await Promise.all([show(P[0], S0), show(P[1], S0)]); await Promise.all(P.slice(0, 2).map(p => openDup(p))); if (r % 2) barrier(P.slice(0, 2));
        await Promise.all(P.slice(0, 2).map(p => btn(p, 'Dupliquer'))); const t = await Promise.all(P.slice(0, 2).map(p => toasts(p))); free(P);
        const d = await week(S1);
        if (canon(d.filter(x => seen[x._id])) !== pre || d.length !== 9 || d.filter(x => x.title === DEF[0].split('|')[0]).length !== 1) bad.push({ n: d.length, t, x: names(d) });
      }
      ok('9.1 Tâches déjà présentes jamais écrasées (même à l\'identifiant attendu), les autres copiées une fois', bad.length === 0, bad[0]);
      const rep = [];
      for (let r = 0; r < Math.min(6, ROUNDS); r++) {
        await setAll(Object.assign(MIXED(), { perso: seen.perso })); await Promise.all([show(P[0], S0), show(P[1], S0)]); await Promise.all(P.slice(0, 2).map(p => openDup(p, true))); if (r % 2) barrier(P.slice(0, 2));
        await Promise.all(P.slice(0, 2).map(p => btn(p, 'Dupliquer'))); await Promise.all(P.slice(0, 2).map(p => toasts(p))); free(P);
        if (JSON.stringify(names(await week(S1))) !== JSON.stringify(want(MIXED())) || (await week(S0)).length !== 7) rep.push(names(await week(S1)));
      }
      ok('9.2 « Remplacer » demandé par deux appareils en même temps : exactement la semaine source', rep.length === 0, rep[0]);
      const big = {}; for (let i = 0; i < 500; i++) big['b' + String(i).padStart(3, '0')] = task('Ronde ' + i, { type: 'unique', dayId: 'lundi', order: i });
      await setAll(big); await Promise.all([show(P[0], S0), show(P[1], S0)]); await Promise.all(P.slice(0, 2).map(p => openDup(p)));
      await Promise.all(P.slice(0, 2).map(p => btn(p, 'Dupliquer'))); const t = await Promise.all(P.slice(0, 2).map(p => toasts(p, 60000)));
      ok('9.3 500 tâches (plusieurs transactions), deux appareils : 500 copies, aucune perte', (await week(S1)).length === 500 && t.every(good), { n: (await week(S1)).length, t });
    },
    10: async () => {
      const closed = { [S1]: { closed: true, slotConfig: { lundi: ['matin'] } } }, keep = { perso: task('Réunion', { weekKey: S1, type: 'unique', dayId: 'jeudi' }) };
      const state = async () => canon(await week(S1)) + JSON.stringify(await cfg(S1));
      for (const replace of [false, true]) {
        await setAll(Object.assign(WEEKLY(), keep), closed); const pre = await state();
        await Promise.all([show(P[0], S0), show(P[1], S0), show(P[2], S1)]); await Promise.all(P.slice(0, 2).map(p => openDup(p, replace)));
        await Promise.all([btn(P[0], 'Dupliquer'), btn(P[1], 'Dupliquer'), init(P[2])]); const t = await Promise.all(P.map(p => toasts(p, 6000)));
        ok('10.' + (replace ? 2 : 1) + ' Semaine clôturée' + (replace ? ', option « Remplacer »' : '') + ' : intacte, aucun succès annoncé', (await state()) === pre && !t.some(success), t);
      }
      await setAll(WEEKLY()); await show(P[0], S0); await openDup(P[0]);
      let held; const h = new Promise(r => { held = r; }); let rel; const g = new Promise(r => { rel = r; }); let one = 0;
      P[0].net = async r => { if (!one++) { held(); await g; } return r.continue(); };
      await btn(P[0], 'Dupliquer'); await h; await adb.collection('org_config').doc(S1).set(closed[S1]); rel();
      const t = await toasts(P[0]); free(P);
      ok('10.3 Clôturée par un autre appareil PENDANT la duplication : aucune écriture', (await week(S1)).length === 0 && JSON.stringify(await cfg(S1)) === JSON.stringify(closed[S1]) && !success(t), { n: (await week(S1)).length, t });
    },
  };
  // Contrôle présent deux fois (affectations différentes) : 7 tâches, dont deux « EPI ».
  const TWICE = () => { const d = MIXED(); delete d.V2; d.K = task(DEF[2].split('|')[0], { category: 'stock', isDefault: true, dayId: 'mardi', assignedTo: ['Kevin'] }); return d; };
  T[11] = async () => {
    await race('11.1 Contrôle en double, deux « Dupliquer » en même temps', P.slice(0, 2), TWICE, [S0, S0], ['dup', 'dup'], want(TWICE()), async () => { const k = (await week(S1)).filter(d => d.dayId === 'mardi'); return k.length === 1 && String(k[0].assignedTo) === 'Kevin' ? null : k; });
    await race('11.2 … trois en même temps', P, TWICE, [S0, S0, S0], ['dup', 'dup', 'dup'], want(TWICE()));
    const same = {}; for (let i = 0; i < 500; i++) same['b' + i] = task('Ronde', { type: 'unique', dayId: 'lundi', order: i });
    await setAll(same); await show(P[0], S0); await openDup(P[0]); await btn(P[0], 'Dupliquer'); const t = await toasts(P[0], 60000);
    ok('11.3 500 tâches de même titre : toutes copiées, sans question en cours de route, nombre exact', (await week(S1)).length === 500 && /500 tâches copiées/.test(JSON.stringify(t)), { n: (await week(S1)).length, t });
  };
  T[12] = async () => { // Réseau MUET : ni réponse, ni erreur
    const p = P[0]; let held = [];
    for (const late of [false, true]) {
      await setAll(MIXED()); await show(p, S0); await openDup(p); held = []; p.net = r => { held.push(r); };
      const t0 = Date.now(); await btn(p, 'Dupliquer'); const t = await toasts(p, 40000); const s = Math.round((Date.now() - t0) / 1000);
      ok('12.' + (late ? 4 : 1) + ' Réseau muet : abandon annoncé en moins de 30 s, aucun succès', t.length === 1 && t[0][1] && /pas de réponse du réseau/.test(t[0][0]) && s < 30 && (await week(S1)).length === 0, { s, t });
      free(P);
      if (!late) {
        await openDup(p); await btn(p, 'Dupliquer'); const u = await toasts(p, 40000);
        ok('12.2 Relance SANS recharger la page : 7 tâches copiées', (await week(S1)).length === 7 && success(u) && /7 tâches copiées/.test(u[0][0]), u);
        const pre = canon(await week(S1)); const st = await Promise.all(held.map(r => r.fetch().then(x => x.status(), e => e.message))); await p.waitForTimeout(500);
        ok('12.3 Première écriture arrivant au serveur APRÈS la relance : refusée, rien en double ni réécrit', st.length >= 1 && st.every(x => x >= 400) && (await week(S1)).length === 7 && canon(await week(S1)) === pre, { st });
      } else {
        const st = await Promise.all(held.map(r => r.fetch().then(x => x.status(), e => e.message))); const n = (await week(S1)).length;
        await p.evaluate(() => { window.__t = []; }); await openDup(p); await btn(p, 'Dupliquer'); const u = await toasts(p, 40000);
        ok('12.5 Première écriture aboutie tardivement, puis relance : toujours 7, message exact', st.every(x => x === 200) && n === 7 && (await week(S1)).length === 7 && good(u) && /7 déjà présentes/.test(u[0][0]), { st, n, u });
      }
    }
    // TOUT le trafic Firestore muet (lectures comprises), puis réseau rétabli.
    await setAll(MIXED()); await show(p, S0); await openDup(p); p.mute = []; await btn(p, 'Dupliquer');
    const m = await toasts(p, 40000); const lost = p.mute; p.mute = null; await Promise.all(lost.map(r => r.abort('connectionreset').catch(() => {})));
    ok('12.8 Trafic entièrement muet : erreur annoncée, rien d\'écrit', m.some(x => x[1] && /pas de réponse/.test(x[0])) && !success(m) && (await week(S1)).length === 0, m);
    await p.evaluate(() => { window.__t = []; }); await openDup(p); await btn(p, 'Dupliquer'); const v = await toasts(p, 45000);
    ok('12.9 … retour du réseau et relance sans recharger : 7 tâches', (await week(S1)).length === 7 && success(v), v);
    await setAll(WEEKLY()); await show(p, S1); p.net = () => {}; await init(p); const t = await toasts(p, 40000); free(P);
    ok('12.6 « Initialiser », réseau muet : erreur annoncée, bouton de nouveau actif', t.some(x => x[1] && /pas de réponse/.test(x[0])) && await p.evaluate(() => { const b = document.querySelector('.or-init-btn'); return !!b && !b.disabled; }), t);
    await init(p); const u = await toasts(p, 40000);
    ok('12.7 … relance sans recharger : 7 tâches', (await week(S1)).length === 7 && success(u), u);
  };
  T[13] = async () => { // Occurrence récurrente validée, vraies écritures
    const make = () => Object.assign(MIXED(), { O: task('Tour quotidien', { type: 'unique', dayId: 'lundi', recurrence: 'daily', recurDays: null, recurMonthly: null, recurStart: null, recurEnd: null }) });
    await setAll(make()); await show(P[0], S0); await P[0].waitForTimeout(500);
    const id = await P[0].evaluate(() => MX.Pages.OrgResp._simpleApi().allPlanItems().find(t => t._recurOccurrence && t.dayId === 'mercredi').id);
    await P[0].evaluate(i => MX.Pages.OrgResp._quickValidate(i), id); await toasts(P[0]);
    const occ = (await week(S0)).filter(d => d.isException); const src = canon(await week(S0));
    await Promise.all([show(P[0], S0), show(P[1], S0)]); await Promise.all(P.slice(0, 2).map(p => openDup(p))); barrier(P.slice(0, 2));
    await Promise.all(P.slice(0, 2).map(p => btn(p, 'Dupliquer'))); const t = await Promise.all(P.slice(0, 2).map(p => toasts(p))); free(P);
    ok('13.1 Occurrence validée, puis deux « Dupliquer » en même temps : 7 tâches, aucune erreur', occ.length === 1 && occ[0].done === true && JSON.stringify(names(await week(S1))) === JSON.stringify(want(MIXED())) && t.every(good), { occ: occ.length, n: (await week(S1)).length, t });
    ok('13.2 Validation et série strictement inchangées', canon(await week(S0)) === src);
  };
  for (const k of Object.keys(T)) if (!ONLY.length || ONLY.includes(k)) await T[k]();
  ok('Z.1 Aucune erreur JavaScript', errs.length === 0, errs.slice(0, 3));
  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
