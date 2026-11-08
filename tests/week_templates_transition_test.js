// Tests Playwright (mock-firebase.js, AUCUNE base réelle) du CORRECTIF DE
// TRANSITION du bouton « Appliquer » des semaines types (assets/js/db.js) :
//  1. Jours fériés nationaux français calculés (Pâques et dates mobiles) —
//     comparés à des listes de référence écrites à la main ; Alsace-Moselle
//     non activée.
//  2. Jour férié (quel que soit le jour) : uniquement Soir week/JFL, avec la
//     configuration du samedi ; jamais de créneau standard ajouté.
//  3. Anti-doublon par RÔLE : un créneau déjà présent issu d'un modèle supprimé
//     ou d'une variante (« Matin (Lundi) », « Week-end et JFL ») n'est jamais
//     dupliqué.
//  4. Applications répétées (3 fois) : rien de plus ; technicien conservé.
//  5. Semaine passée contenant un jour férié : motifs « passé » prioritaires.
// Semaines testées : trouvées AUTOMATIQUEMENT dans le futur (année suivante et
// au-delà) d'après le calendrier — le test ne dépend pas de la date du jour.
const path = require('path');
const { chromium } = require('playwright');
const BASE = 'http://127.0.0.1:8811';
const MOCK_FB = path.join(__dirname, 'mock-firebase.js');
const SEED = path.join(__dirname, 'gst_seed.js');

let failures = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else console.log('ok   ' + label + (extra ? ' — ' + extra : '')); }

// GARDE-FOU ENVIRONNEMENT (mock-firebase) — voir tests/cta_vc_test.js.
async function blockRealFirebase(page) {
  await page.route('**://*.gstatic.com/**', r => r.abort());
  await page.route('**://*.googleapis.com/**', r => r.abort());
}
async function assertMockFirebase(page) {
  const mockActive = await page.evaluate(() => !!(
    window.__mockDb && window.__mockDb._debugStore &&
    window.firebase && typeof window.firebase.firestore === 'function' &&
    window.firebase.firestore() === window.__mockDb
  ));
  if (!mockActive) {
    console.error('\nERREUR ENVIRONNEMENT : mock-firebase inactif (vrai SDK Firebase chargé depuis gstatic.com ?). Test interrompu.');
    process.exit(1);
  }
}
const _globalTimeout = setTimeout(() => { console.error('\nTIMEOUT GLOBAL (180s) — le process est arrêté de force.'); process.exit(1); }, 180000);

async function bootPage(page) {
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.route('https://api.open-meteo.com/**', r => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ current: { temperature_2m: 8, weather_code: 2 }, daily: { temperature_2m_max: [10], temperature_2m_min: [3] } }) }));
  await page.addInitScript({ path: MOCK_FB });
  await page.addInitScript({ path: SEED });
  await blockRealFirebase(page);
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  await assertMockFirebase(page);
  await page.waitForTimeout(1800);
  await page.evaluate(async () => { await window.__seedGst(); });
  await page.waitForTimeout(400);
  return { pageErrors };
}

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const { pageErrors } = await bootPage(page);
  await page.waitForFunction(() => Object.keys((window.__mockDb._debugStore.shift_templates) || {}).length >= 3, undefined, { timeout: 10000 });
  const ev = (fn, a) => page.evaluate(fn, a);

  // ═══ 1. Calendrier des jours fériés ═══
  const H = await ev(() => {
    const list = y => { const L = []; for (let m = 1; m <= 12; m++) for (let d = 1; d <= 31; d++) { const s = y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0'); if (MX.DB.frHolidayOf(s)) L.push(s.slice(5)); } return L.join(' '); };
    return { y2026: list(2026), y2027: list(2027), y2030: list(2030), name: MX.DB.frHolidayOf('2026-11-11'), none: [MX.DB.frHolidayOf('2026-04-03'), MX.DB.frHolidayOf('2026-12-26'), MX.DB.frHolidayOf('2026-11-12'), MX.DB.frHolidayOf('')].join('') };
  });
  ok('1.1 Jours fériés 2026 (Pâques 05/04)', H.y2026 === '01-01 04-06 05-01 05-08 05-14 05-25 07-14 08-15 11-01 11-11 12-25', H.y2026);
  ok('1.2 Jours fériés 2027 (Pâques 28/03)', H.y2027 === '01-01 03-29 05-01 05-06 05-08 05-17 07-14 08-15 11-01 11-11 12-25', H.y2027);
  ok('1.3 Jours fériés 2030 (Pâques 21/04)', H.y2030 === '01-01 04-22 05-01 05-08 05-30 06-10 07-14 08-15 11-01 11-11 12-25', H.y2030);
  ok('1.4 Libellé : 11/11 = Armistice 1918', H.name === 'Armistice 1918');
  ok('1.5 Ni Vendredi saint, ni 26/12 (Alsace-Moselle non activée), ni jour ordinaire, ni date vide', H.none === '');

  // ═══ Modèle : Matin / Journée / Soir (lun→ven) + Soir week/JFL (sam, dim) ═══
  const T = await ev(async () => {
    const store = window.__mockDb._debugStore;
    const shifts = Object.entries(store.shift_templates).map(([id, d]) => Object.assign({ id }, d));
    const seed = s => shifts.find(x => x.isDefaultSeed === s);
    const jflId = await MX.DB.addShiftTemplate({ name: 'Soir week/JFL', icon: '⭐', color: '#F97316', start: '13:00', end: '21:33', active: true, tasks: [] });
    const jfl = Object.assign({ id: jflId }, store.shift_templates[jflId]);
    const columns = MX.DB.buildWeekTemplateColumns([seed('matin'), seed('journee'), seed('soir'), jfl]);
    const [cM, cJ, cS, cW] = columns;
    const days = MX.DB.emptyWeekTemplateDays(columns);
    ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi'].forEach(d => {
      days[d][cM.key] = { active: true, missions: [{ text: 'Matin ' + d + ' 1' }, { text: 'Matin ' + d + ' 2' }] };
      days[d][cJ.key] = { active: true, missions: [{ text: 'Journée ' + d }] };
      days[d][cS.key] = { active: true, missions: [{ text: 'Soir ' + d + ' 1' }, { text: 'Soir ' + d + ' 2' }, { text: 'Soir ' + d + ' 3' }] };
    });
    ['samedi', 'dimanche'].forEach(d => { days[d][cW.key] = { active: true, missions: [1, 2, 3, 4].map(i => ({ text: 'JFL ' + i })) }; });
    const id = await MX.DB.addWeekTemplate({ name: 'Référence [TEST]', columns, days }, 'Kevin');
    return { id, src: { matin: cM.sourceShiftTemplateId, journee: cJ.sourceShiftTemplateId, soir: cS.sourceShiftTemplateId, jfl: jflId } };
  });

  // Semaines de test, trouvées dans le calendrier à partir de l'année prochaine.
  const W = await ev(() => {
    const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
    const start = new Date(new Date().getFullYear() + 1, 0, 5, 12);
    const out = {};
    for (let i = 0; i < 52 * 6; i++) {
      const d = new Date(start); d.setDate(d.getDate() + 7 * i);
      const wk = MX.weekKeyOf(d);
      const hol = DAYS.map(x => !!MX.DB.frHolidayOf(MX.dateForWeekDay(wk, x)));
      const wd = hol.slice(0, 5).filter(Boolean).length;
      if (!out.ordinary && !hol.some(Boolean)) out.ordinary = wk;
      if (!out.ordinary2 && out.ordinary && wk !== out.ordinary && !hol.some(Boolean)) out.ordinary2 = wk;
      if (!out.weekday && wd === 1 && !hol[5] && !hol[6]) out.weekday = { wk, day: DAYS[hol.indexOf(true)] };
      // Semaine « héritée » : férié un autre jour que le lundi (le lundi porte les techniciens du test 5.3).
      if (!out.legacy && wd === 1 && !hol[0] && !hol[5] && !hol[6] && out.weekday && wk !== out.weekday.wk) out.legacy = { wk, day: DAYS[hol.indexOf(true)] };
      if (!out.multi && wd >= 2) out.multi = { wk, days: DAYS.filter((x, k) => hol[k]) };
      if (!out.multi && wd >= 1 && (hol[5] || hol[6])) out.multi = { wk, days: DAYS.filter((x, k) => hol[k]) };
      if (!out.sat && hol[5]) out.sat = wk;
      if (!out.sun && hol[6]) out.sun = wk;
    }
    return out;
  });
  ok('2.0 Semaines de test trouvées dans le calendrier', !!(W.ordinary && W.ordinary2 && W.weekday && W.legacy && W.multi && W.sat && W.sun), JSON.stringify(W));

  const apply = (wk) => ev(async (a) => { const r = await MX.DB.applyWeekTemplateToWeek(a.wk, 'x', a.id, {}, 'Kevin'); return { written: r.written, add: r.counts.add, holiday: r.items.filter(i => i.reason === 'holiday').length }; }, { wk, id: T.id });
  const shape = (wk) => ev((w) => {
    const d = (window.__mockDb._debugStore.week_slots[w] || { days: {} }).days || {};
    return ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'].map(x => (d[x] || []).map(i => i.name + ':' + (i.tasks || []).length).join('+') || '-').join(' | ');
  }, wk);
  const STD = { lundi: 'Matin:2+Journée:1+Soir:3', mardi: 'Matin:2+Journée:1+Soir:3', mercredi: 'Matin:2+Journée:1+Soir:3', jeudi: 'Matin:2+Journée:1+Soir:3', vendredi: 'Matin:2+Journée:1+Soir:3', samedi: 'Soir week/JFL:4', dimanche: 'Soir week/JFL:4' };
  const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
  const expected = (holDays) => DAYS.map(d => holDays.includes(d) ? 'Soir week/JFL:4' : STD[d]).join(' | ');
  const repeatTwice = async (wk, first) => { const r2 = await apply(wk); const r3 = await apply(wk); return r2.written === false && r3.written === false && (await shape(wk)) === first; };

  // ═══ 2. Semaine ordinaire (week-end compris) ═══
  let r = await apply(W.ordinary);
  let s = await shape(W.ordinary);
  ok('2.1 Semaine ordinaire ' + W.ordinary + ' : 17 créneaux, Soir week/JFL sam/dim', r.written && r.add === 17 && s === expected([]), s);
  ok('2.2 Semaine ordinaire : 2e et 3e application → rien d\'écrit, aucun doublon', await repeatTwice(W.ordinary, s));

  // ═══ 3. Jour férié en semaine ═══
  r = await apply(W.weekday.wk);
  s = await shape(W.weekday.wk);
  ok('3.1 Férié ' + W.weekday.day + ' (' + W.weekday.wk + ') : uniquement Soir week/JFL ce jour-là, 3 standards ignorés « jour férié »', r.holiday === 3 && s === expected([W.weekday.day]), s);
  ok('3.2 Férié en semaine : 2e et 3e application → aucun doublon', await repeatTwice(W.weekday.wk, s));

  // ═══ 4. Plusieurs jours fériés / samedi / dimanche ═══
  r = await apply(W.multi.wk);
  s = await shape(W.multi.wk);
  ok('4.1 Plusieurs fériés (' + W.multi.wk + ' : ' + W.multi.days.join(', ') + ') : Soir week/JFL seul chacun de ces jours', s === expected(W.multi.days), s);
  ok('4.2 Plusieurs fériés : 2e et 3e application → aucun doublon', await repeatTwice(W.multi.wk, s));
  for (const [k, lbl] of [['sat', 'samedi'], ['sun', 'dimanche']]) {
    await apply(W[k]);
    const sh = await shape(W[k]);
    const dd = sh.split(' | ');
    ok('4.3 Férié un ' + lbl + ' (' + W[k] + ') : un seul Soir week/JFL ce jour-là', dd[DAYS.indexOf(lbl)] === 'Soir week/JFL:4', sh);
    ok('4.4 Férié un ' + lbl + ' : 2e et 3e application → aucun doublon', await repeatTwice(W[k], sh));
  }

  // ═══ 5. Créneaux existants « hérités » (cas S46) : reconnus par leur rôle ═══
  const inst = (name, tpl, user, nTasks, prefix) => ({ id: prefix + '-' + name.replace(/\W+/g, ''), templateId: tpl, name, icon: '', color: '#6B7280', start: '', end: '',
    userId: user || null, userName: user || '', order: 0, tasks: Array.from({ length: nTasks }, (x, i) => ({ id: prefix + '-t' + i, text: 'Existante ' + i, order: i, done: false })) });
  const legacyDays = {};
  DAYS.slice(0, 5).forEach((d, k) => {
    legacyDays[d] = k === 0
      ? [inst('Matin (Lundi)', 'modele-supprime-1', 'bryan', 6, d + 'a'), inst('Journée (le lundi)', 'modele-supprime-2', 'jordan', 6, d + 'b'), inst('Soir (Lundi)', 'modele-supprime-3', 'kevin', 8, d + 'c')]
      : [inst('Matin', T.src.matin, null, 5, d + 'a'), inst('Journée', T.src.journee, null, 5, d + 'b'), inst('Soir', 'demo-soir-supprime', null, 8, d + 'c')];
  });
  legacyDays[W.legacy.day] = [inst('Soir week/JFL', T.src.jfl, null, 12, 'h')];
  legacyDays.samedi = [inst('Week-end et JFL', 'ancien-weekend', null, 12, 'sa')];
  legacyDays.dimanche = [inst('Week-end et JFL', 'ancien-weekend', null, 12, 'di')];
  await ev(async (a) => { await window.__mockDb.collection('week_slots').doc(a.wk).set({ weekKey: a.wk, weekLabel: 'x', days: a.days }); }, { wk: W.legacy.wk, days: legacyDays });
  const before = await ev((w) => JSON.stringify(window.__mockDb._debugStore.week_slots[w].days), W.legacy.wk);
  const pv = await ev(async (a) => {
    const raw = window.__mockDb._debugStore.week_templates[a.id];
    const tpl = MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(raw)));
    return MX.DB.previewWeekTemplateApplication(window.__mockDb._debugStore.week_slots[a.wk], tpl, a.wk, {}).items.filter(i => i.action === 'add').map(i => i.dayId + ' ' + i.columnName);
  }, { wk: W.legacy.wk, id: T.id });
  ok('5.1 Créneaux hérités (variantes, modèles supprimés, « Week-end et JFL ») : 0 créneau à créer', pv.length === 0, pv.join(', '));
  r = await apply(W.legacy.wk);
  ok('5.2 « Appliquer » n\'écrit rien et ne modifie aucune donnée existante', r.written === false && before === await ev((w) => JSON.stringify(window.__mockDb._debugStore.week_slots[w].days), W.legacy.wk));
  ok('5.3 Techniciens du lundi intacts (bryan, jordan, kevin)', await ev((w) => window.__mockDb._debugStore.week_slots[w].days.lundi.map(i => i.userId).join(','), W.legacy.wk) === 'bryan,jordan,kevin');
  // Même semaine AVANT correction (3 standards vides le jour férié, pas de JFL) : seul le JFL serait ajouté.
  const legacyBefore = Object.assign({}, legacyDays, { [W.legacy.day]: [inst('Matin', T.src.matin, null, 0, 'x'), inst('Journée', T.src.journee, null, 0, 'y'), inst('Soir', 'demo-soir-supprime', null, 0, 'z')] });
  const pv2 = await ev(async (a) => {
    const tpl = MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[a.id])));
    return MX.DB.previewWeekTemplateApplication({ days: a.days }, tpl, a.wk, {}).items.filter(i => i.action === 'add').map(i => i.dayId + ' ' + i.columnName);
  }, { wk: W.legacy.wk, id: T.id, days: legacyBefore });
  ok('5.4 Jour férié avec standards vides existants : seul Soir week/JFL ajouté, rien retiré', pv2.join(',') === W.legacy.day + ' Soir week/JFL', pv2.join(', '));

  // ═══ 6. Technicien affecté à la main puis nouvelle application ═══
  await apply(W.ordinary2);
  const tId = await ev((w) => window.__mockDb._debugStore.week_slots[w].days.mardi[0].id, W.ordinary2);
  await ev(async (a) => { await MX.DB.setWeekSlotAssignee(a.wk, 'mardi', a.id, 'u-test', 'Témoin', 'Kevin'); }, { wk: W.ordinary2, id: tId });
  r = await apply(W.ordinary2);
  const m = await ev((a) => { const l = window.__mockDb._debugStore.week_slots[a.wk].days.mardi; return { n: l.length, u: (l.find(i => i.id === a.id) || {}).userId }; }, { wk: W.ordinary2, id: tId });
  ok('6.1 Technicien affecté conservé, aucun créneau en plus', r.written === false && m.n === 3 && m.u === 'u-test');

  // ═══ 7. Semaine passée contenant un jour férié : motifs « passé » prioritaires ═══
  const past = await ev(async (a) => {
    const tpl = MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[a.id])));
    const p = MX.DB.previewWeekTemplateApplication(null, tpl, '2026_W46', { todayDateStr: '2026-11-20', nowTime: '10:00', todayWeekKey: '2026_W47' });
    return { reasons: Array.from(new Set(p.items.map(i => i.reason))), add: p.items.filter(i => i.action === 'add').length };
  }, { id: T.id });
  ok('7.1 Semaine passée avec jour férié (S46) : tout « past-week », aucun ajout', past.add === 0 && past.reasons.join(',') === 'past-week', past.reasons.join(','));
  const pastDay = await ev(async (a) => {
    const tpl = MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[a.id])));
    const p = MX.DB.previewWeekTemplateApplication(null, tpl, '2026_W46', { todayDateStr: '2026-11-12', nowTime: '10:00', todayWeekKey: '2026_W46' });
    return p.items.filter(i => i.dayId === 'mercredi').map(i => i.reason).join(',');
  }, { id: T.id });
  ok('7.2 Jour férié déjà passé dans la semaine en cours : « past-day », jamais « holiday »', pastDay === 'past-day,past-day,past-day', pastDay);

  ok('8.1 Aucune erreur JS', pageErrors.length === 0, pageErrors.join(' | '));
  await browser.close();
  clearTimeout(_globalTimeout);
  console.log('\n' + (failures ? failures + ' ÉCHEC(S)' : 'TOUS LES TESTS PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
