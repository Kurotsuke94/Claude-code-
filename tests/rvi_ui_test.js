// Tests Playwright (mock-firebase.js, AUCUNE base réelle) — RVI TECHNICIENS,
// phase 2 : page « RVI Techniciens » (assets/js/pages/rvi.js).
// Couvre : accès par le menu (responsable) et refus (technicien) ; registre des
// bénéficiaires (nouveaux utilisateurs détectés mais JAMAIS ajoutés, ajout à
// partir d'un mois / d'un jour, responsable ajouté manuellement, retrait avec
// motif sans perte d'historique, changement de nom) ; configuration mensuelle
// (préremplissage, objectif, sources, dates individuelles, enregistrement,
// mois suivant prérempli, indépendance des mois) ; journal ; téléphone.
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
const store = (page, c) => ev(page, (x) => JSON.parse(JSON.stringify(window.__mockDb._debugStore[x] || {})), c);
const uid = (page, name) => ev(page, (n) => (MX.state.users.find(u => u.name === n) || {}).id, name);
async function periodModal(page, month, date, reason) {
  await page.fill('#rvi-pf-m', month);
  if (date !== undefined) await page.fill('#rvi-pf-d', date || '');
  if (reason !== undefined) await page.fill('#rvi-pf-r', reason);
  await page.click('#rvi-pf-ok');
  await page.waitForTimeout(500);
}

(async () => {
  const browser = await chromium.launch({ args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1100 }, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  const errs = await bootPage(page);
  await pinLogin(page, 'sophie', '9999');   // responsable
  const M = await ev(page, () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' }).format(new Date()).slice(0, 7));
  const next = (m) => { let y = +m.slice(0, 4), mo = +m.slice(5, 7) + 1; if (mo > 12) { y++; mo = 1; } return y + '-' + String(mo).padStart(2, '0'); };
  const M2 = next(M);

  // ═══ 1. Accès ═══
  const entry = await ev(page, () => Array.from(document.querySelectorAll('button')).find(b => /showPage\('rvi'\)/.test(b.getAttribute('onclick') || '')));
  ok('1.1 Menu PILOTAGE : entrée « RVI Techniciens » présente pour un responsable', !!entry);
  await ev(page, () => Array.from(document.querySelectorAll('button')).find(b => /showPage\('rvi'\)/.test(b.getAttribute('onclick') || '')).click());
  await page.waitForTimeout(600);
  ok('1.2 Page ouverte : titre et 4 onglets (RVI, Configuration, Bénéficiaires, Journal)', (await page.textContent('.rvi-ttl')).includes('RVI Techniciens') && (await page.$$('.rvi-tab')).length === 4);
  ok('1.3 Onglet « RVI Techniciens » (par défaut) : mois sans configuration → « Mois sans résultat exploitable »', await ev(page, () => MX.Pages.Rvi._state().tab === 'dash' && /Mois sans résultat exploitable/.test(document.getElementById('rvi-root').textContent)));

  // ═══ 2. Bénéficiaires ═══
  await page.click('.rvi-tab[data-tab="ben"]');
  await page.waitForTimeout(400);
  const banner = await page.textContent('#rvi-new-users').catch(() => '');
  ok('2.1 Techniciens Maintix détectés (Kevin, Jordan, Dorian) mais JAMAIS ajoutés automatiquement', /Kevin/.test(banner) && /Jordan/.test(banner) && /Dorian/.test(banner) && /jamais ajoutés automatiquement/.test(banner) && Object.keys(await store(page, 'rvi_beneficiaries')).length === 0);
  const jId = await uid(page, 'Jordan'), dId = await uid(page, 'Dorian'), sId = await uid(page, 'Sophie');
  await page.click('.rvi-brow[data-user="' + jId + '"] button:has-text("Ajouter")');
  await page.waitForTimeout(200);
  await periodModal(page, M);
  let reg = await store(page, 'rvi_beneficiaries');
  ok('2.2 Jordan ajouté à partir du mois en cours (identifiant = userId, version 1)', reg[jId] && reg[jId].userId === jId && reg[jId].version === 1 && reg[jId].periods[0].from === M);
  await page.click('.rvi-brow[data-user="' + dId + '"] button:has-text("Ajouter")');
  await page.waitForTimeout(200);
  await periodModal(page, M, M2 + '-03');
  ok('2.3 Date hors du mois choisi : refusée, fenêtre ouverte, rien enregistré', await page.isVisible('#rvi-pform') && (await page.textContent('#rvi-pf-err')).includes('appartenir au mois') && !(await store(page, 'rvi_beneficiaries'))[dId]);
  await periodModal(page, M, M + '-15');
  reg = await store(page, 'rvi_beneficiaries');
  ok('2.4 Dorian ajouté à partir du 15 du mois', reg[dId] && reg[dId].periods[0].fromDate === M + '-15');
  ok('2.5 Responsable (Sophie) listé hors du dispositif, non inclus par défaut', await page.isVisible('.rvi-brow[data-user="' + sId + '"] button:has-text("Ajouter")') && !reg[sId]);
  await page.click('.rvi-brow[data-user="' + sId + '"] button:has-text("Ajouter")');
  await page.waitForTimeout(200);
  await periodModal(page, M);
  ok('2.6 Responsable ajouté MANUELLEMENT au dispositif', !!(await store(page, 'rvi_beneficiaries'))[sId]);
  await shot(page, 'r01-beneficiaires');

  // ═══ 3. Configuration du mois ═══
  await page.click('.rvi-tab[data-tab="config"]');
  await page.waitForTimeout(400);
  ok('3.1 Mois sans configuration : proposition préremplie depuis le registre (3 bénéficiaires, Dorian au 15)', await page.isVisible('#rvi-draft-info') && (await page.$$('.rvi-prow')).length === 3 && (await page.inputValue('.rvi-prow[data-user="' + dId + '"] input[aria-label^="Date de début"]')) === M + '-15');
  ok('3.2 Aucune source : « Configuration incomplète » signalée', await page.isVisible('#rvi-incomplete'));
  await page.fill('#rvi-target', '70');
  await page.check('.rvi-src input[data-src="checklist"]', { force: true });
  await page.check('.rvi-src input[data-src="interventions"]', { force: true });
  await page.waitForTimeout(150);
  ok('3.3 Deux sources cochées : avertissement retiré', !(await page.isVisible('#rvi-incomplete')));
  await page.click('#rvi-save');
  await page.waitForTimeout(600);
  let cfgs = await store(page, 'rvi_config');
  ok('3.4 Configuration du mois enregistrée : 70 %, deux sources, 3 bénéficiaires, version 1', cfgs[M] && cfgs[M].target === 70 && cfgs[M].sources.checklist && cfgs[M].sources.interventions && cfgs[M].participants.length === 3 && cfgs[M].version === 1);
  ok('3.5 Affichage : « Enregistrée … par Sophie · version 1 »', /par Sophie · version 1/.test(await page.textContent('.rvi-cfg-foot')));
  await shot(page, 'r02-configuration');
  await page.click('button[aria-label="Mois suivant"]');
  await page.waitForTimeout(400);
  ok('3.6 Mois suivant : prérempli depuis le mois précédent (objectif 70, sources, bénéficiaires)', (await page.textContent('#rvi-draft-info')).includes('à partir de') && (await page.inputValue('#rvi-target')) === '70' && (await page.$$('.rvi-prow')).length >= 2);
  await page.click('.rvi-prow[data-user="' + sId + '"] button[aria-label^="Retirer"]').catch(() => {});
  await page.waitForTimeout(150);
  await page.fill('#rvi-target', '77');
  await page.uncheck('.rvi-src input[data-src="interventions"]', { force: true });
  await page.waitForTimeout(150);
  await page.click('#rvi-save');
  await page.waitForTimeout(600);
  cfgs = await store(page, 'rvi_config');
  ok('3.7 Mois suivant enregistré (77 %, Checklist seule, sans Sophie)', cfgs[M2] && cfgs[M2].target === 77 && !cfgs[M2].sources.interventions && !cfgs[M2].participants.some(p => p.userId === sId) && cfgs[M2].prefilledFrom === M);
  ok('3.8 Indépendance : le mois précédent est INCHANGÉ (70 %, 3 bénéficiaires, version 1)', cfgs[M].target === 70 && cfgs[M].participants.length === 3 && cfgs[M].version === 1);
  ok('3.9 Historique des configurations : 2 cartes de mois', (await page.$$('.rvi-hist-card')).length === 2);
  await page.click('.rvi-hist-card:has-text("' + ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'][+M.slice(5, 7) - 1] + '")');
  await page.waitForTimeout(300);
  await page.fill('#rvi-target', '150');
  await page.click('#rvi-save');
  await page.waitForTimeout(400);
  ok('3.10 Objectif 150 % : refusé (message), rien enregistré', (await store(page, 'rvi_config'))[M].target === 70 && (await ev(page, () => document.body.textContent.includes('entre 0 et 100'))));
  await ev(page, () => MX.Pages.Rvi.discard());

  // ═══ 4. Retrait sans perte d'historique, changement de nom ═══
  await page.click('.rvi-tab[data-tab="ben"]');
  await page.waitForTimeout(300);
  await page.click('.rvi-brow[data-user="' + dId + '"] button:has-text("Retirer")');
  await page.waitForTimeout(200);
  await periodModal(page, M2, '', '');
  ok('4.1 Retrait sans motif : refusé', await page.isVisible('#rvi-pform') && (await page.textContent('#rvi-pf-err')).includes('motif'));
  await periodModal(page, M2, '', 'Fin de contrat');
  reg = await store(page, 'rvi_beneficiaries');
  ok('4.2 Retrait : période CLOSE (motif, auteur), Dorian toujours au registre', reg[dId] && reg[dId].periods.length === 1 && reg[dId].periods[0].to === M2 && reg[dId].periods[0].reason === 'Fin de contrat' && reg[dId].periods[0].closedBy === 'Sophie');
  await page.click('.rvi-brow[data-user="' + dId + '"] button:has-text("Historique")');
  await page.waitForTimeout(200);
  ok('4.3 Historique de participation affiché (dates, ajouté par, retiré par, motif)', /Fin de contrat/.test(await page.textContent('.rvi-brow[data-user="' + dId + '"] .rvi-bhist')) && /retiré par Sophie/.test(await page.textContent('.rvi-brow[data-user="' + dId + '"] .rvi-bhist')));
  await ev(page, async (id) => { await window.__mockDb.collection('users').doc(id).set({ name: 'Jordan M.' }, { merge: true }); }, jId);
  await page.waitForTimeout(500);
  await ev(page, () => MX.Pages.Rvi.render());
  ok('4.4 Nom changé dans Maintix : signalé sur la fiche (« Mettre à jour »)', /Jordan M\./.test(await page.textContent('.rvi-brow[data-user="' + jId + '"]')));
  await page.click('.rvi-brow[data-user="' + jId + '"] button:has-text("Mettre à jour")');
  await page.waitForTimeout(500);
  reg = await store(page, 'rvi_beneficiaries');
  ok('4.5 Nom mis à jour : MÊME bénéficiaire (userId), ancien nom conservé, aucun doublon', reg[jId].displayName === 'Jordan M.' && reg[jId].knownNames.indexOf('Jordan') !== -1 && Object.keys(reg).length === 3);

  // ═══ 5. Journal ═══
  await page.click('.rvi-tab[data-tab="audit"]');
  await page.waitForTimeout(300);
  const aud = Object.values(await store(page, 'rvi_audit'));
  ok('5.1 Journal : une entrée par modification (3 ajouts, 2 configurations, 1 retrait, 1 renommage)', aud.length === 7 && aud.filter(a => a.type === 'beneficiary-create').length === 3 && aud.filter(a => a.type === 'config-create').length === 2, aud.length + ' entrées');
  ok('5.2 Journal affiché (auteur, résumé, changements)', (await page.$$('.rvi-aud-row')).length === 7 && /Sophie/.test(await page.textContent('.rvi-audit')) && /objectif/.test(await page.textContent('.rvi-audit')));
  ok('5.3 Aucune donnée d\'une autre collection modifiée (missions, semaines, interventions)', Object.keys(await store(page, 'week_slots')).length === 0 && Object.keys(await store(page, 'interventions')).length === 0);
  ok('5.4 Aucune erreur JS (responsable)', errs.length === 0, errs.join(' | '));
  await ctx.close();

  // ═══ 6. Technicien : aucun accès ═══
  const ctxT = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' });
  const pt = await ctxT.newPage();
  const errsT = await bootPage(pt);
  await pinLogin(pt, 'jordan', '2222');
  ok('6.1 Technicien : pas d\'entrée « RVI Techniciens » dans le menu', !(await ev(pt, () => Array.from(document.querySelectorAll('button')).some(b => /showPage\('rvi'\)/.test(b.getAttribute('onclick') || '')))));
  await ev(pt, () => MX.showPage('rvi'));
  await pt.waitForTimeout(400);
  ok('6.2 Accès direct à la page : « Accès réservé aux responsables », aucun écouteur ouvert', /Accès réservé aux responsables/.test(await pt.textContent('#main-content')) && (await ev(pt, () => MX.Pages.Rvi._state().listening)) === 0);
  ok('6.3 Aucune erreur JS (technicien)', errsT.length === 0, errsT.join(' | '));
  await ctxT.close();

  // ═══ 7. Téléphone ═══
  const ctxM = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const pm = await ctxM.newPage();
  const errsM = await bootPage(pm);
  await pinLogin(pm, 'sophie', '9999');
  await ev(pm, () => { MX.showPage('rvi'); MX.Pages.Rvi.setTab('config'); });
  await pm.waitForTimeout(500);
  const noOverflow = () => ev(pm, () => document.documentElement.scrollWidth <= window.innerWidth + 1);
  ok('7.1 Téléphone : configuration lisible, aucun défilement horizontal', await pm.isVisible('#rvi-target') && await noOverflow());
  await pm.click('.rvi-tab[data-tab="ben"]');
  await pm.waitForTimeout(400);
  const btnH = await ev(pm, () => { const b = document.querySelector('.rvi-brow .rvi-btn'); return b ? b.getBoundingClientRect().height : 0; });
  ok('7.2 Téléphone : bénéficiaires sans débordement, boutons faciles à toucher (≥ 40 px)', await noOverflow() && btnH >= 40, 'hauteur ' + btnH);
  await shot(pm, 'r03-telephone-beneficiaires');
  const kId = await uid(pm, 'Kevin');
  await pm.click('.rvi-brow[data-user="' + kId + '"] button:has-text("Ajouter")');
  await pm.waitForTimeout(300);
  ok('7.3 Téléphone : fenêtre d\'ajout dans l\'écran', await ev(pm, () => { const r = document.getElementById('rvi-pform').getBoundingClientRect(); return r.left >= 0 && r.right <= window.innerWidth + 1; }));
  await shot(pm, 'r04-telephone-ajout');
  ok('7.4 Aucune erreur JS (téléphone)', errsM.length === 0, errsM.join(' | '));
  await ctxM.close();
  await browser.close();
  console.log('\n' + oks + ' réussi(s), ' + failures + ' échec(s)');
  console.log(failures ? failures + ' ÉCHEC(S)' : 'TOUS LES TESTS PASSENT');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error('ERREUR FATALE', e); process.exit(1); });
