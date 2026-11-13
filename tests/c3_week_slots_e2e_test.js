// Test de bout en bout — SÉCURISATION PHASE C3 (+ finalisation C2) : coches
// des créneaux (week_slot_checks), fonctionnement HORS LIGNE (file d'attente
// du SDK, synchronisation, refus, conflits, réaffectation, session perdue,
// reprise après rechargement), propriété des coches / notes, RVI (couche de
// chargement, moteur inchangé), purge groupée de la corbeille par lots.
// La VRAIE application (index.html, vrai SDK) contre les ÉMULATEURS
// Functions (verifyPin), Auth et Firestore (vraies firestore.rules). Données
// de test FICTIVES uniquement (jamais celles de novembre).
//
//   PIN_PEPPER=<clé de test ≥ 32 caractères> npx firebase emulators:exec \
//     --only functions,firestore,auth --project demo-maintix-pin "node tests/c3_week_slots_e2e_test.js"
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
const PORT = 8823;
const BASE = 'http://127.0.0.1:' + PORT;
const PROJECT = 'demo-maintix-pin';
const FUNCTIONS_DIR = path.join(ROOT, 'functions');
let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (780s)'); process.exit(1); }, 780000);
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
  const FV = admin.firestore.FieldValue;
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
    try { await (new Function('a', 'return (async () => {' + a.body + '})()'))(a.arg); return 'ok'; }
    catch (e) { return String(e.code || e.message); }
  }, { body: fnBody, arg });
  const doc = async (c, id) => { const s = await adb.collection(c).doc(id).get(); return s.exists ? s.data() : null; };
  const waitFor = async (fn, ms) => { const end = Date.now() + (ms || 10000); while (Date.now() < end) { const v = await fn(); if (v) return v; await sleep(300); } return null; };

  // ═══ Semaine COURANTE fictive (calculée par l'application) ═══
  const T = await newDevice();
  await boot(T.page);
  const cal = await ev(T.page, () => ({ wk: MX.weekKeyOf(new Date()), day: MX.todayId() }));
  const WK = cal.wk, DAY = cal.day;
  const inst = (id, userId, userName, tasks) => ({ id, templateId: 'tpl', name: 'Créneau ' + id, icon: '', color: '#6B7280', start: '00:00', end: '23:59', userId, userName, order: 0,
    tasks: tasks.map((t, i) => ({ id: t, text: 'Tâche ' + t, order: i, done: false })) });
  const weekDoc = (jOwner) => ({ weekKey: WK, weekLabel: 'Semaine test', days: { [DAY]: [
    inst('iJ', jOwner === undefined ? 'jordan' : jOwner.id, jOwner === undefined ? 'Jordan' : jOwner.name, ['ta', 'tb', 'tc']),
    inst('iD', 'dorian', 'Dorian', ['td']),
  ] } });
  await adb.collection('week_slots').doc(WK).set(weekDoc());
  const rawWeekBefore = JSON.stringify((await doc('week_slots', WK)).days);
  const WSC = () => doc('week_slot_checks', WK);
  console.log('Semaine de test : ' + WK + ', jour ' + DAY);

  // ═══ 1. Coche en ligne ═══
  console.log('\n--- 1. Coche en ligne (technicien titulaire) ---');
  ok('1.1 Connexion PIN de Jordan', (await pinLogin(T.page, 'jordan', '2222')) === 'jordan');
  await T.page.waitForFunction((d) => MX.state.weekSlots && MX.state.weekSlots.days && MX.state.weekSlots.days[d], DAY, { timeout: 10000 });
  const t1 = await attempt(T.page, "await MX.Pages.Checklist.toggle(a, 'iJ', 'ta');", DAY);
  const e1 = await waitFor(async () => { const c = await WSC(); return c && c.ta ? c : null; });
  ok('1.2 Coche par l\'interface (checklist.js:toggle) : entrée week_slot_checks (cochée, auteur, révision 1, heure serveur)', t1 === 'ok' && !!e1 && e1.ta.done === true && e1.ta.by === 'jordan' && e1.ta.rev === 1 && !!e1.ta.at, { t1, e1 });
  ok('1.3 week_slots n\'est PAS modifié par le technicien', JSON.stringify((await doc('week_slots', WK)).days) === rawWeekBefore);
  ok('1.4 Valeur effective visible dans l\'application (state.weekSlots superposé)', await T.page.waitForFunction((d) => { const i = MX.state.weekSlots.days[d].find(x => x.id === 'iJ'); return i && i.tasks[0].done === true && !i.tasks[0].sync; }, DAY, { timeout: 8000 }).then(() => true).catch(() => false));
  ok('1.5 Écriture directe de week_slots par le technicien → refusée', /permission-denied/.test(await attempt(T.page, "await firebase.firestore().collection('week_slots').doc(a).set({ days: {} }, { merge: true });", WK)));
  const t6 = await attempt(T.page, "await MX.DB.setWeekSlotTaskDone(a.wk, a.day, 'iD', 'td', true, 'Jordan');", { wk: WK, day: DAY });
  ok('1.6 Coche de la tâche d\'un collègue → refusée (ws-refused), rien écrit', t6 === 'ws-refused' && !((await WSC()) || {}).td, t6);
  ok('1.7 Refus affiché sur la tâche (état « Refusé »)', await ev(T.page, (d) => { const i = MX.state.weekSlots.days[d].find(x => x.id === 'iD'); return !!(i && i.tasks[0].sync && i.tasks[0].sync.state === 'refused'); }, DAY));

  // ═══ 2. Hors ligne puis synchronisation ═══
  console.log('\n--- 2. Hors ligne : file d\'attente et synchronisation ---');
  await T.ctx.setOffline(true);
  await ev(T.page, (d) => { window.__p2 = MX.DB.setWeekSlotTaskDone(MX.weekKeyOf(new Date()), d, 'iJ', 'tb', true, 'Jordan').then(() => 'ok', e => String(e.code)); }, DAY);
  await sleep(1200);
  ok('2.1 Hors ligne : coche affichée « En attente de synchronisation » (jamais présentée comme enregistrée)', await ev(T.page, (d) => { const i = MX.state.weekSlots.days[d].find(x => x.id === 'iJ'); const t = i.tasks.find(x => x.id === 'tb'); return t.done === true && t.sync && t.sync.state === 'pending'; }, DAY));
  await ev(T.page, () => MX.showPage('mes-missions')); await T.page.waitForTimeout(900);
  ok('2.2 Badge visible dans « Mes missions »', await ev(T.page, () => /En attente de synchronisation/.test(document.getElementById('main-content').innerText)));
  ok('2.3 Serveur : rien reçu pendant la coupure', !((await WSC()) || {}).tb);
  ok('2.4 File locale persistée (reprise après rechargement possible)', await ev(T.page, (wk) => { const p = JSON.parse(localStorage.getItem('mx_wsc_pending_v1') || '{}'); return !!(p[wk + '|tb'] && p[wk + '|tb'].state === 'pending'); }, WK));
  await T.ctx.setOffline(false);
  const r2 = await T.page.waitForFunction(() => window.__p2 && window.__p2.then ? null : true, null, { timeout: 1000 }).catch(() => null);
  const p2 = await ev(T.page, () => window.__p2);
  const e2 = await waitFor(async () => { const c = await WSC(); return c && c.tb ? c : null; }, 20000);
  ok('2.5 Retour du réseau : synchronisation confirmée (une seule écriture, révision 1)', p2 === 'ok' && !!e2 && e2.tb.done === true && e2.tb.rev === 1 && e2.tb.by === 'jordan', { p2, tb: e2 && e2.tb });
  ok('2.6 État « Synchronisé » : badge retiré, file locale vidée', await T.page.waitForFunction((d) => { const i = MX.state.weekSlots.days[d].find(x => x.id === 'iJ'); const t = i.tasks.find(x => x.id === 'tb'); const p = JSON.parse(localStorage.getItem('mx_wsc_pending_v1') || '{}'); return !t.sync && !Object.keys(p).some(k => /\|tb$/.test(k)); }, DAY, { timeout: 8000 }).then(() => true).catch(() => false));
  void r2;

  // ═══ 3. Conflit : correction d'un responsable pendant la coupure ═══
  console.log('\n--- 3. Conflit de synchronisation ---');
  await T.ctx.setOffline(true);
  await ev(T.page, (d) => { window.__p3 = MX.DB.setWeekSlotTaskDone(MX.weekKeyOf(new Date()), d, 'iJ', 'ta', false, 'Jordan').then(() => 'ok', e => String(e.code)); }, DAY);
  await sleep(800);
  // Correction du responsable (révision 2) pendant la coupure du technicien.
  await adb.collection('week_slot_checks').doc(WK).set({ _k: 'ta', ta: { done: true, by: 'kevin', byName: 'Kevin', at: FV.serverTimestamp(), dayId: DAY, instanceId: 'iJ', i: 0, j: 0, rev: 2 } }, { merge: true });
  await T.ctx.setOffline(false);
  const p3 = await waitFor(() => ev(T.page, () => window.__p3), 20000);
  const p3v = await ev(T.page, async () => await window.__p3);
  const e3 = await WSC();
  ok('3.1 Écriture hors ligne sur une révision dépassée : REFUSÉE, la correction du responsable n\'est pas écrasée', p3v === 'ws-conflict' && e3.ta.by === 'kevin' && e3.ta.done === true && e3.ta.rev === 2, { p3v, ta: e3.ta });
  ok('3.2 État « Conflit à résoudre » affiché sur la tâche', await ev(T.page, (d) => { const t = MX.state.weekSlots.days[d].find(x => x.id === 'iJ').tasks.find(x => x.id === 'ta'); return !!(t.sync && t.sync.state === 'conflict' && /Kevin/.test(t.sync.reason)); }, DAY));
  await ev(T.page, () => MX.showPage('mes-missions')); await T.page.waitForTimeout(700);
  ok('3.3 Badge « Conflit à résoudre » visible', await ev(T.page, () => /Conflit à résoudre/.test(document.getElementById('main-content').innerText)));
  const t34 = await attempt(T.page, "await MX.Pages.Checklist.toggle(a, 'iJ', 'ta');", DAY);
  const e34 = await waitFor(async () => { const c = await WSC(); return c.ta.rev === 3 ? c : null; });
  ok('3.4 Résolution : le technicien décide à nouveau sur la valeur serveur (révision 3), conflit levé', t34 === 'ok' && !!e34 && e34.ta.done === false && e34.ta.by === 'jordan' && await ev(T.page, (d) => !MX.state.weekSlots.days[d].find(x => x.id === 'iJ').tasks.find(x => x.id === 'ta').sync, DAY), { t34 });
  void p3;

  // ═══ 4. Réaffectation pendant la coupure ═══
  console.log('\n--- 4. Affectation modifiée pendant la coupure ---');
  await T.ctx.setOffline(true);
  await ev(T.page, (d) => { window.__p4 = MX.DB.setWeekSlotTaskDone(MX.weekKeyOf(new Date()), d, 'iJ', 'tc', true, 'Jordan').then(() => 'ok', e => String(e.code)); }, DAY);
  await sleep(800);
  await adb.collection('week_slots').doc(WK).set(weekDoc({ id: 'dorian', name: 'Dorian' }));
  await T.ctx.setOffline(false);
  await waitFor(() => ev(T.page, () => window.__p4), 20000);
  const p4 = await ev(T.page, async () => await window.__p4);
  ok('4.1 Créneau réaffecté à Dorian : la coche hors ligne de Jordan est refusée à la synchronisation', p4 === 'ws-refused' && !((await WSC()) || {}).tc, p4);
  ok('4.2 Motif « désormais affecté à Dorian » affiché (état « Refusé »)', await ev(T.page, (d) => { const t = MX.state.weekSlots.days[d].find(x => x.id === 'iJ').tasks.find(x => x.id === 'tc'); return !!(t.sync && t.sync.state === 'refused' && /Dorian/.test(t.sync.reason)); }, DAY));
  await adb.collection('week_slots').doc(WK).set(weekDoc());

  // ═══ 5. Reprise après rechargement (file locale) ═══
  console.log('\n--- 5. Reprise après rechargement ---');
  const ckNow = await WSC();
  // a) coche restée en attente (page fermée avant le retour du réseau) : rejouée.
  // b) coche en attente devenue obsolète (modifiée entre-temps) : conflit.
  await ev(T.page, (a) => {
    const p = JSON.parse(localStorage.getItem('mx_wsc_pending_v1') || '{}');
    p[a.wk + '|tc'] = { weekKey: a.wk, dayId: a.day, instanceId: 'iJ', taskId: 'tc', done: true, userId: 'jordan', state: 'pending', ts: Date.now(), rev: 1 };
    p[a.wk + '|tb'] = { weekKey: a.wk, dayId: a.day, instanceId: 'iJ', taskId: 'tb', done: false, userId: 'jordan', state: 'pending', ts: Date.now(), rev: a.tbRev };
    localStorage.setItem('mx_wsc_pending_v1', JSON.stringify(p));
  }, { wk: WK, day: DAY, tbRev: ckNow.tb.rev });
  // Pendant ce temps, le responsable a modifié tb (révision tbRev + 1).
  await adb.collection('week_slot_checks').doc(WK).set({ _k: 'tb', tb: { done: true, by: 'kevin', byName: 'Kevin', at: FV.serverTimestamp(), dayId: DAY, instanceId: 'iJ', i: 0, j: 1, rev: ckNow.tb.rev + 1 } }, { merge: true });
  await T.page.reload({ waitUntil: 'load' });
  await T.page.waitForFunction(() => typeof auth !== 'undefined' && auth.currentUser && window.MX && MX.state && (MX.state.users || []).length >= 4, null, { timeout: 30000 });
  await T.page.waitForTimeout(1200);
  if (!(await ev(T.page, () => MX.state.currentUser && MX.state.currentUser.id))) await pinLogin(T.page, 'jordan', '2222');
  const e5 = await waitFor(async () => { const c = await WSC(); return c.tc ? c : null; }, 15000);
  ok('5.1 Coche en attente rejouée après rechargement (révision 1, auteur Jordan)', !!e5 && e5.tc.done === true && e5.tc.by === 'jordan' && e5.tc.rev === 1, e5 && e5.tc);
  const st5 = await waitFor(() => ev(T.page, (wk) => { const p = JSON.parse(localStorage.getItem('mx_wsc_pending_v1') || '{}'); return (p[wk + '|tb'] && p[wk + '|tb'].state === 'conflict' && !p[wk + '|tc']) ? p : null; }, WK), 10000);
  ok('5.2 Coche en attente obsolète : signalée en conflit, la modification du responsable est conservée', !!st5 && (await WSC()).tb.by === 'kevin', st5);

  // ═══ 6. Session perdue avant la synchronisation ═══
  console.log('\n--- 6. Session perdue avant la synchronisation ---');
  await T.ctx.setOffline(true);
  await ev(T.page, (d) => { window.__p6 = MX.DB.setWeekSlotTaskDone(MX.weekKeyOf(new Date()), d, 'iJ', 'ta', true, 'Jordan').then(() => 'ok', e => String(e.code)); }, DAY);
  await sleep(800);
  await adb.collection('users_private').doc('jordan').set({ sessionsValidAfter: Math.floor(Date.now() / 1000) + 5 }, { merge: true });
  const taBefore = (await WSC()).ta;
  await T.ctx.setOffline(false);
  await waitFor(() => ev(T.page, () => window.__p6), 20000);
  const p6 = await ev(T.page, async () => await window.__p6);
  const taAfter = (await WSC()).ta;
  ok('6.1 Session révoquée : la coche en file est refusée à la synchronisation, rien n\'est écrit', p6 === 'ws-refused' && JSON.stringify(taAfter) === JSON.stringify(taBefore), { p6 });
  await adb.collection('users_private').doc('jordan').set({ sessionsValidAfter: 0 }, { merge: true });

  // ═══ 7. Propriété des coches et notes (C2 finalisé) par l'application ═══
  console.log('\n--- 7. config/checks et config/notes ---');
  const J = await newDevice();
  await boot(J.page);
  ok('7.1 Nouvelle connexion PIN de Jordan', (await pinLogin(J.page, 'jordan', '2222')) === 'jordan');
  await adb.collection('config').doc('checks').set({ 'dorian_x_t1': true });
  await adb.collection('config').doc('notes').set({ nD: 'Note de Dorian', legacy: 'Ancienne', _owners: { nD: 'dorian' } });
  ok('7.2 Technicien : cocher SA coche (setCheck)', (await attempt(J.page, "await MX.DB.setCheck('jordan_x_t1', true);")) === 'ok');
  ok('7.3 Technicien : coche d\'un collègue → refusée', /permission-denied/.test(await attempt(J.page, "await MX.DB.setCheck('dorian_x_t1', false);")));
  ok('7.4 Technicien : créer / modifier / supprimer SA note (setNote)', (await attempt(J.page, "await MX.DB.setNote('nJ', 'Bloquée'); await MX.DB.setNote('nJ', 'Bloquée (2)'); await MX.DB.setNote('nJ', '');")) === 'ok');
  ok('7.5 Technicien : modifier / supprimer la note d\'un collègue → refusé', /permission-denied/.test(await attempt(J.page, "await MX.DB.setNote('nD', 'écrasée');")) && /permission-denied/.test(await attempt(J.page, "await MX.DB.setNote('nD', '');")));
  ok('7.6 Technicien : ancienne note sans propriétaire → refusée (responsable uniquement)', /permission-denied/.test(await attempt(J.page, "await MX.DB.setNote('legacy', 'x');")));
  {
    const n = await doc('config', 'notes'), c = await doc('config', 'checks');
    ok('7.7 Serveur : note et coche du collègue intactes, aucune note perdue', n.nD === 'Note de Dorian' && n.legacy === 'Ancienne' && c['dorian_x_t1'] === true && c['jordan_x_t1'] === true && !('nJ' in n));
  }
  ok('7.8 Les champs techniques (_ck, _nk, _owners) ne sont pas exposés aux écrans', await J.page.waitForFunction(() => MX.state.checks && !('_ck' in MX.state.checks) && MX.state.notes && !('_owners' in MX.state.notes) && !('_nk' in MX.state.notes), null, { timeout: 5000 }).then(() => true).catch(() => false));

  // ═══ 8. Responsable : gestion, RVI ═══
  console.log('\n--- 8. Responsable et RVI ---');
  const R = await newDevice();
  await boot(R.page);
  ok('8.1 Connexion PIN de Kevin (responsable)', (await pinLogin(R.page, 'kevin', '1111')) === 'kevin');
  ok('8.2 Responsable : gestion de la semaine (affectation par setWeekSlotAssignee)', (await attempt(R.page, "await MX.DB.setWeekSlotAssignee(a.wk, a.day, 'iD', 'lucas', 'Lucas', 'Kevin');", { wk: WK, day: DAY })) === 'ok' && (await doc('week_slots', WK)).days[DAY][1].userName === 'Lucas');
  ok('8.3 Responsable : cocher la tâche d\'un technicien (gestion)', (await attempt(R.page, "await MX.DB.setWeekSlotTaskDone(a.wk, a.day, 'iD', 'td', true, 'Kevin');", { wk: WK, day: DAY })) === 'ok' && (await WSC()).td.by === 'kevin');
  ok('8.4 Responsable : notes et remise à zéro des coches', (await attempt(R.page, "await MX.DB.setNote('nD', 'Vue par Kevin'); await MX.DB.setNote('legacy', ''); await MX.DB.resetChecks();")) === 'ok' && (await doc('config', 'notes')).nD === 'Vue par Kevin' && (await doc('config', 'notes'))._owners.nD === 'dorian');
  // RVI : couche de chargement (moteur inchangé).
  const MONTH_OF_DAY = await ev(R.page, (d) => MX.checkDateForDay(d).slice(0, 7), DAY);
  const rv = await ev(R.page, async (a) => {
    const src = await MX.DB.getRviMonthSources(a.m, [a.wk], {});
    const raw = (await firebase.firestore().collection('week_slots').doc(a.wk).get()).data();
    const ck = (await firebase.firestore().collection('week_slot_checks').doc(a.wk).get()).data() || {};
    const loaded = src.weeks[0].days[a.day];
    return {
      loadedDone: loaded.map(i => i.tasks.map(t => t.id + ':' + !!t.done).join(',')).join('|'),
      expected: raw.days[a.day].map(i => i.tasks.map(t => t.id + ':' + (ck[t.id] ? !!ck[t.id].done : !!t.done)).join(',')).join('|'),
      rawDone: raw.days[a.day].map(i => i.tasks.map(t => t.id + ':' + !!t.done).join(',')).join('|'),
    };
  }, { m: MONTH_OF_DAY, wk: WK, day: DAY });
  ok('8.5 RVI : les coches (week_slot_checks) sont transmises au moteur (valeur effective)', rv.loadedDone === rv.expected && rv.loadedDone !== rv.rawDone, rv);
  // Semaine SANS coche superposée : données transmises strictement identiques.
  const W2 = '2026_W40';
  await adb.collection('week_slots').doc(W2).set({ weekKey: W2, days: { lundi: [Object.assign(inst('iX', 'jordan', 'Jordan', ['x1', 'x2']), { tasks: [{ id: 'x1', text: 'a', order: 0, done: true }, { id: 'x2', text: 'b', order: 1, done: false }] })] } });
  const same = await ev(R.page, async (wk) => {
    const src = await MX.DB.getRviMonthSources('2026-10', [wk], {});
    const raw = (await firebase.firestore().collection('week_slots').doc(wk).get()).data();
    const users = (MX.state.users || []).map(u => ({ id: u.id, name: u.name, role: u.role }));
    const run = (weeks) => JSON.stringify(MX.Rvi.computeMonth({ month: '2026-10', config: { target: 80, sources: { checklist: true, interventions: false } }, users, registry: [],
      participants: [{ userId: 'jordan' }], weeks, interventions: [], missionDecisions: [], interventionDecisions: [], today: '9999-12-31', closing: true }).participants);
    return { daysSame: JSON.stringify(src.weeks[0].days) === JSON.stringify(raw.days), resultSame: run(src.weeks) === run([{ weekKey: wk, days: raw.days, exists: true }]) };
  }, W2);
  ok('8.6 RVI : semaine sans coche superposée → données et résultat du moteur IDENTIQUES à l\'existant', same.daysSame && same.resultSame, same);
  ok('8.7 Technicien : écrire un résultat RVI → refusé', /permission-denied/.test(await attempt(J.page, "await firebase.firestore().collection('rvi_results').doc('2026-11').set({ x: 1 });")));

  // ═══ 9. Corbeille : purge groupée par lots ═══
  console.log('\n--- 9. Corbeille : purge groupée ---');
  const seedTrash = async (prefix, n, col) => { for (let i = 0; i < n; i += 400) { const b = adb.batch(); for (let k = i; k < Math.min(n, i + 400); k++) b.set(adb.collection(col || 'interventions').doc(prefix + k), { title: 'Corbeille ' + k, text: 'Corbeille ' + k, status: 'annulee', assignedTo: [], inTrash: true, _trashName: 'T' + k, trashedAt: admin.firestore.Timestamp.now() }); await b.commit(); } };
  const left = async (prefix, n, col) => { let c = 0; for (let k = 0; k < n; k++) if ((await adb.collection(col || 'interventions').doc(prefix + k).get()).exists) c++; return c; };
  for (const n of [1, 10, 50, 120]) {
    await seedTrash('b' + n + '_', n);
    const res = await ev(R.page, async (a) => { const refs = []; for (let k = 0; k < a.n; k++) refs.push({ col: 'interventions', id: a.p + k }); const r = await MX.Trash.purgeMany(refs); return { s: r.succeeded.length, f: r.failed.length }; }, { n, p: 'b' + n + '_' });
    ok('9.1 Responsable : purge groupée de ' + n + ' intervention(s) (lots de 10) — bilan exact', res.s === n && res.f === 0 && (await left('b' + n + '_', n)) === 0, res);
  }
  await seedTrash('mx_', 5); await seedTrash('mm_', 2, 'missions');
  await ev(R.page, () => MX.showPage('corbeille')); await R.page.waitForTimeout(1200);
  await ev(R.page, () => { MX._corbToggleSelAll(); }); await R.page.waitForTimeout(300);
  ok('9.2 Responsable : bouton de purge groupée proposé (sélection contenant des interventions)', await ev(R.page, () => !!document.querySelector('.corb-btn--purge-wide')));
  await ev(R.page, () => MX._corbBulkPurge()); await R.page.waitForTimeout(300);
  ok('9.3 Confirmation : éléments non autorisés annoncés avant la suppression', await ev(R.page, () => /non autorisé/.test(document.getElementById('m-sub').innerText)));
  await ev(R.page, () => { const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => /Supprimer définitivement/.test(x.textContent)); b.click(); });
  const rep = await waitFor(() => ev(R.page, () => { const t = (document.querySelector('.corb-purge-report') || {}).innerText || ''; return t || null; }), 15000);
  ok('9.4 Bilan affiché : interventions supprimées, missions non autorisées (conservées)', !!rep && /5 éléments supprimés/.test(rep) && /2 éléments non autorisés/.test(rep), rep);
  ok('9.5 Serveur : 5 interventions supprimées, 2 missions intactes (aucune suppression non signalée)', (await left('mx_', 5)) === 0 && (await left('mm_', 2, 'missions')) === 2);
  // Refus serveur : rôle retiré pendant que l'interface croit encore à un responsable.
  await seedTrash('dn_', 12);
  await adb.collection('users').doc('kevin').set({ role: 'technicien', rank: 'utilisateur' }, { merge: true });
  const rd = await ev(R.page, async () => { const refs = []; for (let k = 0; k < 12; k++) refs.push({ col: 'interventions', id: 'dn_' + k }); const r = await MX.Trash.purgeMany(refs); return { s: r.succeeded.length, f: r.failed.length, codes: Array.from(new Set(r.errors.map(e => e.code))) }; });
  ok('9.6 Refus du serveur (rôle retiré) : 0 supprimé, 12 refusés avec motif, rien supprimé', rd.s === 0 && rd.f === 12 && rd.codes.join() === 'permission-denied' && (await left('dn_', 12)) === 12, rd);
  await adb.collection('users').doc('kevin').set({ role: 'responsable', rank: 'responsable' }, { merge: true });
  const rt = await ev(J.page, async () => { const r = await MX.Trash.purgeMany([{ col: 'interventions', id: 'dn_0' }]); return { s: r.succeeded.length, f: r.failed.length, c: r.errors.map(e => e.code).join() }; });
  ok('9.7 Technicien : purge groupée → non autorisée, rien envoyé', rt.s === 0 && rt.f === 1 && rt.c === 'not-allowed' && (await left('dn_', 12)) === 12, rt);
  ok('9.8 Technicien : suppression directe → refusée par les règles', /permission-denied/.test(await attempt(J.page, "await firebase.firestore().collection('interventions').doc('dn_1').delete();")));

  // ═══ 11. Deux techniciens : coupures simultanées, reconnexion, double envoi ═══
  console.log('\n--- 11. Deux techniciens en concurrence ---');
  await adb.collection('week_slots').doc(WK).set(weekDoc());
  const D = await newDevice();
  await boot(D.page);
  ok('11.1 Connexion PIN de Dorian (second appareil)', (await pinLogin(D.page, 'dorian', '3333')) === 'dorian');
  for (const p of [J.page, D.page]) await p.waitForFunction((d) => MX.state.weekSlots && MX.state.weekSlots.days && MX.state.weekSlots.days[d] && MX.state.weekSlots.days[d][1].userId === 'dorian', DAY, { timeout: 10000 });
  const before11 = await WSC();
  await J.ctx.setOffline(true); await D.ctx.setOffline(true);
  await ev(J.page, (d) => { window.__pj = MX.DB.setWeekSlotTaskDone(MX.weekKeyOf(new Date()), d, 'iJ', 'tc', false, 'Jordan').then(() => 'ok', e => String(e.code)); }, DAY);
  await ev(D.page, (d) => { window.__pd = MX.DB.setWeekSlotTaskDone(MX.weekKeyOf(new Date()), d, 'iD', 'td', false, 'Dorian').then(() => 'ok', e => String(e.code)); }, DAY);
  // Dorian tente aussi, hors ligne, la tâche de Jordan (ta).
  await ev(D.page, (d) => { window.__px = MX.DB.setWeekSlotTaskDone(MX.weekKeyOf(new Date()), d, 'iJ', 'ta', true, 'Dorian').then(() => 'ok', e => String(e.code)); }, DAY);
  await sleep(1000);
  ok('11.2 Pendant la double coupure : rien n\'atteint le serveur', JSON.stringify(await WSC()) === JSON.stringify(before11));
  await Promise.all([J.ctx.setOffline(false), D.ctx.setOffline(false)]);
  const [pj, pd, px] = [await ev(J.page, async () => await window.__pj), await ev(D.page, async () => await window.__pd), await ev(D.page, async () => await window.__px)];
  const after11 = await WSC();
  ok('11.3 Reconnexion simultanée : les deux coches synchronisées, aucune perte (chacune avec son auteur)', pj === 'ok' && pd === 'ok' && after11.tc.done === false && after11.tc.by === 'jordan' && after11.td.done === false && after11.td.by === 'dorian', { pj, pd, tc: after11.tc, td: after11.td });
  ok('11.4 Coche hors ligne de Dorian sur la tâche de Jordan : refusée, entrée de Jordan intacte', px === 'ws-refused' && JSON.stringify(after11.ta) === JSON.stringify(before11.ta), { px });
  ok('11.5 Chaque technicien voit la valeur de l\'autre (temps réel)', await J.page.waitForFunction((d) => MX.state.weekSlots.days[d][1].tasks[0].done === false, DAY, { timeout: 8000 }).then(() => true).catch(() => false)
    && await D.page.waitForFunction((d) => MX.state.weekSlots.days[d][0].tasks[2].done === false, DAY, { timeout: 8000 }).then(() => true).catch(() => false));
  // Double envoi : l'écriture a atteint le serveur mais la confirmation a été
  // perdue (page fermée) — la file locale la croit encore en attente.
  const tcRev = (await WSC()).tc.rev;
  await ev(J.page, (a) => {
    const p = JSON.parse(localStorage.getItem('mx_wsc_pending_v1') || '{}');
    p[a.wk + '|tc'] = { weekKey: a.wk, dayId: a.day, instanceId: 'iJ', taskId: 'tc', done: false, userId: 'jordan', state: 'pending', ts: Date.now(), rev: a.rev };
    localStorage.setItem('mx_wsc_pending_v1', JSON.stringify(p));
  }, { wk: WK, day: DAY, rev: tcRev });
  await J.page.reload({ waitUntil: 'load' });
  await J.page.waitForFunction(() => typeof auth !== 'undefined' && auth.currentUser && window.MX && MX.state && (MX.state.users || []).length >= 4, null, { timeout: 30000 });
  await J.page.waitForTimeout(1200);
  if (!(await ev(J.page, () => MX.state.currentUser && MX.state.currentUser.id))) await pinLogin(J.page, 'jordan', '2222');
  const cleared = await waitFor(() => ev(J.page, (wk) => !JSON.parse(localStorage.getItem('mx_wsc_pending_v1') || '{}')[wk + '|tc'], WK), 10000);
  await sleep(1500);
  ok('11.6 Double envoi évité : coche déjà reçue reconnue comme synchronisée, AUCUNE seconde écriture (révision inchangée)', !!cleared && (await WSC()).tc.rev === tcRev, { rev: (await WSC()).tc.rev, tcRev });
  ok('11.7 Aucune erreur JavaScript (second appareil)', D.errs.length === 0, D.errs.slice(0, 3));

  // ═══ 10. Pages ═══
  console.log('\n--- 10. Pages habituelles ---');
  const visit = async (page, ids) => { const out = {}; for (const id of ids) { await ev(page, (i) => MX.showPage(i), id); await page.waitForTimeout(900); out[id] = await ev(page, (i) => MX.state.currentPage === i && ((document.getElementById('main-content') || {}).innerText || '').trim().length > 0, id); } return out; };
  const jp = await visit(J.page, ['home', 'today-cl', 'mes-missions', 'planning']);
  ok('10.1 Technicien : Accueil, Checklist, Mes missions, Planning affichés', Object.values(jp).every(Boolean), jp);
  const rp = await visit(R.page, ['gestion-semaine-tech', 'corbeille', 'rvi', 'home']);
  ok('10.2 Responsable : Gestion semaine tech, Corbeille, RVI, Accueil affichés', Object.values(rp).every(Boolean), rp);
  ok('10.3 Aucune erreur JavaScript', T.errs.length === 0 && J.errs.length === 0 && R.errs.length === 0, T.errs.concat(J.errs, R.errs).slice(0, 3));

  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
