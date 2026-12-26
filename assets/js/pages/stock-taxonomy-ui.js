(function () {
  // ══════════════════════════════════════════════════════════════════════
  // STOCK — FAMILLES ET ZONES V1 : écrans des responsables (fenêtres).
  //   • open()        : gestion des familles et des zones (création,
  //                     renommage, couleur / icône, ordre, archivage) ;
  //   • bulkMove(ids) : déplacement groupé (famille et / ou zone) ;
  //   • migrate()     : assistant de migration — analyse, choix, APERÇU
  //                     obligatoire, puis application par lots reprenables.
  // Logique pure : assets/js/utils/stock-taxonomy.js. Écritures : db.js
  // (aucune quantité, aucun historique n'est jamais modifié). Les mêmes
  // droits sont réappliqués par firestore.rules (responsable / admin).
  // ══════════════════════════════════════════════════════════════════════
  var _kind = 'family';     // onglet de la fenêtre de gestion
  var _edit = null;         // { kind, id|null, color, icon }
  var _move = null;         // { ids, familyId, zoneId, onDone }
  var _mig = null;          // { analysis, choices, plan, busy, result }

  function T() { return MX.StockTaxonomy; }
  function esc(s) { return MX.esc(s); }
  function arg(s) { return MX.jsArg(s); }
  function isResp() { return !!(MX.Auth && MX.Auth.canSeeAll && MX.Auth.canSeeAll()); }
  function fams() { return MX.state.stockFamilies || []; }
  function zones() { return MX.state.stockZones || []; }
  function prods() { return MX.state.products || []; }
  function list(kind) { return kind === 'zone' ? zones() : fams(); }
  function toast(m, err) { if (MX.toast) MX.toast(m, !!err); }
  function denied() { toast('Réservé aux responsables.', true); }
  function refresh() { if (MX.Pages.Orders && MX.state.currentPage === 'orders') MX.Pages.Orders.render(); }
  function errMsg(e) {
    var c = (e && e.code) || '';
    if (c === 'stock/check-in-progress') return (e && e.message) || 'Un inventaire en cours est concerné.';
    if (c === 'permission-denied' || /permission/i.test(String(e && e.message))) return 'Action refusée par le serveur (droits responsable requis).';
    return (e && e.message) || 'Erreur inconnue.';
  }
  // Articles refusés un par un par le serveur (les autres sont traités).
  function rejectedHtml(rej) {
    if (!rej || !rej.length) return '';
    var names = rej.slice(0, 8).map(function (r) { return esc(r.name || r.id); }).join(', ') + (rej.length > 8 ? '…' : '');
    return '<div class="stk2-err" style="display:block">' + rej.length + ' article' + (rej.length > 1 ? 's refusés' : ' refusé') + ' par le serveur (fiche à corriger) : ' + names + '.</div>';
  }
  function dot(color) { return '<span class="stx-dot" style="background:' + esc(color || 'var(--text3)') + '"></span>'; }
  function famBadge(f) {
    if (!f) return '<span class="stx-fam stx-fam--none">' + esc(T().NONE_LABEL) + '</span>';
    // Icône colorée (ou pastille si la famille n'a pas d'icône).
    return '<span class="stx-fam">' + (f.icon ? '<i class="fas fa-' + esc(f.icon) + '" style="color:' + esc(f.color || 'var(--text2)') + '"></i> ' : dot(f.color)) + esc(f.name) + '</span>';
  }

  // ════════════════════════════════════════════════════════════════════
  // 1. GESTION DES FAMILLES ET DES ZONES
  // ════════════════════════════════════════════════════════════════════
  function open(kind) {
    if (!isResp()) return denied();
    if (kind) _kind = kind === 'zone' ? 'zone' : 'family';
    var tx = T(), k = _kind, all = tx.sortRefs(list(k));
    var counts = tx.countBy(prods(), k);
    var body = '<div class="stx-seg" role="tablist">';
    body += '<button class="stx-seg-btn' + (k === 'family' ? ' on' : '') + '" role="tab" aria-selected="' + (k === 'family') + '" onclick="MX.Pages.StockTax.open(\'family\')"><i class="fas fa-tags"></i> Familles <b>' + fams().filter(tx.isActive).length + '</b></button>';
    body += '<button class="stx-seg-btn' + (k === 'zone' ? ' on' : '') + '" role="tab" aria-selected="' + (k === 'zone') + '" onclick="MX.Pages.StockTax.open(\'zone\')"><i class="fas fa-location-dot"></i> Zones <b>' + zones().filter(tx.isActive).length + '</b></button>';
    body += '</div>';
    var pending = prods().filter(function (p) { return !tx.isMigrated(p); }).length;
    if (pending) {
      body += '<div class="stx-banner"><i class="fas fa-wand-magic-sparkles"></i><span><b>' + pending + '</b> article' + (pending > 1 ? 's' : '') + ' sans zone enregistrée.</span>';
      body += '<button class="stk-btn stk-btn-primary" onclick="MX.Pages.StockTax.migrate()">Assistant</button></div>';
    }
    var act = all.filter(tx.isActive), arch = all.filter(function (r) { return !tx.isActive(r); });
    body += '<div class="stk2-pick-list stx-list">';
    if (!act.length) body += '<div class="stk2-muted" style="padding:10px">' + (k === 'zone' ? 'Aucune zone.' : 'Aucune famille.') + ' Créez-en une ou lancez l\'assistant.</div>';
    act.forEach(function (r, i) { body += _refRow(k, r, counts[r.id] || 0, i, act.length); });
    body += '</div>';
    if (arch.length) {
      body += '<details class="stk2-more"><summary>Archivées (' + arch.length + ')</summary><div class="stk2-pick-list stx-list">';
      arch.forEach(function (r) { body += _refRow(k, r, counts[r.id] || 0, -1, 0); });
      body += '</div></details>';
    }
    if (k === 'family') {
      var fmIdx = tx.indexById(fams());
      var none = prods().filter(function (p) { return !tx.familyOf(p, fmIdx); }).length;
      body += '<div class="stk2-muted stx-foot">' + esc(tx.NONE_LABEL) + ' : ' + none + ' article' + (none > 1 ? 's' : '') + ' (famille facultative).</div>';
    }
    var actions = '<button class="modal-btn cancel" onclick="MX.closeModal()">Fermer</button>';
    actions += '<button class="modal-btn confirm" onclick="MX.Pages.StockTax.editRef(' + arg(k) + ',null)"><i class="fas fa-plus"></i> ' + (k === 'zone' ? 'Nouvelle zone' : 'Nouvelle famille') + '</button>';
    MX.showModal({ title: 'Familles et zones', sub: 'Classement des articles du stock', body: body, actions: actions });
  }
  function _refRow(k, r, n, i, len) {
    var tx = T(), active = tx.isActive(r);
    var h = '<div class="stx-row' + (active ? '' : ' stx-row--off') + '" data-ref="' + esc(r.id) + '">';
    h += '<button class="stx-row-main" onclick="MX.Pages.StockTax.editRef(' + arg(k) + ',' + arg(r.id) + ')">';
    h += k === 'family' ? famBadge(r) : '<span class="stx-fam"><i class="fas fa-location-dot"></i> ' + esc(r.name) + (r.system ? ' <span class="stk2-tag">système</span>' : '') + '</span>';
    if (k === 'zone' && r.description) h += '<small>' + esc(r.description) + '</small>';
    h += '</button><span class="stk2-pick-n">' + n + ' art.</span>';
    if (active && len > 1) {
      h += '<button class="stx-ico" aria-label="Monter" onclick="MX.Pages.StockTax.reorder(' + arg(k) + ',' + arg(r.id) + ',-1)"' + (i <= 0 ? ' disabled' : '') + '><i class="fas fa-chevron-up"></i></button>';
      h += '<button class="stx-ico" aria-label="Descendre" onclick="MX.Pages.StockTax.reorder(' + arg(k) + ',' + arg(r.id) + ',1)"' + (i >= len - 1 ? ' disabled' : '') + '><i class="fas fa-chevron-down"></i></button>';
    }
    h += '</div>';
    return h;
  }

  function editRef(kind, id) {
    if (!isResp()) return denied();
    var tx = T(), k = kind === 'zone' ? 'zone' : 'family';
    var r = id ? tx.indexById(list(k))[id] : null;
    if (id && !r) return toast('Fiche introuvable.', true);
    _edit = { kind: k, id: id || null, color: r ? (r.color || '') : tx.COLORS[fams().length % tx.COLORS.length], icon: r ? (r.icon || '') : 'tag' };
    var n = r ? (tx.countBy(prods(), k)[r.id] || 0) : 0;
    var L = 'class="stx-lbl"';
    var b = '<div class="stk2-form"><div class="stk2-form-full"><label ' + L + ' for="stx-name">Nom</label>';
    b += '<input id="stx-name" class="fi" type="text" maxlength="' + tx.NAME_MAX + '" placeholder="' + (k === 'zone' ? 'Ex : Local CTA, Réserve, Armoire A3' : 'Ex : Électricité, Plomberie') + '" value="' + esc(r ? r.name : '') + '"></div>';
    if (k === 'zone') {
      b += '<div class="stk2-form-full"><label ' + L + ' for="stx-desc">Description <span class="stx-opt">(facultatif)</span></label>';
      b += '<input id="stx-desc" class="fi" type="text" maxlength="' + tx.DESC_MAX + '" placeholder="Ex : sous-sol, porte 2" value="' + esc(r && r.description ? r.description : '') + '"></div>';
    } else {
      b += '<div class="stk2-form-full"><span ' + L + '>Couleur</span><div class="stx-swatches" id="stx-colors">' + _colorsHtml() + '</div></div>';
      b += '<div class="stk2-form-full"><span ' + L + '>Icône</span><div class="stx-icons" id="stx-icons">' + _iconsHtml() + '</div></div>';
    }
    b += '</div><div id="stx-err" class="stk2-err" role="alert"></div>';
    if (r) {
      b += '<div class="stk2-muted stx-foot">' + n + ' article' + (n > 1 ? 's' : '') + ' rattaché' + (n > 1 ? 's' : '') + '.';
      if (k === 'zone') b += ' Code QR de la zone : <code>' + esc(tx.zoneQrText(r)) + '</code>';
      b += '</div>';
    }
    var a = '';
    if (r && !r.system) {
      a += tx.isActive(r)
        ? '<button class="modal-btn danger" onclick="MX.Pages.StockTax.archive(' + arg(k) + ',' + arg(r.id) + ',true)">Archiver</button>'
        : '<button class="modal-btn" onclick="MX.Pages.StockTax.archive(' + arg(k) + ',' + arg(r.id) + ',false)">Réactiver</button>';
    }
    a += '<button class="modal-btn cancel" onclick="MX.Pages.StockTax.open(' + arg(k) + ')">Retour</button>';
    a += '<button class="modal-btn confirm" id="stx-save" onclick="MX.Pages.StockTax.saveRef()">' + (r ? 'Enregistrer' : 'Créer') + '</button>';
    MX.showModal({ title: r ? (k === 'zone' ? 'Modifier la zone' : 'Modifier la famille') : (k === 'zone' ? 'Nouvelle zone' : 'Nouvelle famille'), sub: '', body: b, actions: a });
    setTimeout(function () { var e = document.getElementById('stx-name'); if (e && !r) e.focus(); }, 30);
  }
  function _colorsHtml() {
    return T().COLORS.map(function (c) {
      return '<button type="button" class="stx-sw' + (_edit.color === c ? ' on' : '') + '" style="background:' + c + '" aria-label="Couleur ' + c + '" aria-pressed="' + (_edit.color === c) + '" onclick="MX.Pages.StockTax._pick(\'color\',' + arg(c) + ')"></button>';
    }).join('');
  }
  function _iconsHtml() {
    return T().ICONS.map(function (ic) {
      return '<button type="button" class="stx-ic' + (_edit.icon === ic ? ' on' : '') + '" aria-label="Icône ' + ic + '" aria-pressed="' + (_edit.icon === ic) + '" onclick="MX.Pages.StockTax._pick(\'icon\',' + arg(ic) + ')"><i class="fas fa-' + ic + '"></i></button>';
    }).join('');
  }
  function _pick(what, v) {
    if (!_edit) return;
    _edit[what] = v;
    var box = document.getElementById(what === 'color' ? 'stx-colors' : 'stx-icons');
    if (box) box.innerHTML = what === 'color' ? _colorsHtml() : _iconsHtml();
  }
  function _err(m) { var e = document.getElementById('stx-err'); if (e) { e.textContent = m || ''; e.style.display = m ? 'block' : 'none'; } }

  // Résultat d'un renommage incomplet : { updated, failed, rejected, error }.
  function _renameReport(k, name, res) {
    // Le renommage ne transmet que des identifiants : nom de l'article
    // retrouvé dans la liste chargée (lisible par l'utilisateur).
    var byId = T().indexById(prods());
    var rej = (res.rejected || []).map(function (r) { return r.name || !byId[r.id] ? r : Object.assign({}, r, { name: String(byId[r.id].name == null ? '' : byId[r.id].name) }); });
    var up = res.updated || 0, nf = res.failed || 0;
    var what = k === 'zone' ? 'la zone' : 'la famille';
    var b = '<div class="stx-warn" role="alert"><i class="fas fa-triangle-exclamation"></i>Le nouveau nom « ' + esc(name) + ' » est enregistré pour ' + what + ', mais le renommage n\'a pas pu être recopié sur tous ses articles.</div>';
    b += '<div class="stx-foot"><b>' + up + '</b> article' + (up > 1 ? 's' : '') + ' mis à jour · <b>' + nf + '</b> gard' + (nf > 1 ? 'ent' : 'e') + ' l\'ancien libellé.</div>';
    b += rejectedHtml(rej);
    // Arrêt avant la fin (réseau, session…) : une reprise est possible.
    if (res.error && nf > rej.length) b += '<div class="stk2-err" style="display:block">Interrompu : ' + esc(errMsg(res.error)) + ' Enregistrez de nouveau pour reprendre.</div>';
    MX.showModal({ title: 'Renommage incomplet', sub: esc(name), body: b,
      actions: '<button class="modal-btn confirm" onclick="MX.Pages.StockTax.open(' + arg(k) + ')">Fermer</button>' });
  }
  function saveRef() {
    if (!isResp() || !_edit) return denied();
    var tx = T(), k = _edit.kind, all = list(k);
    var nameEl = document.getElementById('stx-name');
    var name = nameEl ? nameEl.value : '';
    var msg = tx.validateName(name, all, _edit.id, k);
    if (msg) return _err(msg);
    var cur = _edit.id ? tx.indexById(all)[_edit.id] : null;
    var data = Object.assign({}, cur || { order: tx.nextOrder(all), active: true }, { name: tx.cleanName(name) });
    if (k === 'zone') { var d = document.getElementById('stx-desc'); data.description = d ? d.value : ''; }
    else { data.color = _edit.color || ''; data.icon = _edit.icon || ''; }
    var btn = document.getElementById('stx-save'); if (btn) btn.disabled = true;
    var p = cur ? MX.DB.updateStockRef(k, cur.id, data, prods())
                : MX.DB.createStockRef(k, tx.newId(k === 'zone' ? 'zone' : 'fam', name, tx.indexById(fams().concat(zones()))), data);
    p.then(function (res) {
      // Audit final I-A : renommage recopié sur les articles INCOMPLET
      // (articles refusés par le serveur, ou arrêt réseau / droits) → jamais
      // « ✓ ». Le nouveau nom et les articles déjà mis à jour sont conservés ;
      // les articles non mis à jour gardent leur ancien libellé et sont cités.
      var rej = (res && res.rejected) || [];
      if (res && (res.error || rej.length)) { refresh(); return _renameReport(k, data.name, res); }
      toast(cur ? 'Modifications enregistrées ✓' : (k === 'zone' ? 'Zone créée ✓' : 'Famille créée ✓'));
      open(k); refresh();
    }).catch(function (e) { if (btn) btn.disabled = false; _err(errMsg(e)); });
  }

  // Archivage : jamais de suppression. Une fiche encore utilisée doit
  // d'abord être vidée (déplacement groupé) — aucun article orphelin.
  function archive(kind, id, off) {
    if (!isResp()) return denied();
    var tx = T(), r = tx.indexById(list(kind))[id];
    if (!r) return;
    if (r.system && off) return toast('La zone « ' + r.name + ' » ne peut pas être archivée.', true);
    var ids = prods().filter(function (p) { return (kind === 'zone' ? p.zoneId : p.familyId) === id; }).map(function (p) { return p.id; });
    if (off && ids.length) {
      MX.showModal({ title: 'Archiver « ' + esc(r.name) + ' »', sub: '',
        body: '<div class="stk2-muted">' + ids.length + ' article' + (ids.length > 1 ? 's sont rattachés' : ' est rattaché') + ' à cette ' + (kind === 'zone' ? 'zone' : 'famille') + '. Déplacez-' + (ids.length > 1 ? 'les' : 'le') + ' d\'abord : aucun article n\'est perdu.</div>',
        actions: '<button class="modal-btn cancel" onclick="MX.Pages.StockTax.editRef(' + arg(kind) + ',' + arg(id) + ')">Retour</button>' +
                 '<button class="modal-btn confirm" onclick="MX.Pages.StockTax._moveFrom(' + arg(kind) + ',' + arg(id) + ')">Déplacer les articles…</button>' });
      return;
    }
    MX.DB.updateStockRef(kind, id, Object.assign({}, r, { active: !off }), [])
      .then(function () { toast(off ? 'Archivée ✓' : 'Réactivée ✓'); open(kind); refresh(); })
      .catch(function (e) { toast(errMsg(e), true); });
  }
  function _moveFrom(kind, id) {
    var ids = prods().filter(function (p) { return (kind === 'zone' ? p.zoneId : p.familyId) === id; }).map(function (p) { return p.id; });
    bulkMove(ids, function () { open(kind); });
  }

  // Ordre : échange avec la voisine puis renumérotation 10, 20, 30…
  // (seules les fiches dont l'ordre change sont réécrites).
  function reorder(kind, id, dir) {
    if (!isResp()) return denied();
    var tx = T(), act = tx.activeRefs(list(kind));
    var i = act.findIndex(function (r) { return r.id === id; }), j = i + dir;
    if (i < 0 || j < 0 || j >= act.length) return;
    var tmp = act[i]; act[i] = act[j]; act[j] = tmp;
    var jobs = [];
    act.forEach(function (r, n) {
      var o = (n + 1) * 10;
      if (r.order !== o) jobs.push(MX.DB.updateStockRef(kind, r.id, Object.assign({}, r, { order: o }), []));
    });
    Promise.all(jobs).then(function () { open(kind); refresh(); }).catch(function (e) { toast(errMsg(e), true); open(kind); });
  }

  // ════════════════════════════════════════════════════════════════════
  // 2. DÉPLACEMENT GROUPÉ
  // ════════════════════════════════════════════════════════════════════
  function bulkMove(ids, onDone) {
    if (!isResp()) return denied();
    var uniq = Array.from(new Set(ids || []));
    if (!uniq.length) return toast('Sélectionnez au moins un article.', true);
    _move = { ids: uniq, familyId: null, zoneId: null, onDone: onDone || null, busy: false };
    _renderMove();
  }
  function _renderMove() {
    var tx = T(), m = _move;
    var b = '<div class="stk2-form">';
    b += '<div class="stk2-form-full"><label class="stx-lbl" for="stx-mv-fam">Famille</label><select id="stx-mv-fam" class="fi" onchange="MX.Pages.StockTax._mvSet(\'familyId\',this.value)">';
    b += '<option value="__keep__"' + (m.familyId === null ? ' selected' : '') + '>— Ne pas changer —</option>';
    b += '<option value=""' + (m.familyId === '' ? ' selected' : '') + '>' + esc(tx.NONE_LABEL) + '</option>';
    tx.activeRefs(fams()).forEach(function (f) { b += '<option value="' + esc(f.id) + '"' + (m.familyId === f.id ? ' selected' : '') + '>' + esc(f.name) + '</option>'; });
    b += '</select></div>';
    b += '<div class="stk2-form-full"><label class="stx-lbl" for="stx-mv-zone">Zone principale</label><select id="stx-mv-zone" class="fi" onchange="MX.Pages.StockTax._mvSet(\'zoneId\',this.value)">';
    b += '<option value="__keep__"' + (m.zoneId === null ? ' selected' : '') + '>— Ne pas changer —</option>';
    tx.activeRefs(zones()).forEach(function (z) { b += '<option value="' + esc(z.id) + '"' + (m.zoneId === z.id ? ' selected' : '') + '>' + esc(z.name) + '</option>'; });
    b += '</select></div></div>';
    var r = _mvPlan();
    b += '<div class="stx-preview" id="stx-mv-prev">' + _mvPreview(r) + '</div><div id="stx-err" class="stk2-err" role="alert"></div>';
    var a = '<button class="modal-btn cancel" onclick="MX.Pages.StockTax._mvCancel()">Annuler</button>';
    a += '<button class="modal-btn confirm" id="stx-mv-ok" onclick="MX.Pages.StockTax._mvConfirm()"' + (r.ok && r.updates.length && !m.busy ? '' : ' disabled') + '>Déplacer</button>';
    MX.showModal({ title: 'Déplacer ' + m.ids.length + ' article' + (m.ids.length > 1 ? 's' : ''), sub: 'Les quantités et l\'historique ne changent pas', body: b, actions: a });
  }
  function _mvPlan() {
    var tx = T(), m = _move, t = {};
    if (m.familyId !== null) t.familyId = m.familyId;
    if (m.zoneId !== null) t.zoneId = m.zoneId;
    if (!('familyId' in t) && !('zoneId' in t)) return { ok: false, error: '', updates: [] };
    return tx.bulkMoveUpdates(prods(), m.ids, t, tx.indexById(fams()), tx.indexById(zones()));
  }
  function _mvPreview(r) {
    if (!r.ok) return r.error ? '<span class="stk2-err" style="display:inline">' + esc(r.error) + '</span>' : '<span class="stk2-muted">Choisissez une famille et / ou une zone.</span>';
    var n = r.updates.length, same = _move.ids.length - n;
    return '<b>' + n + '</b> article' + (n > 1 ? 's' : '') + ' modifié' + (n > 1 ? 's' : '') + (same ? ' · ' + same + ' déjà en place' : '') + '.';
  }
  function _mvSet(field, v) {
    if (!_move) return;
    _move[field] = v === '__keep__' ? null : v;
    var r = _mvPlan(), box = document.getElementById('stx-mv-prev'), ok = document.getElementById('stx-mv-ok');
    if (box) box.innerHTML = _mvPreview(r);
    if (ok) ok.disabled = !(r.ok && r.updates.length) || _move.busy;
  }
  function _mvCancel() { var cb = _move && _move.onDone; _move = null; if (cb) cb(false); else MX.closeModal(); }
  function _mvConfirm() {
    if (!isResp() || !_move || _move.busy) return;
    var r = _mvPlan();
    if (!r.ok || !r.updates.length) return;
    _move.busy = true;
    var ok = document.getElementById('stx-mv-ok'); if (ok) { ok.disabled = true; ok.innerHTML = '<i class="fas fa-spinner fa-spin"></i> 0 / ' + r.updates.length; }
    var names = {}; prods().forEach(function (p) { names[p.id] = p.name || ''; });
    var ups = r.updates.map(function (u) { return { id: u.id, name: names[u.id] || '', set: u.set }; });
    var fail = function (e) {
      if (_move) _move.busy = false;
      var b = document.getElementById('stx-mv-ok'); if (b) { b.disabled = false; b.textContent = 'Déplacer'; }
      _err(errMsg(e));
    };
    // Inventaire en cours concerné : refus AVANT toute écriture (revue I1).
    MX.DB.checkTaxConflicts(ups).then(function (conf) {
      if (conf.length) return fail({ code: 'stock/check-in-progress', message: T().checkConflictMessage(conf) });
      return MX.DB.moveProductsTax(ups, function (d, t) { var b = document.getElementById('stx-mv-ok'); if (b) b.innerHTML = '<i class="fas fa-spinner fa-spin"></i> ' + d + ' / ' + t; })
        .then(function (res) {
          var complete = !res.error && !(res.rejected || []).length;
          if (!complete) {
            // Échec partiel : la fenêtre reste ouverte, la sélection est gardée.
            if (_move) _move.busy = false;
            var b = document.getElementById('stx-mv-ok'); if (b) { b.disabled = false; b.textContent = 'Réessayer'; }
            _err(res.updated + ' article(s) déplacé(s) ; ' + res.failed + ' non traité(s)' + (res.error ? ' : ' + errMsg(res.error) : '.'));
            var box = document.getElementById('stx-mv-prev'); if (box) box.insertAdjacentHTML('beforeend', rejectedHtml(res.rejected));
            refresh();
            return;
          }
          var cb = _move && _move.onDone; _move = null;
          toast(res.updated + ' article' + (res.updated > 1 ? 's déplacés' : ' déplacé') + ' ✓');
          if (cb) cb(true); else MX.closeModal();
          refresh();
        });
    }).catch(fail);
  }

  // ════════════════════════════════════════════════════════════════════
  // 3. ASSISTANT DE MIGRATION (aperçu obligatoire avant validation)
  // ════════════════════════════════════════════════════════════════════
  function migrate() {
    if (!isResp()) return denied();
    var tx = T(), an = tx.analyze(prods(), fams(), zones());
    _mig = { analysis: an, choices: tx.defaultChoices(an), plan: null, busy: false, result: null };
    _renderMigChoices();
  }
  function _famOptions(g, ch) {
    var tx = T(), cur = ch.action === 'existing' ? 'x:' + ch.id : ch.action === 'create' ? 'c:' : 'n:';
    var o = '', seen = {};
    tx.activeRefs(fams()).forEach(function (f) { seen[f.id] = 1; o += '<option value="x:' + esc(f.id) + '"' + (cur === 'x:' + f.id ? ' selected' : '') + '>' + esc(f.name) + '</option>'; });
    // Archivées : proposées explicitement (« sera réactivée »).
    tx.sortRefs(fams()).filter(function (f) { return !tx.isActive(f); }).forEach(function (f) { seen[f.id] = 1; o += '<option value="x:' + esc(f.id) + '"' + (cur === 'x:' + f.id ? ' selected' : '') + '>' + esc(f.name) + ' (archivée — sera réactivée)</option>'; });
    tx.DEFAULT_FAMILIES.forEach(function (d) {
      if (seen[d.id] || fams().some(function (f) { return tx.normKey(f.name) === tx.normKey(d.name); })) return;
      o += '<option value="x:' + esc(d.id) + '"' + (cur === 'x:' + d.id ? ' selected' : '') + '>' + esc(d.name) + ' (à créer)</option>';
    });
    if (g.key) o += '<option value="c:"' + (cur === 'c:' ? ' selected' : '') + '>Nouvelle famille « ' + esc(g.label) + ' »</option>';
    o += '<option value="n:"' + (cur === 'n:' ? ' selected' : '') + '>' + esc(tx.NONE_LABEL) + '</option>';
    return o;
  }
  function _zoneOptions(g, ch) {
    var tx = T(), cur = ch.action === 'existing' ? 'x:' + ch.id : 'c:';
    var o = '', act = tx.activeRefs(zones());
    if (!act.some(function (z) { return z.id === tx.ZONE_UNDEF_ID; })) o += '<option value="x:' + tx.ZONE_UNDEF_ID + '"' + (cur === 'x:' + tx.ZONE_UNDEF_ID ? ' selected' : '') + '>' + esc(tx.ZONE_UNDEF_NAME) + (zones().some(function (z) { return z.id === tx.ZONE_UNDEF_ID; }) ? '' : ' (à créer)') + '</option>';
    act.forEach(function (z) { o += '<option value="x:' + esc(z.id) + '"' + (cur === 'x:' + z.id ? ' selected' : '') + '>' + esc(z.name) + '</option>'; });
    tx.sortRefs(zones()).filter(function (z) { return !tx.isActive(z); }).forEach(function (z) { o += '<option value="x:' + esc(z.id) + '"' + (cur === 'x:' + z.id ? ' selected' : '') + '>' + esc(z.name) + ' (archivée — sera réactivée)</option>'; });
    if (g.key) o += '<option value="c:"' + (cur === 'c:' ? ' selected' : '') + '>Nouvelle zone « ' + esc(g.label) + ' »</option>';
    return o;
  }
  function _renderMigChoices() {
    var tx = T(), an = _mig.analysis, c = _mig.choices;
    var b = '<div class="stx-steps"><span class="on">1. Choix</span><span>2. Aperçu</span><span>3. Validation</span></div>';
    b += '<div class="stk2-muted" style="margin-bottom:8px">Les anciennes valeurs sont regroupées (majuscules, accents et espaces ignorés). Rien n\'est enregistré avant l\'aperçu et votre validation. <b>Aucune quantité ni aucun historique n\'est modifié.</b></div>';
    b += '<div class="stx-kpis"><span><b>' + an.counts.products + '</b> articles</span><span><b>' + an.counts.toLocate + '</b> à placer dans une zone</span><span><b>' + an.counts.toClassify + '</b> à classer</span></div>';
    if (an.missingDefaultFamilies.length) {
      b += '<label class="stx-check"><input type="checkbox" id="stx-seed"' + (c.seedDefaults ? ' checked' : '') + ' onchange="MX.Pages.StockTax._migSeed(this.checked)"> Créer les familles de départ : ' +
        esc(tx.DEFAULT_FAMILIES.filter(function (d) { return an.missingDefaultFamilies.indexOf(d.id) >= 0; }).map(function (d) { return d.name; }).join(', ')) + '</label>';
    }
    b += '<div class="stk2-sec-ttl">Anciennes catégories → familles</div>';
    if (!an.families.length) b += '<div class="stk2-muted">Tous les articles ont déjà une famille.</div>';
    an.families.forEach(function (g, i) {
      b += '<div class="stx-map"><div class="stx-map-src"><b>' + (g.key ? esc(g.label) : '<i>(sans catégorie)</i>') + '</b><small>' + g.count + ' art.' + (g.variantList.length > 1 ? ' · ' + esc(g.variantList.join(' / ')) : '') + '</small></div>';
      b += '<i class="fas fa-arrow-right stx-map-arr"></i><select class="fi" aria-label="Famille pour ' + esc(g.label || 'sans catégorie') + '" onchange="MX.Pages.StockTax._migSet(\'families\',' + i + ',this.value)">' + _famOptions(g, c.families[g.key]) + '</select></div>';
    });
    b += '<div class="stk2-sec-ttl">Anciens emplacements → zones</div>';
    if (!an.zones.length) b += '<div class="stk2-muted">Tous les articles ont déjà une zone.</div>';
    an.zones.forEach(function (g, i) {
      b += '<div class="stx-map"><div class="stx-map-src"><b>' + (g.key ? esc(g.label) : '<i>(sans emplacement)</i>') + '</b><small>' + g.count + ' art.' + (g.variantList.length > 1 ? ' · ' + esc(g.variantList.join(' / ')) : '') + '</small></div>';
      b += '<i class="fas fa-arrow-right stx-map-arr"></i><select class="fi" aria-label="Zone pour ' + esc(g.label || 'sans emplacement') + '" onchange="MX.Pages.StockTax._migSet(\'zones\',' + i + ',this.value)">' + _zoneOptions(g, c.zones[g.key]) + '</select></div>';
    });
    var a = '<button class="modal-btn cancel" onclick="MX.closeModal()">Fermer</button>';
    a += '<button class="modal-btn confirm" onclick="MX.Pages.StockTax._migPreview()">Voir l\'aperçu</button>';
    MX.showModal({ title: 'Assistant de migration', sub: 'Familles et zones', body: b, actions: a });
  }
  function _migSeed(v) { if (_mig) _mig.choices.seedDefaults = !!v; }
  function _migSet(which, i, v) {
    if (!_mig) return;
    var g = _mig.analysis[which][i]; if (!g) return;
    var s = String(v || ''), ch;
    if (s.indexOf('x:') === 0) ch = { action: 'existing', id: s.slice(2) };
    else if (s === 'c:') ch = { action: 'create', name: g.label };
    else ch = which === 'zones' ? { action: 'existing', id: T().ZONE_UNDEF_ID } : { action: 'none' };
    _mig.choices[which][g.key] = ch;
  }
  function _migPreview() {
    if (!_mig) return;
    var tx = T();
    var plan = tx.buildPlan(_mig.analysis, _mig.choices, fams(), zones(), prods());
    _mig.plan = plan;
    var s = plan.summary, MAXR = 150;
    var b = '<div class="stx-steps"><span>1. Choix</span><span class="on">2. Aperçu</span><span>3. Validation</span></div>';
    if (!plan.ok) b += '<div class="stk2-err" style="display:block">' + plan.errors.map(esc).join('<br>') + '</div>';
    b += '<div class="stx-kpis"><span><b>' + s.familiesCreated + '</b> famille' + (s.familiesCreated > 1 ? 's' : '') + ' créée' + (s.familiesCreated > 1 ? 's' : '') + '</span><span><b>' + s.zonesCreated + '</b> zone' + (s.zonesCreated > 1 ? 's' : '') + ' créée' + (s.zonesCreated > 1 ? 's' : '') + '</span><span><b>' + s.productsUpdated + '</b> article' + (s.productsUpdated > 1 ? 's' : '') + ' modifié' + (s.productsUpdated > 1 ? 's' : '') + '</span></div>';
    if (plan.createFamilies.length) b += '<div class="stx-chips">' + plan.createFamilies.map(function (f) { return famBadge(f); }).join('') + '</div>';
    if (plan.createZones.length) b += '<div class="stx-chips">' + plan.createZones.map(function (z) { return '<span class="stx-fam"><i class="fas fa-location-dot"></i> ' + esc(z.name) + '</span>'; }).join('') + '</div>';
    if ((plan.reactivate || []).length) b += '<div class="stx-warn" role="note"><i class="fas fa-box-archive"></i> Fiche' + (plan.reactivate.length > 1 ? 's archivées réactivées' : ' archivée réactivée') + ' : ' + plan.reactivate.map(function (r) { return '<b>' + esc(r.name) + '</b> (' + (r.kind === 'zone' ? 'zone' : 'famille') + ')'; }).join(', ') + '.</div>';
    b += '<div id="stx-mig-chk" class="stk2-muted"><i class="fas fa-spinner fa-spin"></i> Vérification des inventaires en cours…</div>';
    if (s.unclassified) b += '<div class="stk2-muted">' + s.unclassified + ' article' + (s.unclassified > 1 ? 's restent' : ' reste') + ' « ' + esc(tx.NONE_LABEL) + ' » (famille facultative).</div>';
    var allF = tx.indexById(fams().concat(plan.createFamilies)), allZ = tx.indexById(zones().concat(plan.createZones));
    b += '<div class="stx-table" role="table" aria-label="Articles modifiés"><div class="stx-tr stx-th" role="row"><span>Article</span><span>Famille</span><span>Zone</span></div>';
    plan.updates.slice(0, MAXR).forEach(function (u) {
      var f = u.set.familyId !== undefined ? (allF[u.set.familyId] ? allF[u.set.familyId].name : tx.NONE_LABEL) : null;
      var z = u.set.zoneId !== undefined ? (allZ[u.set.zoneId] ? allZ[u.set.zoneId].name : u.set.zoneId) : null;
      b += '<div class="stx-tr" role="row"><span>' + esc(u.name || u.id) + '</span>';
      b += '<span>' + (f === null ? '<i class="stx-same">inchangée</i>' : (u.before.category && u.before.category !== f ? '<s>' + esc(u.before.category) + '</s> ' : '') + esc(f)) + '</span>';
      b += '<span>' + (z === null ? '<i class="stx-same">inchangée</i>' : (u.before.location && u.before.location !== z ? '<s>' + esc(u.before.location) + '</s> ' : '') + esc(z)) + '</span></div>';
    });
    if (plan.updates.length > MAXR) b += '<div class="stx-tr"><span class="stk2-muted">… et ' + (plan.updates.length - MAXR) + ' autres articles</span></div>';
    b += '</div>';
    b += '<div class="stk2-muted stx-foot">Les anciens libellés sont conservés tels quels sur chaque article (legacyCategory / legacyLocation). Les mouvements, commandes et inventaires passés ne sont pas modifiés.</div>';
    var nothing = !plan.updates.length && !plan.createFamilies.length && !plan.createZones.length;
    var a = '<button class="modal-btn cancel" onclick="MX.Pages.StockTax._migBack()">Retour</button>';
    // Validation possible seulement après la vérification des inventaires.
    a += '<button class="modal-btn confirm" id="stx-mig-ok" onclick="MX.Pages.StockTax._migApply()" disabled>Valider la migration</button>';
    MX.showModal({ title: 'Aperçu de la migration', sub: nothing ? 'Rien à faire : tout est déjà classé.' : 'Vérifiez avant de valider', body: b, actions: a });
    var canRun = plan.ok && !nothing;
    MX.DB.checkTaxConflicts(plan.updates).then(function (conf) {
      if (!_mig || _mig.plan !== plan) return;
      _mig.conflict = conf.length ? T().checkConflictMessage(conf) : '';
      var box = document.getElementById('stx-mig-chk'), btn = document.getElementById('stx-mig-ok');
      if (box) box.outerHTML = conf.length ? '<div id="stx-mig-chk" class="stk2-err" style="display:block" role="alert">' + esc(_mig.conflict) + '</div>' : '<div id="stx-mig-chk" class="stk2-muted"><i class="fas fa-circle-check"></i> Aucun inventaire en cours concerné.</div>';
      if (btn) btn.disabled = !(canRun && !conf.length);
    }).catch(function (e) {
      var box = document.getElementById('stx-mig-chk');
      if (box) box.outerHTML = '<div id="stx-mig-chk" class="stk2-err" style="display:block" role="alert">Vérification des inventaires impossible (' + esc(errMsg(e)) + '). Réessayez en ligne.</div>';
    });
  }
  function _migBack() { if (_mig) _renderMigChoices(); }
  function _migApply() {
    if (!isResp()) return denied();
    if (!_mig || !_mig.plan || !_mig.plan.ok || _mig.busy || _mig.conflict) return;
    _mig.busy = true;
    var total = _mig.plan.updates.length;
    MX.showModal({ title: 'Migration en cours', sub: 'Ne fermez pas l\'application',
      body: '<div class="stx-steps"><span>1. Choix</span><span>2. Aperçu</span><span class="on">3. Validation</span></div><div class="stx-prog"><div id="stx-prog-bar" style="width:0%"></div></div><div id="stx-prog-txt" class="stk2-muted">Création des familles et des zones…</div>',
      actions: '' });
    MX.DB.applyStockTaxonomyPlan(_mig.plan, function (d, t) {
      var bar = document.getElementById('stx-prog-bar'), txt = document.getElementById('stx-prog-txt');
      if (bar) bar.style.width = (t ? Math.round(100 * d / t) : 100) + '%';
      if (txt) txt.textContent = d + ' / ' + t + ' articles';
    }).then(function (res) {
      _mig.busy = false;
      var okRun = !res.error;
      var b = '<div class="stx-result ' + (okRun ? 'ok' : 'ko') + '"><i class="fas ' + (okRun ? 'fa-circle-check' : 'fa-triangle-exclamation') + '"></i><div>';
      b += okRun ? '<b>Migration terminée.</b>' : '<b>Migration interrompue.</b> ' + esc(errMsg(res.error));
      b += '<br>' + res.created + ' fiche(s) créée(s)' + (res.reactivated ? ' · ' + res.reactivated + ' réactivée(s)' : '') + ' · ' + res.updated + ' article(s) classé(s)' + (res.skipped ? ' · ' + res.skipped + ' ignoré(s) (déjà classés ou supprimés)' : '') + (res.failed ? ' · ' + res.failed + ' restant(s)' : '') + '.</div></div>';
      b += rejectedHtml(res.rejected);
      if (!okRun || (res.rejected || []).length) b += '<div class="stk2-muted">Relancez l\'assistant : seuls les articles restants seront traités, sans doublon.</div>';
      var a = '<button class="modal-btn cancel" onclick="MX.closeModal()">Fermer</button>';
      a += okRun ? '<button class="modal-btn confirm" onclick="MX.Pages.StockTax.open(\'family\')">Voir les familles</button>' : '<button class="modal-btn confirm" onclick="MX.Pages.StockTax.migrate()">Reprendre</button>';
      MX.showModal({ title: 'Assistant de migration', sub: '', body: b, actions: a });
      refresh();
    }).catch(function (e) {
      _mig.busy = false;
      MX.showModal({ title: 'Assistant de migration', sub: '', body: '<div class="stx-result ko"><i class="fas fa-triangle-exclamation"></i><div><b>Migration non effectuée.</b> ' + esc(errMsg(e)) + '</div></div>',
        actions: '<button class="modal-btn cancel" onclick="MX.closeModal()">Fermer</button><button class="modal-btn confirm" onclick="MX.Pages.StockTax.migrate()">Reprendre</button>' });
    });
  }

  window.MX = window.MX || {};
  window.MX.Pages = window.MX.Pages || {};
  window.MX.Pages.StockTax = {
    open: open, editRef: editRef, saveRef: saveRef, archive: archive, reorder: reorder,
    bulkMove: bulkMove, migrate: migrate,
    _pick: _pick, _moveFrom: _moveFrom, _mvSet: _mvSet, _mvCancel: _mvCancel, _mvConfirm: _mvConfirm,
    _migSeed: _migSeed, _migSet: _migSet, _migPreview: _migPreview, _migBack: _migBack, _migApply: _migApply,
  };
})();
