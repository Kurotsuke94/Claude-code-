// Tests Playwright (mock-firebase.js, AUCUNE base réelle) — HORAIRES
// PERSONNALISÉS dans la page CHECKLIST (assets/js/pages/checklist.js).
// Les postes du jour sont produits par la VRAIE fonction « Appliquer »
// (applyWeekTemplateToWeek, sur une semaine future ordinaire), puis recopiés
// tels quels sur le jour courant de la semaine en cours. Couvre : nom,
// horaires, couleur, missions ; affectation d'un technicien (même fonction
// que Gestion semaine tech) ; vue responsable et vue technicien ; coche,
// progression et enregistrement ; postes classiques inchangés ; une
// checklist par poste (jamais partagée).
const path = require('path');
const { chromium } = require('/opt/node22/lib/node_modules/playwright');
const BASE = 'http://127.0.0.1:8811';
const MOCK_FB = path.join(__dirname, 'mock-firebase.js');
const SEED = path.join(__dirname, 'gst_seed.js');

let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label + (extra ? ' — ' + extra : '')); }
async function blockRealFirebase(page) {
  await page.route('**://*.gstatic.com/**', r => r.abort());
  await page.route('**://*.googleapis.com/**', r => r.abort());
}
async function assertMockFirebase(page) {
  const mockActive = await page.evaluate(() => !!(window.__mockDb && window.__mockDb._debugStore && window.firebase && typeof window.firebase.firestore === 'function' && window.firebase.firestore() === window.__mockDb));
  if (!mockActive) { console.error('\nERREUR ENVIRONNEMENT : mock-firebase inactif — test interrompu.'); process.exit(1); }
}
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (180s) — le process est arrêté de force.'); process.exit(1); }, 180000);
async function bootPage(page) {
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.addInitScript({ path: MOCK_FB });
  await page.addInitScript({ path: SEED });
  await page.addInitScript({ content: "document.addEventListener('DOMContentLoaded',function(){var s=document.createElement('style');s.textContent='#ver-modal-overlay{display:none!important}';document.head.appendChild(s);});" });
  await blockRealFirebase(page);
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await assertMockFirebase(page);
  await page.waitForTimeout(1800);
  await page.evaluate(async () => { await window.__seedGst(); });
  await page.waitForTimeout(400);
  await page.evaluate(() => { const o = document.getElementById('ver-modal-overlay'); if (o) o.remove(); });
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
const groups = (page) => ev(page, () => Array.from(document.querySelectorAll('.cl-ws-sg')).map(g => ({
  name: g.querySelector('.cl-ws-sg-lbl').childNodes[0].textContent.trim(),
  time: (g.querySelector('.cl-ws-sg-time') || {}).textContent || '',
  color: g.querySelector('.cl-ws-sg-ico').getAttribute('style') || '',
  sub: g.querySelector('.cl-ws-sg-sub').textContent.trim(),
  pct: g.querySelector('.cl-ws-sg-pct').textContent.trim(),
  asg: (g.querySelector('.cl-ws-asgn-chip') || {}).textContent || (/Non assigné/.test(g.textContent) ? 'Non assigné' : ''),
  tasks: Array.from(g.querySelectorAll('.cl-ws-tr-text')).map(t => t.textContent.trim()),
})));

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 1000 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = await bootPage(page);
  await pinLogin(page, 'sophie', '9999');   // responsable

  // Semaine type V2 + horaire « Rose » (prévu tous les jours, jours fériés compris) ;
  // postes produits par « Appliquer » sur une semaine future ordinaire.
  const S = await ev(page, async () => {
    const store = window.__mockDb._debugStore;
    const shifts = Object.entries(store.shift_templates).map(([id, d]) => Object.assign({ id }, d));
    const seed = s => shifts.find(x => x.isDefaultSeed === s);
    const jflId = await MX.DB.addShiftTemplate({ name: 'Week-end et JFL', icon: '⭐', color: '#EF4444', start: '13:00', end: '21:33', active: true, tasks: [] });
    const tpl = MX.DB.buildWeekTemplateV2({ matin: seed('matin'), journee: seed('journee'), soir: seed('soir'), jfl: Object.assign({ id: jflId }, store.shift_templates[jflId]) },
      { matin: { color: '#FDE047', start: '08:00', end: '16:33' }, journee: { color: '#9CA3AF', start: '10:00', end: '18:33' }, soir: { name: 'Soir', color: '#EF4444', start: '13:00', end: '21:33' }, jfl: { name: 'Soir week/JFL', color: '#F97316', start: '13:00', end: '21:33' } },
      { name: 'Semaine type' });
    const id = await MX.DB.addWeekTemplate(tpl, 'Sophie');
    const k = {}; tpl.columns.forEach(c => { k[c.role] = c.key; });
    const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
    const op = o => MX.DB.updateWeekTemplateMission(id, o, 'Sophie');
    await op({ type: 'addColumn', colKey: 'rose', name: 'Rose', start: '11:00', end: '19:33', color: '#EC4899', days: DAYS, holidays: true });
    for (const d of DAYS) {
      for (const text of ['Contrôle piscine', 'Ronde parking', 'Relevé chaudière']) await op({ type: 'add', dayId: d, colKey: 'rose', text });
      if (d !== 'samedi' && d !== 'dimanche') await op({ type: 'add', dayId: d, colKey: k.matin, text: 'Prendre la permanence' });
    }
    await op({ type: 'add', dayId: 'samedi', colKey: k.jfl, text: 'Permanence week-end' });
    const todayId = MX.todayId();
    const cur = MX.weekKeyOf(new Date());
    // Semaine future SANS jour férié (postes classiques et Rose tous créés).
    let fut = null;
    for (let i = 3; i < 60 && !fut; i++) { const m = MX.mondayOfWeekKey(cur); m.setDate(m.getDate() + 7 * i); const wk = MX.weekKeyOf(m); if (!DAYS.some(d => MX.DB.frHolidayOf(MX.dateForWeekDay(wk, d)))) fut = wk; }
    const res = await MX.DB.applyWeekTemplateToWeek(fut, 'x', id, {}, 'Sophie');
    const posts = JSON.parse(JSON.stringify(store.week_slots[fut].days[todayId]));
    // Recopie, telle quelle, sur le jour courant de la semaine en cours.
    await window.__mockDb.collection('week_slots').doc(cur).set({ weekKey: cur, weekLabel: 'Semaine en cours', days: { [todayId]: posts } }, { merge: true });
    return { id, k, todayId, cur, fut, written: res.written, posts: posts.map(p => ({ id: p.id, name: p.name, role: p.role, templateId: p.templateId, n: p.tasks.length })) };
  });
  const rose = S.posts.find(p => p.role === 'custom');
  ok('0.1 « Appliquer » produit un poste Rose (rôle custom, source stable) et les postes classiques du jour', S.written && rose && rose.templateId === 'custom:rose' && rose.n === 3 && S.posts.some(p => p.role !== 'custom'), JSON.stringify(S.posts.map(p => p.name)));

  // ═══ 1. Vue responsable ═══
  await ev(page, (d) => MX.showPage(d), S.todayId);
  await page.waitForTimeout(600);
  let G = await groups(page);
  const gR = G.find(g => g.name === 'Rose');
  ok('1.1 Checklist : poste « Rose » affiché', !!gR, G.map(g => g.name).join(','));
  ok('1.2 Horaires 11:00 – 19:33 et couleur rose', gR && gR.time.replace(/\s+/g, ' ').trim() === '11:00 – 19:33' && /#EC4899/i.test(gR.color), gR && (gR.time + ' ' + gR.color));
  ok('1.3 Missions de Rose affichées dans l\'ordre du modèle', gR && gR.tasks.join('|') === 'Contrôle piscine|Ronde parking|Relevé chaudière');
  ok('1.4 Non assigné au départ ; 0/3 tâches', gR && gR.asg === 'Non assigné' && gR.sub === '0/3 tâches' && gR.pct === '0%');
  const classic = G.filter(g => g.name !== 'Rose');
  ok('1.5 Postes classiques toujours affichés à côté (une carte chacun)', classic.length === S.posts.length - 1 && classic.every(g => S.posts.some(p => p.name === g.name)), classic.map(g => g.name).join(','));

  // Affectation (fonction utilisée par Gestion semaine tech, source unique d'écriture).
  await ev(page, async (a) => { await MX.DB.setWeekSlotAssignee(a.cur, a.day, a.id, 'jordan', 'Jordan', 'Sophie'); }, { cur: S.cur, day: S.todayId, id: rose.id });
  await page.waitForTimeout(500);
  await ev(page, (d) => MX.showPage(d), S.todayId);
  await page.waitForTimeout(500);
  G = await groups(page);
  ok('1.6 Technicien affecté à Rose (Jordan) affiché sur la checklist', G.find(g => g.name === 'Rose').asg === 'Jordan');
  const otherAsg = G.filter(g => g.name !== 'Rose').every(g => g.asg !== 'Jordan');
  ok('1.7 Affectation propre à Rose : aucun poste classique attribué à Jordan', otherAsg);

  // ═══ 2. Vue technicien (Jordan) : coche, progression, enregistrement ═══
  const ctxT = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const pt = await ctxT.newPage();
  const errsT = await bootPage(pt);
  // Même base que la session responsable : recopie des données (mock en mémoire par page).
  const dump = await ev(page, () => JSON.stringify({ week_templates: window.__mockDb._debugStore.week_templates, week_slots: window.__mockDb._debugStore.week_slots }));
  await ev(pt, async (j) => { const d = JSON.parse(j); for (const c of Object.keys(d)) for (const id of Object.keys(d[c])) await window.__mockDb.collection(c).doc(id).set(d[c][id]); }, dump);
  await pinLogin(pt, 'jordan', '2222');
  await ev(pt, (d) => MX.showPage(d), S.todayId);
  await pt.waitForTimeout(700);
  let GT = await groups(pt);
  ok('2.1 Jordan (technicien) voit Rose, son poste, et uniquement lui', GT.length === 1 && GT[0].name === 'Rose', GT.map(g => g.name).join(','));
  const firstTask = await ev(pt, () => document.querySelector('.cl-ws-sg .cl-ws-tr').id);
  await pt.click('#' + firstTask);
  await pt.waitForTimeout(300);
  await pt.click('.cl-ws-btn-validate');
  await pt.waitForTimeout(600);
  const saved = await ev(pt, (a) => { const w = window.__mockDb._debugStore.week_slots[a.cur]; const i = w.days[a.day].find(x => x.id === a.id); return i.tasks.map(t => t.text + ':' + !!t.done).join('|'); }, { cur: S.cur, day: S.todayId, id: rose.id });
  ok('2.2 Coche de « Contrôle piscine » enregistrée sur le poste Rose', saved === 'Contrôle piscine:true|Ronde parking:false|Relevé chaudière:false', saved);
  await ev(pt, (d) => MX.showPage(d), S.todayId);
  await pt.waitForTimeout(500);
  GT = await groups(pt);
  ok('2.3 Progression : 1/3 tâches, 33 %', GT[0].sub === '1/3 tâches' && GT[0].pct === '33%', GT[0].sub + ' ' + GT[0].pct);
  const others = await ev(pt, (a) => { const w = window.__mockDb._debugStore.week_slots[a.cur]; return w.days[a.day].filter(x => x.id !== a.id).every(i => i.tasks.every(t => !t.done) && !i.userId); }, { cur: S.cur, day: S.todayId, id: rose.id });
  ok('2.4 Postes classiques non touchés par la coche (aucune checklist partagée)', others);
  ok('2.5 Téléphone : aucun défilement horizontal', await ev(pt, () => document.documentElement.scrollWidth <= window.innerWidth + 1));

  // ═══ 3. Poste classique : fonctionnement inchangé ═══
  const classicPost = S.posts.find(p => p.role !== 'custom');
  await ev(page, async (a) => { await MX.DB.setWeekSlotAssignee(a.cur, a.day, a.id, 'dorian', 'Dorian', 'Sophie'); }, { cur: S.cur, day: S.todayId, id: classicPost.id });
  await ev(page, (d) => MX.showPage(d), S.todayId);
  await page.waitForTimeout(500);
  const cid = await ev(page, (name) => { const g = Array.from(document.querySelectorAll('.cl-ws-sg')).find(x => x.querySelector('.cl-ws-sg-lbl').childNodes[0].textContent.trim() === name); return g && g.querySelector('.cl-ws-tr') ? g.querySelector('.cl-ws-tr').id : null; }, classicPost.name);
  if (cid) { await page.click('#' + cid); await page.waitForTimeout(300); await page.click('.cl-ws-btn-validate'); await page.waitForTimeout(600); }
  const cSaved = await ev(page, (a) => { const i = window.__mockDb._debugStore.week_slots[a.cur].days[a.day].find(x => x.id === a.id); return { user: i.userName, done: i.tasks.filter(t => t.done).length, n: i.tasks.length }; }, { cur: S.cur, day: S.todayId, id: classicPost.id });
  ok('3.1 Poste classique « ' + classicPost.name + ' » : affectation et coche enregistrées comme avant', !!cid && cSaved.user === 'Dorian' && cSaved.done === 1, JSON.stringify(cSaved));
  G = await groups(page);
  const gC = G.find(g => g.name === classicPost.name);
  ok('3.2 Progression du poste classique mise à jour (1/' + cSaved.n + ')', gC && gC.sub === '1/' + cSaved.n + ' tâches');
  ok('3.3 Aucune erreur JS (responsable et technicien)', errs.length === 0 && errsT.length === 0, errs.concat(errsT).join(' | '));
  await browser.close();
  console.log('\n' + (failures ? failures + ' ÉCHEC(S)' : 'TOUS LES TESTS PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
