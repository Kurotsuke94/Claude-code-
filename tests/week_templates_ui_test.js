// Tests — Lot 2 : interface « Semaines types » (Gestion semaine tech).
// Couvre assets/js/pages/week-templates.js + intégration gestion-semaine-tech.js
// + extension expectedVersion de db.js:applyWeekTemplateToWeek.
//
// Portée : Playwright + mock Firestore en mémoire (tests/mock-firebase.js).
// Aucune connexion au vrai Firebase (gstatic/googleapis bloqués + contrôle
// explicite du mock). Toutes les écritures passent par l'INTERFACE ou par la
// couche de données réelle du Lot 1 (MX.DB.*) — jamais par le store direct,
// sauf pour préparer des données « externes » (notes, photos, transferts).
const path = require('path');
const { chromium } = require('/opt/node22/lib/node_modules/playwright');
const BASE = 'http://127.0.0.1:8811';
const MOCK_FB = path.join(__dirname, 'mock-firebase.js');

let failures = 0;
function ok(label, cond) { if (!cond) { failures++; console.error('FAIL ' + label); } else console.log('ok   ' + label); }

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
      { id: 'dorian', name: 'Dorian', role: 'technicien',  rank: 'utilisateur', pin: '3333' },
    ];
    // Sécurisation PIN : le PIN vit dans users_private (lu par verifyPin), plus jamais dans users.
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
  // Fenêtre « nouvelle version » (MX.Updates) masquée : elle peut intercepter les clics (hors sujet).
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
const ev = (page, fn, ...a) => page.evaluate(fn, ...a);
const store = (page, coll) => ev(page, (c) => JSON.parse(JSON.stringify(window.__mockDb._debugStore[c] || {})), coll);
async function openTab(page) {
  await ev(page, () => MX.showPage('gestion-semaine-tech'));
  await page.waitForTimeout(400);
  await page.click('.mis-tab:has-text("Semaines types")');
  await page.waitForTimeout(300);
}
const weekKeys = (page) => ev(page, () => {
  const now = MX.weekKeyOf(new Date());
  const add = (n) => { const m = MX.mondayOfWeekKey(now); m.setDate(m.getDate() + 7 * n); return MX.weekKeyOf(m); };
  return { now, next: add(1), next2: add(2), next3: add(3), prev: add(-1) };
});
// Clés de colonnes (créneaux) de l'éditeur, dans l'ordre affiché.
const colKeys = (page) => ev(page, () => Array.from(document.querySelectorAll('.wt-cell')).map(c => c.dataset.cell.split('__')[1]));
async function addMission(page, dayId, key, text) {
  await page.fill('#wt-add-' + dayId + '__' + key, text);
  await page.press('#wt-add-' + dayId + '__' + key, 'Enter');
  await page.waitForTimeout(80);
}

// HORLOGE FIXE — ce test applique des semaines types aux semaines suivant
// « aujourd'hui » (prochaine, +2, +3) et compte les créneaux créés. Depuis la
// règle « jour férié : Soir week/JFL uniquement » (transition semaines types),
// ces comptes dépendraient du calendrier (ex. semaine du 11 novembre). Le
// navigateur démarre donc à une date fixe SANS jour férié sur la période
// couverte (juin 2026), puis le temps s'écoule normalement. Les jours fériés
// sont testés par tests/week_templates_transition_test.js.
const FIXED_NOW = new Date('2026-06-01T10:00:00');
async function fixClock(page) { await page.clock.install({ time: FIXED_NOW }); await page.clock.resume(); }

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });

  // ═══ 1. Kevin (responsable, ordinateur) : créer / modifier / dupliquer / activer / archiver ═══
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await fixClock(page);
    const errs = await bootPage(page);
    await pinLogin(page, 'kevin', '1111');
    await openTab(page);
    const r0 = await ev(page, () => ({ root: !!document.getElementById('wt-root'), empty: /Aucune semaine type/.test(document.getElementById('wt-root').textContent), tabs: document.querySelectorAll('.mis-tab').length }));
    ok('1.1 Onglet « Semaines types » affiché (4 onglets) avec état vide', r0.root && r0.empty && r0.tabs === 4);

    // Validation : nom obligatoire
    await page.click('button:has-text("Nouvelle semaine type")');
    await page.waitForTimeout(200);
    await page.click('#wt-save');
    await page.waitForTimeout(250);
    const v0 = await ev(page, () => ({ err: (document.getElementById('wt-ed-error') || {}).textContent || '', n: Object.keys(window.__mockDb._debugStore.week_templates || {}).length }));
    ok('1.2 Validation : nom obligatoire, rien n\'est enregistré', /nom du modèle est obligatoire/i.test(v0.err) && v0.n === 0);

    // Création
    await page.fill('#wt-name', 'Semaine standard');
    await page.fill('#wt-desc', 'Hors saison');
    await ev(page, () => MX.Pages.WeekTpl._setDay('lundi'));
    await page.waitForTimeout(150);
    const keys = await colKeys(page);
    ok('1.3 Nouvelle semaine type : 3 créneaux par défaut (Matin, Journée, Soir)', keys.length === 3);
    await addMission(page, 'lundi', keys[0], 'Ronde chaufferie');
    await addMission(page, 'lundi', keys[0], 'Relevé compteurs');
    await addMission(page, 'lundi', keys[2], 'Fermeture locaux');
    const onAfterAdd = await ev(page, (k) => document.querySelector('.wt-cell[data-cell="lundi__' + k + '"]').classList.contains('is-on'), keys[0]);
    ok('1.4 Ajouter une mission active le créneau ce jour-là', onAfterAdd);
    const focusKept = await ev(page, (k) => document.activeElement && document.activeElement.id === 'wt-add-lundi__' + k, keys[2]);
    ok('1.5 Saisie rapide : le champ « Nouvelle mission » garde le focus', focusKept);
    // Copier lundi -> mardi..vendredi (boîte de dialogue réelle)
    await page.click('button:has-text("Copier ce jour vers")');
    await page.waitForTimeout(150);
    for (const d of ['mardi', 'mercredi', 'jeudi', 'vendredi']) await page.check('.wt-copy-cb[value="' + d + '"]');
    await page.click('#m-actions button:has-text("Copier")');
    await page.waitForTimeout(150);
    await page.click('#wt-save');
    await page.waitForTimeout(500);
    let wt = await store(page, 'week_templates');
    const ids1 = Object.keys(wt);
    const t1 = wt[ids1[0]];
    ok('1.6 Création enregistrée (version 1, active, non archivée)', ids1.length === 1 && t1.version === 1 && t1.active === true && t1.archived === false && t1.name === 'Semaine standard');
    ok('1.7 Lundi : Matin actif (2 missions), Journée inactive, Soir actif (1 mission)',
      t1.days.lundi[keys[0]].active && t1.days.lundi[keys[0]].missions.length === 2 && !t1.days.lundi[keys[1]].active && t1.days.lundi[keys[2]].missions.length === 1);
    ok('1.8 Copie vers mardi–vendredi : mêmes missions, identifiants DIFFÉRENTS', t1.days.vendredi[keys[0]].missions.length === 2 &&
      t1.days.vendredi[keys[0]].missions[0].text === 'Ronde chaufferie' && t1.days.vendredi[keys[0]].missions[0].id !== t1.days.lundi[keys[0]].missions[0].id);
    ok('1.9 Samedi et dimanche non copiés (inactifs)', !t1.days.samedi[keys[0]].active && !t1.days.dimanche[keys[2]].active);
    const listOk = await ev(page, () => ({ card: !!document.querySelector('.wt-card[data-tpl]'), view: !!document.querySelector('.wt-grid') }));
    ok('1.10 Retour à la liste après enregistrement', listOk.card && listOk.view);

    // Modification
    const id = ids1[0];
    await page.click('.wt-card[data-tpl="' + id + '"] button:has-text("Modifier")');
    await page.waitForTimeout(200);
    await page.fill('#wt-name', 'Semaine standard hiver');
    await ev(page, () => MX.Pages.WeekTpl._setDay('dimanche'));
    await page.waitForTimeout(100);
    await addMission(page, 'dimanche', keys[2], 'Ronde week-end');
    await page.fill('.wt-colrow:nth-child(1) input[type="time"] >> nth=0', '07:30');
    await page.dispatchEvent('.wt-colrow:nth-child(1) input[type="time"] >> nth=0', 'change');
    await page.click('.wt-colrow:nth-child(1) .wt-swatch[title="#22C55E"]');
    await page.waitForTimeout(100);
    await page.click('#wt-save');
    await page.waitForTimeout(500);
    wt = await store(page, 'week_templates');
    const t2 = wt[id];
    ok('1.11 Modification : version 2, nom, horaire et couleur du créneau mis à jour', t2.version === 2 && t2.name === 'Semaine standard hiver' && t2.columns[0].start === '07:30' && t2.columns[0].color === '#22C55E');
    ok('1.12 Modification : mission du dimanche ajoutée, lundi inchangé', t2.days.dimanche[keys[2]].active && t2.days.dimanche[keys[2]].missions[0].text === 'Ronde week-end' && t2.days.lundi[keys[0]].missions.length === 2);

    // Duplication
    await page.click('.wt-card[data-tpl="' + id + '"] button:has-text("Dupliquer")');
    await page.waitForTimeout(400);
    wt = await store(page, 'week_templates');
    const copyId = Object.keys(wt).find(k => k !== id);
    const cp = wt[copyId];
    ok('1.13 Duplication : copie créée « (copie) », version 1, missions aux identifiants distincts', !!cp && /\(copie\)$/.test(cp.name) && cp.version === 1 && cp.days.lundi[keys[0]].missions[0].id !== t2.days.lundi[keys[0]].missions[0].id);
    // Semaine type V2 (audit) — UN SEUL modèle actif : l'original étant actif, la copie
    // est créée DÉSACTIVÉE (auparavant : copie active).
    ok('1.13b Duplication : la copie est créée désactivée (un seul modèle actif)', cp.active === false && wt[id].active !== false);

    // Désactiver / activer — désactivation exercée sur l'ORIGINAL (seul modèle actif),
    // puis activation de la copie (plus aucun autre actif : pas de confirmation).
    await page.click('.wt-card[data-tpl="' + id + '"] button:has-text("Désactiver")');
    await page.waitForTimeout(300);
    wt = await store(page, 'week_templates');
    const pill = await ev(page, (c) => (document.querySelector('.wt-card[data-tpl="' + c + '"] .wt-pill') || {}).textContent, id);
    ok('1.14 Désactivation : active=false, version 3, badge « Désactivée », plus de bouton Appliquer', wt[id].active === false && wt[id].version === 3 && pill === 'Désactivée' &&
      await ev(page, (c) => !document.querySelector('.wt-card[data-tpl="' + c + '"] button.wt-btn--primary'), id));
    await page.click('.wt-card[data-tpl="' + copyId + '"] button:has-text("Activer")');
    await page.waitForTimeout(300);
    const actModal = await ev(page, () => /Une seule semaine type peut être active/.test((document.getElementById('modal-bg') || {}).textContent || ''));
    wt = await store(page, 'week_templates');
    ok('1.15 Activation : active=true, version 2 (aucun autre actif : sans confirmation)', !actModal && wt[copyId].active === true && wt[copyId].version === 2);
    // Réactiver l'original alors que la copie est active : confirmation, la copie est désactivée.
    await page.click('.wt-card[data-tpl="' + id + '"] button:has-text("Activer")');
    await page.waitForTimeout(300);
    const actModal2 = await ev(page, () => /Une seule semaine type peut être active/.test((document.getElementById('modal-bg') || {}).textContent || ''));
    if (actModal2) { await page.click('#m-actions .modal-btn.confirm'); await page.waitForTimeout(400); }
    wt = await store(page, 'week_templates');
    ok('1.15b Activer l\'original : confirmation « un seul modèle actif », la copie est désactivée (ni supprimée ni archivée)', actModal2 && wt[id].active === true && wt[copyId].active === false && wt[copyId].archived === false);
    // La suite du test archive la copie active : on la réactive (l'original est désactivé, sans perte).
    await page.click('.wt-card[data-tpl="' + copyId + '"] button:has-text("Activer")');
    await page.waitForTimeout(300);
    if (await ev(page, () => /Une seule semaine type peut être active/.test((document.getElementById('modal-bg') || {}).textContent || ''))) { await page.click('#m-actions .modal-btn.confirm'); await page.waitForTimeout(400); }
    wt = await store(page, 'week_templates');
    ok('1.15c Un seul modèle actif à tout moment', Object.values(wt).filter(t => t.active !== false && t.archived !== true).length === 1 && wt[copyId].active === true);

    // Archiver / réactiver (avec confirmation)
    await page.click('.wt-card[data-tpl="' + copyId + '"] button:has-text("Archiver")');
    await page.waitForTimeout(150);
    await page.click('#m-actions button:has-text("Archiver")');
    await page.waitForTimeout(300);
    wt = await store(page, 'week_templates');
    const hidden = await ev(page, (c) => !document.querySelector('.wt-card[data-tpl="' + c + '"]'), copyId);
    ok('1.16 Archivage confirmé : archived=true, retirée de la liste « En service »', wt[copyId].archived === true && hidden);
    await page.click('.wt-chip:has-text("Archivées")');
    await page.waitForTimeout(150);
    const arch = await ev(page, (c) => { const el = document.querySelector('.wt-card[data-tpl="' + c + '"]'); return el && { modif: !!Array.from(el.querySelectorAll('button')).find(b => /Modifier/.test(b.textContent)), react: !!Array.from(el.querySelectorAll('button')).find(b => /Réactiver/.test(b.textContent)) }; }, copyId);
    ok('1.17 Archivées : visible, NON modifiable, réactivable', arch && !arch.modif && arch.react);
    // Consultation détaillée (lecture seule), y compris d'un modèle archivé
    const vBefore = (await store(page, 'week_templates'))[copyId].version;
    await page.click('.wt-card[data-tpl="' + copyId + '"] button:has-text("Détails")');
    await page.waitForTimeout(200);
    const det = await ev(page, () => {
      const r = document.querySelector('.wt-detail'); if (!r) return null;
      const lundi = r.querySelector('.wt-detail-day[data-day="lundi"]'), samedi = r.querySelector('.wt-detail-day[data-day="samedi"]');
      const btn = (re) => !!Array.from(r.querySelectorAll('button')).find(b => re.test(b.textContent));
      return { name: r.querySelector('.wt-ttl').textContent, pill: (r.querySelector('.wt-pill') || {}).textContent, lundi: lundi && lundi.textContent, samedi: samedi && samedi.textContent,
        hours: /07:30/.test(r.textContent), modif: btn(/Modifier/), apply: btn(/Appliquer/), dup: btn(/Dupliquer/), back: btn(/Retour/), inputs: r.querySelectorAll('input, textarea, select').length };
    });
    ok('1.17b Détails d\'un modèle archivé : nom, statut, horaires, missions par jour et par créneau', !!det && /\(copie\)/.test(det.name) && det.pill === 'Archivée' && det.hours
      && /Ronde chaufferie/.test(det.lundi) && /Relevé compteurs/.test(det.lundi) && /Fermeture locaux/.test(det.lundi) && /Aucun créneau/.test(det.samedi), JSON.stringify(det));
    ok('1.17c Détails : lecture seule (aucun champ ; ni Modifier ni Appliquer pour un archivé ; Dupliquer et Retour proposés), aucune écriture',
      det && det.inputs === 0 && !det.modif && !det.apply && det.dup && det.back && (await store(page, 'week_templates'))[copyId].version === vBefore);
    await page.click('.wt-detail button:has-text("Retour")');
    await page.waitForTimeout(150);
    ok('1.17d Retour : liste des archivées réaffichée', await ev(page, (c) => !document.querySelector('.wt-detail') && !!document.querySelector('.wt-card[data-tpl="' + c + '"]'), copyId));
    const editArchived = await ev(page, async (c) => { MX.Pages.WeekTpl.editTemplate(c); await new Promise(r => setTimeout(r, 100)); return !document.getElementById('wt-name'); }, copyId);
    ok('1.18 Un modèle archivé ne s\'ouvre pas en édition (même par appel direct)', editArchived);
    await page.click('.wt-card[data-tpl="' + copyId + '"] button:has-text("Réactiver")');
    await page.waitForTimeout(300);
    wt = await store(page, 'week_templates');
    ok('1.19 Réactivation : archived=false', wt[copyId].archived === false);
    ok('1.20 Aucune suppression définitive proposée', await ev(page, () => !/Supprimer/.test(document.getElementById('wt-root').textContent)));
    await page.click('.wt-chip:has-text("En service")');
    await page.waitForTimeout(150);

    // Conflit de version dans l'éditeur (Kevin édite, Alban enregistre entre-temps)
    await page.click('.wt-card[data-tpl="' + id + '"] button:has-text("Modifier")');
    await page.waitForTimeout(200);
    await page.fill('#wt-name', 'Version de Kevin');
    const vAlbanBefore = (await store(page, 'week_templates'))[id].version; // version lue par l'éditeur de Kevin
    await ev(page, async (i) => {
      const t = JSON.parse(JSON.stringify(window.__mockDb._debugStore.week_templates[i]));
      t.name = 'Version d\'Alban';
      await MX.DB.updateWeekTemplate(i, t, 'Alban');
    }, id);
    await page.waitForTimeout(300);
    const banner = await ev(page, () => ({ txt: (document.getElementById('wt-remote') || {}).textContent || '', name: document.getElementById('wt-name').value }));
    ok('1.21 Conflit : bandeau « modifiée par Alban », saisie de Kevin intacte', /Alban/.test(banner.txt) && banner.name === 'Version de Kevin');
    await page.click('#wt-save');
    await page.waitForTimeout(400);
    wt = await store(page, 'week_templates');
    const cAlert = await ev(page, () => /Conflit de version/.test(document.getElementById('wt-root').textContent));
    ok('1.22 Conflit : enregistrement refusé, le travail d\'Alban n\'est PAS écrasé', cAlert && wt[id].name === 'Version d\'Alban' && wt[id].version === vAlbanBefore + 1); // exactement +1 (Alban) ; les activations de 1.14-1.15c ont fait varier la version de départ
    await page.click('button:has-text("Enregistrer mes changements comme nouvelle semaine type")');
    await page.waitForTimeout(400);
    wt = await store(page, 'week_templates');
    ok('1.23 Conflit : « Enregistrer comme nouvelle semaine type » conserve le travail de Kevin', Object.values(wt).some(t => t.name === 'Version de Kevin (copie)'));

    // Modifications non enregistrées : confirmation avant de quitter l'onglet
    await page.click('.wt-card[data-tpl="' + id + '"] button:has-text("Modifier")');
    await page.waitForTimeout(200);
    await page.fill('#wt-name', 'Brouillon');
    await page.click('.mis-tab:has-text("Planning semaine")');
    await page.waitForTimeout(150);
    const guard = await ev(page, () => ({ modal: document.getElementById('modal-bg').classList.contains('show'), still: !!document.getElementById('wt-name') }));
    ok('1.24 Quitter l\'onglet avec des changements : confirmation demandée, éditeur conservé', guard.modal && guard.still);
    await page.click('#m-actions button:has-text("Continuer")');
    await page.waitForTimeout(100);
    await ev(page, () => MX.Pages.WeekTpl.cancelEdit());
    await page.waitForTimeout(100);
    await page.click('#m-actions button:has-text("Abandonner")');
    await page.waitForTimeout(150);
    wt = await store(page, 'week_templates');
    ok('1.25 Abandon : brouillon non enregistré', !Object.values(wt).some(t => t.name === 'Brouillon'));
    // Brouillon protégé aussi hors de l'onglet (menu latéral = MX.showPage)
    await page.click('.wt-card[data-tpl="' + id + '"] button:has-text("Modifier")');
    await page.waitForTimeout(200);
    const navClean = await ev(page, async () => { MX.showPage('home'); await new Promise(r => setTimeout(r, 300)); const p = MX.state.currentPage; MX.showPage('gestion-semaine-tech'); await new Promise(r => setTimeout(r, 300)); return p; });
    ok('1.27 Éditeur SANS modification : le menu latéral navigue directement', navClean === 'home');
    await ev(page, () => MX.Pages.GestSemaine._setTab('weektpl'));
    await page.waitForTimeout(200);
    if (!(await ev(page, () => !!document.getElementById('wt-name')))) { await page.click('.wt-card[data-tpl="' + id + '"] button:has-text("Modifier")'); await page.waitForTimeout(200); }
    await page.fill('#wt-name', 'Brouillon menu');
    const bu = await ev(page, () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
    ok('1.28 Fermeture/rechargement de l\'onglet navigateur : avertissement si brouillon', bu === true);
    await ev(page, () => MX.showPage('home'));
    await page.waitForTimeout(250);
    const g1 = await ev(page, () => ({ modal: document.getElementById('modal-bg').classList.contains('show'), page: MX.state.currentPage, name: (document.getElementById('wt-name') || {}).value }));
    ok('1.29 Menu latéral avec brouillon : confirmation, page et saisie conservées', g1.modal && g1.page === 'gestion-semaine-tech' && g1.name === 'Brouillon menu');
    await page.click('#m-actions button:has-text("Continuer")');
    await page.waitForTimeout(100);
    await ev(page, () => MX.showPage('home'));
    await page.waitForTimeout(200);
    await page.click('#m-actions button:has-text("Abandonner")');
    await page.waitForTimeout(400);
    const g2 = await ev(page, () => MX.state.currentPage);
    wt = await store(page, 'week_templates');
    ok('1.30 « Abandonner » : navigation effectuée, brouillon non enregistré', g2 === 'home' && !Object.values(wt).some(t => t.name === 'Brouillon menu'));
    const bu2 = await ev(page, () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; });
    ok('1.31 Hors édition : aucun avertissement de fermeture', bu2 === false);

    // Barre Enregistrer sur ordinateur + Ctrl+S
    await openTab(page);
    await page.click('.wt-card[data-tpl="' + id + '"] button:has-text("Modifier")');
    await page.waitForTimeout(300);
    const bar0 = await ev(page, () => {
      const b = document.getElementById('wt-ed-foot').getBoundingClientRect(), mc = document.getElementById('main-content').getBoundingClientRect();
      return { visible: b.top >= 0 && b.bottom <= innerHeight + 1, inCol: b.left >= mc.left - 1 && b.right <= mc.right + 1, dirty: document.getElementById('wt-dirty').textContent };
    });
    ok('1.32 Ordinateur : barre Enregistrer fixe, visible et alignée sur la colonne de contenu', bar0.visible && bar0.inCol && /Aucune modification/.test(bar0.dirty));
    const tOv = await ev(page, async () => { MX.toast('Test'); await new Promise(r => setTimeout(r, 250)); const a = document.getElementById('toast').getBoundingClientRect(), f = document.getElementById('wt-ed-foot').getBoundingClientRect(); return a.bottom <= f.top || a.top >= f.bottom; });
    ok('1.32b Ordinateur : une notification ne recouvre pas la barre Enregistrer', tOv);
    await page.fill('#wt-desc', 'Description Ctrl+S');
    ok('1.33 Indicateur « Modifications non enregistrées » mis à jour pendant la saisie', await ev(page, () => /non enregistrées/.test(document.getElementById('wt-dirty').textContent)));
    await page.keyboard.press('Control+s');
    await page.waitForTimeout(500);
    wt = await store(page, 'week_templates');
    ok('1.34 Ctrl+S enregistre la semaine type', wt[id].description === 'Description Ctrl+S' && await ev(page, () => !document.getElementById('wt-name')));

    // Catégorie compacte (fonctionnalité conservée)
    await page.click('.wt-card[data-tpl="' + id + '"] button:has-text("Modifier")');
    await page.waitForTimeout(200);
    await ev(page, () => MX.Pages.WeekTpl._setDay('lundi'));
    await page.waitForTimeout(150);
    const c0 = await ev(page, () => ({ inputs: document.querySelectorAll('.wt-m-cat').length, tags: document.querySelectorAll('.wt-mission .fa-tag').length, missions: document.querySelectorAll('.wt-mission').length }));
    ok('1.35 Catégorie : aucun champ affiché par défaut, un bouton étiquette par mission', c0.inputs === 0 && c0.tags === c0.missions && c0.missions > 0);
    await page.click('.wt-mission >> nth=0 >> button[title="Ajouter une catégorie"]');
    await page.waitForTimeout(150);
    const focused = await ev(page, () => document.activeElement && document.activeElement.classList.contains('wt-m-cat'));
    ok('1.36 Clic sur l\'étiquette : champ Catégorie ouvert avec le focus', focused);
    await page.keyboard.type('Sécurité');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(150);
    const chip = await ev(page, () => { const c = document.querySelector('.wt-mission .wt-cat-chip'); return c && c.textContent.trim(); });
    ok('1.37 Validation : la catégorie devient une puce compacte', chip === 'Sécurité');
    await page.click('#wt-save');
    await page.waitForTimeout(400);
    wt = await store(page, 'week_templates');
    ok('1.38 Catégorie enregistrée sur la mission', Object.values(wt[id].days.lundi).some(c => (c.missions || []).some(m => m.category === 'Sécurité')));
    ok('1.26 Aucune erreur JS (édition)', errs.length === 0);
    if (errs.length) console.error(errs);
    await ctx.close();
  }

  // ═══ 2. Application : semaine vide, semaine partiellement remplie, conflits ═══
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await fixClock(page);
    const errs = await bootPage(page);
    await pinLogin(page, 'kevin', '1111');
    const W = await weekKeys(page);
    await openTab(page); // charge les modèles de créneaux (MX.state.shiftTemplates)
    // Semaine type créée par la couche de données réelle (Matin + Soir actifs du lundi au vendredi).
    const T = await ev(page, async () => {
      const st = MX.state.shiftTemplates.slice().sort((a, b) => (a.order || 0) - (b.order || 0));
      const cols = MX.DB.buildWeekTemplateColumns(st);
      const days = MX.DB.emptyWeekTemplateDays(cols);
      ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi'].forEach(d => {
        days[d][cols[0].key] = { active: true, missions: [{ id: d + 'm1', text: 'Ronde ' + d }, { id: d + 'm2', text: 'Relevé ' + d }] };
        days[d][cols[2].key] = { active: true, missions: [{ id: d + 's1', text: 'Fermeture ' + d }] };
      });
      const id = await MX.DB.addWeekTemplate({ name: 'Semaine standard', columns: cols, days }, 'Kevin');
      return { id, matinSrc: cols[0].sourceShiftTemplateId, soirSrc: cols[2].sourceShiftTemplateId, journeeSrc: cols[1].sourceShiftTemplateId };
    });
    await page.waitForTimeout(300);

    // 2a. Semaine vide (semaine prochaine)
    await page.click('.wt-card[data-tpl="' + T.id + '"] button:has-text("Appliquer")');
    await page.waitForTimeout(300);
    await ev(page, () => MX.Pages.WeekTpl._shiftWeek(1));
    await page.waitForTimeout(400);
    const pv = await ev(page, () => ({
      add: document.querySelectorAll('.wt-pv-row[data-action="add"]').length,
      btnDisabled: document.getElementById('wt-ap-go').disabled,
      mode: /Mode « Compléter »/.test(document.getElementById('wt-root').textContent),
      noReplace: !/Remplacer/.test(document.getElementById('wt-root').textContent),
    }));
    ok('2.1 Aperçu semaine vide : 10 créneaux à créer (Matin + Soir, lundi → vendredi)', pv.add === 10);
    ok('2.2 Mode « Compléter » affiché, aucune option « Remplacer » exposée', pv.mode && pv.noReplace);
    ok('2.3 Confirmation explicite : bouton désactivé tant que la case n\'est pas cochée', pv.btnDisabled);
    let ws = await store(page, 'week_slots');
    ok('2.4 L\'aperçu n\'écrit RIEN dans week_slots', !ws[W.next]);
    await page.check('#wt-ap-ok');
    await page.click('#wt-ap-go');
    await page.waitForTimeout(600);
    ws = await store(page, 'week_slots');
    const nd = ws[W.next] && ws[W.next].days;
    ok('2.5 Application : 2 créneaux par jour ouvré, missions copiées, non attribués', nd && nd.lundi.length === 2 && nd.vendredi.length === 2 &&
      nd.lundi.find(i => i.templateId === T.matinSrc).tasks.map(t => t.text).join('|') === 'Ronde lundi|Relevé lundi' && nd.lundi.every(i => !i.userName) && !nd.samedi);
    ok('2.6 Résultat affiché + bouton « Voir et attribuer dans le planning »', await ev(page, () => /Semaine type appliquée/.test(document.getElementById('wt-root').textContent) && !!Array.from(document.querySelectorAll('#wt-root button')).find(b => /Voir et attribuer/.test(b.textContent))));
    await page.waitForTimeout(2000);
    ok('2.6b Vérification après application : « tous les créneaux ajoutés sont bien présents »', await ev(page, () => /bien présents/.test((document.getElementById('wt-ap-verify') || {}).textContent || '')));
    await page.click('button:has-text("Voir et attribuer dans le planning")');
    await page.waitForTimeout(400);
    ok('2.7 Retour au planning de la semaine appliquée', await ev(page, (lbl) => !document.getElementById('wt-root') && document.getElementById('main-content').textContent.includes(lbl), await ev(page, (w) => MX.weekLabelOf(w), W.next)));

    // 2b. Semaine partiellement remplie (dans 2 semaines) — données réelles
    const P = await ev(page, async (a) => {
      const users = MX.state.users;
      const jordan = users.find(u => u.name === 'Jordan'), dorian = users.find(u => u.name === 'Dorian');
      const wk = a.wk;
      const mk = async (day, src, user) => MX.DB.loadTemplateIntoWeekDay(wk, 'x', day, src, user ? user.id : null, user ? user.name : '', 'test');
      const lunM = await mk('lundi', a.matinSrc, jordan);      // sera COMMENCÉ
      const marM = await mk('mardi', a.matinSrc, dorian);      // non commencé + note/photo/transfert
      const merS = await mk('mercredi', a.soirSrc, jordan);    // sera TERMINÉ
      const jeuJ = await mk('jeudi', a.journeeSrc, dorian);    // autre créneau (Journée) : non concerné
      const doc = () => window.__mockDb._debugStore.week_slots[wk];
      const t0 = doc().days.lundi.find(i => i.id === lunM).tasks[0].id;
      await MX.DB.setWeekSlotTaskDone(wk, 'lundi', lunM, t0, true, 'Jordan');
      for (const t of doc().days.mercredi.find(i => i.id === merS).tasks) await MX.DB.setWeekSlotTaskDone(wk, 'mercredi', merS, t.id, true, 'Jordan');
      const marT = doc().days.mardi.find(i => i.id === marM).tasks[0].id;
      const key = 'mardi_' + marM + '_' + marT;
      await window.__mockDb.collection('config').doc('notes').set({ [key]: 'Fuite signalée' }, { merge: true });
      await window.__mockDb.collection('task_photos').doc(key).set({ data: 'data:image/png;base64,AAAA' });
      await window.__mockDb.collection('transfers').doc('tr1').set({ taskId: marT, fromUser: 'Dorian', toUser: 'Jordan', status: 'pending' });
      return { lunM, marM, merS, jeuJ, key, before: JSON.parse(JSON.stringify(doc().days)) };
    }, { wk: W.next2, matinSrc: T.matinSrc, soirSrc: T.soirSrc, journeeSrc: T.journeeSrc });
    await page.click('.mis-tab:has-text("Semaines types")');
    await page.waitForTimeout(300);
    await page.click('.wt-card[data-tpl="' + T.id + '"] button:has-text("Appliquer")');
    await page.waitForTimeout(200);
    await ev(page, () => MX.Pages.WeekTpl._shiftWeek(2));
    await page.waitForTimeout(400);
    const pv2 = await ev(page, () => {
      const rows = Array.from(document.querySelectorAll('.wt-pv-day')).map(d => ({ day: d.dataset.day, rows: Array.from(d.querySelectorAll('.wt-pv-row')).map(r => ({ a: r.dataset.action, r: r.dataset.reason || '', badge: r.querySelector('.wt-pv-badge').textContent, meta: r.querySelector('.wt-pv-meta').textContent })) }));
      const by = (day) => (rows.find(x => x.day === day) || { rows: [] }).rows;
      return { lundi: by('lundi'), mardi: by('mardi'), mercredi: by('mercredi'), jeudi: by('jeudi'), add: document.querySelectorAll('.wt-pv-row[data-action="add"]').length };
    });
    ok('2.8 Aperçu : Matin du lundi COMMENCÉ → « Commencé — protégé » (Jordan)', pv2.lundi.some(r => r.r === 'started' && /protégé/.test(r.badge) && /Jordan/.test(r.meta)));
    ok('2.9 Aperçu : Matin du mardi existant → « Déjà présent — conservé » (Dorian)', pv2.mardi.some(r => r.r === 'already-present' && /conservé/.test(r.badge) && /Dorian/.test(r.meta)));
    ok('2.10 Aperçu : Soir du mercredi TERMINÉ → « Terminé — protégé »', pv2.mercredi.some(r => r.r === 'completed' && /protégé/.test(r.badge)));
    ok('2.11 Aperçu : créneau Journée du jeudi (hors modèle) → « Existant — conservé »', pv2.jeudi.some(r => r.a === 'keep' && /conservé/.test(r.badge)));
    ok('2.12 Aperçu : 7 créneaux à créer (10 − 3 déjà présents)', pv2.add === 7);
    await page.check('#wt-ap-ok');
    await page.click('#wt-ap-go');
    await page.waitForTimeout(600);
    ws = await store(page, 'week_slots');
    const d2 = ws[W.next2].days;
    const same = (day, iid) => JSON.stringify(d2[day].find(i => i.id === iid)) === JSON.stringify(P.before[day].find(i => i.id === iid));
    ok('2.13 Créneau commencé (lundi) STRICTEMENT inchangé (coche + Jordan)', same('lundi', P.lunM));
    ok('2.14 Créneau terminé (mercredi) STRICTEMENT inchangé', same('mercredi', P.merS));
    ok('2.15 Créneau du mardi (note/photo/transfert) inchangé, Dorian toujours affecté', same('mardi', P.marM) && d2.mardi.find(i => i.id === P.marM).userName === 'Dorian');
    ok('2.16 Créneau hors modèle (jeudi Journée) inchangé', same('jeudi', P.jeuJ));
    const ext = await ev(page, (k) => ({ note: (window.__mockDb._debugStore.config.notes || {})[k], photo: !!(window.__mockDb._debugStore.task_photos || {})[k], tr: !!(window.__mockDb._debugStore.transfers || {}).tr1 }), P.key);
    ok('2.17 Notes, photos et transferts conservés', ext.note === 'Fuite signalée' && ext.photo && ext.tr);
    ok('2.18 Créneaux manquants ajoutés (lundi Soir, mardi Soir, mercredi Matin, jeudi Matin+Soir, vendredi ×2)',
      d2.lundi.length === 2 && d2.mardi.length === 2 && d2.mercredi.length === 2 && d2.jeudi.length === 3 && d2.vendredi.length === 2);

    // 2c. Conflit de version entre l'aperçu et la confirmation
    await page.click('button:has-text("Terminer")');
    await page.waitForTimeout(150);
    await page.click('.wt-card[data-tpl="' + T.id + '"] button:has-text("Appliquer")');
    await page.waitForTimeout(200);
    await ev(page, () => MX.Pages.WeekTpl._shiftWeek(3));
    await page.waitForTimeout(400);
    await page.check('#wt-ap-ok');
    const v1 = await ev(page, (i) => window.__mockDb._debugStore.week_templates[i].version, T.id);
    await ev(page, async (i) => { await MX.DB.setWeekTemplateActive(i, true, window.__mockDb._debugStore.week_templates[i].version, 'Alban'); }, T.id);
    await page.waitForTimeout(300);
    const stale = await ev(page, () => ({ txt: (document.getElementById('wt-ap-stale') || {}).textContent || '', dis: document.getElementById('wt-ap-go').disabled }));
    ok('2.19 Modèle modifié pendant l\'aperçu : avertissement + bouton Appliquer désactivé', /modifiée par Alban/.test(stale.txt) && stale.dis);
    const direct = await ev(page, async (a) => {
      try { await MX.DB.applyWeekTemplateToWeek(a.wk, 'x', a.id, { expectedVersion: a.v }, 'Kevin'); return 'applied'; }
      catch (e) { return e.code; }
    }, { wk: W.next3, id: T.id, v: v1 });
    ws = await store(page, 'week_slots');
    ok('2.20 Transaction : version périmée → refus « version-conflict », semaine non modifiée', direct === 'version-conflict' && !ws[W.next3]);
    await page.click('#wt-ap-stale .wt-link');
    await page.waitForTimeout(400);
    ok('2.21 « Recalculer l\'aperçu » réactive la confirmation', await ev(page, () => !document.getElementById('wt-ap-stale').textContent && !document.getElementById('wt-ap-ok').disabled));

    // 2e. Concurrence : une écriture existante (lue AVANT l'application, écrite
    // APRÈS) efface les créneaux ajoutés du lundi → la vérification les ré-ajoute.
    await page.check('#wt-ap-ok');
    await page.click('#wt-ap-go');
    await page.waitForTimeout(300);
    const lunBefore = await ev(page, (w) => (window.__mockDb._debugStore.week_slots[w].days.lundi || []).length, W.next3);
    await ev(page, async (w) => { await window.__mockDb.collection('week_slots').doc(w).set({ days: { lundi: [] } }, { merge: true }); }, W.next3);
    const lunErased = await ev(page, (w) => (window.__mockDb._debugStore.week_slots[w].days.lundi || []).length, W.next3);
    await page.waitForTimeout(4500);
    const rep = await ev(page, (w) => ({ n: (window.__mockDb._debugStore.week_slots[w].days.lundi || []).length, msg: (document.getElementById('wt-ap-verify') || {}).textContent || '', mardi: (window.__mockDb._debugStore.week_slots[w].days.mardi || []).length }), W.next3);
    ok('2.21b Concurrence simulée : lundi effacé après l\'application (' + lunBefore + ' → ' + lunErased + ')', lunBefore === 2 && lunErased === 0);
    ok('2.21c Vérification : les 2 créneaux effacés sont ré-ajoutés automatiquement et signalés', rep.n === 2 && /ré-ajoutés/.test(rep.msg));
    ok('2.21d Ré-application idempotente : aucun doublon sur les autres jours', rep.mardi === 2);
    await page.click('button:has-text("Terminer")');
    await page.waitForTimeout(150);

    // 2d. Modèles désactivés/archivés non applicables ; semaines passées impossibles
    await ev(page, async (i) => { await MX.DB.setWeekTemplateActive(i, false, window.__mockDb._debugStore.week_templates[i].version, 'Kevin'); }, T.id);
    await page.waitForTimeout(300);
    await ev(page, () => MX.Pages.WeekTpl.openApply(null));
    await page.waitForTimeout(200);
    ok('2.22 Modèle désactivé absent du choix « Appliquer »', await ev(page, (i) => !document.querySelector('.wt-pick-opt[data-tpl="' + i + '"]'), T.id));
    const inact = await ev(page, async (a) => { try { await MX.DB.applyWeekTemplateToWeek(a.wk, 'x', a.id, {}, 'Kevin'); return 'applied'; } catch (e) { return e.code; } }, { wk: W.next3, id: T.id });
    ok('2.23 Application d\'un modèle désactivé refusée par la transaction', inact === 'inactive');
    await ev(page, (w) => MX.Pages.WeekTpl.openApply(null, w), W.prev);
    await page.waitForTimeout(200);
    const past = await ev(page, (lbl) => ({ lbl: document.getElementById('wt-ap-week').textContent, prevDis: document.querySelector('.wt-weeknav .wt-icon-btn').disabled, cur: lbl }), await ev(page, (w) => MX.weekLabelOf(w), W.now));
    ok('2.24 Semaine passée impossible : retour à la semaine en cours, flèche « précédente » désactivée', past.lbl.indexOf(past.cur) === 0 && past.prevDis);

    // 2f. Journée en cours exclue par défaut (techniciens actifs), incluse sur demande
    const P2 = await ev(page, async () => {
      const sid = await MX.DB.addShiftTemplate({ name: 'Permanence', icon: '🛎', color: '#06B6D4', start: '00:00', end: '23:59', active: true, order: 9, tasks: [] });
      await new Promise(r => setTimeout(r, 300));
      const st = MX.state.shiftTemplates.find(s => s.id === sid);
      const cols = MX.DB.buildWeekTemplateColumns([st]);
      const days = MX.DB.emptyWeekTemplateDays(cols);
      MX.DAYS.forEach(d => { days[d.id][cols[0].key] = { active: true, missions: [{ text: 'Accueil ' + d.id }] }; });
      const id = await MX.DB.addWeekTemplate({ name: 'Permanence 7j/7', columns: cols, days }, 'Kevin');
      return { id, sid };
    });
    await page.waitForTimeout(300);
    await ev(page, (i) => MX.Pages.WeekTpl.openApply(i), P2.id);
    await page.waitForTimeout(500);
    const today = await ev(page, () => MX.todayId());
    const t0 = await ev(page, (d) => { const r = document.querySelector('.wt-pv-day[data-day="' + d + '"] .wt-pv-row'); return { reason: r && r.dataset.reason, badge: r && r.querySelector('.wt-pv-badge').textContent, box: !!document.getElementById('wt-ap-today'), checked: document.getElementById('wt-ap-today').checked }; }, today);
    ok('2.24b Semaine en cours : case « Inclure aujourd\'hui » décochée par défaut', t0.box && !t0.checked);
    ok('2.24c Aperçu : aujourd\'hui « non modifié » par défaut', t0.reason === 'today-excluded' && /non modifié/.test(t0.badge));
    await page.check('#wt-ap-today');
    await page.waitForTimeout(400);
    const t1 = await ev(page, (d) => { const r = document.querySelector('.wt-pv-day[data-day="' + d + '"] .wt-pv-row'); return r && r.dataset.action; }, today);
    ok('2.24d « Inclure aujourd\'hui » coché : le créneau du jour (non terminé) sera créé', t1 === 'add');
    await page.uncheck('#wt-ap-today');
    await page.waitForTimeout(400);
    const tdBefore = await ev(page, (d) => JSON.stringify(((window.__mockDb._debugStore.week_slots || {})[MX.weekKeyOf(new Date())] || { days: {} }).days[d] || []), today);
    if (await ev(page, () => !!document.getElementById('wt-ap-ok'))) {
      await page.check('#wt-ap-ok');
      await page.click('#wt-ap-go');
      await page.waitForTimeout(600);
    }
    const tdAfter = await ev(page, (d) => JSON.stringify(((window.__mockDb._debugStore.week_slots || {})[MX.weekKeyOf(new Date())] || { days: {} }).days[d] || []), today);
    ok('2.24e Application par défaut : la journée en cours n\'est PAS modifiée', tdBefore === tdAfter);
    await ev(page, () => MX.Pages.WeekTpl.closeApply());
    await page.waitForTimeout(200);
    // Bouton « Appliquer une semaine type » de l'onglet Planning
    await page.click('.mis-tab:has-text("Planning semaine")');
    await page.waitForTimeout(300);
    ok('2.25 Planning semaine : bouton « Appliquer une semaine type » présent', await ev(page, () => !!Array.from(document.querySelectorAll('button')).find(b => /Appliquer une semaine type/.test(b.textContent))));
    ok('2.26 Aucune erreur JS (application)', errs.length === 0);
    if (errs.length) console.error(errs);
    await ctx.close();
  }

  // ═══ 3. Technicien : aucun accès, aucune écriture possible ═══
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await fixClock(page);
    const errs = await bootPage(page);
    await pinLogin(page, 'kevin', '1111');
    await openTab(page);
    const id = await ev(page, async () => {
      const cols = MX.DB.buildWeekTemplateColumns(MX.state.shiftTemplates);
      return MX.DB.addWeekTemplate({ name: 'Modèle K', columns: cols, days: MX.DB.emptyWeekTemplateDays(cols) }, 'Kevin');
    });
    await pinLogin(page, 'jordan', '2222');
    await ev(page, () => MX.showPage('gestion-semaine-tech'));
    await page.waitForTimeout(400);
    const r = await ev(page, () => ({ page: MX.state.currentPage, root: !!document.getElementById('wt-root'), html: MX.Pages.WeekTpl.html() }));
    ok('3.1 Technicien : Gestion semaine tech inaccessible (redirigé)', r.page !== 'gestion-semaine-tech' && !r.root);
    ok('3.2 Technicien : l\'onglet Semaines types refuse l\'affichage', /réservé aux responsables/.test(r.html));
    const before = await store(page, 'week_templates');
    const before2 = await store(page, 'week_slots');
    await ev(page, async (i) => {
      const W = MX.Pages.WeekTpl;
      W.newTemplate(); await W.save(); await W.duplicate(i); await W.setActive(i, false); W.archive(i, true);
      W.openApply(i); await W._apply(); W.editTemplate(i);
      if (MX.Pages.GestSemaine._applyWeekTpl) MX.Pages.GestSemaine._applyWeekTpl();
    }, id);
    await page.waitForTimeout(400);
    const after = await store(page, 'week_templates');
    const after2 = await store(page, 'week_slots');
    ok('3.3 Technicien : créer / dupliquer / désactiver / archiver / appliquer → tout refusé, rien n\'est écrit',
      JSON.stringify(before) === JSON.stringify(after) && JSON.stringify(before2) === JSON.stringify(after2));
    ok('3.4 Aucune erreur JS (technicien)', errs.length === 0);
    if (errs.length) console.error(errs);
    await ctx.close();
  }

  // ═══ 4. Mobile 390 px (Alban) : éditeur et application utilisables ═══
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    await fixClock(page);
    const errs = await bootPage(page);
    await pinLogin(page, 'alban', '8888');
    await openTab(page);
    const overflow = () => ev(page, () => { const w = document.querySelector('.wt-wrap'); return w ? w.scrollWidth - w.clientWidth : -1; });
    ok('4.1 Mobile : liste sans débordement horizontal', (await overflow()) <= 1);
    await page.tap('button:has-text("Nouvelle semaine type")');
    await page.waitForTimeout(200);
    ok('4.2 Mobile : éditeur sans débordement horizontal', (await overflow()) <= 1);
    // Le clavier mobile déclenche un « resize » : la saisie ne doit pas être perdue.
    await page.tap('#wt-name');
    await page.type('#wt-name', 'Semaine mobile');
    await ev(page, () => window.dispatchEvent(new Event('resize')));
    await page.waitForTimeout(400);
    const kept = await ev(page, () => ({ v: document.getElementById('wt-name').value, f: document.activeElement && document.activeElement.id }));
    ok('4.3 Mobile : un « resize » (clavier) ne redessine pas l\'éditeur — saisie et focus conservés', kept.v === 'Semaine mobile' && kept.f === 'wt-name');
    const small = await ev(page, () => Array.from(document.querySelectorAll('#wt-root .wt-btn, #wt-root .wt-icon-btn, #wt-root .wt-day')).filter(b => b.offsetParent && b.getBoundingClientRect().height < 36).length);
    ok('4.4 Mobile : boutons d\'au moins 36 px de haut (cibles tactiles)', small === 0);
    const foot = await ev(page, () => {
      const mc = document.getElementById('main-content'); mc.scrollTop = 0;
      const f = document.querySelector('.wt-ed-foot').getBoundingClientRect();
      const nav = document.getElementById('bottom-nav').getBoundingClientRect();
      return { bottom: Math.round(f.bottom), navTop: Math.round(nav.top), visible: f.top < innerHeight && f.bottom > 0 };
    });
    ok('4.5 Mobile : boutons Annuler/Enregistrer toujours visibles, au-dessus de la barre de navigation (' + JSON.stringify(foot) + ')', foot.visible && foot.bottom <= foot.navTop + 1);
    const end = await ev(page, async () => {
      const mc = document.getElementById('main-content'); mc.scrollTop = mc.scrollHeight; await new Promise(r => setTimeout(r, 150));
      const cells = document.querySelectorAll('.wt-cell'); const last = cells[cells.length - 1].getBoundingClientRect();
      const f = document.querySelector('.wt-ed-foot').getBoundingClientRect();
      mc.scrollTop = 0;
      return { lastBottom: Math.round(last.bottom), footTop: Math.round(f.top) };
    });
    ok('4.5b Mobile : le dernier créneau défile entièrement au-dessus de la barre Enregistrer (' + end.lastBottom + ' ≤ ' + end.footTop + ')', end.lastBottom <= end.footTop);
    const tst = await ev(page, async () => {
      MX.toast('Semaine type enregistrée'); await new Promise(r => setTimeout(r, 250));
      const r = document.getElementById('toast').getBoundingClientRect();
      const hit = (b) => !(b.right <= r.left || b.left >= r.right || b.bottom <= r.top || b.top >= r.bottom);
      return Array.from(document.querySelectorAll('#wt-root button, #wt-root input, .wt-ed-foot button')).filter(el => el.offsetParent && hit(el.getBoundingClientRect())).length;
    });
    ok('4.5c Mobile : une notification ne recouvre ni la barre Enregistrer ni les champs', tst === 0);
    const keys = await colKeys(page);
    const today = await ev(page, () => MX.todayId());
    await addMission(page, today, keys[0], 'Mission mobile');
    await page.tap('#wt-save');
    await page.waitForTimeout(500);
    const wt = await store(page, 'week_templates');
    ok('4.6 Mobile : création enregistrée', Object.values(wt).some(t => t.name === 'Semaine mobile'));
    const mid = Object.keys(wt).find(k => wt[k].name === 'Semaine mobile');
    await ev(page, (i) => MX.Pages.WeekTpl.editTemplate(i), mid);
    await page.waitForTimeout(250);
    const compact = await ev(page, () => { const li = document.querySelector('.wt-mission'); return { h: li ? Math.round(li.getBoundingClientRect().height) : -1, inputs: document.querySelectorAll('.wt-m-cat').length }; });
    ok('4.6b Mobile : mission sans catégorie sur UNE ligne (' + compact.h + ' px), sans champ Catégorie affiché', compact.inputs === 0 && compact.h > 0 && compact.h <= 48);
    await ev(page, () => MX.Pages.WeekTpl.cancelEdit());
    await page.waitForTimeout(150);
    await page.tap('.wt-card button:has-text("Appliquer")');
    await page.waitForTimeout(500);
    ok('4.7 Mobile : écran d\'application sans débordement', (await overflow()) <= 1);
    ok('4.8 Aucune erreur JS (mobile)', errs.length === 0);
    if (errs.length) console.error(errs);
    await ctx.close();
  }

  await browser.close();
  console.log('\n' + (failures ? failures + ' échec(s)' : 'TOUS LES CONTRÔLES PASSENT'));
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
