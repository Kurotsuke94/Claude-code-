// Test de bout en bout — règles Organisation Responsable (PR #6). La VRAIE
// application, avec de VRAIES sessions (jetons PIN signés par l'émulateur Auth),
// sous les règles candidates. Données et projet FICTIFS, émulateurs uniquement.
//
//   npx firebase emulators:exec --only firestore,auth --project demo-maintix-org \
//     "node tests/org_rules_app_e2e_test.js"
//
// La section 4 COMPTE les écritures de chaque opération groupée et simule le pire
// cas de Production (aucune mise en cache des lectures de règles) : toute
// transaction dépassant 20 lectures y est refusée, comme Firestore le ferait.
// APP_ROOT=… : autre version de l'application.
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
const OLD = !fs.readFileSync(path.join(ROOT, 'assets/js/pages/org-resp.js'), 'utf8').includes('_duplicateWeek');
const PORT = parseInt(process.env.TEST_PORT || '8841');
const PROJECT = process.env.TEST_PROJECT || 'demo-maintix-org';
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 700) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (240s)'); process.exit(1); }, 240000);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };
http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html'), f = path.join(ROOT, rel);
  if (!f.startsWith(ROOT) || rel.startsWith('/.git') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
}).listen(PORT, '127.0.0.1');

const wk = n => { const d = new Date(); d.setDate(d.getDate() + n * 7); const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7)); const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); return t.getUTCFullYear() + '_W' + String(Math.ceil(((t - y) / 864e5 + 1) / 7)).padStart(2, '0'); };
const S0 = wk(0), S1 = wk(1), TODAY = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'][new Date().getDay()];
const DEF = ['Contrôle carnets sécurité|sécurité', 'Vérification registre piscine|réglementaire', 'Contrôle stock EPI|stock', 'Contrôle affichages réglementaires|réglementaire', 'Vérification contrats prestataires|administratif', 'Contrôle chambres PMR|hébergement'];
const task = (title, x) => Object.assign({ title, description: '', category: 'autre', type: 'unique', isDefault: false, dayId: TODAY, slot: 'matin', weekKey: S0, order: 9, assignedTo: null, priority: 'normale', done: false, status: 'todo', createdBy: 'Resp' }, x);
const controls = () => DEF.reduce((o, d, i) => { o['def' + i] = task(d.split('|')[0], { category: d.split('|')[1], type: 'hebdomadaire', isDefault: true, dayId: null, slot: null, order: i }); return o; }, {});
const many = (n, p, x) => { const o = {}; for (let i = 0; i < n; i++) o[p + i] = task(p + ' ' + i, x); return o; };

(async () => {
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8090'; process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
  const rules = require('./firestore_rules_org_test.js').orgRules(process.env.MX_ORG_RULES === 'current');
  const put = await fetch('http://127.0.0.1:8090/emulator/v1/projects/' + PROJECT + ':securityRules', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: rules }] } }) });
  if (!put.ok) throw new Error('Règles non chargées dans l\'émulateur : ' + put.status);
  const admin = require(process.env.FIREBASE_ADMIN_REQUIRE_PATH || path.join(REPO, 'functions', 'node_modules', 'firebase-admin'));
  admin.initializeApp({ projectId: PROJECT }); const adb = admin.firestore();
  const USERS = { resp: ['Resp', 'responsable'], kevin: ['Kevin', 'technicien'] };
  const setAll = async tasks => {
    for (const c of ['org_tasks', 'org_config', 'org_templates']) { const q = await adb.collection(c).get(); const b = adb.batch(); q.docs.forEach(d => b.delete(d.ref)); await b.commit(); }
    for (const id in USERS) { await adb.doc('users/' + id).set({ name: USERS[id][0], role: USERS[id][1], rank: USERS[id][1] === 'responsable' ? 'responsable' : 'utilisateur' }); await adb.doc('users_private/' + id).set({ devices: { ['pinuser_' + id]: 1 } }); }
    await adb.doc('org_config/priorities').set({ levels: [{ id: 'haute', label: 'Haute', color: '#EF4444', order: 0 }, { id: 'normale', label: 'Normale', color: '#22C55E', order: 1 }] });
    const b = adb.batch(); for (const id in tasks) b.set(adb.doc('org_tasks/' + id), tasks[id]); await b.commit();
  };
  // Base déjà initialisée, comme dans une vraie installation : sans ce document,
  // l'application retente à chaque connexion de créer ses données de départ
  // (réservé à l'administrateur), d'où des refus étrangers à ce test.
  await adb.doc('config/week').set({ label: 'Semaine de test' });
  const week = async w => (await adb.collection('org_tasks').where('weekKey', '==', w).get()).docs.map(d => Object.assign({ _id: d.id }, d.data()));
  const get = async p => (await adb.doc(p).get()).data();

  const browser = await chromium.launch({ args: ['--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests'] });
  const b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const H = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  const open = async () => {
    const c = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' }), p = await c.newPage();
    p.commits = []; p.denied = []; p.strict = false;
    p.on('console', m => { if (/permission|insufficient/i.test(m.text())) p.denied.push(m.text().slice(0, 140)); });
    await c.route('**/*', async route => {
      const req = route.request(), u = new URL(req.url());
      if (u.hostname === 'content-firebaseappcheck.googleapis.com') { if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: H, body: '' }); const n = Math.floor(Date.now() / 1000); return route.fulfill({ status: 200, headers: H, contentType: 'application/json', body: JSON.stringify({ token: b64u({ alg: 'RS256' }) + '.' + b64u({ sub: 'x', iat: n, exp: n + 3600 }) + '.c2ln', ttl: '3600s' }) }); }
      if (u.hostname.endsWith('googleapis.com')) return route.abort();
      if (u.host === '127.0.0.1:' + PORT && u.pathname === '/assets/js/firebase-config.js') return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: fs.readFileSync(path.join(ROOT, 'assets/js/firebase-config.js'), 'utf8').split('maintix-c9dbd').join(PROJECT) });
      if (u.port === '8090' && req.method() === 'POST') {
        // Transactions (:commit) et lots (canal Write) : nombre d'écritures org_*.
        let body = req.postData() || ''; if (!/:commit/.test(u.pathname)) { try { body = decodeURIComponent(body.replace(/\+/g, ' ')); } catch (e) {} }
        const n = (body.match(/"(?:name|delete)":"[^"]*\/documents\/org_(?:tasks|config|templates)\//g) || []).length;
        if (n && !/batchGet|addTarget/.test(u.pathname + body)) {
          p.commits.push(n);
          if (p.strict && /:commit/.test(u.pathname) && n * 2 > 20) return route.fulfill({ status: 403, headers: H, contentType: 'application/json', body: JSON.stringify({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'Missing or insufficient permissions. (limite de 20 lectures simulée)' } }) });
        }
      }
      return route.continue();
    });
    await p.goto('http://127.0.0.1:' + PORT + '/index.html', { waitUntil: 'load' });
    await p.waitForFunction(() => window.MX && MX.Pages && MX.Pages.OrgResp && MX.showPage && MX.Auth); await p.waitForTimeout(4500);
    await p.evaluate(() => { window.__t = []; const t = MX.toast; MX.toast = function (m, e) { window.__t.push([String(m), !!e]); return t.apply(this, arguments); }; window.confirm = () => true; });
    return p;
  };
  const clean = p => p.evaluate(() => ['ver-modal-overlay', 'notif-onboard'].forEach(i => { const e = document.getElementById(i); if (e) e.remove(); }));
  // Même parcours que auth.js:confirmPin après verifyPin : jeton signé, puis profil.
  const login = async (p, id) => {
    const tk = await admin.auth().createCustomToken('pinuser_' + id, { role: USERS[id][1], userId: id });
    await p.evaluate(async ({ tk, u }) => { await auth.signInWithCustomToken(tk); MX.Auth.setCurrentUser(u); }, { tk, u: { id, name: USERS[id][0], role: USERS[id][1], rank: USERS[id][1] === 'responsable' ? 'responsable' : 'utilisateur' } });
    await p.waitForTimeout(2000); await clean(p); p.denied.length = 0;
  };
  const page = async (p, name) => { await p.evaluate(n => MX.showPage(n), name); await p.waitForTimeout(1500); await clean(p); await p.evaluate(() => { window.__t = []; }); };
  const btn = (p, l) => p.evaluate(l => { const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => x.textContent.trim() === l); if (b) b.click(); return !!b; }, l);
  const toasts = async (p, ms) => { const end = Date.now() + (ms || 12000); while (Date.now() < end) { if (await p.evaluate(() => window.__t.length)) { await p.waitForTimeout(150); return p.evaluate(() => window.__t.splice(0)); } await p.waitForTimeout(50); } return []; };
  const launch = async p => { await p.evaluate(() => MX.Pages.OrgResp._doLaunchWeek()); await btn(p, 'Lancer'); };
  const dup = async (p, replace) => { await p.evaluate(r => { MX.Pages.OrgResp.openDuplicateWeek(); document.getElementById('or-wdup-replace').checked = !!r; }, replace); await btn(p, 'Dupliquer'); };
  const good = t => t.length > 0 && !t.some(x => x[1]);

  // ════ 1. RESPONSABLE ════
  await setAll(Object.assign(controls(), { H: task('Ronde', { type: 'hebdomadaire', dayId: null }), V: task('Visite') }));
  const R = await open(); await login(R, 'resp'); await page(R, 'org-resp');
  ok('1.1 Planning ouvert, tâches lues, aucun refus', (await R.evaluate(() => document.querySelectorAll('#main-content .or-tc').length)) === 1 && R.denied.length === 0, R.denied);
  await R.evaluate(() => MX.Pages.OrgResp._quickValidate('V')); let t = await toasts(R);
  ok('1.2 Valider', good(t) && (await get('org_tasks/V')).doneBy === 'Resp', t);
  await R.evaluate(() => MX.Pages.OrgResp.unvalidate('V')); await toasts(R);
  await R.evaluate(d => MX.Pages.OrgResp.openTemplateSave(d), TODAY); await R.evaluate(() => { document.getElementById('or-tpl-name').value = 'Jour type'; }); await btn(R, 'Sauvegarder'); t = await toasts(R);
  const tpl = (await adb.collection('org_templates').get()).docs;
  ok('1.3 Enregistrer un modèle', good(t) && tpl.length === 1, t);
  await R.evaluate(id => MX.Pages.OrgResp._deleteTemplate(id), tpl[0].id); t = await toasts(R);
  ok('1.4 Supprimer un modèle', good(t) && (await adb.collection('org_templates').get()).size === 0, t);
  if (OLD) { await R.evaluate(() => MX.Pages.OrgResp._nextWeek()); await R.waitForTimeout(2500); } else { await launch(R); t = await toasts(R); }
  ok('1.5 Semaine suivante initialisée', (await week(S1)).length >= 6 && R.denied.length === 0, { n: (await week(S1)).length, t, refus: R.denied });
  await R.evaluate(() => MX.Pages.OrgResp._goToCurrentWeek()); await R.waitForTimeout(700);
  await R.evaluate(() => MX.Pages.OrgResp.openDelete('H')); await btn(R, 'Supprimer'); t = await toasts(R);
  ok('1.6 Supprimer une tâche', good(t) && !(await get('org_tasks/H')), t);
  await R.evaluate(() => MX.Pages.OrgResp.renderHistory()); await R.waitForTimeout(1200);
  ok('1.7 Historique lu, aucun refus de tout le parcours', R.denied.length === 0, R.denied);

  // ════ 2. TECHNICIEN ════
  await setAll({ mine: task('Tâche de Kevin', { assignedTo: 'Kevin' }), shared: task('Tâche partagée', { assignedTo: ['Jordan', 'Kevin'] }), other: task('Tâche de Jordan', { assignedTo: 'Jordan' }) });
  const K = await open(); await login(K, 'kevin'); await page(K, 'mes-missions'); await K.waitForTimeout(1500);
  ok('2.1 « Mes missions » : aucun refus sur org_tasks', !K.denied.some(x => /org/i.test(x)), K.denied);
  // La carte n'est affichée que si le technicien a un créneau ce jour-là
  // (interface existante) : on vérifie que la tâche est REÇUE, puis on appelle
  // les fonctions des boutons de l'écran.
  const cards = await K.evaluate(() => ({ nombre: (document.getElementById('main-content').innerText.match(/(\d+) missions?/) || [])[1], recues: ['mine', 'shared', 'other'].filter(id => { const s = document.getElementById('m-sub'); s.innerHTML = ''; MX.MM._quickComment('ot_' + id); const ok = s.textContent.includes('Tâche'); MX.closeModal(); return ok; }) }));
  ok('2.2 Sa tâche et la tâche partagée sont reçues par l\'écran, une fois chacune ; pas celle de Jordan', cards.nombre === '2' && JSON.stringify(cards.recues) === '["mine","shared"]', cards);
  await K.evaluate(() => MX.MM._doPostpone('ot_mine', 'soir')); const t1 = await toasts(K);
  await K.evaluate(() => { MX.MM._quickComment('ot_mine'); document.getElementById('tc-cmt-ta').value = 'Vu'; MX.MM._doQuickComment('ot_mine'); }); const t2 = await toasts(K);
  await K.evaluate(() => MX.MM._quickValidate('ot_mine')); const t3 = await toasts(K), d = await get('org_tasks/mine');
  ok('2.3 Boutons « Reporter », « Commenter », « Valider » : acceptés, rien d\'autre modifié', good(t1) && good(t2) && good(t3) && d.slot === 'soir' && d.comments.length === 1 && d.comments[0].by === 'Kevin' && d.done === true && d.doneBy === 'Kevin' && d.title === 'Tâche de Kevin' && d.assignedTo === 'Kevin', { t1, t2, t3, d });
  const api = await K.evaluate(async () => {
    const FV = firebase.firestore.FieldValue, T = db.collection('org_tasks'), r = {}; const go = async (k, f) => { try { await f(); r[k] = 'autorisé'; } catch (e) { r[k] = e.code; } };
    await go('valider la tâche partagée', () => T.doc('shared').update({ done: true, doneBy: 'Kevin', doneAt: FV.serverTimestamp() }));
    await go('valider pour Jordan', () => T.doc('other').update({ done: true, doneBy: 'Jordan', doneAt: FV.serverTimestamp() }));
    await go('changer le titre', () => T.doc('shared').update({ title: 'x' }));
    await go('se réaffecter une tâche', () => T.doc('other').update({ assignedTo: 'Kevin' }));
    await go('supprimer', () => T.doc('shared').delete()); await go('lire la configuration', () => db.collection('org_config').get({ source: 'server' })); await go('lire les modèles', () => db.collection('org_templates').get({ source: 'server' }));
    // Interface forcée en « responsable » depuis la console du navigateur.
    MX.state.currentUser = Object.assign({}, MX.state.currentUser, { role: 'responsable', rank: 'responsable' });
    await go('interface forcée : toute la semaine', () => T.where('weekKey', '>', '').get({ source: 'server' }));
    return r;
  });
  ok('2.4 Tâche partagée : validée en son nom', api['valider la tâche partagée'] === 'autorisé' && ((await get('org_tasks/shared')) || {}).doneBy === 'Kevin', api);
  ok('2.5 Tout le reste est refusé par le serveur, même interface forcée', Object.keys(api).filter(k => k !== 'valider la tâche partagée').every(k => api[k] === 'permission-denied'), api);

  // ════ 3. RÉVOCATION PENDANT LA SESSION ════
  await setAll({ V: task('Visite') }); await page(R, 'org-resp');
  await adb.doc('users/resp').update({ role: 'technicien', rank: 'utilisateur' }); await adb.doc('users_private/resp').set({ sessionsValidAfter: Math.floor(Date.now() / 1000) + 5 }, { merge: true });
  await R.evaluate(() => MX.Pages.OrgResp._quickValidate('V')); t = await toasts(R);
  ok('3.1 Responsable rétrogradé pendant sa session : écriture refusée, erreur affichée, donnée intacte', t.some(x => x[1]) && !t.some(x => /✓/.test(x[0])) && ((await get('org_tasks/V')) || {}).done === false, t);

  // ════ 4. GROS LOTS : écritures par envoi, puis pire cas sans cache ════
  if (!OLD) {
    const real = () => Object.assign(controls(), many(6, 'hebdo', { type: 'hebdomadaire', dayId: null }), many(14, 'visite', {}));
    const Q = await open(); await setAll(real()); await login(Q, 'resp');
    const run = async (label, tasks, act, strict) => { await setAll(tasks); await page(Q, 'org-resp'); Q.commits = []; Q.strict = !!strict; await act(Q); const t = await toasts(Q, 20000); Q.strict = false; await Q.waitForTimeout(300); return { label, max: Math.max(0, ...Q.commits), n: (await week(S1)).length, t }; };
    const rows = [];
    rows.push(await run('Initialiser (6 contrôles + 6 hebdomadaires)', real(), launch)); rows.push(await run('Dupliquer (26 tâches)', real(), p => dup(p)));
    rows.push(await run('Remplacer (20 par 26)', Object.assign(real(), many(20, 'ancienne', { weekKey: S1 })), p => dup(p, true)));
    rows.push(await run('Dupliquer (450 tâches)', many(450, 'v', {}), p => dup(p)));
    rows.forEach(r => console.log('INFO 4.1 ' + r.label + ' : ' + r.max + ' écritures dans le plus gros envoi → ' + r.max * 2 + ' lectures sans cache (limite 20)' + (r.max * 2 > 20 ? '  *** NON GARANTI ***' : '')));
    ok('4.2 Règles candidates, émulateur (limite NON appliquée) : opérations complètes', rows[0].n === 12 && rows[1].n === 26 && rows[2].n === 26 && rows[3].n === 450 && rows.every(r => good(r.t)), rows);
    const small = await run('petite', controls(), p => dup(p), true), big = await run('grosse', real(), p => dup(p), true), ini = await run('init', real(), launch, true);
    console.log('INFO 4.3 Pire cas sans cache : 6 tâches → ' + small.n + ' copiées ; 26 tâches → ' + big.n + ' copiées ; initialisation → ' + ini.n + ' créées');
    ok('4.4 Pire cas, jusqu\'à 9 tâches : accepté', small.n === 6 && good(small.t), small);
    if (big.n === 26) ok('4.5 Pire cas, 26 tâches : copie complète (application découpée en petits envois)', good(big.t) && big.max <= 10, big);
    else ok('4.5 Pire cas, 26 tâches : refus NET — rien d\'écrit, erreur annoncée, aucun faux succès', big.n === 0 && big.t.some(x => x[1]) && !big.t.some(x => /✓/.test(x[0])), big);
    ok('4.6 Pire cas, initialisation : tout ou rien, jamais de faux succès', (ini.n === 12 && good(ini.t)) || (ini.n === 0 && ini.t.some(x => x[1]) && !ini.t.some(x => /✓/.test(x[0]))), ini);
  }
  // ════ 5. TÂCHES INDIVIDUELLES ET PARTAGÉES (« Mes missions ») ════
  // Affectation en texte (anciennes tâches) ou en liste (formulaire actuel).
  if (!OLD) {
    const DAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'], OTHERDAY = DAYS[(new Date().getDay() + 1) % 7];
    const iso = (() => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); })();
    Object.assign(USERS, { paul: ['Paul', 'technicien'], jordan: ['Jordan', 'technicien'] });
    const DATA = { texte: ['Kevin'], liste: [['Kevin']], partagee: [['Jordan', 'Kevin']], autre: ['Jordan'], autres: [['Jordan', 'Paul']], approchant: ['Kevin Martin'], approchants: [['Kevin Martin']], personne: [null], vide: [[]],
      archivee: [['Kevin'], { archivedFromActive: true }], faite: [['Kevin'], { done: true, doneBy: 'Kevin' }], autrejour: [['Kevin'], { dayId: OTHERDAY }], semaine2: [['Kevin'], { weekKey: S1 }],
      serie: [['Kevin'], { recurrence: 'weekly', recurDays: [TODAY] }], serieB: [['Kevin'], { recurrence: 'daily' }], ['serieB_occ_' + iso]: [['Kevin'], { isException: true, seriesId: 'serieB', occurrenceDate: iso, deleted: false }],
      serieC: [['Kevin'], { recurrence: 'daily' }], ['serieC_occ_' + iso]: [['Kevin'], { isException: true, seriesId: 'serieC', occurrenceDate: iso, deleted: true }], resp: [['Resp']], respKevin: [['Resp', 'Kevin']] };
    const all = () => { const o = {}; for (const k in DATA) o[k] = task('T-' + k, Object.assign({ assignedTo: DATA[k][0] }, DATA[k][1])); return o; };
    // Tâches réellement présentes à l'écran (le bouton « Commenter » n'ouvre que celles-là).
    const seen = async p => { await p.waitForTimeout(900); return p.evaluate(ids => ids.filter(id => { const s = document.getElementById('m-sub'); s.innerHTML = ''; MX.MM._quickComment('ot_' + id); const r = s.textContent.includes('T-' + id); MX.closeModal(); return r; }).sort(), Object.keys(DATA)); };
    // Refus reçus par les écoutes de l'écran « Mes missions » ([MM]) ou visant org_*.
    const refused = p => p.denied.filter(x => /\[MM\]|org_/.test(x));
    const count = p => p.evaluate(() => (document.getElementById('main-content').innerText.match(/(\d+) missions?/) || [])[1]);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b.slice().sort());
    await setAll(all());
    const [K, R, U] = await Promise.all([open(), open(), open()]); await login(K, 'kevin'); await login(R, 'resp'); await login(U, 'paul');
    for (const p of [K, R, U]) await page(p, 'mes-missions');
    const MINE = ['texte', 'liste', 'partagee', 'faite', 'serie', 'serieB_occ_' + iso, 'respKevin'];
    let v = await seen(K); ok('5.1 Technicien : tâches en texte, en liste, partagées ; ni celles des autres, ni archivées, ni supprimées, ni autre jour/semaine, ni série en double', same(v, MINE), v);
    ok('5.2 … aucune écoute de l\'écran refusée', refused(K).length === 0, K.denied); console.log('INFO missions affichées : ' + await count(K));
    v = await seen(R); ok('5.3 Responsable affecté : seulement les siennes', same(v, ['resp', 'respKevin']) && refused(R).length === 0, { v, d: R.denied });
    v = await seen(U); ok('5.4 Peintre : seulement la sienne', same(v, ['autres']) && refused(U).length === 0, { v, d: U.denied });
    const act = async (p, js) => { await p.evaluate(() => { window.__t = []; }); await p.evaluate(js); return toasts(p); };
    let t = await act(K, "MX.MM._quickValidate('ot_partagee')"), d = await get('org_tasks/partagee'); ok('5.5 Valider la tâche partagée, en son nom', good(t) && d.done === true && d.doneBy === 'Kevin' && JSON.stringify(d.assignedTo) === '["Jordan","Kevin"]', { t, d });
    t = await act(K, "MX.MM._doPostpone('ot_liste','soir')"); ok('5.6 Reporter', good(t) && (await get('org_tasks/liste')).slot === 'soir', t);
    await K.waitForTimeout(500); t = await act(K, "MX.MM._doPostpone('ot_partagee','soir')"); ok('5.7 Reporter une tâche terminée : refus expliqué', t.length === 1 && t[0][1] && /déjà terminée/.test(t[0][0]) && (await get('org_tasks/partagee')).slot === 'matin', t);
    const say = (id, n) => act(K, "MX.MM._quickComment('ot_" + id + "'); document.getElementById('tc-cmt-ta').value = 'x'.repeat(" + n + "); MX.MM._doQuickComment('ot_" + id + "')");
    t = await say('liste', 2001); ok('5.8 Commentaire de 2001 caractères : refus expliqué, saisie conservée', t.length === 1 && t[0][1] && /trop long/.test(t[0][0]) && (await K.evaluate(() => document.getElementById('modal-bg').classList.contains('show') && document.getElementById('tc-cmt-ta').value.length === 2001)) && !(await get('org_tasks/liste')).comments, t);
    t = await say('liste', 2000); d = await get('org_tasks/liste'); ok('5.9 Commentaire de 2000 caractères : accepté, signé', good(t) && d.comments.length === 1 && d.comments[0].by === 'Kevin', t);
    const exc = 'serieB_occ_' + iso; t = await act(K, "MX.MM._quickValidate('ot_" + exc + "')"); ok('5.10 Valider l\'occurrence : la série d\'origine n\'est pas touchée', good(t) && (await get('org_tasks/' + exc)).done === true && (await get('org_tasks/serieB')).done === false, t);
    t = await act(R, "MX.MM._quickValidate('ot_respKevin')"); ok('5.11 Responsable affecté : valide', good(t) && (await get('org_tasks/respKevin')).doneBy === 'Resp', t);
    await adb.doc('org_tasks/texte').update({ assignedTo: ['Kevin'] }); v = await seen(K); ok('5.12 En direct, texte → liste : toujours une seule fois', same(v, MINE), v);
    await adb.doc('org_tasks/texte').update({ assignedTo: ['Paul'] }); v = await seen(K); const v2 = await seen(U); ok('5.13 En direct, réaffectée à Paul : disparaît chez Kevin, apparaît chez Paul', !v.includes('texte') && v2.includes('texte'), { v, v2 });
    await adb.doc('org_tasks/autre').update({ assignedTo: ['Jordan', 'Kevin'] }); v = await seen(K); ok('5.14 En direct, partage ajouté : apparaît', v.includes('autre'), v);
    await K.evaluate(() => MX.showPage('home')); await K.waitForTimeout(500); await page(K, 'mes-missions'); v = await seen(K); ok('5.15 Changement de page puis retour : même liste', v.includes('autre') && v.length === MINE.length, v);
    const fuite = await K.evaluate(async () => {
      const Q = firebase.firestore.Query.prototype, real = Q.onSnapshot, calls = [];
      Q.onSnapshot = function () { const c = { open: true }; calls.push(c); const u = real.apply(this, arguments); return () => { c.open = false; u(); }; };
      const MM = MX.Pages.MesMissions, wait = n => new Promise(r => setTimeout(r, n));
      MM._destroy(); MM.render(); await wait(1200); const opened = calls.length; MM._destroy(); const left = calls.filter(c => c.open).length;
      // Écoutes muettes : rien de l'ancienne session ne doit réapparaître.
      MM.render(); await wait(1200); MM._destroy(); let first = null; Q.onSnapshot = function (cb) { if (!first && /org_tasks/.test(String(this._delegate && this._delegate._query && this._delegate._query.path))) { first = cb; } return () => {}; };
      MM.render(); await wait(200); if (first) first({ docs: [] }); await wait(200); const s = document.getElementById('m-sub'); s.innerHTML = ''; MX.MM._quickComment('ot_liste'); const stale = s.textContent.includes('T-liste'); MX.closeModal();
      Q.onSnapshot = real; MM._destroy(); MM.render(); await wait(800); return { opened, left, prise: !!first, stale };
    });
    ok('5.16 Fermeture de l\'écran : toutes les écoutes sont fermées', fuite.opened >= 6 && fuite.left === 0, fuite);
    ok('5.17 … et aucune tâche de l\'ancienne session ne reste en mémoire', fuite.prise && !fuite.stale, fuite);
    // Côté serveur, hors interface : le technicien ne peut consulter aucune tâche d'un autre.
    const spy = await K.evaluate(async () => {
      const T = db.collection('org_tasks'), S = { source: 'server' }, r = {}, go = async (k, f) => { try { await f(); r[k] = 'autorisé'; } catch (e) { r[k] = e.code; } };
      for (const id of ['autres', 'approchant', 'approchants', 'personne', 'vide', 'resp']) await go('lire « ' + id + ' »', () => T.doc(id).get(S));
      await go('tâches de Jordan (texte)', () => T.where('assignedTo', '==', 'Jordan').get(S)); await go('tâches de Jordan (liste)', () => T.where('assignedTo', 'array-contains', 'Jordan').get(S));
      await go('toutes les tâches', () => T.get(S)); await go('mes tâches', () => T.where('assignedTo', 'array-contains', 'Kevin').get(S)); return r;
    });
    ok('5.18 Technicien : aucune tâche d\'un autre consultable, même hors de l\'écran ; les siennes oui', Object.keys(spy).length === 10 && Object.keys(spy).every(k => spy[k] === (k === 'mes tâches' ? 'autorisé' : 'permission-denied')), spy);
    await K.evaluate(() => MX.Auth.clearCurrentUser()); await K.waitForTimeout(3500); await login(K, 'jordan'); await page(K, 'mes-missions'); v = await seen(K); ok('5.19 Autre utilisateur sur le même appareil : plus rien de Kevin', same(v, ['autre', 'autres', 'partagee']), v);
  }
  await browser.close();
  console.log('\n' + (OLD ? '[ANCIENNE VERSION] ' : '') + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
