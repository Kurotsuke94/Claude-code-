// Tests Playwright (mock-firebase.js, AUCUNE base réelle) — SEMAINE TYPE V2 :
// HORAIRES PERSONNALISÉS, interface (assets/js/pages/week-templates.js).
// Couvre : bouton « + Ajouter un horaire », fenêtre de création (nom, heures,
// couleur, jours, jours fériés) et ses contrôles, cartes aux seuls jours
// choisis (week-end compris), missions propres, retrait d'un jour, couleur,
// chevauchements signalés, menu « Déplacer vers… », archivage / réactivation,
// suppression (refusée si l'horaire a servi), échec réseau + Réessayer sans
// doublon, limite technique, affichage téléphone.
// Captures : écrites seulement si MX_SHOTS (dossier HORS dépôt) est défini.
const path = require('path');
const fs = require('fs');
const { chromium } = require('/opt/node22/lib/node_modules/playwright');
const BASE = 'http://127.0.0.1:8811';
const MOCK_FB = path.join(__dirname, 'mock-firebase.js');
const SHOTS = process.env.MX_SHOTS || '';

let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label + (extra ? ' — ' + extra : '')); }
async function shot(page, name) { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: false }); } }
async function blockRealFirebase(page) {
  await page.route('**://*.gstatic.com/**', r => r.abort());
  await page.route('**://*.googleapis.com/**', r => r.abort());
}
async function assertMockFirebase(page) {
  const mockActive = await page.evaluate(() => !!(window.__mockDb && window.__mockDb._debugStore && window.firebase && typeof window.firebase.firestore === 'function' && window.firebase.firestore() === window.__mockDb));
  if (!mockActive) { console.error('\nERREUR ENVIRONNEMENT : mock-firebase inactif — test interrompu.'); process.exit(1); }
}
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (240s) — le process est arrêté de force.'); process.exit(1); }, 240000);

const SEED_USERS = `
  window.__seedWt = async function () {
    var db = window.__mockDb;
    var P = [
      { id: 'kevin',  name: 'Kevin',  role: 'responsable', rank: 'responsable', pin: '1111' },
      { id: 'jordan', name: 'Jordan', role: 'technicien',  rank: 'utilisateur', pin: '2222' },
    ];
    for (var i = 0; i < P.length; i++) {
      await db.collection('users').doc(P[i].id).set({ name: P[i].name, role: P[i].role, rank: P[i].rank, color: null });
      await db.collection('users_private').doc(P[i].id).set({ pin: P[i].pin });
    }
  };`;
async function bootPage(page) {
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.addInitScript({ path: MOCK_FB });
  await page.addInitScript({ content: SEED_USERS });
  await page.addInitScript({ content: "document.addEventListener('DOMContentLoaded',function(){var s=document.createElement('style');s.textContent='#ver-modal-overlay{display:none!important}';document.head.appendChild(s);});" });
  await blockRealFirebase(page);
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await assertMockFirebase(page);
  await page.waitForTimeout(1800);
  await page.evaluate(async () => { await window.__seedWt(); });
  await page.waitForTimeout(400);
  return pageErrors;
}
async function pinLogin(page, userId, pin) {
  await page.evaluate((u) => { MX.Auth.selectUser(u); }, userId);
  await page.waitForTimeout(150);
  await page.evaluate((p) => { document.getElementById('pin-input').value = p; }, pin);
  await page.evaluate(async () => { await MX.Auth.confirmPin(); });
  await page.waitForTimeout(300);
}
const ev = (page, fn, a) => page.evaluate(fn, a);
const snap = (page, coll) => ev(page, (c) => JSON.stringify(window.__mockDb._debugStore[c] || {}), coll);
async function openTab(page) {
  await ev(page, () => MX.showPage('gestion-semaine-tech'));
  await page.waitForTimeout(400);
  await page.click('.mis-tab:has-text("Semaines types")');
  await page.waitForTimeout(300);
}
async function seedTemplate(page) {
  return ev(page, async () => {
    const store = window.__mockDb._debugStore;
    await new Promise(r => setTimeout(r, 300));
    const shifts = Object.entries(store.shift_templates).map(([id, d]) => Object.assign({ id }, d));
    const seed = s => shifts.find(x => x.isDefaultSeed === s);
    let jfl = shifts.find(x => /jfl|week/i.test(x.name || ''));
    if (!jfl) { const id = await MX.DB.addShiftTemplate({ name: 'Week-end et JFL', icon: '⭐', color: '#EF4444', start: '13:00', end: '21:33', active: true, tasks: [] }); jfl = Object.assign({ id }, store.shift_templates[id]); }
    const tpl = MX.DB.buildWeekTemplateV2({ matin: seed('matin'), journee: seed('journee'), soir: seed('soir'), jfl },
      { matin: { color: '#FDE047', start: '08:00', end: '16:33' }, journee: { color: '#9CA3AF', start: '10:00', end: '18:33' }, soir: { name: 'Soir', color: '#EF4444', start: '13:00', end: '21:33' }, jfl: { name: 'Soir week/JFL', color: '#F97316', start: '13:00', end: '21:33' } },
      { name: 'Semaine type' });
    const id = await MX.DB.addWeekTemplate(tpl, 'Kevin');
    const k = {}; tpl.columns.forEach(c => { k[c.role] = c.key; });
    for (const [d, r, text] of [['lundi', 'matin', 'Prendre la permanence'], ['samedi', 'jfl', 'Permanence week-end']]) await MX.DB.updateWeekTemplateMission(id, { type: 'add', dayId: d, colKey: k[r], text }, 'Kevin');
    const now = MX.weekKeyOf(new Date()); const m = MX.mondayOfWeekKey(now); m.setDate(m.getDate() + 14); const wk = MX.weekKeyOf(m);
    await window.__mockDb.collection('week_slots').doc(wk).set({ weekKey: wk, weekLabel: 'x', days: { mardi: [{ id: 'reel-1', templateId: 'x', name: 'Matin', userId: 'jordan', userName: 'Jordan', order: 0, tasks: [{ id: 'rt1', text: 'Tâche réelle', order: 0, done: true }] }] } });
    m.setDate(m.getDate() + 7);
    return { id, k, wk, wkApply: MX.weekKeyOf(m) };
  });
}
const card = (day, key) => '.wt2-card[data-day="' + day + '"][data-col="' + key + '"]';
const tplStore = (page, id) => ev(page, (i) => JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[i])), id);
const customs = (doc) => doc.columns.filter(c => c.role === 'custom');
const activeDays = (doc, key) => Object.keys(doc.days).filter(d => doc.days[d][key] && doc.days[d][key].active).sort().join(',');
const cardDays = (page, key) => ev(page, (k) => Array.from(document.querySelectorAll('.wt2-card[data-col="' + k + '"]')).map(c => c.dataset.day).sort().join(','), key);

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1700 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = await bootPage(page);
  await pinLogin(page, 'kevin', '1111');
  await openTab(page);
  const S = await seedTemplate(page);
  await page.waitForTimeout(400);
  const shiftsBefore = await snap(page, 'shift_templates');
  const realBefore = await ev(page, (wk) => JSON.stringify(window.__mockDb._debugStore.week_slots[wk]), S.wk);
  await page.click('.wt-card[data-tpl="' + S.id + '"] button:has-text("Modifier")');
  await page.waitForTimeout(400);

  // ═══ 1. Création ═══
  ok('1.1 Bouton « + Ajouter un horaire » visible et actif (8 encore possibles)', await page.isEnabled('#wt2-add-hr') && (await page.textContent('.wt2-hr-bar')).includes('8 encore possible'));
  await page.click('#wt2-add-hr');
  await page.waitForTimeout(200);
  ok('1.2 Fenêtre de création : nom, début, fin, couleurs, 7 jours, jours fériés', await page.isVisible('#wt2-newcol') && await page.isVisible('#wt2-nc-name') && await page.isVisible('#wt2-nc-start') && await page.isVisible('#wt2-nc-end') && (await page.$$('#wt2-newcol .wt-swatch')).length >= 10 && (await page.$$('#wt2-newcol .wt2-nc-day')).length === 7 && await page.isVisible('#wt2-nc-hol'));
  await shot(page, 'c01-fenetre-creation');
  await page.click('#wt2-nc-ok');
  await page.waitForTimeout(200);
  ok('1.3 Sans nom : message clair, fenêtre toujours ouverte, rien créé', await page.isVisible('#wt2-newcol') && (await page.textContent('#wt2-nc-err')).includes('nom') && customs(await tplStore(page, S.id)).length === 0);
  await page.fill('#wt2-nc-name', 'Rose');
  await page.click('#wt2-nc-ok');
  await page.waitForTimeout(200);
  ok('1.4 Sans heures : message clair, fenêtre ouverte', await page.isVisible('#wt2-newcol') && (await page.textContent('#wt2-nc-err')).includes('heure'));
  await page.fill('#wt2-nc-start', '11:00');
  await page.fill('#wt2-nc-end', '19:33');
  await page.click('#wt2-newcol .wt-swatch[data-color="#F9A8D4"]');
  for (const d of ['mardi', 'jeudi', 'vendredi']) await page.click('#wt2-newcol .wt2-chip:has(input[value="' + d + '"])');
  await page.click('#wt2-newcol .wt2-chip:has(input[value="samedi"])');
  await page.click('#wt2-nc-ok');
  await page.waitForTimeout(700);
  let doc = await tplStore(page, S.id);
  const rose = customs(doc)[0];
  ok('1.5 Horaire « Rose » enregistré : 11:00–19:33, rose clair, lundi + mercredi + samedi', rose && rose.name === 'Rose' && rose.start === '11:00' && rose.end === '19:33' && rose.color === '#F9A8D4' && activeDays(doc, rose.key) === 'lundi,mercredi,samedi', rose && activeDays(doc, rose.key));
  ok('1.6 Fenêtre fermée après création', !(await page.isVisible('#wt2-newcol')));
  ok('1.7 Cartes Rose seulement aux jours choisis (samedi avec Soir week/JFL)', (await cardDays(page, rose.key)) === 'lundi,mercredi,samedi' && (await page.$$('.wt2-day[data-day="samedi"] .wt2-card')).length === 2);
  ok('1.8 Carte Rose : style « horaire personnalisé » et heures affichées', await page.isVisible(card('lundi', rose.key) + '.is-custom') && (await page.textContent(card('lundi', rose.key) + ' .wt2-hours')).includes('11:00 – 19:33'));
  ok('1.9 Chevauchement signalé (bandeau + carte), sans blocage', await page.isVisible('#wt2-overlaps') && (await page.textContent('#wt2-overlaps')).includes('Rose') && (await page.textContent(card('lundi', rose.key))).includes('chevauche'));
  await shot(page, 'c02-grille-avec-rose');

  // ═══ 2. Missions, jours, couleur ═══
  await page.click(card('samedi', rose.key) + ' .wt2-add-btn');
  await page.fill('#wt2-add-input', 'Ronde parking');
  await page.press('#wt2-add-input', 'Enter');
  await page.waitForTimeout(500);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  doc = await tplStore(page, S.id);
  ok('2.1 Mission ajoutée à Rose le samedi (la liste commune JFL n\'est pas touchée)', doc.days.samedi[rose.key].missions.map(m => m.text).join() === 'Ronde parking' && doc.columns.find(c => c.role === 'jfl').missions.map(m => m.text).join() === 'Permanence week-end');
  if (!(await ev(page, () => document.querySelector('.wt2-settings').open))) await page.click('.wt2-settings summary');
  await page.waitForTimeout(200);
  const row = '.wt2-set-row.is-custom[data-col="' + rose.key + '"]';
  ok('2.2 Réglages : ligne Rose avec jours, jours fériés, Archiver, Supprimer', await page.isVisible(row) && (await page.$$(row + ' .wt2-chip')).length === 7 && await page.isVisible(row + ' .wt2-hol') && await page.isVisible(row + ' button:has-text("Archiver")'));
  await page.click(row + ' .wt2-chip:has(input[data-day="mercredi"])');
  await page.waitForTimeout(600);
  doc = await tplStore(page, S.id);
  ok('2.3 Retirer du mercredi : carte disparue, définition et autres jours conservés', activeDays(doc, rose.key) === 'lundi,samedi' && (await cardDays(page, rose.key)) === 'lundi,samedi' && doc.days.samedi[rose.key].missions.length === 1);
  await page.click(row + ' .wt-swatch[data-color="#EC4899"]');
  await page.waitForTimeout(600);
  ok('2.4 Couleur modifiée (palette)', customs(await tplStore(page, S.id))[0].color === '#EC4899');
  await page.check(row + ' .wt2-hol input');
  await page.waitForTimeout(600);
  ok('2.5 « Aussi les jours fériés » enregistré', customs(await tplStore(page, S.id))[0].holidays === true && (await page.textContent(card('lundi', rose.key) + ' .wt2-hours')).includes('jours fériés'));
  await page.fill(row + ' input[aria-label="Début"]', '12:00');
  await page.dispatchEvent(row + ' input[aria-label="Début"]', 'change');
  await page.waitForTimeout(600);
  ok('2.6 Heure de début modifiée', customs(await tplStore(page, S.id))[0].start === '12:00');
  const mid = (await tplStore(page, S.id)).days.lundi[S.k.matin].missions[0].id;
  await ev(page, (m) => MX.Pages.WeekTpl._v2MoveMenu(m), mid);
  await page.waitForTimeout(200);
  const optsTxt = await ev(page, () => Array.from(document.querySelectorAll('#wt2-move-dest option')).map(o => o.textContent).join('|'));
  ok('2.7 « Déplacer vers… » propose Rose aux jours prévus (dont le samedi)', optsTxt.includes('Samedi · Rose') && optsTxt.includes('Lundi · Rose') && !optsTxt.includes('Mercredi · Rose'));
  await page.click('.modal-btn.cancel');
  await page.waitForTimeout(200);

  // ═══ 3. Archivage / réactivation ═══
  await page.click(row + ' button:has-text("Archiver")');
  await page.waitForTimeout(200);
  await page.click('.modal-btn.confirm');
  await page.waitForTimeout(700);
  doc = await tplStore(page, S.id);
  ok('3.1 Archivé : plus de carte Rose, section « Horaires archivés », rien perdu', customs(doc)[0].archived === true && (await cardDays(page, rose.key)) === '' && await page.isVisible('.wt2-set-row.is-archived[data-col="' + rose.key + '"]') && doc.days.samedi[rose.key].missions.length === 1);
  ok('3.2 Archivé : aucun chevauchement signalé', !(await page.isVisible('#wt2-overlaps')));
  await page.click('.wt2-set-row.is-archived[data-col="' + rose.key + '"] button:has-text("Réactiver")');
  await page.waitForTimeout(700);
  ok('3.3 Réactivé : cartes de retour aux mêmes jours', (await cardDays(page, rose.key)) === 'lundi,samedi');

  // ═══ 4. Suppression ═══
  await ev(page, async (id) => { await MX.DB.updateWeekTemplateMission(id, { type: 'addColumn', colKey: 'bleu', name: 'Bleu', start: '07:00', end: '09:00', color: '#3B82F6', days: ['mardi'] }, 'Kevin'); }, S.id);
  await page.waitForTimeout(500);
  await page.click('.wt2-set-row.is-custom[data-col="bleu"] .wt-btn--danger');
  await page.waitForTimeout(300);
  ok('4.1 Horaire jamais utilisé : confirmation de suppression définitive', (await page.textContent('#m-title')).includes('Supprimer l\'horaire « Bleu »'));
  await page.click('.modal-btn.confirm');
  await page.waitForTimeout(700);
  ok('4.2 « Bleu » supprimé (définition et cartes)', !customs(await tplStore(page, S.id)).some(c => c.key === 'bleu') && !(await page.$('.wt2-card[data-col="bleu"]')));
  await ev(page, async (a) => { await MX.DB.applyWeekTemplateToWeek(a.wk, 'x', a.id, {}, 'Kevin'); }, { wk: S.wkApply, id: S.id });
  await page.click(row + ' .wt-btn--danger');
  await page.waitForTimeout(400);
  const usedTxt = (await page.textContent('#m-title')) + ' ' + (await page.textContent('#m-sub'));
  ok('4.3 Horaire déjà utilisé : suppression refusée, archivage proposé', usedTxt.includes('Horaire déjà utilisé') && usedTxt.includes('S' + S.wkApply.slice(-2)) && await page.isVisible('.modal-btn.confirm:has-text("Archiver")'));
  await page.click('.modal-btn.cancel');
  await page.waitForTimeout(200);
  ok('4.4 Rien supprimé', customs(await tplStore(page, S.id)).some(c => c.key === rose.key));

  // ═══ 5. Échec réseau + Réessayer (jamais de doublon) ═══
  await ev(page, () => { const db = window.__mockDb; window.__origTx = db.runTransaction; db.runTransaction = () => Promise.reject(Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable' })); });
  await page.click('#wt2-add-hr');
  await page.waitForTimeout(200);
  await page.fill('#wt2-nc-name', 'Vert');
  await page.fill('#wt2-nc-start', '14:00');
  await page.fill('#wt2-nc-end', '15:00');
  await page.click('#wt2-nc-ok');
  await page.waitForTimeout(700);
  ok('5.1 Échec : signalé (« Création de l\'horaire « Vert » ») avec Réessayer, rien d\'enregistré', await page.isVisible('#wt2-error') && (await page.textContent('#wt2-error')).includes('Création de l\'horaire « Vert »') && !customs(await tplStore(page, S.id)).some(c => c.name === 'Vert'));
  await ev(page, () => { window.__mockDb.runTransaction = window.__origTx; });
  await page.click('#wt2-error .wt2-err-item button:has-text("Réessayer")');
  await page.waitForTimeout(900);
  await ev(page, async () => { const p = document.querySelector('#wt2-error .wt2-err-item button'); if (p) p.click(); });
  await page.waitForTimeout(600);
  ok('5.2 Réessayer : « Vert » créé une seule fois', customs(await tplStore(page, S.id)).filter(c => c.name === 'Vert').length === 1 && !(await page.isVisible('#wt2-error')));

  // ═══ 6. Limite technique ═══
  await ev(page, async (id) => { for (let i = 1; i <= 6; i++) await MX.DB.updateWeekTemplateMission(id, { type: 'addColumn', colKey: 'l' + i, name: 'H' + i, start: '06:00', end: '06:30', days: [] }, 'Kevin'); }, S.id);
  await page.waitForTimeout(700);
  ok('6.1 12 postes atteints : bouton désactivé, limite expliquée', (await tplStore(page, S.id)).columns.length === 12 && !(await page.isEnabled('#wt2-add-hr')) && (await page.textContent('.wt2-hr-bar')).includes('Limite atteinte'));
  ok('6.2 Modèles de créneaux jamais modifiés ; semaine réelle existante intacte', (await snap(page, 'shift_templates')) === shiftsBefore && (await ev(page, (wk) => JSON.stringify(window.__mockDb._debugStore.week_slots[wk]), S.wk)) === realBefore);
  ok('6.3 Aucune erreur JS (ordinateur)', errs.length === 0, errs.join(' | '));
  await shot(page, 'c03-reglages-ordinateur');
  await ctx.close();

  // ═══ 7. Téléphone ═══
  const ctxM = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const pm = await ctxM.newPage();
  const errsM = await bootPage(pm);
  await pinLogin(pm, 'kevin', '1111');
  await openTab(pm);
  const SM = await seedTemplate(pm);
  await ev(pm, async (id) => { await MX.DB.updateWeekTemplateMission(id, { type: 'addColumn', colKey: 'rose', name: 'Rose', start: '11:00', end: '19:33', color: '#EC4899', days: ['samedi', 'lundi'] }, 'Kevin'); }, SM.id);
  await pm.waitForTimeout(400);
  await pm.click('.wt-card[data-tpl="' + SM.id + '"] button:has-text("Modifier")');
  await pm.waitForTimeout(500);
  const noOverflow = () => ev(pm, () => document.documentElement.scrollWidth <= window.innerWidth + 1);
  ok('7.1 Téléphone : carte Rose le samedi, aucun défilement horizontal', await pm.isVisible(card('samedi', 'rose')) && await noOverflow());
  ok('7.2 Téléphone : bouton « Ajouter un horaire » pleine largeur', await ev(pm, () => { const b = document.getElementById('wt2-add-hr').getBoundingClientRect(); return b.width > window.innerWidth * 0.7; }));
  if (!(await ev(pm, () => document.querySelector('.wt2-settings').open))) await pm.click('.wt2-settings summary');
  await pm.waitForTimeout(200);
  const chipH = await ev(pm, () => { const c = document.querySelector('.wt2-set-row.is-custom .wt2-chip'); return c ? c.getBoundingClientRect().height : 0; });
  ok('7.3 Téléphone : jours faciles à toucher (≥ 40 px) et réglages sans débordement', chipH >= 40 && await noOverflow(), 'hauteur ' + chipH);
  await shot(pm, 'c04-reglages-telephone');
  await pm.click('#wt2-add-hr');
  await pm.waitForTimeout(300);
  const modalFits = await ev(pm, () => { const m = document.getElementById('wt2-newcol').getBoundingClientRect(); return m.left >= 0 && m.right <= window.innerWidth + 1; });
  ok('7.4 Téléphone : fenêtre de création lisible (dans l\'écran)', modalFits && await noOverflow());
  await shot(pm, 'c05-creation-telephone');
  await pm.click('.modal-btn.cancel');
  ok('7.5 Aucune erreur JS (téléphone)', errsM.length === 0, errsM.join(' | '));
  await ctxM.close();
  await browser.close();
  console.log('\n' + (failures ? failures + ' ÉCHEC(S)' : 'TOUS LES TESTS PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
