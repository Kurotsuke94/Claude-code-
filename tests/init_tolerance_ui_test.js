// Tests — LOT 0 : démarrage tolérant aux refus d'écriture des initialisations
// (initDefaults / initDefaultBadges). Playwright + mock Firestore/Auth en
// mémoire (tests/mock-firebase.js), aucun Firebase réel.
// Scénario : base vide (premier lancement) dont TOUTES les écritures groupées
// (batch) sont refusées « permission-denied », comme le feraient des règles
// Firestore restrictives pour une session anonyme.
'use strict';
const path = require('path');
const { chromium } = (function () {
  try { return require('playwright'); } catch (e) { if (e.code !== 'MODULE_NOT_FOUND') throw e; }
  if (process.env.PLAYWRIGHT_REQUIRE_PATH) return require(process.env.PLAYWRIGHT_REQUIRE_PATH);
  throw new Error('Playwright introuvable (PLAYWRIGHT_REQUIRE_PATH).');
})();
const BASE = 'http://127.0.0.1:8811';
const MOCK_FB = path.join(__dirname, 'mock-firebase.js');
let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label); }
setTimeout(() => { console.error('TIMEOUT GLOBAL'); process.exit(1); }, 120000);

// Après le mock : utilisateurs présents, puis TOUTES les écritures dans les
// collections d'initialisation refusées (window.__mockDenyColl, appliqué par le
// mock aux écritures simples, groupées et transactionnelles) tant que
// window.__denyInit est vrai. Les tentatives (lots + transactions) sont comptées.
const INIT_COLLS = ['config', 'tasks', 'products', 'messages', 'badges', 'shift_templates'];
const DENY_BATCH = `
  (function () {
    var db = window.__mockDb;
    db.collection('users').doc('jordan').set({ name: 'Jordan', role: 'technicien', rank: 'utilisateur' });
    db.collection('users').doc('kevin').set({ name: 'Kevin', role: 'responsable', rank: 'responsable' });
    window.__mockDenyColl = {}; ${JSON.stringify(INIT_COLLS)}.forEach(function (c) { window.__mockDenyColl[c] = true; });
    window.__batchCommits = 0;
    var ob = db.batch.bind(db), ot = db.runTransaction.bind(db);
    db.batch = function () { var b = ob(), commit = b.commit; b.commit = function () { window.__batchCommits++; return commit.apply(b, arguments); }; return b; };
    db.runTransaction = function (fn) { window.__batchCommits++; return ot(fn); };
  })();`;

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = []; page.on('pageerror', e => errs.push(e.message));
  const logs = []; page.on('console', m => logs.push(m.type() + ' ' + m.text()));
  await page.route('**://*.gstatic.com/**', r => r.abort());
  await page.route('**://*.googleapis.com/**', r => r.abort());
  await page.addInitScript({ path: MOCK_FB });
  await page.addInitScript({ content: DENY_BATCH });
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(3500);
  const mock = await page.evaluate(() => !!(window.__mockDb && window.firebase && window.firebase.firestore() === window.__mockDb));
  if (!mock) { console.error('ERREUR ENVIRONNEMENT : mock inactif'); process.exit(1); }

  const r1 = await page.evaluate(() => ({
    users: (MX.state.users || []).length,
    commits: window.__batchCommits,
    week: !!(window.__mockDb._debugStore.config || {}).week,
    loading: !!(document.getElementById('loading-screen') && getComputedStyle(document.getElementById('loading-screen')).display !== 'none'),
    page: MX.state.currentPage,
    status: (MX._initStatus ? MX._initStatus() : null),
  }));
  ok('1.1 Accès d\'initialisation refusés : tentés, et les 3 initialisations en échec', r1.commits >= 1 && !!r1.status && r1.status.failed.length === 3, JSON.stringify(r1));
  ok('1.2 Démarrage COMPLET malgré le refus : écouteurs lancés (utilisateurs chargés), accueil affiché', r1.users === 2 && r1.page === 'home', JSON.stringify(r1));
  ok('1.3 Aucune donnée inventée : la configuration absente n\'a pas été écrite', r1.week === false);
  ok('1.4 Échecs connus et nommés (initDefaults, initDefaultBadges), pour une nouvelle tentative', !!r1.status && r1.status.failed.indexOf('initDefaults') !== -1 && r1.status.failed.indexOf('initDefaultBadges') !== -1, JSON.stringify(r1.status));
  ok('1.5 Erreur journalisée clairement (nom de l\'initialisation et code)', logs.some(l => /^error /.test(l) && /initDefaults/.test(l) && /permission-denied/.test(l)), logs.filter(l => /init/i.test(l)).slice(0, 4).join(' | '));

  // Nouvelle tentative au changement de session (droits désormais suffisants).
  await page.evaluate(async () => { window.__mockDenyColl = {}; await auth.signOut(); await auth.signInAnonymously(); });
  await page.waitForTimeout(2500);
  const r2 = await page.evaluate(() => ({ week: !!(window.__mockDb._debugStore.config || {}).week, badges: Object.keys(window.__mockDb._debugStore.badges || {}).length, status: MX._initStatus ? MX._initStatus() : null, users: (MX.state.users || []).length }));
  ok('2.1 Changement de session : nouvelle tentative des initialisations en échec, qui réussissent', r2.week === true && r2.badges > 0 && !!r2.status && r2.status.failed.length === 0, JSON.stringify(r2));
  ok('2.2 Données existantes préservées (utilisateurs intacts)', r2.users === 2, JSON.stringify(r2));
  ok('2.3 Aucune erreur JavaScript non interceptée', errs.length === 0, errs.join(' | '));

  // ═══ 3. Échec AU MILIEU de l'initialisation, puis reprise ═══
  // Base vide ; seules les écritures dans products, badges et shift_templates
  // sont refusées : la configuration peut être créée, le reste non.
  {
    const ctx3 = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    const p3 = await ctx3.newPage();
    const errs3 = []; p3.on('pageerror', e => errs3.push(e.message));
    await p3.route('**://*.gstatic.com/**', r => r.abort());
    await p3.route('**://*.googleapis.com/**', r => r.abort());
    await p3.addInitScript({ path: MOCK_FB });
    await p3.addInitScript({ content: `(function(){ var db = window.__mockDb;
      db.collection('users').doc('jordan').set({ name: 'Jordan', role: 'technicien', rank: 'utilisateur' });
      window.__mockDenyColl = { products: true, badges: true, shift_templates: true }; })();` });
    await p3.goto(BASE + '/index.html', { waitUntil: 'load' });
    await p3.waitForTimeout(3500);
    const st = () => p3.evaluate(() => { const s = window.__mockDb._debugStore; const n = (c) => Object.keys(s[c] || {}).length;
      return { week: !!(s.config || {}).week, teams: (s.config || {}).teams || null, tasks: n('tasks'), products: n('products'), messages: n('messages'), badges: n('badges'), shifts: n('shift_templates'),
        failed: MX._initStatus ? MX._initStatus().failed : null, users: (MX.state.users || []).length }; });
    const a = await st();
    ok('3.1 Échec au milieu : démarrage complet, échecs connus (initDefaults, initDefaultBadges, initShiftTemplateDefaults)',
      a.users === 1 && !!a.failed && ['initDefaults', 'initDefaultBadges', 'initShiftTemplateDefaults'].every(n => a.failed.indexOf(n) !== -1), JSON.stringify(a));
    ok('3.2 Initialisation interrompue : non marquée comme terminée (config/week absent tant que tout n\'est pas créé)', a.week === false && a.products === 0, JSON.stringify(a));
    // Entre-temps, un responsable a modifié une configuration déjà créée : elle ne doit pas être écrasée.
    await p3.evaluate(() => window.__mockDb.collection('config').doc('teams').set({ matin: ['Équipe modifiée'], journee: [], soir: [] }));
    await p3.evaluate(async () => { window.__mockDenyColl = {}; await auth.signOut(); await auth.signInAnonymously(); });
    await p3.waitForTimeout(3000);
    const b = await st();
    ok('3.3 Reprise : seuls les documents ABSENTS sont créés (produits, message, badges, créneaux), initialisation terminée', b.week === true && b.products === 4 && b.messages === 1 && b.badges > 0 && b.shifts === 3 && b.failed.length === 0, JSON.stringify(b));
    ok('3.4 Reprise : un document existant n\'est jamais écrasé (config/teams modifié conservé)', !!b.teams && b.teams.matin && b.teams.matin[0] === 'Équipe modifiée', JSON.stringify(b.teams));
    ok('3.5 Reprise : tâches de checklist créées une seule fois (17 créneaux)', b.tasks === 17, JSON.stringify(b));
    await p3.evaluate(async () => { await auth.signOut(); await auth.signInAnonymously(); });
    await p3.waitForTimeout(2500);
    const c = await st();
    ok('3.6 Nouvelle reprise : aucun doublon (produits, message, badges, créneaux inchangés)', c.products === b.products && c.messages === b.messages && c.badges === b.badges && c.shifts === b.shifts && c.tasks === b.tasks, JSON.stringify(c));
    ok('3.7 Aucune erreur JavaScript non interceptée (reprise)', errs3.length === 0, errs3.join(' | '));
    await ctx3.close();
  }
  await browser.close();
  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
