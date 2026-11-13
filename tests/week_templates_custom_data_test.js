// Tests Playwright (mock-firebase.js, AUCUNE base réelle) — SEMAINE TYPE V2 :
// HORAIRES PERSONNALISÉS, couche de données (assets/js/db.js) dans la vraie page.
//  1. Définition : création (nom, heures, couleur, jours, jours fériés),
//     identifiant stable, idempotence, validations, limite technique.
//  2. Missions propres à l'horaire (week-end compris), retrait d'un jour sans
//     perte de la définition, modification des heures / couleur.
//  3. Chevauchements signalés (jamais bloqués).
//  4. « Appliquer » : postes créés aux jours choisis, rapprochement par clé
//     stable (jamais confondu avec Matin/Journée/Soir), jours fériés, R1/R5,
//     modification d'horaire sans effet sur les semaines préparées.
//  5. Archivage (plus jamais appliqué, rien perdu), suppression refusée si
//     l'horaire a servi, suppression définitive sinon.
//  6. Compatibilité : 4 postes historiques, modèle V1, copie vierge.
const path = require('path');
const { chromium } = require('playwright');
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
  if (!mockActive) { console.error('\nERREUR ENVIRONNEMENT : mock-firebase inactif. Test interrompu.'); process.exit(1); }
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

  const T = await ev(async () => {
    const store = window.__mockDb._debugStore;
    const shifts = Object.entries(store.shift_templates).map(([id, d]) => Object.assign({ id }, d));
    const seed = s => shifts.find(x => x.isDefaultSeed === s);
    const jflId = await MX.DB.addShiftTemplate({ name: 'Week-end et JFL', icon: '⭐', color: '#EF4444', start: '13:00', end: '21:33', active: true, tasks: [] });
    const tpl = MX.DB.buildWeekTemplateV2(
      { matin: seed('matin'), journee: seed('journee'), soir: seed('soir'), jfl: Object.assign({ id: jflId }, store.shift_templates[jflId]) },
      { matin: { color: '#FDE047', start: '08:00', end: '16:33' }, journee: { color: '#9CA3AF', start: '10:00', end: '18:33' }, soir: { name: 'Soir', color: '#EF4444', start: '13:00', end: '21:33' }, jfl: { name: 'Soir week/JFL', color: '#F97316', start: '13:00', end: '21:33' } },
      { name: 'Semaine type [HORAIRES]' });
    const id = await MX.DB.addWeekTemplate(tpl, 'Kevin');
    const k = {}; tpl.columns.forEach(c => { k[c.role] = c.key; });
    for (const [d, r, text] of [['lundi', 'matin', 'Relevés'], ['lundi', 'soir', 'Fermeture'], ['samedi', 'jfl', 'Permanence']]) await MX.DB.updateWeekTemplateMission(id, { type: 'add', dayId: d, colKey: k[r], text }, 'Kevin');
    return { id, k, shiftsBefore: JSON.stringify(store.shift_templates) };
  });
  const doc = () => ev((id) => JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[id])), T.id);
  const op = (o, id) => ev(async (a) => { try { const r = await MX.DB.updateWeekTemplateMission(a.id, a.o, 'Kevin'); return { ok: true, version: r.version, unchanged: !!r.unchanged }; } catch (e) { return { ok: false, code: e.code, msg: e.message }; } }, { id: id || T.id, o });
  const cust = (d, key) => d.columns.find(c => c.key === key);
  const cellM = (d, day, key) => ((d.days[day] && d.days[day][key] && d.days[day][key].missions) || []).map(m => m.text);
  const active = (d, key) => Object.keys(d.days).filter(x => d.days[x][key] && d.days[x][key].active).sort().join(',');

  // ═══ 1. Définition ═══
  const v0 = (await doc()).version;
  let r = await op({ type: 'addColumn', colKey: 'rose', name: 'Rose', start: '11:00', end: '19:33', color: '#EC4899', days: ['lundi', 'mercredi', 'samedi'] });
  let d = await doc();
  const rose = cust(d, 'rose');
  ok('1.1 Horaire « Rose » créé : 11:00–19:33, rose, version +1', r.ok && d.version === v0 + 1 && rose && rose.name === 'Rose' && rose.start === '11:00' && rose.end === '19:33' && rose.color === '#EC4899');
  ok('1.2 Identifiant stable : rôle « custom », source = « custom:<clé> », non archivé, pas les jours fériés par défaut', rose.role === 'custom' && rose.sourceShiftTemplateId === 'custom:rose' && rose.archived === false && rose.holidays === false);
  ok('1.3 Jours choisis seulement (lundi, mercredi, samedi — week-end autorisé)', active(d, 'rose') === 'lundi,mercredi,samedi', active(d, 'rose'));
  ok('1.4 Les 4 postes existants et leurs missions sont intacts', d.columns.filter(c => c.role !== 'custom').map(c => c.role).join(',') === 'matin,journee,soir,jfl' && cellM(d, 'lundi', T.k.matin).join() === 'Relevés' && d.columns[3].missions.map(m => m.text).join() === 'Permanence');
  r = await op({ type: 'addColumn', colKey: 'rose', name: 'Rose', start: '11:00', end: '19:33', color: '#EC4899', days: ['lundi'] });
  ok('1.5 Création relancée (même clé, coupure réseau) : aucun doublon, aucune écriture', r.ok && r.unchanged && (await doc()).columns.filter(c => c.key === 'rose').length === 1 && (await doc()).version === v0 + 1);
  const bad = [];
  for (const o of [{ name: '', start: '10:00', end: '11:00' }, { name: 'X', start: '', end: '11:00' }, { name: 'X', start: '25:00', end: '11:00' }, { name: 'X', start: '10:00', end: '11:00', color: 'rose' }]) bad.push((await op(Object.assign({ type: 'addColumn' }, o))).ok ? 'accepté' : 'refusé');
  ok('1.6 Refusés : sans nom, sans heure, heure invalide, couleur invalide (rien d\'écrit)', bad.join(',') === 'refusé,refusé,refusé,refusé' && (await doc()).version === v0 + 1, bad.join(','));
  const forged = await ev(() => { try { MX.DB.normalizeWeekTemplate({ name: 'x', columns: [{ key: 'a', role: 'matin', sourceShiftTemplateId: 's1', name: 'Matin' }, { key: 'b', role: 'custom', sourceShiftTemplateId: 's1x', name: 'Faux' }], days: {} }); return 'accepté'; } catch (e) { return e.code; } });
  ok('1.7 Horaire personnalisé avec une source étrangère : refusé', forged === 'invalid-week-template');
  // Limite technique : 12 postes par semaine type (règles Firestore inchangées).
  for (let i = 1; i <= 7; i++) await op({ type: 'addColumn', colKey: 'x' + i, name: 'Horaire ' + i, start: '06:00', end: '07:00', color: '#6B7280', days: [] });
  d = await doc();
  r = await op({ type: 'addColumn', colKey: 'x8', name: 'Horaire 8', start: '06:00', end: '07:00', days: [] });
  ok('1.8 Limite : 12 postes (4 + 8 horaires) ; le 13e est refusé clairement', d.columns.length === 12 && !r.ok && r.code === 'column-limit' && (await doc()).columns.length === 12, r.msg);
  for (let i = 1; i <= 7; i++) await op({ type: 'deleteColumn', colKey: 'x' + i });
  ok('1.9 Horaires inutilisés supprimés : retour à 5 postes, cellules retirées', (await doc()).columns.length === 5 && !Object.keys((await doc()).days.lundi).includes('x1'));

  // ═══ 2. Missions de l'horaire ═══
  r = await op({ type: 'add', dayId: 'lundi', colKey: 'rose', text: 'Contrôle piscine', missionId: 'r-l1' });
  const r2 = await op({ type: 'add', dayId: 'samedi', colKey: 'rose', text: 'Ronde parking', missionId: 'r-s1' });
  d = await doc();
  ok('2.1 Missions propres à Rose, y compris le samedi', r.ok && r2.ok && cellM(d, 'lundi', 'rose').join() === 'Contrôle piscine' && cellM(d, 'samedi', 'rose').join() === 'Ronde parking');
  ok('2.2 La liste commune Soir week/JFL n\'est pas touchée', d.columns[3].missions.map(m => m.text).join() === 'Permanence');
  r = await op({ type: 'add', dayId: 'samedi', colKey: T.k.matin, text: 'interdit' });
  ok('2.3 Matin reste interdit le week-end', !r.ok && r.code === 'invalid-op');
  r = await op({ type: 'move', missionId: 'r-l1', toDayId: 'lundi', toColKey: T.k.matin });
  d = await doc();
  ok('2.4 Déplacement Rose → Matin (même jour) puis retour', r.ok && cellM(d, 'lundi', T.k.matin).join() === 'Relevés,Contrôle piscine' && (await op({ type: 'move', missionId: 'r-l1', toDayId: 'lundi', toColKey: 'rose' })).ok && cellM(await doc(), 'lundi', 'rose').join() === 'Contrôle piscine');
  r = await op({ type: 'toggle', dayId: 'mercredi', colKey: 'rose', active: false });
  d = await doc();
  ok('2.5 Retirer Rose du mercredi : jour désactivé, définition et autres jours conservés', r.ok && active(d, 'rose') === 'lundi,samedi' && cust(d, 'rose').name === 'Rose' && cellM(d, 'lundi', 'rose').join() === 'Contrôle piscine');
  r = await op({ type: 'toggle', dayId: 'dimanche', colKey: 'rose', active: true });
  ok('2.6 Réutiliser Rose un autre jour (dimanche)', r.ok && active(await doc(), 'rose') === 'dimanche,lundi,samedi');
  await op({ type: 'toggle', dayId: 'dimanche', colKey: 'rose', active: false });
  r = await op({ type: 'column', colKey: 'rose', start: '12:00', end: '20:33', color: '#F9A8D4' });
  d = await doc();
  ok('2.7 Modifier les heures et la couleur : missions et jours conservés', r.ok && cust(d, 'rose').start === '12:00' && cust(d, 'rose').end === '20:33' && cust(d, 'rose').color === '#F9A8D4' && cellM(d, 'lundi', 'rose').join() === 'Contrôle piscine' && active(d, 'rose') === 'lundi,samedi');
  r = await op({ type: 'column', colKey: 'rose', name: '   ' });
  ok('2.8 Nom vide refusé', !r.ok && cust(await doc(), 'rose').name === 'Rose');
  r = await op({ type: 'column', colKey: T.k.matin, holidays: true });
  ok('2.9 « Jours fériés » réservé aux horaires personnalisés', !r.ok && r.code === 'invalid-op');
  ok('2.10 Validation stable (relire puis valider ne change rien)', await ev((id) => { const raw = window.__mockDb._debugStore.week_templates[id]; const n = MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(raw))); return JSON.stringify([n.columns, n.days]) === JSON.stringify([raw.columns, raw.days]); }, T.id));

  // ═══ 3. Chevauchements ═══
  const ov = await ev((id) => MX.DB.weekTemplateOverlaps(MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[id])))).map(o => o.dayId + ':' + o.a.name + '/' + o.b.name).join(','), T.id);
  ok('3.1 Rose (12:00–20:33) chevauche Matin, Journée et Soir le lundi, Soir week/JFL le samedi', ov === 'lundi:Matin/Rose,lundi:Journée/Rose,lundi:Soir/Rose,samedi:Soir week/JFL/Rose', ov);
  ok('3.2 Matin / Journée / Soir entre eux : jamais signalés (recouvrement voulu)', !/Matin\/Journée|Journée\/Soir|Matin\/Soir/.test(ov));
  const night = await ev(() => { const t = { columns: [{ key: 'a', role: 'custom', name: 'Nuit', start: '22:00', end: '06:00' }, { key: 'b', role: 'custom', name: 'Minuit', start: '23:00', end: '01:00' }, { key: 'd', role: 'custom', name: 'Aube', start: '05:00', end: '07:00' }, { key: 'c', role: 'custom', name: 'Midi', start: '11:00', end: '12:00' }], days: { lundi: { a: { active: true }, b: { active: true }, c: { active: true }, d: { active: true } } } }; return MX.DB.weekTemplateOverlaps(t).map(o => o.a.name + '/' + o.b.name).join(','); });
  ok('3.3 Horaire passant minuit (22:00–06:00) : chevauche 23:00–01:00 ; pas 05:00–07:00 du même jour (avant lui) ni 11:00–12:00', night === 'Nuit/Minuit', night);
  ok('3.4 Chevauchement non bloquant : le modèle reste enregistrable (version à jour)', (await op({ type: 'column', colKey: 'rose', icon: '' })).ok);

  // ═══ 4. Appliquer ═══
  const W = await ev(() => {
    const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
    const start = new Date(new Date().getFullYear() + 1, 0, 5, 12); const out = { ordinary: [] };
    for (let i = 0; i < 52 * 6; i++) {
      const dd = new Date(start); dd.setDate(dd.getDate() + 7 * i); const wk = MX.weekKeyOf(dd);
      const hol = DAYS.map(x => !!MX.DB.frHolidayOf(MX.dateForWeekDay(wk, x)));
      if (!hol.some(Boolean) && out.ordinary.length < 6) out.ordinary.push(wk);
      if (!out.monHol && hol[0] && !hol.slice(1).some(Boolean)) out.monHol = wk;   // lundi férié (Pâques, Pentecôte…)
    }
    return out;
  });
  const apply = (wk, extra) => ev(async (a) => { const r = await MX.DB.applyWeekTemplateToWeek(a.wk, 'x', a.id, a.extra || {}, 'Kevin'); return { written: r.written, counts: r.counts, items: r.items.map(i => i.dayId + ':' + i.columnName + ':' + i.action + ':' + i.reason) }; }, { wk, id: T.id, extra });
  // Phase C3 : valeur EFFECTIVE (coches de week_slot_checks superposées, comme l'application).
  const week = (wk) => ev((w) => { const st = window.__mockDb._debugStore; const raw = st.week_slots[w] || { days: {} }; return JSON.parse(JSON.stringify(MX.DB.wsApplyChecks(raw, (st.week_slot_checks || {})[w] || {}, w).days || {})); }, wk);
  const roseOf = (days, day) => (days[day] || []).filter(i => i.templateId === 'custom:rose');
  r = await apply(W.ordinary[0]);
  let w = await week(W.ordinary[0]);
  const lr = roseOf(w, 'lundi')[0];
  ok('4.1 Rose créé le lundi et le samedi uniquement', roseOf(w, 'lundi').length === 1 && roseOf(w, 'samedi').length === 1 && ['mardi', 'mercredi', 'jeudi', 'vendredi', 'dimanche'].every(x => !roseOf(w, x).length));
  ok('4.2 Poste créé : nom, couleur, heures, rôle « custom », provenance des missions', lr.name === 'Rose' && lr.color === '#F9A8D4' && lr.start === '12:00' && lr.end === '20:33' && lr.role === 'custom' && lr.tasks.map(t => t.text).join() === 'Contrôle piscine' && lr.tasks[0].tplMissionId === 'r-l1' && lr.userId === null);
  ok('4.3 Samedi : Soir week/JFL ET Rose (2 postes distincts, une checklist par poste)', w.samedi.map(i => i.name).sort().join(',') === 'Rose,Soir week/JFL' && new Set(w.samedi.map(i => i.id)).size === 2);
  ok('4.4 Lundi : Matin, Journée, Soir toujours présents (Rose ne remplace rien)', ['Matin', 'Journée', 'Soir'].every(n => w.lundi.some(i => i.name === n)) && w.lundi.length === 4);
  r = await apply(W.ordinary[0]);
  ok('4.5 2e application : rien d\'écrit, aucun doublon', !r.written && JSON.stringify(await week(W.ordinary[0])) === JSON.stringify(w));
  // Technicien + coche + mission retirée à la main, puis nouvelle mission dans le modèle.
  await ev(async (a) => { await MX.DB.setWeekSlotAssignee(a.wk, 'lundi', a.id, 'jordan', 'Jordan', 'Kevin'); await MX.DB.setWeekSlotTaskDone(a.wk, 'lundi', a.id, a.t, true, 'Jordan'); }, { wk: W.ordinary[0], id: lr.id, t: lr.tasks[0].id });
  const sr = roseOf(w, 'samedi')[0];
  await ev(async (a) => { const s = window.__mockDb._debugStore.week_slots[a.wk]; const days = JSON.parse(JSON.stringify(s.days)); const i = days.samedi.find(x => x.id === a.id); i.tasks = []; await window.__mockDb.collection('week_slots').doc(a.wk).set({ days }, { merge: true }); }, { wk: W.ordinary[0], id: sr.id });
  await op({ type: 'add', dayId: 'lundi', colKey: 'rose', text: 'Contrôle sauna', missionId: 'r-l2' });
  r = await apply(W.ordinary[0]);
  w = await week(W.ordinary[0]);
  const lr2 = roseOf(w, 'lundi')[0];
  ok('4.6 R5 : nouvelle mission ajoutée au poste Rose, technicien et coche conservés', lr2.id === lr.id && lr2.userName === 'Jordan' && lr2.tasks.map(t => t.text + ':' + t.done).join() === 'Contrôle piscine:true,Contrôle sauna:false');
  ok('4.7 R1 : mission retirée à la main le samedi jamais réajoutée', roseOf(w, 'samedi')[0].tasks.length === 0, r.items.filter(i => /samedi:Rose/.test(i)).join());
  // Horaire modifié : les postes déjà créés gardent leur copie.
  await op({ type: 'column', colKey: 'rose', start: '13:00', end: '21:00' });
  await apply(W.ordinary[0]);
  ok('4.8 Heures modifiées dans le modèle : le poste déjà créé garde ses heures', roseOf(await week(W.ordinary[0]), 'lundi')[0].start === '12:00');
  await apply(W.ordinary[1]);
  ok('4.9 … et la semaine suivante est créée avec les nouvelles heures', roseOf(await week(W.ordinary[1]), 'lundi')[0].start === '13:00');
  // Rapprochement : jamais confondu avec Matin / Journée / Soir.
  const wkC = W.ordinary[2];
  await ev(async (wk) => { await window.__mockDb.collection('week_slots').doc(wk).set({ weekKey: wk, weekLabel: 'x', days: { lundi: [{ id: 'autre', templateId: 'custom:autre', role: 'custom', name: 'Soir rose', order: 0, userId: null, userName: '', tasks: [] }], mardi: [{ id: 'old-soir', templateId: 'ancien', name: 'Soir (mardi)', order: 0, userId: 'kevin', userName: 'Kevin', tasks: [] }] } }); }, wkC);
  await apply(wkC);
  w = await week(wkC);
  ok('4.10 Un poste « Soir rose » d\'un autre horaire n\'empêche pas la création du Soir', w.lundi.some(i => i.name === 'Soir' && i.role === 'soir') && w.lundi.some(i => i.id === 'autre') && roseOf(w, 'lundi').length === 1);
  ok('4.11 L\'ancien « Soir (mardi) » reste reconnu comme le Soir (pas de doublon)', w.mardi.filter(i => /soir/i.test(i.name)).length === 1);
  // Jour férié : Rose non créé sauf s'il est prévu les jours fériés.
  r = await apply(W.monHol);
  w = await week(W.monHol);
  ok('4.12 Lundi férié : Rose non créé (signalé « holiday »)', !roseOf(w, 'lundi').length && r.items.some(i => /^lundi:Rose:skip:holiday/.test(i)), W.monHol);
  await op({ type: 'column', colKey: 'rose', holidays: true });
  r = await apply(W.monHol);
  w = await week(W.monHol);
  ok('4.13 « Aussi les jours fériés » : Rose créé le lundi férié (avec Soir week/JFL)', roseOf(w, 'lundi').length === 1 && w.lundi.some(i => i.name === 'Soir week/JFL') && !w.lundi.some(i => i.name === 'Matin'));

  // ═══ 5. Archivage et suppression ═══
  const before = await doc();
  r = await op({ type: 'archiveColumn', colKey: 'rose', archived: true });
  d = await doc();
  ok('5.1 Archiver : définition, jours et missions conservés', r.ok && cust(d, 'rose').archived === true && active(d, 'rose') === active(before, 'rose') && cellM(d, 'lundi', 'rose').join() === cellM(before, 'lundi', 'rose').join());
  const wkA = W.ordinary[3];
  r = await apply(wkA);
  ok('5.2 Horaire archivé : jamais appliqué', !roseOf(await week(wkA), 'lundi').length && !roseOf(await week(wkA), 'samedi').length);
  ok('5.3 Semaines déjà préparées : postes Rose intacts', roseOf(await week(W.ordinary[0]), 'lundi')[0].userName === 'Jordan');
  r = await op({ type: 'add', dayId: 'lundi', colKey: 'rose', text: 'x' });
  const r3 = await op({ type: 'toggle', dayId: 'mardi', colKey: 'rose', active: true });
  ok('5.4 Horaire archivé : ajout de mission et activation d\'un jour refusés', !r.ok && r.code === 'column-archived' && !r3.ok && r3.code === 'column-archived');
  ok('5.5 Archivé : aucun chevauchement signalé', !(await ev((id) => MX.DB.weekTemplateOverlaps(MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[id])))).some(o => o.a.key === 'rose' || o.b.key === 'rose'), T.id)));
  const usage = await ev(() => MX.DB.weekTemplateColumnUsage('rose'));
  r = await op({ type: 'deleteColumn', colKey: 'rose' });
  ok('5.6 Suppression d\'un horaire déjà utilisé : refusée (« column-in-use »), rien supprimé', !r.ok && r.code === 'column-in-use' && !!cust(await doc(), 'rose') && usage.weeks.length >= 3, JSON.stringify(usage));
  r = await op({ type: 'archiveColumn', colKey: 'rose', archived: false });
  await apply(wkA);
  ok('5.7 Réactiver : de nouveau appliqué (mêmes jours)', r.ok && roseOf(await week(wkA), 'lundi').length === 1);
  r = await op({ type: 'archiveColumn', colKey: T.k.matin, archived: true });
  const r4 = await op({ type: 'deleteColumn', colKey: T.k.soir });
  ok('5.8 Matin / Soir : ni archivables ni supprimables', !r.ok && !r4.ok && (await doc()).columns.length === 5);
  await op({ type: 'addColumn', colKey: 'bleu', name: 'Bleu', start: '07:00', end: '09:00', color: '#3B82F6', days: ['mardi'] });
  await op({ type: 'add', dayId: 'mardi', colKey: 'bleu', text: 'Mission bleue' });
  r = await op({ type: 'deleteColumn', colKey: 'bleu' });
  d = await doc();
  ok('5.9 Horaire jamais utilisé : supprimé (définition et missions)', r.ok && !cust(d, 'bleu') && !d.days.mardi.bleu);
  r = await op({ type: 'deleteColumn', colKey: 'bleu' });
  ok('5.10 Suppression relancée : idempotente (rien d\'écrit)', r.ok && r.unchanged);

  // ═══ 6. Compatibilité ═══
  const blank = await ev((id) => { const t = MX.DB.blankWeekTemplateV2From(MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[id]))), { name: 'Copie' }); const c = t.columns.find(x => x.role === 'custom'); const n = Object.keys(t.days).reduce((s, dd) => s + Object.values(t.days[dd]).reduce((u, cell) => u + cell.missions.length, 0), 0) + t.columns.reduce((s, x) => s + (x.missions || []).length, 0); return { cols: t.columns.map(x => x.role).join(','), name: c && c.name, src: c && c.sourceShiftTemplateId === 'custom:' + c.key && c.key !== 'rose', days: c && Object.keys(t.days).filter(dd => t.days[dd][c.key].active).sort().join(','), n }; }, T.id);
  ok('6.1 Copie vierge : Rose repris (nouvelle clé, mêmes jours), aucune mission', blank.cols === 'matin,journee,soir,jfl,custom' && blank.name === 'Rose' && blank.src && blank.days === 'lundi,samedi' && blank.n === 0, JSON.stringify(blank));
  const legacy = await ev(() => { const cols = [{ key: 'a', role: 'matin', sourceShiftTemplateId: 's1', name: 'Matin', start: '08:00', end: '16:33', color: '#FDE047' }, { key: 'j', role: 'jfl', sourceShiftTemplateId: 's4', name: 'Soir week/JFL', missions: [] }]; const raw = { name: 'Prod', columns: cols, days: { lundi: { a: { active: true, missions: [{ id: 'm1', text: 'x', order: 0 }] } } } }; const n = MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(raw))); return !n.columns.some(c => 'archived' in c || 'holidays' in c) && n.days.lundi.a.missions[0].id === 'm1'; });
  ok('6.2 Semaine type V2 sans horaire personnalisé (production actuelle) : format inchangé', legacy);
  const v1 = await ev(() => { const shifts = Object.entries(window.__mockDb._debugStore.shift_templates).map(([id, x]) => Object.assign({ id }, x)); const cols = MX.DB.buildWeekTemplateColumns(shifts.filter(s => s.isDefaultSeed)); const days = MX.DB.emptyWeekTemplateDays(cols); days.lundi[cols[0].key] = { active: true, missions: [{ text: 'V1' }] }; const n = MX.DB.normalizeWeekTemplate({ name: 'V1', columns: cols, days }); return !MX.DB.isWeekTemplateV2(n) && n.columns.every(c => !('role' in c)); });
  ok('6.3 Modèle V1 : traité comme avant (aucun rôle ajouté)', v1);
  ok('6.4 Aucun modèle de créneau créé ni modifié par les horaires personnalisés', await ev(() => JSON.stringify(window.__mockDb._debugStore.shift_templates)) === T.shiftsBefore);
  ok('6.5 Aucune erreur JS', pageErrors.length === 0, pageErrors.join(' | '));
  await browser.close();
  clearTimeout(_globalTimeout);
  console.log('\n' + (failures ? failures + ' ÉCHEC(S)' : 'TOUS LES TESTS PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
