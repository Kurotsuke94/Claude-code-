// Tests Playwright (mock-firebase.js, AUCUNE base réelle) — RVI TECHNICIENS,
// phase 3 : TABLEAU DE BORD en lecture seule (assets/js/pages/rvi.js + moteur
// assets/js/utils/rvi-engine.js). Jeu de données de test : résultats attendus
// calculés À LA MAIN (voir commentaires), plusieurs mois aux objectifs et
// sources différents, missions vérifiées / non vérifiées, interventions
// multi-techniciens, identités inconnue et ambiguë, et cas limites (aucune
// source, aucun bénéficiaire, aucun élément éligible, mois sans configuration).
// Vérifie aussi qu'AUCUNE écriture n'est faite (base strictement identique).
// Captures : écrites seulement si MX_SHOTS (dossier HORS dépôt) est défini.
const path = require('path');
const fs = require('fs');
const { chromium } = require('/opt/node22/lib/node_modules/playwright');
const BASE = 'http://127.0.0.1:8811';
const MOCK_FB = path.join(__dirname, 'mock-firebase.js');
const SEED = path.join(__dirname, 'gst_seed.js');
const SHOTS = process.env.MX_SHOTS || '';

let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra ? ' — ' + extra : '')); } else { oks++; console.log('ok   ' + label + (extra ? ' — ' + extra : '')); } }
async function shot(page, name) { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: false }); } }
setTimeout(() => { console.error('\nTIMEOUT GLOBAL (240s) — le process est arrêté de force.'); process.exit(1); }, 240000);
async function bootPage(page) {
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  await page.addInitScript({ path: MOCK_FB });
  await page.addInitScript({ path: SEED });
  await page.addInitScript({ content: "document.addEventListener('DOMContentLoaded',function(){var s=document.createElement('style');s.textContent='#ver-modal-overlay{display:none!important}';document.head.appendChild(s);});" });
  await page.route('**://*.gstatic.com/**', r => r.abort());
  await page.route('**://*.googleapis.com/**', r => r.abort());
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  const mock = await page.evaluate(() => !!(window.__mockDb && window.firebase && window.firebase.firestore() === window.__mockDb));
  if (!mock) { console.error('ERREUR ENVIRONNEMENT : mock-firebase inactif.'); process.exit(1); }
  await page.waitForTimeout(1800);
  await page.evaluate(async () => { await window.__seedGst(); });
  await page.waitForTimeout(400);
  return pageErrors;
}
async function pinLogin(page, userId, pin) {
  await page.evaluate((u) => { MX.Auth.selectUser(u); }, userId);
  await page.waitForTimeout(150);
  await page.evaluate((p) => { document.getElementById('pin-input').value = p; }, pin);
  await page.evaluate(async () => { await MX.Auth.confirmPin(); });
  await page.waitForTimeout(400);
}
const ev = (page, fn, a) => page.evaluate(fn, a);

// ── Jeu de données (mois passés fixes : tout est « dû ») ──
// Octobre 2026 : objectif 70 %, Checklist + Interventions ; bénéficiaires Jordan, Dorian, Kevin, Sophie.
//  Semaine 2026_W41 (5–11 oct.) :
//   lundi  Jordan « Matin » x x x o            → 3/4
//          Dorian « Soir »  x o o o            → 1/4
//          poste NON attribué (3 tâches)       → exclu
//   mardi  Jordan « Journée » o o : t0 CONFIRMÉE (réussie), t1 NEUTRALISÉE (motif) → 1/1
//   mercredi Kevin « Matin » x x : t1 DÉCLARÉE NON RÉALISÉE (motif) → 1/2
//  Interventions : iv1 terminée Jordan+Dorian (08/10) ; iv2 en cours Dorian (09/10) ; iv3 annulée Jordan ;
//   iv4 terminée « Inconnu » ; iv5 ouverte sans échéance Jordan ; iv6 terminée Kevin + décision NON CONFORME ;
//   iv7 terminée « Alex » (deux utilisateurs) → ambiguë.
//  Attendu : Jordan (3+1+1)/(4+1+1) = 5/6 = 83,3 % ATTEINT ; Dorian (1+1)/(4+2) = 2/6 = 33,3 % NON ATTEINT ;
//   Kevin (1+0)/(2+1) = 1/3 = 33,3 % NON ATTEINT ; Sophie : DONNÉES INSUFFISANTES.
//   Équipe : Checklist 6/11 ; interventions UNIQUES iv1 ✓, iv2 ✗, iv6 ✗ = 1/3 ; taux (6+1)/(11+3) = 50 %.
// Septembre 2026 : objectif 60 %, Checklist seule ; Jordan seul ; W38 Jordan x o → 50 % NON ATTEINT.
// Août 2026 : aucune source → « Configuration incomplète ». Juillet : aucune configuration.
// Juin 2026 : configuration sans bénéficiaire. Mai 2026 : Jordan, aucune semaine → « Données insuffisantes ».
async function seedData(page) {
  return ev(page, async () => {
    const db = window.__mockDb;
    const set = (p, d) => db.doc ? db.doc(p).set(d) : db.collection(p.split('/')[0]).doc(p.split('/').slice(1).join('/')).set(d);
    const C = (c, id, d) => db.collection(c).doc(id).set(d);
    await C('users', 'alex1', { name: 'Alex', role: 'technicien', rank: 'utilisateur' });
    await C('users', 'alex2', { name: 'Alex', role: 'technicien', rank: 'utilisateur' });
    const per = (from) => [{ from, fromDate: null, to: null, toDate: null, addedBy: 'Sophie', addedAt: '2026-05-01T08:00:00Z' }];
    for (const [id, name] of [['jordan', 'Jordan'], ['dorian', 'Dorian'], ['kevin', 'Kevin'], ['sophie', 'Sophie']]) await C('rvi_beneficiaries', id, { userId: id, displayName: name, knownNames: [name], periods: per('2026-05'), version: 1, updatedBy: 'Sophie' });
    const cfg = (month, target, ck, iv, parts) => C('rvi_config', month, { month, target, sources: { checklist: ck, interventions: iv }, participants: parts.map(id => ({ userId: id, name: id[0].toUpperCase() + id.slice(1) })), status: 'open', version: 1, updatedBy: 'Sophie' });
    await cfg('2026-10', 70, true, true, ['jordan', 'dorian', 'kevin', 'sophie']);
    await cfg('2026-09', 60, true, false, ['jordan']);
    await cfg('2026-08', 65, false, false, ['jordan']);
    await cfg('2026-06', 70, true, true, []);
    await cfg('2026-05', 70, true, false, ['jordan']);
    const post = (id, name, userId, userName, ticks) => ({ id, name, userId, userName, tasks: ticks.split('').map((c, k) => ({ id: id + '-t' + k, text: name + ' — mission ' + (k + 1), order: k, done: c === 'x' })) });
    await C('week_slots', '2026_W41', { weekKey: '2026_W41', weekLabel: 'S41', days: {
      lundi: [post('pJ1', 'Matin', 'jordan', 'Jordan', 'xxxo'), post('pD1', 'Soir', 'dorian', 'Dorian', 'xooo'), post('pU1', 'Journée', null, '', 'xxx')],
      mardi: [post('pJ2', 'Journée', 'jordan', 'Jordan', 'oo')],
      mercredi: [post('pK1', 'Matin', 'kevin', 'Kevin', 'xx')],
    } });
    await C('week_slots', '2026_W38', { weekKey: '2026_W38', weekLabel: 'S38', days: { mardi: [post('pS1', 'Matin', 'jordan', 'Jordan', 'xo')] } });
    const dec = (wk, id, d) => db.collection('rvi_verifications').doc(wk).collection('decisions').doc(id).set(d);
    await dec('2026_W41', 'd1', { key: '2026_W41|mardi|pJ2|pJ2-t0', decision: 'confirmed', by: 'Sophie', at: '2026-10-07T09:00:00Z', doneSeen: false });
    await dec('2026_W41', 'd2', { key: '2026_W41|mardi|pJ2|pJ2-t1', decision: 'neutralized', reason: 'Local inaccessible (travaux)', by: 'Sophie', at: '2026-10-07T09:00:00Z' });
    await dec('2026_W41', 'd3', { key: '2026_W41|mercredi|pK1|pK1-t1', decision: 'not_done', reason: 'Cochée mais non faite (contrôle)', by: 'Sophie', at: '2026-10-08T09:00:00Z', doneSeen: true });
    await C('rvi_decisions', 'i6', { month: '2026-10', interventionId: 'iv6', decision: 'non_conforme', reason: 'Reprise nécessaire', by: 'Sophie', at: '2026-10-11T09:00:00Z' });
    const iv = (id, title, status, assignedTo, endDate) => C('interventions', id, Object.assign({ title, status, assignedTo }, endDate ? { endDate } : {}));
    await iv('iv1', 'Fuite chaufferie', 'terminee', ['Jordan', 'Dorian'], '2026-10-08');
    await iv('iv2', 'Réglage CTA', 'en_cours', ['Dorian'], '2026-10-09');
    await iv('iv3', 'Annulée', 'annulee', ['Jordan'], '2026-10-07');
    await iv('iv4', 'Technicien inconnu', 'terminee', ['Inconnu'], '2026-10-06');
    await iv('iv5', 'Sans échéance', 'a_prendre_en_charge', ['Jordan'], null);
    await iv('iv6', 'Non conforme', 'terminee', ['Kevin'], '2026-10-10');
    await iv('iv7', 'Nom ambigu', 'terminee', ['Alex'], '2026-10-05');
    // Avril 2026 (décisions validées) : Interventions seules, objectif 70 %, Jordan + Dorian.
    //  iv8 partagée terminée + « non conforme » pour Dorian SEUL → Jordan 1/1, Dorian 0/1 ;
    //   équipe : comptée UNE fois, réussie (validation globale positive).
    //  iv9 sans échéance, créée en mars, VALIDÉE le 3 avril → avril (Jordan 1/1).
    //  iv10 sans échéance, créée en avril, validée le 4 mai → absente d'avril.
    //  Attendu : Jordan 2/2 (100 %), Dorian 0/1 (0 %), équipe 2/2.
    await cfg('2026-04', 70, false, true, ['jordan', 'dorian']);
    await C('interventions', 'iv8', { title: 'Partagée avril', status: 'terminee', assignedTo: ['Jordan', 'Dorian'], endDate: '2026-04-10' });
    await C('interventions', 'iv9', { title: 'Créée en mars, validée en avril', status: 'terminee', assignedTo: ['Jordan'], createdAt: '2026-03-25T09:00:00Z', completedAt: '2026-04-03T10:00:00Z' });
    await C('interventions', 'iv10', { title: 'Créée en avril, validée en mai', status: 'terminee', assignedTo: ['Jordan'], createdAt: '2026-04-20T09:00:00Z', completedAt: '2026-05-04T10:00:00Z' });
    await C('rvi_decisions', 'i8', { month: '2026-04', interventionId: 'iv8', userId: 'dorian', decision: 'non_conforme', reason: 'Part de Dorian à reprendre', by: 'Sophie', at: '2026-04-11T09:00:00Z' });
    return true;
  });
}
const rowOf = (page, id) => ev(page, (u) => { const r = document.querySelector('.rvi-trow[data-user="' + u + '"]'); if (!r) return null; const q = (s) => (r.querySelector(s) || {}).textContent || ''; return { rate: q('.rvi-tc-rate b').trim(), st: q('.rvi-st').trim(), cells: Array.from(r.querySelectorAll('.rvi-tc-k')).map(x => x.textContent.trim()) }; }, id);
async function openMonth(page, m) { await ev(page, (x) => MX.Pages.Rvi.setMonth(x), m); await page.waitForFunction((x) => { const s = MX.Pages.Rvi._state(); return s.dash.some(d => d === x + ':ok' || d === x + ':err'); }, m, { timeout: 8000 }); await page.waitForTimeout(250); await ev(page, () => MX.Pages.Rvi.render()); await page.waitForTimeout(150); }

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1200 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = await bootPage(page);
  await pinLogin(page, 'sophie', '9999');
  await seedData(page);
  await page.waitForTimeout(300);
  const before = await ev(page, () => JSON.stringify(window.__mockDb._debugStore));

  // ═══ 0. Accès par Missions → Supervision équipe ═══
  await ev(page, () => { MX.showPage('mes-missions'); MX.MM.setView('team'); });
  await page.waitForTimeout(500);
  ok('0.1 Missions → Supervision équipe : bouton « RVI Techniciens »', await page.isVisible('.mm-sv-switch-rvi'));
  await page.click('.mm-sv-switch-rvi');
  await page.waitForTimeout(500);
  ok('0.2 Ouvre le tableau de bord RVI (onglet par défaut)', await ev(page, () => MX.Pages.Rvi._state().tab === 'dash') && await page.isVisible('#rvi-provisoire'));

  // ═══ 1. Octobre 2026 : deux sources ═══
  await openMonth(page, '2026-10');
  ok('1.1 Résultat PROVISOIRE signalé (mois non clôturé)', /Résultat provisoire/.test(await page.textContent('#rvi-provisoire')));
  ok('1.2 Configuration affichée : objectif 70 %, Checklist et Interventions actives, 4 bénéficiaires', (await page.textContent('#rvi-dash-target')).trim() === '70 %' && (await page.$$('.rvi-chip.is-on')).length === 2);
  const J = await rowOf(page, 'jordan'), Dr = await rowOf(page, 'dorian'), K = await rowOf(page, 'kevin'), So = await rowOf(page, 'sophie');
  ok('1.3 Jordan : 83,3 % (5/6), écart +13,3 pts, RVI atteint', J && J.rate === '83 %' && J.cells.some(c => /5 \/ 6/.test(c)) && J.cells.some(c => /\+13,3 pts/.test(c)) && /RVI atteint/.test(J.st), JSON.stringify(J));
  ok('1.4 Dorian : 33 % (2/6), sous l\'objectif (−36,7 pts)', Dr && Dr.rate === '33 %' && Dr.cells.some(c => /2 \/ 6/.test(c)) && Dr.cells.some(c => /−36,7 pts/.test(c)) && /Non atteint/.test(Dr.st), JSON.stringify(Dr));
  ok('1.5 Kevin : 1/3 (mission « non réalisée » + intervention « non conforme »), non atteint', K && K.cells.some(c => /1 \/ 3/.test(c)) && /Non atteint/.test(K.st));
  ok('1.6 Sophie (aucun élément) : « Données insuffisantes », jamais 0 %', So && So.rate === '—' && /Données insuffisantes/.test(So.st) && !So.cells.some(c => /(^|[^0-9,])0 %/.test(c)));
  ok('1.7 Synthèse : 1 / 3 techniciens atteints (Sophie non comptée en échec)', /1 \/ 3/.test(await page.textContent('.rvi-syn.is-ok')));
  ok('1.8 Synthèse : Checklist 6 / 11 ; interventions UNIQUES 1 / 3 (iv1 partagée comptée une fois)', /6 \/ 11/.test(await page.textContent('.rvi-syn.is-vio')) && /1 \/ 3/.test(await page.textContent('.rvi-syn.is-blue')));
  ok('1.9 Taux global 50 % (7 / 14) — pondéré par les volumes ; 1 atteint · 2 sous l\'objectif · 1 données insuffisantes', /50,0 %|50 %/.test(await page.textContent('#rvi-team-rate')) && /\(7 \/ 14\)/.test(await page.textContent('.rvi-syn-foot')) && /1<\/b> atteint · <b>2<\/b> sous l'objectif · <b>1<\/b> données insuffisantes/.test(await ev(page, () => document.querySelector('.rvi-syn-foot').innerHTML)));
  const consistent = await ev(page, () => { const st = MX.Pages.Rvi._state(); return st.dash.indexOf('2026-10:ok') !== -1; });
  ok('1.10 Calcul effectué par le moteur existant (MX.Rvi, algorithme rvi-2)', consistent && /algorithme rvi-2/.test(await page.textContent('.rvi-trace')) && /Rien n'est enregistré/.test(await page.textContent('.rvi-trace')));
  ok('1.11 Évolution vs septembre (mois précédent configuré) : Jordan +33,3 pts', J.cells.some(c => /\+33,3 pts/.test(c)), J.cells.join(' | '));
  ok('1.12 Graphique d\'évolution : séries « Taux équipe » et « Objectif »', await page.isVisible('#rvi-evol-chart') && /Taux équipe/.test(await page.textContent('#rvi-evol-chart')) && /Objectif/.test(await page.textContent('#rvi-evol-chart')));
  await shot(page, 'd01-octobre');

  // ═══ 2. Détail d'un technicien ═══
  await page.click('.rvi-trow[data-user="jordan"]');
  await page.waitForTimeout(300);
  const det = await page.textContent('#rvi-detail');
  ok('2.1 Détail Jordan : taux, objectif, Checklist 4/5 (1 vérifiée, 4 non vérifiées), Interventions 1/1, période', /RVI atteint/.test(det) && /Checklist : 4 \/ 5/.test(det) && /1 vérifiée\(s\), 4 non vérifiée\(s\)/.test(det) && /Interventions : 1 \/ 1/.test(det) && /Octobre 2026/.test(det), det.slice(0, 300));
  ok('2.2 Missions : groupes « Confirmées », « Cochées non vérifiées », « Non cochées », « Neutralisées » (motif)', /Confirmées réalisées par le responsable/.test(det) && /Cochées, non vérifiées/.test(det) && /Non cochées, non vérifiées/.test(det) && /Neutralisées/.test(det) && /Local inaccessible \(travaux\)/.test(det));
  ok('2.3 Remontée à la source : semaine, jour, poste de chaque mission', /2026_W41 · lundi · Matin/.test(det) && /2026_W41 · mardi · Journée/.test(det));
  await page.click('#rvi-detail .rvi-dtab:has-text("Interventions")');
  await page.waitForTimeout(200);
  const detI = await page.textContent('#rvi-detail');
  ok('2.4 Interventions de Jordan : « Fuite chaufferie » terminée (plusieurs techniciens), annulée exclue', /Fuite chaufferie/.test(detI) && /plusieurs techniciens/.test(detI) && /Annulée/.test(detI));
  await page.click('.rvi-trow[data-user="kevin"]');
  await page.waitForTimeout(300);
  let dk = await page.textContent('#rvi-detail');
  ok('2.5 Détail Kevin : mission « déclarée non réalisée » avec motif', /Déclarées non réalisées/.test(dk) && /Cochée mais non faite/.test(dk));
  await page.click('#rvi-detail .rvi-dtab:has-text("Interventions")');
  await page.waitForTimeout(200);
  dk = await page.textContent('#rvi-detail');
  ok('2.6 Détail Kevin : intervention « non conforme » (décision et motif)', /Non conformes/.test(dk) && /Reprise nécessaire/.test(dk));
  await page.click('.rvi-trow[data-user="dorian"]');
  await page.waitForTimeout(200);
  await page.click('#rvi-detail .rvi-dtab:has-text("Interventions")');
  await page.waitForTimeout(200);
  ok('2.7 Détail Dorian : intervention non terminée à l\'échéance (statut « en_cours »)', /Non terminées à l'échéance/.test(await page.textContent('#rvi-detail')) && /en_cours/.test(await page.textContent('#rvi-detail')));
  await shot(page, 'd02-detail');
  const rev = await page.textContent('#rvi-review');
  ok('2.8 Éléments à examiner : missions de poste non attribué (3)', /Missions de postes non attribués\s*3/.test(rev), rev.slice(0, 200));
  ok('2.9 Identités inconnue (« Inconnu ») et ambiguë (« Alex », 2 utilisateurs) à rattacher', /Identités inconnues ou ambiguës à rattacher\s*2/.test(rev) && /Inconnu/.test(rev) && /Alex/.test(rev) && /2 utilisateurs/.test(rev));
  ok('2.10 Intervention sans date de rattachement listée', /Interventions sans date permettant un rattachement mensuel\s*1/.test(rev) && /Sans échéance/.test(rev));
  await page.click('button:has-text("Aide RVI")');
  await page.waitForTimeout(200);
  const rules = await page.textContent('#rvi-rules');
  ok('2.11 Aide RVI : règles affichées, dont les DEUX règles validées (intervention partagée, validation effective)', /jamais la moyenne de deux pourcentages/.test(rules) && /validation globale/.test(rules) && /jamais sa date de création/.test(rules) && !(await page.$('#rvi-pending')));

  // ═══ 2b. Avril 2026 : décisions validées ═══
  await openMonth(page, '2026-04');
  const JA = await rowOf(page, 'jordan'), DA = await rowOf(page, 'dorian');
  ok('2b.1 Partagée « non conforme » pour Dorian seul : Jordan 2/2, Dorian 0/1 (chacun selon SA validation)', JA && JA.cells.some(c => /2 \/ 2/.test(c)) && DA && DA.cells.some(c => /0 \/ 1/.test(c)), JSON.stringify([JA, DA]));
  ok('2b.2 Équipe : interventions UNIQUES 2 / 2 (partagée comptée une fois, réussie par validation globale)', /2 \/ 2/.test(await page.textContent('.rvi-syn.is-blue')));
  ok('2b.3 Créée en mars, validée en avril : comptée en avril ; créée en avril, validée en mai : absente', await ev(page, () => { MX.Pages.Rvi.selTech('jordan'); MX.Pages.Rvi.setDtab('interventions'); const t = document.getElementById('rvi-detail').textContent; return /Créée en mars, validée en avril/.test(t) && /date de validation/.test(t) && !/validée en mai/.test(t); }));
  const dD = await ev(page, () => { MX.Pages.Rvi.selTech('dorian'); MX.Pages.Rvi.setDtab('interventions'); return document.getElementById('rvi-detail').textContent; });
  ok('2b.4 Détail Dorian : non conforme, décision PROPRE à ce technicien, validation globale réussie', /Non conformes/.test(dD) && /décision propre à ce technicien/.test(dD) && /validation globale : réussie/.test(dD) && /Part de Dorian à reprendre/.test(dD));
  await ev(page, () => MX.Pages.Rvi.selTech('dorian'));

  // ═══ 3. Autres mois ═══
  await openMonth(page, '2026-09');
  const J9 = await rowOf(page, 'jordan');
  ok('3.1 Septembre : objectif 60 %, Checklist SEULE (interventions ignorées) → Jordan 1/2 = 50 %, non atteint', (await page.textContent('#rvi-dash-target')).trim() === '60 %' && J9 && J9.rate === '50 %' && /Non atteint/.test(J9.st) && J9.cells.some(c => /désactivée/.test(c)), JSON.stringify(J9));
  await openMonth(page, '2026-08');
  ok('3.2 Août : aucune source → « Configuration incomplète », aucun taux', (await page.getAttribute('#rvi-dash-state', 'data-status')) === 'configuration-incomplete' && /Configuration incomplète/.test(await page.textContent('#rvi-dash-state')));
  await ev(page, () => MX.Pages.Rvi.setMonth('2026-07'));
  await page.waitForTimeout(300);
  ok('3.3 Juillet (sans configuration) : « Mois sans résultat exploitable »', /Mois sans résultat exploitable/.test(await page.textContent('#rvi-dash-state')));
  await openMonth(page, '2026-06');
  ok('3.4 Juin : « Aucun bénéficiaire ce mois »', (await page.getAttribute('#rvi-dash-state', 'data-status')) === 'aucun-beneficiaire');
  await openMonth(page, '2026-05');
  ok('3.5 Mai : aucun élément éligible → « Données insuffisantes » (pas 0 %)', (await page.getAttribute('#rvi-dash-state', 'data-status')) === 'donnees-insuffisantes' && (await rowOf(page, 'jordan')).rate === '—');
  await openMonth(page, '2026-10');
  ok('3.6 Retour en octobre : résultats inchangés (Jordan 83 %, objectif 70 %)', (await rowOf(page, 'jordan')).rate === '83 %' && (await page.textContent('#rvi-dash-target')).trim() === '70 %');

  // ═══ 4. Indépendance des mois ═══
  await ev(page, async () => { await window.__mockDb.collection('rvi_config').doc('2026-09').set({ target: 45 }, { merge: true }); });
  await page.waitForTimeout(600);
  await openMonth(page, '2026-10');
  ok('4.1 Objectif de septembre modifié : octobre inchangé (70 %, Jordan 83 %)', (await page.textContent('#rvi-dash-target')).trim() === '70 %' && (await rowOf(page, 'jordan')).rate === '83 %');
  await ev(page, async () => { await window.__mockDb.collection('rvi_config').doc('2026-09').set({ target: 60 }, { merge: true }); });
  await page.waitForTimeout(400);

  // ═══ 5. Lecture seule ═══
  const after = await ev(page, () => JSON.stringify(window.__mockDb._debugStore));
  // La base factice crée une entrée VIDE quand on LIT une sous-collection inexistante
  // (aucun document) : ces entrées vides sont ignorées, tout document est comparé.
  const docs = (j) => { const o = JSON.parse(j); Object.keys(o).forEach(k => { if (!Object.keys(o[k] || {}).length) delete o[k]; }); o.rvi_config = null; return JSON.stringify(o); };
  ok('5.1 Aucune écriture par le tableau de bord : tous les documents identiques (hors modification volontaire du test 4.1, rétablie)', JSON.parse(after).rvi_config['2026-09'].target === 60 && docs(after) === docs(before));
  ok('5.2 Aucune erreur JS (ordinateur)', errs.length === 0, errs.join(' | '));
  await ctx.close();

  // ═══ 6. Téléphone ═══
  const ctxM = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const pm = await ctxM.newPage();
  const errsM = await bootPage(pm);
  await pinLogin(pm, 'sophie', '9999');
  await seedData(pm);
  await ev(pm, () => MX.showPage('rvi'));
  await pm.waitForTimeout(400);
  await openMonth(pm, '2026-10');
  const noOverflow = () => ev(pm, () => document.documentElement.scrollWidth <= window.innerWidth + 1);
  ok('6.1 Téléphone : cartes compactes (en-tête de tableau masqué), aucun défilement horizontal', await noOverflow() && !(await pm.isVisible('.rvi-thead')) && (await pm.$$('.rvi-trow')).length === 4);
  ok('6.2 Téléphone : libellés visibles dans chaque carte (Objectif, Réussis, Écart)', /Objectif/.test(await pm.textContent('.rvi-trow[data-user="jordan"]')) && /Réussis/.test(await pm.textContent('.rvi-trow[data-user="jordan"]')));
  await shot(pm, 'd03-telephone');
  await pm.click('.rvi-trow[data-user="jordan"]');
  await pm.waitForTimeout(300);
  const sheet = await ev(pm, () => { const d = document.getElementById('rvi-detail'); const r = d.getBoundingClientRect(); return { pos: getComputedStyle(d).position, left: r.left, right: r.right, bottom: Math.round(r.bottom), h: window.innerHeight }; });
  ok('6.3 Téléphone : détail en panneau du bas (accès rapide), dans l\'écran', sheet.pos === 'fixed' && sheet.left >= 0 && sheet.right <= 391 && sheet.bottom <= sheet.h + 1, JSON.stringify(sheet));
  await shot(pm, 'd04-telephone-detail');
  await pm.click('#rvi-detail .rvi-close');
  await pm.waitForTimeout(200);
  ok('6.4 Téléphone : fermeture du détail', !(await pm.isVisible('#rvi-detail')));
  ok('6.5 Aucune erreur JS (téléphone)', errsM.length === 0, errsM.join(' | '));
  await ctxM.close();

  // ═══ 7. Tablette ═══
  const ctxT = await browser.newContext({ viewport: { width: 820, height: 1180 }, serviceWorkers: 'block' });
  const pt = await ctxT.newPage();
  const errsT = await bootPage(pt);
  await pinLogin(pt, 'sophie', '9999');
  await seedData(pt);
  await ev(pt, () => MX.showPage('rvi'));
  await pt.waitForTimeout(400);
  await openMonth(pt, '2026-10');
  ok('7.1 Tablette (820 px) : aucun défilement horizontal, détail sous le tableau', await ev(pt, () => document.documentElement.scrollWidth <= window.innerWidth + 1) && errsT.length === 0);
  await shot(pt, 'd05-tablette');
  await ctxT.close();
  await browser.close();
  console.log('\n' + oks + ' réussi(s), ' + failures + ' échec(s)');
  console.log(failures ? failures + ' ÉCHEC(S)' : 'TOUS LES TESTS PASSENT');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
