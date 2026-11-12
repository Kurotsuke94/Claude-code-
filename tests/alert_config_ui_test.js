// Tests d'INTERFACE — Configuration des alertes (alert-config.js) avec
// tests/mock-firebase.js (aucun réseau, aucune donnée de production).
// Serveur statique attendu sur 127.0.0.1:8811.  node tests/alert_config_ui_test.js
// Les droits RÉELS sont testés côté serveur (firestore_rules_alerts_v2_test)
// et le moteur sur émulateur (alerts_v2_engine_test) ; ici : l'interface.
const path = require('path');
const { chromium, devices } = require(process.env.PLAYWRIGHT_REQUIRE_PATH || '/opt/node22/lib/node_modules/playwright');
const BASE = 'http://127.0.0.1:8811';
const MOCK_FB = path.join(__dirname, 'mock-firebase.js');
const SEED = path.join(__dirname, 'gst_seed.js');

let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); } else { oks++; console.log('ok   ' + label); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (240s)'); process.exit(1); }, 240000);

async function boot(browser, ctxOpts) {
  const ctx = await browser.newContext(Object.assign({ serviceWorkers: 'block' }, ctxOpts || {}));
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript({ path: MOCK_FB });
  await page.addInitScript({ path: SEED });
  await page.route('**://*.gstatic.com/**', r => r.abort());
  await page.route('**://*.googleapis.com/**', r => r.abort());
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(1500);
  await page.evaluate(async () => { await window.__seedGst(); });
  await page.waitForTimeout(300);
  return { ctx, page, errors };
}
async function closeOverlays(page) {
  await page.evaluate(() => { ['notif-onboard', 'ver-modal-overlay'].forEach(id => { const o = document.getElementById(id); if (o) o.remove(); }); });
}
async function login(page, id, pin) {
  await closeOverlays(page);
  await page.evaluate((u) => MX.Auth.selectUser(u), id);
  await page.waitForTimeout(150);
  await page.evaluate((p) => { document.getElementById('pin-input').value = p; }, pin);
  await page.evaluate(async () => { await MX.Auth.confirmPin(); });
  await page.waitForTimeout(800);
  await closeOverlays(page);
}
async function seedAlerts(page) {
  await page.evaluate(async () => {
    const db = window.__mockDb;
    const ts = (m) => ({ seconds: Date.now() / 1000 - m * 60, toDate() { return new Date(Date.now() - m * 60000); } });
    const ev = [{ status: 'nouvelle', by: 'Maintix', atMs: Date.now() - 600000, note: 'Alerte créée' }];
    await db.collection('supervision_alerts').doc('al_kevin').set({ ruleId: 'r0', ruleName: 'Checklist matin', level: 'warning', dateStr: '2026-11-12', controlTime: '10:00',
      subjectKey: 'inst_i1', kind: 'checklist', targetUserIds: ['kevin'], targetUserNames: ['Kevin'], value: 20, message: 'Checklist Matin : 20 % à 10:00 (seuil 30 %) — Kevin', status: 'nouvelle', events: ev.slice(), createdAt: ts(10) });
    await db.collection('supervision_alerts').doc('al_jordan').set({ ruleId: 'r1', ruleName: 'Relevé eau', level: 'important', dateStr: '2026-11-12', controlTime: '11:00',
      subjectKey: 'cso_m1', kind: 'reading', targetUserIds: ['jordan'], targetUserNames: ['Jordan'], value: 0, message: 'Relevé Eau non saisi à 11:00 — Jordan', status: 'nouvelle', events: ev.slice(), createdAt: ts(5) });
    await db.collection('alert_rules').doc('old1').set({ name: 'Checklist matin < 30%', level: 'warning', active: true, conditions: [{ type: 'checklist_pct_below', threshold: 30, slot: 'matin' }, { type: 'time_after', value: '10:00' }],
      notifyRoles: ['responsable'], wizardMeta: { type: 'checklist', slot: 'matin', cond: 'pct30', recs: ['resp', 'tech'] } });
    await db.collection('alert_rules').doc('old2').set({ name: 'Effectif insuffisant', level: 'warning', active: true, conditions: [{ type: 'planning_understaffed', threshold: 1 }],
      wizardMeta: { type: 'planning', slot: 'soir', cond: 'understaffed', recs: ['resp'] } });
  });
  await page.waitForTimeout(400);
}
const rulesV2 = (page) => page.evaluate(async () => (await window.__mockDb.collection('alert_rules_v2').get()).docs.map(d => Object.assign({ id: d.id }, d.data())));
const audit = (page) => page.evaluate(async () => (await window.__mockDb.collection('alert_rules_audit').get()).docs.map(d => d.data()));
const alertDoc = (page, id) => page.evaluate(async (id) => (await window.__mockDb.collection('supervision_alerts').doc(id).get()).data(), id);
const txt = (page, sel) => page.evaluate((s) => { const e = document.querySelector(s); return e ? e.innerText.replace(/\s+/g, ' ').trim() : ''; }, sel);
const A = 'MX.Pages.AlertConfig.';

(async () => {
  const browser = await chromium.launch();

  console.log('\n--- 1. Navigation (responsable, Android) ---');
  let { ctx, page, errors } = await boot(browser, devices['Pixel 7']);
  await login(page, 'sophie', '9999');
  await seedAlerts(page);
  const nav = await page.evaluate(() => {
    const out = []; let sec = '';
    document.querySelectorAll('.sx-sec-sep, .sx-item.sx-sub').forEach(e => {
      if (e.classList.contains('sx-sec-sep')) sec = e.textContent.trim();
      else out.push(sec + ' > ' + e.textContent.trim());
    });
    return out;
  });
  ok('1.1 SUPERVISION : « Configuration des alertes » + « Activité » uniquement', nav.filter(x => /^SUPERVISION/.test(x)).join('|') === 'SUPERVISION > Configuration des alertes|SUPERVISION > Activité', nav.filter(x => /^SUPERVISION/.test(x)));
  ok('1.2 Anciens onglets « Alertes » / « Config Alertes » absents ; « Historique » sorti de SUPERVISION', await page.evaluate(() => !Array.from(document.querySelectorAll('.sx-item')).some(b => /showAdminTab('(alerts|alertes-config)')/.test(b.getAttribute('onclick') || ''))) && !nav.some(x => /^SUPERVISION > Historique/.test(x)));
  ok('1.3 Archive hebdomadaire des checklists déplacée dans PILOTAGE', nav.indexOf('PILOTAGE > Archive checklists') >= 0, nav.filter(x => /^PILOTAGE/.test(x)));
  await page.evaluate(() => MX.showAdminTab('alerts'));
  await page.waitForTimeout(300);
  ok('1.4 Ancien lien showAdminTab(\'alerts\') → Configuration des alertes', await page.evaluate(() => MX.state.currentPage === 'alert-config' && !!document.querySelector('.acv2')));
  await page.evaluate(() => MX.showAdminTab('history'));
  await page.waitForTimeout(400);
  ok('1.5 Archive checklists toujours accessible (données conservées)', await page.evaluate(() => MX.state.currentPage === 'utilisateurs' && /Archive checklists/.test(document.body.innerText)));
  await page.evaluate(() => MX.showPage('alert-config'));
  await page.waitForTimeout(300);
  const tabs = await page.evaluate(() => Array.from(document.querySelectorAll('.acv2-nav-btn')).map(b => b.dataset.view));
  ok('1.6 4 vues : Règles, Alertes, Rappels par poste, Ancien système', JSON.stringify(tabs) === '["regles","alertes","rappels","anciennes"]', tabs);
  ok('1.7 Moteur serveur affiché « désactivé » par défaut', /Moteur serveur : désactivé/.test(await txt(page, '.acv2-engine')));

  console.log('\n--- 2. Créer / modifier / désactiver / supprimer une règle ---');
  await page.evaluate((A) => eval(A + '_newRule()'), A);
  await page.evaluate((A) => eval(A + '_save()'), A);
  await page.waitForTimeout(200);
  ok('2.1 Règle incomplète : erreurs affichées, rien enregistré', /Donnez un nom/.test(await txt(page, '.acv2-err')) && (await rulesV2(page)).length === 0);
  await page.fill('#acv2-name', 'Checklist matin');
  await page.evaluate(() => { const i = document.getElementById('acv2-name'); i.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.evaluate((A) => { eval(A + "_setThr('30')"); eval(A + "_toggleList('slotKeys','legacy:matin')"); eval(A + "_setDays('week')"); }, A);
  ok('2.2 Aperçu lisible avant enregistrement', /Checklist matin — seuil 30 % — contrôle 10:00/.test(await txt(page, '.acv2-preview')), await txt(page, '.acv2-preview'));
  const types = await page.evaluate(() => Array.from(document.querySelectorAll('.acv2-type')).map(b => b.dataset.type));
  ok('2.3 5 types : checklist (progression, non commencée), analyse, relevé, mission', JSON.stringify(types) === '["checklist_progress","checklist_not_started","task_missing","reading_missing","mission_late"]', types);
  const typeBtn = await page.evaluate(() => { const r = document.querySelector('.acv2-type').getBoundingClientRect(); return [r.width, r.height]; });
  ok('2.4 Cibles tactiles ≥ 44 px (cartes de type)', typeBtn[0] >= 44 && typeBtn[1] >= 44, typeBtn);
  await page.evaluate((A) => eval(A + '_simulateDraft()'), A);
  await page.waitForTimeout(300);
  ok('2.5 Simulation depuis l\'éditeur : résultat affiché, « aucune alerte réelle envoyée »', /aucune alerte réelle envoyée/.test(await txt(page, '#acv2-sim-box')) && (await page.evaluate(() => (window.__mockFnCalls || []).indexOf('simulateAlertRule') >= 0)));
  ok('2.6 Simulation : aucune écriture (règles, alertes)', (await rulesV2(page)).length === 0 && (await page.evaluate(async () => (await window.__mockDb.collection('supervision_alerts').get()).size)) === 2);
  await page.evaluate((A) => eval(A + '_save()'), A);
  await page.waitForTimeout(400);
  let rs = await rulesV2(page), au = await audit(page);
  ok('2.7 Règle enregistrée (type, heure, jours Lun–Ven, seuil, créneau, active)', rs.length === 1 && rs[0].type === 'checklist_progress' && rs[0].controlTime === '10:00' && rs[0].days.length === 5 && rs[0].threshold === 30
    && rs[0].slotKeys[0] === 'legacy:matin' && rs[0].active === true && rs[0].createdBy === 'Sophie', rs[0]);
  ok('2.8 Traçabilité : entrée d\'audit « create » (auteur Sophie)', au.length === 1 && au[0].action === 'create' && au[0].byName === 'Sophie' && au[0].byUserId === 'sophie', au);
  ok('2.9 Liste : « Checklist matin — seuil 30 % — contrôle 10:00 »', /Checklist matin — seuil 30 % — contrôle 10:00/.test(await txt(page, '.acv2-rules')));
  const id1 = rs[0].id;
  await page.evaluate(([A, id]) => eval(A + "_editRule('" + id + "')"), [A, id1]);
  await page.evaluate((A) => eval(A + "_setThr('40')"), A);
  await page.evaluate((A) => eval(A + '_save()'), A);
  await page.waitForTimeout(400);
  au = await audit(page);
  const upd = au.find(a => a.action === 'update');
  ok('2.10 Modification du seuil : enregistrée et tracée (30 → 40)', (await rulesV2(page))[0].threshold === 40 && upd && upd.changes.threshold && /30/.test(upd.changes.threshold[0]) && /40/.test(upd.changes.threshold[1]), upd);
  await page.evaluate(([A, id]) => eval(A + "_toggleRule('" + id + "', false)"), [A, id1]);
  await page.waitForTimeout(300);
  ok('2.11 Désactivation : règle conservée, inactive, tracée', (await rulesV2(page))[0].active === false && (await audit(page)).some(a => a.action === 'deactivate'));
  await page.evaluate((A) => eval(A + '_newRule()'), A);
  await page.evaluate((A) => { eval(A + "_setType('task_missing')"); eval(A + "_set('name','Analyse cuisine')"); eval(A + "_set('controlTime','14:00')"); }, A);
  await page.waitForTimeout(200);
  const tcount = await page.evaluate(() => document.querySelectorAll('.acv2-topt').length);
  ok('2.12 Analyse : liste des tâches connues proposée', tcount > 0, tcount);
  await page.evaluate(() => document.querySelector('.acv2-topt').click());
  await page.evaluate((A) => eval(A + '_save()'), A);
  await page.waitForTimeout(400);
  rs = await rulesV2(page);
  const r2 = rs.find(r => r.type === 'task_missing');
  ok('2.13 Règle « Analyse » enregistrée avec la tâche choisie', r2 && r2.tasks.length === 1 && r2.controlTime === '14:00', r2);
  await page.evaluate(([A, id]) => eval(A + "_deleteRule('" + id + "')"), [A, r2.id]);
  await page.evaluate(() => { const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => /Supprimer/.test(x.textContent)); b.click(); });
  await page.waitForTimeout(300);
  ok('2.14 Suppression confirmée : règle supprimée, tracée', (await rulesV2(page)).length === 1 && (await audit(page)).some(a => a.action === 'delete' && a.ruleId === r2.id));

  console.log('\n--- 3. Bascule du moteur ---');
  await page.evaluate((A) => eval(A + '_toggleEngine(true)'), A);
  ok('3.1 Confirmation explicite avant activation', /Activer le moteur serveur/.test(await txt(page, '#m-title')));
  await page.evaluate(() => { const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => /^Activer$/.test(x.textContent.trim())); b.click(); });
  await page.waitForTimeout(300);
  ok('3.2 config/alerts_v2.enabled = true, tracé (engine_on)', (await page.evaluate(async () => (await window.__mockDb.collection('config').doc('alerts_v2').get()).data().enabled)) === true && (await audit(page)).some(a => a.action === 'engine_on'));
  ok('3.3 Carte « activé »', /Moteur serveur : activé/.test(await txt(page, '.acv2-engine')));

  console.log('\n--- 4. Alertes (responsable) ---');
  await page.evaluate((A) => eval(A + "_setView('alertes')"), A);
  ok('4.1 Toutes les alertes ouvertes visibles (2)', (await page.evaluate(() => document.querySelectorAll('.acv2-alert').length)) === 2);
  ok('4.2 Responsable : action « Ignorer » disponible', await page.evaluate(() => !!document.querySelector('.acv2-alert [data-act="ignoree"]')));
  await page.evaluate((A) => eval(A + "_setStatus('al_jordan','en_cours')"), A);
  await page.waitForTimeout(300);
  await page.evaluate((A) => eval(A + "_setStatus('al_jordan','resolue')"), A);
  await page.fill('#acv2-note', 'Relevé fait à 11h20');
  await page.evaluate(() => { const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => /Confirmer/.test(x.textContent)); b.click(); });
  await page.waitForTimeout(300);
  let aj = await alertDoc(page, 'al_jordan');
  ok('4.3 En cours puis Résolue avec commentaire : historique complet (3 états)', aj.status === 'resolue' && aj.resolutionNote === 'Relevé fait à 11h20' && aj.resolvedBy === 'Sophie' && aj.events.length === 3, aj.events);
  ok('4.4 Filtre « À traiter » : 1 alerte restante', (await page.evaluate(() => document.querySelectorAll('.acv2-alert').length)) === 1);
  await page.evaluate((A) => eval(A + "_setFilter('resolue')"), A);
  ok('4.5 Filtre « Résolues » : l\'alerte résolue reste consultable', (await page.evaluate(() => document.querySelectorAll('.acv2-alert').length)) === 1);
  ok('4.6 Badge / tableau de bord : alertes v2 comptées (MX.Alerts)', await page.evaluate(() => MX.Alerts.getAll().some(a => a.source === 'sup' && a.id === 'al_kevin')));

  console.log('\n--- 5. Ancien système (rien supprimé) ---');
  await page.evaluate((A) => eval(A + "_setView('anciennes')"), A);
  ok('5.1 Anciennes règles listées (2), dont une non convertible', (await page.evaluate(() => document.querySelectorAll('[data-legacy]').length)) === 2 && /Pas d'équivalent automatique/.test(await txt(page, '[data-legacy="old2"]')));
  await page.evaluate((A) => eval(A + "_convert('old1')"), A);
  await page.waitForTimeout(200);
  ok('5.2 Conversion : éditeur pré-rempli (progression 30 %, Matin, 10:00) + bandeau', await page.evaluate(() => /Conversion d'une ancienne règle/.test(document.body.innerText) && document.getElementById('acv2-thr').value === '30' && document.getElementById('acv2-time').value === '10:00'));
  await page.evaluate((A) => eval(A + '_save()'), A);
  await page.waitForTimeout(400);
  const conv = (await rulesV2(page)).find(r => r.fromLegacyId === 'old1');
  ok('5.3 Règle convertie créée INACTIVE, liée à l\'ancienne', conv && conv.active === false && conv.threshold === 30 && conv.slotKeys[0] === 'legacy:matin', conv);
  ok('5.4 Ancienne règle intacte (toujours active)', (await page.evaluate(async () => (await window.__mockDb.collection('alert_rules').doc('old1').get()).data().active)) === true);
  await page.evaluate((A) => eval(A + "_legacyToggle('old1', false)"), A);
  await page.waitForTimeout(300);
  ok('5.5 Ancienne règle désactivable (jamais supprimée)', (await page.evaluate(async () => { const d = await window.__mockDb.collection('alert_rules').doc('old1').get(); return d.exists && d.data().active; })) === false);
  await page.evaluate((A) => eval(A + "_setView('rappels')"), A);
  ok('5.6 Rappels par poste : Matin / Journée / Soir', (await page.evaluate(() => document.querySelectorAll('.acv2-rem').length)) === 3);
  ok('5.7 Android : aucun défilement horizontal', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  ok('5.8 Aucune erreur JavaScript (responsable)', errors.length === 0, errors);
  await ctx.close();

  console.log('\n--- 6. Technicien (iOS, iPhone 13) ---');
  ({ ctx, page, errors } = await boot(browser, devices['iPhone 13']));
  await login(page, 'kevin', '1111');
  await seedAlerts(page);
  ok('6.1 Technicien : pas d\'entrée « Configuration des alertes » dans le menu', !(await page.evaluate(() => Array.from(document.querySelectorAll('.sx-item')).some(b => /Configuration des alertes/.test(b.textContent)))));
  await page.evaluate(async () => { await window.__mockDb.collection('notifications').doc('n1').set({ userId: 'Kevin', type: 'alert', level: 'warning', title: '⚠️ Checklist matin', description: 'x', read: false, archived: false, createdAt: { seconds: Date.now() / 1000 } }); });
  await page.waitForTimeout(400);
  await page.evaluate(() => MX.Pages.Notifications && MX.Pages.Notifications._actionView('n1'));
  await page.waitForTimeout(400);
  ok('6.2 Notification d\'alerte → « Mes alertes »', await page.evaluate(() => MX.state.currentPage === 'alert-config' && /Mes alertes/.test(document.body.innerText)));
  const mine = await page.evaluate(() => Array.from(document.querySelectorAll('.acv2-alert')).map(e => e.dataset.alert));
  ok('6.3 Uniquement SES alertes (al_kevin), jamais celles des autres', JSON.stringify(mine) === '["al_kevin"]', mine);
  ok('6.4 Pas de configuration ni d\'onglets responsables', await page.evaluate(() => !document.querySelector('.acv2-nav') && !document.querySelector('.acv2-engine')));
  ok('6.5 Pas d\'action « Ignorer » pour un technicien', await page.evaluate(() => !document.querySelector('[data-act="ignoree"]')));
  const vb = await page.evaluate(() => { const r = document.querySelector('[data-act="vue"]').getBoundingClientRect(); return r.height; });
  ok('6.6 Boutons d\'état utilisables au doigt (≥ 38 px)', vb >= 38, vb);
  await page.evaluate((A) => eval(A + "_setStatus('al_kevin','vue')"), A);
  await page.waitForTimeout(300);
  const ak = await alertDoc(page, 'al_kevin');
  ok('6.7 « Vue » enregistrée avec trace (auteur Kevin)', ak.status === 'vue' && ak.events.length === 2 && ak.events[1].by === 'Kevin');
  ok('6.8 Tableau de bord du technicien : son alerte uniquement', await page.evaluate(() => { const s = MX.Alerts.getAll().filter(a => a.source === 'sup'); return s.length === 1 && s[0].id === 'al_kevin'; }));
  ok('6.9 iOS : aucun défilement horizontal', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  await page.evaluate(() => MX.Auth.clearCurrentUser && MX.Auth.clearCurrentUser());
  await page.waitForTimeout(600);
  ok('6.10 Déconnexion : alertes du technicien effacées de la mémoire', await page.evaluate(() => !(MX.state.supAlerts || []).length));
  ok('6.11 Aucune erreur JavaScript (technicien)', errors.length === 0, errors);
  await ctx.close();

  console.log('\n--- 7. PC (1366 px) ---');
  ({ ctx, page, errors } = await boot(browser, { viewport: { width: 1366, height: 820 } }));
  await login(page, 'alban', '8888');
  await seedAlerts(page);
  await page.evaluate(() => MX.showPage('alert-config'));
  await page.evaluate((A) => eval(A + '_newRule()'), A);
  await page.evaluate((A) => eval(A + "_setType('reading_missing')"), A);
  await page.waitForTimeout(300);
  ok('7.1 PC : éditeur « Relevé » (compteurs, installations, zones, technicien)', /Compteurs/i.test(await txt(page, '.acv2-ed')) && /Installations/i.test(await txt(page, '.acv2-ed')) && /Techniciens en poste/.test(await txt(page, '.acv2-ed')));
  ok('7.2 PC : aucun défilement horizontal', await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1));
  ok('7.3 Aucune erreur JavaScript (PC)', errors.length === 0, errors);
  await ctx.close();

  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
