// Test de bout en bout — Organisation Responsable : écritures groupées par LOTS
// de 9 au plus, rejouables. La VRAIE application (vrai SDK), de VRAIES sessions
// PIN signées par l'émulateur Auth, sous les règles CANDIDATES (en mémoire).
// Émulateurs uniquement, données et projet FICTIFS.
//
//   npx firebase emulators:exec --only firestore,auth --project demo-maintix-lots \
//     "node tests/org_resp_lots_e2e_test.js"
//
// LIMITE DE CE TEST : l'émulateur n'applique PAS la limite de 20 lectures de
// règles par envoi. Le test COMPTE donc lui-même les écritures (vérifications de
// transaction comprises) et refuse tout envoi qui ferait plus de 20 lectures à
// raison de 2 par écriture. C'est un calcul prudent, pas une mesure de Production.
//
// Au-delà des opérations : entretemps, differents, abandon, modifiee, vide,
// relance, identifiants, rapide, messages, lent, veille, expiration (2 min
// réelles), jeton, horloge, trois ; et, protection par protection : invalides,
// definitif, delais, fins, inactif, ecran, contenu, initialisation, comptage.
// La suite ENTIÈRE dépasse la limite globale de 420 s : la lancer par groupes (OPS).
// OPS=semaine,jour : opérations à tester ; ROUNDS : courses entre deux appareils.
// APP_ROOT=… : autre version de l'application (comparaison).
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
const PORT = parseInt(process.env.TEST_PORT || '8861');
const PROJECT = process.env.TEST_PROJECT || 'demo-maintix-lots';
const ONLY = (process.env.OPS || '').split(',').filter(Boolean);
const ROUNDS = parseInt(process.env.ROUNDS || '6');
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra).slice(0, 800) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (420s)'); process.exit(1); }, 420000);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.svg': 'image/svg+xml' };
http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html'), f = path.join(ROOT, rel);
  if (!f.startsWith(ROOT) || rel.startsWith('/.git') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
}).listen(PORT, '127.0.0.1');

const wk = n => { const d = new Date(); d.setDate(d.getDate() + n * 7); const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7)); const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); return t.getUTCFullYear() + '_W' + String(Math.ceil(((t - y) / 864e5 + 1) / 7)).padStart(2, '0'); };
const S0 = wk(0), S1 = wk(1);
const DEF = ['Contrôle carnets sécurité|sécurité', 'Vérification registre piscine|réglementaire', 'Contrôle stock EPI|stock', 'Contrôle affichages réglementaires|réglementaire', 'Vérification contrats prestataires|administratif', 'Contrôle chambres PMR|hébergement'];
const task = (title, x) => Object.assign({ title, description: '', category: 'autre', type: 'unique', isDefault: false, dayId: 'lundi', slot: 'matin', weekKey: S0, order: 9, assignedTo: ['Alban'], priority: 'haute', done: false, status: 'todo', createdBy: 'Alban' }, x);
// n tâches, dont deux HOMONYMES (descriptions différentes) : aucune ne doit se perdre.
const many = (n, p, x) => { const o = {}; for (let i = 0; i < n; i++) o[p + String(i).padStart(3, '0')] = task('Ronde ' + p + (i === 1 ? 0 : i), Object.assign({ order: i, description: 'n' + i }, x)); return o; };
const defaults = () => DEF.reduce((o, d, i) => { o['def' + i] = task(d.split('|')[0], { category: d.split('|')[1], type: 'hebdomadaire', isDefault: true, dayId: null, slot: null, order: i }); return o; }, {});

(async () => {
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8090'; process.env.FIREBASE_AUTH_EMULATOR_HOST = '127.0.0.1:9099';
  const rules = require('./firestore_rules_org_test.js').orgRules(false);
  const put = await fetch('http://127.0.0.1:8090/emulator/v1/projects/' + PROJECT + ':securityRules', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rules: { files: [{ name: 'firestore.rules', content: rules }] } }) });
  if (!put.ok) throw new Error('Règles non chargées : ' + put.status);
  const admin = require(process.env.FIREBASE_ADMIN_REQUIRE_PATH || path.join(REPO, 'functions', 'node_modules', 'firebase-admin'));
  admin.initializeApp({ projectId: PROJECT }); const adb = admin.firestore();
  for (const id of ['r1', 'r2']) { await adb.doc('users/' + id).set({ name: id, role: 'responsable', rank: 'responsable' }); await adb.doc('users_private/' + id).set({ devices: { ['pinuser_' + id]: 1 } }); }
  const setAll = async (tasks, tpl) => {
    for (const c of ['org_tasks', 'org_config', 'org_templates']) { const q = (await adb.collection(c).get()).docs; for (let i = 0; i < q.length; i += 400) { const b = adb.batch(); q.slice(i, i + 400).forEach(d => b.delete(d.ref)); await b.commit(); } }
    await adb.doc('org_config/priorities').set({ levels: [{ id: 'haute', label: 'Haute', color: '#EF4444', order: 0 }, { id: 'normale', label: 'Normale', color: '#22C55E', order: 1 }] });
    if (tpl) await adb.doc('org_templates/T').set(tpl);
    const ids = Object.keys(tasks); for (let i = 0; i < ids.length; i += 400) { const b = adb.batch(); ids.slice(i, i + 400).forEach(id => b.set(adb.doc('org_tasks/' + id), tasks[id])); await b.commit(); }
  };
  const all = async () => (await adb.collection('org_tasks').get()).docs.map(d => Object.assign({ _id: d.id }, d.data()));
  const cfg = async w => (await adb.doc('org_config/' + w).get()).data() || {};

  const browser = await chromium.launch({ args: ['--disable-features=LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests'] });
  const errs = [], b64u = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const H = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  const open = async id => {
    const c = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' }), p = await c.newPage(); p.id = id;
    p.sizes = []; p.lot = 0; p.fault = null; p.gate = null; p.slow = 0; p.down = false; p.finish = null;
    p.on('pageerror', e => errs.push(e.message));
    await c.route('**/*', async route => {
      const req = route.request(), u = new URL(req.url());
      if (u.hostname === 'content-firebaseappcheck.googleapis.com') { if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: H, body: '' }); const n = Math.floor(Date.now() / 1000); return route.fulfill({ status: 200, headers: H, contentType: 'application/json', body: JSON.stringify({ token: b64u({ alg: 'RS256' }) + '.' + b64u({ sub: 'x', iat: n, exp: n + 3600 }) + '.c2ln', ttl: '3600s' }) }); }
      if (u.hostname.endsWith('googleapis.com')) return route.abort();
      if (u.host === '127.0.0.1:' + PORT && u.pathname === '/assets/js/firebase-config.js') return route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: fs.readFileSync(path.join(ROOT, 'assets/js/firebase-config.js'), 'utf8').split('maintix-c9dbd').join(PROJECT) });
      if (u.port === '8090' && req.method() === 'POST') {
        let body = req.postData() || ''; const commit = /:commit/.test(u.pathname);
        if (!commit) { try { body = decodeURIComponent(body.replace(/\+/g, ' ')); } catch (e) {} }
        // name (écriture), delete, verify (document lu dans la transaction).
        const n = /batchGet|addTarget/.test(u.pathname + body) ? 0 : (body.match(/"(?:name|delete|verify)":"[^"]*\/documents\/org_(?:tasks|config|templates)\//g) || []).length;
        if (n) {
          p.sizes.push(n);
          if (commit && n * 2 > 20) return route.fulfill({ status: 403, headers: H, contentType: 'application/json', body: JSON.stringify({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'limite de 20 lectures (simulée)' } }) });
          if (commit && p.down) return route.abort('connectionreset'); // réseau coupé
          // Seuls les lots de tâches sont numérotés (ni la libération, ni une relecture).
          if (commit && p.finish && /slotConfig/.test(body)) await p.finish();
          if (commit && /"(?:name|delete)":"[^"]*\/documents\/org_tasks\//.test(body)) {
            p.lot++;
            if (p.gate) await p.gate(p.lot);
            if (p.fault) { const f = p.fault(p.lot); if (f === 'coupe') { p.down = true; return route.abort('connectionreset'); } if (f === 'perdue') { await route.fetch(); return route.abort('connectionreset'); } }
          }
        }
      }
      if (p.slow && u.port === '8090' && req.method() === 'GET') await new Promise(x => setTimeout(x, p.slow)); // temps réel en retard
      return route.continue();
    });
    await p.goto('http://127.0.0.1:' + PORT + '/index.html', { waitUntil: 'load' });
    await p.waitForFunction(() => window.MX && MX.Pages && MX.Pages.OrgResp && MX.showPage && MX.Auth); await p.waitForTimeout(4500);
    const tk = await admin.auth().createCustomToken('pinuser_' + id, { role: 'responsable', userId: id });
    await p.evaluate(async ({ tk, id }) => { window.__t = []; const t = MX.toast; MX.toast = function (m, e) { window.__t.push([String(m), !!e]); return t.apply(this, arguments); }; window.confirm = () => true; await auth.signInWithCustomToken(tk); MX.Auth.setCurrentUser({ id, name: id, role: 'responsable', rank: 'responsable' }); }, { tk, id });
    await p.waitForTimeout(1500); return p;
  };
  // La page a-t-elle REÇU l'état actuel de la base ? (un délai fixe ne suffit pas sur un
  // poste chargé). Préalable du test : s'il n'est pas atteint, c'est un échec.
  const synced = async p => {
    const w = await p.evaluate(() => MX.Pages.OrgResp._simpleApi().weekKey), brief = (l, c) => JSON.stringify([l.map(d => JSON.stringify([d._id, d.title, d.dayId, d.slot, !!d.done, d.doneBy || null])).sort(), Object.entries(c.busy || {}).map(([k, b]) => [k, b && b.token, b && b.at ? b.at.toMillis() : null]).sort(), Object.entries(c.busyGen || {}).sort(), c.slotConfig || null]);
    for (let i = 0; i < 150; i++) {
      const want = brief((await all()).filter(x => x.weekKey === w), await cfg(w));
      const got = await p.evaluate(async ([w, src]) => { const f = firebase.firestore(), o = { source: 'cache' }, q = await f.collection('org_tasks').where('weekKey', '==', w).get(o), c = await f.doc('org_config/' + w).get(o).then(s => s.data() || {}, () => ({})); return (0, eval)(src)(q.docs.map(d => Object.assign({ _id: d.id }, d.data())), c); }, [w, '(' + brief + ')']);
      if (got === want) return; await p.waitForTimeout(100);
    }
    ok('préalable : écran à jour en moins de 15 s', false, w);
  };
  const show = async (p, w) => {
    p.fault = null; p.gate = null; p.down = false;
    await p.evaluate(() => { ['ver-modal-overlay', 'notif-onboard'].forEach(i => { const e = document.getElementById(i); if (e) e.remove(); }); MX.closeModal(); MX.showPage('org-resp'); MX.Pages.OrgResp._goToCurrentWeek(); });
    if (w === S1) await p.evaluate(() => MX.Pages.OrgResp._nextWeek());
    await p.waitForFunction(k => MX.state.currentPage === 'org-resp' && MX.Pages.OrgResp._simpleApi().weekKey === k, w); await synced(p); await p.waitForTimeout(600);
    await p.evaluate(() => { window.__t = []; }); p.sizes = []; p.lot = 0;
  };
  const click = (p, label, n) => p.evaluate(([l, n]) => { const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => x.textContent.trim() === l); for (let i = 0; b && i < n; i++) b.click(); return !!b; }, [label, n || 1]);
  const toasts = async (p, ms) => { const end = Date.now() + (ms || 60000); while (Date.now() < end) { if (await p.evaluate(() => window.__t.length)) { await p.waitForTimeout(150); return p.evaluate(() => window.__t.splice(0)); } await p.waitForTimeout(50); } return []; };
  const P = [await open('r1'), await open('r2')];
  const heal = p => { p.fault = null; p.down = false; }; // réseau rétabli
  // Vieillit les réservations inscrites (évite d'attendre ; l'expiration RÉELLE est
  // testée à part, voir « veille »).
  const age = async s => { for (const w of [S0, S1]) { const b = (await cfg(w)).busy || {}, u = {}; Object.keys(b).forEach(k => { if (b[k] && b[k].token) u[k] = { at: new Date(Date.now() - s * 1000) }; }); if (Object.keys(u).length) await adb.doc('org_config/' + w).set({ busy: u }, { merge: true }); } await synced(P[1]); };
  const good = t => t.length > 0 && !t.some(x => x[1]);
  const bad  = t => t.some(x => x[1]) && !t.some(x => /✓/.test(x[0]) || (!x[1] && /vidé|réinitialis/i.test(x[0])));
  const O = 'MX.Pages.OrgResp';
  const set = (p, js) => p.evaluate(js);

  // ── Opérations : données, geste, état attendu ──
  // want(n) : titres|description attendus ; got(docs) : ceux de la destination.
  const key = d => d.title + '|' + (d.description || '');
  const src = n => many(n, 's');
  const wantCopy = n => Object.values(src(n)).map(key).sort();
  const olds = x => many(12, 'a', x);
  const OPS = {
    semaine: { week: S0, data: n => src(n), open: (p) => set(p, `${O}.openDuplicateWeek()`), label: 'Dupliquer', got: d => d.filter(t => t.weekKey === S1), want: wantCopy, src: d => d.filter(t => t.weekKey === S0) },
    'semaine-remplacer': { week: S0, replace: true, data: n => Object.assign(src(n), olds({ weekKey: S1, dayId: 'jeudi' })), open: p => set(p, `${O}.openDuplicateWeek(); document.getElementById('or-wdup-replace').checked = true;`), label: 'Dupliquer', got: d => d.filter(t => t.weekKey === S1), want: wantCopy, src: d => d.filter(t => t.weekKey === S0) },
    jour: { week: S0, data: n => src(n), open: p => set(p, `${O}.openDuplicateDay('lundi'); document.getElementById('or-dup-dst').value = 'mardi';`), label: 'Dupliquer', got: d => d.filter(t => t.dayId === 'mardi'), want: wantCopy, src: d => d.filter(t => t.dayId === 'lundi') },
    'jour-remplacer': { week: S0, replace: true, data: n => Object.assign(src(n), olds({ dayId: 'mardi' })), open: p => set(p, `${O}.openDuplicateDay('lundi'); document.getElementById('or-dup-dst').value = 'mardi'; document.getElementById('or-dup-replace').checked = true;`), label: 'Dupliquer', got: d => d.filter(t => t.dayId === 'mardi'), want: wantCopy, src: d => d.filter(t => t.dayId === 'lundi') },
    creneau: { week: S0, data: n => src(n), open: p => set(p, `${O}.openDuplicateSlot('lundi','matin'); document.getElementById('or-sdup-dst').value = 'mardi:soir';`), label: 'Dupliquer', got: d => d.filter(t => t.dayId === 'mardi'), want: wantCopy, src: d => d.filter(t => t.dayId === 'lundi') },
    'creneau-remplacer': { week: S0, replace: true, data: n => Object.assign(src(n), olds({ dayId: 'mardi', slot: 'soir' })), open: p => set(p, `${O}.openDuplicateSlot('lundi','matin'); document.getElementById('or-sdup-dst').value = 'mardi:soir'; document.getElementById('or-sdup-replace').checked = true;`), label: 'Dupliquer', got: d => d.filter(t => t.dayId === 'mardi'), want: wantCopy, src: d => d.filter(t => t.dayId === 'lundi') },
    modele: { week: S0, data: () => ({}), tpl: n => ({ name: 'Type', tasks: Object.values(src(n)) }), open: p => set(p, `${O}.openTemplateApply('mardi'); document.getElementById('or-tpl-sel').value = 'T';`), label: 'Appliquer', got: d => d.filter(t => t.dayId === 'mardi'), want: wantCopy },
    'modele-remplacer': { week: S0, replace: true, data: () => olds({ dayId: 'mardi' }), tpl: n => ({ name: 'Type', tasks: Object.values(src(n)) }), open: p => set(p, `${O}.openTemplateApply('mardi'); document.getElementById('or-tpl-sel').value = 'T'; document.getElementById('or-tpl-replace').checked = true;`), label: 'Appliquer', got: d => d.filter(t => t.dayId === 'mardi'), want: wantCopy },
    vider: { week: S0, removes: true, data: n => Object.assign(many(n, 's', { type: 'hebdomadaire' }), many(3, 'k', { slot: 'soir' })), open: p => set(p, `${O}._clearSlot('lundi','matin')`), label: 'Vider', got: d => d.filter(t => t.slot === 'matin'), want: () => [], src: d => d.filter(t => t.slot === 'soir') },
    'reinitialiser-creneau': { week: S0, removes: true, data: n => Object.assign(many(n, 's', { type: 'hebdomadaire' }), many(3, 'k', { slot: 'soir' })), open: p => set(p, `${O}._resetSlot('lundi','matin')`), label: 'Réinitialiser', got: d => d.filter(t => t.slot === 'matin'), want: () => [], src: d => d.filter(t => t.slot === 'soir') },
    validations: { week: S0, removes: true, data: n => many(n, 's', { done: true, status: 'done', doneBy: 'Kevin', doneAt: new Date(1e12), comment: 'fait' }), open: p => set(p, `${O}._doResetValidations()`), label: 'Réinitialiser', got: d => d.filter(t => t.done || t.doneBy || t.comment), want: () => [], keep: n => n },
    initialiser: { week: S1, init: true, data: n => Object.assign(defaults(), many(Math.max(0, n - 6), 's', { type: 'hebdomadaire', dayId: null, slot: null })), open: async () => {}, act: p => set(p, `void ${O}._initWeek()`), got: d => d.filter(t => t.weekKey === S1), want: n => Object.values(OPS.initialiser.data(n)).map(key).sort(), src: d => d.filter(t => t.weekKey === S0) },
  };
  const canon = l => JSON.stringify(l.map(d => JSON.stringify(d, Object.keys(d).sort())).sort());
  const prep = async (o, n, pages) => { await setAll(o.data(n), o.tpl && o.tpl(n)); for (const p of pages) { await show(p, o.week); /* écran à jour (et non le cache local) */ if (o.init) await p.waitForSelector('.or-init-btn', { state: 'attached' }); } return o.src ? canon(o.src(await all())) : null; };
  const fire = async (o, p, times) => { if (o.act) { for (let i = 0; i < (times || 1); i++) await o.act(p); } else { await o.open(p); await click(p, o.label, times); } };
  const verdict = async (o, n, before) => {
    const d = await all(), g = o.got(d).map(key).sort(), w = o.want(n), why = [];
    if (JSON.stringify(g) !== JSON.stringify(w)) why.push({ attendu: w.length, obtenu: g.length, distinct: new Set(g).size });
    if (before && canon(o.src(d)) !== before) why.push('source ou tâches voisines modifiées');
    if (o.keep && d.length !== o.keep(n)) why.push('tâches perdues : ' + d.length);
    if (o.init && !(await cfg(S1)).seed) why.push('marqueur absent');
    return why;
  };
  const max = p => Math.max(0, ...p.sizes);

  for (const name of Object.keys(OPS)) {
    if (ONLY.length && !ONLY.includes(name)) continue;
    const o = OPS[name], [A, B] = P; let t, why, before;
    console.log('\n--- ' + name + ' ---');
    // 1 à 4. Tailles : moins de 9, 9, 10, plusieurs dizaines, plusieurs centaines.
    for (const n of [7, 9, 10, 30, 300]) {
      before = await prep(o, n, [A]); await fire(o, A); t = await toasts(A); why = await verdict(o, n, before);
      ok(name + ' ' + n + ' tâches : complet, ' + max(A) + ' écritures au plus par envoi, message exact', why.length === 0 && good(t) && max(A) <= 9, { why, t, max: max(A) });
      if (n === 30 || n === 10) { // 8, 11. Même opération relancée.
        if (!o.removes) { await show(A, o.week); await fire(o, A); t = await toasts(A); why = await verdict(o, n, before); ok(name + ' ' + n + ' : relance complète, aucun doublon', why.length === 0 && good(t), { why, t }); }
      }
    }
    const N = 30;
    // 5. Lot ENREGISTRÉ, réponse perdue (une fois, au 2e envoi).
    before = await prep(o, N, [A]); A.fault = k => k === 2 ? 'perdue' : null; await fire(o, A); t = await toasts(A); why = await verdict(o, N, before);
    ok(name + ' : réponse perdue après enregistrement du 2e lot → complet, sans doublon', why.length === 0 && good(t), { why, t });
    // 6, 7. Coupure AVANT tout enregistrement, puis relance.
    before = await prep(o, N, [A]); const pre = canon(await all()); A.fault = () => 'coupe'; await fire(o, A); t = await toasts(A);
    ok(name + ' : coupure avant le 1er lot → rien d\'écrit, échec annoncé', canon(await all()) === pre && bad(t), t);
    heal(A); await A.evaluate(() => { window.__t = []; }); await fire(o, A); t = await toasts(A); why = await verdict(o, N, before);
    ok(name + ' : … relance sans recharger → complet', why.length === 0 && good(t), { why, t });
    // 7, 12 à 15. Interruption à mi-parcours, autre appareil pour terminer.
    before = await prep(o, N, [A, B]); A.fault = k => k > 2 ? 'coupe' : null; await fire(o, A); t = await toasts(A);
    let d = await all(), g = o.got(d);
    { // Le nombre annoncé est comparé à l'état RÉEL de la base.
      const m = /(\d+) sur (\d+) (?:créée|supprimée|réinitialisée)/.exec(t.map(x => x[0]).join(' ')), realNew = o.removes ? N - o.got(d).length : o.init ? g.length : d.filter(x => x.copiedFrom && x.weekKey === (o === OPS.semaine || o === OPS['semaine-remplacer'] ? S1 : S0)).length;
      ok(name + ' : … nombre annoncé = nombre réellement en base (' + realNew + ')', !!m && +m[1] === realNew && realNew > 0 && realNew < N, { t, realNew });
    }
    ok(name + ' : interrompu après 2 lots → échec annoncé avec le nombre enregistré, aucun faux succès', bad(t) && /incomplète, .*\d+ sur \d+ (créée|supprimée|réinitialisée|ancienne)/.test(t.map(x => x[0]).join(' ')), t);
    if (o.replace) ok(name + ' : … AUCUNE ancienne tâche supprimée tant que les nouvelles ne sont pas toutes là', d.filter(x => /^Ronde a/.test(x.title)).length === 12, d.length);
    if (o.init) ok(name + ' : … ni marqueur ni contrôle par défaut : la semaine reste « non initialisée »', !(await cfg(S1)).seed && !g.some(x => x.isDefault) && g.length > 0 && await A.evaluate(() => !!document.querySelector('.or-init-btn')), g.length);
    if (before) ok(name + ' : … source et tâches voisines intactes', canon(o.src(d)) === before);
    if (!o.init) { // Juste après, un autre appareil ne peut pas savoir si le premier est encore actif.
      const st0 = canon(await all()); await show(B, o.week); await fire(o, B); t = await toasts(B);
      ok(name + ' : … autre appareil aussitôt → pas lancée deux fois, message clair, rien modifié', /déjà en cours sur un autre appareil/.test(t[0][0]) && !/✓/.test(t[0][0]) && canon(await all()) === st0, t);
      await age(40);
    }
    await show(B, o.week); await fire(o, B); t = await toasts(B); why = await verdict(o, N, before);
    ok(name + ' : … terminé depuis un AUTRE appareil, sans doublon ni perte', why.length === 0 && good(t), { why, t });
    if (o.replace) { // Interruption PENDANT la suppression des anciennes.
      before = await prep(o, N, [A]); A.fault = k => k > 5 ? 'coupe' : null; await fire(o, A); t = await toasts(A); d = await all(); g = o.got(d).map(key);
      const left = g.filter(x => /^Ronde a/.test(x)).length;
      ok(name + ' : coupé pendant la suppression → les 30 nouvelles présentes, ' + left + ' anciennes encore là, échec annoncé', wantCopy(N).every(x => g.includes(x)) && left > 0 && left < 12 && bad(t), { t, left });
      heal(A); await show(A, o.week); await fire(o, A); t = await toasts(A); why = await verdict(o, N, before); ok(name + ' : … relance → exactement les nouvelles', why.length === 0 && good(t), { why, t });
    }
    // 10. Double clic.
    before = await prep(o, N, [A]); await fire(o, A, 2); t = await toasts(A); await A.waitForTimeout(700); why = await verdict(o, N, before);
    ok(name + ' : double clic → une seule opération', why.length === 0 && good(t), { why, t });
    // 9. Deux appareils en même temps, premiers envois retenus puis libérés ensemble.
    const ko = [];
    for (let r = 0; r < ROUNDS; r++) {
      before = await prep(o, N, P); if (!o.act) for (const p of P) await o.open(p);
      if (r % 2) { let c = 0, go; const gate = new Promise(x => { go = x; }); P.forEach(p => { p.gate = async k => { if (k === 1) { if (++c === 2) go(); await Promise.race([gate, new Promise(x => setTimeout(x, 3000))]); } }; }); }
      await Promise.all(P.map(p => o.act ? o.act(p) : click(p, o.label))); const tt = await Promise.all(P.map(p => toasts(p))); P.forEach(p => { p.gate = null; });
      why = await verdict(o, N, before); if (why.length || !tt.some(good) || !tt.every(z => good(z) || /Rien n'a été modifié|Aucune modification confirmée/.test(z.map(q => q[0]).join())) || max(A) > 9 || max(B) > 9) ko.push({ r, why, tt, max: [max(A), max(B)] });
    }
    ok(name + ' : deux appareils en même temps (' + ROUNDS + ' courses) → ni doublon ni perte', ko.length === 0, ko[0]);
  }

  const on = k => !ONLY.length || ONLY.includes(k);
  const D = { // gestes vers MARDI, tous différents
    lundi:    { tasks: () => many(30, 's'), mark: /^Ronde s/, n: 30, open: p => set(p, `${O}.openDuplicateDay('lundi'); document.getElementById('or-dup-dst').value = 'mardi'; document.getElementById('or-dup-replace').checked = true;`), label: 'Dupliquer' },
    mercredi: { tasks: () => many(30, 'm', { dayId: 'mercredi' }), mark: /^Ronde m/, n: 30, open: p => set(p, `${O}.openDuplicateDay('mercredi'); document.getElementById('or-dup-dst').value = 'mardi'; document.getElementById('or-dup-replace').checked = true;`), label: 'Dupliquer' },
    ajout:    { tasks: () => many(30, 'j', { dayId: 'jeudi' }), mark: /^Ronde j/, n: 30, open: p => set(p, `${O}.openDuplicateDay('jeudi'); document.getElementById('or-dup-dst').value = 'mardi';`), label: 'Dupliquer' },
    modele:   { tasks: () => ({}), tpl: { name: 'Type', tasks: Object.values(many(30, 't')) }, mark: /^Ronde t/, n: 30, open: p => set(p, `${O}.openTemplateApply('mardi'); document.getElementById('or-tpl-sel').value = 'T'; document.getElementById('or-tpl-replace').checked = true;`), label: 'Appliquer' },
    creneau:  { tasks: () => many(30, 'v', { dayId: 'vendredi', slot: 'soir' }), mark: /^Ronde v/, n: 30, open: p => set(p, `${O}.openDuplicateSlot('vendredi','soir'); document.getElementById('or-sdup-dst').value = 'mardi:matin'; document.getElementById('or-sdup-replace').checked = true;`), label: 'Dupliquer' },
    vider:    { tasks: () => ({}), clears: true, open: p => set(p, `${O}._clearSlot('mardi','matin')`), label: 'Vider' },
  };
  const tue = d => d.filter(x => x.weekKey === S0 && x.dayId === 'mardi');
  const oldA = () => olds({ dayId: 'mardi' });

  // ── Opérations DIFFÉRENTES vers le même jour, deux appareils ──
  // Un succès annoncé n'est vrai que si la copie est ENTIÈRE, ou entièrement
  // remplacée ensuite par une autre opération réussie. Jamais une partie.
  if (on('differents')) for (const other of ['mercredi', 'ajout', 'modele', 'creneau', 'vider']) {
    const [A, B] = P, x = D.lundi, y = D[other], ko = [], seen = { deux: 0, arret: 0 };
    for (let k = 0; k < Math.max(8, ROUNDS); k++) {
      await setAll(Object.assign(oldA(), x.tasks(), y.tasks()), y.tpl); await show(A, S0); await show(B, S0);
      await x.open(A); await y.open(B); const first = k % 2 ? [B, y, A, x] : [A, x, B, y];
      await click(first[0], first[1].label); await A.waitForTimeout([0, 40, 80, 140, 220, 320, 450, 700][k % 8]); await click(first[2], first[3].label);
      const [ta, tb] = await Promise.all([toasts(A), toasts(B)]), d = tue(await all());
      const nx = d.filter(z => x.mark.test(z.title)).length, ny = y.mark ? d.filter(z => y.mark.test(z.title)).length : null, why = [];
      if (nx !== 0 && nx !== 30) why.push('copie A partielle : ' + nx); if (ny !== null && ny !== 0 && ny !== 30) why.push('copie B partielle : ' + ny);
      if (good(ta) && nx === 0 && !good(tb)) why.push('faux succès A'); if (good(tb) && ny === 0 && !good(ta)) why.push('faux succès B');
      for (const [z, tt] of [['A', ta], ['B', tb]]) if (!good(tt) && !/(Rien n'a été modifié|Aucune modification confirmée|Relancez|réessayez)/.test(tt.map(q => q[0]).join())) why.push('arrêt sans explication ' + z);
      if (!good(ta) && !good(tb)) why.push('aucune des deux n\'aboutit');
      if ((await all()).filter(z => z.dayId !== 'mardi').length !== Object.keys(Object.assign(x.tasks(), y.tasks())).length) why.push('sources modifiées');
      if (max(A) > 9 || max(B) > 9) why.push('envoi trop gros');
      if (good(ta) && good(tb)) seen.deux++; else seen.arret++;
      if (why.length) ko.push({ k, why, nx, ny, ta, tb });
    }
    ok('differents : « remplacer mardi par lundi » et « ' + other + ' » en même temps → jamais de copie partielle ni de faux succès (' + seen.deux + ' à la suite, ' + seen.arret + ' arrêtées avec message)', ko.length === 0 && seen.arret > 0, ko[0] || seen);
  }
  if (on('differents')) { // Semaine entière contre un jour de cette semaine.
    const [A, B] = P, ko = []; let stops = 0;
    for (let k = 0; k < 6; k++) {
      await setAll(Object.assign(many(30, 's'), many(30, 'm', { weekKey: S1, dayId: 'mercredi' }), olds({ weekKey: S1, dayId: 'mardi' }))); await show(A, S0); await show(B, S1);
      await OPS['semaine-remplacer'].open(A); await D.mercredi.open(B); await click(k % 2 ? A : B, 'Dupliquer'); await A.waitForTimeout(k * 70); await click(k % 2 ? B : A, 'Dupliquer');
      const [ta, tb] = await Promise.all([toasts(A), toasts(B)]), d = (await all()).filter(x => x.weekKey === S1), ns = d.filter(x => /^Ronde s/.test(x.title)).length, nt = d.filter(x => /^Ronde m/.test(x.title) && x.dayId === 'mardi').length;
      if (!good(ta) || !good(tb)) stops++;
      if ((ns && ns !== 30) || (nt && nt !== 30) || (good(ta) && ns !== 30) || (!good(ta) && !good(tb))) ko.push({ k, ns, nt, ta, tb });
    }
    ok('differents : « Remplacer la semaine » et copie d\'un jour dans cette semaine → ni copie partielle, ni faux succès (' + stops + ' arrêtées avec message)', ko.length === 0, ko[0]);
  }

  // ── Réservation abandonnée, puis auteur « réveillé » trop tard ──
  if (on('abandon')) {
    const [A, B] = P; const stale = async () => adb.doc('org_config/' + S0).update({ 'busy.mardi.at': new Date(Date.now() - 180000) });
    await setAll(Object.assign(oldA(), D.lundi.tasks(), D.mercredi.tasks())); await show(A, S0); await show(B, S0);
    let wake, held; const w = new Promise(r => { wake = r; }), h = new Promise(r => { held = r; });
    A.gate = async k => { if (k === 3) { held(); await w; } };
    await D.lundi.open(A); await click(A, 'Dupliquer'); await h; const before = canon(await all());
    await D.mercredi.open(B); await click(B, 'Dupliquer'); let t = await toasts(B);
    ok('abandon : autre opération juste après → refusée, rien modifié, message explicite', bad(t) && /Mardi/.test(t[0][0]) && /Rien n'a été modifié/.test(t[0][0]) && canon(await all()) === before, t);
    await stale(); await D.mercredi.open(B); await click(B, 'Dupliquer'); t = await toasts(B); let d = tue(await all());
    ok('abandon : après le délai → l\'autre opération aboutit entièrement', good(t) && d.filter(x => /^Ronde m/.test(x.title)).length === 30 && d.length === 30, { t, n: d.length });
    wake(); t = await toasts(A); A.gate = null; d = tue(await all());
    ok('abandon : le premier appareil, réveillé trop tard, s\'arrête avec une erreur et ne détruit rien', bad(t) && d.filter(x => /^Ronde m/.test(x.title)).length === 30 && d.length === 30, { t, n: d.length });
    const b = (await cfg(S0)).busy || {}; ok('abandon : réservation libérée', !b.mardi || !b.mardi.token, b);
  }

  // ── Tâche modifiée SANS être déplacée pendant une suppression ──
  if (on('modifiee')) {
    const [A] = P, CH = { validée: { done: true, doneBy: 'Kevin', doneAt: new Date() }, commentée: { comments: [{ text: 'important', by: 'Kevin' }] }, renommée: { title: 'Corrigée' }, réaffectée: { assignedTo: ['Kevin'] } };
    for (const n of ['vider', 'reinitialiser-creneau', 'jour-remplacer', 'creneau-remplacer', 'modele-remplacer', 'semaine-remplacer']) for (const c of (n === 'vider' ? Object.keys(CH) : ['validée', 'commentée'])) {
      const o = OPS[n]; await prep(o, 30, [A]); const id = o.replace ? 'a011' : 's029', pre = Object.assign({}, (await adb.doc('org_tasks/' + id).get()).data(), CH[c]);
      A.gate = async k => { if (k === 2) await adb.doc('org_tasks/' + id).update(CH[c]); }; await fire(o, A); const t = await toasts(A); A.gate = null;
      const cur = (await adb.doc('org_tasks/' + id).get()).data(), rest = o.got(await all()).filter(x => x._id !== id).length;
      ok('modifiee : ' + n + ', tâche ' + c + ' pendant l\'opération → conservée intacte et signalée', !!cur && cur.title === pre.title && !!cur.done === !!pre.done && JSON.stringify(cur.comments) === JSON.stringify(pre.comments) && rest === (o.replace ? 30 : 0) && t.some(x => x[1] && /1 tâche\(s\) conservée\(s\) car modifiée/.test(x[0])) && !t.some(x => /✓/.test(x[0])), { t, rest, cur: !!cur });
    }
    // Copie déjà en place, modifiée pendant qu'on la remplace.
    const o = OPS['jour-remplacer']; await prep(o, 30, [A]); await fire(o, A); await toasts(A); const c = tue(await all()).find(x => x.copiedFrom === 's029'); await show(A, S0);
    A.gate = async k => { if (k === 2) await adb.doc('org_tasks/' + c._id).update({ done: true, doneBy: 'Kevin' }); }; await fire(o, A); const t = await toasts(A); A.gate = null;
    ok('modifiee : copie validée pendant un second remplacement → validation non écrasée', (await adb.doc('org_tasks/' + c._id).get()).data().doneBy === 'Kevin' && t.some(x => x[1] && /conservée/.test(x[0])), t);
  }

  // ── « Remplacer » sans rien à copier ──
  if (on('vide')) {
    const [A] = P;
    for (const [n, w, data] of [['jour-remplacer', S0, { dayId: 'mardi' }], ['creneau-remplacer', S0, { dayId: 'mardi', slot: 'soir' }], ['modele-remplacer', S0, { dayId: 'mardi' }], ['semaine-remplacer', S0, { weekKey: S1 }]]) {
      await setAll(olds(data), { name: 'Vide', tasks: [] }); await show(A, w); const pre = canon(await all()); await OPS[n].open(A); await click(A, OPS[n].label); const t = await toasts(A);
      ok('vide : ' + n + ', source vide → refusé, les 12 tâches conservées, message explicite', canon(await all()) === pre && bad(t) && /remplacement refusé/.test(t[0][0]) && /Rien n'a été modifié/.test(t[0][0]), t);
    }
    await setAll(olds({ dayId: 'mardi' })); await show(A, S0); await OPS.jour.open(A); await click(A, 'Dupliquer'); const t = await toasts(A);
    ok('vide : copie simple d\'un jour vide → « Aucune tâche copiée »', /Aucune tâche copiée/.test(t[0][0]) && !/✓/.test(t[0][0]) && (await all()).length === 12, t);
  }

  // ── Copies renommées, déplacées ou terminées ──
  if (on('relance')) {
    const [A] = P, dlg = () => A.evaluate(() => { const d = document.getElementById('or-carry-dlg'); return d && document.getElementById('modal-bg').classList.contains('show') ? d.innerText : null; });
    const waitDlg = async () => { for (let i = 0; i < 60; i++) { const x = await dlg(); if (x) return x; await A.waitForTimeout(100); } return null; };
    const answer = async v => { await A.evaluate(v => document.querySelectorAll('#or-carry-dlg .or-ask-in[value="' + v + '"]').forEach(x => { x.checked = true; }), v); await click(A, 'Continuer'); };
    const from5 = async () => (await all()).filter(x => x.copiedFrom && x.copiedFrom === ('s005')).length;
    const CH = { terminée: { done: true, archivedFromActive: true }, déplacée: { dayId: 'jeudi' }, renommée: { title: 'Corrigée' } };
    for (const c in CH) {
      const o = OPS.jour; await prep(o, 30, [A]); A.fault = k => k > 2 ? 'coupe' : null; await fire(o, A); await toasts(A); heal(A);
      await adb.doc('org_tasks/' + (await all()).find(x => x.copiedFrom === 's005')._id).update(CH[c]); await show(A, S0); await fire(o, A); let t = await toasts(A);
      ok('relance : copie ' + c + ' avant la reprise → non refaite, le reste complété', (await from5()) === 1 && good(t) && (await all()).filter(x => x.copiedFrom).length === 30, { t, n: await from5() });
      // Opération terminée depuis longtemps, refaite volontairement : question.
      await show(A, S0); await fire(o, A); let q = await waitDlg(); const pre = canon(await all());
      ok('relance : nouvelle copie volontaire, copie ' + c + ' → question, rien d\'écrit', !!q && new RegExp(c).test(q) && /copier de nouveau/.test(q), q);
      await answer(0); t = await toasts(A); ok('relance : « Ne pas ajouter » → rien de plus, annoncé', canon(await all()) === pre && /non recopiée/.test(t[0][0]) && !/✓/.test(t[0][0]), t);
      await show(A, S0); await fire(o, A); await waitDlg(); await answer(1); t = await toasts(A); const kept = (await all()).find(x => x.copiedFrom === 's005' && Object.keys(CH[c]).every(k => x[k] === CH[c][k]));
      ok('relance : « Ajouter » → une seconde copie, la première intacte', (await from5()) === 2 && !!kept && good(t), t);
    }
    const o = OPS['jour-remplacer']; await prep(o, 30, [A]); A.fault = k => k > 2 ? 'coupe' : null; await fire(o, A); await toasts(A); heal(A);
    const id = (await all()).find(x => x.copiedFrom === 's005')._id; await adb.doc('org_tasks/' + id).update({ done: true, doneBy: 'Kevin' }); await show(A, S0); await fire(o, A); const t = await toasts(A);
    ok('relance : « Remplacer » interrompu, copie validée, puis repris → validation conservée, aucun doublon', (await adb.doc('org_tasks/' + id).get()).data().doneBy === 'Kevin' && tue(await all()).length === 30 && good(t), t);
  }

  // ── Identifiants : longueur bornée ──
  if (on('identifiants')) {
    const [A] = P, len = []; await setAll({ X0: task('Longue') }); await show(A, S0); let err = null;
    for (let k = 0; k < 30 && !err; k++) { const [f, g] = k % 2 ? ['mardi', 'lundi'] : ['lundi', 'mardi']; await set(A, `${O}.openDuplicateDay('${f}'); document.getElementById('or-dup-dst').value = '${g}'; document.getElementById('or-dup-replace').checked = true;`); await click(A, 'Dupliquer'); const t = await toasts(A); if (!good(t)) err = t; len.push(Math.max(...(await all()).map(x => x._id.length))); }
    ok('identifiants : 30 copies de copies → longueur stable (' + Math.max(...len) + ' caractères), aucun refus', !err && new Set(len.slice(2)).size === 1 && Math.max(...len) < 60, { len, err });
    const l2 = []; await setAll({ X0: task('Longue'), H0: task('Hebdo', { type: 'hebdomadaire' }) }); await show(A, S0);
    for (let k = 0; k < 12 && !err; k++) {
      const w = await A.evaluate(() => MX.Pages.OrgResp._simpleApi().weekKey); await OPS.jour.open(A); await click(A, 'Dupliquer'); let t = await toasts(A); if (!good(t)) err = t;
      for (const x of (await all()).filter(x => x.weekKey === w)) await (x.dayId === 'lundi' ? adb.doc('org_tasks/' + x._id).delete() : adb.doc('org_tasks/' + x._id).update({ dayId: 'lundi' }));
      await A.waitForTimeout(200); await OPS.semaine.open(A); await click(A, 'Dupliquer'); t = await toasts(A); if (!good(t)) err = t;
      await set(A, O + '._nextWeek()'); await A.waitForTimeout(400); const w2 = await A.evaluate(() => { window.__t = []; return MX.Pages.OrgResp._simpleApi().weekKey; }); l2.push(Math.max(...(await all()).filter(x => x.weekKey === w2).map(x => x._id.length)));
    }
    ok('identifiants : jour copié puis semaine dupliquée, 12 semaines → longueur stable (' + Math.max(...l2) + ')', !err && l2[11] === l2[3] && Math.max(...l2) < 120, { l2, err });
  }

  // ── Modèle rapide du panneau jour ──
  if (on('rapide')) {
    const [A, B] = P, sl = n => ({ name: 'Rapide', slots: [{ slot: 'matin', tasks: Array.from({ length: n - 1 }, (_, i) => ({ title: i < 2 ? 'Même titre' : 'Q' + i })) }, { slot: 'soir', tasks: [{ title: 'Même titre' }] }] }), go = p => set(p, `void ${O}._applyTemplateQuick('T','mardi')`);
    for (const n of [6, 9, 10, 40]) { await setAll({}, sl(n)); await show(A, S0); await go(A); let t = await toasts(A); const m = max(A), n1 = (await all()).length; await go(A); const u = await toasts(A);
      ok('rapide : ' + n + ' tâches → ' + m + ' écritures au plus, puis relance sans doublon ni faux succès', n1 === n && m <= 9 && good(t) && (await all()).length === n && /rien ajouté/.test(u[0][0]), { n1, t, u }); }
    const ko = []; for (let r = 0; r < 6; r++) { await setAll({}, sl(30)); await show(A, S0); await show(B, S0); await Promise.all([go(A), go(B)]); const t = await Promise.all([toasts(A), toasts(B)]); if ((await all()).length !== 30 || !t.some(good) || !t.every(z => good(z) || /Rien n'a été modifié/.test(z[0][0]))) ko.push({ n: (await all()).length, t }); }
    ok('rapide : deux appareils (6 courses) → 30 tâches', ko.length === 0, ko[0]);
    await setAll({}, { name: 'Normal', tasks: [task('x')] }); await show(A, S0); await go(A); const t = await toasts(A); ok('rapide : modèle sans créneaux → aucun faux succès', bad(t) && (await all()).length === 0, t);
  }

  // ── Appareil mis en VEILLE puis réveillé ──
  // Le JavaScript de l'appareil est réellement gelé (débogueur) au moment d'un envoi ;
  // l'envoi repart au réveil, ou part pendant la veille (« en vol »).
  const freeze = async p => { p.cdp = p.cdp || await p.context().newCDPSession(p); await p.cdp.send('Debugger.enable'); const w = new Promise(x => p.cdp.once('Debugger.paused', x)); await p.cdp.send('Debugger.pause'); await Promise.race([w, new Promise(x => setTimeout(x, 3000))]); };
  const thaw = async p => { await p.cdp.send('Debugger.resume').catch(() => {}); await p.cdp.send('Debugger.disable').catch(() => {}); };
  const sleepAt = async (p, act, k, flying) => {
    let held, rel; const h = new Promise(x => { held = x; }), g = new Promise(x => { rel = x; });
    if (k === 'fin') p.finish = async () => { held(); await g; }; else p.gate = async n => { if (n === k) { held(); await g; } };
    await act(p); await h; await freeze(p); if (flying) { rel(); await new Promise(x => setTimeout(x, 800)); }
    return async () => { await thaw(p); rel(); const t = await toasts(p, 60000); p.gate = null; p.finish = null; return t; };
  };
  const go = d => async p => { await d.open(p); await click(p, d.label); };
  const WEEK = { open: OPS['semaine-remplacer'].open, label: 'Dupliquer' };
  const few = { open: p => set(p, `${O}.openDuplicateDay('samedi'); document.getElementById('or-dup-dst').value = 'mardi';`), label: 'Dupliquer' };
  // Après le réveil : rien n'a bougé, aucun succès annoncé.
  const silent = async (label, wake, extra) => { const pre = canon(await all()), c0 = JSON.stringify([await cfg(S0), await cfg(S1)].map(c => [c.slotConfig, c.busy, c.busyGen])), t = await wake(); const post = canon(await all()), c1 = JSON.stringify([await cfg(S0), await cfg(S1)].map(c => [c.slotConfig, c.busy, c.busyGen])); ok(label, post === pre && c0 === c1 && bad(t) && !/toutes les écritures sont faites/.test(t[0][0]), { t, taches: post === pre, config: c0 === c1, extra }); };
  const fresh = async (x, w) => { await setAll(Object.assign(oldA(), D.lundi.tasks(), D.mercredi.tasks(), many(5, 'p', { dayId: 'samedi' }), x || {})); await show(P[0], w || S0); await show(P[1], S0); };
  if (on('veille')) {
    const [A, B] = P; let wake, t;
    for (const [n, d] of [['longue', D.mercredi], ['de moins de 9 écritures', few]]) {
      await fresh(); wake = await sleepAt(A, go(D.lundi), 1); await go(d)(B); t = await toasts(B);
      ok('veille : A endormi AVANT son premier lot, B fait une opération ' + n + ' → aboutit', good(t), t);
      await silent('veille : … A se réveille → arrêt, les tâches de B intactes, rien écrit', wake);
    }
    await fresh(); wake = await sleepAt(A, go(few), 1); await go(D.mercredi)(B); await toasts(B); await silent('veille : petite opération de A endormie avant son unique lot, B passe, A se réveille → arrêt', wake);
    await fresh(); wake = await sleepAt(A, go(D.lundi), 1); await new Promise(x => setTimeout(x, 17000)); t = await wake(); { const n = tue(await all()).filter(x => x.copiedFrom).length; ok('veille : A endormi 17 s avant son premier lot, personne d\'autre → entièrement fait, ou arrêt sans rien écrire ; message exact', good(t) ? n === 30 && tue(await all()).length === 30 : n === 0 && bad(t), { t, n }); }
    for (const flying of [false, true]) for (const [n, d] of [['une autre opération longue', D.mercredi], ['une opération de moins de 9 écritures', few], ['la MÊME opération', D.lundi]]) {
      await fresh(); wake = await sleepAt(A, go(D.lundi), 3, flying); await age(130); await go(d)(B); t = await toasts(B);
      ok('veille : A endormi entre deux lots' + (flying ? ' (réponse en vol)' : '') + ', réservation expirée, B fait ' + n + ' → aboutit', good(t), t);
      if (d === D.lundi) { const l = tue(await all()).filter(x => x.copiedFrom).slice(0, 5); for (const x of l) await adb.doc('org_tasks/' + x._id).delete(); }
      await silent('veille : … A se réveille → arrêt définitif, rien écrit' + (d === D.lundi ? ', les 5 copies supprimées depuis ne réapparaissent pas' : ''), wake);
    }
    // B encore EN COURS quand A se réveille.
    await fresh(); wake = await sleepAt(A, go(D.lundi), 3); await age(130); let hold, rel; const h = new Promise(x => { hold = x; }), g = new Promise(x => { rel = x; }); B.gate = async k => { if (k === 3) { hold(); await g; } };
    await go(D.mercredi)(B); await h; await silent('veille : A se réveille pendant que B travaille → arrêt, rien écrit', wake); rel(); t = await toasts(B); B.gate = null;
    ok('veille : … B termine normalement, entièrement', good(t) && tue(await all()).filter(x => /^Ronde m/.test(x.title)).length === 30 && tue(await all()).length === 30, { t, n: tue(await all()).length });
    // Jour contre semaine, dans les deux sens.
    const S = () => Object.assign(olds({ weekKey: S1, dayId: 'mardi' }), many(30, 'm', { weekKey: S1, dayId: 'mercredi' }), many(30, 's'));
    for (const k of [1, 3]) {
      await setAll(S()); await show(A, S1); await show(B, S0); wake = await sleepAt(A, go(D.mercredi), k); await age(130); await go(WEEK)(B); t = await toasts(B);
      ok('veille : A copie un jour (lot ' + k + '), B remplace toute la semaine → aboutit', good(t) && (await all()).filter(x => x.weekKey === S1).length === 30, t); await silent('veille : … A se réveille → arrêt, semaine de B intacte', wake);
      await setAll(S()); await show(A, S0); await show(B, S1); wake = await sleepAt(A, go(WEEK), k); await age(130); await go(D.mercredi)(B); t = await toasts(B);
      ok('veille : A remplace la semaine (lot ' + k + '), B copie un jour → aboutit', good(t), t); await silent('veille : … A se réveille → arrêt, jour de B intact', wake);
    }
    // Écriture finale de « Réinitialiser le créneau ».
    await fresh(); await adb.doc('org_config/' + S0).set({ slotConfig: { mardi: ['soir'] } }); await show(A, S0); wake = await sleepAt(A, async p => { await set(p, `${O}._resetSlot('mardi','matin')`); await click(p, 'Réinitialiser'); }, 'fin'); await age(130);
    await go(D.mercredi)(B); await toasts(B); await adb.doc('org_config/' + S0).set({ slotConfig: { mardi: ['journee'] } }, { merge: true }); await silent('veille : A endormi avant l\'écriture finale, B passe → réglage récent des créneaux conservé', wake);
  }
  if (on('veille')) { // Premier lot ENREGISTRÉ, réponse perdue pendant la veille, puis un autre passe.
    const [A, B] = P; await fresh(); let held, rel; const h = new Promise(x => { held = x; }), g = new Promise(x => { rel = x; }); let once = 0; const c = A.context();
    const lose = async route => { const q = route.request(); if (/:commit/.test(q.url()) && /org_tasks/.test(q.postData() || '') && !once++) { await route.fetch(); held(); await g; return route.abort('connectionreset'); } return route.fallback(); };
    await c.route('**/documents:commit*', lose); await go(D.lundi)(A); await h; await freeze(A); await age(130); await go(few)(B); const tb = await toasts(B), pre = canon(await all()); await thaw(A); rel(); const t = await toasts(A); await c.unroute('**/documents:commit*', lose);
    ok('veille : 1er lot enregistré mais réponse perdue, B passe, A se réveille → arrêt, et A ne prétend PAS que rien n\'a été modifié', good(tb) && canon(await all()) === pre && bad(t) && /8 sur 30 créée/.test(t[0][0]) && !/Rien n'a été modifié/.test(t[0][0]), { t, tb });
  }
  if (on('expiration')) { // Deux VRAIES minutes, sans vieillir la réservation.
    const [A, B] = P; await fresh(); const wake = await sleepAt(A, go(D.lundi), 3, true), t0 = Date.now(), res = [];
    for (const s of [2, 60, 110, 125]) { await new Promise(x => setTimeout(x, Math.max(0, s * 1000 - (Date.now() - t0)))); await go(D.mercredi)(B); const t = await toasts(B); res.push([s, good(t), t[0][0].slice(0, 70)]); }
    ok('expiration réelle : refusée à 2, 60 et 110 s, acceptée à 125 s', JSON.stringify(res.map(x => x[1])) === '[false,false,false,true]' && tue(await all()).length === 30, res);
    await silent('expiration réelle : A se réveille après 2 minutes → arrêt définitif, rien écrit', wake);
    await show(A, S0); await go(D.lundi)(A); const t = await toasts(A); ok('expiration réelle : A relance ensuite volontairement (nouveau jeton) → aboutit', good(t) && tue(await all()).filter(x => /^Ronde s/.test(x.title)).length === 30, t);
  }
  if (on('jeton')) {
    const [A] = P; const steal = v => adb.doc('org_config/' + S0).set({ busy: { mardi: v } }, { merge: true });
    for (const [n, v] of [['remplacé', { token: 'autre', op: 'x', by: 'r9' }], ['effacé', null]]) {
      await fresh(); A.gate = async k => { if (k === 3) await steal(v); }; const w0 = async () => tue(await all()).filter(x => x.copiedFrom).length; await go(D.lundi)(A); let t = await toasts(A); A.gate = null;
      ok('jeton ' + n + ' entre deux lots → le lot suivant n\'écrit rien, arrêt, nombre exact', (await w0()) === 16 && bad(t) && /16 sur 30 créée/.test(t[0][0]) && /a pris la main/.test(t[0][0]), t);
      // Juste avant la libération : le vol a lieu pendant le dernier lot de tâches.
      await fresh(); let n1 = 0; A.gate = async () => { n1++; }; await go(D.lundi)(A); await toasts(A); const last = n1; await fresh(); A.gate = null;
      let cnt = 0; A.fault = () => { if (++cnt === last) setTimeout(() => {}, 0); return null; };
      const c = A.context(); const spy = async route => { const q = route.request(); if (/:commit/.test(q.url()) && /"done"/.test(q.postData() || '') && !/org_tasks/.test(q.postData())) { await steal(v); c.unroute('**/documents:commit*', spy); } return route.fallback(); };
      await c.route('**/documents:commit*', spy); await go(D.lundi)(A); t = await toasts(A); await c.unroute('**/documents:commit*', spy); A.fault = null; const b = ((await cfg(S0)).busy || {}).mardi;
      ok('jeton ' + n + ' juste avant la libération → la réservation d\'autrui n\'est pas touchée, message honnête', (v ? b && b.token === 'autre' : !b) && bad(t) && /toutes les tâches sont traitées, mais la fin de l'opération n'est pas enregistrée/.test(t[0][0]) && tue(await all()).length === 30, { t, b });
    }
    const seen = new Set(); for (let i = 0; i < 4; i++) { await fresh(); A.gate = async k => { if (k === 2) seen.add((await cfg(S0)).busy.mardi.token); }; await go(D.lundi)(A); await toasts(A); A.gate = null; }
    ok('jeton : différent à chaque lancement', seen.size === 4 && [...seen].every(x => x && x.length > 20), [...seen]);
    // Réponse perdue sur le premier lot et sur la libération : reconnues comme nôtres.
    await fresh(); A.fault = k => k === 1 ? 'perdue' : null; await go(D.lundi)(A); let t = await toasts(A); ok('jeton : réponse perdue au PREMIER lot → reconnu, opération complète', good(t) && tue(await all()).length === 30, t); A.fault = null;
    await fresh(); let once = 0; const c = A.context(), lose = async route => { const q = route.request(); if (/:commit/.test(q.url()) && /"done"/.test(q.postData() || '') && !/org_tasks/.test(q.postData()) && !once++) { await route.fetch(); return route.abort('connectionreset'); } return route.fallback(); };
    await c.route('**/documents:commit*', lose); await go(D.lundi)(A); t = await toasts(A); await c.unroute('**/documents:commit*', lose); ok('jeton : réponse perdue à la LIBÉRATION → succès annoncé, une seule fois', once >= 1 && good(t) && t.length === 1 && !((await cfg(S0)).busy.mardi || {}).token, { t, once });
  }
  if (on('horloge')) for (const min of [5, -5, 60, -60]) {
    const [A, B] = P; await fresh(); await B.evaluate(m => { const n = window.__now || (window.__now = Date.now.bind(Date)); Date.now = () => n() + m * 60000; }, min);
    let hold, rel; const h = new Promise(x => { hold = x; }), g = new Promise(x => { rel = x; }); A.gate = async k => { if (k === 3) { hold(); await g; } }; await go(D.lundi)(A); await h; await go(D.mercredi)(B); const tb = await toasts(B); rel(); const ta = await toasts(A); A.gate = null;
    const d = tue(await all()), s = d.filter(x => /^Ronde s/.test(x.title)).length, m = d.filter(x => /^Ronde m/.test(x.title)).length;
    ok('horloge de B décalée de ' + min + ' min, A encore actif → un seul aboutit, entièrement, l\'autre le dit', good(ta) !== good(tb) && (good(ta) ? s === 30 && m === 0 : m === 30 && s === 0) && d.length === 30, { ta, tb, s, m });
    await B.evaluate(() => { Date.now = window.__now; });
    await fresh(); await A.evaluate(m => { const n = window.__now || (window.__now = Date.now.bind(Date)); Date.now = () => n() + m * 60000; }, min); await go(D.lundi)(A); const t = await toasts(A); await A.evaluate(() => { Date.now = window.__now; });
    ok('horloge décalée de ' + min + ' min, seul → opération normale', good(t) && tue(await all()).length === 30, t);
  }
  if (on('trois')) {
    if (!P[2]) { await adb.doc('users/r3').set({ name: 'r3', role: 'responsable', rank: 'responsable' }); await adb.doc('users_private/r3').set({ devices: { pinuser_r3: 1 } }); P.push(await open('r3')); }
    const ko = [], n = [];
    for (let k = 0; k < Math.max(10, ROUNDS); k++) {
      await setAll(Object.assign(oldA(), D.lundi.tasks(), D.mercredi.tasks(), D.ajout.tasks())); for (const p of P) await show(p, S0); const v = [[P[0], D.lundi], [P[1], D.mercredi], [P[2], D.ajout]]; for (const [p, d] of v) await d.open(p);
      for (let i = 0; i < 3; i++) { const [p, d] = v[(k + i) % 3]; click(p, d.label); await P[0].waitForTimeout([0, 50, 120, 250, 400][k % 5]); }
      const t = await Promise.all(P.map(p => toasts(p))), d = tue(await all()), c = [/^Ronde s/, /^Ronde m/, /^Ronde j/].map(m => d.filter(x => m.test(x.title)).length), g = t.map(good); n.push(g.filter(Boolean).length);
      if (c.some(x => x !== 0 && x !== 30) || !g.some(Boolean) || t.some(z => !good(z) && !/Rien n'a été modifié/.test(z[0][0])) || ((await cfg(S0)).busy.mardi || {}).token || P.some(p => max(p) > 9)) ko.push({ k, c, t });
    }
    ok('trois : trois appareils, trois opérations différentes (' + n.length + ' courses ; succès par course : ' + n.join(',') + ') → jamais de copie partielle, refus expliqués', ko.length === 0, ko[0]);
  }

  // ═══ PROTECTIONS, UNE PAR UNE ═══
  // Chaque scénario ci-dessous échoue si la protection qu'il vise est retirée de
  // l'application (vérifié par sabotage, sur des copies).
  const FVA = admin.firestore.FieldValue, r0 = adb.doc('org_config/' + S0), r1 = adb.doc('org_config/' + S1);
  const said = t => String((t[0] || [''])[0]); // texte du premier message ('' : aucun message)
  const nS = async () => tue(await all()).filter(x => /^Ronde s/.test(x.title) && x.copiedFrom).length; // copies de lundi en place
  const nA = async () => (await all()).filter(x => /^Ronde a/.test(x.title)).length;                     // anciennes encore là
  const state = async () => canon(await all()) + JSON.stringify([await cfg(S0), await cfg(S1)]);         // tâches ET réservations
  const mine = async () => ((await cfg(S0)).busy || {}).mardi || {};
  const later = (p, ms) => Promise.race([p.then(() => true), new Promise(x => setTimeout(() => x(false), ms))]); // attente BORNÉE : jamais de blocage
  const door = () => { const d = {}; d.held = new Promise(x => { d.hold = x; }); d.open = new Promise(x => { d.rel = x; }); return d; };
  const stopAt = (p, k0) => { const d = door(); p.gate = async k => { if (k === k0) { d.hold(); await d.open; } }; return d; };
  // Intercepte la 1re requête (ou toutes : every) qui répond à test ; fn rend « stop » si elle a répondu elle-même.
  const hook = async (p, test, fn, every) => {
    const c = p.context(); let n = 0;
    const h = async route => { const q = route.request(); let b = q.postData() || ''; try { b = decodeURIComponent(b.replace(/\+/g, ' ')); } catch (e) {} if (test(q.url(), b) && (every || !n)) { n++; if (await fn(route) === 'stop') return; } return route.fallback(); };
    await c.route('**/*', h); return () => c.unroute('**/*', h);
  };
  const isEnd = (u, b) => /:commit/.test(u) && /"done"/.test(b) && !/documents\/org_tasks\//.test(b);          // libération
  const isRead = (u, b) => /batchGet/.test(u) && /org_config/.test(b) && !/org_tasks/.test(b);                 // lecture de la réservation dans une transaction
  const isLot = (u, b) => /:commit/.test(u) && /documents\/org_tasks\//.test(b);
  const refusal = { status: 403, headers: H, contentType: 'application/json', body: JSON.stringify({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'refus de test' } }) };
  const clock = (p, ms) => p.evaluate(ms => { if (!window.__clk) { window.__clk = Date.now; Date.now = () => window.__clk.call(Date) + ms; } }, ms), unclock = p => p.evaluate(() => { if (window.__clk) { Date.now = window.__clk; window.__clk = null; } });
  const FOREIGN = { token: 'autre', op: 'x', by: 'r9', stopped: false };

  // ── Jetons absents, malformés, étrangers ──
  if (on('invalides')) {
    const [A] = P; let t; const tok = async () => (await mine()).token;
    const V = {
      'absent (champ supprimé)': () => r0.update({ 'busy.mardi': FVA.delete() }), 'absent (jeton null)': () => r0.update({ 'busy.mardi.token': null }), 'absent (busy supprimé)': () => r0.update({ busy: FVA.delete() }), 'absent (configuration supprimée)': () => r0.delete(),
      vide: () => r0.update({ 'busy.mardi.token': '' }), numérique: () => r0.update({ 'busy.mardi.token': 123 }), objet: () => r0.update({ 'busy.mardi.token': { a: 1 } }), 'vrai/faux': () => r0.update({ 'busy.mardi.token': true }),
      tronqué: async () => r0.update({ 'busy.mardi.token': (await tok()).slice(0, -1) }), 'casse changée': async () => r0.update({ 'busy.mardi.token': (await tok()).replace(/[a-z]/, c => c.toUpperCase()) }), 'même opération, autre lancement': () => r0.update({ 'busy.mardi.token': 'mpx1-autrelancement000000000' }),
    };
    for (const n in V) {
      await fresh(); let snap = null; A.gate = async k => { if (k === 3) { await V[n](); snap = await state(); } }; await go(D.lundi)(A); t = await toasts(A); A.gate = null; await A.waitForTimeout(500);
      ok('invalides : jeton ' + n + ' entre deux lots → arrêt, plus une seule écriture (tâches ET réservation), 16 sur 30 annoncées', await state() === snap && (await nS()) === 16 && (await nA()) === 12 && t.length === 1 && bad(t) && /16 sur 30 créée/.test(said(t)), t);
    }
    await fresh(); A.gate = async k => { if (k === 6) await V['même opération, autre lancement'](); }; await go(D.lundi)(A); t = await toasts(A); A.gate = null;
    ok('invalides : jeton perdu pendant la suppression → les 4 anciennes restantes conservées, nombre exact', (await nA()) === 4 && (await nS()) === 30 && bad(t) && /8 sur 12 ancienne/.test(said(t)), t);
    await setAll(Object.assign(olds({ weekKey: S1, dayId: 'mardi' }), many(30, 's'))); await show(A, S0); A.gate = async k => { if (k === 3) await r1.set({ busy: { '*': { token: 'x' } } }, { merge: true }); }; await go(WEEK)(A); t = await toasts(A); A.gate = null;
    const w = (await all()).filter(x => x.weekKey === S1); ok('invalides : semaine entière, jeton remplacé entre deux lots → arrêt, anciennes conservées', w.length === 28 && (await nA()) === 12 && bad(t) && /16 sur 30 créée/.test(said(t)), { t, n: w.length });
    for (const [n, v] of [['remplacé', FOREIGN], ['effacé', null]]) { // juste avant l'écriture finale de « Réinitialiser le créneau »
      await fresh(); await r0.set({ slotConfig: { mardi: ['soir'] } }); await show(A, S0); let hit = false; const un = await hook(A, isEnd, async () => { hit = true; await r0.set({ busy: { mardi: v }, slotConfig: { mardi: ['journee'] } }, { merge: true }); });
      await set(A, `${O}._resetSlot('mardi','matin')`); await click(A, 'Réinitialiser'); t = await toasts(A); await un(); const c = await cfg(S0);
      ok('invalides : jeton ' + n + ' avant l\'écriture finale → réglage récent conservé, aucun succès', hit && JSON.stringify(c.slotConfig.mardi) === '["journee"]' && bad(t), { t, c });
    }
  }

  // ── Arrêt DÉFINITIF : un jeton perdu ne redevient jamais valable ──
  if (on('definitif')) {
    const [A, B] = P; let t, orig, snap = null; await fresh(); A.gate = async k => { if (k === 3) { orig = await mine(); await r0.set({ busy: { mardi: FOREIGN } }, { merge: true }); } };
    // Dès que A a LU la perte de son jeton, ce jeton est remis en place.
    const un = await hook(A, (u, b) => !!orig && isRead(u, b), async route => { const r = await route.fetch(); await r0.set({ busy: { mardi: orig } }, { merge: true }); snap = await state(); await route.fulfill({ response: r }); return 'stop'; });
    await go(D.lundi)(A); t = await toasts(A); A.gate = null; await A.waitForTimeout(1500); await un();
    ok('definitif : jeton perdu, puis remis en place → A reste arrêté et n\'écrit plus rien, pas même le signal d\'arrêt', !!orig && snap !== null && await state() === snap && (await nS()) === 16 && bad(t) && /a pris la main/.test(said(t)), { t, b: await mine() });
    await age(130); await go(D.mercredi)(B); t = await toasts(B); ok('definitif : … après le délai, un autre appareil passe normalement', good(t) && tue(await all()).length === 30, t);
    snap = await state(); await A.waitForTimeout(3000); ok('definitif : … l\'ancienne opération ne repart jamais d\'elle-même', await state() === snap && (await A.evaluate(() => window.__t.length)) === 0);
  }

  // ── Expiration et reprise des réservations ──
  if (on('delais')) {
    const [A, B] = P; let t, ta, d;
    const refused = (n, t) => n === 'même opération' ? t.length === 1 && !t[0][1] && /déjà en cours sur un autre appareil/.test(said(t)) : bad(t) && /Rien n'a été modifié/.test(said(t));
    for (const [d, n, s, yes] of [[D.lundi, 'même opération', 20, false], [D.lundi, 'même opération', 32, true], [D.mercredi, 'opération différente', 32, false], [D.mercredi, 'opération différente', 112, false], [D.mercredi, 'opération différente', 123, true]]) {
      await fresh(); A.fault = k => k > 2 ? 'coupe' : null; await go(D.lundi)(A); await toasts(A); await age(s); const pre = canon(await all()); await go(d)(B); t = await toasts(B);
      ok('delais : ' + n + ', ' + s + ' s après une interruption → ' + (yes ? 'acceptée, complète' : 'refusée, rien modifié'), yes ? good(t) && tue(await all()).length === 30 : refused(n, t) && canon(await all()) === pre, t);
    }
    for (const [n, x] of [['opération différente', D.mercredi], ['opération différente de moins de 9 écritures', few], ['même opération', D.lundi]]) { // A encore ACTIF
      await fresh(); d = stopAt(A, 3); await go(D.lundi)(A); await d.held; const pre = canon(await all()); await go(x)(B); t = await toasts(B); const still = canon(await all()) === pre; d.rel(); ta = await toasts(A); A.gate = null;
      ok('delais : A en cours, B lance : ' + n + ' → refusée avec message, A termine entièrement', still && refused(n, t) && good(ta) && tue(await all()).length === 30, { t, ta });
    }
    // Petite opération : réservée dès son unique lot, jusqu'à la libération.
    await fresh(); d = door(); const un = await hook(A, isEnd, async () => { d.hold(); await d.open; }); await go(few)(A); const seen = await later(d.held, 20000), b = await mine(); await go(D.mercredi)(B); t = await toasts(B); d.rel(); ta = await toasts(A); await un();
    ok('delais : petite opération (5 écritures) pas encore terminée → réservée, B refusé', seen && !!b.token && bad(t) && good(ta), { seen, b, t, ta });
    for (const [n, da, wa, db2, wb] of [['jour en cours, semaine refusée', D.mercredi, S1, WEEK, S0], ['semaine en cours, jour refusé', WEEK, S0, D.mercredi, S1]]) {
      await setAll(Object.assign(olds({ weekKey: S1, dayId: 'mardi' }), many(30, 'm', { weekKey: S1, dayId: 'mercredi' }), many(30, 's'))); await show(A, wa); await show(B, wb);
      d = stopAt(A, 3); await go(da)(A); await d.held; const pre = canon(await all()); await go(db2)(B); t = await toasts(B); const still = canon(await all()) === pre; d.rel(); ta = await toasts(A); A.gate = null;
      ok('delais : ' + n + ' → message clair, rien modifié, la première aboutit', still && refused('', t) && good(ta), { t, ta });
    }
    await setAll(Object.assign(D.lundi.tasks(), D.mercredi.tasks())); await show(A, S0); await show(B, S0); d = stopAt(A, 3); await go(D.lundi)(A); await d.held;
    await go({ open: p => set(p, `${O}.openDuplicateDay('mercredi'); document.getElementById('or-dup-dst').value = 'jeudi';`), label: 'Dupliquer' })(B); t = await toasts(B); d.rel(); ta = await toasts(A); A.gate = null;
    ok('delais : deux jours DIFFÉRENTS en même temps → aucun blocage inutile, les deux aboutissent', good(t) && good(ta) && (await all()).length === 120, { t, ta });
  }

  // ── Interruptions, libération, arrêt signalé ──
  if (on('fins')) {
    const [A, B] = P; let t, b, refus = 0;
    const refuse = async () => { let n = 0; refus = 0; return hook(A, isLot, async route => { if (++n <= 2) return; refus++; await route.fulfill(refusal); return 'stop'; }, true); }; // refus serveur à partir du 3e envoi
    await fresh(); let un = await hook(A, isEnd, async r => { A.down = true; await r.abort('connectionreset'); return 'stop'; }); await go(D.lundi)(A); t = await toasts(A); await un();
    ok('fins : réseau coupé avant la libération → pas de faux succès, tout est en place', bad(t) && /toutes les tâches sont traitées, mais la fin/.test(said(t)) && tue(await all()).length === 30, t);
    const pre = canon(await all()); await go(D.mercredi)(B); t = await toasts(B); ok('fins : … autre opération aussitôt → refusée, rien modifié', bad(t) && canon(await all()) === pre, t);
    heal(A); await show(A, S0); await go(D.lundi)(A); t = await toasts(A); ok('fins : … relance par le même onglet → aboutit, aucun doublon, réservation libérée', good(t) && tue(await all()).length === 30 && !!(await mine()).done && !(await mine()).token, { t, b: await mine() });
    await fresh(); un = await refuse(); await go(D.lundi)(A); t = await toasts(A); await un(); await A.waitForTimeout(600); b = await mine();
    ok('fins : lot refusé, réseau bon → échec exact et arrêt signalé dans la réservation', refus > 0 && bad(t) && /16 sur 30 créée/.test(said(t)) && b.stopped === true, { t, b });
    await go(D.mercredi)(B); t = await toasts(B); ok('fins : … opération DIFFÉRENTE aussitôt → toujours refusée', bad(t) && (await nS()) === 16, t);
    await go(D.lundi)(B); t = await toasts(B); ok('fins : … MÊME opération depuis un autre appareil, aussitôt → terminée sans attendre', good(t) && (await nS()) === 30 && tue(await all()).length === 30, t);
    // Jeton volé APRÈS le dernier refus (5 essais du SDK), avant que A ne signale son arrêt.
    await fresh(); un = await refuse(); let hit = false; const un2 = await hook(A, (u, b) => refus >= 5 && isRead(u, b), async () => { hit = true; await r0.set({ busy: { mardi: FOREIGN } }, { merge: true }); }); await go(D.lundi)(A); t = await toasts(A); await un(); await A.waitForTimeout(600); await un2(); b = await mine();
    ok('fins : signal d\'arrêt avec un jeton qui n\'est plus le sien → réservation d\'autrui intacte', hit && refus === 5 && b.token === 'autre' && b.stopped === false && bad(t), { t, b, refus });
  }

  // ── Limites d'inactivité ──
  if (on('inactif')) {
    const [A] = P; let t, n; // Horloge avancée : la limite SEULE est en cause, pas le délai réseau.
    await fresh(); A.gate = async k => { if (k === 3) await clock(A, 95000); }; await go(D.lundi)(A); t = await toasts(A); A.gate = null; await unclock(A); n = await nS();
    ok('inactif : plus de 90 s entre deux lots → arrêt avant le lot suivant, nombre exact, anciennes conservées', bad(t) && n > 0 && n < 30 && new RegExp('\\b' + n + ' sur 30 créée').test(said(t)) && /inactif trop longtemps/.test(said(t)) && (await nA()) === 12, { t, n });
    await fresh(); const un = await hook(A, isRead, () => clock(A, 16000)), pre = await state(); await go(D.lundi)(A); t = await toasts(A); await un(); await unclock(A);
    ok('inactif : plus de 15 s entre le clic et le premier lot → abandon, rien modifié', bad(t) && /en attente trop longtemps/.test(said(t)) && /Rien n'a été modifié/.test(said(t)) && await state() === pre, t);
    // Veille RÉELLE de 95 s, sur deux semaines indépendantes. A : son 3e envoi n'arrive au
    // serveur qu'APRÈS le réveil et l'annonce. B : son 3e envoi arrive PENDANT la veille.
    const nM = async () => (await all()).filter(x => x.weekKey === S1 && x.dayId === 'mardi' && x.copiedFrom).length, B = P[1];
    await setAll(Object.assign(oldA(), D.lundi.tasks(), many(30, 'm', { weekKey: S1, dayId: 'mercredi' }), many(12, 'b', { weekKey: S1, dayId: 'mardi' }))); await show(A, S0); await show(B, S1);
    let c = 0; const d = door(), sent = door(), late = await hook(A, isLot, async route => { if (++c !== 3) return; d.hold(); await d.open; await route.fetch(); sent.rel(); await route.abort('connectionreset').catch(() => {}); return 'stop'; }, true);
    await go(D.lundi)(A); await d.held; await freeze(A); const wakeB = await sleepAt(B, go(D.mercredi), 3, true); await new Promise(x => setTimeout(x, 95000));
    const [, tb] = await Promise.all([thaw(A), wakeB()]); t = await toasts(A); n = await nS(); const m = await nM();
    ok('inactif : A endormi 95 s, envoi en attente → arrêt, nombre annoncé = nombre en base à cet instant (' + n + '), incertitude annoncée, anciennes conservées', n === 16 && bad(t) && /16 sur 30 créée/.test(said(t)) && /résultat non confirmé/.test(said(t)) && (await nA()) === 12, { t, n });
    ok('inactif : B endormi 95 s, envoi enregistré pendant la veille → arrêt avant le lot suivant, nombre exact (' + m + '), anciennes conservées', m === 24 && bad(tb) && /24 sur 30 créée/.test(said(tb)) && (await all()).filter(x => /^Ronde b/.test(x.title)).length === 12, { tb, m });
    d.rel(); const got = await later(sent.open, 15000); await A.waitForTimeout(3000); await late(); n = await nS();
    ok('inactif : … l\'envoi en retard de A arrive ensuite → rien d\'autre ne repart, aucune ancienne supprimée', got && c === 3 && n === 24 && (await nA()) === 12, { got, c, n });
    await show(A, S0); await go(D.lundi)(A); t = await toasts(A); ok('inactif : … relance volontaire → complète, aucun doublon', good(t) && tue(await all()).length === 30, t);
  }

  // ── Écran en retard : opération terminée ailleurs, pas encore affichée au clic ──
  if (on('ecran')) {
    const [A] = P; let t; await fresh(); await D.lundi.open(A);
    await A.exposeFunction('__passe', async () => { await adb.doc('org_tasks/neuve').set(task('Toute récente', { dayId: 'mardi' })); await r0.set({ busy: { mardi: { token: null, op: 'autre', by: 'r9', done: 'z' } }, busyGen: { mardi: 5 } }, { merge: true }); });
    await A.evaluate(() => { const pr = firebase.firestore.DocumentReference.prototype, g = pr.get; pr.get = async function (o) { if (o && o.source === 'server' && /org_config/.test(this.path)) { pr.get = g; await window.__passe(); await new Promise(x => setTimeout(x, 700)); } return g.call(this, o); }; });
    await click(A, 'Dupliquer'); t = await toasts(A); const d = tue(await all());
    ok('ecran : opération terminée ailleurs juste avant la lecture → arrêt, tâche récente et anciennes conservées', bad(t) && /vient de modifier/.test(said(t)) && d.some(x => x._id === 'neuve') && d.length === 13, { t, n: d.length });
    await show(A, S0); await go(D.lundi)(A); t = await toasts(A); ok('ecran : … une fois l\'écran à jour, relance volontaire → aboutit', good(t) && tue(await all()).length === 30, t);
  }

  // ── Contenu : vérification avant suppression, identité, réglage final, réseau muet ──
  if (on('contenu')) {
    const [A] = P; let t;
    for (const n of ['jour-remplacer', 'semaine-remplacer']) {
      const o = OPS[n]; await prep(o, 30, [A]); let cut = false; A.gate = async k => { if (k === 4) { await adb.doc('org_tasks/' + o.got(await all()).find(x => x.copiedFrom)._id).delete(); cut = true; } }; await fire(o, A); t = await toasts(A); A.gate = null;
      ok('contenu : ' + n + ', copie disparue avant la suppression → les 12 anciennes conservées, échec exact', cut && (await nA()) === 12 && bad(t) && /1 tâche\(s\) introuvable/.test(said(t)) && /29 sur 30 créée/.test(said(t)), t);
    }
    await prep(OPS.jour, 30, [A]); await fire(OPS.jour, A); await toasts(A); const id = (await all()).find(x => x.copiedFrom === 's020')._id;
    await prep(OPS.jour, 30, [A]); A.gate = async k => { if (k === 1) await adb.doc('org_tasks/' + id).set(task('Étrangère', { dayId: 'jeudi' })); }; await fire(OPS.jour, A); t = await toasts(A); A.gate = null; const d = await all();
    ok('contenu : identifiant pris par une autre tâche → elle est conservée, la copie est faite à côté', d.find(x => x._id === id).title === 'Étrangère' && OPS.jour.got(d).length === 30 && good(t), t);
    await fresh(); await r0.set({ slotConfig: { mardi: ['soir'] } }); await show(A, S0); A.gate = async k => { if (k === 1) await adb.doc('org_tasks/a011').update({ done: true }); }; await set(A, `${O}._resetSlot('mardi','matin')`); await click(A, 'Réinitialiser'); t = await toasts(A); A.gate = null;
    ok('contenu : créneau réinitialisé avec réserve → réglage final non écrit, tâche modifiée conservée, réserve et nombre annoncés', JSON.stringify((await cfg(S0)).slotConfig.mardi) === '["soir"]' && (await adb.doc('org_tasks/a011').get()).exists && bad(t) && /NON réinitialisé : 11 supprimée\(s\), 1 tâche\(s\) conservée/.test(said(t)), t);
    await fresh(); const mute = door(); A.gate = async k => { if (k === 3) await mute.open; }; const t0 = Date.now(); await go(D.lundi)(A); t = await toasts(A, 45000); const sec = Math.round((Date.now() - t0) / 1000), snap = canon(await all()); await A.waitForTimeout(4000);
    ok('contenu : réseau muet au 3e lot → échec annoncé avant 40 s avec le nombre exact, puis plus aucune écriture', bad(t) && sec < 40 && /16 sur 30 créée/.test(said(t)) && (await nS()) === 16 && canon(await all()) === snap, { t, sec });
    A.gate = null; mute.rel(); await A.waitForTimeout(1500);
  }

  // ── « Dupliquer la semaine » / « Initialiser » : semaine relue, marqueur ──
  if (on('initialisation')) {
    const [A, B] = P; let t, txt, h; const here = async () => (await all()).filter(x => x.weekKey === S1), seed = async () => JSON.stringify((await cfg(S1)).seed || null);
    const ask = () => A.evaluate(() => { const d = document.getElementById('or-carry-dlg'); return d && document.getElementById('modal-bg').classList.contains('show') ? d.innerText : ''; });
    const outcome = async () => { for (let i = 0; i < 200; i++) { const q = await ask(), n = await A.evaluate(() => window.__t.length); if (q || n) break; await A.waitForTimeout(100); } txt = await ask(); t = await A.evaluate(() => window.__t.splice(0)); h = await here(); A.gate = null; };
    const D2 = 'org_tasks/seed_' + S1 + '_d2';
    await setAll(many(30, 's', { type: 'hebdomadaire', dayId: null, slot: null })); await show(A, S0); A.gate = async k => { if (k === 2) await r1.set({ removed: { 'c:s029': { title: 'Ronde s29', by: 'r9' } } }, { merge: true }); }; await OPS.semaine.open(A); await click(A, 'Dupliquer'); await outcome();
    ok('initialisation : tâche supprimée de la destination PENDANT « Dupliquer la semaine » → question, jamais recréée d\'office', /Ronde s29/.test(txt) && !h.some(x => x.title === 'Ronde s29') && h.length > 0 && !t.length, { txt: txt.slice(0, 150), n: h.length, t });
    for (const n of [8, 30]) {
      await prep(OPS.initialiser, n, [A]); let once = 0; A.gate = async () => { if (!once++) { await adb.doc('org_tasks/manuelle').set(task('Ronde s0', { type: 'hebdomadaire', dayId: null, slot: null, weekKey: S1, description: 'autre' })); await r1.set({ copyRev: 7 }, { merge: true }); } }; await OPS.initialiser.act(A); await outcome();
      ok('initialisation : autre écriture pendant « Initialiser » (' + n + ' tâches) → semaine relue, question posée, pas de marqueur', once > 0 && /Ronde s0/.test(txt) && await seed() === 'null' && !h.some(x => x.isDefault) && !t.length, { txt: txt.slice(0, 200), n: h.length, t });
    }
    await prep(OPS.initialiser, 8, P); const wake = await sleepAt(A, OPS.initialiser.act, 1); await OPS.initialiser.act(B); const tb = await toasts(B); await adb.doc(D2).delete(); const by = await seed(), pre = canon(await all()); t = await wake();
    ok('initialisation : A endormi dans « Initialiser », B a terminé → A n\'ajoute et ne réécrit rien, marqueur de B intact, aucun ajout annoncé', good(tb) && by !== 'null' && canon(await all()) === pre && await seed() === by && t.length === 1 && !/tâches? ajoutée/.test(said(t)), { t, tb });
    await prep(OPS.initialiser, 8, [A]); let once = 0; A.gate = async () => { if (!once++) await adb.doc(D2).set(task('Contrôle stock EPI', { weekKey: S1, type: 'hebdomadaire', dayId: null, slot: null, isDefault: true, done: true, doneBy: 'Kevin' })); }; await OPS.initialiser.act(A); t = await toasts(A); A.gate = null;
    ok('initialisation : contrôle déjà créé et validé pendant « Initialiser » → validation conservée, 7 ajouts annoncés', once > 0 && (await adb.doc(D2).get()).data().doneBy === 'Kevin' && (await here()).length === 8 && /— 7 tâches ajoutées/.test(said(t)), t);
  }

  // ── Messages de réussite : texte et nombre comparés à la base ──
  if (on('comptage')) {
    const [A, B] = P; let t; const run = async (n, k, p) => { await fire(OPS[n], p || A); t = await toasts(p || A); return said(t); }, one = () => t.length === 1 && !t[0][1];
    for (const [n, re, again] of [['jour', /^Lundi → Mardi : 30 tâche\(s\) copiée\(s\) ✓$/, /^Aucune tâche copiée : 30 déjà présente\(s\)$/], ['jour-remplacer', /^Lundi → Mardi : 30 tâche\(s\) copiée\(s\) ✓$/], ['creneau', /30 tâche\(s\) copiée\(s\) ✓$/, /^Aucune tâche copiée : 30 déjà présente\(s\)$/], ['modele', /^Modèle "Type" appliqué ✓$/, /30 déjà présente/], ['semaine', /✓ — 30 tâches copiées$/, /^Aucune tâche ajoutée vers .* : 30 déjà présentes$/], ['vider', /^Créneau vidé$/], ['validations', /^Validations réinitialisées ✓$/], ['initialiser', /✓ — 30 tâches ajoutées$/]]) {
      await prep(OPS[n], 30, [A]); await run(n); ok('comptage : ' + n + ' → un seul message, succès et nombre exacts', one() && re.test(said(t)) && (await verdict(OPS[n], 30)).length === 0, t);
      if (again) { await show(A, OPS[n].week); await run(n); ok('comptage : ' + n + ' relancé → « déjà présentes », pas de succès annoncé', one() && again.test(said(t)) && !/✓/.test(said(t)), t); }
    }
    await prep(OPS.jour, 30, P); A.fault = k => k > 2 ? 'coupe' : null; await run('jour'); const n = OPS.jour.got(await all()).length; await age(40); await show(B, S0); await run('jour', 0, B);
    ok('comptage : reprise par un autre appareil → ' + (30 - n) + ' copiées et ' + n + ' déjà présentes, exactement', n > 0 && n < 30 && one() && said(t) === `Lundi → Mardi : ${30 - n} tâche(s) copiée(s), ${n} déjà présente(s) ✓`, t);
  }

  // ── Écouteur temps réel en retard (réseau lent) : aucune fausse alerte ──
  if (on('lent')) {
    const [A] = P; for (const n of ['jour-remplacer', 'modele-remplacer', 'semaine-remplacer', 'semaine', 'initialiser']) { const o = OPS[n], before = await prep(o, 30, [A]); A.slow = 500; await fire(o, A); const t = await toasts(A), why = await verdict(o, 30, before), m = max(A); A.slow = 0; await A.waitForTimeout(700);
      ok('lent : ' + n + ', temps réel en retard de 0,5 s → complet, sans fausse alerte', why.length === 0 && good(t) && m <= 9, { why, t, m }); }
  }

  // ── Opérations ignorées, suppressions interrompues ──
  if (on('messages')) {
    const [A] = P; await setAll(Object.assign(D.lundi.tasks(), D.mercredi.tasks())); await show(A, S0); let rel; const g = new Promise(x => { rel = x; }); A.gate = async k => { if (k === 1) await g; };
    await D.lundi.open(A); await click(A, 'Dupliquer'); await A.waitForTimeout(500); await D.mercredi.open(A); await click(A, 'Dupliquer'); await A.waitForTimeout(400);
    const m = await A.evaluate(() => window.__t.splice(0)); rel(); const t = await toasts(A); A.gate = null;
    ok('messages : autre opération sur le même jour, même appareil → « NON lancée », la première aboutit', m.length === 1 && m[0][1] && /NON lancée/.test(m[0][0]) && good(t) && tue(await all()).length === 30, { m, t });
    await prep(OPS.vider, 30, [A]); A.fault = k => k > 2 ? 'coupe' : null; await fire(OPS.vider, A); const u = await toasts(A);
    ok('messages : « Vider » interrompu → parle de tâches SUPPRIMÉES, avec le nombre exact', bad(u) && new RegExp((30 - OPS.vider.got(await all()).length) + ' sur 30 supprimée').test(u[0][0]) && !/enregistrée|créée/.test(u[0][0]), u);
  }

  // ── Changements faits par quelqu'un d'autre PENDANT l'opération ──
  if (!ONLY.length || ONLY.includes('entretemps')) {
    const [A] = P; const mid = async (o, n, change) => { await prep(o, n, [A]); A.gate = async k => { if (k === 2) await change(); }; await fire(o, A); const t = await toasts(A); A.gate = null; return { t, d: await all() }; };
    let r = await mid(OPS.vider, 30, () => adb.doc('org_tasks/s029').update({ dayId: 'mardi', slot: 'soir' }));
    ok('entretemps : tâche déplacée pendant « Vider » → conservée', r.d.some(x => x._id === 's029' && x.dayId === 'mardi') && !r.d.some(x => x.slot === 'matin'), r.t);
    r = await mid(OPS.validations, 30, () => adb.doc('org_tasks/s029').update({ doneBy: 'Jordan', doneAt: new Date(), done: true }));
    ok('entretemps : tâche revalidée pendant « Réinitialiser les validations » → nouvelle validation conservée', r.d.find(x => x._id === 's029').doneBy === 'Jordan' && r.d.filter(x => x.done).length === 1, r.t);
    r = await mid(OPS['jour-remplacer'], 30, () => adb.doc('org_tasks/neuve').set(task('Ajoutée à l\'instant', { dayId: 'mardi' })));
    ok('entretemps : tâche ajoutée pendant « Remplacer » → conservée', r.d.some(x => x._id === 'neuve') && OPS['jour-remplacer'].got(r.d).length === 31, r.t);
    r = await mid(OPS.semaine, 30, () => adb.doc('org_config/' + S1).set({ closed: true }, { merge: true }));
    ok('entretemps : semaine clôturée pendant « Dupliquer » → arrêt, échec annoncé, plus aucune écriture', bad(r.t) && /clôturée/.test(r.t[0][0]) && OPS.semaine.got(r.d).length < 30, { t: r.t, n: OPS.semaine.got(r.d).length });
    // Page fermée brutalement en cours d'opération, reprise ailleurs.
    await prep(OPS.initialiser, 30, P); let hit; const h = new Promise(x => { hit = x; }); A.gate = async k => { if (k === 3) { hit(); await new Promise(() => {}); } };
    await fire(OPS.initialiser, A); await h; await A.context().close();
    const partial = OPS.initialiser.got(await all()).length; await show(P[1], S1); await fire(OPS.initialiser, P[1]); const t = await toasts(P[1]), why = await verdict(OPS.initialiser, 30);
    ok('entretemps : page fermée pendant « Initialiser » (' + partial + ' tâches écrites) → terminé depuis un autre appareil', partial > 0 && partial < 30 && why.length === 0 && good(t), { why, t });
  }
  ok('Z.1 Aucune erreur JavaScript', errs.length === 0, errs.slice(0, 3));
  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
