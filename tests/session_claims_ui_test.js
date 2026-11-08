// Tests — LOT 0 : détection des changements de DROITS (claims) d'une session,
// y compris SANS changement d'UID Firebase (onIdTokenChanged), et absence de
// relance lors d'un simple renouvellement du jeton. Playwright + mock
// Firestore/Auth en mémoire (tests/mock-firebase.js), aucun Firebase réel.
// (Le refus côté serveur est vérifié sur émulateur : session_listeners_e2e.)
'use strict';
const path = require('path');
const { chromium } = (function () {
  try { return require('playwright'); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
  if (process.env.PLAYWRIGHT_REQUIRE_PATH) return require(process.env.PLAYWRIGHT_REQUIRE_PATH);
  throw new Error('Playwright introuvable (PLAYWRIGHT_REQUIRE_PATH).');
})();
const BASE = 'http://127.0.0.1:8811';
const MOCK_FB = path.join(__dirname, 'mock-firebase.js');
const SEED = path.join(__dirname, 'gst_seed.js');
let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label); }
setTimeout(() => { console.error('TIMEOUT GLOBAL'); process.exit(1); }, 120000);
const FNS = ['listenUsers', 'listenMissions', 'listenNotifications', 'listenWeek', 'listenRoles', 'listenWeekSlots', 'listenProducts', 'listenChecks'];

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.route('**://*.gstatic.com/**', r => r.abort());
  await page.route('**://*.googleapis.com/**', r => r.abort());
  await page.addInitScript({ path: MOCK_FB });
  await page.addInitScript({ path: SEED });
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(1800);
  const mock = await page.evaluate(() => !!(window.__mockDb && window.firebase && window.firebase.firestore() === window.__mockDb));
  if (!mock) { console.error('ERREUR ENVIRONNEMENT : mock inactif'); process.exit(1); }
  await page.evaluate(async () => { await window.__seedGst(); });
  await page.waitForTimeout(400);
  await page.evaluate(() => { const o = document.getElementById('ver-modal-overlay'); if (o) o.remove(); });
  // Compteur par fonction MX.DB.listen* (appels / abonnements actifs).
  await page.evaluate(() => {
    const D = MX.DB, st = {}; window.__dbListen = st;
    Object.keys(D).forEach(k => { if (!/^listen/.test(k) || typeof D[k] !== 'function') return; const o = D[k];
      D[k] = function () { const s = st[k] = st[k] || { calls: 0, active: 0 }; s.calls++; s.active++; const u = o.apply(this, arguments);
        if (typeof u !== 'function') return u; let done = false; return function () { if (!done) { done = true; s.active--; } return u.apply(this, arguments); }; }; });
  });
  const ev = (fn, ...a) => page.evaluate(fn, ...a);
  const counts = () => ev((fns) => { const r = {}; fns.forEach(f => { r[f] = Object.assign({ calls: 0, active: 0 }, (window.__dbListen || {})[f] || {}); }); return r; }, FNS);
  const relaunched = (a, b) => FNS.every(f => b[f].calls > a[f].calls);
  const unchanged = (a, b) => FNS.every(f => b[f].calls === a[f].calls);
  const single = (b) => FNS.every(f => b[f].active === 1);
  const brief = (c) => FNS.map(f => f.replace('listen', '') + ':' + c[f].calls + '/' + c[f].active).join(' ');
  const pinLogin = async (id, pin) => { await ev((i) => MX.Auth.selectUser(i), id); await page.waitForTimeout(150); await ev((p) => { document.getElementById('pin-input').value = p; }, pin); await ev(async () => { await MX.Auth.confirmPin(); }); await page.waitForTimeout(1200); };

  // Responsable (Sophie) connectée, Semaines types affichées avec un modèle.
  await pinLogin('sophie', '9999');
  await ev(async () => {
    const cols = MX.DB.buildWeekTemplateColumns([{ id: 's1', name: 'Matin', start: '08:00', end: '16:30', color: '#FDE047', active: true }]);
    await MX.DB.addWeekTemplate({ name: 'Modèle de Sophie', columns: cols, days: MX.DB.emptyWeekTemplateDays(cols) }, 'Sophie');
    MX.showPage('gestion-semaine-tech'); await new Promise(r => setTimeout(r, 400)); MX.Pages.GestSemaine._setTab('weektpl'); await new Promise(r => setTimeout(r, 800));
  });
  await page.waitForTimeout(800);
  const s0 = await ev(() => ({ cu: MX.state.currentUser && MX.state.currentUser.role, page: MX.state.currentPage, wt: MX.Pages.WeekTpl._state(), txt: (document.getElementById('wt-root') || {}).textContent || '' }));
  ok('0.1 Départ : responsable sur les Semaines types, modèle affiché', s0.cu === 'responsable' && s0.page === 'gestion-semaine-tech' && /Modèle de Sophie/.test(s0.txt) && s0.wt.count >= 1, JSON.stringify(s0).slice(0, 200));

  // 1. Renouvellement normal du jeton (même UID, mêmes droits) : AUCUNE relance.
  const c1 = await counts();
  await ev(async () => { await auth.currentUser.getIdToken(true); });
  await page.waitForTimeout(1200);
  const c2 = await counts();
  ok('1.1 Renouvellement du jeton : aucune relance des écouteurs (mêmes identité et droits)', unchanged(c1, c2), brief(c2));
  ok('1.2 …et la page Semaines types reste affichée, modèle conservé', await ev(() => MX.state.currentPage === 'gestion-semaine-tech' && MX.Pages.WeekTpl._state().count >= 1));

  // 2. Nouveaux droits, MÊME UID (rôle passé à technicien par le serveur).
  const uid0 = await ev(() => auth.currentUser.uid);
  await ev(() => { window.__mockAuth._setTokenClaims({ role: 'technicien' }); });
  await page.waitForTimeout(1500);
  const c3 = await counts();
  const s3 = await ev(() => ({ uid: auth.currentUser.uid, cu: MX.state.currentUser && MX.state.currentUser.role, canSeeAll: MX.Auth.canSeeAll(), page: MX.state.currentPage, wt: MX.Pages.WeekTpl._state(),
    txt: (document.getElementById('main-content') || {}).textContent || '' }));
  ok('2.1 Même UID, rôle changé : écouteurs relancés', s3.uid === uid0 && relaunched(c2, c3), brief(c3));
  ok('2.2 …sans doublon (un seul abonnement actif par écouteur)', single(c3), brief(c3));
  ok('2.3 …profil local aligné sur le jeton (technicien), plus aucun droit responsable dans l\'interface', s3.cu === 'technicien' && s3.canSeeAll === false, JSON.stringify(s3).slice(0, 160));
  ok('2.4 …modèles du responsable effacés de la mémoire et de l\'écran, page réservée quittée', s3.wt.count === 0 && !s3.wt.listening && s3.page !== 'gestion-semaine-tech' && !/Modèle de Sophie/.test(s3.txt), JSON.stringify({ page: s3.page, wt: s3.wt }));

  // 3. Retour au rôle responsable, toujours même UID : relance, droits rétablis.
  await ev(() => { window.__mockAuth._setTokenClaims({ role: 'responsable' }); });
  await page.waitForTimeout(1500);
  const c4 = await counts();
  const s4 = await ev(async () => { MX.showPage('gestion-semaine-tech'); await new Promise(r => setTimeout(r, 400)); MX.Pages.GestSemaine._setTab('weektpl'); await new Promise(r => setTimeout(r, 800));
    return { cu: MX.state.currentUser.role, page: MX.state.currentPage, txt: (document.getElementById('wt-root') || {}).textContent || '' }; });
  ok('3.1 Même UID, rôle rétabli : écouteurs relancés sans doublon, modèles rechargés', relaunched(c3, c4) && single(c4) && s4.cu === 'responsable' && s4.page === 'gestion-semaine-tech' && /Modèle de Sophie/.test(s4.txt), brief(c4) + ' ' + JSON.stringify(s4).slice(0, 120));

  // 4. Administrateur : retrait du claim mxAdmin pendant la session → session fermée.
  await ev(async () => { MX.Auth.clearCurrentUser(); await new Promise(r => setTimeout(r, 800)); });
  await ev(() => { window.__mockAuthClaims = { 'admin@test.local': { mxAdmin: true } }; });
  await ev(async () => {
    const o = document.getElementById('ver-modal-overlay'); if (o) o.remove();
    document.getElementById('login-overlay').classList.remove('hidden');
    document.getElementById('login-email').value = 'admin@test.local';
    document.getElementById('login-password').value = 'x';
    await MX.Auth.login({ preventDefault() {} }); await new Promise(r => setTimeout(r, 1200));
  });
  const a0 = await ev(() => ({ admin: MX.Auth.isAdmin(), anon: !!(auth.currentUser && auth.currentUser.isAnonymous) }));
  await ev(() => { window.__mockAuth._setTokenClaims({ mxAdmin: false }); });
  await page.waitForTimeout(2000);
  const a1 = await ev(() => ({ admin: MX.Auth.isAdmin(), provider: auth.currentUser ? (auth.currentUser.isAnonymous ? 'anonyme' : 'autre') : 'aucun' }));
  ok('4.1 Administrateur connecté (claim mxAdmin)', a0.admin === true, JSON.stringify(a0));
  ok('4.2 Claim mxAdmin retiré pendant la session : droits Administrateur retirés (session fermée)', a1.admin === false && a1.provider !== 'autre', JSON.stringify(a1));
  const c5 = await counts();
  ok('4.3 Aucun doublon d\'écouteur après ces changements', single(c5), brief(c5));
  ok('9.1 Aucune erreur JavaScript', errs.length === 0, errs.slice(0, 4).join(' | '));
  await browser.close();
  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
