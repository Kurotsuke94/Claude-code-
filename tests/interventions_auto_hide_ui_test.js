// Tests d'INTERFACE — masquage automatique des interventions terminées
// (onglet Interventions), avec tests/mock-firebase.js (aucun réseau, aucune
// donnée de production). Serveur statique attendu sur 127.0.0.1:8811.
//   node tests/interventions_auto_hide_ui_test.js
//
// Le passage du temps est simulé en décalant Date.now() dans la page
// (window.__nowOffset) — aussi utilisé par le mock pour serverTimestamp().
//
// Couvre : liste principale / 7 filtres / compteurs = cartes affichées ;
// statistiques incluant les masquées ; fiche complète d'une masquée
// (rapport, commentaires, validation) ; ancienne terminée sans completedAt ;
// disparition automatique à l'échéance sans action ; changement de délai
// (temps réel, completedAt jamais modifié) ; déconnexion/reconnexion et
// nouvel appareil ; « Modifier » (transitions de statut) ; « Terminer » ;
// « Mes missions » ; Paramètres réservés aux responsables ; résumé
// Accueil/Checklist et Calendrier inchangés ; aucune suppression.
const path = require('path');
const { chromium } = require('/opt/node22/lib/node_modules/playwright');
const BASE = 'http://127.0.0.1:8811';
const MOCK_FB = path.join(__dirname, 'mock-firebase.js');
const SEED    = path.join(__dirname, 'gst_seed.js');

let failures = 0, oks = 0;
function ok(label, cond, extra) { if (!cond) { failures++; console.error('FAIL ' + label + (extra !== undefined ? ' — ' + extra : '')); } else { oks++; console.log('ok   ' + label); } }

setTimeout(() => { console.error('\nTIMEOUT GLOBAL (180s) — le process est arrêté de force.'); process.exit(1); }, 180000);

const H = 3600 * 1000;

async function blockRealFirebase(page) {
  await page.route('**://*.gstatic.com/**', r => r.abort());
  await page.route('**://*.googleapis.com/**', r => r.abort());
}
async function bootPage(page) {
  const pageErrors = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  // Horloge contrôlable : Date.now() = heure réelle + décalage.
  await page.addInitScript(() => {
    const realNow = Date.now.bind(Date);
    window.__nowOffset = 0;
    Date.now = () => realNow() + window.__nowOffset;
    // Trace des minuteries périodiques (vérifie le rafraîchissement de 60 s).
    window.__intervals = [];
    const si = window.setInterval;
    window.setInterval = function (fn, ms) { window.__intervals.push({ ms, src: String(fn).slice(0, 200) }); return si.apply(this, arguments); };
  });
  await page.addInitScript({ path: MOCK_FB });
  await page.addInitScript({ path: SEED });
  await blockRealFirebase(page);
  await page.goto(BASE + '/index.html', { waitUntil: 'load' });
  const mockActive = await page.evaluate(() => !!(window.__mockDb && window.firebase && window.firebase.firestore() === window.__mockDb));
  if (!mockActive) { console.error('ERREUR ENVIRONNEMENT : mock-firebase inactif.'); process.exit(1); }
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
  await page.waitForTimeout(400);
}
const ev = (page, fn, ...a) => page.evaluate(fn, ...a);
const wait = (page, ms) => page.waitForTimeout(ms || 250);

// Jeu de données — instants RELATIFS à "maintenant" (ms absolues figées une
// fois pour toutes, pour pouvoir re-semer EXACTEMENT les mêmes données sur un
// autre appareil).
function dataset(now) {
  const t = (ms) => ({ seconds: Math.floor(ms / 1000), nanoseconds: 0 });
  const created = (k) => t(now - 200 * H + k * 1000);
  return [
    { _k: 'A',  title: 'AH Terminée récente',   status: 'terminee', assignedTo: ['Kevin'], priority: 'normale', completedAt: t(now - 2 * H), completedBy: 'Kevin', createdAt: created(1) },
    { _k: 'B',  title: 'AH Terminée ancienne',  status: 'terminee', assignedTo: ['Kevin'], priority: 'haute', completedAt: t(now - 30 * H), completedBy: 'Kevin', createdAt: created(2),
      completionNotes: 'Remplacement du siphon', timeSpentMin: 45, description: 'Fuite sous évier', location: 'Chambre 12',
      interventionComments: [{ text: 'Pièce commandée', by: 'Kevin', ts: new Date(now - 40 * H).toISOString() }, { text: 'Pièce reçue', by: 'Sophie', ts: new Date(now - 32 * H).toISOString() }] },
    { _k: 'B2', title: 'AH Terminée très ancienne', status: 'terminee', assignedTo: ['Jordan'], priority: 'normale', completedAt: t(now - 50 * H), completedBy: 'Jordan', createdAt: created(3) },
    { _k: 'C',  title: 'AH Terminée limite',    status: 'terminee', assignedTo: ['Kevin'], priority: 'normale', completedAt: t(now - 6 * H + 60 * 1000), completedBy: 'Kevin', createdAt: created(4) },
    { _k: 'D',  title: 'AH Terminée ancienne sans date', status: 'terminee', assignedTo: ['Kevin'], priority: 'normale', doneDate: '2026-01-05', doneBy: 'Kevin', createdAt: t(now - 5000 * H),
      interventionComments: [{ text: 'Joint changé', by: 'Kevin', ts: '2026-01-05T09:00:00.000Z' }] },
    { _k: 'E',  title: 'AH Rouverte en cours',  status: 'en_cours', assignedTo: ['Kevin'], priority: 'normale', completedAt: t(now - 100 * H), createdAt: created(5) },
    { _k: 'F',  title: 'AH En pause',           status: 'en_pause', assignedTo: ['Dorian'], priority: 'normale', createdAt: created(6) },
    { _k: 'G',  title: 'AH À faire',            status: 'a_prendre_en_charge', assignedTo: ['Dorian'], priority: 'urgente', createdAt: created(7) },
    { _k: 'X',  title: 'AH Annulée',            status: 'annulee', assignedTo: ['Dorian'], priority: 'basse', completedAt: t(now - 100 * H), createdAt: created(8) },
  ];
}
async function seed(page, rows) {
  return ev(page, async (rows) => {
    const ids = {};
    for (const r of rows) { const d = Object.assign({}, r); delete d._k; const ref = await window.__mockDb.collection('interventions').add(d); ids[r._k] = ref.id; }
    return ids;
  }, rows);
}
async function getDoc(page, id) {
  return ev(page, async (id) => { const d = await window.__mockDb.collection('interventions').doc(id).get(); return d.exists ? JSON.parse(JSON.stringify(d.data())) : null; }, id);
}
async function allDocs(page) {
  return ev(page, async () => { const s = await window.__mockDb.collection('interventions').get(); const o = {}; s.docs.forEach(d => { o[d.id] = JSON.parse(JSON.stringify(d.data())); }); return o; });
}
async function gotoInt(page) { await ev(page, () => MX.showPage('interventions')); await wait(page, 300); }
async function setFilter(page, f) { await ev(page, (f) => MX.Pages.Int._setGestionFilter(f), f); await wait(page, 120); }
async function cardTitles(page) { return ev(page, () => Array.from(document.querySelectorAll('#int-body .int-card .int-card-title')).map(e => e.textContent)); }
async function pillCounts(page) {
  return ev(page, () => { const o = {}; document.querySelectorAll('#int-body .int-pill').forEach(p => { o[p.dataset.pill] = parseInt(p.querySelector('.int-pill-n').textContent, 10); }); return o; });
}
async function kpis(page) {
  return ev(page, () => { const o = {}; document.querySelectorAll('#int-body .int-kpi-card').forEach(k => { o[k.dataset.kpi] = { v: parseInt(k.querySelector('.int-kpi-val').textContent, 10), sub: (k.querySelector('.int-kpi-sub') || {}).textContent || '' }; }); return o; });
}
async function cardHtml(page, title) {
  return ev(page, (t) => { const c = Array.from(document.querySelectorAll('#int-body .int-card')).find(c => c.querySelector('.int-card-title').textContent === t); return c ? c.outerHTML : ''; }, title);
}
async function advance(page, ms) { await ev(page, (ms) => { window.__nowOffset += ms; }, ms); }
async function setConfig(page, hours) {
  await ev(page, async (h) => { await window.__mockDb.collection('config').doc('interventions_display').set({ hideCompletedAfterHours: h, updatedAt: { seconds: Date.now() / 1000 }, updatedBy: 'test' }); }, hours);
  await wait(page, 250);
}
async function clickConfirm(page) { await ev(page, () => document.querySelector('#m-actions .modal-btn.confirm')?.click()); await wait(page, 300); }
const has = (arr, t) => arr.includes(t);
const AH_TITLES = t => t.filter(x => x.startsWith('AH '));

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const NOW = Date.now();

  // ═══ 1. Responsable — liste, filtres, compteurs, fiche, temps, délai ═══
  let snapshotBefore;
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const errors = await bootPage(page);
    await pinLogin(page, 'sophie', '9999');
    await ev(page, (n) => { window.__nowOffset = n - Date.now() + window.__nowOffset; }, NOW);   // aligne l'horloge de la page sur NOW
    const ids = await seed(page, dataset(NOW));
    await gotoInt(page);
    ok('1.0 Délai par défaut (aucun document de configuration) = 6 h', (await ev(page, () => MX.Pages.Int.getHideHours())) === 6);

    // ── Liste principale ──
    await setFilter(page, '');
    let t = await cardTitles(page);
    ok('1.1 Liste principale : terminée il y a 2 h visible', has(t, 'AH Terminée récente'));
    ok('1.2 Liste principale : terminée il y a 30 h et 50 h MASQUÉES', !has(t, 'AH Terminée ancienne') && !has(t, 'AH Terminée très ancienne'));
    ok('1.3 Terminée il y a 5 h 59 : encore visible', has(t, 'AH Terminée limite'));
    ok('1.4 Ancienne terminée SANS completedAt : visible (jamais masquée sur une date supposée)', has(t, 'AH Terminée ancienne sans date'));
    ok('1.5 En cours (rouverte, ancien completedAt) / en pause / à prendre en charge : visibles', has(t, 'AH Rouverte en cours') && has(t, 'AH En pause') && has(t, 'AH À faire'));
    ok('1.6 Annulée (hors règle) : visible comme avant', has(t, 'AH Annulée'));
    ok('1.7 Mention « Date de validation inconnue » sur l\'ancienne terminée', (await cardHtml(page, 'AH Terminée ancienne sans date')).includes('Date de validation inconnue'));
    ok('1.8 Carte visible : « Validée le … · masquée le … »', /Validée le \d\d\/\d\d\/\d{4} \d\d:\d\d · masquée le \d\d\/\d\d\/\d{4} \d\d:\d\d/.test(await cardHtml(page, 'AH Terminée récente')));

    // ── Filtres : chiffre = nombre exact de cartes ──
    const pills = await pillCounts(page);
    ok('1.9 Les 7 filtres sont présents (Toutes, À prendre, En attente, En cours, Terminées visibles, Terminées masquées, En retard)',
      ['', 'a_prendre_en_charge', 'en_pause', 'en_cours', 'terminee', 'terminee_masquee', 'en_retard'].every(f => f in pills), JSON.stringify(Object.keys(pills)));
    const labels = await ev(page, () => Array.from(document.querySelectorAll('#int-body .int-pill')).map(p => p.textContent.replace(/\d+/g, '').trim()));
    ok('1.10 Libellés « Terminées visibles » et « Terminées masquées »', labels.includes('Terminées visibles') && labels.includes('Terminées masquées'), JSON.stringify(labels));
    let coherent = true, detail = [];
    for (const f of Object.keys(pills)) {
      await setFilter(page, f);
      const n = (await cardTitles(page)).length;
      const cnt = await ev(page, () => parseInt(document.querySelector('#int-body .int-count').textContent, 10));
      if (n !== pills[f] || cnt !== n) { coherent = false; detail.push(f + ':' + pills[f] + '≠' + n); }
    }
    ok('1.11 Pour CHAQUE filtre, le compteur = nombre de cartes affichées', coherent, detail.join(' '));

    // ── Statistiques : les masquées restent comptées ──
    const k = await kpis(page);
    const p2 = await pillCounts(page);
    ok('1.12 KPI Terminées = visibles + masquées', k.terminee.v === p2.terminee + p2.terminee_masquee, JSON.stringify([k.terminee, p2.terminee, p2.terminee_masquee]));
    ok('1.13 KPI Total = liste principale + masquées (rien ne disparaît des statistiques)', k[''].v === p2[''] + p2.terminee_masquee);
    ok('1.14 Détail « dont 2 masquées » affiché', k.terminee.sub === 'dont 2 masquées' && k[''].sub === 'dont 2 masquées', JSON.stringify(k.terminee));
    ok('1.15 KPI En cours inchangé par le masquage', k.en_cours.v === p2.en_cours);
    const sum = await ev(page, () => MX.Pages.Int._getSummary());
    ok('1.16 Résumé Accueil/Checklist (_getSummary) : terminées masquées toujours comptées', sum.terminee === k.terminee.v && sum.total === k[''].v, JSON.stringify([sum.terminee, sum.total]));
    const statsHtml = await ev(page, () => document.getElementById('int-body').innerHTML);
    ok('1.17 Section Statistiques toujours présente (calculée sur toutes les interventions)', statsHtml.includes('Terminées chronométrées'));

    // ── Terminées masquées ──
    await setFilter(page, 'terminee_masquee');
    t = AH_TITLES(await cardTitles(page));
    ok('1.18 Filtre « Terminées masquées » : B et B2, de la plus récente à la plus ancienne validation', t.join('|') === 'AH Terminée ancienne|AH Terminée très ancienne', t.join('|'));
    ok('1.19 Badge « Masquée » et note explicative', (await cardHtml(page, 'AH Terminée ancienne')).includes('Masquée') && (await ev(page, () => !!document.querySelector('.int-hidden-note'))));
    await ev(page, () => MX.Pages.Int._setFilter('sort', 'ancien')); await wait(page, 120);
    t = AH_TITLES(await cardTitles(page));
    ok('1.20 Tri « Plus anciennes » : ordre inversé sur la date de validation', t.join('|') === 'AH Terminée très ancienne|AH Terminée ancienne', t.join('|'));
    await ev(page, () => MX.Pages.Int._setFilter('sort', 'recent')); await wait(page, 120);
    await ev(page, () => MX.Pages.Int._setFilter('search', 'siphon')); await wait(page, 120);
    await ev(page, () => MX.Pages.Int._setFilter('search', 'Fuite sous')); await wait(page, 120);
    ok('1.21 Recherche fonctionnelle dans les masquées', AH_TITLES(await cardTitles(page)).join('|') === 'AH Terminée ancienne');
    await ev(page, () => MX.Pages.Int._setFilter('search', '')); await wait(page, 120);

    // ── Fiche complète d'une masquée ──
    await ev(page, (id) => MX.Pages.Int._viewInt(id), ids.B); await wait(page, 200);
    let m = await ev(page, () => document.getElementById('modal-bg').innerHTML);
    ok('1.22 Fiche masquée : description, lieu, rapport, temps passé', m.includes('Fuite sous évier') && m.includes('Chambre 12') && m.includes('Remplacement du siphon') && m.includes('45 min'));
    ok('1.23 Fiche masquée : les 2 commentaires (auteur, texte)', m.includes('Commentaires (2)') && m.includes('Pièce commandée') && m.includes('Pièce reçue') && m.includes('Sophie'));
    ok('1.24 Fiche masquée : date de validation et mention « masquée de la liste principale »', /Validée le \d\d\/\d\d\/\d{4} \d\d:\d\d/.test(m) && m.includes('masquée de la liste principale'));
    await ev(page, () => MX.closeModal());
    await ev(page, (id) => MX.Pages.Int._viewInt(id), ids.D); await wait(page, 200);
    m = await ev(page, () => document.getElementById('modal-bg').innerHTML);
    ok('1.25 Fiche ancienne terminée : « Date de validation inconnue (terminée le 05/01/2026, heure non enregistrée) » + commentaire', m.includes('Date de validation inconnue (terminée le 05/01/2026, heure non enregistrée)') && m.includes('Joint changé'));
    await ev(page, () => MX.closeModal());

    // ── Passage du temps, sans action de l'utilisateur ──
    await setFilter(page, '');
    ok('1.26 Avant échéance : « Terminée limite » visible', has(await cardTitles(page), 'AH Terminée limite'));
    await advance(page, 61 * 1000);
    await ev(page, () => MX.Pages.Int._autoHideTick()); await wait(page, 120);   // = rafraîchissement périodique (60 s)
    t = await cardTitles(page);
    ok('1.27 Échéance atteinte : « Terminée limite » disparaît automatiquement de la liste principale', !has(t, 'AH Terminée limite'));
    await setFilter(page, 'terminee_masquee');
    ok('1.28 … et apparaît dans « Terminées masquées »', has(await cardTitles(page), 'AH Terminée limite'));
    const timerOn = await ev(page, () => window.__intervals.some(i => i.ms === 60000 && i.src.includes('_autoHideTick')));
    ok('1.29 Rafraîchissement automatique de 60 s programmé à l\'ouverture de l\'onglet', timerOn);
    // Retour sur l'onglet (visibilitychange) : A (2 h) masquée après +4 h.
    await setFilter(page, '');
    await advance(page, 4 * H);
    await ev(page, () => document.dispatchEvent(new Event('visibilitychange'))); await wait(page, 150);
    ok('1.30 Retour sur l\'onglet : la liste est réévaluée (terminée il y a 6 h → masquée)', !has(await cardTitles(page), 'AH Terminée récente'));
    await advance(page, -(4 * H + 61 * 1000));   // retour à NOW
    await ev(page, () => MX.Pages.Int._autoHideTick()); await wait(page, 120);

    // ── Changement de délai (temps réel, aucune donnée modifiée) ──
    snapshotBefore = await allDocs(page);
    await setConfig(page, 48);
    ok('1.31 Délai 48 h lu en temps réel', (await ev(page, () => MX.Pages.Int.getHideHours())) === 48);
    t = await cardTitles(page);
    ok('1.32 Délai 48 h : terminée il y a 30 h redevient visible, 50 h reste masquée', has(t, 'AH Terminée ancienne') && !has(t, 'AH Terminée très ancienne'));
    await setConfig(page, 1);
    t = await cardTitles(page);
    ok('1.33 Délai 1 h : terminée il y a 2 h masquée', !has(t, 'AH Terminée récente'));
    await setConfig(page, 168);
    t = await cardTitles(page);
    ok('1.34 Délai 7 jours : toutes les terminées datées visibles', ['AH Terminée récente', 'AH Terminée ancienne', 'AH Terminée très ancienne', 'AH Terminée limite'].every(x => has(t, x)));
    await setConfig(page, 6);
    const snapshotAfter = await allDocs(page);
    ok('1.35 Après 4 changements de délai : TOUTES les interventions strictement identiques (completedAt compris)', JSON.stringify(snapshotAfter) === JSON.stringify(snapshotBefore));
    ok('1.36 Aucune intervention supprimée, déplacée ni mise en corbeille', Object.values(ids).every(id => snapshotAfter[id] && !snapshotAfter[id].inTrash));
    await ev(page, async () => { await window.__mockDb.collection('config').doc('interventions_display').set({ hideCompletedAfterHours: 'abc' }); }); await wait(page, 200);
    ok('1.37 Valeur corrompue en base → délai par défaut 6 h (aucun masquage arbitraire)', (await ev(page, () => MX.Pages.Int.getHideHours())) === 6);
    await setConfig(page, 6);

    // ── Calendrier inchangé ──
    await ev(page, (id) => { MX.Pages.Int._tab('calendrier'); }); await wait(page, 150);
    ok('1.38 Calendrier : aucun filtre de masquage ajouté (code du calendrier inchangé)', await ev(page, () => !/IntAutoHide|_isHidden/.test(String(MX.Pages.Int._calSetView))));
    await ev(page, () => MX.Pages.Int._tab('gestion')); await wait(page, 150);

    // ── Déconnexion / reconnexion : même résultat ──
    await setFilter(page, '');
    const beforeLogout = AH_TITLES(await cardTitles(page)).sort().join('|');
    await ev(page, () => MX.Auth.clearCurrentUser()); await wait(page, 600);
    await pinLogin(page, 'sophie', '9999');
    await gotoInt(page); await setFilter(page, '');
    const afterLogin = AH_TITLES(await cardTitles(page)).sort().join('|');
    ok('1.39 Après déconnexion/reconnexion : liste identique', afterLogin === beforeLogout, afterLogin);
    ok('1.40 Aucune erreur JavaScript', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ═══ 2. Nouvel appareil (nouveau contexte, mêmes données) — même résultat ═══
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    const errors = await bootPage(page);
    await pinLogin(page, 'sophie', '9999');
    await ev(page, (n) => { window.__nowOffset = n - Date.now() + window.__nowOffset; }, NOW);
    await seed(page, dataset(NOW));
    await gotoInt(page); await setFilter(page, '');
    const t = AH_TITLES(await cardTitles(page));
    ok('2.1 Autre appareil : mêmes interventions masquées (calcul fondé sur Firestore, pas sur un état local)',
      !has(t, 'AH Terminée ancienne') && !has(t, 'AH Terminée très ancienne') && has(t, 'AH Terminée récente') && has(t, 'AH Terminée ancienne sans date'));
    ok('2.2 Mobile 390 px : pas de défilement horizontal', await ev(page, () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));
    await setFilter(page, 'terminee_masquee');
    ok('2.3 Mobile : filtre « Terminées masquées » utilisable', AH_TITLES(await cardTitles(page)).length === 2);
    ok('2.4 Aucune erreur JavaScript', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  // ═══ 3. Chemins de clôture — completedAt ═══
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const errors = await bootPage(page);
    await pinLogin(page, 'sophie', '9999');
    const ids = await seed(page, [
      { _k: 'M', title: 'CL Modifier', status: 'en_cours', assignedTo: ['Kevin'], priority: 'normale', createdAt: { seconds: Date.now() / 1000 - 100 } },
      { _k: 'T', title: 'CL Terminer', status: 'en_cours', assignedTo: ['Kevin'], priority: 'normale', createdAt: { seconds: Date.now() / 1000 - 90 } },
      { _k: 'L', title: 'CL Legacy',   status: 'terminee', assignedTo: ['Kevin'], priority: 'normale', doneDate: '2026-01-05', createdAt: { seconds: Date.now() / 1000 - 80 } },
      { _k: 'Q', title: 'CL Mes missions', status: 'en_cours', assignedTo: ['Kevin'], priority: 'normale', createdAt: { seconds: Date.now() / 1000 - 70 } },
    ]);
    await gotoInt(page);
    const editTo = async (id, status, title) => {
      await ev(page, (id) => MX.Pages.Int._editInt(id), id); await wait(page, 200);
      await ev(page, (a) => { document.getElementById('int-f-status').value = a.status; if (a.title) document.getElementById('int-f-title').value = a.title; }, { status, title });
      await clickConfirm(page);
      return getDoc(page, id);
    };
    let d = await editTo(ids.M, 'terminee');
    ok('3.1 « Modifier » en cours → Terminée : completedAt (horodatage serveur) + completedBy', d.status === 'terminee' && d.completedAt && typeof d.completedAt.seconds === 'number' && d.completedBy === 'Sophie', JSON.stringify(d.completedAt));
    const first = d.completedAt.seconds;
    await advance(page, 10 * 60 * 1000);
    d = await editTo(ids.M, 'terminee', 'CL Modifier (titre corrigé)');
    ok('3.2 « Modifier » Terminée → Terminée (simple modification) : completedAt NON écrasé', d.completedAt.seconds === first && d.title === 'CL Modifier (titre corrigé)');
    d = await editTo(ids.M, 'en_cours');
    ok('3.3 Réouverture (Terminée → En cours) : completedAt conservé, jamais effacé', d.status === 'en_cours' && d.completedAt.seconds === first);
    await gotoInt(page); await setFilter(page, '');
    ok('3.4 Intervention rouverte : visible dans la liste principale', has(await cardTitles(page), 'CL Modifier (titre corrigé)'));
    await advance(page, 10 * 60 * 1000);
    d = await editTo(ids.M, 'terminee');
    ok('3.5 Nouvelle clôture après réouverture : NOUVELLE date de validation', d.completedAt.seconds > first + 15 * 60, (d.completedAt.seconds - first) + ' s');
    d = await editTo(ids.L, 'terminee', 'CL Legacy (modifiée)');
    ok('3.6 Ancienne terminée modifiée sans changement de statut : AUCUNE date inventée', !('completedAt' in d) && d.doneDate === '2026-01-05');
    // Bouton « Terminer » (non-régression)
    await ev(page, (id) => MX.Pages.Int._closeInt(id), ids.T); await wait(page, 150);
    await clickConfirm(page);
    d = await getDoc(page, ids.T);
    ok('3.7 Bouton « Terminer » : completedAt écrit (inchangé)', d.status === 'terminee' && d.completedAt && typeof d.completedAt.seconds === 'number');
    ok('3.8 Aucune erreur JavaScript', errors.length === 0, errors.join(' | '));

    // « Mes missions » — validation rapide par le technicien affecté
    await ev(page, () => MX.Auth.clearCurrentUser()); await wait(page, 600);
    await pinLogin(page, 'kevin', '1111');
    await ev(page, () => MX.showPage('mes-missions')); await wait(page, 1200);
    const found = await ev(page, (id) => {
      const btn = Array.from(document.querySelectorAll('[onclick*="_quickValidate"]')).find(b => b.getAttribute('onclick').includes('int_' + id));
      if (btn) { MX.MM._quickValidate('int_' + id); return true; }
      return false;
    }, ids.Q);
    await wait(page, 400);
    d = await getDoc(page, ids.Q);
    ok('3.9 « Mes missions » : carte de l\'intervention trouvée et validée', found && d.status === 'terminee', 'found=' + found + ' status=' + d.status);
    ok('3.10 « Mes missions » : completedAt (horodatage serveur) + completedBy écrits, doneDate/doneBy conservés',
      d.completedAt && typeof d.completedAt.seconds === 'number' && d.completedBy === 'Kevin' && /^\d{4}-\d\d-\d\d$/.test(d.doneDate) && d.doneBy === 'Kevin', JSON.stringify(d));
    await ctx.close();
  }

  // ═══ 4. Paramètres — réservé aux responsables / admin ═══
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
    const page = await ctx.newPage();
    const errors = await bootPage(page);
    // Technicien
    await pinLogin(page, 'kevin', '1111');
    await ev(page, () => MX.showPage('parametres')); await wait(page, 400);
    ok('4.1 Technicien : pas d\'entrée « Interventions » dans Paramètres', await ev(page, () => !document.querySelector('.stt-nav-item[data-sec="interventions"]')));
    await ev(page, () => MX.Pages.Settings._showSection('interventions')); await wait(page, 150);
    ok('4.2 Technicien : section inaccessible même en accès direct', await ev(page, () => document.getElementById('stt-content').textContent.includes('Accès réservé') && !document.getElementById('stt-int-hide')));
    await ev(page, async () => { await MX.Pages.Settings._setIntHideHours(2); }); await wait(page, 200);
    ok('4.3 Technicien : enregistrement refusé côté interface (aucun document écrit)', await ev(page, async () => !(await window.__mockDb.collection('config').doc('interventions_display').get()).exists));
    await ev(page, () => MX.Auth.clearCurrentUser()); await wait(page, 600);
    // Responsable
    await pinLogin(page, 'sophie', '9999');
    await ev(page, () => MX.showPage('parametres')); await wait(page, 400);
    ok('4.4 Responsable : entrée « Interventions » présente', await ev(page, () => !!document.querySelector('.stt-nav-item[data-sec="interventions"]')));
    await ev(page, () => MX.Pages.Settings._showSection('interventions')); await wait(page, 200);
    const opts = await ev(page, () => Array.from(document.querySelectorAll('#stt-int-hide [data-hours]')).map(e => ({ h: +e.dataset.hours, on: e.classList.contains('active'), t: e.textContent.trim() })));
    ok('4.5 Durées proposées : 1, 2, 4, 6, 12, 24, 48, 72 h et 7 jours', opts.map(o => o.h).join(',') === '1,2,4,6,12,24,48,72,168', JSON.stringify(opts.map(o => o.h)));
    ok('4.6 Valeur initiale 6 heures (par défaut) sélectionnée', opts.filter(o => o.on).map(o => o.h).join() === '6' && opts.find(o => o.h === 6).t.includes('par défaut'));
    ok('4.7 Libellé 7 jours', opts.find(o => o.h === 168).t.startsWith('7 jours'));
    await ev(page, () => document.querySelector('#stt-int-hide [data-hours="12"]').click()); await wait(page, 300);
    const cfg = await ev(page, async () => (await window.__mockDb.collection('config').doc('interventions_display').get()).data());
    ok('4.8 Enregistré dans config/interventions_display : 12 h, auteur Sophie', cfg && cfg.hideCompletedAfterHours === 12 && cfg.updatedBy === 'Sophie', JSON.stringify(cfg));
    ok('4.9 Le schéma écrit respecte la règle (uniquement hideCompletedAfterHours/updatedAt/updatedBy)', Object.keys(cfg).sort().join(',') === 'hideCompletedAfterHours,updatedAt,updatedBy');
    ok('4.10 Sélection mise à jour (12 h active)', await ev(page, () => document.querySelector('#stt-int-hide [data-hours="12"]').classList.contains('active')));
    await ev(page, () => MX.Pages.Int.ensureLoaded()); await wait(page, 300);
    ok('4.11 Onglet Interventions applique 12 h', (await ev(page, () => MX.Pages.Int.getHideHours())) === 12);
    ok('4.12 Aucune erreur JavaScript', errors.length === 0, errors.join(' | '));
    await ctx.close();
  }

  await browser.close();
  console.log('\n' + oks + ' ok, ' + failures + ' échec(s)');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
