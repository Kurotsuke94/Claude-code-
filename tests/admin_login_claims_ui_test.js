// Tests — correctif B1, interface (assets/js/auth.js) : un compte e-mail
// SANS claim mxAdmin n'obtient jamais l'interface Administrateur. Playwright +
// mock Firestore/Auth en mémoire (tests/mock-firebase.js), aucun Firebase réel.
// (La sécurité réelle est vérifiée côté serveur : firestore_rules_admin_claims
// et admin_authz_functions.)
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

async function boot(browser, claimsByEmail) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  await page.route('**://*.gstatic.com/**', r => r.abort());
  await page.route('**://*.googleapis.com/**', r => r.abort());
  await page.addInitScript({ content: 'window.__mockAuthClaims = ' + JSON.stringify(claimsByEmail) + ';' });
  await page.addInitScript({ path: MOCK_FB });
  await page.addInitScript({ path: SEED });
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(1800);
  const mock = await page.evaluate(() => !!(window.__mockDb && window.firebase && window.firebase.firestore() === window.__mockDb));
  if (!mock) { console.error('ERREUR ENVIRONNEMENT : mock inactif'); process.exit(1); }
  await page.evaluate(async () => { await window.__seedGst(); });
  await page.waitForTimeout(300);
  return { ctx, page, errs };
}
async function adminLogin(page, email) {
  await page.evaluate((email) => {
    const o = document.getElementById('ver-modal-overlay'); if (o) o.remove();
    document.getElementById('login-overlay').classList.remove('hidden');
    document.getElementById('login-email').value = email;
    document.getElementById('login-password').value = 'x';
  }, email);
  await page.evaluate(async () => { await MX.Auth.login({ preventDefault() {} }); });
  await page.waitForTimeout(500);
  return page.evaluate(() => ({
    isAdmin: MX.Auth.isAdmin(), isSuper: MX.Auth.isSuperAdmin(),
    err: (document.getElementById('login-error') || {}).textContent || '',
    errVisible: !document.getElementById('login-error').classList.contains('hidden'),
    anon: !!(auth.currentUser && auth.currentUser.isAnonymous),
    seen: MX.Auth._unauthorizedAccountSeen(),
    adminNav: /Administration|admin/i.test((document.getElementById('sidebar-nav') || {}).innerHTML || '') && !!MX.state.adminUser,
  }));
}

(async () => {
  const browser = await chromium.launch();
  const OWNER = 'keyzeur94460@hotmail.fr';
  // Comptes e-mail SANS claim mxAdmin (ordinaire, et même l'adresse du propriétaire).
  let s = await boot(browser, { 'ordinaire@exemple.fr': {}, [OWNER]: { email_verified: true } });
  let r = await adminLogin(s.page, 'ordinaire@exemple.fr');
  ok('1.1 Compte e-mail ORDINAIRE (bon mot de passe) : PAS Administrateur', r.isAdmin === false && !r.adminNav, JSON.stringify(r));
  ok('1.2 …message « Compte non autorisé » (et non « mot de passe incorrect »)', r.errVisible && /Compte non autorisé/.test(r.err), r.err);
  ok('1.3 …compte déconnecté, retour à la session anonyme', r.anon === true);
  r = await adminLogin(s.page, OWNER);
  ok('1.4 Adresse du propriétaire SANS claim mxAdmin : ni Administrateur ni Super-admin', r.isAdmin === false && r.isSuper === false && /Compte non autorisé/.test(r.err), JSON.stringify(r));
  ok('1.5 Aucune erreur JavaScript', s.errs.length === 0, s.errs.join(' | '));
  await s.ctx.close();
  // Administrateur explicitement autorisé (claim mxAdmin).
  s = await boot(browser, { 'admin@test.local': { mxAdmin: true }, [OWNER]: { mxAdmin: true } });
  r = await adminLogin(s.page, 'admin@test.local');
  ok('2.1 Compte AVEC mxAdmin : Administrateur', r.isAdmin === true && r.isSuper === false && !r.errVisible, JSON.stringify(r));
  await s.ctx.close();
  s = await boot(browser, { [OWNER]: { mxAdmin: true } });
  r = await adminLogin(s.page, OWNER);
  ok('2.2 Propriétaire AVEC mxAdmin : Administrateur et Super-admin', r.isAdmin === true && r.isSuper === true, JSON.stringify(r));
  ok('2.3 Aucune erreur JavaScript', s.errs.length === 0, s.errs.join(' | '));
  await s.ctx.close();
  await browser.close();
  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
