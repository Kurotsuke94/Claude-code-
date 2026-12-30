// Tests d'INTERFACE — Organisation Responsable : vue simplifiée À FAIRE / FAIT
// (phase 1). tests/mock-firebase.js (aucun réseau, aucune donnée réelle).
// Serveur statique attendu sur 127.0.0.1:8811.
//   node tests/org_resp_simple_ui_test.js
// Playwright : PLAYWRIGHT_REQUIRE_PATH, sinon chemin Linux habituel.
'use strict';
const path = require('path');
const { chromium } = require(process.env.PLAYWRIGHT_REQUIRE_PATH || '/opt/node22/lib/node_modules/playwright');
const BASE = 'http://127.0.0.1:8811';
const MOCK_FB = path.join(__dirname, 'mock-firebase.js');
const SEED = path.join(__dirname, 'gst_seed.js');

let failures = 0, oks = 0;
function ok(label, cond, extra) {
  if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + JSON.stringify(extra) : '')); }
  else { oks++; console.log('ok   ' + label); }
}
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (240s)'); process.exit(1); }, 240000);

async function dismiss(page) { await page.evaluate(() => ['ver-modal-overlay', 'notif-onboard'].forEach(id => { const o = document.getElementById(id); if (o) o.remove(); })); }
async function click(page, sel) { await dismiss(page); await page.click(sel, { force: true }); await page.waitForTimeout(150); }
async function waitFor(page, fn, arg, ms) {
  const end = Date.now() + (ms || 6000);
  while (Date.now() < end) { if (await page.evaluate(fn, arg)) return true; await page.waitForTimeout(100); }
  return false;
}

async function boot(page, viewport) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript({ path: MOCK_FB });
  await page.addInitScript({ path: SEED });
  // Jamais le vrai SDK Firebase (réseau) : uniquement le simulateur local.
  await page.route('**://*.gstatic.com/**', r => r.abort());
  await page.route('**://*.googleapis.com/**', r => r.abort());
  await page.setViewportSize(viewport);
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(1800);
  await page.evaluate(async () => { await window.__seedGst(); });
  // Fiches calquées sur la Production : Kevin responsable SANS rank ni
  // métier, Alban responsable complet, Jordan/Bryan techniciens, un peintre.
  await page.evaluate(async () => {
    const U = db.collection('users');
    await U.doc('kevin').set({ name: 'Kevin', role: 'responsable', color: null });
    await U.doc('alban').set({ name: 'Alban', role: 'responsable', rank: 'responsable', roleId: 'responsable-technique', color: null });
    await U.doc('jordan').set({ name: 'Jordan', role: 'technicien', rank: 'utilisateur', roleId: 'technicien-maintenance', color: null });
    await U.doc('bryan').set({ name: 'Bryan', role: 'technicien', rank: 'utilisateur', roleId: 'technicien-maintenance', color: null });
    await U.doc('amaury').set({ name: 'Amaury', role: 'technicien', rank: 'utilisateur', roleId: 'peintre', color: null });
    await db.collection('users_private').doc('bryan').set({ pin: '4444' });
    try { localStorage.clear(); } catch (e) {}
  });
  await page.waitForTimeout(400);
  await dismiss(page);
  return errors;
}
async function pinLogin(page, userId, pin) {
  await page.evaluate(id => MX.Auth.selectUser(id), userId);
  await page.waitForTimeout(150);
  await page.evaluate(p => { document.getElementById('pin-input').value = p; }, pin);
  await page.evaluate(async () => { await MX.Auth.confirmPin(); });
  await page.waitForTimeout(400);
}
// Ouvre le module et attend qu'il soit RÉELLEMENT affiché (après un
// rechargement, la fin du démarrage peut encore réafficher l'accueil).
async function openOrgResp(page) {
  for (let i = 0; i < 5; i++) {
    await page.evaluate(() => MX.showPage('org-resp')); await page.waitForTimeout(500); await dismiss(page);
    if (await page.evaluate(() => !!document.querySelector('#main-content .or-cp-wrap, #main-content .ors-wrap, #main-content .or-page'))) return true;
  }
  throw new Error('module Organisation Responsable non affiché');
}

// Jeu de tâches de la semaine en cours : ordres égaux, priorités identiques,
// anciennes affectations (chaîne / tableau, responsables dans « techniciens
// affectés »), responsable explicite (contrat phase 2), statuts variés.
async function seedTasks(page) {
  return page.evaluate(async () => {
    const wk = MX.Pages.OrgResp._simpleApi().weekKey;
    const nextWk = (() => { const [y, w] = wk.split('_W').map(Number); const j4 = new Date(y, 0, 4); const mon = new Date(j4); mon.setDate(j4.getDate() - ((j4.getDay() + 6) % 7) + (w - 1) * 7 + 7);
      const t = new Date(Date.UTC(mon.getFullYear(), mon.getMonth(), mon.getDate())); t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
      const ys = new Date(Date.UTC(t.getUTCFullYear(), 0, 1)); return t.getUTCFullYear() + '_W' + String(Math.ceil((((t - ys) / 86400000) + 1) / 7)).padStart(2, '0'); })();
    const base = { weekKey: wk, done: false, status: 'todo', archivedFromActive: false, isDefault: false, type: 'unique', createdBy: 'Alban', description: '' };
    const T = [
      ['t01', { title: 'Zeta lundi',          dayId: 'lundi',    order: 0, priority: 'haute',   assignedTo: 'Kevin', description: 'Ancienne affectation chaîne' }],
      ['t02', { title: 'Alpha lundi',         dayId: 'lundi',    order: 0, priority: 'haute',   assignedTo: ['Alban', 'Jordan'] }],
      ['t03', { title: 'Lundi fait',          dayId: 'lundi',    order: 1, priority: 'normale', assignedTo: ['Kevin'], done: true, status: 'done', doneBy: 'Kevin' }],
      ['t04', { title: 'Mardi explicite K',   dayId: 'mardi',    order: 0, priority: 'basse',   assignedTo: ['Jordan'], responsable: 'Kevin' }],
      ['t05', { title: 'Mardi explicite A',   dayId: 'mardi',    order: 1, priority: 'normale', assignedTo: ['Kevin'], responsableId: 'alban' }],
      ['t06', { title: 'Mercredi en cours',   dayId: 'mercredi', order: 0, priority: 'normale', assignedTo: null, status: 'inprogress' }],
      ['t07', { title: 'Jeudi sans affect.',  dayId: 'jeudi',    order: 0, priority: 'urgente', assignedTo: null }],
      ['t08', { title: 'Jeudi fait Mes miss.', dayId: 'jeudi',   order: 1, priority: 'normale', assignedTo: 'Bryan', done: true, status: 'todo', doneBy: 'Bryan' }],
      ['t09', { title: 'Dimanche',            dayId: 'dimanche', order: 0, priority: 'basse',   assignedTo: ['Alban'] }],
      ['t10', { title: 'Modèle kanban',       dayId: null,       order: 0, priority: 'normale', assignedTo: null, type: 'hebdomadaire' }],
      ['t11', { title: 'Archivée',            dayId: 'vendredi', order: 0, priority: 'normale', assignedTo: null, done: true, status: 'done', archivedFromActive: true }],
    ];
    for (const [id, d] of T) await db.collection('org_tasks').doc(id).set(Object.assign({}, base, d));
    await db.collection('org_tasks').doc('n01').set(Object.assign({}, base, { weekKey: nextWk, title: 'Semaine suivante', dayId: 'mardi', order: 0, priority: 'normale', assignedTo: ['Kevin'] }));
    return { wk, nextWk };
  });
}
async function snapshotData(page) {
  return page.evaluate(async () => {
    const out = {};
    for (const c of ['org_tasks', 'org_templates', 'org_config']) {
      const s = await db.collection(c).get();
      out[c] = s.docs.map(d => [d.id, JSON.stringify(d.data(), Object.keys(d.data()).sort())]).sort();
    }
    return out;
  });
}
const planningOrder = page => page.evaluate(() => MX.DAYS.map(d => Array.from(document.querySelectorAll('#or-daycol-' + d.id + ' .or-tc')).map(e => e.dataset.id)));
const simpleIds = (page, col) => page.evaluate(c => Array.from(document.querySelectorAll('.ors-col[data-col="' + c + '"] .ors-card')).map(e => e.dataset.id), col);

(async () => {
  const browser = await chromium.launch();

  // ═══════════════ ORDINATEUR (1280 px) ═══════════════
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = await boot(page, { width: 1280, height: 900 });
  await pinLogin(page, 'alban', '8888');
  await openOrgResp(page);
  const { wk, nextWk } = await seedTasks(page);
  await page.waitForTimeout(600);

  // ── 1. Planning inchangé + bouton d'accès ──
  const planHtmlBefore = await page.evaluate(() => document.querySelector('.or-cp-grid').outerHTML);
  const planOrd = await planningOrder(page);
  const flatPlan = planOrd.flat();
  ok('1.1 Planning rendu (7 colonnes)', planOrd.length === 7);
  ok('1.2 Bouton « Vue simplifiée » visible dans les onglets', await page.evaluate(() => { const b = document.querySelector('.or-tab--simple'); return !!b && b.offsetParent !== null && /Vue simplifiée/.test(b.textContent); }));
  ok('1.3 Onglets existants conservés (Planning, Timeline, Modèles de tâches)', await page.evaluate(() => { const t = Array.from(document.querySelectorAll('.or-cp-view-tabs .or-tab')).map(b => b.textContent.trim()); return t.some(x => /Vue Planning/.test(x)) && t.some(x => /Vue Timeline/.test(x)) && t.some(x => /Modèles de tâches/.test(x)); }));
  const before = await snapshotData(page);

  // ── 2. Deux colonnes ──
  await click(page, '.or-tab--simple');
  ok('2.1 Vue simplifiée affichée', await page.evaluate(() => !!document.querySelector('.ors-wrap')));
  ok('2.2 Exactement deux colonnes : À FAIRE et FAIT', await page.evaluate(() => { const c = Array.from(document.querySelectorAll('.ors-col')); return c.length === 2 && c[0].querySelector('.ors-col-ttl').textContent === 'À FAIRE' && c[1].querySelector('.ors-col-ttl').textContent === 'FAIT'; }));
  ok('2.3 Aucune colonne « En cours »', await page.evaluate(() => !Array.from(document.querySelectorAll('.ors-col-ttl')).some(e => /en cours/i.test(e.textContent))));
  ok('2.4 Semaine affichée = semaine sélectionnée', await page.evaluate(w => document.querySelector('.ors-wrap').dataset.week === w, wk));

  // ── 3. Ordre exact du Planning ──
  const todo = await simpleIds(page, 'todo'), done = await simpleIds(page, 'done');
  const doneSet = await page.evaluate(() => MX.Pages.OrgResp._simpleApi().allPlanItems().filter(t => t.done).map(t => t.id));
  ok('3.1 À FAIRE = ordre du Planning (non faites)', JSON.stringify(todo) === JSON.stringify(flatPlan.filter(id => !doneSet.includes(id))), { todo, flatPlan });
  ok('3.2 FAIT = ordre du Planning (faites)', JSON.stringify(done) === JSON.stringify(flatPlan.filter(id => doneSet.includes(id))), { done });
  ok('3.3 Ordre égal et priorité identique : ordre source conservé (Zeta avant Alpha)', todo.indexOf('t01') !== -1 && todo.indexOf('t01') < todo.indexOf('t02'));
  ok('3.4 Jours dans l\'ordre lundi → dimanche', await page.evaluate(() => { const d = Array.from(document.querySelectorAll('.ors-col[data-col="todo"] .ors-day')).map(e => e.dataset.day); const o = MX.DAYS.map(x => x.id); return d.every((x, i) => i === 0 || o.indexOf(d[i - 1]) < o.indexOf(x)); }));
  ok('3.5 Tâches sans jour (onglet Modèles) et archivées exclues, comme le Planning', !todo.concat(done).includes('t10') && !todo.concat(done).includes('t11') && !flatPlan.includes('t10'));

  // ── 4. Terminées / non terminées ──
  ok('4.1 Tâche validée → FAIT', done.includes('t03'));
  ok('4.2 Validée depuis Mes missions (done sans status) → FAIT', done.includes('t08'));
  ok('4.3 « En cours » → À FAIRE avec statut En cours', todo.includes('t06') && await page.evaluate(() => /En cours/.test(document.querySelector('.ors-card[data-id="t06"] [data-f="status"]').textContent)));
  ok('4.4 Bouton Valider seulement sur À FAIRE', await page.evaluate(() => !!document.querySelector('.ors-card[data-id="t02"] .ors-validate') && !document.querySelector('.ors-col[data-col="done"] .ors-validate')));

  // ── 5. Filtres responsables ──
  const chips = await page.evaluate(() => Array.from(document.querySelectorAll('.ors-filter')).map(b => b.dataset.filter));
  ok('5.1 Filtres = Tous + responsables par grade (Alban, Kevin, Sophie)', JSON.stringify(chips) === JSON.stringify(['', 'Alban', 'Kevin', 'Sophie']), chips);
  ok('5.2 Techniciens et peintre exclus (Jordan, Bryan, Dorian, Amaury)', !chips.some(c => ['Jordan', 'Bryan', 'Dorian', 'Amaury'].includes(c)));
  ok('5.3 Kevin (responsable sans métier renseigné) bien présent', chips.includes('Kevin'));
  await click(page, '.ors-filter[data-filter="Kevin"]');
  const kTodo = await simpleIds(page, 'todo'), kDone = await simpleIds(page, 'done');
  ok('5.4 Filtre Kevin : responsable explicite (t04) + anciennes affectations (t01, t03)', kTodo.includes('t04') && kTodo.includes('t01') && kDone.includes('t03'), { kTodo, kDone });
  ok('5.5 Filtre Kevin : exclut la tâche dont le responsable explicite est Alban (t05)', !kTodo.includes('t05'));
  ok('5.6 Filtre Kevin : exclut les tâches sans lien (t02, t06, t07, t09)', !['t02', 't06', 't07', 't09'].some(id => kTodo.includes(id)));
  ok('5.7 Ordre du Planning conservé sous filtre', JSON.stringify(kTodo) === JSON.stringify(todo.filter(id => kTodo.includes(id))));
  ok('5.8 Anciennes tâches signalées « ancien format », note explicative visible', await page.evaluate(() => !!document.querySelector('.ors-card[data-id="t01"] .ors-legacy') && !document.querySelector('.ors-card[data-id="t04"] .ors-legacy') && !!document.querySelector('.ors-note')));
  await page.evaluate(async () => { await db.collection('users').doc('nadia').set({ name: 'Nadia', role: 'responsable', color: null }); });
  await page.waitForTimeout(400);
  await page.evaluate(() => MX.Pages.OrgResp._rerender());
  ok('5.9 Nouveau responsable (Nadia) ajouté automatiquement aux filtres', await page.evaluate(() => !!document.querySelector('.ors-filter[data-filter="Nadia"]')));
  await page.evaluate(async () => { await db.collection('users').doc('kevin').set({ name: 'Kevin', role: 'technicien', color: null }); });
  await page.waitForTimeout(400);
  await page.evaluate(() => MX.Pages.OrgResp._rerender());
  ok('5.10 Grade retiré : Kevin disparaît des filtres, retour à « Tous »', await page.evaluate(() => !document.querySelector('.ors-filter[data-filter="Kevin"]') && document.querySelector('.ors-filter--on').dataset.filter === ''));
  await page.evaluate(async () => { await db.collection('users').doc('kevin').set({ name: 'Kevin', role: 'responsable', color: null }); await db.collection('users').doc('nadia').delete(); });
  await page.waitForTimeout(400);
  await click(page, '.ors-filter[data-filter=""]');

  // ── 6. Affectations / responsable / créateur ──
  ok('6.1 Ancienne tâche : Responsable « Non défini » (aucune attribution automatique)', await page.evaluate(() => document.querySelector('.ors-card[data-id="t01"] [data-f="responsable"] .ors-v').textContent === 'Non défini'));
  ok('6.2 Ancienne affectation chaîne conservée (Kevin)', await page.evaluate(() => document.querySelector('.ors-card[data-id="t01"] [data-f="techs"] .ors-v').textContent === 'Kevin'));
  ok('6.3 Tableau conservé tel quel (Alban, Jordan)', await page.evaluate(() => document.querySelector('.ors-card[data-id="t02"] [data-f="techs"] .ors-v').textContent === 'Alban, Jordan'));
  ok('6.4 Responsable explicite affiché séparément des techniciens', await page.evaluate(() => { const c = document.querySelector('.ors-card[data-id="t04"]'); return c.querySelector('[data-f="responsable"] .ors-v').textContent === 'Kevin' && c.querySelector('[data-f="techs"] .ors-v').textContent === 'Jordan'; }));
  ok('6.5 responsableId résolu par la fiche (Alban)', await page.evaluate(() => document.querySelector('.ors-card[data-id="t05"] [data-f="responsable"] .ors-v').textContent === 'Alban'));
  ok('6.6 Sans affectation : « Aucun »', await page.evaluate(() => document.querySelector('.ors-card[data-id="t07"] [data-f="techs"] .ors-v').textContent === 'Aucun'));
  ok('6.7 Priorité ancienne « urgente » affichée Haute (rouge)', await page.evaluate(() => /Haute/.test(document.querySelector('.ors-card[data-id="t07"] [data-f="priority"]').textContent) && /#EF4444/i.test(document.querySelector('.ors-card[data-id="t07"]').getAttribute('style'))));

  // ── 7. Informations visibles ──
  await click(page, '.ors-fields-btn');
  ok('7.1 Panneau des informations : 8 cases (7 demandées + créateur)', await page.evaluate(() => document.querySelectorAll('.ors-fields input[type=checkbox]').length === 8));
  await page.click('.ors-fields input[data-field="techs"]', { force: true }); await page.waitForTimeout(200);
  await page.click('.ors-fields input[data-field="description"]', { force: true }); await page.waitForTimeout(200);
  await page.click('.ors-fields input[data-field="creator"]', { force: true }); await page.waitForTimeout(200);
  ok('7.2 Techniciens et description masqués, créateur affiché', await page.evaluate(() => !document.querySelector('.ors-card [data-f="techs"]') && !document.querySelector('.ors-card-desc') && document.querySelector('.ors-card[data-id="t02"] [data-f="creator"] .ors-v').textContent === 'Alban'));
  await page.click('.ors-fields input[data-field="day"]', { force: true }); await page.waitForTimeout(200);
  ok('7.3 Jour masqué : plus de séparateurs, ordre inchangé', await page.evaluate(() => !document.querySelector('.ors-day')) && JSON.stringify(await simpleIds(page, 'todo')) === JSON.stringify(todo));
  ok('7.4 Préférence stockée localement, par utilisateur', await page.evaluate(() => { const v = JSON.parse(localStorage.getItem('mx_orgresp_simple_v1_u_alban') || 'null'); return !!v && v.fields.techs === false && v.fields.creator === true && v.fields.day === false; }));
  await page.evaluate(() => { ['title', 'responsable', 'priority', 'status', 'creator'].forEach(f => MX.Pages.OrgRespSimple.setField(f, false)); });
  ok('7.5 Aucune information cochée : le nom reste affiché (jamais de carte vide)', await page.evaluate(() => !!document.querySelector('.ors-card[data-id="t02"] .ors-card-title')));
  await click(page, '.ors-fields-reset');
  ok('7.6 Réinitialiser rétablit les valeurs par défaut', await page.evaluate(() => !!document.querySelector('.ors-card [data-f="techs"]') && !document.querySelector('.ors-card [data-f="creator"]') && !!document.querySelector('.ors-day')));
  await page.evaluate(() => MX.Pages.OrgRespSimple.setField('status', false));
  await page.reload({ waitUntil: 'load' }); await page.waitForTimeout(1500); await dismiss(page);
  ok('7.7 Préférence conservée après rechargement', await page.evaluate(() => { const v = JSON.parse(localStorage.getItem('mx_orgresp_simple_v1_u_alban') || 'null'); return !!v && v.fields.status === false; }));
  // (le rechargement réinitialise le simulateur : on reprend la session)
  await page.evaluate(async () => { await window.__seedGst(); await db.collection('users').doc('kevin').set({ name: 'Kevin', role: 'responsable', color: null }); });
  await page.waitForTimeout(300);
  await pinLogin(page, 'alban', '8888');
  await openOrgResp(page);
  await seedTasks(page);
  await page.waitForTimeout(500);
  await page.evaluate(() => MX.Pages.OrgRespSimple.setField('status', true));
  const before2 = await snapshotData(page);

  // ── 8. Aucune écriture par la consultation / les préférences / les filtres ──
  await click(page, '.or-tab--simple');
  await click(page, '.ors-filter[data-filter="Alban"]');
  await click(page, '.ors-filter[data-filter=""]');
  await page.evaluate(() => { MX.Pages.OrgRespSimple.setField('description', false); MX.Pages.OrgRespSimple.setField('description', true); });
  ok('8.1 Consultation, filtres et préférences : aucune donnée modifiée', JSON.stringify(await snapshotData(page)) === JSON.stringify(before2));

  // ── 9. Retour au Planning strictement identique ──
  await click(page, '.ors-back');
  ok('9.1 Retour au Planning', await page.evaluate(() => !!document.querySelector('.or-cp-grid') && !document.querySelector('.ors-wrap')));
  ok('9.2 Grille du Planning identique à l\'avant-passage', (await page.evaluate(() => document.querySelector('.or-cp-grid').outerHTML)) === planHtmlBefore);
  await click(page, '.or-cp-view-tabs .or-tab:nth-child(2)');
  ok('9.3 Timeline toujours disponible', await page.evaluate(() => !!document.querySelector('.or-cp-tl-wrap')));
  await page.evaluate(() => MX.Pages.OrgResp._setCpView('planning'));

  // ── 10. Bibliothèque des modèles : comportement inchangé ──
  await click(page, '.or-cp-ab-btn:has-text("Bibliothèque de modèles")');
  ok('10.1 Bibliothèque vide : message existant inchangé', await page.evaluate(() => /Aucun modèle disponible/.test(document.getElementById('toast').textContent)));
  await page.evaluate(async () => { await db.collection('org_templates').doc('tplA').set({ name: 'Samedi standard', description: 'test', dayId: 'samedi', tasks: [{ title: 'T modèle', priority: 'normale' }] }); });
  await page.evaluate(() => MX.Pages.OrgResp._goToCurrentWeek()); await page.waitForTimeout(500);
  const tplBefore = await page.evaluate(async () => JSON.stringify((await db.collection('org_templates').doc('tplA').get()).data()));
  await click(page, '.or-cp-ab-btn:has-text("Bibliothèque de modèles")');
  ok('10.2 Bibliothèque : modèle listé dans la fenêtre existante', await page.evaluate(() => /Samedi standard/.test(document.getElementById('m-body').textContent)));
  await page.evaluate(() => MX.closeModal());
  ok('10.3 Modèle non modifié par la consultation', tplBefore === await page.evaluate(async () => JSON.stringify((await db.collection('org_templates').doc('tplA').get()).data())));
  await click(page, '.or-cp-view-tabs .or-tab:has-text("Modèles de tâches")');
  ok('10.4 Onglet « Modèles de tâches » (Kanban) toujours rendu', await page.evaluate(() => /Modèles de tâches/.test(document.querySelector('.or-title').textContent) && document.querySelectorAll('.or-kcol').length === 3));
  ok('10.5 Kanban : tâche sans jour (t10) présente', await page.evaluate(() => !!document.querySelector('.or-kcard[data-id="t10"]')));
  await page.evaluate(() => MX.Pages.OrgResp._setTab('planning'));
  await page.waitForTimeout(200);

  // ── 11. Validation depuis la vue simplifiée ──
  await click(page, '.or-tab--simple');
  const t02Before = await page.evaluate(async () => (await db.collection('org_tasks').doc('t02').get()).data());
  await click(page, '.ors-card[data-id="t02"] .ors-validate');
  ok('11.1 Valider déplace la tâche vers FAIT', await waitFor(page, () => !!document.querySelector('.ors-col[data-col="done"] .ors-card[data-id="t02"]')));
  const t02After = await page.evaluate(async () => (await db.collection('org_tasks').doc('t02').get()).data());
  const changed = Object.keys(Object.assign({}, t02Before, t02After)).filter(k => JSON.stringify(t02Before[k]) !== JSON.stringify(t02After[k])).sort();
  ok('11.2 Seuls done/status/doneBy/doneAt changent (validation existante)', JSON.stringify(changed) === JSON.stringify(['doneAt', 'doneBy', 'done', 'status'].sort()), changed);
  ok('11.3 Affectations et priorité conservées', JSON.stringify(t02After.assignedTo) === JSON.stringify(['Alban', 'Jordan']) && t02After.priority === 'haute' && t02After.dayId === 'lundi');
  ok('11.4 Aucun nouveau document créé', (await page.evaluate(async () => (await db.collection('org_tasks').get()).size)) === before2.org_tasks.length);
  await page.evaluate(() => MX.Pages.OrgResp._setCpView('planning'));
  ok('11.5 Planning reflète la validation (carte t02 validée)', await page.evaluate(() => document.querySelector('.or-tc[data-id="t02"]').classList.contains('or-tc--done')));

  // ── 12. Changement de semaine ──
  await click(page, '.or-tab--simple');
  await click(page, '.ors-nav-btn[aria-label="Semaine suivante"]');
  ok('12.1 Semaine suivante : vue simplifiée conservée', await waitFor(page, w => { const e = document.querySelector('.ors-wrap'); return !!e && e.dataset.week === w; }, nextWk));
  ok('12.2 Tâches de la semaine suivante uniquement', await waitFor(page, () => { const ids = Array.from(document.querySelectorAll('.ors-card')).map(e => e.dataset.id); return ids.includes('n01') && !ids.includes('t01'); }));
  await click(page, '.ors-nav-btn[aria-label="Semaine en cours"]');
  ok('12.3 Retour à la semaine en cours', await waitFor(page, w => { const e = document.querySelector('.ors-wrap'); return !!e && e.dataset.week === w && !!document.querySelector('.ors-card[data-id="t01"]'); }, wk));
  ok('12.4 Desktop : deux colonnes côte à côte, sélecteur mobile masqué', await page.evaluate(() => { const c = Array.from(document.querySelectorAll('.ors-col')).map(e => e.getBoundingClientRect()); return c.length === 2 && c[0].width > 300 && Math.abs(c[0].top - c[1].top) < 2 && c[1].left > c[0].right - 1 && getComputedStyle(document.querySelector('.ors-seg')).display === 'none'; }));
  ok('12.5 Aucune erreur JS (ordinateur)', errors.length === 0, errors);
  await ctx.close();

  // ═══════════════ MOBILE (390 px) ═══════════════
  const mctx = await browser.newContext({ serviceWorkers: 'block', isMobile: true, hasTouch: true });
  const mp = await mctx.newPage();
  const merr = await boot(mp, { width: 390, height: 844 });
  await pinLogin(mp, 'alban', '8888');
  await openOrgResp(mp);
  await seedTasks(mp);
  await mp.waitForTimeout(500);
  await mp.evaluate(() => MX.Pages.OrgResp._setCpView('simple'));
  await mp.waitForTimeout(300);
  ok('13.1 Mobile : sélecteur À FAIRE / FAIT visible', await mp.evaluate(() => getComputedStyle(document.querySelector('.ors-seg')).display !== 'none'));
  ok('13.2 Mobile : une seule colonne visible (À FAIRE)', await mp.evaluate(() => { const v = Array.from(document.querySelectorAll('.ors-col')).filter(e => getComputedStyle(e).display !== 'none'); return v.length === 1 && v[0].dataset.col === 'todo'; }));
  await click(mp, '.ors-seg-btn[data-col="done"]');
  ok('13.3 Mobile : bascule vers FAIT', await mp.evaluate(() => { const v = Array.from(document.querySelectorAll('.ors-col')).filter(e => getComputedStyle(e).display !== 'none'); return v.length === 1 && v[0].dataset.col === 'done' && !!v[0].querySelector('.ors-card[data-id="t03"]'); }));
  ok('13.4 Mobile : aucun débordement horizontal de la vue', await mp.evaluate(() => { const w = document.querySelector('.ors-wrap'); return w.scrollWidth <= w.clientWidth + 1; }));
  ok('13.5 Mobile : cibles tactiles ≥ 44 px', await mp.evaluate(() => Array.from(document.querySelectorAll('.ors-seg-btn, .ors-filter, .ors-back')).every(b => b.getBoundingClientRect().height >= 43.5)));
  ok('13.6 Aucune erreur JS (mobile)', merr.length === 0, merr);
  await mctx.close();

  // ═══════════════ TECHNICIEN ═══════════════
  const tctx = await browser.newContext({ serviceWorkers: 'block' });
  const tp = await tctx.newPage();
  const terr = await boot(tp, { width: 1280, height: 900 });
  await pinLogin(tp, 'bryan', '4444');
  await openOrgResp(tp);
  ok('14.1 Technicien : accès au module refusé, aucune vue simplifiée', await tp.evaluate(() => /Accès réservé aux responsables/.test(document.getElementById('main-content').textContent) && !document.querySelector('.ors-wrap')));
  ok('14.2 Aucune erreur JS (technicien)', terr.length === 0, terr);
  await tctx.close();

  // ═══════════════ SÉCURITÉ : noms et identifiants hostiles ═══════════════
  // Clics RÉELS sur les boutons générés : on observe la valeur reçue par le
  // gestionnaire, les cartes affichées et l'éventuelle exécution de code.
  const sctx = await browser.newContext({ serviceWorkers: 'block' });
  const sp = await sctx.newPage();
  const serr = await boot(sp, { width: 1280, height: 900 });
  await pinLogin(sp, 'alban', '8888');
  await openOrgResp(sp);
  const { wk: swk } = await seedTasks(sp);
  const HOSTILE = [
    ['apostrophe', 'D\'Artagnan'],
    ['guillemets doubles', 'Jean "Jeannot" Petit'],
    ['caractères spéciaux', 'Zoé & <Cie> `${1}` #/%+ é€😀'],
    ['barres obliques inverses', 'A\\nB\\'],
    ['entité HTML littérale', 'Eve&#39;&quot;'],
    ['injection apostrophe', 'x\');window.__pwn=1;//'],
    ['injection guillemet', 'x");window.__pwn=1;//'],
    ['injection barre inverse', 'x\\\');window.__pwn=1;//'],
    ['injection attribut', 'x" onmouseover="window.__pwn=1" y="'],
    ['injection balise', '<img src=x onerror="window.__pwn=1">'],
  ];
  const EVIL_ID = 'v\');window.__pwn=1;(\'';
  await sp.evaluate(async ({ list, wk, evilId }) => {
    const base = { weekKey: wk, dayId: 'samedi', order: 0, priority: 'normale', done: false, status: 'todo', archivedFromActive: false, isDefault: false, type: 'unique', createdBy: 'Alban', description: '' };
    for (let i = 0; i < list.length; i++) {
      await db.collection('users').doc('sec' + i).set({ name: list[i][1], role: 'responsable', color: null });
      await db.collection('org_tasks').doc('s' + i + 'e').set(Object.assign({}, base, { title: 'Explicite ' + i, assignedTo: null, responsable: list[i][1] }));
      await db.collection('org_tasks').doc('s' + i + 'l').set(Object.assign({}, base, { title: 'Ancienne ' + i, assignedTo: [list[i][1]] }));
    }
    await db.collection('org_tasks').doc(evilId).set(Object.assign({}, base, { title: 'Identifiant hostile', assignedTo: null }));
  }, { list: HOSTILE, wk: swk, evilId: EVIL_ID });
  await sp.waitForTimeout(500);
  await sp.evaluate(() => {
    MX.Pages.OrgResp._setCpView('simple');
    // Espion : enregistre l'argument reçu puis appelle la vraie fonction.
    const S = MX.Pages.OrgRespSimple, orig = S.setFilter;
    window.__got = [];
    S.setFilter = function () { window.__got.push(Array.from(arguments)); return orig.apply(this, arguments); };
  });
  await sp.waitForTimeout(300);
  // Clique le bouton dont data-filter vaut exactement `name`.
  const clickFilter = async name => {
    await dismiss(sp);
    await sp.evaluate(() => { window.__got = []; });
    const idx = await sp.evaluate(n => Array.from(document.querySelectorAll('.ors-filter')).findIndex(b => b.dataset.filter === n), name);
    if (idx < 0) return { missing: true };
    const errBefore = serr.length;
    await sp.locator('.ors-filter').nth(idx).click({ force: true });
    await sp.waitForTimeout(100);
    return Object.assign(await sp.evaluate(() => ({
      got: window.__got,
      on: Array.from(document.querySelectorAll('.ors-filter--on')).map(b => b.dataset.filter),
      ids: Array.from(document.querySelectorAll('.ors-card')).map(e => e.dataset.id).sort(),
      pwn: '__pwn' in window,
    })), { errs: serr.slice(errBefore) });
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  ok('15.1 Rendu avec des noms hostiles : aucun code exécuté', await sp.evaluate(() => !('__pwn' in window)));
  const allIds = (await clickFilter('')).ids;
  const cases = [['nom normal', 'Kevin', ['t01', 't03', 't04']]].concat(HOSTILE.map(([l, n], i) => [l, n, ['s' + i + 'e', 's' + i + 'l']]));
  for (let i = 0; i < cases.length; i++) {
    const [label, name, ids] = cases[i];
    const r = await clickFilter(name);
    ok('15.2.' + (i + 1) + ' Filtre (' + label + ') : nom transmis exact, bonnes tâches, rien d\'exécuté',
      !r.missing && same(r.got, [[name]]) && same(r.on, [name]) && same(r.ids, ids) && !r.pwn && !r.errs.length, r);
  }
  const rA = await clickFilter('Alban');
  ok('15.3 Les autres filtres fonctionnent toujours (Alban)', same(rA.got, [['Alban']]) && same(rA.on, ['Alban']) && same(rA.ids, ['t02', 't05', 't09']), rA);
  const rT = await clickFilter('');
  ok('15.4 Retour à « Tous » : toutes les tâches réaffichées', same(rT.on, ['']) && same(rT.ids, allIds) && allIds.includes('s0e') && allIds.includes('t07'), rT);
  // Même littéral sur le bouton « Valider » (identifiant de tâche).
  await dismiss(sp);
  await sp.locator('.ors-card', { hasText: 'Identifiant hostile' }).locator('.ors-validate').click({ force: true });
  ok('15.5 Valider : identifiant hostile transmis exactement, bonne tâche validée', await waitFor(sp, async id => (await db.collection('org_tasks').doc(id).get()).data().done === true, EVIL_ID, 3000));
  ok('15.6 window.__pwn toujours absent', await sp.evaluate(() => !('__pwn' in window)));
  ok('15.7 Aucune erreur JS (sécurité)', serr.length === 0, serr);
  await sctx.close();

  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR', e); process.exit(1); });
