// Test de bout en bout — PHASE D1 : lots Firestore. La VRAIE application
// (index.html, vrai SDK) contre les ÉMULATEURS Functions (verifyPin), Auth et
// Firestore (vraies firestore.rules). Données FICTIVES uniquement.
//
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/d1_batches_e2e_test.js"
//
// Couvre : suppression d'un équipement PMP avec 1, 4, 10, 20, 21, 30 missions
// (pmp.js:_deleteEquipmentSafely — lots de 10, reprise individuelle,
// idempotence, équipement supprimé seulement si tout est traité, bilan) ;
// reprise après interruption ; refus technicien et responsable rétrogradé ;
// promoteWeeklyToActive (21 tâches, nettoyage ciblé des coches en dernier, échec partiel
// sans remise à zéro) ; rotation hebdomadaire reprise après échec ;
// config/assignments (option A).
'use strict';
const path = require('path');
const http = require('http');
const fs = require('fs');
const crypto = require('crypto');
const { chromium } = (function () {
  try { return require('playwright'); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
  if (process.env.PLAYWRIGHT_REQUIRE_PATH) return require(process.env.PLAYWRIGHT_REQUIRE_PATH);
  return require('/opt/node22/lib/node_modules/playwright');
})();
const ROOT = path.join(__dirname, '..');
const PORT = 8824;
const BASE = 'http://127.0.0.1:' + PORT;
const PROJECT = 'demo-maintix-pin';
const FUNCTIONS_DIR = path.join(ROOT, 'functions');
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (780s)'); process.exit(2); }, 780000);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
http.createServer((req, res) => {
  const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/$/, '/index.html');
  const f = path.join(ROOT, rel);
  if (!f.startsWith(ROOT) || rel.startsWith('/.git') || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
}).listen(PORT, '127.0.0.1');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

(async () => {
  process.chdir(FUNCTIONS_DIR);
  process.env.GCLOUD_PROJECT = PROJECT;
  const admin = require(path.join(FUNCTIONS_DIR, 'node_modules', 'firebase-admin'));
  if (admin.apps.length === 0) admin.initializeApp({ projectId: PROJECT });
  const adb = admin.firestore();
  const TS = admin.firestore.Timestamp;
  await adb.collection('config').doc('week').set({ label: 'S', num: 1 });
  for (const p of [
    { id: 'kevin', name: 'Kevin', role: 'responsable', rank: 'responsable', pin: '1111' },
    { id: 'jordan', name: 'Jordan', role: 'technicien', rank: 'utilisateur', pin: '2222' },
    { id: 'dorian', name: 'Dorian', role: 'technicien', rank: 'utilisateur', pin: '3333' },
    { id: 'lucas', name: 'Lucas', role: 'technicien', rank: 'utilisateur', pin: '4444' },
  ]) {
    await adb.collection('users').doc(p.id).set({ name: p.name, role: p.role, rank: p.rank, color: '#00aa00' });
    await adb.collection('users_private').doc(p.id).set({ pin: sha(p.pin) });
  }
  const browser = await chromium.launch();
  const DEBUG_TOKEN = 'e2e-jeton-debogage-enregistre-0001';
  const b64u = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const appToken = (appId) => b64u({ alg: 'RS256', typ: 'JWT', kid: 'e2e' }) + '.' + b64u({ sub: appId, iss: 'https://firebaseappcheck.googleapis.com/98524288307', aud: ['projects/98524288307', 'projects/' + PROJECT], iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }) + '.c2ltdWxl';
  const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  const newDevice = async () => {
    const ctx = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
    await ctx.addInitScript({ content: 'try{localStorage.setItem("mx_appcheck_debug_token",' + JSON.stringify(DEBUG_TOKEN) + ')}catch(e){}' });
    await ctx.addInitScript(() => { document.addEventListener('DOMContentLoaded', () => { const s = document.createElement('style'); s.textContent = '#notif-onboard{display:none!important}'; document.head.appendChild(s); }); });
    await ctx.route('**/*', async (route) => {
      const req = route.request(), u = new URL(req.url());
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
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    return { ctx, page, errs };
  };
  const ev = (page, fn, ...a) => page.evaluate(fn, ...a);
  const boot = async (page) => {
    await page.goto(BASE + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => typeof auth !== 'undefined' && auth.currentUser && window.MX && MX.state && (MX.state.users || []).length >= 4, null, { timeout: 30000 });
    await page.waitForTimeout(1000);
    await ev(page, () => { const o = document.getElementById('ver-modal-overlay'); if (o) o.remove(); });
  };
  const pinLogin = (page, id, pin) => ev(page, async (a) => {
    MX.Auth.selectUser(a.id); await new Promise(r => setTimeout(r, 150));
    document.getElementById('pin-input').value = a.pin;
    await MX.Auth.confirmPin(); await new Promise(r => setTimeout(r, 1800));
    const o = document.getElementById('ver-modal-overlay'); if (o) o.remove();
    return MX.state.currentUser && MX.state.currentUser.id;
  }, { id, pin });
  const attempt = (page, fnBody, arg) => ev(page, async (a) => {
    try { const r = await (new Function('a', 'return (async () => {' + a.body + '})()'))(a.arg); return { ok: true, r }; }
    catch (e) { return { ok: false, code: String(e.code || e.message), msg: String(e.message || '') }; }
  }, { body: fnBody, arg });
  const doc = async (c, id) => { const s = await adb.collection(c).doc(id).get(); return s.exists ? s.data() : null; };

  // Équipement PMP fictif avec n interventions, chacune liée à une mission.
  const seedEq = async (eqId, n, opts) => {
    const o = opts || {};
    for (let i = 0; i < n; i += 400) {
      const b = adb.batch();
      for (let k = i; k < Math.min(n, i + 400); k++) {
        b.set(adb.collection('pmp_interventions').doc(eqId + '_int' + k), { equipmentId: eqId, name: 'Intervention ' + k, status: 'planifiee' });
        const m = { text: 'Mission PMP ' + k, title: 'Mission PMP ' + k, pmpIntId: eqId + '_int' + k, isPmp: true, done: false, assignedTo: 'Jordan', ts: TS.now() };
        if (o.preTrashed && k < o.preTrashed) Object.assign(m, { inTrash: true, trashedAt: TS.fromMillis(1700000000000), trashedBy: 'Run précédent', trashReason: 'Équipement supprimé', _trashType: 'Mission PMP' });
        b.set(adb.collection('missions').doc(eqId + '_m' + k), m);
      }
      await b.commit();
    }
    await adb.collection('pmp_plans').doc(eqId + '_plan').set({ equipmentId: eqId, name: 'Plan ' + eqId });
    await adb.collection('pmp_equipments').doc(eqId).set({ name: 'Équipement ' + eqId, type: 'test' });
  };
  const missionsState = async (eqId, n) => {
    let trashed = 0, total = 0, prev = 0;
    for (let k = 0; k < n; k++) { const d = await doc('missions', eqId + '_m' + k); if (d) { total++; if (d.inTrash === true) trashed++; if (d.trashedBy === 'Run précédent') prev++; } }
    return { trashed, total, prev };
  };

  const R = await newDevice();
  await boot(R.page);
  ok('0.1 Connexion PIN de Kevin (responsable)', (await pinLogin(R.page, 'kevin', '1111')) === 'kevin');
  const J = await newDevice();
  await boot(J.page);
  ok('0.2 Connexion PIN de Jordan (technicien)', (await pinLogin(J.page, 'jordan', '2222')) === 'jordan');

  // ═══ 1. Suppression d'équipements PMP ═══
  console.log('\n--- 1. Suppression d\'un équipement : 1, 4, 10, 20, 21, 30 missions ---');
  for (const n of [1, 4, 10, 20, 21, 30]) {
    const eq = 'eq' + n;
    await seedEq(eq, n);
    const a = await attempt(R.page, 'return await MX.Pages.PMP._deleteEquipmentSafely(a);', eq);
    const st = await missionsState(eq, n);
    const ints = (await adb.collection('pmp_interventions').where('equipmentId', '==', eq).get()).docs.map(d => d.data());
    ok('1.1 ' + n + ' mission(s) : toutes en corbeille, aucune perdue ni dupliquée, interventions et plan en corbeille, équipement supprimé — bilan exact',
      a.ok && a.r.equipmentDeleted === true && a.r.missions.done === n && a.r.missions.failed.length === 0 && st.trashed === n && st.total === n
      && ints.length === n && ints.every(i => i.inTrash === true) && (await doc('pmp_plans', eq + '_plan')).inTrash === true && (await doc('pmp_equipments', eq)) === null,
      { a, st });
  }

  console.log('\n--- 2. Reprise après interruption ---');
  // Interruption simulée : un passage précédent (page fermée) a déjà mis 12
  // missions sur 30 en corbeille, sans supprimer l'équipement.
  await seedEq('eqR', 30, { preTrashed: 12 });
  const rr = await attempt(R.page, 'return await MX.Pages.PMP._deleteEquipmentSafely(a);', 'eqR');
  const sR = await missionsState('eqR', 30);
  ok('2.1 Reprise : 12 déjà en corbeille ignorées (trashedAt/trashedBy NON réécrits), 18 traitées, équipement supprimé', rr.ok && rr.r.missions.already === 12 && rr.r.missions.done === 18 && sR.prev === 12 && sR.trashed === 30 && sR.total === 30 && rr.r.equipmentDeleted === true, { r: rr.r, sR });
  const again = await attempt(R.page, 'return await MX.Pages.PMP._deleteEquipmentSafely(a);', 'eqR');
  ok('2.2 Relance après succès : rien à refaire, aucune écriture en double', again.ok && again.r.missions.done === 0 && again.r.missions.failed.length === 0 && (await missionsState('eqR', 30)).prev === 12, again);

  console.log('\n--- 3. Refus : technicien et responsable rétrogradé ---');
  await seedEq('eqT', 21);
  const rt = await attempt(J.page, 'return await MX.Pages.PMP._deleteEquipmentSafely(a);', 'eqT');
  const sT = await missionsState('eqT', 21);
  const intsT = (await adb.collection('pmp_interventions').where('equipmentId', '==', 'eqT').get()).docs.map(d => d.data());
  // Phase D2-B1 : un technicien ne peut plus LIRE les interventions PMP d'un
  // équipement (seulement les siennes) : le refus intervient dès la première
  // lecture, avant toute écriture — même invariant : rien modifié, équipement conservé.
  const deniedEarly = (x) => !x.ok && /permission-denied/.test(x.code);
  ok('3.1 Technicien : refusé par le serveur (lecture PMP refusée dès D2-B1, ou 21 missions refusées), aucune modifiée, ÉQUIPEMENT CONSERVÉ', (deniedEarly(rt) || (rt.ok && rt.r.equipmentDeleted === false && rt.r.missions.failed.length === 21 && rt.r.missions.failed.every(f => f.code === 'permission-denied'))) && sT.trashed === 0 && (await doc('pmp_equipments', 'eqT')) !== null, { rt: rt.ok ? rt.r.missions : rt.code, sT });
  ok('3.1b Arrêt à la première étape refusée : interventions et plan PMP NON mis en corbeille (aucun état incohérent)', intsT.every(i => !i.inTrash) && !(await doc('pmp_plans', 'eqT_plan')).inTrash && (deniedEarly(rt) || (rt.r.interventions.done === 0 && rt.r.plans.done === 0)), { done: rt.r && rt.r.interventions });
  await adb.collection('users').doc('kevin').set({ role: 'technicien', rank: 'utilisateur' }, { merge: true });
  const rd = await attempt(R.page, 'return await MX.Pages.PMP._deleteEquipmentSafely(a);', 'eqT');
  ok('3.2 Responsable rétrogradé (interface encore « responsable ») : refusé par le serveur, rien modifié, équipement conservé', (deniedEarly(rd) || (rd.ok && rd.r.equipmentDeleted === false && rd.r.missions.failed.length === 21)) && (await missionsState('eqT', 21)).trashed === 0 && (await doc('pmp_equipments', 'eqT')) !== null, rd.r && rd.r.missions);
  await adb.collection('users').doc('kevin').set({ role: 'responsable', rank: 'responsable' }, { merge: true });
  const rk = await attempt(R.page, 'return await MX.Pages.PMP._deleteEquipmentSafely(a);', 'eqT');
  ok('3.3 Après rétablissement du rôle : reprise complète (21 missions), équipement supprimé', rk.ok && rk.r.equipmentDeleted === true && rk.r.missions.done === 21 && (await missionsState('eqT', 21)).trashed === 21, rk.r && rk.r.missions);

  console.log('\n--- 4. Interface : confirmation et bilan ---');
  await seedEq('eqUI', 4);
  await ev(R.page, () => MX.showPage('pmp')); await R.page.waitForTimeout(800);
  await ev(R.page, () => MX.Pages.PMP._delEq('eqUI')); await R.page.waitForTimeout(300);
  await ev(R.page, () => { const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => /Supprimer/.test(x.textContent)); b.click(); });
  const rep = await (async () => { const end = Date.now() + 15000; while (Date.now() < end) { const t = await ev(R.page, () => { const m = document.getElementById('m-title'); return m && /Bilan de la suppression/.test(m.textContent) ? document.getElementById('m-body').innerText : null; }); if (t) return t; await sleep(300); } return null; })();
  ok('4.1 Bilan affiché (missions, interventions, plans, équipement supprimé)', !!rep && /Missions : 4 mise\(s\) en corbeille/.test(rep) && /supprimé/.test(rep), rep);

  // ═══ 5. promoteWeeklyToActive ═══
  console.log('\n--- 5. promoteWeeklyToActive : 21 tâches ---');
  const KEYS21 = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'].flatMap(d => ['matin', 'journee', 'soir'].map(s => d + '_' + s));
  const tasks21 = {}; KEYS21.forEach(k => { tasks21[k] = [{ id: 'nt_' + k, text: 'Nouvelle tâche ' + k, order: 0 }]; });
  // Clés relatives à la semaine RÉELLE (helpers.js:checkKey) : une coche d'une
  // semaine passée (OLDK, à nettoyer) et une de la semaine active (ACTK, à garder).
  const WK5 = await ev(R.page, () => { const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); const p = new Date(); p.setDate(p.getDate() - 7); return { cur: MX.weekKeyOf(new Date()), prev: MX.weekKeyOf(p), dCur: iso(new Date()), dPrev: iso(p) }; });
  const OLDK = 'jordan_' + WK5.prev + '_' + WK5.dPrev + '_matin_t1', ACTK = 'jordan_' + WK5.cur + '_' + WK5.dCur + '_matin_t1';
  const seedLegacy = async () => {
    await adb.collection('config').doc('checks').set({ [OLDK]: true, [ACTK]: true });
    await adb.collection('config').doc('assignments').set({ lundi_matin: 'Jordan' });
    for (const k of KEYS21) await adb.collection('tasks').doc(k).set({ items: [{ id: 'old_' + k, text: 'Ancienne ' + k }] });
  };
  await seedLegacy();
  const pt = await attempt(J.page, 'return await MX.DB.promoteWeeklyToActive(a.t, a.wk);', { t: tasks21, wk: WK5.cur });
  ok('5.1 Technicien : échec « promote-partial », AUCUNE remise à zéro, anciennes tâches intactes',
    !pt.ok && pt.code === 'promote-partial' && (await doc('config', 'checks'))[OLDK] === true && (await doc('config', 'assignments')).lundi_matin === 'Jordan' && (await doc('tasks', 'lundi_matin')).items[0].id === 'old_lundi_matin', pt);
  await adb.collection('users').doc('kevin').set({ role: 'technicien', rank: 'utilisateur' }, { merge: true });
  const pd = await attempt(R.page, 'return await MX.DB.promoteWeeklyToActive(a.t, a.wk);', { t: tasks21, wk: WK5.cur });
  ok('5.2 Responsable rétrogradé : refusé, rien remis à zéro', !pd.ok && (await doc('config', 'checks'))[OLDK] === true && (await doc('tasks', 'mardi_soir')).items[0].id === 'old_mardi_soir', pd);
  await adb.collection('users').doc('kevin').set({ role: 'responsable', rank: 'responsable' }, { merge: true });
  const pk = await attempt(R.page, 'return await MX.DB.promoteWeeklyToActive(a.t, a.wk);', { t: tasks21, wk: WK5.cur });
  let allNew = true; for (const k of KEYS21) { const d = await doc('tasks', k); if (!(d && d.items.length === 1 && d.items[0].id === 'nt_' + k)) allNew = false; }
  { const c5 = await doc('config', 'checks');
  ok('5.3 Responsable : 21 tâches écrites (lots de 10), PUIS coches des semaines passées supprimées (semaine active CONSERVÉE) et affectations remises à zéro', pk.ok && pk.r.tasks === 21 && allNew && !(OLDK in c5) && c5[ACTK] === true && pk.r.checks.deleted === 1 && Object.keys(await doc('config', 'assignments')).length === 0, pk); }
  const pk2 = await attempt(R.page, 'return await MX.DB.promoteWeeklyToActive(a.t, a.wk);', { t: tasks21, wk: WK5.cur });
  let noDup = true; for (const k of KEYS21) { if ((await doc('tasks', k)).items.length !== 1) noDup = false; }
  ok('5.4 Relance (reprise) : idempotente, aucun doublon', pk2.ok && noDup);

  // ═══ 6. Rotation hebdomadaire reprise après échec ═══
  console.log('\n--- 6. Rotation de la semaine (ancienne checklist) ---');
  const wk = await ev(R.page, () => { const p = new Date(); p.setDate(p.getDate() - 7); return { cur: MX.weekKeyOf(new Date()), prev: MX.weekKeyOf(p) }; });
  await seedLegacy();
  await adb.collection('weekly_checks').doc(wk.cur).set({ weekKey: wk.cur, status: 'future', tasks: tasks21, checks: {}, assignments: {} });
  await adb.collection('users').doc('kevin').set({ role: 'technicien', rank: 'utilisateur' }, { merge: true });
  await ev(R.page, (p) => { localStorage.setItem('mx_cl_wk', p); }, wk.prev);
  await ev(R.page, () => MX.Pages.Checklist.renderWeekSlots()); await R.page.waitForTimeout(3000);
  ok('6.1 Rotation en échec (droits retirés) : NON marquée comme faite, rien remis à zéro', (await ev(R.page, () => localStorage.getItem('mx_cl_wk'))) === wk.prev && (await doc('config', 'checks'))[OLDK] === true);
  await adb.collection('users').doc('kevin').set({ role: 'responsable', rank: 'responsable' }, { merge: true });
  await R.page.reload({ waitUntil: 'load' });
  await R.page.waitForFunction(() => typeof auth !== 'undefined' && auth.currentUser && window.MX && MX.state && (MX.state.users || []).length >= 4, null, { timeout: 30000 });
  await R.page.waitForTimeout(1200);
  if (!(await ev(R.page, () => MX.state.currentUser && MX.state.currentUser.id))) await pinLogin(R.page, 'kevin', '1111');
  await ev(R.page, () => MX.Pages.Checklist.renderWeekSlots()); await R.page.waitForTimeout(4000);
  let rot = true; for (const k of KEYS21) { const d = await doc('tasks', k); if (!(d && d.items[0].id === 'nt_' + k)) rot = false; }
  { const c6 = await doc('config', 'checks');
  ok('6.2 Reprise au chargement suivant : tâches promues, coches passées supprimées (semaine active conservée), semaine marquée faite',
    rot && (await ev(R.page, () => localStorage.getItem('mx_cl_wk'))) === wk.cur && !(OLDK in c6) && c6[ACTK] === true && (await doc('weekly_checks', wk.cur)) === null); }

  // ═══ 7. config/assignments par l'application ═══
  console.log('\n--- 7. config/assignments ---');
  ok('7.1 Responsable : setAssignment', (await attempt(R.page, "await MX.DB.setAssignment('mardi', 'soir', 'Dorian');")).ok && (await doc('config', 'assignments')).mardi_soir === 'Dorian');
  const ta = await attempt(J.page, "await MX.DB.setAssignment('mardi', 'soir', 'Jordan');");
  const tr = await attempt(J.page, 'await MX.DB.resetChecks();');
  ok('7.2 Technicien : s\'affecter un créneau / remettre à zéro → refusé', !ta.ok && /permission-denied/.test(ta.code) && !tr.ok && (await doc('config', 'assignments')).mardi_soir === 'Dorian', { ta, tr });

  // ═══ 9. Reprise de rotation : coches préservées ═══
  console.log('\n--- 9. Reprise de rotation : coches de la semaine active préservées ---');
  const W = await ev(R.page, () => {
    const iso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    const at = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d; };
    return { cur: MX.weekKeyOf(at(0)), prev: MX.weekKeyOf(at(-7)), prev2: MX.weekKeyOf(at(-14)), next: MX.weekKeyOf(at(7)),
             dCur: iso(at(0)), dPrev: iso(at(-7)), dPrev2: iso(at(-14)), dNext: iso(at(7)) };
  });
  const K = {
    oldJ: 'jordan_' + W.prev + '_' + W.dPrev + '_matin_t1',
    oldUnderscore: 'name:Jean_Paul_' + W.prev + '_' + W.dPrev + '_soir_t_avec_souligne',
    oldDotted: 'name:J.P._' + W.prev2 + '_' + W.dPrev2 + '_journee_t2',
    activeJ: 'jordan_' + W.cur + '_' + W.dCur + '_matin_t1',
    futureJ: 'jordan_' + W.next + '_' + W.dNext + '_soir_t3',
    badOld: 'lundi_matin_t1', badFoo: 'foo', badShortWeek: 'jordan_2026_W4_2026-11-1_matin_t9',
  };
  const seedChecks = () => adb.collection('config').doc('checks').set({
    [K.oldJ]: true, [K.oldUnderscore]: true, [K.oldDotted]: true, [K.activeJ]: true, [K.futureJ]: true,
    [K.badOld]: true, [K.badFoo]: false, [K.badShortWeek]: true, _ck: K.activeJ, _ckBy: 'jordan',
  });
  const chk = () => doc('config', 'checks');
  const relaunch = async () => {
    await R.page.reload({ waitUntil: 'load' });
    await R.page.waitForFunction(() => typeof auth !== 'undefined' && auth.currentUser && window.MX && MX.state && (MX.state.users || []).length >= 4, null, { timeout: 30000 });
    await R.page.waitForTimeout(1200);
    if (!(await ev(R.page, () => MX.state.currentUser && MX.state.currentUser.id))) await pinLogin(R.page, 'kevin', '1111');
  };
  const rotate = async (inject) => {
    await ev(R.page, (p) => { localStorage.setItem('mx_cl_wk', p); }, W.prev);
    if (inject) await ev(R.page, inject);
    await ev(R.page, () => MX.Pages.Checklist.renderWeekSlots()); await R.page.waitForTimeout(4000);
    return ev(R.page, () => localStorage.getItem('mx_cl_wk'));
  };
  const futureDoc = () => adb.collection('weekly_checks').doc(W.cur).set({ weekKey: W.cur, status: 'future', tasks: tasks21, checks: {}, assignments: {} });

  ok('9.0 Format réel des clés : semaine extraite par motif (propriétaire / tâche avec « _ », nom avec « . »), clés non conformes non reconnues',
    await ev(R.page, (a) => MX.DB.checkKeyWeek(a.K.oldUnderscore) === a.W.prev && MX.DB.checkKeyWeek(a.K.oldDotted) === a.W.prev2 && MX.DB.checkKeyWeek(a.K.activeJ) === a.W.cur
      && MX.DB.checkKeyWeek(a.K.badOld) === null && MX.DB.checkKeyWeek(a.K.badFoo) === null && MX.DB.checkKeyWeek(a.K.badShortWeek) === null && MX.DB.checkKeyWeek('_ck') === null, { K, W }));

  // Scénario 1 — rotation réussie.
  await relaunch(); await seedChecks(); await futureDoc();
  await adb.collection('config').doc('assignments').set({ lundi_matin: 'Jordan' });
  const s1 = await rotate();
  let c = await chk();
  ok('9.1 Rotation réussie : anciennes semaines supprimées (y compris propriétaire avec « _ » et nom avec « . »), semaine active + future + clés non conformes + champs techniques CONSERVÉS, affectations remises à zéro, semaine marquée faite',
    s1 === W.cur && !(K.oldJ in c) && !(K.oldUnderscore in c) && !(K.oldDotted in c) && c[K.activeJ] === true && c[K.futureJ] === true
    && c[K.badOld] === true && c[K.badFoo] === false && c[K.badShortWeek] === true && c._ck === K.activeJ && c._ckBy === 'jordan'
    && Object.keys(await doc('config', 'assignments')).length === 0 && (await doc('weekly_checks', W.cur)) === null, c);

  // Scénario 2 — échec AVANT toute remise à zéro (droits retirés : tâches refusées).
  await relaunch(); await seedChecks(); await futureDoc();
  await adb.collection('users').doc('kevin').set({ role: 'technicien', rank: 'utilisateur' }, { merge: true });
  const s2 = await rotate();
  c = await chk();
  ok('9.2 Échec avant la remise à zéro : rien supprimé (toutes les clés présentes), rotation NON marquée faite', s2 === W.prev && Object.keys(c).length === 10 && K.oldJ in c && K.oldDotted in c, Object.keys(c).length);
  await adb.collection('users').doc('kevin').set({ role: 'responsable', rank: 'responsable' }, { merge: true });

  // Scénario 3 — échec APRÈS la promotion des tâches (suppression du modèle
  // de semaine en panne : injection d'une erreur réseau côté client).
  await relaunch(); await seedChecks(); await futureDoc();
  const s3 = await rotate(() => { const o = MX.DB.deleteWeeklyChecks; MX.DB.deleteWeeklyChecks = async () => { MX.DB.deleteWeeklyChecks = o; const e = new Error('réseau indisponible (simulé)'); e.code = 'unavailable'; throw e; }; });
  c = await chk();
  let promoted = true; for (const k of KEYS21) { const d = await doc('tasks', k); if (!(d && d.items[0].id === 'nt_' + k)) promoted = false; }
  ok('9.3 Échec après la promotion : tâches promues, anciennes semaines nettoyées, semaine active intacte, rotation NON marquée faite (modèle de semaine toujours présent)',
    s3 === W.prev && promoted && !(K.oldJ in c) && c[K.activeJ] === true && (await doc('weekly_checks', W.cur)) !== null, { s3, c });

  // Scénario 4 — le technicien coche plusieurs tâches APRÈS le premier échec.
  const NEW = ['jordan_' + W.cur + '_' + W.dCur + '_soir_n1', 'jordan_' + W.cur + '_' + W.dCur + '_soir_n2', 'jordan_' + W.cur + '_' + W.dCur + '_journee_n3'];
  const t4 = await attempt(J.page, 'for (const k of a) await MX.DB.setCheck(k, true);', NEW);
  const lateOld = 'jordan_' + W.prev + '_' + W.dPrev + '_soir_tard';
  const t4b = await attempt(J.page, 'await MX.DB.setCheck(a, true);', lateOld);
  c = await chk();
  ok('9.4 Après l\'échec : le technicien coche 3 tâches de la semaine active (et 1 ancienne)', t4.ok && t4b.ok && NEW.every(k => c[k] === true) && c[lateOld] === true, { t4, t4b });

  // Scénario 5 / 6 / 7 — le responsable relance la rotation.
  await relaunch();
  const s5 = await rotate();
  c = await chk();
  let noDup9 = true; for (const k of KEYS21) { const d = await doc('tasks', k); if (!(d && d.items.length === 1 && d.items[0].id === 'nt_' + k)) noDup9 = false; }
  ok('9.5 Reprise par le responsable : rotation terminée et marquée faite, modèle de semaine supprimé', s5 === W.cur && (await doc('weekly_checks', W.cur)) === null, s5);
  ok('9.6 Coches de la semaine active TOUTES présentes après la reprise (y compris les 3 faites après l\'échec)', c[K.activeJ] === true && NEW.every(k => c[k] === true), c);
  ok('9.7 Anciennes semaines traitées (coche ancienne ajoutée après l\'échec supprimée), futures et non conformes conservées, tâches sans doublon',
    !(lateOld in c) && !(K.oldJ in c) && c[K.futureJ] === true && c[K.badOld] === true && c[K.badShortWeek] === true && noDup9, c);

  // Scénario 8 — deuxième reprise : aucun doublon, aucune coche supprimée.
  const before8 = JSON.stringify(Object.keys(c).sort());
  await futureDoc();
  await relaunch();
  const s8 = await rotate();
  c = await chk();
  let noDup8 = true; for (const k of KEYS21) { if ((await doc('tasks', k)).items.length !== 1) noDup8 = false; }
  ok('9.8 Deuxième reprise : aucune coche supprimée (mêmes clés), aucun doublon de tâche', s8 === W.cur && JSON.stringify(Object.keys(c).sort()) === before8 && noDup8, { before8, after: Object.keys(c).sort() });

  // Scénario 9 — erreur PENDANT la suppression des coches : aucune perte.
  await relaunch(); await seedChecks(); await futureDoc();
  await adb.collection('config').doc('assignments').set({ lundi_matin: 'Jordan' });
  const before9 = JSON.stringify(await chk());
  const s9 = await rotate(() => {
    const P = firebase.firestore.DocumentReference.prototype, o = P.update;
    P.update = function () { if (this.path === 'config/checks') { P.update = o; return Promise.reject(Object.assign(new Error('écriture interrompue (simulé)'), { code: 'unavailable' })); } return o.apply(this, arguments); };
  });
  ok('9.9 Erreur pendant la suppression : AUCUNE coche perdue (document identique), affectations intactes, rotation NON marquée faite',
    s9 === W.prev && JSON.stringify(await chk()) === before9 && (await doc('config', 'assignments')).lundi_matin === 'Jordan', { s9 });
  await relaunch();
  const s9b = await rotate();
  c = await chk();
  ok('9.10 Reprise après l\'erreur : nettoyage ciblé effectué, semaine active conservée', s9b === W.cur && !(K.oldJ in c) && c[K.activeJ] === true && c[K.badOld] === true);

  // Branche « aucune semaine préparée » : même nettoyage ciblé.
  await seedChecks();
  await adb.collection('weekly_checks').doc(W.cur).delete();
  await relaunch();
  const s10 = await rotate();
  c = await chk();
  ok('9.11 Rotation sans semaine préparée : nettoyage ciblé (jamais set({})), semaine active conservée', s10 === W.cur && !(K.oldJ in c) && !(K.oldDotted in c) && c[K.activeJ] === true && c[K.futureJ] === true && c[K.badFoo] === false, c);
  {
    const srcCl = fs.readFileSync(path.join(ROOT, 'assets/js/pages/checklist.js'), 'utf8');
    const rot = srcCl.slice(srcCl.indexOf('async function _runWeekRotation'), srcCl.indexOf('async function _ensureWeekSystem'));
    const srcDb = fs.readFileSync(path.join(ROOT, 'assets/js/db.js'), 'utf8');
    const prom = srcDb.slice(srcDb.indexOf('async function promoteWeeklyToActive'), srcDb.indexOf('// ── CHAUFFAGE CTA/VC'));
    const globalReset = /doc\(['"]checks['"]\)\s*,\s*\{\s*\}\s*\)|checks\(\)\.set\(\s*\{\s*\}\s*\)/;
    ok('9.12 Rotation et promotion : plus aucune remise à zéro globale de config/checks (set({}))', rot.length > 100 && prom.length > 100 && !globalReset.test(rot) && !globalReset.test(prom) && /resetChecksBeforeWeek\(currKey\)/.test(rot) && /promoteWeeklyToActive\(futureDoc\.tasks, currKey\)/.test(rot));
  }

  ok('8.1 Aucune erreur JavaScript', R.errs.length === 0 && J.errs.length === 0, R.errs.concat(J.errs).slice(0, 3));
  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(2); });
