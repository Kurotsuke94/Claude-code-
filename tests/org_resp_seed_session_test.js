// Tests d'INTERFACE — Organisation Responsable, phase 1 (corrections de
// fiabilisation et décisions fonctionnelles) :
//   A. initialisation des semaines : la CONSULTATION n'écrit JAMAIS ;
//      initialisation explicite (« Initialiser la semaine », Lancer, Passer à
//      la semaine suivante), idempotente, sans écraser ni dupliquer ; semaines
//      passées / marquées intactes ; aucun affichage hors du module ;
//   D. report hebdomadaire : semaines sautées, identifiants de longueur
//      constante, aucun succès annoncé en cas d'échec ;
//   E. suppressions jamais annulées (semaines dupliquées, vidées), homonymes
//      distingués par leur identité, limite de recherche explicite, aucun
//      doublon après « Dupliquer la semaine » ;
//   F. doute = question : aucune réponse précochée (suppression faite avec une
//      ancienne version, copie sans identité), contrôles par défaut arrêtés
//      durablement et rétablis ;
//   G. « Dupliquer » : contrôles en double jamais fusionnés, occurrences de
//      tâches récurrentes ni copiées ni effacées, nombre annoncé exact ;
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
const DEF = ['Contrôle carnets sécurité|sécurité', 'Vérification registre piscine|réglementaire', 'Contrôle stock EPI|stock', 'Contrôle affichages réglementaires|réglementaire', 'Vérification contrats prestataires|administratif', 'Contrôle chambres PMR|hébergement'];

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
// Fenêtre « Tâches hebdomadaires à confirmer » (identité ou suppression incertaine).
const carryDlg = page => page.evaluate(() => {
  const d = document.getElementById('or-carry-dlg');
  if (!d || !document.getElementById('modal-bg').classList.contains('show')) return null;
  return { title: document.getElementById('m-title').textContent, limit: (document.getElementById('or-carry-limit') || {}).innerText || null, txt: d.innerText,
    items: Array.from(d.querySelectorAll('.or-carry-item')).map(i => ({ root: i.dataset.key, on: !!i.querySelector('.or-ask-in:checked'), label: i.innerText.trim() })) };
});
const clickModal = async (page, label) => {
  const found = await page.evaluate(l => { const b = Array.from(document.querySelectorAll('#m-actions button')).find(x => x.textContent.trim() === l); if (b) b.click(); return !!b; }, label);
  await wait(page, 700);
  return found;
};
// Répond à chaque question : oui sauf pour les identités listées dans no.
const answer = (page, no) => page.evaluate(no => document.querySelectorAll('#or-carry-dlg .or-carry-item').forEach(i => { i.querySelector('.or-ask-in[value="' + (no === '*' || (no || []).includes(i.dataset.key) ? 0 : 1) + '"]').checked = true; }), no);
// Tout ajouter (le journal de synchronisation repart de zéro : seule compte
// l'écriture qui suit).
async function acceptCarry(page) {
  if (!(await carryDlg(page))) return false;
  await answer(page);
  await page.evaluate(() => { if (window.__sync) window.__sync = []; });
  return clickModal(page, 'Initialiser');
}
async function modalAction(page, opener, label, keepDlg) {
  await page.evaluate(fn => MX.Pages.OrgResp[fn](), opener);
  await wait(page, 200);
  const found = await page.evaluate(l => {
    const b = Array.from(document.querySelectorAll('#m-actions button, #modal-bg button')).find(x => x.textContent.trim().startsWith(l));
    if (b) b.click();
    return !!b;
  }, label);
  await wait(page, 700);
  if (!keepDlg) await acceptCarry(page);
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
    for (const [i, d] of k.DEF.entries()) await db.collection('org_tasks').doc('prevDef' + i).set({ title: d.split('|')[0], category: d.split('|')[1], description: '', type: 'hebdomadaire', isDefault: true, weekKey: k.m1, dayId: null, order: i, done: false, status: 'todo' });
    await db.collection('org_tasks').doc('prevHebdo').set({ title: 'Ronde hebdo', type: 'hebdomadaire', isDefault: false, weekKey: k.m1, dayId: null, order: 7, assignedTo: ['Alban', 'Jordan'], priority: 'haute', done: false, status: 'todo', createdBy: 'Alban' });
  }, Object.assign({ DEF }, K));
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
  // S+1 n'a été que consultée : la tâche hebdomadaire vient de S, sans rupture.
  const carriedP2 = 'seed_' + K.p2 + '_c_prevHebdo';
  ok('A.20b Semaine intermédiaire non initialisée : report depuis la dernière semaine initialisée', w2.ids.indexOf(carriedP2) !== -1 && w2.cfg.seed.carried === 1 && w2.cfg.seed.from === K.c, w2.cfg && w2.cfg.seed);
  const addedP2 = w2.ids.filter(id => id !== carriedP2).filter(id => ['manP2a', 'manP2b'].indexOf(id) === -1 && id !== 'seed_' + K.p2 + '_d0');
  // Identité, jamais le titre : la ponctuelle « Contrôle stock EPI » du jeudi ne
  // remplace pas la tâche par défaut du même nom.
  ok('A.20 Semaine préparée : tâches par défaut ajoutées (identifiant occupé ignoré), une ponctuelle homonyme ne les bloque pas', addedP2.length === 5 && w2.defaults === 5 && addedP2.every(id => /^seed_.*_d[1-5]$/.test(id)) && w2.docs.filter(d => /stock epi/i.test(d.title)).length === 2, { ids: w2.ids, seed: w2.cfg && w2.cfg.seed });
  ok('A.21 Marqueur : tâches conservées et ignorées tracées', !!(w2.cfg && w2.cfg.seed && w2.cfg.seed.kept === 3 && w2.cfg.seed.skipped === 1 && w2.cfg.seed.defaults === 5), w2.cfg && w2.cfg.seed);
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
  ok('A.31 Semaine passée : Lancer n\'y ajoute rien', (await curWeek(page)) === K.m1 && (await weekDocs(page, K.m1)).n === 7 && sameSnap(s2, await snapshot(page)));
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

  // ════════ D. REPORT HEBDOMADAIRE ET ÉCHECS ════════
  const newPage = async () => {
    const p = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    const errs = await boot(p, { width: 1280, height: 900 });
    await p.evaluate(async ({ wk, DEF }) => {
      for (const [i, d] of DEF.entries()) await db.collection('org_tasks').doc('D' + i).set({ title: d.split('|')[0], category: d.split('|')[1], description: '', type: 'hebdomadaire', isDefault: true, weekKey: wk, dayId: null, order: i, done: false, status: 'todo' });
      const hebdo = { type: 'hebdomadaire', isDefault: false, dayId: null, done: true, status: 'done', doneBy: 'Alban', createdBy: 'Alban' };
      await db.collection('org_tasks').doc('H').set(Object.assign({}, hebdo, { title: 'Ronde hebdo', weekKey: wk, order: 1, assignedTo: ['Alban', 'Jordan'], priority: 'haute' }));
      // Messages et état de synchronisation réellement émis.
      window.__toasts = []; window.__sync = [];
      const toast = MX.toast; MX.toast = function (m, e) { window.__toasts.push([String(m), !!e]); return toast.apply(this, arguments); };
      ['syncStart', 'syncEnd', 'syncFail'].forEach(k => { const o = MX[k]; MX[k] = function () { window.__sync.push(k); return o.apply(this, arguments); }; });
    }, { wk: K.m1, DEF });
    await pinLogin(p, 'sophie', '9999');
    await openOrgResp(p);
    return { p, errs };
  };
  const weekly = (w, title) => w.docs.filter(d => d.isDefault === false && d.type === 'hebdomadaire' && (!title || d.title === title));
  const go = async (p, wk) => { for (let i = 0; i < 80 && (await curWeek(p)) !== wk; i++) { await p.evaluate(t => MX.Pages.OrgResp[MX.Pages.OrgResp._simpleApi().weekKey < t ? '_nextWeek' : '_prevWeek'](), wk); await wait(p, 60); } await wait(p, 250); };
  const resetLog = p => p.evaluate(() => { window.__toasts = []; window.__sync = []; });
  const log = p => p.evaluate(() => ({ t: window.__toasts, s: window.__sync }));

  const chain = async () => {
    const { p, errs } = await newPage();
    const src = await snapshot(p);
    // Semaine en cours NON initialisée, puis Lancer.
    await modalAction(p, '_doLaunchWeek', 'Lancer');
    let w1 = await weekDocs(p, K.p1);
    ok('D.1 Lancer depuis une semaine non initialisée : tâche hebdomadaire reportée, affectations et priorité conservées', w1.defaults === 6 && w1.n === 7 && weekly(w1).length === 1 && JSON.stringify(weekly(w1)[0].assignedTo) === '["Alban","Jordan"]' && weekly(w1)[0].priority === 'haute' && weekly(w1)[0].done === false && w1.cfg.seed.from === K.m1, w1.cfg && w1.cfg.seed);
    ok('D.2 La semaine sautée n\'est pas initialisée à l\'insu du responsable', (await weekDocs(p, K.c)).n === 0);
    const p1Snap = JSON.stringify(w1);
    await go(p, K.c);
    await p.evaluate(() => MX.Pages.OrgResp._initWeek()); await wait(p, 500);
    const wc = await weekDocs(p, K.c); w1 = await weekDocs(p, K.p1);
    ok('D.3 Semaine sautée initialisée ensuite : reportée une seule fois, semaine suivante inchangée', wc.n === 7 && weekly(wc).length === 1 && JSON.stringify(w1) === p1Snap, { n: wc.n });
    // Trois semaines consécutives sautées (S+2 à S+4).
    await go(p, K.p4);
    await modalAction(p, '_doCloseWeek', 'Passer');
    let w5b = await weekDocs(p, K.p5);
    ok('D.4 Plusieurs semaines consécutives sautées : la chaîne reprend depuis S+1', weekly(w5b, 'Ronde hebdo').length === 1 && w5b.n === 7 && w5b.cfg.seed.from === K.p1, w5b.cfg && w5b.cfg.seed);
    // Semaine sautée S+6 : tâches propres + même titre qu'en S+5.
    await p.evaluate(async k => {
      const h = { type: 'hebdomadaire', isDefault: false, dayId: null, done: false, status: 'todo', order: 2, createdBy: 'Kevin', priority: 'basse' };
      await db.collection('org_tasks').doc('loc').set(Object.assign({}, h, { title: 'Hebdo locale', weekKey: k.p6, assignedTo: null }));
      await db.collection('org_tasks').doc('newer').set(Object.assign({}, h, { title: 'Ronde hebdo', weekKey: k.p6, assignedTo: ['Kevin'] }));
    }, K);
    await go(p, K.p6);
    await modalAction(p, '_doLaunchWeek', 'Lancer');
    const w7b = await weekDocs(p, K.p7);
    ok('D.5 Semaine sautée avec ses propres tâches : reportées une fois ; deux tâches DISTINCTES de même titre sont toutes deux conservées', w7b.n === 9 && weekly(w7b, 'Hebdo locale').length === 1 && JSON.stringify(weekly(w7b, 'Ronde hebdo').map(t => String(t.assignedTo)).sort()) === '["Alban,Jordan","Kevin"]', w7b.ids);
    // Suppression volontaire dans une semaine initialisée : respectée.
    await p.evaluate(async ids => { for (const id of ids) await db.collection('org_tasks').doc(id).delete(); }, weekly(w7b, 'Ronde hebdo').map(t => t._id));
    await modalAction(p, '_doLaunchWeek', 'Lancer');
    const w8b = await weekDocs(p, K.p8);
    ok('D.6 Tâche supprimée d\'une semaine initialisée : ne réapparaît pas', weekly(w8b, 'Ronde hebdo').length === 0 && weekly(w8b, 'Hebdo locale').length === 1, w8b.ids);
    const end = (await snapshot(p)).org_tasks;
    ok('D.7 Tâche historique d\'origine strictement inchangée', src.org_tasks.every(x => end.indexOf(x) !== -1));
    ok('D.8 Aucune erreur JavaScript (report)', errs.length === 0, errs);
  };

  const longRun = async () => {
    const { p, errs } = await newPage();
    const r = await p.evaluate(async () => {
      await MX.Pages.OrgResp._initWeek();
      const out = [];
      for (let i = 0; i < 60; i++) {
        await MX.Pages.OrgResp._nextWeek({ initialize: true });
        const wk = MX.Pages.OrgResp._simpleApi().weekKey;
        let docs = [];
        for (let j = 0; j < 100; j++) {
          docs = (await db.collection('org_tasks').where('weekKey', '==', wk).get()).docs;
          if (docs.length) break;
          await new Promise(res => setTimeout(res, 20));
        }
        const c = docs.filter(d => d.data().isDefault === false);
        out.push({ wk, n: docs.length, c: c.map(d => d.id), root: c.map(d => d.data().seedRoot) });
      }
      return out;
    });
    ok('D.9 60 semaines consécutives : 7 tâches chacune, la tâche hebdomadaire toujours reportée une fois', r.length === 60 && new Set(r.map(x => x.wk)).size === 60 && r.every(x => x.n === 7 && x.c.length === 1), r.find(x => x.n !== 7 || x.c.length !== 1));
    ok('D.10 Identifiants déterministes et de longueur constante sur 60 reports', r.every(x => x.c[0] === 'seed_' + x.wk + '_c_H' && x.root[0] === 'H'), { premier: r[0].c, dernier: r[59].c });
    // Ancien identifiant imbriqué, sans champ seedRoot : ramené à sa racine.
    const last = r[59].wk;
    const nested = await p.evaluate(async ({ last, id }) => {
      const d = (await db.collection('org_tasks').doc(id).get()).data(); delete d.seedRoot; d.title = 'Ancienne imbriquée';
      await db.collection('org_tasks').doc('seed_2027_W02_c_seed_2027_W01_c_ORIG').set(d);
      await MX.Pages.OrgResp._nextWeek({ initialize: true });
      await new Promise(res => setTimeout(res, 500));
      const wk = MX.Pages.OrgResp._simpleApi().weekKey;
      return { wk, ok: wk !== last && (await db.collection('org_tasks').doc('seed_' + wk + '_c_ORIG').get()).exists };
    }, { last, id: r[59].c[0] });
    ok('D.11 Ancien identifiant imbriqué : ramené à la tâche d\'origine', nested.ok, nested);
    ok('D.12 Aucune erreur JavaScript (60 semaines)', errs.length === 0, errs);
  };

  const failures3 = async () => {
    const { p, errs } = await newPage();
    const before = await snapshot(p);
    const noSuccess = l => l.t.length === 1 && l.t[0][1] === true && !/✓/.test(l.t[0][0]) && l.s.indexOf('syncFail') !== -1 && l.s.indexOf('syncEnd') === -1;
    // Écriture refusée (réseau coupé pendant la transaction).
    await p.evaluate(() => { window.__tx = db.runTransaction; db.runTransaction = () => Promise.reject(new Error('client is offline')); });
    await resetLog(p); await modalAction(p, '_doLaunchWeek', 'Lancer');
    let l = await log(p);
    ok('D.13 Lancer, écriture en échec : message d\'erreur, aucun succès annoncé', noSuccess(l) && /NON initialisée/.test(l.t[0][0]), l);
    ok('D.14 … rien d\'écrit (ni tâche, ni marqueur), bandeau toujours proposé', sameSnap(before, await snapshot(p)) && (await p.evaluate(() => !!document.querySelector('.or-init-btn'))));
    await resetLog(p); await modalAction(p, '_doCloseWeek', 'Passer');
    l = await log(p);
    ok('D.15 Passer, écriture en échec : message d\'erreur, aucun succès annoncé', noSuccess(l) && sameSnap(before, await snapshot(p)), l);
    await p.evaluate(() => { db.runTransaction = window.__tx; });
    // Lecture du report en échec : rien ne doit être marqué comme initialisé.
    await p.evaluate(prev => {
      const col = db.collection; window.__col = col;
      db.collection = function (n) {
        const c = col.apply(this, arguments);
        if (n !== 'org_tasks') return c;
        const where = c.where;
        c.where = function (f, o, v) { const q = where.apply(this, arguments); if (f === 'weekKey' && v === prev) q.get = () => Promise.reject(new Error('réseau indisponible')); return q; };
        return c;
      };
    }, K.m1);
    await resetLog(p); await modalAction(p, '_doLaunchWeek', 'Lancer');
    l = await log(p);
    ok('D.16 Lecture du report en échec : erreur annoncée, rien d\'écrit', noSuccess(l) && sameSnap(before, await snapshot(p)), l);
    await resetLog(p); await p.evaluate(() => MX.Pages.OrgResp._initWeek()); await wait(p, 400);
    l = await log(p);
    ok('D.17 Même échec depuis « Initialiser la semaine » : erreur annoncée, rien d\'écrit', noSuccess(l) && sameSnap(before, await snapshot(p)), l);
    // Réseau rétabli : reprise par le bandeau.
    await p.evaluate(() => { db.collection = window.__col; });
    const wk = await curWeek(p);
    await resetLog(p); await p.evaluate(() => document.querySelector('.or-init-btn').click()); await wait(p, 600); await acceptCarry(p);
    l = await log(p); const w = await weekDocs(p, wk);
    ok('D.18 Réseau rétabli : la reprise crée toutes les tâches, report compris', w.n === 7 && weekly(w, 'Ronde hebdo').length === 1 && l.t.length === 1 && /initialisée ✓/.test(l.t[0][0]), l);
    // Écriture lente : aucun succès avant la fin.
    await p.evaluate(() => { const o = db.runTransaction; db.runTransaction = function () { const a = arguments; return new Promise(r => setTimeout(r, 1500)).then(() => o.apply(db, a)); }; });
    await resetLog(p); await modalAction(p, '_doLaunchWeek', 'Lancer');
    const during = await log(p); await wait(p, 1500); const after = await log(p);
    ok('D.19 Écriture lente : le succès n\'est annoncé qu\'une fois terminée', during.t.length === 0 && after.t.length === 1 && /ouverte ✓/.test(after.t[0][0]) && after.t[0][1] === false, { during, after });
    ok('D.20 Aucune erreur JavaScript (échecs réseau)', errs.length === 0, errs);
  };
  await Promise.all([chain(), longRun(), failures3()]);

  // ════════ E. SUPPRESSIONS, HOMONYMES, LIMITE, DUPLICATION ════════
  // Chaque scénario : base vierge, tâches posées par setup(wk), vrais boutons.
  const N = await page.evaluate(() => { const o = {}; for (let i = -40; i <= 5; i++) o[i] = __wk(i); return o; });
  const hebdo = (title, wk, x) => Object.assign({ title, description: '', category: 'autre', type: 'hebdomadaire', isDefault: false, dayId: null, weekKey: wk, order: 8, assignedTo: ['Alban'], priority: 'haute', done: false, status: 'todo', createdBy: 'Alban' }, x);
  const defauts = (wk, x) => DEF.reduce((o, d, i) => { o['def' + i + wk] = hebdo(d.split('|')[0], wk, Object.assign({ category: d.split('|')[1], isDefault: true, assignedTo: null, order: i }, x)); return o; }, {});
  const allErrs = [];
  const scene = async (tasks, cfgs) => {
    const p = await (await browser.newContext({ serviceWorkers: 'block' })).newPage();
    allErrs.push(await boot(p, { width: 1280, height: 900 }));
    await p.evaluate(async ({ tasks, cfgs }) => {
      for (const id in tasks) await db.collection('org_tasks').doc(id).set(tasks[id]);
      for (const id in cfgs) await db.collection('org_config').doc(id).set(cfgs[id]);
      window.__toasts = []; const toast = MX.toast; MX.toast = function (m, e) { window.__toasts.push([String(m), !!e]); return toast.apply(this, arguments); };
    }, { tasks, cfgs: cfgs || {} });
    await pinLogin(p, 'sophie', '9999');
    await openOrgResp(p);
    return p;
  };
  const suppr = async (p, id) => { await p.evaluate(i => MX.Pages.OrgResp.openDelete(i), id); await clickModal(p, 'Supprimer'); };
  const dupl = async (p, opts) => { await p.evaluate(o => { MX.Pages.OrgResp.openDuplicateWeek(); Object.keys(o || {}).forEach(k => { document.getElementById(k).checked = o[k]; }); }, opts); await clickModal(p, 'Dupliquer'); };
  const init = async p => { await p.evaluate(() => { MX.Pages.OrgResp._initWeek(); }); await wait(p, 700); };
  const launch = p => modalAction(p, '_doLaunchWeek', 'Lancer', true);
  const toasts = p => p.evaluate(() => window.__toasts.splice(0));
  const named = (w, t) => w.docs.filter(d => d.title === t);
  const uniq = w => DEF.every(d => named(w, d.split('|')[0]).length === 1);
  const titles = w => w.docs.map(d => d.title + '@' + (d.assignedTo || '')).sort();

  const e1 = async () => { // Semaine DUPLIQUÉE puis suppression dans la copie
    const p = await scene(Object.assign({ H: hebdo('Ronde', N[0]), G: hebdo('Graissage', N[0]) }, defauts(N[0])));
    await dupl(p);
    let w = await weekDocs(p, N[1]);
    ok('E.1 « Dupliquer la semaine » : les copies conservent l\'identité d\'origine', w.n === 8 && named(w, 'Ronde')[0].seedRoot === 'H' && w.docs.filter(d => Number.isInteger(d.defaultKey)).length === 6, titles(w));
    await go(p, N[1]);
    await suppr(p, named(w, 'Ronde')[0]._id);
    await suppr(p, named(w, 'Contrôle stock EPI')[0]._id);
    w = await weekDocs(p, N[1]);
    ok('E.2 Suppression tracée dans la semaine (même lot), autres tâches intactes', w.n === 6 && !!w.cfg.removed['c:H'] && !!w.cfg.removed['d:2'], w.cfg);
    await launch(p);
    const dlg = await carryDlg(p); await answer(p); await clickModal(p, 'Initialiser');
    const w2 = await weekDocs(p, N[2]);
    ok('E.3 Semaine dupliquée, tâche supprimée dans la copie, Lancer : ni reportée, ni proposée ; seul le contrôle supprimé est demandé', !!dlg && dlg.items.length === 1 && dlg.items[0].root === 'd:2' && /Supprimé en S/.test(dlg.items[0].label) && named(w2, 'Ronde').length === 0 && named(w2, 'Graissage').length === 1, { dlg, t: titles(w2) });
    ok('E.4 Après duplication, le report suivant ne crée AUCUN doublon (6 tâches par défaut + 1)', w2.n === 7 && uniq(w2), titles(w2));
    await go(p, N[1]); await init(p);
    w = await weekDocs(p, N[1]);
    ok('E.5 « Initialiser » la semaine dupliquée : ni doublon, ni retour des tâches supprimées', w.n === 6 && !!w.cfg.seed && named(w, 'Ronde').length === 0 && named(w, 'Contrôle stock EPI').length === 0, titles(w));
  };
  const e2 = async () => { // Semaine entièrement VIDÉE avec cette version
    const p = await scene(Object.assign({ H: hebdo('Ronde', N[-1]), D1: hebdo(DEF[0].split('|')[0], N[-1], { isDefault: true }), H0: hebdo('Ronde', N[0], { seedRoot: 'H' }) }, defauts(N[0])));
    for (const d of (await weekDocs(p, N[0])).docs) await suppr(p, d._id);
    ok('E.6 Semaine vidée tâche par tâche : 7 traces', (await weekDocs(p, N[0])).n === 0 && Object.keys((await weekDocs(p, N[0])).cfg.removed).length === 7);
    await launch(p);
    const dlg = await carryDlg(p); await answer(p, '*'); await clickModal(p, 'Initialiser');
    const w = await weekDocs(p, N[1]);
    ok('E.7 Semaine entièrement vidée puis Lancer : les 6 contrôles sont demandés, la tâche hebdomadaire supprimée ne l\'est pas ; refus : rien ne revient', !!dlg && dlg.items.every(i => /^d:/.test(i.root)) && dlg.items.length === 6 && w.n === 0 && !!w.cfg.seed, { dlg, t: titles(w) });
    await go(p, N[0]); await init(p);
    ok('E.8 « Initialiser » la semaine vidée : elle reste vide', (await weekDocs(p, N[0])).n === 0, titles(await weekDocs(p, N[0])));
  };
  const e3 = async () => { // Semaine vidée par une ANCIENNE version : aucune trace
    const xss = '<img src=x onerror="window.__pwn=1">';
    const p = await scene(Object.assign({ H: hebdo('Ronde', N[-2]), G: hebdo(xss, N[-2], { description: '"\'><b>x' }) }, defauts(N[-2])));
    const before = await snapshot(p);
    await init(p);
    const dlg = await carryDlg(p);
    ok('E.9 Ancienne semaine vidée ou jamais ouverte : rien n\'est reporté sans choix du responsable', !!dlg && dlg.items.length === 2 && dlg.items.every(i => !i.on && /ne peut pas le savoir/.test(i.label)) && dlg.limit === null && sameSnap(before, await snapshot(p)), dlg);
    ok('E.10 Titres et descriptions affichés sans exécution (échappés)', await p.evaluate(() => !window.__pwn && !document.querySelector('#or-carry-dlg img, #or-carry-dlg b')));
    await toasts(p); await clickModal(p, 'Annuler');
    let t = await toasts(p);
    ok('E.11 Annuler : rien d\'écrit, « Semaine NON initialisée », bandeau toujours proposé', sameSnap(before, await snapshot(p)) && t.length === 1 && t[0][1] && /NON initialisée/.test(t[0][0]) && await p.evaluate(() => !!document.querySelector('.or-init-btn')), t);
    await init(p);
    await toasts(p); await clickModal(p, 'Initialiser');
    t = await toasts(p);
    ok('E.11b Valider sans répondre : refusé, rien d\'écrit, fenêtre toujours ouverte', !!(await carryDlg(p)) && sameSnap(before, await snapshot(p)) && t.length === 1 && t[0][1] && /Choix manquant pour 2 tâches/.test(t[0][0]), t);
    await p.evaluate(() => { document.querySelector('.or-carry-item[data-key="c:G"] .or-ask-in[value="1"]').checked = true; });
    await clickModal(p, 'Initialiser');
    ok('E.11c Réponse partielle : refusée aussi', !!(await carryDlg(p)) && sameSnap(before, await snapshot(p)));
    await answer(p, ['c:H']);
    await clickModal(p, 'Initialiser');
    const w = await weekDocs(p, N[0]);
    ok('E.12 « Ne pas ajouter » : non reportée ; « Ajouter » : reportée', w.n === 7 && named(w, 'Ronde').length === 0 && named(w, xss).length === 1, titles(w));
    await launch(p);
    ok('E.13 La tâche écartée ne revient pas la semaine suivante', (await carryDlg(p)) === null && named(await weekDocs(p, N[1]), 'Ronde').length === 0);
  };
  const e4 = async () => { // HOMONYMES
    const p = await scene(Object.assign({
      A: hebdo('Ronde', N[0], { description: 'Bât A' }), B: hebdo('Ronde', N[0], { description: 'Bât B', assignedTo: ['Kevin'] }),
      P: hebdo('Ronde', N[1], { type: 'unique', dayId: 'mardi', assignedTo: ['Bryan'] }), Q: hebdo('Contrôle stock EPI', N[1], { type: 'unique', dayId: 'jeudi', category: 'stock' }) }, defauts(N[0])));
    const ponct = JSON.stringify(named(await weekDocs(p, N[1]), 'Ronde'));
    await launch(p);
    const w = await weekDocs(p, N[1]);
    ok('E.14 Ponctuelle homonyme déjà planifiée : les deux tâches hebdomadaires sont reportées', JSON.stringify(named(w, 'Ronde').map(d => d.type + d.description).sort()) === '["hebdomadaireBât A","hebdomadaireBât B","unique"]', titles(w));
    ok('E.15 Ponctuelle homonyme d\'une tâche par défaut : la tâche par défaut est créée quand même', w.defaults === 6 && named(w, 'Contrôle stock EPI').length === 2);
    ok('E.16 La tâche ponctuelle n\'est pas modifiée', JSON.stringify(w.docs.filter(d => d._id === 'P')) === ponct);
    await launch(p);
    const w2 = await weekDocs(p, N[2]);
    ok('E.17 Semaine d\'après : la chaîne hebdomadaire continue, la ponctuelle n\'est pas reportée', w2.n === 8 && named(w2, 'Ronde').length === 2 && named(w2, 'Ronde').every(d => d.type === 'hebdomadaire'), titles(w2));
    await go(p, N[2]); await suppr(p, 'seed_' + N[2] + '_c_A');
    await launch(p);
    ok('E.18 Supprimer une homonyme ne supprime pas l\'autre', JSON.stringify(named(await weekDocs(p, N[3]), 'Ronde').map(d => d.description)) === '["Bât B"]');
    const u = await p.evaluate(async wk => { MX.Pages.OrgResp._prevWeek(); return wk; }, N[2]); await wait(p, 300);
    await p.evaluate(async wk => { await db.collection('org_tasks').doc('U').set({ title: 'Ponctuelle', type: 'unique', isDefault: false, weekKey: wk, dayId: 'lundi', done: false, status: 'todo', order: 1 }); }, u); await wait(p, 200);
    const rm = JSON.stringify((await weekDocs(p, N[2])).cfg.removed); await suppr(p, 'U');
    ok('E.19 Suppression d\'une ponctuelle : aucune trace (jamais reportée)', JSON.stringify((await weekDocs(p, N[2])).cfg.removed) === rm && named(await weekDocs(p, N[2]), 'Ponctuelle').length === 0);
  };
  const e5 = async () => { // Homonymes distinctes dans deux semaines ; même racine deux fois
    const p = await scene(Object.assign({ A: hebdo('Ronde', N[-2], { description: 'Bât A' }), B: hebdo('Ronde', N[-1], { description: 'Bât B' }), X: hebdo('Tâche X', N[-1]), ['seed_2026_W40_c_X']: hebdo('Tâche Y', N[-1]) }, defauts(N[-2]), defauts(N[-1], { isDefault: false, defaultKey: undefined })));
    await p.evaluate(async wk => { for (let i = 0; i < 6; i++) { const r = db.collection('org_tasks').doc('def' + i + wk), d = (await r.get()).data(); await r.set(Object.assign({}, d, { defaultKey: i })); } }, N[-1]);
    await init(p);
    const dlg = await carryDlg(p);
    ok('E.20 Homonymes distinctes sur deux semaines : la plus ancienne est proposée, jamais ignorée en silence', !!dlg && dlg.items.length === 1 && dlg.items[0].root === 'c:A' && /Bât A/.test(dlg.items[0].label) && /3 tâches de la semaine précédente/.test(dlg.txt), dlg);
    await answer(p); await clickModal(p, 'Initialiser');
    const w = await weekDocs(p, N[0]);
    ok('E.21 … les deux homonymes sont reportées', JSON.stringify(named(w, 'Ronde').map(d => d.description).sort()) === '["Bât A","Bât B"]', titles(w));
    ok('E.22 Deux tâches de même racine dans une semaine : aucune n\'écrase l\'autre', named(w, 'Tâche X').length === 1 && named(w, 'Tâche Y').length === 1, w.ids);
  };
  const e6 = async () => { // Semaine dupliquée par une ANCIENNE version (copies sans marqueur)
    const copies = defauts(N[-1], { isDefault: false });
    const p = await scene(Object.assign({ H: hebdo('Ronde', N[-2]), cH: hebdo('Ronde', N[-1], { assignedTo: null }) }, defauts(N[-2]), copies));
    await init(p);
    const dlg = await carryDlg(p); await answer(p, dlg.items.map(i => i.root).filter(k => k !== 'c:cH')); await clickModal(p, 'Initialiser');
    const w = await weekDocs(p, N[0]);
    ok('E.23 Copies d\'une ancienne duplication : aucune fusion silencieuse, chaque copie sans identité est demandée ; « la même tâche » : aucun doublon', dlg.items.length === 7 && dlg.items.filter(i => /simple copie du contrôle/.test(i.label)).length === 6 && dlg.items.some(i => i.root === 'c:H' && /même tâche, ou une autre/.test(i.label)) && /1 tâche de la semaine précédente/.test(dlg.txt) && w.n === 7 && uniq(w) && named(w, 'Ronde').length === 1, titles(w));
  };
  const e7 = async () => { // LIMITE de 26 semaines
    const p = await scene(Object.assign({ H: hebdo('Ronde', N[-27]) }, defauts(N[-27])));
    const before = await snapshot(p);
    await init(p); await wait(p, 300);
    const dlg = await carryDlg(p), t = await toasts(p);
    ok('E.24 Au-delà de 26 semaines : avertissement explicite, aucun succès annoncé, rien d\'écrit', !!dlg && /limite de 26 semaines/.test(dlg.title) && /ne seront PAS reportées/.test(dlg.limit) && !t.some(x => /✓/.test(x[0])) && sameSnap(before, await snapshot(p)), { dlg, t });
    await clickModal(p, 'Annuler');
    ok('E.25 Annuler : semaine non initialisée, tâche d\'origine intacte', sameSnap(before, await snapshot(p)));
    await init(p); await clickModal(p, 'Initialiser');
    const w = await weekDocs(p, N[0]);
    ok('E.26 Accepter : tâches par défaut créées en connaissance de cause', w.n === 6 && w.defaults === 6 && !!w.cfg.seed, titles(w));
  };
  const e8 = async () => { // Exactement 26 semaines, puis aucune donnée ancienne
    const p = await scene(Object.assign({ H: hebdo('Ronde', N[-26]) }, defauts(N[-26])));
    await init(p);
    const dlg = await carryDlg(p);
    ok('E.27 Exactement 26 semaines : tâche proposée, sans message de limite', !!dlg && dlg.limit === null && dlg.items.length === 1, dlg);
    await answer(p);
    await clickModal(p, 'Initialiser');
    ok('E.28 … et reportée', named(await weekDocs(p, N[0]), 'Ronde').length === 1);
    const q = await scene({});
    await init(q);
    ok('E.29 Première utilisation (aucune ancienne tâche) : initialisation directe, sans fenêtre', (await carryDlg(q)) === null && (await weekDocs(q, N[0])).n === 6);
  };
  const e9 = async () => { // Duplication : identité dans la semaine de destination
    const p = await scene(Object.assign({ H: hebdo('Ronde', N[0]), V: hebdo('Visite', N[0], { type: 'unique', dayId: 'lundi' }), P: hebdo('Ronde', N[1], { type: 'unique', dayId: 'mardi' }) }, defauts(N[0])));
    await dupl(p);
    let w = await weekDocs(p, N[1]);
    ok('E.30 Dupliquer : une ponctuelle homonyme n\'empêche pas la copie de la tâche hebdomadaire', w.n === 9 && named(w, 'Ronde').length === 2 && named(w, 'Visite')[0].dayId === 'lundi' && named(w, 'Visite')[0].seedRoot === undefined, titles(w));
    await dupl(p);
    ok('E.31 Dupliquer deux fois : aucun doublon', (await weekDocs(p, N[1])).n === 9);
    await launch(p); await go(p, N[1]); await init(p);
    ok('E.32 Dupliquer puis initialiser : aucun doublon', (await weekDocs(p, N[1])).n === 9 && !!(await weekDocs(p, N[1])).cfg.seed, titles(await weekDocs(p, N[1])));
    await launch(p);
    w = await weekDocs(p, N[2]);
    ok('E.33 Report suivant : 6 tâches par défaut + 1 hebdomadaire', w.n === 7 && uniq(w) && named(w, 'Ronde').length === 1, titles(w));
    await go(p, N[1]); await dupl(p);
    ok('E.34 Dupliquer vers une semaine déjà initialisée : seules les ponctuelles sont ajoutées', (await weekDocs(p, N[2])).n === 9 && uniq(await weekDocs(p, N[2])), titles(await weekDocs(p, N[2])));
    await dupl(p, { 'or-wdup-replace': true });
    w = await weekDocs(p, N[2]);
    ok('E.35 Dupliquer avec « Remplacer » : semaine remplacée, aucun doublon', w.n === 9 && uniq(w), titles(w));
    await go(p, N[2]); await launch(p);
    w = await weekDocs(p, N[3]);
    ok('E.36 … et report suivant sans doublon ni perte', w.n === 7 && uniq(w) && named(w, 'Ronde').length === 1, titles(w));
  };

  // ════════ F. DOUTE = QUESTION, CONTRÔLES PAR DÉFAUT ARRÊTÉS ════════
  const reasons = d => d ? d.items.map(i => i.root + (i.on ? '!' : '')).sort().join() : null;
  const stopBanner = p => p.evaluate(() => { const b = document.querySelector('.or-stopped-banner'); return b && b.innerText; });
  const f1 = async () => { // Contrôle supprimé avec cette version : question une fois, choix durable
    const p = await scene(defauts(N[0]));
    await suppr(p, 'def2' + N[0]);
    await launch(p);
    const before = await snapshot(p); let dlg = await carryDlg(p);
    ok('F.1 Contrôle par défaut supprimé : la semaine suivante demande, sans réponse précochée, rien d\'écrit', reasons(dlg) === 'd:2' && /arrêter ce contrôle/.test(dlg.items[0].label) && /5 contrôles par défaut/.test(dlg.txt) && (await weekDocs(p, N[1])).n === 0, dlg);
    ok('F.1b La question elle-même n\'écrit rien', sameSnap(before, await snapshot(p)));
    await toasts(p); await answer(p, '*'); await clickModal(p, 'Initialiser');
    let w = await weekDocs(p, N[1]), t = await toasts(p);
    ok('F.2 « Arrêter » : 5 contrôles créés, arrêt enregistré et annoncé', w.n === 5 && named(w, 'Contrôle stock EPI').length === 0 && w.cfg.removed['d:2'].stopped === true && t.length === 1 && /1 contrôle arrêté/.test(t[0][0]), { t, cfg: w.cfg });
    ok('F.3 Arrêt toujours visible : bandeau avec « Rétablir »', /Contrôle stock EPI/.test(await stopBanner(p)) && /Rétablir/.test(await stopBanner(p)), await stopBanner(p));
    await launch(p); const d2 = await carryDlg(p); await launch(p); const d3 = await carryDlg(p);
    w = await weekDocs(p, N[3]);
    ok('F.4 Arrêt conservé les semaines suivantes, sans reposer la question', d2 === null && d3 === null && (await weekDocs(p, N[2])).n === 5 && w.n === 5 && w.cfg.removed['d:2'].stopped === true, titles(w));
    await go(p, N[3]); await dupl(p); await go(p, N[4]); await launch(p);
    w = await weekDocs(p, N[5]);
    ok('F.5 Arrêt conservé à travers une semaine seulement dupliquée', (await carryDlg(p)) === null && w.n === 5 && (w.cfg.removed['d:2'] || {}).stopped === true, titles(w));
    await go(p, N[2]);
    await p.evaluate(() => { document.querySelector('.or-stopped-banner .or-init-btn').click(); MX.Pages.OrgResp._restoreDefault(2); }); await wait(p, 600);
    w = await weekDocs(p, N[2]);
    ok('F.6 « Rétablir » (double clic) : contrôle recréé une seule fois, bandeau retiré', w.n === 6 && uniq(w) && (await stopBanner(p)) === null, titles(w));
    await suppr(p, named(w, 'Contrôle stock EPI')[0]._id);
    w = await weekDocs(p, N[2]);
    ok('F.7 Nouvelle suppression après rétablissement : simple suppression, pas un arrêt', w.n === 5 && w.cfg.removed['d:2'].stopped === false && (await stopBanner(p)) === null, w.cfg.removed);
  };
  const f2 = async () => { // Rétabli puis semaine suivante ; suppression avec une ANCIENNE version
    const d = defauts(N[-1]); delete d['def4' + N[-1]];
    const p = await scene(Object.assign({ H: hebdo('Ronde', N[-1]) }, d));
    await init(p);
    let dlg = await carryDlg(p);
    ok('F.8 Contrôle manquant sans trace (ancienne version) : question, suppression jamais présentée comme certaine', reasons(dlg) === 'd:4' && /sans trace de suppression/.test(dlg.items[0].label) && /ne peut pas le savoir/.test(dlg.items[0].label) && /1 tâche de la semaine précédente/.test(dlg.txt), dlg);
    await answer(p); await clickModal(p, 'Initialiser');
    let w = await weekDocs(p, N[0]);
    ok('F.9 « Ajouter » : contrôle recréé', w.n === 7 && uniq(w), titles(w));
    await launch(p);
    ok('F.10 … et plus aucune question ensuite', (await carryDlg(p)) === null && (await weekDocs(p, N[1])).n === 7);
  };
  const f3 = async () => { // Semaine préparée par une ancienne duplication, copie supprimée sans trace
    const copies = defauts(N[0], { isDefault: false }); delete copies['def1' + N[0]];
    const p = await scene(Object.assign({ H: hebdo('Ronde', N[-1]), G: hebdo('Graissage', N[-1]), cG: hebdo('Graissage', N[0], { assignedTo: null }) }, defauts(N[-1]), copies));
    const src = await snapshot(p);
    await init(p);
    const dlg = await carryDlg(p), item = k => (dlg.items.find(i => i.root === k) || {}).label || '';
    ok('F.11 Semaine préparée par une ancienne version : rien n\'est ajouté ni fusionné d\'office', reasons(dlg) === 'c:G,c:H,d:0,d:1,d:2,d:3,d:4,d:5' && /peut-être supprimée volontairement/.test(item('c:H')) && /peut-être supprimée volontairement/.test(item('d:1')) && /contient déjà une tâche de même titre/.test(item('c:G')) && /contient déjà/.test(item('d:0')), dlg);
    await p.evaluate(() => Array.from(document.querySelectorAll('.or-ask-all')).find(b => /Ne rien/.test(b.textContent)).click());
    await clickModal(p, 'Initialiser');
    const w = await weekDocs(p, N[0]), end = await snapshot(p);
    ok('F.12 « Ne rien ajouter » : semaine laissée telle quelle ; seul le contrôle absent est arrêté', w.n === 6 && src.org_tasks.every(x => end.org_tasks.includes(x)) && Object.keys(w.cfg.removed).join() === 'd:1' && w.cfg.removed['d:1'].stopped, w.cfg);
  };
  const f4 = async () => { // Sosie d'un contrôle par défaut : tâche distincte ?
    const p = await scene(Object.assign({ S: hebdo('Contrôle stock EPI', N[0], { category: 'stock', assignedTo: ['Kevin'] }) }, defauts(N[0])));
    await launch(p);
    let dlg = await carryDlg(p);
    ok('F.13 Tâche identique à un contrôle par défaut : demandée, jamais absorbée en silence', reasons(dlg) === 'c:S' && /tâche distincte/.test(dlg.items[0].label) && /Kevin/.test(dlg.items[0].label), dlg);
    await answer(p); await clickModal(p, 'Initialiser');
    ok('F.14 « Ajouter » : les deux tâches existent, affectation conservée', (await weekDocs(p, N[1])).n === 7 && named(await weekDocs(p, N[1]), 'Contrôle stock EPI').some(d => String(d.assignedTo) === 'Kevin'));
    await launch(p);
    ok('F.15 Identité désormais établie : reportée sans nouvelle question', (await carryDlg(p)) === null && (await weekDocs(p, N[2])).n === 7);
    await p.evaluate(async wk => { for (const d of (await db.collection('org_tasks').where('weekKey', '==', wk).get()).docs) await db.collection('org_tasks').doc(d.id).delete(); await db.collection('org_config').doc(wk).set({}); }, N[1]);
    await go(p, N[0]); await dupl(p); await go(p, N[1]);
    await p.evaluate(async wk => { for (const d of (await db.collection('org_tasks').where('weekKey', '==', wk).get()).docs) await db.collection('org_tasks').doc(d.id).delete(); await db.collection('org_config').doc(wk).set({}); }, N[2]);
    const c = named(await weekDocs(p, N[1]), 'Contrôle stock EPI');
    await launch(p); dlg = await carryDlg(p);
    ok('F.16 Dupliquer un sosie : le doute est conservé et demandé au report suivant', c.length === 2 && c.filter(d => d.idUnsure === true).length === 1 && reasons(dlg) === 'c:S', { c, dlg });
  };
  const f5 = async () => { // Duplication : destination contenant des tâches peut-être identiques
    const p = await scene(Object.assign({ H: hebdo('Ronde', N[0]), G: hebdo('Graissage', N[0]), V: hebdo('Visite', N[0], { type: 'unique', dayId: 'lundi' }),
      oldH: hebdo('Ronde', N[1], { assignedTo: ['Kevin'] }), oldV: hebdo('Visite', N[1], { type: 'unique', dayId: 'jeudi' }) }, defauts(N[0])));
    const before = await snapshot(p);
    await dupl(p);
    let dlg = await carryDlg(p);
    ok('F.17 Dupliquer vers des homonymes sans identité : question, rien d\'écrit', reasons(dlg) === 'H,V' && sameSnap(before, await snapshot(p)), dlg);
    await toasts(p); await clickModal(p, 'Annuler');
    ok('F.18 Annuler : aucune copie, aucun succès annoncé', sameSnap(before, await snapshot(p)) && !(await toasts(p)).some(x => /✓/.test(x[0])));
    await dupl(p); await answer(p, ['H']); await clickModal(p, 'Dupliquer');
    let w = await weekDocs(p, N[1]);
    ok('F.19 Réponses respectées : « Ronde » non copiée, « Visite » du lundi copiée en plus de celle du jeudi', named(w, 'Ronde').length === 1 && named(w, 'Visite').map(d => d.dayId).sort().join() === 'jeudi,lundi' && w.n === 10, titles(w));
    await go(p, N[1]); await suppr(p, named(w, 'Graissage')[0]._id); await suppr(p, named(w, 'Contrôle stock EPI')[0]._id);
    await go(p, N[0]); await dupl(p);
    dlg = await carryDlg(p); await answer(p, '*'); await clickModal(p, 'Dupliquer');
    ok('F.20 Dupliquer de nouveau : une tâche supprimée de la destination ne revient qu\'avec accord', dlg.items.filter(i => /Supprimée de la semaine de destination/.test(i.label)).length === 2 && (await weekDocs(p, N[1])).n === 8, dlg);
  };
  const f6 = async () => { // Copie supprimée (trace) dans une semaine non initialisée + original plus ancien
    const p = await scene(Object.assign({ H: hebdo('Ronde', N[-1]), cH: hebdo('Ronde', N[0]) }, defauts(N[-1])));
    await suppr(p, 'cH');
    await launch(p);
    const dlg = await carryDlg(p);
    ok('F.21 Copie sans identité supprimée : l\'original plus ancien est demandé, jamais recréé ni écarté en silence', reasons(dlg) === 'c:H' && /a été supprimée de S/.test(dlg.items[0].label), dlg);
    await p.setViewportSize({ width: 390, height: 844 }); await wait(p, 200);
    ok('F.22 Mobile : fenêtre sans débordement', await p.evaluate(() => document.documentElement.scrollWidth <= 390 && document.getElementById('or-carry-dlg').scrollWidth <= document.getElementById('or-carry-dlg').clientWidth));
  };
  await Promise.all([e1(), e2(), e3(), e4(), e5()]);
  await Promise.all([e6(), e7(), e8(), e9()]);
  await Promise.all([f1(), f2(), f3()]);
  await Promise.all([f4(), f5(), f6()]);

  // ════════ G. CONTRÔLES EN DOUBLE, OCCURRENCES RÉCURRENTES ════════
  const EPI = 'Contrôle stock EPI';
  const epi = w => named(w, EPI).map(d => (d.dayId || '-') + ':' + String(d.assignedTo || '-')).sort().join(' ');
  const g1 = async () => { // Doubles DIFFÉRENTS : deux tâches
    const p = await scene(Object.assign({ K: hebdo(EPI, N[0], { category: 'stock', isDefault: true, dayId: 'mardi', assignedTo: ['Kevin'] }), B: hebdo(EPI, N[0], { category: 'stock', isDefault: true, assignedTo: ['Bryan'] }) }, defauts(N[0])));
    const src = JSON.stringify((await weekDocs(p, N[0])).docs);
    await toasts(p); await dupl(p, { 'or-wdup-assign': true });
    let w = await weekDocs(p, N[1]), t = await toasts(p);
    ok('G.1 Même contrôle trois fois, affectations différentes : tous copiés, affectations et jours conservés', (await carryDlg(p)) === null && w.n === 8 && epi(w) === '-:- -:Bryan mardi:Kevin', epi(w));
    ok('G.2 Nombre annoncé = nombre copié', t.length === 1 && /✓ — 8 tâches copiées$/.test(t[0][0]), t);
    ok('G.3 Identités distinctes, semaine copiée intacte', new Set(named(w, EPI).map(d => d.seedRoot || 'd' + d.defaultKey)).size === 3 && JSON.stringify((await weekDocs(p, N[0])).docs) === src);
    await dupl(p, { 'or-wdup-assign': true }); t = await toasts(p);
    ok('G.4 Dupliquer de nouveau : aucun ajout, « 8 déjà présentes »', (await weekDocs(p, N[1])).n === 8 && t.length === 1 && !/✓/.test(t[0][0]) && /8 déjà présentes/.test(t[0][0]), t);
    await go(p, N[1]); await dupl(p, { 'or-wdup-assign': true });
    ok('G.5 Copie de la copie : toujours les trois', epi(await weekDocs(p, N[2])) === '-:- -:Bryan mardi:Kevin', epi(await weekDocs(p, N[2])));
  };
  const g2 = async () => { // Doubles IDENTIQUES : question
    const p = await scene(Object.assign({ K: hebdo(EPI, N[0], { category: 'stock', isDefault: true, assignedTo: null }) }, defauts(N[0])));
    const before = await snapshot(p);
    await dupl(p); let dlg = await carryDlg(p);
    ok('G.6 Double strictement identique : question, rien d\'écrit', !!dlg && dlg.items.length === 1 && !dlg.items[0].on && /à l'identique/.test(dlg.items[0].label) && sameSnap(before, await snapshot(p)), dlg);
    await toasts(p); await answer(p, '*'); await clickModal(p, 'Dupliquer');
    let t = await toasts(p);
    ok('G.7 « Ne pas ajouter » : 6 copies, refus annoncé', (await weekDocs(p, N[1])).n === 6 && /6 tâches copiées \(1 non copiée selon votre choix\)/.test(t[0][0]), t);
    await dupl(p); await answer(p); await clickModal(p, 'Dupliquer'); t = await toasts(p);
    ok('G.8 « Ajouter » ensuite : le double est copié, les autres pas recopiées', (await weekDocs(p, N[1])).n === 7 && /1 tâche copiée \(6 déjà présentes\)/.test(t[0][0]), t);
  };
  const g3 = async () => { // Initialisation depuis une semaine contenant un double
    const p = await scene(Object.assign({ K: hebdo(EPI, N[0], { category: 'stock', isDefault: true, dayId: 'mardi', assignedTo: ['Kevin'] }) }, defauts(N[0])));
    await launch(p); const dlg = await carryDlg(p);
    ok('G.9 Lancer : le double affecté est demandé, jamais ignoré en silence', !!dlg && dlg.items.length === 1 && /plusieurs fois/.test(dlg.items[0].label) && /Kevin/.test(dlg.items[0].label), dlg);
    await answer(p); await clickModal(p, 'Initialiser');
    const w = await weekDocs(p, N[1]);
    ok('G.10 « Ajouter » : contrôle créé ET tâche de Kevin reportée', w.n === 7 && named(w, EPI).some(d => String(d.assignedTo) === 'Kevin'), titles(w));
  };
  const g4 = async () => { // Occurrences d'une tâche récurrente
    const days = await page.evaluate(() => { const d = new Date(); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return [0, 1, 2, 3, 7, 8].map(i => { const x = new Date(d); x.setDate(d.getDate() + i); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); }); });
    const serie = hebdo('Tour quotidien', N[0], { type: 'unique', dayId: 'lundi', recurrence: 'daily', recurDays: null, recurMonthly: null, recurStart: null, recurEnd: null });
    const p = await scene(Object.assign({ O: serie, FIN: hebdo('Série terminée', N[0], { type: 'unique', dayId: 'mardi', recurrence: 'daily', recurStart: null, recurEnd: days[2] }), V: hebdo('Visite', N[0], { type: 'unique', dayId: 'lundi' }), H: hebdo('Ronde', N[0]) }, defauts(N[0])));
    const cards = () => p.evaluate(() => MX.Pages.OrgResp._simpleApi().allPlanItems().filter(t => t.title === 'Tour quotidien').map(t => t.dayId).sort().join());
    await dupl(p); let w = await weekDocs(p, N[1]);
    const avant = titles(w);
    ok('G.11 Avant validation : hebdomadaires, ponctuelle et série terminée copiées ; série active non copiée en plus de ses occurrences', w.n === 9 && named(w, 'Tour quotidien').length === 0 && named(w, 'Visite')[0].type === 'unique' && named(w, 'Ronde')[0].type === 'hebdomadaire' && named(w, 'Série terminée').length === 1, avant);
    await p.evaluate(async wk => { for (const d of (await db.collection('org_tasks').where('weekKey', '==', wk).get()).docs) await db.collection('org_tasks').doc(d.id).delete(); }, N[1]);
    await p.evaluate(async d => { await MX.Pages.OrgResp._quickValidate('O__occ_' + d[1]); await MX.Pages.OrgResp._quickValidate('O__occ_' + d[0]); }, days);
    await p.evaluate(async ({ d, wk }) => {
      await db.collection('org_tasks').doc('O_occ_' + d[2]).set({ seriesId: 'O', occurrenceDate: d[2], weekKey: wk, isException: true, deleted: false, title: 'Tour modifié', description: '', assignedTo: ['Kevin'], dayId: 'mercredi' });
      await db.collection('org_tasks').doc('O_occ_' + d[3]).set({ seriesId: 'O', occurrenceDate: d[3], weekKey: wk, isException: true, deleted: true });
    }, { d: days, wk: N[0] });
    await wait(p, 300);
    const src = JSON.stringify((await weekDocs(p, N[0])).docs);
    await toasts(p); await dupl(p); w = await weekDocs(p, N[1]); const t = await toasts(p);
    ok('G.12 Occurrences validées, modifiée et supprimée : duplication réussie, même résultat qu\'avant validation', JSON.stringify(titles(w)) === JSON.stringify(avant) && w.docs.every(d => !d.isException) && named(w, 'Tour modifié').length === 0, { t, w: titles(w) });
    ok('G.13 Message exact : 9 copiées, 1 récurrente déjà générée', t.length === 1 && !t[0][1] && /9 tâches copiées \(1 récurrente, déjà générée automatiquement\)/.test(t[0][0]), t);
    ok('G.14 Historique de validation et série strictement inchangés', JSON.stringify((await weekDocs(p, N[0])).docs) === src && (await weekDocs(p, N[0])).docs.filter(d => d.isException && d.done).length === 2);
    await go(p, N[1]);
    ok('G.15 Semaine suivante : une seule carte par jour pour la série', (await cards()).split(',').length === 7 && new Set((await cards()).split(',')).size === 7, await cards());
    await p.evaluate(d => MX.Pages.OrgResp._quickValidate('O__occ_' + d), days[5]); await wait(p, 200);
    await p.evaluate(async wk => { await db.collection('org_tasks').doc('O2').set({ title: 'Autre série', type: 'unique', isDefault: false, weekKey: wk, dayId: 'jeudi', recurrence: 'weekly', recurDays: ['jeudi'], done: false, status: 'todo', order: 3 }); }, N[1]);
    await go(p, N[0]); await dupl(p, { 'or-wdup-replace': true }); w = await weekDocs(p, N[1]);
    ok('G.16 « Remplacer » : validations d\'occurrences et séries récurrentes de la destination conservées', w.docs.filter(d => d.isException && d.done && d.occurrenceDate === days[5]).length === 1 && w.docs.some(d => d._id === 'O2') && w.n === 11, titles(w));
  };
  await Promise.all([g1(), g2(), g3(), g4()]);
  ok('E.37 Aucune erreur JavaScript (sections E à G)', allErrs.every(e => e.length === 0), allErrs.flat().slice(0, 3));

  const real = errors.filter(e => !/INTERNAL ASSERTION FAILED/.test(e));
  ok('Z.1 Aucune erreur JavaScript de la page', real.length === 0, real.slice(0, 3));

  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR', e); process.exit(1); });
