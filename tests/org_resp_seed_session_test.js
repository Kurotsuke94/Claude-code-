// Tests d'INTERFACE — Organisation Responsable, phase 1 (corrections de
// fiabilisation et décisions fonctionnelles) :
//   A. initialisation des semaines : la CONSULTATION n'écrit JAMAIS ;
//      initialisation explicite (« Initialiser la semaine », Lancer, Passer à
//      la semaine suivante), idempotente, sans écraser ni dupliquer ; semaines
//      passées / marquées intactes ; aucun affichage hors du module ;
//   B. changement de compte : la vue choisie, le filtre et les états
//      temporaires de la vue simplifiée ne passent jamais d'un compte à l'autre.
// tests/mock-firebase.js (aucun réseau, aucune donnée réelle).
// Serveur statique attendu sur 127.0.0.1:8811.
//   node tests/org_resp_seed_session_test.js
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

// Clé ISO de la semaine « aujourd'hui + n semaines », calculée dans la page
// (même fuseau que l'application).
const WK_HELPER = `window.__wk = function (n) {
  const d = new Date(); d.setDate(d.getDate() + (n || 0) * 7);
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const ys = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  return t.getUTCFullYear() + '_W' + String(Math.ceil((((t - ys) / 86400000) + 1) / 7)).padStart(2, '0');
};`;

const wait = (page, ms) => page.waitForTimeout(ms);
async function dismiss(page) { await page.evaluate(() => ['ver-modal-overlay', 'notif-onboard'].forEach(id => { const o = document.getElementById(id); if (o) o.remove(); })); }
async function boot(page, viewport) {
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript({ path: MOCK_FB });
  await page.addInitScript({ path: SEED });
  await page.addInitScript({ content: WK_HELPER });
  await page.route('**://*.gstatic.com/**', r => r.abort());
  await page.route('**://*.googleapis.com/**', r => r.abort());
  await page.setViewportSize(viewport);
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await wait(page, 1800);
  await page.evaluate(async () => { await window.__seedGst(); try { localStorage.clear(); } catch (e) {} });
  await wait(page, 300);
  await dismiss(page);
  return errors;
}
async function pinLogin(page, userId, pin) {
  await page.evaluate(id => MX.Auth.selectUser(id), userId);
  await wait(page, 150);
  await page.evaluate(p => { document.getElementById('pin-input').value = p; }, pin);
  await page.evaluate(async () => { await MX.Auth.confirmPin(); });
  await wait(page, 400);
  await dismiss(page);
}
async function logout(page) { await page.evaluate(() => MX.Auth.clearCurrentUser()); await wait(page, 400); await dismiss(page); }
// Ouvre le module et attend qu'il soit RÉELLEMENT affiché (après un
// rechargement, la fin du démarrage peut encore réafficher l'accueil).
async function openOrgResp(page) {
  for (let i = 0; i < 5; i++) {
    await page.evaluate(() => MX.showPage('org-resp')); await wait(page, 600); await dismiss(page);
    if (await page.evaluate(() => !!document.querySelector('#main-content .or-cp-wrap, #main-content .ors-wrap, #main-content .or-page'))) return true;
  }
  throw new Error('module Organisation Responsable non affiché');
}
const curWeek = page => page.evaluate(() => MX.Pages.OrgResp._simpleApi().weekKey);
const view = page => page.evaluate(() => ({
  simple: !!document.querySelector('.ors-wrap'),
  planning: !!document.querySelector('[id^="or-daycol-"]'),
  kanban: !!document.querySelector('.or-tab.or-tab--active[onclick*="_setTab(\'tasks\')"]'),
}));
async function clickNav(page, sel, times) {
  for (let i = 0; i < (times || 1); i++) { await dismiss(page); await page.click(sel, { force: true }); await wait(page, 350); }
}
async function modalAction(page, opener, label) {
  await page.evaluate(fn => MX.Pages.OrgResp[fn](), opener);
  await wait(page, 200);
  const found = await page.evaluate(l => {
    const b = Array.from(document.querySelectorAll('#m-actions button, #modal-bg button')).find(x => x.textContent.trim().startsWith(l));
    if (b) b.click();
    return !!b;
  }, label);
  await wait(page, 700);
  return found;
}
async function snapshot(page) {
  return page.evaluate(async () => {
    const out = {};
    for (const c of ['org_tasks', 'org_config']) {
      const s = await db.collection(c).get();
      out[c] = s.docs.map(d => d.id + '=' + JSON.stringify(d.data(), Object.keys(d.data()).sort())).sort();
    }
    return out;
  });
}
async function weekDocs(page, wk) {
  return page.evaluate(async w => {
    const s = await db.collection('org_tasks').where('weekKey', '==', w).get();
    const cfg = await db.collection('org_config').doc(w).get();
    const docs = s.docs.map(d => Object.assign({ _id: d.id }, d.data()));
    return { n: docs.length, defaults: docs.filter(d => d.isDefault === true).length, ids: docs.map(d => d._id).sort(), docs, cfg: cfg.exists ? cfg.data() : null };
  }, wk);
}
// Le simulateur garde Firestore EN MÉMOIRE : un rechargement l'efface. Pour
// reproduire la Production (données conservées), les collections utiles sont
// copiées avant le rechargement puis réinjectées telles quelles, AVANT toute
// ouverture du module.
const STORE_COLS = ['users', 'users_private', 'org_tasks', 'org_config'];
async function reloadKeepingData(page) {
  const dump = await page.evaluate(async cols => {
    const out = [];
    for (const c of cols) for (const d of (await db.collection(c).get()).docs) out.push([c, d.id, d.data()]);
    return JSON.parse(JSON.stringify(out));
  }, STORE_COLS);
  await page.reload({ waitUntil: 'load' }); await wait(page, 1500);
  await page.evaluate(async rows => {
    for (const c of ['users', 'users_private', 'org_tasks', 'org_config']) for (const d of (await db.collection(c).get()).docs) await db.collection(c).doc(d.id).delete();
    for (const [c, id, data] of rows) await db.collection(c).doc(id).set(data);
  }, dump);
  await wait(page, 300); await dismiss(page);
}
const sameSnap = (a, b) => JSON.stringify(a) === JSON.stringify(b);

(async () => {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errors = await boot(page, { width: 1280, height: 900 });

  // ════════ A. INITIALISATION DES SEMAINES ════════
  // Décision : une consultation n'écrit JAMAIS ; initialisation explicite.
  const K = await page.evaluate(() => ({ m2: __wk(-2), m1: __wk(-1), c: __wk(0), p1: __wk(1), p2: __wk(2), p3: __wk(3), p4: __wk(4), p5: __wk(5), p6: __wk(6), p7: __wk(7), p8: __wk(8) }));
  // Tâche hebdomadaire de la semaine PRÉCÉDENTE (report Kanban historique).
  await page.evaluate(async k => {
    // Configuration des priorités déjà présente, comme en Production (son
    // absence déclenche une création unique, mécanisme antérieur non modifié).
    await db.collection('org_config').doc('priorities').set({ levels: [
      { id: 'haute', label: 'Haute', color: '#EF4444', description: '', order: 0 },
      { id: 'normale', label: 'Normale', color: '#22C55E', description: '', order: 1 },
      { id: 'basse', label: 'Basse', color: '#3B82F6', description: '', order: 2 } ] });
    await db.collection('org_tasks').doc('prevHebdo').set({ title: 'Ronde hebdo', type: 'hebdomadaire', isDefault: false, weekKey: k.m1, dayId: null, order: 7, assignedTo: ['Alban', 'Jordan'], priority: 'haute', done: false, status: 'todo', createdBy: 'Alban' });
  }, K);
  await pinLogin(page, 'sophie', '9999');
  const sStart = await snapshot(page);
  // Ouverture du module + 2 retours immédiats à la semaine en cours.
  await page.evaluate(() => { MX.showPage('org-resp'); MX.Pages.OrgResp._goToCurrentWeek(); MX.Pages.OrgResp._goToCurrentWeek(); });
  await wait(page, 900); await dismiss(page); await openOrgResp(page);
  ok('A.1 Ouverture de la semaine en cours (×3) : AUCUNE écriture', sameSnap(sStart, await snapshot(page)));
  const banner = () => page.evaluate(() => { const b = document.querySelector('#main-content .or-init-banner'); return b ? { week: b.dataset.week, btn: !!b.querySelector('.or-init-btn') } : null; });
  ok('A.2 Bandeau « Semaine non initialisée » avec bouton « Initialiser la semaine »', JSON.stringify(await banner()) === JSON.stringify({ week: K.c, btn: true }), await banner());
  ok('A.3 Plus aucun libellé « Clôturer » / « clôturée » dans le Planning', await page.evaluate(() => !/cl[ôo]tur/i.test(document.getElementById('main-content').innerText) && /Passer à la semaine suivante/.test(document.getElementById('main-content').innerText)));
  // Double déclenchement : clic + appel simultané.
  await page.evaluate(() => { document.querySelector('.or-init-btn').click(); MX.Pages.OrgResp._initWeek(); });
  await wait(page, 900);
  let cw = await weekDocs(page, K.c);
  ok('A.4 « Initialiser la semaine » : 6 tâches par défaut + 1 tâche hebdomadaire reportée', cw.defaults === 6 && cw.n === 7, { n: cw.n, defaults: cw.defaults });
  ok('A.5 Double déclenchement : aucun doublon (identifiants déterministes seed_…)', cw.ids.every(id => id.indexOf('seed_' + K.c + '_') === 0) && new Set(cw.ids).size === cw.n, cw.ids);
  const carried = cw.docs.find(d => d._id === 'seed_' + K.c + '_c_prevHebdo');
  ok('A.6 Report depuis la semaine précédant la cible : affectations et priorité conservées', !!carried && JSON.stringify(carried.assignedTo) === '["Alban","Jordan"]' && carried.priority === 'haute', carried);
  ok('A.7 Marqueur écrit dans la même opération (org_config/{semaine}.seed)', !!(cw.cfg && cw.cfg.seed && cw.cfg.seed.v === 2 && cw.cfg.seed.defaults === 6 && cw.cfg.seed.carried === 1 && cw.cfg.seed.from === K.m1), cw.cfg);
  ok('A.8 Bandeau masqué une fois la semaine initialisée', (await banner()) === null);
  const s0 = await snapshot(page);
  await page.evaluate(() => MX.Pages.OrgResp._initWeek()); await wait(page, 400);
  ok('A.9 Nouvel appel sur une semaine initialisée : rien n\'est réécrit', sameSnap(s0, await snapshot(page)));

  // Consultation de semaines vides, futures et passées.
  await clickNav(page, '.or-cp-nav-btn[title="Semaine suivante"]');
  ok('A.10 Semaine future vide : affichée, bandeau proposé, AUCUNE écriture', (await curWeek(page)) === K.p1 && ((await banner()) || {}).week === K.p1 && sameSnap(s0, await snapshot(page)));
  await page.evaluate(() => MX.Pages.OrgResp._goToCurrentWeek()); await wait(page, 350);
  await page.evaluate(() => MX.Pages.OrgResp._prevWeek()); await wait(page, 350);
  await page.evaluate(() => MX.Pages.OrgResp._prevWeek()); await wait(page, 350);
  ok('A.11 Semaines passées (S-1, S-2) : aucune écriture, aucun bandeau', (await curWeek(page)) === K.m2 && (await banner()) === null && sameSnap(s0, await snapshot(page)));
  await page.evaluate(() => MX.Pages.OrgResp._initWeek()); await wait(page, 400);
  ok('A.12 Semaine passée : « Initialiser » refusé, rien écrit', sameSnap(s0, await snapshot(page)));
  await page.evaluate(() => MX.Pages.OrgResp._goToCurrentWeek()); await wait(page, 350);
  for (let i = 0; i < 3; i++) {
    await clickNav(page, '.or-cp-nav-btn[title="Semaine suivante"]');
    await clickNav(page, '.or-cp-nav-btn[title="Semaine précédente"]');
  }
  await page.evaluate(() => MX.Pages.OrgResp._setCpView('simple')); await wait(page, 300);
  for (let i = 0; i < 3; i++) {
    await clickNav(page, '.ors-nav-btn[aria-label="Semaine suivante"]');
    await clickNav(page, '.ors-nav-btn[aria-label="Semaine précédente"]');
  }
  await clickNav(page, '.ors-nav-btn[aria-label="Semaine suivante"]', 2);
  ok('A.13 Vue simplifiée : bandeau proposé sur une semaine non initialisée', ((await banner()) || {}).week === K.p2);
  await clickNav(page, '.ors-nav-btn[aria-label="Semaine en cours"]');
  await page.evaluate(() => MX.Pages.OrgResp._setTab('tasks')); await wait(page, 300);
  await page.evaluate(() => MX.Pages.OrgResp._nextWeek()); await wait(page, 350);
  ok('A.14 Onglet Modèles de tâches : bandeau proposé aussi', ((await banner()) || {}).week === K.p1);
  await page.evaluate(() => { MX.Pages.OrgResp._setTab('planning'); MX.Pages.OrgResp._setCpView('planning'); MX.Pages.OrgResp._goToCurrentWeek(); }); await wait(page, 350);
  cw = await weekDocs(page, K.c);
  ok('A.15 Aller-retours (Planning, vue simplifiée, Modèles) : aucun doublon, aucune écriture', cw.n === 7 && sameSnap(s0, await snapshot(page)), cw.n);

  await reloadKeepingData(page);
  if (!(await page.evaluate(() => !!(MX.state && MX.state.currentUser)))) await pinLogin(page, 'sophie', '9999');
  await openOrgResp(page);
  ok('A.16 Rechargement : aucune écriture, semaine en cours toujours initialisée (sans bandeau)', sameSnap(s0, await snapshot(page)) && (await banner()) === null);
  ok('A.17 Après rechargement : Planning de la semaine en cours', (await curWeek(page)) === K.c && (await view(page)).planning);

  // Semaines préparées à l'avance, déjà initialisées, marquées closed, anciennes.
  await page.evaluate(async k => {
    const base = { done: false, status: 'todo', isDefault: false, type: 'unique', createdBy: 'Kevin' };
    await db.collection('org_tasks').doc('manP2a').set(Object.assign({}, base, { title: 'Planifiée à l\'avance', weekKey: k.p2, dayId: 'mardi', order: 0, priority: 'haute', assignedTo: ['Kevin', 'Jordan'], comment: 'préparée' }));
    await db.collection('org_tasks').doc('manP2b').set(Object.assign({}, base, { title: 'Contrôle stock EPI', weekKey: k.p2, dayId: 'jeudi', order: 1, priority: 'normale', assignedTo: 'Alban' }));
    await db.collection('org_tasks').doc('seed_' + k.p2 + '_d0').set(Object.assign({}, base, { title: 'Document au même identifiant (ne pas écraser)', weekKey: k.p2, dayId: 'lundi', order: 3, priority: 'basse', assignedTo: ['Bryan'] }));
    await db.collection('org_config').doc(k.p3).set({ seed: { v: 2, by: 'Autre appareil' } });
    await db.collection('org_config').doc(k.p4).set({ closed: true, slotConfig: { lundi: ['matin'] } });
    await db.collection('org_tasks').doc('oldDefaultP7').set({ title: 'Contrôle carnets sécurité', category: 'sécurité', type: 'hebdomadaire', isDefault: true, weekKey: k.p7, done: true, status: 'done', doneBy: 'Alban', order: 0 });
  }, K);
  const s1 = await snapshot(page);
  const p2Before = (await weekDocs(page, K.p2)).docs.map(d => JSON.stringify(d, Object.keys(d).sort())).sort();
  await page.evaluate(() => MX.Pages.OrgResp._nextWeek()); await wait(page, 300);          // S+1 (consultation)
  ok('A.18 « Lancer une nouvelle semaine » (bouton réel) ouvre la semaine annoncée S+2', await modalAction(page, '_doLaunchWeek', 'Lancer') && (await curWeek(page)) === K.p2);
  const w2 = await weekDocs(page, K.p2);
  const p2After = w2.docs.filter(d => ['manP2a', 'manP2b', 'seed_' + K.p2 + '_d0'].indexOf(d._id) !== -1).map(d => JSON.stringify(d, Object.keys(d).sort())).sort();
  ok('A.19 Semaine préparée : tâches manuelles et affectations intactes, document homonyme NON écrasé', JSON.stringify(p2Before) === JSON.stringify(p2After), { avant: p2Before.length, apres: p2After.length });
  const addedP2 = w2.ids.filter(id => ['manP2a', 'manP2b'].indexOf(id) === -1 && id !== 'seed_' + K.p2 + '_d0');
  ok('A.20 Semaine préparée : seules les tâches par défaut manquantes sont ajoutées (titre déjà présent et identifiant occupé ignorés)', addedP2.length === 4 && w2.defaults === 4 && addedP2.every(id => /^seed_.*_d[1-5]$/.test(id)) && w2.docs.filter(d => /stock epi/i.test(d.title)).length === 1, { ids: w2.ids, seed: w2.cfg && w2.cfg.seed });
  ok('A.21 Marqueur : tâches conservées et ignorées tracées', !!(w2.cfg && w2.cfg.seed && w2.cfg.seed.kept === 3 && w2.cfg.seed.skipped === 2 && w2.cfg.seed.defaults === 4), w2.cfg && w2.cfg.seed);
  await modalAction(page, '_doLaunchWeek', 'Lancer');                                       // → S+3 (marqueur présent)
  ok('A.22 Semaine déjà initialisée (marqueur d\'un autre appareil) : aucune réinitialisation, pas de bandeau', (await curWeek(page)) === K.p3 && (await weekDocs(page, K.p3)).n === 0 && (await banner()) === null);
  const passTxt = await page.evaluate(() => { MX.Pages.OrgResp._doCloseWeek(); const t = document.getElementById('modal-bg').innerText; MX.closeModal(); return t; });
  ok('A.23 Fenêtre « Passer à la semaine suivante » : aucune promesse de clôture', /Passer à la semaine suivante/.test(passTxt) && !/clôtur(é|er|ée)/i.test(passTxt.replace(/Aucune clôture n'est enregistrée/, '')), passTxt.slice(0, 200));
  await modalAction(page, '_doCloseWeek', 'Passer');                                        // → S+4 (closed)
  const w4 = await weekDocs(page, K.p4);
  ok('A.24 Semaine marquée closed : jamais initialisée ni modifiée', (await curWeek(page)) === K.p4 && w4.n === 0 && JSON.stringify(w4.cfg) === JSON.stringify({ closed: true, slotConfig: { lundi: ['matin'] } }), w4);
  await modalAction(page, '_doLaunchWeek', 'Lancer');                                       // → S+5
  const w5 = await weekDocs(page, K.p5);
  ok('A.26 Lancer vers une semaine vide : 6 tâches par défaut', w5.defaults === 6 && w5.n === 6 && !!(w5.cfg && w5.cfg.seed), w5.n);
  await page.evaluate(async k => {
    await db.collection('org_tasks').doc('h5').set({ title: 'Hebdo S+5', type: 'hebdomadaire', isDefault: false, weekKey: k.p5, dayId: null, order: 9, assignedTo: ['Kevin'], priority: 'basse', done: false, status: 'todo', createdBy: 'Kevin' });
  }, K);
  await modalAction(page, '_doCloseWeek', 'Passer');                                        // → S+6, report depuis S+5
  let w6 = await weekDocs(page, K.p6);
  ok('A.27 « Passer à la semaine suivante » : initialise la suivante avec le report de la semaine quittée', w6.n === 7 && w6.ids.indexOf('seed_' + K.p6 + '_c_h5') !== -1, w6.ids);
  ok('A.28 Message affiché : « Semaine suivante affichée », jamais « Semaine clôturée »', await page.evaluate(() => !/clôturée/i.test(document.body.innerText)));
  const s2 = await snapshot(page);
  await page.evaluate(() => MX.Pages.OrgResp._prevWeek()); await wait(page, 300);
  await modalAction(page, '_doLaunchWeek', 'Lancer');
  await page.evaluate(() => MX.Pages.OrgResp._prevWeek()); await wait(page, 300);
  await modalAction(page, '_doCloseWeek', 'Passer');
  w6 = await weekDocs(page, K.p6);
  ok('A.29 Relancer / repasser sur la même semaine : aucun doublon, rien réécrit', w6.n === 7 && sameSnap(s2, await snapshot(page)), w6.n);
  await modalAction(page, '_doLaunchWeek', 'Lancer');                                       // → S+7 (ancienne initialisation)
  const w7 = await weekDocs(page, K.p7);
  ok('A.30 Semaine initialisée par l\'ancien code (tâche par défaut, sans marqueur) : intacte, sans bandeau', w7.n === 1 && !w7.cfg && (await banner()) === null && sameSnap(s2, await snapshot(page)));
  await page.evaluate(() => MX.Pages.OrgResp._goToCurrentWeek()); await wait(page, 300);
  await page.evaluate(() => { MX.Pages.OrgResp._prevWeek(); MX.Pages.OrgResp._prevWeek(); }); await wait(page, 400);
  await modalAction(page, '_doLaunchWeek', 'Lancer');
  ok('A.31 Semaine passée : Lancer n\'y ajoute rien', (await curWeek(page)) === K.m1 && (await weekDocs(page, K.m1)).n === 1 && sameSnap(s2, await snapshot(page)));
  const kept = (await snapshot(page)).org_tasks;
  ok('A.32 Toutes les tâches présentes avant les initialisations sont inchangées', s0.org_tasks.every(x => kept.indexOf(x) !== -1) && s1.org_tasks.every(x => kept.indexOf(x) !== -1));

  // Aucun affichage Organisation Responsable hors du module.
  await page.evaluate(() => MX.Pages.OrgResp._goToCurrentWeek()); await wait(page, 300);
  await page.evaluate(() => MX.showPage('orders')); await wait(page, 600); await dismiss(page);
  await page.evaluate(async k => { await db.collection('org_tasks').doc('zz-hors-module').set({ title: 'Écriture pendant Stock', weekKey: k.c, dayId: 'lundi', order: 5, done: false, status: 'todo', isDefault: false, type: 'unique' }); await db.collection('org_config').doc(k.c).set({ slotNames: { lundi_matin: 'x' } }, { merge: true }); }, K);
  await wait(page, 600);
  ok('A.33 Page Stock : une modification de tâche ne réaffiche jamais Organisation Responsable', await page.evaluate(() => MX.state.currentPage === 'orders' && !document.querySelector('#main-content .or-cp-wrap, #main-content .ors-wrap, #main-content .or-page')));
  await page.evaluate(async () => { await db.collection('org_tasks').doc('zz-hors-module').delete(); });
  await openOrgResp(page);

  // ════════ B. CHANGEMENT DE COMPTE ════════
  await page.evaluate(() => MX.Pages.OrgResp._goToCurrentWeek()); await wait(page, 300);
  await page.evaluate(() => MX.Pages.OrgResp._setCpView('simple')); await wait(page, 300);
  await page.evaluate(() => { MX.Pages.OrgRespSimple.setFilter('Alban'); MX.Pages.OrgRespSimple.toggleFields(); MX.Pages.OrgRespSimple.showCol('done'); MX.Pages.OrgRespSimple.setField('description', false); });
  await wait(page, 300);
  const sophieState = await page.evaluate(() => ({ f: (document.querySelector('.ors-filter--on') || {}).dataset, panel: !!document.querySelector('.ors-fields'), col: (document.querySelector('.ors-seg-btn--on') || {}).dataset }));
  ok('B.1 Sophie : filtre Alban, panneau ouvert, colonne FAIT, champ décoché', sophieState.f && sophieState.f.filter === 'Alban' && sophieState.panel && sophieState.col && sophieState.col.col === 'done', sophieState);
  const stored = await page.evaluate(() => Object.keys(localStorage).filter(k => k.indexOf('mx_orgresp_simple_v1_') === 0).map(k => [k, localStorage.getItem(k)]));
  ok('B.2 Stockage : seule la préférence d\'affichage est enregistrée (jamais le filtre), clé propre à Sophie', stored.length === 1 && stored[0][0] === 'mx_orgresp_simple_v1_u_sophie' && !/filter|Alban/.test(stored[0][1]) && /"description":false/.test(stored[0][1]), stored);
  // Navigation dans la même session : la vue choisie est conservée (inchangé).
  await page.evaluate(() => MX.showPage('home')); await wait(page, 300);
  await openOrgResp(page);
  ok('B.3 Même session, autre page puis retour : la vue simplifiée reste ouverte (comportement inchangé)', (await view(page)).simple);

  // Déconnexion → autre compte.
  await logout(page);
  await pinLogin(page, 'alban', '8888');
  await openOrgResp(page);
  ok('B.4 Alban après déconnexion de Sophie : arrive sur le Planning, pas sur la vue simplifiée', (await view(page)).planning && !(await view(page)).simple, await view(page));
  await page.evaluate(() => MX.Pages.OrgResp._setCpView('simple')); await wait(page, 300);
  const albanState = await page.evaluate(() => ({ f: document.querySelector('.ors-filter--on').dataset.filter, panel: !!document.querySelector('.ors-fields'), col: document.querySelector('.ors-seg-btn--on').dataset.col, desc: !!document.querySelector('.ors-card-desc') || null }));
  ok('B.5 Alban : filtre « Tous », panneau fermé, colonne À FAIRE (rien hérité de Sophie)', albanState.f === '' && !albanState.panel && albanState.col === 'todo', albanState);
  await page.evaluate(() => { if (!document.querySelector('.ors-fields')) MX.Pages.OrgRespSimple.toggleFields(); }); await wait(page, 200);
  ok('B.6 Alban : préférences d\'affichage par défaut (la case décochée par Sophie reste cochée)', await page.evaluate(() => document.querySelector('input[data-field="description"]').checked));
  await page.evaluate(() => MX.Pages.OrgResp._setTab('tasks')); await wait(page, 300);

  // Retour de Sophie : vue et filtre remis à zéro, préférence durable conservée.
  await logout(page);
  await pinLogin(page, 'sophie', '9999');
  await openOrgResp(page);
  ok('B.7 Sophie reconnectée : Planning (ni Kanban d\'Alban, ni sa propre vue simplifiée)', (await view(page)).planning && !(await view(page)).simple && !(await view(page)).kanban, await view(page));
  await page.evaluate(() => MX.Pages.OrgResp._setCpView('simple')); await wait(page, 300);
  await page.evaluate(() => { if (!document.querySelector('.ors-fields')) MX.Pages.OrgRespSimple.toggleFields(); }); await wait(page, 200);
  const back = await page.evaluate(() => ({ f: document.querySelector('.ors-filter--on').dataset.filter, desc: document.querySelector('input[data-field="description"]').checked }));
  ok('B.8 Sophie : filtre de session remis à « Tous », préférence d\'affichage durable conservée', back.f === '' && back.desc === false, back);
  const keys = await page.evaluate(() => Object.keys(localStorage).filter(k => k.indexOf('mx_orgresp_simple_v1_') === 0).sort());
  ok('B.9 Préférences durables isolées par utilisateur, aucune supprimée', JSON.stringify(keys) === JSON.stringify(['mx_orgresp_simple_v1_u_sophie']), keys);

  // Changement d'identité SANS passer par la déconnexion (ex. passage
  // Administrateur → profil PIN, qui ne détruit pas l'interface).
  await page.evaluate(() => MX.Pages.OrgRespSimple.setFilter('Alban')); await wait(page, 200);
  ok('B.9b Sophie : filtre Alban actif avant le changement d\'identité', await page.evaluate(() => document.querySelector('.ors-filter--on').dataset.filter === 'Alban'));
  await page.evaluate(() => { MX.state.currentUser = null; MX.state.adminUser = { uid: 'adm-test' }; });
  await openOrgResp(page);
  ok('B.10 Changement de compte sans déconnexion (→ Administrateur) : retour au Planning', (await view(page)).planning && !(await view(page)).simple, await view(page));
  await page.evaluate(() => MX.Pages.OrgResp._setCpView('simple')); await wait(page, 300);
  ok('B.11 … et filtre de session non hérité', await page.evaluate(() => document.querySelector('.ors-filter--on').dataset.filter === ''));
  await page.evaluate(() => MX.Pages.OrgRespSimple.setField('techs', false)); await wait(page, 200);
  const adminKeys = await page.evaluate(() => Object.keys(localStorage).filter(k => k.indexOf('mx_orgresp_simple_v1_') === 0).sort());
  ok('B.12 Préférence Administrateur isolée par compte (clé admin_<uid>)', JSON.stringify(adminKeys) === JSON.stringify(['mx_orgresp_simple_v1_admin_adm-test', 'mx_orgresp_simple_v1_u_sophie']), adminKeys);

  // Rechargement complet : retour au Planning, état mémoire perdu.
  await reloadKeepingData(page);
  if (!(await page.evaluate(() => !!(MX.state && MX.state.currentUser)))) await pinLogin(page, 'sophie', '9999');
  await openOrgResp(page);
  ok('B.13 Rechargement : Planning affiché par défaut', (await view(page)).planning && !(await view(page)).simple, await page.evaluate(() => ({ user: MX.state.currentUser && MX.state.currentUser.name, page: (document.querySelector('.page.active, [data-page].active') || {}).id, txt: (document.getElementById('main-content') || {}).innerText.slice(0, 160) })));

  // ════════ C. MOBILE (390 px) ════════
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { MX.Pages.OrgResp._setCpView('simple'); MX.Pages.OrgRespSimple.showCol('done'); }); await wait(page, 300);
  await logout(page);
  await pinLogin(page, 'alban', '8888');
  await openOrgResp(page);
  await page.evaluate(() => MX.Pages.OrgResp._setCpView('simple')); await wait(page, 300);
  const mob = await page.evaluate(() => {
    const on = Array.from(document.querySelectorAll('.ors-col')).filter(c => getComputedStyle(c).display !== 'none').map(c => c.dataset.col);
    return { on, w: document.documentElement.scrollWidth };
  });
  ok('C.1 Mobile : après changement de compte, colonne À FAIRE seule visible, pas de débordement', JSON.stringify(mob.on) === '["todo"]' && mob.w <= 390, mob);

  const real = errors.filter(e => !/INTERNAL ASSERTION FAILED/.test(e));
  ok('Z.1 Aucune erreur JavaScript de la page', real.length === 0, real.slice(0, 3));

  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR', e); process.exit(1); });
