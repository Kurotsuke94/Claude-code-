(function () {
  'use strict';

  // ══════════════════════════════════════════════════════════════════════
  // RVI TECHNICIENS — PAGE (phase 2) : configuration mensuelle, registre des
  // bénéficiaires, journal. Réservée aux responsables et administrateurs
  // (MX.Auth.canSeeAll, et côté serveur : firestore.rules, blocs rvi_*).
  // AUCUN calcul RVI ici (phase 3) ; aucune clôture, aucun export.
  // Le dispositif est INDÉPENDANT des rôles Maintix : personne n'y entre
  // automatiquement (ni technicien, ni responsable, ni administrateur).
  // Identité = userId (users/{id}) ; le nom n'est qu'un affichage.
  // ══════════════════════════════════════════════════════════════════════

  const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const MOIS_C = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  const S = {
    tab: 'dash', month: null, gen: 0, unsub: [], loaded: { ben: false, cfg: false, aud: false }, err: '',
    ben: [], cfgs: {}, audit: [], draft: null, draftFor: null, saving: false, histOpen: {},
  };

  const esc = s => MX.esc(s);
  function _can() { return !!(MX.Auth && MX.Auth.canSeeAll && MX.Auth.canSeeAll()); }
  function _actor() { const cu = MX.state.currentUser, ad = MX.state.adminUser; return cu ? cu.name : (ad ? (ad.email || 'admin') : 'inconnu'); }
  function _root() { return document.getElementById('main-content'); }
  function _pad(n) { return (n < 10 ? '0' : '') + n; }
  function _todayParis() { return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Paris' }).format(new Date()); }
  function _curMonth() { return _todayParis().slice(0, 7); }
  function _shift(m, d) { let y = +m.slice(0, 4), mo = +m.slice(5, 7) - 1 + d; y += Math.floor(mo / 12); mo = ((mo % 12) + 12) % 12; return y + '-' + _pad(mo + 1); }
  function _lbl(m) { return m ? MOIS[+m.slice(5, 7) - 1].replace(/^./, c => c.toUpperCase()) + ' ' + m.slice(0, 4) : ''; }
  function _lblC(m) { return m ? MOIS_C[+m.slice(5, 7) - 1] + ' ' + m.slice(0, 4) : ''; }
  function _date(d) { if (!d) return ''; const p = d.split('-'); return +p[2] + ' ' + MOIS_C[+p[1] - 1] + ' ' + p[0]; }
  function _lastDay(m) { return m + '-' + _pad(new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate()); }
  function _ts(v) { if (!v) return ''; const d = typeof v.toDate === 'function' ? v.toDate() : (v.seconds ? new Date(v.seconds * 1000) : new Date(v)); return isNaN(d) ? '' : d.toLocaleString('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); }
  function _users() { return (MX.state.users || []).filter(u => u && u.id && u.name); }
  function _user(id) { return _users().find(u => u.id === id) || null; }
  function _roleLbl(r) { return r === 'responsable' ? 'Responsable' : r === 'admin' ? 'Administrateur' : r === 'technicien' ? 'Technicien' : (r || '—'); }
  function _av(name, id) {
    const u = _user(id);
    const c = MX.userColors ? MX.userColors(name) : { bg: 'var(--bg4)', fg: 'var(--text1)' };
    const bg = u && u.color && /^#[0-9A-Fa-f]{6}$/.test(u.color) ? u.color : c.bg;
    const fg = u && u.color && /^#[0-9A-Fa-f]{6}$/.test(u.color) && MX._contrastColor ? MX._contrastColor(u.color) : c.fg;
    return '<span class="rvi-av" style="background:' + esc(bg) + ';color:' + esc(fg) + '">' + esc(String(name || '?').slice(0, 2).toUpperCase()) + '</span>';
  }
  function _errMsg(e) {
    const code = (e && e.code) || '';
    if (code === 'permission-denied') return 'Action refusée : droits insuffisants ou session expirée.';
    if (code === 'unavailable' || /offline|network/i.test((e && e.message) || '')) return 'Connexion impossible avec le serveur. Rien n\'a été enregistré.';
    return (e && e.message) || 'Erreur inattendue.';
  }

  // ── Données (écouteurs ouverts à l'affichage, réservés aux responsables) ──
  function _stop() { S.unsub.forEach(u => { try { u(); } catch (e) { /* déjà fermé */ } }); S.unsub = []; S.gen++; S.loaded = { ben: false, cfg: false, aud: false }; }
  function _start() {
    if (S.unsub.length || !_can()) return;
    const gen = ++S.gen;
    const fail = (what) => (e) => { if (gen !== S.gen) return; S.err = 'Lecture impossible (' + what + ') : ' + _errMsg(e); _stop(); _rerender(); };
    S.err = '';
    S.unsub.push(MX.DB.listenRviBeneficiaries(list => { if (gen !== S.gen) return; S.ben = list; S.loaded.ben = true; _dashStale(); _rerender(); }, fail('bénéficiaires')));
    S.unsub.push(MX.DB.listenRviConfigs(list => { if (gen !== S.gen) return; S.cfgs = {}; list.forEach(c => { S.cfgs[c.id] = c; }); S.loaded.cfg = true; _dashStale(); _rerender(); }, fail('configurations')));
    S.unsub.push(MX.DB.listenRviAudit(60, list => { if (gen !== S.gen) return; S.audit = list; S.loaded.aud = true; _rerender(); }, fail('journal')));
  }
  // Résultats du tableau de bord recalculés si la configuration ou le registre changent
  // (les interventions lues restent en cache jusqu'à « Actualiser »).
  function _dashStale() { if (typeof D !== 'undefined') { D.months = {}; D.gen++; } }
  function _active() { const mc = _root(); return !!(mc && mc.querySelector('#rvi-root')); }
  function _busy() { const a = document.activeElement; return !!(a && a.closest && a.closest('#rvi-root') && /INPUT|SELECT|TEXTAREA/.test(a.tagName)); }
  function _rerender() { if (_active() && !_busy()) render(); }

  // ── Rendu ──
  function render() {
    const mc = _root(); if (!mc) return;
    if (!_can()) { _stop(); mc.innerHTML = '<div class="rvi-wrap"><div class="rvi-empty"><i class="fas fa-lock"></i> Accès réservé aux responsables.</div></div>'; return; }
    if (!S.month) S.month = _curMonth();
    _start();
    let h = '<div class="rvi-wrap" id="rvi-root">';
    h += '<div class="rvi-hd"><span class="rvi-hd-ico"><i class="fas fa-users"></i></span><div class="rvi-hd-txt"><div class="rvi-ttl">Supervision équipe – RVI Techniciens</div>'
      + '<div class="rvi-sub">Configuration des RVI mensuels et des bénéficiaires du dispositif</div></div></div>';
    h += '<div class="rvi-tabs" role="tablist">'
      + _tab('dash', 'fa-chart-simple', 'RVI Techniciens')
      + _tab('config', 'fa-sliders', 'Configuration du mois')
      + _tab('ben', 'fa-user-check', 'Bénéficiaires')
      + _tab('audit', 'fa-clock-rotate-left', 'Journal')
      + '</div>';
    if (S.err) h += '<div class="rvi-alert is-err"><i class="fas fa-triangle-exclamation"></i><div>' + esc(S.err) + ' <button type="button" class="rvi-btn rvi-btn--sm" onclick="MX.Pages.Rvi._retry()">Réessayer</button></div></div>';
    if (S.tab === 'dash') h += _renderDash();
    else if (S.tab === 'ben') h += _renderBen();
    else if (S.tab === 'audit') h += _renderAudit();
    else h += _renderConfig();
    h += '</div>';
    mc.innerHTML = h;
  }
  function _tab(id, ico, l) { const on = S.tab === id; return '<button type="button" role="tab" aria-selected="' + on + '" class="rvi-tab' + (on ? ' is-active' : '') + '" data-tab="' + id + '" onclick="MX.Pages.Rvi.setTab(\'' + id + '\')"><i class="fas ' + ico + '"></i> ' + l + '</button>'; }
  // ═══ TABLEAU DE BORD (phase 3) — LECTURE SEULE ═══
  // Données lues par MX.DB.getRviMonthSources (aucune écriture), résultat
  // calculé EN MÉMOIRE par le moteur MX.Rvi.computeMonth (jamais enregistré).
  // Tant qu'un mois n'est pas clôturé (phase 5), le résultat est PROVISOIRE.
  const D = { months: {}, ints: null, sel: null, dtab: 'missions', rules: false, gen: 0 };
  const STATUS_CLS = { 'atteint': 'ok', 'non-atteint': 'ko', 'donnees-insuffisantes': 'na', 'configuration-incomplete': 'na', 'aucun-beneficiaire': 'na' };
  const EXCL_LBL = {
    'non-attribuee': 'Poste non attribué', 'identite-inconnue': 'Identité inconnue (à rattacher)', 'identite-ambigue': 'Identité ambiguë (à rattacher)',
    'hors-dispositif': 'Hors dispositif ce mois', 'hors-periode': 'Hors période de participation', 'pas-encore-due': 'Pas encore due',
    'neutralisee': 'Neutralisée', 'annulee': 'Annulée', 'corbeille': 'À la corbeille', 'mois-indeterminable': 'Sans date de rattachement', 'doublon': 'Doublon',
  };
  const STATE_LBL = { 'cochee-non-verifiee': 'Cochée, non vérifiée', 'non-cochee-non-verifiee': 'Non cochée, non vérifiée', 'confirmee-realisee': 'Confirmée réalisée', 'declaree-non-realisee': 'Déclarée non réalisée', 'neutralisee': 'Neutralisée' };
  function _pct(v, t) { return MX.Rvi.formatRate(v, t); }
  function _gap(r) { return typeof r.rate === 'number' ? r.rate - r.target : null; }
  function _gapTxt(g) { if (g === null) return '—'; const s = (Math.abs(g) < 0.05 ? '0' : (g > 0 ? '+' : '−') + (Math.round(Math.abs(g) * 10) / 10).toString().replace('.', ',')); return s + ' pt' + (Math.abs(g) >= 2 ? 's' : ''); }
  function _ring(pct, cls) {
    const p = typeof pct === 'number' ? Math.max(0, Math.min(100, pct)) : 0;
    const c = 2 * Math.PI * 16;
    return '<svg class="rvi-ring is-' + cls + '" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="16" class="rvi-ring-bg"/><circle cx="20" cy="20" r="16" class="rvi-ring-fg" stroke-dasharray="' + (c * p / 100).toFixed(2) + ' ' + c.toFixed(2) + '" transform="rotate(-90 20 20)"/>'
      + '<text x="20" y="23.5" text-anchor="middle">' + (typeof pct === 'number' ? Math.round(pct) + '%' : '—') + '</text></svg>';
  }
  function _users2() { return _users().map(u => ({ id: u.id, name: u.name, role: u.role })); }
  async function _loadMonth(month) {
    const cfg = _cfgOf(month);
    const e = D.months[month] = { status: 'loading' };
    const gen = D.gen;
    if (!cfg) { Object.assign(e, { status: 'ok', noConfig: true }); return e; }
    try {
      const src = await MX.DB.getRviMonthSources(month, MX.Rvi.weeksOfMonth(month), { withInterventions: !D.ints });
      if (gen !== D.gen) return e;
      if (src.interventions) D.ints = src.interventions;
      const res = MX.Rvi.computeMonth({
        month, config: { target: cfg.target, sources: cfg.sources }, users: _users2(), registry: S.ben, participants: cfg.participants || [],
        weeks: src.weeks, interventions: D.ints || [], missionDecisions: src.missionDecisions, interventionDecisions: src.interventionDecisions,
        today: _todayParis(), closing: false,
      });
      Object.assign(e, { status: 'ok', res, cfg, src: { weeks: src.weeks.map(w => w.weekKey + (w.exists ? '' : ' (absente)')), decisions: src.missionDecisions.length + src.interventionDecisions.length }, at: new Date() });
    } catch (err) { Object.assign(e, { status: 'err', err: _errMsg(err) }); }
    return e;
  }
  function _histMonths(month) { return Object.keys(S.cfgs).filter(m => m <= month).sort().slice(-6); }
  function _ensureDash() {
    const need = [S.month].concat(_histMonths(S.month)).filter((m, i, a) => a.indexOf(m) === i && !D.months[m]);
    if (!need.length) return;
    // Chargement séquentiel (les interventions ne sont lues qu'une fois), puis redessin.
    (async () => { for (const m of need) { if (!D.months[m]) await _loadMonth(m); } _rerender(); })();
  }
  function refreshDash() { D.months = {}; D.ints = null; D.gen++; render(); }
  function selTech(id) {
    D.sel = D.sel === id ? null : id; D.dtab = 'missions'; render();
    // Détail affiché sous le tableau (écrans < 1600 px) : on l'amène à l'écran.
    const d = D.sel && document.getElementById('rvi-detail');
    if (d && getComputedStyle(d).position === 'static' && d.scrollIntoView) d.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  function setDtab(t) { D.dtab = t === 'interventions' ? 'interventions' : 'missions'; render(); }
  function toggleRules() { D.rules = !D.rules; render(); }

  function _renderDash() {
    if (!S.loaded.cfg || !S.loaded.ben) return '<div class="rvi-card"><div class="rvi-empty"><i class="fas fa-spinner fa-spin"></i> Chargement…</div></div>';
    _ensureDash();
    const e = D.months[S.month];
    const cfg = _cfgOf(S.month);
    let h = '<div class="rvi-dash-top">'
      + '<div class="rvi-month-row rvi-dash-month"><button type="button" class="rvi-btn rvi-btn--icon" aria-label="Mois précédent" onclick="MX.Pages.Rvi.shiftMonth(-1)"><i class="fas fa-chevron-left"></i></button>'
      + '<input type="month" class="fi" id="rvi-dash-month" value="' + esc(S.month) + '" onchange="MX.Pages.Rvi.setMonth(this.value)" aria-label="Mois affiché">'
      + '<button type="button" class="rvi-btn rvi-btn--icon" aria-label="Mois suivant" onclick="MX.Pages.Rvi.shiftMonth(1)"><i class="fas fa-chevron-right"></i></button></div>'
      + (cfg && cfg.status === 'closed' ? '<span class="rvi-prov is-closed"><i class="fas fa-lock"></i> Mois clôturé</span>' : '<span class="rvi-prov" id="rvi-provisoire"><i class="fas fa-hourglass-half"></i> Résultat provisoire — mois non clôturé</span>')
      + '<span class="rvi-dash-acts"><button type="button" class="rvi-btn rvi-btn--sm" onclick="MX.Pages.Rvi.toggleRules()" aria-expanded="' + D.rules + '"><i class="fas fa-circle-question"></i> Aide RVI</button>'
      + '<button type="button" class="rvi-btn rvi-btn--sm" onclick="MX.Pages.Rvi.refreshDash()"><i class="fas fa-rotate"></i> Actualiser</button></span></div>';
    if (D.rules) h += _renderRules();
    if (!cfg) return h + '<div class="rvi-card"><div class="rvi-state is-na" id="rvi-dash-state"><i class="fas fa-calendar-xmark"></i><div><b>Mois sans résultat exploitable</b><br>Aucune configuration RVI pour ' + esc(_lbl(S.month)) + '. <a href="#" onclick="MX.Pages.Rvi.setTab(\'config\');return false">Configurer ce mois</a>.</div></div></div>';
    if (!e || e.status === 'loading') return h + '<div class="rvi-card"><div class="rvi-empty"><i class="fas fa-spinner fa-spin"></i> Lecture des missions et interventions de ' + esc(_lbl(S.month)) + '…</div></div>';
    if (e.status === 'err') return h + '<div class="rvi-alert is-err"><i class="fas fa-triangle-exclamation"></i><div>Lecture impossible : ' + esc(e.err) + ' <button type="button" class="rvi-btn rvi-btn--sm" onclick="MX.Pages.Rvi.refreshDash()">Réessayer</button></div></div>';
    const r = e.res, t = r.team, tgt = r.config.target;
    if (r.status) {
      const msg = { 'configuration-incomplete': ['fa-sliders', 'Configuration incomplète', 'Aucune source (Checklist, Interventions) n\'est activée pour ce mois.'], 'aucun-beneficiaire': ['fa-user-slash', 'Aucun bénéficiaire ce mois', 'La liste des bénéficiaires du mois est vide.'], 'donnees-insuffisantes': ['fa-database', 'Données insuffisantes', 'Aucun élément éligible pour les bénéficiaires et les sources de ce mois — aucun taux n\'est affiché (jamais 0 %).'] }[r.status];
      h += '<div class="rvi-state is-na" id="rvi-dash-state" data-status="' + esc(r.status) + '"><i class="fas ' + msg[0] + '"></i><div><b>' + esc(msg[1]) + '</b><br>' + esc(msg[2]) + '</div></div>';
    }
    // ── Ligne du haut : configuration, synthèse, évolution ──
    const under = r.participants.filter(p => p.status === 'non-atteint').length;
    h += '<div class="rvi-dash-grid">';
    h += '<section class="rvi-card" aria-label="Configuration du mois"><div class="rvi-card-hd"><i class="fas fa-gear"></i> Configuration de ' + esc(_lbl(S.month)) + '</div>'
      + '<div class="rvi-kv"><span>Objectif RVI</span><b class="rvi-big" id="rvi-dash-target">' + esc(String(tgt).replace('.', ',')) + ' %</b></div>'
      + '<div class="rvi-kv"><span>Sources</span><span class="rvi-chips">' + _chip(r.config.sources.checklist, 'Checklist') + _chip(r.config.sources.interventions, 'Interventions') + '</span></div>'
      + '<div class="rvi-kv"><span>Bénéficiaires</span><b>' + t.participants + '</b></div>'
      + '<div class="rvi-meta">Version ' + esc(cfg.version) + ' · ' + esc(cfg.updatedBy || '—') + (cfg.updatedAt ? ' · ' + esc(_ts(cfg.updatedAt)) : '') + '</div></section>';
    h += '<section class="rvi-card" aria-label="Synthèse du mois"><div class="rvi-card-hd"><i class="fas fa-chart-pie"></i> Synthèse du mois</div>'
      + _syn('is-ok', 'fa-circle-check', t.scored ? t.reached + ' / ' + t.scored : '—', 'Techniciens RVI atteint', t.scored ? t.reached * 100 / t.scored : null, 'ok')
      + (r.config.sources.checklist ? _syn('is-vio', 'fa-clipboard-check', t.checklist.success + ' / ' + t.checklist.eligible, 'Missions Checklist réussies · ' + t.checklist.verified + ' vérifiée(s)', t.checklist.eligible ? t.checklist.success * 100 / t.checklist.eligible : null, 'vio') : '')
      + (r.config.sources.interventions ? _syn('is-blue', 'fa-wrench', t.interventions.success + ' / ' + t.interventions.eligible, 'Interventions réussies (uniques)', t.interventions.eligible ? t.interventions.success * 100 / t.interventions.eligible : null, 'blue') : '')
      + '<div class="rvi-syn-foot"><span>Taux global <b id="rvi-team-rate">' + esc(_pct(t.rate, tgt)) + '</b> (' + t.success + ' / ' + t.eligible + ')</span><span><b>' + t.reached + '</b> atteint · <b>' + under + '</b> sous l\'objectif · <b>' + t.insufficient + '</b> données insuffisantes</span></div></section>';
    h += '<section class="rvi-card" aria-label="Évolution RVI"><div class="rvi-card-hd"><i class="fas fa-chart-line"></i> Évolution RVI (équipe)</div>' + _renderEvolution() + '</section>';
    h += '</div>';
    // ── Résultats par technicien + détail ──
    h += '<div class="rvi-res-layout' + (D.sel ? ' has-sel' : '') + '">';
    h += '<section class="rvi-card rvi-res" aria-label="Résultats par technicien"><div class="rvi-card-hd"><i class="fas fa-users"></i> Résultats par technicien — ' + esc(_lbl(S.month)) + ' <span class="rvi-ct">' + r.participants.length + '</span></div>';
    if (!r.participants.length) h += '<div class="rvi-empty rvi-empty--sm">Aucun bénéficiaire ce mois.</div>';
    else {
      const prevM = _histMonths(S.month).filter(m => m < S.month).pop();
      const prev = prevM && D.months[prevM] && D.months[prevM].res;
      const deltas = {}; if (prev) MX.Rvi.compareWithPrevious(r, prev).forEach(x => { deltas[x.userId] = x.delta; });
      h += '<div class="rvi-thead" aria-hidden="true"><span>Technicien</span><span>RVI</span><span>Objectif</span><span>Réussis / éligibles</span><span>Écart</span><span>Checklist</span><span>Interventions</span><span>Statut</span><span>Évol.' + (prevM ? ' vs ' + esc(_lblC(prevM)) : '') + '</span></div>';
      r.participants.slice().sort((a, b) => (b.rate === null ? -1 : b.rate) - (a.rate === null ? -1 : a.rate) || a.name.localeCompare(b.name, 'fr')).forEach(p => {
        const cls = STATUS_CLS[p.status] || 'na', g = _gap(p), dl = deltas[p.userId];
        h += '<button type="button" class="rvi-trow is-' + cls + (D.sel === p.userId ? ' is-sel' : '') + '" data-user="' + esc(p.userId) + '" onclick="MX.Pages.Rvi.selTech(\'' + esc(p.userId) + '\')">'
          + '<span class="rvi-tc-name">' + _av(p.name, p.userId) + '<span>' + esc(p.name) + (p.fromDate || p.toDate ? '<small>' + esc((p.fromDate ? 'dès le ' + _date(p.fromDate) : '') + (p.toDate ? ' jusqu\'au ' + _date(p.toDate) : '')) + '</small>' : '') + '</span></span>'
          + '<span class="rvi-tc-rate"><b class="is-' + cls + '">' + esc(_pct(p.rate, p.target)) + '</b>' + (typeof p.rate === 'number' ? '<span class="rvi-bar"><span class="is-' + cls + '" style="width:' + Math.min(100, p.rate).toFixed(1) + '%"></span><i style="left:' + Math.min(100, p.target) + '%"></i></span>' : '') + '</span>'
          + '<span class="rvi-tc-k"><small>Objectif</small>' + esc(String(p.target).replace('.', ',')) + ' %</span>'
          + '<span class="rvi-tc-k"><small>Réussis</small>' + p.success + ' / ' + p.eligible + '</span>'
          + '<span class="rvi-tc-k rvi-gap ' + (g === null ? '' : g >= 0 ? 'is-ok' : 'is-ko') + '"><small>Écart</small>' + esc(_gapTxt(g)) + '</span>'
          + '<span class="rvi-tc-k"><small>Checklist</small>' + (p.checklist.enabled ? p.checklist.success + ' / ' + p.checklist.eligible : '<i class="rvi-off">désactivée</i>') + '</span>'
          + '<span class="rvi-tc-k"><small>Interventions</small>' + (p.interventions.enabled ? p.interventions.success + ' / ' + p.interventions.eligible : '<i class="rvi-off">désactivée</i>') + '</span>'
          + '<span class="rvi-st is-' + cls + '">' + (cls === 'ok' ? '<i class="fas fa-circle-check"></i> ' : cls === 'ko' ? '<i class="fas fa-circle-xmark"></i> ' : '<i class="fas fa-circle-minus"></i> ') + esc(p.statusLabel) + '</span>'
          + '<span class="rvi-tc-k rvi-delta"><small>Évol.</small>' + (typeof dl === 'number' ? '<span class="' + (dl >= 0 ? 'is-ok' : 'is-ko') + '">' + (dl >= 0 ? '↑ +' : '↓ −') + (Math.round(Math.abs(dl) * 10) / 10).toString().replace('.', ',') + ' pts</span>' : '—') + '</span>'
          + '</button>';
      });
    }
    h += '</section>';
    if (D.sel) h += _renderDetail(r);
    h += '</div>';
    h += _renderToReview(r);
    h += '<div class="rvi-meta rvi-trace"><i class="fas fa-database"></i> Calculé le ' + esc(e.at ? e.at.toLocaleString('fr-FR') : '') + ' (algorithme ' + esc(r.algoVersion) + ') à partir de : semaines ' + esc(e.src.weeks.join(', ')) + ' ; ' + (D.ints ? D.ints.length : 0) + ' intervention(s) lue(s) ; ' + e.src.decisions + ' décision(s) de responsable. Rien n\'est enregistré.</div>';
    return h;
  }
  function _chip(on, l) { return '<span class="rvi-chip ' + (on ? 'is-on' : 'is-off') + '"><i class="fas ' + (on ? 'fa-check' : 'fa-xmark') + '"></i> ' + l + '</span>'; }
  function _syn(cls, ico, big, lbl, pct, ring) { return '<div class="rvi-syn ' + cls + '"><span class="rvi-syn-ico"><i class="fas ' + ico + '"></i></span><div class="rvi-syn-txt"><b>' + esc(big) + '</b><span>' + esc(lbl) + '</span></div>' + _ring(pct, ring) + '</div>'; }
  function _renderEvolution() {
    const ms = _histMonths(S.month);
    const pts = ms.map(m => { const x = D.months[m]; const res = x && x.res; return { m, rate: res && typeof res.team.rate === 'number' ? Math.round(res.team.rate * 10) / 10 : null, target: res ? res.config.target : (S.cfgs[m] ? S.cfgs[m].target : null) }; });
    if (ms.some(m => !D.months[m] || D.months[m].status === 'loading')) return '<div class="rvi-empty rvi-empty--sm"><i class="fas fa-spinner fa-spin"></i> Chargement des mois précédents…</div>';
    const html = MX.Charts.lineChart([
      { label: 'Taux équipe (%)', color: '#8B5CF6', vals: pts.map(p => p.rate), labels: pts.map(p => _lblC(p.m)) },
      { label: 'Objectif (%)', color: '#F97316', vals: pts.map(p => p.target), labels: pts.map(p => _lblC(p.m)) },
    ], { id: 'rvi-evol-chart', height: 170, unit: '%', minPoints: 2, insufficientReason: 'Au moins deux mois configurés sont nécessaires pour tracer une évolution.' });
    return html + '<div class="rvi-evo-cards">' + pts.map(p => '<button type="button" class="rvi-evo' + (p.m === S.month ? ' is-sel' : '') + '" onclick="MX.Pages.Rvi.setMonth(\'' + p.m + '\')"><span>' + esc(_lblC(p.m)) + '</span><b>' + (p.rate === null ? '—' : esc(String(p.rate).replace('.', ',')) + ' %') + '</b><small>obj. ' + esc(String(p.target).replace('.', ',')) + ' %</small></button>').join('') + '</div>';
  }
  function _src2(it) { return it.source === 'checklist' ? esc(it.weekKey + ' · ' + it.dayId + ' · ' + it.poste) : esc('Intervention ' + it.interventionId); }
  function _itemRow(it, extra) {
    const ok = it.success === true, ko = it.success === false;
    return '<div class="rvi-it' + (ok ? ' is-ok' : ko ? ' is-ko' : '') + '" data-key="' + esc(it.key || it.interventionId) + '"><i class="fas ' + (ok ? 'fa-circle-check' : ko ? 'fa-circle-xmark' : 'fa-circle-minus') + '"></i><div><div class="rvi-it-t">' + esc(it.text || it.title || '(sans titre)') + '</div><div class="rvi-it-s">'
      + (it.date ? esc(_date(it.date)) + ' · ' : '') + _src2(it) + (extra ? ' · ' + extra : '') + (it.reason ? ' · motif : « ' + esc(it.reason) + ' »' : '') + (it.decidedBy ? ' · décidé par ' + esc(it.decidedBy) : '') + (it.tickChangedAfterDecision ? ' · <span class="rvi-warn-txt">coche modifiée après vérification</span>' : '') + '</div></div></div>';
  }
  function _group(title, list, cls, extraFn) {
    if (!list.length) return '';
    return '<details class="rvi-grp ' + (cls || '') + '"' + (list.length <= 8 ? ' open' : '') + '><summary>' + esc(title) + ' <span class="rvi-ct">' + list.length + '</span></summary><div class="rvi-grp-b">' + list.map(it => _itemRow(it, extraFn ? extraFn(it) : '')).join('') + '</div></details>';
  }
  function _renderDetail(r) {
    const p = r.participants.find(x => x.userId === D.sel);
    if (!p) return '';
    const cls = STATUS_CLS[p.status] || 'na';
    // Éléments exclus de CE technicien : attribués à son userId, ou interventions
    // exclues avant attribution (annulées, corbeille, sans date) où il figure.
    const idn = MX.Rvi.buildIdentity(_users2(), S.ben);
    const mine = r.excluded.filter(x => x.userId === p.userId
      || (!x.userId && x.source === 'interventions' && (x.assignees || []).some(n => { const k = idn.resolveName(n); return k.status === 'ok' && k.userId === p.userId; })));
    const ci = p.checklist.items, ii = p.interventions.items;
    let h = '<aside class="rvi-card rvi-detail" id="rvi-detail" aria-label="Détail RVI de ' + esc(p.name) + '"><div class="rvi-card-hd"><i class="fas fa-id-badge"></i> Détail RVI — ' + esc(p.name) + '<button type="button" class="rvi-btn rvi-btn--icon rvi-close" aria-label="Fermer le détail" onclick="MX.Pages.Rvi.selTech(\'' + esc(p.userId) + '\')"><i class="fas fa-xmark"></i></button></div>';
    h += '<div class="rvi-det-top">' + _ring(p.rate, cls === 'ok' ? 'ok' : cls === 'ko' ? 'ko' : 'na') + '<div class="rvi-det-kv">'
      + '<span class="rvi-st is-' + cls + '">' + esc(p.statusLabel) + '</span>'
      + '<div><i class="fas fa-bullseye"></i> Objectif : ' + esc(String(p.target).replace('.', ',')) + ' % · écart ' + esc(_gapTxt(_gap(p))) + '</div>'
      + '<div><i class="fas fa-clipboard-check"></i> Checklist : ' + (p.checklist.enabled ? p.checklist.success + ' / ' + p.checklist.eligible + (p.checklist.eligible ? ' (' + esc(_pct(p.checklist.rate)) + ')' : '') + ' · ' + p.checklist.verified + ' vérifiée(s), ' + p.checklist.unverified + ' non vérifiée(s)' : 'désactivée') + '</div>'
      + '<div><i class="fas fa-wrench"></i> Interventions : ' + (p.interventions.enabled ? p.interventions.success + ' / ' + p.interventions.eligible + (p.interventions.eligible ? ' (' + esc(_pct(p.interventions.rate)) + ')' : '') : 'désactivée') + '</div>'
      + '<div><i class="far fa-calendar"></i> Période : ' + esc(_lbl(S.month)) + (p.fromDate ? ', dès le ' + esc(_date(p.fromDate)) : '') + (p.toDate ? ', jusqu\'au ' + esc(_date(p.toDate)) : '') + '</div>'
      + '<div class="rvi-meta">Calcul : ' + p.success + ' réussis / ' + p.eligible + ' éligibles' + (p.eligible ? ' = ' + esc(_pct(p.rate, p.target)) : ' → données insuffisantes (pas 0 %)') + '</div></div></div>';
    h += '<div class="rvi-dtabs" role="tablist"><button type="button" role="tab" class="rvi-dtab' + (D.dtab === 'missions' ? ' is-active' : '') + '" onclick="MX.Pages.Rvi.setDtab(\'missions\')">Missions (Checklist)</button><button type="button" role="tab" class="rvi-dtab' + (D.dtab === 'interventions' ? ' is-active' : '') + '" onclick="MX.Pages.Rvi.setDtab(\'interventions\')">Interventions</button></div>';
    if (D.dtab === 'missions') {
      if (!p.checklist.enabled) h += '<div class="rvi-empty rvi-empty--sm">Source Checklist désactivée ce mois.</div>';
      else {
        h += _group('Confirmées réalisées par le responsable', ci.filter(x => x.state === 'confirmee-realisee'), 'is-ok')
          + _group('Cochées, non vérifiées (comptées réussies)', ci.filter(x => x.state === 'cochee-non-verifiee'), 'is-ok')
          + _group('Déclarées non réalisées par le responsable', ci.filter(x => x.state === 'declaree-non-realisee'), 'is-ko')
          + _group('Non cochées, non vérifiées (non réussies)', ci.filter(x => x.state === 'non-cochee-non-verifiee'), 'is-ko')
          + _group('Neutralisées (non comptées)', mine.filter(x => x.source === 'checklist' && x.excluded === 'neutralisee'), 'is-na')
          + _group('Exclues avec motif (non comptées)', mine.filter(x => x.source === 'checklist' && x.excluded !== 'neutralisee'), 'is-na', it => esc(EXCL_LBL[it.excluded] || it.excluded));
        if (!ci.length && !mine.some(x => x.source === 'checklist')) h += '<div class="rvi-empty rvi-empty--sm">Aucune mission ce mois.</div>';
      }
    } else {
      if (!p.interventions.enabled) h += '<div class="rvi-empty rvi-empty--sm">Source Interventions désactivée ce mois.</div>';
      else {
        // Intervention partagée : le résultat individuel peut différer de la validation globale (équipe).
        const ivInfo = it => [it.multi ? 'plusieurs techniciens · validation globale : ' + (it.teamSuccess ? 'réussie' : 'non réussie') : '',
          it.basis ? 'rattachée par ' + (it.basis === 'echeance' ? 'l\'échéance' : 'la date de validation') : '',
          it.decisionScope ? 'décision ' + (it.decisionScope === 'technicien' ? 'propre à ce technicien' : 'globale') : ''].filter(Boolean).join(' · ');
        h += _group('Terminées (réussies)', ii.filter(x => x.success), 'is-ok', ivInfo)
          + _group('Non conformes (décision du responsable)', ii.filter(x => !x.success && x.decision === 'non_conforme'), 'is-ko', ivInfo)
          + _group('Non terminées à l\'échéance (non réussies)', ii.filter(x => !x.success && x.decision !== 'non_conforme'), 'is-ko', it => 'statut « ' + esc(it.status) + ' »')
          + _group('Annulées, neutralisées ou exclues (non comptées)', mine.filter(x => x.source === 'interventions'), 'is-na', it => esc(EXCL_LBL[it.excluded] || it.excluded));
        if (!ii.length && !mine.some(x => x.source === 'interventions')) h += '<div class="rvi-empty rvi-empty--sm">Aucune intervention rattachée à ce mois.</div>';
      }
    }
    return h + '</aside>';
  }
  // Éléments examinés mais rattachés à personne : à corriger à la source.
  function _renderToReview(r) {
    const ex = r.excluded.filter(x => !x.userId);
    const unas = ex.filter(x => x.source === 'checklist' && x.excluded === 'non-attribuee');
    const idm = r.excluded.filter(x => x.excluded === 'identite-inconnue' || x.excluded === 'identite-ambigue');
    const nodate = ex.filter(x => x.source === 'interventions' && x.excluded === 'mois-indeterminable');
    const unasI = ex.filter(x => x.source === 'interventions' && x.excluded === 'non-attribuee');
    const outS = r.excluded.filter(x => x.excluded === 'hors-dispositif');
    const n = unas.length + idm.length + nodate.length + unasI.length;
    let h = '<section class="rvi-card" aria-label="Éléments à examiner" id="rvi-review"><div class="rvi-card-hd"><i class="fas fa-magnifying-glass"></i> Éléments non comptés à examiner <span class="rvi-ct">' + n + '</span></div>';
    h += '<div class="rvi-help"><i class="fas fa-circle-info"></i>Ces éléments ne sont attribués à aucun bénéficiaire et n\'entrent dans aucun taux. Ils se corrigent à la source (affectation, nom de technicien, échéance).</div>';
    h += _group('Missions de postes non attribués', unas, 'is-na')
      + _group('Identités inconnues ou ambiguës à rattacher', idm, 'is-warn', it => esc((EXCL_LBL[it.excluded] || '') + ' : « ' + (it.ownerName || it.assigneeName || '') + ' »' + (it.candidates ? ' (' + it.candidates.length + ' utilisateurs)' : '')))
      + _group('Interventions sans date permettant un rattachement mensuel', nodate, 'is-warn', it => 'statut « ' + esc(it.status) + ' »')
      + _group('Interventions sans technicien', unasI, 'is-na')
      + (outS.length ? '<div class="rvi-meta">' + outS.length + ' élément(s) de personnes hors dispositif ce mois, non comptés.</div>' : '');
    if (!n) h += '<div class="rvi-empty rvi-empty--sm">Aucun élément à examiner.</div>';
    return h + '</section>';
  }
  function _renderRules() {
    return '<section class="rvi-card rvi-rules" id="rvi-rules"><div class="rvi-card-hd"><i class="fas fa-scale-balanced"></i> Règles de calcul (algorithme ' + esc(MX.Rvi.ALGO_VERSION) + ')</div><ul>'
      + '<li>Taux = éléments réussis ÷ éléments éligibles × 100, sur les seules sources activées. Deux sources : <b>total</b> des réussites ÷ <b>total</b> des éligibles (jamais la moyenne de deux pourcentages).</li>'
      + '<li>Aucune source : « Configuration incomplète ». Aucun élément éligible : « Données insuffisantes » (jamais 0 %). Objectif comparé sans arrondi.</li>'
      + '<li>Seuls les bénéficiaires du mois (identifiés par leur userId) sont calculés, dans leur période de participation. Les missions de postes non attribués ne comptent pour personne.</li>'
      + '<li>Mission : la décision du responsable (confirmée, non réalisée, neutralisée) prime sur la coche ; sans décision, la coche compte mais reste « non vérifiée ». Missions du jour et à venir : pas encore dues.</li>'
      + '<li>Intervention : terminée = réussie (sauf « non conforme ») ; annulée ou à la corbeille : exclue.</li>'
      + '<li><b>Mois de rattachement d\'une intervention</b> (règle validée) : celui de son échéance ; sans échéance, celui de sa <b>validation effective</b> (clôture, heure de Paris) — jamais sa date de création (créée en novembre, validée en décembre → décembre). Ouverte sans échéance, ou terminée sans date de validation : rattachée à aucun mois, listée dans « Éléments non comptés à examiner ».</li>'
      + '<li><b>Intervention partagée</b> (règle validée) : chaque technicien affecté est évalué selon <b>sa propre validation</b> ; dans le total de l\'équipe, elle compte <b>une seule fois</b>, réussie si sa <b>validation globale</b> est positive (terminée, sans « non conforme » global).</li>'
      + '</ul></section>';
  }

  // ═══ Configuration du mois ═══
  function _cfgOf(m) { return S.cfgs[m] || null; }
  function _prevCfg(m) { let p = _shift(m, -1); for (let i = 0; i < 24; i++, p = _shift(p, -1)) if (S.cfgs[p]) return S.cfgs[p]; return null; }
  function _ensureDraft() {
    const cur = _cfgOf(S.month);
    const key = S.month + '@' + (cur ? cur.version : 0);
    // Proposition NON enregistrée et NON modifiée : toujours recalculée (le
    // registre a pu changer depuis — ex. bénéficiaire ajouté entre-temps).
    if (S.draft && S.draftFor === key && (S.draft.exists || S.draft.dirty)) return;
    if (S.draft && S.draft.dirty && S.draftFor && S.draftFor.split('@')[0] === S.month) { S.draft.stale = true; return; }   // modifié ailleurs : on garde la saisie, signalé
    S.draft = cur ? { target: cur.target, sources: Object.assign({}, cur.sources), participants: (cur.participants || []).map(p => Object.assign({}, p)), version: cur.version, exists: true, dirty: false }
      : Object.assign(MX.Rvi.draftConfig(S.month, S.ben, _prevCfg(S.month)), { version: 0, exists: false, dirty: false });
    S.draftFor = key;
  }
  function _renderConfig() {
    if (!S.loaded.cfg || !S.loaded.ben) return '<div class="rvi-card"><div class="rvi-empty"><i class="fas fa-spinner fa-spin"></i> Chargement…</div></div>';
    _ensureDraft();
    const d = S.draft, cur = _cfgOf(S.month), closed = cur && cur.status === 'closed';
    const ro = closed;
    let h = '<div class="rvi-grid2"><section class="rvi-card" aria-label="Configuration RVI du mois">';
    h += '<div class="rvi-card-hd"><i class="fas fa-gear"></i> Configuration RVI du mois</div>';
    h += '<div class="rvi-month"><label class="rvi-lbl" for="rvi-month">Mois / Année</label><div class="rvi-month-row">'
      + '<button type="button" class="rvi-btn rvi-btn--icon" aria-label="Mois précédent" onclick="MX.Pages.Rvi.shiftMonth(-1)"><i class="fas fa-chevron-left"></i></button>'
      + '<input type="month" id="rvi-month" class="fi" value="' + esc(S.month) + '" onchange="MX.Pages.Rvi.setMonth(this.value)">'
      + '<button type="button" class="rvi-btn rvi-btn--icon" aria-label="Mois suivant" onclick="MX.Pages.Rvi.shiftMonth(1)"><i class="fas fa-chevron-right"></i></button></div></div>';
    if (closed) h += '<div class="rvi-alert"><i class="fas fa-lock"></i><div>Mois clôturé : configuration en lecture seule.</div></div>';
    else if (!d.exists) h += '<div class="rvi-alert is-info" id="rvi-draft-info"><i class="fas fa-circle-info"></i><div>Aucune configuration enregistrée pour ' + esc(_lbl(S.month)) + '. '
      + (d.prefilledFrom ? 'Proposition préremplie à partir de ' + esc(_lbl(d.prefilledFrom)) + ' et du registre des bénéficiaires' : 'Proposition préremplie à partir du registre des bénéficiaires') + ' — vérifiez puis enregistrez.</div></div>';
    if (d.stale) h += '<div class="rvi-alert is-warn"><i class="fas fa-triangle-exclamation"></i><div>Cette configuration a été modifiée par un autre responsable pendant votre saisie. <button type="button" class="rvi-btn rvi-btn--sm" onclick="MX.Pages.Rvi.discard()">Recharger</button></div></div>';
    h += '<label class="rvi-lbl" for="rvi-target">Objectif RVI (%)</label><div class="rvi-target"><i class="fas fa-bullseye"></i><input id="rvi-target" class="fi" type="number" min="0" max="100" step="0.1" inputmode="decimal" value="' + (d.target === null || d.target === undefined ? '' : esc(d.target)) + '"' + (ro ? ' disabled' : '') + ' oninput="MX.Pages.Rvi._set(\'target\',this.value)" placeholder="ex. 70"><span>%</span></div>';
    h += '<div class="rvi-lbl">Sources prises en compte</div><div class="rvi-sources">'
      + _src('checklist', 'Checklist', 'missions planifiées, vérifiées par le responsable', d, ro)
      + _src('interventions', 'Interventions', 'terminées / réussies', d, ro) + '</div>';
    if (!d.sources.checklist && !d.sources.interventions) h += '<div class="rvi-alert is-warn" id="rvi-incomplete"><i class="fas fa-triangle-exclamation"></i><div>Aucune source activée : le résultat du mois sera « Configuration incomplète ».</div></div>';
    h += '<div class="rvi-cfg-foot">' + (cur ? '<span class="rvi-meta"><i class="far fa-circle-check"></i> Enregistrée le ' + esc(_ts(cur.updatedAt)) + ' par ' + esc(cur.updatedBy || '—') + ' · version ' + esc(cur.version) + '</span>' : '<span class="rvi-meta">Non enregistrée</span>')
      + (ro ? '' : '<span class="rvi-cfg-acts">' + (d.dirty ? '<button type="button" class="rvi-btn" onclick="MX.Pages.Rvi.discard()">Annuler</button>' : '')
        + '<button type="button" class="rvi-btn rvi-btn--primary" id="rvi-save"' + (S.saving ? ' disabled' : '') + ' onclick="MX.Pages.Rvi.save()">' + (S.saving ? '<i class="fas fa-spinner fa-spin"></i> Enregistrement…' : '<i class="fas fa-floppy-disk"></i> Enregistrer') + '</button></span>') + '</div>';
    h += '</section>';
    // Participants du mois
    h += '<section class="rvi-card" aria-label="Bénéficiaires du mois"><div class="rvi-card-hd"><i class="fas fa-user-group"></i> Bénéficiaires de ' + esc(_lbl(S.month)) + ' <span class="rvi-ct">' + d.participants.length + '</span></div>';
    if (!d.participants.length) h += '<div class="rvi-empty rvi-empty--sm">Aucun bénéficiaire pour ce mois.</div>';
    h += '<div class="rvi-plist">';
    d.participants.forEach((p, i) => {
      const u = _user(p.userId);
      const nameNow = u ? u.name : p.name;
      h += '<div class="rvi-prow" data-user="' + esc(p.userId) + '">' + _av(nameNow, p.userId)
        + '<div class="rvi-pid"><div class="rvi-pname">' + esc(nameNow) + (u && u.name !== p.name && p.name ? ' <span class="rvi-tag" title="Nom enregistré dans la configuration">ex « ' + esc(p.name) + ' »</span>' : '') + '</div>'
        + '<div class="rvi-psub">' + esc(_roleLbl(u && u.role)) + (u ? '' : ' · <span class="rvi-warn-txt">utilisateur introuvable</span>') + '</div></div>'
        + (ro ? '<span></span>' : '<button type="button" class="rvi-btn rvi-btn--icon" title="Retirer de ' + esc(_lbl(S.month)) + '" aria-label="Retirer ' + esc(nameNow) + ' de ce mois" onclick="MX.Pages.Rvi._premove(' + i + ')"><i class="fas fa-xmark"></i></button>')
        + '<div class="rvi-pdates"><label class="rvi-pdate"><span>Début</span><input type="date" class="fi fi-sm" min="' + S.month + '-01" max="' + _lastDay(S.month) + '" value="' + esc(p.fromDate || '') + '"' + (ro ? ' disabled' : '') + ' onchange="MX.Pages.Rvi._pdate(' + i + ',\'fromDate\',this.value)" aria-label="Date de début de ' + esc(nameNow) + '"></label>'
        + '<label class="rvi-pdate"><span>Fin</span><input type="date" class="fi fi-sm" min="' + S.month + '-01" max="' + _lastDay(S.month) + '" value="' + esc(p.toDate || '') + '"' + (ro ? ' disabled' : '') + ' onchange="MX.Pages.Rvi._pdate(' + i + ',\'toDate\',this.value)" aria-label="Date de fin de ' + esc(nameNow) + '"></label></div>'
        + '</div>';
    });
    h += '</div>';
    if (!ro) {
      const inList = new Set(d.participants.map(p => p.userId));
      const cands = S.ben.filter(b => !inList.has(b.userId)).sort((a, b) => a.displayName.localeCompare(b.displayName, 'fr'));
      h += '<div class="rvi-padd">' + (cands.length
        ? '<select id="rvi-padd-sel" class="fi" aria-label="Ajouter un bénéficiaire à ce mois"><option value="">Ajouter une personne du registre…</option>' + cands.map(b => '<option value="' + esc(b.userId) + '">' + esc(b.displayName) + (MX.Rvi.registryActive(b, S.month) ? '' : ' (hors période au registre)') + '</option>').join('') + '</select>'
          + '<button type="button" class="rvi-btn" onclick="MX.Pages.Rvi._padd()"><i class="fas fa-plus"></i> Ajouter</button>'
        : '<span class="rvi-meta">Toutes les personnes du registre sont déjà dans ce mois.</span>')
        + '</div><div class="rvi-help"><i class="fas fa-circle-info"></i> Seules les personnes inscrites au <a href="#" onclick="MX.Pages.Rvi.setTab(\'ben\');return false">registre des bénéficiaires</a> peuvent être ajoutées. Les dates sont facultatives : sans date, la participation couvre tout le mois.</div>';
    }
    h += '</section></div>';
    // Historique des configurations
    const months = Object.keys(S.cfgs).sort().reverse();
    h += '<section class="rvi-card"><div class="rvi-card-hd"><i class="fas fa-calendar-days"></i> Configurations enregistrées <span class="rvi-ct">' + months.length + '</span></div>';
    h += months.length ? '<div class="rvi-hist">' + months.map(m => { const c = S.cfgs[m]; return '<button type="button" class="rvi-hist-card' + (m === S.month ? ' is-sel' : '') + '" onclick="MX.Pages.Rvi.setMonth(\'' + esc(m) + '\')"><span class="rvi-hist-m">' + esc(_lblC(m)) + '</span><span class="rvi-hist-t">' + esc(c.target) + ' %</span><span class="rvi-hist-s">' + (c.sources && c.sources.checklist ? 'Checklist' : '') + (c.sources && c.sources.checklist && c.sources.interventions ? ' + ' : '') + (c.sources && c.sources.interventions ? 'Interventions' : '') + (c.sources && !c.sources.checklist && !c.sources.interventions ? 'Aucune source' : '') + '</span><span class="rvi-hist-p">' + ((c.participants || []).length) + ' bénéficiaire(s)' + (c.status === 'closed' ? ' · clôturé' : '') + '</span></button>'; }).join('') + '</div>' : '<div class="rvi-empty rvi-empty--sm">Aucune configuration enregistrée.</div>';
    h += '</section>';
    return h;
  }
  function _src(k, l, sub, d, ro) {
    return '<label class="rvi-src"><input type="checkbox" data-src="' + k + '"' + (d.sources[k] ? ' checked' : '') + (ro ? ' disabled' : '') + ' onchange="MX.Pages.Rvi._src(\'' + k + '\',this.checked)"><span class="rvi-src-box"><i class="fas fa-check"></i></span><span><b>' + l + '</b> <span class="rvi-meta">(' + sub + ')</span></span></label>';
  }
  function _set(f, v) { if (!S.draft) return; S.draft[f] = v === '' ? null : Number(v); S.draft.dirty = true; }
  function _srcSet(k, on) { S.draft.sources[k] = !!on; S.draft.dirty = true; render(); }
  function _pdate(i, f, v) { const p = S.draft.participants[i]; if (!p) return; if (v) p[f] = v; else delete p[f]; S.draft.dirty = true; }
  function _premove(i) { S.draft.participants.splice(i, 1); S.draft.dirty = true; render(); }
  function _padd() {
    const sel = document.getElementById('rvi-padd-sel'); const id = sel && sel.value; if (!id) return;
    const b = S.ben.find(x => x.userId === id); if (!b) return;
    const u = _user(id);
    S.draft.participants.push({ userId: id, name: u ? u.name : b.displayName });
    S.draft.participants.sort((a, c) => a.name.localeCompare(c.name, 'fr'));
    S.draft.dirty = true; render();
  }
  async function save() {
    if (!_can()) return MX.toast('Action réservée aux responsables', true);
    if (S.saving || !S.draft) return;
    const d = S.draft;
    const cfg = { target: d.target, sources: d.sources, participants: d.participants.map(p => { const u = _user(p.userId); const o = { userId: p.userId, name: u ? u.name : p.name }; if (p.fromDate) o.fromDate = p.fromDate; if (p.toDate) o.toDate = p.toDate; return o; }), prefilledFrom: d.exists ? null : d.prefilledFrom };
    try { MX.Rvi.normalizeConfig(Object.assign({ month: S.month }, cfg)); } catch (e) { MX.toast(e.message, true); return; }
    S.saving = true; render();
    const month = S.month;
    try {
      const r = await MX.DB.saveRviConfig(month, cfg, d.version, _actor());
      S.draft = null; S.draftFor = null;
      MX.toast(r.unchanged ? 'Aucune modification à enregistrer' : 'Configuration de ' + _lbl(month) + ' enregistrée');
    } catch (e) { MX.toast('Configuration NON enregistrée : ' + _errMsg(e), true); }
    S.saving = false; render();
  }
  function discard() { S.draft = null; S.draftFor = null; render(); }
  function setMonth(m) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m || '') || m === S.month) return;
    const go = () => { S.month = m; S.draft = null; S.draftFor = null; D.sel = null; render(); };
    if (S.draft && S.draft.dirty) MX.showModal('Quitter sans enregistrer ?', 'Les modifications de ' + _lbl(S.month) + ' ne sont pas enregistrées.', [{ label: 'Quitter sans enregistrer', cls: 'confirm', fn: go }, { label: 'Rester', cls: 'cancel', fn: () => render() }]);
    else go();
  }
  function shiftMonth(d) { setMonth(_shift(S.month || _curMonth(), d)); }

  // ═══ Bénéficiaires (registre) ═══
  function _benState(b) {
    const ps = b.periods || []; const last = ps[ps.length - 1] || {}; const cm = _curMonth();
    if (!last.to) return last.from > cm ? { k: 'future', l: 'Commence en ' + _lblC(last.from) + (last.fromDate ? ' (le ' + _date(last.fromDate) + ')' : '') } : { k: 'on', l: 'Participe depuis ' + (last.fromDate ? 'le ' + _date(last.fromDate) : _lblC(last.from)) };
    return last.to >= cm ? { k: 'ending', l: 'Participe jusqu\'à ' + (last.toDate ? 'le ' + _date(last.toDate) : 'fin ' + _lblC(last.to)) } : { k: 'off', l: 'Retiré depuis ' + (last.toDate ? 'le ' + _date(last.toDate) : 'fin ' + _lblC(last.to)) };
  }
  function _renderBen() {
    if (!S.loaded.ben) return '<div class="rvi-card"><div class="rvi-empty"><i class="fas fa-spinner fa-spin"></i> Chargement…</div></div>';
    const reg = S.ben.slice().sort((a, b) => a.displayName.localeCompare(b.displayName, 'fr'));
    const fresh = MX.Rvi.detectNewUsers(_users(), S.ben);
    let h = '';
    const newTech = fresh.filter(u => u.role === 'technicien');
    if (newTech.length) h += '<div class="rvi-alert is-info" id="rvi-new-users"><i class="fas fa-user-plus"></i><div><b>' + newTech.length + ' technicien(s) Maintix hors du dispositif :</b> ' + newTech.map(u => esc(u.name)).join(', ') + '. Ils ne sont <b>jamais ajoutés automatiquement</b> : utilisez « Ajouter » ci-dessous si nécessaire.</div></div>';
    h += '<section class="rvi-card"><div class="rvi-card-hd"><i class="fas fa-user-check"></i> Registre des bénéficiaires <span class="rvi-ct">' + reg.length + '</span></div>';
    h += '<div class="rvi-help"><i class="fas fa-circle-info"></i> Le dispositif RVI est indépendant des rôles Maintix. Une personne retirée garde tout son historique ; un changement de nom ne crée jamais un nouveau bénéficiaire.</div>';
    if (!reg.length) h += '<div class="rvi-empty rvi-empty--sm">Aucun bénéficiaire inscrit.</div>';
    h += '<div class="rvi-blist">';
    reg.forEach(b => {
      const u = _user(b.userId), st = _benState(b), id = esc(b.userId);
      const renamed = u && u.name !== b.displayName;
      h += '<div class="rvi-brow" data-user="' + id + '">' + _av(b.displayName, b.userId)
        + '<div class="rvi-pid"><div class="rvi-pname">' + esc(b.displayName) + '</div><div class="rvi-psub">' + esc(u ? _roleLbl(u.role) : 'Utilisateur introuvable dans Maintix')
        + ((b.knownNames || []).filter(n => n !== b.displayName).length ? ' · anciens noms : ' + esc(b.knownNames.filter(n => n !== b.displayName).join(', ')) : '') + '</div>'
        + (renamed ? '<div class="rvi-psub rvi-warn-txt"><i class="fas fa-pen"></i> Nom actuel dans Maintix : « ' + esc(u.name) + ' » <button type="button" class="rvi-btn rvi-btn--sm" onclick="MX.Pages.Rvi._rename(\'' + id + '\')">Mettre à jour</button></div>' : '') + '</div>'
        + '<span class="rvi-pill is-' + st.k + '">' + esc(st.l) + '</span>'
        + '<span class="rvi-bacts">' + (st.k === 'off' ? '<button type="button" class="rvi-btn rvi-btn--sm" onclick="MX.Pages.Rvi._readd(\'' + id + '\')"><i class="fas fa-rotate-left"></i> Réinscrire</button>' : '<button type="button" class="rvi-btn rvi-btn--sm rvi-btn--danger" onclick="MX.Pages.Rvi._close(\'' + id + '\')"><i class="fas fa-user-minus"></i> Retirer</button>')
        + '<button type="button" class="rvi-btn rvi-btn--sm" aria-expanded="' + !!S.histOpen[b.userId] + '" onclick="MX.Pages.Rvi._hist(\'' + id + '\')"><i class="fas fa-clock-rotate-left"></i> Historique</button></span>';
      if (S.histOpen[b.userId]) h += '<div class="rvi-bhist">' + MX.Rvi.participationHistory(b).map(p => '<div class="rvi-bhist-row' + (p.open ? ' is-open' : '') + '"><i class="fas ' + (p.open ? 'fa-circle-play' : 'fa-circle-stop') + '"></i> ' + esc(p.fromDate ? _date(p.fromDate) : _lblC(p.from)) + ' → ' + esc(p.open ? 'en cours' : (p.toDate ? _date(p.toDate) : 'fin ' + _lblC(p.to))) + (p.addedBy ? ' · ajouté par ' + esc(p.addedBy) : '') + (p.open ? '' : ' · retiré par ' + esc(p.closedBy || '—') + (p.reason ? ' — « ' + esc(p.reason) + ' »' : '')) + '</div>').join('') + '</div>';
      h += '</div>';
    });
    h += '</div></section>';
    h += '<section class="rvi-card"><div class="rvi-card-hd"><i class="fas fa-users"></i> Utilisateurs Maintix hors du dispositif <span class="rvi-ct">' + fresh.length + '</span></div>';
    h += '<div class="rvi-help"><i class="fas fa-circle-info"></i> Responsables et administrateurs ne sont pas bénéficiaires par défaut ; ils peuvent être ajoutés manuellement.</div>';
    h += fresh.length ? '<div class="rvi-blist">' + fresh.map(u => '<div class="rvi-brow" data-user="' + esc(u.userId) + '">' + _av(u.name, u.userId) + '<div class="rvi-pid"><div class="rvi-pname">' + esc(u.name) + '</div><div class="rvi-psub">' + esc(_roleLbl(u.role)) + '</div></div><span class="rvi-bacts"><button type="button" class="rvi-btn rvi-btn--sm rvi-btn--primary" onclick="MX.Pages.Rvi._add(\'' + esc(u.userId) + '\')"><i class="fas fa-plus"></i> Ajouter</button></span></div>').join('') + '</div>' : '<div class="rvi-empty rvi-empty--sm">Tous les utilisateurs sont inscrits au registre.</div>';
    h += '</section>';
    return h;
  }
  function _hist(id) { S.histOpen[id] = !S.histOpen[id]; render(); }
  // Fenêtre « mois + date facultative » (ajout, réinscription, retrait).
  function _periodModal(title, sub, withReason, defMonth, onOk) {
    MX.showModal({
      title, sub, noAutoClose: true,
      body: '<div class="rvi-form" id="rvi-pform"><label class="rvi-lbl" for="rvi-pf-m">Mois</label><input id="rvi-pf-m" type="month" class="fi" value="' + esc(defMonth) + '">'
        + '<label class="rvi-lbl" for="rvi-pf-d">Date précise <span class="rvi-meta">(facultative, dans ce mois)</span></label><input id="rvi-pf-d" type="date" class="fi">'
        + (withReason ? '<label class="rvi-lbl" for="rvi-pf-r">Motif <span class="rvi-meta">(obligatoire)</span></label><textarea id="rvi-pf-r" class="fi" rows="3" maxlength="300" placeholder="ex. départ de l\'entreprise, changement de poste…"></textarea>' : '')
        + '<div class="rvi-alert is-err" id="rvi-pf-err" hidden></div></div>',
      actions: [{ label: '<i class="fas fa-check"></i> Valider', cls: 'confirm', id: 'rvi-pf-ok', fn: async () => {
        const m = (document.getElementById('rvi-pf-m') || {}).value || '';
        const d = (document.getElementById('rvi-pf-d') || {}).value || '';
        const r = withReason ? ((document.getElementById('rvi-pf-r') || {}).value || '').trim() : '';
        const box = document.getElementById('rvi-pf-err');
        const err = !/^\d{4}-\d{2}$/.test(m) ? 'Choisissez un mois.' : (d && d.slice(0, 7) !== m) ? 'La date doit appartenir au mois choisi.' : (withReason && !r) ? 'Le motif est obligatoire.' : '';
        if (err) { if (box) { box.textContent = err; box.hidden = false; } return; }
        const btn = document.getElementById('rvi-pf-ok'); if (btn) btn.disabled = true;
        try { await onOk(m, d || null, r); MX.closeModal(); }
        catch (e) { if (box) { box.textContent = _errMsg(e); box.hidden = false; } if (btn) btn.disabled = false; }
      } }, { label: 'Annuler', cls: 'cancel', fn: () => MX.closeModal() }],
    });
  }
  function _add(userId) {
    const u = _user(userId); if (!u) return;
    _periodModal('Ajouter « ' + u.name + ' » au dispositif RVI', 'Rôle Maintix : ' + _roleLbl(u.role) + '. La participation commence au mois choisi ; ses résultats ne seront calculés qu\'à partir de là.', false, S.month || _curMonth(),
      (m, d) => MX.DB.saveRviBeneficiary(userId, { type: 'create', name: u.name, from: m, fromDate: d }, _actor()).then(() => MX.toast(u.name + ' ajouté au dispositif à partir de ' + _lbl(m))));
  }
  function _readd(userId) {
    const b = S.ben.find(x => x.userId === userId); if (!b) return;
    _periodModal('Réinscrire « ' + b.displayName + ' »', 'Une nouvelle période de participation est ajoutée ; l\'historique est conservé.', false, S.month || _curMonth(),
      (m, d) => MX.DB.saveRviBeneficiary(userId, { type: 'addPeriod', from: m, fromDate: d }, _actor()).then(() => MX.toast(b.displayName + ' réinscrit à partir de ' + _lbl(m))));
  }
  function _close(userId) {
    const b = S.ben.find(x => x.userId === userId); if (!b) return;
    _periodModal('Retirer « ' + b.displayName + ' » du dispositif', 'La période en cours est close au mois choisi. Rien n\'est supprimé : ses résultats et son historique sont conservés.', true, S.month || _curMonth(),
      (m, d, r) => MX.DB.saveRviBeneficiary(userId, { type: 'closePeriod', to: m, toDate: d, reason: r }, _actor()).then(() => MX.toast(b.displayName + ' retiré à partir de fin ' + _lbl(m))));
  }
  async function _rename(userId) {
    const u = _user(userId); if (!u) return;
    try { await MX.DB.saveRviBeneficiary(userId, { type: 'rename', name: u.name }, _actor()); MX.toast('Nom mis à jour : « ' + u.name + ' » (ancien nom conservé)'); }
    catch (e) { MX.toast('Non enregistré : ' + _errMsg(e), true); }
  }

  // ═══ Journal ═══
  function _renderAudit() {
    if (!S.loaded.aud) return '<div class="rvi-card"><div class="rvi-empty"><i class="fas fa-spinner fa-spin"></i> Chargement…</div></div>';
    let h = '<section class="rvi-card"><div class="rvi-card-hd"><i class="fas fa-clock-rotate-left"></i> Journal des modifications <span class="rvi-ct">' + S.audit.length + '</span></div>';
    h += '<div class="rvi-help"><i class="fas fa-lock"></i> Chaque modification est enregistrée avec son auteur et sa date ; le journal ne peut être ni modifié ni supprimé.</div>';
    h += S.audit.length ? '<div class="rvi-audit">' + S.audit.map(a => '<div class="rvi-aud-row"><div class="rvi-aud-hd"><span class="rvi-aud-when">' + esc(_ts(a.at)) + '</span><span class="rvi-aud-who">' + esc(a.by || '—') + '</span></div><div class="rvi-aud-sum">' + esc(a.summary || '') + '</div>' + ((a.changes || []).length ? '<ul class="rvi-aud-ch">' + a.changes.map(c => '<li>' + esc(c) + '</li>').join('') + '</ul>' : '') + '</div>').join('') + '</div>' : '<div class="rvi-empty rvi-empty--sm">Aucune modification enregistrée.</div>';
    return h + '</section>';
  }

  function setTab(t) { S.tab = ['dash', 'config', 'ben', 'audit'].indexOf(t) !== -1 ? t : 'config'; render(); }
  function _retry() { S.err = ''; _stop(); render(); }

  window.MX = window.MX || {};
  window.MX.Pages = window.MX.Pages || {};
  window.MX.Pages.Rvi = {
    render, setTab, setMonth, shiftMonth, save, discard, refreshDash, selTech, setDtab, toggleRules,
    _set, _src: _srcSet, _pdate, _premove, _padd, _hist, _add, _readd, _close, _rename, _retry,
    _state: () => ({ tab: S.tab, month: S.month, listening: S.unsub.length, ben: S.ben.length, cfgs: Object.keys(S.cfgs), dirty: !!(S.draft && S.draft.dirty), dash: Object.keys(D.months).map(m => m + ':' + D.months[m].status), sel: D.sel }),
    _stop,
  };
})();
