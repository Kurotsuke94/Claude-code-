// Tests Playwright (mock-firebase.js, AUCUNE base réelle) — SEMAINE TYPE V2,
// PHASE 2 : éditeur en grille 7 jours (assets/js/pages/week-templates.js).
// Couvre : grille et cartes, ajout / modification / suppression immédiats,
// réorganisation et déplacement par glisser-déposer, menu « Déplacer vers… »
// (mobile), liste commune Soir week/JFL et confirmation à la sortie, état
// « Enregistrement… », erreurs réseau (jamais de faux succès) + Réessayer,
// modifications simultanées d'un autre responsable, activation d'un poste,
// réglages des postes, aperçu « Appliquer » V2 (+N missions), modèle V1
// inchangé, semaines réelles et modèles de créneaux JAMAIS modifiés.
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
      { id: 'alban',  name: 'Alban',  role: 'responsable', rank: 'responsable', pin: '8888' },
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
// Crée (couche de données) une semaine type V2 + une semaine type V1, et une semaine réelle.
async function seedTemplates(page) {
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
    for (const [d, r, text] of [['lundi', 'matin', 'Prendre la permanence technique'], ['mardi', 'matin', 'Relevés températures'], ['mardi', 'matin', 'Contrôle SSI'], ['mercredi', 'matin', 'Point réception'], ['mardi', 'soir', 'Fermeture quai'], ['samedi', 'jfl', 'Permanence week-end']]) {
      await MX.DB.updateWeekTemplateMission(id, { type: 'add', dayId: d, colKey: k[r], text }, 'Kevin');
    }
    const cols = MX.DB.buildWeekTemplateColumns(shifts.filter(s => s.isDefaultSeed));
    const days = MX.DB.emptyWeekTemplateDays(cols);
    days.lundi[cols[0].key] = { active: true, missions: [{ text: 'V1 lundi' }] };
    const v1 = await MX.DB.addWeekTemplate({ name: 'Ancienne semaine type', columns: cols, days }, 'Kevin');
    // Semaine réelle (future) existante : ne doit JAMAIS être modifiée par l'éditeur.
    const now = MX.weekKeyOf(new Date()); const m = MX.mondayOfWeekKey(now); m.setDate(m.getDate() + 14); const wk = MX.weekKeyOf(m);
    await window.__mockDb.collection('week_slots').doc(wk).set({ weekKey: wk, weekLabel: 'x', days: { mardi: [{ id: 'reel-1', templateId: 'x', name: 'Matin', userId: 'jordan', userName: 'Jordan', order: 0, tasks: [{ id: 'rt1', text: 'Tâche réelle', order: 0, done: true }] }] } });
    return { id, v1, k, wk };
  });
}
const card = (day, key) => '.wt2-card[data-day="' + day + '"][data-col="' + key + '"]';
const texts = (page, day, key) => ev(page, (sel) => Array.from(document.querySelectorAll(sel + ' .wt2-task .wt2-text')).map(e => e.textContent.trim()), card(day, key));
const tplStore = (page, id) => ev(page, (i) => JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[i])), id);
const listOf = (doc, day, key) => { const c = doc.columns.find(x => x.key === key); return (c.role === 'jfl' ? c.missions : doc.days[day][key].missions).map(m => m.text); };
async function addViaUi(page, day, key, text) {
  await page.click(card(day, key) + ' .wt2-add-btn');
  await page.fill('#wt2-add-input', text);
  await page.press('#wt2-add-input', 'Enter');
  await page.waitForTimeout(250);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(150);
}

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });

  // ═══ 1. Ordinateur : Kevin (responsable) ═══
  // Fenêtre haute : toute la grille visible (le glisser-déposer simulé ne fait pas défiler la page).
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1700 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = await bootPage(page);
  await pinLogin(page, 'kevin', '1111');
  await openTab(page);
  const S = await seedTemplates(page);
  await page.waitForTimeout(400);
  const slotsBefore = await snap(page, 'week_slots');
  const shiftsBefore = await snap(page, 'shift_templates');
  ok('1.1 Liste : la semaine type V2 porte le badge « V2 »', await page.isVisible('.wt-card[data-tpl="' + S.id + '"] .wt-pill--v2'));
  await page.click('.wt-card[data-tpl="' + S.id + '"] button:has-text("Modifier")');
  await page.waitForTimeout(400);
  const grid = await ev(page, () => ({
    days: Array.from(document.querySelectorAll('.wt2-day')).map(d => d.dataset.day + ':' + Array.from(d.querySelectorAll('.wt2-card .wt2-name')).map(n => n.textContent).join('/')).join(' | '),
    shared: Array.from(document.querySelectorAll('.wt2-card.is-shared')).map(c => c.dataset.day).join(','),
    hours: document.querySelector('.wt2-card[data-role="journee"] .wt2-hours').textContent,
  }));
  ok('1.2 Grille 7 jours : Matin / Journée / Soir du lundi au vendredi, Soir week/JFL samedi et dimanche',
    grid.days === 'lundi:Matin/Journée/Soir | mardi:Matin/Journée/Soir | mercredi:Matin/Journée/Soir | jeudi:Matin/Journée/Soir | vendredi:Matin/Journée/Soir | samedi:Soir week/JFL | dimanche:Soir week/JFL', grid.days);
  ok('1.3 Soir week/JFL marqué « liste commune » sur le samedi ET le dimanche', grid.shared === 'samedi,dimanche' && (await page.textContent(card('samedi', S.k.jfl))).includes('Liste commune'));
  ok('1.4 Horaires affichés (Journée 10:00 – 18:33)', grid.hours === '10:00 – 18:33');
  const vis = await ev(page, () => { const mc = document.getElementById('main-content').getBoundingClientRect(); return Array.from(document.querySelectorAll('.wt2-day')).every(d => { const r = d.getBoundingClientRect(); return r.left >= mc.left - 1 && r.right <= mc.right + 1; }); });
  ok('1.4b Les 7 jours sont visibles à l\'écran (1440 px, sans défilement horizontal)', vis);
  ok('1.5 Tâches affichées dans les cartes (Mardi → Matin)', (await texts(page, 'mardi', S.k.matin)).join('|') === 'Relevés températures|Contrôle SSI');
  await shot(page, '01-grille-ordinateur');

  // ═══ 2. Ajout immédiat (avec état « Enregistrement… ») ═══
  await ev(page, () => { const db = window.__mockDb; window.__origTx = db.runTransaction; db.runTransaction = function (fn) { const self = this; return new Promise(res => { window.__release = () => res(window.__origTx.call(self, fn)); }); }; });
  await page.click(card('mardi', S.k.matin) + ' .wt2-add-btn');
  await page.fill('#wt2-add-input', 'Vérifier les filtres de la CTA');
  await page.press('#wt2-add-input', 'Enter');
  await page.waitForTimeout(200);
  const saving = await page.textContent(card('mardi', S.k.matin));
  await shot(page, '02-ajout-enregistrement-en-cours');
  ok('2.1 Pendant l\'enregistrement : la tâche est marquée « Enregistrement… » (pas encore présentée comme enregistrée)', saving.includes('Vérifier les filtres de la CTA') && saving.includes('Enregistrement'));
  ok('2.2 … et elle n\'est pas encore dans la base', !listOf(await tplStore(page, S.id), 'mardi', S.k.matin).includes('Vérifier les filtres de la CTA'));
  await ev(page, () => { window.__release(); window.__mockDb.runTransaction = window.__origTx; });
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  let d = await tplStore(page, S.id);
  ok('2.3 Enregistrée dans Mardi → Matin', listOf(d, 'mardi', S.k.matin).join('|') === 'Relevés températures|Contrôle SSI|Vérifier les filtres de la CTA');
  ok('2.4 Absente de Lundi → Matin et de Mercredi → Matin (base ET écran)', listOf(d, 'lundi', S.k.matin).join('|') === 'Prendre la permanence technique' && listOf(d, 'mercredi', S.k.matin).join('|') === 'Point réception'
    && !(await texts(page, 'lundi', S.k.matin)).includes('Vérifier les filtres de la CTA') && !(await texts(page, 'mercredi', S.k.matin)).includes('Vérifier les filtres de la CTA'));
  ok('2.5 Affichée immédiatement dans la carte', (await texts(page, 'mardi', S.k.matin)).includes('Vérifier les filtres de la CTA'));

  // ═══ 3. Modifier / supprimer ═══
  const mid = d.days.mardi[S.k.matin].missions[2].id;
  await page.click('.wt2-task[data-mid="' + mid + '"] .wt2-more');
  await page.click('.wt2-task[data-mid="' + mid + '"] button[title="Modifier"]');
  await page.fill('#wt2-edit-input', 'Vérifier et nettoyer les filtres de la CTA');
  await page.press('#wt2-edit-input', 'Enter');
  await page.waitForTimeout(400);
  d = await tplStore(page, S.id);
  ok('3.1 Modification sur place enregistrée', listOf(d, 'mardi', S.k.matin)[2] === 'Vérifier et nettoyer les filtres de la CTA' && (await texts(page, 'mardi', S.k.matin))[2] === 'Vérifier et nettoyer les filtres de la CTA');
  // Attendre la fin de l'état « enregistré » (le rafraîchissement qui suit referme un menu ouvert).
  await page.waitForFunction(() => MX.Pages.WeekTpl._v2State().pending.length === 0, undefined, { timeout: 5000 });
  await page.waitForTimeout(100);
  await page.click('.wt2-task[data-mid="' + mid + '"] .wt2-more');
  await page.click('.wt2-task[data-mid="' + mid + '"] button[title="Supprimer"]');
  await page.waitForTimeout(200);
  const delMsg = await page.textContent('#modal-bg');
  await page.click('#m-actions .modal-btn.confirm');
  await page.waitForTimeout(400);
  d = await tplStore(page, S.id);
  ok('3.2 Suppression après confirmation', /Supprimer cette tâche/.test(delMsg) && !listOf(d, 'mardi', S.k.matin).some(t => /filtres/.test(t)));
  ok('3.3 Autres tâches intactes', listOf(d, 'mardi', S.k.matin).join('|') === 'Relevés températures|Contrôle SSI' && listOf(d, 'mardi', S.k.soir).join('|') === 'Fermeture quai' && listOf(d, 'lundi', S.k.matin).join('|') === 'Prendre la permanence technique');

  // ═══ 4. Glisser-déposer : réordonner, autre poste, autre jour ═══
  const ids = d.days.mardi[S.k.matin].missions.map(m => m.id);
  await page.dragAndDrop('.wt2-task[data-mid="' + ids[1] + '"] .wt2-grip', '.wt2-task[data-mid="' + ids[0] + '"]');
  await page.waitForTimeout(400);
  d = await tplStore(page, S.id);
  ok('4.1 Réorganisation par glisser-déposer (Contrôle SSI passe en tête)', listOf(d, 'mardi', S.k.matin).join('|') === 'Contrôle SSI|Relevés températures', listOf(d, 'mardi', S.k.matin).join('|'));
  await page.dragAndDrop('.wt2-task[data-mid="' + ids[1] + '"] .wt2-grip', card('mardi', S.k.journee) + ' .wt2-add-btn');
  await page.waitForTimeout(400);
  d = await tplStore(page, S.id);
  ok('4.2 Déplacement vers un autre poste (Mardi → Journée)', listOf(d, 'mardi', S.k.journee).join('|') === 'Contrôle SSI' && listOf(d, 'mardi', S.k.matin).join('|') === 'Relevés températures', 'matin=' + listOf(d, 'mardi', S.k.matin).join('|') + ' journée=' + listOf(d, 'mardi', S.k.journee).join('|') + ' état=' + JSON.stringify(await ev(page, () => MX.Pages.WeekTpl._v2State())));
  await page.dragAndDrop('.wt2-task[data-mid="' + ids[1] + '"] .wt2-grip', card('jeudi', S.k.matin) + ' .wt2-add-btn');
  await page.waitForTimeout(400);
  d = await tplStore(page, S.id);
  ok('4.3 Déplacement vers un autre jour (Jeudi → Matin)', listOf(d, 'jeudi', S.k.matin).join('|') === 'Contrôle SSI' && listOf(d, 'mardi', S.k.journee).length === 0);
  // Mise à jour d'un autre responsable PENDANT un glisser : le glisser n'est pas interrompu.
  const g = await page.locator('.wt2-task[data-mid="' + ids[1] + '"] .wt2-grip').boundingBox();
  const tgt = await page.locator(card('vendredi', S.k.matin) + ' .wt2-add-btn').boundingBox();
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + 30, g.y + 30, { steps: 5 });
  await ev(page, async (a) => { await MX.DB.updateWeekTemplateMission(a.id, { type: 'add', dayId: 'lundi', colKey: a.k.journee, text: 'Ajout pendant le glisser' }, 'Alban'); }, S);
  await page.waitForTimeout(300);
  await page.mouse.move(tgt.x + tgt.width / 2, tgt.y + tgt.height / 2, { steps: 10 });
  await page.waitForTimeout(150);
  await page.mouse.move(tgt.x + tgt.width / 2 + 2, tgt.y + tgt.height / 2);
  await page.waitForTimeout(150);
  await page.mouse.up();
  await page.waitForTimeout(500);
  d = await tplStore(page, S.id);
  ok('4.4 Modification d\'un autre responsable pendant un glisser : le glisser aboutit, les deux sont enregistrées',
    listOf(d, 'vendredi', S.k.matin).join('|') === 'Contrôle SSI' && listOf(d, 'lundi', S.k.journee).join('|') === 'Ajout pendant le glisser' && (await texts(page, 'lundi', S.k.journee)).includes('Ajout pendant le glisser'),
    'vendredi=' + listOf(d, 'vendredi', S.k.matin).join('|') + ' lundi journée=' + listOf(d, 'lundi', S.k.journee).join('|'));

  // ═══ 5. Liste commune Soir week/JFL ═══
  await addViaUi(page, 'dimanche', S.k.jfl, 'Ronde chaufferie');
  d = await tplStore(page, S.id);
  ok('5.1 Ajout depuis la carte du DIMANCHE : visible aussi sur la carte du SAMEDI', (await texts(page, 'samedi', S.k.jfl)).join('|') === 'Permanence week-end|Ronde chaufferie' && (await texts(page, 'dimanche', S.k.jfl)).join('|') === 'Permanence week-end|Ronde chaufferie');
  ok('5.2 Une seule liste en base (poste Soir week/JFL), aucune liste propre au samedi ou au dimanche', listOf(d, null, S.k.jfl).join('|') === 'Permanence week-end|Ronde chaufferie' && d.days.samedi[S.k.jfl].missions.length === 0 && d.days.dimanche[S.k.jfl].missions.length === 0);
  const ronde = d.columns.find(c => c.role === 'jfl').missions[1].id;
  await page.click(card('samedi', S.k.jfl) + ' .wt2-task[data-mid="' + ronde + '"] .wt2-more');
  await shot(page, '02b-menu-actions-tache');
  await page.click(card('samedi', S.k.jfl) + ' .wt2-task[data-mid="' + ronde + '"] button[title="Déplacer vers…"]');
  await page.waitForTimeout(200);
  await page.selectOption('#wt2-move-dest', 'vendredi|' + S.k.soir);
  await page.click('#m-actions .modal-btn.confirm');
  await page.waitForTimeout(250);
  const jflMsg = await page.textContent('#modal-bg');
  await shot(page, '03-confirmation-sortie-liste-commune');
  ok('5.3 Sortie de la liste commune : confirmation EXPLICITE (retirée du samedi, du dimanche et des jours fériés)', /RETIRÉE de toute la configuration commune/.test(jflMsg) && /samedi/.test(jflMsg) && /dimanche/.test(jflMsg) && /jours fériés/.test(jflMsg));
  ok('5.4 Rien n\'est déplacé avant la confirmation', listOf(await tplStore(page, S.id), null, S.k.jfl).includes('Ronde chaufferie'));
  await page.click('#m-actions .modal-btn.confirm');
  await page.waitForTimeout(400);
  d = await tplStore(page, S.id);
  ok('5.5 Après confirmation : retirée du samedi ET du dimanche, placée dans Vendredi → Soir', !(await texts(page, 'samedi', S.k.jfl)).includes('Ronde chaufferie') && !(await texts(page, 'dimanche', S.k.jfl)).includes('Ronde chaufferie') && listOf(d, 'vendredi', S.k.soir).join('|') === 'Ronde chaufferie');

  // ═══ 6. Erreur réseau : jamais de faux succès ═══
  const tplBefore = await snap(page, 'week_templates');
  await ev(page, () => { const db = window.__mockDb; window.__origTx = db.runTransaction; db.runTransaction = () => Promise.reject(Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable' })); });
  await page.click(card('lundi', S.k.soir) + ' .wt2-add-btn');
  await page.fill('#wt2-add-input', 'Tâche hors ligne');
  await page.press('#wt2-add-input', 'Enter');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  const errUi = await ev(page, (sel) => ({ banner: (document.getElementById('wt2-error') || {}).textContent || '', row: (document.querySelector(sel + ' .wt2-task.is-error') || {}).textContent || '', state: (document.getElementById('wt2-state') || {}).textContent || '' }), card('lundi', S.k.soir));
  await shot(page, '04-erreur-reseau');
  ok('6.1 Échec réseau : bandeau d\'erreur clair « n\'a PAS été enregistrée »', /Connexion impossible/.test(errUi.banner) && /PAS été enregistrée/.test(errUi.banner), errUi.banner);
  ok('6.2 La tâche est marquée « Non enregistrée » avec « Réessayer »', /Tâche hors ligne/.test(errUi.row) && /Non enregistrée/.test(errUi.row) && /Réessayer/.test(errUi.row));
  ok('6.3 Rien n\'a été écrit en base', tplBefore === await snap(page, 'week_templates'));
  await ev(page, () => { window.__mockDb.runTransaction = window.__origTx; });
  await page.click(card('lundi', S.k.soir) + ' .wt2-task.is-error button:has-text("Réessayer")');
  await page.waitForTimeout(500);
  d = await tplStore(page, S.id);
  ok('6.4 « Réessayer » une fois la connexion revenue : enregistrée une seule fois, bandeau effacé', listOf(d, 'lundi', S.k.soir).join('|') === 'Tâche hors ligne' && !(await page.isVisible('#wt2-error')));

  // ═══ 7. Modifications simultanées (autre responsable) ═══
  await page.click(card('mercredi', S.k.journee) + ' .wt2-add-btn');
  await page.fill('#wt2-add-input', 'Saisie en cours de Kevin');
  await ev(page, async (a) => { await MX.DB.updateWeekTemplateMission(a.id, { type: 'add', dayId: 'mercredi', colKey: a.k.soir, text: 'Ajout par Alban' }, 'Alban'); }, S);
  await page.waitForTimeout(300);
  ok('7.1 Changement d\'un autre responsable pendant une saisie : la saisie n\'est pas perdue', (await page.inputValue('#wt2-add-input')) === 'Saisie en cours de Kevin');
  await page.press('#wt2-add-input', 'Enter');
  await page.waitForTimeout(400);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  d = await tplStore(page, S.id);
  ok('7.2 Les deux modifications sont enregistrées (aucune perte)', listOf(d, 'mercredi', S.k.journee).join('|') === 'Saisie en cours de Kevin' && listOf(d, 'mercredi', S.k.soir).join('|') === 'Ajout par Alban');
  ok('7.3 L\'écran affiche aussi la tâche d\'Alban (mise à jour en direct)', (await texts(page, 'mercredi', S.k.soir)).join('|') === 'Ajout par Alban');

  // ═══ 8. Activation d'un poste, réglages des postes ═══
  await page.click(card('jeudi', S.k.journee) + ' .wt-switch span'); // clic sur l'interrupteur visible, comme un utilisateur
  await page.waitForTimeout(400);
  d = await tplStore(page, S.id);
  ok('8.1 Poste désactivé un jour (Jeudi → Journée) : enregistré, carte grisée', d.days.jeudi[S.k.journee].active === false && await page.isVisible(card('jeudi', S.k.journee) + '.is-off'));
  await page.click('.wt2-settings summary');
  await page.fill('.wt2-set-row[data-col="' + S.k.journee + '"] input[aria-label="Début"]', '09:30');
  await page.dispatchEvent('.wt2-set-row[data-col="' + S.k.journee + '"] input[aria-label="Début"]', 'change');
  await page.waitForTimeout(400);
  d = await tplStore(page, S.id);
  ok('8.2 Réglage d\'un poste (Journée 09:30) enregistré dans la semaine type', d.columns.find(c => c.role === 'journee').start === '09:30');
  ok('8.3 Aucun modèle de créneau créé ni modifié', shiftsBefore === await snap(page, 'shift_templates'));
  ok('8.4 Aucune semaine réelle modifiée par l\'éditeur', slotsBefore === await snap(page, 'week_slots'));
  await shot(page, '05-grille-apres-modifications');

  // ═══ 9. Aperçu « Appliquer » V2 sur la semaine réelle existante ═══
  await page.click('button:has-text("Retour")');
  await page.waitForTimeout(300);
  await ev(page, (a) => MX.Pages.WeekTpl.openApply(a.id, a.wk), S);
  await page.waitForTimeout(700);
  const pv = await ev(page, () => ({ txt: (document.getElementById('wt-root') || {}).textContent || '', complete: document.querySelectorAll('.wt-pv-row[data-action="complete"]').length,
    legacyRow: (document.querySelector('.wt-pv-row[data-reason="legacy-not-completed"]') || {}).textContent || '', legacyInfo: (document.querySelector('.wt-pv-info[data-info="legacy"]') || {}).textContent || '', legacyAlert: !!document.querySelector('.wt-alert[data-info="legacy"]') }));
  await shot(page, '06-apercu-appliquer');
  // R1 : la semaine réelle existante a été préparée avant la V2 (aucune provenance) :
  // son poste Mardi → Matin n'est PAS complété ; les missions manquantes sont listées.
  ok('9.1 Aperçu V2 : poste existant préparé avant la V2 (Mardi → Matin, Jordan) NON complété, missions manquantes listées', pv.complete === 0 && /Préparé avant la V2/.test(pv.legacyRow) && /Jordan/.test(pv.legacyRow) && /Non ajoutée/.test(pv.legacyInfo) && /Relevés températures/.test(pv.legacyInfo) && pv.legacyAlert, pv.legacyInfo);
  ok('9.2 L\'aperçu n\'écrit rien', slotsBefore === await snap(page, 'week_slots'));
  ok('9.3 Bandeau V2 conforme au comportement réel (V2 : nouvelles missions seulement ; avant V2 : aucune mission ; rien supprimé)', /uniquement les nouvelles missions du modèle/.test(pv.txt) && /n'est jamais réajoutée/.test(pv.txt) && /ne reçoit aucune mission/.test(pv.txt) && !/Une mission supprimée à la main n'est jamais réajoutée/.test(pv.txt));
  await ev(page, () => MX.Pages.WeekTpl.closeApply());
  await page.waitForTimeout(200);

  // ═══ 10. Modèle V1 : ancien éditeur, inchangé ═══
  await page.click('.wt-card[data-tpl="' + S.v1 + '"] button:has-text("Modifier")');
  await page.waitForTimeout(300);
  ok('10.1 Un modèle V1 ouvre toujours l\'ancien éditeur', await page.isVisible('.wt-ed') && !(await page.isVisible('#wt2-root')));
  await ev(page, () => MX.Pages.WeekTpl.cancelEdit());
  await page.waitForTimeout(200);
  // ═══ 10b. Un seul modèle actif : confirmation explicite, rien supprimé ═══
  await ev(page, async (id) => { await MX.Pages.WeekTpl.setActive(id, false); }, S.id);   // V2 désactivé (pas de confirmation nécessaire)
  await page.waitForTimeout(400);
  const tplsBefore = await snap(page, 'week_templates');
  await page.click('.wt-card[data-tpl="' + S.id + '"] button:has-text("Activer")');
  await page.waitForTimeout(250);
  const actMsg = await page.textContent('#modal-bg');
  await shot(page, '09-confirmation-activation');
  ok('10.3 Activer un modèle alors qu\'un autre est actif : confirmation listant le modèle qui sera désactivé', /Une seule semaine type peut être active/.test(actMsg) && /Ancienne semaine type/.test(actMsg) && /Rien n'est supprimé/.test(actMsg));
  await page.click('#m-actions .modal-btn.cancel');
  await page.waitForTimeout(250);
  ok('10.4 Annuler : rien n\'est modifié', tplsBefore === await snap(page, 'week_templates'));
  await page.click('.wt-card[data-tpl="' + S.id + '"] button:has-text("Activer")');
  await page.waitForTimeout(250);
  await page.click('#m-actions .modal-btn.confirm');
  await page.waitForTimeout(500);
  const wtAfter = JSON.parse(await snap(page, 'week_templates'));
  const activeIds = Object.keys(wtAfter).filter(k => wtAfter[k].active !== false && wtAfter[k].archived !== true);
  ok('10.5 Confirmer : seul le V2 est actif ; l\'ancien est désactivé, pas archivé ni supprimé', activeIds.join() === S.id && wtAfter[S.v1] && wtAfter[S.v1].active === false && wtAfter[S.v1].archived === false);
  ok('10.6 Les semaines réelles et les modèles de créneaux sont toujours intacts', slotsBefore === await snap(page, 'week_slots') && shiftsBefore === await snap(page, 'shift_templates'));
  // ═══ 10c. Audit : AUCUN chemin de l'interface ne crée un deuxième modèle actif ═══
  const actives = async () => { const w = JSON.parse(await snap(page, 'week_templates')); return Object.keys(w).filter(k => w[k].active !== false && w[k].archived !== true).sort(); };
  const nDocs0 = Object.keys(JSON.parse(await snap(page, 'week_templates'))).length;
  await page.click('.wt-card[data-tpl="' + S.id + '"] button:has-text("Dupliquer")');
  await page.waitForTimeout(500);
  let wtc = JSON.parse(await snap(page, 'week_templates'));
  const copyV2 = Object.keys(wtc).find(k => /\(copie\)$/.test(wtc[k].name || '') && wtc[k].columns.some(c => c.role));
  ok('10.7 Dupliquer le modèle actif : copie créée DÉSACTIVÉE, un seul actif', !!copyV2 && wtc[copyV2].active === false && (await actives()).join() === S.id);
  for (const tid of [S.id, copyV2]) {
    await page.click('.wt-card[data-tpl="' + tid + '"] button:has-text("Archiver")');
    await page.waitForTimeout(200);
    await page.click('#m-actions button:has-text("Archiver")');
    await page.waitForTimeout(400);
  }
  wtc = JSON.parse(await snap(page, 'week_templates'));
  ok('10.8 Archiver le modèle actif : archivé ET désactivé (ne redeviendra pas actif à la réactivation)', wtc[S.id].archived === true && wtc[S.id].active === false);
  await page.click('.wt-card[data-tpl="' + S.v1 + '"] button:has-text("Activer")');
  await page.waitForTimeout(400);
  ok('10.9 Aucun autre actif : activation directe de l\'ancien modèle V1', (await actives()).join() === S.v1);
  // Plus de V2 en service : « Nouvelle semaine type » ouvre l'ANCIEN éditeur (V1).
  await page.click('button:has-text("Nouvelle semaine type")');
  await page.waitForTimeout(300);
  await page.fill('#wt-name', 'Nouvelle V1 pendant qu\'une autre est active');
  await ev(page, () => MX.Pages.WeekTpl.save());
  await page.waitForTimeout(600);
  if (await page.isVisible('#m-actions .modal-btn.cancel')) { await page.click('#m-actions .modal-btn.cancel'); await page.waitForTimeout(200); }
  wtc = JSON.parse(await snap(page, 'week_templates'));
  const newV1 = Object.keys(wtc).find(k => wtc[k].name === 'Nouvelle V1 pendant qu\'une autre est active');
  ok('10.10 Créer une semaine type V1 alors qu\'une autre est active : créée DÉSACTIVÉE', !!newV1 && wtc[newV1].active === false && (await actives()).join() === S.v1);
  // Ancien éditeur : cocher « active » puis enregistrer → confirmation exclusive.
  await page.click('.wt-card[data-tpl="' + newV1 + '"] button:has-text("Modifier")');
  await page.waitForTimeout(300);
  await page.click('.wt-sec .wt-switch span');
  await ev(page, () => MX.Pages.WeekTpl.save());
  await page.waitForTimeout(800);
  const exclMsg = await page.textContent('#modal-bg');
  ok('10.11 Ancien éditeur, case « active » cochée : enregistré SANS activer, puis confirmation « un seul modèle actif »', /Une seule semaine type peut être active/.test(exclMsg) && (await actives()).join() === S.v1);
  await page.click('#m-actions .modal-btn.confirm');
  await page.waitForTimeout(500);
  ok('10.12 Après confirmation : seule la nouvelle V1 est active', (await actives()).join() === newV1);
  // Réactiver un archivé : il reste désactivé.
  await page.click('.wt-chip:has-text("Archivées")');
  await page.waitForTimeout(200);
  await page.click('.wt-card[data-tpl="' + S.id + '"] button:has-text("Réactiver")');
  await page.waitForTimeout(500);
  wtc = JSON.parse(await snap(page, 'week_templates'));
  ok('10.13 Réactiver un modèle archivé : non archivé, DÉSACTIVÉ, un seul actif', wtc[S.id].archived === false && wtc[S.id].active === false && (await actives()).join() === newV1);
  // Ancien document archivé encore « active: true » (avant l'audit) : réactivé sans devenir un 2e actif.
  await ev(page, async () => { await window.__mockDb.collection('week_templates').doc('ancien-archive-actif').set(Object.assign(JSON.parse(JSON.stringify(Object.values(window.__mockDb._debugStore.week_templates)[0])), { name: 'Ancien archivé actif', archived: true, active: true, version: 3 })); });
  await page.waitForTimeout(300);
  await page.click('.wt-card[data-tpl="ancien-archive-actif"] button:has-text("Réactiver")');
  await page.waitForTimeout(600);
  wtc = JSON.parse(await snap(page, 'week_templates'));
  ok('10.14 Ancien document archivé « actif » réactivé : désactivé automatiquement, un seul actif', wtc['ancien-archive-actif'].archived === false && wtc['ancien-archive-actif'].active === false && (await actives()).join() === newV1);
  await page.click('.wt-chip:has-text("En service")');
  await page.waitForTimeout(150);
  ok('10.15 Aucun modèle supprimé ; semaines réelles et modèles de créneaux intacts', Object.keys(wtc).length === nDocs0 + 3 && slotsBefore === await snap(page, 'week_slots') && shiftsBefore === await snap(page, 'shift_templates'));
  ok('10.2 Aucune erreur JS (ordinateur)', errs.length === 0, errs.join(' | '));
  await ctx.close();

  // ═══ 11. Téléphone : jours empilés, menu « Déplacer vers… » ═══
  const mctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const mp = await mctx.newPage();
  const merrs = await bootPage(mp);
  await pinLogin(mp, 'kevin', '1111');
  await openTab(mp);
  const M = await seedTemplates(mp);
  await mp.waitForTimeout(400);
  await ev(mp, (id) => MX.Pages.WeekTpl.editTemplate(id), M.id);
  await mp.waitForTimeout(500);
  const layout = await ev(mp, () => {
    const g = document.querySelector('.wt2-grid'); const cols = getComputedStyle(g).gridTemplateColumns.split(' ').length;
    const btn = document.querySelector('.wt2-task .wt2-acts .wt-icon-btn').getBoundingClientRect();
    return { cols, btnH: Math.round(btn.height), overflow: document.documentElement.scrollWidth > window.innerWidth + 1 };
  });
  ok('11.1 Téléphone : jours empilés en une colonne, sans débordement horizontal', layout.cols === 1 && !layout.overflow, JSON.stringify(layout));
  ok('11.2 Boutons d\'action utilisables au doigt (≥ 36 px)', layout.btnH >= 36);
  await shot(mp, '07-telephone-grille');
  const md = await tplStore(mp, M.id);
  const mmid = md.days.mardi[M.k.matin].missions[0].id;
  await mp.tap('.wt2-task[data-mid="' + mmid + '"] button[title="Déplacer vers…"]');
  await mp.waitForTimeout(200);
  await shot(mp, '08-telephone-deplacer-vers');
  await mp.selectOption('#wt2-move-dest', 'jeudi|' + M.k.soir);
  await mp.tap('#m-actions .modal-btn.confirm');
  await mp.waitForTimeout(400);
  const md2 = await tplStore(mp, M.id);
  ok('11.3 « Déplacer vers… » au doigt : Mardi → Matin vers Jeudi → Soir', listOf(md2, 'jeudi', M.k.soir).join('|') === 'Relevés températures' && !listOf(md2, 'mardi', M.k.matin).includes('Relevés températures'));
  await mp.tap(card('mardi', M.k.matin) + ' .wt2-add-btn');
  await mp.fill('#wt2-add-input', 'Ajout au téléphone');
  await mp.tap(card('mardi', M.k.matin) + ' .wt2-add .wt-btn--primary');
  await mp.waitForTimeout(400);
  ok('11.4 Ajout au téléphone (bouton ✓)', listOf(await tplStore(mp, M.id), 'mardi', M.k.matin).includes('Ajout au téléphone'));
  ok('11.5 Aucune erreur JS (téléphone)', merrs.length === 0, merrs.join(' | '));
  await mctx.close();

  // ═══ 12. Corrections R2 (quitter pendant un enregistrement), R3 (« Réessayer »), R1 / R5 (aperçu) ═══
  const c12 = await browser.newContext({ viewport: { width: 1440, height: 1700 }, serviceWorkers: 'block' });
  const p = await c12.newPage();
  const e12 = await bootPage(p);
  await pinLogin(p, 'kevin', '1111');
  await openTab(p);
  const R = await seedTemplates(p);
  await p.waitForTimeout(400);
  // Instrumentation : messages affichés, appels d'enregistrement, réseau simulé.
  //  normal | hold (retenu puis réussi) | hold-fail (retenu puis échec réel) | fail (échec réel) | lost (écrit, réponse perdue)
  await ev(p, () => {
    window.__toasts = []; const t0 = MX.toast; MX.toast = function (m, e) { window.__toasts.push((e ? 'E:' : 'I:') + m); return t0.apply(this, arguments); };
    window.__calls = 0; const u0 = MX.DB.updateWeekTemplateMission; MX.DB.updateWeekTemplateMission = function () { window.__calls++; return u0.apply(this, arguments); };
    const db = window.__mockDb; const tx0 = db.runTransaction; window.__mode = 'normal'; window.__held = [];
    const off = () => Promise.reject(Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable' }));
    db.runTransaction = function (fn) {
      const self = this, m = window.__mode;
      if (m === 'fail') return off();
      if (m === 'lost') return tx0.call(self, fn).then(off);
      if (m === 'hold' || m === 'hold-fail') return new Promise((res, rej) => { window.__held.push(() => (m === 'hold' ? res(tx0.call(self, fn)) : off().catch(rej))); });
      return tx0.call(self, fn);
    };
    window.__releaseAll = () => { const h = window.__held; window.__held = []; h.forEach(f => f()); return h.length; };
  });
  const st = () => ev(p, () => MX.Pages.WeekTpl._v2State());
  const toasts = () => ev(p, () => window.__toasts.slice());
  const mode = (m) => ev(p, (x) => { window.__mode = x; }, m);
  const openEd = async () => { await p.click('.wt-card[data-tpl="' + R.id + '"] button:has-text("Modifier")'); await p.waitForTimeout(400); };
  const back = async () => { await p.click('#wt2-root .wt-ed-top button:has-text("Retour")'); await p.waitForTimeout(300); };
  const count = (doc, day, key, text) => listOf(doc, day, key).filter(x => x === text).length;
  await openEd();

  // R2-1 : plusieurs enregistrements en cours, l'éditeur est quitté, puis ils RÉUSSISSENT.
  await mode('hold');
  await addViaUi(p, 'lundi', R.k.matin, 'R2 tâche A');
  await addViaUi(p, 'lundi', R.k.matin, 'R2 tâche B');
  const s1 = await st();
  ok('12.1 Deux enregistrements en cours avant de quitter', s1.pending.filter(x => /:saving$/.test(x)).length === 2, JSON.stringify(s1.pending));
  await back();
  const left = await ev(p, () => ({ list: !!document.querySelector('.wt-card'), editor: !!document.getElementById('wt2-root'), modal: !!(document.getElementById('modal-bg') && getComputedStyle(document.getElementById('modal-bg')).display !== 'none' && /Quitter/.test(document.getElementById('modal-bg').textContent)) }));
  ok('12.2 R2 Quitter pendant l\'enregistrement : aucune fausse alerte « perdue », retour direct à la liste, message « se termine en arrière-plan »', left.list && !left.editor && !left.modal && (await toasts()).some(x => /^I:Enregistrement en cours/.test(x)), JSON.stringify(left));
  await mode('normal');
  await ev(p, () => window.__releaseAll());
  await p.waitForTimeout(900);
  let d12 = await tplStore(p, R.id);
  ok('12.3 R2 Les enregistrements se terminent après la fermeture : A et B enregistrées une seule fois', count(d12, 'lundi', R.k.matin, 'R2 tâche A') === 1 && count(d12, 'lundi', R.k.matin, 'R2 tâche B') === 1);
  ok('12.4 R2 Aucun faux échec signalé, aucune erreur JS', !(await toasts()).some(x => /^E:/.test(x)) && e12.length === 0, (await toasts()).join(' | ') + ' ' + e12.join(' | '));
  await openEd();
  const s2 = await st();
  ok('12.5 R2 Retour dans l\'éditeur après la fin : tâches affichées normalement, aucun état en attente ni bandeau d\'erreur', s2.pending.length === 0 && !(await p.isVisible('#wt2-error')) && (await texts(p, 'lundi', R.k.matin)).filter(x => /^R2 tâche [AB]$/.test(x)).length === 2, JSON.stringify(s2));

  // R2-2 : l'éditeur est quitté, puis l'enregistrement ÉCHOUE réellement.
  await mode('hold-fail');
  await addViaUi(p, 'mardi', R.k.soir, 'R2 tâche C');
  await back();
  await ev(p, () => window.__releaseAll());
  await p.waitForTimeout(600);
  const t3 = await toasts();
  ok('12.6 R2 Échec réel après fermeture : message clair (non enregistrée, semaine type nommée, rouvrir pour réessayer)', t3.some(x => /^E:Modification NON enregistrée \(semaine type « Semaine type »\).*rouvrez/.test(x)), t3.join(' | '));
  ok('12.7 R2 Rien d\'enregistré, aucune erreur JS après la fermeture', count(await tplStore(p, R.id), 'mardi', R.k.soir, 'R2 tâche C') === 0 && e12.length === 0, e12.join(' | '));
  await openEd();
  const rowC = await ev(p, (sel) => (document.querySelector(sel + ' .wt2-task.is-error') || {}).textContent || '', card('mardi', R.k.soir));
  ok('12.8 R2 Au retour : la tâche est marquée « Non enregistrée » avec « Réessayer », bandeau affiché', /R2 tâche C/.test(rowC) && /Non enregistrée/.test(rowC) && /Réessayer/.test(rowC) && await p.isVisible('#wt2-error'));

  // R3-1 : double clic rapide sur « Réessayer » -> UN seul nouvel essai, état « Enregistrement… ».
  await mode('hold');
  const calls0 = await ev(p, () => window.__calls);
  await p.dblclick(card('mardi', R.k.soir) + ' .wt2-task.is-error button:has-text("Réessayer")');
  await ev(p, () => { const k = Object.keys(MX.Pages.WeekTpl._v2State().pending.reduce((a, x) => { a[x.replace(/:[a-z]+$/, '')] = 1; return a; }, {}))[0]; MX.Pages.WeekTpl._v2Retry(k); MX.Pages.WeekTpl._v2Retry(k); });
  await p.waitForTimeout(200);
  const savingRow = await ev(p, (sel) => (document.querySelector(sel + ' .wt2-task.is-saving') || {}).textContent || '', card('mardi', R.k.soir));
  ok('12.9 R3 Double clic (et clics répétés) sur « Réessayer » : un seul nouvel essai lancé', (await ev(p, () => window.__calls)) === calls0 + 1, 'appels=' + ((await ev(p, () => window.__calls)) - calls0));
  ok('12.10 R3 Pendant le nouvel essai : état « Enregistrement… » visible, plus de bouton « Réessayer »', /Enregistrement/.test(savingRow) && !/Réessayer/.test(savingRow), savingRow);
  await mode('normal');
  await ev(p, () => window.__releaseAll());
  await p.waitForTimeout(600);
  ok('12.11 R3 Réessayer simple : enregistrée UNE fois, bandeau effacé', count(await tplStore(p, R.id), 'mardi', R.k.soir, 'R2 tâche C') === 1 && !(await p.isVisible('#wt2-error')));

  // R3-2 : suppression qui a RÉUSSI mais dont la réponse a été perdue, puis « Réessayer ».
  d12 = await tplStore(p, R.id);
  const idA = d12.days.lundi[R.k.matin].missions.find(m => m.text === 'R2 tâche A').id;
  const idB = d12.days.lundi[R.k.matin].missions.find(m => m.text === 'R2 tâche B').id;
  await mode('lost');
  await p.click('.wt2-task[data-mid="' + idA + '"] .wt2-more');
  await p.click('.wt2-task[data-mid="' + idA + '"] button[title="Supprimer"]');
  await p.waitForTimeout(150);
  await p.click('#m-actions .modal-btn.confirm');
  await p.waitForTimeout(500);
  const orphan = await ev(p, () => (document.querySelector('#wt2-error .wt2-err-item') || {}).textContent || '');
  ok('12.12 R3 Suppression à la réponse perdue : échec affiché avec « Réessayer » dans le bandeau (la tâche n\'est plus visible)', /Suppression de « R2 tâche A »/.test(orphan) && /Réessayer/.test(orphan), orphan);
  await mode('normal');
  const vDel = (await tplStore(p, R.id)).version;
  await p.click('#wt2-error .wt2-err-item button:has-text("Réessayer")');
  await p.waitForTimeout(500);
  d12 = await tplStore(p, R.id);
  ok('12.13 R3 « Réessayer » d\'une suppression déjà faite : « Déjà enregistrée », aucune 2e écriture, B intacte', (await toasts()).some(x => /^I:Déjà enregistrée/.test(x)) && d12.version === vDel && count(d12, 'lundi', R.k.matin, 'R2 tâche A') === 0 && count(d12, 'lundi', R.k.matin, 'R2 tâche B') === 1 && !(await p.isVisible('#wt2-error')));

  // R3-3 : modification en échec réel puis réussie ; modification à la réponse perdue.
  const editB = async (txt) => { await p.click('.wt2-task[data-mid="' + idB + '"] .wt2-more'); await p.click('.wt2-task[data-mid="' + idB + '"] button[title="Modifier"]'); await p.fill('#wt2-edit-input', txt); await p.press('#wt2-edit-input', 'Enter'); await p.waitForTimeout(400); };
  await mode('fail');
  await editB('R2 tâche B modifiée');
  const rowB = await ev(p, (id) => (document.querySelector('.wt2-task[data-mid="' + id + '"]') || {}).textContent || '', idB);
  ok('12.14 R3 Modification en échec : « Non enregistré » + « Réessayer » sur la tâche, rien d\'enregistré', /Non enregistré/.test(rowB) && /Réessayer/.test(rowB) && count(await tplStore(p, R.id), 'lundi', R.k.matin, 'R2 tâche B') === 1);
  await mode('normal');
  await p.click('.wt2-task[data-mid="' + idB + '"] button:has-text("Réessayer")');
  await p.waitForTimeout(500);
  ok('12.15 R3 Modification réussie après un premier échec', count(await tplStore(p, R.id), 'lundi', R.k.matin, 'R2 tâche B modifiée') === 1 && !(await p.isVisible('#wt2-error')));
  await p.waitForTimeout(1300);
  await mode('lost');
  await editB('R2 tâche B v3');
  await mode('normal');
  const vEd = (await tplStore(p, R.id)).version;
  await p.click('.wt2-task[data-mid="' + idB + '"] button:has-text("Réessayer")');
  await p.waitForTimeout(500);
  ok('12.16 R3 Modification à la réponse perdue puis « Réessayer » : « Déjà enregistrée », aucune 2e écriture', (await toasts()).filter(x => /^I:Déjà enregistrée/.test(x)).length === 2 && (await tplStore(p, R.id)).version === vEd && count(await tplStore(p, R.id), 'lundi', R.k.matin, 'R2 tâche B v3') === 1);

  // R3-4 : deux opérations différentes en échec, relancées séparément.
  await p.waitForTimeout(1300);
  await mode('fail');
  await addViaUi(p, 'mercredi', R.k.soir, 'R3 tâche X');
  await p.click(card('jeudi', R.k.journee) + ' .wt-switch span');
  await p.waitForTimeout(400);
  const s4 = await st();
  ok('12.17 R3 Deux opérations différentes en échec : deux états distincts, l\'activation du poste listée dans le bandeau', s4.pending.filter(x => /:error$/.test(x)).length === 2 && /Activation \/ désactivation d'un poste/.test(await p.textContent('#wt2-error')), JSON.stringify(s4.pending));
  await mode('normal');
  await p.click(card('mercredi', R.k.soir) + ' .wt2-task.is-error button:has-text("Réessayer")');
  await p.waitForTimeout(500);
  d12 = await tplStore(p, R.id);
  ok('12.18 R3 Relancer l\'une n\'affecte pas l\'autre (ajout enregistré, activation toujours en échec)', count(d12, 'mercredi', R.k.soir, 'R3 tâche X') === 1 && d12.days.jeudi[R.k.journee].active === true && (await st()).pending.filter(x => /:error$/.test(x)).length === 1);
  await p.click('#wt2-error .wt2-err-item button:has-text("Réessayer")');
  await p.waitForTimeout(500);
  d12 = await tplStore(p, R.id);
  ok('12.19 R3 Puis l\'autre : poste désactivé, plus aucune erreur', d12.days.jeudi[R.k.journee].active === false && !(await p.isVisible('#wt2-error')));
  const allTexts = [];
  d12.columns.forEach(c => { if (c.role === 'jfl') (c.missions || []).forEach(m => allTexts.push(m.id)); });
  Object.keys(d12.days).forEach(dd => Object.keys(d12.days[dd]).forEach(k => (d12.days[dd][k].missions || []).forEach(m => allTexts.push(m.id))));
  ok('12.20 Aucun doublon dans la semaine type (identifiants uniques, tâches de test une seule fois)', new Set(allTexts).size === allTexts.length && ['R2 tâche B v3', 'R2 tâche C', 'R3 tâche X'].every(x => JSON.stringify(d12).split('"' + x + '"').length === 2));

  // R2-3 : changement de session pendant un enregistrement : aucune erreur, aucune fuite d'état.
  await p.waitForTimeout(1300);
  await mode('hold');
  const errToasts0 = (await toasts()).filter(x => /^E:/.test(x)).length;
  await addViaUi(p, 'vendredi', R.k.matin, 'R2 session');
  await ev(p, () => window.dispatchEvent(new Event('mx:session-changed')));
  await mode('normal');
  await ev(p, () => window.__releaseAll());
  await p.waitForTimeout(600);
  const s5 = await st();
  ok('12.21 R2 Changement de session pendant un enregistrement : aucune erreur JS, aucun état conservé pour la session suivante', e12.length === 0 && s5.stores.length === 0 && s5.pending.length === 0 && (await toasts()).filter(x => /^E:/.test(x)).length === errToasts0, JSON.stringify(s5) + ' ' + e12.join(' | '));

  // R1 / R5 : aperçu d'une semaine préparée par la V2 dont un poste est TERMINÉ.
  await openTab(p);   // l'onglet recharge la liste (même responsable)
  const wk5 = await ev(p, async (a) => {
    const m = MX.mondayOfWeekKey(MX.weekKeyOf(new Date())); m.setDate(m.getDate() + 21); const wk = MX.weekKeyOf(m);
    await MX.DB.applyWeekTemplateToWeek(wk, 'x', a.id, {}, 'Kevin');
    const l = window.__mockDb._debugStore.week_slots[wk].days.mercredi; const inst = l.find(i => i.name === 'Matin');
    await MX.DB.setWeekSlotAssignee(wk, 'mercredi', inst.id, 'jordan', 'Jordan', 'Kevin');
    for (const t of inst.tasks) await MX.DB.setWeekSlotTaskDone(wk, 'mercredi', inst.id, t.id, true, 'Jordan');
    await MX.DB.updateWeekTemplateMission(a.id, { type: 'add', dayId: 'mercredi', colKey: a.k.matin, text: 'R5 nouvelle mission' }, 'Kevin');
    return wk;
  }, R);
  await p.waitForTimeout(300);
  const slots5 = await snap(p, 'week_slots');
  await ev(p, (a) => MX.Pages.WeekTpl.openApply(a.id, a.wk), { id: R.id, wk: wk5 });
  await p.waitForTimeout(700);
  const pv5 = await ev(p, () => ({ info: (document.querySelector('.wt-pv-info[data-info="reopened"]') || {}).textContent || '', alert: (document.querySelector('.wt-alert[data-info="reopened"]') || {}).textContent || '', row: (document.querySelector('.wt-pv-row[data-action="complete"]') || {}).textContent || '' }));
  await shot(p, '10-apercu-poste-termine');
  ok('12.22 R5 Aperçu : poste terminé signalé « repassera en cours », coches et technicien conservés', /repassera « en cours »/.test(pv5.info) && /restent cochées/.test(pv5.info) && /R5 nouvelle mission/.test(pv5.row) && /Jordan/.test(pv5.row) && /repassera « en cours »/.test(pv5.alert), JSON.stringify(pv5));
  ok('12.23 L\'aperçu n\'écrit rien', slots5 === await snap(p, 'week_slots'));
  ok('12.24 Aucune erreur JS (corrections R1/R2/R3/R5)', e12.length === 0, e12.join(' | '));
  await c12.close();

  await browser.close();
  console.log('\n' + (failures ? failures + ' ÉCHEC(S)' : 'TOUS LES TESTS PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
