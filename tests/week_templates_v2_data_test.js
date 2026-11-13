// Tests Playwright (mock-firebase.js, AUCUNE base réelle) — SEMAINE TYPE V2,
// PHASE 1 : couche de données (assets/js/db.js), exécutée dans la vraie page.
//  1. Modèle V2 : 4 postes (Matin, Journée, Soir, Soir week/JFL), noms et
//     couleurs propres à la semaine type, liste Soir week/JFL UNIQUE.
//  2. Enregistrement immédiat de chaque action (transaction) : ajouter,
//     modifier, supprimer, réordonner, déplacer (poste, jour), liste commune
//     JFL, idempotence, aucune écriture si rien ne change, échec réseau
//     signalé (rien d'enregistré).
//  3. « Appliquer » V2 : postes absents créés, postes présents COMPLÉTÉS des
//     seules missions jamais reçues ; aucune suppression/réécriture ;
//     techniciens et coches conservés ; mission supprimée à la main jamais
//     réajoutée ; mission retirée du modèle conservée dans la semaine réelle ;
//     jours fériés et week-ends servis par la liste commune ; semaines
//     anciennes (sans identifiants) complétées sans doublon ; modèle V1 inchangé.
// La concurrence RÉELLE (deux responsables) est testée sur émulateur, hors
// mock (le mock ne simule pas les conflits — voir mock-firebase.js).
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

  // ═══ 1. Création d'un modèle V2 ═══
  const T = await ev(async () => {
    const store = window.__mockDb._debugStore;
    const shifts = Object.entries(store.shift_templates).map(([id, d]) => Object.assign({ id }, d));
    const seed = s => shifts.find(x => x.isDefaultSeed === s);
    const jflId = await MX.DB.addShiftTemplate({ name: 'Week-end et JFL', icon: '⭐', color: '#EF4444', start: '13:00', end: '21:33', active: true, tasks: [] });
    const before = JSON.stringify(store.shift_templates);
    const tpl = MX.DB.buildWeekTemplateV2(
      { matin: seed('matin'), journee: seed('journee'), soir: seed('soir'), jfl: Object.assign({ id: jflId }, store.shift_templates[jflId]) },
      { matin: { color: '#FDE047', start: '08:00', end: '16:33' }, journee: { color: '#9CA3AF', start: '10:00', end: '18:33' }, soir: { name: 'Soir', color: '#EF4444', start: '13:00', end: '21:33' }, jfl: { name: 'Soir week/JFL', color: '#F97316', start: '13:00', end: '21:33' } },
      { name: 'Semaine type [TEST]' });
    const id = await MX.DB.addWeekTemplate(tpl, 'Kevin');
    const key = r => tpl.columns.find(c => c.role === r).key;
    return { id, k: { matin: key('matin'), journee: key('journee'), soir: key('soir'), jfl: key('jfl') }, shiftsUnchanged: before === JSON.stringify(store.shift_templates), nShifts: Object.keys(store.shift_templates).length };
  });
  const tplDoc = () => ev((id) => JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[id])), T.id);
  let d = await tplDoc();
  ok('1.1 Modèle V2 enregistré : 4 postes Matin / Journée / Soir / Soir week/JFL',
    d.columns.map(c => c.role + ':' + c.name).join(',') === 'matin:Matin,journee:Journée,soir:Soir,jfl:Soir week/JFL');
  ok('1.2 Couleurs et horaires propres à la semaine type (Journée grise, JFL orange 13:00–21:33)',
    d.columns.map(c => c.color + ' ' + c.start + '-' + c.end).join(',') === '#FDE047 08:00-16:33,#9CA3AF 10:00-18:33,#EF4444 13:00-21:33,#F97316 13:00-21:33');
  ok('1.3 Aucun modèle de créneau modifié ni créé par la semaine type', T.shiftsUnchanged);
  ok('1.4 Soir week/JFL : une seule liste (dans le poste), aucune liste propre au samedi ou au dimanche',
    Array.isArray(d.columns[3].missions) && d.days.samedi[T.k.jfl].missions.length === 0 && d.days.dimanche[T.k.jfl].missions.length === 0);
  ok('1.5 Week-end : postes standards inactifs, JFL actif ; semaine : JFL inactif (férié décidé à l\'application)',
    ['samedi', 'dimanche'].every(x => !d.days[x][T.k.matin].active && d.days[x][T.k.jfl].active) && ['lundi', 'vendredi'].every(x => d.days[x][T.k.matin].active && !d.days[x][T.k.jfl].active));
  ok('1.6 Validation stable : relire puis valider ne change rien', await ev((id) => { const raw = window.__mockDb._debugStore.week_templates[id]; const n = MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(raw))); return JSON.stringify([n.columns, n.days]) === JSON.stringify([raw.columns, raw.days]); }, T.id));
  const refused = await ev(() => { const r = []; const base = (cols, days) => { try { MX.DB.normalizeWeekTemplate({ name: 'x', columns: cols, days }); return 'accepté'; } catch (e) { return e.code; } };
    const c = [{ key: 'a', role: 'matin', sourceShiftTemplateId: 's1', name: 'Matin' }, { key: 'b', role: 'jfl', sourceShiftTemplateId: 's2', name: 'JFL', missions: [] }];
    r.push(base(c, { samedi: { a: { active: true, missions: [] } } }));                        // standard le week-end
    r.push(base(c, { samedi: { b: { active: true, missions: [{ text: 'propre au samedi' }] } } })); // liste JFL par jour
    r.push(base(c.concat([{ key: 'c', role: 'matin', sourceShiftTemplateId: 's3', name: 'Matin 2' }]), {})); // rôle en double
    r.push(base([{ key: 'a', role: 'nuit', sourceShiftTemplateId: 's1', name: 'Nuit' }], {}));        // rôle inconnu
    return r.join(','); });
  ok('1.7 Refusés : poste standard le week-end, liste JFL propre à un jour, rôle en double, rôle inconnu', refused === 'invalid-week-template,invalid-week-template,invalid-week-template,invalid-week-template', refused);

  // ═══ 2. Enregistrement immédiat des actions sur les missions ═══
  const op = (o) => ev(async (a) => { try { const r = await MX.DB.updateWeekTemplateMission(a.id, a.o, 'Kevin'); return { ok: true, version: r.version, unchanged: !!r.unchanged }; } catch (e) { return { ok: false, code: e.code, msg: e.message }; } }, { id: T.id, o });
  const cell = (doc, day, role) => (role === 'jfl' ? doc.columns[3].missions : doc.days[day][T.k[role]].missions).map(m => m.text);
  // Contenu de départ (quelques missions) pour vérifier qu'elles restent intactes.
  for (const [day, role, text] of [['lundi', 'matin', 'Relevés lundi'], ['mardi', 'matin', 'Relevés mardi'], ['mercredi', 'matin', 'Relevés mercredi'], ['mardi', 'soir', 'Fermeture mardi'], ['samedi', 'jfl', 'Permanence JFL']]) await op({ type: 'add', dayId: day, colKey: T.k[role], text });
  const v0 = (await tplDoc()).version;
  let r = await op({ type: 'add', dayId: 'mardi', colKey: T.k.matin, text: 'Vérifier les filtres de la CTA', missionId: 'm-cta' });
  d = await tplDoc();
  ok('2.1 Ajout « Vérifier les filtres de la CTA » dans Mardi → Matin, enregistré immédiatement (version +1)', r.ok && d.version === v0 + 1 && cell(d, 'mardi', 'matin').join('|') === 'Relevés mardi|Vérifier les filtres de la CTA');
  ok('2.2 Absente de Lundi → Matin', !cell(d, 'lundi', 'matin').includes('Vérifier les filtres de la CTA') && cell(d, 'lundi', 'matin').join('|') === 'Relevés lundi');
  ok('2.3 Absente de Mercredi → Matin', cell(d, 'mercredi', 'matin').join('|') === 'Relevés mercredi');
  ok('2.4 Aucun autre poste ni jour modifié', cell(d, 'mardi', 'soir').join('|') === 'Fermeture mardi' && cell(d, null, 'jfl').join('|') === 'Permanence JFL');
  r = await op({ type: 'add', dayId: 'mardi', colKey: T.k.matin, text: 'Vérifier les filtres de la CTA', missionId: 'm-cta' });
  ok('2.5 Ajout relancé avec le même identifiant (coupure réseau) : aucun doublon, aucune écriture', r.ok && r.unchanged && (await tplDoc()).version === v0 + 1 && cell(await tplDoc(), 'mardi', 'matin').length === 2);
  r = await op({ type: 'edit', missionId: 'm-cta', text: 'Vérifier et nettoyer les filtres de la CTA' });
  d = await tplDoc();
  ok('2.6 Modification de l\'intitulé', r.ok && cell(d, 'mardi', 'matin')[1] === 'Vérifier et nettoyer les filtres de la CTA');
  r = await op({ type: 'move', missionId: 'm-cta', toDayId: 'mardi', toColKey: T.k.matin, toIndex: 0 });
  d = await tplDoc();
  ok('2.7 Réorganisation : la mission passe en tête de Mardi → Matin', r.ok && cell(d, 'mardi', 'matin').join('|') === 'Vérifier et nettoyer les filtres de la CTA|Relevés mardi');
  r = await op({ type: 'move', missionId: 'm-cta', toDayId: 'mardi', toColKey: T.k.journee });
  d = await tplDoc();
  ok('2.8 Déplacement vers un autre poste (Mardi → Journée)', r.ok && cell(d, 'mardi', 'journee').join('|') === 'Vérifier et nettoyer les filtres de la CTA' && cell(d, 'mardi', 'matin').join('|') === 'Relevés mardi');
  r = await op({ type: 'move', missionId: 'm-cta', toDayId: 'jeudi', toColKey: T.k.matin });
  d = await tplDoc();
  ok('2.9 Déplacement vers un autre jour (Jeudi → Matin)', r.ok && cell(d, 'jeudi', 'matin').join('|') === 'Vérifier et nettoyer les filtres de la CTA' && cell(d, 'mardi', 'journee').length === 0);
  r = await op({ type: 'move', missionId: 'm-cta', toDayId: 'samedi', toColKey: T.k.matin });
  ok('2.10 Déplacement vers un poste standard le samedi : refusé, rien de modifié', !r.ok && r.code === 'invalid-op' && cell(await tplDoc(), 'jeudi', 'matin').length === 1);
  r = await op({ type: 'remove', missionId: 'm-cta' });
  d = await tplDoc();
  ok('2.11 Suppression de la mission', r.ok && cell(d, 'jeudi', 'matin').length === 0);
  ok('2.12 Toutes les autres missions intactes', cell(d, 'lundi', 'matin').join() === 'Relevés lundi' && cell(d, 'mardi', 'matin').join() === 'Relevés mardi' && cell(d, 'mercredi', 'matin').join() === 'Relevés mercredi' && cell(d, 'mardi', 'soir').join() === 'Fermeture mardi' && cell(d, null, 'jfl').join() === 'Permanence JFL');
  r = await op({ type: 'edit', missionId: 'm-cta', text: 'x' });
  ok('2.13 Modifier une mission supprimée entre-temps : erreur claire « mission-not-found »', !r.ok && r.code === 'mission-not-found');
  // Liste commune JFL : ajout depuis le dimanche = visible samedi, dimanche, jours fériés.
  r = await op({ type: 'add', dayId: 'dimanche', colKey: T.k.jfl, text: 'Ronde week-end', missionId: 'm-we' });
  d = await tplDoc();
  ok('2.14 Ajout depuis le dimanche dans Soir week/JFL : une seule liste commune', r.ok && cell(d, null, 'jfl').join('|') === 'Permanence JFL|Ronde week-end');
  r = await op({ type: 'move', missionId: 'm-we', toDayId: 'vendredi', toColKey: T.k.soir });
  d = await tplDoc();
  ok('2.15 Déplacement hors de Soir week/JFL : retirée de la liste commune (samedi, dimanche, fériés)', r.ok && cell(d, null, 'jfl').join('|') === 'Permanence JFL' && cell(d, 'vendredi', 'soir').join('|') === 'Ronde week-end');
  // Échec réseau simulé : aucune modification enregistrée, erreur remontée.
  const fail = await ev(async (id) => {
    const db = window.__mockDb; const orig = db.runTransaction; const before = JSON.stringify(db._debugStore.week_templates[id]);
    db.runTransaction = () => Promise.reject(Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable' }));
    let res; try { await MX.DB.updateWeekTemplateMission(id, { type: 'add', dayId: 'lundi', colKey: Object.values(db._debugStore.week_templates[id].columns)[0].key, text: 'Hors ligne' }, 'Kevin'); res = 'succès'; } catch (e) { res = e.code; }
    db.runTransaction = orig;
    return { res, same: before === JSON.stringify(db._debugStore.week_templates[id]) };
  }, T.id);
  ok('2.16 Échec réseau : erreur remontée (« unavailable »), rien d\'enregistré', fail.res === 'unavailable' && fail.same);

  // ═══ 3. « Appliquer » V2 ═══
  // Semaines futures trouvées dans le calendrier (année suivante et au-delà).
  const W = await ev(() => {
    const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
    const start = new Date(new Date().getFullYear() + 1, 0, 5, 12); const out = { ordinary: [] };
    for (let i = 0; i < 52 * 6; i++) {
      const dd = new Date(start); dd.setDate(dd.getDate() + 7 * i); const wk = MX.weekKeyOf(dd);
      const hol = DAYS.map(x => !!MX.DB.frHolidayOf(MX.dateForWeekDay(wk, x)));
      if (!hol.some(Boolean) && out.ordinary.length < 9) out.ordinary.push(wk);
      if (!out.weekday && hol.slice(0, 5).filter(Boolean).length === 1 && !hol[5] && !hol[6] && !hol[1]) out.weekday = { wk, day: DAYS[hol.indexOf(true)] };
      if (!out.sat && hol[5]) out.sat = wk;
      if (!out.sun && hol[6]) out.sun = wk;
    }
    return out;
  });
  const apply = (wk, id) => ev(async (a) => { const r = await MX.DB.applyWeekTemplateToWeek(a.wk, 'x', a.id, {}, 'Kevin'); return { written: r.written, counts: r.counts, items: r.items.map(i => ({ day: i.dayId, col: i.columnName, action: i.action, reason: i.reason, add: i.missionsToAdd || [], removed: i.removedFromModel || [], notAdded: i.notAdded || [], wasCompleted: !!i.wasCompleted, renamed: i.renamedInModel || [] })) }; }, { wk, id: id || T.id });
  // Phase C3 : valeur EFFECTIVE (coches de week_slot_checks superposées, comme l'application).
  const week = (wk) => ev((w) => { const st = window.__mockDb._debugStore; const raw = st.week_slots[w] || { days: {} }; return JSON.parse(JSON.stringify(MX.DB.wsApplyChecks(raw, (st.week_slot_checks || {})[w] || {}, w).days || {})); }, wk);
  const shape = (days) => ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'].map(x => (days[x] || []).map(i => i.name + ':' + (i.tasks || []).length).join('+') || '-').join(' | ');
  const EXPECT = 'Matin:1+Soir:0 | Matin:1+Soir:1 | Matin:1+Soir:0 | Matin:0+Soir:0 | Matin:0+Soir:1 | Soir week/JFL:1 | Soir week/JFL:1';

  // Journée : poste actif en semaine sans mission -> créé vide (comparaison sans lui).
  r = await apply(W.ordinary[0]);
  let w0 = await week(W.ordinary[0]);
  ok('3.1 Semaine ordinaire : postes actifs créés avec leurs missions ; JFL samedi et dimanche depuis la liste commune', r.written && shape(w0).replace(/Journée:0\+/g, '') === EXPECT.replace(/Matin:0\+Soir:0/, 'Matin:0+Soir:0'), shape(w0));
  ok('3.2 Chaque tâche mémorise sa mission d\'origine ; chaque poste la liste des missions reçues', Object.values(w0).every(l => l.every(i => (i.tasks || []).every(t => t.tplMissionId) && Array.isArray(i.tplMissionIds) && i.role)));
  const r2 = await apply(W.ordinary[0]); const r3 = await apply(W.ordinary[0]);
  ok('3.3 2e et 3e application : rien d\'écrit, aucun doublon', !r2.written && !r3.written && shape(await week(W.ordinary[0])) === shape(w0));

  // Technicien + coche sur Mardi → Matin, puis nouvelle mission ajoutée au modèle.
  const mardiMatin = w0.mardi.find(i => i.name === 'Matin');
  await ev(async (a) => { await MX.DB.setWeekSlotAssignee(a.wk, 'mardi', a.inst, 'u-jordan', 'Jordan', 'Kevin'); await MX.DB.setWeekSlotTaskDone(a.wk, 'mardi', a.inst, a.task, true, 'Jordan'); }, { wk: W.ordinary[0], inst: mardiMatin.id, task: mardiMatin.tasks[0].id });
  await op({ type: 'add', dayId: 'mardi', colKey: T.k.matin, text: 'Contrôle des extincteurs', missionId: 'm-ext' });
  r = await apply(W.ordinary[0]);
  let w1 = await week(W.ordinary[0]);
  const mm = w1.mardi.find(i => i.id === mardiMatin.id);
  ok('3.4 Nouvelle mission du modèle ajoutée au poste existant Mardi → Matin (en fin de liste)', r.written && r.counts.complete === 1 && mm.tasks.map(t => t.text).join('|') === 'Relevés mardi|Contrôle des extincteurs');
  ok('3.5 Technicien, coche, identifiant et tâches existantes du poste conservés', mm.userId === 'u-jordan' && mm.tasks[0].done === true && mm.tasks[0].id === mardiMatin.tasks[0].id);
  ok('3.6 Aucun autre poste modifié', JSON.stringify(Object.assign({}, w1, { mardi: null })) === JSON.stringify(Object.assign({}, w0, { mardi: null })) && JSON.stringify(w1.mardi.filter(i => i.id !== mardiMatin.id)) === JSON.stringify(w0.mardi.filter(i => i.id !== mardiMatin.id)));
  // Suppression manuelle dans la semaine réelle : jamais réajoutée.
  await ev(async (a) => { const s = window.__mockDb._debugStore.week_slots[a.wk]; const l = s.days.mardi.map(i => i.id === a.inst ? Object.assign({}, i, { tasks: i.tasks.filter(t => t.text !== 'Contrôle des extincteurs') }) : i); await window.__mockDb.collection('week_slots').doc(a.wk).set({ days: { mardi: l } }, { merge: true }); }, { wk: W.ordinary[0], inst: mardiMatin.id });
  r = await apply(W.ordinary[0]);
  ok('3.7 Mission supprimée à la main dans la semaine réelle : jamais réajoutée', !r.written && (await week(W.ordinary[0])).mardi.find(i => i.id === mardiMatin.id).tasks.length === 1);
  // Mission retirée du modèle : conservée dans la semaine réelle, simplement signalée.
  r = await apply(W.ordinary[1]);
  await op({ type: 'remove', missionId: 'm-ext' });
  r = await apply(W.ordinary[1]);
  const w2 = await week(W.ordinary[1]);
  const pv = r.items.find(i => i.day === 'mardi' && i.col === 'Matin');
  ok('3.8 Mission retirée du modèle : CONSERVÉE dans la semaine réelle, signalée dans l\'aperçu', !r.written && w2.mardi.find(i => i.name === 'Matin').tasks.some(t => t.text === 'Contrôle des extincteurs') && pv.removed.includes('Contrôle des extincteurs'));
  // Intitulé modifié dans le modèle : pas de doublon dans la semaine déjà servie.
  await op({ type: 'edit', missionId: (await tplDoc()).days.mardi[T.k.matin].missions[0].id, text: 'Relevés mardi (nouveau libellé)' });
  r = await apply(W.ordinary[1]);
  ok('3.9 Intitulé modifié dans le modèle : rien réajouté ni réécrit dans la semaine réelle', !r.written && (await week(W.ordinary[1])).mardi.find(i => i.name === 'Matin').tasks.map(t => t.text).join('|') === 'Relevés mardi|Contrôle des extincteurs');

  // Semaine « ancienne » (préparée avant la V2 : aucun identifiant, mêmes textes, autre modèle d'origine).
  await ev(async (a) => {
    const inst = (name, texts, user) => ({ id: 'old-' + name + '-' + Math.random().toString(36).slice(2, 7), templateId: 'ancien-modele', name, icon: '', color: '#6B7280', start: '', end: '', userId: user || null, userName: user || '', order: 0, tasks: texts.map((t, i) => ({ id: 'ot' + i + Math.random().toString(36).slice(2, 6), text: t, order: i, done: false })) });
    await window.__mockDb.collection('week_slots').doc(a.wk).set({ weekKey: a.wk, weekLabel: 'x', days: {
      lundi: [inst('Matin (Lundi)', ['  Relevés   lundi '], 'bryan'), inst('Journée (le lundi)', [], 'jordan'), inst('Soir (Lundi)', [], 'kevin')],
      mardi: [inst('Matin', ['Relevés mardi (nouveau libellé)']), inst('Journée', []), inst('Soir', ['Fermeture mardi'])],
      mercredi: [inst('Matin', ['Relevés mercredi']), inst('Journée', []), inst('Soir', [])], jeudi: [inst('Matin', []), inst('Journée', []), inst('Soir', [])],
      vendredi: [inst('Matin', []), inst('Journée', []), inst('Soir', ['Ronde week-end'])],
      samedi: [inst('Week-end et JFL', ['Permanence JFL'])], dimanche: [inst('Week-end et JFL', ['Permanence JFL'])] } });
  }, { wk: W.ordinary[2] });
  const before3 = JSON.stringify(await week(W.ordinary[2]));
  r = await apply(W.ordinary[2]);
  ok('3.10 Semaine préparée avant la V2, textes identiques (espaces près) : 0 poste créé, 0 mission ajoutée', !r.written && r.counts.add === 0 && r.counts.missionsAdded === 0 && before3 === JSON.stringify(await week(W.ordinary[2])), JSON.stringify(r.counts));
  await op({ type: 'add', dayId: 'lundi', colKey: T.k.matin, text: 'Tournée HLE' });
  r = await apply(W.ordinary[2]);
  const w3 = await week(W.ordinary[2]);
  // R1 — poste préparé avant la V2 (aucune provenance) : on ne peut pas savoir si
  // une mission absente a été retirée à la main -> RIEN n'est ajouté, c'est signalé.
  const leg = r.items.find(i => i.day === 'lundi' && i.col === 'Matin');
  ok('3.11 Ancienne semaine + nouvelle mission du modèle : « Tournée HLE » NON ajoutée (poste sans provenance), signalée ; semaine inchangée, Bryan conservé',
    !r.written && r.counts.missionsAdded === 0 && leg && leg.reason === 'legacy-not-completed' && leg.notAdded.join('|') === 'Tournée HLE' && before3 === JSON.stringify(w3) && w3.lundi[0].userId === 'bryan', JSON.stringify(leg));

  // Jours fériés et week-ends : liste commune Soir week/JFL.
  r = await apply(W.weekday.wk);
  let wh = await week(W.weekday.wk);
  ok('3.12 Jour férié en semaine (' + W.weekday.day + ' ' + W.weekday.wk + ') : uniquement Soir week/JFL, avec la liste commune', (wh[W.weekday.day] || []).map(i => i.name + ':' + i.tasks.map(t => t.text).join('/')).join('+') === 'Soir week/JFL:Permanence JFL' && r.items.some(i => i.day === W.weekday.day && i.reason === 'holiday'));
  for (const k of ['sat', 'sun']) {
    r = await apply(W[k]);
    const ww = await week(W[k]); const dayName = k === 'sat' ? 'samedi' : 'dimanche';
    ok('3.13 Férié un ' + dayName + ' (' + W[k] + ') : un seul Soir week/JFL', (ww[dayName] || []).length === 1 && ww[dayName][0].name === 'Soir week/JFL');
  }
  await op({ type: 'add', dayId: 'samedi', colKey: T.k.jfl, text: 'Contrôle chaufferie week-end' });
  r = await apply(W.weekday.wk);
  wh = await week(W.weekday.wk);
  ok('3.14 Ajout dans la liste commune : reporté le samedi, le dimanche ET le jour férié de la semaine', ['samedi', 'dimanche', W.weekday.day].every(x => wh[x][0].tasks.some(t => t.text === 'Contrôle chaufferie week-end')) && r.counts.complete === 3);

  // Semaine passée / modèle V1 inchangé.
  const past = await ev(async (id) => { const tpl = MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[id]))); return Array.from(new Set(MX.DB.previewWeekTemplateApplication(null, tpl, '2026_W46', { todayDateStr: '2026-11-20', nowTime: '10:00', todayWeekKey: '2026_W47' }).items.map(i => i.reason))).join(','); }, T.id);
  ok('3.15 Semaine passée : rien (« past-week » uniquement)', past === 'past-week', past);
  const v1 = await ev(async () => {
    const store = window.__mockDb._debugStore;
    const shifts = Object.entries(store.shift_templates).map(([id, dd]) => Object.assign({ id }, dd)).filter(s => s.isDefaultSeed);
    const cols = MX.DB.buildWeekTemplateColumns(shifts); const days = MX.DB.emptyWeekTemplateDays(cols);
    ['lundi', 'mardi'].forEach(x => { days[x][cols[0].key] = { active: true, missions: [{ text: 'V1 ' + x }] }; });
    const id = await MX.DB.addWeekTemplate({ name: 'Ancien V1', columns: cols, days }, 'Kevin');
    const tpl = MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(store.week_templates[id])));
    return { v2: MX.DB.isWeekTemplateV2(tpl), hasRole: tpl.columns.some(c => 'role' in c), id };
  });
  r = await apply(W.ordinary[3], v1.id);
  const wv1 = await week(W.ordinary[3]);
  ok('3.16 Modèle V1 : reconnu comme V1, appliqué comme avant (pas de champs V2)', !v1.v2 && !v1.hasRole && r.written && wv1.lundi.length === 1 && !('tplMissionIds' in wv1.lundi[0]) && !('tplMissionId' in wv1.lundi[0].tasks[0]));

  // ═══ 5. Phase 3 : intitulé modifié signalé ; un seul modèle actif ═══
  const ren = await ev(async (a) => {
    const raw = window.__mockDb._debugStore.week_templates[a.id];
    const tpl = MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(raw)));
    const wk = window.__mockDb._debugStore.week_slots[a.wk];
    const it = MX.DB.previewWeekTemplateApplication(JSON.parse(JSON.stringify(wk)), tpl, a.wk, {}).items.find(i => i.dayId === 'mardi' && i.columnName === 'Matin');
    return { renamed: it.renamedInModel || [], before: JSON.stringify(wk) };
  }, { id: T.id, wk: W.ordinary[1] });
  ok('5.1 Intitulé modifié dans le modèle : signalé (ancien → nouveau) sans réécriture', ren.renamed.length === 1 && ren.renamed[0].current === 'Relevés mardi' && ren.renamed[0].model === 'Relevés mardi (nouveau libellé)');
  const act0 = await ev(() => Object.entries(window.__mockDb._debugStore.week_templates).filter(([, t]) => t.active !== false && t.archived !== true).map(([id]) => id).sort().join(','));
  ok('5.2 Situation de départ du test : deux modèles actifs (V2 + V1)', act0.split(',').length === 2, act0);
  const v1Before = await ev((id) => JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[id])), v1.id);
  // Conflit : version attendue périmée → rien écrit.
  const conf = await ev(async (a) => { const before = JSON.stringify(window.__mockDb._debugStore.week_templates); try { await MX.DB.activateWeekTemplateExclusive(a.id, 'Kevin', { [a.v1]: 999 }); return 'écrit'; } catch (e) { return e.code + ':' + (before === JSON.stringify(window.__mockDb._debugStore.week_templates)); } }, { id: T.id, v1: v1.id });
  ok('5.3 Activation exclusive avec une version périmée : refusée (version-conflict), rien écrit', conf === 'version-conflict:true', conf);
  const exc = await ev(async (id) => { const r = await MX.DB.activateWeekTemplateExclusive(id, 'Kevin'); return r.deactivated.map(x => x.name).join(','); }, T.id);
  const after5 = await ev(() => JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates)));
  const actives = Object.entries(after5).filter(([, t]) => t.active !== false && t.archived !== true).map(([id]) => id);
  ok('5.4 Activation exclusive du V2 : seul actif ; « Ancien V1 » DÉSACTIVÉ (ni archivé ni supprimé)', actives.join() === T.id && exc === 'Ancien V1' && after5[v1.id] && after5[v1.id].active === false && after5[v1.id].archived === false);
  const strip = x => { const c = Object.assign({}, x); ['active', 'version', 'updatedAt', 'updatedBy'].forEach(k => delete c[k]); return JSON.stringify(c); };
  ok('5.5 Ancien V1 : seul l\'état actif a changé (version +1), contenu intact', strip(after5[v1.id]) === strip(v1Before) && after5[v1.id].version === v1Before.version + 1);
  await ev(async (id) => { await MX.DB.activateWeekTemplateExclusive(id, 'Kevin'); }, v1.id);
  const back = await ev(() => Object.entries(window.__mockDb._debugStore.week_templates).filter(([, t]) => t.active !== false && t.archived !== true).map(([id]) => id).join());
  ok('5.6 Retour au V1 possible à tout moment (exclusif lui aussi)', back === v1.id);
  ok('5.7 Aucune semaine réelle modifiée par les activations', ren.before === await ev((w) => JSON.stringify(window.__mockDb._debugStore.week_slots[w]), W.ordinary[1]));

  // ═══ 6. Corrections R1 / R3 / R5 ═══
  await ev(async (id) => { await MX.DB.activateWeekTemplateExclusive(id, 'Kevin'); }, T.id);   // la section 5 a réactivé le V1
  const setDay = (wk, day, list) => ev(async (a) => { await window.__mockDb.collection('week_slots').doc(a.wk).set({ days: { [a.day]: a.list } }, { merge: true }); }, { wk, day, list });
  const dup = (days) => Object.values(days).some(l => l.some(i => { const t = (i.tasks || []).map(x => x.text.trim()); return new Set(t).size !== t.length; }));
  // R1-a : ancienne semaine (avant V2) avec une mission SUPPRIMÉE À LA MAIN, un intitulé
  // ancien (renommé depuis dans le modèle), une coche, un technicien, et un jour sans poste.
  const LW = W.ordinary[4];
  await ev(async (a) => {
    const inst = (id, name, tasks, user) => ({ id, templateId: 'ancien-modele', name, icon: '', color: '#6B7280', start: '', end: '', userId: user || null, userName: user || '', order: 0, tasks: tasks.map((t, i) => ({ id: id + '-t' + i, text: t[0], order: i, done: !!t[1] })) });
    await window.__mockDb.collection('week_slots').doc(a.wk).set({ weekKey: a.wk, weekLabel: 'x', days: {
      lundi: [inst('L-matin', 'Matin', [['Tournée HLE', true]], 'bryan'), inst('L-journee', 'Journée', []), inst('L-soir', 'Soir', [])],          // « Relevés lundi » supprimée à la main
      mardi: [inst('M-matin', 'Matin', [['Relevés mardi', true]], 'jordan'), inst('M-journee', 'Journée', []), inst('M-soir', 'Soir', [['Fermeture mardi']])], // ancien intitulé
      mercredi: [inst('W-matin', 'Matin', [['Relevés mercredi']]), inst('W-journee', 'Journée', []), inst('W-soir', 'Soir', [])],
      vendredi: [inst('V-matin', 'Matin', []), inst('V-journee', 'Journée', []), inst('V-soir', 'Soir', [['Ronde week-end']])],
      samedi: [inst('S-jfl', 'Week-end et JFL', [['Permanence JFL'], ['Contrôle chaufferie week-end']])],
      dimanche: [inst('D-jfl', 'Week-end et JFL', [['Permanence JFL'], ['Contrôle chaufferie week-end']])] } });   // jeudi : aucun poste
  }, { wk: LW });
  const legBefore = await week(LW);
  r = await apply(LW);
  let lw = await week(LW);
  const it = (day, col) => r.items.find(i => i.day === day && i.col === col) || {};
  const legKept = ['lundi', 'mardi', 'mercredi', 'vendredi', 'samedi', 'dimanche'].every(x => JSON.stringify(lw[x]) === JSON.stringify(legBefore[x]));
  ok('6.1 R1 Ancienne semaine, mission supprimée à la main : « Relevés lundi » NON réajoutée, signalée (legacy-not-completed)', it('lundi', 'Matin').reason === 'legacy-not-completed' && it('lundi', 'Matin').notAdded.join('|') === 'Relevés lundi' && lw.lundi[0].tasks.map(t => t.text).join('|') === 'Tournée HLE', JSON.stringify(it('lundi', 'Matin')));
  ok('6.2 R1 Ancienne semaine, intitulé renommé depuis dans le modèle : rien ajouté (pas de doublon « nouveau libellé »), signalé', it('mardi', 'Matin').reason === 'legacy-not-completed' && it('mardi', 'Matin').notAdded.join('|') === 'Relevés mardi (nouveau libellé)' && lw.mardi[0].tasks.length === 1);
  ok('6.3 R1 Ancienne semaine : postes existants STRICTEMENT inchangés (coches, techniciens, tâches)', legKept && lw.lundi[0].userId === 'bryan' && lw.lundi[0].tasks[0].done === true && lw.mardi[0].userId === 'jordan' && lw.mardi[0].tasks[0].done === true);
  ok('6.4 R1 Ancienne semaine : un jour SANS poste (jeudi) reçoit ses postes, avec provenance V2', r.written && (lw.jeudi || []).length >= 2 && lw.jeudi.every(i => Array.isArray(i.tplMissionIds) && i.role), shape(lw));
  r = await apply(LW);
  ok('6.5 R1 Ancienne semaine, 2e application : rien d\'écrit, aucun doublon', !r.written && JSON.stringify(await week(LW)) === JSON.stringify(lw) && !dup(lw));
  await op({ type: 'add', dayId: 'mercredi', colKey: T.k.matin, text: 'Contrôle groupe froid', missionId: 'm-gf' });
  r = await apply(LW);
  ok('6.6 R1 Ancienne semaine + NOUVELLE mission du modèle : non ajoutée au poste sans provenance, signalée', !r.written && it('mercredi', 'Matin').reason === 'legacy-not-completed' && it('mercredi', 'Matin').notAdded.includes('Contrôle groupe froid') && JSON.stringify(await week(LW)) === JSON.stringify(lw));
  // Aperçu affiché à l'utilisateur = résultat réel de « Appliquer ».
  const pvSame = await ev(async (a) => { const tpl = MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[a.id]))); const p = MX.DB.previewWeekTemplateApplication(JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_slots[a.wk])), tpl, a.wk, {}); return JSON.stringify(p.items.map(i => [i.dayId, i.columnName, i.action, i.reason, i.notAdded || []])); }, { id: T.id, wk: LW });
  ok('6.7 R1 L\'aperçu annonce exactement ce que fait « Appliquer »', pvSame === JSON.stringify(r.items.map(i => [i.day, i.col, i.action, i.reason, i.notAdded])));

  // R1-b / R5 : semaine créée par la V2, puis : tâches d'un poste supprimées à la main,
  // tâche déplacée vers un autre poste, poste entièrement coché et affecté.
  const VW = W.ordinary[5];
  r = await apply(VW);
  let vw = await week(VW);
  const L = vw.lundi.find(i => i.name === 'Matin'), M = vw.mardi.find(i => i.name === 'Matin'), MS = vw.mardi.find(i => i.name === 'Soir'), Me = vw.mercredi.find(i => i.name === 'Matin');
  await setDay(VW, 'lundi', vw.lundi.map(i => i.id === L.id ? Object.assign({}, i, { tasks: [] }) : i));           // tout supprimé à la main
  await ev(async (a) => { await MX.DB.moveWeekSlotTask(a.wk, 'mardi', a.from, a.to, a.task, 'Kevin'); }, { wk: VW, from: M.id, to: MS.id, task: M.tasks[0].id });
  await ev(async (a) => { await MX.DB.setWeekSlotAssignee(a.wk, 'mercredi', a.inst, 'u-alban', 'Alban', 'Kevin'); for (const t of a.tasks) await MX.DB.setWeekSlotTaskDone(a.wk, 'mercredi', a.inst, t, true, 'Alban'); }, { wk: VW, inst: Me.id, tasks: Me.tasks.map(t => t.id) });
  vw = await week(VW);
  const vBefore = JSON.stringify(vw);
  r = await apply(VW);
  ok('6.8 R1 Semaine V2 : missions supprimées / déplacées à la main jamais réajoutées (rien à écrire)', !r.written && JSON.stringify(await week(VW)) === vBefore, JSON.stringify(r.counts));
  await op({ type: 'add', dayId: 'lundi', colKey: T.k.matin, text: 'Nouvelle lundi', missionId: 'm-nl' });
  await op({ type: 'add', dayId: 'mardi', colKey: T.k.matin, text: 'Nouvelle mardi', missionId: 'm-nm' });
  await op({ type: 'add', dayId: 'mercredi', colKey: T.k.matin, text: 'Nouvelle mercredi', missionId: 'm-nw' });
  r = await apply(VW);
  vw = await week(VW);
  const L2 = vw.lundi.find(i => i.id === L.id), M2 = vw.mardi.find(i => i.id === M.id), MS2 = vw.mardi.find(i => i.id === MS.id), Me2 = vw.mercredi.find(i => i.id === Me.id);
  ok('6.9 R1 Semaine V2 : les NOUVELLES missions du modèle sont ajoutées (ajouts légitimes non bloqués)', r.written && L2.tasks.map(t => t.text).join('|') === 'Nouvelle lundi' && M2.tasks.map(t => t.text).join('|') === 'Nouvelle mardi', L2.tasks.map(t => t.text).join('|') + ' / ' + M2.tasks.map(t => t.text).join('|'));
  ok('6.10 R1 Tâche déplacée vers un autre poste : toujours une seule fois (dans Soir), pas réajoutée au Matin', MS2.tasks.filter(t => t.text === M.tasks[0].text).length === 1 && !M2.tasks.some(t => t.text === M.tasks[0].text));
  const meItem = r.items.find(i => i.day === 'mercredi' && i.col === 'Matin');
  ok('6.11 R5 Poste terminé : signalé dans l\'aperçu (wasCompleted) avant d\'être complété', meItem && meItem.action === 'complete' && meItem.wasCompleted === true);
  ok('6.12 R5 Poste terminé + nouvelle mission : redevient « en cours » (nouvelle tâche non cochée)', Me2.tasks.length === Me.tasks.length + 1 && Me2.tasks[Me2.tasks.length - 1].text === 'Nouvelle mercredi' && Me2.tasks[Me2.tasks.length - 1].done === false && !Me2.tasks.every(t => t.done));
  ok('6.13 R5 Anciennes missions toujours cochées, technicien inchangé, identifiants conservés', Me2.tasks.slice(0, Me.tasks.length).every((t, i) => t.done === true && t.id === Me.tasks[i].id) && Me2.userId === 'u-alban');
  r = await apply(VW);
  ok('6.14 Deux applications successives : aucune écriture la 2e fois, aucun doublon', !r.written && !dup(await week(VW)) && JSON.stringify(await week(VW)) === JSON.stringify(vw));
  // R5 : jamais de jour passé ni du jour protégé (aujourd'hui exclu).
  const prot = await ev(async (a) => {
    const tpl = MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[a.id])));
    tpl.days.lundi[a.k].missions.push({ id: 'm-x1', text: 'Après coup lundi', order: 9 }); tpl.days.mercredi[a.k].missions.push({ id: 'm-x2', text: 'Après coup mercredi', order: 9 }); tpl.days.jeudi[a.k].missions.push({ id: 'm-x3', text: 'Après coup jeudi', order: 9 });
    const wk = JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_slots[a.wk]));
    const p = MX.DB.previewWeekTemplateApplication(wk, tpl, a.wk, { todayDateStr: MX.dateForWeekDay(a.wk, 'mercredi'), nowTime: '10:00', skipToday: true, todayWeekKey: a.wk });
    const f = d => (p.items.find(i => i.dayId === d && i.columnKey === a.k) || {}).reason;
    return [f('lundi'), f('mercredi'), f('jeudi')].join(',');
  }, { id: T.id, wk: VW, k: T.k.matin });
  ok('6.15 R5 Jours passés et jour protégé jamais complétés (lundi passé, mercredi = aujourd\'hui exclu, jeudi complété)', prot === 'past-day,today-excluded,missing-missions', prot);

  // R3 : opérations rejouées (« Réessayer » après une réponse perdue) jamais exécutées deux fois.
  await op({ type: 'add', dayId: 'jeudi', colKey: T.k.journee, text: 'À supprimer', missionId: 'm-del' });
  let vA = (await tplDoc()).version;
  const rm1 = await op({ type: 'remove', missionId: 'm-del' }), rm2 = await op({ type: 'remove', missionId: 'm-del' });
  ok('6.16 R3 Suppression rejouée : succès « déjà fait », aucune 2e écriture, aucune autre mission retirée', rm1.ok && !rm1.unchanged && rm2.ok && rm2.unchanged && (await tplDoc()).version === vA + 1 && cell(await tplDoc(), 'jeudi', 'journee').length === 0);
  await op({ type: 'add', dayId: 'jeudi', colKey: T.k.journee, text: 'Premier', missionId: 'm-p1' });
  await op({ type: 'add', dayId: 'jeudi', colKey: T.k.soir, text: 'À déplacer', missionId: 'm-mv' });
  vA = (await tplDoc()).version;
  const mv1 = await op({ type: 'move', missionId: 'm-mv', toDayId: 'jeudi', toColKey: T.k.journee }), mv2 = await op({ type: 'move', missionId: 'm-mv', toDayId: 'jeudi', toColKey: T.k.journee });
  d = await tplDoc();
  ok('6.17 R3 Déplacement rejoué (fin de liste) : déplacé une seule fois', mv1.ok && mv2.ok && mv2.unchanged && d.version === vA + 1 && cell(d, 'jeudi', 'journee').join('|') === 'Premier|À déplacer' && cell(d, 'jeudi', 'soir').length === 0);
  const mv3 = await op({ type: 'move', missionId: 'm-mv', toDayId: 'jeudi', toColKey: T.k.journee, toIndex: 0 }), mv4 = await op({ type: 'move', missionId: 'm-mv', toDayId: 'jeudi', toColKey: T.k.journee, toIndex: 0 });
  d = await tplDoc();
  ok('6.18 R3 Réorganisation rejouée (position) : même résultat, pas de 2e écriture', mv3.ok && !mv3.unchanged && mv4.ok && mv4.unchanged && cell(d, 'jeudi', 'journee').join('|') === 'À déplacer|Premier');
  const ed1 = await op({ type: 'edit', missionId: 'm-mv', text: 'Déplacée et renommée' }), ed2 = await op({ type: 'edit', missionId: 'm-mv', text: 'Déplacée et renommée' });
  ok('6.19 R3 Modification rejouée : succès « déjà fait », aucune 2e écriture', ed1.ok && !ed1.unchanged && ed2.ok && ed2.unchanged && cell(await tplDoc(), 'jeudi', 'journee').join('|') === 'Déplacée et renommée|Premier');
  const ad2 = await op({ type: 'add', dayId: 'jeudi', colKey: T.k.journee, text: 'Premier', missionId: 'm-p1' });
  ok('6.20 R3 Ajout rejoué (même identifiant) : aucun doublon', ad2.ok && ad2.unchanged && cell(await tplDoc(), 'jeudi', 'journee').filter(x => x === 'Premier').length === 1);

  // ═══ 7. Remise à plat (option replaceNotStarted, script de reconstruction uniquement) ═══
  const RW = W.ordinary[6];
  await ev(async (a) => {
    const inst = (id, name, tasks, user) => ({ id, templateId: 'ancien', name, icon: '', color: '#6B7280', start: '', end: '', order: 0, userId: user || null, userName: user || '', tasks: tasks.map((t, i) => ({ id: id + '-' + i, text: t[0], order: i, done: !!t[1] })) });
    const mv = inst('J-soir', 'Soir', [['Ronde']]); mv.tasks.push({ id: 'mv-1', text: 'Déplacée', order: 1, done: false, movedFrom: 'J-matin' });
    await window.__mockDb.collection('week_slots').doc(a.wk).set({ weekKey: a.wk, weekLabel: 'x', days: {
      lundi: [inst('L-matin', 'Matin (Lundi)', [['Ancienne A'], ['Ancienne B']], 'bryan'), inst('L-soir', 'Soir', [['Ancienne soir']])],
      mardi: [inst('M-matin', 'Matin', [['Commencée', true], ['Pas faite']], 'jordan'), inst('M-journee', 'Journée', [['Avec note']])],
      mercredi: [inst('W-matin', 'Matin', [['Doublon 1']]), inst('W-matin2', 'Matin', [['Doublon 2']])],
      jeudi: [inst('J-matin', 'Matin', []), mv],
      vendredi: [inst('V-ext', 'EXT', [['Hors modèle']], 'kevin')] } });
    await window.__mockDb.collection('config').doc('notes').set({ ['mardi_M-journee_M-journee-0']: 'note' }, { merge: true });
  }, { wk: RW });
  const rwBefore = await week(RW);
  const rApply = (o) => ev(async (a) => { const r = await MX.DB.applyWeekTemplateToWeek(a.wk, 'x', a.id, a.o, 'Script'); return { written: r.written, counts: r.counts, items: r.items.map(i => ({ day: i.dayId, col: i.columnName, action: i.action, reason: i.reason })) }; }, { wk: RW, id: T.id, o });
  r = await rApply({ replaceNotStarted: true });
  let rw = await week(RW);
  const tplNow = await tplDoc();
  const reason = (day, col) => (r.items.find(i => i.day === day && i.col === col) || {}).reason;
  const lmR = rw.lundi.find(i => i.id === 'L-matin');
  ok('7.1 Poste préparé avant la V2, non commencé : REMPLACÉ par le poste du modèle (missions du modèle, provenance), technicien et identifiant conservés',
    reason('lundi', 'Matin') === 'not-started' && lmR.userId === 'bryan' && lmR.name === 'Matin' && JSON.stringify(lmR.tasks.map(t => t.text)) === JSON.stringify(cell(tplNow, 'lundi', 'matin')) && Array.isArray(lmR.tplMissionIds) && lmR.tasks.every(t => t.tplMissionId && !t.done), JSON.stringify(lmR.tasks.map(t => t.text)));
  ok('7.2 Poste commencé (case cochée) : jamais remplacé', reason('mardi', 'Matin') === 'started' && JSON.stringify(rw.mardi.find(i => i.id === 'M-matin')) === JSON.stringify(rwBefore.mardi.find(i => i.id === 'M-matin')));
  ok('7.3 Poste avec une note : jamais remplacé (has-activity)', reason('mardi', 'Journée') === 'has-activity' && JSON.stringify(rw.mardi.find(i => i.id === 'M-journee')) === JSON.stringify(rwBefore.mardi.find(i => i.id === 'M-journee')));
  ok('7.4 Deux postes du même rôle le même jour : aucun remplacement, signalé (duplicate-role)', reason('mercredi', 'Matin') === 'duplicate-role' && JSON.stringify(rw.mercredi.filter(i => /^W-/.test(i.id))) === JSON.stringify(rwBefore.mercredi));
  ok('7.5 Postes avec une tâche déplacée (départ ou arrivée) : jamais remplacés (customized)', reason('jeudi', 'Matin') === 'customized' && reason('jeudi', 'Soir') === 'customized' && JSON.stringify(rw.jeudi.filter(i => /^J-/.test(i.id))) === JSON.stringify(rwBefore.jeudi));
  ok('7.6 Poste hors modèle (EXT) : conservé tel quel ; jour sans poste du modèle : postes créés', JSON.stringify(rw.vendredi.find(i => i.id === 'V-ext')) === JSON.stringify(rwBefore.vendredi[0]) && rw.vendredi.length > 1 && (rw.samedi || []).length === 1);
  const r2nd = await rApply({ replaceNotStarted: true });
  ok('7.7 Deuxième reconstruction : rien d\'écrit (les postes créés ou remplacés par la V2 suivent R1)', !r2nd.written && JSON.stringify(await week(RW)) === JSON.stringify(rw), JSON.stringify(r2nd.counts));
  const pvNoAct = await ev(async (a) => { const tpl = MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[a.id]))); return MX.DB.previewWeekTemplateApplication(a.doc, tpl, a.wk, { replaceNotStarted: true }).items.filter(i => i.action === 'replace').length; }, { id: T.id, wk: RW, doc: { days: rwBefore } });
  ok('7.8 Sans relevé d\'activité (notes, photos, transferts) : aucun remplacement possible', pvNoAct === 0);
  const pvPast = await ev(async (a) => { const tpl = MX.DB.normalizeWeekTemplate(JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[a.id]))); const act = { noteKeys: [], photoKeys: [], transferTaskIds: [], coveredTaskIds: ['L-matin-0', 'L-matin-1', 'L-soir-0'] }; return MX.DB.previewWeekTemplateApplication(a.doc, tpl, a.wk, { replaceNotStarted: true, activity: act, todayDateStr: MX.dateForWeekDay(a.wk, 'mardi'), nowTime: '23:59', todayWeekKey: a.wk }).items.filter(i => i.dayId === 'lundi').map(i => i.reason).join(','); }, { id: T.id, wk: RW, doc: { days: rwBefore } });
  ok('7.9 Jours passés : jamais remplacés', /^(past-day,?)+$/.test(pvPast), pvPast);
  ok('7.10 Aucun doublon après reconstruction', !dup(await week(RW)));

  ok('4.1 Aucune erreur JS', pageErrors.length === 0, pageErrors.join(' | '));
  await browser.close();
  clearTimeout(_globalTimeout);
  console.log('\n' + (failures ? failures + ' ÉCHEC(S)' : 'TOUS LES TESTS PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
