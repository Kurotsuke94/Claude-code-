(function () {
  'use strict';

  var FV = firebase.firestore.FieldValue;

  function _by() {
    var cu = MX.state.currentUser;
    var ad = MX.state.adminUser;
    if (cu) return cu.name || cu.id || 'Inconnu';
    if (ad) return ad.email || 'Admin';
    return 'Inconnu';
  }

  window.MX.Trash = {

    sendToTrash: async function (collection, docId, meta) {
      await db.collection(collection).doc(docId).update({
        inTrash:     true,
        trashedAt:   FV.serverTimestamp(),
        trashedBy:   _by(),
        trashReason: meta.reason || '',
        _trashName:  meta.name   || '',
        _trashType:  meta.type   || '',
      });
    },

    // NOTE — corrige un défaut préexistant découvert pendant l'audit de
    // cette fonctionnalité (restoreMany ci-dessous appelle le même champ) :
    // un élément déjà archivé (archived:true) que l'on restaure via le
    // bouton "Restaurer" (disponible aussi bien en Corbeille qu'en
    // Archives) gardait archived:true faute d'être explicitement effacé —
    // l'élément restait donc visible dans l'onglet Archives malgré une
    // restauration "réussie". archived:FV.delete() ajouté ci-dessous pour
    // que "Restaurer" retire réellement l'élément de l'état archivé, sans
    // toucher à aucun autre champ (contenu, historique inchangés).
    restore: async function (collection, docId) {
      await db.collection(collection).doc(docId).update({
        inTrash:     false,
        archived:    FV.delete(),
        archivedAt:  FV.delete(),
        archivedBy:  FV.delete(),
        trashedAt:   FV.delete(),
        trashedBy:   FV.delete(),
        trashReason: FV.delete(),
        _trashName:  FV.delete(),
        _trashType:  FV.delete(),
      });
    },

    archive: async function (collection, docId) {
      await db.collection(collection).doc(docId).update({
        inTrash:    false,
        archived:   true,
        archivedAt: FV.serverTimestamp(),
        archivedBy: _by(),
        trashedAt:   FV.delete(),
        trashedBy:   FV.delete(),
        trashReason: FV.delete(),
        _trashName:  FV.delete(),
        _trashType:  FV.delete(),
      });
    },

    // Sécurisation phase C (C1) : la suppression définitive d'une
    // INTERVENTION est aussi ouverte aux responsables (règles Firestore :
    // isLiveResponsableOrAdmin) ; les autres collections restent réservées
    // à l'administrateur.
    canPurge: function (collection) {
      return MX.Auth.isAdmin() || (collection === 'interventions' && !!(MX.Auth.canSeeAll && MX.Auth.canSeeAll()));
    },

    purge: async function (collection, docId) {
      if (!window.MX.Trash.canPurge(collection)) {
        MX.toast('Suppression définitive réservée à l\'administrateur', true);
        return false;
      }
      await db.collection(collection).doc(docId).delete();
      return true;
    },

    // ── ACTIONS EN MASSE ──────────────────────────────────────────────────
    // items: [{ col, id }, ...] — appliquent EXACTEMENT les mêmes champs que
    // restore()/archive()/purge() ci-dessus, groupés en db.batch() (limite
    // Firestore : 500 écritures/batch, on découpe par lots de 400 par
    // sécurité). Chaque lot est atomique (tout ou rien) ; un lot en échec
    // n'empêche pas les lots suivants d'être tentés, et le résultat renvoyé
    // distingue précisément ce qui a réellement été appliqué de ce qui ne
    // l'a pas été — jamais de compte optimiste (voir _batchApply).
    restoreMany: async function (items) {
      return _batchApply(items, function (batch, ref) {
        batch.update(ref, {
          inTrash:     false,
          archived:    FV.delete(),
          archivedAt:  FV.delete(),
          archivedBy:  FV.delete(),
          trashedAt:   FV.delete(),
          trashedBy:   FV.delete(),
          trashReason: FV.delete(),
          _trashName:  FV.delete(),
          _trashType:  FV.delete(),
        });
      });
    },

    archiveMany: async function (items) {
      var by = _by();
      return _batchApply(items, function (batch, ref) {
        batch.update(ref, {
          inTrash:     false,
          archived:    true,
          archivedAt:  FV.serverTimestamp(),
          archivedBy:  by,
          trashedAt:   FV.delete(),
          trashedBy:   FV.delete(),
          trashReason: FV.delete(),
          _trashName:  FV.delete(),
          _trashType:  FV.delete(),
        });
      });
    },

    // Phase C3 : purge groupée — administrateur (toutes collections),
    // responsable (interventions uniquement, comme la purge unitaire). Les
    // éléments non autorisés ne sont JAMAIS envoyés : ils figurent dans
    // `refused` (motif 'not-allowed') ; un technicien ne purge jamais.
    purgeMany: async function (items) {
      var list = (items || []).slice();
      var allowed = list.filter(function (it) { return window.MX.Trash.canPurge(it.col); });
      var refused = list.filter(function (it) { return !window.MX.Trash.canPurge(it.col); })
        .map(function (it) { return { col: it.col, id: it.id, code: 'not-allowed' }; });
      if (!allowed.length) {
        if (list.length) MX.toast('Suppression définitive non autorisée pour ' + (list.length > 1 ? 'ces éléments' : 'cet élément'), true);
        return { succeeded: [], failed: list, errors: refused };
      }
      var res = await _batchApply(allowed, function (batch, ref) { batch.delete(ref); });
      return {
        succeeded: res.succeeded,
        failed: res.failed.concat(refused.map(function (r) { return { col: r.col, id: r.id }; })),
        errors: res.errors.concat(refused),
      };
    },
  };

  // Lots de 10 écritures au plus : chaque opération d'un lot évalue les règles
  // (rôle relu dans users / users_private) et Firestore limite le nombre de
  // lectures de règles par requête groupée (20) — des lots courts restent
  // sous cette limite même sans mise en cache. Lot refusé → chaque élément
  // est réessayé SEUL : le bilan distingue exactement ce qui a été appliqué
  // de ce qui a été refusé (jamais de suppression partielle non signalée ;
  // chaque lot est atomique).
  var CHUNK_SIZE = 10;
  async function _batchApply(items, applyToBatch) {
    var succeeded = [];
    var failed = [];
    var errors = [];
    for (var i = 0; i < items.length; i += CHUNK_SIZE) {
      var chunk = items.slice(i, i + CHUNK_SIZE);
      var batch = db.batch();
      chunk.forEach(function (it) { applyToBatch(batch, db.collection(it.col).doc(it.id)); });
      try {
        await batch.commit();
        succeeded = succeeded.concat(chunk);
      } catch (e) {
        for (var k = 0; k < chunk.length; k++) {
          var it = chunk[k];
          var one = db.batch();
          applyToBatch(one, db.collection(it.col).doc(it.id));
          try {
            await one.commit();
            succeeded.push(it);
          } catch (e1) {
            failed.push(it);
            errors.push({ col: it.col, id: it.id, code: String((e1 && e1.code) || 'error') });
          }
        }
      }
    }
    return { succeeded: succeeded, failed: failed, errors: errors };
  }
  window.MX.Trash._chunkSize = CHUNK_SIZE;
  // Phase D1 : même mécanisme réutilisable (lots de 10, nouvel essai élément
  // par élément, bilan exact) pour d'autres écritures groupées (pmp.js).
  window.MX.Trash.applyChunked = _batchApply;
})();
